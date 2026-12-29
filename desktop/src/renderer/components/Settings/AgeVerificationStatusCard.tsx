import React, { useState } from 'react';
import { useAgeStatus } from '../../hooks/ui/useAgeStatus';
import { useAgeStatusStore, type AgeStatus } from '../../stores/auth/ageStatusStore';
import { useAuthStore } from '../../stores/auth/authStore';
import { useJurisdictionGateStore } from '../../stores/auth/jurisdictionGateStore';
import { submitAgeResync } from '../../services/system/ageClaim/ageClaimService';
import { AGE_REQUIREMENT_DISABLED_NOTICE } from '../../services/system/ageClaim/ssoAgeAssuranceService';
import {
  apiRequestContextIsCurrent,
  captureApiRequestContext,
} from '../../services/system/requestContext';
import './AgeVerificationStatusCard.css';

function formatRetryAfter(seconds?: number): string {
  if (seconds === undefined || seconds <= 0) {
    return 'Please try again later.';
  }
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.ceil((seconds % 3600) / 60);
  if (hours > 0) {
    return minutes > 0 ? `Try again in ${hours}h ${minutes}m.` : `Try again in ${hours}h.`;
  }
  return `Try again in ${minutes}m.`;
}

function formatSourceLabel(status: Extract<AgeStatus, { state: 'verified' }>): string {
  if (status.claimSource === 'assurance') {
    if (status.assuranceProvider === 'apple') return 'SSO Age Assurance (Apple)';
    if (status.assuranceProvider === 'google') return 'SSO Age Assurance (Google)';
    return 'SSO Age Assurance';
  }
  return 'Self-Attestation';
}

function formatStatusLabel(status: AgeStatus): string {
  if (status.state === 'loading') return 'Checking…';
  if (status.state === 'unverified') return 'Unverified';
  if (!status.validAge) return 'Disabled (under minimum age)';
  return status.nsfwAuth ? 'Verified (18+)' : 'Verified (16–17)';
}

