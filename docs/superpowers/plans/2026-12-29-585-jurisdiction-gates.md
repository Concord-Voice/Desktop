# Implementation Plan — Desktop#585: Client-Side Jurisdiction Obligation Estimation & Gates

1. Create isolated worktree `feature/585-jurisdiction-gates` from `origin/main` (`7da45729b`).
2. Mirror `jurisdictionPolicySchema.ts`, `jurisdictionObligation.ts`, and `age-jurisdiction-policy-v1.json` + parity tests.
3. Implement `desktop/src/shared/age/estimateJurisdiction.ts` + unit tests verifying zero raw-location leakage.
4. Implement in-memory `useJurisdictionGateStore` (registered in `resetService.ts`), `jurisdictionPolicyService.ts`, `clientConfigService.ts` reset hook, and `ssoAgeAssuranceService.ts` `jurisdictionObligation` propagation.
5. Implement `NegativeCertificationField.tsx`, `Level2SignupBlock.tsx`, and lazy-loaded `SignupAgeVerification.tsx`; wire into `Register.tsx`, `SSOPassphraseSetup.tsx`, `AuthFlow.tsx`, and `App.tsx`.
6. Add Vitest unit tests (`jurisdictionPolicySchema`, `jurisdictionObligation`, `estimateJurisdiction`, `jurisdictionPolicyService`, `NegativeCertificationField`, `SignupAgeVerification`, updated `Register`/`AuthFlow`/`SSOPassphraseSetup`/`ssoAgeAssuranceService`), Playwright E2E spec (`age-jurisdiction-gate.spec.ts`), and `CHANGELOG.md` entry.
7. Run `typecheck`, `lint`, `format:check`, `test`, `build:web`, `verify:web`, Semgrep scan on changed test files, and independent `security-reviewer` review.
8. Push branch, open PR closing `#585`, wait for green CI, reconcile, run disposition checks, and stop at Phase 9 merge gate.
