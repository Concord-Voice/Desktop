# Splash-Screen Auto-Update, Silent Windows NSIS Install, Header Update UI, Voice-Call Update Recovery, and Changelog Modal Overhaul — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (with Dynamic per-task subagent dispatch and isolated @test-writer) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver pre-login splash-screen auto-update with silent Windows NSIS installation, channel-locked auto-update preferences, a discreet expanding Titlebar update button and Update Modal with remote release notes, active voice-call restart confirmation with hybrid post-update recovery, and an always-populated `ChangelogModal` with a collapsible `[Prerelease]`-stripped full changelog dropdown.

**Architecture:** Main process owns startup auto-update orchestration (`runStartupSplashAutoUpdate`), persistent `autoUpdate` preference (`update-prefs.json`), silent NSIS handoff (`quitAndInstall(true, true)`), remote `CHANGELOG.md` fetching (`update:getReleaseNotes`), and single-use local voice-rejoin recovery (`pending-voice-rejoin.json`). Renderer centralizes update lifecycle state in the existing `useUpdateStatusStore` (fed by one root `useUpdateLifecycleListener` hook), replaces `UpdateBanner` with an expanding `Titlebar` button + `UpdateModal`, routes every restart trigger (including system tray) through `requestUpdateInstall()`, extends `VoiceRejoinPrompt` with `update_recovery` mode, and upgrades `ChangelogModal` with prerelease/pilot normalization and `stripUnreleasedSections()`.

**Tech Stack:** Electron 45, TypeScript, React 19, Zustand, Vitest, `electron-updater@6.8.11`, `react-markdown`, `remark-gfm`, `rehype-sanitize`, `lucide-react`

**Spec:** [2026-12-24-splash-screen-auto-update-design.md](../specs/2026-12-24-splash-screen-auto-update-design.md)
**Branch:** `splash_screen_auto_update` (base `7097ac318`, includes `4cc3b2406`)
**Autonomy Contract:** Approach `Dynamic`, Mode `On-the-Loop`

## Global Constraints

- Zero new runtime dependencies.
- Keep Zustand store count unchanged (extend existing `useUpdateStatusStore`, add 0 new stores).
- Keep `desktop/src/shared/updateChannel.ts` and `desktop/src/shared/trayStatus.ts` 100% import-free (sandboxed preload bundle requires only `electron`).
- Keep `desktop/src/renderer/components/ui/UpdateBanner.css` intact because `ServerSettingsNotice.tsx` imports its `.update-banner*` classes.
- `desktop/forge.config.ts`, `desktop/build/*`, `desktop/src/main/updateSafety.ts`, `desktop/src/main/verifyWindowsSignature.ts`, `desktop/src/main/verifyLinuxSignature.ts`, and `.github/workflows/*` are NOT modified.
- Bump `IPC_CONTRACT_VERSION` from `45` to `46`; do NOT bump `SPA_MIN_CONTRACT`.
- Protected edits require explicit scope visibility and approval before editing:
  - `desktop/src/main/updater.ts` (modify)
  - `desktop/src/main/ipc/channelClassification.ts` (modify)
  - `desktop/src/preload/preload.ts` (modify)
- Quality gate: `format:check`, `typecheck`, `lint` (0 errors), full Vitest unit suite + store/style/contrast ratchets green, ≥80% coverage on new code, 0 new blocker/critical issues, 0 new high-confidence security hotspots, dark & light visual verification captures, `docs/threat-model.md` + `CHANGELOG.md` updated in same PR.

## Review Focus

1. **Offline / captive-portal / hanging feed during splash startup:** Must time out at 8,000 ms (`STARTUP_UPDATE_CHECK_TIMEOUT_MS`) and fail open into `createWindow()` without stalling launch or leaking stale check listeners into subsequent manual checks. (Pinned in **Task 4**.)
2. **Pilot startup check when user is signed out (no remembered SaaS token) or ineligible (403):** Must skip silently without error flash on splash, and never block `createWindow()`. (Pinned in **Task 4**.)
3. **Channel switch `stable (autoUpdate: false)` → `prerelease`/`pilot` → `stable`:** Must enforce `effective: true` + `lockedByChannel: true` while on `prerelease`/`pilot`, reject `update:setAutoUpdate(false)` with `locked-by-channel`, and preserve the stored `autoUpdate: false` preference when returning to `stable`. (Pinned in **Task 2** & **Task 4**.)
4. **Duplicate voice rejoin prompts or cross-account/cross-service leakage after update:** If server `voice_roster_snapshot.self_soft_disconnect` arrives (<60s), local `pending-voice-rejoin.json` must be consumed/cleared so only one prompt appears; if a different user or connection logs in, another account's pending rejoin record must never be surfaced. (Pinned in **Task 3** & **Task 9**.)
5. **`[Prerelease]` / `[Unreleased]` headings inside fenced code blocks or mixed casing in `CHANGELOG.md`, plus Pilot version tags (`0.7.0-pilot.1`):** `stripUnreleasedSections` must strip real headings (case-insensitive) without corrupting fenced examples, and `ChangelogModal` must never render empty even for Pilot or unpromoted versions. (Pinned in **Task 6**.)

---

### Task 1: Shared Auto-Update & Tray Contracts

**Files:**
- Modify: `desktop/src/shared/updateChannel.ts`
- Modify: `desktop/src/shared/trayStatus.ts`
- Test: `desktop/tests/unit/shared/updateChannel.test.ts` (create if absent)
- Test: `desktop/tests/unit/shared/trayStatus.test.ts`

**Protected Edit?** No.

**Interfaces:**
- Consumes: existing `UpdateChannel` in `desktop/src/shared/updateChannel.ts` and `TRAY_ACTION_KINDS` / `TrayAction` in `desktop/src/shared/trayStatus.ts`.
- Produces:
  - `desktop/src/shared/updateChannel.ts`:
    - `UPDATE_GET_AUTO_UPDATE = 'update:getAutoUpdate'`
    - `UPDATE_SET_AUTO_UPDATE = 'update:setAutoUpdate'`
    - `UPDATE_AUTO_UPDATE_CHANGED = 'update:autoUpdateChanged'`
    - `UPDATE_GET_RELEASE_NOTES = 'update:getReleaseNotes'`
    - `export interface AutoUpdateState { enabled: boolean; effective: boolean; lockedByChannel: boolean; channel: UpdateChannel; }`
    - `export type AutoUpdateSetFailureReason = 'locked-by-channel' | 'invalid-value' | 'persist-failed' | 'untrusted-sender' | 'not-foreground';`
    - `export type AutoUpdateSetResult = { ok: true; state: AutoUpdateState } | { ok: false; reason: AutoUpdateSetFailureReason };`
    - `export interface ReleaseNotesResult { version: string; summary: string; body: string; source: 'remote' | 'feed' | 'unavailable'; }`
    - `export function isAutoUpdateLockedByChannel(channel: UpdateChannel): boolean`
    - `export function resolveAutoUpdateState(channel: UpdateChannel, storedEnabled: boolean): AutoUpdateState`
    - `export function isAutoUpdateState(value: unknown): value is AutoUpdateState`
    - `export function isReleaseNotesResult(value: unknown): value is ReleaseNotesResult`
  - `desktop/src/shared/trayStatus.ts`:
    - Adds `'confirm-update-restart'` to `TRAY_ACTION_KINDS` and `{ kind: 'confirm-update-restart' }` to `TrayAction` (closed enum, zero free text).

- [ ] **Step 1: Write the failing tests**

