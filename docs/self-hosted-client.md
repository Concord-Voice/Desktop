# Self-Hosted Desktop Client

The desktop client can connect to a self-hosted Concord Voice control plane. The
main process must validate the server origin first.

See [Phone verification](phone-mfa.md) for enrollment, retry and withdrawal on compatible releases.

## Phone verification compatibility

Desktop reads the public phone-MFA capability before it displays phone controls. Servers that advertise enrollment policy version 1 also provide an authenticated account decision. Desktop uses that decision before it offers phone setup or replacement. A missing or unsupported decision keeps new setup unavailable.

Existing phone factors remain visible when the authenticated status permits them, and authorized removal stays available independently of new enrollment. **Retry phone status** only refreshes this status. It does not send a verification message. Compatible older servers that omit both policy fields keep the established phone setup behavior.

## Settings the operator changed

A self-hosted operator can change defaults that people notice. The server lists those in
`customizedSettings` on `/api/v1/server/capabilities`. Desktop knows one so far:

- `attachmentMaxBytes` (`UPLOAD_MAX_SIZE` on the server) is the largest file anyone can send. It replaces the plan limit in channels and direct messages, up or down. Images still stop at 128 MiB, because Desktop needs the whole image in memory to remove its location and camera data.

Desktop shows a notice from the sign-in screen on. A dismissed notice returns when the value changes. **Settings > Subscription** shows it after that too. Desktop ignores names it does not know. Releases before this one ignore the whole list: the server still enforces the limit, and those releases cannot send or open files above 1 GiB.

## Requirements

- A running self-hosted control plane reachable over HTTP(S).
- `GET /api/v1/service/descriptor` (preferred, `schemaVersion: 1`, `protocolVersion: 1`), or legacy `/api/v1/client/config` and `/api/v1/server/capabilities`, must be reachable without authentication. Before it sends a password at sign-in, sign-up, account recovery or the first SSO sign-in, the app also reads `minVersion` from `/api/v1/client/config`. It stops when it is older than that, or when the server gives no usable answer.
- Non-localhost servers must use HTTPS (default port `443`).
- The operating system or a public CA must trust the certificate.

## Connection Flow

1. Choose **Self-Hosted** in the desktop connection selector.
2. Enter the server address (domain, local-only name such as `voice.home.arpa` or `concord.local`, IPv4, or bracketed/bare IPv6) and an optional **Port** (defaults to `443`). If the address and port field specify different ports (including an explicit `:443` vs another port), discovery fails with a port-conflict error rather than picking one silently.
3. The main process normalizes the endpoint and rejects credentials, unsafe schemes, overlong hostnames, and non-loopback HTTP. It probes `GET /api/v1/service/descriptor` via `guardedRequest` (no cookies, bounded body, same-origin redirects, dial-time SSRF guard). It falls back to `/api/v1/client/config` + `/api/v1/server/capabilities` only on explicit HTTP `404`, `405`, or `501`.
4. Only after a successful, compatible probe (and native approval for unapproved or tier-2 origins) may the renderer route auth storage and runtime API/WebSocket/media URLs to that origin.

## Identity Pinning & Compatibility Refusal

