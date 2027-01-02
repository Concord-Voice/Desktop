/**
 * Preferences Sync Service — encrypted cross-device sync for UI settings and layout.
 *
 * Watches settingsStore and layoutStore for changes, encrypts via e2eeService,
 * and pushes to the server. On login (or WebSocket notification from another device),
 * fetches + decrypts + applies remote preferences to local stores.
 *
 * Dependencies (settingsStore, layoutStore) are injected via .init() to break the
 * cyclic import: settingsStore → userStore → preferencesSync → settingsStore.
 */

import { e2eeService } from '../e2ee/e2eeService';
import { apiFetch } from './apiClient';
import { errorMessage } from '../../utils/runtime/redactError';
import { isValidPalette } from '../../utils/ui/colorUtils';
import type { AppearanceSettings } from '../../stores/ui/settingsStore';
import { getLastAcceptedGlobalRevision } from './clientGlobalPreferencesSync';
import {
  deriveLegacySidebarProfiles,
  migrateLegacySidebarState,
  normalizeSidebarProfiles,
  readServerLayout,
  SIDEBAR_COMPACT_BREAKPOINT,
  type ServerFolder,
  type SidebarDockPreference,
  type SidebarProfiles,
} from '../../stores/ui/layoutStore';
import {
  captureAuthLifecycle,
  isHydrationLifecycleCurrent,
  isSameAuthLifecycle,
  type AuthLifecycleSnapshot,
  type HydrationLifecycleGuard,
} from './postLoginHydrationLifecycle';

const DEBOUNCE_MS = 3000;
// Each retry waits twice as long as the one before, about six minutes in total.
const MAX_PUSH_RETRIES = 6;

type LegacyPanelMode = 'expanded' | 'collapsed' | 'hidden';

export interface LayoutPersistedState {
  sidebarProfiles?: SidebarProfiles;
  sidebarLayoutsDecoupled?: boolean;
  // Compatibility projection retained during the beta window.
  channelPanelPinned?: boolean;
  channelPanelWidth?: number;
  memberPanelMode?: LegacyPanelMode;
  memberPanelWidth?: number;
  friendsPanelMode?: LegacyPanelMode;
  serverBarHeight: number;
  folderBarHeight: number;
  serverFolders: ServerFolder[];
  serverOrder: string[];
}

export interface PreferencesSyncDeps {
  getAppearance: () => AppearanceSettings;
  setAppearance: (patch: AppearanceSettings) => void;
  getLayout: () => LayoutPersistedState;
  setLayout: (patch: Partial<LayoutPersistedState>) => void;
  applySidebarPreferences: (profiles: SidebarProfiles, decoupled: boolean) => void;
}

interface PreferencesBlob {
  v: 1;
  settings: AppearanceSettings;
  layout: LayoutPersistedState;
  // Read-only one-time migration source. New policy writes never enter this blob.
  linkPreviews?: unknown;
}

interface PreferencesResponse {
  preferences: { encrypted_data: string; version: number } | null;
}

export interface PreferencesHydrationResult {
  readonly readFailed?: true;
  readonly legacyLinkPreviewCandidate: unknown;
  readonly expectedPreferencesVersion: number | undefined;
}

const NO_LEGACY_POLICY: PreferencesHydrationResult = {
  legacyLinkPreviewCandidate: undefined,
  expectedPreferencesVersion: undefined,
};

const READ_FAILED = { ...NO_LEGACY_POLICY, readFailed: true } as const;

function projectLegacyMode(dock: SidebarDockPreference): LegacyPanelMode {
  if (!dock.pinned) return 'hidden';
  return dock.width < SIDEBAR_COMPACT_BREAKPOINT ? 'collapsed' : 'expanded';
}

function normalizeRemoteSidebarLayout(remote: LayoutPersistedState): {
  profiles: SidebarProfiles;
  decoupled: boolean;
} {
  const profiles =
    remote.sidebarProfiles === undefined
      ? deriveLegacySidebarProfiles(remote)
      : normalizeSidebarProfiles(remote.sidebarProfiles);
  return {
    profiles,
    decoupled:
      typeof remote.sidebarLayoutsDecoupled === 'boolean' ? remote.sidebarLayoutsDecoupled : false,
  };
}

