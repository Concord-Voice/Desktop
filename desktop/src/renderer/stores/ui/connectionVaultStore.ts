import { create } from 'zustand';
import type { ConnectionVaultDescriptor } from '../../../shared/connectionVault';

export type DeviceVaultMode = 'awaiting_choice' | 'restore_sync' | 'start_fresh';

export type ConnectionVaultStatus =
  | 'awaiting_choice'
  | 'start_fresh'
  | 'idle'
  | 'syncing'
  | 'synced'
  | 'conflict'
  | 'error'
  | 'unavailable';

export type PendingTransitionFrom = 'awaiting_choice' | 'start_fresh' | null;

export interface ConnectionVaultState {
  deviceMode: DeviceVaultMode;
  optedIn: boolean;
  status: ConnectionVaultStatus;
  remoteVersion: number;
  lastSyncedAt: string | null;
  entries: readonly ConnectionVaultDescriptor[];
  conflictRemoteEntries: readonly ConnectionVaultDescriptor[] | null;
  conflictRemoteVersion: number | null;
  pendingTransitionFrom: PendingTransitionFrom;
  errorMessage: string | null;
  infoMessage: string | null;

  setDeviceMode: (mode: DeviceVaultMode, status?: ConnectionVaultStatus) => void;
  setStatus: (
    status: ConnectionVaultStatus,
    errorMessage?: string | null,
    infoMessage?: string | null
  ) => void;
  applySynced: (
    entries: readonly ConnectionVaultDescriptor[],
    version: number,
    updatedAt: string | null,
    infoMessage?: string | null
  ) => void;
  applyConflict: (
    remoteEntries: readonly ConnectionVaultDescriptor[],
    remoteVersion: number,
    message?: string,
    pendingTransitionFrom?: PendingTransitionFrom
  ) => void;
  enterStartFresh: (infoMessage?: string | null) => void;
  enterAwaitingChoice: () => void;
  clearRemoteKeepMode: (infoMessage?: string | null) => void;
  reset: () => void;
}

export const DEVICE_MODE_STORAGE_PREFIX = 'cv_connection_vault_device_mode:';
export const LEGACY_OPT_IN_STORAGE_PREFIX = 'cv_connection_vault_opt_in:';

function deviceModeKey(serviceUuid: string, userId: string): string {
  return `${DEVICE_MODE_STORAGE_PREFIX}${serviceUuid}:${userId}`;
}

/**
 * Reads the persisted device-local vault mode for `(serviceUuid, userId)`.
 * Missing or corrupt values fail closed to `'awaiting_choice'`.
 * Performs a one-way read migration from legacy #91 opt-in key when absent.
 */
export function readDeviceVaultMode(serviceUuid: string, userId: string): DeviceVaultMode {
  try {
    const raw = globalThis.localStorage?.getItem(deviceModeKey(serviceUuid, userId));
    if (raw === 'restore_sync' || raw === 'start_fresh') {
      return raw;
    }
    if (raw !== null && raw !== undefined) {
      return 'awaiting_choice';
    }
    if (globalThis.localStorage?.getItem(`${LEGACY_OPT_IN_STORAGE_PREFIX}${userId}`) === '1') {
      return 'restore_sync';
    }
    return 'awaiting_choice';
  } catch {
    return 'awaiting_choice';
  }
}

/**
 * Persists the device-local vault mode for `(serviceUuid, userId)`.
 * Always removes the legacy #91 opt-in key so it can never override a later
 * `'start_fresh'` decision on this device.
 */
export function writeDeviceVaultMode(
  serviceUuid: string,
  userId: string,
  mode: DeviceVaultMode
): boolean {
  let persisted = false;
  const key = deviceModeKey(serviceUuid, userId);
  try {
    if (mode === 'restore_sync' || mode === 'start_fresh') {
      globalThis.localStorage?.setItem(key, mode);
    } else {
      globalThis.localStorage?.removeItem(key);
    }
    persisted = true;
  } catch {
    persisted = false;
    // Best effort: drop any stale restore_sync so a restart fails closed to awaiting_choice.
    if (mode === 'start_fresh') {
      try {
        globalThis.localStorage?.removeItem(key);
      } catch {
        /* storage fully unavailable; session gate still applies */
      }
    }
  }
  try {
    globalThis.localStorage?.removeItem(`${LEGACY_OPT_IN_STORAGE_PREFIX}${userId}`);
  } catch {
    /* ignore storage unavailability */
  }
  return persisted;
}

const INITIAL_STATE = {
  deviceMode: 'awaiting_choice' as DeviceVaultMode,
  optedIn: false,
  status: 'awaiting_choice' as ConnectionVaultStatus,
  remoteVersion: 0,
  lastSyncedAt: null as string | null,
  entries: [] as readonly ConnectionVaultDescriptor[],
  conflictRemoteEntries: null as readonly ConnectionVaultDescriptor[] | null,
  conflictRemoteVersion: null as number | null,
  pendingTransitionFrom: null as PendingTransitionFrom,
  errorMessage: null as string | null,
  infoMessage: null as string | null,
};

function defaultStatusForMode(mode: DeviceVaultMode): ConnectionVaultStatus {
  if (mode === 'restore_sync') return 'idle';
  return mode;
}

export const useConnectionVaultStore = create<ConnectionVaultState>()((set) => ({
  ...INITIAL_STATE,

  setDeviceMode: (mode, status) =>
    set({
      deviceMode: mode,
      optedIn: mode === 'restore_sync',
      status: status ?? defaultStatusForMode(mode),
    }),
  setStatus: (status, errorMessage = null, infoMessage = null) =>
    set({ status, errorMessage, infoMessage }),
  applySynced: (entries, version, updatedAt, infoMessage = null) =>
    set({
      deviceMode: 'restore_sync',
      optedIn: true,
      entries,
      remoteVersion: version,
      lastSyncedAt: updatedAt,
      status: 'synced',
      conflictRemoteEntries: null,
      conflictRemoteVersion: null,
      pendingTransitionFrom: null,
      errorMessage: null,
      infoMessage,
    }),
  applyConflict: (remoteEntries, remoteVersion, message, pendingTransitionFrom = null) =>
    set({
      status: 'conflict',
      conflictRemoteEntries: remoteEntries,
      conflictRemoteVersion: remoteVersion,
      pendingTransitionFrom,
      infoMessage: null,
      errorMessage:
        message ??
        'Another device updated your cloud connection backup. Choose how to resolve the conflict.',
    }),
  enterStartFresh: (infoMessage = null) =>
    set({
      deviceMode: 'start_fresh',
      optedIn: false,
      status: 'start_fresh',
      remoteVersion: 0,
      lastSyncedAt: null,
      entries: [],
      conflictRemoteEntries: null,
      conflictRemoteVersion: null,
      pendingTransitionFrom: null,
      errorMessage: null,
      infoMessage,
    }),
  enterAwaitingChoice: () => set({ ...INITIAL_STATE }),
  clearRemoteKeepMode: (infoMessage = null) =>
    set({
      entries: [],
      remoteVersion: 0,
      lastSyncedAt: null,
      conflictRemoteEntries: null,
      conflictRemoteVersion: null,
      pendingTransitionFrom: null,
      status: 'idle',
      errorMessage: null,
      infoMessage,
    }),
  reset: () => set({ ...INITIAL_STATE }),
}));
