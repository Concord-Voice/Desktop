# Desktop Staged-Rollout Playbook

Runbook for rolling out high-risk `Concord-Voice/Desktop` releases safely using Concord's two-layer staged-rollout architecture (`#45`).

---

## 1. When to Use a Staged Rollout

Use a staged rollout for any **high-risk Desktop release**:
- **Electron major version bump**
- **Chromium major version bump** (bundled with Electron)
- **`mediasoup-client` major version bump** or WebRTC transport/frame-transform changes
- **Native audio/capture addon ABI or platform hook changes** (`concord-audiocap`)
- **Updater, signing, Electron Fuses, or `app://` / `spa-cache://` protocol changes**

Routine bug fixes, UI polish, and low-risk patch releases may ship directly at 100% (omit `staging_percentage`).

---

## 2. Pre-Flight Requirements

1. **Operator prerequisites (one-time setup):**
   - `Concord-Voice/Release-Ops/.github/workflows/desktop-rollout.yml@refs/heads/main` is listed in the `Release-Ops` Infisical OIDC `workflow_ref` bound claim.
   - Branch `rollout-policy` in `Concord-Voice/Desktop` is protected by a GitHub ruleset allowing only the Publisher App to write/bypass.
   - The active Desktop fleet has already shipped at least one standard 100% release containing the `rollout-policy.json` client (`stagedRollout.ts`).
2. **`CLIENT_MIN_VERSION` freeze rule:**
   - **NEVER** raise `CLIENT_MIN_VERSION` on Hosted to a Desktop version whose `stagingPercentage < 100` (or `halted: true`). Doing so would lock out users outside the active rollout cohort.
3. **Preventing the auto-sign race (`DESKTOP_INITIAL_STAGING_PERCENTAGE`):**
   - Because `Release-Ops` automatically dispatches `sign-desktop.yml` when `verify.yml` succeeds, set the `Release-Ops` repository variable `DESKTOP_INITIAL_STAGING_PERCENTAGE` to `5` **before** tagging a high-risk Desktop release.
   - Clear `DESKTOP_INITIAL_STAGING_PERCENTAGE` back to empty immediately after the high-risk release publishes so subsequent routine releases default to 100%.

---

## 3. Rollout Rings & Soak Schedule

| Ring | `staging_percentage` | Minimum Soak | Promotion Gate |
|---|---|---|---|
| **Ring 1 (Canary)** | `5` | 24 hours | Zero startup/crash-loop reports; normal Hosted disconnect rates |
| **Ring 2 (Early)** | `25` | 24 hours | No exceedance vs. baseline; Windows/macOS/Linux update success verified |
| **Ring 3 (Broad)** | `50` | 24 hours | No exceedance vs. baseline; no E2EE/voice regression reports |
| **Ring 4 (Full)** | `100` | — | Release fully rolled out; safe to lift `CLIENT_MIN_VERSION` freeze if needed |

### Stepping a Rollout (`Release-Ops` → `Desktop Rollout`)
1. Open **Actions → Desktop Rollout** (`desktop-rollout.yml`) in `Concord-Voice/Release-Ops` (must be dispatched from `main` by a login in `RELEASE_OPERATORS`).
2. Enter:
   - `tag`: `vX.Y.Z` (must match the published Desktop release; bare `MAJOR.MINOR.PATCH` only — prerelease suffixes are rejected)
   - `staging_percentage`: `25` (then `50`, then `100`)
   - `halted`: `false`
3. The workflow writes `rollout-policy.json` on `Concord-Voice/Desktop` (`rollout-policy` branch) and verifies the committed payload.
4. `raw.githubusercontent.com` Fastly CDN caches for up to **~5 minutes** (`max-age=300`), after which polling clients pick up the new percentage.

---

## 4. Zero-Telemetry Monitoring & Exceedance Thresholds

Concord Voice does **not** collect automatic client crash reports or behavioral analytics (`docs/privacy-policy.md`). Monitor rollout health using these non-telemetry signals:

- **Bug-report velocity:** Incoming `Concord-Voice/Feedback` / `Concord-Voice/Desktop` crash or startup-failure reports tagged to `vX.Y.Z`.
- **Hosted server-side health:** Aggregate version distribution (`appVersion` on authenticated sessions) and abnormal WebSocket/voice disconnect rates on the new version compared to the previous baseline release.
- **Support / community reports:** User reports of `update:rollback` banners, crash-loop blocks, or bundled-SPA fallback notices.

### Exceedance Threshold (Trigger Immediate Halt)
Halt the rollout immediately if **any** of the following is observed:
- Bug-report rate or abnormal session-disconnect rate on `vX.Y.Z` exceeds **2x the baseline** of the prior stable release.
- Any reproducible startup crash loop, updater failure, or E2EE/voice regression affecting a platform/architecture leg.
- Any signature or security-boundary regression.

---

## 5. Emergency Halt & Roll-Forward Recovery

### Step 1: Immediate Halt (`0%`)
1. Dispatch **Desktop Rollout** (`desktop-rollout.yml`) in `Concord-Voice/Release-Ops` from `main`:
   - `tag`: `vX.Y.Z`
   - `staging_percentage`: `0`
   - `halted`: `true`
2. Propagation takes **≤5 minutes** on `raw.githubusercontent.com`.
3. Clients that have not yet updated stop receiving `vX.Y.Z`. Clients that already downloaded `vX.Y.Z` (not yet installed) automatically discard the pending download on their next update check.

### Step 2: Local Protection for Already-Updated Clients
- Clients that already installed `vX.Y.Z` and crash twice within the 60-second startup stability window are automatically protected by `updateSafety.ts`:
  - The Linux AppImage `.backup` and forensic update logs are preserved. The app keeps the 10 newest daily logs and deletes each one after 45 days, so collect them promptly.
  - `vX.Y.Z` is added to the local `blockedVersions` list in `update-stability.json`.
  - The client notifies the user via `update:rollback` and waits for a newer fixed release.

### Step 3: Roll-Forward (Never Downgrade)
- **Do NOT** attempt to downgrade clients (`allowDowngrade` is permanently `false`, and GitHub Releases are immutable).
- Fix the regression on `main`, cut a **higher semver patch release** `vX.Y.(Z+1)`, and ship it (either at `100%` if urgent hotfix, or via `5% -> 25% -> 50% -> 100%` if still high-risk).