/** Diff and apply remote appearance settings to the local settings store. */
function applyRemoteAppearance(remote: AppearanceSettings, deps: PreferencesSyncDeps): void {
  // Self-Hosted#113: a service-supplied preferences blob must never override a
  // newer trusted device-global client revision (nor use untrusted timestamps).
  if (getLastAcceptedGlobalRevision() > 0) return;

  const current = deps.getAppearance();
  const patched = { ...current };
  let changed = false;

  if (remote.theme !== current.theme) {
    patched.theme = remote.theme;
    changed = true;
  }
  if (remote.fontSize !== current.fontSize) {
    patched.fontSize = remote.fontSize;
    changed = true;
  }
  if (remote.compactMode !== current.compactMode) {
    patched.compactMode = remote.compactMode;
    changed = true;
  }

  // A saved palette also exists under a preset scheme, so it is compared on its own.
  // Without one, a palette that another account left here would be uploaded into this one.
  if (
    (isValidPalette(remote.customColors) ||
      (remote.customColors === null && remote.colorScheme !== 'custom')) &&
    JSON.stringify(remote.customColors) !== JSON.stringify(current.customColors)
  ) {
    patched.customColors = remote.customColors;
    changed = true;
  }
  // 'custom' without a usable palette would leave the app with no colours to apply.
  if (
    remote.colorScheme !== current.colorScheme &&
    (remote.colorScheme !== 'custom' || isValidPalette(patched.customColors))
  ) {
    patched.colorScheme = remote.colorScheme;
    changed = true;
  }

  if (changed) {
    deps.setAppearance(patched);
  }
}

function applyRemoteLayout(remote: PreferencesBlob['layout'], deps: PreferencesSyncDeps): void {
  // Without this, a damaged document would fail the whole read or reset the sidebars.
  if (typeof remote !== 'object' || remote === null) return;
  const current = deps.getLayout();
  const patch: Partial<LayoutPersistedState> = {};
  const sidebar = normalizeRemoteSidebarLayout(remote);

  deps.applySidebarPreferences(sidebar.profiles, sidebar.decoupled);

  const { serverBarHeight, folderBarHeight, serverFolders, serverOrder } = readServerLayout(remote);

  if (serverBarHeight !== undefined && serverBarHeight !== current.serverBarHeight) {
    patch.serverBarHeight = serverBarHeight;
  }
  if (folderBarHeight !== undefined && folderBarHeight !== current.folderBarHeight) {
    patch.folderBarHeight = folderBarHeight;
  }

  // Deep-compared fields
  if (serverFolders && JSON.stringify(serverFolders) !== JSON.stringify(current.serverFolders)) {
    patch.serverFolders = serverFolders;
  }
  if (serverOrder && JSON.stringify(serverOrder) !== JSON.stringify(current.serverOrder)) {
    patch.serverOrder = serverOrder;
  }

  if (Object.keys(patch).length > 0) {
    deps.setLayout(patch);
  }
}

/**
 * The account's layout with this device's unsent edits. `before` is the layout from before the
 * first edit, or the account's layout at the last read since then.
 */
function mergePendingLayout(
  remote: LayoutPersistedState,
  before: LayoutPersistedState,
  now: LayoutPersistedState,
  accountRead: boolean
): LayoutPersistedState {
  const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
  const { profiles, decoupled } = normalizeRemoteSidebarLayout(remote);
  const dock = (context: 'dm' | 'server', side: 'left' | 'right'): SidebarDockPreference => {
    const local = now.sidebarProfiles?.[context][side];
    const old = before.sidebarProfiles?.[context][side];
    const account = profiles[context][side];
    return {
      width: local && local.width !== old?.width ? local.width : account.width,
      pinned: local && local.pinned !== old?.pinned ? local.pinned : account.pinned,
    };
  };
  const merged = {
    ...remote,
    sidebarProfiles: {
      dm: { left: dock('dm', 'left'), right: dock('dm', 'right') },
      server: { left: dock('server', 'left'), right: dock('server', 'right') },
    },
    sidebarLayoutsDecoupled:
      now.sidebarLayoutsDecoupled === before.sidebarLayoutsDecoupled
        ? decoupled
        : now.sidebarLayoutsDecoupled,
  };
  if (now.serverBarHeight !== before.serverBarHeight) merged.serverBarHeight = now.serverBarHeight;
  if (now.folderBarHeight !== before.folderBarHeight) merged.folderBarHeight = now.folderBarHeight;
  // A folder edit is safe to keep only if it started from the account's own folders.
  // Otherwise it would replace folders that this device never showed.
  const { serverFolders, serverOrder } = readServerLayout(remote);
  const edited =
    !same(now.serverFolders, before.serverFolders) || !same(now.serverOrder, before.serverOrder);
  if (
    edited &&
    (accountRead ||
      (same(serverFolders ?? before.serverFolders, before.serverFolders) &&
        same(serverOrder ?? before.serverOrder, before.serverOrder)))
  ) {
    merged.serverFolders = now.serverFolders;
    merged.serverOrder = now.serverOrder;
  }
  return merged;
}

