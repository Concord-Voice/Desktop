import React, { useCallback, useEffect, useRef, useState } from 'react';
import ToggleSwitch from '../Settings/ToggleSwitch';
import ErrorBanner from '../Settings/ErrorBanner';
import LoadingSpinner from '../Auth/LoadingSpinner';
import DangerousActionStepUpDialog, {
  type DangerousActionSendResult,
} from '../Auth/DangerousActionStepUpDialog';
import type { StepUpPurpose } from '../Auth/stepUpPurpose';
import type { StepUpFactorRefusal } from '../../hooks/auth/useStepUpFactor';
import {
  isBillingLauncherAvailable,
  openBillingSheet,
} from '../../services/system/billingLauncher';
import {
  cancelServerSubscription,
  createServerCheckoutSession,
  createServerPortalSession,
  fetchAfterburnerStatus,
  fetchServerBillingStatus,
  fetchServerPlans,
  ServerBillingApiError,
  type AfterburnerStatusResponse,
  type BillingInterval,
  type ServerBillingStatusResponse,
  type ServerBoostPlan,
  type ServerPlanEntry,
  type ServerPlansResponse,
  type ServerSubscriptionStatus,
} from '../../services/system/serverBillingApi';
import { getWebSocketService } from '../../services/messaging/websocketService';
import AfterburnerPoolPanel from './AfterburnerPoolPanel';
import {
  apiRequestContextIsCurrent,
  captureApiRequestContext,
  isAbortError,
  type ApiRequestContext,
} from '../../services/system/requestContext';
import { adaptDangerousActionRefusal } from '../../services/system/stepUpRouteAdapters';
import { resendServerUpdate, updateServer } from '../../services/system/serverUpdateApi';
import { useServerStore } from '../../stores/chat/serverStore';
import { serverEntitlementsFor } from '../../utils/policy/serverEntitlements';
import type { Server } from '../../types/server';

interface ServerBoostSectionProps {
  server: Server;
  isOwner: boolean;
  canManageBilling?: boolean;
}

const TIER_LABELS: Record<string, string> = {
  groundspeed: 'Groundspeed (Free)',
  mach1: 'Mach 1',
  mach2: 'Mach 2',
  mach3: 'Mach 3',
  selfhost: 'Self-Hosted',
};

const TIER_HIGHLIGHTS: Record<ServerBoostPlan, string[]> = {
  mach1: [
    '1080p60 video floor & studio audio',
    '256 MiB file uploads',
    'Animated server icon & banner',
  ],
  mach2: [
    '1440p60 video floor & studio audio',
    '512 MiB file uploads',
    'Server Tag, Vanity Invite & animated icon/banner',
  ],
  mach3: [
    '4K60 video floor & studio audio',
    '1 GiB file uploads',
    'Server Tag, Vanity Invite & animated icon/banner',
  ],
};

interface PendingStepUp {
  purpose: StepUpPurpose;
  seed: StepUpFactorRefusal;
  capture: ApiRequestContext;
  intro: string;
  primaryLabel: string;
  busyLabel: string;
  send: (mfaCode: string | undefined, ctx: ApiRequestContext) => Promise<DangerousActionSendResult>;
  onSuccess: () => void;
}

function tierLabel(tier: string): string {
  return Object.hasOwn(TIER_LABELS, tier) ? TIER_LABELS[tier] : tier;
}

