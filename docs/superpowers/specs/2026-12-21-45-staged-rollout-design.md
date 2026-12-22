# Staged-Rollout Pattern for High-Risk Electron Releases (Issue #45)

- **Issue:** `Concord-Voice/Desktop#45` (Parent epic: `#48`, Milestone: `v1.0.0`)
- **Date:** 2026-12-21
- **Repositories:** `Concord-Voice/Desktop` (client, schemas, manifest scripts, runbook/docs) & `Concord-Voice/Release-Ops` (release manifest emission & operator rollout workflow)

---

## 1. Context & Constraints

High-risk Desktop releases (Electron major bumps, Chromium major bumps, `mediasoup` major bumps, native audio/capture ABI changes, updater/signing/fuse changes) carry elevated startup or renderer crash risk across heterogeneous user hardware.

The design is governed by four hard constraints:
1. **GitHub Immutable Releases (`immutable: true`)** are active on both `Concord-Voice/Desktop` and `Concord-Voice/Feedback`. Once a release is published, its `latest.yml`, `latest-mac.yml`, and `latest-linux.yml` assets cannot be overwritten via `--clobber`.
2. **Low-Telemetry Privacy Policy (`docs/privacy-policy.md` v1.2):** Desktop does not send automatic crash reports or behavioral analytics to Concord servers.
3. **No-Downgrade Rule:** `autoUpdater.allowDowngrade` must remain `false`. Rollout "rollback" means halting admission (`0%`) and rolling forward to a patched higher semver (`vX.Y.(Z+1)`), plus local crash-loop protection.
4. **Fixed Public Update Origins:** Binary updates use only `UPDATE_ENDPOINT_URL` (`https://github.com/Concord-Voice/Desktop/releases/latest/download`) and `ROLLOUT_POLICY_URL` (`https://raw.githubusercontent.com/Concord-Voice/Desktop/rollout-policy/rollout-policy.json`). Self-hosted servers never steer binary updates or remote SPAs.

---

## 2. Architecture: Two-Layer Rollout Control + Local Crash Guards

### 2.1 Layer 1 — Immutable Manifest Floor (`latest*.yml`)
- `desktop/schemas/update-manifest.json` adds optional integer `stagingPercentage` (`0..100`, `additionalProperties: false` preserved).
- Ordinary releases omit `stagingPercentage` (byte-identical to current manifests; treated as `100%`).
- High-risk releases are published with an initial `stagingPercentage` (e.g., `5`) via `Release-Ops/scripts/assemble-desktop-release.sh` and `sign-desktop.yml` (`inputs.staging_percentage` or repo variable `vars.DESKTOP_INITIAL_STAGING_PERCENTAGE` so automatic Release Bridge dispatches cannot race to `100%`).
- Because `electron-updater@6.8.11` natively evaluates `stagingPercentage` via `isStagingMatch`, even pre-feature clients honor the initial cap and cannot bypass a `0%` halt.

### 2.2 Layer 2 — Mutable Rollout Control (`rollout-policy.json` on orphan branch `rollout-policy`)
- Because published release assets are immutable, post-publish stepping (`5% -> 25% -> 50% -> 100%`) and emergency halts (`halted: true, stagingPercentage: 0`) update `rollout-policy.json` on a dedicated orphan branch `rollout-policy` in `Concord-Voice/Desktop`.
- Schema (`desktop/schemas/rollout-policy.json`, `additionalProperties: false`):
  ```json
  {
    "schemaVersion": 1,
    "version": "1.2.0",
    "stagingPercentage": 25,
    "halted": false,
    "updatedAt": "2026-12-21T00:00:00.000Z"
  }
  ```
- Carries zero URLs, zero hashes, zero binary paths, and zero downgrade flags.
- Updated exclusively by `Release-Ops/.github/workflows/desktop-rollout.yml` (`environment: publish`, `ubuntu-latest`, `require-operator-dispatch.sh` without `RELEASE_TRIGGER_APP`) via `scripts/update-desktop-rollout.sh`.

### 2.3 Client Admission Precedence (`desktop/src/main/stagedRollout.ts` + `updater.ts`)
- Local cohort salt: 32 random bytes (hex) persisted in `userData/rollout-cohort.json` (`mode: 0o600`, atomic temp+rename write), strictly isolated from `machineId.ts` / `X-Machine-Id`.
- Bucket: `floor((SHA256("${salt}:${version}").readUInt32BE(0) / 0x100000000) * 100)` in `[0, 99]`. Uniform, deterministic per version, re-shuffled across releases, strictly monotonic as percentage increases.
- `fetchRolloutPolicy()` uses `net.fetch` with `cache: 'no-store'`, `Cache-Control: no-cache`, 5s whole-operation timeout, and 4 KiB body cap.
- Precedence (applied uniformly across `scheduled`, `user_triggered`, and `attestation_required` checks via `autoUpdater.isUserWithinRollout`):

