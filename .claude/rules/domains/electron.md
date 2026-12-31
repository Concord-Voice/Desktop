---
description: Electron main process, preload, and desktop packaging rules
paths:
  - "desktop/src/main/**/*.ts"
  - "desktop/src/preload/**/*.ts"
  # The § app.asar payload boundary below governs these; without them the rule
  # would not attach when the files it constrains are edited.
  - "desktop/forge.config.ts"
  - "desktop/build/makerDmg.ts"
  - "desktop/scripts/verify-asar-payload.sh"
  - "desktop/scripts/verify-dmg-artifact.sh"
  - "desktop/scripts/verify-packaged-app.mts"
  - "desktop/scripts/verify-packaged-app.lib.mts"
  - "desktop/scripts/verify-packaged-app.test.ts"
  - "desktop/tests/unit/main/packagingIdentity.test.ts"
  - ".github/workflows/build-desktop.yml"
---

> Some files this rule cites live in the Self-Hosted repo or are not in this repository. Check a path with `ls` before opening it, and treat a missing one as background.

# Electron Rules

## Security (Non-Negotiable)
- NEVER disable `contextIsolation` or `sandbox` — in any build, dev included. Do not gate `sandbox` on `app.isPackaged`: it controls the preload's Node access and the renderer's OS sandbox, not CORS or `file://` loads (that is `webSecurity`). The preload bundle requires only `electron` (`desktop/tests/integration/preload-sandbox-contract.test.ts`)
- NEVER enable `nodeIntegration`
- NEVER use `@electron/remote` — it is a security anti-pattern
- Validate all IPC senders via `event.senderFrame.url` in main process handlers
- Expose minimal API surface via `contextBridge` — only what the renderer strictly needs
- **Main-process auth requests:** `src/main/tokenManager.ts`, `src/main/ipc/sso.ts`, and `src/main/attestationService.ts` MUST route outbound HTTP through `authFetch` (`src/main/authFetch.ts`), never bare `net.fetch` (enforced by ESLint `no-restricted-syntax`). `authFetch` pins the target origin to `apiBase`, forces `redirect: 'error'`, applies a wall-clock timeout composed with any caller `AbortSignal`, and fails closed if `response.redirected`, `status` is 3xx, or a non-empty `response.url` has a different origin. Credential-included SSO calls pass `sessionFetchFor(sender.service)` so cookies remain isolated per service partition; auth calls using `guardedRequest` (`revokeExplicitSession`) pass `maxRedirects: 0`.
- **Proactive refresh timer & guardedRequest settling:** `tokenManager.ts` clamps proactive refresh delays to `[remaining MIN_PROACTIVE_INTERVAL_MS cooldown, MAX_PROACTIVE_DELAY_MS (24 h)]` (never overflowing the 32-bit `setTimeout` limit) and rejects non-finite/non-positive JWT `exp` claims. `guardedRequest.ts` rejects and destroys sockets on HTTP `101`, `upgrade`, `information` (101), premature `close`, `aborted`, and deadline abort, destroying the per-hop `Agent` in `finally`; `main.ts` wraps `probeSelfHostedServer` network calls in `runBoundedServerProbe` (25 s hard timeout) so `probeInFlight` always releases.
- **Session permissions, HID, egress, loopback & packaged CSP:**
  - `connectionSession.ts` uses an explicit allowlist (`notifications`, `fullscreen`, `speaker-selection` on bound primary main frames; `media`/`display-capture` via `captureLeaseArbiter`; `clipboard-*` via `clipboardAllowed`; off-document `wc === null` allows `notifications` only) and validates non-empty `requestingOrigin` in `setPermissionCheckHandler`.
  - HID device permissions and `select-hid-device` are allowed only during an active WebAuthn ceremony on the matching `Session` and origin for FIDO2 (`usagePage === 0xF1D0`) devices; all other HID access is denied.
  - `guardedRequest.ts` and `resolveForDisplay` require `protocol === 'http:'` to resolve exclusively to loopback addresses (`127.0.0.0/8`, `::1`). Provisional post-consent self-hosted probes pass `pinnedAddresses` from the displayed resolution; durable post-restart checks remain tier-scoped.
  - `ssoLoopback.ts` requires an `expectedState` callback on every listener (verified via constant-time comparison), enforces `maxHeaderSize: 8192`, `maxConnections: 8`, request/header/keep-alive timeouts, URL length cap (`4096`), per-flow request cap (`32`), exact raw-byte POST cap (`64 KiB`), and `closeAllConnections()` on cleanup.
  - `billingWindow.ts` requires recent user input (`before-input-event`), strict credential-free `https:` URL parsing, and sliding-window/session rate limits on external opens.
  - `spaLoader.ts` enforces body byte caps (`64 KiB` config JSON, `256 KiB` entry HTML) before parsing/hashing.
  - `main.ts` fences retained deep-link codes on `{ credentialOwner, accountKey, binding }`, verifies `isPermittedFrameUrlForKind` before pushing `auth:token-refreshed`, displays the canonical server URL in `buildApprovalDialogCopy`, and validates `typeof enabled === 'boolean'` in `app:setHardwareAcceleration` / `app:setDeveloperMode`.
  - `desktop/scripts/verify-asar-payload.sh` extracts `dist/renderer/index.html` from `app.asar` and fails if its `Content-Security-Policy` meta tag is missing or retains any `localhost`/`127.0.0.1`/`[::1]` origin.
- **Updater logging, error copy, macOS integrity & cleanup containment:**
  - `updateLogger.ts` escapes `\r`/`\n`/`\t`, strips ANSI and control characters, caps each line at `4096` UTF-8 bytes, and caps daily log files at `4 MiB` (emitting one truncation notice). It keeps the 10 newest daily files, none past 45 days.
  - `updater.ts` sanitizes displayed version strings, throttles `download-progress` file logs (≥ 10% step or ≥ 1 s), maps renderer `update:error` payloads and thrown `runUpdateCheck` errors to fixed first-party copy (raw sanitized diagnostics stay in local logs), and verifies `sha512` (timing-safe) of the downloaded macOS archive before `quitAndInstall`.
  - `updateSafety.ts` deletes `backupPath` only on Linux when it is a non-symlink regular file whose realpath equals `${realpath(APPIMAGE)}.backup`; `runDeferredCleanup` ignores `manifest.logDir` and always prunes `logger.getLogDir()`, refusing symlinked directories or entries.
- **Server identity and account memory (contract v51, ADR-0051 in Self-Hosted):**
  - `credential-realms.json` and `account-memory.json` sit at the root of `userData` and go through `strictJsonFile.ts`. Only a missing file means "nothing known". An unreadable or damaged file must never answer "new server" or "not a split account": the app would then trust a copied identity or send a legacy proof.
  - `credential:*` handlers take the address from the sender's service. The renderer's `apiBase` is required and only cross-checked.
  - The realm questions and the reset question use the shared modal slot, and their safe button is the default and the cancel button. "Forget connection" keeps the realm entry and drops the remembered accounts.
- **Connections Manager catalog & teardown (`Desktop#88`):**
  - All six catalog channels (`connection:list`, `connection:open`, `connection:checkReachability`, `connection:setLabel`, `connection:clearSignIn`, `connection:forget`) MUST remain classified `'app-global-mutate'` (foreground primary only) to prevent cross-service existence or activity oracles and background LAN/VPN egress.
  - Per-profile local labels live in `profiles/<dirKey>/profile-meta.json` (`mode 0o600`, sanitized, never sent as telemetry). Keep `connections.json` v1 and `self-hosted-approvals.json` v2 unchanged for ADR-0051 downgrade safety.
  - `catalog.checkReachability` wraps `probeSelfHostedServer` in `runBoundedServerProbe` (25 s hard timeout) so a hung socket cannot stall `probeQueueTail`, and `checkApprovedServiceReachability` refuses unapproved/unknown `serviceId` with zero DNS/network I/O.
  - `catalog.removeProfileDir` refuses empty `dirKeyForApiBase(origin)` before calling `fs.rmSync`, so it cannot touch `userData`. `removeApprovalRecords` uses an unpredictable temp filename (`randomBytes(6)`) with `{ mode: 0o600, flag: 'wx' }` and re-reads to verify removal.

## Package and capture hardening

- Packaged builds use Electron Forge's `FusesPlugin` with `FuseVersion.V1` and
  exactly these five fuse values: `RunAsNode: false`,
  `EnableNodeCliInspectArguments: false`,
  `EnableEmbeddedAsarIntegrityValidation: true`, `OnlyLoadAppFromAsar: true`,
  and `EnableCookieEncryption: true`. Keep the two ASAR fuses paired. The
  Forge build dependencies `@electron-forge/plugin-fuses` and `@electron/fuses`
  are direct, exact-pinned development dependencies; do not mutate fuses after
  packaging or add additional fuses.
- Forge 8 packages with `@electron/packager` 20, which has two effects on the
  signed macOS output (the fuse bits and the fail-closed identity search are
  unaffected). It writes an asar integrity digest
  into `Electron Framework` before signing (Electron 41+ enforces it at launch,
  and fails open while the slot is empty), so nothing may rewrite `app.asar`
  or `ElectronAsarIntegrity` after packaging. And `osxSign: {}` takes
  `@electron/osx-sign` 2.x default entitlements, which add
  `personal-information.photos-library` to the main app and `cs.allow-jit` to
  the plugin helper. The helper already holds
  `cs.allow-unsigned-executable-memory`, which covers JIT. The Photos
  entitlement stays inert while `extendInfo` declares no
  `NSPhotoLibraryUsageDescription`. Do not add that key without deciding the
  entitlement on purpose.
- **CI reads the fuses and the asar integrity digest back from the PRODUCED
  app.** Both layers that set them fail open, so `forge.config.ts` and
  `packagingIdentity.test.ts` prove only what we asked for. After packaging,
  all six `release-build` legs of `build-desktop.yml` and `release.yml` run
  `desktop/scripts/verify-packaged-app.mts` (change the two workflow
  copies together; the checks live in `verify-packaged-app.lib.mts`, which has
  its own unit test, and both files are in `classify-release.sh`'s shell list):
  - `fuses` reads the wire from the packaged binary with `@electron/fuses`' own
    reader and asserts exactly the fuses `FusesPlugin` configures, **derived at
    run time from the plugin's `fusesConfig`** rather than from a second list,
    so a fuse added or flipped in `forge.config.ts` changes the expectation
    with it. It also scans the file for every fuse wire and requires them all to
    be identical, because `@electron/fuses` returns only the first. Fuses the
    config leaves unset are printed in the log but not
    asserted; they keep Electron's default, and the step log prints each one's
    actual state (`EnableNodeOptionsEnvironmentVariable` and
    `GrantFileProtocolExtraPrivileges` read ENABLE today), so changing one is a
    deliberate edit to the config and to this section.
  - `asar-digest` (macOS legs only) recomputes the SHA-256 over the sorted
    `ElectronAsarIntegrity` entries of the app's `Info.plist`, which is the
    packager's own algorithm, and requires **every** digest slot after the
    sentinel in `Electron Framework` to hold it. It fails closed on a missing
    sentinel, an unused slot (`used=0`, which Electron treats as nothing to
    enforce), a mismatch, or a plist with no entry. `@electron/packager` 20 and
    later write the digest; 18.x never does. The packager only warns when it
    cannot write it (no sentinel, unreadable plist, non-darwin host), which is why
    the artifact is checked.
  - Exit `1` means the artifact is wrong, including a binary whose fuse wire
    cannot be read; exit `2` means the check could not run (no or several
    packaged apps, a universal build or a fat Mach-O binary, an unusable config,
    `plutil` missing or not runnable, called off macOS). Both fail the job, and a
    check that cannot run never passes.
  - **Keep the entry file guard-less.** `verify-packaged-app.mts` is only
    `await main(...)`. The generator scripts gate their CLI on
    `import.meta.url === process.argv[1]`; on a verifier that comparison is a
    fail-open, because a path mismatch (a symlinked directory, drive-letter case,
    a tsx change to `argv`) skips `main()` and the step exits 0 having checked
    nothing. The unit test runs the entry for real, directly and through a symlink.
  - Scope: it reads the packaged app directory (`out/<name>-<platform>-<arch>`)
    that the installers and archives are built from, not the finished DMG, ZIP,
    NSIS, deb, rpm or AppImage. A universal macOS build is refused by directory
    name, and a fat (universal) Mach-O binary is refused whatever its directory
    is called (exit `2`, in `scanMarker`, so both scans): they find markers, not
    slices, so a slice with no fuse wire or no digest sentinel would pass unseen
    while Apple Silicon runs it. No leg builds one; supporting
    one means parsing the fat header and requiring a wire and a digest slot in
    every slice. Not read back: the integrity resource `@electron/packager`
    also embeds in the Windows executable, and Linux has no asar integrity
    support to check. The `asar-digest` mode covers the macOS framework digest
    only.
  - **The wiring tests skip only in the public mirror.** The mirror publishes
    `client/` but not the two workflows `verify-packaged-app.test.ts` parses, so
    that block skips where the overlay's `public-ci-frontend.yml` sits beside
    `.github/workflows/`. Anywhere else a missing workflow must fail; a test
    pins that the skip never applies where `build-desktop.yml` exists.
- The effective screen-capture protection preference is an exact boolean owned
  by the main process and defaults to `false`. Renderer settings are only a
  draft mirror: do not persist the value in renderer storage or create a second
  authority. Main reads its value before constructing the main window and
  calls `setContentProtection` before loading renderer content. A call pop-out
  gets it inside `createWindow`, before it is shown
  (`applyContentProtectionAtCreation`). Successful Apply persists first, then
  updates every live non-destroyed main and pop-out window; future windows use
  the same main-owned value.
- Expose only narrow `get` and `set` preload methods. Both handlers require a
  trusted sender; the setter accepts only `typeof enabled === 'boolean'`.
  Invalid or untrusted requests have no side effects. Persistence or native
  window failures return failure and must leave the renderer draft pending.
  The setting is opt-in and never live-previews before Apply.
- `setContentProtection` is best-effort on macOS and Windows, not an absolute
  anti-screenshot or anti-recording guarantee. Current macOS ScreenCaptureKit
  clients can still capture protected windows, and Windows behavior depends on
  the Windows version and capture path. Do not expose this control on Linux or
  in older shells whose preload bridge lacks `getContentProtection`, and do not
  document stronger guarantees.

## app.asar payload boundary

Five entries are REQUIRED at the top level of the packaged `app.asar`: `dist/`
(built main, preload and renderer — everything resolves relative to `__dirname`
inside it), the dev-pruned `node_modules/`, `package.json`, `build/`
carrying **exactly two icons**, and `native/` carrying **exactly one file** —
the concord-audiocap loader (`native/concord-audiocap/index.js`). The addon's
own `.node` binary deliberately does NOT ship here; it reaches `<Resources>/`
via `extraResource`, because `dlopen`/`LoadLibrary` need a real path on disk and
everything inside the archive is virtual (ADR-0043).

Three more are PERMITTED but not required, and only ever appear in CI:
`app-update.yml`, `buildtag.json` and `googleClientSecret.json` are generated
into the packager's dir root by `build-desktop.yml` immediately before Forge
runs, so a release archive legitimately has eight top-level entries where a
local `npm run package` has five. They also reach `<Resources>/` via
`extraResource`, which does not go through the ignore array, so the archive
copies are redundant rather than load-bearing — listed in the verifier's
`OPTIONAL_TOP` so their presence is a reviewed decision rather than unnoticed
residue. Nothing else may appear: everything else in `desktop` is
source, test, build-time or report-output material and is excluded by
`packagerConfig.ignore`. Without that boundary the archive carries the whole
working tree, including `src/`, the test suite, and the `.env` that
`build-desktop.yml` writes one step before packaging.

Four properties are load-bearing, and each is easy to get wrong — treat them as
the checklist before editing the ignore array.

- **`@electron/packager`'s `DEFAULT_IGNORES` does not cover an app's own source
  tree.** It covers lockfiles, `.git`, `node_modules/.bin`, `.o`/`.obj` and
  `node_gyp_bins` — nothing else. An empty-ish `ignore` therefore ships
  everything. (The `out/` directory is excluded separately, by
  `userPathFilter`'s `ignoredOutDirs` check, which runs before and independently
  of the ignore array — supplying an array does not disable it.)
- **Every path pattern must be `^`-anchored.** The copy filter applies the same
  array to files under `/node_modules/` using `String.prototype.match`, which is
  unanchored. An unanchored `/tests/` or `/build/` would strip files out of
  production dependencies — a node-gyp addon's `build/Release/*.node` above all.
  There are exactly TWO deliberate exceptions, `/\.map$/` and `/\.d\.[cm]?ts$/`, and
  both are suffix rules on purpose: they name file kinds that are compile-time-only
  wherever they appear, so reaching into dependencies is the point rather than the
  hazard. The declaration rule matters more than it looks — `tsconfig.main.json`
  inherits `declaration` + `declarationMap`, so `build:main` writes `dist/**/*.d.ts`
  beside the `.js` it runs, and `/\.map$/` takes only their `.d.ts.map` companions.
  Most declarations that would ship come from production dependencies, not from
  `dist/`. Before widening it there, confirm no shipped
  package resolves a RUNTIME entry point to a `.d.ts`; the one apparent
  counter-example is upstream mediasoup-client, whose `"./enhancedEvents"` export
  map reads `"ortc": "./lib/enhancedEvents.d.ts"` where it means `"types"`, and
  `ortc` is not a Node export condition, so resolution skips it and lands on the
  sibling `.js`. The `[cm]?` is load-bearing rather than defensive: dual-published
  dependencies ship `.d.cts` / `.d.mts` declarations (about 5 MiB) that a
  `.d.ts`-only rule misses. Match only the `.d.` form — a bare `.cts` / `.mts` is
  TypeScript SOURCE, and although the packaged tree contains none today, a rule
  that could strike source is a rule that will eventually strike something that
  matters.

  **Exempt these two by exact source string, never by regex shape.** The anchoring
  test keeps an allowlist for exactly this reason: a "no slash, ends in `$`"
  heuristic reads as robust — it survives a rewrite of either rule — but it also
  waves through a future `/\.node$/`, which would strip native addons out of
  production dependencies. Nothing downstream would catch that: the archive
  verifier's depth check knows only these same two suffixes, and its runtime probe
  opens three files under `dist/`. Under an allowlist a rewritten rule reds a test,
  which is a prompt to re-review an unanchored pattern rather than a silent hazard.
  A companion test asserts both rules are still PRESENT, so deleting one cannot
  make the anchoring test vacuously green.
- **`build/` is a PARTIAL exclusion and must stay one.** `src/main/main.ts` reads
  `build/icon.png` and `src/main/applicationsFolderGate.ts` reads
  `build/icon.icns` from *inside* the archive via `app.getAppPath()`. Both go
  through `nativeImage.createFromPath`, which never throws — a missing file
  yields an empty image, so an over-broad rule loses the branding silently in
  release builds and in no test. The rule is a negative lookahead, and it must
  **not** match the bare `/build` directory entry: the filter is consulted on a
  directory before it descends, so excluding the directory would stop the icons
  from ever being copied while every path-level assertion still passed.
- **`native/` is a PARTIAL exclusion for the same reason, and it is the more
  fragile of the two.** `build/` admits two leaf files under one directory
  level; `native/` admits one leaf under *two*, so BOTH `/native` and
  `/native/concord-audiocap` must stay admissible — by two DIFFERENT mechanisms, and
  conflating them hides what a future edit may safely change. The pattern's anchor
  `^\/native\/` requires a trailing slash, so it structurally cannot match the bare
  `/native` entry and the lookahead is never consulted there; only the SECOND level is
  admitted by the lookahead actually declining. (`forge.config.ts`'s inline comment
  is the authority for this.)
  Excluding either directory stops the descent and `index.js` is never copied, with every path-level
  assertion still green. The split is deliberate and not arbitrary: the opaque
  `.node` leaves the archive because `dlopen` needs a real path, while the loader
  JS stays inside it so executable code entering a Node-privileged process
  remains under `EnableEmbeddedAsarIntegrityValidation`. Do not "simplify" by
  shipping both via `extraResource` — that puts executable JS outside integrity
  validation on macOS and Windows. **Linux is not a third case where the split helps:
  Electron supports asar integrity on macOS (>=16) and Windows (>=30) and on Linux not
  at all**, so there the loader inside `app.asar` is already unvalidated and the split
  buys nothing. That is one more reason the addon is out of scope on Linux, not a gap
  to close; never claim asar integrity for Linux. Do not widen the lookahead past
  `index.js` either; `verify-asar-payload.sh` asserts the exact `/native/` set,
  in both directions, exactly as it does for `/build/`.
- **`extraResource` does not go through the ignore array at all.** The packager
  copies those entries with a plain `fs.copy`, so `assets/tray`,
  `app-update.yml`, `buildtag.json`, `googleClientSecret.json` and
  `concord_audiocap.node` reach `<Resources>/` regardless of what the ignore
  patterns say. Excluding one of them from the archive does not remove it from
  the app; conversely, an ignore pattern can never be the reason a Resources file
  went missing. This asymmetry is what lets `native/` be split across the
  boundary at all — the `.node` and the loader are governed by two different
  mechanisms, so each can be placed independently.

**Assert the boundary on the produced archive, not on the config.** Unit
assertions over the regexes prove the config holds a value; they cannot prove
Forge honours it through path normalization, directory traversal and archive
construction. `build-desktop.yml`'s `Verify asar integrity` step does the real
check, and it exists in the `release-build` job of **both** `build-desktop.yml`
and `release.yml` — change the two together. It asserts the top-level set AND, separately, that no file
matching either suffix rule survives anywhere in the archive (use `grep -E` there
— `[cm]?` is a literal `?` in a basic regex, so a BRE spelling matches nothing and
the check passes vacuously). The same step also asserts
`concord_audiocap.node` is a REGULAR, NON-SYMLINK, non-empty file in `<Resources>/`,
derived as `$(dirname "$ASAR")`. All three predicates are load-bearing: `[ -s ]` alone
is TRUE for a DIRECTORY, and a directory named `concord_audiocap.node` is precisely the
object `require()` resolves as a CommonJS package — a code-execution primitive
— so an `-s`-only assertion green-lights the exploit it is meant to exclude; `-f` alone
still admits a symlink to a regular file — `extraResource` lands it in the same directory as
`app.asar` on every platform, so that needs no path branching, and it is skipped
on Linux where ADR-0043 puts the addon out of scope. That assertion is the
`extraResource` half of this same principle, and it is not redundant with the
archive checks: the two mechanisms are independent (see the `extraResource`
bullet above), so the loader can ship inside `app.asar` with every asar assertion
green while the binary it loads is absent from the package. `existsSync` guards
the push in `forge.config.ts`, so a false guard or a deleted entry fails exactly
that way — silently, and only at runtime. That second,
DEPTH assertion is not redundant: the top-level set treats everything beneath
`/dist` and `/node_modules` as valid by construction, so without the depth check
declaration files ship through a green unit suite and a green archive check at
the same time. Two traps live in that step: `asar list` builds entries with
Node's platform-dependent `path.join`, so the Windows legs emit backslashes and
the listing must be normalized before matching; and PR packaging runs only when
a packaging input changed, so a PR outside `build-desktop.yml`'s
`pull_request.paths` exercises no leg at all.

A third trap sits one level up, now that the check lives in
`desktop/scripts/verify-asar-payload.sh`: `.github/scripts/classify-release.sh`'s
`SHELL_FILES` is the canonical desktop-shell list and enumerates
`desktop/scripts/*` **file by file**, so a script that did not exist when that
list was written is not on it, and a PR touching only it needs no changelog note.
PR packaging does not depend on that list: `build-desktop.yml` packages on any
`desktop/**` change outside renderer source and tests, and
`verify-unsigned-desktop.py` requires those paths to cover every `SHELL_FILES`
entry. Any new file under `desktop/scripts/` that the release axis depends on
still goes in `SHELL_FILES`.

## Linux packaging and Wayland launch

Linux DEB/RPM/AppImage builds must preserve Electron's sandbox. The packaged
`chrome-sandbox` helper is expected to be SUID-root (`4755`); fix packaging if
that bit is missing. Do NOT add `--no-sandbox` as a blanket Linux workaround.

Linux desktop entries rely on themed hicolor icons. Keep Linux maker `icon`
config resolution-keyed so package installers emit
`/usr/share/icons/hicolor/<size>/apps/concord-voice.png`; a single string icon
falls back to `/usr/share/pixmaps/` only and can disappear from Cinnamon/MATE
menus.

On Linux Wayland, avoid custom `titleBarOverlay` / hidden-titlebar CSD for the
main window. Fedora-family desktops have shown GTK assertion failures on that
path; use standard framed chrome on Wayland and keep the custom overlay for X11
and Windows.

## Video hardware-acceleration startup contract

Electron/Chromium's encoder factory is process-startup state. `main.ts` MUST read
the persisted `hw-accel.json` preference and apply it before `app.whenReady()`:
enabled requests `AcceleratedVideoEncoder`, `AcceleratedVideoDecodeLinuxGL`, and
`WebRtcAV1HWEncode`; disabled calls `app.disableHardwareAcceleration()`. A hardware
preference change therefore persists and relaunches the whole app. Codec/profile
and HDR target changes are renderer state and may re-produce active camera/screen
publishers without a relaunch.

These flags are requests, not proof that Chromium selected a particular hardware
encoder or HDR profile. The renderer's exact WebCodecs probes constrain eligible
targets, while active WebRTC stats (`powerEfficientEncoder`) are authoritative at
runtime; an explicit `false` demotes matching hardware targets for the session.

## IPC Pattern
- All renderer-to-main communication goes through the preload bridge (`src/preload/`)
- Structured IPC: define channel names as constants, type all payloads
- Main process handlers validate inputs before processing

### The two contract numbers (read this before bumping anything)

`ipcContract.ts` declares **`IPC_CONTRACT_VERSION`** — what this shell implements — and
**`SPA_MIN_CONTRACT`** — the oldest shell the renderer runs on. They are not the same
question and must never be synced.

Bump `IPC_CONTRACT_VERSION` whenever channels are added, removed, or change signature. That
is free: nothing consumes it as a requirement.

`SPA_MIN_CONTRACT` is the number the SPA deploy publishes (`deploy-spa.sh`, not in this
repository) and `desktop/src/main/spaLoader.ts` compares against, so **raising it takes every shell below it onto its bundled renderer**. Raise it only
when the renderer genuinely cannot degrade. It almost always can:

```ts
// Guarded — an old shell loses the feature, not the whole remote SPA.
const fn = globalThis.electron?.newThing;
if (typeof fn !== 'function') return;
```

Every surface added above `SPA_MIN_CONTRACT` is guarded this way, which is why the demand
sits far below the capability (read both values in `desktop/src/main/ipcContract.ts`). That
headroom is the SPA's whole value — it is what lets renderer fixes reach users who have not
updated. Spending it should be a deliberate, justified act, and
`.github/workflows/classify-release.yml` fails any PR that raises the demand without shipping
a client in the same PR.

### IPC auth lineage and credential custody

The current contract number is the value of IPC_CONTRACT_VERSION in desktop/src/main/ipcContract.ts; read it there, do not copy it here. These auth rules must hold across the control-plane response, main process, preload bridge, renderer and their contract tests:

- **Refresh lineage is S1 → S2, not an unqualified token replacement.** The control plane returns the new `session_id` (S2) together with `previous_session_id` (S1); main/preload expose those as `sessionId` and `previousSessionId`. The renderer may rotate to S2 only when its captured session is S1 **and** its captured `authGeneration` is still current. If main pushed S1 → S2 into that same generation while the refresh was out, an S2 → S3 answer is accepted too, because S2 is then the installed session. An unreadable 403 body is `refresh_failed`, never a refusal. A live generation alone does not authorize an arbitrary session replacement, and dropping `previousSessionId` from either the refresh result or `auth:token-refreshed` event breaks the lineage proof.
- **Renderer and main process have distinct CAS domains.** Renderer-owned `authGeneration` identifies the active renderer login/restore lifecycle; it advances for a replacement lifecycle or clear, but not for an accepted refresh rotation. Main-owned `CredentialOwner` identifies the stored refresh-credential lifecycle and is deliberately opaque: it is a CAS tag, not an authorization token, and renderer code may retain and return it to `auth:clearTokensIfOwner` or `auth:storeE2EEKeysIfOwner` but must never infer ordering or user identity from it. Refresh rotation preserves that owner. Owner-scoped clear and E2EE-key persistence ensure a stale login continuation cannot clear or overwrite a successor's refresh credential or E2EE custody.
- **Pre-credential registration key staging requires a main-issued nonce (`auth:stageRegistrationE2EEKeys`).** `auth:stageRegistrationE2EEKeys` (`connection-bound`) mints a UUID nonce stored alongside `{ generation, keys }` in `tokenManager`; `auth:storeRefreshToken` accepts optional UUID `registrationNonce` and adopts staged keys only when both `credentialGeneration` and constant-time nonce (`crypto.timingSafeEqual`) match. Legacy `auth:storeE2EEKeys` remains registered and returns `false` so older SPAs degrade safely to session-only keys. `auth:restoreSession` also returns `apiBase: sender.service.origin` so the renderer binds restored access tokens to their issuing origin.
- **Bound authentication responses in main.** `authResponse.ts` caps decoded JSON at 1 MiB. Token refresh, SSO/MFA, OAuth, and attestation fetches must carry a 30-second request signal through both headers and body consumption; Google/Apple browser consent retains its separate five-minute flow deadline.
- **SSO credential custody stays in main.** The API base supplied to `sso:appleSignIn` or `sso:googleSignIn` is an untrusted candidate; main accepts only the production SaaS origin, its current API origin, or a self-hosted origin the user has approved in the native ceremony (durably recorded), admitted via `isValidatedSelfHostedApiBase` — a successful probe admits nothing (ADR-0035, not in this repository). One shared sign-in generation across both providers prevents an older Apple/Google completion from replacing newer credentials. Main runs the provider and control-plane session exchanges, sends a per-flow `X-Concord-SSO-Client-Binding` secret on the initiate request (a GET, or `POST /initiate` with a self-hosted invite code, which goes only in the body), the `/session` POST and the `/cancel` POST that gives an invite back (held in main, never the PKCE verifier, never returned to the renderer), stores the refresh credential, and returns only the access token, session ID, and opaque `CredentialOwner`. Raw refresh credentials and OAuth material must never cross into the renderer.
- **OAuth origin-to-audience binding and secret scoping stay enforced in main.** `desktop/src/main/oauth/hostedOAuthPolicy.ts` is the pure-Node authority (no `electron` imports) for hosted origin, client ID, and Apple callback constants and origin classification (`'hosted'`, `'dev_first_party'`, `'self_hosted'`). `ipc/sso.ts` supplies `OAuthRuntimePolicy` (failing closed as packaged when `app?.isPackaged !== false`) and gates `googleClientSecret()` strictly to `'hosted'` (`'dev_first_party'` uses `GOOGLE_OAUTH_CLIENT_SECRET_DESKTOP` env only; `'self_hosted'` gets `undefined` and `googleTokenCall` omits `client_secret` when empty/absent). Both `appleFlow.ts` and `googleFlow.ts` default to `PACKAGED_OAUTH_POLICY`, resolve policy before loopback/`/initiate`, validate authorize parameters before `openExternal`, and pass `disallowedAudiences` to `verify*IDToken`. Both `idTokenVerifier.ts` modules enforce single-string `payload.aud === opts.clientId` (rejecting array `aud`), `disallowedAudiences`, and OIDC Core §3.1.3.7 `azp` (`undefined` or exact `opts.clientId`).
- **Keep the whole auth surface in lockstep.** Changes to these shapes or channels must be synchronized in `ipcContract.ts`, main handlers/`tokenManager.ts`, preload declarations and bridge methods, renderer consumers, and tests. Do not feature-detect a partial path or downgrade an owner-scoped operation to a generic, non-owner-scoped credential/E2EE writer. A remote SPA that requires the surface must advertise the corresponding minimum `spaIpcContract`; an older shell falls back to its bundled SPA and updates. Bump the IPC contract when channels are added, removed, or change signature, but not for renderer-only implementation changes.

### SSO MFA custody and owner-bound admission

The SSO custody boundary above extends to the MFA challenge path. If the SSO MFA
branch released the reserved owner and the renderer stored the MFA refresh token
through the unrestricted `storeRefreshToken` path, a stale MFA continuation could
mint a new global owner and overwrite a successor credential (CWE-345 / owner-CAS
gap), and the raw refresh token would transit the renderer. The rules that close
both:

- **The `mfa_challenge` sign-in result carries the reserved `CredentialOwner`.** `finishSignIn`
  (`ipc/sso.ts`) and the `complete-link` branch of `completeSSO` PRESERVE the owner
  reserved at sign-in across the challenge (each stores a `pendingMFA` state) instead of clearing
  it, and return it as opaque challenge context.
  `MainSSOSignInResult` (`oauth/ssoFlowShared.ts`) deliberately OMITS the owner from its
  `mfa_challenge` variant — the flow parser (`mapSessionResponse`) runs before an owner exists,
  and `finishSignIn` mints/attaches it. Do NOT move owner minting into the flow parser.
- **`sso:completeMFA` completes the MFA exchange IN MAIN.** The handler validates the sender frame
  (`checkFrame`/`isPermittedFrameUrl`), the approved API origin (`approvedApiBase`), the reserved
  owner (must match `pendingMFA` — mismatch is a fail-closed 409 with no fetch or store), and the
  bounded payload (`isCompleteMFAPayload`); then POSTs `/api/v1/auth/mfa/verify` with the machine-id
  header, stores the resulting refresh credential under that owner via `storeRefreshTokenIfOwner`,
  and returns ONLY `{accessToken, sessionId, credentialOwner}`. **No SSO MFA refresh token crosses
  the main→renderer boundary, and the unrestricted generic writer is never used by SSO completion.**
  The verify POST carries a 30 s `AbortSignal.timeout`, and it must stay HERE, not in the
  renderer. The renderer disables the challenge's Cancel while a proof is in flight, so the call has
  to settle; but a renderer-side race cannot stop main from storing a late credential that no
  session then admits, and that a Cancel cannot release. A timeout returns
  `sso_mfa_verify_failed` and stores nothing, and a body cut mid-read parses to null and is revoked.
  The renderer's own verify POST for the other purposes carries the same bound. The best-effort
  logout that follows a failed completion (`revokeCookieBoundSession`) has its own 10 s bound, a
  recorded trade-off: a slow but live logout can be abandoned, leaving a server session whose
  cookie stays in the jar until it expires. The alternatives are worse. Fire-and-forget, or a
  longer bound, would let a late logout response land after a NEWER sign-in and clobber its
  cookie. Keep the 10 s bound awaited.
  The renderer shows readable text for a failed proof, never a bare code. It prefers the server's
  `error` text, maps main's own codes (`sso_mfa_verify_failed`, `sso_cancelled`,
  `sso_session_rejected`) to copy, and falls back to a generic message.
