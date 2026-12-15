import type { LinkPreviewPolicy } from '../../../shared/linkPreview';
import { e2eeService } from '../e2ee/e2eeService';
import { useClientConfigStore } from '../../stores/ui/clientConfigStore';
import {
  readEncryptedLocalBackup,
  retainLegacyPolicy,
  useLinkPreviewStore,
} from '../../stores/ui/linkPreviewStore';
import { apiFetch } from './apiClient';
import {
  isHydrationLifecycleCurrent,
  type HydrationLifecycleGuard,
} from './postLoginHydrationLifecycle';
import {
  createLinkPreviewPolicyDocument,
  parseLinkPreviewPolicyDocument,
  parseRestrictiveLegacyLinkPreviewPolicy,
} from '../../utils/policy/linkPreviewPolicyDocument';

export const LINK_PREVIEW_POLICY_ENDPOINT = '/api/v1/users/me/link-preview-policy';
export const LINK_PREVIEW_POLICY_RESPONSE_KEY = 'link_preview_policy';

interface PolicyRow {
  readonly encrypted_data: string;
  readonly version: number;
  readonly updated_at: string;
}

interface HydrateOptions {
  readonly guard?: HydrationLifecycleGuard;
  readonly legacyCandidate?: unknown;
  readonly retriedImport?: boolean;
  readonly expectedPreferencesVersion?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 2147483647;
}

function parsePolicyRow(value: unknown): PolicyRow | null {
  if (!isRecord(value)) return null;
  const { encrypted_data: encryptedData, version, updated_at: updatedAt } = value;
  if (
    typeof encryptedData !== 'string' ||
    encryptedData.length === 0 ||
    !isPositiveInteger(version) ||
    typeof updatedAt !== 'string' ||
    Number.isNaN(Date.parse(updatedAt))
  ) {
    return null;
  }
  return { encrypted_data: encryptedData, version, updated_at: updatedAt };
}

function policiesEqual(left: LinkPreviewPolicy, right: LinkPreviewPolicy): boolean {
  return (
    left.mode === right.mode &&
    left.stripTrackingParams === right.stripTrackingParams &&
    left.allowDomains.length === right.allowDomains.length &&
    left.denyDomains.length === right.denyDomains.length &&
    left.allowDomains.every((domain, index) => domain === right.allowDomains[index]) &&
    left.denyDomains.every((domain, index) => domain === right.denyDomains[index])
  );
}

type ReadResult =
  | { readonly kind: 'absent' }
  | { readonly kind: 'present'; readonly row: PolicyRow }
  | { readonly kind: 'failure' };

/**
 * Dedicated encrypted link-preview policy transport. It never reads or writes
 * plaintext policy fields over the network; the general preferences blob is a
 * one-time restricted migration source only.
 */
class LinkPreviewPolicySyncService {
  private generation = 0;
  private remoteVersion: number | null = null;
  private paused = false;
  private isSaving = false;
  private pendingPolicy: LinkPreviewPolicy | null = null;
  private readSequence = 0;
  private localBeforeRotation: LinkPreviewPolicy | null = null;

  private importSource: Pick<
    HydrateOptions,
    'legacyCandidate' | 'expectedPreferencesVersion'
  > | null = null;
  private confirmedRecord = false;
  private readonly controllers = new Set<AbortController>();
  private deferredRemoteVersion: number | null = null;

  async canReplaceLegacy(options: HydrateOptions): Promise<boolean> {
    const legacy = parseRestrictiveLegacyLinkPreviewPolicy(options.legacyCandidate);
    if (!legacy || this.confirmedRecord) return true;
    const capabilities = useClientConfigStore.getState().serverCapabilities;
    if (!capabilities || this.paused) return false;
    if (capabilities.features.linkPreviewPolicySync !== true) {
      // Only a confirmed older server lacks a place to import this record.
      return retainLegacyPolicy(legacy);
    }
    await this.hydrate(options);
    return this.confirmedRecord;
  }

  private confirmRecord(): void {
    this.confirmedRecord = true;
    this.importSource = null;
    const generation = this.generation;
    void import('./preferencesSync').then(({ preferencesSyncService }) => {
      if (generation === this.generation) preferencesSyncService.resumeAfterPolicySync();
    });
  }