```ts
// desktop/tests/unit/shared/updateChannel.test.ts
import { describe, expect, it } from 'vitest';
import {
  isAutoUpdateLockedByChannel,
  isAutoUpdateState,
  isReleaseNotesResult,
  resolveAutoUpdateState,
} from '@/shared/updateChannel';

describe('auto-update channel helpers', () => {
  it('locks auto-update on prerelease and pilot only', () => {
    expect(isAutoUpdateLockedByChannel('stable')).toBe(false);
    expect(isAutoUpdateLockedByChannel('prerelease')).toBe(true);
    expect(isAutoUpdateLockedByChannel('pilot')).toBe(true);
  });

  it('preserves stored preference while enforcing effective=true on locked channels', () => {
    expect(resolveAutoUpdateState('stable', false)).toEqual({
      enabled: false,
      effective: false,
      lockedByChannel: false,
      channel: 'stable',
    });
    expect(resolveAutoUpdateState('prerelease', false)).toEqual({
      enabled: false,
      effective: true,
      lockedByChannel: true,
      channel: 'prerelease',
    });
    expect(resolveAutoUpdateState('pilot', false)).toEqual({
      enabled: false,
      effective: true,
      lockedByChannel: true,
      channel: 'pilot',
    });
  });

  it('validates AutoUpdateState and ReleaseNotesResult payloads strictly', () => {
    expect(
      isAutoUpdateState({ enabled: true, effective: true, lockedByChannel: false, channel: 'stable' })
    ).toBe(true);
    expect(
      isAutoUpdateState({ enabled: 'yes', effective: true, lockedByChannel: false, channel: 'stable' })
    ).toBe(false);
    expect(
      isReleaseNotesResult({ version: '1.2.3', summary: 'Summary', body: 'Body', source: 'remote' })
    ).toBe(true);
    expect(
      isReleaseNotesResult({ version: '1.2.3', summary: 'Summary', body: 'Body', source: 'bogus' })
    ).toBe(false);
  });
});
```

Add to `desktop/tests/unit/shared/trayStatus.test.ts`:
```ts
it('accepts confirm-update-restart with no extra keys', () => {
  expect(isTrayAction({ kind: 'confirm-update-restart' })).toBe(true);
  expect(isTrayAction({ kind: 'confirm-update-restart', text: 'nope' })).toBe(false);
});
```

- [ ] **Step 2: Run tests to verify failure**

Run: `cd desktop && npx vitest run tests/unit/shared/updateChannel.test.ts tests/unit/shared/trayStatus.test.ts`
Expected: FAIL (missing exports / `confirm-update-restart` rejected).

- [ ] **Step 3: Implement minimal changes in `updateChannel.ts` and `trayStatus.ts`**

Add to `desktop/src/shared/updateChannel.ts` (keep 0 imports):
```ts
export const UPDATE_GET_AUTO_UPDATE = 'update:getAutoUpdate' as const;
export const UPDATE_SET_AUTO_UPDATE = 'update:setAutoUpdate' as const;
export const UPDATE_AUTO_UPDATE_CHANGED = 'update:autoUpdateChanged' as const;
export const UPDATE_GET_RELEASE_NOTES = 'update:getReleaseNotes' as const;

export interface AutoUpdateState {
  enabled: boolean;
  effective: boolean;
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

export interface ReleaseNotesResult {
  version: string;
  summary: string;
  body: string;
  source: 'remote' | 'feed' | 'unavailable';
}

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

export function isAutoUpdateState(value: unknown): value is AutoUpdateState {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.enabled === 'boolean' &&
    typeof v.effective === 'boolean' &&
    typeof v.lockedByChannel === 'boolean' &&
    isUpdateChannel(v.channel)
  );
}

export function isReleaseNotesResult(value: unknown): value is ReleaseNotesResult {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.version === 'string' &&
    typeof v.summary === 'string' &&
    typeof v.body === 'string' &&
    (v.source === 'remote' || v.source === 'feed' || v.source === 'unavailable')
  );
}
```

In `desktop/src/shared/trayStatus.ts`:
- Append `'confirm-update-restart'` to `TRAY_ACTION_KINDS`.
- Append `| { kind: 'confirm-update-restart' }` to `TrayAction`.
- Add `case 'confirm-update-restart':` in `isTrayAction` under `return hasExactDataKeys(v, KIND_ONLY);`.

- [ ] **Step 4: Run tests to verify pass**

Run: `cd desktop && npx vitest run tests/unit/shared/updateChannel.test.ts tests/unit/shared/trayStatus.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add desktop/src/shared/updateChannel.ts desktop/src/shared/trayStatus.ts desktop/tests/unit/shared/updateChannel.test.ts desktop/tests/unit/shared/trayStatus.test.ts
git commit -m "feat: add shared auto-update and tray confirm-restart contracts"
```

---

### Task 2: Persist `autoUpdate` in `updateChannelPrefs.ts`

**Files:**
- Modify: `desktop/src/main/updateChannelPrefs.ts`
- Test: `desktop/tests/unit/main/updateChannelPrefs.test.ts`

**Protected Edit?** No.

**Interfaces:**
- Consumes: `isUpdateChannel`, `UpdateChannel` from `desktop/src/shared/updateChannel.ts`.
- Produces:
  - `export interface UpdatePrefsFile { channel: UpdateChannel; autoUpdate?: boolean; }`
  - `export function readAutoUpdatePref(logError?: (msg: string) => void): boolean`
  - `export function writeAutoUpdatePref(enabled: boolean, logError?: (msg: string) => void): boolean`
  - Updated `writeUpdateChannelPref(channel: UpdateChannel, logError?: (msg: string) => void): boolean` (preserves existing `autoUpdate` boolean atomically).

- [ ] **Step 1: Write the failing tests**

Add to `desktop/tests/unit/main/updateChannelPrefs.test.ts`:
```ts
it('defaults autoUpdate to true when missing, legacy, non-boolean, or corrupt', () => {
  expect(readAutoUpdatePref()).toBe(true);
  fs.writeFileSync(getUpdatePrefsPath(), JSON.stringify({ allowPrerelease: false }));
  expect(readAutoUpdatePref()).toBe(true);
  fs.writeFileSync(getUpdatePrefsPath(), JSON.stringify({ channel: 'stable', autoUpdate: 'no' }));
  expect(readAutoUpdatePref()).toBe(true);
  fs.writeFileSync(getUpdatePrefsPath(), '{bad json');
  expect(readAutoUpdatePref()).toBe(true);
});

it('preserves autoUpdate when switching channels and preserves channel when toggling autoUpdate', () => {
  expect(writeUpdateChannelPref('stable')).toBe(true);
  expect(writeAutoUpdatePref(false)).toBe(true);
  expect(readAutoUpdatePref()).toBe(false);

  expect(writeUpdateChannelPref('prerelease')).toBe(true);
  expect(readUpdateChannelPref()).toBe('prerelease');
  expect(readAutoUpdatePref()).toBe(false);

  expect(writeUpdateChannelPref('pilot')).toBe(true);
  expect(readUpdateChannelPref()).toBe('pilot');
  expect(readAutoUpdatePref()).toBe(false);

  expect(writeUpdateChannelPref('stable')).toBe(true);
  expect(readUpdateChannelPref()).toBe('stable');
  expect(readAutoUpdatePref()).toBe(false);

  expect(writeAutoUpdatePref(true)).toBe(true);
  expect(readUpdateChannelPref()).toBe('stable');
  expect(readAutoUpdatePref()).toBe(true);
});

it('rejects non-boolean writeAutoUpdatePref without touching disk', () => {
  expect(writeAutoUpdatePref('false' as unknown as boolean)).toBe(false);
});
```

- [ ] **Step 2: Run tests to verify failure**

Run: `cd desktop && npx vitest run tests/unit/main/updateChannelPrefs.test.ts`
Expected: FAIL (`readAutoUpdatePref` / `writeAutoUpdatePref` not exported).

- [ ] **Step 3: Implement minimal changes in `updateChannelPrefs.ts`**

Add a helper `writeUpdatePrefsAtomic(prefs: UpdatePrefsFile, logError?: (msg: string) => void): boolean` reusing the existing `.tmp` + `renameSync` + unlink-on-error pattern.
- `readAutoUpdatePref(logError?)`: reads file; on `ENOENT` returns `true`; on `SyntaxError` handles via `handleReadChannelError` and returns `true`; parses root object; if `typeof record.autoUpdate === 'boolean'` returns `record.autoUpdate`; else returns `true`.
- `writeUpdateChannelPref(channel, logError?)`: reads existing `autoUpdate` (via silent parse — if file is valid JSON object with boolean `autoUpdate`, preserve it, otherwise default `true`) and atomically writes `{ channel, autoUpdate }`.
- `writeAutoUpdatePref(enabled, logError?)`: if `typeof enabled !== 'boolean'` returns `false`; reads existing `channel` via `readUpdateChannelPref` (without corrupt-renaming twice) and atomically writes `{ channel, autoUpdate: enabled }`.

