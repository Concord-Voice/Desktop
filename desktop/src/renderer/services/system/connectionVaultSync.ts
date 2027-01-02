import { SAAS_SERVICE_ID } from '../../../shared/connectionIdentity';
import {
  mergeVaultSnapshots,
  padVaultPlaintext,
  unpadAndParseVaultPlaintext,
  type ConnectionVaultDescriptor,
  type ConnectionVaultDocumentV1,
} from '../../../shared/connectionVault';
import { e2eeService } from '../e2ee/e2eeService';
import { useUserStore } from '../../stores/auth/userStore';
import { useClientConfigStore } from '../../stores/ui/clientConfigStore';
import {
  readDeviceVaultMode,
  useConnectionVaultStore,
  writeDeviceVaultMode,
  type DeviceVaultMode,
} from '../../stores/ui/connectionVaultStore';
import { apiFetch } from './apiClient';
import { bootConnection } from './bootConnection';
import {
  isHydrationLifecycleCurrent,
  type HydrationLifecycleGuard,
} from './postLoginHydrationLifecycle';

export const CONNECTION_VAULT_ENDPOINT = '/api/v1/users/me/connection-vault';
export const CONNECTION_VAULT_RESPONSE_KEY = 'connection_vault';

const CONNECTION_VAULT_MAX_ENCRYPTED_DATA_BYTES = 196_608;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export interface VaultOwnerContext {
  readonly userId: string;
  readonly serviceUuid: string;
}

export interface VaultRow {
  readonly encrypted_data: string;
  readonly version: number;
  readonly updated_at: string;
}

export type VaultAccessKind = 'read' | 'write' | 'delete';

type RemoteReadResult =
  | { readonly kind: 'absent' }
  | { readonly kind: 'present'; readonly row: VaultRow }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'error' };

export type VaultRotationPayload = { encrypted_data?: string; expected_version: number };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 2147483647;
}

function parseVaultRow(value: unknown): VaultRow | null {
  if (!isRecord(value)) return null;
  const { encrypted_data: encryptedData, version, updated_at: updatedAt } = value;
  if (
    typeof encryptedData !== 'string' ||
    encryptedData.length === 0 ||
    encryptedData.length > CONNECTION_VAULT_MAX_ENCRYPTED_DATA_BYTES ||
    !isPositiveInteger(version) ||
    typeof updatedAt !== 'string' ||
    Number.isNaN(Date.parse(updatedAt))
  ) {
    return null;
  }
  return { encrypted_data: encryptedData, version, updated_at: updatedAt };
}

function isValidUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

function isBootContextSaas(): boolean {
  const boot = bootConnection();
  if (boot.mode === 'legacy') return true;
  if (boot.mode !== 'connection') return false;
  return boot.identity.kind === 'saas' && boot.identity.serviceId === SAAS_SERVICE_ID;
}

function hasLiveEntries(entries: readonly ConnectionVaultDescriptor[]): boolean {
  return entries.some((entry) => !entry.deletedAt);
}

/**
 * Resolves the trusted CVNet vault owner context. Returns null for self-hosted
 * connections, missing capabilities, missing service UUID, or uninitialized E2EE.
 */
export function resolveVaultContext(): VaultOwnerContext | null {
  if (!isBootContextSaas()) return null;
  const configState = useClientConfigStore.getState();
  if (configState.serverCapabilities?.features.connectionVaultSync !== true) return null;
  const descriptor = configState.serviceDescriptor;
  if (descriptor?.service.instanceType !== 'saas') return null;
  const serviceUuid = descriptor.service.id;
  const userId = useUserStore.getState().user?.id;
  if (!isValidUuid(serviceUuid) || !isValidUuid(userId)) return null;
  if (!e2eeService.isInitialized) return null;
  return { userId, serviceUuid };
}

/**
 * Single vault-access gate for all read/write/delete operations (Desktop#92).
 * Returns null unless the owner context is eligible AND the persisted
 * device-local mode permits the requested operation.
 */
