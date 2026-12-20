import React, { useState } from 'react';
import ToggleSwitch from '../Settings/ToggleSwitch';
import { openBillingSheet } from '../../services/system/billingLauncher';
import {
  cancelAfterburnerPool,
  computeAfterburnerGrossChargeCents,
  createAfterburnerPledge,
  createAfterburnerPool,
  withdrawAfterburnerPledge,
  type AfterburnerPledge,
  type AfterburnerPool,
  type AfterburnerStatusResponse,
  type AfterburnerTier,
} from '../../services/system/serverBillingApi';
import {
  apiRequestContextIsCurrent,
  captureApiRequestContext,
  isAbortError,
  type ApiRequestContext,
} from '../../services/system/requestContext';
import { resendServerUpdate, updateServer } from '../../services/system/serverUpdateApi';
import { useServerStore } from '../../stores/chat/serverStore';
import type { Server } from '../../types/server';
import type { DangerousActionSendResult } from '../Auth/DangerousActionStepUpDialog';
import type { StepUpPurpose } from '../Auth/stepUpPurpose';
import type { StepUpFactorRefusal } from '../../hooks/auth/useStepUpFactor';

export interface AfterburnerStepUpRequest {
  purpose: StepUpPurpose;
  seed: StepUpFactorRefusal;
  capture: ApiRequestContext;
  intro: string;
  primaryLabel: string;
  busyLabel: string;
  send: (mfaCode: string | undefined, ctx: ApiRequestContext) => Promise<DangerousActionSendResult>;
  onSuccess: () => void;
}

interface AfterburnerPoolPanelProps {
  server: Server;
  isOwner: boolean;
  hasNonAfterburnerSub: boolean;
  afterburner: AfterburnerStatusResponse | null;
  busyAction: string | null;
  setBusyAction: (action: string | null) => void;
  setError: (err: string | null) => void;
  launcherAvailable: boolean;
  tierLabel: (tier: string) => string;
  formatCents: (cents: number) => string;
  stepUpSeedFromError: (err: unknown) => StepUpFactorRefusal | null;
  errorStatusBody: (err: unknown) => { status: number; rawBody: unknown } | null;
  onRequestStepUp: (req: AfterburnerStepUpRequest) => void;
  onRefresh: () => Promise<void>;
}

const POOL_STATE_LABELS: Record<string, string> = {
  pledging: 'Accepting pledges',
  activating: 'Activating subscriptions…',
  active: 'Active',
  dissolving: 'Dissolving…',
  dissolved: 'Dissolved',
  canceled: 'Canceled',
};

const PLEDGE_STATE_LABELS: Record<string, string> = {
  setup_pending: 'Card setup pending',
  pledged: 'Pledged (awaiting pool target)',
  queued_next_cycle: 'Queued for next cycle',
  active: 'Active',
  canceling: 'Stopping at cycle end',
  canceled: 'Canceled',
  expired: 'Expired',
  payment_failed: 'Payment failed',
};

function labelFromMap(map: Record<string, string>, key: string): string {
  return Object.hasOwn(map, key) ? map[key] : key;
}