- [ ] **Step 4: Run tests to verify pass**

Run: `cd desktop && npx vitest run tests/unit/main/updateChannelPrefs.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add desktop/src/main/updateChannelPrefs.ts desktop/tests/unit/main/updateChannelPrefs.test.ts
git commit -m "feat: persist autoUpdate preference alongside update channel"
```

---

### Task 3: Pending Post-Update Voice Rejoin Store

**Files:**
- Create: `desktop/src/main/pendingVoiceRejoin.ts`
- Test: `desktop/tests/unit/main/pendingVoiceRejoin.test.ts`

**Protected Edit?** No.

**Interfaces:**
- Consumes: `ServiceId` from `desktop/src/shared/connectionIdentity.ts`.
- Produces:
  - `export const PENDING_VOICE_REJOIN_TTL_MS = 10 * 60 * 1000;`
  - `export type PendingVoiceRejoinInput = { userId: string; scope: 'server_channel'; serverId: string; serverName: string; channelId: string; channelName: string; targetVersion: string } | { userId: string; scope: 'dm_call'; conversationId: string; conversationName: string | null; isGroup: boolean; callId: string | null; targetVersion: string };`
  - `export type PendingVoiceRejoinRecord = PendingVoiceRejoinInput & { serviceId: ServiceId; savedAt: number; };`
  - `export function savePendingVoiceRejoin(serviceId: ServiceId, rawInput: unknown, now?: number): boolean`
  - `export function consumePendingVoiceRejoin(serviceId: ServiceId, userId: unknown, now?: number): PendingVoiceRejoinRecord | null`
  - `export function clearPendingVoiceRejoin(): void`

- [ ] **Step 1: Write the failing tests**

```ts
// desktop/tests/unit/main/pendingVoiceRejoin.test.ts
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let tmpDir = '';
vi.mock('electron', () => ({
  app: { getPath: () => tmpDir },
}));

import {
  clearPendingVoiceRejoin,
  consumePendingVoiceRejoin,
  PENDING_VOICE_REJOIN_TTL_MS,
  savePendingVoiceRejoin,
} from '@/main/pendingVoiceRejoin';
import { SAAS_SERVICE_ID } from '@/shared/connectionIdentity';

describe('pendingVoiceRejoin', () => {
  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'concord-rejoin-'));
  });
  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const serverInput = {
    userId: 'user-1',
    scope: 'server_channel' as const,
    serverId: 'srv-1',
    serverName: 'Alpha',
    channelId: 'ch-1',
    channelName: 'Lobby',
    targetVersion: '0.7.0',
  };

  it('saves atomically with 0o600 and consumes once for matching serviceId + userId', () => {
    expect(savePendingVoiceRejoin(SAAS_SERVICE_ID, serverInput, 1000)).toBe(true);
    const file = path.join(tmpDir, 'pending-voice-rejoin.json');
    expect(fs.existsSync(file)).toBe(true);
    const consumed = consumePendingVoiceRejoin(SAAS_SERVICE_ID, 'user-1', 2000);
    expect(consumed).toMatchObject({ ...serverInput, serviceId: SAAS_SERVICE_ID, savedAt: 1000 });
    expect(fs.existsSync(file)).toBe(false);
    expect(consumePendingVoiceRejoin(SAAS_SERVICE_ID, 'user-1', 2500)).toBeNull();
  });

  it('does not leak or delete another user or service record', () => {
    expect(savePendingVoiceRejoin(SAAS_SERVICE_ID, serverInput, 1000)).toBe(true);
    expect(consumePendingVoiceRejoin(SAAS_SERVICE_ID, 'user-2', 2000)).toBeNull();
    expect(consumePendingVoiceRejoin('other-service' as typeof SAAS_SERVICE_ID, 'user-1', 2000)).toBeNull();
    expect(consumePendingVoiceRejoin(SAAS_SERVICE_ID, 'user-1', 2500)?.userId).toBe('user-1');
  });

  it('deletes expired records and returns null', () => {
    expect(savePendingVoiceRejoin(SAAS_SERVICE_ID, serverInput, 1000)).toBe(true);
    const expiredAt = 1000 + PENDING_VOICE_REJOIN_TTL_MS + 1;
    expect(consumePendingVoiceRejoin(SAAS_SERVICE_ID, 'user-1', expiredAt)).toBeNull();
    expect(fs.existsSync(path.join(tmpDir, 'pending-voice-rejoin.json'))).toBe(false);
  });

  it('rejects malformed or oversized payloads and cleans up corrupt JSON', () => {
    expect(savePendingVoiceRejoin(SAAS_SERVICE_ID, { ...serverInput, userId: '' })).toBe(false);
    expect(savePendingVoiceRejoin(SAAS_SERVICE_ID, { ...serverInput, channelName: 'x'.repeat(257) })).toBe(false);
    fs.writeFileSync(path.join(tmpDir, 'pending-voice-rejoin.json'), '{broken');
    expect(consumePendingVoiceRejoin(SAAS_SERVICE_ID, 'user-1')).toBeNull();
    expect(fs.existsSync(path.join(tmpDir, 'pending-voice-rejoin.json'))).toBe(false);
  });

  it('clears explicitly via clearPendingVoiceRejoin', () => {
    expect(savePendingVoiceRejoin(SAAS_SERVICE_ID, serverInput, 1000)).toBe(true);
    clearPendingVoiceRejoin();
    expect(consumePendingVoiceRejoin(SAAS_SERVICE_ID, 'user-1', 1500)).toBeNull();
  });
});
```

- [ ] **Step 2: Run tests to verify failure**

