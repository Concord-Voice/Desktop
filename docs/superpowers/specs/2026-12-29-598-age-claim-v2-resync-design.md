# Design Spec — Desktop#598: Client-Side `age-claim/v2` Signing & Manual Resync UI

**Issue:** `Concord-Voice/Desktop#598` (companion to `Concord-Voice/Self-Hosted#61` / PR `#921`, under parent epic `Concord-Voice/Self-Hosted#44`)
**Base:** `Concord-Voice/Desktop` `origin/main` (`4b46f6c2c`)

## Goals
1. Mirror `ageClaimCanonicalV2.ts` and `age-claim-canonical-v2.json` verbatim from `Concord-Voice/Self-Hosted` with WebCrypto RSA-PSS (`saltLength: 32`) parity tests.
2. Upgrade `submitSignedAgeClaim` to build, validate (`AgeClaimV2Schema`), and sign `age-claim/v2` by default, with a single backward-compatible `v1` fallback on `400 malformed` from older pre-`#61` self-hosted servers.
3. Add `submitAgeResync` targeting `POST /api/v1/age/resync` with `429 Retry-After` parsing (`3 requests / 24h` fail-closed limit) and Model A precedence truth (`changed: false` no-op).
4. Enrich `useAgeStatusStore` with optional non-PII provenance fields from `GET /api/v1/age/status` (`claimSource`, `assuranceProvider`, `assuredDate`, `lastChange`, `conflictFlag`, `jurisdictionObligation`) and add `fetchAgeStatus({ force?: boolean })`.
5. Add `<AgeVerificationStatusCard />` inside Account Settings (`AccountSection.tsx`, lazy-loaded `SettingsPage` chunk — zero impact on `INITIAL_GZIP_BUDGET_BYTES`) displaying provenance metadata and a Manual Resync action.
