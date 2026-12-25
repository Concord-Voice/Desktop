# OAuth Origin-to-Audience Binding and Hosted Secret Scoping — Design Spec

**Date:** 2026-12-25
**Branch:** `fix/oauth-origin-audience-binding`
**Scope:** `Concord-Voice/Desktop` main-process OAuth flows (`desktop/src/main/oauth/**`, `desktop/src/main/ipc/sso.ts`)

## Goal

Ensure that Concord's hosted Apple and Google OAuth client identifiers, hosted Apple bridge callback URL, and embedded hosted Google client secret are strictly bound to the hosted API origin, and that ID tokens are verified against a single exact audience string and optional `azp` claim before any token is posted to `/session`.

## Design

### 1. Pure Node Policy Module (`desktop/src/main/oauth/hostedOAuthPolicy.ts`)

Keep policy logic free of `electron` imports so `@vitest-environment node` unit tests run without mocking Electron. Import only `classifyAddress` from `../egressPolicy`.

**Compile-time public constants** (public OAuth client identifiers, not secrets):
- `HOSTED_API_ORIGIN = 'https://api.concordvoice.chat'`
- `HOSTED_APPLE_CLIENT_ID = 'chat.concordvoice.signin'`
- `HOSTED_GOOGLE_CLIENT_ID = '378150529055-vug1qh2v85t74d5b7gfg0pv69oqmgqmb.apps.googleusercontent.com'`
- `HOSTED_APPLE_BRIDGE_CALLBACK = 'https://api.concordvoice.chat/auth/sso/apple/callback'`

**Canonical origin parsing (`parseCanonicalApiOrigin`, fail closed):**
- Require a non-empty string that parses via `new URL(apiBase)`.
- Permit only `https:` and `http:` schemes; reject opaque origins (`'null'`), credentials (`username`/`password`), non-root path (`pathname !== '/'`), query (`search !== ''`), and fragment (`hash !== ''`).
- Strip IPv6 brackets and reject tier-1 IP literals via `classifyAddress`.
- Match `selfHostedProbe.ts` `isHttpAllowedHost`: `http:` is permitted only for `localhost`, `127.0.0.0/8`, or `::1`; non-loopback `http:` returns `null`.
- Canonicalize to `url.origin` (lowercase scheme/host, default port stripped, no trailing slash).

**Origin classification (`classifyOAuthOrigin`):**

| Kind | Condition |
|---|---|
| `'hosted'` | Canonical `apiOrigin === HOSTED_API_ORIGIN` (in both packaged and unpackaged builds; dev overrides never affect the hosted origin). |
| `'dev_first_party'` | `runtime.isPackaged === false` and `apiOrigin === canonical(runtime.devFirstPartyOrigin)` (when not `HOSTED_API_ORIGIN`). |
| `'self_hosted'` | Any other valid canonical origin. |
| `null` | Invalid/unparseable `apiBase`, tier-1 IP literal, or non-loopback `http:`. |

**Provider policy resolution:**
- **Packaged (`isPackaged: true`, and frozen default `PACKAGED_OAUTH_POLICY`):** ignore all dev override fields.
  - Apple `'hosted'`: exact `expectedClientId = HOSTED_APPLE_CLIENT_ID`, `expectedRedirectUri = HOSTED_APPLE_BRIDGE_CALLBACK`.
  - Apple `'self_hosted'`: requires `https:` (Apple Sign-In requires HTTPS return URLs); `expectedClientId = null`, `forbiddenClientIds = [HOSTED_APPLE_CLIENT_ID]`, `expectedRedirectUri = ${apiOrigin}/auth/sso/apple/callback`.
  - Google `'hosted'`: exact `expectedClientId = HOSTED_GOOGLE_CLIENT_ID`, `allowHostedClientSecret = true`.
  - Google `'self_hosted'`: permits `https:` and loopback `http:`; `expectedClientId = null`, `forbiddenClientIds = [HOSTED_GOOGLE_CLIENT_ID]`, `allowHostedClientSecret = false`.