Run: `cd desktop && npx vitest run tests/unit/main/pendingVoiceRejoin.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Create `desktop/src/main/pendingVoiceRejoin.ts`**

Implement strict bounded validators (`MAX_ID_LEN = 128`, `MAX_NAME_LEN = 256`, `MAX_VERSION_LEN = 64`), atomic write (`${filePath}.${process.pid}.tmp` with `mode: 0o600` then `fs.renameSync`), authoritative `serviceId` assignment from caller parameter (never trusting `rawInput.serviceId`), single-use unlink on match or expiry, and safe unlink on corrupt JSON.

- [ ] **Step 4: Run tests to verify pass**

Run: `cd desktop && npx vitest run tests/unit/main/pendingVoiceRejoin.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add desktop/src/main/pendingVoiceRejoin.ts desktop/tests/unit/main/pendingVoiceRejoin.test.ts
git commit -m "feat: add TTL-bounded single-use pending voice rejoin store"
```

---

### Task 4: Updater Core — Silent NSIS, Startup Splash Auto-Update, Auto-Update Lock & Remote Release Notes

**Files:**
- Modify: `desktop/src/main/updater.ts` (**PROTECTED**)
- Modify: `desktop/src/main/main.ts`
- Test: `desktop/tests/unit/main/updater.test.ts`

**Protected Edit?** YES — `desktop/src/main/updater.ts` (modify).

**Interfaces:**
- Consumes: `readAutoUpdatePref`, `writeAutoUpdatePref` (Task 2); `UPDATE_AUTO_UPDATE_CHANGED`, `isAutoUpdateLockedByChannel`, `resolveAutoUpdateState`, `AutoUpdateState`, `AutoUpdateSetResult`, `ReleaseNotesResult` (Task 1); `stripUnreleasedSections`, `parseChangelog` (shared/reused pure changelog helpers — import from `../renderer/services/system/changelog` only if pure and Node-safe, which it is: 0 DOM/React/Electron imports).
- Produces:
  - `export const STARTUP_UPDATE_CHECK_TIMEOUT_MS = 8_000;`
  - `export function getAutoUpdateState(): AutoUpdateState`
  - `export function setAutoUpdateEnabled(enabled: unknown): AutoUpdateSetResult`
  - `export function startScheduledUpdateChecks(opts?: { skipInitialDelayCheck?: boolean }): void`
  - `export async function runStartupSplashAutoUpdate(opts: { skipDueToRollbackOrCrashLoop: boolean }): Promise<'installing' | 'checked' | 'skipped'>`
  - `export async function fetchRemoteReleaseNotes(version: unknown): Promise<ReleaseNotesResult>`
  - `export async function safeQuitAndInstall(): Promise<boolean>` (calls `autoUpdater.quitAndInstall(true, true)`)
  - Updated `initAutoUpdater(mainWindowGetter, releaseUpdateQuitVeto?, trayUpdateState?, options?: { deferScheduledChecks?: boolean }): void`

- [ ] **Step 1: Write the failing tests in `desktop/tests/unit/main/updater.test.ts`**

Add tests covering:
1. `safeQuitAndInstall()` calls `autoUpdater.quitAndInstall(true, true)` and returns `true`; returns `false` on missing update, backup failure, or signature rejection.
2. `getAutoUpdateState()` / `setAutoUpdateEnabled()`:
   - Returns `{ enabled: false, effective: true, lockedByChannel: true, channel: 'prerelease' }` when user switched from `stable` (`autoUpdate: false`) to `prerelease` or `pilot`.
   - Rejects `setAutoUpdateEnabled(false)` with `{ ok: false, reason: 'locked-by-channel' }` on `prerelease` and `pilot`.
   - Persists and broadcasts `UPDATE_AUTO_UPDATE_CHANGED` on `stable`.
3. `runStartupSplashAutoUpdate()`:
   - Returns `'skipped'` when `skipDueToRollbackOrCrashLoop` is `true` without calling `checkForUpdates`.
   - Returns `'skipped'` when on `stable` with `autoUpdate: false`.
   - Runs check on `prerelease` even if stored `autoUpdate` is `false`.
   - On `pilot` with no cached access token and failed/absent refresh token, returns `'skipped'` silently without calling `updateSplashError`.
   - Times out at `STARTUP_UPDATE_CHECK_TIMEOUT_MS` (8,000 ms using fake timers) and returns `'checked'` (fail-open, never hangs launch).
   - When `update-available` fires during startup check, downloads the update, calls `safeQuitAndInstall()` → `quitAndInstall(true, true)`, and returns `'installing'`.
   - When download or verification fails during startup update, calls `updateSplashError` briefly and returns `'checked'` (fail-open to `createWindow()`).
4. `fetchRemoteReleaseNotes()`:
   - Rejects non-semver strings (`'../main'`, `'0.7.0-pilot.1'`, `''`, `'latest'`) without calling `net.fetch`.
   - Fetches `https://raw.githubusercontent.com/Concord-Voice/Desktop/v0.7.0/CHANGELOG.md` with `{ cache: 'no-store', redirect: 'error', signal }`, parses matching section, returns `{ version: '0.7.0', summary, body, source: 'remote' }`.
   - Refuses responses exceeding 262,144 bytes and falls back to feed releaseNotes or `'unavailable'`.
   - Handles network error / 404 gracefully with feed fallback or `'unavailable'`.

- [ ] **Step 2: Run tests to verify failure**

Run: `cd desktop && npx vitest run tests/unit/main/updater.test.ts`
Expected: FAIL on new assertions and missing exports.

- [ ] **Step 3: Implement minimal changes in `desktop/src/main/updater.ts` and `desktop/src/main/main.ts`**

In `desktop/src/main/updater.ts`:
- Change `safeQuitAndInstall()` to return `Promise<boolean>` and invoke `autoUpdater.quitAndInstall(true, true)` (returning `true` right after handoff, `false` on every refusal/catch branch).
- Add `emitAutoUpdateState()` helper sending `UPDATE_AUTO_UPDATE_CHANGED` with `getAutoUpdateState()`. Call it from `setAutoUpdateEnabled()`, `setUpdateChannel()`, and `revertPilotToStable()`.
- Add `getAutoUpdateState()` reading `readAutoUpdatePref(logReadError)` and resolving via `resolveAutoUpdateState(activeUpdateChannel, stored)`.
- Add `setAutoUpdateEnabled(enabled)`: validate `typeof enabled === 'boolean'` (`invalid-value`), check `isAutoUpdateLockedByChannel(activeUpdateChannel)` (`locked-by-channel`), call `writeAutoUpdatePref(enabled, logReadError)` (`persist-failed`), emit `UPDATE_AUTO_UPDATE_CHANGED`, return `{ ok: true, state }`.
- Update `startScheduledChecks` → export `startScheduledUpdateChecks(opts?: { skipInitialDelayCheck?: boolean })`:
  - Always register `checkInterval = setInterval(scheduledCheck, UPDATE_CHECK_INTERVAL_MS)`.
  - Schedule `setTimeout(scheduledCheck, STARTUP_CHECK_DELAY_MS)` only when `!opts?.skipInitialDelayCheck`.
- Update `initAutoUpdater` to accept optional 4th arg `options?: { deferScheduledChecks?: boolean }`: when `true`, skip calling `startScheduledUpdateChecks()` inside `initAutoUpdater` so `main.ts` starts it right after `runStartupSplashAutoUpdate()`.
- Implement `runStartupSplashAutoUpdate({ skipDueToRollbackOrCrashLoop })`:
  - Track `startupAvailableVersion: string | null = null` during the `'startup'` check (set inside `update-available` handler after passing rollout guard, cleared on entry/exit).
  - If `!app.isPackaged || skipDueToRollbackOrCrashLoop || !getAutoUpdateState().effective`, return `'skipped'`.
  - If `activeUpdateChannel === 'pilot'`: check cached token; if null, run bounded `custody.restoreRefreshToken()` + `custody.performRefresh()` inside timeout; if still null, return `'skipped'` silently.
  - Race `runUpdateCheck('startup')` against an 8,000 ms timer (`clearTimeout` in `finally`).
  - If timed out or threw or `startupAvailableVersion === null`, call `updateSplashStatus('All systems go')` and return `'checked'`.
  - If `startupAvailableVersion !== null`: call `updateSplashStatus(\`Downloading v${startupAvailableVersion}...\`)`, await `downloadUpdate()`, then `const handedOff = await safeQuitAndInstall(); return handedOff ? 'installing' : 'checked';`. On download error, log + call `updateSplashError('Update failed — launching current version')` and return `'checked'`.
- Implement `fetchRemoteReleaseNotes(rawVersion)`:
  - Validate `typeof rawVersion === 'string' && /^\d+\.\d+\.\d+$/.test(rawVersion)`. If invalid, return feed fallback (if `announcedUpdateVersion === rawVersion` and `announcedReleaseNotes`) or `{ version: typeof rawVersion === 'string' ? rawVersion : '', summary: '', body: '', source: 'unavailable' }`.
  - Fetch `https://raw.githubusercontent.com/Concord-Voice/Desktop/v${rawVersion}/CHANGELOG.md` via `net.fetch` with `cache: 'no-store'`, `redirect: 'error'`, `signal: AbortSignal.timeout(5_000)`.
  - Enforce 256 KiB (`262_144` bytes) cap on response text (check `content-length` header if present AND read chunks via `getReader()` cancelling if total exceeds limit).
  - Strip unreleased sections with `stripUnreleasedSections(text)`, parse with `parseChangelog(...)`, find matching `s.version === rawVersion`, and return `{ version: rawVersion, summary: s.preamble || '', body: s.body, source: 'remote' }`.
  - Cache last fetched remote notes in-memory keyed by version. On any fetch/parse miss, return feed fallback (`source: 'feed'`) or clean non-empty message (`source: 'unavailable'`).

