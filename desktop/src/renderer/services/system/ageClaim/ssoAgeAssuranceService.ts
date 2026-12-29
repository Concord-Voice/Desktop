// Post-SSO age-assurance consumer and submitter (Desktop#50).
//
// Consumes the single-use derived assurance payload from main once the session,
// E2EE device key, and user id are ready, submits it through submitSignedAgeClaim
// (keeping age-claim/v1 canonical bytes untouched), and either updates ageStatusStore
// or runs the terminal underage disablement teardown. Never persists raw signals.
import type { PendingSSOAgeAssurance } from '../../../../shared/sso';
import { useAgeStatusStore } from '../../../stores/auth/ageStatusStore';
import { useAuthStore } from '../../../stores/auth/authStore';
import {
  apiRequestContextIsCurrent,
  captureApiRequestContext,
  type ApiRequestContext,
} from '../requestContext';
import { submitSignedAgeClaim, type AgeClaimResult } from './ageClaimService';
import type { ObligationLevel } from '../../../../shared/age';

export type SSOAgeAssuranceOutcome = 'verified' | 'disabled' | 'no_signal' | 'failed';

export const AGE_REQUIREMENT_DISABLED_NOTICE =
  "Your account has been disabled because it did not meet Concord's minimum age requirement. If you believe this is a mistake, please contact support to request a review.";

// `invalid_signature` is intentionally excluded: silent E2EE device-key
// re-initialization cannot run without the user's passphrase, so a stale
// device key degrades cleanly to interactive DOB attestation in NsfwContentGate.
const RETRYABLE_CODES = new Set([
  'unavailable',
  'stale_key_version',
  'replayed_nonce',
  'stale_timestamp',
]);

const DEFAULT_RETRY_DELAY_MS = 250;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function submitWithSingleRetry(
  pending: PendingSSOAgeAssurance,
  context: ApiRequestContext,
  retryDelayMs: number,
  jurisdictionObligation?: ObligationLevel
): Promise<AgeClaimResult | null> {
  const input = {
    signal: {
      kind: 'derived' as const,
      validAge: pending.validAge,
      nsfwAuth: pending.nsfwAuth,
    },
    ...(jurisdictionObligation !== undefined ? { jurisdictionObligation } : {}),
    assurance: {
      provider: pending.provider,
      assuredDate: pending.assuredDate,
      subHash: pending.subHash,
      ...(pending.parentalSupervision !== undefined
        ? { parentalSupervision: pending.parentalSupervision }
        : {}),
    },
  };

  let result = await submitSignedAgeClaim(input);
  if (!apiRequestContextIsCurrent(context)) return null;

  if (!result.ok && RETRYABLE_CODES.has(result.code)) {
    if (retryDelayMs > 0) await delay(retryDelayMs);
    if (!apiRequestContextIsCurrent(context)) return null;
    result = await submitSignedAgeClaim(input);
    if (!apiRequestContextIsCurrent(context)) return null;
  }

  return result;
}

async function handleAccountDisabled(context: ApiRequestContext): Promise<void> {
  if (!apiRequestContextIsCurrent(context)) return;
  const { nuclearReset } = await import('../resetService');
  if (!apiRequestContextIsCurrent(context)) return;
  useAgeStatusStore.getState().applyVerifiedClaim(false, false);
  // Stage the login notice BEFORE nuclearReset() so AuthFlow routes straight to
  // hosted-login without flashing connection-select. clearAccessToken() preserves it.
  useAuthStore.getState().setLoginNotice(AGE_REQUIREMENT_DISABLED_NOTICE);
  nuclearReset();
}

export async function submitPendingSSOAgeAssurance(options?: {
  retryDelayMs?: number;
  jurisdictionObligation?: ObligationLevel;
}): Promise<SSOAgeAssuranceOutcome> {
  const consume = globalThis.electron?.sso?.consumePendingAgeAssurance;
  if (typeof consume !== 'function') {
    return 'no_signal';
  }

  const context = captureApiRequestContext();
  let pending: PendingSSOAgeAssurance | null;
  try {
    pending = await consume();
  } catch {
    return 'failed';
  }

  if (!pending) {
    return 'no_signal';
  }
  if (!apiRequestContextIsCurrent(context)) {
    return 'failed';
  }

  const retryDelayMs = options?.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  const result = await submitWithSingleRetry(
    pending,
    context,
    retryDelayMs,
    options?.jurisdictionObligation
  );
  if (!result || !apiRequestContextIsCurrent(context)) {
    return 'failed';
  }

  if ((result.ok && !result.validAge) || (!result.ok && result.code === 'account_disabled')) {
    await handleAccountDisabled(context);
    return 'disabled';
  }

  if (result.ok) {
    useAgeStatusStore.getState().applyVerifiedClaim(true, result.nsfwAuth, {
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
    return 'verified';
  }
  // Any non-disable error (exhausted retries or non-disable 403) degrades cleanly
  // to 'unverified' DOB attestation without disrupting the user's session.
  return 'failed';
}
