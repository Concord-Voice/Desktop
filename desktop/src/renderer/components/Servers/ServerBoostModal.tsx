import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Flame, RefreshCw, Settings, UserCheck, Zap } from 'lucide-react';
import Modal from '../ui/Modal';
import LoadingSpinner from '../Auth/LoadingSpinner';
import ErrorBanner from '../Settings/ErrorBanner';
import ToggleSwitch from '../Settings/ToggleSwitch';
import { AuthenticatedMediaImage } from '../common/AuthenticatedMediaImage';
import {
  isBillingLauncherAvailable,
  openBillingSheet,
} from '../../services/system/billingLauncher';
import {
  computeAfterburnerGrossChargeCents,
  createAfterburnerPledge,
  fetchServerBoostSummary,
  updateServerBoostCredit,
  withdrawAfterburnerPledge,
  type AfterburnerPledge,
  type AfterburnerPool,
  type ServerBoostPlan,
  type ServerBoostSummaryResponse,
} from '../../services/system/serverBillingApi';
import {
  apiRequestContextIsCurrent,
  captureApiRequestContext,
} from '../../services/system/requestContext';
import { getWebSocketService } from '../../services/messaging/websocketService';
import { useChatStore } from '../../stores/chat/chatStore';
import { useServerStore } from '../../stores/chat/serverStore';
import { useSettingsOverlayStore } from '../../stores/ui/settingsOverlayStore';
import { resolveMediaUrl } from '../../utils/ui/resolveMediaUrl';
import type { Server } from '../../types/server';
import {
  formatPriceCents,
  OPEN_AFTERBURNER_POOL_STATES,
  POOL_STATE_SHORT_LABELS,
  serverTierLabel,
  TIER_HIGHLIGHTS,
} from './serverBoostCopy';
import './ServerBoostModal.css';

interface ServerBoostModalProps {
  isOpen: boolean;
  server: Server | null;
  onClose: () => void;
}

const WITHDRAWABLE_PLEDGE_STATES = new Set(['setup_pending', 'pledged', 'queued_next_cycle']);

function parseDollarsToCents(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null;
  const val = Number.parseFloat(trimmed);
  if (!Number.isFinite(val) || val <= 0) return null;
  return Math.round(val * 100);
}

function sourceSubtitle(summary: ServerBoostSummaryResponse): string {
  switch (summary.source) {
    case 'stripe':
      return 'Individual server boost';
    case 'bundle_slot':
      return "Included with a member's bundle plan";
    case 'afterburner':
      return 'Funded by Afterburner pool';
    case 'code':
      return 'Promotional boost';
    default:
      return 'Groundspeed (Free)';
  }
}

function syncServerStoreFromSummary(serverId: string, summary: ServerBoostSummaryResponse): void {
  const poolState = summary.afterburner_pool?.state ?? null;
  useServerStore.getState().updateServer(serverId, {
    server_tier: summary.tier,
    allow_afterburner: summary.allow_afterburner,
    afterburner_pool_state:
      poolState && OPEN_AFTERBURNER_POOL_STATES.has(poolState)
        ? (poolState as Server['afterburner_pool_state'])
        : null,
  });
}

interface BoosterAttributionCardProps {
  summary: ServerBoostSummaryResponse;
  busyAction: string | null;
  onToggleCredit: (next: boolean) => void;
}