In `desktop/src/main/main.ts` inside `app.whenReady()`:
- Call `initAutoUpdater(..., { deferScheduledChecks: true })`.
- After `initStartupUpdateSafety(updateLogger)` and `showSplash(...)`:
  ```ts
  const startupOutcome = await runStartupSplashAutoUpdate({
    skipDueToRollbackOrCrashLoop: rollbackResult !== null,
  });
  if (startupOutcome === 'installing') {
    return;
  }
  startScheduledUpdateChecks({ skipInitialDelayCheck: startupOutcome === 'checked' });
  ```

- [ ] **Step 4: Run tests to verify pass**

Run: `cd desktop && npx vitest run tests/unit/main/updater.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add desktop/src/main/updater.ts desktop/src/main/main.ts desktop/tests/unit/main/updater.test.ts
git commit -m "feat: enable silent NSIS updates, splash startup auto-update, auto-update lock, and remote release notes"
```

---

### Task 5: IPC Contract v46, Channel Classification, Preload Bridge & Tray Voice Guard

**Files:**
- Modify: `desktop/src/main/ipcContract.ts`
- Modify: `desktop/src/main/ipc/channelClassification.ts` (**PROTECTED**)
- Modify: `desktop/src/main/main.ts`
- Modify: `desktop/src/preload/preload.ts` (**PROTECTED**)
- Modify: `desktop/src/main/tray.ts`
- Test: `desktop/tests/unit/main/tray.test.ts`
- Test: `desktop/tests/integration/preload-sandbox-contract.test.ts` (verify existing passes)

**Protected Edit?** YES — `desktop/src/main/ipc/channelClassification.ts` (modify), `desktop/src/preload/preload.ts` (modify).

**Interfaces:**
- Consumes: `getAutoUpdateState`, `setAutoUpdateEnabled`, `fetchRemoteReleaseNotes` (Task 4); `savePendingVoiceRejoin`, `consumePendingVoiceRejoin` (Task 3); `UPDATE_GET_AUTO_UPDATE`, `UPDATE_SET_AUTO_UPDATE`, `UPDATE_AUTO_UPDATE_CHANGED`, `UPDATE_GET_RELEASE_NOTES`, `isAutoUpdateState`, `isReleaseNotesResult` (Task 1).
- Produces:
  - `IPC_CONTRACT_VERSION = 46`
  - Preload `window.electron`:
    - `getAutoUpdate: () => Promise<AutoUpdateState>`
    - `setAutoUpdate: (enabled: boolean) => Promise<AutoUpdateSetResult>`
    - `onUpdateAutoUpdateChanged: (callback: (state: AutoUpdateState) => void) => () => void`
    - `getReleaseNotes: (version: string) => Promise<ReleaseNotesResult>`
    - `savePendingUpdateRejoin: (payload: PendingVoiceRejoinInput) => Promise<boolean>`
    - `consumePendingUpdateRejoin: (userId: string) => Promise<PendingVoiceRejoinRecord | null>`
  - Tray emits `{ kind: 'confirm-update-restart' }` when `restart-update` is clicked while `lastSnapshot !== null && lastSnapshot.voice !== 'none'`.

- [ ] **Step 1: Write the failing test in `desktop/tests/unit/main/tray.test.ts`**

Add two unit tests verifying:
1. Clicking `'restart-update'` when `lastSnapshot.voice !== 'none'` calls `activate()` (shows/focuses window) and sends `{ kind: 'confirm-update-restart' }`, and does NOT call `deps.installUpdate()`.
2. Clicking `'restart-update'` when `lastSnapshot === null` or `lastSnapshot.voice === 'none'` calls `deps.installUpdate()` directly.

- [ ] **Step 2: Run tests to verify failure**

Run: `cd desktop && npx vitest run tests/unit/main/tray.test.ts`
Expected: FAIL (`deps.installUpdate` called even when in voice).

- [ ] **Step 3: Implement minimal changes across `ipcContract.ts`, `channelClassification.ts`, `main.ts`, `preload.ts`, and `tray.ts`**

1. `desktop/src/main/ipcContract.ts`: bump `IPC_CONTRACT_VERSION` from `45` to `46` and add the `v46` history comment describing the 5 invoke channels, 1 push event, and `tray:action` `'confirm-update-restart'`.
2. `desktop/src/main/ipc/channelClassification.ts`:
   ```ts
   'update:getAutoUpdate': 'app-global-read',
   'update:setAutoUpdate': 'app-global-mutate',
   'update:getReleaseNotes': 'app-global-read',
   'voice:savePendingUpdateRejoin': 'connection-bound',
   'voice:consumePendingUpdateRejoin': 'connection-bound',
   ```
3. `desktop/src/main/main.ts`: register all 5 handlers with `registerIpc(...)`:
   - `UPDATE_GET_AUTO_UPDATE`: returns `getAutoUpdateState()`; refusal `{ enabled: true, effective: true, lockedByChannel: false, channel: 'stable' }`.
   - `UPDATE_SET_AUTO_UPDATE`: calls `setAutoUpdateEnabled(enabled)`; refusal `{ ok: false, reason: reason === 'not-foreground' ? 'not-foreground' : 'untrusted-sender' }`.
   - `UPDATE_GET_RELEASE_NOTES`: calls `fetchRemoteReleaseNotes(version)`; refusal `{ version: '', summary: '', body: '', source: 'unavailable' }`.
   - `'voice:savePendingUpdateRejoin'`: calls `savePendingVoiceRejoin(sender.service.serviceId, payload)`; refusal `false`.
   - `'voice:consumePendingUpdateRejoin'`: calls `consumePendingVoiceRejoin(sender.service.serviceId, userId)`; refusal `null`.
4. `desktop/src/preload/preload.ts`: expose the 6 bridge methods and update the `ElectronAPI` interface. Validate `onUpdateAutoUpdateChanged` callback payloads with `isAutoUpdateState` (mirroring `onUpdateChannelChanged`).
5. `desktop/src/main/tray.ts`: in `onMenuClick` under `case 'restart-update':`:
   ```ts
   if (lastSnapshot !== null && lastSnapshot.voice !== 'none') {
     activate();
     sendAction({ kind: 'confirm-update-restart' });
     return;
   }
   runUpdateAction(deps?.installUpdate);
   return;
   ```

- [ ] **Step 4: Run tests to verify pass**

Run: `cd desktop && npx vitest run tests/unit/main/tray.test.ts tests/integration/preload-sandbox-contract.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add desktop/src/main/ipcContract.ts desktop/src/main/ipc/channelClassification.ts desktop/src/main/main.ts desktop/src/preload/preload.ts desktop/src/main/tray.ts desktop/tests/unit/main/tray.test.ts
git commit -m "feat: wire IPC contract v46 for auto-update, release notes, voice rejoin, and tray confirmation"
```

---

### Task 6: Changelog Parser & `ChangelogModal` Overhaul

**Files:**
- Modify: `desktop/src/renderer/services/system/changelog.ts`
- Modify: `desktop/src/renderer/components/ChangelogModal/ChangelogModal.tsx`
- Modify: `desktop/src/renderer/components/ChangelogModal/ChangelogModal.css`
- Test: `desktop/tests/unit/services/changelog.test.ts`
- Test: `desktop/tests/unit/components/ChangelogModal/ChangelogModal.test.tsx`

**Protected Edit?** No.

**Interfaces:**
- Consumes: `virtual:concord-changelog`, `SafeLink`, `useTopLayerDialog`.
- Produces:
  - `desktop/src/renderer/services/system/changelog.ts`:
    - `export function normalizeSemverTriple(version: string): string | null`
    - `export function stripUnreleasedSections(raw: string): string`
    - `export interface ReleaseSummary { headline: string; highlights: string[]; counts: { added: number; changed: number; fixed: number; security: number }; }`
    - `export function buildReleaseSummary(sections: readonly ChangelogSection[], currentVersion: string, fallbackSections?: readonly ChangelogSection[]): ReleaseSummary`
    - Updated `compareSemver(a, b)` accepting prerelease/pilot tags by comparing normalized `X.Y.Z` triples.
  - `desktop/src/renderer/components/ChangelogModal/ChangelogModal.tsx`:
    - Always renders structured Summary Header (headline + category highlights/counts).
    - Collapsible `<details>` dropdown (`"View Full Changelog"`) rendering `stripUnreleasedSections(changelogRaw)` with latest released version at the top.
    - `FULL_NOTES_URL = 'https://github.com/Concord-Voice/Desktop/blob/main/CHANGELOG.md'` (`"View full changelog"`).
    - Exports `ChangelogMarkdown` for reuse by `UpdateModal` (Task 7).

