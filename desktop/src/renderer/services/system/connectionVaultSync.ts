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
  readVaultOptInPreference,
  useConnectionVaultStore,
  writeVaultOptInPreference,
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

  async hydrateIfOptedIn(guard?: HydrationLifecycleGuard): Promise<void> {
    const store = useConnectionVaultStore.getState();
    const ctx = resolveVaultContext();
    if (!ctx) {
      store.setStatus('unavailable');
      return;
    }
    const optedIn = readVaultOptInPreference(ctx.userId);
    store.setOptedIn(optedIn);
    if (!optedIn || this.paused) {
      store.setStatus('disabled');
      return;
    }

    const generation = this.generation;
    const readSeq = ++this.readSequence;
    const isReadStale = (): boolean =>
      this.isStale(generation, guard) || readSeq !== this.readSequence;
    store.setStatus('syncing');
    const result = await this.readRemote(guard?.signal);
    if (isReadStale()) return;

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

    const doc = await this.openAndVerify(result.row, ctx);
    if (isReadStale()) return;
    if (!doc) {
      store.setStatus(
        'error',
        'Could not decrypt or verify your cloud connection backup. It was not applied.'
      );
      return;
    }
    store.applySynced(doc.entries, result.row.version, result.row.updated_at);
  }

  private async putSnapshot(
    entries: readonly ConnectionVaultDescriptor[],
    expectedVersion: number,
    ctx: VaultOwnerContext,
    generation: number,
    persistOptIn = false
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
      if (persistOptIn) {
        writeVaultOptInPreference(ctx.userId, true);
        store.setOptedIn(true);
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
        writeVaultOptInPreference(ctx.userId, false);
        store.clearRemote('disabled');
        return true;
      }
      store.applyConflict([], 0, 'Your cloud connection backup was removed on another device.');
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
    store.applyConflict(doc.entries, latest.row.version);
    return false;
  }

  async enableBackup(localEntries: readonly ConnectionVaultDescriptor[]): Promise<boolean> {
    const store = useConnectionVaultStore.getState();
    const ctx = resolveVaultContext();
    if (!ctx) {
      store.setStatus('unavailable');
      return false;
    }
    const generation = this.generation;
    store.setStatus('syncing');

    const remote = await this.readRemote();
    if (this.isStale(generation)) return false;
    if (remote.kind === 'unavailable') {
      store.setStatus('unavailable');
      return false;
    }
    if (remote.kind === 'error') {
      store.setStatus('error', 'Could not reach the connection backup service.');
      return false;
    }
    if (remote.kind === 'absent') {
      return this.putSnapshot(localEntries, 0, ctx, generation, true);
    }

    const remoteDoc = await this.openAndVerify(remote.row, ctx);
    if (this.isStale(generation)) return false;
    if (!remoteDoc) {
      store.setStatus(
        'error',
        'Could not verify the existing cloud connection backup. Nothing was overwritten.'
      );
      return false;
    }
    const merged = mergeVaultSnapshots(localEntries, remoteDoc.entries);
    return this.putSnapshot(merged, remote.row.version, ctx, generation, true);
  }

  async syncNow(localEntries: readonly ConnectionVaultDescriptor[]): Promise<boolean> {
    const store = useConnectionVaultStore.getState();
    const ctx = resolveVaultContext();
    if (!ctx || !store.optedIn || this.paused) return false;
    const generation = this.generation;
    const merged = mergeVaultSnapshots(localEntries, store.entries);
    store.setStatus('syncing');
    return this.putSnapshot(merged, store.remoteVersion, ctx, generation);
  }

  async resolveConflict(
    strategy: 'merge' | 'keep-remote' | 'overwrite-remote',
    localEntries: readonly ConnectionVaultDescriptor[]
  ): Promise<boolean> {
    const store = useConnectionVaultStore.getState();
    const ctx = resolveVaultContext();
    if (!ctx || store.status !== 'conflict' || store.conflictRemoteVersion === null) return false;
    const remoteVersion = store.conflictRemoteVersion;
    const remoteEntries = store.conflictRemoteEntries ?? [];
    if (strategy === 'keep-remote') {
      writeVaultOptInPreference(ctx.userId, true);
      store.setOptedIn(true);
      store.applySynced(remoteEntries, remoteVersion, new Date().toISOString());
      return true;
    }
    const nextEntries =
      strategy === 'merge' ? mergeVaultSnapshots(localEntries, remoteEntries) : localEntries;
    const generation = this.generation;
    store.setStatus('syncing');
    return this.putSnapshot(nextEntries, remoteVersion, ctx, generation, true);
  }

  disableLocalSyncOnly(): void {
    this.generation++;
    this.readSequence++;
    const userId = useUserStore.getState().user?.id;
    if (isValidUuid(userId)) {
      writeVaultOptInPreference(userId, false);
    }
    useConnectionVaultStore.getState().clearRemote('disabled');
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
      writeVaultOptInPreference(ctx.userId, false);
      store.clearRemote('disabled');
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
    const store = useConnectionVaultStore.getState();
    const ctx = resolveVaultContext();
    if (!ctx) {
      store.setStatus('unavailable');
      return false;
    }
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
      writeVaultOptInPreference(ctx.userId, false);
      store.clearRemote('disabled');
      return true;
    } catch {
      if (!this.isStale(generation)) {
        store.setStatus('error', 'Could not remove your cloud connection backup.');
      }
      return false;
    }
  }

  async handleRemoteUpdate(version: number): Promise<void> {
    const store = useConnectionVaultStore.getState();
    if (!store.optedIn || this.paused) return;
    const ctx = resolveVaultContext();
    if (!ctx) return;
    if (version === 0) {
      this.generation++;
      store.clearRemote('disabled');
      writeVaultOptInPreference(ctx.userId, false);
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