const BoosterAttributionCard: React.FC<BoosterAttributionCardProps> = ({
  summary,
  busyAction,
  onToggleCredit,
}) => {
  if (summary.source !== 'stripe' && summary.source !== 'bundle_slot') {
    return null;
  }

  const avatarSrc = summary.booster ? resolveMediaUrl(summary.booster.avatar_url) : undefined;

  return (
    <div className="server-boost-modal__card" data-testid="boost-modal-attribution">
      <div className="server-boost-modal__attribution-row">
        {summary.booster ? (
          <div className="server-boost-modal__booster">
            {avatarSrc ? (
              <AuthenticatedMediaImage
                source={summary.booster.avatar_url}
                alt=""
                className="server-boost-modal__avatar"
              />
            ) : (
              <span className="server-boost-modal__avatar-fallback" aria-hidden="true">
                <UserCheck size={14} />
              </span>
            )}
            <div className="server-boost-modal__booster-info">
              <span className="server-boost-modal__booster-label">Boosted by</span>
              <span className="server-boost-modal__booster-name">
                {summary.booster.display_name}
              </span>
            </div>
          </div>
        ) : (
          <div className="server-boost-modal__booster">
            <span className="server-boost-modal__avatar-fallback" aria-hidden="true">
              <Zap size={14} />
            </span>
            <span className="server-boost-modal__muted">Boosted by a server member</span>
          </div>
        )}
      </div>

      {summary.can_toggle_credit && (
        <div className="server-boost-modal__toggle-row">
          <div className="server-boost-modal__toggle-info">
            <span id="boost-modal-credit-label" className="server-boost-modal__toggle-label">
              Show my name as server booster
            </span>
            <span className="server-boost-modal__muted">
              Display your name and avatar on this server&apos;s boost card.
            </span>
          </div>
          <ToggleSwitch
            checked={summary.show_booster_credit}
            onChange={onToggleCredit}
            disabled={busyAction !== null}
            ariaLabelledBy="boost-modal-credit-label"
          />
        </div>
      )}
    </div>
  );
};

interface AfterburnerPoolSectionProps {
  pool: AfterburnerPool;
  myPledge: AfterburnerPledge | null;
  pledgeDollars: string;
  setPledgeDollars: (v: string) => void;
  busyAction: string | null;
  launcherAvailable: boolean;
  onPledge: () => void;
  onWithdraw: () => void;
}