function parseDollarsToCents(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null;
  const parsed = Math.round(Number.parseFloat(trimmed) * 100);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function defaultPledgeDollars(pool: AfterburnerPool): string {
  const remaining = Math.max(0, pool.target_net_cents - pool.funded_net_cents);
  const initialCents =
    remaining > 0 ? Math.max(pool.min_pledge_net_cents, remaining) : pool.min_pledge_net_cents;
  return (Math.min(initialCents, pool.target_net_cents) / 100).toFixed(2);
}

const AfterburnerPoolPanel: React.FC<AfterburnerPoolPanelProps> = ({
  server,
  isOwner,
  hasNonAfterburnerSub,
  afterburner,
  busyAction,
  setBusyAction,
  setError,
  launcherAvailable,
  tierLabel,
  formatCents,
  stepUpSeedFromError,
  errorStatusBody,
  onRequestStepUp,
  onRefresh,
}) => {
  const [selectedTier, setSelectedTier] = useState<AfterburnerTier>('mach2');
  const [pledgeDraft, setPledgeDraft] = useState<{ poolId: string; value: string } | null>(null);
  const [confirmCancelPool, setConfirmCancelPool] = useState(false);

  const pool = afterburner?.pool ?? null;
  const myPledge = afterburner?.my_pledge ?? null;
  const allowAfterburner = afterburner?.allow_afterburner ?? server.allow_afterburner ?? false;
  const canInitiate = afterburner?.can_initiate ?? false;
  const pledgeDollars = pool
    ? pledgeDraft && pledgeDraft.poolId === pool.pool_id
      ? pledgeDraft.value
      : defaultPledgeDollars(pool)
    : '5.00';
  const setPledgeDollars = (value: string) => {
    if (pool) setPledgeDraft({ poolId: pool.pool_id, value });
  };

  const handleToggleAfterburner = async (next: boolean) => {
    const ctx = captureApiRequestContext();
    const body = { name: server.name, allow_afterburner: next };
    setBusyAction('afterburner:toggle');
    setError(null);
    try {
      const res = await updateServer(server.id, body);
      if (!apiRequestContextIsCurrent(ctx)) return;
      if (res.kind === 'ok') {
        useServerStore.getState().updateServer(server.id, { allow_afterburner: next });
        await onRefresh();
        return;
      }
      if (res.kind === 'stepUp') {
        onRequestStepUp({
          purpose: 'servers.update',
          seed: res.refusal,
          capture: res.context,
          intro: 'Confirm your identity to update Afterburner crowd-funding for this server.',
          primaryLabel: 'Save Setting',
          busyLabel: 'Saving…',
          send: async (mfaCode, stepCtx) => {
            const r = await resendServerUpdate(server.id, body, mfaCode, stepCtx);
            return r.kind === 'ok'
              ? { kind: 'ok' }
              : { kind: 'refused', status: r.status, body: r.body };
          },
          onSuccess: () => {
            useServerStore.getState().updateServer(server.id, { allow_afterburner: next });
            void onRefresh();
          },
        });
        return;
      }
      setError(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update Afterburner setting');
    } finally {
      setBusyAction(null);
    }
  };

  const handleStartPool = async () => {
    const ctx = captureApiRequestContext();
    setBusyAction('afterburner:create');
    setError(null);
    try {
      await createAfterburnerPool(server.id, selectedTier, undefined, ctx);
      if (!apiRequestContextIsCurrent(ctx)) return;
      await onRefresh();
    } catch (err) {
      const seed = stepUpSeedFromError(err);
      if (seed && apiRequestContextIsCurrent(ctx)) {
        onRequestStepUp({
          purpose: 'servers.afterburner_pool_create',
          seed,
          capture: ctx,
          intro: `Confirm your identity to start an Afterburner pool for ${tierLabel(selectedTier)}.`,
          primaryLabel: 'Start Pool',
          busyLabel: 'Starting…',
          send: async (mfaCode, stepCtx) => {
            try {
              await createAfterburnerPool(server.id, selectedTier, mfaCode, stepCtx);
              return { kind: 'ok' };
            } catch (e) {
              if (isAbortError(e)) return { kind: 'aborted' };
              const info = errorStatusBody(e);
              return info
                ? { kind: 'refused', status: info.status, body: info.rawBody }
                : { kind: 'transport' };
            }
          },
          onSuccess: () => {
            void onRefresh();
          },
        });
      } else {
        setError(err instanceof Error ? err.message : 'Failed to start Afterburner pool');
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancelPool = async () => {
    if (!pool) return;
    const ctx = captureApiRequestContext();
    setBusyAction('afterburner:cancel_pool');
    setError(null);
    try {
      await cancelAfterburnerPool(server.id, pool.pool_id, undefined, ctx);
      if (!apiRequestContextIsCurrent(ctx)) return;
      setConfirmCancelPool(false);
      await onRefresh();
    } catch (err) {
      const seed = stepUpSeedFromError(err);
      if (seed && apiRequestContextIsCurrent(ctx)) {
        onRequestStepUp({
          purpose: 'servers.afterburner_pool_cancel',
          seed,
          capture: ctx,
          intro: 'Confirm your identity to cancel this Afterburner pool.',
          primaryLabel: 'Confirm Cancel',
          busyLabel: 'Canceling…',
          send: async (mfaCode, stepCtx) => {
            try {
              await cancelAfterburnerPool(server.id, pool.pool_id, mfaCode, stepCtx);
              return { kind: 'ok' };
            } catch (e) {
              if (isAbortError(e)) return { kind: 'aborted' };
              const info = errorStatusBody(e);
              return info
                ? { kind: 'refused', status: info.status, body: info.rawBody }
                : { kind: 'transport' };
            }
          },
          onSuccess: () => {
            setConfirmCancelPool(false);
            void onRefresh();
          },
        });
      } else {
        setError(err instanceof Error ? err.message : 'Failed to cancel Afterburner pool');
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handlePledge = async () => {
    if (!pool) return;
    const netCents = parseDollarsToCents(pledgeDollars);
    if (
      netCents === null ||
      netCents < pool.min_pledge_net_cents ||
      netCents > pool.target_net_cents
    ) {
      setError(
        `Enter a pledge between ${formatCents(pool.min_pledge_net_cents)} and ${formatCents(pool.target_net_cents)}.`
      );
      return;
    }
    const ctx = captureApiRequestContext();
    setBusyAction('afterburner:pledge');
    setError(null);
    try {
      const res = await createAfterburnerPledge(server.id, pool.pool_id, netCents, ctx);
      if (!apiRequestContextIsCurrent(ctx)) return;
      const outcome = await openBillingSheet('checkout', res.url);
      if (outcome === 'load_failed') {
        setError('Could not open card setup. Nothing was charged.');
        return;
      }
      if (outcome === 'busy') {
        setError('A billing window is already open.');
        return;
      }
      await onRefresh();
    } catch (err) {
      if (!apiRequestContextIsCurrent(ctx)) return;
      setError(err instanceof Error ? err.message : 'Failed to start pledge');
    } finally {
      setBusyAction(null);
    }
  };

  const handleWithdrawPledge = async () => {
    if (!pool) return;
    const ctx = captureApiRequestContext();
    setBusyAction('afterburner:withdraw');
    setError(null);
    try {
      await withdrawAfterburnerPledge(server.id, pool.pool_id, ctx);
      if (!apiRequestContextIsCurrent(ctx)) return;
      await onRefresh();
    } catch (err) {
      if (!apiRequestContextIsCurrent(ctx)) return;
      setError(err instanceof Error ? err.message : 'Failed to withdraw pledge');
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div id="section-afterburner" className="afterburner-panel" data-testid="afterburner-panel">
      <div className="settings-row">
        <div className="settings-row-info">
          <span id="afterburner-toggle-label" className="settings-row-label">
            Afterburner Crowd-Funded Boosts
          </span>
          <span className="settings-row-hint">
            {isOwner
              ? 'Allow members to pool monthly card pledges toward a Mach 2 or Mach 3 server boost.'
              : 'Pool monthly card pledges with server members to fund a Mach 2 or Mach 3 boost.'}
          </span>
        </div>
        {isOwner && (
          <ToggleSwitch
            checked={allowAfterburner}
            onChange={handleToggleAfterburner}
            disabled={busyAction !== null}
            ariaLabelledBy="afterburner-toggle-label"
          />
        )}
      </div>

      {!allowAfterburner && !pool && (
        <div className="settings-row">
          <span className="settings-row-hint">
            Afterburner crowd-funded boosts are disabled on this server.
          </span>
        </div>
      )}

      {allowAfterburner && !pool && !hasNonAfterburnerSub && afterburner && (
        <div className="settings-card" data-testid="afterburner-create-card">
          {canInitiate ? (
            <>
              <div className="settings-row">
                <div className="settings-row-info">
                  <span className="settings-row-label">Start an Afterburner Pool</span>
                  <span className="settings-row-hint">
                    Minimum pledge {formatCents(afterburner.min_pledge_net_cents)}/mo
                    {afterburner.founders_pricing ? ' (Founders 50% pricing active)' : ''}.
                  </span>
                </div>
                <fieldset className="server-settings-actions" aria-label="Afterburner target tier">
                  {(['mach2', 'mach3'] as const).map((tier) => (
                    <button
                      key={tier}
                      type="button"
                      className={
                        selectedTier === tier ? 'server-settings-submit-btn' : 'invite-copy-btn'
                      }
                      disabled={busyAction !== null}
                      onClick={() => setSelectedTier(tier)}
                    >
                      {tierLabel(tier)} ({formatCents(afterburner.tiers[tier].target_net_cents)})
                    </button>
                  ))}
                </fieldset>
              </div>
              <div className="settings-row">
                <span className="settings-row-hint">
                  Cards are only charged once pledges reach 100% of the target.
                </span>
                <button
                  type="button"
                  className="server-settings-submit-btn"
                  disabled={busyAction !== null}
                  onClick={handleStartPool}
                >
                  {busyAction === 'afterburner:create' ? 'Starting…' : 'Start Afterburner Pool'}
                </button>
              </div>
            </>
          ) : (
            <div className="settings-row">
              <span className="settings-row-hint">
                No Afterburner pool is currently open on this server.
              </span>
            </div>
          )}
        </div>
      )}

      {pool && (
        <PoolStatusCard
          pool={pool}
          myPledge={myPledge}
          canCancelPool={canInitiate || isOwner}
          pledgeDollars={pledgeDollars}
          setPledgeDollars={setPledgeDollars}
          confirmCancelPool={confirmCancelPool}
          setConfirmCancelPool={setConfirmCancelPool}
          busyAction={busyAction}
          launcherAvailable={launcherAvailable}
          tierLabel={tierLabel}
          formatCents={formatCents}
          onPledge={handlePledge}
          onWithdraw={handleWithdrawPledge}
          onCancelPool={handleCancelPool}
        />
      )}
    </div>
  );
};

interface PoolStatusCardProps {
  pool: AfterburnerPool;
  myPledge: AfterburnerPledge | null;
  canCancelPool: boolean;
  pledgeDollars: string;
  setPledgeDollars: (v: string) => void;
  confirmCancelPool: boolean;
  setConfirmCancelPool: (v: boolean) => void;
  busyAction: string | null;
  launcherAvailable: boolean;
  tierLabel: (tier: string) => string;
  formatCents: (cents: number) => string;
  onPledge: () => void;
  onWithdraw: () => void;
  onCancelPool: () => void;
}

const PoolStatusCard: React.FC<PoolStatusCardProps> = ({
  pool,
  myPledge,
  canCancelPool,
  pledgeDollars,
  setPledgeDollars,
  confirmCancelPool,
  setConfirmCancelPool,
  busyAction,
  launcherAvailable,
  tierLabel,
  formatCents,
  onPledge,
  onWithdraw,
  onCancelPool,
}) => {
  const pct =
    pool.target_net_cents > 0
      ? Math.min(100, Math.round((pool.funded_net_cents / pool.target_net_cents) * 100))
      : 0;
  const remainingCents = Math.max(0, pool.target_net_cents - pool.funded_net_cents);
  const canPledge =
    myPledge === null &&
    (pool.state === 'pledging' || (pool.state === 'active' && !pool.dissolve_at_cycle_end));
  const parsedNet = parseDollarsToCents(pledgeDollars);
  const grossPreview = parsedNet !== null ? computeAfterburnerGrossChargeCents(parsedNet) : null;
  const canWithdraw =
    myPledge !== null &&
    (myPledge.state === 'setup_pending' ||
      myPledge.state === 'pledged' ||
      myPledge.state === 'queued_next_cycle' ||
      (myPledge.state === 'active' && !myPledge.cancel_at_period_end));

  return (
    <div className="settings-card" data-testid="afterburner-pool-card">
      <div className="settings-row">
        <div className="settings-row-info">
          <span className="settings-row-label">
            {tierLabel(pool.target_tier)} Pool — {labelFromMap(POOL_STATE_LABELS, pool.state)}
          </span>
          <span className="settings-row-hint">
            {formatCents(pool.funded_net_cents)} / {formatCents(pool.target_net_cents)} funded (
            {pct}%) · {pool.contributor_count}{' '}
            {pool.contributor_count === 1 ? 'contributor' : 'contributors'}
            {pool.current_cycle_end
              ? ` · Cycle ends ${new Date(pool.current_cycle_end).toLocaleDateString()}`
              : ''}
          </span>
        </div>
        {canCancelPool &&
          (pool.state === 'pledging' || (pool.state === 'active' && !pool.dissolve_at_cycle_end)) &&
          !confirmCancelPool && (
            <button
              type="button"
              className="invite-copy-btn"
              disabled={busyAction !== null}
              onClick={() => setConfirmCancelPool(true)}
            >
              {pool.state === 'pledging' ? 'Cancel Pool' : 'Dissolve at Cycle End'}
            </button>
          )}
      </div>

      <div
        className="afterburner-progress-track"
        role="progressbar"
        aria-label="Afterburner pool funding progress"
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div className="afterburner-progress-fill" style={{ width: `${pct}%` }} />
      </div>

      {pool.dissolve_at_cycle_end && (
        <div className="settings-row">
          <span className="settings-row-hint">
            This pool is scheduled to dissolve at the end of the current cycle.
          </span>
        </div>
      )}

      {confirmCancelPool && (
        <div className="settings-row">
          <span className="settings-row-hint">
            {pool.state === 'pledging'
              ? 'Cancel this pool and release all uncommitted pledges?'
              : 'Stop renewing this pool when the current cycle ends?'}
          </span>
          <div className="server-settings-actions">
            <button
              type="button"
              className="server-settings-submit-btn"
              disabled={busyAction !== null}
              onClick={onCancelPool}
            >
              Confirm
            </button>
            <button
              type="button"
              className="invite-copy-btn"
              disabled={busyAction !== null}
              onClick={() => setConfirmCancelPool(false)}
            >
              Keep Pool
            </button>
          </div>
        </div>
      )}

      {myPledge && (
        <div className="settings-row" data-testid="afterburner-my-pledge">
          <div className="settings-row-info">
            <span className="settings-row-label">
              Your Pledge: {formatCents(myPledge.pledge_net_cents)}/mo (
              {formatCents(myPledge.charge_gross_cents)} w/ card fee)
            </span>
            <span className="settings-row-hint">
              Status: {labelFromMap(PLEDGE_STATE_LABELS, myPledge.state)}
            </span>
          </div>
          {canWithdraw && (
            <button
              type="button"
              className="invite-copy-btn"
              disabled={busyAction !== null}
              onClick={onWithdraw}
            >
              {myPledge.state === 'active' ? 'Stop Renewal at Cycle End' : 'Withdraw Pledge'}
            </button>
          )}
        </div>
      )}

      {canPledge && (
        <div className="settings-row" data-testid="afterburner-pledge-form">
          <div className="settings-row-info">
            <label htmlFor="afterburner-pledge-input" className="settings-row-label">
              Monthly Pledge Amount (USD)
            </label>
            <span className="settings-row-hint">
              Min {formatCents(pool.min_pledge_net_cents)} · Max{' '}
              {formatCents(pool.target_net_cents)}
              {grossPreview !== null
                ? ` · Total charged incl. Stripe fee: ${formatCents(grossPreview)}/mo`
                : ''}
            </span>
          </div>
          <div className="server-settings-actions">
            <button
              type="button"
              className="invite-copy-btn"
              disabled={busyAction !== null}
              onClick={() => setPledgeDollars((pool.min_pledge_net_cents / 100).toFixed(2))}
            >
              Min ({formatCents(pool.min_pledge_net_cents)})
            </button>
            {remainingCents >= pool.min_pledge_net_cents && (
              <button
                type="button"
                className="invite-copy-btn"
                disabled={busyAction !== null}
                onClick={() => setPledgeDollars((remainingCents / 100).toFixed(2))}
              >
                Remaining ({formatCents(remainingCents)})
              </button>
            )}
            <input
              id="afterburner-pledge-input"
              type="text"
              inputMode="decimal"
              className="afterburner-pledge-input"
              value={pledgeDollars}
              disabled={busyAction !== null}
              onChange={(e) => setPledgeDollars(e.target.value)}
            />
            <button
              type="button"
              className="server-settings-submit-btn"
              disabled={busyAction !== null || !launcherAvailable}
              onClick={onPledge}
            >
              {busyAction === 'afterburner:pledge' ? 'Opening…' : 'Pledge with Card'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default AfterburnerPoolPanel;