- [ ] **Step 1: Write the failing tests**

Add to `desktop/tests/unit/services/changelog.test.ts`:
```ts
it('normalizes prerelease and pilot tags for semver comparisons', () => {
  expect(normalizeSemverTriple('0.7.0-pilot.1')).toBe('0.7.0');
  expect(compareSemver('0.6.1', '0.7.0-pilot.1')).toBeLessThan(0);
  expect(decideChangelogAction('0.6.1', '0.7.0-pilot.1')).toEqual({ kind: 'show' });
});

it('strips [Prerelease] and [Unreleased] sections outside fenced code blocks', () => {
  const raw = [
    '# Changelog',
    '',
    '## [Prerelease]',
    '',
    'Unpublished summary.',
    '',
    '## [Unreleased] - 2026-12-24',
    '- secret draft',
    '',
    '## [0.6.2] - 2026-12-24',
    '',
    'Real release summary.',
    '',
    '```markdown',
    '## [Prerelease]',
    'Keep this example inside code fence.',
    '```',
  ].join('\n');
  const stripped = stripUnreleasedSections(raw);
  expect(stripped).not.toContain('Unpublished summary.');
  expect(stripped).not.toContain('secret draft');
  expect(stripped).toContain('## [0.6.2] - 2026-12-24');
  expect(stripped).toContain('Keep this example inside code fence.');
});

it('always builds a non-empty summary header even when sections are empty', () => {
  const summary = buildReleaseSummary([], '0.7.0-pilot.1', []);
  expect(summary.headline.length).toBeGreaterThan(0);
});
```

Add to `desktop/tests/unit/components/ChangelogModal/ChangelogModal.test.tsx`:
- Verify summary header renders even when `sections={[]}`.
- Verify `"View Full Changelog"` dropdown toggles open and renders released sections without `[Prerelease]`.
- Verify link points to `https://github.com/Concord-Voice/Desktop/blob/main/CHANGELOG.md` with text `"View full changelog"`.

- [ ] **Step 2: Run tests to verify failure**

Run: `cd desktop && npx vitest run tests/unit/services/changelog.test.ts tests/unit/components/ChangelogModal/ChangelogModal.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement minimal changes in `changelog.ts`, `ChangelogModal.tsx`, and `ChangelogModal.css`**

- Export `normalizeSemverTriple`, `stripUnreleasedSections` (fence-aware matching `^## \[(?:prerelease|unreleased)\]` case-insensitively), and `buildReleaseSummary` (synthesizing preamble + category counts/highlights from `### Added` / `### Changed` / `### Fixed` / `### Security`, falling back to `fallbackSections[0]` or a guaranteed non-empty summary for `v${currentVersion}`).
- Update `ChangelogModal.tsx` to export `ChangelogMarkdown`, render the Summary Header unconditionally, render the collapsible `<details className="changelog-modal__disclosure">` dropdown with `"View Full Changelog"` containing `ChangelogMarkdown` over `stripUnreleasedSections(changelogRaw)`, and link `"View full changelog"` to `https://github.com/Concord-Voice/Desktop/blob/main/CHANGELOG.md`.
- Style `.changelog-modal__summary-header`, `.changelog-modal__highlights`, and `.changelog-modal__disclosure` in `ChangelogModal.css` matching the Settings → About disclosure look using existing CSS custom properties.

- [ ] **Step 4: Run tests to verify pass**

Run: `cd desktop && npx vitest run tests/unit/services/changelog.test.ts tests/unit/components/ChangelogModal/ChangelogModal.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add desktop/src/renderer/services/system/changelog.ts desktop/src/renderer/components/ChangelogModal/ChangelogModal.tsx desktop/src/renderer/components/ChangelogModal/ChangelogModal.css desktop/tests/unit/services/changelog.test.ts desktop/tests/unit/components/ChangelogModal/ChangelogModal.test.tsx
git commit -m "feat: always populate changelog modal with summary header and stripped full changelog dropdown"
```

---

### Task 7: Centralized Update Store, Lifecycle Hook, Discreet Titlebar Button & `UpdateModal`

**Files:**
- Modify: `desktop/src/renderer/stores/ui/updateStatusStore.ts`
- Create: `desktop/src/renderer/hooks/ui/useUpdateLifecycleListener.ts`
- Modify: `desktop/src/renderer/components/Titlebar/Titlebar.tsx`
- Modify: `desktop/src/renderer/components/Titlebar/Titlebar.css`
- Create: `desktop/src/renderer/components/Updates/UpdateModal.tsx`
- Create: `desktop/src/renderer/components/Updates/UpdateModal.css`
- Modify: `desktop/src/renderer/App.tsx`
- Delete: `desktop/src/renderer/components/ui/UpdateBanner.tsx` (KEEP `UpdateBanner.css` for `ServerSettingsNotice.tsx`)
- Delete: `desktop/tests/unit/components/ui/UpdateBanner.test.tsx`
- Modify: `desktop/tests/unit/renderer/App.layout.test.tsx`
- Modify: `desktop/tests/unit/components/App.test.tsx`
- Test: `desktop/tests/unit/components/Titlebar/Titlebar.test.tsx`
- Test: `desktop/tests/unit/components/Updates/UpdateModal.test.tsx`

**Protected Edit?** No.

**Interfaces:**
- Consumes: `ChangelogMarkdown` (Task 6); `ReleaseNotesResult` (Task 1); `requestUpdateInstall` (Task 9 — import forward-compatible or wire directly when Task 9 lands; in this task create the call site stub `globalThis.electron?.installUpdate()` that Task 9 replaces with `requestUpdateInstall()`).
- Produces:
  - Extended `useUpdateStatusStore` with:
    - `phase: 'idle' | 'checking' | 'up-to-date' | 'available' | 'downloading' | 'downloaded' | 'rollback' | 'error'`
    - `availableVersion: string`, `releaseDate: string | null`, `feedReleaseNotes: string | null`
    - `remoteNotes: ReleaseNotesResult | null`, `remoteNotesStatus: 'idle' | 'loading' | 'loaded' | 'unavailable'`
    - `progress: { percent: number; transferred: number; total: number; bytesPerSecond: number } | null`
    - `rollbackMessage: string`, `errorMessage: string`, `lastCheckedAt: number | null`
    - `dismissedVersion: string` (7-day TTL in `localStorage` under `concord:update-banner-dismissed` with strict semver validation)
    - `updateModalOpen: boolean`, `manualCheckPending: boolean`, `voiceRestartConfirmOpen: boolean`
    - Actions: `setChecking`, `setUpToDate`, `setAvailable`, `setDownloadProgress`, `setDownloaded`, `setError`, `setRollback`, `setRemoteNotes`, `setRemoteNotesStatus`, `dismissAvailableVersion`, `setUpdateModalOpen`, `setManualCheckPending`, `setVoiceRestartConfirmOpen`, `reset`
  - `useUpdateLifecycleListener()` mounted once in `App.tsx`.
  - Discreet expanding update button in `Titlebar.tsx`.
  - `UpdateModal.tsx` rendered inside `App.tsx`.

- [ ] **Step 1: Write the failing tests**

Create `desktop/tests/unit/components/Titlebar/Titlebar.test.tsx` (test hidden when idle/up-to-date/dismissed; visible icon when available/downloading/downloaded/rollback; accessible label `"Update"` / `"Restart"` / `"Downloading 42%"` / `"Update issue"`; click opens `UpdateModal`).
Create `desktop/tests/unit/components/Updates/UpdateModal.test.tsx` (test remote release notes fetch via `getReleaseNotes`, Markdown rendering via `ChangelogMarkdown`, Download button action, live progress bar, Restart button, Retry on rollback, Later/Dismiss persistence with 7-day TTL and rejecting invalid semver).