class PreferencesSyncService {
  // Bounded retry for a startup 401. A transient auth-bootstrap race can 401 the
  // very first preferences fetch even though the token is valid (proven by the
  // WS connecting moments later on the same token). Little else
  // re-triggers fetchAndApply for a single-device user — a 'preferences_updated' WS
  // push, a reconnect, or the read before an upload retry — so without this a transient 401 silently
  // skips the remote-preference PULL for the whole session. The precipitating
  // 401's exact server-side cause is unpinned; the bounded retry is the net.
  private static readonly MAX_AUTH_RETRIES = 2;
  private static readonly AUTH_RETRY_DELAY_MS = 1500;
  private authRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private unsubscribers: (() => void)[] = [];
  private isApplyingRemote = false;
  private deps: PreferencesSyncDeps | null = null;
  /**
   * Saved changes that no upload has confirmed yet, so the server copy is older. A remote
   * read keeps them, also when another device changed the same setting: the server copy has
   * no time per setting. In the layout only the edited parts are kept: see mergePendingLayout.
   */
  private pendingAppearance: Partial<AppearanceSettings> = {};
  private pendingLayout = false;
  // The layout from before the first change that still waits.
  private layoutBeforeEdit: LayoutPersistedState | null = null;
  // This device took over the account's document since sign-in. Until then an upload would
  // replace settings that this device never saw. Only a new sign-in clears it: a password
  // change keeps the account but starts a new auth generation.
  private accountRead = false;
  private watchGeneration = 0;
  // The sign-in that the watchers and the waiting changes belong to.
  private watchedSession: AuthLifecycleSnapshot | null = null;
  // A whole-document PUT must not discard an unread or unmigrated legacy policy.
  private initialReadPending = false;
  // The read after sign-in replaces local changes. Once that read has failed, or after a
  // password change, the next one keeps them.
  private firstReadReplacesLocal = false;
  private pushRetries = 0;
  // The last upload failed. Other devices may have saved since, so read before the next one.
  private readBeforePush = false;
  private retryReadActive = false;
  private blockedPush = false;
  private retrySourceRead = false;
  private legacySource: PreferencesHydrationResult = NO_LEGACY_POLICY;
  private readSequence = 0;
  private readonly activePushControllers = new Set<AbortController>();

  init(deps: PreferencesSyncDeps): void {
    if (this.deps) return; // idempotent for HMR
    this.deps = deps;
  }

  private requireDeps(): PreferencesSyncDeps {
    if (!this.deps) {
      throw new Error(
        'PreferencesSyncService.init() must be called before use — see App.tsx bootstrap'
      );
    }
    return this.deps;
  }

  /**
   * Fetch preferences from server, decrypt, and apply to local stores.
   * If the server has no preferences yet, pushes current local state as initial sync.
   * Changes that still wait for an upload are kept, unless the very first read after sign-in
   * succeeds.
   */
  async fetchAndApply(
    guard?: HydrationLifecycleGuard,
    attempt = 0,
    sourceOnly = false
  ): Promise<PreferencesHydrationResult> {
    const generation = this.watchGeneration;
    const sequence = ++this.readSequence;
    this.retrySourceRead = false;
    const isCurrent = (): boolean =>
      sequence === this.readSequence && this.isOperationCurrent(generation, guard);
    if (!e2eeService.isInitialized || !isCurrent()) return READ_FAILED;

    // A fresh fetch supersedes any pending bounded auth-retry — clear it so a
    // stale retry can't fire after a newer trigger (e.g. a cross-device
    // 'preferences_updated' WS push) and re-apply older remote state. Only the
    // in-flight retry chain should own the timer; on the retry path the timer is
    // already null (cleared in scheduleAuthRetry's callback), so this is a no-op.
    if (this.authRetryTimer) {
      clearTimeout(this.authRetryTimer);
      this.authRetryTimer = null;
    }
    this.requireDeps(); // throws if init() was not called

    try {
      const res = await apiFetch(
        '/api/v1/users/me/preferences',
        guard ? { signal: guard.signal } : undefined,
        { authoritative: false }
      );
      if (!isCurrent()) return READ_FAILED;
      if (!res.ok) {
        if (!sourceOnly) this.handleFetchFailure(res.status, attempt, guard, generation);
        return READ_FAILED;
      }

      const data = (await res.json()) as PreferencesResponse;
      if (!isCurrent()) return READ_FAILED;

      if (sourceOnly) {
        return await this.readLegacySource(data, guard, generation, isCurrent);
      }
      return await this.applyFetchedPreferencesResponse(data, guard, generation, isCurrent);
    } catch (err) {
      if (!isCurrent()) return READ_FAILED;
      console.warn('[PrefsSync] Failed to fetch/apply preferences:', errorMessage(err));
      return READ_FAILED;
    } finally {
      // A token rotation ends the hydration guard, but the account is the same and still unread.
      if (sequence === this.readSequence && this.isOperationCurrent(generation)) {
        this.scheduleSourceRecovery(sourceOnly);
      }
    }
  }

