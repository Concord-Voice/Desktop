# Design Spec — Desktop Email/Password Update Flows & Account Recovery Mode UI (`#606`)

- **Issue:** `Concord-Voice/Desktop#606` (parent epic: Account Email & Password Update Flows + 24h Recovery Window + Hardened Containment + Browser Recovery Portal + 72h Post-Recovery + IOCs + SSO)
- **Branch:** `feature/606-account-email-password-recovery`
- **Backend baseline:** `Self-Hosted` `#936` / `#937` / `#938` (`docs/adr/0046-account-authentication-and-recovery.md`)
- **Status:** Draft — Phase 2 Plan Gate
- **Date:** 2027-01-01

## 1. Context & Architecture Principles

Desktop users need primary email updates, hardened password updates (with inline **"Forgot password?"** fallback and risky-device secondary MFA), immediate client-side `In Recovery` lockdown with safe browser handoff to `/recovery/`, and 72-hour `Post-Recovery` cooldown UX — without regressing split-credential proofs, atomic E2EE key re-wrap (`wrapped_private_key` + `sync_domains.link_preview_policy`), or Electron security invariants.

Core invariants:

1. **Dual-fenced transient state:** Use `captureApiRequestContext()` / `apiRequestContextIsCurrent()` (`requestContext.ts`) for multi-step flows and `captureAuthLifecycle()` / `isSameAuthLifecycle()` (`postLoginHydrationLifecycle.ts`) for same-account writes surviving proactive JWT refresh. Never store passwords, OTPs, MFA codes, secondary MFA challenge tokens, or recovery state in `draftSettingsStore`, `localStorage`, `sessionStorage`, or `IndexedDB`.
2. **Split-credential invariant:** Raw passwords never cross REST or IPC; route proofs through `confirmPassword.ts` / `AuthText`.
3. **Zero new main/preload IPC required (recommended Option A for D2/D3):** Reuse existing sender-validated `globalThis.electron.openExternal(url)` (`desktop/src/main/ipc/openExternal.ts`) with strict renderer-side HTTPS-only (loopback HTTP allowed in dev), query-free, fragment-free, `/recovery` or `/recovery/` URL validation derived strictly from `getApiBase()`. No `SPA_MIN_CONTRACT` bump required.
4. **Hard `In Recovery` containment via `nuclearReset()`:** On `403 account_in_recovery`, call `getWebSocketService().disconnect()` + `nuclearReset()` (wipes session tokens, `safeStorage` remember-me credentials, `e2eeService.clearKeys()`, and all chat/guild/DM stores) and set a non-persisted `useAccountRecoveryStore` lockdown state so `AuthFlow` / `App.tsx` renders `AccountRecoveryModeView` instead of normal app views.

## 2. Verified Backend Contracts (1:1 with `Self-Hosted` `#936` / `#937` / `#938`)

> **Important discriminator mismatch:** `middleware.RequireInRecoveryLockdown` and `POST /api/v1/auth/ws-ticket` emit **`error_code: 'account_in_recovery'`** (HTTP `403`), whereas `mfa`/`users` handlers emit **`code: 'post_recovery_cooldown'`** (HTTP `403`, with `cooldown_until`) and **`code: 'account_recovery_in_progress'`** (HTTP `409`). Normalize both keys in `accountRecoveryApi.ts`.

### 2.1 Containment & Cooldown Errors
- `403 { error, error_code: 'account_in_recovery' }` — always active regardless of `ACCOUNT_RECOVERY_WINDOW`.
- `403 { error, code: 'post_recovery_cooldown', cooldown_until }` — 72-hour cooldown after recovery completes.
- `409 { error, code: 'account_recovery_in_progress' }` — blocked while recovery is active.

### 2.2 Secondary MFA Challenge (`#936`, `404` when `ACCOUNT_RECOVERY_WINDOW=false`)
- `403 { error, code: 'secondary_mfa_required', secondary_challenge_id, secondary_methods, webauthn_purpose, backup_emails, phone_mfa }`
- Other `403` codes: `'secondary_mfa_not_ready'` (72h factor maturity / removal cooldown) and `'secondary_mfa_invalid'`.
- `POST /api/v1/users/me/account-change/secondary-mfa/send` (`{ challenge_id, method: 'backup_email' | 'phone', backup_email_id?, route? }`) → `{ sent: true, method, expires_at, retry_after }`.

