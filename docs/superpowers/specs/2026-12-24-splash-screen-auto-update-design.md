# Splash-Screen Auto-Update, Silent Windows NSIS Install, Header Update UI, Voice-Call Update Recovery, and Changelog Modal Overhaul — Design Spec

**Date:** 2026-12-24
**Branch:** `splash_screen_auto_update` (base `origin/main` `7097ac318`, which includes `4cc3b2406`)
**Mode:** Ad-hoc (`issueless: ad-hoc`), Approach `Dynamic`, Task Handling `On-the-Loop`
**Related History & Issues:**
- **Hosted#2402** — Windows packaging migration from Squirrel.Windows to NSIS (`MakerNsis`, sibling `$INSTDIR` / `pending\` cache layout)
- **Hosted#2455** — Cached Windows update Authenticode verification and pending-cache cleanup boundary
- **Desktop#45 (`#477`)** — Two-layer staged rollout (`stagedRollout.ts`) and 60s post-update stability window / local crash-loop blocklist (`updateSafety.ts`)
- **Desktop#48 / #94 / #95 (`#492`, `#510`, `#543`)** — Update channels (`stable`, `prerelease`, `pilot`), `updateChannelPrefs.ts`, `UpdateChannelPicker.tsx`, and private Pilot ticket transport (`pilotUpdateTicket.ts`)
- **Desktop#383** — Real-time voice participant rosters, `soft_disconnected` 60s server grace window, and `VoiceRejoinPrompt`

---

## 1. Problem & Root-Cause Summary

1. **No startup splash-screen auto-update.** In `desktop/src/main/main.ts`, `showSplash()` is followed immediately by `createWindow()`, and `closeSplash()` fires on `did-finish-load`. Meanwhile, `desktop/src/main/updater.ts` sets `autoUpdater.autoDownload = false` and defers its first check by `STARTUP_CHECK_DELAY_MS = 10_000`. As a result, launching an outdated client opens the main window without checking, downloading, or installing updates during the splash screen, and users on unauthenticated launch flows do not receive updates before signing in.
2. **Windows still shows the native NSIS updater window.** Windows has already been migrated from Squirrel.Windows to NSIS via local `MakerNsis` (`desktop/forge.config.ts`, `desktop/build/makerNsis.ts`, `desktop/build/installer.nsh`). `customInit` pins `$INSTDIR` to `$LOCALAPPDATA\ConcordVoice\app`, which is a sibling of `%LOCALAPPDATA%\ConcordVoice\pending`, structurally preventing Squirrel's `UnauthorizedAccessException` self-deletion failure (Hosted#2402). The native Windows NSIS progress dialog still appears because `safeQuitAndInstall()` in `desktop/src/main/updater.ts` calls `autoUpdater.quitAndInstall()` with no arguments (`isSilent = false`, `isForceRunAfter = false`). In `electron-updater@6.8.11`, `NsisUpdater` only passes `/S` (silent install, no native window) and `--force-run` (relaunch after finish) when `quitAndInstall(true, true)` is called.
3. **No auto-update toggle or channel lock.** Users need an opt-out on `stable` (default ON) with a clear warning explaining Hosted Concord Voice Network vs. self-hosted server version requirements. On `prerelease` and `pilot`, auto-update must be mandatory ON and locked.
4. **Banner UX and missing release notes.** `UpdateBanner` occupies a full-width top banner instead of a discreet header affordance. Users want a compact icon in `Titlebar` that expands on hover/focus to `"Update"` and opens an `UpdateModal` showing release notes (also opened automatically on manual "Check for Updates" when an update is available).
5. **Voice-call restart hazard & recovery gap.** Clicking restart during an active voice call immediately kills the client without warning. Users need a pre-restart confirmation dialog across every restart surface (including the system tray) and hybrid post-update recovery extending Desktop#383 beyond the server's 60s `soft_disconnected` grace window for slow installs or re-authentication.
6. **Changelog modal emptiness & unreleased leakage.** `ChangelogModal` can render empty when `compareSemver` encounters prerelease/pilot tags or when `sectionsBetween()` returns no matching entries. It must always render a summary header (major features, changes, and bug fixes), include a collapsible full-changelog dropdown with `[Prerelease]` / `[Unreleased]` stripped, and link directly to `CHANGELOG.md`.

---

## 2. Goals & Non-Goals

### Goals
- Fetch and silently install eligible updates during the startup splash screen before `createWindow()` and before login.
- Eliminate the native Windows NSIS updater window on auto-update by calling `autoUpdater.quitAndInstall(true, true)`.
- Add `autoUpdate` preference (default `true`), locked ON for `prerelease` and `pilot`, toggleable on `stable` with Hosted vs. self-hosted warning copy.
- Keep periodic 4-hour background update checks active even when startup auto-update is OFF on `stable`.
- Replace `UpdateBanner` with a discreet hover/focus-expandable `Titlebar` update button and a unified `UpdateModal` with remote release notes (including on manual checks).
- Warn users before restarting during an active voice call on every restart surface, and support hybrid post-update voice recovery (server 60s `soft_disconnected` slot + 10-minute local single-use intent).
- Guarantee a non-empty summary header, collapsible full changelog dropdown (with `[Prerelease]`/`[Unreleased]` stripped), and dedicated `CHANGELOG.md` link in `ChangelogModal`.