export function resolveAuthorizedVaultContext(
  kind: VaultAccessKind,
  options?: { readonly allowExplicitTransitionRead?: boolean }
): VaultOwnerContext | null {
  const ctx = resolveVaultContext();
  if (!ctx) return null;
  // Fail closed for the current session if Start Fresh failed to persist (e.g. full localStorage).
  if (useConnectionVaultStore.getState().deviceMode === 'start_fresh') {
    if (kind === 'read' && options?.allowExplicitTransitionRead === true) return ctx;
    return null;
  }
  const persistedMode = readDeviceVaultMode(ctx.serviceUuid, ctx.userId);
  if (persistedMode === 'restore_sync') return ctx;
  if (kind === 'read' && options?.allowExplicitTransitionRead === true) return ctx;
  return null;
}

function restoreModeStatus(mode: DeviceVaultMode, errorMessage: string): void {
  const store = useConnectionVaultStore.getState();
  if (mode === 'start_fresh') {
    store.enterStartFresh();
    store.setStatus('error', errorMessage);
    return;
  }
  if (mode === 'awaiting_choice') {
    store.enterAwaitingChoice();
    store.setStatus('error', errorMessage);
    return;
  }
  store.setStatus('error', errorMessage);
}

class ConnectionVaultSyncService {
  private generation = 0;
  private readSequence = 0;
  private paused = false;

  reset(): void {
    this.generation++;
    this.readSequence++;
    this.paused = false;
    useConnectionVaultStore.getState().reset();
  }

  pauseForRotation(): void {
    this.generation++;
    this.readSequence++;
    this.paused = true;
  }

  async resumeAfterRotation(): Promise<void> {
    this.paused = false;
    await this.hydrateIfOptedIn();
  }

  private async readRemote(signal?: AbortSignal): Promise<RemoteReadResult> {
    try {
      const res = await apiFetch(
        CONNECTION_VAULT_ENDPOINT,
        {
          method: 'GET',
          ...(signal ? { signal } : {}),
        },
        { authoritative: false }
      );
      if (res.status === 403) return { kind: 'unavailable' };
      if (!res.ok) return { kind: 'error' };
      const body: unknown = await res.json();
      if (!isRecord(body) || !(CONNECTION_VAULT_RESPONSE_KEY in body)) {
        return { kind: 'error' };
      }
      const rawRow = body[CONNECTION_VAULT_RESPONSE_KEY];
      if (rawRow === null) return { kind: 'absent' };
      const row = parseVaultRow(rawRow);
      return row ? { kind: 'present', row } : { kind: 'error' };
    } catch {
      return { kind: 'error' };
    }
  }

  private async openAndVerify(
    row: VaultRow,
    ctx: VaultOwnerContext
  ): Promise<ConnectionVaultDocumentV1 | null> {
    try {
      const padded = await e2eeService.openNonmediaBlob(
        'connection_vault',
        ctx.serviceUuid,
        ctx.userId,
        row.encrypted_data
      );
      const doc = unpadAndParseVaultPlaintext(padded, {
        userId: ctx.userId,
        serviceUuid: ctx.serviceUuid,
      });
      if (doc.ownerUserId !== ctx.userId || doc.ownerServiceUuid !== ctx.serviceUuid) return null;
      if (doc.revision > row.version) return null;
      return doc;
    } catch {
      return null;
    }
  }

  private async sealEntries(
    entries: readonly ConnectionVaultDescriptor[],
    revision: number,
    ctx: VaultOwnerContext,
    nowIso: string
  ): Promise<string> {
    const doc: ConnectionVaultDocumentV1 = {
      schemaVersion: 1,
      ownerUserId: ctx.userId,
      ownerServiceUuid: ctx.serviceUuid,
      revision,
      updatedAt: nowIso,
      entries,
    };
    const padded = padVaultPlaintext(doc);
    return e2eeService.sealNonmediaBlob('connection_vault', ctx.serviceUuid, ctx.userId, padded);
  }

  private isStale(generation: number, guard?: HydrationLifecycleGuard): boolean {
    return generation !== this.generation || this.paused || !isHydrationLifecycleCurrent(guard);
  }

