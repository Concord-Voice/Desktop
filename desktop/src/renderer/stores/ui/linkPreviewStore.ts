import { create } from 'zustand';
import { devtools, subscribeWithSelector } from 'zustand/middleware';
import { wrapStore } from '../../utils/runtime/createStore';
import {
  DEFAULT_LINK_PREVIEW_POLICY,
  LINK_PREVIEW_LIMITS,
  applyTrustDomainToPolicy,
  deriveCoarseAllowEmbeddedContent,
  normalizeDomainEntry,
  normalizeDomainList,
  type LinkPreviewPolicy,
  type LinkPreviewPolicyMode,
} from '../../../shared/linkPreview';
import { e2eeService } from '../../services/e2ee/e2eeService';
import {
  createLinkPreviewPolicyDocument,
  parseLinkPreviewPolicyDocument,
  parseRestrictiveLegacyLinkPreviewPolicy,
} from '../../utils/policy/linkPreviewPolicyDocument';
import { usePrivacyStore } from './privacyStore';

const LOCAL_BACKUP_PREFIX = 'concord:link-preview-policy:';
let storeGeneration = 0;
let backupSequence = 0;
let recoverySequence = 0;
let coarseSyncDesired: boolean | null = null;
let coarseSyncActiveGen: number | null = null;
let storeEditSequence = 0;

export type DomainMutationResult =
  { readonly ok: true; readonly domain?: string } | { readonly ok: false; readonly error: string };

export type LinkPreviewSyncStatus =
  'checking' | 'pending' | 'local-only' | 'conflict' | 'recovering' | null;

export interface LinkPreviewState {
  policy: LinkPreviewPolicy;
  hydrated: boolean;
  error: string | null;
  syncStatus: LinkPreviewSyncStatus;
  recoveryDraft: LinkPreviewPolicy | null;
  conflictPolicy: LinkPreviewPolicy | null;
  setConflictResult: (policy: LinkPreviewPolicy | null, error: string | null) => void;
  /** A local recovery copy could not be encrypted or persisted. */
  localBackupWarning: boolean;
  /** Monotonic within the renderer lifetime; fences stale remote continuations. */
  editSequence: number;
  unlockedKeys: ReadonlySet<string>;

  setMode: (mode: LinkPreviewPolicyMode) => void;
  setStripTrackingParams: (enabled: boolean) => void;
  addAllowDomain: (raw: string) => DomainMutationResult;
  removeAllowDomain: (domain: string) => void;
  addDenyDomain: (raw: string) => DomainMutationResult;
  removeDenyDomain: (domain: string) => void;
  trustDomain: (rawHostname: string) => DomainMutationResult;

  unlockPreview: (messageId: string, canonicalUrl: string) => void;
  dismissPreview: (messageId: string, canonicalUrl: string) => void;
  isPreviewUnlocked: (messageId: string, canonicalUrl: string) => boolean;

  /** Applies validated remote data without scheduling another write. */
  applyRemotePolicy: (policy: LinkPreviewPolicy, expectedEditSequence: number) => boolean;
  /** Applies a deliberate policy that can only remain on this device. */
  applyLocalOnlyPolicy: (policy: LinkPreviewPolicy) => void;
  applyExplicitPolicy: (policy: LinkPreviewPolicy) => void;
  applyFailClosedPolicy: (expectedEditSequence?: number) => boolean;
  setSyncState: (status: LinkPreviewSyncStatus) => void;
  setSyncError: (message: string) => void;
  setRecoveryDraft: (policy: LinkPreviewPolicy | null) => void;
  retrySync: () => void;
  refreshRecoveryBackup: () => Promise<void>;
  restoreRecoveryDraft: () => void;
  discardRecoveryDraft: () => void;

  reset: () => void;
}

function makePreviewKey(messageId: string, canonicalUrl: string): string {
  return `${messageId}\0${canonicalUrl}`;
}

async function getBackupStorageKey(): Promise<string | null> {
  try {
    const scope = await globalThis.electron?.connection?.preferenceScope?.();
    if (!scope?.serviceId || !scope?.accountKey) return null;
    return `${LOCAL_BACKUP_PREFIX}${scope.serviceId}:${scope.accountKey}`;
  } catch {
    return null;
  }
}

function isCurrentPolicyOperation(gen: number, editSequence: number): boolean {
  return gen === storeGeneration && useLinkPreviewStore.getState().editSequence === editSequence;
}

