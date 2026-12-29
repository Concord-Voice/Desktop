# SSO Age Assurance Path — Final Design Spec (`Concord-Voice/Desktop#50`)

- **Issue:** `Concord-Voice/Desktop#50` (parent epic: `Concord-Voice/Self-Hosted#44`)
- **Date:** 2026-12-28
- **Scope:** Desktop-only assurance pipeline, provider abstraction, IPC custody boundary, and clean degrade-to-attestation
- **Deferred companion:** `Concord-Voice/Self-Hosted#61` (server-side `assurance` persistence, `sub_hash` verification against `oauth_accounts`, `assurance_signature` HMAC/canonical v2, and precedence enforcement)
- **Out of scope:** macOS 26+ native Swift `DeclaredAgeRange` helper/entitlement spike (no Swift build pipeline in Desktop today; Developer ID vs Mac App Store entitlement availability unverified)

## 1. Problem & Platform Constraints

Epic `Concord-Voice/Self-Hosted#44` defines an **assurance** tier in which a platform age API provides an age band during SSO. The client evaluates the band locally against Concord's thresholds (`16+` valid age, `18+` NSFW eligibility), discards the raw token/band immediately, and submits only derived booleans plus non-sensitive assurance metadata.

Phase 1 platform research established:
1. **Apple Declared Age Range API (`DeclaredAgeRange`)**
   - Context7 resolved: `/websites/developer_apple_declaredagerange` (`https://developer.apple.com/documentation/declaredagerange/agerangeservice`, `requestagerange(agegates:_:_:in:)-4yo3r`, `agerange`, `agerangedeclaration/selfdeclared`, `iseligibleforagefeatures`).
   - Native framework available on iOS/iPadOS/Mac Catalyst/macOS 26.0+ only (`isEligibleForAgeFeatures` always returns `false` on macOS, though `requestAgeRange` can still be called with an `NSWindow` and `com.apple.developer.declared-age-range` entitlement).
   - **No web or Sign in with Apple OIDC claim exists.** Desktop ships Developer ID DMG/ZIP builds targeting `MACOSX_DEPLOYMENT_TARGET=11.0`, plus Windows and Linux, with no Swift build pipeline.
2. **Google Play Age Signals API (`com.google.android.play:age-signals`)**
   - No official library indexed in Context7. Official docs (`https://developer.android.com/google/play/age-signals/overview`, `AgeSignalsResult` reference): beta (`0.0.6`, Nov 2026), **strictly Android / Google Play Services on-device SDK (API 23+)**.
   - **No Desktop, Web, REST, or Google OAuth 2.0 / OIDC claim exists.**

Therefore, Desktop#50 ships the complete, tested, security-hardened **assurance pipeline & provider abstraction** with production default adapters returning `{ status: 'unavailable', reason: 'platform_unsupported' }`, degrading cleanly to the existing DOB attestation flow (`NsfwContentGate`) with zero hard failures. Future native platform adapters plug in via `AppleFlowDeps.ageAssuranceAdapter` / `GoogleFlowDeps.ageAssuranceAdapter` without changing IPC, preload, renderer, or claim submission.

## 2. Design Decisions

### 2.1 Shared Pure Evaluator Extraction
Extract `evaluateAge` from `desktop/src/renderer/services/system/ageClaim/evaluateAge.ts` to `desktop/src/shared/evaluateAge.ts` (zero DOM/Node imports, compiles under both `tsconfig.main.json` and renderer).
- Add `{ kind: 'derived'; validAge: boolean; nsfwAuth: boolean }`, enforcing the invariant `nsfwAuth = signal.validAge && signal.nsfwAuth` (never emits `validAge: false, nsfwAuth: true`).
- Re-export from `desktop/src/renderer/services/system/ageClaim/evaluateAge.ts` so all existing renderer imports and tests stay unchanged.

### 2.2 Main-Only Provider Signal Types & Exhaustive Band Mapping
Raw provider signal types live exclusively in `desktop/src/main/oauth/ageAssurance/types.ts` (never exported from `shared/` or `preload/`).