- **Owner-bound, gate-before-auth admission (renderer).** Both SSO admit paths arm the E2EE
  `needsSSOUnlock(true, owner)` gate BEFORE publishing authenticated state, so a synchronous
  auth-store subscriber cannot observe a non-null access token with the gate false; a lost
  currentness check rolls the gate back ONLY while it still belongs to that owner. Modal completion
  is bound to its challenge token so a stale challenge-A result cannot settle challenge B. These
  renderer invariants are detailed in [e2ee.md](e2ee.md) § "Owner-bound SSO admission".
- **Keep the whole SSO MFA surface in lockstep** (same discipline as above): `ipcContract.ts`, `ipc/sso.ts`,
  `oauth/ssoFlowShared.ts`, `preload.ts`, `shared/sso.ts`, `renderer/services/system/ssoService.ts`,
  `stores/auth/mfaChallengeStore.ts`, `components/Auth/MFAChallengeModal.tsx`, `hooks/ui/useSSOFlow.ts`,
  `components/Auth/SSOAccountLinkConfirm.tsx`, and their tests. The MFA modal is SHARED with the password / suspicious-refresh purposes; only the
  `sso_login` purpose routes through `sso:completeMFA` — the other purposes keep the renderer-side
  `/auth/mfa/verify` POST.

### SPA fallback diagnostic classification

The `app:configFetchFailed` payload's `kind` field
(`'unreachable' | 'rejected' | 'contract'`, the `SpaFallbackDiagnostic` shape in
`desktop/src/shared/spaIpcTypes.ts`) lets the renderer can tell which of the six
`isUnexpectedBundled` conditions fired — only `'unreachable'` is falsified by proof of
reachability, while `'rejected'` (a refused `spaUrl`, incl. the poisoned sentinel) and
`'contract'` (shell older than the deployed SPA) fire against a REACHABLE server, so retracting
them on connectivity would silence a fail-loud sentinel. The field is additive and a renderer that
receives no `kind` fails closed to non-retractable, so adding it raised only the SHELL version,
not the server's `spaIpcContract` (the payload signature changed; the two numbers are
independent). See `desktop/src/main/ipcContract.ts` for the authoritative per-version notes —
this rules file records invariants, and the constant is the source of truth for the current value.

### Orphaned SSO reservation release

The zero-argument channel `sso:abandonReservation` (`ipc/sso.ts`) releases a credential reservation that has
**no live main-process continuation** so the pre-credential `auth:storeE2EEKeys` staging lane
reopens for password registration.

- **The governing invariant is reservation lifetime = continuation liveness.** A reservation exists
  to say "an SSO flow with a live continuation in main holds the exclusive right to mint the next
  credential." Liveness is main-observable: an in-flight sign-in promise, a `pendingCompletion`, or
  a `pendingMFA`. A reservation with none of those is an *orphan* — it asserts occupancy that no
  flow will ever exercise, so it must be retired. Read alongside the SSO MFA section above: a
  reservation must neither die too early (a released owner forces the renderer onto the
  unrestricted `auth:storeRefreshToken` path) nor never die at all. Both fall out of the one
  invariant, so the `mfa_challenge` branch in `ipc/sso.ts` preserves the owner because the
  challenge is *live*, which the invariant already requires.
- **The renderer carries no authority on this channel.** It takes no owner and no target; main
  resolves everything from its own `reservedCredentialOwner` / `pendingCompletion` / `pendingMFA`,
  matching the `spa:reloadLatest` posture. What the renderer gains is strictly narrower than
  `auth:clearTokens`, which is already renderer-invokable and wipes a *published* credential
  unconditionally. It cannot wipe a published credential, steal or redirect a mint, inject keys
  into an owner-scoped publish, or forge the sender frame.
- **`clearTokensIfOwner` is disqualified as the release primitive — do not "simplify" back to it.**
  That primitive (`tokenManager.ts`) CAS-checks the generation only, and `publishRefreshToken`
  deliberately preserves the generation across a rotation. A stale abandon arriving after a
  successful SSO completion would therefore pass its CAS and wipe the just-stored live credential,
  handing the renderer a self-logout primitive. `releaseCredentialReservation`
  (`tokenManager.ts`) instead requires the same triple `storeRefreshTokenIfOwner` requires —
  reserved, current-generation, and **no published credential** — which makes that case
  structurally unreachable. Be precise about which clause does that work: `publishRefreshToken`
  nulls `reservedCredentialOwner` in the same synchronous block that sets the token, so after a
  publish the FIRST clause already short-circuits — the no-published-credential clause is
  defense-in-depth against a future writer that sets a token without clearing the reservation, a
  state no current path can reach and therefore no test can construct. The "no-op after a
  credential is published" test in `tests/unit/services/tokenManager.test.ts` asserts the outcome
  but exercises clause one; it is **not** a lock on the swap, and would not catch a rewrite to
  `clearTokensIfOwner` guarded by a null check. This paragraph is the guard against that rewrite.
- **The handler returns `false` on an untrusted sender frame instead of throwing**, unlike its
  sibling `sso:*` handlers. It is invoked from `Register.handleSubmit`
  (`desktop/src/renderer/components/Auth/Register.tsx`), where a throw would convert a fail-closed
  *release* into a fail-closed *registration*. Precedent: `auth:getCapabilities`
  (`main.ts`). Do not copy this shape into a channel where a throw is required. The frame
  check is the first statement and the handler has no `await`, so `event.senderFrame` is read
  immediately — this channel fires while the renderer is transitioning between auth screens, the
  riskiest window for a null frame — and it stays ahead of the pending discard so an untrusted
  call mutates nothing. The discard itself is gated on a **successful** release: a release that
  returned `false` changed nothing and must destroy nothing, or a stale abandon sitting in the IPC
  queue could wipe a NEWER sign-in's live `pendingMFA` / `pendingCompletion`. A successful release
  bumps the credential generation, which already terminally fails every continuation bound to it,
  so clearing them there is cleanup of provably dead state.
- **The renderer helper is time-bounded.** `abandonSSOReservation` (`renderer/services/system/ssoService.ts`)
  races the invoke against a 3s timer and resolves `false` on expiry. The helper cannot reject, but
  `ipcRenderer.invoke` can fail to SETTLE if the main process is wedged — and `Register.handleSubmit`
  awaits it before anything else, so an unsettled promise would hang the submit with `isSubmitting`
  stuck true and no error surfaced. A timeout yields the same `false` an older shell gives, so
  registration proceeds either way.
- **Skew: this channel does not raise the server's `spaIpcContract`.** The channel is additive, and
  `spaLoader` treats the server value as a hard minimum, so raising it would fall every shell
  without the channel back to its bundled build. A newer SPA calling this channel on an older shell
  degrades to the behavior without it — E2EE keys stay session-only, recoverable by unlock or
  re-login — and **never** to a weaker or unowned credential writer. That distinction is the point:
  the partial-path prohibition in the auth-lineage section targets feature-detecting a *downgrade of a custody guarantee*, which this is
  not.
- **An SSO MFA challenge that ends not-verified releases its reservation.**
  `useSSOFlow`'s `handleSSOMfaResult` releases it on every such ending: a Cancel, another challenge
  replacing it, or an empty token. The modal's Cancel also releases it first, so a Cancel releases
  twice. The repeat is intended and harmless: the second `sso:abandonReservation` finds no
  reservation, returns `false` and discards nothing. Keep both calls. The release runs only after
  `reservationIsCurrent`. A retried sign-in bumps `authGeneration` before it clears the old
  challenge, so the old flow's continuation cannot release the retry's reservation.

### Deep links: friend codes and the deep-link carry

**`deeplink:forget`** is ONE renderer→main channel — zero-argument, sender-fenced,
and forget-only. Forgetting deep links and destroying credentials must be separate
acts. One teardown must do the first without the second — a `rememberMe` refresh
failure runs `gracefulReset()` and deliberately leaves the disk tokens for the next
launch to retry — and without this channel that path leaves main's copy live, so a
different account signing in inside the carry window replays the previous user's
invite. The channel is the smallest thing that separates the two acts; widening
`auth:clearTokens` cannot, because its whole contract is that it clears credentials.

**`auth:clearTokens` accepts an optional `{ keepDeepLinks?: boolean }`.** That is a
SIGNATURE change, not a new channel, so it bumps the contract like any signature
change. The **default forgets** and login-side callers opt out, because an
older SPA on this shell sends no argument at all and must land on the safe side:
keep-by-default would replay user A's invite into user B's session through a
forced logout, where forget-by-default costs that SPA an invite the user recovers
by clicking the link again. This does not raise the server's `spaIpcContract` —
nothing here is REQUIRED of the SPA, which is exactly why the default forgets
rather than being versioned and left permissive.

**Friend-code deep links.** One main→renderer channel and one renderer→main
channel serve `concord://friend/CODE` deep links:
`deeplink:friend-code` (`{ code }`) and `deeplink:renderer-ready`.

- **A SECOND channel, never a widened `invite:received` payload.** `spaLoader`'s
  version gate is one-directional — it refuses an SPA *newer* than the shell but
  loads an older one indefinitely — and `SPA_IPC_CONTRACT` is an operator-set,
  hot-reloadable env var, so the skew window is unbounded by deploy. A
  `{ kind, code }` payload on `invite:received` would reach an older SPA that
  ignores the unknown field and opens the SERVER-join modal holding a friend
  code. On its own channel that SPA simply never subscribes and the deep link
  no-ops. The same reasoning gives the two kinds **independent readiness flags**:
  a shared flag would let an old SPA's invite subscription vouch for a friend
  subscription it never made.
- **Queues are PER KIND, not one tagged queue** (`Record<DeepLinkKind, string[]>`
  in `main.ts`). One shared queue lets a friend-code burst spend the invite
  allowance and evict a user's real invite. Do not re-merge them.
- **The emit gate holds a bounded FIFO, released one code per one-second window**
  (`DEEP_LINK_HELD_MAX`). A single newest-wins slot would silently drop every
  code between the first and the last of a burst. An overflow drops
  the OLDEST and logs it — kind and reason only, never the code, which is bearer
  material. A lifecycle reset clears the timer and re-queues whatever was held;
  leaving the timer live delays a fresh renderer's first delivery by up to a
  second and can re-deliver a code the previous renderer had already consumed.
- **A held code does not outlive its session.** The renderer clears held
  deep-link state at the `accessToken → null` edge, NOT on an `authGeneration`
  change — `beginAuthLifecycle` advances the generation on LOGIN too, and keying
  on it would discard the code at the exact moment the hold-and-replay is meant
  to deliver it. Without the logout clear, a code clicked on a shared machine
  replays into whichever account signs in next.
- **These channels do not raise the server's `spaIpcContract`.** They are purely
  additive; raising it would fall every older shell back to its
  bundled build. A shell without them simply never delivers the friend deep link.
- **A DELIVERED code is carried across a main-INITIATED source swap, and only
  that.** `resetDeepLinkDelivery` re-queues `gate.held` but discards
  `gate.lastCode`. That is correct for an ordinary reload — the renderer consumed
  that code — and wrong for the two navigations main performs on its own
  initiative (`scheduleSpaSourceRetry`, `spa:reloadLatest`), where the modal is
  destroyed before the user could act and the invite would vanish with no signal.
  Those two sites, and no others, wrap `applySpaDecision` in
  `applySpaDecisionCarryingDeepLink`, which raises a module-level DEPTH COUNT on
  entry and releases it in a `finally`. A count, not a flag: two main-owned swaps
  can overlap (a `spa:reloadLatest` click landing inside a background
  `scheduleSpaSourceRetry` await, and `applySpaDecision`'s own remote→cache→bundled
  fallback navigating twice), and a boolean is spent by the FIRST reset inside
  that await, so main's own navigation would carry nothing. The release tokens are EPOCH-fenced, because `forgetDeliveredDeepLinks`
  zeroes the depth while tokens from in-flight swaps are still outstanding; without
  the epoch a pre-logout token could fire later and disarm a subsequent carry
  mid-await. `loadPackagedRenderer`'s own call is deliberately NOT wrapped: it is
  the window's first load, so there is never a delivered code to carry. Making
  `resetDeepLinkDelivery` re-queue `lastCode` unconditionally instead re-opens the
  modal after every reload for a code the user already acted on.
- **The carry can outlive a session, so every LOGOUT path forgets** (the held-code
  invariant above, extended into main). The carry
  re-delivers *from main*, after the renderer's `accessToken → null` clear has
  already run — so user A's code could reach user B via renderer-invokable
  `spa:reloadLatest`. `forgetDeliveredDeepLinks()` therefore fires from
  **`auth:logout` always, and from `auth:clearTokens` UNLESS the caller passes
  `{ keepDeepLinks: true }`**. Those are the two CREDENTIAL-ENDING callers and the
  scope of the claim in this bullet; **they are not the only callers of the
  helper.** Two more forget without ending credentials:
  `deeplink:forget`, which exists precisely to separate the two acts, and
  `fenceDeepLinksOnOwnerChange`, which discards a retained code when a different
  credential owner becomes current. The invariant is *"every logout path
  forgets"*, never *"only logout paths forget"*. **The default FORGETS and
  the login-side callers opt out**; the direction is the contract. `auth:clearTokens` has exactly THREE renderer
  callers. Two are login-side and opt out: `useSSOFlow` calls it immediately
  BEFORE starting SSO, and `App.tsx` calls it when rejecting an ownerless restored
  credential at cold start. Forgetting in either destroys an invite queued while
  the app was closed — the click-invite-then-sign-in flow this change exists to
  repair. **`gracefulReset` is NOT a caller** — it deliberately leaves main's
  tokens alone so a remembered session restores next launch (see the
  remembered-session invariant below). **Before treating a handler as a logout
  edge, check its callers rather than its name.**
  The third caller, and the one that does NOT opt out, is `nuclearReset()`,
  which runs on every transition that *"ends the authenticated lifecycle"*
  (`resetService`), such as a refresh failure with `rememberMe === false`. It never calls `auth:logout`, so it relies
  on this handler's forgetting default. **It must issue exactly ONE clear.** A
  second, unflagged clear to do the forgetting is not idempotent: when the profile
  to delete resolves through a fallback chain, the first call can empty the state
  the chain reads and send the second to a DIFFERENT profile, deleting a
  remembered session's credentials the logout never touched. Each handler clears
  only `sender.custody`, which deletes only its own profile's files, and the
  one-clear rule still stands. Main reads the flag STRICTLY — only the literal `true` opts out —
  because it is renderer-supplied, and the strictness points at the safe side: a
  malformed opt-out fails to opt out. **The default is what an OLDER SPA gets**,
  since `spaLoader` loads one indefinitely and it predates the argument entirely;
  keep-by-default would hand exactly those SPAs a cross-account replay.
  Lose an invite, never cross an account. The forget clears everything deliverable:
  `lastCode`, `held`, the flush timer, `lastAt`, `originAt` and both pending
  queues, so the post-state is indistinguishable from a fresh process. **`auth:logout` is not
  redundant with `auth:clearTokens`:** the renderer's real logout runs
  `performLogout` and reaches `clearTokens` only via `resetService.ts`'s
  doubly-optional-chained `globalThis.electron?.clearTokens?.()`. The forget is
  placed BEFORE `await performLogout(...)` deliberately — `performLogout` wipes
  credentials on its first line and only then issues an unbounded network POST,
  so anything after the await leaves the clear open for that request's width.
- **`auth:clearTokensIfOwner` deliberately does NOT forget, and the scope of the
  claim is exactly "every LOGOUT path", never "every credential wipe".** Two
  paths end credentials without forgetting, and both are correct. (a)
  `auth:clearTokensIfOwner` — every caller is **login-side**: aborted SSO
  (`useSSOFlow`), an interrupted email verification, a cancelled account-link or
  passphrase setup, an aborted login continuation, the eager-unlock re-persist
  cleanup. Forgetting there erases a `concord://invite/CODE` that was queued
  before any window existed (main holds the only copy), so an SSO sign-in that
  aborts loses the invite and the retry lands with it silently gone. (b) A `rememberMe` refresh failure runs `gracefulReset()`
  **without** `electron.clearTokens()` (`apiClient.ts`) — correctly, because the
  disk tokens must survive for the next launch to retry. It is nonetheless a
  session ending, so it forgets through `deeplink:forget` instead:
  credentials stay, deliverable codes go. Do not "complete" (a) by wiring a forget
  into it.
- **Login-side credential wipes deliberately do NOT forget.**
  `reserveCredentialOwner` (`tokenManager.ts`) also calls `clearTokens()`, driven
  from `ipc/sso.ts`'s `sso:appleSignIn` / `sso:googleSignIn` /
  `sso:abandonReservation`. Wiring the forget in there would break the primary
  invite flow — click an invite while logged out, sign in, join — because
  hold-and-replay across a login is the feature, not a leak (see the held-code bullet
  above: the clear edge is `accessToken → null`, never an `authGeneration`
  change). The claim this section supports is therefore *"every logout path
  forgets"*, NOT *"every credential wipe forgets"*. Do not "fix" the asymmetry.
