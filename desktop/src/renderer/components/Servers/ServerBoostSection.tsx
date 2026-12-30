import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Zap } from 'lucide-react';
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
  fetchServerBoostSummary,
  fetchServerPlans,
  ServerBillingApiError,
  updateServerBoostCredit,
  type AfterburnerStatusResponse,
  type BillingInterval,
  type ServerBillingStatusResponse,
  type ServerBoostPlan,
  type ServerBoostSummaryResponse,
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
import {
  checkServerYearSavesMonth,
  formatPriceCents,
  formatSlots,
  formatUploadCap,
  serverTierLabel,
  TIER_HIGHLIGHTS,
} from './serverBoostCopy';
import './ServerBoostSection.css';

/** Focus target for "See plans". */
export const SERVER_BOOST_PLANS_ID = 'section-server-boost-plans';

interface ServerBoostSectionProps {
  server: Server;
  isOwner: boolean;
  canManageBilling?: boolean;
  /** False for a viewer who may see the tier and perks, but not the plans or the pool. */
  showBilling?: boolean;
  /** The Perks card, shown between the current tier and the plans. */
  perks?: React.ReactNode;
}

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

async function loadBoostSummaryBestEffort(
  serverId: string,
  ctx: ApiRequestContext
): Promise<ServerBoostSummaryResponse | null> {
  try {
    const summary = await fetchServerBoostSummary(serverId, ctx);
    if (!apiRequestContextIsCurrent(ctx)) return null;
    return summary;
  } catch {
    return null;
  }
}

const ServerBoostPlanCard: React.FC<{
  entry: ServerPlanEntry;
  otherEntry: ServerPlanEntry | undefined;
  foundersActive: boolean;
  yearSavesMonth: boolean;
  busyAction: string | null;
  purchaseAvailable: boolean;
  launcherAvailable: boolean;
  onCheckout: (plan: ServerBoostPlan) => void;
}> = ({
  entry,
  otherEntry,
  foundersActive,
  yearSavesMonth,
  busyAction,
  purchaseAvailable,
  launcherAvailable,
  onCheckout,
}) => {
  const isMach1 = entry.plan === 'mach1';
  const regular = `${formatPriceCents(entry.unit_amount, entry.currency)}/${entry.interval}`;
  const foundersCents =
    foundersActive && entry.founders_unit_amount !== undefined
      ? entry.founders_unit_amount
      : undefined;

  const renderCompanionLine = (): React.ReactNode => {
    if (!otherEntry) return null;
    const otherCents =
      foundersActive && otherEntry.founders_unit_amount !== undefined
        ? otherEntry.founders_unit_amount
        : otherEntry.unit_amount;
    const prefix = otherEntry.interval === 'year' ? 'Yearly' : 'Monthly';
    const note = otherEntry.interval === 'year' && yearSavesMonth ? ' · 1 month free' : '';
    return (
      <p className="server-boost-plan-card__alt-price">
        {prefix}: {formatPriceCents(otherCents, otherEntry.currency)}/{otherEntry.interval}
        {note}
      </p>
    );
  };

  return (
    <div className="server-boost-plan-card" data-testid={`server-boost-plan-${entry.plan}`}>
      <div className="server-boost-plan-card__head">
        <h3 className="server-boost-plan-card__name">{serverTierLabel(entry.plan)}</h3>
        {isMach1 && entry.trial_days > 0 && (
          <span className="server-boost-plan-card__badge">{entry.trial_days}-day free trial</span>
        )}
      </div>

      <div className="server-boost-plan-card__price-block">
        <div className="server-boost-plan-card__price-main">
          {foundersCents !== undefined ? (
            <>
              <s className="server-boost-plan-card__regular">{regular}</s>
              <span className="server-boost-plan-card__amount">
                {formatPriceCents(foundersCents, entry.currency)}/{entry.interval}
              </span>
              <span className="server-boost-plan-card__founders-badge">Founders 50% off</span>
            </>
          ) : (
            <span className="server-boost-plan-card__amount">{regular}</span>
          )}
        </div>
        {renderCompanionLine()}
      </div>

      <ul className="server-boost-plan-card__perks">
        {TIER_HIGHLIGHTS[entry.plan].map((perk) => (
          <li key={perk}>
            <Check size={14} aria-hidden="true" />
            <span>{perk}</span>
          </li>
        ))}
      </ul>

      <button
        type="button"
        className="server-settings-submit-btn server-boost-plan-card__cta"
        disabled={busyAction !== null || !purchaseAvailable || !launcherAvailable}
        onClick={() => onCheckout(entry.plan)}
      >
        {busyAction === `checkout:${entry.plan}`
          ? 'Opening...'
          : `Boost ${serverTierLabel(entry.plan)}`}
      </button>
    </div>
  );
};