  private applyHydratedRead(result: RemoteReadResult, doc: ConnectionVaultDocumentV1 | null): void {
    const store = useConnectionVaultStore.getState();
    if (result.kind === 'unavailable') {
      store.setStatus('unavailable');
      return;
    }
    if (result.kind === 'error') {
      store.setStatus('error', 'Could not fetch your encrypted connection backup.');
      return;
    }
    if (result.kind === 'absent') {
      store.applySynced([], 0, null);
      return;
    }
    if (!doc) {
      store.setStatus(
        'error',
        'Could not decrypt or verify your cloud connection backup. It was not applied.'
      );
      return;
    }
    store.applySynced(doc.entries, result.row.version, result.row.updated_at);
  }

  async hydrateIfOptedIn(guard?: HydrationLifecycleGuard): Promise<void> {
    const store = useConnectionVaultStore.getState();
    const ctx = resolveVaultContext();
    if (!ctx) {
      store.setStatus('unavailable');
      return;
    }
    const mode = readDeviceVaultMode(ctx.serviceUuid, ctx.userId);
    if (mode === 'awaiting_choice') {
      store.enterAwaitingChoice();
      return;
    }
    if (mode === 'start_fresh') {
      store.enterStartFresh();
      return;
    }
    if (this.paused || !resolveAuthorizedVaultContext('read')) {
      return;
    }
    store.setDeviceMode('restore_sync');

    const generation = this.generation;
    const readSeq = ++this.readSequence;
    const isReadStale = (): boolean =>
      this.isStale(generation, guard) || readSeq !== this.readSequence;
    store.setStatus('syncing');
    const result = await this.readRemote(guard?.signal);
    if (isReadStale()) return;

    const doc = result.kind === 'present' ? await this.openAndVerify(result.row, ctx) : null;
    if (isReadStale()) return;
    this.applyHydratedRead(result, doc);
  }

  chooseStartFresh(): boolean {
    this.generation++;
    this.readSequence++;
    const store = useConnectionVaultStore.getState();
    const ctx = resolveVaultContext();
    if (!ctx) {
      store.setStatus('unavailable');
      return false;
    }
    const persisted = writeDeviceVaultMode(ctx.serviceUuid, ctx.userId, 'start_fresh');
    if (!persisted) {
      store.enterStartFresh();
      store.setStatus(
        'error',
        'Could not save Start Fresh on this device. Cloud backup access is blocked for this session.'
      );
      return false;
    }
    store.enterStartFresh();
    return true;
  }

