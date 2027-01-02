# Implementation Plan — Desktop Email/Password Update Flows & Account Recovery Mode UI (`#606`)

- **Spec:** [`docs/superpowers/specs/2027-01-01-606-desktop-account-recovery-design.md`](../specs/2027-01-01-606-desktop-account-recovery-design.md)
- **Branch:** `feature/606-account-email-password-recovery`
- **Date:** 2027-01-01

## Wave 1 — Contracts, Store & Standalone UI Primitives (Parallel)

### 1A. API Contract Helpers & Recovery Store
- Create `desktop/src/renderer/services/auth/accountRecoveryApi.ts`:
  - Zod schemas & parsers for `account_in_recovery` (`error_code`), `post_recovery_cooldown` (`code` + `cooldown_until`), `account_recovery_in_progress` (`code`), `secondary_mfa_required`, `secondary_mfa_not_ready`, `secondary_mfa_invalid`, `POST /users/me/account-change/secondary-mfa/send`, and `POST /users/me/password/forgot/send-code` (`{ challenge_id, masked_email, expires_at }`).
  - `buildRecoveryPortalUrl(apiBase: string): string | null` (HTTPS-only in prod, loopback HTTP in dev, zero query/hash/credentials, path `/recovery/`).
- Create `desktop/src/renderer/stores/auth/accountRecoveryStore.ts` (non-persisted Zustand store with `inRecovery`, `cooldownUntil`, `detectedOrigin`, `markInRecovery`, `setPostRecoveryCooldown`, `clearRecoveryState`).
- Create unit tests: `desktop/tests/unit/services/accountRecoveryApi.test.ts` and `desktop/tests/unit/stores/accountRecoveryStore.test.ts`.

### 1B. Standalone Recovery & Secondary-MFA UI Components
- Create `desktop/src/renderer/components/Settings/PostRecoveryCooldownBanner.tsx`
- Create `desktop/src/renderer/components/Settings/SecondaryMfaStep.tsx` (method selector, masked backup email picker, 30s `retry_after` cooldown with cleaned-up interval, inline WebAuthn assertion, 72h maturity error copy)
- Create `desktop/src/renderer/components/Auth/AccountRecoveryModeView.tsx` + `AccountRecoveryModeView.css` (malware/clean-device cellular guidance, validated `openExternal` launch + copy-URL fallback, Sign Out / Return to Login)

## Wave 2 — Global Containment Gate & Settings Flows (Parallel)

### 2A. Global `account_in_recovery` Teardown & Gate
- Edit `desktop/src/renderer/services/system/apiClient.ts`: intercept `403 error_code === 'account_in_recovery'` (fenced on `requestLifecycleIsCurrent`) → disconnect WS + `nuclearReset()` + `useAccountRecoveryStore.getState().markInRecovery(apiBase)`.
- Edit `desktop/src/renderer/services/messaging/websocketService.ts`: intercept `403 error_code === 'account_in_recovery'` on `/api/v1/auth/ws-ticket` → stop reconnect loop + `nuclearReset()` + `markInRecovery(apiBase)`.
- Edit `desktop/src/renderer/services/system/resetService.ts`: clear `useAccountRecoveryStore` inside `gracefulReset()`.
- Edit `desktop/src/renderer/components/Auth/Login.tsx`: intercept `403 error_code === 'account_in_recovery'` on sign-in → `markInRecovery(apiBase)` without storing tokens.
- Edit `desktop/src/renderer/App.tsx`: render `<AccountRecoveryModeView />` when `useAccountRecoveryStore((s) => s.inRecovery)` is true so zero chat/guild/DM views mount.

### 2B. Primary Email Update Flow (`#936`)
- Edit `desktop/src/renderer/components/Settings/BackupEmailsSection.tsx`: wire `SecondaryMfaStep` on `secondary_mfa_required`, `PostRecoveryCooldownBanner` on `post_recovery_cooldown`, and actionable message on `sso_reauth_required`.
- Edit `desktop/src/renderer/components/Settings/AccountSection.tsx`: add compact primary email row / quick-link navigating to `Security > Account & Backup Emails` (reusing `BackupEmailsSection`).

### 2C. Hardened Password Change & Inline Forgot-Password (`#936`)
- Create `desktop/src/renderer/components/Settings/ForgotPasswordInSessionFlow.tsx` (`/password/forgot/send-code`, email code + supplemental MFA, explicit unchecked E2EE destructive reset checkbox, fresh RSA-4096 `newAccountKey`).
- Edit `desktop/src/renderer/stores/auth/userStore.ts`: extend `changePassword` options with optional `{ secondaryChallengeId, secondaryMfa, forgotPassword, e2eeReset, acknowledgeDataLoss, publicKey, supplementalMfa }`, preserving atomic E2EE key re-wrap (`wrapped_private_key` + `sync_domains.link_preview_policy`) when old password is known.
- Edit `desktop/src/renderer/components/Profile/PasswordChangeForm.tsx`: render `PostRecoveryCooldownBanner`, `SecondaryMfaStep`, and **"Forgot your current password?"** toggle.

## Wave 3 — Tests & Documentation (Parallel)

### 3A. Component & Integration Tests (Vitest + RTL + MSW)
- Tests for `AccountRecoveryModeView`, `SecondaryMfaStep`, `PostRecoveryCooldownBanner`, `BackupEmailsSection` (`#936` paths), `PasswordChangeForm` + `ForgotPasswordInSessionFlow`, `apiClient`/`websocketService` `account_in_recovery` teardown, and `App.tsx` containment gate.

### 3B. E2E Test & Docs
- Create `desktop/tests/e2e/accountRecoveryMode.spec.ts` (mocked `account_in_recovery`, `secondary_mfa_required`, `post_recovery_cooldown`).
- Update `.claude/rules/domains/frontend.md` and `CHANGELOG.md`.

## Verification Checklist (Phase 4, run from `desktop/`)
- `npm run format:check`
- `npm run lint`
- `npm run typecheck`
- `npm test` (and `npm run test:coverage` for touched files)
- `npm run test:e2e -- accountRecoveryMode.spec.ts`