- [ ] **Step 2: Run tests to verify failure**

Run: `cd desktop && npx vitest run tests/unit/components/Titlebar/Titlebar.test.tsx tests/unit/components/Updates/UpdateModal.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement Task 7**

1. Extend `desktop/src/renderer/stores/ui/updateStatusStore.ts` with all update lifecycle state and actions while preserving existing `criticalError`, `dismissedForSession`, `setSecurityError`, `dismissForSession`, and `reset()`.
2. Create `desktop/src/renderer/hooks/ui/useUpdateLifecycleListener.ts` subscribing once to `onUpdateAvailable`, `onUpdateNotAvailable`, `onUpdateDownloadProgress`, `onUpdateDownloaded`, `onUpdateError`, and `onUpdateRollback`. When `onUpdateAvailable` fires and `manualCheckPending` is `true`, set `updateModalOpen: true` and `manualCheckPending: false`.
3. Add the discreet update button to `desktop/src/renderer/components/Titlebar/Titlebar.tsx` + `Titlebar.css`:
   - Positioned right side of `.titlebar` with `app-region: no-drag`, `right: 148px` on Windows/Linux (`.titlebar--mac`: `right: 12px`).
   - Compact icon at rest; expands smoothly horizontally on `:hover` / `:focus-visible` to show text label; respects `@media (prefers-reduced-motion: reduce)`.
4. Create `desktop/src/renderer/components/Updates/UpdateModal.tsx` + `UpdateModal.css` using `useTopLayerDialog`, `ChangelogMarkdown`, and `SafeLink`.
5. Update `desktop/src/renderer/App.tsx`: remove `<UpdateBanner />`, mount `useUpdateLifecycleListener()` and `<UpdateModal />`.
6. Delete `desktop/src/renderer/components/ui/UpdateBanner.tsx` and `desktop/tests/unit/components/ui/UpdateBanner.test.tsx` (**do NOT delete `UpdateBanner.css`**).
7. Update `desktop/tests/unit/renderer/App.layout.test.tsx` (`<ServerSettingsNotice />\s*<CaptureMovedBanner />`) and `desktop/tests/unit/components/App.test.tsx` (remove `UpdateBanner` mock).

- [ ] **Step 4: Run tests to verify pass**

Run: `cd desktop && npx vitest run tests/unit/components/Titlebar/Titlebar.test.tsx tests/unit/components/Updates/UpdateModal.test.tsx tests/unit/renderer/App.layout.test.tsx tests/unit/components/App.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A desktop/src/renderer/stores/ui/updateStatusStore.ts desktop/src/renderer/hooks/ui/useUpdateLifecycleListener.ts desktop/src/renderer/components/Titlebar/Titlebar.tsx desktop/src/renderer/components/Titlebar/Titlebar.css desktop/src/renderer/components/Updates/UpdateModal.tsx desktop/src/renderer/components/Updates/UpdateModal.css desktop/src/renderer/App.tsx desktop/src/renderer/components/ui/UpdateBanner.tsx desktop/tests/unit/components/ui/UpdateBanner.test.tsx desktop/tests/unit/renderer/App.layout.test.tsx desktop/tests/unit/components/App.test.tsx desktop/tests/unit/components/Titlebar/Titlebar.test.tsx desktop/tests/unit/components/Updates/UpdateModal.test.tsx
git commit -m "feat: replace UpdateBanner with discreet expanding Titlebar button and UpdateModal"
```

---

### Task 8: Settings → About Auto-Update Toggle & Manual Check Modal Wiring

**Files:**
- Modify: `desktop/src/renderer/components/Settings/AboutUpdateSection.tsx`
- Modify: `desktop/src/renderer/components/Settings/AboutUpdateSection.css`
- Test: `desktop/tests/unit/components/Settings/AboutUpdateSection.test.tsx`

**Protected Edit?** No.

**Interfaces:**
- Consumes: `useUpdateStatusStore` (Task 7); `getAutoUpdate`, `setAutoUpdate`, `onUpdateAutoUpdateChanged` (Task 5).
- Produces: Auto-Update toggle UI with channel lock and Hosted vs. self-hosted warning callout; manual "Check for Updates" triggers `manualCheckPending = true` so `UpdateModal` opens automatically when an update is found.

- [ ] **Step 1: Write the failing tests in `desktop/tests/unit/components/Settings/AboutUpdateSection.test.tsx`**

Add tests for:
1. Auto-Update toggle defaults to ON on `stable`, and toggling OFF calls `setAutoUpdate(false)` and renders the warning callout mentioning **Hosted Concord Voice Network** and **self-hosted servers**.
2. On `prerelease` or `pilot`, Auto-Update toggle renders **checked (`true`) and disabled** with the mandatory-updates explanation.
3. Clicking **Check for Updates** sets `manualCheckPending = true` in `useUpdateStatusStore` and calls `checkForUpdates()`.

- [ ] **Step 2: Run tests to verify failure**

Run: `cd desktop && npx vitest run tests/unit/components/Settings/AboutUpdateSection.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement minimal changes in `AboutUpdateSection.tsx` and `AboutUpdateSection.css`**

- Hydrate `autoUpdateState` via `globalThis.electron?.getAutoUpdate?.()` on mount and subscribe to `onUpdateAutoUpdateChanged`.
- Render the **Automatic Updates on Startup** `ToggleSwitch` inside `section-update-settings`.
  - When `autoUpdateState.lockedByChannel`: `checked={true}`, `disabled={true}`, helper text: *"Automatic updates are required on Pre-Release and Pilot channels to keep up with frequent changes."*
  - When `!autoUpdateState.lockedByChannel && !autoUpdateState.enabled`: render `<div className="about-update-warning" role="note">` warning that delaying updates may cause loss of access to the **Hosted Concord Voice Network** if behind the minimum required version or a critical security patch, while **self-hosted servers** set their own version requirements and may still allow connections.
- Drive update status/progress/version/error from `useUpdateStatusStore` (removing duplicate IPC listener wiring inside `AboutUpdateSection`).
- In `handleCheckForUpdates`, call `useUpdateStatusStore.getState().setManualCheckPending(true)` before calling `globalThis.electron?.checkForUpdates()`.

- [ ] **Step 4: Run tests to verify pass**

Run: `cd desktop && npx vitest run tests/unit/components/Settings/AboutUpdateSection.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add desktop/src/renderer/components/Settings/AboutUpdateSection.tsx desktop/src/renderer/components/Settings/AboutUpdateSection.css desktop/tests/unit/components/Settings/AboutUpdateSection.test.tsx
git commit -m "feat: add channel-locked auto-update toggle and wire manual check modal"
```

---

### Task 9: Voice Call Restart Confirmation & Hybrid Post-Update Recovery

**Files:**
- Create: `desktop/src/renderer/services/system/updateInstallGuard.ts`
- Create: `desktop/src/renderer/components/Updates/VoiceRestartConfirmDialog.tsx`
- Create: `desktop/src/renderer/components/Updates/VoiceRestartConfirmDialog.css`
- Modify: `desktop/src/renderer/components/Updates/UpdateModal.tsx`
- Modify: `desktop/src/renderer/components/Settings/AboutUpdateSection.tsx`
- Modify: `desktop/src/renderer/components/ui/ForceUpdateOverlay.tsx`
- Modify: `desktop/src/renderer/App.tsx`
- Modify: `desktop/src/renderer/services/system/trayActionDispatcher.ts`
- Modify: `desktop/src/renderer/stores/voice/voiceStore.ts`
- Modify: `desktop/src/renderer/services/voice/softDisconnectRejoin.ts`
- Modify: `desktop/src/renderer/components/Voice/VoiceRejoinPrompt.tsx`
- Modify: `desktop/src/renderer/services/system/postLoginHydration.ts`
- Modify: `desktop/src/renderer/hooks/messaging/useWebSocketMessages.ts`
- Test: `desktop/tests/unit/services/updateInstallGuard.test.ts`
- Test: `desktop/tests/unit/components/Updates/VoiceRestartConfirmDialog.test.tsx`
- Test: `desktop/tests/unit/components/Voice/VoiceRejoinPrompt.test.tsx`