Exhaustive band mapping (`desktop/src/main/oauth/ageAssurance/mapProviderSignal.ts`), delegating threshold checks to `shared/evaluateAge.ts`:
- Malformed range (`lower < 0`, `upper < 0`, `lower > upper`, non-integer/`NaN`, or both null except Google `supervised_approval_denied`) → `{ status: 'unavailable', reason: 'invalid_signal' }`.
- Google `ageRangeSource === 'supervised_approval_denied'` → evaluates `ageLower`/`ageUpper` with `parentalSupervision: true` (clamping `nsfwAuth = false`; underage only when bounds prove `< 16`, otherwise degrades cleanly to DOB attestation rather than risking false permanent disablement of a `16+` user).
- Google `ageRangeSource === 'unknown'` → underage only if `upper !== null && upper < 16`; otherwise `{ status: 'unavailable', reason: 'ambiguous_signal' }`.
- Provably underage (`upper !== null && upper < 16`, e.g., `0–12`, `13–15`) → `evaluateAge({ kind: 'ageBand', minAge: upper }, now)` → `{ validAge: false, nsfwAuth: false }`.
- **Straddling `16` (`lower === null || (lower < 16 && (upper === null || upper >= 16))`, e.g., `13–17`) → `{ status: 'unavailable', reason: 'ambiguous_signal' }` (degrade to DOB attestation).** `valid_age=false` triggers irreversible account disablement on `Self-Hosted`; degrading prevents falsely disabling a valid 17-year-old while staying fail-closed on NSFW access (`'unverified'`).
- Provably `18+` (`lower >= 18`) → `evaluateAge({ kind: 'ageBand', minAge: lower }, now)` → `{ validAge: true, nsfwAuth: true }`.
- Provably `≥16`, not proven `≥18` (`16 <= lower < 18`, e.g., `16–17`) → `evaluateAge({ kind: 'ageBand', minAge: lower }, now)` → `{ validAge: true, nsfwAuth: false }`.
- **Supervision clamp:** `parentalSupervision === true` (Apple Family Sharing or Google `'supervised'` / `'supervised_approval_pending'`) always clamps `nsfwAuth = false`, even when `lower >= 18`.

### 2.3 Raw Token Discard & Subject Binding (`subHash`)
- `computeSubjectHash(provider, sub)` (`desktop/src/main/oauth/ageAssurance/subjectHash.ts`):
  `SHA-256("concord-age-assurance-sub/v1:" + provider + ":" + sub)` (64 lowercase hex chars).
- Computed in main inside `collectAgeAssurance.ts` using `verifiedClaims.sub` returned by `verifyAppleIDToken` / `verifyGoogleIDToken`.
- Raw `signal` (including `rawToken`, `lowerBound`/`upperBound`/`ageLower`/`ageUpper`) and raw `verifiedSub` never leave the local stack frame: never logged, never stored on disk/stores, never sent across IPC.
- Any adapter exception (when not aborted) is caught and logged as a fixed token-free message (`[ageAssurance] provider unavailable`), returning `null` so age-assurance errors never block SSO sign-in.

### 2.4 IPC Custody Boundary (`IPC_CONTRACT_VERSION` 42 → 43, `SPA_MIN_CONTRACT` stays 19)
- Dedicated zero-argument `connection-bound` invoke channel `sso:consumePendingAgeAssurance`:
  - Registered via `registerIpc` with entry in `desktop/src/main/ipc/channelClassification.ts`.
  - Synchronous handler (zero `await`s): verifies `requireOwner(event, entry.owner) !== null`, `sender.custody.credentialOwnerIsCurrent(entry.credentialOwner)`, `entry.apiBase === sender.service.origin`, and `!pendingCompletion.has(id) && !pendingMFA.has(id)`.
  - Pre-completion fence: if `pendingCompletion` or `pendingMFA` is still active for the connection, returns `null` **without** deleting.
  - Otherwise deletes `pendingAgeAssurance.delete(id)` (single-use) and returns a freshly constructed plain object containing only `{ provider, validAge, nsfwAuth, assuredDate, subHash, parentalSupervision? }`.
  - Main stores `pendingAgeAssurance` in `finishSignIn` (on `tokens`, only after `storeRefreshTokenIfOwner` succeeds; on `sso_token`/`mfa_challenge`), strips it from `SSOSignInResult`, preserves it across `completeRegistration` / `completeLink` / `holdLinkChallenge` / `completeMFA` and retryable 4xx errors, and clears it on `onGenerationAdvanced`, new `signIn` start, `sso:abandonReservation` (only when `released === true`), and terminal completion failures.