  async hydrate(options: HydrateOptions = {}): Promise<void> {
    const generation = this.generation;
    const store = useLinkPreviewStore.getState();
    if (
      this.pendingPolicy &&
      !this.isSaving &&
      !this.paused &&
      useClientConfigStore.getState().serverCapabilities
    ) {
      this.queueExplicitPolicy(this.pendingPolicy);
      return;
    }
    if (this.isSaving || this.pendingPolicy || store.syncStatus === 'conflict') return;
    const editSequence = store.editSequence;
    const read = ++this.readSequence;
    const isCurrent = (): boolean =>
      generation === this.generation &&
      read === this.readSequence &&
      !this.paused &&
      useLinkPreviewStore.getState().editSequence === editSequence &&
      isHydrationLifecycleCurrent(options.guard);
    if (!isCurrent() || !e2eeService.isInitialized) return;
    if (options.expectedPreferencesVersion !== undefined || options.retriedImport) {
      const candidate = parseRestrictiveLegacyLinkPreviewPolicy(options.legacyCandidate);
      this.importSource =
        candidate && isPositiveInteger(options.expectedPreferencesVersion)
          ? {
              legacyCandidate: candidate,
              expectedPreferencesVersion: options.expectedPreferencesVersion,
            }
          : null;
    }
    store.setSyncState('checking');
    const capabilities = useClientConfigStore.getState().serverCapabilities;
    const supported =
      capabilities === null ? undefined : capabilities.features.linkPreviewPolicySync === true;
    if (supported !== true) {
      if (supported === false) {
        await this.applyLocalOnlyFallback(isCurrent, editSequence);
      } else if (isCurrent()) {
        if (store.applyFailClosedPolicy(editSequence)) {
          store.setSyncError(
            'We could not verify your link-preview sync support. Automatic previews are blocked.'
          );
        }
      }
      return;
    }

    const result = await this.readRemote(options.guard, isCurrent);
    if (!isCurrent()) return;
    if (result.kind === 'failure') {
      if (store.applyFailClosedPolicy(editSequence)) {
        store.setSyncError(
          'We could not verify your previous link-preview setting. Automatic previews are blocked.'
        );
      }
      return;
    }
    if (result.kind === 'present') {
      await this.applyPresentRow(result.row, isCurrent, editSequence);
      return;
    }

    this.remoteVersion = 0;
    this.confirmedRecord = false;
    const legacy = parseRestrictiveLegacyLinkPreviewPolicy(options.legacyCandidate);
    if (!legacy || !isPositiveInteger(options.expectedPreferencesVersion)) {
      if (store.applyFailClosedPolicy(editSequence)) {
        const backup = await readEncryptedLocalBackup();
        if (!isCurrent()) return;
        // A confirmed-absent server row does not make a local cache
        // authoritative. Keep it only as an explicit recovery choice.
        if (backup) store.setRecoveryDraft(backup.policy);
        else store.setSyncState(null);
      }
      return;
    }
    await this.importLegacy(
      legacy,
      options.expectedPreferencesVersion,
      isCurrent,
      editSequence,
      options
    );
  }

  async fetchAndApply(guard?: HydrationLifecycleGuard): Promise<void> {
    await this.hydrate({ guard });
  }

  queueExplicitPolicy(policy: LinkPreviewPolicy): void {
    this.readSequence++;
    this.pendingPolicy = policy;
    if (this.paused) return;
    const capabilities = useClientConfigStore.getState().serverCapabilities;
    const store = useLinkPreviewStore.getState();
    if (!capabilities) {
      store.setSyncError('We could not verify sync support. This change has not synced.');
      return;
    }
    if (capabilities.features.linkPreviewPolicySync !== true) {
      this.pendingPolicy = null;
      store.applyLocalOnlyPolicy(policy);
      return;
    }
    store.setSyncState('pending');
    void this.drainPending();
  }

  async retry(): Promise<void> {
    const generation = this.generation;
    if (!useClientConfigStore.getState().serverCapabilities) {
      const { clientConfigService } = await import('./clientConfigService');
      if (generation !== this.generation) return;
      await clientConfigService.refreshServerCapabilities();
      if (generation !== this.generation) return;
    }
    if (this.pendingPolicy) this.queueExplicitPolicy(this.pendingPolicy);
    else if (useLinkPreviewStore.getState().syncStatus === 'conflict') {
      await this.refreshConflict();
    } else await this.hydrate(this.importSource ?? {});
  }

