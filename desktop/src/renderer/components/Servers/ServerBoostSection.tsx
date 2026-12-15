import React, { useCallback, useEffect, useState } from 'react';
import ToggleSwitch from '../Settings/ToggleSwitch';
import LoadingSpinner from '../Auth/LoadingSpinner';
import {
  isBillingLauncherAvailable,
  openBillingSheet,
} from '../../services/system/billingLauncher';
import {
  cancelServerSubscription,
  createServerCheckoutSession,
  createServerPortalSession,
  fetchServerBillingStatus,
  fetchServerPlans,
  ServerBillingApiError,
  type BillingInterval,
  type ServerBillingStatusResponse,
  type ServerBoostPlan,
  type ServerPlanEntry,
  type ServerPlansResponse,
  type ServerSubscriptionStatus,
} from '../../services/system/serverBillingApi';
import { updateServer } from '../../services/system/serverUpdateApi';
import { useServerStore } from '../../stores/chat/serverStore';
import { serverEntitlementsFor } from '../../utils/policy/serverEntitlements';
import type { Server } from '../../types/server';

interface ServerBoostSectionProps {
  server: Server;
  isOwner: boolean;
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
    '250 emoji, animated icon & banner',
  ],
  mach2: ['1440p60 video floor', '512 MiB file uploads', 'Server Tag & 350 emoji'],
  mach3: ['4K60 video floor', '1 GiB file uploads', 'Server Tag & 500 emoji'],
};