const CurrentTierCard: React.FC<{ tier: NonNullable<Server['server_tier']> }> = ({ tier }) => {
  const ent = serverEntitlementsFor(tier);
  return (
    <div className="settings-section" id="section-server-boost">
      <h2 className="settings-section-title">
        {tier === 'selfhost' ? 'Server Perks' : 'Server Boost'}
      </h2>

      <div className="server-boost-status-card" data-testid="server-boost-status-card">
        <div className="server-boost-status-header">
          <div className="server-boost-status-info">
            <span className="server-boost-status-title">
              <Zap size={16} className="server-boost-status-icon" aria-hidden="true" />
              Current Tier: {serverTierLabel(tier)}
            </span>
            <span className="settings-row-hint">
              Upload limit: {formatUploadCap(ent.maxUploadBytes)}
              {ent.videoFloor
                ? ` · ${ent.videoFloor.height}p${ent.videoFloor.fps} video floor`
                : ''}
            </span>
          </div>
        </div>
        <div className="server-boost-entitlement-pills">
          <span className="server-boost-pill">
            {formatSlots(ent.maxCustomEmoji, 'emoji slots')}
          </span>
          <span className="server-boost-pill">{formatSlots(ent.maxStickers, 'stickers')}</span>
          <span className="server-boost-pill">
            {formatSlots(ent.maxSoundboards, 'soundboard sounds')}
          </span>
          {ent.allowAnimatedIcon && (
            <span className="server-boost-pill">Animated icon &amp; banner</span>
          )}
          {ent.allowServerTag && (
            <span className="server-boost-pill">Server Tag &amp; Custom Invite Link</span>
          )}
        </div>
      </div>
    </div>
  );
};

