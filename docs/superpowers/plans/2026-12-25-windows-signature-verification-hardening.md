# Windows Update Signature Verification and Download Guard Hardening — Implementation Plan

**Spec:** [2026-12-25-windows-signature-verification-hardening-design.md](../specs/2026-12-25-windows-signature-verification-hardening-design.md)
**Branch:** `fix/windows-signature-verification-hardening`

## Tasks

### Task 1 — Shared Update Endpoint Constants & Pilot Matcher Export
- **Files:** `desktop/src/shared/updateEndpoint.ts`, `desktop/src/main/pilotUpdateTicket.ts`
- **Scope:** Export `ALLOWED_GITHUB_RELEASE_CDN_HOSTS`, `GITHUB_RELEASE_DOWNLOAD_HOST`, `GITHUB_RELEASE_LATEST_PREFIX`, `GITHUB_RELEASE_TAG_PREFIX`; export `isPilotAssetUrl` from `pilotUpdateTicket.ts`.

### Task 2 — Pure-Node `updateDownloadGuard.ts`
- **Files:** `desktop/src/main/updateDownloadGuard.ts` (new)
- **Scope:** `UpdaterNetSession`, `isAllowedWindowsInstallerFilename`, `isAllowedPlatformArtifactFilename`, `isAllowedChannelManifestFilename`, `validateUpdateManifestFiles`, `isAllowedUpdateRequestUrl`, and `installUpdateDownloadGuard`. Zero `electron` imports.

### Task 3 — Constant PowerShell Script in `verifyWindowsSignature.ts`
- **Files:** `desktop/src/main/verifyWindowsSignature.ts`
- **Scope:** Export `CONCORD_UPDATE_PATH_ENV` and `EXTRACT_CHAIN_SCRIPT` using `-LiteralPath $env:CONCORD_UPDATE_PATH`, remove `replaceAll("'", "''")`, add `-NonInteractive`, reject control/NUL chars and disallowed basenames before `spawn`, pass `filePath` strictly in `env.CONCORD_UPDATE_PATH`.

### Task 4 — Wire `updater.ts` & Tighten `update-manifest.json`
- **Files:** `desktop/src/main/updater.ts`, `desktop/schemas/update-manifest.json`
- **Scope:** Install `onBeforeRequest` download guard before `installPilotTicketInterceptor`, fail closed in `downloadUpdate()` when guard unavailable, validate manifest entries in `isUpdateSupported` (chaining prior hook) and `update-available`, tighten `files[].url` schema pattern.

### Task 5 — Unit & Regression Tests
- **Files:**
  - `desktop/tests/unit/main/verifyWindowsSignature.test.ts`
  - `desktop/tests/unit/main/updateDownloadGuard.test.ts` (new)
  - `desktop/tests/unit/main/updater.test.ts`
  - `desktop/scripts/verify-update-manifest.test.ts`
- **Scope:** Constant-argv + env-only path tests, guarded real-`pwsh` inverted regression test (hostile curly-quote parent dir + hostile filename), allow-list table tests, channel host-pinning tests, `onBeforeRequest`/`onBeforeSendHeaders` coexistence, `isUpdateSupported` rejection, schema rejection.

### Task 6 — Documentation Updates (Same PR)
- **Files:** `docs/policies/update-trust-model.md`, `docs/threat-model.md`, `.claude/rules/domains/electron.md`, `CHANGELOG.md`
- **Scope:** Document constant-script env-var PowerShell verification, pre-download filename allow-listing, and channel-scoped `onBeforeRequest` host pinning.