function formatDisplayDate(raw?: string): string | null {
  if (!raw) return null;
  const ms = Date.parse(raw);
  if (Number.isNaN(ms)) return null;
  return new Date(ms).toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

const RESYNC_ERROR_COPY: Record<string, string> = {
  provider_mismatch:
    'Your account is linked to a different sign-in provider for age assurance. Please use your original provider.',
  provider_not_linked: 'No matching sign-in provider is linked to your account.',
  invalid_assurance_subject: 'The sign-in provider identity did not match your linked account.',
  stale_assurance_date: 'The age assurance timestamp is older than your current record.',
  invalid_signature: 'Your device key may have changed. Please sign in again and retry.',
  stale_key_version: 'Your device key rotated. Please try again.',
  unavailable: "Couldn't reach the server. Check your connection and try again.",
};

const AgeVerificationStatusCard: React.FC = () => {
  const status = useAgeStatus();
  const [resyncing, setResyncing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleResync = async (): Promise<void> => {
    if (resyncing) return;
    setResyncing(true);
    setNotice(null);
    setError(null);
    const context = captureApiRequestContext();

    try {
      const consume = globalThis.electron?.sso?.consumePendingAgeAssurance;
      const pending = typeof consume === 'function' ? await consume() : null;
      if (!apiRequestContextIsCurrent(context)) return;

      if (!pending) {
        await useAgeStatusStore.getState().fetchAgeStatus({ force: true });
        if (!apiRequestContextIsCurrent(context)) return;
        setNotice(
          'Status refreshed. To submit a new Apple or Google age assertion, sign in again with that provider.'
        );
        return;
      }

      const obligationLevel = useJurisdictionGateStore.getState().obligationLevel;
      const result = await submitAgeResync({
        signal: {
          kind: 'derived',
          validAge: pending.validAge,
          nsfwAuth: pending.nsfwAuth,
        },
        jurisdictionObligation: obligationLevel,
        obligationSources: ['sso'],
        assurance: {
          provider: pending.provider,
          assuredDate: pending.assuredDate,
          subHash: pending.subHash,
          ...(pending.parentalSupervision !== undefined
            ? { parentalSupervision: pending.parentalSupervision }
            : {}),
        },
      });
      if (!apiRequestContextIsCurrent(context)) return;

      if ((result.ok && !result.validAge) || (!result.ok && result.code === 'account_disabled')) {
        const { nuclearReset } = await import('../../services/system/resetService');
        if (!apiRequestContextIsCurrent(context)) return;
        useAgeStatusStore.getState().applyVerifiedClaim(false, false);
        useAuthStore.getState().setLoginNotice(AGE_REQUIREMENT_DISABLED_NOTICE);
        nuclearReset();
        return;
      }

      if (result.ok) {
        useAgeStatusStore.getState().applyVerifiedClaim(result.validAge, result.nsfwAuth, {
          ...(result.claimSource !== undefined ? { claimSource: result.claimSource } : {}),
          ...(result.assuranceProvider !== undefined
            ? { assuranceProvider: result.assuranceProvider }
            : {}),
          ...(result.assuredDate !== undefined ? { assuredDate: result.assuredDate } : {}),
          ...(result.lastChange !== undefined ? { lastChange: result.lastChange } : {}),
          ...(result.conflictFlag !== undefined ? { conflictFlag: result.conflictFlag } : {}),
          ...(result.jurisdictionObligation !== undefined
            ? { jurisdictionObligation: result.jurisdictionObligation }
            : {}),
        });
        setNotice(
          result.changed === false
            ? 'Your age verification is already up to date (no changes applied).'
            : 'Age verification synced and updated.'
        );
        return;
      }

      if (result.code === 'rate_limited') {
        setError(
          `Resync limit reached (3 per 24 hours). ${formatRetryAfter(result.retryAfterSeconds)}`
        );
        return;
      }

      setError(RESYNC_ERROR_COPY[result.code] ?? 'Could not resync age verification.');
    } catch {
      if (apiRequestContextIsCurrent(context)) {
        setError('Could not resync age verification. Please try again.');
      }
    } finally {
      if (apiRequestContextIsCurrent(context)) {
        setResyncing(false);
      }
    }
  };

  const assuredDateDisplay =
    status.state === 'verified' ? formatDisplayDate(status.assuredDate) : null;
  const lastChangeDisplay =
    status.state === 'verified' ? formatDisplayDate(status.lastChange) : null;

  return (
    <div className="age-status-card">
      <div className="age-status-card__header">
        <div>
          <h4 className="age-status-card__title">Age Verification Status</h4>
          <p className="age-status-card__subtitle">{formatStatusLabel(status)}</p>
        </div>
        <button
          type="button"
          className="age-status-card__resync-btn"
          disabled={resyncing}
          onClick={() => void handleResync()}
        >
          {resyncing ? 'Syncing…' : 'Resync Age Verification'}
        </button>
      </div>

      {status.state === 'verified' && (
        <dl className="age-status-card__details">
          <div className="age-status-card__detail">
            <dt>Source</dt>
            <dd>{formatSourceLabel(status)}</dd>
          </div>
          {assuredDateDisplay && (
            <div className="age-status-card__detail">
              <dt>Assured</dt>
              <dd>{assuredDateDisplay}</dd>
            </div>
          )}
          {lastChangeDisplay && (
            <div className="age-status-card__detail">
              <dt>Last synced</dt>
              <dd>{lastChangeDisplay}</dd>
            </div>
          )}
          {status.jurisdictionObligation !== undefined && (
            <div className="age-status-card__detail">
              <dt>Obligation level</dt>
              <dd>Level {status.jurisdictionObligation}</dd>
            </div>
          )}
        </dl>
      )}

      {status.state === 'verified' && status.conflictFlag === true && (
        <p className="age-status-card__conflict">
          A residency declaration conflict was recorded; the stricter obligation level applies.
        </p>
      )}

      {notice && <output className="age-status-card__notice">{notice}</output>}
      {error && (
        <p className="age-status-card__error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
};

export default AgeVerificationStatusCard;