  private scheduleSourceRecovery(sourceOnly: boolean): void {
    if (!this.initialReadPending) return;
    this.firstReadReplacesLocal = false;
    if (this.authRetryTimer) return;
    this.retrySourceRead = true;
    if (this.blockedPush && !sourceOnly && !this.retryReadActive) this.schedulePush();
  }

  private async readLegacySource(
    data: PreferencesResponse,
    guard: HydrationLifecycleGuard | undefined,
    generation: number,
    isCurrent: () => boolean
  ): Promise<PreferencesHydrationResult> {
    // Protect any legacy policy without replaying stale appearance or layout. If no read
    // succeeded since sign-in, the account's settings are new here, so take them over.
    const row = data.preferences;
    const blob =
      row === null
        ? null
        : await this.decryptRemotePreferences(row.encrypted_data, guard, generation);
    if (!isCurrent() || (row !== null && blob?.v !== 1)) return READ_FAILED;
    if (this.initialReadPending && !this.accountRead) {
      if (blob) this.applyRemote(blob);
      this.accountRead = true;
    }
    this.initialReadPending = false;
    this.legacySource = {
      legacyLinkPreviewCandidate: blob?.linkPreviews,
      expectedPreferencesVersion: row?.version,
    };
    return this.legacySource;
  }

  private async applyFetchedPreferencesResponse(
    data: PreferencesResponse,
    guard: HydrationLifecycleGuard | undefined,
    generation: number,
    isCurrent: () => boolean
  ): Promise<PreferencesHydrationResult> {
    if (data.preferences === null) {
      if (!isCurrent()) return READ_FAILED;
      this.accountRead = true;
      this.initialReadPending = false;
      this.blockedPush = false;
      this.legacySource = NO_LEGACY_POLICY;
      console.debug('[PrefsSync] No server preferences, pushing local state');
      await this.pushPreferences(guard, generation);
      return NO_LEGACY_POLICY;
    }

    const blob = await this.decryptRemotePreferences(
      data.preferences.encrypted_data,
      guard,
      generation
    );
    if (blob?.v !== 1) {
      if (blob !== null) console.warn('[PrefsSync] Unknown preferences version:', blob.v);
      return READ_FAILED;
    }
    if (!isCurrent()) return READ_FAILED;

    // The first read after sign-in always applies. A change that the server already has
    // needs no upload, even if its own upload looked like a failure.
    if (this.initialReadPending && this.firstReadReplacesLocal) this.clearPending();
    else this.confirmSaved(blob);
    this.applyRemote(blob);
    this.accountRead = true;

    this.initialReadPending = false;
    this.readBeforePush = false;
    this.legacySource = {
      legacyLinkPreviewCandidate: blob.linkPreviews,
      expectedPreferencesVersion: data.preferences.version,
    };
    if (this.blockedPush) {
      this.blockedPush = false;
      this.schedulePush();
    } else if (
      this.hasPending() &&
      !this.retryReadActive &&
      !this.debounceTimer &&
      this.activePushControllers.size === 0
    ) {
      // An upload that ran out of retries left this change here. The server is reachable again.
      this.schedulePush();
    }
    console.debug('[PrefsSync] Applied remote preferences v' + data.preferences.version);
    return this.legacySource;
  }

  /** Apply the account's document and keep the changes that still wait for an upload. */
  private applyRemote(blob: PreferencesBlob): void {
    const deps = this.requireDeps();
    this.isApplyingRemote = true;
    try {
      // A setting that the document lacks keeps its value here.
      applyRemoteAppearance(
        { ...deps.getAppearance(), ...blob.settings, ...this.pendingAppearance },
        deps
      );
      if (!this.pendingLayout) {
        applyRemoteLayout(blob.layout, deps);
      } else if (this.layoutBeforeEdit && blob.layout && typeof blob.layout === 'object') {
        const now = deps.getLayout();
        applyRemoteLayout(blob.layout, deps); // the account's layout, as this device stores it
        const account = deps.getLayout();
        applyRemoteLayout(
          mergePendingLayout(account, this.layoutBeforeEdit, now, this.accountRead),
          deps
        );
        this.layoutBeforeEdit = account;
      }
    } finally {
      setTimeout(() => {
        this.isApplyingRemote = false;
      }, 0);
    }
  }