- **Unpackaged dev (`isPackaged: false`):**
  - `'hosted'` stays strictly identical to packaged.
  - `'dev_first_party'` fails closed (`null`) unless `CONCORD_DEV_APPLE_CLIENT_ID` / `CONCORD_DEV_GOOGLE_CLIENT_ID` is explicitly set, passes `isValidClientId`, and does not match `HOSTED_APPLE_CLIENT_ID` / `HOSTED_GOOGLE_CLIENT_ID` (case-insensitively). It populates `forbiddenClientIds` with `[HOSTED_APPLE_CLIENT_ID]` / `[HOSTED_GOOGLE_CLIENT_ID]`.
  - Google `'dev_first_party'` sets `allowHostedClientSecret: true` on `GoogleOriginPolicy` so `googleFlow.ts` can forward the env-only `GOOGLE_OAUTH_CLIENT_SECRET_DESKTOP` supplied by `ipc/sso.ts`, while `ipc/sso.ts` keeps `googleClientSecret()` strictly restricted to `'hosted'`.
  - Apple `'dev_first_party'` defaults `expectedRedirectUri` to `${apiOrigin}/auth/sso/apple/callback`. If `CONCORD_DEV_APPLE_BRIDGE_CALLBACK` is set, it must be canonical `https:`, have no credentials/query/fragment, and must not equal `HOSTED_APPLE_BRIDGE_CALLBACK`.

**Authorize-parameter validation:**
- `isValidClientId`: non-empty, `<= 256` chars, no leading/trailing whitespace, no ASCII control characters.
- Denylist (`forbiddenClientIds`): case-insensitive match after trim.
- Allowlist (`expectedClientId !== null`): exact case-sensitive match.
- Apple `redirectUri`: exact match to `expectedRedirectUri`, plus explicit defense-in-depth rejection of `HOSTED_APPLE_BRIDGE_CALLBACK` when `kind === 'self_hosted'`.

### 2. Orchestrators, Token Call, Verifiers, and IPC Wiring

- **`appleFlow.ts` & `googleFlow.ts`:** accept optional `oauthPolicy?: OAuthRuntimePolicy` defaulting to `PACKAGED_OAUTH_POLICY`. Resolve policy synchronously before `startLoopback` and `/initiate` (fail closed with `sso_initiate_failed`). Use `policy.apiOrigin` for control-plane requests. Validate authorize parameters before `openExternal`. Pass `disallowedAudiences: policy.forbiddenClientIds` to `verifyIdToken`. In `googleFlow.ts`, strip `clientSecret` to `undefined` whenever `!policy.allowHostedClientSecret`.
- **`googleTokenCall.ts`:** make `clientSecret` optional; omit the `client_secret` form parameter unless it is a non-empty string.
- **`apple/idTokenVerifier.ts` & `google/idTokenVerifier.ts`:** accept optional `disallowedAudiences?: readonly string[]`. Reject before JWKS if `clientId` is empty or in `disallowedAudiences`. After `jose.jwtVerify`, require single-string `typeof payload.aud === 'string' && payload.aud === opts.clientId` (rejecting array `aud` claims) and enforce OIDC Core §3.1.3.7 `azp` (`payload.azp === undefined || (typeof payload.azp === 'string' && payload.azp === opts.clientId && not in disallowedAudiences)`).
- **`ipc/sso.ts`:** build `OAuthRuntimePolicy` via `resolveMainOAuthPolicy()` (fail closed: treat missing `app` as packaged). Pass `oauthPolicy` to both flows. For Google `clientSecret`:
  - `'hosted'` → `googleClientSecret()` (packaged `googleClientSecret.json` / env fallback)
  - `'dev_first_party'` → `process.env.GOOGLE_OAUTH_CLIENT_SECRET_DESKTOP?.trim() || undefined` (env only)
  - `'self_hosted'` or `null` → `undefined` (never calls `loadGoogleClientSecret()`)

### 3. IPC & Packaging Compatibility

- No IPC channel signature changes; `IPC_CONTRACT_VERSION` (46) and `SPA_MIN_CONTRACT` (19) remain unchanged.
- No preload, renderer, `forge.config.ts`, or CI workflow changes.
- Reuses existing error codes (`sso_initiate_failed`, `apple_id_token_invalid`, `google_id_token_invalid`).

## Mandatory Acceptance Criteria

| Gate | Requirement |
|---|---|
| Quality / Static Analysis | `0` new blocker/critical issues (`npm run lint`, `npm run typecheck`, `npm run build:main`, SonarCloud) |
| Security Hotspots | `0` new high-confidence security hotspots (Semgrep, CodeQL, secret scan, independent security review) |
| Test Coverage | `≥80%` new-code coverage across modified/added OAuth and IPC files |
| IPC & Packaging Invariants | `IPC_CONTRACT_VERSION` (46) and `SPA_MIN_CONTRACT` (19) unchanged; `packagingIdentity.test.ts` and `channelClassification.test.ts` pass |
| Docs (same PR) | `docs/self-hosted-client.md`, `.claude/rules/domains/electron.md`, `docs/threat-model.md`, `CHANGELOG.md`, `desktop/.env.example` |
