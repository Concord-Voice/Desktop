# OAuth Origin-to-Audience Binding — Implementation Plan

**Spec:** [2026-12-25-oauth-origin-audience-binding-design.md](../specs/2026-12-25-oauth-origin-audience-binding-design.md)
**Branch:** `fix/oauth-origin-audience-binding`

## Tasks

### Task 1 — Create `desktop/src/main/oauth/hostedOAuthPolicy.ts`
- **Owner:** inline
- **Files:** `desktop/src/main/oauth/hostedOAuthPolicy.ts`
- **Scope:** Compile-time public constants (`HOSTED_API_ORIGIN`, `HOSTED_APPLE_CLIENT_ID`, `HOSTED_GOOGLE_CLIENT_ID`, `HOSTED_APPLE_BRIDGE_CALLBACK`), `OAuthRuntimePolicy`, `PACKAGED_OAUTH_POLICY`, `classifyOAuthOrigin`, `resolveAppleOAuthPolicy`, `resolveGoogleOAuthPolicy`, `validateAppleAuthorizeParams`, `validateGoogleAuthorizeParams`, and `allowsHostedGoogleClientSecret`. Zero `electron` imports.

### Task 2 — Enforce Policy in `appleFlow.ts`, `googleFlow.ts`, and `googleTokenCall.ts`
- **Owner:** inline
- **Depends on:** Task 1
- **Files:**
  - `desktop/src/main/oauth/apple/appleFlow.ts`
  - `desktop/src/main/oauth/google/googleFlow.ts`
  - `desktop/src/main/oauth/google/googleTokenCall.ts`
- **Scope:** Optional `oauthPolicy` defaulting to `PACKAGED_OAUTH_POLICY`, policy resolution before `startLoopback`/`/initiate`, authorize param validation before `openExternal`, `disallowedAudiences` forwarded to `verifyIdToken`, `clientSecret` stripped in `googleFlow` for non-hosted origins, and `client_secret` omitted in `googleTokenCall` when empty/undefined.

### Task 3 — Harden ID Token Verifiers and Wire `ipc/sso.ts`
- **Owner:** inline
- **Depends on:** Tasks 1, 2
- **Files:**
  - `desktop/src/main/oauth/apple/idTokenVerifier.ts`
  - `desktop/src/main/oauth/google/idTokenVerifier.ts`
  - `desktop/src/main/ipc/sso.ts`
- **Scope:** Pre-verify `disallowedAudiences` rejection, post-`jwtVerify` strict single-string `aud` and OIDC Core §3.1.3.7 `azp` checks, `resolveMainOAuthPolicy()` failing closed when `app?.isPackaged !== false`, and origin-scoped `clientSecret` selection (`hosted` → `googleClientSecret()`, `dev_first_party` → env only, `self_hosted` → `undefined`).

### Task 4 — Unit and Cross-Connection Regression Tests
- **Owner:** `test-writer`
- **Depends on:** Tasks 1–3
- **Files:**
  - `desktop/tests/unit/main/oauth/hostedOAuthPolicy.test.ts` (new)
  - `desktop/tests/unit/main/oauth/apple/appleFlow.test.ts`
  - `desktop/tests/unit/main/oauth/google/googleFlow.test.ts`
  - `desktop/tests/unit/main/oauth/google/googleTokenCall.test.ts`
  - `desktop/tests/unit/main/oauth/apple/idTokenVerifier.test.ts`
  - `desktop/tests/unit/main/oauth/google/idTokenVerifier.test.ts`
  - `desktop/tests/unit/main/ipc/sso.test.ts`
  - `desktop/tests/unit/main/ipc/ssoCrossConnection.test.ts`

### Task 5 — Documentation Updates
- **Owner:** `docs-writer`
- **Depends on:** Tasks 1–3
- **Files:**
  - `docs/self-hosted-client.md`
  - `.claude/rules/domains/electron.md`
  - `docs/threat-model.md`
  - `CHANGELOG.md`
  - `desktop/.env.example`

## Verification

From `desktop/`:
1. `npm run lint`
2. `npm run typecheck`
3. `npm run build:main`
4. `npx vitest run`
5. `npx vitest run --coverage tests/unit/main/oauth/ tests/unit/main/ipc/sso.test.ts tests/unit/main/ipc/ssoCrossConnection.test.ts`
6. Secret-scanner check and `IPC_CONTRACT_VERSION` (46) / `SPA_MIN_CONTRACT` (19) verification.
7. Independent `security-reviewer` and `code-reviewer` review before PR publication.