function formatPriceCents(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function formatPeriodEndHint(sub: ServerSubscriptionStatus): string {
  if (!sub.current_period_end) {
    return '';
  }
  const verb = sub.cancel_at_period_end ? 'Ends' : 'Renews';
  return ` · ${verb} ${new Date(sub.current_period_end).toLocaleDateString()}`;
}

const ServerBoostSection: React.FC<ServerBoostSectionProps> = ({ server, isOwner }) => {
  const [status, setStatus] = useState<ServerBillingStatusResponse | null>(null);
  const [plans, setPlans] = useState<ServerPlansResponse | null>(null);
  const [interval, setInterval] = useState<BillingInterval>('month');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const s = await fetchServerBillingStatus(server.id);
      setStatus(s);
      if (s.can_setup_subscription) {
        const p = await fetchServerPlans();
        setPlans(p);
      } else {
        setPlans(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load server boost billing');
    } finally {
      setLoading(false);
    }
  }, [server.id]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleToggleDelegation = async (next: boolean) => {
    setBusyAction('toggle');
    setError(null);
    try {
      const res = await updateServer(server.id, {
        name: server.name,
        allow_role_subscription_management: next,
      });
      if (res.kind === 'ok') {
        useServerStore.getState().updateServer(server.id, {
          allow_role_subscription_management: next,
        });
        setStatus((prev) => (prev ? { ...prev, allow_role_subscription_management: next } : prev));
      } else if (res.kind === 'stepUp') {
        setError('Step-up MFA verification is required in General settings to change this toggle.');
      } else {
        setError(res.message);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update delegation setting');
    } finally {
      setBusyAction(null);
    }
  };

  const launcherAvailable = isBillingLauncherAvailable();

  const refreshAfterBilling = async () => {
    try {
      const refreshed = await fetchServerBillingStatus(server.id);
      setStatus(refreshed);
      useServerStore.getState().updateServer(server.id, {
        server_tier: refreshed.tier,
        allow_role_subscription_management: refreshed.allow_role_subscription_management,
      });
    } catch {
      // Best-effort refresh; live updates also arrive over WebSocket.
    }
  };

  const handleCheckout = async (plan: ServerBoostPlan) => {
    setBusyAction(`checkout:${plan}`);
    setError(null);
    try {
      const session = await createServerCheckoutSession(server.id, plan, interval);
      const outcome = await openBillingSheet('checkout', session.url);
      if (outcome === 'success' || outcome === 'returned' || outcome === 'already_subscribed') {
        await refreshAfterBilling();
      } else if (outcome === 'load_failed') {
        setError('Could not open the billing checkout window. Nothing was charged.');
      } else if (outcome === 'busy') {
        setError('A billing window is already open.');
      }
    } catch (err) {
      if (err instanceof ServerBillingApiError && err.mfaRequired) {
        setError('MFA verification is required for server billing changes.');
      } else {
        setError(err instanceof Error ? err.message : 'Failed to start checkout');
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handlePortal = async () => {
    setBusyAction('portal');
    setError(null);
    try {
      const session = await createServerPortalSession(server.id);
      const outcome = await openBillingSheet('portal', session.url);
      if (outcome === 'returned' || outcome === 'success') {
        await refreshAfterBilling();
      } else if (outcome === 'load_failed') {
        setError('Could not open the billing portal window.');
      } else if (outcome === 'busy') {
        setError('A billing window is already open.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to open billing portal');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancel = async () => {
    setBusyAction('cancel');
    setError(null);
    try {
      const updated = await cancelServerSubscription(server.id);
      setStatus((prev) => (prev ? { ...prev, subscription: updated } : prev));
      setConfirmCancel(false);
    } catch (err) {
      if (err instanceof ServerBillingApiError && err.mfaRequired) {
        setError('MFA verification is required to cancel the server subscription.');
      } else {
        setError(err instanceof Error ? err.message : 'Failed to cancel subscription');
      }
    } finally {
      setBusyAction(null);
    }
  };

  const currentTier = status?.tier ?? server.server_tier ?? 'groundspeed';
  const ent = serverEntitlementsFor(currentTier);
  const sub = status?.subscription ?? null;
  const filteredPlans: ServerPlanEntry[] =
    plans?.plans.filter((p) => p.interval === interval) ?? [];

  return (
    <div className="settings-section" id="section-server-boost">
      <h2 className="settings-section-title">Server Boost</h2>

      <div className="settings-row">
        <div className="settings-row-info">
          <span className="settings-row-label">
            Current Tier: {TIER_LABELS[currentTier] ?? currentTier}
          </span>
          <span className="settings-row-hint">
            Upload limit:{' '}
            {ent.maxUploadBytes === -1
              ? 'Unlimited'
              : `${Math.round(ent.maxUploadBytes / (1024 * 1024))} MiB`}{' '}
            · Emoji limit: {ent.maxCustomEmoji === -1 ? 'Unlimited' : ent.maxCustomEmoji}
            {ent.videoFloor ? ` · ${ent.videoFloor.height}p${ent.videoFloor.fps} video floor` : ''}
          </span>
        </div>
      </div>

      {error && (
        <div className="settings-error-banner" role="alert">
          {error}
        </div>
      )}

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
                    Active Subscription ({TIER_LABELS[sub.tier] ?? sub.tier})
                  </span>
                  <span className="settings-row-hint">
                    Status: {sub.status}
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
                  isMach1 && p.founders_unit_amount !== undefined
                    ? `${formatPriceCents(p.founders_unit_amount)}/${p.interval} (Founders 50% off, reg. ${formatPriceCents(p.unit_amount)})`
                    : `${formatPriceCents(p.unit_amount)}/${p.interval}`;
                return (
                  <div key={`${p.plan}-${p.interval}`} className="settings-row">
                    <div className="settings-row-info">
                      <span className="settings-row-label">
                        {TIER_LABELS[p.plan]} — {displayPrice}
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
                        : `Boost ${TIER_LABELS[p.plan]}`}
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {isOwner && (
            <div className="settings-row" id="section-role-subscription-delegation">
              <div className="settings-row-info">
                <span className="settings-row-label">Allow Role Subscription Management</span>
                <span className="settings-row-hint">
                  Allow members with the Manage Server Subscription permission to set up a Mach
                  boost for this server. Existing subscription billing remains payer-controlled.
                </span>
              </div>
              <ToggleSwitch
                checked={
                  status?.allow_role_subscription_management ??
                  Boolean(server.allow_role_subscription_management)
                }
                onChange={handleToggleDelegation}
                disabled={busyAction !== null}
              />
            </div>
          )}
        </>
      )}
    </div>
  );
};

export default ServerBoostSection;