| Policy Fetch Outcome (`P`) | Condition | Effective Decision |
|---|---|---|
| `ok` | `P.version === info.version` & (`P.halted === true` \|\| `P.stagingPercentage === 0`) | **HALT** (`admit: false`), discards matching pending download |
| `ok` | `P.version === info.version` & `!P.halted` & `1..100` | Admit iff `bucket < P.stagingPercentage` |
| `ok` | `P.version !== info.version` | Stale policy → fall back to manifest `stagingPercentage` |
| `not-found` (404) / `unavailable` | Transient outage / unbootstrapped branch | Fall back to manifest `stagingPercentage` (fails safe to e.g. `5%`) |
| `malformed` (200 with invalid/oversized JSON) | Corrupt or tampered 200 body | **Fail closed** (`admit: false`) |

- Local blocklist (`isVersionLocallyBlocked(info.version)`) overrides everything and refuses both admission and `safeQuitAndInstall()`.

### 2.4 Post-Update Stability Window & Crash-Loop Guard (`updateSafety.ts` + `main.ts`)
- `finalizeUpdate()` (which deletes `update-sentinel.json` and the Linux AppImage `.backup`) is deferred for `STABILITY_WINDOW_MS = 60_000` after startup.
- State is persisted atomically in `userData/update-stability.json` (`mode: 0o600`).
- Tracks early crashes without double-counting:
  - Native crash (`SIGSEGV`/`OOM`): `bootInProgress` remains `true` → next boot increments `earlyCrashes`.
  - Main `uncaughtException`: synchronous `recordEarlyCrash` increments `earlyCrashes` and sets `bootInProgress = false` before `app.exit(1)`.
  - Non-clean `render-process-gone` (excluding intentional `captureLease` crashes): increments `earlyCrashes`.
  - Graceful quit (`before-quit` / `before-quit-for-update`): synchronous `markStabilityGracefulQuit()` clears timer and sets `bootInProgress = false` with **zero awaits**.
- At `CRASH_LOOP_THRESHOLD = 2`, the version is added to `blockedVersions` (FIFO cap 10), `finalizeRollback()` runs (preserving Linux `.backup` & forensic logs), and the existing `update:rollback` IPC push notifies the user (**0 new IPC channels**).

### 2.5 Local Remote-SPA Crash-Loop Guard (`spaCrashGuard.ts` + `spaLoader.ts` + `captureLease.ts`)
- 2 non-clean `render-process-gone` crashes on the live `saas` remote-SPA view within 60s latch a 30-minute bundled-renderer fallback (`userData/spa-crash-guard.json`, keyed to `app.getVersion()`).
- `resolveSpaSource()` checks the latch **after** `pilot`/logged-out/self-hosted guards, returns `{ mode: 'bundled', reason: 'remote SPA crash-loop guard active' }` (`isTransientRemoteFailure === false`, bypassing `spa-cache://`), and clears on `spa:reloadLatest` or app version change.
- `captureLease.ts` marks intentional capture-handoff crashes in a `WeakSet` so they never trip either crash guard.

---

## 3. Residual Risks

1. **R1 — Unsigned `rollout-policy.json`:** Relies on HTTPS Web PKI, GitHub branch ruleset (Publisher App only), operator-only `Release-Ops` dispatch, and Infisical `workflow_ref` pinning. Compromise can freeze updates or accelerate a signed canary to 100%, never execute untrusted code or downgrade.
2. **R2 — Fastly CDN TTL (~5 min):** `raw.githubusercontent.com` caches for ~300s (`max-age=300`); halts propagate within ~5 minutes.
3. **R3 — Pre-feature legacy stragglers:** Clients older than this release ignore `rollout-policy.json` and honor only immutable `latest*.yml` until the next 100% release.
4. **R4 — No unattended binary auto-downgrade:** Preserves `allowDowngrade = false`; crash-looping binaries stop re-installing locally and preserve Linux `.backup` + logs.
5. **R5 — Local same-user state tampering:** Same-user writes to `userData/*.json` can suppress updates or latch bundled SPA on that device, consistent with existing threat model.

---

## 4. Acceptance Criteria

- **Desktop:** `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm test` (≥80% coverage on new code), 0 new Sonar/Semgrep/CodeQL blockers or hotspots, Phase 4 & Phase 8 security review pass.
- **Release-Ops:** `shellcheck scripts/*.sh`, `actionlint`, all `scripts/test-*.sh` (including `test-environment-jobs-gated.sh` and `test-runner-trust-boundary.sh`), `node --test bridge/worker.test.mjs`, `python3 -I -B scripts/test-protected-sonar.py`.
- **Docs (ship with code):** `docs/runbooks/staged-rollout-playbook.md`, `docs/policies/update-trust-model.md`, `docs/threat-model.md`, `docs/release.md` (Desktop), and `docs/operating.md` (Release-Ops).