async function persistEncryptedLocalBackup(
  policy: LinkPreviewPolicy,
  gen: number,
  editSequence: number
): Promise<boolean> {
  if (!e2eeService.isInitialized || !isCurrentPolicyOperation(gen, editSequence)) return false;
  const sequence = ++backupSequence;
  const key = await getBackupStorageKey();
  if (!key || sequence !== backupSequence || !isCurrentPolicyOperation(gen, editSequence))
    return false;
  try {
    const ciphertext = await e2eeService.encryptPreferences(
      createLinkPreviewPolicyDocument(policy)
    );
    if (sequence !== backupSequence || !isCurrentPolicyOperation(gen, editSequence)) return true;
    if (!globalThis.localStorage) return false;
    globalThis.localStorage.setItem(key, ciphertext);
    return true;
  } catch {
    return false;
  }
}

// Keep the import source separate from an explicit device choice. It can
// only be offered for manual recovery, never applied as new consent.
export async function retainLegacyPolicy(
  policy: LinkPreviewPolicy,
  retireConflictingChoice = false
): Promise<boolean> {
  const gen = storeGeneration;
  const editSequence = storeEditSequence;
  const sequence = ++recoverySequence;
  try {
    const key = await getBackupStorageKey();
    if (!key || gen !== storeGeneration) return false;
    const ciphertext = await e2eeService.encryptPreferences(policy);
    if (
      sequence !== recoverySequence ||
      !isCurrentPolicyOperation(gen, editSequence) ||
      !globalThis.localStorage
    )
      return false;
    globalThis.localStorage.setItem(key + ':legacy', ciphertext);
    if (retireConflictingChoice) {
      backupSequence++;
      globalThis.localStorage.removeItem(key);
    }
    return true;
  } catch {
    return false;
  }
}

export type LocalBackupRead = {
  readonly policy: LinkPreviewPolicy;
  readonly source: 'verified-local' | 'legacy-recovery';
};

async function readBackupSlot(key: string): Promise<unknown> {
  try {
    const ciphertext = globalThis.localStorage?.getItem(key);
    return ciphertext ? await e2eeService.decryptPreferences<unknown>(ciphertext) : null;
  } catch {
    return null;
  }
}

export async function readEncryptedLocalBackup(): Promise<LocalBackupRead | null> {
  if (!e2eeService.isInitialized) return null;
  const key = await getBackupStorageKey();
  if (!key) return null;
  const primary = await readBackupSlot(key);
  const verifiedLocal = parseLinkPreviewPolicyDocument(primary);
  if (verifiedLocal) return { policy: verifiedLocal, source: 'verified-local' };

  // Neither an old-format primary nor the recovery slot can grant consent.
  // Leave unreadable ciphertext intact in case its key becomes available again.
  const recovery =
    parseRestrictiveLegacyLinkPreviewPolicy(primary) ??
    parseRestrictiveLegacyLinkPreviewPolicy(await readBackupSlot(key + ':legacy'));
  return recovery ? { policy: recovery, source: 'legacy-recovery' } : null;
}

async function drainCoarsePrivacySync(gen: number): Promise<void> {
  coarseSyncActiveGen = gen;
  try {
    while (coarseSyncDesired !== null && gen === storeGeneration) {
      const target = coarseSyncDesired;
      coarseSyncDesired = null;
      const privacyState = usePrivacyStore.getState();
      if (!privacyState.loaded) return;
      if (target !== privacyState.settings.allowEmbeddedContent) {
        await privacyState.updatePrivacy({ allowEmbeddedContent: target }).catch(() => {
          // The compatibility flag cannot authorize a preview.
        });
      }
    }
  } finally {
    if (coarseSyncActiveGen === gen) {
      coarseSyncActiveGen = null;
    }
  }
}

function persistLocalBackup(
  set: (partial: Partial<LinkPreviewState>) => void,
  policy: LinkPreviewPolicy,
  gen: number,
  editSequence: number
): void {
  void persistEncryptedLocalBackup(policy, gen, editSequence).then((saved) => {
    if (!saved && isCurrentPolicyOperation(gen, editSequence)) set({ localBackupWarning: true });
  });
}

function syncCoarsePrivacyFlag(policy: LinkPreviewPolicy, gen: number): void {
  const privacyState = usePrivacyStore.getState();
  if (!privacyState.loaded) return;
  coarseSyncDesired = deriveCoarseAllowEmbeddedContent(policy);
  if (coarseSyncActiveGen === gen) return;
  void drainCoarsePrivacySync(gen);
}

