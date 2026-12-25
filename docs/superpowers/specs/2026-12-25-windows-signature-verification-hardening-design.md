# Windows Update Signature Verification and Download Guard Hardening — Design Spec

**Date:** 2026-12-25
**Branch:** `fix/windows-signature-verification-hardening`
**Scope:** `Concord-Voice/Desktop` main-process updater and Windows Authenticode verifier (`desktop/src/main/verifyWindowsSignature.ts`, `desktop/src/main/updateDownloadGuard.ts`, `desktop/src/main/pilotUpdateTicket.ts`, `desktop/src/main/updater.ts`, `desktop/src/shared/updateEndpoint.ts`, `desktop/schemas/update-manifest.json`)

## Goal

Ensure that no update-feed-controlled value is ever parsed as PowerShell code, restrict installer filenames before downloads are written to disk, and pin update download requests and redirects to the expected hosts and repository paths per update channel.

## Design

### 1. Constant PowerShell Verification (`desktop/src/main/verifyWindowsSignature.ts`)

- Remove string escaping (`replaceAll("'", "''")`) and path interpolation entirely.
- Pass the installer path strictly via the environment variable `CONCORD_UPDATE_PATH`.
- Invoke `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe` (preserving absolute path resolution for static analysis) with byte-identical arguments:
  `['-NoProfile', '-NonInteractive', '-Command', EXTRACT_CHAIN_SCRIPT]`.
- `EXTRACT_CHAIN_SCRIPT` is a module-level constant that verifies `$env:CONCORD_UPDATE_PATH` is non-empty and calls `Get-AuthenticodeSignature -LiteralPath $env:CONCORD_UPDATE_PATH`.
- Before spawning PowerShell, reject empty paths, paths containing NUL/CR/LF characters, and any path whose `path.win32.basename(filePath)` does not match the Windows installer filename allow-list. Parent directories may still contain apostrophes or PowerShell metacharacters (for example Windows user profile folders) because the path is treated strictly as data via `-LiteralPath`.
- `verifyChain` remains unchanged (valid Authenticode status, `ALLOWED_WINDOWS_PUBLISHERS` leaf CN, pinned `Microsoft ID Verified CS ` intermediate prefix).

### 2. Pure-Node Download Guard (`desktop/src/main/updateDownloadGuard.ts`)

Keep policy logic free of `electron` imports so `@vitest-environment node` unit tests run without mocking Electron.

**Filename allow-lists (fail closed, max length 255, no `..`, no control chars, no path separators, no `%`, no leading non-alphanumeric, no whitespace before extension):**
- `win32` artifact: `^[A-Za-z0-9][A-Za-z0-9._ -]*\.exe$` (`.exe.blockmap` disallowed until Windows differential blockmaps ship).
- `darwin` artifact: `^[A-Za-z0-9][A-Za-z0-9._ -]*\.zip(?:\.blockmap)?$`.
- `linux` artifact: `^[A-Za-z0-9][A-Za-z0-9._ -]*\.(?:AppImage|deb|rpm)(?:\.blockmap)?$`.
- Channel manifests:
  - `win32`: `latest.yml` (`stable`/`prerelease`) or `pilot.yml` (`pilot`).
  - `darwin`: `latest-mac.yml` or `pilot-mac.yml`.
  - `linux`: `{prefix}-linux.yml`, `{prefix}-linux-arm64.yml`, `{prefix}-linux-x64.yml`.

**Channel-scoped host pinning (`isAllowedUpdateRequestUrl`):**
- HTTPS only, empty `username`/`password`, empty `port` (default 443).
- Reject raw encoded separators/NUL (`%2f`, `%5c`, `%00`) and `..` segments in `pathname`.
- **Stable / Pre-Release (`channel === 'stable' || channel === 'prerelease'`):**
  - Hop 1: `github.com` path-pinned to `/Concord-Voice/Desktop/releases/latest/download/<allowed>` or `/Concord-Voice/Desktop/releases/download/<tag>/<allowed>` (`<tag>` matches `^v?[0-9A-Za-z._-]+$` with no `..`). Decoded filename must pass the manifest or platform artifact allow-list.
  - Hop 2: `release-assets.githubusercontent.com` or `objects.githubusercontent.com` (opaque CDN UUID pathnames do not carry `.exe`). No wildcard `*.githubusercontent.com`, no `codeload.github.com`.
