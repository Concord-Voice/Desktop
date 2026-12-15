# Desktop #416 implementation plan

[Design](../specs/2026-12-15-416-phone-mfa-eligibility-design.md) · [Issue](https://github.com/Concord-Voice/Desktop/issues/416) · Dynamic on-the-loop · Proposed December 15, 2026

Work from Desktop main `7cd72fcf7` in `feature/416-phone-mfa-eligibility`. The upstream contract landed in [Self-Hosted #663](https://github.com/Concord-Voice/Self-Hosted/pull/663). Keep tests local and use simulated phone delivery. The target is v1.0 with a v1.1 deadline.

## 1. Parse the two independent server signals

- [ ] Test writer — extend `desktop/tests/unit/stores/clientConfigStore.test.ts` and `desktop/tests/unit/components/Settings/phoneMfa.test.ts`. Cover every design row, including empty routes, null, wrong types, future revisions and mismatches. Prove malformed policy metadata leaves unrelated capabilities and valid factor fields intact.
- [ ] Frontend developer — extend the phone schema in `desktop/src/renderer/stores/ui/clientConfigStore.ts` and the status parser in `desktop/src/renderer/components/Settings/phoneMfa.ts`. Centralize the compatibility decision in a pure helper. Preserve the accepted core shapes and fail closed for an unrecognized pair.
- [ ] Run the parser suites. Compare fixtures with the merged capability and authenticated status contract. Check that malformed data cannot turn into an omitted field during parsing.

## 2. Apply the decision to the Settings lifecycle

- [ ] Test writer — extend `PhoneMfaSetup.test.tsx`, the Security section suites and relevant `MFATierSelector` coverage. Use controllable delayed reads and captured requests. Cover explicit permission, denial, missing decisions, stale account and server responses, a late step-up completion, token refresh and removal without replacement. Keep the Standard prerequisite and unsupported-server no-read tests.
- [ ] Frontend developer — update `SecuritySection.tsx` and `PhoneMfaSetup.tsx` under `desktop/src/renderer/components/Settings/`. Bind parent and child to the same owner and server epoch. Present loading, retry and denial in the existing section. Preserve separate removal and combined email controls. Reuse `requestContext.ts` and the runtime epoch pattern in `useAuthenticatedMediaUrl.ts`.
- [ ] Frontend developer — check policy at entry and before setup, retry and verification. Recheck the captured context and live request generation after each await. Distinguish a failed status read from explicit denial. Block duplicate submissions, expire receipts, clear sensitive inputs and restore focus when necessary.
- [ ] Test writer — verify zero writes after denial at each boundary. Exercise a canceled read, status retry during partial email delivery, expiry and cooldown during an outstanding read, changed routes, required proofs and explicit user resumption. Confirm that existing login, SSO and recovery continue using challenge-specific offers.

## 3. Demonstrate behavior and document it

- [ ] Test writer — extend `desktop/tests/e2e/phone-mfa.spec.ts` with policy-aware fixtures alongside the legacy fixture. Exercise keyboard-only navigation, status announcements, focus recovery, allowed first setup and excluded enrolled removal. Capture representative light, dark and high-contrast results. Distinguish accessibility-tree assertions from a screen-reader run.
- [ ] Documentation writer — update `docs/phone-mfa.md`, `docs/self-hosted-client.md` and `CHANGELOG.md` after the approved copy is stable. Explain when setup appears, how to retry status safely and how removal remains available. Preserve the first-attempt SMS disclosure.
- [ ] Orchestrator — run the focused suites first, then the applicable project checks from `desktop/`.

```sh
npm test -- clientConfigStore phoneMfa PhoneMfaSetup PrivacySecuritySection MFATierSelector
npm run typecheck
npm run lint
npm run format:check
npm run test:coverage
npm run test:e2e -- phone-mfa
```

- [ ] Record counts, changed-code coverage, visual checks, documentation review and missing evidence against the four acceptance items. Run normal hooks and independent defensive review before publication. Recheck CI and code, frontend, scope, documentation and defensive review on the published commit. Stop for the review outcome and separate merge decision.

## Implementation references

Use [React keyed resets](https://react.dev/learn/preserving-and-resetting-state) and [effect cleanup](https://react.dev/learn/synchronizing-with-effects), [Zod object parsing](https://zod.dev/api#objects), [Testing Library asynchronous assertions](https://testing-library.com/docs/dom-testing-library/api-async/), [Vitest timers](https://vitest.dev/guide/mocking/timers) and [MDN focus management](https://developer.mozilla.org/en-US/docs/Learn_web_development/Core/Frameworks_libraries/React_accessibility). The lockfile pins React 19.3.1, Zod 4.6.7, React Testing Library 16.3.3 and Vitest 5.1.2. Context7 supplied current React and Vitest guidance because those exact patch releases were unavailable.