  async handleRemoteUpdate(version: number): Promise<void> {
    if (!isPositiveInteger(version) || this.paused) return;
    if (this.isSaving || this.pendingPolicy) {
      this.deferredRemoteVersion = Math.max(this.deferredRemoteVersion ?? 0, version);
      return;
    }
    if (this.remoteVersion !== null && version <= this.remoteVersion) return;
    await this.fetchAndApply();
  }

  pauseForRotation(): void {
    const store = useLinkPreviewStore.getState();
    this.localBeforeRotation = store.syncStatus === 'local-only' ? store.policy : null;
    if (this.isSaving) this.pendingPolicy = store.policy;
    this.isSaving = false;
    this.paused = true;
    this.generation += 1;
    for (const controller of this.controllers) controller.abort();
    this.controllers.clear();
  }

  async resumeAfterRotation(): Promise<void> {
    this.paused = false;
    this.remoteVersion = null;
    this.confirmedRecord = false;
    this.deferredRemoteVersion = null;
    // Re-read first: a password rotation changes the encryption key and may
    // have atomically rotated the row. A queued old-version write is never safe.
    const local = this.localBeforeRotation;
    this.localBeforeRotation = null;
    const capabilities = useClientConfigStore.getState().serverCapabilities;
    if (this.pendingPolicy) this.queueExplicitPolicy(this.pendingPolicy);
    else if (useLinkPreviewStore.getState().syncStatus === 'conflict') {
      await this.refreshConflict();
    } else if (local && capabilities && capabilities.features.linkPreviewPolicySync !== true) {
      useLinkPreviewStore.getState().applyLocalOnlyPolicy(local);
    } else await this.fetchAndApply();
  }

  reset(): void {
    this.pauseForRotation();
    // Reset terminates the old session; a later post-login hydration must be
    // allowed to start a new one rather than inheriting rotation's pause.
    this.paused = false;
    this.remoteVersion = null;
    this.pendingPolicy = null;
    this.localBeforeRotation = null;
    this.importSource = null;
    this.confirmedRecord = false;
    this.deferredRemoteVersion = null;
  }

  private async applyLocalOnlyFallback(
    isCurrent: () => boolean,
    editSequence: number
  ): Promise<void> {
    const store = useLinkPreviewStore.getState();
    const backup = await readEncryptedLocalBackup();
    if (!isCurrent()) return;
    if (backup?.source === 'verified-local') {
      if (store.editSequence === editSequence) store.applyLocalOnlyPolicy(backup.policy);
    } else if (store.applyFailClosedPolicy(editSequence)) {
      if (backup?.source === 'legacy-recovery') store.setRecoveryDraft(backup.policy);
      else store.setSyncState('local-only');
    }
  }

  private async readRemote(
    guard: HydrationLifecycleGuard | undefined,
    isCurrent: () => boolean
  ): Promise<ReadResult> {
    const controller = new AbortController();
    this.controllers.add(controller);
    const abort = (): void => controller.abort();
    guard?.signal.addEventListener('abort', abort, { once: true });
    try {
      const response = await apiFetch(
        LINK_PREVIEW_POLICY_ENDPOINT,
        { signal: controller.signal },
        { authoritative: false }
      );
      if (!isCurrent() || !response.ok) return { kind: 'failure' };
      const body: unknown = await response.json();
      if (!isCurrent() || !isRecord(body) || !(LINK_PREVIEW_POLICY_RESPONSE_KEY in body)) {
        return { kind: 'failure' };
      }
      const wrapped = body[LINK_PREVIEW_POLICY_RESPONSE_KEY];
      if (wrapped === null) return { kind: 'absent' };
      const row = parsePolicyRow(wrapped);
      return row ? { kind: 'present', row } : { kind: 'failure' };
    } catch {
      return { kind: 'failure' };
    } finally {
      guard?.signal.removeEventListener('abort', abort);
      this.controllers.delete(controller);
    }
  }

