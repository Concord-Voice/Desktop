# Update Trust Model

> **Status:** Living document. Last updated 2026-12-31 (Linux `.sig.json` manifest verification, Windows root SPKI/DN/EKU/PE-version pinning, monotonic version floor, and sentinel serialization; #45 staged rollouts & crash-loop protection; #94 Model A SPA channel policy; #17 Pilot channel transport; #95 update channel picker & Model A activation).
> **Audience:** Concord Voice contributors, security reviewers, and users who want to understand what they trust when accepting an auto-update.

## Release authority during extraction

Alpha's desktop release lane remains authoritative during D1. The signing,
publication and release-verification guarantees below describe updates produced
by that lane, not the unsigned test artifacts built in this Desktop repository.
Desktop CI validates packaging without signing credentials, notarization,
release publication or update-feed changes. The client's install-time signature
checks and bundled trust anchors remain unchanged. See the
[extraction record](../extraction/D1.md) for the repository split.

## What users implicitly trust when accepting an auto-update

By accepting an auto-update, a user trusts that:

1. The binary installed originated from Concord Voice LLC's release pipeline
2. The binary was not modified in transit between the release server and the client
3. No attacker in a network-privileged position can substitute a malicious artifact

This document describes which of those properties each platform verifies, and how.

## Per-platform trust model

### macOS

**Shipped in PR #641.**

- **Build-time:** artifacts are signed with an Apple Developer ID certificate and notarized by Apple's notary service. The stapled notarization ticket is embedded in the `.app` bundle.
- **Alpha release CI verification** (`build-desktop.yml` — "Verify signature and notarization" step): every release build runs `codesign --verify --deep --strict`, `spctl --assess --type execute` (Gatekeeper simulation), and `xcrun stapler validate`. Any failure fails the workflow.
- **Install-time:** Gatekeeper re-verifies the signature and notarization before executing the updated app. Unsigned or tampered artifacts are rejected by the OS.

**What the user is trusting:** Apple's Developer ID program + Apple's notary service.

### Windows

**Shipped in #404; runtime hardening added in #644.**

- **Build-time:** artifacts are signed by Microsoft Azure Trusted Signing using OIDC federation (no long-lived keys in CI). Leaf certs are 72-hour short-lived, auto-renewed daily. All signatures are RFC 3161 timestamped, so they remain valid past leaf expiry.
- **Alpha release CI verification** (`build-desktop.yml` — "Verify Windows signature" step, which runs [`desktop/scripts/verify-windows-signature.ps1`](../../desktop/scripts/verify-windows-signature.ps1)): every build verifies Authenticode status, requires leaf CN `Concord Voice LLC`, requires RFC 3161 timestamp, and requires the issuer CN to match `^Microsoft ID Verified CS `. The checks live in a script file because the protected Semgrep scan cannot parse PowerShell inside a `run:` block.
- **Download-time:** `electron-updater` invokes Concord's `verifyUpdateCodeSignature` hook for fresh NSIS downloads. The hook requires valid Windows Authenticode status, an RFC 3161 timestamp, a cryptographically verified X.509 chain terminating at the pinned **Microsoft Identity Verification Root Certificate Authority 2020** SPKI SHA-256 (`dedb13bcde2375995a1c37bd68a7c4a82af5cbb9c4df821b62d5733009028f07`), an issuing intermediate matching `^Microsoft ID Verified CS `, a leaf certificate carrying the Code Signing EKU (`1.3.6.1.5.5.7.3.3`) and full Subject DN (`C=US, ST=Virginia, L=Richmond, O=Concord Voice LLC, CN=Concord Voice LLC`), and PE `ProductVersion` / `FileVersion` matching the expected target version. The packaged `app-update.yml` publisher list is generated from the shared `ALLOWED_WINDOWS_PUBLISHERS` constant (currently `Concord Voice LLC`) and arms upstream verification. See [`verifyWindowsSignature.ts`](../../desktop/src/main/verifyWindowsSignature.ts) and [`allowedWindowsPublishers.ts`](../../desktop/src/shared/allowedWindowsPublishers.ts).
- **PowerShell invocation boundary:** `verifyWindowsSignature.ts` never interpolates a file path into PowerShell script text. It invokes `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe` with `-NoProfile -NonInteractive -Command` and a module-level constant script (`EXTRACT_CHAIN_SCRIPT`) that passes the path strictly as data via the `CONCORD_UPDATE_PATH` environment variable and `Get-AuthenticodeSignature -LiteralPath $env:CONCORD_UPDATE_PATH`. Before spawning, it rejects empty paths, control characters (`\0`, `\r`, `\n`), and basenames outside the Windows installer filename allow-list (`^[A-Za-z0-9][A-Za-z0-9._ -]*\.exe$`, no `..`, max 255 chars, no whitespace before `.exe`). The script exports DER-encoded chain certificates, `chainBuildOk`, `hasTimestamp`, and PE `VersionInfo`, and Node performs all cryptographic chain, SPKI, DN, EKU, and version checks using `node:crypto` `X509Certificate`.
- **Pre-download manifest & request guard:** Before rollout admission or download, `updater.ts` validates manifest `files[].url` (and legacy `path`) entries in `autoUpdater.isUpdateSupported` (and defense-in-depth in `update-available`) against the platform artifact filename allow-list via [`updateDownloadGuard.ts`](../../desktop/src/main/updateDownloadGuard.ts). On `autoUpdater.netSession`, `webRequest.onBeforeRequest` enforces HTTPS-only, no-userinfo, default-port, channel-scoped host pinning: Stable/Pre-Release allow `github.com/Concord-Voice/Desktop/releases/(latest/download|download/<tag>)/<allowed>` and redirect hosts `release-assets.githubusercontent.com` / `objects.githubusercontent.com`; Pilot allows `api.concordvoice.chat/api/v1/updates/pilot/<allowed>` and presigned `*.r2.cloudflarestorage.com`. `onBeforeRequest` runs in a separate slot from `pilotUpdateTicket.ts`'s `onBeforeSendHeaders`, so blocked Pilot URLs never mint a single-use ticket. `desktop/schemas/update-manifest.json` applies the matching relative-filename pattern at build time.
- **Install-time (#2455):** every Windows `safeQuitAndInstall()` attempt independently verifies Authenticode, an RFC 3161 timestamp, the compiled `ALLOWED_WINDOWS_PUBLISHERS` allowlist, the pinned **Microsoft Identity Verification Root Certificate Authority 2020** SPKI SHA-256, the Trusted Signing intermediate prefix, full leaf Subject DN, Code Signing EKU, and PE `ProductVersion`/`FileVersion` matching the expected target version in the installing session, including installers reused from a previous session's cache. The packaged publisher list cannot broaden installation trust. `electron-updater` 6.8.9 can return a cache hit before invoking its download hook, so the hook alone is insufficient. Concord captures the pending artifact, blocks overlapping downloads and installs, and rejects an attempt if its pending generation changes while verification is running. A missing or rejected artifact never reaches `quitAndInstall()` or releases the quit veto.
- **Rejection cleanup:** clears pending install metadata and the prepared-install sentinel, then attempts to purge only the canonical pending directory. Cleanup failure does not permit installation. Logs and differential-update metadata remain available.

**Cache cleanup boundary:** build and runtime share `UPDATER_CACHE_DIR_NAME = 'ConcordVoice'`. The pending target is `<platform cache>/ConcordVoice/pending`: Windows uses `LOCALAPPDATA` (or `~/AppData/Local`), macOS uses `~/Library/Caches`, and other platforms use `XDG_CACHE_HOME` (or `~/.cache`). This is separate from Electron's `userData`. Deferred cleanup recomputes this target rather than trusting a persisted `cacheDirPath`. Cleanup requires an absolute target, refuses symlink or non-directory application/pending roots, and unlinks child symlinks without following them. It preserves root-level `current.blockmap`, logs, and historical installation siblings. Missing directories are reported as an absent/no-op outcome; partial failures are reported as failures. Finalization and deferred cleanup retain the retry marker on failure; rollback and discard do not create one.

**Residual local-file race:** verification and OS execution are not atomic. A local process able to write the installer can replace its bytes after verification but before execution, including during asynchronous NSIS elevation or shell fallback. Likewise, cleanup's stable-path checks do not prevent hostile ancestor replacement during deletion. These controls do not claim protection against those local filesystem races.

**What the user is trusting:** Microsoft Trusted Signing (which performs D-U-N-S-backed corporate verification before issuing to the allowed CN) + the Microsoft root of trust on Windows.

**Why leaf-thumbprint pinning is not used:** Trusted Signing leaves are 72-hour short-lived and auto-renewed daily. Pinning a leaf thumbprint would require shipping a new client build every 3 days. Issuer pinning at the Trusted Signing intermediate provides equivalent protection against the realistic attack (CN collision from a different CA) without requiring a rotation pipeline.

### Linux

**Shipped in #653.** A bundled public key lets the client authenticate the artifact independently of the server that supplies it.

`electron-updater` has no Linux signature hook (`verifyUpdateCodeSignature` is wired only into the Windows `NsisUpdater`), so Linux verification is **out-of-band**, at a choke point Concord owns inside its own `safeQuitAndInstall()`.

- **Release-Ops build-time:** each Linux artifact (`.AppImage` / `.deb` / `.rpm`, both arches) is signed with Ed25519 (`openssl pkeyutl -sign -rawin`) to produce both a legacy 64-byte detached `<artifact>.sig` (for `<= v0.6.2` clients) and a signed manifest envelope `<artifact>.sig.json` (`schemaVersion: 1`, binding `name`, `version`, `type`, `arch`, and `sha512`). The private key is `LINUX_UPDATE_SIGNING_KEY` in Infisical `/release-ops/linux`, reachable only by the trusted exact-main release jobs. Desktop's unsigned packaging lane has no signing key and does not produce these signatures.
- **Release-Ops CI verification:** the signing step self-verifies both `.sig` and `.sig.json` against the committed public key (`keys/linux-update.pub`), and `assemble-desktop-release.sh` hard-fails the release if any of the six Linux `.sig` or `.sig.json` files are missing, malformed, or mismatched.
- **Install-time:** inside `safeQuitAndInstall()` on Linux, the client fetches `<artifact>.sig.json` from the static public recovery feed (`https://github.com/Concord-Voice/Desktop/releases/latest/download`, or the Pilot feed on the Pilot channel). Release-Ops emits both the signed manifest envelope `<artifact>.sig.json` (`schemaVersion: 1`, canonical base64 `payload` binding `name`, `version`, `type`, `arch`, and `sha512`, plus canonical base64 64-byte Ed25519 `signature`) and the legacy detached `<artifact>.sig` (retained for `<= v0.6.2` upgrade compatibility). The client verifies the Ed25519 signature over the exact raw decoded payload bytes *before* parsing the payload JSON, checks `name`, `version`, `type`, `arch`, and the streamed artifact SHA-512 against the bundled public key (`desktop/src/main/linuxUpdatePublicKey.ts`, via `desktop/src/main/verifyLinuxSignature.ts`), and **fails closed with no fallback to raw `.sig`**. The *message* distinguishes the cause: cryptographic verify failures, bound metadata mismatches, and digest mismatches surface the `signature-failure` security banner; availability failures (network/IO error, missing or malformed `.sig.json`) refuse with a retryable non-security "couldn't verify right now" message. electron-updater still cross-checks the `latest-linux.yml` SHA-512 at download (#644).

**What the user is trusting on Linux:** the bundled Ed25519 public key. **This is the SOLE trust anchor** — it holds even with no API-host TLS pinning, because an attacker who controls the public recovery feed controls both the artifact and its `.sig` but cannot forge a signature without the private key. TLS-layer API pinning (#658) was defense-in-depth for the API host and was never load-bearing for this guarantee; it has since been removed (see below).

**What this defends:** a forged or tampered Linux update artifact served from a compromised feed (`/opt/concord/releases/`), a compromised GitHub Release, the public mirror, or an on-path attacker.

**What this does NOT defend (by design):**

- **Update freeze** — a feed-controlling attacker answering "you're up to date" (`update-not-available`) can pin a victim indefinitely to a specific signed-but-known-vulnerable build. Under **Model A** (#94, #95, where Stable is default and Pre-Release is opt-in), an attacker controlling the feed can still freeze an already-enrolled client at an older signed release. Artifact signing provides zero mitigation. #654 adds public distribution provenance and Alpha/public byte binding, but freeze defense still needs a separate manifest-freshness control.
- **The verify→install TOCTOU residual (accepted).** Linux verifies the captured artifact before handing off to `quitAndInstall()`, which independently reads the cached path. A local writer to the platform updater cache can replace the file between verification and execution. Windows has the same class of residual despite its install-time verification; neither path makes verification and OS execution atomic.

**Key rotation** requires shipping a new client build because the trust anchor is bundled, not fetched.

### API-host TLS trust (#658 removed)

`api.concordvoice.chat` is **not** certificate-pinned. HTTPS to the API uses Chromium's default validation — publicly-trusted CA chain plus Certificate Transparency — the same anchor the browser SPA and the update feed rely on.

The pin was removed after five fleet-wide outages between 2026-04 and 2026-08. It matched the leaf SPKI against values baked into the binary, on the premise that Concord uploaded its own origin keypair to Cloudflare via the Custom SSL Certificates API. That endpoint is Business/Enterprise-only and this account is on Pro, so the upload never ran: Cloudflare served a *managed* edge certificate it rotated on its own schedule with a new keypair, and every rotation locked the entire installed base out with `net::ERR_FAILED` until a new binary shipped. No server-side remedy exists, because the rejection happens client-side before the request leaves the machine.

**This does not weaken the update trust anchors.** They never depended on it — see the Linux note above: the bundled Ed25519 key "holds even with no API-host TLS pinning". The Windows anchor is artifact-level Authenticode verification (#2020). Both are unchanged.

**Rogue-cert MITM** has no additional API-host-specific mitigation beyond Chromium's standard certificate validation. Out-of-band Certificate Transparency monitoring could alert an operator to unexpected issuance without blocking clients, but it is **not yet implemented**. Reintroducing pinning would require end-to-end control of the served keypair and a tested rotation and recovery process; the current managed edge certificates do not provide that control.

## API-host trust boundary

The packaged binary update feed is `https://github.com/Concord-Voice/Desktop/releases/latest/download`. Clients up to v0.2.48 read the legacy feed `https://github.com/Concord-Voice/Concord-Voice/releases/latest/download`, so the first release on the new feed is also posted there once as a bridge; after that the legacy feed stays frozen. The API-hosted release directory remains an operational surface, but it is not the only packaged-client recovery path. API-host transport protections are:

- **HTTPS only:** transport encryption + standard Web PKI cert validation on the server host.
- **No API certificate pinning:** API-host and self-hosted connections use standard CA trust; the removed #658 control is described above.

### Staged-rollout control & local crash-loop protection (#45)

High-risk releases use a two-layer staged-rollout control:

1. **Immutable manifest baseline (`latest*.yml`):** Optional integer `stagingPercentage` (`0..100`) emitted by Release-Ops at publish time. Legacy clients and offline-policy fallbacks honor this baseline percentage (while `rollout-policy.json` can raise it or lower it to `0%` on halt).
2. **Mutable rollout policy (`ROLLOUT_POLICY_URL`):** `https://raw.githubusercontent.com/Concord-Voice/Desktop/rollout-policy/rollout-policy.json`, updated exclusively by `Release-Ops`'s operator-only `desktop-rollout.yml` workflow using the Publisher App token on the protected `rollout-policy` branch. It carries only `{ schemaVersion, version, stagingPercentage, halted, updatedAt }` — zero URLs, hashes, or downgrade flags.
   - **Cohort isolation:** Cohort bucketing hashes a local 32-byte random salt (`userData/rollout-cohort.json`, mode `0600`) with the candidate version (`SHA-256(salt + ":" + version)`). This salt is strictly separate from `machineId.ts` (`X-Machine-Id`), never transmitted, and never logged.
   - **No-downgrade & halt semantics:** `autoUpdater.allowDowngrade` is pinned `false`, and `updateSafety.ts` persists `highestInstalledVersion` atomically in `userData/update-stability.json` (mode `0600`) so update checks, announcements, downloads, and installs reject any version at or below `max(currentVersion, highestInstalledVersion)` using zero-dependency SemVer 2.0 comparison (`src/shared/updateVersion.ts`). A `halted: true` or `stagingPercentage: 0` verdict blocks admission for all check reasons (including `attestation_required` retries) and discards any matching downloaded-but-uninstalled pending update.
   - **Sentinel serialization & single-instance lock:** `main.ts` acquires `app.requestSingleInstanceLock()` before `app.whenReady()` and guards `whenReady()` against a losing instance. `updateSafety.ts` writes `update-sentinel.json` atomically (`0600`) with the preparing process `pid` under an exclusive `update-sentinel.lock` (`O_CREAT | O_EXCL`), and `checkUpdateSentinel()` returns `{ type: 'in-progress' }` (without purging `pending/`) while the lock is held, the preparing `pid` is alive, or within a 20-second post-exit installer handoff grace window.
   - **Fail-closed on malformed 200:** A `404` or transient network failure falls back to the immutable manifest's `stagingPercentage`; an HTTP `200` with oversized (>4 KiB) or schema-invalid JSON fails closed (`admit: false`).
   - **Post-update 60s stability window & SPA crash-loop guard:** `updateSafety.ts` defers `finalizeUpdate()` (and Linux `.backup` deletion) for 60 seconds after launch. Two early crashes (`uncaughtException`, non-clean `render-process-gone`, or unclean native exit) trip the local blocklist (`userData/update-stability.json`, capped at 10 versions), preserve the backup and logs, and surface `update:rollback`. Separately, two non-clean `render-process-gone` crashes on the live hosted remote SPA within 60 seconds latch a 30-minute bundled-renderer fallback (`userData/spa-crash-guard.json`) bypassing `spa-cache://`. Neither guard collects or transmits automatic telemetry.

HTTPS protects transport under Web PKI trust. It does not prevent an attacker with a trusted rogue certificate from intercepting traffic, or prevent a compromised origin from serving hostile responses or altered artifacts. Artifact signing supplies the independent update-authenticity check.

Those gaps are why the per-platform artifact trust anchors above are load-bearing. The public recovery feed is transport-diverse from the API host, but artifact signing remains the update-authenticity boundary.

## SPA UI Update Trust Boundary

The SPA update axis is separate from binary auto-update. Under the **Model A** hosted deployment policy (#94, #95), the **Stable** channel uses the baked-in signed `app://concord` renderer with `SPA_URL=` empty (`SPA_IPC_CONTRACT=0`, `SPA_VERSION=`), while the **Pre-Release** channel serves a nightly remote SPA built from `Concord-Voice/Desktop` `main` HEAD on `https://spa.concordvoice.chat/index.html` (`SPA_PRERELEASE_URL`, `SPA_PRERELEASE_IPC_CONTRACT`, `SPA_PRERELEASE_VERSION`) with v2-only signed manifests (`sign-spa-manifest.mjs --channel prerelease`); `app.concordvoice.chat` is reserved for a future cross-browser web client. Client-side channel selection is controlled via Settings → About & Updates (`update:getChannel` / `update:setChannel`) and latched once at startup (`launchChannel`) for SPA discovery and cache registration. A SPA soft reload is a top-frame navigation selected by the Electron main process after `resolveSpaSource()` validates the server-advertised HTTPS URL and IPC contract. Only the hosted service may advertise one: when the persisted API base is not exactly the origin of `PRODUCTION_API_BASE`, every other server, self-hosted included, gets the bundled renderer and is never asked for client config. The config itself is fetched from `PRODUCTION_API_BASE`, and the advertised URL must be on `https://spa.concordvoice.chat`. The renderer can request a check or reload, but it never supplies the target URL.

Current Phase 1 behavior:

- remote SPA config and entry-byte fetches use targeted no-cache `net.fetch` options;
- remote SPA navigations use `BrowserWindow.loadURL()` with no-cache headers;
- session-only users keep their in-memory refresh token across renderer reloads, without writing it to disk;
- session-only users likewise keep their E2EE key material in main-process memory only (never disk), wiped on logout/`clearTokens`, so a soft reload restores decryptable content; post-login state (servers/profile/preferences) is re-hydrated on every successful restore, not only when E2EE keys are present;
- auto-apply is deferred during active voice, screen share, and DM call states.

Main can serve the signed last-known-good SPA cache at `spa-cache://concord`
when a remote navigation fails or discovery reports a transient fetch failure.
Before returning a cache URL, `resolveChannelCachedSpa('prerelease')` re-verifies the v2 manifest
signature against public keys shipped in the binary, its `channel: "prerelease"` binding, schema, freshness, and
IPC compatibility, and every listed file's size and hash. An absent or invalid
cache, or a failed cache navigation, falls back to the bundled `app://concord`
renderer. Expected bundled decisions and IPC mismatches do not consult the cache.

Population refuses a correctly signed manifest whose `generatedAt` is older
than the verified live cache's, so whoever controls the SPA origin cannot replay
an older signed build within the freshness window. An expired or invalid live
cache does not block replacement. Promotion renames `live/` aside, renames
`staging/` into place, then deletes the old tree; a crash between the renames
leaves no live cache, which fails closed, and the next population restores the
previous tree before its rollback check. Freshness checks trust the local wall
clock; a user who turns the clock back can keep an expired cache servable, which
is outside this threat model.

### Channel discovery and activation (#95)

At startup, `initLaunchUpdateChannel()` reads `<userData>/update-prefs.json` once (migrating missing, corrupt, or legacy `{ allowPrerelease }` files to `stable`) and latches `launchChannel` for the lifetime of the process. The main resolver (`resolveSpaSource`), protocol registration (`serveSpaCache`), and renderer `ClientConfigService` all read that immutable `launchChannel` rather than mutable preferences, so startup, retry, update-check, soft-reload, and self-heal resolution use the same channel throughout a launch.

Under Model A, `stable` and `pilot` short-circuit to the bundled `app://concord` renderer without fetching remote SPA config or consulting `spa-cache://`. Only `prerelease` queries `/api/v1/client/config?channel=prerelease&ipc=<contract>`. Missing SPA fields mean bundled rendering, and an unavailable Pre-Release stream does not trigger a Stable discovery retry. Switching between `prerelease` and `stable`/`pilot` in Settings persists the new preference immediately and prompts for a relaunch so the renderer origin and cache binding switch cleanly on the next launch.

The Pilot policy path returns bundled in main before reading the persisted API base or fetching discovery configuration, and `POST /api/v1/updates/pilot/ticket` enforces SaaS Premium eligibility server-side. If a Pilot user loses eligibility (`HTTP 403 PILOT_ACCESS_DENIED`), main reverts the persisted channel to `stable` and resumes `latest` checks with `allowDowngrade = false` (no downgrade).

### Signed channel cache (Model A activation)

Because Model A serves remote SPAs exclusively on `prerelease`, `spa-cache://concord` is single-channel (`prerelease`-only). `connectionSession.ts` binds the `spa-cache://concord` handler to `launchChannel` at session configuration time: when `launchChannel === 'prerelease'`, requests dispatch to `handleChannelCacheProtocolRequest(request, 'prerelease')` (serving only a v2 manifest whose signed `channel` is `'prerelease'`); when `launchChannel !== 'prerelease'`, `spa-cache://concord` returns `404` unconditionally.

Per-channel hosts (for example `spa-cache://concord-<channel>`) and matching backend `ALLOWED_ORIGINS` / `WEBAUTHN_RP_ORIGINS` updates are required only if a second remote-SPA channel is ever re-enabled.

## CI integrity gates

### Desktop unsigned packaging

This repository's [packaging workflow](../../.github/workflows/build-desktop.yml)
builds test artifacts for Windows, macOS and Linux on both architectures. It
checks archive integrity, the preload bundle, Electron fuses, and the applicable
platform package layout before uploading CI artifacts. It does not sign,
notarize, create releases, or publish update manifests. These artifacts are not
substitutes for the signed updates described above.

### Alpha release integrity

Alpha's release pipeline retains the following order during extraction:

1. Build the artifact (`electron-forge make`)
2. Sign it (per-platform)
3. **Re-verify the signature** (per-platform, see workflow line references above)
4. **Verify update manifest SHA-512** (added by #644): `desktop/scripts/verify-update-manifest.mjs` reads `latest*.yml` and cross-checks every listed artifact hash against the actual file bytes on disk
5. Upload artifact and publish release
6. Mirror the signed release to the public repo via `.github/workflows/publish-public-mirror.yml`; `scripts/public-mirror/mirror-release.sh` fails closed unless the source and public release contain exactly the expected `latest.yml`, `latest-mac.yml`, `latest-linux.yml`, platform installers, blockmaps, and Linux `.sig` files needed by the public recovery feed, then checks every public release asset digest against the Alpha source asset, passes the Alpha-generated digest manifest to the public `public-release-attestation.yml` workflow, verifies every public release asset attestation, and only then promotes `/releases/latest` before the mirror is considered successful

Step 4 catches the concrete threat of a tampered manifest between sign and publish. Step 3 catches broken signing and corrupted artifacts. Step 6 adds public distribution provenance for the bytes hosted in `Concord-Voice/Concord-Voice`; it does not prove original Alpha build-runner provenance.

## Known gaps

- **Public release attestations are distribution provenance, not Alpha build provenance.** Public desktop release assets mirrored to `Concord-Voice/Concord-Voice` are attested by the public repo workflow after #654 and can be verified with `gh attestation verify --repo Concord-Voice/Concord-Voice --signer-workflow github.com/Concord-Voice/Concord-Voice/.github/workflows/public-release-attestation.yml`. Alpha-private Gate B remains disabled until Alpha is public or on GitHub Enterprise Cloud, so original private build-runner provenance remains a known gap.
- **No certificate transparency monitoring.** We do not monitor public CT logs for the issuance of certs matching our leaf CN from CAs outside the pinned Microsoft chain. Future work.
- **No binary transparency / Rekor publication.** Our release hashes are not published to a public transparency log. Future work.
- **Linux update freeze + verify→install TOCTOU.** Linux update *artifact* signing shipped in #653 (see the Linux section above) — but a feed-controlling attacker can still pin a victim to a known-vulnerable *signed* build via update-freeze, and a local updater-cache writer can replace an artifact between verification and execution on Linux or Windows. Both are accepted residuals; freeze defense still needs a separate manifest-freshness/attestation control.
- **Unsigned `rollout-policy.json` & CDN propagation lag (#45).** `rollout-policy.json` relies on HTTPS Web PKI, a GitHub branch ruleset restricting writes to the Publisher App, operator-only `Release-Ops` dispatch, and Infisical `workflow_ref` pinning rather than an embedded signature. Compromising `rollout-policy` can freeze updates (same class as feed-controlled update freeze) or accelerate a signed canary to 100%, but cannot execute untrusted code, redirect feeds, or downgrade binaries. Fastly CDN (`raw.githubusercontent.com`) caches for up to ~5 minutes (`max-age=300`), so emergency halts propagate within ~5 minutes.
- **Pre-feature stragglers & no unattended binary auto-downgrade (#45).** Clients older than the `rollout-policy.json` support release honor only immutable `latest*.yml`. Already-updated clients never auto-downgrade on crash-loop (`allowDowngrade = false`); they block the bad version locally, preserve Linux `.backup` + logs, and wait for a higher semver roll-forward. The logs stay within their usual limits: the 10 newest daily files, each for up to 45 days.
- **Private Pilot channel (`pilot-release.yml`, `pilotUpdateTicket.ts`).** Pilot builds (`vX.Y.0-pilot.N`) are built from allowlisted `pilot/*` or `release/*` branches without creating public GitHub Releases, signed with the same platform trust anchors (Apple Developer ID, Microsoft Trusted Signing, detached Ed25519 for Linux), and served exclusively from a private object store behind `https://api.concordvoice.chat/api/v1/updates/pilot/*`. The desktop client mints single-use 60s `X-Pilot-Update-Ticket` headers via `POST /api/v1/updates/pilot/ticket`, strips the ticket header on cross-origin `302` redirects to presigned `https://*.r2.cloudflarestorage.com` URLs, disables differential blockmap downloads (`disableDifferentialDownload = true`), re-asserts `allowDowngrade = false` after setting `channel = 'pilot'`, and verifies Linux `.sig` files via an explicit two-hop `redirect: 'manual'` → `redirect: 'error'` fetch with zero auth/ticket headers on the second hop.
- **Chain validity is asserted at the leaf, not walked end-to-end by our hook.** `verifyWindowsSignature.ts` requires `Get-AuthenticodeSignature` to return `Status = Valid` on the downloaded installer — that status already covers signature integrity, root-of-trust chaining, expiry (including timestamp validity), and revocation via the Windows certificate store. On top of that, our hook inspects chain _structure_ to enforce the leaf CN allow-list and issuer-prefix pin. We do not separately walk or re-validate each intermediate; we trust the OS-level chain build that produced the `Valid` status. If that upstream check is ever bypassed, our structural checks alone would not detect a revoked or untrusted intermediate.

## Related documents

- [Desktop extraction record](../extraction/D1.md) — CI scope and release ownership
- [Update endpoint](../../desktop/src/shared/updateEndpoint.ts) — the unchanged packaged-client feed
- [Windows signature verifier](../../desktop/src/main/verifyWindowsSignature.ts)
- [Linux signature verifier](../../desktop/src/main/verifyLinuxSignature.ts)