- **Pilot (`channel === 'pilot'`):**
  - Hop 1: `api.concordvoice.chat` path-pinned via exported `isPilotAssetUrl` from `pilotUpdateTicket.ts` (excluding `/api/v1/updates/pilot/ticket`). Decoded filename must pass the manifest or platform artifact allow-list.
  - Hop 2: `*.r2.cloudflarestorage.com` via existing `isAllowedR2PresignedUrl`.

**Interceptor installation (`installUpdateDownloadGuard`):**
- Registers `netSession.webRequest.onBeforeRequest({ urls: ['*://*/*'] }, ...)`.
- Uses `onBeforeRequest`, a distinct Chromium event slot from `pilotUpdateTicket.ts`'s `onBeforeSendHeaders`, so both coexist and blocked Pilot URLs never mint a single-use `X-Pilot-Update-Ticket`.
- Cancels disallowed requests (`callback({ cancel: true })`) before bytes are fetched or written to disk, and invokes `onBlocked` with a bounded message (never logging raw untrusted URLs/queries).

### 3. Updater Wiring (`desktop/src/main/updater.ts`) & Manifest Schema

- Call `installUpdateDownloadGuard` inside `ensureUpdaterReady()` before `installPilotTicketInterceptor`; track `downloadGuardInstalled`.
- Fail closed in `downloadUpdate()` if `handlersRegistered && !downloadGuardInstalled`.
- Hook `autoUpdater.isUpdateSupported` (chaining to any existing default check) to run `validateUpdateManifestFiles(info, process.platform)` before `isUserWithinRollout`, `update-available`, or `downloadUpdate()`.
- Keep defense-in-depth `validateUpdateManifestFiles` check inside `autoUpdater.on('update-available')` whenever `info.files` or `info.path` is present.
- Tighten `desktop/schemas/update-manifest.json` `files[].url` with `"maxLength": 255` and `"pattern": "^(?!.*\\.\\.)[A-Za-z0-9][A-Za-z0-9._ -]*\\.(?:exe|zip|AppImage|deb|rpm)$"`.

### 4. Compatibility & Invariants

- No IPC channel or preload changes; `IPC_CONTRACT_VERSION` and `SPA_MIN_CONTRACT` remain unchanged.
- Existing `verifyChain` and Windows cached-installer install-time verification remain intact.
- `ROLLOUT_POLICY_URL`, `fetchRemoteReleaseNotes`, `mintPilotUpdateTicket`, and Linux `.sig` fetches use `net.fetch` (not `autoUpdater.netSession`) and are unaffected.

## Mandatory Acceptance Criteria

| Gate | Requirement |
|---|---|
| Constant PowerShell argv | Byte-identical `argv` across all inputs; `filePath` appears only in `env.CONCORD_UPDATE_PATH` |
| Filename allow-list | Rejects Unicode quotes (U+2018–U+201B), ASCII `'`, `;`, `$(`, backticks, newlines, NUL, `..`, separators, URL schemes before download and before `spawn` |
| Host pinning | Stable/Pre-Release pinned to `github.com/Concord-Voice/Desktop/releases/...` + `release-assets`/`objects.githubusercontent.com`; Pilot pinned to `api.concordvoice.chat/api/v1/updates/pilot/*` + `*.r2.cloudflarestorage.com` |
| Coverage & Quality | `npm run format:check`, `npm run lint`, `npm run typecheck`, `npm run build:main`, targeted tests, and ≥80% new-code coverage |
| Docs (same PR) | `docs/policies/update-trust-model.md`, `docs/threat-model.md`, `.claude/rules/domains/electron.md`, `CHANGELOG.md` |