  private async applyPresentRow(
    row: PolicyRow,
    isCurrent: () => boolean,
    editSequence: number
  ): Promise<void> {
    try {
      const document = await e2eeService.decryptPreferences<unknown>(row.encrypted_data);
      if (!isCurrent()) return;
      const policy = parseLinkPreviewPolicyDocument(document);
      if (!policy) {
        if (useLinkPreviewStore.getState().applyFailClosedPolicy(editSequence)) {
          useLinkPreviewStore
            .getState()
            .setSyncError(
              'We could not verify your previous link-preview setting. Automatic previews are blocked.'
            );
        }
        return;
      }
      this.remoteVersion = row.version;
      this.confirmRecord();
      if (useLinkPreviewStore.getState().applyRemotePolicy(policy, editSequence)) {
        useLinkPreviewStore.getState().setSyncState(null);
      }
    } catch {
      if (!isCurrent()) return;
      if (useLinkPreviewStore.getState().applyFailClosedPolicy(editSequence)) {
        useLinkPreviewStore
          .getState()
          .setSyncError(
            'We could not verify your previous link-preview setting. Automatic previews are blocked.'
          );
      }
    }
  }

  private async importLegacy(
    policy: LinkPreviewPolicy,
    expectedPreferencesVersion: number,
    isCurrent: () => boolean,
    editSequence: number,
    options: HydrateOptions
  ): Promise<void> {
    const outcome = await this.write(policy, 0, expectedPreferencesVersion, isCurrent);
    if (!isCurrent()) return;
    if (outcome === 'ok') {
      if (useLinkPreviewStore.getState().applyRemotePolicy(policy, editSequence)) {
        useLinkPreviewStore.getState().setSyncState(null);
      }
    } else if (outcome === 'conflict' && !options.retriedImport) {
      // A create-only import may conflict with either the dedicated row or the
      // source general-preferences version. Re-read both before deciding; never
      // retry the stale candidate unconditionally.
      const { preferencesSyncService } = await import('./preferencesSync');
      if (!isCurrent()) return;
      const refreshed = await preferencesSyncService.fetchAndApply(options.guard);
      if (!isCurrent()) return;
      await this.hydrate({
        retriedImport: true,
        guard: options.guard,
        legacyCandidate: refreshed.legacyLinkPreviewCandidate,
        expectedPreferencesVersion: refreshed.expectedPreferencesVersion,
      });
    } else {
      if (useLinkPreviewStore.getState().applyFailClosedPolicy(editSequence)) {
        useLinkPreviewStore
          .getState()
          .setSyncError(
            'We could not verify your previous link-preview setting. Automatic previews are blocked.'
          );
      }
    }
  }

  // Serialize writes by session. A newer edit can replace a waiting snapshot,
  // but the previous PUT acknowledgement still establishes its base version.
  private async drainPending(): Promise<void> {
    if (this.isSaving || this.paused) return;
    const generation = this.generation;
    const isCurrent = () => generation === this.generation && !this.paused;
    this.isSaving = true;
    try {
      while (this.pendingPolicy && isCurrent()) {
        const policy = this.pendingPolicy;
        this.pendingPolicy = null;
        if (this.remoteVersion === null) {
          const row = await this.readRemote(undefined, isCurrent);
          if (!isCurrent()) return;
          if (row.kind === 'present') {
            // No observed base: the local selection cannot supersede an unseen choice.
            this.showConflict(policy, row.row);
            return;
          }
          if (row.kind === 'failure') {
            this.keepPending(policy);
            return;
          }
          this.remoteVersion = 0;
        }
        const version = this.remoteVersion;
        const outcome = await this.write(policy, version, undefined, isCurrent);
        if (!isCurrent()) return;
        if (outcome === 'conflict') {
          this.showConflict(policy);
          return;
        }
        if (outcome === 'failure') {
          const saved = await this.reconcileLostAcknowledgement(policy, version, isCurrent);
          if (!isCurrent()) return;
          if (!saved) {
            this.keepPending(policy);
            return;
          }
        }
        if (!this.pendingPolicy) useLinkPreviewStore.getState().setSyncState(null);
      }
    } finally {
      if (isCurrent()) {
        this.isSaving = false;
        const deferred = this.deferredRemoteVersion;
        this.deferredRemoteVersion = null;
        if (deferred) void this.handleRemoteUpdate(deferred);
      }
    }
  }

  private keepPending(policy: LinkPreviewPolicy): void {
    this.pendingPolicy ??= policy;
    useLinkPreviewStore
      .getState()
      .setSyncError('This change has not synced. Try again to save it to your account.');
  }

