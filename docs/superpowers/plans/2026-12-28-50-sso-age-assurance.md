# Implementation Plan — `Concord-Voice/Desktop#50` (SSO Age Assurance Path)

- **Spec:** [2026-12-28-50-sso-age-assurance-design.md](../specs/2026-12-28-50-sso-age-assurance-design.md)
- **Branch:** `feature/50-sso-age-assurance`
- **Mode / Approach:** `On-the-Loop` / `Dynamic`

## Track A — Shared Evaluator & Main-Only Pure Modules
1. Create `desktop/src/shared/evaluateAge.ts` (add `{ kind: 'derived' }` invariant `nsfwAuth: validAge && nsfwAuth`) and re-export from `desktop/src/renderer/services/system/ageClaim/evaluateAge.ts`.
2. Create `desktop/src/main/oauth/ageAssurance/`:
   - `types.ts` — main-only raw provider signal types & `AgeAssuranceProviderAdapter`
   - `subjectHash.ts` — `computeSubjectHash(provider, sub)`
   - `mapProviderSignal.ts` — exhaustive Apple/Google band & supervision mapper
   - `defaultAdapters.ts` — production `platform_unsupported` adapters
   - `collectAgeAssurance.ts` — shared invoke/map/hash/discard orchestrator

## Track B — Shared Types, OAuth Flows, IPC v43 & Preload
3. Update `desktop/src/shared/sso.ts` with `AgeAssuranceProvider`, `PendingSSOAgeAssurance`, `AgeClaimAssuranceMetadata`.
4. Update `desktop/src/main/oauth/ssoFlowShared.ts`, `apple/appleFlow.ts`, and `google/googleFlow.ts` to accept optional `ageAssuranceAdapter` / `now`, capture `verifiedClaims.sub`, and attach derived `ageAssurance` on non-error results after `/session`.
5. Update `desktop/src/main/ipcContract.ts` (`42 -> 43`, keep `SPA_MIN_CONTRACT = 19`), `desktop/src/main/ipc/channelClassification.ts` (`'sso:consumePendingAgeAssurance': 'connection-bound'`), `desktop/src/main/ipc/sso.ts` (custody map, lifecycle cleanup, synchronous single-use handler), and `desktop/src/preload/preload.ts` (`import type` only, optional bridge).

## Track C — Renderer Submission & `AuthFlow` `loginNotice` Routing
6. Update `desktop/src/renderer/services/system/ageClaim/ageClaimService.ts` to attach optional nested `assurance` JSON object while leaving `age-claim/v1` canonical bytes unchanged.
7. Create `desktop/src/renderer/services/system/ageClaim/ssoAgeAssuranceService.ts` (feature-detected consume, context-fenced single retry, underage `setLoginNotice` → `nuclearReset`).
8. Wire `AuthenticatedLayout` in `desktop/src/renderer/App.tsx` (once per `authGeneration` when `accessToken && emailVerified && e2eeReady && !needsSSOUnlock && Boolean(user?.id)`) and `loginNotice` routing in `desktop/src/renderer/components/Auth/AuthFlow.tsx`.

## Track D — Tests, Threat Model & Validation
9. Dispatch `test-writer` for unit & contract tests:
   - `evaluateAge` (`derived` invariant)
   - `mapProviderSignal` (all Apple/Google bands, supervision clamp, straddling `13–17`, malformed bounds)
   - `collectAgeAssurance` (`sub_hash` vectors, raw-token discard & zero-log assertions, throwing/abort/default adapters)
   - `appleFlow` & `googleFlow` tests (default omitted adapter, mock adapter on all variants, error isolation)
   - `ipc/sso` & `ssoCrossConnection` tests (sender-frame rejection, single-use, pre-completion fence, cross-connection isolation, abandon/generation/terminal cleanup)
   - `preload-sandbox-contract.test.ts` (`sso:consumePendingAgeAssurance`)
   - `ageClaimService.test.ts` (`assurance` pass-through + v1 canonical parity + omitted on DOB)
   - `ssoAgeAssuranceService.test.ts` (happy path, underage disable ordering, pre-v43 shell, retry-once, stale context)
   - `AuthFlow` `loginNotice` routing test
10. Update `docs/threat-model.md` (IPC channel count, contract `v43`, raw-token discard boundary).
11. Run `typecheck`, `lint`, `build:main`, `build:preload`, `npm test`, targeted coverage (≥80%), count-drift probe, and independent `security-reviewer` dispatch before committing and opening a draft PR.