- Exposed on `preload.ts` using `import type` only (zero new runtime requires). Renderer feature-detects `globalThis.electron?.sso?.consumePendingAgeAssurance`, so pre-v43 shells degrade cleanly to DOB attestation.

### 2.5 Wire Compatibility (`PUT /api/v1/age/claim`)
- `age-claim/v1` canonical signing bytes (`canonicalAgeClaim.ts`) remain **byte-for-byte unchanged** (`canonical_version: 1`, RSA-PSS SHA-256 `saltLength=32`).
- `SubmitAgeClaimInput` gains optional `assurance?: AgeClaimAssuranceMetadata`. When present, the JSON body adds a nested optional `assurance` object matching `Self-Hosted` `internal/age/handler.go:61`'s reserved field name:
  ```json
  "assurance": {
    "provider": "apple",
    "assured_date": "2026-12-28",
    "sub_hash": "<64 lowercase hex>",
    "parental_supervision": false
  }
  ```
- Omitted completely for DOB self-attestation. `assurance_signature` is deliberately omitted (Desktop holds no server HMAC key; `Self-Hosted#61` owns server-verifiable assurance binding/canonical v2).

### 2.6 Post-SSO Convergence & Underage Disablement UX
- All 4 SSO paths (direct `logged_in`, `mfa_required`, `register_required`, `link_available` ± MFA) converge in `AuthenticatedLayout` (`desktop/src/renderer/App.tsx`).
- An effect keyed on `authGeneration` triggers `submitPendingSSOAgeAssurance()` synchronously once `accessToken && emailVerified && e2eeReady && !needsSSOUnlock && Boolean(user?.id)` are all true — closing the async `user.id` fetch race and guarding React StrictMode double-mounts.
- `ssoAgeAssuranceService.ts` fences every `await` with `captureApiRequestContext()` / `apiRequestContextIsCurrent()`.
- Retries **once** on transient/rotational codes (`unavailable`, `stale_key_version`, `invalid_signature`, `replayed_nonce`, `stale_timestamp`).
- On `(result.ok && !result.validAge)` or `(!result.ok && result.code === 'account_disabled')`:
  1. `useAgeStatusStore.getState().applyVerifiedClaim(false, false)`.
  2. `useAuthStore.getState().setLoginNotice(AGE_REQUIREMENT_DISABLED_NOTICE)` (**before** `nuclearReset()`, since `clearAccessToken()` preserves `loginNotice`).
  3. Dynamic `import('../resetService')` → `nuclearReset()`.
- `AuthFlow.tsx` routes `step` from `'connection-select'` → `'hosted-login'` whenever `loginNotice` is non-null so SaaS users see the disablement notice immediately instead of landing silently on `ConnectionSelector`.
- Any other failure (exhausted retries, non-disable 403 such as `RequireSetupCompleted`) degrades silently to `'unverified'` DOB attestation.

## 3. Acceptance Criteria

- [ ] Band mapping: `16–17` → `validAge=true, nsfwAuth=false`; `18+` → both `true` (unless `parentalSupervision=true`, which clamps `nsfwAuth=false`); `0–12`/`13–15` → `validAge=false`; Google `supervised_approval_denied` → evaluates bounds with `parentalSupervision=true` (underage only if bounds prove `< 16`); straddling `13–17` → `ambiguous_signal` (degrade to DOB).
- [ ] Raw age token/band and OIDC `sub` are discarded immediately in main; never persisted, logged, or sent across IPC (asserted by test).
- [ ] Provider unavailability (including production default adapters) degrades cleanly to DOB attestation without failing SSO login.
- [ ] `assurance` metadata (`provider`, `assured_date`, `sub_hash`, optional `parental_supervision`) is sent on `PUT /api/v1/age/claim` without altering `age-claim/v1` canonical bytes.
- [ ] `sso:consumePendingAgeAssurance` is registered via `registerIpc` as `connection-bound` with synchronous sender-frame, owner, credential-owner, origin, and pre-completion checks; sender validation tested.
- [ ] `docs/threat-model.md` updated for IPC channel count, contract `v43`, and SSO age-assurance raw-token discard boundary.
- [ ] Quality gate: ≥80% coverage on new code; 0 new blocker/critical issues; 0 new high-confidence security hotspots.