const AfterburnerPoolSection: React.FC<AfterburnerPoolSectionProps> = ({
  pool,
  myPledge,
  pledgeDollars,
  setPledgeDollars,
  busyAction,
  launcherAvailable,
  onPledge,
  onWithdraw,
}) => {
  const pct =
    pool.target_net_cents > 0
      ? Math.min(100, Math.round((pool.funded_net_cents / pool.target_net_cents) * 100))
      : 0;
  const stateLabel = POOL_STATE_SHORT_LABELS[pool.state] ?? pool.state;
  const remainingCents = Math.max(0, pool.target_net_cents - pool.funded_net_cents);
  const parsedNet = parseDollarsToCents(pledgeDollars);
  const grossPreview = parsedNet !== null ? computeAfterburnerGrossChargeCents(parsedNet) : null;
  const canPledge =
    myPledge === null &&
    (pool.state === 'pledging' || (pool.state === 'active' && !pool.dissolve_at_cycle_end));
  const canWithdraw =
    myPledge !== null &&
    (WITHDRAWABLE_PLEDGE_STATES.has(myPledge.state) ||
      (myPledge.state === 'active' && !myPledge.cancel_at_period_end));

  return (
    <div className="server-boost-modal__card" data-testid="boost-modal-afterburner">
      <div className="server-boost-modal__pool-header">
        <span className="server-boost-modal__pool-title">
          <Flame size={15} aria-hidden="true" />
          {serverTierLabel(pool.target_tier)} Afterburner Pool
        </span>
        <span className="server-boost-modal__pill">{stateLabel}</span>
      </div>

      <p className="server-boost-modal__pool-stats">
        {formatPriceCents(pool.funded_net_cents)} / {formatPriceCents(pool.target_net_cents)} funded
        ({pct}%) · {pool.contributor_count}{' '}
        {pool.contributor_count === 1 ? 'contributor' : 'contributors'}
        {pool.current_cycle_end
          ? ` · Cycle ends ${new Date(pool.current_cycle_end).toLocaleDateString()}`
          : ''}
      </p>

      <progress
        className="server-boost-modal__progress"
        max={100}
        value={pct}
        aria-label="Afterburner pool funding progress"
      />

      {pool.dissolve_at_cycle_end && (
        <p className="server-boost-modal__muted">
          Scheduled to dissolve at the end of the current cycle.
        </p>
      )}

      {myPledge && (
        <div className="server-boost-modal__pledge-row" data-testid="boost-modal-my-pledge">
          <div>
            <div className="server-boost-modal__toggle-label">
              Your Pledge: {formatPriceCents(myPledge.pledge_net_cents)}/mo
            </div>
            <div className="server-boost-modal__muted">
              {formatPriceCents(myPledge.charge_gross_cents)} w/ card fee · {myPledge.state}
            </div>
          </div>
          {canWithdraw && (
            <button
              type="button"
              className="server-boost-modal__secondary-btn"
              disabled={busyAction !== null}
              onClick={onWithdraw}
            >
              {myPledge.state === 'active' ? 'Stop Renewal' : 'Withdraw Pledge'}
            </button>
          )}
        </div>
      )}

      {canPledge && (
        <div className="server-boost-modal__pledge-form" data-testid="boost-modal-pledge-form">
          <div className="server-boost-modal__pledge-presets">
            <label htmlFor="boost-modal-pledge-input" className="server-boost-modal__toggle-label">
              Monthly Pledge (USD)
            </label>
            <div className="server-boost-modal__preset-btns">
              <button
                type="button"
                className="server-boost-modal__secondary-btn"
                disabled={busyAction !== null}
                onClick={() => setPledgeDollars((pool.min_pledge_net_cents / 100).toFixed(2))}
              >
                Min ({formatPriceCents(pool.min_pledge_net_cents)})
              </button>
              {remainingCents >= pool.min_pledge_net_cents && (
                <button
                  type="button"
                  className="server-boost-modal__secondary-btn"
                  disabled={busyAction !== null}
                  onClick={() => setPledgeDollars((remainingCents / 100).toFixed(2))}
                >
                  Remaining ({formatPriceCents(remainingCents)})
                </button>
              )}
            </div>
          </div>
          <div className="server-boost-modal__pledge-submit">
            <input
              id="boost-modal-pledge-input"
              type="text"
              inputMode="decimal"
              className="server-boost-modal__input"
              value={pledgeDollars}
              disabled={busyAction !== null}
              onChange={(e) => setPledgeDollars(e.target.value)}
            />
            <button
              type="button"
              className="server-boost-modal__primary-btn"
              disabled={busyAction !== null || !launcherAvailable}
              onClick={onPledge}
            >
              {busyAction === 'pledge' ? 'Opening…' : 'Pledge with Card'}
            </button>
          </div>
          {!launcherAvailable && (
            <span className="server-boost-modal__muted">
              Billing launcher unavailable in this shell version.
            </span>
          )}
          <span className="server-boost-modal__muted">
            Min {formatPriceCents(pool.min_pledge_net_cents)} · Max{' '}
            {formatPriceCents(pool.target_net_cents)}
            {grossPreview !== null
              ? ` · Total incl. Stripe fee: ${formatPriceCents(grossPreview)}/mo`
              : ''}
          </span>
        </div>
      )}
    </div>
  );
};