function queueExplicitPolicySave(
  policy: LinkPreviewPolicy,
  gen: number,
  editSequence: number
): void {
  void import('../../services/system/linkPreviewPolicySync')
    .then(({ linkPreviewPolicySyncService }) => {
      if (!isCurrentPolicyOperation(gen, editSequence)) return;
      linkPreviewPolicySyncService.queueExplicitPolicy(policy);
    })
    .catch(() => {
      // A stale import failure must not surface over a later deliberate choice.
    });
}

function commitPolicyMutation(
  set: (partial: Partial<LinkPreviewState>) => void,
  nextPolicy: LinkPreviewPolicy
): void {
  const gen = storeGeneration;
  const editSequence = ++storeEditSequence;
  set({
    policy: nextPolicy,
    hydrated: true,
    error: null,
    syncStatus: 'pending',
    recoveryDraft: null,
    conflictPolicy: null,
    localBackupWarning: false,
    editSequence,
  });
  persistLocalBackup(set, nextPolicy, gen, editSequence);
  syncCoarsePrivacyFlag(nextPolicy, gen);
  queueExplicitPolicySave(nextPolicy, gen, editSequence);
}

export const useLinkPreviewStore = wrapStore(
  create<LinkPreviewState>()(
    devtools(
      subscribeWithSelector((set, get) => ({
        policy: DEFAULT_LINK_PREVIEW_POLICY,
        hydrated: false,
        error: null,
        syncStatus: 'checking',
        recoveryDraft: null,
        conflictPolicy: null,
        localBackupWarning: false,
        editSequence: storeEditSequence,
        unlockedKeys: new Set<string>(),

        setMode: (mode) => {
          const current = get().policy;
          if (
            current.mode === mode &&
            get().hydrated &&
            !get().error &&
            !get().recoveryDraft &&
            get().syncStatus === null
          )
            return;
          commitPolicyMutation(set, { ...current, mode });
        },

        setStripTrackingParams: (enabled) => {
          const current = get().policy;
          const currentEnabled = current.stripTrackingParams !== false;
          if (currentEnabled === enabled && get().hydrated) return;
          commitPolicyMutation(set, { ...current, stripTrackingParams: enabled });
        },

        addAllowDomain: (raw) => {
          const normalized = normalizeDomainEntry(raw);
          if (!normalized) {
            return { ok: false, error: 'Enter a valid domain name (e.g. example.com).' };
          }
          const current = get().policy;
          if (current.allowDomains.includes(normalized)) {
            return { ok: true, domain: normalized };
          }
          if (current.allowDomains.length >= LINK_PREVIEW_LIMITS.maxDomainsPerList) {
            return {
              ok: false,
              error: `Allowlist is limited to ${LINK_PREVIEW_LIMITS.maxDomainsPerList} domains.`,
            };
          }
          commitPolicyMutation(set, {
            ...current,
            allowDomains: normalizeDomainList([...current.allowDomains, normalized]),
          });
          return { ok: true, domain: normalized };
        },

        removeAllowDomain: (domain) => {
          const current = get().policy;
          if (!current.allowDomains.includes(domain)) return;
          commitPolicyMutation(set, {
            ...current,
            allowDomains: current.allowDomains.filter((d) => d !== domain),
          });
        },

        addDenyDomain: (raw) => {
          const normalized = normalizeDomainEntry(raw);
          if (!normalized) {
            return { ok: false, error: 'Enter a valid domain name (e.g. example.com).' };
          }
          const current = get().policy;
          if (current.denyDomains.includes(normalized)) {
            return { ok: true, domain: normalized };
          }
          if (current.denyDomains.length >= LINK_PREVIEW_LIMITS.maxDomainsPerList) {
            return {
              ok: false,
              error: `Denylist is limited to ${LINK_PREVIEW_LIMITS.maxDomainsPerList} domains.`,
            };
          }
          commitPolicyMutation(set, {
            ...current,
            denyDomains: normalizeDomainList([...current.denyDomains, normalized]),
          });
          return { ok: true, domain: normalized };
        },

        removeDenyDomain: (domain) => {
          const current = get().policy;
          if (!current.denyDomains.includes(domain)) return;
          commitPolicyMutation(set, {
            ...current,
            denyDomains: current.denyDomains.filter((d) => d !== domain),
          });
        },

        trustDomain: (rawHostname) => {
          const current = get().policy;
          const res = applyTrustDomainToPolicy(current, rawHostname);
          if ('error' in res) {
            return {
              ok: false,
              error:
                res.error === 'list_full'
                  ? `Allowlist is limited to ${LINK_PREVIEW_LIMITS.maxDomainsPerList} domains.`
                  : 'Cannot trust an invalid domain.',
            };
          }
          commitPolicyMutation(set, res.policy);
          return { ok: true, domain: res.domain };
        },

        unlockPreview: (messageId, canonicalUrl) =>
          set((state) => {
            const key = makePreviewKey(messageId, canonicalUrl);
            if (state.unlockedKeys.has(key)) return state;
            const next = new Set(state.unlockedKeys);
            next.add(key);
            return { unlockedKeys: next };
          }),

        dismissPreview: (messageId, canonicalUrl) =>
          set((state) => {
            const key = makePreviewKey(messageId, canonicalUrl);
            if (!state.unlockedKeys.has(key)) return state;
            const next = new Set(state.unlockedKeys);
            next.delete(key);
            return { unlockedKeys: next };
          }),

        isPreviewUnlocked: (messageId, canonicalUrl) =>
          get().unlockedKeys.has(makePreviewKey(messageId, canonicalUrl)),

        applyRemotePolicy: (policy, expectedEditSequence) => {
          if (expectedEditSequence !== get().editSequence) return false;
          const gen = storeGeneration;
          set({
            policy,
            hydrated: true,
            error: null,
            syncStatus: null,
            recoveryDraft: null,
            conflictPolicy: null,
            localBackupWarning: false,
          });
          persistLocalBackup(set, policy, gen, get().editSequence);
          return true;
        },

        applyLocalOnlyPolicy: (policy) => {
          const gen = storeGeneration;
          set({
            policy,
            hydrated: true,
            error: null,
            syncStatus: 'local-only',
            recoveryDraft: null,
            conflictPolicy: null,
            localBackupWarning: false,
          });
          persistLocalBackup(set, policy, gen, get().editSequence);
        },

        applyExplicitPolicy: (policy) => commitPolicyMutation(set, policy),

        applyFailClosedPolicy: (expectedEditSequence) => {
          if (expectedEditSequence !== undefined && expectedEditSequence !== get().editSequence) {
            return false;
          }
          set({
            policy: DEFAULT_LINK_PREVIEW_POLICY,
            hydrated: true,
            syncStatus: null,
            recoveryDraft: null,
            conflictPolicy: null,
            error: null,
          });
          return true;
        },

        setSyncState: (syncStatus) => set({ syncStatus, error: null }),
        setSyncError: (error) => set({ error, syncStatus: null }),
        setConflictResult: (conflictPolicy, error) => set({ conflictPolicy, error }),
        setRecoveryDraft: (recoveryDraft) =>
          set({ recoveryDraft, syncStatus: recoveryDraft ? 'recovering' : null }),

        retrySync: () => {
          const gen = storeGeneration;
          const editSequence = get().editSequence;
          void import('../../services/system/linkPreviewPolicySync')
            .then(({ linkPreviewPolicySyncService }) => {
              if (!isCurrentPolicyOperation(gen, editSequence)) return;
              return linkPreviewPolicySyncService.retry();
            })
            .catch(() => {
              if (isCurrentPolicyOperation(gen, editSequence)) {
                set({ error: 'We could not verify your previous setting. Try again.' });
              }
            });
        },

        refreshRecoveryBackup: async () => {
          const { recoveryDraft, editSequence } = get();
          const policy = parseRestrictiveLegacyLinkPreviewPolicy(recoveryDraft);
          if (!policy) return;
          const gen = storeGeneration;
          const saved = await retainLegacyPolicy(policy);
          if (
            isCurrentPolicyOperation(gen, editSequence) &&
            get().recoveryDraft === recoveryDraft
          ) {
            set({ localBackupWarning: !saved });
          }
        },

        restoreRecoveryDraft: () => {
          const draft = get().recoveryDraft;
          if (!draft || (get().syncStatus === 'conflict' && !get().conflictPolicy)) return;
          get().applyExplicitPolicy(draft);
        },

        discardRecoveryDraft: () => {
          const conflict = get().syncStatus === 'conflict';
          set({ recoveryDraft: null, conflictPolicy: null, error: null, syncStatus: null });
          if (conflict) get().retrySync();
        },

        reset: () => {
          storeGeneration += 1;
          coarseSyncDesired = null;
          coarseSyncActiveGen = null;
          set({
            policy: DEFAULT_LINK_PREVIEW_POLICY,
            hydrated: false,
            error: null,
            syncStatus: 'checking',
            recoveryDraft: null,
            conflictPolicy: null,
            localBackupWarning: false,
            editSequence: storeEditSequence,
            unlockedKeys: new Set<string>(),
          });
        },
      })),
      { name: 'linkPreviewStore' }
    )
  )
);