- **The carry is bounded by a RECENCY fence measured from FIRST delivery, and the
  bound is DERIVED, not chosen.** The carry's own
  justification is "the modal is destroyed before the user could act on it" — a
  recency condition, so a code the user read and dismissed must not return on every
  later swap. Two things make that fence real. (a) The age runs off `gate.originAt`, set once per genuinely-new code
  and PRESERVED across a carry's replay — where "replay" means `code ===
  gate.carriedCode`, the code this reset actually carried, NOT merely "the same
  code as last time". `carriedCode` survives resets that carry nothing while its
  code is still in `pendingDeepLinks`, and is cleared only once that code has
  drained or been evicted: two main-owned swaps can overlap before the renderer
  signals ready, and the second sees `lastCode === null` because the first
  cleared it, so an unconditional clear there would erase the marker for a code still
  queued — which would then drain as a fresh delivery and restart its own window. That distinction is load-bearing: a user who dismisses an
  invite and then deliberately re-opens the same link is making a FRESH delivery
  and must get a fresh clock, or their new modal is born stale and the next swap
  declines to carry it. `sendDeepLink` refreshes `lastAt` on every
  delivery, the replay included, so measuring off `lastAt` would make the fence a SLIDING
  window a dismissed code could ride forever. (b) `DEEP_LINK_CARRY_MAX_AGE_MS` is
  computed from `spaTiming.ts` — `sum(SPA_RETRY_DELAYS_MS) + (2n+1)·CONFIG_TIMEOUT_MS`
  plus margin — because the retry delays are SEQUENTIAL, each attempt first
  awaits `resolveSpaSource`, and the chain advances only as each
  `applySpaDecision` RESOLVES: the first retry is scheduled after the initial one
  completes, and every `applySpaDecision` awaits a `captureSpaHash` bounded by
  the same timeout. So each attempt costs up to two timeouts, plus one hash
  capture before the chain starts. It is a BEST-EFFORT ceiling rather than a
  proof: `window.loadURL` has no deadline of its own, so a pathologically slow
  document load can still exceed it. Every step that CAN be bounded is counted;
  the one that cannot is named.
- **The pending queue collapses duplicate codes, and the carry's eviction
  reservation depends on that.** `queueDeepLink` drops a code already waiting: a
  second copy opens the same modal twice, and — the reason it is load-bearing
  rather than tidy — it would multiply the carried code's eviction exemption into
  one exemption per copy. A page that knows the carried code could then fill every
  slot with duplicates, leaving a later LEGITIMATE link as the only non-reserved
  entry and therefore the immediate drop-oldest victim: suppression instead of
  substitution. With duplicates collapsed, at most one entry can match, so the
  reservation is exactly one occurrence by construction. Do not "optimise" the
  dedupe away. That arithmetic is only valid because
  `CONFIG_TIMEOUT_MS` bounds the WHOLE config operation: `fetchJsonWithTimeout`
  holds its deadline open across `response.json()`; clearing it as soon as
  headers arrive leaves the body read unbounded, which hangs SPA resolution
  outright on a trickled body, quite apart from the fence.
  `hashEntryHtml` is bounded on the same budget and for the same reason:
  `captureSpaHash` awaits it inside `applySpaDecision` — inside the carry
  wrapper — so an unbounded read there holds the carry armed indefinitely after the successor document had already loaded.
- **A held deep link does not outlive the session it belonged to, and the fence is
  RENDERER-side.** `App` replays a held code when `accessToken && emailVerified`
  next become true, and that predicate is account-BLIND — so user A's invite, held
  across a rememberMe refresh failure, would open for whoever signs in next. Main
  forgetting cannot fix it: at that point the renderer holds its own copy.
  `gracefulReset` therefore dispatches `deep-link-session-ended` and `App` drops
  what it holds — **but only when `accessToken` is non-null**, i.e. only when a
  session actually existed. That gate is not defensive tidiness: `gracefulReset`
  also runs on paths where nobody has EVER signed in — a cold start whose
  `restoreSession()` fails, and the ownerless-credential rejection, which
  explicitly preserves main's copy with `{ keepDeepLinks: true }` and would
  otherwise have had the renderer erase it. Announcing there deletes the invite the
  user launched the app to accept. `handleRefreshFailure` calls the reset BEFORE
  `clearAccessToken()`, so a genuinely ended session still has its token at dispatch
  time: **token present = a session existed; token absent = login-side.** Announced from `gracefulReset`, not `nuclearReset`, because the
  reachable path is the REMEMBERED one — `nuclearReset` already ends the lifecycle
  and forgets in main, and preserving a session so it can resume is not the same as
  preserving it for whoever signs in next. This does NOT break
  click-invite-then-sign-in: that flow has no prior session, so the reset never runs
  for it. **The renderer event alone is not sufficient** — it clears the copy `App`
  holds, and main holds its own; the same gate therefore also calls
  `electron.forgetDeepLinks()`. Gating BOTH on the same condition is the
  point: a login-side `gracefulReset` must do neither.
- **The token is not the whole gate, because it answers the wrong question.** It
  says *a session existed*, not *this session is ending*, and one caller separates
  them: `softRestart()` reloads a still-valid same-account session on Recovery B,
  where preflight found `tokenValid === 'ok'` and the RENDERER unstable. Only the
  document is being replaced. That path survives on main's copy — the event
  clears `App`'s, `resetDeepLinkDelivery` re-queues main's for the successor
  renderer — so forgetting there removes exactly the copy recovery relies on and
  lets a transport blip eat a pending invite. `softRestart` therefore
  passes `gracefulReset({ keepDeepLinks: true })`, suppressing both halves. **The
  DEFAULT forgets**, so a future caller that ends a session lands on the safe side
  without knowing the flag exists — the same reasoning as the `auth:clearTokens`
  default, and the name matches that channel on purpose. The same Recovery B
  check governs NSFW intent, drafts, and the outbound MessageQueue. **Anything
  a teardown clears must be checked against Recovery B before it ships.**
- **The MAIN-side half of the fence is an owner tag, and it exists because
  `deeplink:forget` needs a renderer new enough to call it.** `spaLoader` refuses
  an SPA *newer* than the shell and loads an older one **indefinitely**, so a
  renderer older than `deeplink:forget` never calls the channel at all — and on
  those SPAs a `rememberMe` refresh failure still leaves main holding user A's code for the
  44 s carry window. `deepLinkOwner` records the credential owner that a code
  is bound to, read through `getCredentialCustodyState()`; a retained code is not
  deliverable once a DIFFERENT owner is current. It is written at TWO points and
  both are necessary: at OS **arrival**, which binds a code that will sit in the
  queue, and at **delivery**, which spends the pre-login carve-out on the account
  that actually receives the code. Writing it only at arrival would leave the
  primary flow — click invite, sign in, join — permanently ownerless, so the
  exemption would outlive the delivery it exists for and any later account could
  still be handed that code. It reads the credential store every SPA must go
  through whatever its contract version, so SPA age stops mattering.
  `credentialGeneration` is the right signal precisely because it is stable
  across a session's own refreshes and advances only when a credential is minted
  or cleared — it means *which account*, not *which token*.
  - **Two carve-outs, both load-bearing, both pinned by a test.** A **null
    tag** is a code queued before anyone signed in: it belongs to nobody, and
    handing it to the account that signs in next IS the feature. A **null
    current owner** is credentials cleared with no successor — aborted SSO,
    cancelled account-link, interrupted email verification — which is login-side
    and must not forget, per the `auth:clearTokensIfOwner` rule above. **That
    second carve-out applies at a DRAIN or FLUSH and is inverted at an ARRIVAL**,
    which is the one place the two cases are separable without per-entry
    ownership: on an SPA older than `deeplink:forget` the teardown leaves A's tag
    in place, a link clicked while logged out cannot clear it
    (`noteDeepLinkOwner` refuses to write null), so the fresh code would join A's
    queue under A's tag and the next owner change would sweep the link the user
    had just opened. At an arrival,
    everything already queued belongs to the retained tag and the arriving code
    does not — so the arrival forgets and the drain does not. Both directions are
    pinned by a test; inverting either one reds a different case.
  - **`noteDeepLinkOwner` refuses to write a null tag, and that is the
    laundering guard, not a null-check.** A logged-out arrival is exempt from the
    fence by the tag-null carve-out; if it also RESET the tag it would extend that
    exemption to user A's still-queued code, and the next owner to sign in would
    receive both. Sign out, click a link, hand over the laptop.
  - **Fenced at THREE entry points, each before it snapshots anything:** the
    arrival in `handleInviteDeepLink`, `drainPendingDeepLinks` (before its
    `queue.splice(0)`), and `flushDeepLinkGate` (which calls `sendDeepLink`
    DIRECTLY, reaching the renderer on a path neither of the others covers).
    `queueDeepLink` is deliberately NOT one: `resetDeepLinkGate` and
    `flushDeepLinkGate` both re-queue through it, so fencing there forgets
    everything *except* the entry being re-queued, and claiming ownership there
    launders a retained code into whoever is signed in now. `resetDeepLinkDelivery`
    is deliberately not one either — everything it re-queues meets the drain fence
    before delivery, and mutation testing shows that dropping either alone leaves
    the suite green.
    One fence per delivery path, not two.
- **KNOWN CEILING: the carry is scoped to a main-owned swap by DEPTH, not by
  navigation identity.** Any reset occurring while `deepLinkCarryDepth > 0`
  carries, including an ordinary reload or a renderer crash inside the wrapper's
  tail — so within the recency window such a reset can re-present a code the user
  already dismissed. This is not an oversight and it is not free to close: main
  gets no "this reset belongs to the navigation I started" signal, and
  `applySpaDecision` legitimately navigates twice on its remote→cache→bundled
  fallback, which is precisely why a boolean (spent by the first reset) fails and the
  depth is a count. The tail is bounded rather than unbounded, and `originAt`
  bounds re-presentation to the recency window. Closing it properly needs
  navigation identity correlated from `did-start-navigation`/`did-finish-load`;
  that is a design change, not a review fix. Never hand-pick the carry age: a
  guessed bound can fall short of the real worst case and decline the carry on
  the exact cold-start recovery it exists to repair. `spaTiming.ts` exists so both
  consumers read the same numbers: several main tests mock `spaLoader` wholesale,
  which makes a derivation from its export `NaN` under test.
- **What actually prevents the re-queued code from being swallowed is the
  READINESS clear, not the re-queue ordering.** `resetDeepLinkDelivery` sets both
  readiness flags false before it re-queues, so `emitDeepLink` returns early and
  the code lands in the pending queue rather than meeting a live 1-second window
  carrying its own value (which `emitDeepLink`'s same-code collapse would drop
  silently — no error, no log, symptom identical to a lost invite). It also
  zeroes `lastAt`, a second independent fence. **Neither is test-covered:**
  moving the re-queue above the `lastCode` clear leaves the suite green. Verified
  by mutation, recorded here so the next reader does not infer a guarantee the
  tests do not provide.

### The audiocap PCM relay, and the `MessagePort` relay primitive in `src/preload/` (ADR-0043)

The relay does not raise `SPA_MIN_CONTRACT` (read it in `ipcContract.ts`) — the renderer
feature-detects `typeof window.electron?.audiocap?.getPortMessageTag !== 'function'`, so a
shell without the relay loses per-process screen-share audio and degrades to video-only, never to a
system mix (C9). Capability, not demand.

- **One main → preload channel, `audiocap:port`**, carrying `port2` of the capture child's
  `MessageChannelMain`. Everything downstream of it — the per-quantum validation, the second
  preload-created `MessageChannel`, the exactly-once handoff to the main world — is
  `src/preload/audiocapRelay.ts`, the `MessagePort`-handling primitive in `src/preload/`. A raw `MessagePort` cannot cross `contextBridge` (C2), which is why the bridge
  exposes only `audiocap.getPortMessageTag()` — the presence of that function is the capability
  probe, its value is the discriminator on a one-shot `window` message carrying the port.
- **The `windowLoaded` ordering requirement.** The relay's `windowLoaded` promise MUST be constructed at **preload module
  scope**, registering its `load` listener before the `load` event can fire (with an additional
  `document.readyState === 'complete'` check for the case where the module evaluates after the
  document already finished loading). Deferring construction until the IPC message with the port
  arrives races app startup: on a fast machine `load` may have already fired by the time the relay
  gets around to listening for it, the `await windowLoaded` inside the handler never settles, the
  port handoff to the main world never happens, and the symptom is an intermittent, silent "screen
  share has no audio" with nothing in any log — the relay logs nothing on this path by design (every
  value crossing it is either user audio or a value an untrusted child chose). Any future preload
  primitive that must hand something to the main world over `window.postMessage` after `load` has
  the same trap; construct its readiness gate at module scope, not inside the message handler.
- **Why this hop exists at all rather than handing the child's own port to the main world.** The
  port terminates in preload, and the main world receives a *second*,
  preload-minted `MessageChannel` end instead. The preload relay never forwards the main world's own
  message objects back to the child — it mints a fresh `{ c: 1 }` credit ack of its own construction
  on every ack — so a compromised main world (remote-SPA code included) cannot use this channel to
  reach the process that loaded `rt/` with an arbitrary value. See
  [ADR-0043](../../../docs/adr/0043-per-process-screen-share-audio-capture.md) § As-built addendum.

### Audiocap machine-capability push (ADR-0043 D6)

This push does not raise `SPA_MIN_CONTRACT` — the renderer feature-detects `typeof globalThis.electron?.audiocap?.onCapability !==
'function'` (`globalThis`, matching the `apiClient.ts` precedent the subscriber cites and the
code as written; `window` is equivalent in a renderer but is not what the module says), so a
shell without the push never leaves the pre-addon rungs of the capability ladder:
video-only, never a system mix (C9). Capability, not demand.

- **One main → renderer push, `audiocap:capability`**, payload `{ perProcessAudio: boolean }` —
  one bit and nothing else. `osVersion` was considered and refused: it would put an OS build
  string into a main world that may be remote-SPA code served from a CDN origin, and it would
  duplicate a floor `rt::platformBackend()` already enforces natively. The bridge method is
  `audiocap.onCapability(callback)` (`preload.ts`), returning an unsubscribe function; the
  renderer subscribes at module scope in `machineAudioCapability.ts` (the `apiClient`
  precedent), because the push can arrive on `did-finish-load` before any React tree mounts.
- **Delivered twice, deliberately.** Once from `setAudiocapCapabilityListener`, registered in
  `main.ts` *before* the capability probe is scheduled so a fast handshake cannot settle before
  a listener exists to hear it; and again on every `did-finish-load`, because a renderer created
  or reloaded after the snapshot already settled would otherwise hear nothing from the
  change-listener path (an SPA-loader swap is the concrete case). The value is a machine fact,
  identical on every `hello`, so a duplicate push is idempotent and ordering-insensitive. A
  `null` snapshot sends nothing — absence IS the fail-closed state, and the renderer's initial
  `voiceStore.machineScreenAudioCapable` value already represents it.
- **The snapshot is written ONLY from a validated `hello`** (`audiocapHost.ts`
  `handleChildMessage`), never from the app-start capability probe. The probe's `probeInFlight`
  memoization means a share that reaps the probe's child mid-handshake would otherwise publish a
  permanent false negative for a fully capable machine; routing the write through the hello
  instead makes a reaped probe leave the snapshot `null` (read as the pre-addon rungs) and lets
  the very share that reaped it set the snapshot from its own `hello` — self-healing in one
  share, with no second child and no re-probe path.
- **NO sender-frame check on this channel, deliberately.** A `webContents.send` push has no
  sender to validate, and **every** sibling push — `auth:token-refreshed` included — carries no
  target check either; adding a differently-shaped one would imply the rest are unsafe without
  fixing them. **The sender-validation criterion binds exactly one handler, and that handler
  is `audiocap:start`.** Do not read the absence of a check
  here as an oversight to "fix" — it is the correct shape for a push that authorises nothing.
  What constrains the destination is navigation control (the `will-navigate` gate and
  `applySpaDecision` keep the main frame on an allowlisted origin), not a per-send test; the
  § "Sender-frame validation" section below is about INBOUND handlers and says nothing about
  pushes, so do not read it as the support for this decision.
  - **Count the sites, do not quote a number.** The answer depends on what you count
    (`webContents.send` in `main.ts` or across `desktop/src/main/`, or `ipcRenderer.on` in
    `preload.ts`), and a hardcoded total rots silently and invites a reader to "fix" the wrong
    instance. The grep is the citation: `grep -rn "webContents\.send(" desktop/src/main/`.
- **The push is an AFFORDANCE input, never an authorisation.** It feeds
  `canCarryScreenAudio`'s third parameter (`utils/policy/screenAudioCapability.ts`), which
  decides what the renderer OFFERS and SAYS. Every enforcement decision main makes is re-derived
  from inputs main re-validates, so a renderer that lies to itself about this bit gains nothing —
  `handleAudiocapStart` re-parses the source id, re-checks the `window:` prefix and re-confirms
  the id against a live `desktopCapturer` enumeration regardless of what the renderer believed.
  - **`'per-process'` is reachable only because all four call sites pass that third
    argument.** The argument is OPTIONAL, so a call site that omits it compiles and silently
    answers with the pre-addon rungs; `grep canCarryScreenAudio(` is the check.

### The audiocap control channels

Two renderer→main invokes. Neither raises `SPA_MIN_CONTRACT`: the renderer feature-detects each one, so a shell without them
loses per-process audio and keeps its video — never a fall back to the system mix (C9).
Capability, not demand.

- **`audiocap:start`** → `{ sourceId }` → `AudiocapStartResult`. The ONE audiocap handler the
  sender-frame criterion binds (the `audiocap:capability` push above has no sender to validate).
  Four fences in a fixed order, and the order is the design: sender frame on the first statement;
  payload shape (one known field, extras dropped rather than rejected, so a hostile renderer
  learns nothing about which fields exist); the `window:` prefix re-parsed HERE rather than
  trusted; and liveness against a thumbnail-free `desktopCapturer` enumeration, because a
  well-formed id for a window that has since closed is stale and "a stale id must never silently
  widen a capture" (D4a). After the fences, macOS and Windows answer `own-window` for one of
  Concord's own windows, matched by handle against `BaseWindow.getAllWindows()` (the shell is not a
  `BrowserWindow`). The addon refuses those anyway, so this only names the reason. **No PID appears in that file** (I-PID): main resolves a HANDLE and
  sends that, and the capture child is the only process that ever learns a PID.
- **`audiocap:stop`** → no payload → `void`. Zero-argument BY CONSTRUCTION, matching
  `spa:reloadLatest`: the renderer triggers, main resolves which child to reap from its own
  session, so the renderer names nothing and chooses nothing. Sender-fenced on the first statement
  like `start`, because it reaches a process kill and a frame that is not ours must not be able to
  end another window's share. It exists because every `killAudiocapHost` caller is a quit or crash
  hook and the child's `handleStop` deliberately does not exit — without it, a share the user
  ended would leave the capture child holding its OS tap until the app quit.
- **`audiocap:start` resolves on the child's `started` ack, not on the handshake.**
  Settling `startAudiocapHost`'s promise `ok:true` in the same turn `handleHello` posts
  `{kind:'start'}` — before the child has attempted `addon.start` — drops a later
  `fault{target|start}` at an already-settled promise, including the `NoTarget` →
  `'target-unresolved'` mapping above. The host enters a `'starting'` state and settles only on
  `AudiocapStarted`, bounded by `START_ACK_TIMEOUT_MS` (10000ms; separate from
  `HANDSHAKE_TIMEOUT_MS` because it bounds tap creation, not spawn). Tap creation measures 1–2 s
  in the granted state on a dev binary. When measuring, check TCC's log for which app a check is
  credited to: a dev run can be credited to the launching app rather than Electron, and a missing
  usage string there silences every tap regardless of grant. A Developer-ID-packaged build, and a
  denied first share with the target fixed, remain unmeasured (ADR-0043 § As-built addendum).
  Cost: the renderer's `audiocap:start` invoke — and the video publish that waits on it in
  `capturePerProcessScreenAudio` — waits for OS tap creation, not merely the handshake.
- **Every `killAudiocapHost` caller is still a quit or crash hook — that claim stays true.**
  `killAudiocapCapture()` is its renderer-loss sibling rather than an exception to it:
  it wraps `killAudiocapHost()` and is called by `wireAudiocapRendererLoss()` from a
  `render-process-gone`, a committed `did-navigate`, or a main-frame `did-fail-load` other than
  ERR_ABORTED (-3) — a failed navigation commits an error page and fires no `did-navigate` — on
  the main window, sparing the windowless app-start probe (`windowHandle === null`); a start still
  pending in `'starting'` settles `{ ok: false, reason: 'child-crash' }` like any other kill.
  `main.ts` wires it **immediately after constructing the main window, before the first load** —
  the renderer is live long before the awaited initial load resolves, so wiring it after that
  await leaves a loss during the load with no listener. A renderer
  `audiocap:stop` spares the windowless probe for the same reason the kill does: reaping it
  before its `hello` memoizes `child-crash` and leaves the capability snapshot `null` for the
  session, and nothing but a per-process share could ever re-set it.
  **Every connection's view is wired, so a loss is scoped to its connection.**
  `openConnectionView` calls `wireAudiocapRendererLoss(contents, connectionId)`, and
  `killAudiocapCapture(connectionId)` ends the live capture only when the session's owner
  binding names that connection; an unowned capture (a host-level start) is ended by any loss,
  which fails closed. Unscoped, connection B's reload, failed load or crash would kill
  connection A's live share and publish no interrupt, so A would still look as if it was sharing.
- **`audiocap:start` and `audiocap:stop` admit only the owning connection's primary main frame.**
  An origin check alone admits any trusted-origin frame, a subframe included — wider than the
  renderer-loss watch — so admission scope must equal watch scope. The owner is a connection, not the main window. `audiocap:start` is
  `app-global-mutate` (the foreground connection's bound primary main frame); the handler binds
  the share to that connection (`bindOwner('audiocap', ref)`) and refuses `protocol-fault` unless
  that connection holds the capture lease (`isHolder`, checked before and after the await), so
  with exclusive capture no two connections hold a tap (see
  [`native-audio.md`](native-audio.md) § Who may start a capture). `audiocap:stop` is
  `connection-bound` and ends the share only for the owning connection's current primary main
  frame. The shared helper is `isOwnerPrimaryFrame` (`requireOwner` AND
  `requireConnectionSender`) in `src/main/ipc/audiocap.ts`.
- **`audiocap:start` re-checks after its await, because a loss there finds nothing to kill.**
  `desktopCapturer.getSources` IS the fourth fence — it runs after the first three and before a
  session exists — so without a re-check a
  reload or crash inside it lets the start fork a tap for a document that is gone. Every
  renderer-loss hook bumps `audiocapRendererLossEpoch(connectionId)` for its own view's connection
  (one count per connection), and the handler reads the OWNER's count: it refuses
  `target-unresolved` if that moved (beside `shareOperationEpoch`), so another connection's reload
  during the enumeration does not refuse the start. It then re-runs the admission fence, since
  `senderFrame` is `null` once the requesting document has navigated. That re-run is
  `isOwnerPrimaryFrame` and then `isOwnerForeground`, so a start whose connection went to the
  background during the enumeration is refused `protocol-fault`.

### UI zoom bridge: a bridge method with no channel

It does not raise `SPA_MIN_CONTRACT`: the renderer
feature-detects `setZoomFactor` (`utils/ui/uiZoom.ts` `getZoomBridge`), and a shell without it
keeps the legacy `--ui-scale` engine at 0.85–1.3. Capability, not demand. Renderer side:
[`frontend.md`](frontend.md) § UI Scale.

- **`electron.window.setZoomFactor(factor)` calls `webFrame.setZoomFactor` for the calling
  frame.** No app-level IPC channel is involved, so there is no handler, no channel constant, and no sender to
  validate — § "Sender-frame validation" below is about inbound handlers and does not apply. It
  still bumps the contract because it is a new shell capability the renderer probes for, which is
  the question that number answers. `main.ts` has no part in it.
- **The preload does not trust the renderer's clamp.** `src/preload/uiZoom.ts`
  (`sanitizeZoomFactor`, `createSetZoomFactor`) ignores any value that is not a finite number — a
  no-op, never a throw or a default — and clamps the rest to 0.5–2, because the main world may be
  remote-SPA code. The clamp also keeps `webFrame`'s own `<= 0` exception out of the main world.
  Its own module for the `audiocapRelay.ts` reason: inlined by the bundle, unit-testable without
  executing `contextBridge`.
- **What it grants, so it is neither oversold nor re-litigated:** the caller's OWN frame, inside a
  bounded range — no more than CSS `zoom` on its own document already allowed. Measured: the zoom
  does not reach a call pop-out (`desktop/scripts/pip-child-window-probe`, row P6 of the pop-out
  spec) or other windows opened later.

### `audiocap:interrupted` push

It does not raise `SPA_MIN_CONTRACT`: the renderer
feature-detects `typeof globalThis.electron?.audiocap?.onInterrupted === 'function'`, and a
shell without the push simply does not tell the user — the share keeps its video and its app
sound goes silent with no notice. Capability, not demand.

- **One main → renderer push, `audiocap:interrupted`.** Payload `{ generation: number,
  reason: ScreenAudioInterruptReason }`, where `reason` is the three-member union
  `'capture-interrupted' | 'child-crash' | 'protocol-fault'` (`shared/audiocapProtocol.ts`).
  It fires when a LIVE per-process capture ends without the user asking — a fault the tap
  latched mid-share, a child crash, or a protocol break after `started`. Sent to the main
  window only (`mainWindow.webContents.send`), and the child never chooses either field: main
  re-mints the object in `audiocapHost.ts`'s `retire()` from two values it owns — the
  session's `generation` and its own mapping of the cause to one of the three reasons. The
  child's only influence is WHICH of those three mechanisms describes its own capture
  ending, which it could already end by exiting or by sending a `fault`.
- **No sender-frame check, deliberately.** It is a push, like `audiocap:capability` — see
  § "Audiocap machine-capability push" above for the reasoning; it applies unchanged here and is not
  repeated.
- **The preload bridge copies fields, it does not forward them.** `audiocap.onInterrupted`
  (`preload/preload.ts`) validates the incoming payload against `isAudiocapInterrupted`
  (non-safe-integer or negative `generation` rejected; `reason` checked with
  `Object.hasOwn` against the closed anchor) and, on a pass, calls the renderer callback with
  a NEW `{ generation, reason }` object built from those two fields alone — never the
  original `data`. `onCapability` uses the same field-copy shape. Both `onCapability` and `onInterrupted` also flip a local `subscribed` flag to
  `false` on unsubscribe, because `ipcRenderer` is an `EventEmitter` and `removeListener`
  issued while an emit is already in progress does not remove the listener from that emit —
  the flag is what makes "nothing after `unsubscribe()` returns" true by construction.
- **Registered before `registerAudiocapIpc`, by construction.** `main.ts` calls
  `setAudiocapInterruptListener` and `setAudiocapPortSink` ABOVE the
  `registerAudiocapIpc(...)` call that installs the `audiocap:start` handler — the only way a
  capture can begin — so no later `await` can reorder them relative to it. Both setters only
  capture the late-bound `mainWindow` getter and guard `isDestroyed()`, so registering them
  first costs nothing. `desktop/tests/unit/main/main.test.ts` pins the order with
  `invocationCallOrder` across `setAudiocapInterruptListener`, `setAudiocapPortSink`, and
  `registerAudiocapIpc`.
- **`retire()` publishes at most once per live session, as its last step.** The publish
  decision (`interrupt !== null && session === live && hostState === 'capturing'`) is taken
  at entry, before the session is forgotten; the listener itself runs LAST — after the child
  is reaped and the start promise settled — inside a `try`/`catch` so a throwing listener
  cannot skip the reap or the settle. The crash path is the one exception to the reap: the
  fork-time `exit` listener sets `childExited` before it calls `retire`, and `retire` skips
  `reapChild` for a child that has already exited, so it neither kills nor reaps it. Every
  other cause, `error` included, reaps first, then settles, then publishes.
- **Renderer-side handling is documented in [`frontend.md`](frontend.md) § "Screen-share
  audio and source switching"** — this file's job is the wire contract, not the renderer
  response to it.

### SSO account linking can raise an MFA challenge

No channel is involved, and it does not raise `SPA_MIN_CONTRACT`. The `sso:completeLink`
result union (`SSOCompletionResult` in `shared/sso.ts`) has an `mfa_challenge` variant, and the existing `sso:completeMFA` finishes it.

- **Main holds the challenge.** When `complete-link` answers with `mfa_challenge_token`, main
  (`completeSSO` in `ipc/sso.ts`) parses it with `parseLinkChallenge`, stores `pendingMFA`
  under the reserved `CredentialOwner`, and returns the challenge with that owner. The refresh
  credential is minted only by `sso:completeMFA` and stays in main, as in § "SSO MFA custody
  and owner-bound admission".
- **A challenge that carries a session is refused AND ended.** A challenge with `access_token`,
  `refresh_token` or `session_id` in the body, a missing, empty or malformed `methods` list, an
  `X-Concord-Session-ID` header, or a `set-cookie` header returns `502 sso_session_rejected`,
  clears the reservation and stores no `pendingMFA`. `revokeRefusedSessions` then logs out the
  cookie-bound session by its ID and, with `revokeExplicitSession`, any bounded `access_token` or
  `refresh_token` in the body, whatever its `session_id`, because that session skipped MFA.
  Either token alone is enough: the server's logout selects the session from a refresh token, or
  from the bearer's claims. The same revoke runs when a completion or an SSO MFA verify returns
  tokens that fail strict parsing. A token over the length bound is not sent; server expiry covers
  it. The `set-cookie` check is defence in depth: `net.fetch` may not expose that header at all.
- **A challenge that lands after a cancel, a superseded credential or a newer sign-in** returns
  `409 sso_cancelled` and stores nothing, so the challenge token completes nothing.
- **Skew, recorded rather than closed.** An SPA older than this variant, running on a shell that has it, unwraps
  any non-error `sso:completeLink` result as tokens, so a link challenge reaches it as a success
  with no access token while main holds `pendingMFA`. No refresh material crosses, and the next
  sign-in or `sso:abandonReservation` retires the reservation. The window is the gap between a
  shell update and the remote SPA deploy, and the server must also send link challenges. Closing
  it needs the renderer to opt in on the payload, which is a signature change and a new contract.
- **Lockstep:** `ipc/sso.ts`, `ipcContract.ts`, `shared/sso.ts`,
  `renderer/services/system/ssoService.ts`, `components/Auth/SSOAccountLinkConfirm.tsx`, and their
  tests.

### Status-aware tray

It does not raise `SPA_MIN_CONTRACT`: the renderer
feature-detects `typeof globalThis.electron?.traySetStatus === 'function'`, and a shell without
it keeps its static Open/Quit tray. Capability, not demand.

- **One renderer → main invoke, `tray:setStatus`.** The payload is a `TrayStatusSnapshot`
  (`src/shared/trayStatus.ts`): every field is a boolean, a member of a frozen tuple, or an
  integer 0..99, so no field can carry free text that reaches a label, tooltip or `setTitle`.
  The handler (`src/main/ipc/trayStatus.ts`) refuses in this order, each refusal resolving
  `true`, except a rate-limit drop, which resolves `false` so `traySync` resends that
  snapshot after 100 ms: the sender check; a 20/s token
  bucket (one per connection); `firstInvalidField`, the exact-key guard (plain object, own keys exactly the expected
  set, data properties only, closed enums). A malformed snapshot is logged once per session
  with the field NAME only. `tray:setStatus` is
  `connection-bound`, so the registry admits only a bound primary main frame (a call pop-out is
  unbound and refused there). The handler keeps each connection's last accepted snapshot as that connection's own,
  and the tray renders only its SOURCE's: the bound owner's, sent at the generation
  `setTrayOwner` named, when one is named (nobody once that owner is stale), else the
  foreground connection's. A background connection's snapshot is kept, not refused: `traySync`
  sends only on change, so a refused one is never resent, and a switch to that connection would
  leave the previous connection's voice controls on the tray while its actions went to the new
  one. `refreshTray` re-renders after every input changes (an accepted snapshot, a reset hook,
  `setTrayOwner`, and the registry's `onForegroundChanged` / `onGenerationAdvanced`). The
  capture lease (`src/main/captureLease.ts`) names the owner: the lease holder while it holds
  the lease; with no owner the source is the foreground connection.
- **One main → renderer push, `tray:action`.** A closed-enum `TrayAction` (`set-muted`,
  `set-deafened`, `leave-voice`, `stop-share`, `set-presence`, `open-unread`); the preload
  re-validates it with the shared guard before the renderer sees it. Intents carry the target
  value, not a toggle. Open, Quit and the update actions stay in main and never cross the
  channel. An action goes to `trayActionTarget()`: the connection whose snapshot the tray
  shows — the foreground primary with no owner, or the capture-lease holder while it is the
  owner; none while the tray is neutral or its owner is stale. The renderer side is
  `services/system/traySync.ts` (snapshot builder) and `trayActionDispatcher.ts`.
- **Reset on a dead renderer.** `attachTrayResetHooks(contents, connectionId)` runs on every
  view and drops the tray to the neutral icon and the Open/Quit menu on a committed main-frame
  navigation (`did-navigate`, or a non-aborted main-frame `did-fail-load`),
  `render-process-gone`, `unresponsive` and `destroyed`, so voice controls never outlive their
  session. Each hook changes only its own connection's kept snapshot, so it moves the
  tray only while the tray shows that connection: a background view reloading, crashing,
  hanging or closing leaves the foreground connection's tray alone. A hang can end with the
  same session alive, so it only hides the snapshot and `responsive` shows it again; the other
  hooks forget it.
- **Sprites, not runtime compositing.** `main/trayVisual.ts` resolves a snapshot to one of 53
  frame keys plus a menu model; `main/trayScheduler.ts` owns the animation timers (none on
  Linux). The sprites are committed under `assets/tray/<mode>/` (`template`, `white`, `black`,
  `colour`) with `manifest.json` and `frames.json`. Regenerate them with
  `npm --prefix desktop run generate:tray-icons`, which also writes the review contact
  sheet to `assets/tray-sheet/` (deliberately outside `assets/tray`, so it is not shipped) and
  the Settings previews. The generator fails above 60 keys. `verify-packaged-app.mts
  tray-assets` reads the packaged copy of `desktop/assets/tray/manifest.json` back from the
  produced app's Resources directory and fails if a
  sprite the platform loads is missing or empty.
- **Dev-only forcing.** `globalThis.__concordTrayForce(snapshot)` exists only in DEV renderer
  builds and sends a synthetic snapshot through the real channel. Main adds ` [dev]` to the
  tooltip when `!app.isPackaged`.

### Connection context isolation (ADR-0051)

It does not raise `SPA_MIN_CONTRACT`: a renderer that
finds no `electron.connection` namespace runs the legacy single-connection path, and only a
bridge that answers `null` renders the fatal "connection unavailable" screen. Capability,
not demand. Spec: `docs/superpowers/specs/2026-11-09-86-connection-context-isolation-design.md`
§3.7, §3.9; decision record: `docs/adr/0051-connection-context-isolation.md`.

**Five channels.**

| Channel | Direction | Shape | Admission | Failure |
|---|---|---|---|---|
| `connection:whoAmI` | `sendSync`, once at preload evaluation | → `ConnectionIdentity \| null` | a bound primary **main frame** whose URL is allowed for its connection's kind | `null`; the preload caches it for the document's life |
| `connection:generation` | push | `{ connectionId, generation, reason }` | sent only to the record's own `webContents` | the preload delivers only a generation newer than the last one it saw, for its own `connectionId` and a known reason |
| `connection:create` | invoke | `origin` → `{ status: 'opened', serviceId } \| { status: 'rejected', reason }` | `app-global-mutate`; one create at a time | `untrusted-sender \| not-foreground \| invalid-origin \| declined \| busy \| limit \| service-id-collision` |
| `connection:activate` | invoke | `serviceId` → `boolean` | `app-global-mutate` | `false` |
| `connection:preferenceScope` | invoke | → `PreferenceScope \| null` | `connection-bound` (a bound primary; its own scope from the binding) | `null` for a refused sender and until the custody holds an account key; only `{ serviceId, accountKey }` ever crosses, never a path. The key is `hex16(sha256(compositeKey(serviceId, serverUserId)))`, from the optional `serverUserId` on `auth:storeRefreshToken` (bounded, control-free, never stored) or, on an SSO publish, main-derived from the issued access token's `user_id` claim or a restored `token-meta.json` `accountKey`; every credential clear drops it |

- **When a `document` generation advance fires.** A frame-initiated, main-frame
  navigation advances in `will-navigate`, and only if the navigation gate did not
  `preventDefault` it; a browser-initiated one (no `initiator`: `loadURL`, `reload()`) advances
  at `did-start-navigation`; both advance again at the commit (`shellWindow.ts`
  `installGenerationHooks`). Do not move the frame-initiated advance back to
  `did-start-navigation`: Electron emits it before `will-navigate`, so a link the gate cancels
  would stale every owner the live document holds and stop its app-audio share, SSO ceremony
  and tray. The listener must stay registered after the gate, which `web-contents-created`
  guarantees. See ADR-0051 § "A navigation the gate cancels advances nothing".
- **`whoAmI` is the one raw `ipcMain.on` left by design** (`src/main/ipc/connection.ts`, with a
  line-level ESLint disable and its rationale). `sendSync` needs `event.returnValue` in the same
  tick, which `registerIpc`'s refusal value cannot express. Its admission is
  `requireConnectionSender`, the same check `registerIpc` runs, and the handler always sets
  `returnValue`, because a `sendSync` with no reply blocks the renderer.
- **`create` re-checks after every await.** After the probe and again after the ceremony, the
  opener must still be a live primary at the generation it was admitted at (`untrusted-sender`
  otherwise) and still the foreground (`not-foreground`). After the ceremony, an origin another
  path opened meanwhile is activated and returned as `opened`, never registered or opened a
  second time. A declined ceremony commits no approval and registers no service. The order is:
  canonical origin (`new URL(x).origin === x`, http(s) only) → an already-open origin is
  activated → `busy` → `limit` → probe → ceremony token (`busy` when the budget is spent) →
  ceremony (dialog plus the provisional probe under `beginPendingApproval`) →
  `commitSelfHostedApproval` → `registerService` → `openConnectionView` → activate → the
  entry is appended to `connections.json` through `persistAddedConnections`, which merges by
  `serviceId` into the restored list and writes nothing while no list is seeded.
  `createWindow` seeds it with `initPersistedConnections` before the saas view opens:
  the saas renderer is interactive while its loader still awaits the SPA hash fetch,
  before `restorePersistedConnections` runs, and without the seed a create in that window
  is refused, then missing from the file at the next launch.
- **One create at a time, not one per origin.** Each probe starts an uncancellable
  `dns.lookup` on libuv's four-slot threadpool, so concurrent creates of different names would
  head-of-line-block main's credential IO, the same hazard `selfHosted:probeServer`'s
  single-flight guards. This is stricter than the spec's "single-flight per origin".
- **A thrown probe, ceremony or view open returns `declined`** with a fixed log line; an
  unreachable or non-Concord origin returns `invalid-origin`.

**Five admission classes** (`src/main/ipc/registry.ts`):

| Class | Admits | Refusal |
|---|---|---|
| `connection-bound` | any bound primary main frame, background included; the handler gets that connection's record, service and custody | `untrusted-sender` |
| `app-global-read` | any bound primary main frame; grants nothing per connection | `untrusted-sender` |
| `app-global-mutate` | the foreground connection's primary only | `untrusted-sender`, `not-foreground` |
| `saas-only` | the `saas` connection's primary only | `untrusted-sender`, `not-saas` |
| `exempt-low-stakes` | the foreground primary | silent `undefined`, no log |

`'primary'` is the only binding role. A call pop-out has no binding, so every class refuses it.

**The [X] and [-] choice follows the connection on screen.** Each view keeps its
settings in its own session's storage, so `window:setClientBehavior` is `connection-bound`
and `ipc/windowControls.ts` keeps one value per service; the close and minimize intercepts
read the foreground service's, else the default, the same shape as `tray:setStatus`. One
shared value would follow whichever connection wrote last, so [X] could quit the app while the
visible connection said close to tray. Each renderer pushes its stored value on rehydrate, so a
restart does not run on the default until the setting is touched.

**An OS deep link shows the saas connection.** Deep links are delivered to the saas
primary only (§3.7), and `layoutViews` hides every view but the foreground, so without a switch
a link opened while a self-hosted connection is in front reaches a hidden view and seems to do
nothing.
`handleInviteDeepLink` (`open-url`) and `handleInviteDeepLinksFromArgv` (`second-instance`
and the startup `process.argv`) therefore call `showSaasForDeepLink` (`shellWindow.ts`) after
`queueDeepLink`, only for a link that parsed: the saas view becomes the foreground through
`activateConnection`, so the switch is recorded in `connections.json` like any other.
`open-url` focuses the window only for such a link; `second-instance` focuses it for any
relaunch. Until the current window's `restorePersistedConnections` has chosen its
first view, the request is also kept for it, so a cold-start link (or one that arrived with no
window) makes restore show and record saas instead of the persisted foreground; restore
consumes it, and a later `activateConnection` of another connection retires it. With no live
saas connection nothing is shown and the link waits in the queue. Shell state
holds only that boolean, never a code, so `shellWindow.ts` imports no deep-link state. A
self-hosted view still never receives a link. Pinned by `tests/unit/main/shellWindow.test.ts`
(`showSaasForDeepLink (#86 C8)`) and `tests/unit/main/main.test.ts`.

**SSO sign-in starts are foreground-only and never supersede another connection.**
`sso:appleSignIn` and `sso:googleSignIn` are `app-global-mutate`: a start opens the system
browser and redeems with the embedded client secret, so a hidden view must not reach it. The
provider modules (`oauth/google/googleFlow.ts`, `oauth/apple/appleFlow.ts`) are single-flight
PROCESS-WIDE and cancel the active flow on every start, so `signIn` in `ipc/sso.ts` refuses,
before any custody effect, while `flowOwner[provider]` names ANOTHER connection; the same
connection may restart its own. A `disposed` advance cancels the owner's flow and clears its
slot, or the refusal would lock that provider until restart. Do not "simplify" the refusal into
a supersede. `sso:appleCancel` / `sso:googleCancel` stay `connection-bound` and owner-only. Pinned by `tests/unit/main/ipc/ssoCrossConnection.test.ts`, which runs the real
flow modules; see ADR-0051 § "Accepted security findings and their fixes".

**SPA self-heal acts only on evidence from the saas view itself.** Self-heal reloads
the saas view and, on its second trigger, loads the bundled app there and calls
`setRemoteSpaState(null)`. The replaced document also ends that connection's pop-outs (generation
reason `document`, § "Call pop-out window"). A
`did-fail-load` describes ITS OWN contents only, so the global `web-contents-created` listener in
`main.ts` calls `handleDidFailLoad` only when `isLiveSaasPrimary(contents)` (`boundRecordFor`:
the live saas record's own primary, never a self-hosted view or an unbound contents such as a
pop-out). As
defence in depth `attemptSelfHeal` takes the `requester` (`contents`, or `event.sender` for
`spa:requestSelfHeal`) and returns `noop` unless it IS the saas view it would recover, checked
before the in-flight join so a refusal cannot take the slot; the view checked is the view
recovered (one lookup). The filter in `spaSelfHealMainFrame.ts` is main-frame only: a subframe
`did-fail-load` at `<baseDir>assets/` could only come from a document framing the SPA origin
(for example, a self-hosted page's `<iframe src="https://spa.concordvoice.chat/assets/x.js">`,
refused by CSP / `X-Frame-Options` and reported on the ATTACKER's contents), and chunk failures
reach self-heal through `spa:requestSelfHeal` instead. Do not restore the subframe branch, and do
not key the gate on the URL. Pinned by `main.test.ts` § "RT3", `spaSelfHeal.test.ts` (requester
refusal) and `spaSelfHealMainFrame.test.ts`.

**The `registerIpc` rule.** `registerIpc(channel, class, handler, opts)` is the only sanctioned
`ipcMain` caller. It throws, registering nothing, for a channel absent from `CHANNEL_CLASSES`
(`src/main/ipc/channelClassification.ts`), for a class that differs from the table's, and for a
channel already registered. Admission is synchronous: the wrapper reads `event.senderFrame`,
resolves the binding and calls the handler in the same tick, and `registry.ts` must contain no
`await` (the registry suite greps it). A refused `handle` returns `opts.refusal(reason)` or
`{ status: 'rejected', reason }`. An ESLint `no-restricted-syntax` selector in the `src/main/**`
block bans raw `ipcMain.handle|on|once|handleOnce` outside `registry.ts`. Every `src/main`
registration goes through `registerIpc`, with no transitional exemption list
(`tests/unit/main/ipc/migrationExitCriteria.test.ts`), and `tests/unit/main/ipc/channelClassification.test.ts` requires every classified channel to be
registered through `registerIpc` and no raw registration outside the registry. `connection:whoAmI` stays the one raw `ipcMain.on`, with its line-level disable. Changing a row of the table is a
security decision, because a wider class lets a background or self-hosted connection reach the
channel.

**Three CAS domains, one per question.** They are not interchangeable, and none of them is an
authorisation token by itself.

| Tag | Owner | Scope | Advances on | Answers |
|---|---|---|---|---|
| `CredentialOwner` | main, per custody instance (`tokenManager` closure) | one service's stored refresh credential | a credential mint or clear; NOT on refresh rotation | "is this still the credential lifecycle that continuation started in?" Owner numbers can collide across custodies |
| `Generation` | main, per connection (`connectionRegistry`) | one connection's live document and credential lifecycle | `document`, `renderer-gone`, `credential-start`, `credential-end`, `disposed` | "is this `ConnectionRef` still current?" (`isOwnerCurrent`, `sendToConnection`) |
| `authGeneration` | the renderer, per document | that document's login/restore lifecycle | a replacement lifecycle or clear; not a refresh | "is this renderer continuation still current?" (§ IPC auth lineage and credential custody) |

### Capture lease (ADR-0052)

It does not raise `SPA_MIN_CONTRACT`: the renderer
feature-detects `typeof globalThis.electron?.capture?.acquire === 'function'`, and a shell
without it keeps the unleased behaviour. Capability, not demand. Decision record:
`docs/adr/0052-exclusive-capture-lease.md`. Spec:
`docs/superpowers/specs/2026-11-09-87-capture-lease-and-resource-budgets-design.md` §3.2, §3.9.

**Four channels.** Both invokes register in `src/main/ipc/capture.ts` (`registerCaptureIpc`);
the lease itself is `src/main/captureLease.ts`.

| Channel | Direction | Shape | Admission | Failure |
|---|---|---|---|---|
| `capture:acquire` | invoke | `{ intent: CaptureIntent }` → `CaptureAcquireResult` | `connection-bound` (a bound primary main frame); a fresh acquire and the ceremony are foreground-only inside the lease | `rejected` with a `CaptureRejectReason`; malformed input → `untrusted-sender` |
| `capture:release` | invoke | `{ intent: CaptureIntent }` → `boolean` | `connection-bound`; the lease also requires `requireOwner` on the holder binding | `false` |
| `capture:lease` | push | `CaptureLeaseState` `{ held, mine }` | the holder, the foreground primary, and the connection whose own lease just ended (once) | the preload drops a malformed push |
| `capture:leaseRevoked` | push | `CaptureLeaseRevoked` `{ reason: 'moved' \| 'backgrounded' }` | the holder only, through `sendToConnection` | a no-op when the ref is stale |

- **The acquire refusal is explicit.** `registerIpc`'s default refusal is
  `{ status: 'rejected', reason: SenderRefusal }`, and `wrong-owner`, `not-saas` and
  `not-primary` are not `CaptureRejectReason`s, so the preload's exact-key guard would drop
  that reply. `captureAcquireRefusal` keeps `not-foreground` and maps every other value,
  an unknown one included, to `untrusted-sender`. A refused release is `false`.
  `connection-bound` admission refuses only `untrusted-sender` (a call pop-out has no binding, so
  it is refused that way), but the mapping covers the whole type.
- **The bridge.** `electron.capture.{acquire, release, onLeaseChanged, onLeaseRevoked}`. The
  invokes forward a fresh `{ intent }` and nothing else. Both pushes are validated with the
  shared exact-key guards (`src/shared/captureLease.ts`, import-free) and then copied, so a
  callback never receives `data`. A module-scope listener registered at preload evaluation
  keeps the LAST VALIDATED `capture:lease` state, and `onLeaseChanged` replays it
  synchronously to every new subscriber, a fresh copy each time, until a newer valid push
  supersedes it: main pushes to a view the moment it becomes foreground, often before the SPA
  has subscribed. A malformed push never supersedes. `onLeaseRevoked` does
  not replay: a revocation instructs the document it was sent to at that moment. Both
  unsubscribe functions disarm a local `subscribed` flag and remove the `ipcRenderer`
  listener (the `onTrayAction` reasoning). The preload still imports only `electron` at run
  time (`tests/integration/preload-sandbox-contract.test.ts`).
- **The lease rules.** Exclusive: one holder at a time, across every connection. A FRESH
  acquire is admitted only from the foreground primary; the holder may re-acquire from
  anywhere, since it already holds. A holder carries a claims set (`voice-join`,
  `device-test`); a release drops one claim and the lease frees when none is left. A HELD
  lease asked for by another foreground connection goes through the native consent ceremony;
  on Join the holder is sent `capture:leaseRevoked { reason: 'moved' }` and must ack with a
  release within `HANDOFF_ACK_TIMEOUT_MS` (5 s) — any release from that document is the ack.
- **Ack or crash, never a bare `reload()`.** A holder that does not ack is ended with
  `webContents.forcefullyCrashRenderer()`, and the reload is issued from the
  `render-process-gone` listener (`crashAndReloadRenderer`). Measured on macOS
  (`desktop/spikes/capture-gate/results/macos-arm64.md`, row 4): `reload()` alone does not end
  the tracks of a document with sticky user activation (its `beforeunload` veto holds), and a
  `reload()` in the same task as the crash reaches the dying renderer and is lost, leaving the
  view crashed. The crash is asynchronous, so the reload must follow the
  event. Windows and Linux are NOT MEASURED for the lost same-task reload.
- **The legacy gate (§5.2).** An SPA older than the capture lease never calls
  `capture:acquire`, so `legacyAcquire` grants it an implicit `voice-join` lease from the
  permission REQUEST handler when the lease is free, no handoff is pending, the requester is
  the current foreground primary main frame, its document has not shown itself lease-aware
  (any acquire or release marks it), and the service's media capability is not `false`. A
  legacy holder never releases; a generation advance frees it. It logs the fixed marker
  `[capture] legacy implicit lease`. `CAPTURE_CHECK_POLICY = 'bound-primary-main-frame'`
  (`desktop/src/main/capturePolicy.ts`): a permission CHECK answers for any current bound
  primary main frame, and the legacy gate is kept. That choice rests on the capture-gate spike
  (row 1) passing; if it fails on a platform, the policy becomes `'holder'` and the legacy gate
  is dropped.
- **Changed semantics, no shape change.** `media:getDesktopSources` returns `[]` to a
  non-holder; `audiocap:start` admits only the holder; `tray:setStatus` is stored per connection and applied for the displayed one, and
  `tray:action` routes to the displayed connection; `permission:changed` also goes to the
  holder; `sso:startLoopback` supersedes, one loopback per connection (the cross-connection
  port refusal belongs to connection isolation).
- **`mainResourceCounts()`** (`src/main/mainResourceCounts.ts`) is a read-only view for tests
  and the churn budgets: `{ captureHolder, handoffPending, loopbacks, traySnapshots,
  audiocapCapture }`, each read from the map that owns it, each at most
  `MAX_LIVE_CONNECTIONS`. There is no second ledger to drift.

### Billing launcher

It does not raise `SPA_MIN_CONTRACT`: the renderer
feature-detects `typeof globalThis.electron?.openBilling === 'function'`, and a shell without
it gets no paid controls; there is no OS-browser fallback (spec R41). Capability, not demand.

- **One renderer → main invoke, `billing:open`.** Request `{ kind: 'checkout' | 'portal', url }`;
  reply `{ result }`, one of `success`, `cancel`, `already_subscribed`, `returned`, `closed`,
  `load_failed` or `busy`. The handler (`src/main/ipc/billing.ts`) checks the sender first (`billing:open` is
  `saas-only`, so only the `saas` connection's bound primary main frame is admitted, by
  `requireSaasPrimary`, and a refused sender rejects the invoke), then that the saas connection
  is the FOREGROUND one (the sheet is a modal child over the shared shell, so a hidden saas view behind a
  self-hosted connection must not raise payment UI over the one on screen; the check runs in the
  admission tick, `openBillingWindow` builds its window synchronously, and no `await` may come
  between them; a refusal rejects with the same `untrusted sender` error, and an unbound call
  pop-out is refused), then `validateBillingUrl`: https, no userinfo, no port, and a host
  that is EXACTLY the account's Stripe custom domain `pay.concordvoice.com`, which serves both
  Checkout and the Portal. The `stripe.com` hosts are refused (a product decision), so removing the
  custom domain in Stripe needs a launcher change and a shell release first. There is no path
  check, because a path would not bind the merchant.
- **The window.** `openBillingWindow` (`src/main/billing/billingWindow.ts`) opens a modal child
  `BaseWindow` with one `WebContentsView`: no preload, `sandbox`, `contextIsolation`, an
  in-memory `billing` partition cleared on close (a failed wipe moves later launches to a fresh
  partition), every permission refused, downloads and
  `window.open` sent to the OS browser (https only). The main frame may navigate only to
  `ALLOWED_NAV_HOSTS` (`pay.concordvoice.com`, and `hooks.stripe.com`, which runs 3DS);
  subframes are not gated, so an issuer's challenge page loads. A blocked host is
  logged by hostname. Widen the list only from a host that log names. Stripe's redirect to
  `https://concordvoice.com/billing/return` is cancelled before it loads and mapped to the
  result. One window at a time: a second call focuses it and resolves `busy`. Cmd/Ctrl+W closes;
  Escape is deliberately not bound.
- **The WeakSet ordering is load-bearing.** The global `web-contents-created` gate in `main.ts`
  externalizes every off-origin navigation, which would send Stripe to the system browser.
  `isBillingWebContents(contents)` is therefore the first check in its `will-navigate`
  callback, and the view joins the set before `loadURL`. Adding the view after `loadURL`, or
  moving the check below another one, hands the first navigation to the global gate.
- **Residual risk, accepted.** A compromised renderer can open any merchant's hosted Stripe page
  in the sheet, because the host check cannot bind the merchant. That is subsumed by full
  renderer control, which can already show any page it likes, and the window title shows only
  the host. See § "Accepted risk: in-renderer compromise".

### Refresh challenge carries WebAuthn options

It does not raise `SPA_MIN_CONTRACT`: the field is optional, and a shell without it omits it,
which leaves the refresh challenge without a security key. Capability, not demand.

- **`RefreshResult.mfaWebauthnOptions`.** `tokenManager.tryParseMfaChallenge` copies the
  server's `webauthn_options` from a `suspicious_session_mfa` or `mfa_upgrade_required` 403
  onto the `auth:refreshToken` result, unparsed (`unknown`). The control plane sends it
  (`buildMFAChallengeResponse`); if main drops it, the challenge modal cannot offer the
  security key the server challenged for.
- **`RefreshResult.mfaApiBase`.** The API base main refreshed against, set beside the options.
  `handleMfaChallengeIfNeeded` opens the challenge only when its origin equals `getApiBase()`:
  the modal sends its proof to the renderer's server, so a challenge from any other server is
  not offered. A shell without the field offers no security key at this challenge.
- **The renderer parses, main does not.** `apiClient.handleMfaChallengeIfNeeded` (refresh),
  `useSSOFlow` (SSO, whose result already carried `webauthnOptions`) and Login all pass the
  raw value through `webauthnOptionsOrNull` (`utils/webauthnOptions.ts`) and drop `webauthn`
  from the methods with `methodsForOptions` when no usable options are left. Missing or
  malformed options become `null`: the challenge still opens with its other methods, where a
  throw would abort the refresh or the SSO sign-in. Login alone fails the sign-in when the
  security key was the only method, rather than open on an empty pane.
- **`RefreshResult.mfaDefaultMethod`.** The server's advisory `default_method`,
  the factor the account used most recently, also on the SSO challenge result as
  `defaultMethod`. Both producers pass it to `showChallenge`, and the modal opens on it with
  `pickDefaultMethod` when the challenge offers it, else on the strongest method. Main keeps
  only strings in the refresh challenge's method lists, and `methodsForOptions` does the same
  in the renderer for older shells, so a malformed list cannot throw.
- **The rpId is bound to the server the proof goes to.** Every server shares one
  renderer origin, so the browser's own rpId check cannot tell them apart, and a server could
  name another server's relying party and relay the assertion. `rpId` is therefore required and
  must equal the receiving API host exactly (`rpIdBelongsTo`). A parent domain is not enough,
  because a delegated or compromised subdomain could claim its parent's relying party; the one
  exception is the official service, `api.concordvoice.chat` → `concordvoice.chat`, a built-in
  mapping (a developer decision). A self-hosted server whose rpId is the parent of
  its API host (the `deploy.env.example` layout, `WEBAUTHN_RP_ID=${DOMAIN}` with the API on
  `api.${DOMAIN}`) therefore offers no security key at these challenges until a server can
  prove such a mapping. Each caller passes the base its proof goes to: `getApiBase()` for
  refresh, `serverSelection.apiBase` for SSO, the request's selection for Login. Options that
  fail the check are treated like malformed ones. Step-up begin applies the same check and fails
  the step-up instead (see [`frontend.md`](frontend.md) § "Begin's rpId must be the relying
  party of the server the proof goes to").
- **A refused assertion spends the ceremony.** The server consumes its stored ceremony when it
  judges an assertion, so after `/auth/mfa/verify` refuses one, `MFAChallengeModal` shows the
  server's reason and asks the user to cancel and try again, instead of leaving `WebAuthnPrompt`
  waiting on a ceremony that can no longer pass. A new challenge offers the prompt again.

### Security-key window

It does not raise `SPA_MIN_CONTRACT`: the renderer feature-detects
`globalThis.electron?.webauthn`, and a shell without it keeps Chromium's refusal on the bundled
renderer. Capability, not demand.

Chromium runs WebAuthn only on https and localhost documents, so `app://concord` and
`spa-cache://concord` can never start a ceremony. On those origins
`renderer/utils/webauthnCeremony.ts` sends it to main, and every other page stays native. Start
every ceremony through `createCredential` there, or `getAssertion` in `webauthnOptions.ts`, and
never through a bare `navigator.credentials` call, which works in dev and fails in a release.

| Channel | Shape | Admission |
|---|---|---|
| `webauthn:ceremony` | `WebAuthnCeremonyRequest` → `WebAuthnCeremonyResult` (`src/shared/webauthnCeremony.ts`) | `app-global-mutate`; holds the `modalMutex` slot |
| `webauthn:cancel` | → nothing | `connection-bound`; only the owner's window closes |

- **Main picks the relying party.** `ceremonyTargetFor` (`src/main/webauthnCeremony.ts`) derives
  it from the sender's own service: the official API maps to `https://spa.concordvoice.chat` with
  `concordvoice.chat`, any other https server is its own origin and host, and an http server is
  refused. Options that name another relying party are refused, so a server cannot relay an
  assertion, for registration too. This repeats the renderer's `rpIdBelongsTo`; change both. The
  match is exact: Chromium asks a host for its related origins when the case differs.
- **It shares the one-modal slot with main's consent dialogs, the billing sheet and the image Save
  dialog** (`modalMutex.ts`, ADR 0052 R13). Its owner can close it at will, so over one of them it would
  pass the user's click through to the button below. A window opens at most 8 times a minute.
- **The page contacts no server.** It is a constant loaded with `baseURLForDataURL`, which gives it
  the https origin with no request. Its CSP allows only its inline style, and the
  navigation gate fails closed on it because it is bound to no connection. Never register an
  `https` protocol handler for this: it would intercept the whole session's traffic.
- **It runs on the service's own session, never a private partition.** Electron keys Touch ID
  credentials to the session that made them, so another partition would lose every enrolled one.
- **It closes with its owner:** on a reload, a lost renderer, a disposed connection or a change of
  the connection on screen. A credential generation change does not close it, because sign-in
  itself causes one.
- **`elapsedMs` times the authenticator, not the window,** because `getAssertion`'s Touch ID retry
  depends on it. It is `null` unless the authenticator call itself failed (the window was cancelled
  or closed, the app ended it, or main refused it), and a null is never retried.
- Measured with a virtual authenticator on Linux by `desktop/scripts/webauthn-window-probe` (see
  frontend.md § "Platform-behavior register"). Windows Hello, Touch ID and a hardware key in
  this window are NOT MEASURED.

### Touch ID must not shadow security keys

A signed macOS build enables Electron's Touch ID authenticator, which fails any assertion it holds no
credential for before a security key can answer. Every assertion therefore goes through
`getAssertion` (`renderer/utils/webauthnOptions.ts`), never a bare `navigator.credentials.get`.
Its retry drops credentials only Touch ID or a phone can hold, and runs on every platform.
Delete its retry once Electron checks for a matching credential before dispatch, as Chrome does.

### GPU list on `gpu:getInfo`

It does not raise `SPA_MIN_CONTRACT`: the reply carries an
optional `gpus: GpuDeviceSummary[]` (`src/shared/gpuInfo.ts`), and the renderer's `toGpuRows`
(`components/Settings/gpuRows.ts`) also reads an older `{vendor, device}` reply. Capability, not
demand. The channel stays `app-global-read` and keeps its low-stakes exception below.

- **The vendor comes from the PCI vendor id, never `driverVendor`.** Chromium reports
  `driverVendor` as "ANGLE" on macOS and Windows, so it must never be shown as the vendor. The
  model comes from `deviceString`. The summariser removes:
  - the `ANGLE (vendor, renderer, version)` wrapper;
  - the ANGLE-Vulkan and Mesa Zink `Vulkan <version> (…)` wrapper;
  - the Direct3D shader suffix (`Direct3D11`, `Direct3D9Ex`, …);
  - every `(0x…)` PCI id;
  - Mesa driver tuples such as `(radeonsi, navi31, LLVM …, DRM …)`;
  - Vulkan driver ids such as `(MESA_RADV)`;
  - a leading "Mesa";
  - the vendor word, because the badge already shows it.

  **A model that still contains any of these after cleaning is blank:** a PCI id (`0x` and two or
  more hex digits), a dotted version number, a libpci-style placeholder ("Device" and exactly four
  hex digits, such as `Device 2684`) or a revision ("rev" and two hex digits, such as `rev c8`).
  The match ignores case. `ID_OR_VERSION` in `src/main/gpuInfo.ts` is an alternation of
  fixed-length branches. An unknown string format therefore cannot carry an id, a revision or a
  version out of main. When the ANGLE vendor and the PCI vendor disagree, the model is blank rather than another
  vendor's name. Chromium 156 sends no `driverDescription`; never fall back to a "Device 0x…"
  model. The string formats are fixtures in
  `tests/unit/main/gpuInfo.test.ts`. Only the macOS Metal string was measured on hardware; the
  Windows and Linux fixtures are not measured.
- **Only four fields per adapter cross the boundary:** `vendorKey`, `vendorLabel` (a word mark, or
  "GPU" for an unknown vendor), `model` (at most 96 code points) and `inUse`. Both main and the
  renderer replace control, format, invisible (`Default_Ignorable_Code_Point`), unpaired-surrogate
  and line/paragraph-separator characters with a space. The word marks (`VENDOR_LABELS`, where
  `other` is "GPU") and that character class (`UNSAFE_TEXT`) live once in the import-free
  `src/shared/gpuInfo.ts`, and `src/main/gpuInfo.ts` and `components/Settings/gpuRows.ts` import
  both. `UNSAFE_TEXT` carries the `g` flag, so use it only with `String.replace`, never `.test`:
  `lastIndex` would carry from one call into the next. PCI ids, revision, subsystem id, driver
  version and raw strings never cross. `gpuDevice` is read once, at most 32 raw entries and 256
  encode profiles are examined, and the reply holds at most 8 adapters.
- **Software, virtual and non-GPU adapters are dropped** (Microsoft Basic Render Driver, VMware,
  virtio, VirtualBox, Parallels, QEMU, Xen, SwANGLE, AMD's chipset id 0x1022). No real adapter
  replies `{vendor: 'No hardware detected', device: '', gpus: []}`. Windows NPUs are DXCore-only and
  Chromium reads DXGI adapters, so they do not reach `gpuDevice` (reasoned from source, NOT
  MEASURED on hardware).
- **`inUse` is Chromium's `active` flag, nothing more.** It marks the adapter Chromium's GPU process
  uses. It does not say which GPU encodes video: VideoToolbox and Media Foundation choose the
  encoder themselves, which is why Settings lists GPUs without a picker and footnotes that the OS
  chooses. See the Platform-behavior register row in [`frontend.md`](frontend.md).
- **A rejected read replies `null`.** With hardware acceleration off, `getGPUInfo('complete')`
  rejects ("GPU access not allowed"; measured on Electron 45.4.1 / macOS arm64), and Settings shows
  the hardware-acceleration-off line instead of "Couldn't read graphics hardware information".
- **Order:** darwin and win32 keep Chromium's order; elsewhere entries sort by vendor, then model,
  unknown vendors last. At most 8 entries, always including the in-use one.

### Linux PipeWire app-audio enumeration and token-bound start

It does not raise `SPA_MIN_CONTRACT`: the renderer feature-detects
`globalThis.electron?.audiocap?.listTargets`, so shells without it keep video-only on Linux.

- **`audiocap:listTargets`** is classified `app-global-mutate` (foreground primary + capture-lease
  holder only, matching `media:getDesktopSources` and `audiocap:start`). Enumeration runs exclusively
  inside a dedicated short-lived `audiocapChild` `utilityProcess` (never in main), and main mints
  opaque 128-bit hex tokens mapped to PipeWire `client.serial` values. The renderer receives only
  `{ token, label, unverifiedIdentity }` — never PIDs, PipeWire client serials, or node IDs.
- **`audiocap:start`** accepts an optional `audioTargetToken`. On Linux, `audioTargetToken` is
  required for both `window:` and `screen:` shares (Linux never falls back to system loopback); main
  verifies the token belongs to the caller's current connection and generation, re-verifies after
  `desktopCapturer.getSources`, and passes `targetClientSerial` to `audiocapChild`. Minted tokens
  are cleared on next enumeration, `revokeAudiocapShare`, and connection generation advance (kept
  across graceful `audiocap:stop` so mid-share source switch and off/on audio toggle reuse the
  owner's current token).

### Call pop-out window (ADR-0053)

The call pop-out is a display-only child window of the connection's own renderer. It does not
raise `SPA_MIN_CONTRACT` (19 at the time, with `IPC_CONTRACT_VERSION` 44): the renderer
feature-detects `typeof globalThis.electron?.pip?.setAlwaysOnTop === 'function'`, and an older
shell denies the `window.open` anyway. Capability, not demand. Decision record:
`docs/adr/0053-call-popout-child-window.md`. Spec:
`docs/superpowers/specs/2026-12-23-pip-call-popout-design.md` §3.2–§3.4, §3.7. Renderer half:
[`frontend.md`](frontend.md) § "Call pop-out". Engine proof:
`desktop/scripts/pip-child-window-probe`.

- **One allowed `window.open` shape.** The page calls `window.open('', 'concord-pip:<id>')`, which
  reaches the opener's `setWindowOpenHandler` (`connectionSession.ts`) as `about:blank`. The open
  is allowed only when ALL five checks hold, in the same tick:
  1. `url === 'about:blank'`;
  2. `frameName` is `concord-pip:` plus an id that passes `isPipId` and is `call`, or `screen-`
     plus at least one character;
  3. `mayExternalize(contents, deps)`: the bound, live primary of the foreground connection, so a
     hidden view cannot raise an always-on-top window;
  4. the opener's main-frame URL passes `isPermittedFrameUrlForKind` for its service kind.
     `mayExternalize` does not test the document's URL, and `registerIpc` does, so without this
     check the path is weaker than an `app-global-mutate` channel;
  5. the caps and the rate pass (`pipOpenPolicy.ts`): 12 windows per process, 6 per connection, 8
     opens per 3 seconds per connection.

  Before check 5 spends an open from the rate, main also refuses every pop-out while the app is
  quitting or while a modal holds the `modalMutex` slot (`admitCallPopout`).

  Put no `await` between the checks and the returned decision. Every other `window.open` keeps the
  denied path (§ "External-link scheme policy"). A refusal reaches the page as `null`.
- **No arming IPC.** Do not add one: a compromised main frame can call it as easily as
  `window.open`, a stale document can call neither, and the creation guard catches a subframe.
- **The creation guard runs before the window is shown or recorded.** Inside `createWindow`
  (`src/main/callPopoutWindows.ts`), `child.webContents.opener` must be non-null with the same
  `frameTreeNodeId` as the opener's `mainFrame`, and the child's session must be the service's.
  This refuses a subframe and a `noopener` call, which the handler cannot see. The opener's
  connection must also still be the foreground one: the handler checked that a moment earlier, and
  a connection disposed or switched away in between would get a window that nothing ends. On
  failure do not show or record the window, return the guest `webContents`, `destroy()` it on a
  later tick, and leave any live window with that id alone.
- **Never spread `options` into the window.** The page's `features` string fills them. Build the
  window with `show: false` from main's own options, and take only the guest `webContents` and
  `webPreferences` from what Electron passes. Set `sandbox: true`, `contextIsolation: true`,
  `nodeIntegration: false` and `webviewTag: false` over those preferences: Electron already copies
  them from the opener, and the window must not depend on that. Set `disableDialogs: true` there too:
  `alert()` or `confirm()` on a pop-out opens a native dialog that the pop-out owns, and closing it
  gives the pop-out the keyboard. Electron does not copy this one from the opener, so nothing else
  sets it (probe header item 17, spec row P28). Keep `fullscreenable`, `maximizable` and `minimizable` false: a
  minimized window with no taskbar entry cannot be found again. Also call `setMaximizable(false)`
  right after creation, and keep that call: macOS ignores the constructor option (measured by hand on
  macOS 27.2.1 with Electron 45.7.0; probe header item 16, spec row P26).
- **At creation: not shown while a modal holds the slot (next rule), else `show()` only while the
  shell window is focused, `showInactive()` otherwise.** A pop-out opened while the shell is hidden
  to the tray, behind another app or behind a focused pop-out must not take the keyboard from there. `app:focusWindow` never shows a hidden shell, so an unconditional `show()`
  would give the page in front a new way to take the keyboard from another app (spec §3.3, row P29).
  Electron's typings mark `showInactive()` as not supported on Wayland, and what it does in a native
  Wayland session is NOT MEASURED. Neither this rule nor `disableDialogs` covers `print()`, which
  still opens the system print dialog over the pop-out: accepted, spec §4.3 residual 8.
- **A pop-out never covers a modal that holds the `modalMutex` slot.** While the slot is held, main
  hides every recorded pop-out and admits no new one. One created after admission, while the slot is
  held, is recorded but not shown until the modal ends. The release shows them again synchronously
  with `showInactive()`, never `show()`, so the end of a modal does not give a pop-out the keyboard
  (probe header item 20, spec row P32).
  - **Any new main-owned dialog must take the slot** (`tryAcquireModal`), and any new path that shows
    a pop-out must check `modalInFlight()` first. Without either, a pinned pop-out can cover the
    dialog. Accepted exceptions: spec §4.3 residuals 9 to 11.
  - **Do not add an `isVisible()` test to `suspendPopouts`.** It can be `false` for a live window (an
    app hidden on macOS), and that pop-out would then not be hidden for the modal.
  - **The hide waits one microtask and runs only if the slot is still held.** A caller that takes the
    slot and frees it in the same task (its budget was spent) raised no dialog, so nothing is hidden
    for it. A dialog raised in that task cannot take input before the microtask runs.
- **The child stays unbound. Never pass it to `bindSender`**, and give it no registry entry. The
  global `web-contents-created` gate then refuses its navigation, its `window.open` and its
  permission requests, and the registry refuses every bridge call that arrives from it. Do not
  rely on the preload bridge being absent there.
- **A pop-out may not download.** Its page can start a download in the pop-out's document with no
  click, and Electron's default then opens the system Save dialog. The session's `will-download`
  names the pop-out's webContents, not the opener's (measured on Linux, Electron 45.7.0; probe header
  item 19, spec row P31). The listener in `registerPermissionHandlers` (`connectionSession.ts`)
  cancels a download whose webContents has no binding, before any dialog. A bound connection view's
  own downloads (attachments, backup codes, recovery key) are unchanged, and a download with no
  webContents is not cancelled. Binding a pop-out would turn this off.
- **Main owns the bounds.** Veto `content-bounds-updated`, so the page cannot move or size its
  window. The page reads wrong geometry, so main keeps the memory, and clamps every open to a display
  work area. Listen to `move` and `resize`: `moved` and `resized` do not fire on Linux. With no
  remembered bounds a pop-out opens at the bottom right of the shell's display, and moves once to the
  left of a live pop-out it would overlap; a remembered spot does not, because the user chose it. From
  either start, a top-left corner identical to another live pop-out's steps 24 px away (`placeBounds`,
  spec §3.3).
- **Remember the bounds to ask for, never the bounds a window reports.** `lastBounds` holds them per
  kind, in memory, for the app session. On `move` and `resize` main stores asked + (reported now −
  reported at build). For width and height a change of one pixel or less is not counted, and the
  result is never below the kind's minimum size. Each live pop-out keeps the same value as `spot`, and
  `placeBounds` compares spots, not reported bounds, so the identical-corner rule still matches when
  the two differ. At fractional display scaling a frameless window reports itself a few pixels larger
  than it was asked for, and an outside move can change the reported size by one pixel (measured on
  Windows and Linux; spec §6.5). Do not restore `lastBounds.set(kind, window.getBounds())`: the
  pop-out then grows on every reopen. Probe header item 18 (spec row P30) cannot fail at a
  whole-number scale, and CI runners run at scale 1, so a green CI run does not prove this rule. Run
  the probe with `--force-device-scale-factor=1.5` after the path.
- **Windows are keyed `<connectionId>:<id>`**, and every lookup builds the key from the SENDER's own
  connection, so another connection's window is exactly an absent one. The key is unambiguous
  because neither half can contain `:` (connection ids are base64url; ids pass `isPipId`). A
  `closed` handler removes the entry only if it still points at its own window.
- **Two bridge methods, on `electron.pip`.** Both channels take an exact-key payload and answer
  `false` when refused.

  | Method | Channel | Class | Payload | `true` when |
  |---|---|---|---|---|
  | `setAlwaysOnTop(id, flag)` | `pip:setAlwaysOnTop` | `connection-bound` | `{ id, flag }`, `isPipId(id)`, boolean `flag` | applied; `false` for a pin on native Wayland |
  | `returnToCall(id)` | `pip:return` | `app-global-mutate` | `{ id }`, `id === 'call'` | the shell is shown and focused |

- **`pip:return` never switches connections.** It is `app-global-mutate`, like `app:focusWindow`, so
  the registry refuses a background connection before the handler runs. The handler checks the
  payload, that the sender owns a live call pop-out and that the shell window exists, then restores,
  shows and focuses the shell. Unlike `app:focusWindow`, which only restores and focuses,
  `pip:return` also shows a shell window that is hidden to the tray, because Return to call must work
  when the main window was closed to the tray; being in front is still required, and it still never
  switches connections. Being in front grants the `app-global-mutate` channels, and main
  cannot tell a click on Return from any other input to the pop-out, because the page draws
  everything in that window. So do not admit a background connection on the strength of input to its
  pop-out or of `isFocused()`. With another connection in front the pop-out stays open and shows the
  refusal text, and the user selects the connection in the main window.
- **DevTools gate and menu.** On `devtools-opened`, close it unless `!app.isPackaged ||
  readDeveloperModePref()`: the default menu applies to a focused pop-out, and DevTools there is a
  console in the app's own process. Packaged Windows and Linux call `removeMenu()` and add Ctrl+W
  through `before-input-event`, because removing the menu removes that accelerator. macOS keeps
  the default menu; its Reload and Close items reach the opener as `pagehide`.
- **A close the user asks for always ends the window.** Ctrl+W, the macOS Close item and the OS
  ask the page first, and the page can hold that with `beforeunload` or be too busy to answer. A
  pop-out has no frame, so nothing else closes one that its page will not close. On the window's
  `close` event main waits 1000 ms and then `destroy()`s the window if it is still there.
- **Teardown is main's.** Destroy a connection's pop-outs on generation reasons `document`,
  `renderer-gone` and `disposed`, never on credential reasons: the same document and call are
  still running. `disposed` also clears the open-rate history. Do not destroy a pop-out on
  `did-start-navigation`: creating one produces the same event as a reload. Main sends no opened
  or closed message. For quit see § "Window quit lifecycle".
- **Never log a user id, window name or stream label.** A screen pop-out's id contains a user id.

### Sender-frame validation: who validates and who doesn't

**`registerIpc` is the only registration path and
`requireConnectionSender` the only path to custody.** A handler receives the
`ConnectionSender` the registry admitted, and the custody it may touch is
`sender.custody`, taken from the main-held binding. A renderer-supplied `apiBase` is at most
cross-checked against it (`crossCheckApiBase`), never used to choose a custody. The third
invariant is `defaultSession` ⇒ `saas`: only the `saas` connection, its pop-outs, which share the opener's session, and its
security-key window (a static page bound to no connection) run on `defaultSession`, `openConnectionView` refuses a non-saas connection that reaches it,
and every self-hosted service gets its own `fromPath` session. Every handler is admitted by
`registerIpc`; the frame checks described below are what that admission applies
per service kind; see § "Connection context isolation".

**Custody has no pointer path.** Do not reintroduce pointer shims such as `liveCustody`,
`restoreTargetCustody`, `custodyForApiBase`, or a module-level `setProactiveRefreshCallback`
or `getPersistedApiBase`. A custody is minted only by `makeServiceCustody`
(`src/main/serviceCustody.ts`), which the registry's `makeCustody` calls once per service
record; `main.ts` and `src/main/ipc/**` never call `custodyFor`. A main-initiated reader takes
custody from an explicit service record: `powerMonitor 'resume'` iterates the live services, and
`resolveSpaSource` reads `getService('saas').custody`. `getApiBaseUrl()` reads no credential.
`restoreRefreshToken` refuses as `tampered`, before any decrypt, a meta whose `apiBase` origin is
not the custody's own `apiOrigin`, so a tampered profile directory cannot send its refresh token
to another server.

The rule "validate all IPC senders" applies primarily to handlers that reach a privileged side effect (filesystem, keychain, network, shell, OS notification, screen capture, OAuth flow). **The instruction is § "Connection context isolation": register the handler with `registerIpc` under its `CHANNEL_CLASSES` row and let the admission class decide the sender; do not hand-roll a frame check inside a handler.** The helpers in `desktop/src/main/ipc/frameValidation.ts` are the internals of that admission, not a second way to validate a sender: `requireConnectionSender` (`ipc/connectionSender.ts`) reads the sender with `senderMainFrame` and checks its URL with `isPermittedFrameUrlForKind`, which applies the `isPermittedFrameUrl` allowlist below to a `saas` connection and only `app://concord` or the local dev server to a `selfhost` one. The one direct caller outside that path is `connectionSession.ts`, which uses `isPermittedFrameUrlForKind` for the web clipboard permissions and for the call pop-out's window-open check (§ "Call pop-out window"). `requireTrustedSender` has no production caller; only `tests/unit/main/frameValidation.test.ts` imports it. `openExternal.ts`, `sso.ts`, `attestation.ts` and `saveImage.ts` (the `image:saveAs` native Save-As — the canonical filesystem-write example) all admit through `registerIpc`. `image:saveAs` is `app-global-mutate`: only the foreground connection's bound primary may raise the Save dialog, because it is modal over the shared window and the path the user picks receives the sender's bytes. It holds the `modalMutex` slot (`save-dialog`) until the dialog settles, before the file is written; while another modal is up it answers `{ ok: true, canceled: true }` and raises no dialog. A refused sender, `not-foreground` included, gets the existing `untrusted-sender` result. `open-external` is `app-global-mutate` for the same reason: the OS browser opens over every connection, so only the foreground connection's bound primary may launch it, and a hidden connection cannot open phishing pages behind the visible one. An unbound call pop-out is refused, and every refusal keeps the existing `{ ok: false, reason: 'untrusted-sender' }` result. `isPermittedFrameUrl` accepts five frame origins — `file://`, `app://concord`, `spa-cache://concord`, `http://localhost:*`, and the validated remote-SPA origin; `app://concord` is the bundled origin and `spa-cache://concord` the signed-LKG-cache origin (see § "app://" below).

The registry admits before any side effect and refuses a missing, untrusted, detached or non-main frame. The capture, hardware-settings, update and developer-mode handlers in `main.ts` and every OS-permission handler in `permissionManager.ts` register through it too: the setters, `media:getDesktopSources`, `update:check`/`update:download` and `permission:request`/`permission:openSettings` are `app-global-mutate`, and the getters, `permission:check` and `permission:checkAll` are `app-global-read`. `clipboard:writeText` is `app-global-mutate` (the foreground connection's bound primary main frame) and REJECTS a refused sender or a non-string payload, so a failed Cut keeps its selection. The web clipboard permissions (`clipboard-sanitized-write`, `clipboard-read`) are decided in `connectionSession.ts` before the capture arbiter, which cannot widen them: only a bound primary of the foreground connection, from its main frame, at a URL permitted for its service kind; an off-document check denies them. Copy image (`copyImage` in `utils/ui/clipboard.ts`) needs `clipboard-sanitized-write` and has no IPC fallback. Lifecycle actions (`window:quit`, `app:quit`, `app:relaunch`, and `update:install`) are `app-global-mutate`: only the foreground connection's bound primary main frame is admitted, so a background view, a subframe and an unbound webContents (a call pop-out included) or a replaced one fail closed. Opening a call pop-out is not an IPC call: the window-open handler admits it with checks of the same strength, and only the opener, never the pop-out, may call `pip:setAlwaysOnTop` and `pip:return` (§ "Call pop-out window").

**Tray and badge handlers.** `tray:setStatus` admits only the tray's owner, then a 20/s token bucket and the exact-shape guard; it is not a low-stakes exception. The channel is `connection-bound` and the handler admits the bound owner's current primary when one is named, else the foreground connection's primary (see § "Status-aware tray"). It resolves `false` only for a rate-limit drop, `true` otherwise. `app:setBadgeCount`, `app:flashFrame` and `app:focusWindow` each check their sender first (by class: `connection-bound` for the badge and the flash, `app-global-mutate` for focus), and `app:setBadgeCount` rejects anything but a non-negative integer and clamps it to 9999, and `app:flashFrame` rejects anything but a boolean. Their refusals are silent no-ops. `app:focusWindow` is `app-global-mutate`: only the foreground connection's bound primary may restore and focus the window, so a background connection's notification click does not focus it. `app:flashFrame` keeps one flash request per connection, like the badge's per-connection count: `false` withdraws only the sender's own request, the window flashes while any request is outstanding, and main calls `flashFrame` only when that changes. The window's `focus` and a `disposed` generation clear requests. A `true` while the window is focused is dropped, or it would stay outstanding and swallow the next flash.

**Capture-lease handlers.** Each row's admission runs before the
handler, and the lease checks run inside it.

| Channel | Admission | Lease rule |
|---|---|---|
| `capture:acquire` | `connection-bound` (bound primary main frame) | fresh acquire foreground-only; holder re-acquire anywhere; refusal mapped onto `CaptureRejectReason` |
| `capture:release` | `connection-bound` | `requireOwner` on the holder binding; refused → `false` |
| `media:getDesktopSources` | `app-global-mutate` | `[]` to a non-holder |
| `audiocap:start` | `app-global-mutate` | the holder only, before the await and again after it |
| `tray:setStatus` | `connection-bound` | stored per connection; applied only for the displayed connection (`trayOwner()` while the lease names one, else the foreground) |

A holder that does not ack a handoff within 5 s is ended with `forcefullyCrashRenderer()`, and
the reload follows `render-process-gone`, never a bare `reload()` (see § "Capture
lease").

**Low-stakes UI-state IPC may legitimately omit `isPermittedFrameUrl` validation when ALL of the following hold:**

1. The handler reads from or writes to in-process memory only — no filesystem, network, keychain, shell, or OS-surface side effect.
2. The handler's worst-case misuse from a compromised renderer is DoS-via-resource-exhaustion or visual-spoofing, not privilege escalation or data exfiltration.
3. The handler's payload shape is structurally validated at the trust boundary (runtime type guard rejecting non-matching shapes), so downstream consumers can rely on the cached value.
4. The handler is documented under this exception in a comment block at its definition site.

**Current accepted-exception handlers:**

- `window:setClientBehavior` — writes a `ClientBehavior` shape to the in-memory cache consumed by the close/minimize intercepts. Worst case: graceful fall-through to `app.quit()` on unknown values (intentional fail-safe). It is `connection-bound`, not `exempt-low-stakes`: main keeps one value per service, keyed from the sender's binding, and the intercepts read the foreground service's, else `DEFAULT_CLIENT_BEHAVIOR` (`getCachedClientBehavior` in `ipc/windowControls.ts`). Every view pushes its stored value when `settingsStore` rehydrates (`onRehydrateStorage`), so [X] follows the connection on screen from launch. A hidden view's write applies only while that view is in front, so it still cannot re-arm the visible connection's [X].
- `window:setTitleBarOverlayColor` — passes a CSS color string to `BrowserWindow.setTitleBarOverlay`. Worst case: visual spoofing of titlebar chrome. CSS-color allowlist regex applied at the handler.
- `window:getVersionString` + `spa:versionChanged` — reads app version + SPA hash. No mutation, no privilege.
- `gpu:getInfo` — reads local GPU metadata via `app.getGPUInfo('complete')` and returns bounded `{vendor, device, encodeProfiles, gpus}` data, summarised by the pure `summarizeGpuInfo` (`src/main/gpuInfo.ts`; see § "GPU list on `gpu:getInfo`"). The untyped `videoEncodeAcceleratorSupportedProfiles` payload is shape-checked and maps Chromium `VideoCodecProfile` integer values by exact allowlist before reaching the renderer: H.264 `0-10`, VP8 `11`, VP9 `12-15`, HEVC `16-18` and `29-36`, AV1 `24-26`; Dolby Vision and Theora values are intentionally ignored. No filesystem, network, keychain, shell, auth/RBAC/E2EE, or OS-capture surface is touched.

These handlers DO carry runtime input validators or bounded output shape checks (per condition 3 above). If a future handler needs the same exception, document it here AND match the runtime-validator pattern.

**Do NOT use this exception for any handler that:**
- Reaches `safeStorage`, `app.getPath('userData')`-write, or any FS surface beyond reads of bounded paths
- Initiates a network request, opens a browser window, or invokes `shell.openExternal`
- Mutates auth, RBAC, E2EE, or token state
- Triggers OS notifications, screen capture, or keychain access

## Window quit lifecycle — the `isQuitting` guard

The `BrowserWindow` `'close'` handler in `src/main/main.ts` is a close-to-tray / minimize intercept that calls `event.preventDefault()` to route `[X]` per the cached `ClientBehavior`. **Electron aborts the entire `app.quit()` sequence if any window's `close` handler calls `preventDefault()`** — `app.quit()` fires `before-quit`, then tries to close every window, and a vetoed `close` cancels the quit.

**Invariant:** the `'close'` handler MUST early-return (no `preventDefault`) when a genuine quit is underway. A module-scope `isQuitting` flag is set to `true` in both `before-quit` and `before-quit-for-update`; the latter is required because `autoUpdater.quitAndInstall()` closes windows before the normal `before-quit` path. The `'close'` handler checks `if (isQuitting) return;` before any routing. Without it, every quit path (`⌘Q`/`Ctrl+Q` via the default menu, Dock/taskbar → Quit, `window:quit`/`app:quit` IPC, the hardware-accel relaunch, update install restart) deadlocks and the app is force-quit-only on **all** platforms — the close handler has no `process.platform` gate (the only platform branch, `window-all-closed`'s darwin check, is unreachable because the window never closes).

**Pop-outs are destroyed at quit, never closed:** immediately after setting `isQuitting = true`,
both `before-quit` and `before-quit-for-update` `destroy()` every call pop-out. The page can script
a pop-out's document, and a `beforeunload` there can hold a `close()` but not a `destroy()`
(measured, `desktop/scripts/pip-child-window-probe`), so `close()` would let a pop-out veto or strand
the enclosing quit. A pop-out owns no media or server resource, so there is nothing to await. Keep
both hooks covered by unit tests.

**Do NOT** reintroduce an unconditional `event.preventDefault()` in the `'close'` handler, and do NOT remove either `isQuitting = true` assignment from `before-quit` or `before-quit-for-update`. The `'quit'` branch's own `preventDefault(); app.quit();` is only safe because the re-entrant `close` it triggers hits the `isQuitting` guard and then proceeds to destroy the window.

**Default `ClientBehavior`** (`src/shared/clientBehavior.ts`): `DEFAULT_CLIENT_BEHAVIOR.toTray` is `'close'` — first-run `[X]` hides to the system tray (`src/main/tray.ts`; it is status-aware, see § "Status-aware tray": on macOS and Windows a left click pops the live menu up, on Linux a click opens/focuses the window, and the menu always carries Open and Quit, with status, voice and unread rows added from the renderer snapshot). Persisted snapshots of the old interim default (`toTray: 'none'`) are migrated by `settingsStore`'s persist `version: 1` migration. Tray composition with this section's invariant: the tray's Quit item calls bare `app.quit()` (no new `preventDefault` path), `destroyTray()` runs in `before-quit` after `isQuitting = true`, `window-all-closed` quits only when the tray is NOT active (`!isTrayActive()`), and the BrowserWindow `close` and `minimize` handlers also gate their hide-to-tray path on `isTrayActive()`: when tray init fails, `[X]` quits instead of hiding (close calls `preventDefault()` then `app.quit()`), and the minimize redirect is skipped so the native taskbar entry remains. The `window-all-closed` guard alone is not sufficient here because `preventDefault()` + `hide()` means the window never actually closes and `window-all-closed` never fires. A failed tray init therefore degrades to a recoverable state instead of stranding an invisible resident process on Windows/Linux.

**Regression lock:** `desktop/tests/unit/main/quitLifecycle.deadlock.test.ts` re-imports `main.ts` under `process.platform ∈ {darwin, win32, linux}` and covers the macOS update-install restart path.

## Token Storage
- Use Electron `safeStorage` API for credential storage (OS keychain integration)
- Never store tokens in plaintext files or localStorage
- `tokenManager.ts` handles the secure storage lifecycle
- **Disk persistence goes through `src/main/secureStorage.ts`, and Linux's hardcoded-key fallback counts as unavailable.** `tokenManager` uses the async `safeStorage` API (`encryptStringAsync` / `decryptStringAsync`); the sync methods are deprecated in Electron 45 and removed in 46. Electron 44's async encryptor resolves `isAsyncEncryptionAvailable()` to `true` even when its only key is Chromium's `PosixKeyProvider`: a hardcoded PBKDF2("peanuts") key tagged `v10`, used under `--password-store=basic` (`basic_text`) and whenever the Linux keyring provider fails to return a key. `encryptForDisk` refuses `getSelectedStorageBackend() === 'basic_text'` AND, on Linux, any ciphertext whose tag is not a keyring provider's: `v11` (Freedesktop Secret) or `v12` (Secret Portal). That allowlist refuses the hardcoded `v10`, and it fails closed on any tag a future Chromium adds, until someone verifies that provider at source. The tag test is Linux-only: Electron registers only the Keychain provider on macOS and only DPAPI on Windows (`browser_process_impl.cc` `CreateOSCryptAsync`), so neither has a hardcoded fallback, and both tag `v10` with real keys. Refused storage behaves like `rememberMe=false` for custody: the credential and E2EE keys stay in main-process memory (a Remember-Me publish still writes the non-secret active-profile pointer, and a restart reports `'unavailable'`, not `'no_session'`), and `permission:check('secureStorage')` reports `'unavailable'`, which the renderer's fail-closed check turns into a blocked login or registration. The sync `isEncryptionAvailable()` is also `false` under `basic_text`, because nothing calls `setUsePlainTextEncryption(true)`. Do NOT call it, and do NOT gate persistence on `isAsyncEncryptionAvailable()` alone. Verified at source against Electron 44.4.3 / Chromium 152.0.7977.130; re-verify the tag scheme (`posix_key_provider.cc`, `freedesktop_secret_key_provider.cc`, `secret_portal_key_provider.h`, `os_crypt_async.cc`) on every Electron bump — see the `safeStorage` row of the Platform-behavior register in [`frontend.md`](frontend.md).
- **In-memory publish stays synchronous; disk writes are queued and fenced.** `storeRefreshToken` mints the owner (`storeRefreshTokenIfOwner` publishes under the one already reserved), and both publish memory state in one synchronous block (the CAS reasoning in § "Orphaned SSO reservation release" depends on it), delete every predecessor profile file before the first `await`, and queue the encrypt-and-write. `enqueueDiskWrite` is FIFO, so a credential's meta file lands before its E2EE blob, and every queued write re-checks the owner and API base after its own `await`, plus the value it writes: a token write re-checks the token, and an E2EE write re-checks the key set and the meta file's owner. Each write also checks before its encrypt, so a burst of logins or key writes queued behind one encrypt encrypts only the newest; an identical repeat is not superseded and still writes (the persistence-failure contract below). The `auth:storeRefreshToken` and E2EE-key IPC handlers cap every token and key field before anything is queued (`isStoreRefreshTokenPayload` / `isStoreE2EEKeysPayload` in `main.ts`), so a renderer cannot queue an unbounded encrypt. A publish writes its meta file before it re-checks the token, so a rotation during the encrypt still has a meta file to land against; a superseded write writes no credential. Owner numbers are not unique (restore adopts a profile's persisted owner, and two profiles can persist the same number), so those value checks are load-bearing: never reduce a fence to an owner-only check. Token, E2EE, meta and pointer files are written through a `0o600` temp file and a same-directory rename (`writeFileAtomic`), so a crash leaves the old file or the new one, never a torn one. A `decryptStringAsync` rejection whose message says "temporarily unavailable" restores as `'unavailable'`, never `'tampered'`, so an intact token is not deleted. `shouldReEncrypt` re-persists through the same queue. Restore refuses a Linux file not under a keyring key BEFORE decrypting (`isUnprotectedCiphertext`): anyone who can write the file can forge it, and decrypting it would let `shouldReEncrypt` re-save the forgery under the real keyring key. A token file is treated as tampered and deleted; an E2EE blob restores as absent, and the next unlock overwrites it. A Remember-Me publish writes the active-profile pointer before its first `await`, and `readActiveMeta` never falls back past a pointer whose meta is missing, so a login interrupted mid-write restores no session. If the pointer itself cannot be written (a full or read-only disk), a restart restores the default profile's own remembered credential, if one exists, exactly as after a logout or a login without Remember Me on that profile. Closing that would mean deleting another profile's credential, which per-origin isolation rules out. An API base read from the pointer or a meta file must parse as a URL: a pointer file that exists but names none also restores no session, and a malformed value must not throw out of restore, logout or `getPersistedApiBase`. A restore also abandons itself when registration stages E2EE keys during its awaits, so `storeE2EEKeys` never reports success for keys that restore then discards. **Queued writes are not drained at quit, deliberately.** A quit before a write lands loses it. For a rotated token, the revoked predecessor stays on disk, and a restart more than 30 seconds later hits the server's out-of-window replay branch (`services/control-plane/internal/auth/handlers.go`): a sign-in prompt plus a SeverityHigh `ReasonRefreshReplay` security event, with no other session revoked. A quit while the refresh fetch is in flight has the same outcome, so the async write widens an existing window by the encrypt time rather than opening a new one. Do not close it by awaiting the write inside the refresh, because Electron's quit does not wait for pending promises. Do not close it by draining in `before-quit` either, because an await on the quit path re-enters the quit-deadlock window (§ "Window quit lifecycle").
- **Session-only (`rememberMe=false`) auth survives a renderer *soft reload* via main-process memory, never disk.** `tokenManager` keeps the refresh token (`inMemoryRefreshToken`), API base (`inMemoryApiBase`), and E2EE key material (`inMemoryE2EEKeys`) in main-process memory; `restoreRefreshToken`/`restoreE2EEKeys`/`getPersistedApiBase` are memory-first, so a soft reload (renderer reload — main process persists) restores the session without disk persistence. A full app *restart* (main process gone) still requires login for `rememberMe=false`. The renderer's `App.tsx` session-restore runs `hydratePostLogin()` on EVERY successful restore (not only when E2EE keys are present) so a session-only soft reload reloads servers/profile/preferences instead of landing authenticated-but-empty. The in-memory E2EE keys are wiped in `clearTokens()` — see E2EE rules § Key Material.
- **A keychain/disk write failure during E2EE-key persistence is surfaced to the renderer, not swallowed.** `tokenManager.storeE2EEKeysIfOwner` resolves a `boolean` — `false` on a genuine `safeStorage`/`fs.writeFileSync` failure or a write superseded by a newer owner or key set, `true` on success or an intentional session-only / no-OS-protected-storage skip — and the E2EE IPC handlers return that result (their preload contracts also admit the untrusted-sender / invalid-payload `{ status: 'rejected' }` sentinel). The renderer routes ALL E2EE-key persistence (Register / SSOPassphraseSetup / Login / SSOEagerUnlock / continuation adoption) through the single `persistE2EESessionKeys` helper (`src/renderer/utils/crypto/persistE2EESessionKeys.ts`), which treats `false`, the reject sentinel, or any other non-boolean result as failure and emits a non-blocking `console.warn`, but NEVER clears the valid in-memory session — a persistence failure costs only restart-survival, recoverable via re-login. When a `CredentialOwner` exists, the helper MUST use `storeE2EEKeysIfOwner`; an unavailable owner-scoped method fails closed and must never fall back to the generic writer, which could let a stale continuation overwrite a successor's keys. Do NOT reintroduce a per-call-site inline persist/catch; the warn-and-never-clear policy lives in the helper.
- **Continuation adoption is a NEW auth lifecycle, not a refresh rotation.** `POST /users/me/password`, `PUT /users/me/keys` and `POST /users/me/email/confirm` advance the credential epoch, so the credentials that authorized the request are dead the moment it commits; each may return a best-effort continuation pair (`access_token`, `refresh_token`, `session_id`) minted under the new epoch. Adopting it **bumps `authGeneration`** via `beginAuthLifecycleIfCurrent` (`src/renderer/stores/auth/authStore.ts`) on EVERY path — a brand-new server session IS a new lifecycle, so that one primitive covers it and a second near-identical action would be duplication — and republishes through `storeRefreshToken`, which mints a **new `CredentialOwner`**. `applyRefreshedCredentials` (`src/renderer/services/system/apiClient.ts`) and its `previous_session_id` lineage proof are NEVER on the adoption path: the server issues a brand-new session with no predecessor edge, so adoption gets past that guard by not going near it. Do NOT re-route adoption through the refresh rotation to "reuse" the S1 → S2 CAS — it would reject every adoption, and a live generation alone is never authorization for an arbitrary session replacement. On this path `persistE2EESessionKeys` MUST follow `storeRefreshToken`, never precede it: `publishRefreshToken` (`src/main/tokenManager.ts`) wipes predecessor E2EE custody (`inMemoryE2EEKeys = null`, state `'pending'`) as it mints the owner, so a re-persist written first is discarded and the keychain keeps the pre-change keyset (an email change leaves the keys unchanged, but the publish still wipes custody, so it needs the re-persist too) — see [e2ee.md](e2ee.md) § "Password-derived preference ciphertext lifecycle". **Absence of the three fields is a security outcome, not a transport error:** fail closed to re-auth, never retry. The 401 that follows carries no distinguishing signal — `ErrBlocked`, `ErrEpochMismatch` and `ErrUnavailable` all collapse into one generic body (`services/control-plane/internal/middleware/auth.go`, `abortUnauthorized`) deliberately, to deny an attacker an epoch oracle, so classifying after the fact is **impossible**, not merely inferior. Nor is "fields present" a liveness guarantee: `Op.Commit` retries the owner-scoped CAS once then gives up (`services/control-plane/internal/credepoch/credepoch.go`), so a Redis outage can leave the blocked marker live for up to `blockedTTL` = 5 min while the handler still returns 200 **with** a valid pair. That is fail-closed and acceptable; the ordinary 401 → `handleRefreshFailure` path is the backstop. Renderer-side handling is in [frontend.md](frontend.md) § "Continuation-token adoption".
- **A transient/connection 401 MUST NOT delete persisted refresh tokens when "Remember Me" is set.** `apiClient.handleRefreshFailure` (in `src/renderer/services/system/apiClient.ts`) is the SINGLE authority for the disk-token decision: `rememberMe` → `gracefulReset()` ("DO NOT clear disk tokens — session restores next launch"); `!rememberMe` → `nuclearReset()` → `clearTokens()`. Do NOT add a second, rememberMe-blind `electron.clearTokens()` call to any 401 handler — the renderer 401 paths in `userStore.ts` may clear the in-memory access token, but MUST NOT wipe disk tokens. A second `clearTokens()` after `handleRefreshFailure` has already preserved the session (for example in `fetchUser`/`updateProfile`/`changePassword`) lets a single server-deploy 401 delete `secure-token.dat` and force a re-login despite "Remember Me." `clearTokens()` itself stays unconditional (logout wants a full wipe); the discipline is about *who calls it*. **`handleRefreshFailure` is reached only on an _authoritative_ `apiFetch` 401, or from `recoverFromSocketTicket401` when a ws-ticket 401 leads to a refused refresh (see [frontend.md](frontend.md) § "WebSocket reconnection resilience").** `apiFetch(path, init, { authoritative: false })` still attempts one refresh+retry but, on failure or inside the refresh cooldown, returns the raw 401 with **no** teardown. Use it only for surfaces whose 401 is not proof the Concord session is dead: third-party content/media proxies (KLIPY GIF proxy) and best-effort first-party background sync (encrypted preferences). A preferences-sync-only 401 may leave the renderer locally logged in until the next authoritative API call, but the server still rejects protected actions. User-action Concord API calls default to `authoritative: true`, so genuine expiry is still caught by the next authoritative call. Do NOT route a new content/media proxy or best-effort background sync through plain `apiFetch` when its 401 is non-authoritative — pass `{ authoritative: false }` — and do NOT gate the two `handleRefreshFailure()` teardown sites in `handle401Recovery` on anything other than the `authoritative` flag.
- **The renderer-supplied `apiBase` is origin-pinned in packaged builds.** `isValidApiBase` (the `auth:storeRefreshToken` payload guard in `src/main/main.ts`) validates scheme / no-credentials / non-`null`-origin AND, when `app.isPackaged`, accepts only the SaaS control-plane origin (`PRODUCTION_API_BASE`) or a self-hosted origin the user has approved in the main-owned native ceremony. **A successful probe does not validate an origin (ADR-0035, not in this repository).** A self-hosted origin becomes valid only after the user grants it credential custody in the native `dialog.showMessageBox` approval ceremony fired from the `selfHosted:probeServer` handler; the grant is recorded durably in `<pinned userData>/self-hosted-approvals.json` (mode `0o600`, atomic write + re-read-verify, fail-to-**empty** on any read defect) and `commitSelfHostedApproval` is the sole writer of both that file and the in-memory `validatedSelfHostedOrigins` set. A failed write does NOT optimistically update the set and the probe does not proceed. **The grant is durable and there is NO in-app revocation yet** — it never expires, survives SPA rollback / self-heal / restart, and outlives any renderer compromise that obtained it; the dialog is honest about this (*"Concord Voice will remember this choice on this device"*), and a coarse "Forget all" was rejected because it would neither delete `profiles/<sha256(origin)>/secure-token.dat` nor sign the user out. Because the ceremony's moment and displayed origin are attacker-controlled under renderer compromise (ADR-0035 § "Non-property #14b" — `IpcMainInvokeEvent` carries no user-activation signal on Electron 43), revocation is the **compensating control** that bounds the grant's permanence, and it must ship before self-hosting is promoted past beta. Only the foreground connection's bound primary main frame may invoke `selfHosted:probeServer` (`app-global-mutate`); a background connection, a pop-out or a subframe is rejected before side effects. A process-wide rejecting single-flight gates the handler, and a separate process-wide DNS permit in `guardedRequest.ts` is shared by display and dial resolution. The DNS permit stays held until `dns.lookup` calls back even when the caller times out; without that lifetime bound, queued lookups could head-of-line-block main's async `fs` IO, including credential IO. The in-memory ceremony token bucket (`selfHostedCeremonyBudget.ts`) still rations approvals. Main owns two native ceremony kinds, this approval (`selfHosted:probeServer` and `connection:create`) and the capture move (`captureCeremony.ts`), under one cross-kind modal mutex (`modalMutex.ts`): while either is open the other is refused before it spends a token (`connection:create` answers `busy`, `selfHosted:probeServer` its rejected shape). The security-key window, the billing sheet and the image Save dialog take the same slot. The capture move has its own bucket (`captureCeremonyBudget.ts`: 3, refilled one per 20 s). Its labels come only from main: "Concord Voice" for the hosted service, else the punycode `URL.host` of the service origin (non-default port included), middle-truncated to 28 characters in the buttons only. Renderer input alone never admits a new persisted API origin, and it never admits an update feed. Three main-process requests to a renderer-influenced origin route through the connection-time egress guard (`guardedRequest.ts`/`egressPolicy.ts`) — the probe's two discovery GETs and the `credentials:'omit'` SSO logout (`revokeExplicitSession`) — so for those the address checked is the address dialled on every dial and every redirect hop; this is the desktop port of the Go guard described in the public Self-Hosted repository's backend rules (§ "Outbound-request SSRF egress guard"). **Coverage is deliberately partial, and the remainder is a known gap, not an oversight:** the four `credentials:'include'` `net.fetch` sites in `ipc/sso.ts` CANNOT move to the guarded transport, because Node's `https` has no cookie jar and Electron session cookies are exactly what those calls carry. They stay on `net.fetch`, unguarded at the egress layer. What bounds them instead is `approvedApiBase`, which admits only the production origin, the current main-owned API origin, or an origin the user approved in the ceremony — so a tier-1 address is unreachable there (the classifier would have refused it at approval time) and a tier-2 address is one the user consented to. Do NOT write "every main-process request is guarded"; closing the remaining four needs a cookie-carrying guarded transport, which is a separate change. Direct Apple/Google SSO is stricter in every build: its main-process handler requires an exact canonical match to the production origin, current main-owned API origin, or an approved self-host origin before starting either provider flow. The binary updater feed is static and app-controlled, so neither the renderer nor a validated self-hosted API base can steer binary updates; update authenticity is anchored by the public recovery feed plus artifact verification. Dev/LAN builds (`isPackaged=false`) keep the host-agnostic scheme/shape check for `auth:storeRefreshToken`, not for direct SSO. This remains defense-in-depth on the accepted in-renderer-compromise risk; sender-frame validation is still required.
- **Self-hosted auth state is per-origin isolated.** SaaS keeps the historical root files under pinned `userData` for backward compatibility: `secure-token.dat`, `token-meta.json`, `secure-e2ee.dat`, and `machine-id.json`. Self-hosted origins use `profiles/<sha256(origin)>/` with the same filenames, `token-meta.json` includes `profileId`, and the pinned root carries only the active-profile pointer. **One `ProfileCustody` per service.** `createProfileCustody(serviceId, apiOrigin)` holds the per-service state (credential, owner counter, FIFO disk queue, proactive timer, reservation, staged and in-memory E2EE keys), `custodyFor` caches one instance per service and refuses a cached id bound to another origin, and each service has its own session and its own custody. Every path an instance touches comes from its own `apiOrigin`, never from a caller-supplied or remembered API base. There is no cross-profile fallback chain (in-memory base, then the active-profile pointer, then the default profile): `clearTokens()` clears one instance, an empty instance deletes nothing outside its own directory, and it deletes the active-profile pointer only when the pointer names its own profile. The pointer is still written at its original location, so a downgraded shell restores the same profile. This shell reads it in exactly two places and never for authorisation: the custody's own-profile delete check (`pointerNamesThisProfile` in `tokenManager.ts`, so `deleteFiles` removes the pointer only when it names that custody's profile) and `connectionMigration.ts` (`deriveInitialConnections`, the first-run P0 that seeds `connections.json` and reads the legacy root files directly, never through a custody). Owner numbers may collide across instances, so a fence compares only within the instance that minted the owner. `onCredentialEvent` reports credential start (store, reserve) and end (clear, owner clear, logout), never a refresh rotation. Do NOT move the Electron `userData` root to implement self-hosting; profile isolation lives under the pinned `ConcordVoice` path.

## Path-identity pinning

The app's **display name** (`productName` / `packagerConfig.name` = "Concord Voice") and its **machine path-identity** (the spaceless "ConcordVoice" used for `userData`, the electron-updater cache dir, and logs) are DECOUPLED and must stay that way. Path-identity is pinned, immutable, and never derived from the mutable display string:

- **userData** — pinned by `src/main/pinUserDataPath.ts`, which calls `app.setPath('userData', join(app.getPath('appData'), 'ConcordVoice'))` as an import-time side effect. It MUST remain `main.ts`'s FIRST import: `tokenManager.ts`, `machineId.ts`, and `updater.ts` capture `app.getPath('userData')` at module load, before `main.ts`'s body runs.
- **Applications-folder suppression** — `src/main/applicationsFolderGate.ts` stores `install-preferences.json` under the pinned `userData` path. Do not derive that path from `productName` or `app.getName()`; the prompt must also run before `BrowserWindow` creation so an accepted `app.moveToApplicationsFolder()` can quit/relaunch cleanly.
- **updater cache** — pinned by `updaterCacheDirName: ConcordVoice` in the generated `app-update.yml` (`scripts/generate-app-update.mts`). On Windows this resolves to `%LOCALAPPDATA%\ConcordVoice\pending`.
- **logs** — already pinned (hardcoded "ConcordVoice" in `updateLogger.ts`).
- **Windows install dir** — `%LOCALAPPDATA%\ConcordVoice\`**`app`**, pinned at build time by the `customInit` macro in `desktop/build/installer.nsh`. The `\app` segment is load-bearing: it makes the install root a SIBLING of the updater cache above rather than its parent. See § "Windows packaging" below — this is the one path surface that deliberately adds a segment *under* the pinned identity, and removing it re-opens the installer self-delete failure described there.

**Dev multi-client escape hatch (concord-dev.sh `--clients N`).** In DEV ONLY (`!app.isPackaged`), `pinUserDataPath()` honors an explicit `--user-data-dir` and skips the `<appData>/ConcordVoice` pin when one is present (it matches both `--user-data-dir=<path>` and the bare `--user-data-dir <path>` token form). This lets `scripts/concord-dev.sh up --clients N` launch N isolated Electron instances, each with its own userData + its own single-instance lock — pinning over the switch would collapse every instance onto one userData and only one client could launch. `--user-data-dir` is the only reliable per-instance isolation on macOS: `app.getPath('appData')` resolves via the Cocoa API and ignores `$HOME`, and `CFFIXED_USER_HOME` would redirect the login keychain and break `safeStorage`. **The production invariant is enforced** — packaged builds ignore `--user-data-dir` for this pinning decision and ALWAYS pin to `<appData>/ConcordVoice` (ADR-0020). Regression-locked by `desktop/tests/unit/main/pinUserDataPath.test.ts` (cases A–D).

**`concord-dev` synthetic-media default.** The same `_up_clients` rig turns synthetic camera/mic ON BY DEFAULT (`--use-fake-device-for-media-stream --use-fake-ui-for-media-stream`) so video E2EE is testable end-to-end with a deterministic test pattern, all N clients publish without contending for the one real camera, and there is no macOS Camera/Screen-Recording TCC prompt. Opt out for real devices with `CONCORD_DEV_FAKE_MEDIA=0`. In fake-media mode the clients also get `--mute-audio`, because the fake mic beeps and two clients would play each other's beeps aloud; set `CONCORD_DEV_MUTE_AUDIO=0` to hear the call. Real-device mode is never muted. `desktop/scripts/media-policer-probe/probe.mjs` always passes `--mute-audio`, with no opt-out.

**Do NOT** "fix" anything by changing `productName` to alter a path — that splits `userData` (ADR-0020). `productName` / `packagerConfig.name` control display only. Any new path surface MUST adopt the pinned "ConcordVoice" identity, not `app.getName()`.

**Reference:** [ADR-0020](../../../docs/adr/0020-desktop-app-naming-and-update-cache.md).

## Windows packaging — NSIS, not Squirrel.Windows

Windows ships an **NSIS** installer produced by the LOCAL maker `desktop/build/makerNsis.ts`. Do not re-add `@electron-forge/maker-squirrel` to `forge.config.ts` or `package.json`. The macOS ZIP remains the canonical auto-update artifact, while the install-only DMG uses the LOCAL maker `desktop/build/makerDmg.ts`; Linux (DEB/RPM/AppImage) packaging is unchanged.

**Why not Squirrel (measured, not inferred).** Squirrel's `Setup.exe` unconditionally recursive-deletes its own install root before writing. electron-updater's download cache is `%LOCALAPPDATA%\ConcordVoice\pending`, which sits INSIDE that root, so the installer tries to delete its own running image; Windows locks a running executable, the delete throws an unhandled `System.UnauthorizedAccessException`, and the installer process dies (a window flashes and disappears). Controlled trials on a live Windows install: from `pending\` the installer fails whether the app is running or fully exited (byte-identically), and the same file succeeds from `Downloads\`. App liveness is therefore irrelevant, and Squirrel's own `is the app still running???` diagnostic is misleading — the locked file is the installer, not the app. electron-builder additionally documents auto-update as supported with the NSIS target but **not** with Squirrel.Windows, and Concord delivers updates via electron-updater (which instantiates `NsisUpdater` on win32 and spawns the setup with NSIS lifecycle arguments — `--updated`, `/S`, `--force-run`).

**Differential downloads on Windows:** a *successful* Squirrel update is a full wipe-and-reinstall (`First run, starting from scratch`), which destroys the electron-updater cache including `current.blockmap`, so differential downloads are **structurally impossible under Squirrel**. NSIS does not restore them; it only stops them being structurally impossible. Realizing them needs blockmap generation for the NSIS artifact, which does not exist yet.

**The install directory is pinned to `%LOCALAPPDATA%\ConcordVoice\app`** by the `customInit` macro in `desktop/build/installer.nsh` (`StrCpy $INSTDIR "$LOCALAPPDATA\ConcordVoice\app"`), wired through the maker's `nsis.include`. Three properties of that pin are load-bearing:

- **The `\app` segment makes install root and updater cache siblings.** NSIS does not wipe its install root — it runs `uninstallOldVersion`, which is scoped to `$INSTDIR` and cannot reach a sibling directory. Install and cache therefore become *structurally incapable* of colliding rather than merely configured not to. Do **NOT** set `$INSTDIR` back to `$LOCALAPPDATA\ConcordVoice`: that re-nests the cache inside the install root and re-opens the same failure class from a new installer.
- **It must be baked into the artifact, not passed as a runtime `/D=`.** `installDirectory` is a property the *running* client sets on `NsisUpdater`, and the migration hop is executed by the OLD Squirrel client, which sets none — so the first NSIS install receives no `/D=`. A runtime `/D=` would take effect only from the *second* NSIS update onward, relocating an app that was already installed elsewhere.
- **NSIS's own default is not viable either.** With `oneClick: true` + `perMachine: false`, `getWindowsInstallationDirName` takes the `sanitizedName` branch and derives the directory from `@concordvoice/desktop`, not `Concord Voice`.

**`artifactName` MUST end in `Setup.exe`.** `build-desktop.yml`'s release signature-verification step globs `*Setup.exe`; electron-builder's default `${productName} Setup ${version}.exe` does not match it. The shipped value is the fixed `ConcordVoiceSetup.exe` (version-less — the release job normalizes and attaches artifacts by its own naming contract).

**Do NOT adopt the published `electron-forge-maker-nsis`.** It exports the Forge-5-era interface (a module-level `isSupportedOnCurrentPlatform` plus a default-export *function*) and throws under Forge 7 and 8, which discriminate class makers on `__isElectronForgeMaker` and otherwise falls to `new MakerClass(config, platforms)` — applying `new` to a function that returns a Promise yields that Promise, leaving `maker.platforms` undefined and throwing `TypeError` on the next line. electron-builder never updated the wrapper for the Forge 6 `MakerBase` migration. The local `MakerNsis` and `MakerDmg` are `MakerBase` subclasses and call `app-builder-lib`'s `build()` **directly**. `MakerNsis` never uses its `buildForge()` helper, which spreads caller options AFTER setting `config.directories.output` and would clobber the output dir, scattering artifacts outside `out/make` and breaking the CI signing glob and artifact normalization. `make()` calls `this.prepareConfig(opts.targetArch)` itself: `MakerBase` keeps the constructor argument on a private field until `prepareConfig` runs, and the call is idempotent with Forge's own. Concord therefore owns a small Forge↔electron-builder adapter for NSIS and a separate local DMG adapter; the NSIS maintenance cost is deliberate and preferred over depending on a wrapper its publisher abandoned two Forge majors ago.

**`electron-squirrel-startup` STAYS.** Only the Forge *maker* was replaced. The `require('electron-squirrel-startup')` guard in `main.ts` remains a runtime dependency — do not remove it as "leftover Squirrel."

**Squirrel residue cleanup runs from the installed app, never from the installer.** `src/main/squirrelCleanup.ts` is invoked from the `createWindow().then(...)` callback in `main.ts`, deferred one further tick via `setTimeout(…, 0)`. Both are load-bearing: the sweep is **synchronous** recursive `rmSync` over `app-*` directories that can total hundreds of MB, so calling it during `whenReady` blocks the main-process event loop before first paint and the app appears to hang on launch. An *installer* that invoked `Update.exe --uninstall` would recursive-delete `ConcordVoice\` while itself executing from `ConcordVoice\pending\` — reproducing the `UnauthorizedAccessException` described above. The cleanup is an explicit **allowlist**, never a directory wipe: `Update.exe`, `packages\`, the `Concord Voice.exe` execution stub, `app-N.N.N\` version dirs, `%LOCALAPPDATA%\SquirrelTemp\`, the `Concord Voice LLC` Start Menu company folder, and exactly one `HKCU` uninstall key removed via `execFileSync('reg', [...])` (never `shell: true`). Invariants: it MUST skip `app` and `pending` unconditionally (the `PROTECTED` set), it is idempotent by existence check (no marker file), and it MUST never throw or block startup — failures log PII-safely (message only, never a raw `err`). Do NOT reuse `updateSafety.ts`'s `purgeDirectory`, which deletes every entry it finds. The **Desktop** shortcut is deliberately left alone: both installers write `$DESKTOP\Concord Voice.lnk`, so NSIS overwrites it in place and it self-heals; deleting it here would race that overwrite. The `concord://` protocol handler self-heals the same way (`app.setAsDefaultProtocolClient` re-asserts on every launch).

**Trust anchors are unchanged; one accepted gap.** Windows update verification still runs Authenticode via `verifyUpdateCodeSignature` + `ALLOWED_WINDOWS_PUBLISHERS`, `publisherName` in `app-update.yml`, and the static public update feed. `publisherName` in `forge.config.ts` must stay in lockstep with `src/shared/allowedWindowsPublishers.ts` and `scripts/generate-app-update.mts` — electron-updater reads the allowlist ONLY from the on-disk file, so a divergence silently disables install-time verification. **Accepted:** the NSIS-embedded uninstaller is unsigned, because signing is a post-build step globbing `out/make`, so UAC shows "Unknown publisher" on uninstall. Squirrel's `Update.exe` was equally unsigned.

**Release asset contract:** `*.nupkg` is not a Windows release asset. Keep it out of `build-desktop.yml` (artifact normalization, `required_assets`, and the release attach/verify globs) and out of the public-mirror allowlist (`scripts/public-mirror/lib.sh` and the release-attestation workflow).

**Reference:** [ADR-0034](../../../docs/adr/0034-windows-nsis-migration.md).

## Auto-Updater
- **Windows signature verifier & download guard:** `verifyWindowsSignature.ts` must keep its PowerShell script a module-level constant (`EXTRACT_CHAIN_SCRIPT`), pass the installer path strictly via `env.CONCORD_UPDATE_PATH` with `Get-AuthenticodeSignature -LiteralPath $env:CONCORD_UPDATE_PATH` and `-NoProfile -NonInteractive`, reject control/NUL chars and disallowed basenames before `spawn`, and never re-introduce string escaping/interpolation. `updateDownloadGuard.ts` validates manifest `files[].url` (and legacy `path`) in `autoUpdater.isUpdateSupported` (and defense-in-depth in `update-available`) and registers `autoUpdater.netSession.webRequest.onBeforeRequest` (separate slot from `pilotUpdateTicket.ts`'s `onBeforeSendHeaders`, so both coexist) to pin HTTPS-only, no-userinfo, default-port download hosts per channel (`github.com/Concord-Voice/Desktop/releases/...` + `release-assets.githubusercontent.com`/`objects.githubusercontent.com` for Stable/Pre-Release; `api.concordvoice.chat/api/v1/updates/pilot/*` + `*.r2.cloudflarestorage.com` for Pilot) and fail closed in `downloadUpdate()` if the guard cannot be installed. Keep `desktop/schemas/update-manifest.json`'s `files[].url` pattern aligned with the runtime allow-list.
- **Windows cached-installer trust:** fresh-download `verifyUpdateCodeSignature` and every Windows `safeQuitAndInstall()` attempt independently check valid Authenticode (with `X509VerificationFlags.IgnoreNotTimeValid` on `X509Chain.Build` because `Get-AuthenticodeSignature` validates the 72-hour Trusted Signing leaf lifetime at the RFC 3161 timestamp time), `hasTimestamp === true`, a cryptographically verified X.509 chain in Node (`X509Certificate`) terminating at the pinned Microsoft Identity Verification Root Certificate Authority 2020 SPKI SHA-256, the Trusted Signing intermediate prefix (`^Microsoft ID Verified CS `), the compiled `ALLOWED_WINDOWS_PUBLISHERS` allowlist and full leaf Subject DN, the Code Signing EKU (`1.3.6.1.5.5.7.3.3`), and PE `ProductVersion`/`FileVersion` matching the target version. The packaged list is generated from the shared `ALLOWED_WINDOWS_PUBLISHERS` constant and cannot broaden installation trust. Upstream 6.8.9 cache hits bypass its download hook; never treat cached metadata as proof of trust. Install verification captures the pending artifact and generation, blocks overlapping admitted downloads/installs, and rejects stale verification. Rejection clears pending metadata and the prepared sentinel without releasing the quit veto, even if eviction fails. Verification-to-execution is not atomic: a local cache writer can replace bytes before OS execution, including delayed NSIS elevation/shell fallback.
- **Monotonic version floor & sentinel serialization:** `updateSafety.ts` persists `highestInstalledVersion` atomically (`0600`) in `userData/update-stability.json` and rejects updates at or below `max(currentVersion, highestInstalledVersion)` using zero-dependency SemVer 2.0 comparison (`src/shared/updateVersion.ts`). `main.ts` acquires `app.requestSingleInstanceLock()` before `app.whenReady()` with an early `if (!gotTheLock) return;` guard. `update-sentinel.json` carries `pid` under an exclusive token-owned `update-sentinel.lock` (`O_CREAT | O_EXCL`), and `checkUpdateSentinel()` returns `{ type: 'in-progress' }` (skipping rollback/purge) while the lock is held, the preparing PID is alive, or within a 20s post-exit installer handoff grace window.
- **Updater cleanup boundary:** share `UPDATER_CACHE_DIR_NAME = 'ConcordVoice'` between build and runtime. Resolve only `<platform cache>/ConcordVoice/pending` (Windows `LOCALAPPDATA` or `~/AppData/Local`; macOS `~/Library/Caches`; otherwise `XDG_CACHE_HOME` or `~/.cache`), never `userData` or a persisted manifest path. Refuse relative targets and symlink/non-directory application or pending roots; unlink child symlinks without traversing them. Preserve cache-root `current.blockmap`, logs, and historical installation siblings. Report absent/purged/failed honestly. Finalization and deferred cleanup retain the retry marker on failure; rollback and discard do not create one. Stable-path checks do not prevent hostile concurrent ancestor replacement.
- `spaLoader.ts` handles remote SPA hot-update flow
- Honors `spaUrl` **only when the persisted API base is the hosted service** (`PRODUCTION_API_BASE`, exact origin). Any other server, self-hosted included, runs the bundled renderer and is never asked for client config, because the remote SPA gets the full IPC surface. The config is fetched from `PRODUCTION_API_BASE` itself, not the persisted string. Then validates `spaUrl` over HTTPS + the `https://spa.concordvoice.chat` origin pin + non-legacy path + `spaIpcContract` version match (remote navigation is planned to give way to verified local bytes)
- Never load unvalidated or untrusted remote URLs
- **Linux update signature verification:** Linux update artifacts (`.AppImage`/`.deb`/`.rpm`) are signature-verified **at install** inside Concord's own `safeQuitAndInstall()` (`updater.ts`), before delegating to `autoUpdater.quitAndInstall()`. The client fetches the per-artifact signed manifest envelope (`<artifact>.sig.json`, `schemaVersion: 1`, canonical base64 `payload` binding `name`, `version`, `type`, `arch`, and `sha512`, plus canonical base64 64-byte Ed25519 `signature`) from the static public recovery feed (or Pilot feed), enforces a streamed 16 KiB size cap, fatal UTF-8 decoding, and duplicate-key rejection, verifies the Ed25519 signature over the exact raw decoded payload bytes *before* parsing the payload JSON (`verifyLinuxSignature.ts`) against the **bundled** public key (`linuxUpdatePublicKey.ts`), and checks `name`, runtime-derived package `type`, `arch` (fail-closed if unsupported), and streamed SHA-512 — **with no fallback to legacy raw `.sig`**. (Release-Ops continues emitting legacy `.sig` for `<= v0.6.2` clients.) This is the **out-of-band gate Linux needs** because electron-updater's `verifyUpdateCodeSignature` hook is **Windows-only** (`NsisUpdater`); the Linux/mac updaters never call it. Fail-closed: every failure refuses the install. The user message distinguishes cryptographic/metadata/digest failures (`kind: 'tampered'` → `{ securityEvent: true, subtype: 'signature-failure' }`) from availability/format failures (`kind: 'unavailable'` → retryable non-security message). The `.sig.json` fetch MUST use Electron `net.fetch` against the static public recovery feed (or Pilot ticket flow) — never a renderer-controlled URL, custom session, or Node `https`. See ADR-0026 (not in this repository), [`docs/policies/update-trust-model.md`](../../../docs/policies/update-trust-model.md) §Linux, and `docs/runbooks/refresh-linux-update-key.md`. macOS (Gatekeeper/notarization) and Windows (Authenticode allowlist) are unchanged.
- **Remote SPA host:** the SPA bundle is served by **Cloudflare Pages** at a constant URL `https://spa.concordvoice.chat/index.html`. Pages performs atomic deploys, so `SPA_URL` in `spa.env` is a constant (no per-SHA path, no `${SHA7}` substitution). `app://concord` bundled-fallback is unchanged. Cross-origin consequence: `spa.concordvoice.chat` must be added to `ALLOWED_ORIGINS` AND `WEBAUTHN_RP_ORIGINS` (passkey login from the remote SPA origin); see the deployment rules "Canonical Writer for /opt/concord/spa.env" (not in this repository).
- **Pages missing-asset caching guard:** two pieces defend a hashed-asset request that is briefly missing during a deploy-propagation window. **(1)** `desktop/public/404.html` — Cloudflare Pages treats a project **without** a top-level `404.html` as an SPA and serves `index.html` (`200 text/html`) for **every** unmatched path, including a missing `/assets/<hash>.js`; its presence makes a missing path return a **genuine 404** instead (no wrong-MIME `200` executed as a module, which fails with "Expected a JavaScript-or-Wasm module script but the server responded with a MIME type of text/html"). **(2)** `desktop/functions/assets/[[path]].js` — a Cloudflare **Pages Function** that forces `Cache-Control: no-store` on the fallback. This is REQUIRED because `public/_headers` marks `/assets/*` `immutable` but is **URL-matched and status-blind**, so *both* the real `200` asset **and** the fallback (`404`/HTML) inherit `immutable` — meaning the 404.html alone would still let a propagation-window client cache an **immutable 404** for hours (still a white screen). The Function passes real assets (`200`, non-HTML) through untouched and rewrites only the fallback (`404`, or any `text/html` at an `/assets/*` path) to `no-store`, so the client recovers on the next request once the asset propagates. It is file-based (NOT a top-level `_worker.js`) so `context.next()` still applies `_headers`/`_redirects`; a `_worker.js` bypasses both. `deploy-spa.sh` runs wrangler with `--cwd desktop` so `functions/` (and `wrangler.toml`) are discovered. Real assets are unaffected and hash-routed navigation is safe (`HashRouter` → the server only ever receives `/`). Regression-locked by `tests/unit/main/spa404Fallback.test.ts` (404.html self-containment) + `tests/unit/functions/assetsCache.test.ts` (the Function). Do NOT delete either, do NOT move the Function into `public/` (it must be compiled, not served as a static asset), and do NOT substitute a `_redirects` `/assets/* … 404` splat: Cloudflare's "redirects are always followed regardless of whether an asset matches" would 404 the **real** assets too.
- **Pages post-deploy propagation check:** `main-cd.yml` (not in this repository) keeps the missing-asset probe and real-asset verification as separate bounded `8 × 20s` checks. Every real-asset attempt fetches a fresh `/`, extracts that response's hashed JavaScript path, and immediately probes only that path; success requires `200 + immutable`. Missing extraction, a non-200 status, or missing `immutable` retries, and exhaustion fails with the last path/headers. Do not hoist asset extraction outside the retry loop — an index may advance deployment generations while Pages propagates.
- **SPA deploy contract:** see ADR-0001 (not in this repository). `spa.env` is a generated artifact (CI-enforced via the `static-guards` job, which invokes `infrastructure/deploy/verify-spa-env.sh --mode=pr`). Renderer self-heal lives in `src/main/spaSelfHeal.ts` (recovery primitive, R2 retry) + `src/main/spaSelfHealMainFrame.ts` (pure filter helpers) + `src/renderer/spaSelfHealClient.ts` (renderer-side detection). Self-heal modules are host-agnostic — the origin is derived at runtime from `spaUrl`, not hardcoded. Hand-edits to `spa.env` are rejected by the attribution check — for incident-response rollback, `gh workflow run main-cd.yml -f break_glass=true -f break_glass_reason="<incident, impact, approver>" -f force=true -f ref=<commit-sha>` (`force` is a STRING per spec Invariant 7).
- **Runtime SPA reload + launch-time retry:** `resolveSpaSource` runs ONCE at launch with a 5s `net.fetch` timeout and no retry; a cold-start network (DNS/TLS/CF-edge not yet warm) loses that race → bundled fallback, sticky for the session. Two recoveries: (1) a bounded **launch-time retry** (`scheduleSpaSourceRetry`, `[4s, 10s]`, `main.ts`) fires only on an *unexpected* bundled fallback (`isUnexpectedBundled`), re-resolves on a now-warm network, and switches bundled→remote; (2) a user-triggered **"Load latest UI"** (Settings ▸ About) via `spa:reloadLatest`, which re-resolves and navigates the live window with no restart. Both go through the single `applySpaDecision(window, decision)` helper — `setRemoteSpaState(url)` BEFORE `loadURL` (load-bearing so will-navigate / pop-out admission / openExternal / SSO / versionInfo origin consumers key on the actual origin), fail-closed to `app://concord`. **Security invariant:** the renderer only TRIGGERS; the `spa:reloadLatest` / `spa:checkForUpdate` IPCs take **zero args** — no renderer-supplied URL — and re-run all of `resolveSpaSource`'s validation, so a compromised renderer cannot choose the origin. `spa:reloadLatest` rejects an untrusted sender frame (`isPermittedFrameUrl`) FIRST. Do NOT add a reload path that accepts a URL from the renderer or that bypasses `applySpaDecision`. `spa:checkForUpdate` reports bundled-vs-remote + a SHA-256 `index.html` byte-diff (`hashEntryHtml`) — a binary "newer UI bytes available", NOT a version (`/client/config` exposes no SPA build id; the SPA URL is constant). Both IPCs are `app.isPackaged`-gated.
- **No-cache SPA loads + automatic freshness checks:** SPA config fetches, entry-hash fetches (`hashEntryHtml`, which returns `null` on a non-`ok` response — fail-closed, no false "bytes match"), self-heal remote reloads, and `applySpaDecision`'s `loadURL` all use targeted no-cache options (`net.fetch(..., { cache: 'no-store', headers: no-cache })` and `loadURL(..., SPA_NO_CACHE_LOAD_OPTIONS)` — `spaLoader.ts`), so a deploy is never masked by a stale cached `index.html`. There is no global `session.clearCache()` on the normal path. **`spa:reloadLatest` is not user-triggered only:** the renderer's `clientConfigService` *programmatically* invokes `spaUpdate.checkForUpdate()`/`reloadLatest()` on a schedule — startup, the 5-min poll, window `focus`, and `visibilitychange→visible` — **single-flight**, **rate-limited to 60s** (bypassed only while a deferred reload is pending), and **deferred while a call is active** (voice connecting/connected/reconnecting, screen share, or DM `callState.kind !== 'idle'`). A deferred reload retries on the next check once safe; the deferred intent clears when the server reports no newer bytes OR remote is unavailable (so it cannot stick true and bypass the rate-limit indefinitely). The renderer still only TRIGGERS — the zero-arg, sender-validated, origin-deriving security invariant above still holds.
- **Single-writer invariant for `/opt/concord/spa.env`:** the canonical-writer discipline for all `/opt/concord/<path>` source-of-truth files (`.env`, `releases/`, `spa.env`) lives in the deployment rules "Canonical Writer for /opt/concord/spa.env" (not in this repository). Brief: `infrastructure/deploy/deploy-spa.sh` is the SOLE writer; the spa.env rsync uses `--inplace` to preserve the destination inode (required because the file is bind-mounted as a single file in docker-compose.production.yml — an atomic replace creates a new inode the mount cannot see). The SPA bundle itself lives on Cloudflare Pages, NOT at `/opt/concord/spa/`; there is no `SPA_DIR` config.
- **macOS differential updates:** macOS releases carry a sibling `ConcordVoice-<v>-macos-<arch>.zip.blockmap` (electron-builder-format content-defined block manifest). It is generated in the **release job** of `build-desktop.yml` via the `app-builder-bin` devDependency — run against the *normalized* `.zip` after `Normalize artifact filenames` and before manifest generation (so the name is correct with no build-job changes), then attached to the GitHub Release and synced by `sync-releases.yml` unchanged. `latest-mac.yml` advertises `blockMapSize` per the optional field in `desktop/schemas/update-manifest.json` (the manifest generator stats the sibling `.blockmap`). electron-updater fetches the NEW version's `<zip-url>.blockmap` (200, not 404) to perform changed-block downloads instead of a full ~122 MB download; `internal/updates/handler.go` serves it as `application/octet-stream` (binary 24h cache, unchanged). **Bootstrap (do NOT mistake for a regression):** the macOS differential path also needs the *previous* version's blockmap — from the client-local `current.blockmap` cache, or (fallback) the server. `current.blockmap` is empty until the first post-blockmap update completes, and `sync-releases.yml`'s `rsync --delete-after` keeps only the latest release's blockmap (server-fetch fallback 404s), so differential engages from the **second** consecutive update a client receives after its first blockmap release; the fallback is always a safe full download. Realized byte-savings are unmeasured/not guaranteed positive (post-hoc blockmap over a forge-built zip). Server-side N-1 blockmap retention in `sync-releases.yml` (a canonical-writer change under the deployment rules) is what makes the server-fetch fallback work, so differential engages one hop earlier. Do NOT migrate the artifact toolchain to electron-builder to "improve" this (ADR-0020 D4-b, rejected). See [ADR-0020 §D4-a](../../../docs/adr/0020-desktop-app-naming-and-update-cache.md).
- **Public-mirror releases:** signed desktop
  releases (v0.2.0+) are mirrored to the public
  `Concord-Voice/Concord-Voice` Releases page by `main-ci.yml` calling
  `.github/workflows/publish-public-mirror.yml` (not in this repository) beside the production asset
  sync after `build-desktop.yml` reports a successful release and its tag.
  `build-desktop.yml` retains the same direct call only for standalone manual
  release dispatches. The workflow's `release:published` trigger remains a
  backup for non-`GITHUB_TOKEN` publishers, but `workflow_call` is the normal
  path because `GITHUB_TOKEN`-created releases do not reliably trigger
  downstream workflows. The path is the `release-mirror` job in
  `.github/workflows/publish-public-mirror.yml` →
  `scripts/public-mirror/mirror-release.sh` (version-floor + asset allowlist +
  leak-safe notes live in `scripts/public-mirror/lib.sh`, regression-locked by
  `test-mirror-release.sh`). The public mirror release is published
  **non-prerelease** so `/releases/latest` resolves; existing immutable public
  releases are verified, not clobber-uploaded. `UpdateSecurityBanner.tsx`'s
  `DOWNLOAD_URL` points at that public page, and packaged `electron-updater`
  uses the same public `releases/latest/download` feed. API-host `apiBase`
  never steers binary updates. The release-mirror job dispatches
  the public repo's `public-release-attestation.yml` workflow and verifies each
  public release asset with signer-workflow constraints before the mirror job
  can trigger the marketing-site rebuild; this is public distribution
  provenance, not private build provenance.

## Desktop packaging trust split

Pull requests package through `build-desktop.yml`'s six unsigned `release-build`
legs, and only when a packaging input changed (its `pull_request.paths`, which
must cover `classify-release.sh`'s shell list). That run is deliberately unsigned
and read-only: no environment, signing secret, OIDC, attestation, release,
publish, or promotion edge may be added; its 7-day artifact uploads are unsigned
and promote nothing. `verify-unsigned-desktop.py` enforces this. No ruleset
requires its checks. The macOS arm64 PR leg runs on `macos-15` and adds the
packaged preload and Electron runtime probe (#118).

Signed releases use a separate static six-platform `release-build` matrix:
Windows, macOS, and Linux at both x64 and arm64. `build-desktop.yml` is
**dispatch-only** for releases: the trusted path is a
`workflow_dispatch` run on exact `refs/heads/main`, either dispatched by
`main-ci.yml` after all scan/build/Sonar gates (binding its gated commit via
the `expected_sha` input, which `detect-release` verifies fail-closed against
main HEAD) or dispatched manually by an operator (empty `expected_sha` =
release current main HEAD). `workflow_call` is forbidden — a called workflow's
`secrets` context never receives `desktop-release` environment secrets even
though the environment binds for OIDC.
Every release leg checks out `${{ github.sha }}` and then verifies exact HEAD.
Only `release-build` and `release` may use `desktop-release` or signing values.
The release job consumes same-run `release-build` artifacts only; PR and
cross-run artifacts are never promoted. `GOOGLE_OAUTH_CLIENT_SECRET_DESKTOP`
resolves at repository scope directly inside the standalone run and is
non-signing native build configuration, not part of the
`desktop-release` inventory. See ADR-0032 (not in this repository).

## Supply-chain hardening (GitHub Actions)

- Every repository-qualified action referenced in `.github/workflows/**`, `.github/actions/**`, or the public-mirror overlay MUST be pinned by full commit SHA, including GitHub-owned `actions/*` and `github/*` actions. Enforcement is a **single upstream Semgrep rule** — `yaml.github-actions.security.github-actions-mutable-action-tag.github-actions-mutable-action-tag`, carried by the `p/owasp-top-ten` pack **only** (`p/security-audit` does not contain it), at `WARNING` severity. [`semgrep.yml`](../../../.github/workflows/semgrep.yml) runs it un-excluded; findings reach Code Scanning as tool `Semgrep OSS` / category `semgrep-community`, where the `Desktop Code Scanning Gate` ruleset blocks merges at `errors_and_warnings`. The community step's in-job "non-blocking" comment refers only to that step's exit code — the ruleset blocks, the job does not. Because the pack is fetched from the registry at scan time and `SEMGREP_VERSION` pins only the engine, an upstream removal or downgrade would delete that gate with no repo-side signal; [`.semgrep/tests/action-ref-canary.test.yaml`](../../../.semgrep/tests/action-ref-canary.test.yaml) plus the canary step in the same workflow assert on every PR that the rule still fires AND still permits full SHAs and local `./` refs, failing closed otherwise. The trailing `# vX.Y.Z` comment is load-bearing for Dependabot and human reviewers: keep it accurate and **BARE**. Dependabot rewrites only a trailing comment matching exactly `# vX.Y.Z`; put explanatory annotations on their own line ABOVE `uses:`. A suffix after the version leaves the comment stale on the next bump. The SonarQube detect-secrets pragma must likewise remain on its own preceding line. The bare-comment convention is review-enforced, not linted.
- Local actions (`./.github/actions/<name>`) are first-party by construction — they live in this repo and pass through normal PR review. No pinning required.
- **Upgrade procedure:** see `docs/runbooks/upgrade-sha-pinned-action.md`. The runbook covers: when to upgrade, pre-flight checks, SHA resolution via `gh api`, provenance verification, the `supply-chain upgrade` PR label contract, smoke-dispatch path per action category, and rollback procedure.
- Do not upgrade SHA-pinned actions speculatively. Each upgrade is a supply-chain trust delegation; the operational cost of "staying current" is non-trivial.

**Custom base images:** the SHA-pin discipline extends to Docker base images that Concord publishes to GHCR. Consumer Dockerfiles MUST reference the published image by manifest digest (`FROM ghcr.io/.../<name>@sha256:<digest>`), not by floating or date-stamped tag. The same rule applies to any Concord-published GHCR base image a Dockerfile in this repo consumes.

**Build-time dependencies in the desktop signing pipeline:** the same pin-the-artifact discipline extends to npm build dependencies that participate in the signed release. `app-builder-lib` is a `desktop` **devDependency** consumed by the local NSIS and DMG makers (`build/makerNsis.ts` and `build/makerDmg.ts`, see § "Windows packaging" above) and is declared with an **exact version, no caret** — `"app-builder-lib": "26.15.3"`. The pin is mandatory, not stylistic: the desktop build *is* the signing path (the `desktop-release` environment, Azure Trusted Signing, Apple notarization — ADR-0032, not in this repository), so a build-time dependency that floats on `npm ci` is a supply-chain exposure rather than a developer-convenience question. Pinning forces every version change to arrive as a reviewable dependabot PR triaged through `/weekly-deps` — the same governance shape as the digest-pinned `node-buildtools` base image above (pin the artifact, review the bump, never float; the difference is the refresh trigger — dependabot proposal or CVE, not a quarterly cadence). The delegation is large: the tree includes targets Concord does not use (`dmg-builder`, `electron-builder-squirrel-windows`) that arrive as declared dependencies and cannot be pruned selectively. The existing `npm audit` gate and Shai-Hulud IOC scan cover the new tree automatically once it is in the lockfile. Do NOT relax the pin to `^`, and do NOT add another build-time dependency to the desktop signing pipeline without the same exact-pin-plus-recorded-here treatment. Decision of record: [ADR-0034](../../../docs/adr/0034-windows-nsis-migration.md) (accepted with exactly these two obligations).

**Upstream public-registry images on the deploy path are pinned by exact tag plus digest.** Every `FROM` in a deployable Dockerfile, and every `image:` that the shared `docker-compose.yml` runs on a managed or self-hosted host, names an exact version and its index digest (`redis:8.10.2-alpine@sha256:…`), never a floating tag such as `redis:7-alpine`. A floating tag does not float on a long-lived host. Compose pulls only a missing image, and a deploy rebuild (`concord-ctl.sh` runs `up --build`) reuses the cached `FROM`, so the host keeps whatever it first pulled. The digest makes the running version a reviewed fact and each change a diff. Dependabot keeps the pins current: the `docker` blocks cover Dockerfiles and the allow-scoped `docker-compose` block covers `redis` and `nats` (see the deployment rules § Dependabot coverage and cadence, not in this repository). The accepted cost is a dependency-container restart on the first deploy after each merged bump.

- **Outside this rule:** the `tools` profile (`pgadmin`, `redis-commander`, local debugging only), `docker-compose.failover.yml` (an optional HA overlay that no deploy script loads), and CI service containers.
- **Own discipline:** Concord-published bases (above), MinIO, and coturn, whose exact image and digest `copy-certs.sh` checks as the TLS key target's identity. Dependabot's compose block excludes MinIO and coturn for those reasons.

**Buildtools publisher parent.** `infrastructure/docker/buildtools/Dockerfile` pins its parent as `FROM node:<tag>@sha256:…`, which also satisfies Scorecard's `PinnedDependencies`. Beyond the rule above, re-resolving that digest is a **mandatory pre-dispatch step** of the refresh procedure, because that image is one Concord **publishes**: its parent pin controls the provenance of an artifact Concord's own consumers then digest-pin against. Ordering is load-bearing — the publish builds from the committed digest, so a stale pin publishes a stale image and is caught only after the push. See the refresh runbook §3 and §10. The `node` major is deliberately not named here; it is derived from that Dockerfile's own FROM line by the publish workflow.

## `always()` and explicit dependency-result checks

Jobs that must report a result after a dependency fails or skips MUST account
for GitHub Actions' implicit transitive-skip behavior: use a justified
job-level `always()` and explicitly inspect the needed jobs' results. Put the
success checks where they match the job's role: privileged release jobs check
success in the job condition; an unprivileged result reporter can always run,
then check every required result in its step. The required PR build result
uses this pattern in a workflow sourced from protected `main`; a reporter in
PR-owned `pr-ci.yml` would not be an independent merge authority because the PR
could change its condition or logic. The trusted workflow does not run
SonarCloud against partial coverage. See ADR-0018 (not in this repository).

Release jobs in `.github/workflows/build-desktop.yml` (and any future workflow
that fans out through detection and build phases) MUST combine `always()` with
explicit per-need `.result == 'success'` checks in the job condition. This
preserves the ADR-0004 anti-cascade-skip contract without weakening the
packaging trust boundary (§ "Desktop packaging trust split").

**Required pattern for release jobs:**

```yaml
release:
  needs: [detect-release, release-build]
  if: >-
    always() &&
    github.repository == 'Concord-Voice/Desktop' &&
    github.ref == 'refs/heads/main' &&
    github.event_name == 'workflow_dispatch' &&
    needs.detect-release.result == 'success' &&
    needs.release-build.result == 'success' &&
    needs.detect-release.outputs.should_release == 'true'
  # ... privileged signing + GitHub Release creation steps
```

**Required pattern for result reporters:** keep the reporter unprivileged and
make its step fail unless every required upstream job succeeded. In
`.github/workflows/required-pr-build.yml`, the reporter checks IOC, build, and
the warning publisher after `always()` admits it. SonarCloud remains a separate
org-required App check and continues to skip when the ordinary PR build fails,
preserving its full-coverage requirement. The workflow itself is sourced from
protected `main` by the `Desktop Required PR Build` ruleset; activation and
post-merge canaries are documented in the branch-protection policy.

**Why this matters:**

- `always()` prevents GitHub's implicit transitive-skip behavior from bypassing
  the job before its explicit classification logic runs.
- The `detect-release` and `release-build` success checks are mandatory with
  `always()`; bare `always()` would admit failed or cancelled trusted builds.
- Exact repository/ref/event guards remain mandatory. In particular,
  `result != 'skipped'` is invalid because it also accepts `failure` and
  `cancelled`.

**The `should_release` typing foot-gun:**

- `should_release` is emitted as a shell string (`"true"` or `"false"`), so compare as `needs.X.outputs.should_release == 'true'` (string literal), NOT bare `needs.X.outputs.should_release` (which truthiness-tests the string presence, not its value — both `"true"` and `"false"` are truthy strings).
- Same class of foot-gun as `workflow_dispatch` input booleans: GHA's `inputs.<name>` is always a string when sourced from `workflow_dispatch`, never a real boolean.

**Justification-comment requirement:** Every `always()` in a
workflow MUST carry an inline justification comment explaining the
transitive-skip behavior and the explicit result checks that replace implicit
`success()`. Without it, the workflow lint hook rejects the file.

**Reference:** ADR-0004 Desktop release contract (not in this repository). Without this discipline a path filter's transitive skip can strand a release: bumped on main, never tagged.

## `app://` scheme for bundled SPA serving

The bundled-fallback renderer (when `spaLoader` decides `mode: 'bundled'`) loads from `app://concord/index.html` rather than `file://`. The `app://` scheme is registered in `desktop/src/main/main.ts` (top-level, before `app.whenReady`) via `protocol.registerSchemesAsPrivileged` with the privileges:

- `standard: true` — URL parsing, document loading semantics
- `secure: true` — treated as a secure context (WebCrypto, ServiceWorker)
- `supportFetchAPI: true` — `fetch()` works from `app://` pages
- `corsEnabled: true` — browser issues CORS preflights from `app://` origin (load-bearing: without it, browser-CORS against the server allowlist fails)

The protocol handler (`protocol.handle('app', ...)`) delegates to `appProtocol.ts`'s pure resolver, which validates the host (must be `'concord'`), rejects path-traversal (raw `..`-segment scan with case-insensitive scheme/host slice for defense-in-depth, plus `path.resolve` boundary check), and resolves to an absolute path inside the asar bundle root. Files are served via `net.fetch(pathToFileURL(absolutePath).href)` so asar paths resolve transparently and Windows drive-letter paths are handled correctly.

**When to use `app://` vs `file://` vs HTTPS:**

| Surface | URL | Why |
|---------|-----|-----|
| Bundled SPA (packaged build, fallback path) | `app://concord/index.html` | Renderer must have a non-`null` `Origin` for browser-CORS to work against the server's allowlist |
| Cached SPA (packaged build, signed LKG cache) | `spa-cache://concord/index.html` | Same non-`null`-`Origin` / browser-CORS rationale as `app://concord`; the cache origin must be in the server allowlists too |
| Remote SPA (packaged build, hot-update path) | `https://spa.concordvoice.chat/index.html` (Cloudflare Pages, constant URL) | hosted API base only; spaLoader requires https, the `spa.concordvoice.chat` origin and a compatible contract |
| Dev mode | `http://localhost:3001` (Vite) via `loadDevRendererWithFallback` | The `app://` scheme is gated on `app.isPackaged`, so it does not exist in dev |

**Adding new bundled-asset URLs:** to load a new bundled path, use `app://concord/<path>`. The path resolves to `<bundle-root>/<path>` after path-traversal rejection. Do NOT use `file://` for bundled assets in packaged mode — that origin is `null` and breaks CORS.

**API URLs fed to `<img>` / `<video>` / `<audio>` `src` attributes MUST be absolute.** Browsers resolve relative URLs against `document.baseURI`, which is the renderer origin. In bundled mode that origin is `app://concord/` — the `app://` protocol handler only resolves to asar bundle files, so a relative `/api/...` path dead-ends at the protocol handler with `net::ERR_UNEXPECTED`. Use `runtimeServerBase.ts` helpers (`apiUrl`, `mediaUrl`, `getApiBase`) so SaaS/default builds use `API_BASE` and validated self-hosted sessions use the selected origin. Fetch-via-`apiClient` is unaffected because it prepends the active runtime API base itself; this rule applies specifically to URLs that bypass `apiClient` and flow into HTML element `src` props (e.g., the KLIPY media proxy via `rewriteMediaUrl` in `services/messaging/gifProvider/klipyClient.ts`).

**Avatar/banner/icon display:** the same rule covers profile/server media, not just KLIPY. The control-plane emits avatar/banner/server-icon URLs as relative `/api/v1/media/{avatars,banners,server-icons}/*` paths (the documented contract, accepted by the `MediaURL` zod schema in `types/ws-events.ts`), and rendered raw in `<img src>` they break on the remote SPA (resolved against `spa.concordvoice.chat`, not the API host). Use the dedicated **`resolveMediaUrl`** helper (`src/renderer/utils/ui/resolveMediaUrl.ts`) — delegates leading-`/` paths to `runtimeServerBase.mediaUrl()` so they use the active runtime API base, passes `data:`/`blob:`/`http(s)://` through unchanged, returns `undefined` otherwise (at least as strict as the `MediaURL` schema on dangerous schemes — `javascript:` etc. never reach an `<img src>`). Every direct media `<img src>` wraps it; `useImageUpload` applies it to its `preview` (display) while keeping `imageUrl` (the wire value re-sent to the server) **relative** — do NOT absolutize `imageUrl`, that round-trips an absolute URL back to the server and breaks the relative contract. A renderer ESLint `no-restricted-syntax` guard fails a raw media `<img src>` whose `src` references a known server-media field (`avatar_url`/`avatarUrl`/`header_image_url`/`icon_url`/`banner_url`/`server_icon`) — when introducing a new server-media field name, add it to that selector (regression test: `desktop/tests/unit/main/eslint-resolve-media-url.test.ts`).

**Sender-frame validators:** `isPermittedFrameUrl` (in `frameValidation.ts`, the shared attestation/sso/openExternal validator) accepts `app://concord` as a valid origin in packaged + bundled mode using `protocol === 'app:' && host === 'concord'`. The straightforward `origin === 'app://concord'` does NOT work — WHATWG URL spec returns the literal string `"null"` for `URL.origin` on non-special schemes (verified). It additionally accepts `spa-cache://concord` (the signed LKG cache origin) via the identical protocol+host parse against `SPA_CACHE_SCHEME`/`SPA_CACHE_HOST` (`isBundledAppUrl`). So the validator inventory is: `isPermittedFrameUrl` **accepts** `app://concord` **and** `spa-cache://concord`, while `validateSelfHealSenderFrame` (in `spaSelfHealMainFrame.ts`) intentionally **rejects** both because bundled mode is the terminal state of self-heal — there is no further fallback to recover to. (If `isPermittedFrameUrl` refuses the bundled origin, the bundled build's per-request `attestation:get-token` IPC throws "untrusted sender frame", and a renderer that awaits that optional token unguarded loses all API connectivity.)

**Server-side requirement:** the server's `ALLOWED_ORIGINS` must include `app://concord` for browser-CORS to succeed. The code default in `services/control-plane/pkg/config/config.go` includes it for dev/test/CI; production env var must be updated separately by the operator before shipping a client build with the `app://` scheme registration.

The signed LKG SPA cache origin `spa-cache://concord` carries the **identical** requirement and is mirrored alongside `app://concord` on every allowlist surface — the `ALLOWED_ORIGINS` dev default (`config.go`), and the production compose literals for both control-plane and media-plane — and must be there **before** the cache is activated. `WEBAUTHN_RP_ORIGINS` needs neither scheme: ceremonies from both origins run in the security-key window, so it must carry `https://spa.concordvoice.chat` on the official service and the server's own https origin on a self-hosted one (§ "Security-key window").

The mobile app's origin `app://concord-mobile` rides the same `ALLOWED_ORIGINS` surfaces (dev default in `config.go`, the production and staging compose literals for both planes, the public overlay and `deploy.env.example`). A native iOS WebSocket otherwise sends an `Origin` derived from the server URL, which the control plane's `CheckOrigin` rejects with 403 unless that host happens to be listed, so the mobile client must send this fixed origin explicitly. Browsers cannot forge it: a web page's `Origin` is always its own scheme and host. It is **not** added to `WEBAUTHN_RP_ORIGINS`, because a native passkey ceremony is bound to the app's associated domain, not to this origin. An operator who sets `ALLOWED_ORIGINS` explicitly must add `app://concord-mobile` before mobile clients connect.

**WHATWG URL gotchas to remember:**
- `URL.origin` for non-special schemes returns `"null"` (literal string). Use `protocol === 'app:' && host === 'concord'` instead.
- `URL.pathname` silently strips `..` segments during construction. Defense-in-depth requires inspecting the raw URL string for `..` before parsing.
- Non-special schemes preserve host case (unlike `http`/`https` which normalize to lowercase). Use case-insensitive comparison for the scheme/host prefix slice.

**Reference:** spec at `docs/superpowers/specs/2026-05-02-830-bundled-spa-cors-design.md`.

## Machine Identity
- `machineId.ts` provides device binding via hardware fingerprint
- Machine ID is UUID format, validated by server middleware

## External-link scheme policy

The desktop client has four external-link surfaces, with different scheme policies justified by different consent models:

| Surface | File | Allowed schemes | Why |
|---------|------|-----------------|-----|
| `setWindowOpenHandler` | `src/main/connectionSession.ts` (`installNavigationGate`, installed on every webContents in `web-contents-created`) | `https:` | Passive nav — fires for `<a target="_blank">` and `window.open()`. Every open is denied except the one call pop-out shape, which keeps its initial empty document and loads no URL (§ "Call pop-out window"). Of the denied opens, only the foreground connection's bound primary has its `https:` target externalized. |
| `will-navigate` (with externalization safety net) | `src/main/connectionSession.ts` (`installNavigationGate`'s `will-navigate` listener) | `https:` | Passive nav — fires for redirects, programmatic nav, bare `<a>`. Externalized for the foreground connection's bound primary only; a background primary or an unbound call pop-out is prevented and nothing opens. |
| `open-external` IPC | `src/main/ipc/openExternal.ts` | `http:`, `https:`, `mailto:` | User-initiated — fires only on explicit click of a Markdown-rendered link. The click is consent. Admitted from the foreground connection's bound primary only (`app-global-mutate`); a background connection or a call pop-out gets `untrusted-sender`. |
| Billing launcher | `src/main/billing/billingWindow.ts` | `https:` (`window.open` and downloads go to the OS browser; main-frame navigation allowlisted to the Stripe custom domain and 3DS host) | Stripe-hosted pages only; the return URL is intercepted. |

**Rationale:** the navigation handlers fire passively (no button was clicked — a redirect or programmatic nav happened). Stricter posture is appropriate because the user has not exercised conscious consent. The IPC handler fires only on explicit user click of a visibly-rendered Markdown link; the user has read the URL and decided to proceed. Different consent model → different scheme posture.

**When adding new external-link surfaces:**
- If the surface fires passively (browser-default navigation, programmatic JS, redirects), adopt `https:`-only.
- If the surface fires on explicit user click of a UI element that displays the URL, the broader `http:`/`https:`/`mailto:` policy is acceptable (with sender-frame validation).
- Renderer code: use `<a target="_blank" rel="noopener noreferrer">` as the canonical pattern. The `no-restricted-syntax` rule in `eslint.config.mjs` enforces this for bare `<a href="https://...">` literals.
- **Server-stored (user-supplied) URLs MUST route through the `open-external` IPC handler** (`window.electron.openExternal(url)`) in an `onClick`, in addition to carrying `target="_blank" rel="noopener noreferrer"`. `setWindowOpenHandler` is `https:`-only and silently drops legacy `http://` URLs; the IPC path accepts `{http, https, mailto}` because the explicit user click is consent. Prior art: `SafeLink.tsx` (Markdown links) and `UserProfileModal.tsx` (profile links).

## Accepted risk: in-renderer compromise

A compromised SPA bundle that executes `window.location = 'https://evil.example'` will trigger `will-navigate`, which externalizes `https:` URLs to the OS browser. The user's OS browser would open the attacker-controlled URL. Only the foreground connection's bound primary is externalized, as only it may use `open-external`: `window.open` and `will-navigate` need no click, so a hidden connection's script could otherwise open the OS browser behind the visible one.

**This risk is accepted** because:

- A compromised renderer has many higher-leverage attacks available (DM key extraction via the `e2eeService`, IPC abuse to existing privileged channels, exfiltration of `localStorage`-staged secrets through attacker-controlled fetch URLs). Phishing-via-redirect is not where defense budget should be spent.
- The OS browser is the user's own trust environment — separate process, separate cookie jar, separate password manager. Routing a URL there is materially safer than rendering it in the Electron sandbox.
- The external-link policy's threat model (its design spec §6.1) explicitly scopes to drift defense, not in-renderer compromise.
- Mitigated upstream by the static public binary update feed plus artifact verification, and by the SPA loader's origin pins: only the hosted API base may select a remote renderer, and its `spaUrl` must be on `https://spa.concordvoice.chat`.

**Containment is per connection.** A compromised document reaches its own
connection's custody, session and generation through `connection-bound` channels, and
nothing of another connection's: the binding, not anything the page sends, chooses the
custody. What a compromised **foreground** document can still reach through
`app-global-mutate` channels (developer mode, hardware acceleration, relaunch, `update:*`,
content protection, `permission:request`/`openSettings`, `connection:create`/`activate`) is
the same set a single-connection renderer could reach. A **background** document cannot
reach them. Containment covers every channel: no `src/main` file registers outside
`registerIpc`.

**A compromised foreground renderer may acquire a FREE capture lease.** It can do so
explicitly through `capture:acquire` or implicitly through the legacy gate. This is the same
class as the foreground `app-global-mutate` exposure: without the lease the foreground
document could start capture anyway. What the lease adds is that a **background** document cannot
take a free lease, and no document can take a HELD one unless the user chooses Join in the
native consent ceremony, which a renderer cannot type into or abort.

**If this risk profile changes** (e.g., a future feature elevates the renderer's attack surface), revisit `will-navigate` to either suppress externalization for programmatic navigation or introduce a host allowlist.

See `docs/superpowers/specs/2026-04-26-754-externalize-blocked-nav-design.md` §6.

## CI runner discipline (ADR-0005 §3 / ADR-0013)

This section is the durable, review-enforced home for the runner-tier rule; the **rationale of record** lives in ADR-0013 (the *which*) and ADR-0005 (the *when*). Enforcement is by the `deployment-config-reviewer` agent at review time — **NOT** by this file's frontmatter glob, which is scoped to `desktop/**` and so does NOT auto-load when a `.github/workflows/**` file is edited. (The placement follows ADR-0013 §8's explicit instruction; the glob mismatch is a known limitation mitigated by the agent.)

**Inherit-by-default (ADR-0013 §8).** When adding or editing a workflow job, select the runner by job class from the matrix below. **Standard `ubuntu-latest` is the default and needs no justification.** Any deviation — a larger SKU, `macos-*-large`/`-xlarge`, self-hosted, or a Blacksmith `blacksmith-Nvcpu-ubuntu-2404` label — MUST carry an inline comment citing ADR-0013 + the ADR-0005 §3 evidence. Native `ubuntu-latest-arm64` for genuine arm64 correctness/fidelity work needs only a one-line comment citing ADR-0013 §3 (no measurement bar — it is a correctness choice; it is a *managed* runner that bills from minute 1, so keep it off high-frequency jobs).

**Per-job-class matrix (ADR-0013 §2 — abridged; the ADR is canonical):**

| Job class | Runner | Why |
|---|---|---|
| Lint / scan / verify / detect | `ubuntu-latest` / pinned Blacksmith | most short jobs use 2 vCPU; whole-module Go lint uses 4 vCPU after a measured CPU-bound profile |
| Unit / integration test | `ubuntu-latest` / pinned Blacksmith | shard first; measured desktop CPU demand supports 8 vCPU, and per-package Go databases allow `-p 2` on 4-vCPU shards |
| Static-analysis, server-side (SonarQube) | `ubuntu-latest` / pinned Blacksmith | wall-clock is SonarCloud server-side; runner size cannot help |
| Electron build — Linux/Windows legs | `ubuntu-latest` / `windows-latest` | low freq, not compute-bound |
| Electron build — macOS legs | `macos-latest`; larger is measure-first | only memory-pressured + human-blocking surface |
| Docker cache-cold (compose stack) | measured Blacksmith tier; currently 16 vCPU | preserve `--no-cache` and the local builder; sustained CPU demand was measured on 8 vCPU (ADR-0016) |
| arm64 smoke / native-arch test | native `ubuntu-latest-arm64` | QEMU is buggy + slow; native is correct + faster |
| Deploy / provision / sync / dispatch ops | `ubuntu-latest` | network/SSH-bound; runner compute irrelevant |

**Evidence bar for any sizing change (ADR-0005 §3).** Before merge, a runner-sizing change (SKU up/down, self-hosted, or a Blacksmith label change) MUST: (1) update this section if the rule itself changes; (2) link a before/after p95 wall-clock measurement artifact for the affected job(s); (3) record the cost-delta calculation in the PR/issue body. **A "CPU looks idle" observation is NOT sufficient evidence to downsize** — first verify the job is not server-side-latency-bound or timeout-cliff-exposed. The `sonar` and control-plane `Test + Coverage` jobs are the canonical traps (see their inline guard comments + ADR-0016).

**Applied:** `sonar` and control-plane `Test + Coverage` stay pinned at 4 vCPU with inline guard comments, and a downsize to 2 vCPU is declined: sonar is server-side-bound (a downsize buys nothing and risks a timeout cliff) and control-plane is CPU-bound (measured −43% on 4 vCPU; a downsize regresses it). An 8 vCPU control-plane *upsize* is a separate measure-first trial (ADR-0016). Full analysis: `docs/superpowers/reports/2026-06-17-pr1583-ci-deepdive-design.md`.