**Protected Edit?** No.

**Interfaces:**
- Consumes: `savePendingUpdateRejoin`, `consumePendingUpdateRejoin` (Task 5); `useUpdateStatusStore` (Task 7); `useVoiceStore`, `useUserStore`, `useChannelStore`, `useServerStore`, `useDMStore`.
- Produces:
  - `export function requestUpdateInstall(): void`
  - `export async function confirmUpdateInstallWithVoiceRecovery(): Promise<void>`
  - `SoftDisconnectPromptMode` adds `'update_recovery'`.

- [ ] **Step 1: Write the failing tests**

Create `desktop/tests/unit/services/updateInstallGuard.test.ts`:
- Calls `installUpdate()` immediately when not in a voice call.
- Sets `voiceRestartConfirmOpen = true` instead of calling `installUpdate()` when `connectionState !== 'disconnected'` and `activeChannelId !== null`.
- `confirmUpdateInstallWithVoiceRecovery()` saves pending rejoin intent via `savePendingUpdateRejoin` (without calling `leaveChannel()`) and calls `installUpdate()`, even if saving fails.

Create `desktop/tests/unit/components/Updates/VoiceRestartConfirmDialog.test.tsx`:
- Renders active call name and warning text; **Stay in Call** closes without installing; **Restart & Update** calls `confirmUpdateInstallWithVoiceRecovery()`.

Add tests in `desktop/tests/unit/components/Voice/VoiceRejoinPrompt.test.tsx`:
- `mode: 'update_recovery'` renders `"Updated — reconnect to <name>?"` with **Rejoin** (calls `executeSoftDisconnectRejoin` with `coldStart: true`) and **Dismiss** (clears prompt locally WITHOUT calling `dismissSoftPresence`).

- [ ] **Step 2: Run tests to verify failure**

Run: `cd desktop && npx vitest run tests/unit/services/updateInstallGuard.test.ts tests/unit/components/Updates/VoiceRestartConfirmDialog.test.tsx tests/unit/components/Voice/VoiceRejoinPrompt.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement Task 9**

1. Create `updateInstallGuard.ts` with `requestUpdateInstall()` and `confirmUpdateInstallWithVoiceRecovery()` (reads `useVoiceStore.getState()` + `useUserStore.getState().user?.id` + `useUpdateStatusStore.getState().availableVersion`).
2. Create `VoiceRestartConfirmDialog.tsx` + `.css` (top-layer `<dialog>` via `useTopLayerDialog`), mount in `App.tsx`.
3. Route `UpdateModal`, `AboutUpdateSection`, `ForceUpdateOverlay`, and `trayActionDispatcher` (`case 'confirm-update-restart': requestUpdateInstall();`) through `requestUpdateInstall()`.
4. In `useWebSocketMessages.ts` `voice_roster_snapshot` handler: when `msg.data.self_soft_disconnect` is non-null, call `const uid = useUserStore.getState().user?.id; if (uid) void globalThis.electron?.consumePendingUpdateRejoin?.(uid);` so the local fallback is cleared and never duplicates the live server prompt.
5. In `postLoginHydration.ts` (after server/channel/DM hydration completes and `isCurrent()` holds): when `useVoiceStore.getState().connectionState === 'disconnected'`, `!useVoiceStore.getState().activeChannelId`, and `useVoiceStore.getState().softDisconnectPrompt === null`, call `consumePendingUpdateRejoin(userId)`. If a valid record is returned and the target channel/DM exists in the hydrated stores, set `softDisconnectPrompt` with `mode: 'update_recovery'`, `coldStart: true`.
6. Update `voiceStore.ts` (`SoftDisconnectPromptMode` adds `'update_recovery'`), `softDisconnectRejoin.ts` (add `dismissUpdateRecoveryPrompt()` clearing locally without `dismissSoftPresence`), and `VoiceRejoinPrompt.tsx` (render `update_recovery` state with no fake countdown bar, **Rejoin** muted + **Dismiss**).

- [ ] **Step 4: Run tests to verify pass**

Run: `cd desktop && npx vitest run tests/unit/services/updateInstallGuard.test.ts tests/unit/components/Updates/VoiceRestartConfirmDialog.test.tsx tests/unit/components/Voice/VoiceRejoinPrompt.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add desktop/src/renderer/services/system/updateInstallGuard.ts desktop/src/renderer/components/Updates/VoiceRestartConfirmDialog.tsx desktop/src/renderer/components/Updates/VoiceRestartConfirmDialog.css desktop/src/renderer/components/Updates/UpdateModal.tsx desktop/src/renderer/components/Settings/AboutUpdateSection.tsx desktop/src/renderer/components/ui/ForceUpdateOverlay.tsx desktop/src/renderer/App.tsx desktop/src/renderer/services/system/trayActionDispatcher.ts desktop/src/renderer/stores/voice/voiceStore.ts desktop/src/renderer/services/voice/softDisconnectRejoin.ts desktop/src/renderer/components/Voice/VoiceRejoinPrompt.tsx desktop/src/renderer/services/system/postLoginHydration.ts desktop/src/renderer/hooks/messaging/useWebSocketMessages.ts desktop/tests/unit/services/updateInstallGuard.test.ts desktop/tests/unit/components/Updates/VoiceRestartConfirmDialog.test.tsx desktop/tests/unit/components/Voice/VoiceRejoinPrompt.test.tsx
git commit -m "feat: add voice-call update restart confirmation and hybrid post-update recovery"
```

---

### Task 10: Threat Model, Changelog, Quality Gate, Visual Verification & Security Review

**Files:**
- Modify: `docs/threat-model.md` (S17 & S21)
- Modify: `CHANGELOG.md` (`[Prerelease]` section)

**Protected Edit?** No.

- [ ] **Step 1: Update `docs/threat-model.md` and `CHANGELOG.md`**

- `docs/threat-model.md`: update S17 (silent NSIS `quitAndInstall(true, true)` retains Authenticode + intermediate pinning; startup splash auto-update fails closed on signature/rollout rejection and fails open on offline/timeout; `update:getReleaseNotes` pinned to `raw.githubusercontent.com/Concord-Voice/Desktop/v<semver>/CHANGELOG.md` with strict regex, `redirect: 'error'`, 5s timeout, 256 KiB cap, and `rehypeSanitize`) and S21 (`pending-voice-rejoin.json`: `0o600`, 10-min TTL, single-use, main-derived `serviceId`, zero secrets).
- `CHANGELOG.md`: add concise entries under `[Prerelease]` (`### Added` / `### Changed` / `### Fixed`).

- [ ] **Step 2: Run full quality gate checks**

Run from `desktop/`:
```bash
npm run format:check && npm run typecheck && npm run lint && npm test && npm run build:renderer
```
Expected: All exit 0 (0 lint errors, full unit suite + store-count/style/contrast/preload-sandbox ratchets passing, ≥80% new code coverage).

- [ ] **Step 3: Visual verification (dark & light themes)**

Capture Playwright/Chromium screenshots in both dark and light themes for:
1. `Titlebar` discreet update button (rest icon + expanded hover/focus state)
2. `UpdateModal` (available with release notes, downloading progress, ready to restart)
3. `VoiceRestartConfirmDialog` (active voice call warning)
4. `Settings → About & Updates` Auto-Update toggle (Stable OFF warning + Pre-Release locked ON)
5. `ChangelogModal` (summary header + expanded `"View Full Changelog"` dropdown)

- [ ] **Step 4: Security review & commit docs**

Run `@security-reviewer` against the branch diff (focusing on the 3 protected files, `pendingVoiceRejoin.ts`, `fetchRemoteReleaseNotes`, and `ChangelogMarkdown` sanitization). Fix any findings, then commit:
```bash
git add docs/threat-model.md CHANGELOG.md
git commit -m "docs: update threat model and changelog for splash-screen auto-update"
```
