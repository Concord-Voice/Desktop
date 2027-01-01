/**
 * Non-persisted leaf store tracking server-reported account recovery state (#606).
 *
 * Deliberately holds no persistence middleware and never touches Web Storage or
 * IndexedDB: recovery/cooldown state is session-ephemeral and authoritative on
 * the server.
 */
import { createStore } from '../../utils/runtime/createStore';

function toHttpOrigin(apiBase: string): string | null {
  try {
    const parsed = new URL(apiBase);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

interface AccountRecoveryState {
  inRecovery: boolean;
  cooldownUntil: string | null;
  detectedOrigin: string | null;
  markInRecovery: (apiBase: string) => void;
  setPostRecoveryCooldown: (until: string) => void;
  clearRecoveryState: () => void;
}

export const useAccountRecoveryStore = createStore<AccountRecoveryState>()((set) => ({
  inRecovery: false,
  cooldownUntil: null,
  detectedOrigin: null,

  markInRecovery: (apiBase) =>
    set({
      inRecovery: true,
      detectedOrigin: toHttpOrigin(apiBase),
    }),

  setPostRecoveryCooldown: (until) =>
    set({
      cooldownUntil: until,
    }),

  clearRecoveryState: () =>
    set({
      inRecovery: false,
      cooldownUntil: null,
      detectedOrigin: null,
    }),
}));