### 2.3 Primary Email Change
- `POST /api/v1/users/me/email/begin`: adds optional `sso_reauth_token`, `secondary_challenge_id`, `secondary_mfa`. Old email remains active until verified. Returns `{ change_id, email, expires_at? }`.
- `POST /api/v1/users/me/email/confirm`: `{ change_id, code }` → `{ message, email, access_token?, refresh_token?, session_id? }` (adopts continuation pair via existing `keepSessionAfterEmailChange`).

### 2.4 Hardened Password Change & Inline "Forgot Password?" (`users/password_change_hardened.go`)
- `POST /api/v1/users/me/password/forgot/send-code` → **`{ challenge_id, masked_email, expires_at }`** (3/15m per user, fail-closed).
- `POST /api/v1/users/me/password`: extends existing request with:
  - `forgot_password?: boolean`
  - `e2ee_reset?: boolean` (requires `acknowledge_data_loss: true` **and** non-empty fresh RSA-4096 `public_key`!)
  - `public_key?: string`
  - `acknowledge_data_loss?: boolean`
  - `supplemental_mfa?: { method: 'email_code', challenge_id, code } | { method: 'sso_reauth', sso_reauth_token } | { method: 'totp' | 'webauthn', code }`
  - `secondary_challenge_id?: string`
  - `secondary_mfa?: { method: 'totp' | 'webauthn' | 'backup_email' | 'phone', code }`
- **Path A (old password known):** Preserve existing atomic `useUserStore.changePassword()` pipeline (`prepareNewWrap` + `assembleSyncDomainRotations` including `sync_domains.link_preview_policy` + continuation pair adoption).
- **Path B ("Forgot password?" fallback):** Require explicit unchecked destructive-reset confirmation checkbox before generating a fresh RSA-4096 keypair (`newAccountKey`) and submitting `forgot_password: true`, `e2ee_reset: true`, `acknowledge_data_loss: true`, `public_key`, and `supplemental_mfa`.

### 2.5 SSO Adaptations & Verified Backend Gaps
- `POST /api/v1/auth/sso/{google|apple}/reauth/begin` and `/complete` return single-use `sso_reauth_token` (5m TTL). `cvnet` is not yet supported server-side.
- `ACCOUNT_RECOVERY_WINDOW` defaults to `false`; all `#936`/`#937` routes return `404` when off.
- `GET /api/v1/server/capabilities` does not yet expose `accountRecoveryWindow` or `recoveryPortalUrl`. Derive `${getApiBase()}/recovery/` and handle `404` gracefully.
- Browser recovery portal v1 (`#938`) updates sign-in password without re-wrapping `user_keys`; Desktop's next login after recovery should surface `KeyRecoveryPrompt` cleanly when E2EE unwrap fails after a valid sign-in.

## 3. UI & Component Design