  private handleFetchFailure(
    status: number,
    attempt: number,
    guard: HydrationLifecycleGuard | undefined,
    generation: number
  ): void {
    if (status === 401 && attempt < PreferencesSyncService.MAX_AUTH_RETRIES) {
      console.warn(
        '[PrefsSync] preferences fetch 401 (auth not settled?); retrying',
        attempt + 1,
        'of',
        PreferencesSyncService.MAX_AUTH_RETRIES
      );
      this.scheduleAuthRetry(attempt + 1, guard, generation);
      return;
    }
    console.warn('[PrefsSync] Failed to fetch preferences: ' + status);
  }

  private async decryptRemotePreferences(
    encryptedData: string,
    guard: HydrationLifecycleGuard | undefined,
    generation: number
  ): Promise<PreferencesBlob | null> {
    const blob = await e2eeService.decryptPreferences<PreferencesBlob>(encryptedData);
    return this.isOperationCurrent(generation, guard) ? blob : null;
  }

  /**
   * Schedule a single bounded retry of fetchAndApply after AUTH_RETRY_DELAY_MS.
   * Replaces any pending retry so retries never stack; cleared by stopWatching.
   */
  private scheduleAuthRetry(
    nextAttempt: number,
    guard: HydrationLifecycleGuard | undefined,
    generation: number
  ): void {
    if (this.authRetryTimer) clearTimeout(this.authRetryTimer);
    this.authRetryTimer = setTimeout(() => {
      this.authRetryTimer = null;
      if (!this.isOperationCurrent(generation, guard)) return;
      void this.fetchAndApply(guard, nextAttempt)
        .then(async (result) => {
          if (result.readFailed || !this.isOperationCurrent(generation, guard)) return;
          const { linkPreviewPolicySyncService } = await import('./linkPreviewPolicySync');
          if (!this.isOperationCurrent(generation, guard)) return;
          await linkPreviewPolicySyncService.hydrate({
            guard,
            legacyCandidate: result.legacyLinkPreviewCandidate,
            expectedPreferencesVersion: result.expectedPreferencesVersion,
          });
        })
        .catch(() => console.warn('[PrefsSync] Unable to retry policy migration'));
    }, PreferencesSyncService.AUTH_RETRY_DELAY_MS);
  }

