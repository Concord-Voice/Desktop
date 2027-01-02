import { create } from 'zustand';
import type { ConnectionVaultDescriptor } from '../../../shared/connectionVault';

export type ConnectionVaultStatus =
  'disabled' | 'idle' | 'syncing' | 'synced' | 'conflict' | 'error' | 'unavailable';

export interface ConnectionVaultState {
  optedIn: boolean;
  status: ConnectionVaultStatus;
  remoteVersion: number;
  lastSyncedAt: string | null;
  entries: readonly ConnectionVaultDescriptor[];
  conflictRemoteEntries: readonly ConnectionVaultDescriptor[] | null;
  conflictRemoteVersion: number | null;
  errorMessage: string | null;

  setOptedIn: (optedIn: boolean) => void;
  setStatus: (status: ConnectionVaultStatus, errorMessage?: string | null) => void;
  applySynced: (
    entries: readonly ConnectionVaultDescriptor[],
    version: number,
    updatedAt: string | null
  ) => void;
  applyConflict: (
    remoteEntries: readonly ConnectionVaultDescriptor[],
    remoteVersion: number,
    message?: string
  ) => void;
  clearRemote: (status?: ConnectionVaultStatus) => void;
  reset: () => void;
}

const OPT_IN_STORAGE_PREFIX = 'cv_connection_vault_opt_in:';

export function readVaultOptInPreference(userId: string): boolean {
  try {
    return globalThis.localStorage?.getItem(`${OPT_IN_STORAGE_PREFIX}${userId}`) === '1';
  } catch {
    return false;
  }
}

export function writeVaultOptInPreference(userId: string, optedIn: boolean): void {
  try {
    const key = `${OPT_IN_STORAGE_PREFIX}${userId}`;
    if (optedIn) {
      globalThis.localStorage?.setItem(key, '1');
    } else {
      globalThis.localStorage?.removeItem(key);
    }
  } catch {
    /* ignore storage unavailability */
  }
}

const INITIAL_STATE = {
  optedIn: false,
  status: 'disabled' as ConnectionVaultStatus,
  remoteVersion: 0,
  lastSyncedAt: null as string | null,
  entries: [] as readonly ConnectionVaultDescriptor[],
  conflictRemoteEntries: null as readonly ConnectionVaultDescriptor[] | null,
  conflictRemoteVersion: null as number | null,
  errorMessage: null as string | null,
};

export const useConnectionVaultStore = create<ConnectionVaultState>()((set) => ({
  ...INITIAL_STATE,

  setOptedIn: (optedIn) => set({ optedIn }),
  setStatus: (status, errorMessage = null) => set({ status, errorMessage }),
  applySynced: (entries, version, updatedAt) =>
    set({
      entries,
      remoteVersion: version,
      lastSyncedAt: updatedAt,
      status: 'synced',
      conflictRemoteEntries: null,
      conflictRemoteVersion: null,
      errorMessage: null,
    }),
  applyConflict: (remoteEntries, remoteVersion, message) =>
    set({
      status: 'conflict',
      conflictRemoteEntries: remoteEntries,
      conflictRemoteVersion: remoteVersion,
      errorMessage:
        message ??
        'Another device updated your cloud connection backup. Choose how to resolve the conflict.',
    }),
  clearRemote: (status = 'disabled') =>
    set({
      optedIn: false,
      status,
      remoteVersion: 0,
      lastSyncedAt: null,
      entries: [],
      conflictRemoteEntries: null,
      conflictRemoteVersion: null,
      errorMessage: null,
    }),
  reset: () => set({ ...INITIAL_STATE }),
}));
