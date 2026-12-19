import { createStore } from '../../utils/runtime/createStore';
import {
  apiFetchInContext,
  apiRequestContextIsCurrent,
  captureApiRequestContext,
} from '../../services/system/requestContext';
import { safeJson } from '../../services/system/apiClient';

/**
 * Shared durable age-verification status store (#442 / #1763).
 *
 * Reads GET /api/v1/age/status once per session (fenced by ApiRequestContext
 * and monotonic generation), updates immediately when submitSignedAgeClaim
 * succeeds, and fails closed to 'unverified' on any network/parse error.
 * Never persists or stores DOB/age values.
 */
export type AgeStatus =
  | { state: 'loading' }
  | { state: 'unverified' }
  | { state: 'verified'; validAge: boolean; nsfwAuth: boolean };

interface AgeStatusResponse {
  verified?: boolean;
  valid_age?: boolean;
  nsfw_auth?: boolean;
}

interface AgeStatusState {
  status: AgeStatus;
  fetched: boolean;
  fetchAgeStatus: () => Promise<void>;
  applyVerifiedClaim: (validAge: boolean, nsfwAuth: boolean) => void;
  reset: () => void;
}

let ageStatusGeneration = 0;
let inFlightAgeStatusFetch: Promise<void> | null = null;

export const useAgeStatusStore = createStore<AgeStatusState>()((set) => ({
  status: { state: 'loading' },
  fetched: false,

  fetchAgeStatus: async () => {
    if (inFlightAgeStatusFetch) return inFlightAgeStatusFetch;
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

  applyVerifiedClaim: (validAge: boolean, nsfwAuth: boolean) => {
    ageStatusGeneration += 1;
    inFlightAgeStatusFetch = null;
    set({
      status: { state: 'verified', validAge, nsfwAuth },
      fetched: true,
    });
  },

  reset: () => {
    ageStatusGeneration += 1;
    inFlightAgeStatusFetch = null;
    set({ status: { state: 'loading' }, fetched: false });
  },
}));