  /**
   * Start watching local stores for changes and schedule debounced pushes.
   */
  startWatching(initialReadPending: boolean | 'refresh-before-save' = false): void {
    // A reconnect starts this again in the same session. Another account must not get the
    // waiting changes, and not every sign-out path calls stopWatching.
    const sameSession = this.watchedSession !== null && isSameAuthLifecycle(this.watchedSession);
    const { pendingAppearance, pendingLayout, layoutBeforeEdit } = this;
    this.stopWatching();
    this.watchedSession = captureAuthLifecycle();
    if (sameSession) {
      this.pendingAppearance = pendingAppearance;
      this.pendingLayout = pendingLayout;
      this.layoutBeforeEdit = layoutBeforeEdit;
      this.blockedPush = this.hasPending();
      // Other devices may have saved during the outage. A successful read clears this.
      this.readBeforePush = true;
    }
    // A temporary password-change pause cancels the old read. Recheck the
    // current source before the next write without replaying layout or theme.
    this.initialReadPending = initialReadPending !== false;
    this.firstReadReplacesLocal = initialReadPending === true && !sameSession;
    if (this.firstReadReplacesLocal) this.accountRead = false;
    this.retrySourceRead = initialReadPending === 'refresh-before-save';

    this.requireDeps(); // throws if init() was not called

    // Watch settings store — poll-based via subscribe selector
    // We use a Zustand-compatible subscribe pattern via the deps layer.
    // Since deps abstracts the store, we schedule pushes whenever deps
    // report changes. The actual Zustand subscription is wired by the
    // caller (see App.tsx bootstrap) — here we just need to ensure the
    // stores are importable. For backward compatibility with existing
    // callers that expect startWatching to set up Zustand subscriptions,
    // we dynamically import the stores.

    // Dynamic import to avoid the cyclic dependency at module load time.
    // These are lazy — they resolve from the already-loaded module registry.
    // Capture the generation so stale callbacks (from a stop/restart race) are discarded.
    const gen = this.watchGeneration;

    Promise.all([
      import('../../stores/ui/settingsStore'),
      import('../../stores/ui/draftSettingsStore'),
    ])
      .then(([{ useSettingsStore }, { useDraftSettingsStore }]) => {
        if (gen !== this.watchGeneration) return; // stale — service was stopped/restarted
        // Push when the SAVED appearance changes. A preview changes only the live store,
        // and Apply changes only the drafts, so both stores are watched.
        const saved = () => this.requireDeps().getAppearance();
        let last = saved();
        let queued = false;
        // One action can write both stores, and the state between the writes was never
        // saved, so compare once per task.
        const onChange = () => {
          if (queued) return;
          if (this.isApplyingRemote) {
            last = saved();
            return;
          }
          queued = true;
          queueMicrotask(() => {
            queued = false;
            if (gen !== this.watchGeneration) return;
            const next = saved();
            const changed = Object.entries(next).filter(
              ([key, value]) =>
                JSON.stringify(value) !== JSON.stringify(last[key as keyof AppearanceSettings])
            );
            last = next;
            if (changed.length === 0) return;
            Object.assign(this.pendingAppearance, Object.fromEntries(changed));
            // A palette edit is visible only with the custom scheme, so they stay together.
            if ('customColors' in this.pendingAppearance && next.colorScheme === 'custom') {
              this.pendingAppearance.colorScheme = 'custom';
            }
            this.schedulePush();
          });
        };
        this.unsubscribers.push(
          useSettingsStore.subscribe(onChange),
          useDraftSettingsStore.subscribe(onChange)
        );
      })
      .catch(() => {
        /* module already loaded — should not fail */
      });

    import('../../stores/ui/layoutStore')
      .then(({ useLayoutStore }) => {
        if (gen !== this.watchGeneration) return; // stale — service was stopped/restarted
        const unsubLayout = useLayoutStore.subscribe(
          (state) => ({
            dmSidebarProfile: state.sidebarProfiles.dm,
            serverSidebarProfile: state.sidebarProfiles.server,
            sidebarLayoutsDecoupled: state.sidebarLayoutsDecoupled,
            serverBarHeight: state.serverBarHeight,
            folderBarHeight: state.folderBarHeight,
            serverFolders: state.serverFolders,
            serverOrder: state.serverOrder,
          }),
          (_next, previous) => {
            if (this.isApplyingRemote) return;
            if (!this.pendingLayout) {
              const { dmSidebarProfile: dm, serverSidebarProfile: server, ...rest } = previous;
              this.layoutBeforeEdit = { ...rest, sidebarProfiles: { dm, server } };
            }
            this.pendingLayout = true;
            this.schedulePush();
          },
          { equalityFn: (a, b) => JSON.stringify(a) === JSON.stringify(b) }
        );
        this.unsubscribers.push(unsubLayout);
      })
      .catch(() => {
        /* module already loaded — should not fail */
      });
  }