const ServerBoostSection: React.FC<ServerBoostSectionProps> = ({
  server,
  isOwner,
  canManageBilling = true,
  showBilling = true,
  perks,
}) => {
  const [status, setStatus] = useState<ServerBillingStatusResponse | null>(null);
  const [plans, setPlans] = useState<ServerPlansResponse | null>(null);
  const [afterburner, setAfterburner] = useState<AfterburnerStatusResponse | null>(null);
  const [boostSummary, setBoostSummary] = useState<ServerBoostSummaryResponse | null>(null);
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

      const sub = billing.status?.subscription;
      if (sub?.is_payer && (sub.source === 'stripe' || sub.source === 'bundle_slot')) {
        const summary = await loadBoostSummaryBestEffort(server.id, ctx);
        if (!apiRequestContextIsCurrent(ctx)) return;
        setBoostSummary(summary);
      } else {
        setBoostSummary(null);
      }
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
    if (!showBilling) return;
    let active = true;
    void (async () => {
      if (active) {
        await loadData();
      }
    })();
    return () => {
      active = false;
    };
  }, [loadData, showBilling]);

  const refreshAfterBilling = useCallback(async () => {
    const ctx = captureApiRequestContext();
    let refreshedSub: ServerSubscriptionStatus | null = null;
    let billingRefreshed = false;
    if (canManageBilling) {
      try {
        const refreshed = await fetchServerBillingStatus(server.id, ctx);
        if (!apiRequestContextIsCurrent(ctx)) return;
        setStatus(refreshed);
        refreshedSub = refreshed.subscription;
        billingRefreshed = true;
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
    if (
      refreshedSub?.is_payer &&
      (refreshedSub.source === 'stripe' || refreshedSub.source === 'bundle_slot')
    ) {
      const summary = await loadBoostSummaryBestEffort(server.id, ctx);
      if (summary && apiRequestContextIsCurrent(ctx)) {
        setBoostSummary(summary);
      }
    } else if (billingRefreshed) {
      setBoostSummary(null);
    }
  }, [canManageBilling, server.id]);

  useEffect(() => {
    if (!showBilling) return;
    const ws = getWebSocketService();
    const unsubPool = ws.on('afterburner_pool_updated', (msg) => {
      if (msg.data.server_id === server.id) {
        void refreshAfterBilling();
      }
    });
    const unsubBoost = ws.on('server_boost_updated', (msg) => {
      if (msg.data.server_id === server.id) {
        void refreshAfterBilling();
      }
    });
    return () => {
      unsubPool();
      unsubBoost();
    };
  }, [refreshAfterBilling, server.id, showBilling]);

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

  const handleToggleBoosterCredit = async (next: boolean) => {
    const ctx = captureApiRequestContext();
    setBusyAction('credit');
    setError(null);
    try {
      await updateServerBoostCredit(server.id, next, ctx);
      if (!apiRequestContextIsCurrent(ctx)) return;
      setBoostSummary((prev) => (prev ? { ...prev, show_booster_credit: next } : prev));
    } catch (err) {
      if (!apiRequestContextIsCurrent(ctx)) return;
      setError(err instanceof Error ? err.message : 'Failed to update booster credit visibility');
    } finally {
      if (apiRequestContextIsCurrent(ctx)) {
        setBusyAction(null);
      }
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
          intro: `Confirm your identity to start checkout for ${serverTierLabel(plan)}.`,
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

  // The section can outlive the billing grant. A verification left open must not.
  if (!showBilling && pendingStepUp !== null) setPendingStepUp(null);

  const launcherAvailable = isBillingLauncherAvailable();
  const currentTier = server.server_tier ?? status?.tier ?? 'groundspeed';
  const delegationChecked =
    server.allow_role_subscription_management ??
    status?.allow_role_subscription_management ??
    false;
  const sub = status?.subscription ?? null;
  const otherInterval: BillingInterval = interval === 'month' ? 'year' : 'month';
  const filteredPlans: ServerPlanEntry[] =
    plans?.plans.filter((p) => p.interval === interval) ?? [];
  const yearSavesMonth = checkServerYearSavesMonth(plans);

  return (
    <>
      <CurrentTierCard tier={currentTier} />

      {perks}

      {showBilling && (
        <div ref={sectionRef} tabIndex={-1} className="settings-section" id={SERVER_BOOST_PLANS_ID}>
          <h2 className="settings-section-title">
            {canManageBilling ? 'Plans and Afterburner' : 'Afterburner'}
          </h2>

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
                        Active Subscription ({serverTierLabel(sub.tier)})
                      </span>
                      <span className="settings-row-hint">
                        Status: {sub.status}
                        {sub.source === 'bundle_slot'
                          ? " · Included with a member's bundle plan"
                          : ''}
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
                  {boostSummary?.can_toggle_credit && (
                    <div className="settings-row">
                      <div className="settings-row-info">
                        <span id="booster-credit-toggle-label" className="settings-row-label">
                          Show my name as server booster
                        </span>
                        <span className="settings-row-hint">
                          Display your name and avatar on this server&apos;s boost card.
                        </span>
                      </div>
                      <ToggleSwitch
                        checked={boostSummary.show_booster_credit}
                        onChange={(next) => void handleToggleBoosterCredit(next)}
                        disabled={busyAction !== null}
                        ariaLabelledBy="booster-credit-toggle-label"
                      />
                    </div>
                  )}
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

              {status?.can_setup_subscription && (
                <div className="server-boost-picker" data-testid="server-boost-plans">
                  {!launcherAvailable && (
                    <div className="settings-row">
                      <span className="settings-row-hint">
                        Billing launcher unavailable in this shell version.
                      </span>
                    </div>
                  )}
                  <div className="server-boost-picker-header">
                    <span className="settings-row-label">Choose a Mach Tier</span>
                    <fieldset className="server-boost-interval-group" aria-label="Billing interval">
                      <button
                        type="button"
                        className={`server-boost-interval-btn${interval === 'month' ? ' active' : ''}`}
                        aria-pressed={interval === 'month'}
                        onClick={() => setInterval('month')}
                      >
                        Monthly
                      </button>
                      <button
                        type="button"
                        className={`server-boost-interval-btn${interval === 'year' ? ' active' : ''}`}
                        aria-pressed={interval === 'year'}
                        onClick={() => setInterval('year')}
                      >
                        <span>Yearly</span>
                        {yearSavesMonth && (
                          <span className="server-boost-save-badge">1 month free</span>
                        )}
                      </button>
                    </fieldset>
                  </div>

                  <div className="server-boost-plan-grid">
                    {filteredPlans.map((p) => (
                      <ServerBoostPlanCard
                        key={`${p.plan}-${p.interval}`}
                        entry={p}
                        otherEntry={plans?.plans.find(
                          (other) => other.plan === p.plan && other.interval === otherInterval
                        )}
                        foundersActive={plans?.founders.active === true}
                        yearSavesMonth={yearSavesMonth}
                        busyAction={busyAction}
                        purchaseAvailable={plans?.purchase_available === true}
                        launcherAvailable={launcherAvailable}
                        onCheckout={(plan) => void handleCheckout(plan)}
                      />
                    ))}
                  </div>

                  {plans?.founders.active && (
                    <p className="server-boost-founders-note">
                      Founders rate: 50% off for as long as the boost stays active.
                    </p>
                  )}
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
                tierLabel={serverTierLabel}
                formatCents={(cents) => formatPriceCents(cents)}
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
        </div>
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
    </>
  );
};

export default ServerBoostSection;