1. **`stores/auth/accountRecoveryStore.ts`:** Non-persisted Zustand store holding `{ inRecovery: boolean, cooldownUntil: string | null, detectedOrigin: string | null }` with `markInRecovery(apiBase)`, `setPostRecoveryCooldown(until)`, `clearRecoveryState()`. Cleared inside `gracefulReset()` / `nuclearReset()` (Wait: preserve `inRecovery` across the `nuclearReset()` triggered *by* `account_in_recovery` by setting `markInRecovery(apiBase)` **after** `nuclearReset()` completes!).
2. **`services/auth/accountRecoveryApi.ts`:** Zod parsers + helpers normalizing `error_code` vs `code`, `sendSecondaryMfaCode`, `sendForgotPasswordEmailCode`, and `buildRecoveryPortalUrl(apiBase)` (HTTPS-only in prod, loopback HTTP in dev, zero query/hash/credentials, path `/recovery/`).
3. **`components/Auth/AccountRecoveryModeView.tsx` (+ `.css`):** Full-surface lockdown screen showing malware/clean-device cellular guidance, **"Open Recovery Portal"** button (validated `electron.openExternal` with copy-URL fallback), and **"Sign Out / Return to Login"** button. Rendered when `useAccountRecoveryStore((s) => s.inRecovery)` is true in `App.tsx` / `AuthFlow.tsx` so zero chat/guild/DM views mount.
4. **`components/Settings/SecondaryMfaStep.tsx`:** Reusable risky-device secondary MFA step (`totp`, `webauthn`, `backup_email`, `phone`) with masked backup email selector, 30s `retry_after` cooldown timer, inline WebAuthn assertion using `webauthn_purpose`, and clear 72h factor maturity message on `secondary_mfa_not_ready`.
5. **`components/Settings/ForgotPasswordInSessionFlow.tsx`:** Inline "Forgot your current password?" panel in `section-password` calling `/password/forgot/send-code`, collecting email code or supplemental MFA, gating E2EE reset on an explicit unchecked confirmation checkbox, and submitting through `useUserStore.changePassword`.
6. **`components/Settings/PostRecoveryCooldownBanner.tsx`:** Reusable banner displaying remaining 72-hour cooldown from `cooldown_until`.
7. **Global interceptors:**
   - `apiClient.ts`: intercept `403 error_code === 'account_in_recovery'` (fenced on `requestLifecycleIsCurrent`) → disconnect WS + `nuclearReset()` + `markInRecovery(apiBase)`.
   - `websocketService.ts`: intercept `403 error_code === 'account_in_recovery'` on `/api/v1/auth/ws-ticket` → stop reconnect loop + `nuclearReset()` + `markInRecovery(apiBase)`.
   - `Login.tsx`: intercept `403 error_code === 'account_in_recovery'` → `markInRecovery(apiBase)` without storing tokens.

## 4. Adjudicated Open Decisions (for Phase 2 Plan Gate)

| # | Decision | Recommended Option |
| --- | --- | --- |
| **D1** | Primary email update location in Settings | **(B) Add quick-link / surface in `AccountSection.tsx` reusing `BackupEmailsSection.tsx`** (zero duplicated step-up/continuation code). |
| **D2** | External `/recovery/` launch IPC | **(A) Reuse existing sender-validated `openExternal` IPC** with strict renderer-side HTTPS/query-free/path validation (`buildRecoveryPortalUrl`) — zero `SPA_MIN_CONTRACT` bump. *(Alternative B: add main-process HTTPS-only `/recovery` guard if desired.)* |
| **D3** | SSO re-auth loopback IPC for password-disabled Google/Apple accounts | **(B) Gracefully surface `sso_reauth_required` actionable message without adding a new `sso:reauth` IPC contract in `#606`** (keeps `id_token`/PKCE out of renderer and avoids `SPA_MIN_CONTRACT` bump; dedicated IPC can follow once `ACCOUNT_RECOVERY_WINDOW` enables). |
| **D4** | `secondary_mfa_not_ready` copy | **(B) Explicit message explaining the 72-hour factor maturity / removal cooldown rule.** |
| **D5** | Recovery Screen routing after `nuclearReset()` | **(B) Dedicated `AccountRecoveryModeView` driven by non-persisted `useAccountRecoveryStore.inRecovery` (set right after `nuclearReset()` completes)** so zero chat/guild/DM UI mounts. |
| **D6** | Post-recovery login with stale `user_keys` | **(B) Reuse existing `KeyRecoveryPrompt` with recovery-aware copy** when E2EE unwrap fails after valid login. |

## 5. Testing & Docs Strategy

- **Unit/Component/Integration (Vitest + RTL + MSW):** `accountRecoveryApi.test.ts`, `accountRecoveryStore.test.ts`, `AccountRecoveryModeView.test.tsx`, `SecondaryMfaStep.test.tsx`, `PostRecoveryCooldownBanner.test.tsx`, `BackupEmailsSection` (`#936` paths), `PasswordChangeForm` + `ForgotPasswordInSessionFlow`, `apiClient` & `websocketService` `account_in_recovery` teardown tests.
- **Playwright E2E:** `desktop/tests/e2e/accountRecoveryMode.spec.ts` covering `account_in_recovery` lockdown, `secondary_mfa_required` backup-email flow, and `post_recovery_cooldown` banner.
- **Docs (same PR):** `.claude/rules/domains/frontend.md` (document `accountRecoveryStore`, `error_code` vs `code` normalization, `account_in_recovery` interception) and `CHANGELOG.md`. No `.claude/rules/domains/electron.md` update needed under D2/D3 Option A/B.