### Non-Goals
- Switching Windows packaging from offline `nsis` (`ConcordVoiceSetup.exe`) to `nsis-web` — offline `nsis` stays so Azure Trusted Signing, Authenticode/intermediate pinning, and Release-Ops asset verification remain intact.
- Changing `desktop/forge.config.ts`, `desktop/build/installer.nsh`, `desktop/build/makerNsis.ts`, `desktop/src/main/updateSafety.ts`, `desktop/src/main/verifyWindowsSignature.ts`, `desktop/src/main/verifyLinuxSignature.ts`, or `.github/workflows/*`.
- Modifying server-side `spaIpcContract` requirements (older/remote SPAs degrade cleanly with optional chaining).
- Adding any new Zustand store (existing `useUpdateStatusStore` is extended so the store-count ratchet stays unchanged).

---

## 3. Architecture & Detailed Design

### Subsystem A: Silent Windows NSIS Handoff & Pre-Login Startup Splash Auto-Update

**Files:** `desktop/src/main/updater.ts`, `desktop/src/main/main.ts`

#### A.1 Silent NSIS Handoff
In `safeQuitAndInstall()` (`desktop/src/main/updater.ts`), change:
```ts
autoUpdater.quitAndInstall();
```
to:
```ts
autoUpdater.quitAndInstall(true, true);
```
In `electron-updater@6.8.11`, `isSilent = true` and `isForceRunAfter = true` pass `--updated /S --force-run` to the Windows NSIS installer, suppressing the native Windows installer progress window and automatically relaunching Concord Voice into the splash screen after installation completes. On macOS and Linux, relaunch behavior is preserved. All existing pre-install trust gates — `prepareForUpdate()`, Windows Authenticode + Microsoft Trusted Signing intermediate pinning (`verifyWindowsUpdateSignature`), cached-update re-verification (Hosted#2455), and Linux detached Ed25519 signature verification (`verifyLinuxUpdateBeforeInstall`) — remain intact and run synchronously before `quitAndInstall(true, true)`.

#### A.2 Startup Splash Auto-Update Runner
Export from `desktop/src/main/updater.ts`:
```ts
export const STARTUP_UPDATE_CHECK_TIMEOUT_MS = 8_000;

export async function runStartupSplashAutoUpdate(opts: {
  skipDueToRollbackOrCrashLoop: boolean;
}): Promise<'installing' | 'continue'>
```

Behavior (packaged builds only):
1. Invoked in `desktop/src/main/main.ts` inside `app.whenReady()` **after** `initAutoUpdater()`, `checkUpdateSentinel()` / stability checks, and `showSplash()`, and **before** `createWindow()`.
2. **Skip guards:** Return `'continue'` immediately (without touching the network) if:
   - `!app.isPackaged`
   - `opts.skipDueToRollbackOrCrashLoop === true` (a rollback or crash-loop was just detected on this launch, preventing update loops)
   - `!isAutoUpdateEffective(activeUpdateChannel, readAutoUpdatePref())` (only possible on `stable` with auto-update turned OFF)
3. **Pilot channel authentication nuance:** `stable` and `prerelease` use the unauthenticated public feed (`UPDATE_ENDPOINT_URL`) and always work before login. `pilot` requires a single-use `X-Pilot-Update-Ticket` minted with a SaaS access token. If `activeUpdateChannel === 'pilot'` and `custodyFor(SAAS_SERVICE_ID, getApiBaseUrl()).getCachedAccessToken()` is `null`:
   - Attempt a single bounded non-interactive token refresh via existing SaaS custody (only if a remembered refresh token exists), bounded within `STARTUP_UPDATE_CHECK_TIMEOUT_MS`.
   - If still unauthenticated, return `'continue'` silently (no error flash on splash) so post-login checks handle Pilot.
4. **Bounded startup check:** Update splash status to `'Checking for updates...'` and race `runUpdateCheck('startup')` against `STARTUP_UPDATE_CHECK_TIMEOUT_MS` (8,000 ms). Track whether an eligible `update-available` event fired and was admitted by `isUserWithinRollout` (#45) and not blocked by `isVersionLocallyBlocked`.
5. **No update / denied / timeout / network error:** Update splash status cleanly (`'All systems go'` or `'Preparing for launch...'`) and return `'continue'` so launch is never blocked or bricked by offline/captive-portal/network failures.
6. **Eligible update available:**
   - Keep the splash window open and drive `updateSplashStatus('Downloading vX.Y.Z...')` and `showSplashProgress(percent)` as `download-progress` events fire.
   - Await `downloadUpdate()`.
   - Once downloaded, invoke `safeQuitAndInstall()`. Track a return boolean (or outcome `'installing' | 'failed'`) from `safeQuitAndInstall()` so the caller knows with certainty whether `autoUpdater.quitAndInstall(true, true)` was actually invoked.
   - If handoff succeeded, return `'installing'` so `main.ts` does **not** call `createWindow()` on the stale build.
   - If download, backup preparation, or signature verification failed, briefly update the splash error state and return `'continue'` so `createWindow()` opens normally and the user is not locked out.

#### A.3 Scheduled Checks Coordination
Update `startScheduledChecks(opts?: { skipInitialDelayCheck?: boolean })`:
- Always keep the 4-hour `UPDATE_CHECK_INTERVAL_MS` periodic background interval active (even when startup auto-update is OFF on `stable`).
- Pass `skipInitialDelayCheck: true` when the startup splash check actually ran and completed. Only run the 10-second `STARTUP_CHECK_DELAY_MS` initial check when the startup splash check was skipped (e.g., `stable` with auto-update OFF, unauthenticated `pilot` waiting for login, or rollback/crash-loop skip).

---

### Subsystem B: Auto-Update Preference & Channel Locking

**Files:** `desktop/src/shared/updateChannel.ts`, `desktop/src/main/updateChannelPrefs.ts`, `desktop/src/main/updater.ts`, `desktop/src/main/main.ts`, `desktop/src/renderer/components/Settings/AboutUpdateSection.tsx`, `desktop/src/renderer/components/Settings/AboutUpdateSection.css`

#### B.1 Shared Contract (`desktop/src/shared/updateChannel.ts`)
Keep import-free so the sandboxed preload bundle can inline it:
- IPC constants:
  - `UPDATE_GET_AUTO_UPDATE = 'update:getAutoUpdate'`
  - `UPDATE_SET_AUTO_UPDATE = 'update:setAutoUpdate'`
  - `UPDATE_AUTO_UPDATE_CHANGED = 'update:autoUpdateChanged'`
  - `UPDATE_GET_RELEASE_NOTES = 'update:getReleaseNotes'`
- Types:
  ```ts
  export interface AutoUpdateState {
    /** Persisted user preference (used on Stable; preserved across temporary channel switches). */
    enabled: boolean;
    /** Effective startup auto-update behavior (always true on Pre-Release and Pilot). */
    effective: boolean;
    /** True when the active channel mandates automatic updates. */
    lockedByChannel: boolean;
    channel: UpdateChannel;
  }

  export type AutoUpdateSetFailureReason =
    | 'locked-by-channel'
    | 'invalid-value'
    | 'persist-failed'
    | 'untrusted-sender'
    | 'not-foreground';

  export type AutoUpdateSetResult =
    | { ok: true; state: AutoUpdateState }
    | { ok: false; reason: AutoUpdateSetFailureReason };
  ```
- Pure helpers:
  ```ts
  export function isAutoUpdateLockedByChannel(channel: UpdateChannel): boolean {
    return channel === 'prerelease' || channel === 'pilot';
  }

  export function resolveAutoUpdateState(
    channel: UpdateChannel,
    storedEnabled: boolean
  ): AutoUpdateState {
    const lockedByChannel = isAutoUpdateLockedByChannel(channel);
    return {
      enabled: storedEnabled,
      effective: lockedByChannel ? true : storedEnabled,
      lockedByChannel,
      channel,
    };
  }
  ```

#### B.2 Persistence (`desktop/src/main/updateChannelPrefs.ts`)
Extend `update-prefs.json` backward-compatibly:
```ts
export interface UpdatePrefsFile {
  channel: UpdateChannel;
  autoUpdate?: boolean;
}
```
- Missing file (`ENOENT`), legacy `{ allowPrerelease }`, missing `autoUpdate`, or non-boolean `autoUpdate` all default to `true`.
- `writeUpdateChannelPref(channel)` reads any existing `autoUpdate` boolean first and preserves it atomically (`.tmp` + `renameSync`).
- `writeAutoUpdatePref(enabled)` reads any existing `channel` first and preserves it atomically (`.tmp` + `renameSync`).
- Switching `stable` (`autoUpdate: false`) → `prerelease` or `pilot` leaves `autoUpdate: false` stored underneath while `effective` becomes `true` and main broadcasts `UPDATE_AUTO_UPDATE_CHANGED`. Switching back to `stable` unlocks the toggle at the user's saved `false` preference.
- `setAutoUpdateEnabled(enabled)` in `updater.ts` checks `isAutoUpdateLockedByChannel(activeUpdateChannel)` first and returns `{ ok: false, reason: 'locked-by-channel' }` on `prerelease` or `pilot`.

#### B.3 Settings UI (`desktop/src/renderer/components/Settings/AboutUpdateSection.tsx`)
Inside `CollapsibleSection id="section-update-settings"`:
- Add an **Automatic Updates on Startup** `ToggleSwitch` (default ON).
- Subscribe to `globalThis.electron?.onUpdateAutoUpdateChanged` and hydrate from `globalThis.electron?.getAutoUpdate()` on mount.
- When `lockedByChannel` is `true` (`prerelease` / `pilot`): render the switch **checked (`true`) and disabled**, with helper text: *"Automatic updates are required on Pre-Release and Pilot channels to keep up with frequent changes."*
- When on `stable` and turned **OFF**: render a prominent warning callout (accessible `role="note"`): *"Delaying updates may cause your client to lose access to the Hosted Concord Voice Network if it falls behind the minimum required version or a critical security patch is released. Self-hosted servers set their own version requirements and may still allow you to connect."*

---

### Subsystem C: Discreet Titlebar Update Button, Update Modal, and Remote Release Notes

**Files:** `desktop/src/renderer/stores/ui/updateStatusStore.ts`, `desktop/src/renderer/hooks/ui/useUpdateLifecycleListener.ts`, `desktop/src/renderer/components/Titlebar/Titlebar.tsx`, `desktop/src/renderer/components/Titlebar/Titlebar.css`, `desktop/src/renderer/components/Updates/UpdateModal.tsx`, `desktop/src/renderer/components/Updates/UpdateModal.css`, `desktop/src/renderer/components/Settings/AboutUpdateSection.tsx`, `desktop/src/renderer/App.tsx`, `desktop/src/main/updater.ts`

#### C.1 Retire `UpdateBanner`
Remove `<UpdateBanner />` from `desktop/src/renderer/App.tsx`. Keep `<UpdateSecurityBanner />` (critical cert-pin / publisher / signature failures) and `<ForceUpdateOverlay />` (mandatory `minVersion` enforcement) unchanged. Remove unused `UpdateBanner.tsx`, `UpdateBanner.css`, and update or replace `UpdateBanner` tests.

#### C.2 Centralized State in `useUpdateStatusStore`
Extend the existing `desktop/src/renderer/stores/ui/updateStatusStore.ts` (preserving the exact Zustand store count) with:
- `phase`: `'idle' | 'checking' | 'up-to-date' | 'available' | 'downloading' | 'downloaded' | 'rollback' | 'error'`
- `availableVersion: string`
- `releaseDate: string | null`
- `feedReleaseNotes: string | null`
- `remoteNotes: { version: string; summary: string; body: string; source: 'remote' | 'feed' | 'unavailable' } | null`
- `remoteNotesStatus: 'idle' | 'loading' | 'loaded' | 'unavailable'`
- `progress: { percent: number; transferred: number; total: number; bytesPerSecond: number } | null`
- `rollbackMessage: string`
- `errorMessage: string`
- `dismissedVersion: string` (7-day TTL in `localStorage` under `concord:update-banner-dismissed`, reusing the exact semver boundary validator `isValidVersion` from the retired `UpdateBanner.tsx`)
- `updateModalOpen: boolean`
- `manualCheckPending: boolean` (set true when user clicks "Check for Updates" in `AboutUpdateSection`; when `update:available` arrives while true, automatically opens `UpdateModal` and clears the flag)
- `voiceRestartConfirmOpen: boolean`

A single root hook `useUpdateLifecycleListener()` mounted in `App.tsx` subscribes to `onUpdateAvailable`, `onUpdateNotAvailable`, `onUpdateDownloadProgress`, `onUpdateDownloaded`, `onUpdateError`, and `onUpdateRollback`, keeping `Titlebar`, `UpdateModal`, and `AboutUpdateSection` in lockstep without duplicate listeners.

#### C.3 Discreet Expanding Titlebar Update Button
Inside `desktop/src/renderer/components/Titlebar/Titlebar.tsx` + `Titlebar.css`:
- Position on the right side of the 32px `.titlebar` with `app-region: no-drag`, safely clear of the 140px Windows/Linux `titleBarOverlay` window controls (`right: 148px` on Windows/Linux, `right: 12px` on macOS) and clear of `.titlebar-center`.
- Hidden when `phase` is `'idle' | 'checking' | 'up-to-date' | 'error'`, or when `phase === 'available'` and `dismissedVersion === availableVersion`.
- Visible for `available` (not dismissed), `downloading`, `downloaded`, and `rollback`.
- Compact icon button at rest (`Download` for `available`/`downloading`, `RefreshCw` for `downloaded`, `AlertTriangle` for `rollback`). On `:hover` or `:focus-visible`, smoothly expands horizontally to reveal a short label (`"Update"`, `"42%"`, `"Restart"`, or `"Update issue"`), respecting `prefers-reduced-motion: reduce`.
- Clicking opens `UpdateModal`.

#### C.4 Unified `UpdateModal`
`desktop/src/renderer/components/Updates/UpdateModal.tsx` + `.css`:
- Uses native top-layer `<dialog>` via `useTopLayerDialog`, accessible (`aria-labelledby`, `aria-describedby`, Escape to close, focus management).
- Triggered by clicking the Titlebar Update button OR automatically when a manual "Check for Updates" finds a newer version (`manualCheckPending`).
- When opened for an `available` / `downloading` / `downloaded` version, invokes `update:getReleaseNotes(availableVersion)` if not already cached for that version.
- Displays:
  - Target version (`vX.Y.Z`) and release date when available.
  - Formatted summary + changelog notes rendered exclusively through the strict `ChangelogMarkdown` pipeline (`remarkGfm` + `rehypeSanitize` + `SafeLink`).
  - Actions: **Download Update** (`available`), live progress bar with percent/bytes/speed (`downloading`), **Restart & Install** routed through `requestUpdateInstall()` (`downloaded`), **Retry Check** (`rollback`), and **Later** (closes modal; offers optional dismiss for `available`).

#### C.5 Remote Release Notes IPC (`update:getReleaseNotes`)
Main-process handler in `desktop/src/main/updater.ts`:
```ts
export interface ReleaseNotesResult {
  version: string;
  summary: string;
  body: string;
  source: 'remote' | 'feed' | 'unavailable';
}
```
- Strict validation: `version` must match `/^\d+\.\d+\.\d+$/` (rejects path traversal, arbitrary tags, and non-semver strings immediately with `{ source: 'unavailable' }` and no network request).
- Fetches `https://raw.githubusercontent.com/Concord-Voice/Desktop/v${version}/CHANGELOG.md` via `net.fetch` with:
  - `cache: 'no-store'`
  - `redirect: 'error'`
  - `AbortSignal.timeout(5_000)`
  - 256 KiB (`262_144` bytes) maximum response body limit (reads stream/checks length before decoding)
- Uses the pure changelog helpers (`stripUnreleasedSections` + `parseChangelog`) to extract the section matching `version`, returning its preamble as `summary` and full body as `body` with `source: 'remote'`.
- If on Pilot (tag format `X.Y.0-pilot.N`), offline, 404, or over-limit, falls back to feed-supplied `releaseNotes` (`source: 'feed'`) if present, otherwise returns a clean non-empty fallback summary (`source: 'unavailable'`).

---

### Subsystem D: Active Voice Call Restart Guard & Hybrid Post-Update Voice Recovery (Desktop#383)

**Files:** `desktop/src/shared/trayStatus.ts`, `desktop/src/main/tray.ts`, `desktop/src/renderer/services/system/trayActionDispatcher.ts`, `desktop/src/main/pendingVoiceRejoin.ts`, `desktop/src/main/main.ts`, `desktop/src/renderer/services/system/updateInstallGuard.ts`, `desktop/src/renderer/components/Updates/VoiceRestartConfirmDialog.tsx`, `desktop/src/renderer/components/Updates/UpdateModal.tsx`, `desktop/src/renderer/components/Settings/AboutUpdateSection.tsx`, `desktop/src/renderer/components/ui/ForceUpdateOverlay.tsx`, `desktop/src/renderer/services/system/postLoginHydration.ts`, `desktop/src/renderer/stores/voice/voiceStore.ts`, `desktop/src/renderer/components/Voice/VoiceRejoinPrompt.tsx`, `desktop/src/renderer/services/voice/softDisconnectRejoin.ts`

#### D.1 Pre-Restart Confirmation Guard (All Surfaces)
Create a single shared helper `requestUpdateInstall()` in `desktop/src/renderer/services/system/updateInstallGuard.ts`:
- Used by `UpdateModal`, `AboutUpdateSection`, and `ForceUpdateOverlay`.
- Reads `useVoiceStore.getState()`. If `connectionState !== 'disconnected' && activeChannelId !== null`, sets `useUpdateStatusStore.getState().setVoiceRestartConfirmOpen(true)` instead of invoking `installUpdate()` directly.
- Otherwise calls `void globalThis.electron?.installUpdate()`.
- `VoiceRestartConfirmDialog` (native top-layer `<dialog>` via `useTopLayerDialog`, mounted in `App.tsx`) warns:
  - Title: *"Restart to update?"*
  - Body: names the active call (`activeChannelName` or DM call name), states that restarting will disconnect them from the call, and explains that Concord will offer to reconnect them after the update completes (and they sign back in if required).
  - Actions: **Stay in Call** (closes dialog) and **Restart & Update** (saves local pending rejoin intent, then invokes `installUpdate()`).

#### D.2 System Tray Integration
- Add `'confirm-update-restart'` to `TRAY_ACTION_KINDS` and `TrayAction` in `desktop/src/shared/trayStatus.ts` (closed enum, zero free text — preserves C4 invariant).
- In `desktop/src/main/tray.ts`: when menu item `'restart-update'` is clicked:
  - If `lastSnapshot !== null && lastSnapshot.voice !== 'none'`, call `activate()` and `sendAction({ kind: 'confirm-update-restart' })` instead of calling `deps.installUpdate()`.
  - Otherwise continue calling `deps.installUpdate()` directly.
- In `desktop/src/renderer/services/system/trayActionDispatcher.ts`: handle `case 'confirm-update-restart': requestUpdateInstall();`.

#### D.3 Hybrid Post-Update Voice Recovery (10-Minute Local Intent)
New main-process module `desktop/src/main/pendingVoiceRejoin.ts`:
- File path: `path.join(app.getPath('userData'), 'pending-voice-rejoin.json')`, written atomically (`.tmp` + `renameSync`, mode `0o600`).
- TTL: `PENDING_VOICE_REJOIN_TTL_MS = 10 * 60 * 1000` (10 minutes).
- Strict schema validated on both write and read (bounded string lengths, no credentials/tokens/secrets):
  ```ts
  export type PendingVoiceRejoinRecord = {
    serviceId: ServiceId; // derived authoritatively in main from sender.service.serviceId
    userId: string;
    scope: 'server_channel' | 'dm_call';
    serverId?: string;
    serverName?: string;
    channelId?: string;
    channelName?: string;
    conversationId?: string;
    conversationName?: string | null;
    isGroup?: boolean;
    callId?: string | null;
    targetVersion: string;
    savedAt: number; // ms since epoch
  };
  ```
- IPC channels (both `connection-bound`, binding `serviceId` authoritatively from `sender.service.serviceId`):
  - `voice:savePendingUpdateRejoin` — validates payload and persists with main-derived `serviceId` and `Date.now()`. Returns `boolean`.
  - `voice:consumePendingUpdateRejoin` — takes `userId: string`. Reads file; if expired (`Date.now() - savedAt > TTL`), deletes file and returns `null`. If `serviceId` and `userId` both match, deletes file (single-use consume) and returns the record. If non-matching `serviceId`/`userId`, leaves file untouched and returns `null`.

**Lifecycle flow:**
1. **On confirmed Restart & Update during an active call:**
   - Renderer calls `savePendingUpdateRejoin(...)` (best-effort; write failure never blocks install).
   - Renderer invokes `installUpdate()` **without** calling explicit `leaveChannel()`, so `beforeunload` → `emergencyCleanup()` disconnects the media socket uncleanly, activating the server's 60s `soft_disconnected` grace slot.
2. **After restart (fast update < 60s, server slot still live):**
   - Server delivers `voice_roster_snapshot.self_soft_disconnect`.
   - Existing Desktop#383 `VoiceRejoinPrompt` (`mode: 'countdown'`) runs natively, AND the handler calls `consumePendingUpdateRejoin(userId)` to clear the local intent so no duplicate prompt can ever appear.
3. **After restart (slow update or re-login > 60s, within 10-minute TTL):**
   - Once `hydratePostLogin()` completes for matching `serviceId` + `userId`, if the user is not already in a call (`connectionState === 'disconnected' && !activeChannelId`) and no `softDisconnectPrompt` is active, call `consumePendingUpdateRejoin(userId)`.
   - Verify the target still exists in the hydrated stores (`channelStore` for `server_channel`, `dmStore` for `dm_call`). If valid, set `voiceStore.softDisconnectPrompt` with `mode: 'update_recovery'`, `coldStart: true` (always muted on rejoin for privacy).
4. **`VoiceRejoinPrompt.tsx` + `softDisconnectRejoin.ts` update:**
   - Extend `SoftDisconnectPromptMode` with `'update_recovery'`.
   - In `update_recovery` mode: render *"Updated — reconnect to \<channel or DM name\>?"* with **Rejoin** (reuses `executeSoftDisconnectRejoin` with `COLD_START_PRIVACY_INTENT`) and **Dismiss** (clears prompt locally without calling `dismissSoftPresence` REST endpoint since the server slot already expired; no fake 60s countdown bar).

---

### Subsystem E: `ChangelogModal` Overhaul & `[Prerelease]` Stripper

**Files:** `desktop/src/renderer/services/system/changelog.ts`, `desktop/src/renderer/components/ChangelogModal/ChangelogModal.tsx`, `desktop/src/renderer/components/ChangelogModal/ChangelogModal.css`

#### E.1 Pure Helpers (`desktop/src/renderer/services/system/changelog.ts`)
1. **Prerelease/Pilot semver normalization:** Add `normalizeSemverTriple(version: string): string | null` that extracts the leading `X.Y.Z` triple from standard, prerelease, or pilot tags (e.g., `0.7.0-pilot.1` → `0.7.0`). Update `compareSemver` / `decideChangelogAction` / `sectionsBetween` so pilot/prerelease versions never silently evaluate to `null` or suppress the changelog modal.
2. **Fence-aware `[Prerelease]` / `[Unreleased]` stripper:**
   ```ts
   export function stripUnreleasedSections(raw: string): string
   ```
   - Scans line-by-line tracking CommonMark fenced code blocks (`` ``` `` and `~~~`, matching opener marker).
   - Outside code fences, removes any `## [Prerelease]` or `## [Unreleased]` heading (case-insensitive) and all lines belonging to it up to the next `## [...]` heading or EOF.
   - Returns clean Markdown with the latest released version at the top.
3. **Guaranteed non-empty summary header:**
   ```ts
   export interface ReleaseSummary {
     headline: string;
     highlights: string[];
     counts: { added: number; changed: number; fixed: number; security: number };
   }

   export function buildReleaseSummary(
     sections: readonly ChangelogSection[],
     currentVersion: string,
     fallbackSections?: readonly ChangelogSection[]
   ): ReleaseSummary
   ```
   - Uses `sections` when non-empty; if `sections` is empty (e.g., unpromoted/pilot build or missing range), falls back to the first entry of `fallbackSections` (parsed from `stripUnreleasedSections(changelogRaw)`) so the modal is **never** blank.
   - Synthesizes a concise headline from the release preamble(s) plus structured category counts/highlights across `### Added`, `### Changed`, `### Fixed`, and `### Security`. If even fallback sections are unavailable, returns a guaranteed non-empty summary header for `v${currentVersion}`.

#### E.2 Modal Layout (`desktop/src/renderer/components/ChangelogModal/ChangelogModal.tsx` + `.css`)
- Always render the structured **Summary Header** (headline + major features, changes, and bug fixes) at the top.
- Add a collapsible disclosure dropdown (**"View Full Changelog"**, `<details>` / `<summary>` styled to match `RememberedDisclosure` / `LegalDocumentContent` under `Settings → About`).
- Expanding the dropdown renders `stripUnreleasedSections(changelogRaw)` with the **latest release at the top** through the strict `ChangelogMarkdown` pipeline (`remarkGfm` + `rehypeSanitize` + `SafeLink`).
- Update `FULL_NOTES_URL` to `https://github.com/Concord-Voice/Desktop/blob/main/CHANGELOG.md` and link label to `"View full changelog"` via `SafeLink`.

---

## 4. IPC Contract Bump (`IPC_CONTRACT_VERSION`: `45 → 46`)

| Channel | Classification | Payload / Validation | Refusal Fallback |
|---|---|---|---|
| `update:getAutoUpdate` | `app-global-read` | none | `{ enabled: true, effective: true, lockedByChannel: false, channel: 'stable' }` |
| `update:setAutoUpdate` | `app-global-mutate` | `enabled: boolean` (rejected if non-boolean or locked by channel) | `{ ok: false, reason: 'untrusted-sender' \| 'not-foreground' }` |
| `update:getReleaseNotes` | `app-global-read` | `version: string` (strict `^\d+\.\d+\.\d+$`) | `{ version: '', summary: '', body: '', source: 'unavailable' }` |
| `voice:savePendingUpdateRejoin` | `connection-bound` | strict schema; `serviceId` derived from `sender.service.serviceId` | `false` |
| `voice:consumePendingUpdateRejoin` | `connection-bound` | `userId: string` (bounded); `serviceId` derived from `sender.service.serviceId` | `null` |
| `update:autoUpdateChanged` | push (main → renderer) | `AutoUpdateState` | n/a |

`tray:action` adds closed-enum member `{ kind: 'confirm-update-restart' }` (no new channel, zero free text).

Server `spaIpcContract` does **not** bump; remote/older SPAs degrade cleanly via optional chaining.

---

## 5. Security & Threat Model (`docs/threat-model.md`)

Update `docs/threat-model.md` (surfaces S17 and S21) in the same PR:
- **Silent Windows NSIS handoff (S17):** `quitAndInstall(true, true)` retains every existing Authenticode + Microsoft Trusted Signing intermediate pin and cached-update re-verification gate (Hosted#2455).
- **Startup splash auto-update (S17):** Fails closed on signature/rollout/blocklist rejection; fails open to launching the main window on offline/timeout so a network attacker cannot brick app startup.
- **Remote release notes fetch (S17):** Pinned strictly to `https://raw.githubusercontent.com/Concord-Voice/Desktop/v<semver>/CHANGELOG.md` (same host boundary as `ROLLOUT_POLICY_URL`) with strict `^\d+\.\d+\.\d+$` validation, `redirect: 'error'`, 5s timeout, 256 KiB cap, and strict `rehypeSanitize` rendering with no raw HTML.
- **Pending voice rejoin intent (S21):** Stored under `<userData>/pending-voice-rejoin.json` with mode `0o600`, atomic writes, 10-minute TTL, single-use consume-on-read, authoritative main-derived `serviceId` (`connection-bound`), and zero credentials/tokens/secrets.

---

## 6. Protected Edits Table

Exact checkout-relative paths matching `.claude/repo-config.json` `hooks.protected_patterns` in worktree `/Users/markd/.gemini/antigravity/worktrees/Desktop/splash_screen_auto_update`:

| Path | Operation | Reason |
|---|---|---|
| `desktop/src/main/updater.ts` | modify | Silent `quitAndInstall(true, true)`, `runStartupSplashAutoUpdate()`, `autoUpdate` preference & channel locking, `getReleaseNotes` fetcher |
| `desktop/src/main/ipc/channelClassification.ts` | modify | Register the 5 new invoke IPC channels (`update:getAutoUpdate`, `update:setAutoUpdate`, `update:getReleaseNotes`, `voice:savePendingUpdateRejoin`, `voice:consumePendingUpdateRejoin`) |
| `desktop/src/preload/preload.ts` | modify | Expose new updater (`getAutoUpdate`, `setAutoUpdate`, `onUpdateAutoUpdateChanged`, `getReleaseNotes`) and pending voice rejoin (`savePendingUpdateRejoin`, `consumePendingUpdateRejoin`) bridge methods |

Explicitly **not** modified: `desktop/forge.config.ts`, `desktop/build/makerNsis.ts`, `desktop/build/installer.nsh`, `desktop/src/main/updateSafety.ts`, `desktop/src/main/verifyWindowsSignature.ts`, `desktop/src/main/verifyLinuxSignature.ts`, and `.github/workflows/*`.

---

## 7. Testing, Visual Verification & Quality Gate Acceptance Criteria

### Unit Tests (dedicated `@test-writer` pass in Phase 3)
- `desktop/tests/unit/main/updater.test.ts` — `quitAndInstall(true, true)` args; `runStartupSplashAutoUpdate` (auto-update ON/OFF, prerelease/pilot lock, rollback/crash-loop skip, 8s timeout fail-open, download → install handoff returning `'installing'`, Pilot unauthenticated silent skip, verification failure fail-open); `getReleaseNotes` strict semver rejection, 256 KiB cap, `redirect: 'error'`, timeout, and feed fallback.
- `desktop/tests/unit/main/updateChannelPrefs.test.ts` — `autoUpdate` defaults to `true`, legacy migration, atomic persistence, preserving `autoUpdate` across channel switches and `channel` across `autoUpdate` writes, locking on `prerelease`/`pilot`.
- `desktop/tests/unit/main/pendingVoiceRejoin.test.ts` — TTL expiry, single-use consume, `serviceId`/`userId` isolation, corrupt JSON handling, bounded field validation.
- `desktop/tests/unit/main/tray.test.ts` & `trayStatus.test.ts` — `confirm-update-restart` emitted when `voice !== 'none'` vs direct `installUpdate()` when idle; closed-enum validation.
- `desktop/tests/unit/services/changelog.test.ts` & `ChangelogModal.test.tsx` — `stripUnreleasedSections` (`[Prerelease]`, `[Unreleased]`, case-insensitive, fenced code blocks preserved); pilot semver normalization; guaranteed non-empty `buildReleaseSummary`; collapsible full-changelog dropdown; `CHANGELOG.md` link target.
- `Titlebar.test.tsx` — discreet icon states (`hidden`, `available`, `downloading`, `downloaded`, `rollback`), hover/focus expansion, dismiss respect, click opens modal.
- `UpdateModal.test.tsx` — manual check auto-open, remote release notes rendering, download/progress/install/rollback flows, active voice call confirmation handoff.
- `AboutUpdateSection.test.tsx` — Auto-Update toggle default ON, Stable OFF warning callout, Pre-Release/Pilot locked checked+disabled state.
- `VoiceRejoinPrompt.test.tsx` — `update_recovery` mode (`Rejoin` muted + `Dismiss` without REST call), server-slot deduplication clearing local intent.

### Visual Verification
Before opening the PR as ready, capture dark & light theme screenshots (Playwright/Chromium) of:
1. `Titlebar` discreet update button (at rest + expanded hover/focus)
2. `UpdateModal` (available with release notes + downloading progress + ready to restart)
3. `VoiceRestartConfirmDialog` (active voice call warning)
4. `Settings → About & Updates` Auto-Update toggle (Stable OFF warning + Pre-Release locked ON)
5. `ChangelogModal` (summary header + expanded full changelog dropdown)

### Manual Windows Acceptance Check (Recorded in PR)
On a real Windows NSIS installation, verify that triggering an update executes `ConcordVoiceSetup.exe --updated /S --force-run` silently with no native Windows installer window and relaunches into the Concord Voice splash screen.

### Quality Gate
- `format:check`, `typecheck`, `lint` (0 errors, 0 warnings in touched files)
- Full unit test suite green (including store-count and style/contrast ratchets)
- New code coverage ≥ 80%
- 0 new blocker/critical issues; 0 new high-confidence security hotspots
- `docs/threat-model.md` updated in the same PR