  private showConflict(policy: LinkPreviewPolicy, row?: PolicyRow): void {
    const store = useLinkPreviewStore.getState();
    const draft = this.pendingPolicy ?? policy;
    this.pendingPolicy = null;
    store.applyFailClosedPolicy();
    store.setRecoveryDraft(draft);
    store.setSyncState('conflict');
    void this.refreshConflict(row);
  }

  // The version is usable only once the saved choice can be shown alongside
  // the draft. A failed refresh must never turn a retry into a write.
  private async refreshConflict(row?: PolicyRow): Promise<void> {
    const generation = this.generation;
    const read = ++this.readSequence;
    const store = useLinkPreviewStore.getState();
    const isCurrent = () =>
      generation === this.generation &&
      read === this.readSequence &&
      !this.paused &&
      useLinkPreviewStore.getState().syncStatus === 'conflict' &&
      useLinkPreviewStore.getState().editSequence === store.editSequence;
    this.remoteVersion = null;
    store.setConflictResult(null, null);
    if (
      useClientConfigStore.getState().serverCapabilities?.features.linkPreviewPolicySync === true
    ) {
      const result = row
        ? { kind: 'present' as const, row }
        : await this.readRemote(undefined, isCurrent);
      if (!isCurrent()) return;
      if (result.kind === 'present') {
        try {
          const document = await e2eeService.decryptPreferences<unknown>(result.row.encrypted_data);
          if (!isCurrent()) return;
          const saved = parseLinkPreviewPolicyDocument(document);
          if (saved) {
            this.remoteVersion = result.row.version;
            this.confirmRecord();
            store.setConflictResult(saved, null);
            return;
          }
        } catch {
          // Keep the draft separate from unreadable account data.
        }
      }
    }
    if (isCurrent()) {
      store.setConflictResult(
        null,
        'We could not verify the saved setting. Automatic previews are blocked.'
      );
    }
  }

  private async reconcileLostAcknowledgement(
    expectedPolicy: LinkPreviewPolicy,
    expectedVersion: number,
    isCurrent: () => boolean
  ): Promise<boolean> {
    const result = await this.readRemote(undefined, isCurrent);
    if (!isCurrent() || result.kind !== 'present' || result.row.version <= expectedVersion)
      return false;
    try {
      const document = await e2eeService.decryptPreferences<unknown>(result.row.encrypted_data);
      if (!isCurrent()) return false;
      const remotePolicy = parseLinkPreviewPolicyDocument(document);
      if (!remotePolicy || !policiesEqual(remotePolicy, expectedPolicy)) return false;
      this.remoteVersion = result.row.version;
      this.confirmRecord();
      return true;
    } catch {
      return false;
    }
  }

  private async write(
    policy: LinkPreviewPolicy,
    expectedVersion: number,
    expectedPreferencesVersion: number | undefined,
    isCurrent: () => boolean
  ): Promise<'ok' | 'conflict' | 'failure'> {
    if (!isCurrent() || !e2eeService.isInitialized) return 'failure';
    const controller = new AbortController();
    this.controllers.add(controller);
    try {
      const encrypted = await e2eeService.encryptPreferences(
        createLinkPreviewPolicyDocument(policy)
      );
      if (!isCurrent()) return 'failure';
      const body: Record<string, unknown> = {
        encrypted_data: encrypted,
        expected_version: expectedVersion,
      };
      if (expectedPreferencesVersion !== undefined) {
        body.expected_preferences_version = expectedPreferencesVersion;
      }
      const response = await apiFetch(
        LINK_PREVIEW_POLICY_ENDPOINT,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: controller.signal,
        },
        { authoritative: false }
      );
      if (!isCurrent()) return 'failure';
      if (response.status === 409) return 'conflict';
      if (!response.ok) return 'failure';
      const result: unknown = await response.json();
      if (
        !isCurrent() ||
        !isRecord(result) ||
        !isPositiveInteger(result.version) ||
        result.version !== expectedVersion + 1
      )
        return 'failure';
      this.remoteVersion = result.version;
      this.confirmRecord();
      return 'ok';
    } catch {
      return 'failure';
    } finally {
      this.controllers.delete(controller);
    }
  }
}

export const linkPreviewPolicySyncService = new LinkPreviewPolicySyncService();