const ServerBoostModal: React.FC<ServerBoostModalProps> = ({ isOpen, server, onClose }) => {
  const wsConnected = useChatStore((s) => s.isConnected);
  const [summary, setSummary] = useState<ServerBoostSummaryResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [pledgeDollars, setPledgeDollars] = useState('');
  const loadSeqRef = useRef(0);

  const serverId = server?.id ?? '';

  const loadSummary = useCallback(
    async (silent = false, reset = false) => {
      if (!serverId) return;
      const seq = ++loadSeqRef.current;
      const ctx = captureApiRequestContext();
      if (!silent) {
        if (reset) {
          setSummary(null);
          setPledgeDollars('');
        }
        setLoading(true);
        setError(null);
      }
      try {
        const res = await fetchServerBoostSummary(serverId, ctx);
        if (seq !== loadSeqRef.current || !apiRequestContextIsCurrent(ctx)) return;
        setSummary(res);
        syncServerStoreFromSummary(serverId, res);
        setPledgeDollars(
          (prev) =>
            prev ||
            (
              (res.afterburner_pool?.min_pledge_net_cents ?? res.min_pledge_net_cents) / 100
            ).toFixed(2)
        );
      } catch (err) {
        if (seq !== loadSeqRef.current || !apiRequestContextIsCurrent(ctx)) return;
        if (!silent) {
          setError(err instanceof Error ? err.message : 'Failed to load server boost details');
        }
      } finally {
        if (!silent && seq === loadSeqRef.current && apiRequestContextIsCurrent(ctx)) {
          setLoading(false);
        }
      }
    },
    [serverId]
  );

  useEffect(() => {
    if (!isOpen || !serverId) return;
    let active = true;
    void (async () => {
      if (active) {
        await loadSummary(false, true);
      }
    })();
    return () => {
      active = false;
      loadSeqRef.current += 1;
    };
  }, [isOpen, serverId, loadSummary]);

  useEffect(() => {
    if (!isOpen || !serverId) return;
    const ws = getWebSocketService();
    const unsubBoost = ws.on('server_boost_updated', (msg) => {
      if (msg.data.server_id === serverId) void loadSummary(true);
    });
    const unsubPool = ws.on('afterburner_pool_updated', (msg) => {
      if (msg.data.server_id === serverId) void loadSummary(true);
    });
    const unsubTier = ws.on('server_tier_changed', (msg) => {
      if (msg.data.server_id === serverId) void loadSummary(true);
    });
    return () => {
      unsubBoost();
      unsubPool();
      unsubTier();
    };
  }, [isOpen, serverId, loadSummary]);

  const handleToggleCredit = async (next: boolean) => {
    if (!serverId) return;
    const ctx = captureApiRequestContext();
    setBusyAction('credit');
    setError(null);
    try {
      await updateServerBoostCredit(serverId, next, ctx);
      if (!apiRequestContextIsCurrent(ctx)) return;
      setSummary((prev) => (prev ? { ...prev, show_booster_credit: next } : prev));
      void loadSummary(true);
    } catch (err) {
      if (!apiRequestContextIsCurrent(ctx)) return;
      setError(err instanceof Error ? err.message : 'Failed to update booster credit');
    } finally {
      if (apiRequestContextIsCurrent(ctx)) setBusyAction(null);
    }
  };

  const handlePledge = async () => {
    const pool = summary?.afterburner_pool;
    if (!serverId || !pool) return;
    const cents = parseDollarsToCents(pledgeDollars);
    if (cents === null || cents < pool.min_pledge_net_cents || cents > pool.target_net_cents) {
      setError(
        `Enter an amount between ${formatPriceCents(pool.min_pledge_net_cents)} and ${formatPriceCents(pool.target_net_cents)}.`
      );
      return;
    }
    const ctx = captureApiRequestContext();
    setBusyAction('pledge');
    setError(null);
    try {
      const session = await createAfterburnerPledge(serverId, pool.pool_id, cents, ctx);
      if (!apiRequestContextIsCurrent(ctx)) return;
      const outcome = await openBillingSheet('checkout', session.url);
      if (!apiRequestContextIsCurrent(ctx)) return;
      if (outcome === 'success' || outcome === 'returned' || outcome === 'already_subscribed') {
        await loadSummary(true);
      } else if (outcome === 'load_failed') {
        setError('Could not open the pledge checkout window.');
      } else if (outcome === 'busy') {
        setError('A billing window is already open.');
      }
    } catch (err) {
      if (!apiRequestContextIsCurrent(ctx)) return;
      setError(err instanceof Error ? err.message : 'Failed to start pledge checkout');
    } finally {
      if (apiRequestContextIsCurrent(ctx)) setBusyAction(null);
    }
  };

  const handleWithdraw = async () => {
    const pool = summary?.afterburner_pool;
    if (!serverId || !pool) return;
    const ctx = captureApiRequestContext();
    setBusyAction('withdraw');
    setError(null);
    try {
      await withdrawAfterburnerPledge(serverId, pool.pool_id, ctx);
      if (!apiRequestContextIsCurrent(ctx)) return;
      await loadSummary(true);
    } catch (err) {
      if (!apiRequestContextIsCurrent(ctx)) return;
      setError(err instanceof Error ? err.message : 'Failed to withdraw pledge');
    } finally {
      if (apiRequestContextIsCurrent(ctx)) setBusyAction(null);
    }
  };

  const handleOpenSettings = () => {
    if (!serverId) return;
    onClose();
    useSettingsOverlayStore.getState().openSettings('server', { serverId, section: 'boost' });
  };

  const launcherAvailable = isBillingLauncherAvailable();
  const tierPerks =
    summary && (summary.tier === 'mach1' || summary.tier === 'mach2' || summary.tier === 'mach3')
      ? TIER_HIGHLIGHTS[summary.tier as ServerBoostPlan]
      : null;

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Server Boost" width="medium">
      <div className="server-boost-modal" data-testid="server-boost-modal">
        {!wsConnected && (
          <div className="server-boost-modal__offline-cue" role="status">
            <span>Live updates paused while offline.</span>
            <button
              type="button"
              className="server-boost-modal__secondary-btn"
              onClick={() => void loadSummary(false)}
            >
              <RefreshCw size={12} aria-hidden="true" />
              Refresh
            </button>
          </div>
        )}

        {error && <ErrorBanner error={error} />}

        {loading && !summary ? (
          <div className="server-boost-modal__loading">
            <LoadingSpinner size="small" inline /> Loading boost details...
          </div>
        ) : summary ? (
          <>
            <div className="server-boost-modal__hero">
              <div className="server-boost-modal__hero-top">
                <span className="server-boost-modal__tier-name">
                  <Zap size={16} className="server-boost-modal__tier-icon" aria-hidden="true" />
                  {serverTierLabel(summary.tier)}
                </span>
                {summary.status && (
                  <span className="server-boost-modal__pill">{summary.status}</span>
                )}
              </div>
              <p className="server-boost-modal__muted">
                {sourceSubtitle(summary)}
                {summary.current_period_end
                  ? ` · ${summary.cancel_at_period_end ? 'Ends' : 'Renews'} ${new Date(summary.current_period_end).toLocaleDateString()}`
                  : ''}
              </p>
              {tierPerks && (
                <ul className="server-boost-modal__perks">
                  {tierPerks.map((perk) => (
                    <li key={perk}>
                      <Check size={13} aria-hidden="true" />
                      <span>{perk}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <BoosterAttributionCard
              summary={summary}
              busyAction={busyAction}
              onToggleCredit={(next) => void handleToggleCredit(next)}
            />

            {summary.afterburner_pool && (
              <AfterburnerPoolSection
                pool={summary.afterburner_pool}
                myPledge={summary.my_pledge}
                pledgeDollars={pledgeDollars}
                setPledgeDollars={setPledgeDollars}
                busyAction={busyAction}
                launcherAvailable={launcherAvailable}
                onPledge={() => void handlePledge()}
                onWithdraw={() => void handleWithdraw()}
              />
            )}

            {summary.tier === 'groundspeed' && !summary.afterburner_pool && (
              <div className="server-boost-modal__card" data-testid="boost-modal-unboosted">
                <p className="server-boost-modal__muted">
                  This server is currently on Groundspeed (Free) with no active boost or Afterburner
                  pool.
                </p>
              </div>
            )}

            {(summary.can_manage_boost || summary.can_initiate_afterburner) && (
              <div className="server-boost-modal__footer">
                <button
                  type="button"
                  className="server-boost-modal__secondary-btn"
                  onClick={handleOpenSettings}
                  data-testid="boost-modal-manage-settings"
                >
                  <Settings size={14} aria-hidden="true" />
                  Manage in Server Settings
                </button>
              </div>
            )}
          </>
        ) : null}
      </div>
    </Modal>
  );
};

export default ServerBoostModal;