  private async putSnapshot(
    entries: readonly ConnectionVaultDescriptor[],
    expectedVersion: number,
    ctx: VaultOwnerContext,
    generation: number,
    persistRestoreMode = false
  ): Promise<boolean> {
    const store = useConnectionVaultStore.getState();
    const nowIso = new Date().toISOString();
    let encryptedData: string;
    try {
      encryptedData = await this.sealEntries(entries, expectedVersion + 1, ctx, nowIso);
    } catch {
      store.setStatus('error', 'Could not encrypt your connection backup.');
      return false;
    }
    if (this.isStale(generation)) return false;

    try {
      const res = await apiFetch(CONNECTION_VAULT_ENDPOINT, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          encrypted_data: encryptedData,
          expected_version: expectedVersion,
        }),
      });
      if (this.isStale(generation)) return false;
      if (res.status === 403) {
        store.setStatus('unavailable');
        return false;
      }
      if (res.status === 409) {
        return this.enterConflictState(ctx, generation, false);
      }
      if (!res.ok) {
        store.setStatus('error', 'Could not save your encrypted connection backup.');
        return false;
      }
      const body: unknown = await res.json();
      if (this.isStale(generation)) return false;
      const nextVersion = isRecord(body) ? body.version : null;
      if (!isPositiveInteger(nextVersion)) {
        store.setStatus('error', 'Server returned an invalid connection backup version.');
        return false;
      }
      this.readSequence++;
      if (persistRestoreMode) {
        writeDeviceVaultMode(ctx.serviceUuid, ctx.userId, 'restore_sync');
      }
      store.applySynced(entries, nextVersion, nowIso);
      return true;
    } catch {
      if (!this.isStale(generation)) {
        store.setStatus('error', 'Could not save your encrypted connection backup.');
      }
      return false;
    }
  }

  private async enterConflictState(
    ctx: VaultOwnerContext,
    generation: number,
    clearIfAbsent = false
  ): Promise<boolean> {
    this.readSequence++;
    const store = useConnectionVaultStore.getState();
    const latest = await this.readRemote();
    if (this.isStale(generation)) return false;
    if (latest.kind === 'absent') {
      if (clearIfAbsent) {
        writeDeviceVaultMode(ctx.serviceUuid, ctx.userId, 'start_fresh');
        store.enterStartFresh(
          'Cloud connection backup removed. Local connections and server accounts were not deleted.'
        );
        return true;
      }
      store.applyConflict(
        [],
        0,
        'Your cloud connection backup was removed on another device.',
        store.pendingTransitionFrom
      );
      return false;
    }
    if (latest.kind !== 'present') {
      store.setStatus('error', 'Version conflict detected, but could not load the latest backup.');
      return false;
    }
    const doc = await this.openAndVerify(latest.row, ctx);
    if (this.isStale(generation)) return false;
    if (!doc) {
      store.setStatus(
        'error',
        'Version conflict detected, and the latest cloud backup could not be verified.'
      );
      return false;
    }
    store.applyConflict(doc.entries, latest.row.version, undefined, store.pendingTransitionFrom);
    return false;
  }

  /**
   * Explicit user action to restore/sync existing connections (initial choice
   * from `awaiting_choice` or later switch from `start_fresh`). Read-first and
   * non-destructive: never uploads an empty vault and never overwrites a remote
   * backup without explicit conflict/merge resolution.
   */
  async chooseRestoreExistingConnections(
    localEntries: readonly ConnectionVaultDescriptor[]
  ): Promise<boolean> {
    if (this.paused) return false;
    const store = useConnectionVaultStore.getState();
    const ctx = resolveAuthorizedVaultContext('read', { allowExplicitTransitionRead: true });
    if (!ctx) {
      store.setStatus('unavailable');
      return false;
    }
    const previousMode = readDeviceVaultMode(ctx.serviceUuid, ctx.userId);
    const generation = this.generation;
    const readSeq = ++this.readSequence;
    const isReadStale = (): boolean => this.isStale(generation) || readSeq !== this.readSequence;
    store.setStatus('syncing');

    const remote = await this.readRemote();
    if (isReadStale()) return false;
    if (remote.kind === 'unavailable') {
      store.setStatus('unavailable');
      return false;
    }
    if (remote.kind === 'error') {
      restoreModeStatus(previousMode, 'Could not reach the connection backup service.');
      return false;
    }
    if (remote.kind === 'absent') {
      writeDeviceVaultMode(ctx.serviceUuid, ctx.userId, 'restore_sync');
      store.applySynced(
        [],
        0,
        null,
        'No cloud connection backup exists yet. Use Back up now when you are ready to upload saved servers from this device.'
      );
      return true;
    }

    const remoteDoc = await this.openAndVerify(remote.row, ctx);
    if (isReadStale()) return false;
    if (!remoteDoc) {
      restoreModeStatus(
        previousMode,
        'Could not verify the existing cloud connection backup. Nothing was overwritten.'
      );
      return false;
    }

    if (!hasLiveEntries(localEntries)) {
      writeDeviceVaultMode(ctx.serviceUuid, ctx.userId, 'restore_sync');
      store.applySynced(remoteDoc.entries, remote.row.version, remote.row.updated_at);
      return true;
    }

    store.applyConflict(
      remoteDoc.entries,
      remote.row.version,
      'This device already has saved self-hosted connections and a cloud backup exists. Choose how to combine them before syncing.',
      previousMode === 'restore_sync' ? null : previousMode
    );
    return false;
  }

  cancelPendingModeTransition(): void {
    this.generation++;
    this.readSequence++;
    const store = useConnectionVaultStore.getState();
    const pendingFrom = store.pendingTransitionFrom;
    if (pendingFrom === 'start_fresh') {
      store.enterStartFresh();
    } else if (pendingFrom === 'awaiting_choice') {
      store.enterAwaitingChoice();
    }
  }

  async refreshFromCloud(): Promise<boolean> {
    if (this.paused || !resolveAuthorizedVaultContext('read')) return false;
    await this.hydrateIfOptedIn();
    return useConnectionVaultStore.getState().status === 'synced';
  }

  async syncNow(localEntries: readonly ConnectionVaultDescriptor[]): Promise<boolean> {
    const store = useConnectionVaultStore.getState();
    const ctx = resolveAuthorizedVaultContext('write');
    if (!ctx || this.paused) return false;
    if (localEntries.length === 0 && store.entries.length === 0 && store.remoteVersion === 0) {
      store.setStatus(
        'synced',
        null,
        'Add a self-hosted server before creating your first cloud backup.'
      );
      return false;
    }
    const generation = this.generation;
    const merged = mergeVaultSnapshots(localEntries, store.entries);
    store.setStatus('syncing');
    return this.putSnapshot(merged, store.remoteVersion, ctx, generation);
  }

  private resolveConflictContext(): VaultOwnerContext | null {
    const store = useConnectionVaultStore.getState();
    const authorized = resolveAuthorizedVaultContext('write');
    if (authorized) return authorized;
    if (store.pendingTransitionFrom !== null) {
      return resolveVaultContext();
    }
    return null;
  }

  async resolveConflict(
    strategy: 'merge' | 'keep-remote' | 'overwrite-remote',
    localEntries: readonly ConnectionVaultDescriptor[]
  ): Promise<boolean> {
    if (this.paused) return false;
    const store = useConnectionVaultStore.getState();
    if (store.status !== 'conflict' || store.conflictRemoteVersion === null) return false;
    const ctx = this.resolveConflictContext();
    if (!ctx) return false;
    if (strategy === 'overwrite-remote' && !hasLiveEntries(localEntries)) return false;

    const remoteVersion = store.conflictRemoteVersion;
    const remoteEntries = store.conflictRemoteEntries ?? [];
    if (strategy === 'keep-remote') {
      this.readSequence++;
      writeDeviceVaultMode(ctx.serviceUuid, ctx.userId, 'restore_sync');
      store.applySynced(remoteEntries, remoteVersion, new Date().toISOString());
      return true;
    }
    const nextEntries =
      strategy === 'merge' ? mergeVaultSnapshots(localEntries, remoteEntries) : localEntries;
    const generation = this.generation;
    store.setStatus('syncing');
    return this.putSnapshot(nextEntries, remoteVersion, ctx, generation, true);
  }

  private async resolveRemoveVersion(
    ctx: VaultOwnerContext,
    generation: number
  ): Promise<number | 'done' | 'failed'> {
    const store = useConnectionVaultStore.getState();
    if (store.remoteVersion > 0) return store.remoteVersion;
    const remote = await this.readRemote();
    if (this.isStale(generation)) return 'failed';
    if (remote.kind === 'absent') {
      writeDeviceVaultMode(ctx.serviceUuid, ctx.userId, 'start_fresh');
      store.enterStartFresh(
        'Cloud connection backup removed. Local connections and server accounts were not deleted.'
      );
      return 'done';
    }
    if (remote.kind === 'unavailable') {
      store.setStatus('unavailable');
      return 'failed';
    }
    if (remote.kind !== 'present') {
      store.setStatus('error', 'Could not verify whether a cloud connection backup exists.');
      return 'failed';
    }
    return remote.row.version;
  }

  async removeCloudBackup(): Promise<boolean> {
    if (this.paused) return false;
    const store = useConnectionVaultStore.getState();
    const ctx = resolveAuthorizedVaultContext('delete');
    if (!ctx) return false;
    const generation = this.generation;
    const expectedVersion = await this.resolveRemoveVersion(ctx, generation);
    if (expectedVersion === 'done') return true;
    if (expectedVersion === 'failed') return false;
    store.setStatus('syncing');
    try {
      const res = await apiFetch(
        CONNECTION_VAULT_ENDPOINT,
        { method: 'DELETE' },
        { query: { expected_version: expectedVersion } }
      );
      if (this.isStale(generation)) return false;
      if (res.status === 409) {
        return this.enterConflictState(ctx, generation, true);
      }
      if (!res.ok) {
        store.setStatus('error', 'Could not remove your cloud connection backup.');
        return false;
      }
      writeDeviceVaultMode(ctx.serviceUuid, ctx.userId, 'start_fresh');
      store.enterStartFresh(
        'Cloud connection backup removed. Local connections and server accounts were not deleted.'
      );
      return true;
    } catch {
      if (!this.isStale(generation)) {
        store.setStatus('error', 'Could not remove your cloud connection backup.');
      }
      return false;
    }
  }

  async handleRemoteUpdate(version: number): Promise<void> {
    if (this.paused) return;
    const ctx = resolveAuthorizedVaultContext('read');
    if (!ctx) return;
    const store = useConnectionVaultStore.getState();
    if (version === 0) {
      this.generation++;
      store.clearRemoteKeepMode('Your cloud connection backup was removed on another device.');
      return;
    }
    if (version <= store.remoteVersion) return;
    if (store.status === 'conflict') {
      await this.enterConflictState(ctx, this.generation, false);
      return;
    }
    await this.hydrateIfOptedIn();
  }

  /**
   * Fetch, verify, and re-seal the CVNet connection vault under a new
   * preferences key during atomic password change. Returns null on network or
   * server errors so the password change aborts instead of orphaning the vault.
   *
   * Note: on `awaiting_choice` or `start_fresh` devices, this preserves the
   * account's existing opaque ciphertext under the new key (required by server
   * `rotateConnectionVault`) without altering `deviceMode`, `store.entries`, or
   * local connections. `resumeAfterRotation` still enforces the mode gate.
   */
  async prepareForPasswordRotation(
    newPreferencesKey: CryptoKey,
    signal: AbortSignal,
    isCurrent: () => boolean
  ): Promise<VaultRotationPayload | null> {
    const ctx = resolveVaultContext();
    if (!ctx) return null;
    const remote = await this.readRemote(signal);
    if (!isCurrent()) throw new Error('Password change cancelled');
    if (remote.kind === 'error' || remote.kind === 'unavailable') return null;
    if (remote.kind === 'absent') return { expected_version: 0 };

    let padded: Uint8Array;
    try {
      padded = await e2eeService.openNonmediaBlob(
        'connection_vault',
        ctx.serviceUuid,
        ctx.userId,
        remote.row.encrypted_data
      );
      if (!isCurrent()) throw new Error('Password change cancelled');
      unpadAndParseVaultPlaintext(padded, {
        userId: ctx.userId,
        serviceUuid: ctx.serviceUuid,
      });
    } catch {
      if (!isCurrent()) throw new Error('Password change cancelled');
      // Undecryptable existing row: submit verify+preserve marker rather than
      // overwriting or silently discarding the user's cloud backup.
      return { expected_version: remote.row.version };
    }
    try {
      const encrypted = await e2eeService.sealNonmediaBlob(
        'connection_vault',
        ctx.serviceUuid,
        ctx.userId,
        padded,
        newPreferencesKey
      );
      if (!isCurrent()) throw new Error('Password change cancelled');
      return { expected_version: remote.row.version, encrypted_data: encrypted };
    } catch {
      if (!isCurrent()) throw new Error('Password change cancelled');
      // Decryption succeeded, so re-sealing failure must fail closed rather than
      // downgrading a readable vault to a preserve-only marker.
      return null;
    }
  }
}

export const connectionVaultSyncService = new ConnectionVaultSyncService();
