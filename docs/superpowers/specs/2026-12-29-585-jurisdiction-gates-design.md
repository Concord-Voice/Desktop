# Design Spec — Desktop#585: Client-Side Jurisdiction Obligation Estimation & Level 0/1/2 Gates

**Issue:** `Concord-Voice/Desktop#585` (companion to `Concord-Voice/Self-Hosted#60` / PR `#919`, under parent epic `Concord-Voice/Self-Hosted#44`)
**Base:** `Concord-Voice/Desktop` `origin/main` (`7da45729b`)

## Zero-Server-Location Invariant

`GET /api/v1/age/policy` is strictly IP-blind and performs zero geolocation, header inspection, telemetry, or location persistence. All jurisdiction estimation executes on-device; raw country, region, IP, timezone, and locale inputs are consumed ephemerally inside `estimateJurisdiction.ts`, immediately discarded, never stored in Zustand/storage/logs, and never sent over the wire outside the signed `jurisdiction_obligation` (`0 | 1 | 2`) integer.

## Architecture

1. **Protocol Mirror & Parity (`desktop/src/shared/age/`):**
   - `jurisdictionPolicySchema.ts` and `jurisdictionObligation.ts` mirrored verbatim from `Concord-Voice/Self-Hosted/packages/protocol/src/renderer/services/age/`.
   - Parity fixture `desktop/tests/fixtures/age-jurisdiction-policy-v1.json` copied from `Concord-Voice/Self-Hosted/services/control-plane/internal/age/testdata/age-jurisdiction-policy-v1.json`.
2. **On-Device Estimator (`desktop/src/shared/age/estimateJurisdiction.ts`):**
   - Option A (approved): pure renderer estimator using `Intl.DateTimeFormat().resolvedOptions().timeZone` (primary when non-generic) and `navigator.languages` / `navigator.language` BCP-47 region subtag (fallback when timezone is generic/unknown), plus an injectable `vpnDetected` boolean for tests and future additive hookup.
   - Multi-state US timezones (`America/New_York`, `America/Chicago`, `America/Denver`, `America/Los_Angeles`, etc.) map conservatively to `{ countryCode: 'US', regionCode: null }` so `requiresNegativeCertification` activates dynamically for future policy changes.
   - Returns **only** `ResolvedJurisdictionObligation`.
3. **Policy Fetch & In-Memory Store:**
   - `desktop/src/renderer/stores/auth/jurisdictionGateStore.ts` — strictly in-memory (no `persist` middleware), registered in `resetService.ts`. Holds `{ policy, policyLoaded, policyOrigin, obligationLevel, pendingLevel1Gate }`.
   - `desktop/src/renderer/services/system/ageClaim/jurisdictionPolicyService.ts` — fetches `GET /api/v1/age/policy` fenced by `runtimeServerSelection`, validates via `safeParseAgeJurisdictionPolicy`, falls back to `DEFAULT_AGE_JURISDICTION_POLICY` on 404/offline/parse errors, resets on server switch via `clientConfigService.resetAndRefreshRuntimeServer()`.
4. **Registration & Onboarding Gates:**
   - `NegativeCertificationField.tsx`: rendered when `requiresNegativeCertification === true` (or already answered), listing restricted jurisdiction labels dynamically from `policy.jurisdictions` (`level >= 1`).
   - `Level2SignupBlock.tsx`: fail-closed block for `level_2_block` / `level_2_redirect` (re-validating `isValidPublicHttpsVerifierUrl` and routing links strictly through `SafeLink`). Refuses programmatic `handleSubmit` and SSO signup.
   - Level 0 (`checkbox`): unchanged honor-system age checkbox.
   - Level 1 (`age_signal_required`): hard onboarding gate requiring SSO age assurance (`submitPendingSSOAgeAssurance({ jurisdictionObligation: 1 })`) or lazy-loaded `SignupAgeVerification.tsx` (reusing `parseDob` from `NsfwContentGate.tsx`, no skip button) after `EmailVerification` admits session + E2EE keys.
   - `AuthFlow.tsx` lazy-loads `SignupAgeVerification` to protect the `INITIAL_GZIP_BUDGET_BYTES = 950_000` web bundle budget.