  /**
   * Stop watching stores, cancel timers and uploads, and drop the changes that still wait.
   */
  stopWatching(): void {
    this.watchGeneration++;
    this.watchedSession = null;
    this.readSequence++;
    this.retrySourceRead = false;
    this.initialReadPending = false;
    this.blockedPush = false;
    this.clearPending();
    this.pushRetries = 0;
    this.readBeforePush = false;
    this.retryReadActive = false;
    this.legacySource = NO_LEGACY_POLICY;
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers = [];
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.authRetryTimer) {
      clearTimeout(this.authRetryTimer);
      this.authRetryTimer = null;
    }
    for (const controller of this.activePushControllers) {
      controller.abort();
    }
    this.activePushControllers.clear();
  }

  resumeAfterPolicySync(): void {
    if (!this.blockedPush || this.initialReadPending) return;
    this.blockedPush = false;
    this.schedulePush();
  }

  /**
   * Collect current state, encrypt, and push to server.
   */
  async pushPreferences(
    guard?: HydrationLifecycleGuard,
    generation = this.watchGeneration
  ): Promise<void> {
    if (!e2eeService.isInitialized || !this.isOperationCurrent(generation, guard)) return;

    if (this.initialReadPending && this.retrySourceRead) {
      // A failed reread must leave this edit queued for a successful manual retry.
      this.blockedPush = true;
      const source = await this.fetchAndApply(guard, 0, true);
      if (!this.isOperationCurrent(generation, guard)) return;
      if (source.readFailed) {
        this.scheduleRetry();
        return;
      }
    }
    if (this.initialReadPending) {
      this.blockedPush = true;
      return;
    }
    this.blockedPush = false;
    await this.pushAfterPolicyMigration(guard, generation);
  }

  private async pushAfterPolicyMigration(
    guard: HydrationLifecycleGuard | undefined,
    generation: number
  ): Promise<void> {
    if (this.legacySource.legacyLinkPreviewCandidate !== undefined) {
      const source = this.legacySource;
      const isCurrentSource = () =>
        this.isOperationCurrent(generation, guard) && this.legacySource === source;
      const { linkPreviewPolicySyncService } = await import('./linkPreviewPolicySync');
      if (!isCurrentSource()) return;
      const ready = await linkPreviewPolicySyncService.canReplaceLegacy({
        guard,
        legacyCandidate: source.legacyLinkPreviewCandidate,
        expectedPreferencesVersion: source.expectedPreferencesVersion,
      });
      if (!this.isOperationCurrent(generation, guard)) return;
      if (this.legacySource !== source) {
        // A conflict refresh replaced the source while this save was awaiting
        // migration. Re-evaluate the user's pending edit against the new source.
        this.blockedPush = true;
        if (ready || this.legacySource.legacyLinkPreviewCandidate === undefined)
          this.resumeAfterPolicySync();
        return;
      }
      if (!ready) {
        this.blockedPush = true;
        return;
      }
      this.blockedPush = false;
      this.legacySource = NO_LEGACY_POLICY;
    }
    await this.sendPreferences(guard, generation);
  }

  /** The document that this device would upload now. */
  private buildBlob(): PreferencesBlob {
    const settings = this.requireDeps().getAppearance();
    const layout = this.requireDeps().getLayout();
    const sidebarProfiles = normalizeSidebarProfiles(
      layout.sidebarProfiles ?? migrateLegacySidebarState(layout)
    );
    const liveDm = sidebarProfiles.dm;

    return {
      v: 1,
      settings: {
        theme: settings.theme,
        colorScheme: settings.colorScheme,
        fontSize: settings.fontSize,
        compactMode: settings.compactMode,
        reduceAnimations: settings.reduceAnimations,
        uiScale: settings.uiScale,
        highContrast: settings.highContrast,
        customColors: settings.customColors,
        // appFont/dyslexicSupport ride in the encrypted blob (the type requires the
        // full AppearanceSettings) but are NOT yet applied cross-device on pull —
        // matching the existing applyRemoteAppearance omission of uiScale/highContrast/
        // reduceAnimations. Active cross-device font sync is a follow-up (#1642 deferred).
        appFont: settings.appFont,
        dyslexicSupport: settings.dyslexicSupport,
        // #2369. Rides the blob on the same terms as appFont/dyslexicSupport
        // above: synced, but deliberately NOT applied cross-device on pull
        // (applyRemoteAppearance is untouched). Do not describe this feature
        // as cross-device. `v` stays 1 — preferencesSync rejects a non-1 blob
        // WHOLESALE, so bumping it would silently disable all theme and layout
        // sync for every not-yet-updated device in the fleet.
        gifPlayback: settings.gifPlayback,
        // #2366. Same terms as appFont above: synced, NOT applied on pull, `v` stays 1.
        fontMode: settings.fontMode,
        fontHeadings: settings.fontHeadings,
        fontNavigation: settings.fontNavigation,
        fontMessages: settings.fontMessages,
        // Tray icon style. Same terms as appFont: synced, NOT applied on pull, `v` stays 1.
        trayIconStyle: settings.trayIconStyle,
        // #36. Same terms as appFont: synced, NOT applied on pull, `v` stays 1.
        backgroundAtmosphere: settings.backgroundAtmosphere,
      },
      layout: {
        sidebarProfiles,
        sidebarLayoutsDecoupled: layout.sidebarLayoutsDecoupled === true,
        channelPanelPinned: liveDm.left.pinned,
        channelPanelWidth: liveDm.left.width,
        memberPanelMode: projectLegacyMode(liveDm.right),
        memberPanelWidth: liveDm.right.width,
        friendsPanelMode: projectLegacyMode(liveDm.right),
        serverBarHeight: layout.serverBarHeight,
        folderBarHeight: layout.folderBarHeight,
        serverFolders: layout.serverFolders,
        serverOrder: layout.serverOrder,
      },
    };
  }

  private async sendPreferences(
    guard: HydrationLifecycleGuard | undefined,
    generation: number
  ): Promise<void> {
    const blob = this.buildBlob();
    const controller = new AbortController();
    const abortPush = (): void => controller.abort();
    guard?.signal.addEventListener('abort', abortPush, { once: true });
    this.activePushControllers.add(controller);
    const isCurrent = (): boolean =>
      this.activePushControllers.has(controller) &&
      !controller.signal.aborted &&
      this.isOperationCurrent(generation, guard);

    try {
      const encrypted = await e2eeService.encryptPreferences(blob);
      if (!isCurrent()) return;

      const res = await apiFetch(
        '/api/v1/users/me/preferences',
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ encrypted_data: encrypted }),
          signal: controller.signal,
        },
        { authoritative: false }
      );
      if (!isCurrent()) return;

      if (res.ok) {
        this.pushRetries = 0;
        this.confirmSaved(blob);
        console.debug('[PrefsSync] Pushed preferences');
        return;
      }
      console.warn('[PrefsSync] Push failed:', res.status);
      // A refused upload would be refused again. A 401 here can be a failed token refresh.
      const refused =
        res.status >= 400 && res.status < 500 && ![401, 408, 429].includes(res.status);
      if (refused) this.confirmSaved(blob);
      else this.retryPush();
    } catch (err) {
      if (!isCurrent()) return;
      console.warn('[PrefsSync] Push error:', errorMessage(err));
      this.retryPush();
    } finally {
      guard?.signal.removeEventListener('abort', abortPush);
      this.activePushControllers.delete(controller);
    }
  }

  /** Upload a waiting change now instead of when its delay ends. */
  async flushPendingPush(): Promise<void> {
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    else if (!this.hasPending()) return;
    this.debounceTimer = null;
    await this.pushNow(this.watchGeneration);
  }

  private hasPending(): boolean {
    return this.pendingLayout || Object.keys(this.pendingAppearance).length > 0;
  }

  private clearPending(): void {
    this.pendingAppearance = {};
    this.pendingLayout = false;
    this.layoutBeforeEdit = null;
  }

  /** Stop waiting for the changes that `blob` contains. A newer change keeps waiting. */
  private confirmSaved(blob: PreferencesBlob): void {
    const waiting = Object.entries(this.pendingAppearance).filter(
      ([key, value]) =>
        JSON.stringify(value) !== JSON.stringify(blob.settings?.[key as keyof AppearanceSettings])
    );
    this.pendingAppearance = Object.fromEntries(waiting);
    this.pendingLayout &&= JSON.stringify(blob.layout) !== JSON.stringify(this.buildBlob().layout);
  }

  /** Upload again later. The changes keep waiting when the retries run out. */
  private retryPush(): void {
    this.readBeforePush = true;
    this.scheduleRetry();
  }

  private scheduleRetry(): void {
    if (this.debounceTimer || this.pushRetries >= MAX_PUSH_RETRIES) return;
    this.schedulePush(this.pushRetries + 1);
  }

  private pushNow(generation: number): Promise<void> {
    return this.readBeforePush
      ? this.readThenPush(generation)
      : this.pushPreferences(undefined, generation);
  }

  /** Take over what other devices saved, then upload the changes that still wait. */
  private async readThenPush(generation: number): Promise<void> {
    if (!this.isOperationCurrent(generation)) return;
    this.retryReadActive = true;
    const result = await this.fetchAndApply();
    if (!this.isOperationCurrent(generation)) return;
    this.retryReadActive = false;
    if (result.readFailed) {
      this.retryPush();
    } else if (this.hasPending()) {
      // An older read that this one replaced can have set a timer. This upload covers it.
      if (this.debounceTimer) clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
      await this.pushPreferences(undefined, generation);
    }
  }

  private schedulePush(retry = 0): void {
    this.pushRetries = retry;

    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    const generation = this.watchGeneration;
    const timer = setTimeout(
      () => {
        if (this.debounceTimer !== timer) return;
        this.debounceTimer = null;
        void this.pushNow(generation);
      },
      DEBOUNCE_MS * 2 ** retry
    );
    this.debounceTimer = timer;
  }

  private isOperationCurrent(generation: number, guard?: HydrationLifecycleGuard): boolean {
    return (
      generation === this.watchGeneration &&
      (this.watchedSession === null || isSameAuthLifecycle(this.watchedSession)) &&
      isHydrationLifecycleCurrent(guard)
    );
  }
}

// Singleton
export const preferencesSyncService = new PreferencesSyncService();
