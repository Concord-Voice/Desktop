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
  sanitizeLinkPreviewPolicy,
  type LinkPreviewPolicy,
  type LinkPreviewPolicyMode,
} from '../../../shared/linkPreview';
import { e2eeService } from '../../services/e2ee/e2eeService';
import { usePrivacyStore } from './privacyStore';

const LOCAL_BACKUP_PREFIX = 'concord:link-preview-policy:';
let storeGeneration = 0;
let coarseSyncDesired: boolean | null = null;
let coarseSyncActiveGen: number | null = null;
let hasExplicitPreHydrationChoice = false;

export type DomainMutationResult =
  { readonly ok: true; readonly domain?: string } | { readonly ok: false; readonly error: string };

interface LinkPreviewState {
  policy: LinkPreviewPolicy;
  hydrated: boolean;
  error: string | null;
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

  hydrateFromRemote: (rawPolicy: unknown) => void;
  hydrateFromLocalBackupOrPrivacy: () => Promise<void>;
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

async function persistEncryptedLocalBackup(policy: LinkPreviewPolicy, gen: number): Promise<void> {
  if (!e2eeService.isInitialized || gen !== storeGeneration) return;
  const key = await getBackupStorageKey();
  if (!key || gen !== storeGeneration) return;
  try {
    const ciphertext = await e2eeService.encryptPreferences(policy);
    if (gen !== storeGeneration) return;
    globalThis.localStorage?.setItem(key, ciphertext);
  } catch {
    // Best-effort encrypted backup; remote E2EE PreferencesBlob remains primary.
  }
}

async function readEncryptedLocalBackup(): Promise<LinkPreviewPolicy | null> {
  if (!e2eeService.isInitialized) return null;
  const key = await getBackupStorageKey();
  if (!key) return null;
  try {
    const ciphertext = globalThis.localStorage?.getItem(key);
    if (!ciphertext) return null;
    const raw = await e2eeService.decryptPreferences<unknown>(ciphertext);
    return sanitizeLinkPreviewPolicy(raw);
  } catch {
    return null;
  }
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
          // Best-effort coarse sync; E2EE preferencesSync remains authoritative.
        });
      }
    }
  } finally {
    if (coarseSyncActiveGen === gen) {
      coarseSyncActiveGen = null;
    }
  }
}

function syncCoarsePrivacyFlag(policy: LinkPreviewPolicy, gen: number): void {
  const privacyState = usePrivacyStore.getState();
  if (!privacyState.loaded) return;
  coarseSyncDesired = deriveCoarseAllowEmbeddedContent(policy);
  if (coarseSyncActiveGen === gen) return;
  void drainCoarsePrivacySync(gen);
}

function flushPreferencesPush(): void {
  void import('../../services/system/preferencesSync')
    .then(({ preferencesSyncService }) => {
      preferencesSyncService.flushPush();
    })
    .catch(() => {
      // Ignore if preferencesSync is not initialized in unit tests.
    });
}

function commitPolicyMutation(
  set: (partial: Partial<LinkPreviewState>) => void,
  get: () => LinkPreviewState,
  nextPolicy: LinkPreviewPolicy
): void {
  const gen = storeGeneration;
  if (!get().hydrated) {
    hasExplicitPreHydrationChoice = true;
  }
  set({ policy: nextPolicy, hydrated: true, error: null });
  void persistEncryptedLocalBackup(nextPolicy, gen);
  syncCoarsePrivacyFlag(nextPolicy, gen);
  flushPreferencesPush();
}

export const useLinkPreviewStore = wrapStore(
  create<LinkPreviewState>()(
    devtools(
      subscribeWithSelector((set, get) => ({
        policy: DEFAULT_LINK_PREVIEW_POLICY,
        hydrated: false,
        error: null,
        unlockedKeys: new Set<string>(),

        setMode: (mode) => {
          const current = get().policy;
          if (current.mode === mode && get().hydrated) return;
          commitPolicyMutation(set, get, { ...current, mode });
        },

        setStripTrackingParams: (enabled) => {
          const current = get().policy;
          const currentEnabled = current.stripTrackingParams !== false;
          if (currentEnabled === enabled && get().hydrated) return;
          commitPolicyMutation(set, get, { ...current, stripTrackingParams: enabled });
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
          commitPolicyMutation(set, get, {
            ...current,
            allowDomains: normalizeDomainList([...current.allowDomains, normalized]),
          });
          return { ok: true, domain: normalized };
        },

        removeAllowDomain: (domain) => {
          const current = get().policy;
          if (!current.allowDomains.includes(domain)) return;
          commitPolicyMutation(set, get, {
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
          commitPolicyMutation(set, get, {
            ...current,
            denyDomains: normalizeDomainList([...current.denyDomains, normalized]),
          });
          return { ok: true, domain: normalized };
        },

        removeDenyDomain: (domain) => {
          const current = get().policy;
          if (!current.denyDomains.includes(domain)) return;
          commitPolicyMutation(set, get, {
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
          commitPolicyMutation(set, get, res.policy);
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

        hydrateFromRemote: (rawPolicy) => {
          if (hasExplicitPreHydrationChoice) {
            hasExplicitPreHydrationChoice = false;
            return;
          }
          const gen = storeGeneration;
          const sanitized = sanitizeLinkPreviewPolicy(rawPolicy);
          set({ policy: sanitized, hydrated: true, error: null });
          void persistEncryptedLocalBackup(sanitized, gen);
        },

        hydrateFromLocalBackupOrPrivacy: async () => {
          if (hasExplicitPreHydrationChoice) {
            hasExplicitPreHydrationChoice = false;
            return;
          }
          const gen = storeGeneration;
          const backup = await readEncryptedLocalBackup();
          if (gen !== storeGeneration || hasExplicitPreHydrationChoice) {
            hasExplicitPreHydrationChoice = false;
            return;
          }
          if (backup) {
            set({ policy: backup, hydrated: true, error: null });
            return;
          }
          let privacyState = usePrivacyStore.getState();
          if (!privacyState.loaded && typeof privacyState.fetchPrivacy === 'function') {
            await privacyState.fetchPrivacy().catch(() => undefined);
            if (gen !== storeGeneration || hasExplicitPreHydrationChoice) {
              hasExplicitPreHydrationChoice = false;
              return;
            }
            privacyState = usePrivacyStore.getState();
          }
          if (privacyState.loaded) {
            const migrated: LinkPreviewPolicy = {
              mode: privacyState.settings.allowEmbeddedContent ? 'allow_all' : 'deny_all',
              allowDomains: [],
              denyDomains: [],
              stripTrackingParams: true,
            };
            set({ policy: migrated, hydrated: true, error: null });
            void persistEncryptedLocalBackup(migrated, gen);
          }
        },

        reset: () => {
          storeGeneration += 1;
          coarseSyncDesired = null;
          coarseSyncActiveGen = null;
          hasExplicitPreHydrationChoice = false;
          set({
            policy: DEFAULT_LINK_PREVIEW_POLICY,
            hydrated: false,
            error: null,
            unlockedKeys: new Set<string>(),
          });
        },
      })),
      { name: 'linkPreviewStore' }
    )
  )
);
