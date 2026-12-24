# Desktop #95 — Implementation Plan

**Issue:** `Concord-Voice/Desktop#95`
**Spec:** [2026-12-24-95-update-channel-picker-design.md](../specs/2026-12-24-95-update-channel-picker-design.md)
**Branch:** `feature/95-update-channel-picker`

---

## Tasks

1. **Shared types & guards (`desktop/src/shared/updateChannel.ts`, `clientConfigDiscovery.ts`):**
   - Add IPC constants (`UPDATE_GET_CHANNEL`, `UPDATE_SET_CHANNEL`, `UPDATE_CHANNEL_CHANGED`), result/event types, `channelSwitchRequiresRestart`, and `isUpdateChannelChangedEvent` while keeping `updateChannel.ts` 100% dependency-free for preload esbuild inlining.
2. **Leaf preference module (`desktop/src/main/updateChannelPrefs.ts`):**
   - Implement `readUpdateChannelPref`, atomic `writeUpdateChannelPref`, `initLaunchUpdateChannel`, `getLaunchUpdateChannel`, and `_resetUpdateChannelPrefsForTesting`.
3. **Typed Pilot ticket errors (`desktop/src/main/pilotUpdateTicket.ts`):**
   - Add `PilotTicketError` (`'ineligible' | 'unauthenticated' | 'transient'`) and `onMintError` callback on `installPilotTicketInterceptor`.
4. **Updater refactor (`desktop/src/main/updater.ts`):**
   - Replace `allowPrerelease` prefs/getters/setters with `updateChannelPrefs`, remove `isPilotDesktopVersion` startup override, enforce `allowDowngrade = false` after `autoUpdater.channel`, clear stale updates across feed boundaries, and handle Pilot `403 PILOT_ACCESS_DENIED` auto-revert + Stable follow-up check.
5. **SPA loader, v2 cache & session wiring (`spaLoader.ts`, `connectionSession.ts`, `main.ts`):**
   - Latch `launchChannel` once at startup, short-circuit `resolveSpaSource` for `'stable'` and `'pilot'`, gate `serveSpaCache` + `resolveChannelCachedSpa` + `populateChannelCacheFromRemote` + `app:configFetchFailed` strictly on `launchChannel === 'prerelease'`.
6. **IPC v45, channel classification & preload (`ipcContract.ts`, `channelClassification.ts`, `main.ts`, `preload.ts`):**
   - Bump `IPC_CONTRACT_VERSION` to `45` (keep `SPA_MIN_CONTRACT = 19`), replace `update:getAllowPrerelease`/`setAllowPrerelease` with `update:getChannel`/`setChannel`/`channelChanged`.
7. **Renderer (`clientConfigService.ts`, `UpdateChannelPicker.tsx`, `AboutUpdateSection.tsx`, `AboutUpdateSection.css`):**
   - Latch `launchChannel` in `clientConfigService`, build segmented 3-option `UpdateChannelPicker` with inline Pilot eligibility reasons and restart/revert banners, and update `resolveSpaSignal` for Model A.
8. **Docs & changelog (`docs/policies/update-trust-model.md`, `CHANGELOG.md`):**
   - Lift activation hold, document Model A single-channel `spa-cache://concord` binding, and add `[Prerelease]` entry.
9. **Unit & contract tests (`@test-writer`):**
   - Full happy-path and error-path coverage across main, preload, and renderer.
10. **Verification & review:**
    - `npm run typecheck`, `npm run lint`, `npm test`, `@security-reviewer`, dark/light visual captures, Draft PR → CI → Ready → Bot wait → Phase 8 review gate.
