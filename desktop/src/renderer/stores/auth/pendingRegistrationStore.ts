import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { wrapStore } from '../../utils/runtime/createStore';
import { getApiBase } from '../../services/system/runtimeServerBase';
import { normalizeTokenOrigin } from './authStore';

export interface PendingRegistrationResponse {
  pending_id: string;
  email: string;
  expires_at: string;
  code_expires_at: string;
}

export interface ResendResponse {
  code_expires_at: string;
  resends_remaining: number;
}

export interface PendingRegistrationOriginOptions {
  apiBase?: string;
  registrationNonce?: string | null;
}

interface PendingRegistrationState {
  pendingId: string | null;
  email: string | null;
  expiresAt: string | null;
  codeExpiresAt: string | null;
  resendsRemaining: number;
  lastResendAt: string | null;
  /** Canonical HTTP(S) origin that issued `pendingId`, or null. */
  apiBase: string | null;
  /** Main-issued registration staging nonce bound to this pending signup. */
  registrationNonce: string | null;

  setPending: (
    data: PendingRegistrationResponse,
    options?: PendingRegistrationOriginOptions
  ) => void;
  updateAfterResend: (resp: ResendResponse) => void;
  updateEmail: (newEmail: string, codeExpiresAt: string) => void;
  clearPending: () => void;
  isExpired: () => boolean;
  matchesOrigin: (apiBase?: string) => boolean;
}

const MAX_RESENDS = 4;
const PENDING_REGISTRATION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export function isValidPendingRegistrationId(value: unknown): value is string {
  return typeof value === 'string' && PENDING_REGISTRATION_ID_RE.test(value);
}

const EMPTY_PENDING_STATE = {
  pendingId: null,
  email: null,
  expiresAt: null,
  codeExpiresAt: null,
  resendsRemaining: MAX_RESENDS,
  lastResendAt: null,
  apiBase: null,
  registrationNonce: null,
};

export const usePendingRegistrationStore = wrapStore(
  create<PendingRegistrationState>()(
    persist(
      (set, get) => ({
        ...EMPTY_PENDING_STATE,

        setPending: (data, options) => {
          const origin = normalizeTokenOrigin(options?.apiBase ?? getApiBase());
          if (!origin || !isValidPendingRegistrationId(data.pending_id)) {
            set({ ...EMPTY_PENDING_STATE });
            return;
          }
          set({
            pendingId: data.pending_id,
            email: data.email,
            expiresAt: data.expires_at,
            codeExpiresAt: data.code_expires_at,
            resendsRemaining: MAX_RESENDS,
            lastResendAt: null,
            apiBase: origin,
            registrationNonce: options?.registrationNonce ?? null,
          });
        },

        updateAfterResend: (resp) =>
          set({
            codeExpiresAt: resp.code_expires_at,
            resendsRemaining: resp.resends_remaining,
            lastResendAt: new Date().toISOString(),
          }),

        updateEmail: (newEmail, codeExpiresAt) =>
          set({
            email: newEmail,
            codeExpiresAt,
            resendsRemaining: MAX_RESENDS,
            lastResendAt: null,
          }),

        clearPending: () => set({ ...EMPTY_PENDING_STATE }),

        isExpired: () => {
          const { expiresAt } = get();
          if (!expiresAt) return false;
          return new Date(expiresAt).getTime() < Date.now();
        },

        matchesOrigin: (apiBase = getApiBase()) => {
          const storedOrigin = normalizeTokenOrigin(get().apiBase);
          const currentOrigin = normalizeTokenOrigin(apiBase);
          return storedOrigin !== null && currentOrigin !== null && storedOrigin === currentOrigin;
        },
      }),
      {
        name: 'concord-pending-registration',
        storage: createJSONStorage(() => sessionStorage),
        onRehydrateStorage: () => (state) => {
          if (!state?.pendingId) return;
          if (
            !isValidPendingRegistrationId(state.pendingId) ||
            !state.apiBase ||
            !state.matchesOrigin(getApiBase())
          ) {
            state.clearPending();
          }
        },
      }
    )
  )
);
