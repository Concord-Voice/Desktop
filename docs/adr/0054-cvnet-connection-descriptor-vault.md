# ADR 0054: Opt-In E2EE CVNet Connection Descriptor Vault (Desktop Client)

- **Status:** Accepted (`Concord-Voice/Desktop#91`)
- **Date:** 2027-01-01
- **Server companion:** `Concord-Voice/Self-Hosted#1006` (merged at `f7bfde336`)
- **Parent Epic:** `Concord-Voice/Self-Hosted#59`

## Context

Users who connect the desktop app to both Concord Voice (CVNet) and one or more
self-hosted Concord Voice servers need an optional way to back up and restore
their saved self-hosted connection descriptors across devices without storing
them in general UI preferences (`user_preferences`) or risking silent upload to
third-party servers or stale destructive overwrites.

## Decision

1. **CVNet-only opt-in guard:**
   - Vault sync is active **only** when the active connection is CVNet (`saas`),
     the server advertises `features.connectionVaultSync === true`, the service
     descriptor provides a valid UUID `service.id` with `instanceType === 'saas'`,
     the user is authenticated with a valid UUID, E2EE is initialized, and the
     user has explicitly opted in (`cv_connection_vault_opt_in:<userId>` in
     `localStorage`).
   - Opt-out, self-hosted connections, and unverified capabilities produce zero
     vault network calls (`GET`, `PUT`, or `DELETE`).
   - No new Electron IPC channels are introduced (IPC contract remains v58).

2. **Bounded descriptor schema v1 (`desktop/src/shared/connectionVault.ts`):**
   - Stores at most `64` self-hosted descriptors (`kind === 'selfhost'`; never
     the SaaS entry). Merges reserve up to `8` slots for the newest `deletedAt`
     tombstones within the 64-entry cap so deletions survive stale devices.
   - Fields per descriptor: `origin` (validated `https:` or loopback `http:`,
     no userinfo/path/query/fragment), `displayName`, `label`, `accountRef`
     (`username?`, `authMethod?`), `addedAt`, `updatedAt`, optional `deletedAt`.
   - Passwords, rotating refresh tokens, cookies, access tokens, endpoint
     approvals, and machine identities are never serialized into the vault.
   - Unknown keys, unknown `schemaVersion`, duplicate origins, and control/bidi
     characters are rejected before trust or writes.

3. **ADR-0051 `b1:` envelope and fixed-bucket padding:**
   - Serialized UTF-8 JSON is prefixed with a 4-byte big-endian uint32 byte
     length and zero-padded to the smallest bucket in `[4096, 16384, 65536, 131072]`
     (`4 / 16 / 64 / 128 KiB`). Non-zero trailing padding bytes are rejected on open.
   - Encrypted with `AES-256-GCM` (fresh 12-byte random IV, 128-bit tag) using
     `sealNonmediaTextEnvelope('b1', ...)` and `openNonmediaTextEnvelope('b1', ...)`
     with AAD context `['concord-e2ee-context', 1, 'blob-v1', serviceUuid, userId, 'connection_vault', 1]`.

4. **Optimistic CAS, conflicts, and explicit restore:**
   - Writes use `PUT /api/v1/users/me/connection-vault` with `expected_version`.
   - `409 version_conflict` fetches and verifies the latest remote backup and
     enters a conflict state requiring explicit user choice (*Merge & retry*,
     *Keep cloud copy*, or *Overwrite cloud*).
   - `DELETE /api/v1/users/me/connection-vault?expected_version=N` removes only
     the cloud backup; local connections, approvals, sessions, and server accounts
     remain distinct operations.
   - Restored remote entries never auto-connect or auto-approve; **Connect & Approve…**
     pre-fills `ServerInput` for explicit user approval.

5. **Password-change, recovery, and reset lifecycle:**
   - `userStore` includes `connection_vault` in `sync_domains` during CVNet
     password changes when `connectionVaultSync === true` and vault context is
     active: absent → `{ expected_version: 0 }`; decryptable → re-sealed under
     `newPreferencesKey`; undecryptable → verify+preserve `{ expected_version }`.
   - Network/server read failures abort the password change rather than orphaning
     the vault under the old key.
   - Destructive key resets and key-preserving `RecoveryResetPassword` forced
     security clears delete `connection_vaults` server-side in the same
     transaction (matching `presence_override_preferences`).

## Privacy Notes

- The CVNet server can observe account ownership, update timing, and padded
  ciphertext bucket size (`4 / 16 / 64 / 128 KiB`).
- Storage encryption does not conceal OIDC sign-in participation between CVNet
  and a self-hosted server.