function formatPriceCents(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function formatUploadCap(bytes: number): string {
  if (bytes === -1) return 'Unlimited';
  if (bytes >= 1024 * 1024 * 1024) {
    return `${Math.round(bytes / (1024 * 1024 * 1024))} GiB`;
  }
  return `${Math.round(bytes / (1024 * 1024))} MiB`;
}

function formatPeriodEndHint(sub: ServerSubscriptionStatus): string {
  if (!sub.current_period_end) {
    return '';
  }
  const verb = sub.cancel_at_period_end ? 'Ends' : 'Renews';
  return ` · ${verb} ${new Date(sub.current_period_end).toLocaleDateString()}`;
}

function billingStepUpSeed(err: unknown): StepUpFactorRefusal | null {
  if (!(err instanceof ServerBillingApiError)) {
    return null;
  }
  const refusal = adaptDangerousActionRefusal(err.status, err.rawBody);
  if (refusal === null) {
    return null;
  }
  return refusal.kind === 'enrollmentRequired' || refusal.kind === 'mfaRequired' ? refusal : null;
}

function describeBillingFailure(status: number, body: unknown): string {
  if (body && typeof body === 'object' && 'error' in body && typeof body.error === 'string') {
    return body.error;
  }
  return `Request failed (${status})`;
}

async function loadDirectBilling(
  serverId: string,
  canManageBilling: boolean,
  ctx: ApiRequestContext
): Promise<{ status: ServerBillingStatusResponse | null; plans: ServerPlansResponse | null }> {
  if (!canManageBilling) return { status: null, plans: null };
  try {
    const s = await fetchServerBillingStatus(serverId, ctx);
    if (!apiRequestContextIsCurrent(ctx)) return { status: null, plans: null };
    useServerStore.getState().updateServer(serverId, {
      server_tier: s.tier,
      allow_role_subscription_management: s.allow_role_subscription_management,
      ...(typeof s.allow_afterburner === 'boolean'
        ? { allow_afterburner: s.allow_afterburner }
        : {}),
    });
    const p = s.can_setup_subscription ? await fetchServerPlans() : null;
    return { status: s, plans: p };
  } catch (err) {
    if (err instanceof ServerBillingApiError && err.status === 403) {
      return { status: null, plans: null };
    }
    throw err;
  }
}

async function loadAfterburnerSection(
  serverId: string,
  ctx: ApiRequestContext
): Promise<AfterburnerStatusResponse | null> {
  try {
    const ab = await fetchAfterburnerStatus(serverId, ctx);
    if (!apiRequestContextIsCurrent(ctx)) return null;
    useServerStore.getState().updateServer(serverId, { allow_afterburner: ab.allow_afterburner });
    return ab;
  } catch {
    return null;
  }
}

const ServerBoostSection: React.FC<ServerBoostSectionProps> = ({
  server,
  isOwner,
  canManageBilling = true,
}) => {
  const [status, setStatus] = useState<ServerBillingStatusResponse | null>(null);
  const [plans, setPlans] = useState<ServerPlansResponse | null>(null);
  const [afterburner, setAfterburner] = useState<AfterburnerStatusResponse | null>(null);
  const [interval, setInterval] = useState<BillingInterval>('month');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [pendingStepUp, setPendingStepUp] = useState<PendingStepUp | null>(null);
  const sectionRef = useRef<HTMLDivElement>(null);

  const loadData = useCallback(async () => {
    const ctx = captureApiRequestContext();
    setLoading(true);
    setError(null);
    try {
      const billing = await loadDirectBilling(server.id, canManageBilling, ctx);
      if (!apiRequestContextIsCurrent(ctx)) return;
      setStatus(billing.status);
      setPlans(billing.plans);

      const ab = await loadAfterburnerSection(server.id, ctx);
      if (!apiRequestContextIsCurrent(ctx)) return;
      setAfterburner(ab);
    } catch (err) {
      if (!apiRequestContextIsCurrent(ctx)) return;
      setError(err instanceof Error ? err.message : 'Failed to load server boost billing');
    } finally {
      if (apiRequestContextIsCurrent(ctx)) {
        setLoading(false);
      }
    }
  }, [canManageBilling, server.id]);

  useEffect(() => {
    let active = true;
    void (async () => {
      if (active) {
        await loadData();
      }
    })();
    return () => {
      active = false;
    };
  }, [loadData]);

  const refreshAfterBilling = useCallback(async () => {
    const ctx = captureApiRequestContext();
    if (canManageBilling) {
      try {
        const refreshed = await fetchServerBillingStatus(server.id, ctx);
        if (!apiRequestContextIsCurrent(ctx)) return;
        setStatus(refreshed);
        useServerStore.getState().updateServer(server.id, {
          server_tier: refreshed.tier,
          allow_role_subscription_management: refreshed.allow_role_subscription_management,
          ...(typeof refreshed.allow_afterburner === 'boolean'
            ? { allow_afterburner: refreshed.allow_afterburner }
            : {}),
        });
      } catch {
        // Best-effort refresh; live updates also arrive over WebSocket.
      }
    }
    try {
      const ab = await fetchAfterburnerStatus(server.id, ctx);
      if (!apiRequestContextIsCurrent(ctx)) return;
      setAfterburner(ab);
      useServerStore.getState().updateServer(server.id, {
        allow_afterburner: ab.allow_afterburner,
      });
    } catch {
      // Best-effort refresh; live updates also arrive over WebSocket.
    }
  }, [canManageBilling, server.id]);

  useEffect(() => {
    const ws = getWebSocketService();
    return ws.on('afterburner_pool_updated', (msg) => {
      if (msg.data.server_id === server.id) {
        void refreshAfterBilling();
      }
    });
  }, [refreshAfterBilling, server.id]);

  const launchBillingUrl = async (kind: 'checkout' | 'portal', url: string) => {
    const outcome = await openBillingSheet(kind, url);
    if (outcome === 'success' || outcome === 'returned' || outcome === 'already_subscribed') {
      await refreshAfterBilling();
    } else if (outcome === 'load_failed') {
      setError(
        kind === 'checkout'
          ? 'Could not open the billing checkout window. Nothing was charged.'
          : 'Could not open the billing portal window.'
      );
    } else if (outcome === 'busy') {
      setError('A billing window is already open.');
    }
  };

  const handleToggleDelegation = async (next: boolean) => {
    const ctx = captureApiRequestContext();
    const body = { name: server.name, allow_role_subscription_management: next };
    setBusyAction('toggle');
    setError(null);
    try {
      const res = await updateServer(server.id, body);
      if (!apiRequestContextIsCurrent(ctx)) return;
      if (res.kind === 'ok') {
        useServerStore.getState().updateServer(server.id, {
          allow_role_subscription_management: next,
        });
        setStatus((prev) => (prev ? { ...prev, allow_role_subscription_management: next } : prev));
        return;
      }
      if (res.kind === 'stepUp') {
        setPendingStepUp({
          purpose: 'servers.update',
          seed: res.refusal,
          capture: res.context,
          intro: 'Confirm your identity to update role subscription delegation for this server.',
          primaryLabel: 'Save Setting',
          busyLabel: 'Saving…',
          send: async (mfaCode, stepCtx) => {
            const r = await resendServerUpdate(server.id, body, mfaCode, stepCtx);
            return r.kind === 'ok'
              ? { kind: 'ok' }
              : { kind: 'refused', status: r.status, body: r.body };
          },
          onSuccess: () => {
            useServerStore.getState().updateServer(server.id, {
              allow_role_subscription_management: next,
            });
            setStatus((prev) =>
              prev ? { ...prev, allow_role_subscription_management: next } : prev
            );
            setPendingStepUp(null);
          },
        });
        return;
      }
      setError(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update delegation setting');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCheckout = async (plan: ServerBoostPlan) => {
    const ctx = captureApiRequestContext();
    setBusyAction(`checkout:${plan}`);
    setError(null);
    try {
      const session = await createServerCheckoutSession(server.id, plan, interval, undefined, ctx);
      if (!apiRequestContextIsCurrent(ctx)) return;
      await launchBillingUrl('checkout', session.url);
    } catch (err) {
      const seed = billingStepUpSeed(err);
      if (seed && apiRequestContextIsCurrent(ctx)) {
        let verifiedUrl = '';
        setPendingStepUp({
          purpose: 'servers.billing_checkout',
          seed,
          capture: ctx,
          intro: `Confirm your identity to start checkout for ${tierLabel(plan)}.`,
          primaryLabel: 'Continue to Checkout',
          busyLabel: 'Starting…',
          send: async (mfaCode, stepCtx) => {
            try {
              const s = await createServerCheckoutSession(
                server.id,
                plan,
                interval,
                mfaCode,
                stepCtx
              );
              verifiedUrl = s.url;
              return { kind: 'ok' };
            } catch (e) {
              if (isAbortError(e)) {
                return { kind: 'aborted' };
              }
              return e instanceof ServerBillingApiError
                ? { kind: 'refused', status: e.status, body: e.rawBody }
                : { kind: 'transport' };
            }
          },
          onSuccess: () => {
            setPendingStepUp(null);
            if (verifiedUrl) void launchBillingUrl('checkout', verifiedUrl);
          },
        });
      } else {
        setError(err instanceof Error ? err.message : 'Failed to start checkout');
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handlePortal = async () => {
    const ctx = captureApiRequestContext();
    setBusyAction('portal');
    setError(null);
    try {
      const session = await createServerPortalSession(server.id, ctx);
      if (!apiRequestContextIsCurrent(ctx)) return;
      await launchBillingUrl('portal', session.url);
    } catch (err) {
      if (!apiRequestContextIsCurrent(ctx)) return;
      setError(err instanceof Error ? err.message : 'Failed to open billing portal');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancel = async () => {
    const ctx = captureApiRequestContext();
    setBusyAction('cancel');
    setError(null);
    try {
      const updated = await cancelServerSubscription(server.id, undefined, ctx);
      if (!apiRequestContextIsCurrent(ctx)) return;
      setStatus((prev) => (prev ? { ...prev, subscription: updated } : prev));
      setConfirmCancel(false);
    } catch (err) {
      const seed = billingStepUpSeed(err);
      if (seed && apiRequestContextIsCurrent(ctx)) {
        let canceledSub: ServerSubscriptionStatus | null = null;
        setPendingStepUp({
          purpose: 'servers.billing_cancel',
          seed,
          capture: ctx,
          intro: 'Confirm your identity to cancel this server subscription at period end.',
          primaryLabel: 'Confirm Cancel',
          busyLabel: 'Canceling…',
          send: async (mfaCode, stepCtx) => {
            try {
              canceledSub = await cancelServerSubscription(server.id, mfaCode, stepCtx);
              return { kind: 'ok' };
            } catch (e) {
              if (isAbortError(e)) {
                return { kind: 'aborted' };
              }
              return e instanceof ServerBillingApiError
                ? { kind: 'refused', status: e.status, body: e.rawBody }
                : { kind: 'transport' };
            }
          },
          onSuccess: () => {
            setStatus((prev) => (prev ? { ...prev, subscription: canceledSub } : prev));
            setConfirmCancel(false);
            setPendingStepUp(null);
          },
        });
      } else {
        setError(err instanceof Error ? err.message : 'Failed to cancel subscription');
      }
    } finally {
      setBusyAction(null);
    }
  };

  const launcherAvailable = isBillingLauncherAvailable();
  const currentTier = server.server_tier ?? status?.tier ?? 'groundspeed';
  const delegationChecked =
    server.allow_role_subscription_management ??
    status?.allow_role_subscription_management ??
    false;
  const ent = serverEntitlementsFor(currentTier);
  const sub = status?.subscription ?? null;
  const filteredPlans: ServerPlanEntry[] =
    plans?.plans.filter((p) => p.interval === interval) ?? [];

  return (
    <div ref={sectionRef} className="settings-section" id="section-server-boost">
      <h2 className="settings-section-title">Server Boost</h2>

      <div className="settings-row">
        <div className="settings-row-info">
          <span className="settings-row-label">Current Tier: {tierLabel(currentTier)}</span>
          <span className="settings-row-hint">
            Upload limit: {formatUploadCap(ent.maxUploadBytes)}
            {ent.videoFloor ? ` · ${ent.videoFloor.height}p${ent.videoFloor.fps} video floor` : ''}
          </span>
        </div>
      </div>

      {error && <ErrorBanner error={error} />}

      {loading ? (
        <div className="settings-loading-row">
          <LoadingSpinner size="small" inline /> Loading server boost status...
        </div>
      ) : (
        <>
          {sub && (
            <div className="settings-card" data-testid="server-active-subscription">
              <div className="settings-row">
                <div className="settings-row-info">
                  <span className="settings-row-label">
                    Active Subscription ({tierLabel(sub.tier)})
                  </span>
                  <span className="settings-row-hint">
                    Status: {sub.status}
                    {sub.source === 'bundle_slot' ? " · Included with a member's bundle plan" : ''}
                    {sub.source === 'afterburner' ? ' · Funded by Afterburner pool' : ''}
                    {formatPeriodEndHint(sub)}
                    {sub.cancel_at_period_end ? ' · Cancels at period end' : ''}
                  </span>
                </div>
                <div className="server-settings-actions">
                  {sub.is_payer && sub.can_open_portal && launcherAvailable && (
                    <button
                      type="button"
                      className="server-settings-submit-btn"
                      disabled={busyAction !== null}
                      onClick={handlePortal}
                    >
                      Manage Billing
                    </button>
                  )}
                  {sub.can_cancel_at_period_end && !confirmCancel && (
                    <button
                      type="button"
                      className="invite-copy-btn"
                      disabled={busyAction !== null}
                      onClick={() => setConfirmCancel(true)}
                    >
                      Cancel at Period End
                    </button>
                  )}
                </div>
              </div>
              {confirmCancel && (
                <div className="settings-row">
                  <span className="settings-row-hint">
                    This stops renewal at the end of the current billing period.
                  </span>
                  <div className="server-settings-actions">
                    <button
                      type="button"
                      className="server-settings-submit-btn"
                      disabled={busyAction !== null}
                      onClick={handleCancel}
                    >
                      Confirm Cancel
                    </button>
                    <button
                      type="button"
                      className="invite-copy-btn"
                      disabled={busyAction !== null}
                      onClick={() => setConfirmCancel(false)}
                    >
                      Keep Boost
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {!sub && status?.can_setup_subscription && (
            <div data-testid="server-boost-plans">
              {!launcherAvailable && (
                <div className="settings-row">
                  <span className="settings-row-hint">
                    Billing launcher unavailable in this shell version.
                  </span>
                </div>
              )}
              <div className="settings-row">
                <span className="settings-row-label">Choose a Mach Tier</span>
                <fieldset className="server-settings-actions" aria-label="Billing interval">
                  <button
                    type="button"
                    className={
                      interval === 'month' ? 'server-settings-submit-btn' : 'invite-copy-btn'
                    }
                    onClick={() => setInterval('month')}
                  >
                    Monthly
                  </button>
                  <button
                    type="button"
                    className={
                      interval === 'year' ? 'server-settings-submit-btn' : 'invite-copy-btn'
                    }
                    onClick={() => setInterval('year')}
                  >
                    Yearly
                  </button>
                </fieldset>
              </div>

              {filteredPlans.map((p) => {
                const isMach1 = p.plan === 'mach1';
                const displayPrice =
                  p.founders_unit_amount !== undefined
                    ? `${formatPriceCents(p.founders_unit_amount)}/${p.interval} (Founders 50% off, reg. ${formatPriceCents(p.unit_amount)})`
                    : `${formatPriceCents(p.unit_amount)}/${p.interval}`;
                return (
                  <div key={`${p.plan}-${p.interval}`} className="settings-row">
                    <div className="settings-row-info">
                      <span className="settings-row-label">
                        {tierLabel(p.plan)} — {displayPrice}
                        {isMach1 && p.trial_days > 0 ? ` · ${p.trial_days}-day free trial` : ''}
                      </span>
                      <span className="settings-row-hint">
                        {TIER_HIGHLIGHTS[p.plan].join(' · ')}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="server-settings-submit-btn"
                      disabled={
                        busyAction !== null || !plans?.purchase_available || !launcherAvailable
                      }
                      onClick={() => handleCheckout(p.plan)}
                    >
                      {busyAction === `checkout:${p.plan}`
                        ? 'Opening...'
                        : `Boost ${tierLabel(p.plan)}`}
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {isOwner && (
            <div className="settings-row" id="section-role-subscription-delegation">
              <div className="settings-row-info">
                <span id="delegation-toggle-label" className="settings-row-label">
                  Allow Role Subscription Management
                </span>
                <span className="settings-row-hint">
                  Allow members with the Manage Server Subscription permission to set up a Mach
                  boost for this server. Existing subscription billing remains payer-controlled.
                </span>
              </div>
              <ToggleSwitch
                checked={delegationChecked}
                onChange={handleToggleDelegation}
                disabled={busyAction !== null}
                ariaLabelledBy="delegation-toggle-label"
              />
            </div>
          )}

          <AfterburnerPoolPanel
            server={server}
            isOwner={isOwner}
            hasNonAfterburnerSub={Boolean(sub && sub.source !== 'afterburner')}
            afterburner={afterburner}
            busyAction={busyAction}
            setBusyAction={setBusyAction}
            setError={setError}
            launcherAvailable={launcherAvailable}
            tierLabel={tierLabel}
            formatCents={formatPriceCents}
            stepUpSeedFromError={billingStepUpSeed}
            errorStatusBody={(err) =>
              err instanceof ServerBillingApiError
                ? { status: err.status, rawBody: err.rawBody }
                : null
            }
            onRequestStepUp={(req) =>
              setPendingStepUp({
                ...req,
                onSuccess: () => {
                  setPendingStepUp(null);
                  req.onSuccess();
                },
              })
            }
            onRefresh={refreshAfterBilling}
          />
        </>
      )}

      {pendingStepUp && (
        <DangerousActionStepUpDialog
          isOpen={true}
          purpose={pendingStepUp.purpose}
          seed={pendingStepUp.seed}
          capture={pendingStepUp.capture}
          intro={pendingStepUp.intro}
          primaryLabel={pendingStepUp.primaryLabel}
          busyLabel={pendingStepUp.busyLabel}
          send={pendingStepUp.send}
          describeFailure={describeBillingFailure}
          onSuccess={pendingStepUp.onSuccess}
          onClose={() => setPendingStepUp(null)}
          focusFallback={() => sectionRef.current}
        />
      )}
    </div>
  );
};

export default ServerBoostSection;
