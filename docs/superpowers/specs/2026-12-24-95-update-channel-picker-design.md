# Desktop #95 — Update Channel Picker & Model A Activation Design

**Issue:** `Concord-Voice/Desktop#95` (Track A2 under `Concord-Voice/Desktop#94` → `Concord-Voice/Desktop#48`)
**Date:** 2026-12-24
**Status:** Approved

---

## 1. Problem & Goal

The About & Updates settings page previously exposed an inert `Allow Pre-release Updates` toggle (`update:getAllowPrerelease` / `update:setAllowPrerelease`) that persisted `allowPrerelease` (defaulting to `true` on missing or corrupt `update-prefs.json`). Because `electron-updater` uses the `generic` provider, `autoUpdater.allowPrerelease` was ignored and every user received the `latest` feed while also loading the remote SPA (`SPA_DISCOVERY_CHANNEL = 'stable'` held).

This change replaces the toggle with a three-option **Update Channel** picker (**Stable**, **Pre-Release**, **Pilot**) and activates Model A channel routing across both the desktop binary updater and the renderer SPA:

| Channel | Desktop Binary Feed | Renderer (SPA) | `spa-cache://concord` |
|---|---|---|---|
| **Stable** *(default)* | Public `latest` (`UPDATE_ENDPOINT_URL`) | Built-in `app://concord` (short-circuits before network fetch) | Disabled (`404`) |
| **Pre-Release** | Public `latest` (`UPDATE_ENDPOINT_URL`) | Nightly remote SPA (`?channel=prerelease&ipc=45` → `https://spa.concordvoice.chat/index.html`) | Active v2 channel cache (`spa-cache/v2/prerelease/{staging,live}`) |
| **Pilot** | Private `pilot` (`PILOT_UPDATE_ENDPOINT_URL` + single-use `X-Pilot-Update-Ticket`) | Built-in `app://concord` (never fetches remote SPA) | Disabled (`404`) |

---

## 2. Persistence & Migration (`updateChannelPrefs.ts`)

- Stored in `<userData>/update-prefs.json` as `{"channel":"stable"|"prerelease"|"pilot"}` via atomic `.tmp` + `renameSync` writes.
- Lazy path resolution (`app.getPath('userData')` evaluated at call time, after `pinUserDataPath` and `migrateUserData()`).
- Migration matrix:
  - `ENOENT` (fresh install) → `'stable'`
  - Legacy `{"allowPrerelease": true}` or `{"allowPrerelease": false}` (no `channel`) → `'stable'`
  - Valid `{"channel": "stable"|"prerelease"|"pilot"}` → that channel
  - Valid JSON non-object or invalid `channel` value → `'stable'` (warn without renaming)
  - Corrupt JSON (`SyntaxError`) → rename to `.corrupt.<timestamp>`, return `'stable'`
  - Other FS errors → log errno code only (no path/username leak), return `'stable'`
- `initLaunchUpdateChannel()` latches `launchChannel` once at startup before protocol registration, `initAutoUpdater()`, and window creation.
- Removes the startup `isPilotDesktopVersion(app.getVersion())` override in `updater.ts` so a Pilot user who switches to Stable/Pre-Release stays off Pilot across restarts.

---

## 3. CORS-Safe Single-Channel SPA Cache Binding

`Hosted` and `Self-Hosted` allow only `spa-cache://concord` in `ALLOWED_ORIGINS` and `WEBAUTHN_RP_ORIGINS`. Under Model A, `'prerelease'` is the only channel that ever loads a remote SPA or `spa-cache://`. Therefore:
- `connectionSession.ts` captures immutable `launchChannel` at session configuration time.
- `serveSpaCache` dispatches to `handleChannelCacheProtocolRequest(request, 'prerelease')` only when `launchChannel === 'prerelease'`, and returns `404` unconditionally otherwise.
- `isPermittedPackagedNavTarget` allows `spa-cache://concord` and remote SPA origins only when `kind === 'saas' && launchChannel === 'prerelease'`.
- `spaLoader.ts`, `main.ts`, and `clientConfigService.ts` all read the latched `launchChannel` and never consult mutable `update-prefs.json` per request.
- Switching between `'prerelease'` and `'stable'`/`'pilot'` surfaces a restart banner in About settings (`Restart Now` via `app:relaunch`).

---

## 4. IPC Contract v45 & Preload

- Bump `IPC_CONTRACT_VERSION` from `44` to `45`; keep `SPA_MIN_CONTRACT = 19` (renderer feature-detects the new bridge methods).
- Remove `update:getAllowPrerelease` and `update:setAllowPrerelease`.
- Add:
  - `update:getChannel` (`app-global-read`) → `{ channel, launchChannel }`
  - `update:setChannel` (`app-global-mutate`, foreground primary) → validates `isUpdateChannel(channel)`, refuses `'pilot'` from self-hosted views (`not-saas`), refuses while download/install is in flight (`busy`), writes atomically before applying (`persist-failed`), broadcasts `update:channelChanged` (`reason: 'user'`), and returns `{ ok: true, channel, launchChannel, restartRequired }`.
  - `update:channelChanged` (main → renderer push, validated and field-copied in preload) → `{ channel, launchChannel, reason: 'user' | 'pilot-ineligible' }`.

---

## 5. Updater & Pilot Eligibility Loss

- `applyFeedConfig(channel)` sets `autoUpdater.channel` and immediately re-asserts `autoUpdater.allowDowngrade = false` and `autoUpdater.allowPrerelease = false` synchronously.
- Switching across `pilot` ↔ `latest` clears stale `announcedUpdateVersion` / `pendingUpdateVersion` / prepared backup (`discardPreparedUpdate`) and guards `downloadUpdate()` with `announcedUpdateChannel === activeUpdateChannel`.
- `PilotTicketError` classifies failures into `'ineligible'` (`HTTP 403` + `PILOT_ACCESS_DENIED`), `'unauthenticated'` (missing token / `401`), and `'transient'` (`5xx`/WAF/timeout):
  - `'ineligible'`: suppresses `ERR_BLOCKED_BY_CLIENT` error spam, persists `'stable'`, reconfigures feed to `latest` (`allowDowngrade = false`), clears stale Pilot pending update, broadcasts `update:channelChanged` (`reason: 'pilot-ineligible'`), and runs one Stable follow-up check (resuming Stable updates once Stable > installed `-pilot.N`).
  - `'unauthenticated'`: scheduled check skips silently without reverting; manual check shows sign-in message without reverting.
  - `'transient'`: shows retryable error message without reverting.

---

## 6. Acceptance & Quality Gate

- `npm run typecheck`, `npm run lint`, `npm test` (including `preload-sandbox-contract.test.ts`, `channelClassification.test.ts`, and CSS contrast tests) pass.
- ≥ 80% new code coverage; 0 new blocker/critical SonarQube issues; 0 new high-confidence security hotspots.
- Dark and light theme visual captures of the About Update Settings channel picker attached to the PR.
- `docs/policies/update-trust-model.md` and `CHANGELOG.md` updated.