- **Origin-bound identity:** `serviceId` and `profiles/<sha256(origin)>/` remain derived solely from the canonical `URL.origin`. Self-advertised `instanceType: "saas"`, display name `"Concord Voice"`, or a reused `service.id` on another origin never inherits CVNet or another endpoint's authority.
- **Anti-downgrade pinning (`self-hosted-approvals.json` v2):** Existing v1 approval records remain readable. Once an approved origin records a public `service.id` from `/api/v1/service/descriptor`, a later change (`uuid1 -> uuid2`) or disappearance (`uuid1 -> null` via legacy fallback) fails closed with `service_identity_mismatch`. An explicit **Review & Replace Server Approval** flow clears that origin's stored credentials and disposes its live view before saving the replacement approval, without affecting CVNet or other connections.
- **Scoped compatibility floors:** Protocol version, minimum desktop version, minimum IPC contract (distinct from SaaS's `SPA_IPC_CONTRACT`), and minimum stable `X.Y.Z` SPA version are evaluated per service. Refusals affect only that service, never auto-download updates, offer an immediate **Switch to Concord Voice** exit on live self-hosted views, and handle unavailable future versions cleanly.
- **Immutable updater:** `autoUpdater.allowDowngrade` is explicitly pinned to `false`, and `UPDATE_ENDPOINT_URL` / `HOSTED_SPA_ORIGIN` remain build-pinned constants. A self-hosted service can never redirect updates, change channels, disable signature checks, or select a remote SPA.

SaaS remains the default. Self-hosted selection is session-scoped in the
renderer. The client isolates the persisted refresh token, E2EE key material,
token metadata, and machine ID under `profiles/<sha256(origin)>/`. That directory
sits inside the pinned desktop `userData` root.

## Connection Model

Each service runs in its own view inside one desktop window: CVNet (SaaS) and every
approved self-hosted server get a separate view, with at most four views live at once.
The CVNet view keeps Electron's default session. A self-hosted view uses its own
session at `profiles/<sha256(origin)>/session`, so its cookies, cache and local UI
storage are separate from every other service.

The shell records which connections to restore in `connections.json`, at the
`userData` root:

```json
{
  "version": 1,
  "connections": [
    {
      "serviceId": "selfhost-0123456789abcdef",
      "origin": "https://concord.example.com",
      "addedAt": "2026-11-09T00:00:00.000Z",
      "lastForegroundAt": null
    }
  ]
}
```

- The file holds no secrets and grants nothing. It is written with mode `0o600`
  through a temp file and a rename.
- Each entry is checked again at every startup. An entry is dropped when it has a
  missing or extra key, when its origin is not canonical or does not derive its
  `serviceId`, or when it names a self-hosted origin that is not in the approvals
  file. Only the first 16 entries are read.
- `lastForegroundAt` only chooses which view is shown first. Nothing reads it to
  decide whether a connection is allowed.

The first launch of a shell that has this file creates it from the files an older
shell left. If `active-profile.json` names an approved self-hosted server, that
server is listed, and CVNet is listed after it when the root `token-meta.json` holds
a Remember Me sign-in. Otherwise only CVNet is listed. Those older files are only
read. Nothing is moved, rewritten or deleted.

A connection added while the app is still starting, before the other views are
restored, is written to the file with the rest.

CVNet's view is always open, whether or not the file lists it. When CVNet is brought
to the front and has no entry, an entry is added for it then, so the next launch can
show it first. That entry decides only which view is shown first.

A new self-hosted connection starts with the default device-level UI settings. Its
settings are not copied from CVNet. Per-server settings are tracked in
[Self-Hosted#113](https://github.com/Concord-Voice/Self-Hosted/issues/113).

**Downgrading.** An older shell ignores `connections.json` and restores the profile
named by `active-profile.json`, whose path is unchanged. Only the local UI storage in a
self-hosted `session/` directory is lost to it.

**OAuth callback ownership.** Each connection's view can hold one ephemeral OAuth
callback listener on `127.0.0.1`. When a view starts a new one, for example to retry a
sign-in, its previous listener is closed. The listener also closes whenever its
connection moves on: a reload, a lost renderer, a credential change or disposal. A
listener is never shared between connections. Another connection's port, or a
connection's own port from a listener that has since closed, is refused as unknown.

**OAuth origin and audience binding.** Hosted Apple and Google client IDs, the
hosted Apple bridge callback (`https://api.concordvoice.chat/auth/sso/apple/callback`),
and the embedded hosted Google client secret are bound strictly to
`https://api.concordvoice.chat`. Self-hosted servers must use their own OAuth client
IDs and their own HTTPS Apple callback (`https://<origin>/auth/sso/apple/callback`).
Loopback HTTP self-hosted origins remain supported for Google sign-in (consistent
with discovery) but are not supported for Apple sign-in, which requires HTTPS. The
embedded Google client secret is never sent for non-hosted origins, and the
`client_secret` parameter is omitted when empty or absent.

**Token and pending-registration origin binding.** Access tokens record their canonical
issuing HTTP(S) origin in `authStore.tokenOrigin` (populated automatically from the
active server base or explicitly from `auth:restoreSession`'s `apiBase` reply).
`apiFetch`, `apiFetchRaw`, retry-header builders, and `websocketService` (`createConnection`,
`acquireTicket`, origin-tagged `ticketCache`, and `auth_renew`) refuse to attach or renew
a token against a different origin. Pending registration records in `sessionStorage`
persist their issuing `apiBase` (and main-issued `registrationNonce`); records that lack
an origin or do not match the active server base are discarded on rehydrate/startup, and
confirm, resend, cancel, and change-email requests refuse to dispatch on mismatch.
Session storage never mutates the runtime server base.

**Session restore binding (implementation status).** Historically, cold self-hosted
session restores refreshed against the saved service while `auth:restoreSession` omitted
`apiBase` and renderer startup fell back to the build-default CVNet origin (tracked in
[Security#17](https://github.com/Concord-Voice/Security/issues/17), VulnHunter
`VULN-008`, `VULN-090`, and `VULN-091`, and Design of Record §§2.1, 3–4). Those
historical findings are preserved for record; the current implementation enforces binding
end to end:

- **Main & preload:** `RestoreSessionResult` is shared from
  `desktop/src/main/ipcContract.ts` across main and preload. `tokenManager` re-checks
  canonical origin ownership and packaged approval (`firstPartyApiOrigin()` for SaaS,
  `isValidatedSelfHostedApiBase()` for self-hosted) for both disk and in-memory restores.
  `auth:restoreSession` verifies sender origin ownership and self-hosted approval before
  and after async steps, cross-checks `restored.apiBase` and the active profile origin
  against `sender.service.origin`, and returns the validated canonical origin without
  logging origins, tokens, or keys.
- **Renderer startup:** `desktop/src/renderer/utils/auth/sessionRestore.ts` fails closed
  on `unavailable` boot mode, rejected IPC calls, invalid `credentialOwner`, or missing,
  malformed, non-HTTP(S), credential/path/query/fragment-bearing, or mismatched `apiBase`
  values (using owner-fenced `clearTokensIfOwner` when an owner is present). In `legacy`
  mode it binds `setRuntimeServerBase` and refreshes `clientConfigService` before E2EE
  restore and `beginAuthLifecycleIfCurrent`; in `connection` mode it enforces exact
  equality against the boot-immutable `bootConnection().identity.apiOrigin`.
- **Supersession & unlock gating:** `e2eeService.initializeFromStoredKeys` accepts a
  guard and teardown epoch and checks both before claiming `initAttemptSequence`.
  `postLoginHydrationLifecycle` aborts active hydration on runtime server selection
  changes. Concurrent sign-in, logout, teardown, or server switches fence late restore
  commits and failure resets. While `needsSSOUnlock` is true, post-login hydration and
  authenticated content effects (conversations, badge sync, privacy/age status, MFA
  status) remain held until unlock completes.

**Main-process auth transport and cookie isolation.** Token refresh, logout, attestation,
and SSO/MFA requests in the main process run through `authFetch`
(`desktop/src/main/authFetch.ts`). `authFetch` pins the target URL to the approved
`apiBase` origin, sets `redirect: 'error'` so no 3xx response triggers a second request,
enforces a wall-clock timeout, and verifies that any non-empty `response.url` matches
the expected origin before tokens are parsed or stored. Credentialed SSO/MFA calls pass
the service's own session fetcher (`sessionFetchFor`) so cookies stay isolated in that
service's session partition (`profiles/<sha256(origin)>/session` for self-hosted,
default session for SaaS). Explicit-token logout via `guardedRequest` sets
`maxRedirects: 0`.

## Security keys and passkeys

The app opens a small window to use a security key, Windows Hello or Touch ID. The window
names the server the key is for. Three things must be true of a self-hosted server:

- Its address starts with `https://`. The app does not use security keys over plain http,
  `http://localhost` included.
- Its `WEBAUTHN_RP_ID` is exactly the host name you connect to. Otherwise sign-in does not
  offer the key, and setup and confirmations fail.
- Its `WEBAUTHN_RP_ORIGINS` includes that `https://` address, with the port if it has one.
  Otherwise the app asks for the key, and the server then refuses it.

## Connections Manager (Settings > Connections & Pre-Login)

**Settings > Connections** and the pre-login **Connect to Self-Hosted Server** screen
share one accessible Connections manager (`desktop/src/renderer/components/Connections/ConnectionsManager.tsx`)
backed by six foreground-only IPC channels (`app-global-mutate`, since
contract **v50**):

- **Concord Voice & self-host-only support:** Shows the CVNet identity card alongside
  every locally approved self-hosted profile. Self-host-only users can add, rename, check,
  and open remembered self-hosted profiles without a Concord Voice account. **Join Concord
  Voice** switches to Concord Voice for ordinary sign-in or signup while preserving all
  self-hosted sessions and never creating an account implicitly.
- **Local profile metadata (`profiles/<dirKey>/profile-meta.json`, mode `0o600`):**
  Optional user-chosen labels are sanitized (control/bidi chars stripped, trimmed, capped
  at 64 chars) and stored per profile outside `connections.json` v1 and
  `self-hosted-approvals.json` v2 to preserve ADR-0051 downgrade safety and keep mutable
  UI state decoupled from the origin-trust ledger. Labels and endpoint metadata stay on
  this device only — never sent as telemetry, and separate from any future encrypted
  backup opt-in. Canonical origins are always displayed verbatim alongside custom labels.
- **Clear sign-in vs Forget connection:** **Clear sign-in** signs out, wipes local
  tokens/E2EE files, and clears the connection's live presentation index entries and
  active OS notifications while keeping the server approved and listed. **Forget** requires a
  native OS confirmation dialog, disposes the live view (switching to Concord Voice if it
  was foreground), clears custody, revokes all approval records in
  `self-hosted-approvals.json`, removes the `connections.json` entry, clears
  `active-profile.json` if it pointed there, and best-effort deletes the profile directory.
- **Bounded reachability & honest 7-state status:** Main checks only already-approved
  services once per service through a serialized single-flight queue using credential-free
  `probeSelfHostedServer` / `guardedRequest`, with a 15s success cooldown and exponential
  backoff (`15s → 30s → 60s → 120s`, ±20% jitter) on failure. No unapproved endpoint is
  ever probed, and no per-community polling or port scanning occurs. Persistence badges
  (*Remembered on this device*, *Session only*, *Not signed in*) stay separate from the
  7-state status pill (*Not checked*, *Checking…*, *Reachable*, *Connected*, *Offline*,
  *Sign-in required*, *Incompatible*), and *Reachable* explicitly states that an
  unauthenticated check does not verify sign-in or voice/media health.

## Opt-In Encrypted Connection Vault Backup (CVNet)

When signed in to Concord Voice (CVNet) on a server that advertises
`features.connectionVaultSync: true`, **Settings › Connections** offers an
optional **Encrypted Cloud Backup (Concord Voice)** section
([Desktop#91](https://github.com/Concord-Voice/Desktop/issues/91), [ADR 0054](adr/0054-cvnet-connection-descriptor-vault.md)):

- **Off by default and CVNet-only:** Every device starts in an explicit
  per-`(service, account)` **awaiting choice** mode. No vault read, write, or
  delete occurs until you explicitly choose **Restore Existing Connections**
  while connected to CVNet. Standalone self-hosted servers never display this
  control and cannot enable vault sync; self-host-only local Remember Me remains
  unaffected.
- **Per-device Restore vs. Start Fresh ([Desktop#92](https://github.com/Concord-Voice/Desktop/issues/92)):**
  - **Awaiting choice:** Performs zero vault reads, writes, or deletes across
    boot, login, restart, ordinary settings sync, or account switching (only an
    explicit CVNet password change re-seals existing opaque ciphertext under the
    new key without changing mode or local connections).
  - **Start Fresh (This Device Only):** Persists a local-only decision in
    device storage (never in synced `user_preferences`). Maintains an
    independent local connection library and performs zero vault reads, writes,
    or deletes outside the server-required opaque re-seal during an explicit
    CVNet password change. An empty local library cannot overwrite, clear, or
    merge into an existing cloud backup.
  - **Restore Existing Connections:** Read-first and non-destructive. If the
    remote backup is absent, transitions cleanly to Restore & Sync with zero
    uploads. If the local self-hosted library is empty, stages remote
    descriptors with zero uploads. If both local and remote contain entries,
    opens a conflict review before writing or flipping mode (*Merge local &
    cloud*, *Keep cloud copy*, *Overwrite cloud*, or *Cancel* / *Stay on Start
    Fresh*).
  - **Account isolation:** Mode choices and vault state are keyed per CVNet
    service UUID and account ID; switching accounts never inherits the previous
    account's choice, key, or restored descriptors.
- **What is backed up:** Only non-secret self-hosted connection descriptors
  (server address/port, display name, custom label, and optional non-secret
  account reference). Passwords, rotating refresh tokens, cookies, live
  sessions, endpoint approvals, certificate exceptions, and machine identities
  stay strictly on this device.
- **Encryption and padding:** Descriptors are validated (max 64 entries, strict
  origin/schema checks), zero-padded to fixed buckets (`4 / 16 / 64 / 128 KiB`),
  and encrypted with `AES-256-GCM` in the ADR-0051 `b1:` envelope bound to your
  CVNet service UUID and user ID.
- **What CVNet can observe:** Account ownership, backup update timing, and
  padded bucket size. Storage encryption does **not** conceal OIDC sign-in
  participation between CVNet and a self-hosted server.
- **Restoring and conflicts:** Restored servers appear under **Restored from
  Cloud Backup**, are never contacted automatically, and require clicking
  **Connect & Approve…** to go through the normal endpoint approval flow. For
  CVNet SSO entries, signing in resolves your existing linked server account
  with a fresh device session (no new signup or invite required). Concurrent
  updates trigger a conflict prompt (*Merge local & cloud*, *Keep cloud copy*,
  or *Overwrite cloud*) instead of silent overwrites; empty local libraries
  cannot overwrite cloud backups.
- **Separate lifecycle operations:** Each action has its own scope (and
  destructive/session actions have their own confirmation):
  - **Forget connection (local):** Closes the connection, clears local keys and
    saved sign-in, and revokes device approval; does **not** delete the cloud
    backup or the server account.
  - **Clear sign-in (local):** Clears remembered sign-in and revokes this
    device's session for that server; keeps device approval, cloud backup, and
    the server account intact.
  - **Switch to Start Fresh:** Stops vault sync on this device without deleting
    the cloud backup or local connections.
  - **Remove cloud backup:** Deletes the encrypted vault from CVNet and switches
    this device to Start Fresh; local connections, device sessions, and server
    accounts remain intact.
  - **Revoke device session (Settings › Security) / Delete server account:**
    Managed separately on the owning account/server.
- **Password change and recovery:** Ordinary password changes and non-destructive
  forgot-password rewraps rotate `connection_vault` atomically alongside the
  other sync domains (or abort rather than orphaning the vault). On `awaiting_choice`
  and `start_fresh` devices, password change preserves existing opaque vault
  ciphertext under the new key without changing device mode, staging entries, or
  reading on resume. Destructive key resets and key-preserving
  `RecoveryResetPassword` forced security clears delete the server-side vault
  record in the same transaction.

## Voice and capture across connections

Only one connection can be in a voice call at a time, because the microphone can
only be in one call.

- **Joining while another connection is in a call.** The Join control's description
  says so before you click: "Your microphone is in a call on another connection.
  Joining here will ask before ending that call." Clicking Join opens a dialog with
  two choices. **Join** ends the call on the other connection and starts this one.
  **Stay** keeps the existing call; nothing changes and no error is shown.
- **The other connection sees you leave.** When a call moves, the connection that
  lost it leaves the channel the usual way, so other people in that call see you
  leave. When you next view that connection, a banner says "Your call ended because
  your microphone moved to another connection." It stays until you dismiss it or
  join again. Nothing rejoins on its own.
- **The dialog is drawn by the operating system,** not by Concord Voice, so it
  follows your OS appearance rather than the app's theme.
- **Microphone and camera tests** follow the same rule. A test cannot start while
  another connection is in a call, and a running test stops when you switch to
  another connection.

**Terminology.** Desktop uses **connection** consistently for each Concord Voice
or self-hosted service you connect to (settled by
[#88](https://github.com/Concord-Voice/Desktop/issues/88)).

## Unified Navigation Across Connections

Since IPC contract **v55** ([Desktop#89](https://github.com/Concord-Voice/Desktop/issues/89)),
the desktop shell maintains an owner-tagged, bounded presentation index in the main
process so the `ServerBar` and `ConversationList` display communities and DMs from
every live connection side by side without sharing sessions, cookies, tokens, or
cross-origin media fetches:

- **Composite keys and owner authority:** Every row is keyed by `(serviceId, localId)`
  so identical community or DM IDs and names on Concord Voice and multiple self-hosted
  servers never collide. Main stamps each entry with the authoritative `serviceId`,
  `kind`, and local label derived from its connection binding — never from renderer
  input.
- **Display-only isolation:** Foreign communities render initials only (no cross-origin
  image fetches), foreign DM rows are never marked locally selected, and foreign rows
  never open local mutating context menus. Clicking a foreign item calls
  `presentation:activateTarget` (foreground-only) to switch the active view and send
  a generation-fenced `presentation:navigate` event to that owning connection.
- **Notifications and offline state:** Notifications sent through
  `presentation:notify` prefix self-hosted titles with the owning service label and
  only focus the window or activate the owning connection on a real OS click. Since
  IPC contract **v57**, channel notifications carry an optional, validated
  `channelId` on `presentation:notify` and `presentation:navigate` (restricted to
  `kind: 'community'`) so clicking a channel notification opens that channel directly;
  when running inside a released v55/v56 shell that rejects `channelId`, the renderer
  retries once with the community-only target. Offline connections show per-item
  indicators and a shared `<output>` (implicit `role="status"`) pill in the
  `ServerBar`.
- **Sign-out cleanup (IPC v58):** Signing out removes that connection's communities,
  DMs, and active OS notifications from the presentation index and broadcasts the
  updated snapshot. Main clears entries on `credential-end`, `auth:logout`,
  `auth:clearTokens`, and `connection:clearSignIn`, and refuses
  `presentation:publish` when the connection holds no live credential in custody.
  Additive, zero-argument `presentation:clear` (`connection-bound`) covers sign-out
  paths that do not emit `credential-end` (such as a Remember Me refresh failure where
  disk tokens remain). In-place token refreshes and cancelled navigations keep entries.

## Service-Bound Community Invites & Friend Codes

Since IPC contract **v56** ([Self-Hosted#114](https://github.com/Concord-Voice/Self-Hosted/issues/114),
server PR [Self-Hosted#999](https://github.com/Concord-Voice/Self-Hosted/pull/999)),
Desktop parses and displays versioned, typed, service-bound code envelopes via
`desktop/src/shared/serviceCodes.ts` (parity with Go `internal/servicecodes`):

- **Service admission invite (`cvsi1.`):** Recognized by prefix only for local
  kind-mismatch refusal; not parsed or displayed by `serviceCodes.ts`.
- **Community invite:** `cvci1.<serviceUUID>.<8-char-or-vanity>`
- **Friend code:** `cvfc1.<serviceUUID>.<8-char>`
- **Legacy bare codes:** Accepted only on the explicitly selected owning service;
  Desktop never fans out a lookup across multiple services.

Behavior across modals and IPC:

- **Owning-service selector:** **Create Server**, **Join Server**, and **Add Friend**
  show an owning-service selector whenever at least one self-hosted connection is
  configured (hidden for CVNet-only users).
- **Local refusal and mismatch routing:** Pasting the wrong envelope kind (for example,
  a `cvfc1.` friend code in **Join Server** or a `cvci1.` invite in **Add Friend**) is
  refused locally with zero network calls and no cross-route probing. Approved issuers
  match locally via `ConnectionCatalogEntry.advertisedServiceId`; mismatched selections
  offer a one-click switch, and unapproved issuers offer **Open Connections** to
  onboard the server first.
- **Cross-service action handoff (IPC v56):** `presentation:routeAction`
  (`app-global-mutate`, foreground-only) activates the target live connection and sends
  `presentation:action` (`create-server`, `join-server`, or `add-friend` with optional
  code prefill; `code` is rejected for `create-server`) so the owning view opens the
  modal directly. When the target connection is not yet live, Desktop falls back to
  `connection:open` without opening the modal or carrying code prefill.
- **Secrets out of URLs:** Invite preview (`POST /api/v1/invites/preview`), friend code
  preview (`POST /api/v1/friends/codes/preview`), and friend code claim
  (`POST /api/v1/friends/codes/claim`) send the code in the JSON body first, falling
  back to legacy path routes only on HTTP `404` or `405` **and** only for legacy bare
  codes — structured and unknown `cv*.` envelopes never fall back to URL-path routes.

## Local Email, Age, and Recovery Policies

Self-hosted control planes advertise their admission and account policies in
`GET /api/v1/service/descriptor` (`registration`) and `GET /api/v1/server/capabilities`
(`auth`). Desktop reads these fields (`emailPolicy`, `agePolicy`,
`serviceInviteRequired`, `localRecoveryModes`) and adapts local authentication
forms without weakening CVNet (SaaS) defaults:

- **Email policy (`EMAIL_POLICY`):**
  - `required` (mandatory on CVNet/SaaS): Email is collected, validated, and
    verified before entering the app.
  - `optional` (self-hosted default): Email is optional on registration; users
    may sign in with either their email or username. Accounts without an email
    (`has_email: false`) bypass the email-verification screen.
  - `disabled` (self-hosted only): Registration hides the email input and never
    collects or transmits an email address; sign-in accepts only a username (any
    `@` input is rejected before submit). Direct no-email registration admits
    the session immediately after E2EE key initialization, keychain refresh
    token storage, and session-key persistence.
- **Age policy (`AGE_POLICY`):**
  - `enabled` (mandatory on CVNet/SaaS): Registration enforces the 16+ checkbox
    and regional jurisdiction checks; Settings offers DOB verification.
  - `disabled` (self-hosted default): Registration, including first-time
    Google or Apple signup, omits the 16+ checkbox, residency certification,
    age-policy fetch, regional sign-up block, and the age-verification step after
    signup. **Settings › Account** displays an informational notice instead of
    DOB inputs. Servers return
    `409 age_policy_disabled` on `/api/v1/age/claim` and `/api/v1/age/resync`.
- **Service invite code (`serviceInviteRequired`):** When advertised by a
  self-hosted server, registration displays a required **Service Invite Code**
  field and transmits `service_invite_code`. The Google and Apple buttons there
  need the code too, and send it in the body of
  `POST /api/v1/auth/sso/{provider}/initiate`. If the Google or Apple step
  fails or is cancelled, the app asks the server to release the invite. After
  that step, the server frees an unused invite by itself when the sign-up
  expires. A server refuses a code after five starts. The sign-in screen sends
  no code, so a new person who starts there is told to create an account.
- **Optional legal links:** On self-hosted servers, Terms of Service and Privacy
  Policy checkboxes are displayed and required only when the server advertises
  the corresponding URL. CVNet always displays and requires both. First-time
  Google or Apple signup always displays and requires both too.
- **Operator local recovery tokens (`localRecoveryModes`):** When `admin_token`
  is advertised in `localRecoveryModes` (on self-hosted servers with `disabled`
  or `optional` email), **Account Recovery** supports redeeming a single-use,
  credential-epoch-bound token issued by the server operator
  (`control-plane admin issue-user-recovery`) via
  `POST /api/v1/auth/recovery/verify-local`. When neither email nor `admin_token`
  is enabled, Account Recovery displays an unavailable notice. Enrolled MFA
  challenges, recovery-key unwrapping, and reset-account flows remain enforced
  identically.

Implemented across `Concord-Voice/Self-Hosted#935` and `Concord-Voice/Desktop`
for [Self-Hosted#116](https://github.com/Concord-Voice/Self-Hosted/issues/116).

## CVNet SSO on Self-Hosted Connections

When a self-hosted control plane advertises `"cvnet"` in `auth.oauthProviders` and the
Desktop shell supports IPC contract **v54** (`sso:cvnetSignIn`, `sso:cvnetCancel`),
Desktop offers **Sign in with Concord Voice** on the login screen and **Create account
with Concord Voice** on the registration screen. Google and Apple SSO buttons remain
suppressed on self-hosted connections.

- **Trusted-client consent (`CVNetSSOConsent`):** Starting CVNet SSO opens an explicit
  consent screen naming the independently operated server, clarifying that Concord Voice
  never shares your password or encryption keys, and collecting a **Service Invite Code**
  when creating an account on an invite-gated server.
- **Main-process OIDC PKCE (`desktop/src/main/oauth/cvnet/`):** `sso:cvnetSignIn`
  (`app-global-mutate`) is restricted to `selfhost` connections and rejects
  `serviceInviteCode` on `sign_in`; `sso:cvnetCancel` is `connection-bound`
  (owner-only). `sso:completeRegistration` and `sso:completeMFA` accept `cvnet`.
  OpenID Provider endpoints (`issuer`, `token_endpoint`, `jwks_uri`,
  `authorization_endpoint`) are pinned to Concord Voice's origin; the
  authorization-code exchange is cookie-less with no `client_secret`, and ID tokens are
  verified locally with `ES384`, required `exp`/`iat`, exact `iss`/`aud`/`azp`,
  constant-time `nonce`, `sub`, and `jti`. Any failure or cancellation after `/initiate`
  sends a best-effort `POST /api/v1/auth/sso/cvnet/cancel` to release server-side invite
  reservations. Account linking (`sso:completeLink`) is never permitted for `cvnet`.
- **Existing-account fallback:** When a `create` attempt matches an existing linked
  account on the self-hosted server, the server sets `existing_account_fallback: true`
  and Desktop surfaces a non-blocking status notice on both the MFA challenge and
  eager-unlock screens.
- **Passphrase setup exit ([Desktop#62](https://github.com/Concord-Voice/Desktop/issues/62)):**
  First-time SSO passphrase setup now provides a **Cancel** / **Back to sign in** action
  that releases the main-process credential reservation and returns to sign-in without
  reloading the app. For CVNet registrations, `ageAcknowledged: true` is forwarded when
  `AGE_POLICY=enabled`, empty email addresses are supported when `EMAIL_POLICY=disabled`,
  rejected invite codes (`service_invite_invalid`) route back to `CVNetSSOConsent`
  immediately, and expired tokens (`sso_token_invalid`) route back there when the user
  clicks **Sign in with Concord Voice again**.

## Connection-Aware Preferences, Ownership & One-Time Copy

Settings follow explicit field-level ownership across CVNet and self-hosted
connections ([Self-Hosted#113](https://github.com/Concord-Voice/Self-Hosted/issues/113),
[Settings Ownership Matrix](settings-ownership-matrix.md)):

- **Shared client/device settings (`This device`):** Application Appearance,
  Client Behavior, Audio processing & master volumes, Video, TTS, and
  device-local notification toggles/volumes/quiet hours are stored in
  `<userData>/client-global-preferences.json` with a monotonic trusted-client
  `revision` and broadcast live across open connections. Layout dock fields are
  also classified `client-global` in the registry (not yet hydrated/applied on
  broadcast in this phase). Arbitrary service timestamps or preference payloads
  cannot override newer client-global edits, update channels, capture protection,
  security authority, the connection list, or a device's vault Restore / Start
  Fresh choice.
- **Independent per-connection preferences (`This connection`):** Privacy,
  presence policy, link-preview policy, and account `color_scheme` decoration
  are stored independently per `(serviceId, accountKey)` under
  `<userData>/profiles/<dirKey>/prefs/<accountKey>/service-preferences.json`
  and initialized from validated defaults. Switching the **Connection** dropdown
  in Settings fences in-flight reads and reverts pending drafts before routing
  to the selected connection.
- **Composite-owner volume isolation:** Per-participant and per-screen-share
  audio volume overrides are namespaced by `(serviceId, userId)` so colliding
  user IDs across services never share state and are excluded from global
  client replication.
- **Explicit one-time read-only copy:** Click **Copy settings from…** to preview
  a named source profile read-only with explicit **Source → Destination**
  direction. Incompatible fields (such as `searchableByEmail` when a target
  disables email, or `nsfwAccessEnabled` when age policy is disabled) require
  an explicit *Use target default* or *Skip this field* choice before applying.
  Writes are atomic to the destination only, leave the source unchanged, never
  enable continuous cross-profile sync, and never copy credentials, E2EE keys,
  SSO/recovery identity, subscriptions, machine IDs, endpoint approvals, or TLS
  exceptions.
- **CVNet-only subscriptions:** **Settings › Account › Subscription** and
  billing fetches are hidden on self-hosted connections.

## TLS Modes

- **Let's Encrypt / public CA:** supported.
- **Imported private CA:** supported after the OS trust store trusts the CA.
- **Local self-signed:** supported only after the OS trusts the certificate. This
  slice does not implement in-app certificate consent or certificate pin
  persistence.

For server-side TLS setup, see the [self-host quickstart](https://github.com/Concord-Voice/Self-Hosted/blob/main/docs/runbooks/selfhost-quickstart.md) in the Self-Hosted repo.
