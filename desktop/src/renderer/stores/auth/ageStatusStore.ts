import { createStore } from '../../utils/runtime/createStore';
import {
  apiFetchInContext,
  apiRequestContextIsCurrent,
  captureApiRequestContext,
} from '../../services/system/requestContext';
import { safeJson } from '../../services/system/apiClient';
import type { AgeAssuranceProvider, AgeClaimKind, ObligationLevel } from '../../../shared/age';

/**
 * Shared durable age-verification status store (#442 / #1763 / #598).
 *
 * Reads GET /api/v1/age/status once per session (fenced by ApiRequestContext
 * and monotonic generation), updates immediately when submitSignedAgeClaim or
 * submitAgeResync succeeds, and fails closed to 'unverified' on any network/parse
 * error. Never persists or stores DOB/age values.
 */
export interface AgeStatusMetadata {
  claimSource?: AgeClaimKind;
  assuranceProvider?: AgeAssuranceProvider;
  assuredDate?: string;
  lastChange?: string;
  conflictFlag?: boolean;
  jurisdictionObligation?: ObligationLevel;
}

export type AgeStatus =
  | { state: 'loading' }
  | { state: 'unverified' }
  | ({ state: 'verified'; validAge: boolean; nsfwAuth: boolean } & AgeStatusMetadata);

interface AgeStatusResponse {
  verified?: boolean;
  valid_age?: boolean;
  nsfw_auth?: boolean;
  claim_source?: unknown;
  assurance_provider?: unknown;
  assured_date?: unknown;
  last_change?: unknown;
  conflict_flag?: unknown;
  jurisdiction_obligation?: unknown;
}

function parseClaimSource(raw: unknown): AgeClaimKind | undefined {
  return raw === 'assurance' || raw === 'attestation' ? raw : undefined;
}

function parseAssuranceProvider(raw: unknown): AgeAssuranceProvider | undefined {
  return raw === 'apple' || raw === 'google' ? raw : undefined;
}

function parseObligationLevel(raw: unknown): ObligationLevel | undefined {
  return raw === 0 || raw === 1 || raw === 2 ? raw : undefined;
}

function extractMetadata(data: AgeStatusResponse): AgeStatusMetadata {
  const claimSource = parseClaimSource(data.claim_source);
  const assuranceProvider = parseAssuranceProvider(data.assurance_provider);
  const assuredDate = typeof data.assured_date === 'string' ? data.assured_date : undefined;
  const lastChange = typeof data.last_change === 'string' ? data.last_change : undefined;
  const conflictFlag = typeof data.conflict_flag === 'boolean' ? data.conflict_flag : undefined;
  const jurisdictionObligation = parseObligationLevel(data.jurisdiction_obligation);
  return {
    ...(claimSource !== undefined ? { claimSource } : {}),
    ...(assuranceProvider !== undefined ? { assuranceProvider } : {}),
    ...(assuredDate !== undefined ? { assuredDate } : {}),
    ...(lastChange !== undefined ? { lastChange } : {}),
    ...(conflictFlag !== undefined ? { conflictFlag } : {}),
    ...(jurisdictionObligation !== undefined ? { jurisdictionObligation } : {}),
  };
}

interface AgeStatusState {
  status: AgeStatus;
  fetched: boolean;
  fetchAgeStatus: (options?: { force?: boolean }) => Promise<void>;
  applyVerifiedClaim: (validAge: boolean, nsfwAuth: boolean, meta?: AgeStatusMetadata) => void;
  reset: () => void;
}

let ageStatusGeneration = 0;
let inFlightAgeStatusFetch: Promise<void> | null = null;

export const useAgeStatusStore = createStore<AgeStatusState>()((set) => ({
  status: { state: 'loading' },
  fetched: false,

  fetchAgeStatus: async (options) => {
    if (!options?.force && inFlightAgeStatusFetch) return inFlightAgeStatusFetch;
    const gen = ++ageStatusGeneration;
    const context = captureApiRequestContext();
    const run = (async () => {
      let next: AgeStatus = { state: 'unverified' };
      try {
        const res = await apiFetchInContext('/api/v1/age/status', {}, context);
        if (res.ok) {
          const data = await safeJson<AgeStatusResponse>(res);
          if (data?.verified === true) {
            next = {
              state: 'verified',
              validAge: data.valid_age === true,
              nsfwAuth: data.nsfw_auth === true,
              ...extractMetadata(data),
            };
          }
        }
      } catch {
        // Network / parse / context-abort error -> fail closed ('unverified').
      }
      if (gen !== ageStatusGeneration || !apiRequestContextIsCurrent(context)) return;
      set({ status: next, fetched: true });
    })();
    const wrapped = run.finally(() => {
      if (inFlightAgeStatusFetch === wrapped) {
        inFlightAgeStatusFetch = null;
      }
    });
    inFlightAgeStatusFetch = wrapped;
    return wrapped;
  },

  applyVerifiedClaim: (validAge, nsfwAuth, meta) => {
    ageStatusGeneration += 1;
    inFlightAgeStatusFetch = null;
    set({
      status: {
        state: 'verified',
        validAge,
        nsfwAuth,
        ...meta,
      },
      fetched: true,
    });
  },

  reset: () => {
    ageStatusGeneration += 1;
    inFlightAgeStatusFetch = null;
    set({ status: { state: 'loading' }, fetched: false });
  },
}));
