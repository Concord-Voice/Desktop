# Implementation Plan — Staged-Rollout Pattern (Issue #45)

**Spec:** `docs/superpowers/specs/2026-12-21-45-staged-rollout-design.md`
**Approach:** `dynamic` | **Mode:** `on-the-loop`

## Tasks

1. **Schemas & Manifest Scripts (`Desktop`)**
   - Add optional `stagingPercentage` (`0..100` integer) to `desktop/schemas/update-manifest.json`.
   - Create `desktop/schemas/rollout-policy.json` (`schemaVersion: 1`, `version`, `stagingPercentage`, `halted`, `updatedAt`, `additionalProperties: false`).
   - Add `--staging-percentage` / `stagingPercentage` option to `desktop/scripts/generate-update-manifest.mts`.
2. **Staged Rollout Cohort & Policy Engine (`Desktop`)**
   - Export `ROLLOUT_POLICY_URL` in `desktop/src/shared/updateEndpoint.ts`.
   - Create `desktop/src/main/stagedRollout.ts` (isolated `rollout-cohort.json` salt, SHA-256 bucket, 5s/4 KiB `fetchRolloutPolicy`, strict `evaluateRolloutAdmission`).
   - Wire `autoUpdater.allowDowngrade = false`, `autoUpdater.isUserWithinRollout`, pending-download halt discard, `update-available` defense-in-depth, and `safeQuitAndInstall()` local-blocklist gate in `desktop/src/main/updater.ts`.
3. **Post-Update Stability Window & SPA Crash-Loop Guard (`Desktop`)**
   - Extend `desktop/src/main/updateSafety.ts` with 60s stability window, deferred `finalizeUpdate()`, `update-stability.json`, `blockedVersions`, and synchronous crash/quit hooks.
   - Add `consumeIntentionalRendererCrash` in `desktop/src/main/captureLease.ts`.
   - Create `desktop/src/main/spaCrashGuard.ts` and integrate in `desktop/src/main/spaLoader.ts` and `desktop/src/main/main.ts`.
4. **Desktop Unit & Regression Tests**
   - Add `stagedRollout.test.ts` and `spaCrashGuard.test.ts`; update `updater.test.ts`, `updateSafety.test.ts`, `spaLoader.test.ts`, `captureLease.test.ts`, `quitLifecycle.deadlock.test.ts`, `generate-update-manifest.test.ts`, and `verify-update-manifest.test.ts`.
5. **Desktop Docs & Runbook**
   - Create `docs/runbooks/staged-rollout-playbook.md` and update `docs/policies/update-trust-model.md`, `docs/threat-model.md`, and `docs/release.md`.
6. **Release-Ops Manifest Emission & Operator Rollout Workflow (`Release-Ops`)**
   - Add optional validated `STAGING_PERCENTAGE` to `scripts/assemble-desktop-release.sh` and `sign-desktop.yml` (`inputs.staging_percentage` + `vars.DESKTOP_INITIAL_STAGING_PERCENTAGE`).
   - Create `scripts/update-desktop-rollout.sh` and `.github/workflows/desktop-rollout.yml` (operator-only `publish` env, orphan branch bootstrap + optimistic-SHA update + read-back check).
   - Extend `scripts/test-assemble-desktop-release.sh`, add `scripts/test-update-desktop-rollout.sh`, and update `docs/operating.md`.
7. **Validation & Security Review**
   - Run full Desktop & Release-Ops validation suites and Phase 4 `security-reviewer` on both diffs before Phase 5 Draft PRs.
