# Implementation Plan — Desktop#598: `age-claim/v2` Signing & Manual Resync UI

1. Create isolated worktree `feature/598-age-claim-v2-resync` from `origin/main` (`4b46f6c2c`).
2. Mirror `ageClaimCanonicalV2.ts` and `age-claim-canonical-v2.json` + WebCrypto RSA-PSS parity unit test.
3. Enrich `ageStatusStore.ts` with optional provenance fields + `fetchAgeStatus({ force?: boolean })`.
4. Upgrade `ageClaimService.ts` to sign `age-claim/v2` by default (with `400 malformed` fallback to `v1`) and add `submitAgeResync` (`POST /api/v1/age/resync` + `429 Retry-After` parsing).
5. Create `AgeVerificationStatusCard.tsx` (+ CSS using existing design tokens only) and mount inside `AccountSection.tsx`.
6. Update `ssoAgeAssuranceService.ts`, `NsfwContentGate.tsx`, and `SignupAgeVerification.tsx` to pass provenance metadata through `applyVerifiedClaim`.
7. Add/update Vitest unit tests (`ageClaimCanonicalV2`, `ageClaimService`, `ageStatusStore`, `AgeVerificationStatusCard`) and `CHANGELOG.md`.
8. Run `typecheck`, `lint`, `format:check`, targeted/style/store-reset Vitest suites, `build:web && verify:web`, and independent `security-reviewer` review before pushing PR.
