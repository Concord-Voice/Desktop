# Changelog

All notable changes to the Concord Voice desktop app are recorded in this file.
`desktop/package.json` holds the current desktop version. The server and the
mobile app have their own versions and changelogs in the
[Self-Hosted](https://github.com/Concord-Voice/Self-Hosted) and
[Mobile](https://github.com/Concord-Voice/Mobile) repositories.

Until 0.3.0, all components shared one version and one changelog. The sections
up to and including 0.3.0 keep that shared history, filtered to the entries
that changed desktop code. Their summaries describe the whole release as it
shipped.

The format is based on [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/),
and this project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
This file names the pending section `[Prerelease]`, not `[Unreleased]`, after
the release channel that ships it first.

To add an entry, write one line under the matching `###` category in
`[Prerelease]`: Added, Changed, Deprecated, Removed, Fixed, or Security. Start
the line with a bold area tag, such as `**Voice:**`. Mark a breaking change with
`**BREAKING**` after the tag. The category sets the recommended version bump:
Added, Deprecated and Removed suggest a minor, and the rest suggest a patch. A
**BREAKING** entry suggests a major (a minor before 1.0). Keep one summary of 1-3
sentences above the categories. What’s New shows the installed version’s summary
and expandable details for published releases since the last version seen.
If the installed version has no entry yet, the dialog says its notes are
unavailable and lists any earlier releases included in the update.
Do not add a paragraph for each change. Edit the summary only when your change
belongs in it, and write it if the section has none. Do not edit the
`**N Total Changes**` line. The promoter recounts it when it cuts a release.

## [Prerelease]

Adds in-app policy violation reporting for Concord Voice Network servers with initiation-time local E2EE message snapshotting and explicit disclosure consent. Also fixes stale communities, direct messages, and notifications remaining in the shared presentation index after signing out of a connection. Channel notification clicks now open the notified channel, and MFA Hardened Mode stays off when phone verification is disabled. Role and channel permission updates now apply live without refreshing or switching servers, and the member list dynamically shows only members who can view the focused channel with a toggle to view all server members.

### Added

- **Connections:** Added field-level Settings ownership registry and matrix (`docs/settings-ownership-matrix.md`), IPC v59 trusted device-global and per-`(serviceId, accountKey)` preferences stores, Settings **Connection** dropdown with owner-generation fencing, explicit one-time read-only **Copy settings from…** with incompatibility resolution, composite-owner volume namespacing, decoupled account `color_scheme` updates on self-hosted connections, and CVNet-only subscription hiding ([Self-Hosted#113](https://github.com/Concord-Voice/Self-Hosted/issues/113)).
- **Connections:** Added an explicit per-device/account connection-backup mode (`awaiting_choice`, `restore_sync`, `start_fresh`) gated through a single vault-access check, non-destructive conflict-aware restore transitions, empty-library overwrite guards, SSO existing-account restore hints, and distinct accessible confirmations for clearing sign-in, forgetting a connection, and removing cloud backups ([#92](https://github.com/Concord-Voice/Desktop/issues/92)).
- **Safety:** Added in-app policy violation reporting for Concord Voice Network servers (`features.contentReportingSupported`) with initiation-time local E2EE message snapshotting, explicit disclosure consent, optional screenshot attachments, RSA-PSS `report/v1` signing, and reporter abuse-status banners. Reporting controls stay hidden on standalone self-hosted servers.
- **Permissions:** Added live WebSocket propagation for RBAC, SBAC override, permission-sync, and ownership-transfer updates (`channel_permissions_updated`, `ownership_transferred`, `ownership_transfer_reversed`, plus `role_updated`/`role_deleted`/`role_assigned`/`role_unassigned`), and a dynamic channel-scoped member list with an accessible Channel/All toggle in both standard and compact layouts.
- **Connections:** Added an optional, CVNet-only end-to-end encrypted connection descriptor vault in **Settings › Connections** using ADR-0051 `b1:` AES-256-GCM envelopes with fixed-bucket padding (`4 / 16 / 64 / 128 KiB`), optimistic CAS conflict resolution, explicit restore approval, honest privacy copy, and atomic password-change rotation ([#91](https://github.com/Concord-Voice/Desktop/issues/91)).
- **Account:** Added Settings primary email update and hardened password update flows with risky-device secondary MFA, inline forgot-password fallback, `In Recovery` client lockdown with browser recovery portal handoff, and 72-hour `Post-Recovery` cooldown notices (`#606`).
- **Billing:** Subscription settings now display the specific plan name (such as Hypersonic (Mach 1)) and included server-boost slot controls for bundled code-sourced subscriptions.

### Fixed

- **UI:** Normalized radio buttons across the client to remove the gradient fill on unselected and selected options, rendering a hollow ring when unselected and a solid ring and dot when selected.
- **Self-hosting:** Cleared a connection's communities, direct messages, and active notifications from the shared presentation index on sign-out (including slow logout responses and Remember Me refresh failures), while preserving entries across token refreshes and cancelled navigations.
- **Notifications:** Clicking a channel desktop notification now opens the notified channel instead of only switching to its server.
- **MFA:** Hardened Mode now stays off and disabled while phone verification is disabled on the server, without locking email disable or recovery-only controls on a stale pairing flag.

## [1.0.1] - 2027-01-01

Restores Explore Airspace and server directory settings after reload by keeping `airspaceSupported` when syncing service descriptor capabilities. This patch release also includes the recent self-hosting updates for Concord Voice sign-in, cross-service navigation, and service-bound invite and friend codes.

### Added

- **Self-hosting:** Added service-bound community invites (`cvci1.`) and friend codes (`cvfc1.`) with owning-service selectors in **Create Server**, **Join Server**, and **Add Friend**, local wrong-kind refusal, links to add an unapproved server in Connections, cross-service modal handoff, and keeping codes out of request URLs.
- **Self-hosting:** Added unified cross-service navigation for communities and direct messages across Concord Voice and self-hosted connections, with owning-service badges, offline indicators, and click-to-switch notifications.
- **Self-hosting:** Added **Sign in with Concord Voice** and **Create account with Concord Voice** on self-hosted servers that enable Concord Voice sign-in, with a consent screen explaining what is shared. First-time SSO passphrase setup also now has a **Cancel** button so you can leave without reloading the app.

### Fixed

- **Airspace:** Preserved `capabilities.airspaceSupported` when syncing `/api/v1/service/descriptor` into renderer capabilities so Explore Airspace and server directory settings stay visible after reload.

## [1.0.0] - 2027-01-01

Concord Voice 1.0 is here: private text, voice, video and screen sharing for Windows, macOS and Linux, on our service or on a server you run yourself. Messages, files and calls are end-to-end encrypted, and your password stays on your device when you sign in. Update every device, because versions before 0.7.0 cannot sign in to an account that has moved to the new sign-in.

### Added

- **Safety:** The menu on your avatar has a new **Report Abuse** item. It opens the page that explains how to report illegal or harmful content.

### Changed

- **Security:** Sending an email or phone code to replace an authenticator app now asks for the account password first. This and the switch from a passkey to a security key send what Self-Hosted 1.0.0 needs, and still work with older servers.

### Fixed

- **Self-hosting:** Passkey setup and passkey sign-in now stay available on servers that support them.
- **Self-hosting:** An account without an email address no longer lands on "Verify your email" after the app restarts. The app now waits for the server's email rule before it decides.
- **Self-hosting:** After you create an account on a server that does not verify email addresses, the first restart no longer asks you to sign in again to unlock your messages.
- **Voice:** Calls on self-hosted servers now connect on networks that block UDP. The app reaches the server's own relay over TCP and TLS, on the two fixed relay ports only.
- **Sign up:** "Create Account" now reacts to the first click. The "Passwords match" line appears while you type, so it no longer moves the button as you press it.
- **Self-hosting:** Signing up with Google or Apple now works on servers that need an invite code. The app sends the code you enter, and tells you when it is missing, wrong or already used.
- **Connection:** The app now signs you out when your session has ended, instead of retrying the chat connection forever behind a connection error. If only the access token had expired, it renews it and reconnects.

### Security

- **Build tools:** Updated the file-matching library used to build Desktop to address four new vulnerabilities in glob. The app itself does not contain it.

## [0.7.0] - 2026-12-31

Your password no longer leaves your device when you sign in. Update every device, because older versions cannot sign in to your account after that. Screen shares that some viewers saw as black now show their picture, and settings pages and side panels are easier to use.

### Added

- **Onboarding:** After you first register on Concord Voice, you can create a server, join one with an invite, or choose **Not now** to go to your direct messages. Errors in the create and join forms are now announced by screen readers ([#61](https://github.com/Concord-Voice/Desktop/issues/61)).

### Changed

- **Security:** **Settings › Security › Multi-Factor Authentication** now shows three cards: **Passkeys & Security Keys**, **Authenticator App** and **Email / Phone**. You choose a passkey or a security key when you add one. On servers that support it, you can also reveal, rotate and rename your authenticator app, and if you have no passkey or security key, **Rotate** accepts a backup code in place of a lost app. Once multi-factor authentication is on, you must keep at least one passkey, security key or authenticator app.
- **Server Settings:** Regrouped the page. **Server Boost** now holds the Mach perks (Server Tag, Custom Invite Link, and animated icon and banner), and each locked perk is one line that names the plan it needs. Members and Roles are tabs under **User Management**. Invites and Safety have their own sections, and one save bar covers server edits in Overview, Server Boost and Safety.
- **Interface:** Dropdowns, checkboxes, radio buttons, sliders, time and number fields and progress bars now match your Concord theme instead of your operating system.
- **Settings:** Divider lines now separate unrelated settings, and related settings sit together with no line between them. Auto Gain Control and Microphone Level moved under **Audio Configuration › Input**, to match Output Volume. Auto-Accept Friend Requests from Codes moved to the friend request setting, and Congestion Priority moved to **Video Configuration › Transport**. The second Activity History heading is now **Timeline**. Privacy settings stay unavailable until your saved choices load, and screen readers now announce each setting switch by name.
- **Voice:** Someone who drops out of a call now shows one disconnect icon, on their avatar, everywhere they are listed. The extra icons, dashed outlines, tile border and caption are gone.
- **Dependencies:** Updated mediasoup-client to 3.29.0, lucide-react to 1.96.0, minisearch to 7.3.0 and zustand to 5.1.1.
- **Legal:** The Privacy Policy, version 1.3 dated December 30, 2026, says that security alerts are kept for about 180 days instead of 30.

### Fixed

- **Updates:** The app still keeps its 10 newest update log files, but now deletes each one after 45 days. Before, they had no age limit.
- **Screen share:** Sharing one of Concord Voice's own windows with sound now says that the app can't share its own sound, instead of a general capture error.
- **Servers:** A server icon no longer keeps its unread dot after you open the server and have read every channel, including channels you read on another device. A server whose only unread channels are muted no longer shows a dot. A voice channel you are not in now shows how many unread messages its text chat has ([#13](https://github.com/Concord-Voice/Desktop/issues/13)).
- **Account:** Improved how the app clears the previous account's data when you return to the sign-in screen.
- **Voice:** A screen share sent as VP9 now shows its picture. Before, viewers heard its sound but saw a black screen.
- **Voice:** Your own camera and screen share previews no longer go black when everyone else leaves the call. If you change the camera quality while you are alone, the next person to join now gets your video.
- **Settings:** If your synced settings could not load after sign-in, changing a setting no longer replaces your account's server folders, layout and theme with the ones on that device. A folder you made there before your account's folders loaded is not kept.
- **Account:** Confirming a new primary email keeps you signed in on servers that return new session tokens. On older servers, the app now goes to the sign-in screen and tells you that the email was changed.
- **Layout:** A damaged server folder list, from another device or saved on this one, no longer stops the main view from loading. The app keeps the folders it can read.
- **Chat:** Kept your saved message drafts when you type, send or clear a message right after unlocking with your passphrase. Before, that could erase the other saved drafts.
- **Chat:** Text you were typing when the app signed you out no longer carries over to the next account that signs in on the same computer.
- **Auth:** Unlocking your messages after a Google or Apple sign-in now rejects a wrong passphrase. Before, the app opened with keys that could not read anything. If that happened to you, the app asks you to sign in and unlock again at its next start.
- **Self-hosting:** Signing up on a server with its age policy turned off no longer stops at an age check that the server always refuses. Signing up there with Google or Apple also no longer asks for your age or where you live, or blocks you because of your region.
- **Account:** Changing your password in Settings works again. It stopped with an error before anything was sent to the server. An account with a second factor is now asked for it, and unsent message drafts stay readable afterwards.
- **Server Settings:** Save Changes no longer stays off after your first save.
- **Appearance:** Server icons, avatars and banners with transparent areas now sit on a light or dark neutral background when that keeps the artwork visible, so a dark logo no longer disappears on a dark theme. Upload previews are unchanged.
- **Layout:** Side panels now collapse to icons at a narrower width, and the icons grow and shrink with the panel so the space beside them stays small and even.
- **Profiles:** Server icons on Airspace cards and profile photos in the direct message profile now show in full instead of being cut off by the banner.
- **Profiles:** The close button on the direct message profile now always stays reachable.
- **Voice:** On Linux Wayland desktops, which don't let apps keep a window on top, the call pop-out's Keep on top button now says so instead of showing as on.
- **Voice:** A long text chat name under your voice channel no longer runs out of its box. It scrolls to the left inside the box and pauses while you point at it. With **Reduce Animations** on, it ends in “…” and hovering shows the full name.
- **Voice:** The slowly turning glow behind an empty voice channel no longer shows its straight edges in a very tall or very wide window.
- **Updates:** The prompt that asks before restarting for an update during a voice call now opens in the center of the window. It opened in the top left corner, over the window buttons on a Mac.

### Security

- **Auth:** Your password no longer leaves your device. The app derives two separate secrets from it: one signs you in, and the other unlocks your messages and is never sent. Your account is updated at your next sign-in with a password, or when you next unlock your messages if you sign in with Google or Apple. After that, app versions from before this one cannot sign in to it, so update Concord Voice on every device.
- **Auth:** The app remembers the identity of each server, and asks you to confirm before it signs in when a server answers with a different one, or when a known server answers at a new address.
- **Auth:** When a server needs a newer app, sign-in, sign-up, account recovery and the first Google or Apple sign-in now ask you to update before you continue.
- **Dependencies:** Updated `ws` to 8.23.4 to close two published advisories.

## [0.6.4] - 2026-12-30

This recommended security update brings Electron up to date with the latest Chromium security fixes. Server admins and moderators can find members, manage roles and open profiles from the Member List, and compatible servers also support previews before removing inactive members. The update prompt shows local release times, and What’s New limits the details to releases included in your update.

### Added

- **Self-hosting:** Honored server-advertised `emailPolicy` (`required`/`optional`/`disabled`), `agePolicy` (`enabled`/`disabled`), `serviceInviteRequired`, and `localRecoveryModes` across registration, login, session gating, account recovery (`POST /api/v1/auth/recovery/verify-local`), and Settings age controls, including direct no-email registration and username-only sign-in ([Self-Hosted#116](https://github.com/Concord-Voice/Self-Hosted/issues/116)).
- **Auth:** Upgraded client-side age-claim signing to canonical `age-claim/v2` (with automatic `v1` fallback for older servers), wired `POST /api/v1/age/resync` with `429 Retry-After` handling and Model A precedence truth, enriched `ageStatusStore` provenance metadata, and added the **Age Verification Status** card with manual resync in Account Settings (#598).
- **Auth:** Added client-side jurisdiction obligation estimation (`Intl` timezone + BCP-47 locale heuristics, zero raw-location persistence or network transmission), negative-certification UI for VPN/ambiguous/unknown jurisdictions, and fail-closed Level 0/1/2 registration and onboarding gates with a lazy-loaded Level 1 age-verification step (#585).
- **Connections:** Added a shared Connections manager for **Settings › Connections** and pre-login self-hosted setup with locally saved profiles (`profile-meta.json`, mode `0o600`), bounded once-per-service credential-free reachability checks with backoff and jitter, honest 7-state status pills separated from persistence badges, **Join Concord Voice** preserving self-hosted sessions, **Clear sign-in** vs native-confirmed **Forget** (revoking approvals), and IPC contract v50 (`SPA_MIN_CONTRACT` stays `19`) ([#88](https://github.com/Concord-Voice/Desktop/issues/88)).
- **Auth:** Added the SSO age-assurance provider abstraction, main-process band evaluator and raw-token discard pipeline, single-use `sso:consumePendingAgeAssurance` IPC handoff (contract v48; `SPA_MIN_CONTRACT` unchanged at 19), and post-E2EE-unlock submission with clean fallback to DOB attestation. (#50)
- **Self-hosting:** Added pre-auth `GET /api/v1/service/descriptor` discovery (falling back to `/api/v1/client/config` and `/api/v1/server/capabilities` only on HTTP `404`/`405`/`501`), optional port entry on the server connection screen, `self-hosted-approvals.json` v2 service-identity pinning with explicit replacement approval, per-service compatibility floor checks without auto-downloading updates, explicit `autoUpdater.allowDowngrade = false`, and IPC contract v49 (`SPA_MIN_CONTRACT` stays `19`) ([Self-Hosted#112](https://github.com/Concord-Voice/Self-Hosted/issues/112)).
- **Chat:** View reactions by emoji without changing your own reaction. On compatible servers, long channel, group, permission and conversation lists load in pages.
- **Member List:** Search by name, handle or User ID, filter by role or status, sort by date and open quick profiles. Column headings stay visible as you scroll, and User IDs stay hidden until you reveal them.
- **Member List:** Review up to 25 inactive members at a time before removing anyone. Choose a period and use either Last visibly online or Last Server Activity.

### Changed

- **Voice:** Switched the `RTCRtpScriptTransform` E2EE Worker (`e2eeWorker.ts`) to the shared pure-Rust `concord-media-wasm` v6 engine built from source (zero new npm/Cargo dependencies, unchanged worker protocol, legacy fallback preserved) with reciprocal TS/WASM golden-vector parity and a 1080p60/4K benchmark ([#149](https://github.com/Concord-Voice/Desktop/issues/149)).
- **Settings:** Moved the inline Third-Party Services section out of About & Updates › Client Info into the Third-Party Attribution and Disclosure document (`NOTICE.md`) with structured Markdown formatting and tables, and updated cross-references to match.

### Fixed

- **Server Boost:** On servers that allow it, you can now buy a Mach plan for your server while another member's included boost is active. Before, the plan choices were hidden.
- **Server Settings:** The Add Role menu now opens inside the dialog, and the roster and profile show live member status.
- **Updates:** Centered the update dialog, spaced out release-note headings, and formatted the release date and time for your locale.
- **What’s New:** Removed the repeated summary and limited the expandable details to releases included in your update. Use the View full changelog link for earlier releases.

### Security

- **Build tools:** Updated the archive and file-matching tools used to build Desktop to address new vulnerabilities in tar and minimatch.
- **Electron:** Updated Electron to 45.8.2, which includes the security fixes in Chromium 156.0.8078.159.
- **Step-up Verification:** Added `dm.expiration`, `dm.group_delete`, `messages.edit`, and `dm.message_edit` to the step-up purpose catalog (both `STEP_UP_PURPOSES` and `PASSWORD_STEP_UP_PURPOSES`, matching the control-plane mirror), extended `DangerousActionStepUpDialog` with optional own-rule password-token minting, and wired step-up confirmation flows for DM expiration transitions, permanent group DM deletion, and post-grace message edits.
- **Self-hosting:** Bound cold session restore to its validated, approved service origin across main, preload, and renderer before E2EE restore and hydration, failing closed on missing, invalid, unapproved, or mismatched origins, holding authenticated content effects until E2EE unlock completes, and fencing superseded restores against concurrent sign-in, logout, or server switches.
- **Main & IPC:** Switched session permissions to an explicit allowlist, restricted HID access to active FIDO2 WebAuthn ceremonies, enforced loopback-only cleartext HTTP and provisional probe address pinning, required OAuth `state` and request caps on SSO loopback listeners, gated billing external opens on recent user input and rate limits, capped SPA loader response bodies, strengthened deep-link and token-refresh sender checks, and added a packaged `app.asar` CSP loopback check.
- **Updater:** Sanitized and bounded update log lines and daily log files, throttled download-progress log writes, mapped updater UI and IPC errors to fixed first-party copy, added a pre-install `sha512` check on macOS, and restricted post-update backup and log cleanup to realpath-contained app-owned paths.
- **Renderer:** Coalesced and server-gated WebSocket role refetches, bounded log sanitization and voice ack errors, validated pending registration IDs and friend codes, enforced `apiPath` on dynamic DM, friend, pin, channel, invite, and registration routes, fenced async DM and friend store writers across account switches, cleared recent emoji history on logout reset, validated DM voice invite caller avatar URLs, and removed an unused legacy recovery component.
- **Bridge Tooling:** Canonicalized `context_files` via `realpath` before activation-gate checks, required line-anchored `ESCALATE:`/`SEVERITY:` markers on `stdout` of completed zero-exit in-process `red-team` runs for RC-3 admission (with single-use consumption and branch binding), refused disk-only ledger entries for RC-3, and gated audit `highSeverityFinding` derivation on `COMPLETED` and `exitCode === 0`.

## [0.6.3] - 2026-12-26

This release refreshes the authentication and onboarding flow, adds passkey sign-in and enrollment, introduces verified backup emails with Email MFA targeting, adds post-verification MFA setup enforcement, and requires explicit acceptance of the Terms of Service, Privacy Policy, and Mobile Verification Policy. It also restores KLIPY GIFs and server-pushed configuration, reduces cold-start API and E2EE key requests, improves voice join recovery, and hardens API client, auth, encryption, and updater security.

### Added

- **Auth:** Redesigned connection selector cards, atmospheric auth backdrop, iconographic SSO error screens, and post-verification MFA setup pane (`SignupMFASetup`) with a dismissable no-MFA reminder banner and Settings security badge.
- **MFA:** Added passkey sign-in (`passkey_token`) and WebAuthn passkey enrollment in Security Settings and post-signup MFA setup when supported by the server.
- **MFA:** Added verified backup email management, primary email change confirmation, and Email MFA delivery target selection in **Settings → Security**.
- **Compliance:** Added explicit Terms of Service and Privacy Policy acceptance checkboxes and links to registration and SSO passphrase setup, plus Mobile Verification Policy acceptance before enabling Phone MFA.

### Fixed

- **Auth:** Fixed an issue that displayed solid squares in place of the icons on the connection screen and single sign-on error screens.
- **Client Config:** Passed the update channel query parameter to `GET /api/v1/client/config` via structured `opts.query` in `clientConfigService` so `apiFetch` path validation no longer rejects config polls and leaves KLIPY GIFs and server-pushed config unavailable.
- **Startup:** Stopped duplicate cold-start API calls and unbounded media/E2EE key fan-out by suppressing remote preference echo writes, coalescing overlapping hydration/config/profile/conversation fetches, bounding DM preview decryption (and skipping it in compact mode), deferring legacy DM voice roster polling while WebSocket connects, and adding a bounded concurrency queue with `Retry-After` backoff for authenticated identity media.
- **Voice:** Added a bounded 500ms same-device re-enumeration retry for transient `OverconstrainedError` races on join, allowlisted constraint diagnostics, an explicit unavailable-device label in the device selector, and user-clicked **Switch to Default microphone** / **Choose microphone** actions on the join error notice without ever silently switching microphones.

### Security

- **Main & IPC:** Clamped proactive token refresh timer delays to 24 hours and enforced the remaining 10-second cooldown floor on every schedule; rejected HTTP `101` / upgrade / premature-close responses in `guardedRequest` and wrapped server-probe network calls in a hard timeout; bound `voice_move` to the signed-in user and an active live call; gated full `friend_removed` category pruning on `friendsHydrated` (removing only the named friend pre-hydration); bound voice-participant drag drops to the in-window drag state and re-checked `MOVE_MEMBERS`; added RP-binding and extension stripping for WebAuthn creation options (`parseCreationOptions` / `sanitizeCreationOptions`); and restricted relative media URLs strictly to safe `/api/v1/media/` paths without queries, fragments, or traversal sequences.
- **Renderer:** Bounded markdown nesting depth with per-message error-boundary fallback, capped incoming WebSocket message content lengths, enforced TTS queue and per-sender rate limits, capped invite URL candidate lengths, buffered legacy attachment envelopes incrementally with a shared automatic-preload reservation budget, gated SPA self-heal triggers to script/stylesheet assets (and rejected SPA chunk paths in `mediaUrl`), isolated invalid member keys during channel key creation, and capped pending search-backfill retries per row.
- **Privacy:** Cleared account-scoped renderer caches on logout and reset (`clearAttachmentBlobCache()`, `useInviteStore.getState().clearInvites()`, `klipyClient.resetSession()`, and `concord:klipy-customer-id`), dropped cached server invites on fetch failure, fenced `updateProfile` and invite actions (`fetchInvites`, `createInvite`, `revokeInvite`) against auth-generation and runtime-server switches, and encrypted message drafts at rest using the session preferences key (memory-only while E2EE is locked).
- **API Client:** Rejected dot segments, encoded traversal sequences (`%2e`, `%2f`, `%5c`), raw `?`, and `#` in `apiFetch` paths, added the `apiPath` segment-encoding helper and structured `opts.query` parameter across renderer callers, validated persisted navigation IDs as UUIDs on rehydrate (`serverStore`, `channelStore`, `dmStore`), and filtered unsafe peer participant IDs at voice-store entry.
- **Auth:** Routed main-process token refresh, logout, attestation, and SSO/MFA requests through `authFetch` with `redirect: 'error'`, wall-clock timeouts, and post-response origin verification, set `maxRedirects: 0` on guarded explicit-token logout, and added an ESLint rule banning bare `net.fetch` in auth modules.
- **Auth:** Bound access tokens and WebSocket ticket/renewal requests to their issuing HTTP(S) origin (refusing mismatched-origin dispatch across `apiFetch`, `apiFetchRaw`, retry headers, and `websocketService`), bound pending registration records to their issuing `apiBase` (discarding mismatched/originless records on rehydrate and refusing cross-origin confirm/resend/cancel/change-email requests), and required a main-issued registration nonce (`auth:stageRegistrationE2EEKeys`, IPC contract v47) to adopt staged registration E2EE keys during account confirmation.
- **Encryption:** Capped sender-chosen versioned channel key fetch fan-out with a per-channel epoch ceiling, per-channel and global sliding-window fetch budgets, bounded negative-cache storage, per-channel 429 lockouts (split between key GET and rewrap POST so one throttled channel no longer locks out others), bounded pending-key retries in history loading, and per-surface caps across history pages, pinned messages, attachment preloads, DM previews, and reply previews.
- **Voice E2EE:** Bound voice consumer decrypt transforms and participant stream routing to one validated producer identity (closing mismatched consumers fail-closed), aligned legacy decrypt frame-key request budgets with the Worker's per-sender and global caps, and replaced channel-wide key invalidation in peer-triggered decrypt recovery with sender-only re-derivation under exponential backoff.
- **Messaging:** Ignore duplicate `message` and `dm_message` WebSocket events for already-stored message IDs, and reject `message_update` / `dm_message_update` mutations targeting missing or system rows.
- **Auth:** Bound hosted Apple and Google OAuth client IDs, the hosted Apple callback URL, and the embedded Google client secret to the hosted API origin, with strict single-audience and authorized-party ID token verification.
- **Updater:** Authenticated Linux updates with signed manifest envelopes binding filename, version, package type, architecture, and digest; pinned Windows Authenticode verification to the Microsoft Identity Verification Root 2020 SPKI, full leaf Subject DN, Code Signing EKU, and PE version metadata; enforced a persisted monotonic version floor; and serialized update sentinel checks with early single-instance locking.
- **Updater:** Hardened Windows Authenticode verification to use a constant PowerShell script with an environment-variable `-LiteralPath`, added pre-download installer filename allow-listing, and pinned update download hosts per channel.

## [0.6.2] - 2026-12-25

Concord Voice now checks for, downloads, and silently installs updates on the startup splash screen before sign-in, with a channel-locked toggle in Settings, a discreet Titlebar update button, and voice-call restart recovery. A very long code block in a message or Markdown file no longer freezes the app, and you can now copy a sent image to the clipboard. The call pop-out was rebuilt and now shows camera video, participant cards and shared screens, and a group DM can hold up to 25 people when the server allows it.

### Added

- **Updates:** Added pre-login startup splash-screen auto-update, a channel-locked **Automatic Updates on Startup** toggle in Settings → About & Updates (mandatory on **Pre-Release** and **Pilot**), a discreet expanding Titlebar update button opening a release-notes **Update** modal, and voice-call restart confirmation with hybrid post-update reconnect recovery (muted by default).
- **Direct messages:** The conversation history now shows a call while it happens. One line says when the call started and when it was answered, and then becomes the final result without a reload. The server must send the new call events; with an older server, the line appears after the call as before.
- **Direct messages:** Group DM names and icons now update immediately when the server broadcasts `dm_conversation_updated`, invalidating or evicting the cached icon entry right away instead of waiting for the background refresh interval.
- **Updates:** Added an Update Channel selector (**Stable**, **Pre-Release**, **Pilot**) in Settings → About & Updates, defaulting all installs to **Stable** with the built-in interface. **Pre-Release** opts into nightly interface updates, and **Pilot** lets eligible Supersonic accounts preview upcoming desktop builds.
- **Chat:** Copy a sent image: right-click it and choose Copy image, or use the copy button in the full-screen viewer. The copy has the picture only, without the file's metadata. A moving image copies as its first frame.
- **DMs:** A group DM can now hold up to 25 people, when the server allows it. A server that does not state a limit still allows 10 ([Self-Hosted#118](https://github.com/Concord-Voice/Self-Hosted/issues/118)).
- **Appearance:** An optional background atmosphere: a faint grain and a slow glow in your accent color. It is off by default. Turn it on in Settings > Appearance > Theme.

### Changed

- **Updates:** Windows updates now install silently with `quitAndInstall(true, true)` so the native NSIS progress dialog no longer appears during splash-screen auto-updates.
- **Updates:** Replaced the full-width update banner with a discreet Titlebar update button and modal dialog.
- **Phone verification:** The opt-in now asks for consent to each delivery method in its own words, and says what to do when a code cannot be sent, such as using another number or replying START after an opt-out.

### Removed

- **Updates:** Retired the legacy `Allow Pre-release Updates` toggle and migrated existing preferences to **Stable**.
- **Voice:** The separate pop-out that held only the voice controls. The call pop-out now has the controls for mute, deafen, camera, stop sharing and leave.

### Fixed

- **Updates:** The What's New dialog now always shows a structured summary header, supports prerelease/pilot version tags, and provides a collapsible **View Full Changelog** dropdown with unpublished `[Prerelease]`/`[Unreleased]` sections stripped.
- **Media:** Server icons, user avatars, and group DM icons now cache in memory with stale-while-revalidate and initial-letter fallbacks so switching servers or navigating between servers and DMs no longer flashes broken images or refetches every icon.
- **Chat:** Right-clicking an image now opens the image menu, so Save image can be reached. Before, the message menu opened on top of it, and also over the full-screen viewer.
- **Encryption:** When several people in one conversation wait for a key, the app now sends all of their keys in one request. Before, it sent one request per person, so a large group could reach the server's limit. An app that was offline while a DM's key changed also no longer hands out the old key.
- **Voice:** The call pop-out was rebuilt. Camera video, participant cards and shared screens now show in it, and video keeps playing while the main window is hidden. Audio stays in the main window and does not change when you open or close the pop-out.
- **Voice:** A leave that fails partway now still ends the call on your computer, so the camera, microphone and screen capture stop. A shared screen that could not be loaded no longer stays on "Loading" and can be tuned in again.
- **Voice:** Leaving a call while it reconnects no longer puts you back in that call. Before, a failed reconnect during the leave could make you rejoin.
- **Voice:** When a moderator moves you while you are joining a channel, that join now continues, and Leave now cancels a move in progress. Before, the move broke the join, and you could end up in the new channel after you pressed Leave.

### Security

- **Encryption:** Before the app shares a channel or DM key with someone who is waiting for it, it checks that they are a member of that server or DM.
- **Chat:** A very long code block in a message or Markdown file no longer freezes the app. Up to 10,240 characters of code per message or file get syntax colors, and blocks past that are shown in full without them. The code highlighter is updated to highlight.js 11.13.0.

## [0.6.1] - 2026-12-23

When a self-hosted server sets its own file size limit, Concord now tells you and follows it. Reverting Settings changes no longer switches your color scheme to Custom, and screen share settings now show the frame rate your plan allows instead of offering Native. The mute and deafen keyboard shortcuts now stop the audio, not only change the buttons, and security keys, Windows Hello and Touch ID work again for two-factor sign-in.

### Added

- **Updates:** Added private Pilot update channel transport with single-use `X-Pilot-Update-Ticket` minting, cross-origin redirect header stripping, two-hop Linux signature verification, and `pilot-release.yml` tag-build isolation.
- **Self-hosted:** A notice, from the sign-in screen on, names the file size limit when a server's operator changed it from the default. Settings > Subscription keeps showing it after you dismiss the notice, and a refused file names the operator's limit instead of your plan.

### Changed

- **Recovery:** Setting up or changing a Recovery Circle is now paused, as Recovery Circle recovery already was. A saved one is kept and still shown in Settings.
- **Attachments:** You can send and open files up to 4 GiB when a self-hosted server allows it. Plan limits have not changed. Sizes from 1 GiB up are now shown in GB.

### Fixed

- **Sign-in:** Security keys, Windows Hello and Touch ID now work for two-factor sign-in, setup and confirmations, on Concord Voice and on self-hosted servers that use https and are set up for security keys at the address you connect to. Before, the desktop app could refuse them with an error about HTTPS origins.
- **Settings:** Reverting changes, or leaving Settings without applying them, no longer switches to the Custom color scheme when you have a saved custom palette. It also no longer undoes a theme, color scheme or font size that you changed on another device.
- **Settings:** Theme, color and font size previews are no longer sent to your other devices before you select Apply.
- **Settings:** A saved custom palette now syncs to your other devices while a preset color scheme is selected.
- **Screen share:** On the Free plan, Native frame rate can no longer be selected on a display that is faster than the plan allows. Settings and the share window now show the rate you get: 30 FPS at 1080p or 60 FPS at 720p.
- **Screen share:** Your plan's limit now applies from the start of a call, before your plan details finish loading, and a damaged saved resolution or frame rate is treated as Native when you share.
- **Settings:** If your settings can't sync because the server is unreachable, Concord now tries again for a few minutes, keeps your change when the connection returns, and first takes over what your other devices saved. A setting you change right after a password change is no longer undone.
- **Voice:** The Toggle Mute and Toggle Deafen keyboard shortcuts now do the same as the buttons. Before, they changed what the app showed, but your microphone kept sending and incoming audio kept playing. They also no longer show you as unmuted or undeafened while a moderator has muted or deafened you, and holding the keys down toggles only once.
- **Voice:** A mute you press while a call is still connecting or reconnecting now holds when your microphone starts. Before, the mute button ignored it.
- **Voice:** Mute and deafen now stay on when you switch straight from one call to another, or when a moderator moves you to another channel. Before, you arrived with your microphone on.
- **Voice:** The Toggle Mute and Toggle Deafen keyboard shortcuts now also work on the Direct Messages and Airspace pages.
- **Voice:** Leaving while a call is still connecting, or while you switch calls, now cancels the join. Before, you could end up in the new call with your microphone on.
- **GIFs:** A KLIPY GIF in the pinned messages panel now scales down to fit the panel, in servers and in DMs. It kept its full chat size and ran past the panel's edge ([#14](https://github.com/Concord-Voice/Desktop/issues/14)).
- **GIFs:** The "paused" notice on a narrow GIF no longer prints its wrapped lines on top of each other, and a GIF too narrow for the notice shows only the pause icon.
- **GIFs:** A GIF whose size data is not a usable number now shows at the placeholder size. Bad size data from the GIF service could make one GIF many screens tall.

### Security

- **Updates:** The app no longer accepts interface updates signed with the first signing key, which has been replaced. Updates have been signed with the new key since before this release.

## [0.6.0] - 2026-12-22

Supersonic personal file uploads now support up to 1 GiB, boosted servers automatically lift member upload caps on chunked uploads, and Server Boost highlights reflect active perks.

### Added

- **Billing & Server Boost:** Added a clickable Server Boost Bar above the channel list, a Server Boost modal with opt-in booster attribution and inline Afterburner pool pledging, and redesigned Mach 1–3 tier cards in Server Settings.
- **MFA:** After setting up an authenticator app or security key, you can manage email and phone verification separately in Security settings on supported servers. Hardened Mode pairs them into one email-first choice alongside your other sign-in methods. Sign-in remembers your last successful choice.
- **Updater:** Staged rollout cohort gating, remote rollout-policy halt control, post-update 60-second startup stability guard, and local remote-SPA crash-loop fallback (#45).

### Changed

- **Channels:** Documented the Model A SPA channel deployment policy (#94): Stable uses the baked-in signed renderer, while nightly Pre-Release builds target `https://spa.concordvoice.chat/index.html` with v2-only signed manifests (client-side channel selection remains held on Stable until #95).
- **Billing & Settings:** Redesigned the Subscription plan picker with Individual and Group tabs, dual-interval pricing previews, inline boost and Squadron size selectors, a two-band feature comparison, and unified Supersonic indicators with vector icons across settings.
- **Billing:** Raised Supersonic per-file upload limit to 1 GiB, composed server boost upload caps into the composer upload check, and aligned Server Boost highlights with active perks including animated server icons.
- **Dependencies:** Updated Electron to 45.7.0, mediasoup-client to 3.27.1, react-router to 8.5.4 and lucide-react to 1.92.0, and refreshed the other locked packages within their existing ranges.

### Fixed

- **Direct Messages:** On compatible servers, "Rotate Encryption Key" in a DM now works when a member has no encryption key yet. That member gets the new key after they set up encryption.
- **Voice:** Kept the audio/video sync check working in two-person calls on media servers running mediasoup 3.34, which report their bandwidth probe stream like a second participant.
- **Airspace:** A search page that returns no servers but still has more results now keeps the **Load more** button instead of showing "No listed servers match your filters". A failed search no longer leaves a **Load more** that would continue the previous search.
- **Airspace:** The Airspace button, the **Explore Airspace** choice and the Airspace tab in Server Settings now appear only on servers that report `airspaceSupported`. Servers without the directory no longer offer a page that cannot load.

## [0.5.1] - 2026-12-21

Mach 2 and Mach 3 server boost options now display Founders-50 pricing while founders pricing is active.

### Fixed

- **Billing:** Server Settings → Server Boost now displays Founders-50 pricing for Mach 2 and Mach 3 tiers whenever active, matching Mach 1.

## [0.5.0] - 2026-12-21

This release introduces the Airspace public server directory, custom vanity invite links, and expanded personal, group, and crowdfunded server-boost billing including Hypersonic, Wing + Mach, Squadron multi-seat plans, and Afterburner boost pools. It also improves group DM reliability after member departures and streamlines background account erasure handling.

### Added

- **Airspace:** Un-curated public server directory at Airspace with standardized topic tags, search keywords, primary language and sort filters, Server Settings directory management, permanent directory invites, and fail-closed 18+ NSFW channel and directory gating.
- **Invites:** Custom vanity server invite links (3–32 character slugs) across deep links, join modal, invite modal quick-copy, and server settings.
- **Billing:** Added Hypersonic and Wing + Mach bundled plans with Mach 1–3 tier selection, generalized in-app plan switching, and included server-boost slot assignment, move cooldown, and removal in Subscription settings.
- **Afterburner:** Added crowd-funded Mach 2 and Mach 3 server boost pools with owner toggle, `INITIATE_AFTERBURNER_BOOST` role permission, Server Boost context menu access, card-setup pledge checkout with fee pass-through preview, pledge withdrawal, cycle-end dissolution, and live `afterburner_pool_updated` updates.
- **Squadron:** Added Squadron-4, Squadron-8, and Squadron-12 group plans with multi-seat member roster management, period-end leaving state, conversion grace status and Supersonic conversion action, and live `subscription_grace_started` updates.

### Fixed

- **Chat:** On compatible servers, a group DM keeps working after a member leaves, even when another member has never set up encryption.
- **Privacy:** When the server accepts your account erasure and finishes it in the background, you are signed out and told the erasure is in progress, instead of seeing an error.

## [0.4.5] - 2026-12-18

On macOS, a security key such as a YubiKey works again for sign-in and for confirming sensitive actions.

### Fixed

- **Security:** On macOS, a security key such as a YubiKey works again for sign-in and for confirming sensitive actions. In 0.4.4 the request failed before the key could light up when Touch ID had no matching credential.

## [0.4.4] - 2026-12-17

Voice participation now updates in real time across channel lists, DM call views, pre-join voice views, and in-call tiles, with soft-disconnect overlays and a 10-second rejoin prompt on unclean drops. The role editor now shows Manage Permissions only on servers that support it.

### Added

- **Servers:** Added Server Boost settings for Mach 1–3 server tiers, including plan comparison, Stripe Checkout and Customer Portal integration, live tier updates, and an owner-controlled delegation toggle for the Manage Subscription permission.
- **Security:** On compatible servers, you can add, replace or remove a phone in Security settings and use it for sign-in, single sign-on and account recovery. Choose WhatsApp or text when offered. The first message may arrive by SMS (Desktop [#390](https://github.com/Concord-Voice/Desktop/issues/390)).
- **Servers:** Added Mach 2+ Server Tags and opt-in user-worn tag badges across server headers, tooltips, invite previews, member lists, friends lists, profiles, channel messages, and DMs, with Server Settings tag editing and User Settings badge selection.
- **Chat:** Rich media link previews now render zero-iframe cards for YouTube, Spotify, Apple Music, TikTok, and Instagram (with native `blob:` audio previews when available), inline direct HTTPS image/audio/video previews, and an E2EE-synced **Strip tracking parameters** option (on by default) that removes sharer-identifying query parameters before fetching (Desktop [#15](https://github.com/Concord-Voice/Desktop/issues/15)).
- **Chat:** Embedded Links settings now support four modes (**Deny All**, **Allow Exceptions**, **Deny Exceptions**, and **Allow All**) with encrypted per-account domain lists, direct-device guarded HTTPS link previews, and per-link **Preview link** and **Trust all links from [domain]** actions (Desktop [#15](https://github.com/Concord-Voice/Desktop/issues/15)).

- **Voice:** Linux x64 desktop clients running PipeWire 1.0+ can now share per-application audio alongside screen or window shares via an explicit Audio App chooser in the screen-share picker (Desktop [#202](https://github.com/Concord-Voice/Desktop/issues/202)).
- **Voice:** Voice channel lists, 1:1 and Group DM call lists and headers, pre-join voice views, and in-call participant tiles now update voice participation in real time without waiting for a channel or server to load. Unclean drops show a soft-disconnect overlay over both the participant's avatar and name during the server's 60-second reconnect grace window, and returning clients see a non-interfering 10-second prompt to rejoin or leave ([#383](https://github.com/Concord-Voice/Desktop/pull/383)).

### Fixed

- **Link previews:** On servers that support policy sync, changing other settings in an older app no longer erases your link preview rules. If Desktop cannot verify your choice, automatic previews stay off.
- **Voice:** Screen-share quality options and capture limits in Settings, the screen-share picker, and active voice sessions now compose the active server's Mach video floor (`1080p/60` on Mach 1, `1440p/60` on Mach 2, `4K/60` on Mach 3 and self-hosted) with personal stream limits while keeping camera limits personal-only (Desktop [#54](https://github.com/Concord-Voice/Desktop/issues/54)).
- **Security:** Signed macOS builds can use Touch ID for platform authenticator enrollment. Desktop checks availability before asking for your password and offers another method when the built-in authenticator is unavailable.
- **Voice:** Participant details refresh from the channel roster when a legacy joined event omits its connection state.
- **Voice:** Group DM mute and deafen events now apply moderation flags without resetting soft-disconnected participants to connected or clearing their disconnect timestamps.
- **Servers:** The role editor shows Manage Permissions only when the server supports channel-scoped management. On other servers the switch is hidden, and saving a role keeps the permission as it was.

### Security

- **Security:** Phone verification settings now use your account's server-issued eligibility decision before offering setup or replacement. An existing phone can still be removed when permitted, and retrying phone status does not send a code (Desktop [#416](https://github.com/Concord-Voice/Desktop/issues/416)).
- **Build tools:** Updated Undici in the Electron download, native build and test tools to address HTTP client vulnerabilities.
- **Build tools:** Updated the tools that extract archives and match file paths when building Desktop to address vulnerabilities in tar and minimatch.
- **Build tools:** Updated Hono in the developer bridge tool and parse5 in the test tools to address vulnerabilities.
- **Encryption:** When Desktop shares a channel or DM key, it now always sends each recipient's public-key version, so the server can refuse a key wrapped to an outdated public key. A recipient whose version is unknown gets the key later through a key request.
- **Updates:** Updated the version-comparison library the updater uses, and its copies in the build tools, to address a vulnerability in semver.

## [0.4.3] - 2026-12-07

Windows 11 screen sharing now captures per-process application audio directly, isolating the shared window's audio from other apps. On servers that support it, a role can manage one channel's permissions, and voice moderators can be allowed to mute, deafen and move members ranked above them. The Privacy Policy, version 1.1, explains how to erase your account in the app, and GIF previews load from approved custom Self-Hosted servers.

### Added

- **Screen Share:** Windows 11 (`>= 10.0.20348`) now captures per-process application audio via WASAPI ProcessLoopback, isolating audio to the shared app's process tree while excluding Concord's own audio to prevent echo loops ([#375](https://github.com/Concord-Voice/Desktop/pull/375)).
- **Servers:** Roles have a new Manage Permissions permission. On servers that support it, a member can then change one channel's permission overrides without managing the whole server ([#327](https://github.com/Concord-Voice/Desktop/pull/327)).
- **Voice:** On servers that support it, roles and voice channel overrides can grant Mute, Deafen and Move "any rank", which also reaches members ranked above the holder, including the Owner. Only the Owner or an Administrator can turn it on or off, and it takes effect only while its Mute, Deafen or Move permission is on. The voice menus then show only the actions that can work on each member, and say so when a member is ranked above you ([#330](https://github.com/Concord-Voice/Desktop/pull/330)).

### Changed

- **Servers:** The channel and category permission editor shows only the permissions that apply there, lists who has overrides beside one editing pane, and says in plain language why a change was refused. Allow, Inherit and Deny now work with the arrow keys ([#327](https://github.com/Concord-Voice/Desktop/pull/327)).
- **Servers:** On servers that support it, the channel and category permission editor shows what each permission would be without the override. A channel move the server refuses now puts the channel back instead of leaving it in the new place, and a role that cannot be added or removed now says why ([#330](https://github.com/Concord-Voice/Desktop/pull/330)).
- **Legal:** The Privacy Policy, version 1.1 dated December 2, 2026, explains in-app erasure under Settings → Account → Danger Zone → Erase account. The privacy rights request form remains available whenever in-app erasure is unavailable.

### Fixed

- **Self-hosting:** Packaged Desktop loads GIF previews from approved custom servers that have KLIPY configured.

## [0.4.2] - 2026-12-03

Packaged Desktop can now sign in to approved custom Self-Hosted servers and join calls through their approved media endpoints. Settings › About & Updates now shows the Contributor License Agreement and the Add-on and Integration Permission, and the Third-Party Software Disclosure, renamed Third-Party Attribution and Disclosure, gains a Third-Party Services section. Voice override editing now shows and saves only permissions valid for that channel type.

### Added

- **Settings:** About & Updates › Developer lists the Contributor License Agreement and the Add-on and Integration Permission, readable in the app.
- **Legal:** The Third-Party Software Disclosure is renamed Third-Party Attribution and Disclosure and has a Third-Party Services section covering KLIPY attribution, copyright in GIFs, trademarks and non-endorsement.

### Fixed

- **Self-hosting:** Packaged Desktop can sign in to an approved custom server and join calls through its approved media endpoint. ([#351](https://github.com/Concord-Voice/Desktop/pull/351))
- **Permissions:** Voice-channel overrides no longer offer text-channel visibility and remove its stale bit when saved.
- **Security:** Updated the bundled WebSocket library (ws 8.23) to close a memory-exhaustion advisory, and updated build tooling dependencies (cross-spawn, glob, minimatch, tar) for their security advisories.

## [0.4.1] - 2026-11-30

Video in voice calls now recovers on its own when a call starts before the receiver is ready, instead of staying stalled.

### Added

- **Encryption:** Added a dormant reader for ADR-0051 non-media ciphertext contexts, checked against the shared vectors. Nothing uses it yet.

### Changed

- **Self-hosting:** Encrypted calls require server support for media encryption v6. Account erasure while email verification is pending requires the server's owned-server preview endpoint.
- **Legal:** The Terms of Service, Privacy Policy and Third-Party Software Disclosure under About & Updates are now the dated versions effective November 30, 2026, and the app is licensed under the Concord Voice Source License 1.1. Installers now carry the Electron license and Chromium credits in every format.
- **Settings:** Erase account (Danger Zone) moved from Privacy to Account. An emailed erasure confirmation link now opens Settings ▸ Account.
- **Settings:** Codec & Hardware lists every graphics adapter with its vendor name and model, marks the one Concord is using, and shows "No hardware detected" when there is none. Vendor badges are plain text; the app shows no vendor logos.
- **Settings:** Codec names now read "H.264 High 5.2", "H.265 (HEVC)", "VP9 Profile 2" and "AV1 10-bit". "What are codec profiles?" gives each format's standard and the software codec Concord uses, and About & Updates credits the trademarks.

### Fixed

- **Chat:** When the server identifies the message in a storage-capacity refusal, the message stays in the conversation and shows why it failed. Older server replies can still leave it marked sent.
- **Settings:** The graphics adapter no longer reads "ANGLE" or "Device 0x…" in Codec & Hardware.
- **Voice:** Video layer requests now retry after the receive transport connects or its consumer becomes available, so a call does not remain stalled during setup ([#302](https://github.com/Concord-Voice/Desktop/pull/302)).

## [0.4.0] - 2026-11-23

Concord Voice now runs each server connection in its own isolated browser session, binds remembered sessions to their server, and asks for fresh, purpose-bound proof before sensitive account changes; existing remembered sessions require signing in again. Mute and deafen hold through reconnects, attachments up to 1 GiB open, each release artifact ships with an attested CycloneDX SBOM, and Apple and Google sign-in support the server’s client-binding check. Encrypted calls authenticate codec framing and require media encryption v6, undersized RSA account public keys are refused, and pending channel keys reach members across pages.

**58 Total Changes** | 5 Added | 11 Changed | 16 Fixed | 26 Security

### Added

- **Encryption:** Added a dormant codec and primitives for account-key authority messages, checked against the shared test vectors. Nothing uses them yet.
- **Encryption:** Added a dormant verifier for published account-key chains, trust and statuses. It returns the same verdict as the reference for every published-chain test vector. Nothing uses it yet.
- **Encryption:** Added a dormant verifier for the account's private device list, the device rules and device key wraps. It returns the same result as the reference for every device test vector. Nothing uses it yet.
- **Encryption:** Added dormant code that encrypts the account keys held on this device to another of the account's devices, but only to a device the verified device list shows as active. It also chooses the only key a new secret may be encrypted to after the account's status is verified. Nothing uses it yet.
- **Voice:** Only one server connection can use the microphone, camera or screen share at a time. Starting capture in another connection asks you to confirm the move, and the connection that gave it up shows a banner.

### Changed

- **Servers:** The app's copy of the server boost limits now matches the server: 100 custom emoji on unboosted servers, 256 MiB and 512 MiB uploads on Mach 1 and Mach 2, and animated server icons from Mach 1.
- **Chat:** Attachments up to 1 GiB now open. The app decrypts a file as it downloads, a piece at a time, instead of holding the whole download in memory first.
- **Servers:** Each server connection now runs in its own isolated browser session, with its own storage, cookies and sign-in. A window that cannot confirm which server connection it belongs to shows a "connection unavailable" screen instead of falling back to the default server.
- **Dependencies:** Updated Electron to 45.2.3, mediasoup-client to 3.26.0, react-router to 8.5.1, jose to 6.2.17, lucide-react to 1.72.0 and hash-wasm to 4.13.0. Development and CI updates include Playwright 1.65.0, vitest 5.1.0, Vite 8.3.7, jsdom 31.0.0, eslint 10.14.0, typescript-eslint 8.72.2, hono 4.13.18, `@hono/node-server` 2.1.8, go-jose 4.1.9 and the CodeQL actions 4.39.3.
- **CI:** A hotfix merge now releases Desktop automatically, because the release checks now look for the `vX.Y.Z` tag. The daily native audio verification runs again. The protected SonarQube caller retries a transient poll error instead of failing the required check. A weekly workflow refreshes transitive packages in the desktop npm lockfile. A new check fails when the two vitest packages resolve to different versions.
- **Development tooling:** Synced the shared agentic development tooling, including its guardrail hooks and its review, lifecycle and triage skills. A review-coverage check now reports a bot-authored pull request that has no review at its head commit. Agents can no longer write their own hook-bypass marker. Feedback triage now routes to the public Feedback repository, and the architecture agent is pinned to one model.
- **Developer tools:** The concord-bridge tool no longer writes task secrets to its audit records. It also rejects read-only dispatch to a worker that cannot enforce read-only mode.
- **Voice tests:** The voice runtime probe now samples call controls and counts recovery windows consistently. Every wait in the probe has a deadline. A stalled run writes a failure that names the stuck stage, instead of hanging until the CI step limit.
- **Screen-share audio:** Added developer probes and a macOS evidence runner that measure the per-process audio capture transport end to end. The macOS process tap now stamps each callback in the same clock as its pump. This changes only a developer liveness counter, which packaged builds discard. Code comments and the design record now match the shipped capture host.
- **Code quality:** Rewrote the regular expressions in base64url decoding, security-key sign-in and the update screen so that they cannot backtrack for a long time. A test compares the new code with the old patterns. Removed dead branches, always-true conditions and unused arguments that CodeQL reported. Recorded the SonarQube false positives and the scanner evidence in the false-positive register.
- **Tests:** Test assertions now use dedicated matchers, such as `toHaveLength`, instead of generic equality checks (SonarQube rule S5906). Removed the dead code that CodeQL reported in test files ([#274](https://github.com/Concord-Voice/Desktop/pull/274)).

### Fixed

- **Voice:** After a reconnect, a muted or deafened user's microphone stays off. Previously, in a two-person call, a deafened or server-muted user could start sending audio again when the other person rejoined, while the app still showed them as muted.
- **Voice:** When you rejoin a call while a moderator has muted or deafened you, the app never shows you as unmoderated, even for a moment.
- **Voice:** Unmuting while deafened now also undeafens you, so the mute button and your microphone always agree. A deafened user's microphone also stays off after a microphone test ends, and a moderator's server-deafen now stops your microphone too.
- **Servers:** With more than one server connection open, the tray's mute, deafen, leave and screen-share controls now always show and control the connection on screen, and a connection in the background that reloads or crashes no longer clears them.
- **Servers:** A server connection added while the app is still starting is now remembered at the next launch.
- **Window:** Closing or minimizing the window now follows your setting from the moment the app starts, not only after you change it. With more than one server connection open, it follows the connection on screen.
- **Chat:** Large or unknown-size images and videos now wait for a click before downloading.
- **Privacy:** Profile and conversation images now stop downloading when they exceed a safety limit or take too long.
- **Accessibility:** Reduce Animations and the system reduced-motion preference now stop animated server-bar scrolling and volume-slider thumb transitions.
- **Profiles:** Animated GIF avatars and profile banners now stay animated when your plan allows it. The GIF uploads as it is instead of being cropped to a still.
- **Servers:** Animated GIF server icons and banners now stay animated when the server's tier allows it.
- **Feedback:** The known-issues link in the Feedback window now opens the list at its current address.
- **Chat:** Saving an image now checks the 100 MiB limit before copying its decrypted bytes.
- **Settings:** Choosing an option, such as the tray or menu bar icon style, while scrolled down in Settings no longer pushes the page up and leaves a blank space at the bottom.
- **Encryption:** Pending channel keys now reach members even when the server has more than one page of key requests.
- **Encryption:** Desktop pauses pending-key distribution when the server throttles requests, so it can retry without exhausting the public-key lookup limit.

### Security

- **Desktop:** The main-branch SonarQube scan now analyzes dependencies for known vulnerabilities. The pull request scan leaves this off, so it never resolves a pull request's dependency files.
- **Accounts:** Removing a security key, unlinking a sign-in provider, enabling SSO trust, and erasing an account now ask for fresh, purpose-bound proof. Erasure asks you to confirm any owned servers that have other members and complete an emailed confirmation link, including while ordinary email verification is pending ([Desktop PR #225](https://github.com/Concord-Voice/Desktop/pull/225)).
- **Sign-in:** Apple and Google sign-in now send a fresh, app-held binding with both steps of each server sign-in exchange ([#223](https://github.com/Concord-Voice/Desktop/pull/223)).
- **Sign-in:** Linking an Apple or Google account can continue through the existing MFA prompt without exposing the refresh token to the app interface ([#223](https://github.com/Concord-Voice/Desktop/pull/223)).
- **Sign-in:** If a server sends session tokens with an account-link MFA challenge, or session tokens the app refuses, the app now signs that session out instead of only refusing it ([#226](https://github.com/Concord-Voice/Desktop/pull/226)).
- **Sign-in:** Cancelling Apple or Google sign-in while the app checks the identity token now stops before the token is sent to the server ([#226](https://github.com/Concord-Voice/Desktop/pull/226)).
- **Sign-in:** Account linking now says why it failed (wrong password, expired sign-in, locked or disabled account, cancelled or refused sign-in) instead of always reporting a wrong password, and offers a way back to sign-in when the attempt cannot be retried ([#226](https://github.com/Concord-Voice/Desktop/pull/226)).
- **Desktop:** Restricted the privileged clipboard bridge and web clipboard permissions to the main window.
- **Desktop:** Restricted app quit, restart and update installation requests to the main application window.
- **Sign-in:** Ignore callbacks that do not match the current sign-in request.
- **Sign-in:** Limited authentication response sizes and wait times to keep the app responsive.
- **Sessions:** Bound remembered sessions to their server; existing remembered sessions require signing in again.
- **Sessions:** Session revocation and revocation-mode changes now require your password and configured verification method ([#224](https://github.com/Concord-Voice/Desktop/pull/224)).
- **Sign-in:** Google and Apple sign-in now open only the expected provider authorization pages.
- **Voice:** Picture-in-picture windows now have safer creation limits and show an error when a window cannot open.
- **Servers:** Self-hosted connection checks now limit concurrent DNS work to keep the app responsive.
- **Desktop:** Screen sharing with app sound, picture-in-picture, window focus, the clipboard, Google and Apple sign-in, and self-hosted server checks now work only from the server connection you are looking at. A connection in the background cannot use them.
- **Sign-in:** A sign-in on one server connection can no longer cancel a sign-in in progress on another.
- **Chat:** Very long messages and links no longer slow the app down while it looks for server invites.
- **Desktop:** Error text written to the app log can no longer start a new line or reorder the text around it.
- **Releases:** Each Desktop release artifact now comes with an attested CycloneDX SBOM (`<artifact>.cdx.json`). The SBOM lists the npm packages and native addons inside the installer ([#227](https://github.com/Concord-Voice/Desktop/pull/227)).
- **Dependencies:** CI now fails when a lockfile resolves a package from a host outside the approved registries. The check also covers `.npmrc` registry settings, `npm-shrinkwrap.json`, git and URL versions, and `replace` directives in `go.mod` ([#220](https://github.com/Concord-Voice/Desktop/pull/220)).
- **Dependencies:** Updated undici, qs and express-rate-limit to patched versions, and removed the old eslint 8 tree from development tooling. The picomatch advisory GHSA-fc5q-39xc-vjpf has no patched release and affects only development tooling, so the audit gates accept it until a set review date.
- **CI:** Workflows that run with base-branch privileges now check out the protected base-branch commit. The PyYAML and Semgrep installs are hash-locked, and a protected Semgrep scan reads its lock from protected source. The IOC list refresh rejects symlinked inputs.
- **Voice:** **BREAKING** Authenticate clear codec framing in media encryption v6, reject unknown or older frame formats, and bound missing-key work. Self-hosted voice requires server version 0.4.0 or newer after that release is published; Hosted voice requires the v6 media fleet rollout. Active-call format mismatches show recovery steps; an older server may return only a generic join error ([#295](https://github.com/Concord-Voice/Desktop/pull/295)).
- **Encryption:** Reject imported RSA account public keys below 4096 bits before wrapping channel keys to them ([#291](https://github.com/Concord-Voice/Desktop/pull/291)).

## [0.3.1] - 2026-11-06

This update closes a security gap: only the Concord Voice service can now
update the app's interface remotely. Automatic connection recovery also
respects the server's requested pause when it is overloaded.

**8 Total Changes** | 1 Added | 3 Changed | 3 Fixed | 1 Security

### Added

- **Desktop:** Added dormant signed metadata and separate SPA caches for Stable and Pre-Release. Channel-aware execution remains held pending integration and publication checks.

### Changed

- **Chat:** Attachments now download only when you ask, except photos, GIFs, videos up to 256 MiB, and text and Markdown files. A larger video asks before it downloads. Text and Markdown files load into a collapsed preview that you can expand.
- **Chat:** GIF attachments follow the same rules as searched GIFs. They wait for a click when Load GIFs automatically is off, and they show their first frame while paused.
- **Desktop:** SPA discovery now explicitly requests the Stable stream throughout a launch, preparing channel-aware discovery without enabling a channel picker or non-Stable updates.

### Fixed

- **Connections:** Automatic recovery waits for the server's overload retry delay, including when connectivity returns or your sign-in token refreshes.
- **Connections:** Chat reconnects with the new session after a password change instead of remaining stuck as connected.
- **Servers:** The invite code Copy button in Server Settings now copies the code. It used to show Copied! without copying anything.

### Security

- **Desktop:** Only the Concord Voice service can update the app's interface remotely. When you sign in to a self-hosted server, the app always runs the interface built into it.

## [0.3.0] - 2026-11-01

Paid plans are ready: Supersonic and Wing subscriptions, a 30-day Supersonic
trial, plan changes, and code credit. Servers can require MFA for dangerous
actions, purges and message timers can keep pinned messages, and the microphone
gate can learn from your voice.

**94 Total Changes** | 10 Added | 26 Changed | 43 Fixed | 15 Security

### Added

- **Desktop:** Packaging now works from a standalone source checkout.
- **Tray:** The tray icon now shows both stars of the Concord Voice mark, and it reflects your status. It shows when you are in voice, muted, deafened, sharing your screen, reconnecting, or have unread messages or mentions. On macOS and Windows, click the icon to open a menu with Mute, Deafen, Leave voice, Stop sharing, your presence, and a shortcut to your newest unread conversation. On Linux, click the icon to open the window; the menu comes from your desktop's tray host.
- **Settings:** Settings ▸ Appearance has a new Tray Icon setting (Menu Bar Icon on macOS). Choose Automatic, Light, Dark, or Colour to match your taskbar or menu bar.
- **Servers:** Owners can require MFA for dangerous actions from Server Settings. Members then confirm each dangerous action with a code or security key ([#3454](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/3454), [#3456](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/3456), [#3675](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3675)). API: send `mfa_code` on a retry after a 403 `mfa_required`. `GET /api/v1/server/capabilities` reports `features.mfaEnforcedDangerousActions`.
- **Servers:** Delete Role asks you to confirm and names the role first ([#3675](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3675)).
- **Messages:** Every purge has an "Include pinned messages" option, off by default ([#3458](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/3458), [#3552](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3552)). API: `include_pinned` and `features.purgeKeepsPinned`.
- **Messages:** Message expiration timers can keep pinned messages, and new timers keep them by default ([#3459](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/3459)). API: `include_pinned` and `features.expirationPinnedPolicySupported`.
- **Messages:** Up Arrow in an empty message box edits your last message ([#1959](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/1959)).
- **Voice:** Auto Calibrate and Manual Calibrate can suggest a fixed microphone gate threshold from a room-and-voice check. Manual Calibrate also shows a live meter ([#4118](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/4118), [#3637](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/3637)).
- **Operations:** Blue/green media deployment can move new voice rooms to a second instance while existing rooms drain. It is off by default ([#2752](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2752)).

### Changed

- **Updates:** Desktop updates and release notes now come from the Concord-Voice/Desktop releases page. Links inside the legal documents now open the Desktop and Self-Hosted repositories. This release is also posted to the old feed once, so existing installs move over automatically.
- **Voice:** The desktop call library handles mixed audio and video RTP header extensions with mediasoup-client 3.25.3.
- **Accessibility:** The desktop app follows the system's reduced-motion setting, hides decorative icons from screen readers, and shows text while bundled fonts load ([#4181](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/4181)).
- **Desktop:** Updated runtime and updater dependencies.
- **Plans:** Every account can create any number of servers, search as far back as a subscriber, and customize theme colors. One account can create up to 10 servers in 24 hours ([#3861](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3861)).
- **Desktop:** Updated navigation dependencies.
- **Desktop:** Updated installer tooling.
- **Search:** Message search looks back 90 days or 600 messages at a time, loads older results as you scroll, and says when it is paused or stopped ([#3875](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/3875)).
- **Search:** Jump reaches messages that are not loaded or are in another channel, from search results, pins, and reply quotes ([#3894](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/3894)).
- **Settings:** Subscription is under Account, protection settings are under Security, and device permissions are under About & Updates ([#3780](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3780)).
- **Settings:** Sections start collapsed and remember what you expand while you use Settings and for 30 minutes after you leave ([#2365](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2365), [#3651](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3651)).
- **Settings:** Audio and video device controls sit with their settings. An app-only Microphone Level (0–200%) shows when automatic gain control (AGC) is off ([#3635](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/3635)).
- **Security:** Purge, purge protection, DM Clear, and Security settings prompts ask only for the methods your account uses. A passkey or security key works in one step ([#3660](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3660), [#3673](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3673)).
- **Privacy:** New accounts start with stricter defaults for friend requests, voice details, call presence, and notification previews. Existing choices do not change.
- **Friends:** Under Mutual Servers, people who share a server or a mutual friend with you, or who have your friend code, can send you a request. Username changes wait six months on Free and three on Premium.
- **Recovery:** Recovery Circle recovery is temporarily paused. Your saved contacts stay in Settings. Use another recovery method to regain access.
- **Voice:** The Noise Gate has Dynamic, Auto Calibrate, Manual Calibrate, and Off modes. Dynamic adapts during a call or Microphone Test ([#3657](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3657)).
- **Voice:** With AGC on, calls and Microphone Test limit outgoing microphone sample peaks to −6 dBFS through one shared processing path ([#3653](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3653)).
- **Voice:** Turning DTX off in Advanced settings disables it for every quality preset.
- **Voice:** Voice, camera, and screen sends use separate plan-based bitrate ceilings. If video use stays over the limit, the server pauses video for a cooldown and voice continues.
- **Voice:** When voice is paused for server maintenance, joining a call says so and suggests that you try again in a few minutes.
- **Voice:** When operators enable blue/green mode, calls recover after the old media instance stops at its two-hour drain cutoff ([#2752](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2752)).
- **Video:** Enable HDR and Prioritize HDR Codecs are separate settings. Neither setting guarantees HDR capture or display.
- **Video:** Webcam speaker frames keep a fixed size and show a steady highlight ([#3595](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/3595), [#3596](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3596)).
- **GIFs:** GIF personalization sends KLIPY an ID derived from your Personalization ID. With personalization off, GIF browsing uses a temporary ID that changes about every 30 minutes.
- **Desktop:** Electron 44.5.0 ([#3599](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3599)), Electron Forge 8 packaging ([#3794](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3794)), lucide-react 1.48.0 ([#3645](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3645)), mediasoup-client 3.24.1, and socket.io-client 4.8.4 ([#3602](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3602)).

### Fixed

- **Sign-in:** The unlock prompt now offers Sign in again only when the server asks for a fresh sign-in, and shows an error instead of hanging if signing out fails. If the result of a password change is lost in transit, the app no longer sends your new password to check it unless the server says your old one is wrong ([#115](https://github.com/Concord-Voice/Desktop/pull/115)).
- **Sign-in:** When a remembered SSO session can't unlock your encryption key, the unlock prompt now offers Sign in again instead of asking for your passphrase forever ([#111](https://github.com/Concord-Voice/Desktop/pull/111)).
- **Billing:** Settings ▸ Subscription now loads your friend list before deciding you have none. A Wing payer who opens Settings right after launch sees the invite button instead of "Add a friend first", and a retry if the list fails to load ([#5](https://github.com/Concord-Voice/Desktop/issues/5)).
- **Tray:** The tray's unread shortcut no longer does nothing when the newest unread channel arrived before its server's unread counts loaded ([#6](https://github.com/Concord-Voice/Desktop/issues/6)).
- **Voice:** The media server now forwards your app's attestation when it checks your voice access, a step toward letting servers require an attested app ([#4211](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/4211)).
- **Sign-in:** A signed-out session no longer retries its rejected refresh token every 10 seconds in the background ([#4205](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/4205)).
- **Voice:** Calling someone back in a DM joins the call still open there instead of silently stopping, a failed call start now shows an error, your camera comes back after a brief connection drop, and 1:1 DMs show Join voice call during a call ([#4179](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/4179)).
- **Voice:** Microphone processing failures now notify the existing error handler and release the failed audio node once ([#4147](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/4147)).
- **Billing:** Subscription updates apply in order, so an older downgrade cannot follow a newer upgrade ([#4079](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/4079)).
- **Chat:** The desktop chat connection no longer drops and reconnects every 14 minutes.
- **Messages:** Failed channel messages keep their text and retry controls after a brief disconnect ([#4079](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/4079)).
- **Messages:** An edit is held to the character limit ([#3857](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/3857), [#3873](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3873)).
- **Messages:** A delayed failed edit no longer closes an edit in another chat panel or loses its text.
- **Messages:** Attachments upload and send in call text chat ([#3985](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3985)).
- **Messages:** Attachments that scroll out of view release their decrypted data ([#4086](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/4086)).
- **Messages:** A server purge refreshes only the channels it changed ([#4052](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/4052)).
- **Messages:** Reading a server's channels clears its unread indicator ([#3777](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3777)).
- **Invites:** Invite links keep their previews and open the selected invite after sign-in. Profile and server images load through the signed-in account ([#3942](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3942)).
- **Friends:** Copying a friend code no longer leaves a timer running after you leave Add Friend.
- **Roles:** Failed role and override saves show an error. A purge refused for MFA asks for a code or links to setup ([#3675](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3675)).
- **Voice:** Calls keep your mute and deafen choices through recovery, and DM calls keep their call type ([#4086](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/4086)).
- **Voice:** Dynamic gating releases stale thresholds and keeps phrase evidence through pauses. Invalid saved thresholds reset to the default ([#4113](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/4113)).
- **Voice:** The microphone resumes after a settings change with the Dynamic noise gate ([#3670](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3670)).
- **Voice:** If AGC fails, the microphone stays paused ([#3658](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3658)).
- **Voice:** Joins capture the selected microphone once and explain how to recover if capture fails ([#3619](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3619)).
- **Voice:** Audio menus show one Default option that follows the operating system ([#3619](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3619)).
- **Voice:** Join errors show in a small centered prompt and no longer push the layout down.
- **Voice:** Disconnects wait for media cleanup before the session is released ([#3778](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3778), [#2624](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2624)).
- **Voice:** Voice moderation and group DM removals survive broker outages ([#3818](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3818), [#2623](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2623)).
- **Voice:** Blue/green retries keep call and room ownership ([#3941](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3941)).
- **Video:** Video stays on when someone with incompatible video support joins ([#4051](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/4051)).
- **Video:** H.264 video no longer goes black after another camera turns on ([#3985](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3985)).
- **Video:** Camera swaps keep local previews, and late media from an earlier session is closed ([#3650](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3650)).
- **Video:** Camera recovery uses codec and HDR settings that you save during a restart ([#4079](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/4079)).
- **Sign-in:** Email-code sign-in sends the code ([#3672](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3672)).
- **Sign-in:** Sign-in offers backup codes only when they can work ([#3567](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3567)).
- **Sign-in:** Session checks can use your security key ([#3663](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3663)).
- **Settings:** Verification setup no longer loses unsaved settings or applies a stale confirmation ([#3452](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/3452), [#3711](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3711), [#3717](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3717)).
- **Accessibility:** Settings uses a native microphone level meter and respects reduced motion ([#4113](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/4113)). Screen readers skip decorative security icons ([#3869](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3869)).
- **Desktop:** Pilot builds can connect alongside Stable builds ([#3905](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/3905)).
- **Desktop:** Windows updates recheck the installer before restart, including saved downloads ([#2455](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2455)).
- **Desktop:** Group DM icons load through authenticated requests ([#3771](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3771)).
- **Voice:** Signing out or switching accounts while a DM call is starting no longer lets that call start for the next account.

### Security

- **Accounts:** Your encrypted key is only sent to a device that has just signed in, or that confirms your current password, so a stolen session can no longer download it. Changing your password asks for your current password as before.
- **Accounts:** Signing out a device or revoking a session cuts it off everywhere at once. Its open connection and any voice call end before the change is confirmed, and a signed-out device can no longer act on your account.
- **Attestation:** The server no longer accepts an attestation record that is not tied to an account, so such a record cannot stand in for another user ([#4211](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/4211)).
- **Dependencies:** Updated golang.org/x/net and fast-uri for security fixes ([#4181](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/4181)).
- **Desktop:** Updated the URI parser security floor to address upstream normalization advisories.
- **Accounts:** Account recovery asks for the authenticator you reserved for recovery ([#3868](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3868)).
- **Accounts:** Trusted-device recovery requires matching fingerprints on both devices ([#3582](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3582)). Update both devices and start a new request.
- **Accounts:** Security-key confirmations go only to the server that asked ([#3690](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3690)).
- **Desktop:** The desktop rechecks its saved web app when the signature changes and refuses an invalid one.
- **Desktop:** Electron 44.9.1 blocks compromised eMudhra intermediate certificates ([#4071](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/4071), [#4074](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/4074)).
- **Real time:** Control connections close when their access token expires ([#3895](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3895)).
- **Real time:** Profile changes reach only people with a current relationship ([#3891](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3891)). Account deletion clears status only for its prior viewers ([#4055](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/4055)).
- **Messages:** DMs store participant messages only as encrypted messages ([#3864](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3864)).
- **Dependencies:** Go 1.27.3 ([GO-2026-6809](https://pkg.go.dev/vuln/GO-2026-6809)), Go 1.26.9 and `golang.org/x/net` 0.60.0 ([#3623](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3623)), and Vite 8.3.3 ([GHSA-rq7h-c2jc-7f22](https://github.com/vitejs/vite/security/advisories/GHSA-rq7h-c2jc-7f22), [GHSA-vfpm-58rq-9qcg](https://github.com/vitejs/vite/security/advisories/GHSA-vfpm-58rq-9qcg), [GHSA-9jrq-w75r-8gcw](https://github.com/vitejs/vite/security/advisories/GHSA-9jrq-w75r-8gcw)).
- **Dependencies:** `source-map-js` 1.2.2 ([CVE-2026-93749](https://github.com/advisories/GHSA-68fv-2mgg-jv7q)), `shell-quote` 1.12.0 ([CVE-2026-102422](https://github.com/advisories/GHSA-pqg4-j6r4-53mv)), media-plane forwarded-address parser ([#3620](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3620)), and `sprintf-js` removed ([#3776](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3776)).

## [0.2.48] - 2026-10-04

Screen sharing stays steady when a capture changes, and voice pauses a stream
that sends far more than your plan allows. Security prompts ask for the right
proof in the right places, never a code your account cannot provide and never
your password twice.

**64 Total Changes** | 2 Added | 12 Changed | 42 Fixed | 8 Security

### Added

- **Bug reports:** The bug-report form accepts up to four screenshots (PNG, JPEG, or WebP, 5 MB each). Re-encoding removes camera metadata such as GPS location ([#1747](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/1747)).
- **Messages:** Deleting more than 15 messages in 30 seconds, or 100 in 24 hours, asks you to confirm it is you. API: optional `{"mfa_code", "step_up_token"}` body and new `POST /api/v1/auth/step-up/password` (migration 000162) ([#3455](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/3455), [#3509](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3509)).

### Changed

- **Voice:** The voice server pauses a microphone, camera, or screen share that keeps sending far above your plan. A second time within an hour removes you from the call for 15 minutes ([#3413](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3413), [#2153](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2153)).
- **Voice:** Screen sharing with sound sends at your plan's audio quality (96 kbps on Free) ([#3413](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3413)).
- **Messages:** API clients can hide a DM or group from one participant's list, or clear that participant's history before a server-stamped cutoff ([#3306](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3306)).
- **Messages:** DMs offer separate Hide, Clear history for me, and Leave group controls ([#3434](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3434)).
- **Messages:** Purge Messages uses one range menu and says first that a DM purge removes only your own messages ([#3468](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3468)).
- **Messages:** The Hide confirmation no longer uses warning styling, and Leave group has its own section in Group Info ([#3468](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3468)).
- **Appearance:** Font Size moved to Appearance ▸ Application Font and stays usable with Dyslexic Support on ([#3401](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3401), [#2367](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2367)).
- **Accessibility:** UI Scale runs from 50% to 200% and zooms the whole interface. Above 100%, the window width limits the zoom ([#3414](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3414), [#2367](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2367)).
- **Appearance:** Application Font has two modes. One Font applies your pick everywhere, and Font by Area sets fonts for Messages, Headings, Navigation, and Interface ([#2366](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2366), [#3429](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3429)).
- **Appearance:** Application Font highlights your mode. Theme Default and Concord Voice Default each have a description ([#3457](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3457)).
- **Security:** After you add an authenticator app, Concord says whether it created, kept, or failed to create your recovery key ([#3433](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3433)).
- **Server:** DM-block and credential-epoch cleanup records retryable voice ejections and fences stale callbacks ([#3140](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3140)).

### Fixed

- **Bug reports:** Screenshots removed while logs are collected are no longer sent with the report.
- **Messages:** Messages and attachments always carry the version of the key that encrypted them ([#3565](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3565)).
- **Messages:** A hidden conversation comes back as soon as someone messages it ([#3468](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3468)).
- **Messages:** Group messages from before someone left are readable again ([#3472](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3472)).
- **Messages:** Return to Latest stays at the latest message while older history loads.
- **Messages:** A saved chat position waits for the history page that holds it.
- **Sign-in:** Remember Me keeps your saved sign-in when the keychain is briefly unavailable ([#3560](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3560)).
- **Sign-in:** Two-factor sign-in no longer hangs when your encryption keys cannot be unlocked ([#3466](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3466), [#3453](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/3453)).
- **Security:** Email MFA can be turned on again, and SMS shows as coming soon ([#3519](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3519)).
- **Security:** Regenerating backup codes from Settings works again ([#3466](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3466), [#3453](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/3453)).
- **Security:** Try again on the recovery-key screen counts each attempt ([#3433](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3433)).
- **Security:** Reset TOTP accepts a typed backup code ([#3433](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3433)).
- **Security:** Turning on two-factor authentication no longer asks for your code twice ([#3437](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3437)).
- **Security:** Accounts with only email or text codes are not asked for a code they cannot check ([#3433](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3433)).
- **Security:** Removing your last authenticator or security key while email or text codes are on is refused, with a reason ([#3433](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3433)).
- **Security:** Purging messages no longer asks for your password twice ([#3433](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3433)).
- **Security:** A wrong password or code marks the field that was wrong, and screen readers announce it ([#3433](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3433)).
- **Security:** Retrying a lost recovery-key save resends the same key ([#3433](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3433)).
- **Security:** A temporarily unavailable verification check says so instead of "too many attempts" ([#3433](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3433)).
- **Security:** The "Verify Your Identity" prompt opens on top of Settings and takes the keyboard ([#3423](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3423)).
- **Servers:** Channel and category permission overrides save again. API: permission bitfields now cross JSON as decimal strings (breaking change) ([#3473](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3473), [#3406](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/3406)).
- **Invites:** Inviting someone to a server they are already in is greyed out ([#2372](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2372)).
- **Invites:** The invite button in a DM lists every server you can invite to ([#2372](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2372)).
- **Invites:** An invite to a server you are already in says "Joined" ([#2372](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2372)).
- **Voice:** Voice activity clears before a privacy change reconnects the app ([#3412](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3412)).
- **Screen share:** Free accounts start screen sharing at 1080p, not a Premium resolution ([#3436](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3436)).
- **Screen share:** Sharing an app with sound says when the sound could not be captured ([#3405](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3405)).
- **Screen share:** App audio captures helper processes and says when the sound stops ([#3445](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3445), [#3394](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/3394)).
- **Screen share:** Switching share sources no longer drops or leaks per-app audio ([#3369](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3369)).
- **Desktop:** A malformed server response no longer replaces the desktop's working configuration ([#3481](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3481), [#2240](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2240)).
- **Desktop:** Update, reconnection, and what's-new windows work while Settings is open ([#3424](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3424)).
- **Desktop:** Links opened from a picture-in-picture window open in your browser ([#3416](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3416)).
- **Desktop:** Right-click menus no longer open partly off-screen ([#3414](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3414), [#2367](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2367)).
- **Appearance:** Brand-colored buttons and avatars meet 4.5:1 contrast in every color scheme ([#3514](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3514)).
- **Appearance:** Premium labels and Admin badges are readable in every color scheme ([#3439](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3439)).
- **Appearance:** The sign-in logo is readable in light themes.
- **Appearance:** Dyslexic Support changes every piece of text ([#2366](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2366)).
- **Appearance:** Your app font reaches text boxes, buttons, and menus ([#2366](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2366)).
- **Accessibility:** Error text in code and security-key prompts is easier to read ([#3455](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/3455), [#3509](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3509)).
- **Accessibility:** The Basic / Advanced switch in Audio and Video Configuration works with a keyboard and screen reader ([#3428](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3428)).
- **Accessibility:** The audio quality labels work as buttons for keyboard and screen-reader users ([#3430](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3430)).
- **Accessibility:** Keyboard focus rings are visible in every theme and no longer look like a selection ([#3438](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3438), [#798](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/798)).

### Security

- **Accounts:** An authenticator-app code works only once ([#3466](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3466), [#3453](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/3453)).
- **Accounts:** A security-key confirmation counts only for the action you confirmed ([#3467](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3467), [#3453](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/3453)).
- **Accounts:** Weakening your account's recovery asks you to prove it is you ([#3433](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3433)).
- **Operations:** The control plane treats an unset `ENVIRONMENT` as production, and refuses `CONCORD_ENV=test` outside development or test ([#3519](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3519)).
- **Operations:** Identity-anomaly audit records keep the request's final authorization result ([#3369](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3369)).
- **Dependencies:** The voice server's connection library closes GHSA-2GC4-CQFQ-P2GV ([#3507](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3507)).
- **Dependencies:** Electron 44.4.3 carries current Chromium, V8, and PDFium security fixes ([#3132](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/3132)).
- **Dependencies:** macOS installer builds no longer pull the legacy DMG dependency chain ([#2727](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2727), [#3396](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3396)).

---

## [0.2.47] - 2026-09-18

Screen sharing gets tabs, a sound switch, per-app audio, and in-place source
switching. Shared chats can set message timers, and Rich Presence shows what
is shared and who may receive it.

**50 Total Changes** | 12 Added | 4 Changed | 31 Fixed | 3 Security

### Added

- **Messages:** Changing the message timer leaves a note in the conversation that says who changed it and to what ([#1351](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/1351)).
- **Messages:** Eligible chats can set message expiration to Off, 1 hour, 24 hours, 7 days, or 30 days, for new or existing messages ([#2197](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2197)).
- **Messages:** Opening a busy channel or DM drops you at your first unread message, and messages you watch arrive count as read ([#3289](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3289), [#3329](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3329), [#2006](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2006)).
- **Presence:** Rich Presence activity shows in member rows and profiles, and your panel shows its eligible audience ([#2235](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2235)).
- **Screen share:** The share picker has Screens and Windows tabs with thumbnail grids ([#3145](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3145), [#3204](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3204)).
- **Screen share:** Screen sharing carries your computer's sound by default, with a switch to turn it off. Linux does not support it yet ([#3145](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3145), [#3198](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/3198)).
- **Screen share:** Sharing one window can send only that app's sound, where the operating system supports it ([#3198](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/3198)).
- **Screen share:** A Switch button changes what you share without dropping viewers ([#3145](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3145)).
- **Voice:** Each person's tile has a one-click mute that only you hear ([#3204](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3204)).
- **Voice:** Voice participants show their profile photo in the channel sidebar ([#2360](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2360)).
- **GIFs:** GIFs stop playing when you switch away from Concord, including animated WebP and PNG ([#3291](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3291), [#2369](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2369)).
- **GIFs:** Settings ▸ Accessibility ▸ Display has a GIF Playback control: Auto, Always, or Hover only ([#3291](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3291), [#2369](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2369)).

### Changed

- **Messages:** Message expiration and purging are separate controls. The timer shows next to the encryption notice, and Purge has its own header button ([#1351](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/1351)).
- **Messages:** Expired messages leave chats and pinned views together, in five-minute sweeps ([#2196](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2196)).
- **Voice:** Call buttons are grouped by what they do, and only Leave is red ([#3204](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3204)).
- **Voice:** Picture-in-Picture and the stay-active setting moved into a More menu ([#3204](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3204)).

### Fixed

- **Voice:** Per-person volume, master output volume, quiet-user boost, and output device choice work again ([#3351](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3351)).
- **Voice:** The chat button is back in DM calls ([#3351](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3351)).
- **Voice:** Right-clicking someone in a DM call opens their menu ([#3351](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3351)).
- **Video:** Turning your camera on in a call works again ([#3348](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3348)).
- **Video:** Video drops to a smaller size before it freezes when your computer is struggling ([#3268](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3268), [#3279](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3279), [#3094](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/3094)).
- **Video:** The controls on a video can be reached with a keyboard ([#3204](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3204)).
- **Screen share:** Screen sharing respects your quality setting again ([#3348](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3348)).
- **Screen share:** Changing screen-share quality mid-share reaches everyone watching ([#3260](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3260), [#2208](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2208)).
- **Screen share:** Screen sharing on macOS 14.2 and later carries sound. macOS 12 and earlier share picture only ([#3145](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3145)).
- **Screen share:** The share window keeps keyboard focus until you choose or close it ([#3204](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3204)).
- **Screen share:** The screen-share volume slider shows only when you point at the video ([#3351](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3351)).
- **Messages:** Rotating a DM's encryption key no longer locks everyone out of the conversation ([#3343](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3343)).
- **Messages:** A DM with only a photo or file says what it is in your DM list, not "Encrypted message" ([#2364](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2364)).
- **Messages:** Chats come back to where you left them, and Return to Latest stays at the bottom ([#2006](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2006), [#3282](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3282)).
- **Notifications:** The unread count on the app icon clears when you read the messages ([#2403](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2403)).
- **Notifications:** The app icon stops bouncing after a notification ([#2403](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2403)).
- **Presence:** You no longer drop offline or lose your connection while Concord sits in the background ([#3328](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3328)).
- **Presence:** "Eligible audience" shows only when you point at your user area ([#3351](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3351)).
- **GIFs:** The GIF and emoji pickers sit against their buttons with an arrow, and are about 15% larger ([#3278](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3278), [#2370](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2370)).
- **GIFs:** Saving a GIF no longer sends you back to the top ([#3266](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3266), [#2370](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2370)).
- **Appearance:** Secondary text throughout the app is readable, including in custom themes ([#3341](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3341)).
- **Appearance:** Midnight Sky's secondary text is readable on raised panels ([#3335](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3335)).
- **Appearance:** The DM voice-call record is readable in every theme ([#3334](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3334)).
- **Appearance:** 23 fixed colors now follow your theme in light themes ([#3270](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3270)).
- **Appearance:** Accent-colored buttons keep a readable label, High Contrast included ([#3285](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3285)).
- **Appearance:** Text on red and green buttons is legible in every theme ([#3285](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3285)).
- **Appearance:** Server-enforced mutes show amber again, and missing hover highlights are back ([#3270](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3270)).
- **Appearance:** The documents in Settings ▸ About have their dividers and boxes ([#3270](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3270)).
- **Appearance:** Call buttons and badges follow your theme ([#3204](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3204)).
- **Desktop:** The DM profile window opens in the middle of the screen ([#3351](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3351)).
- **Desktop:** The installed app is about 37 MB smaller and no longer ships its source code or an internal test config ([#3156](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3156)).

### Security

- **Messages:** Unread counts no longer leak from channels you can see but cannot read ([#2403](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2403)).
- **Desktop:** Screen-share audio loads its native helper directly and refuses a substituted JavaScript module ([#3300](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3300)).
- **Dependencies:** Desktop and Admin resolve patched Undici releases, and Worker deployments use the audited lockfile's Wrangler ([#3305](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3305), [#3133](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/3133)).

---

## [0.2.46] - 2026-09-07

Voice connects on networks that block UDP, and Picture-in-Picture voice windows
get a private line and a one-time credential. Server updates no longer cut your
connection short, and a broken update can no longer pass as a success.

**3 Total Changes** | 2 Fixed | 1 Security

### Fixed

- **Voice:** Voice works on networks that block UDP, through the TCP and TLS relays the server offers ([#3104](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/3104)).
- **Voice:** Closing Picture-in-Picture voice during startup disconnects it cleanly ([#3128](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3128)).

### Security

- **Voice:** Picture-in-Picture voice windows get their own one-time credential and private channel ([#3104](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/3104)).

## [0.2.45] - 2026-09-02

Voice channels and private calls can be joined again. The desktop runtime moves
to Electron 43.5.1, and sign-in rejects extension data that Concord did not
request.

**2 Total Changes** | 2 Changed

### Changed

- **Desktop:** Electron 43.5.1 brings upstream Chromium, Node.js, and V8 fixes ([#3087](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3087)).
- **Dependencies:** Development and CI tooling was refreshed without runtime changes ([#3099](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3099), [#3097](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3097), [#3096](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3096), [#3065](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3065), [#3074](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3074), [#3071](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3071), [#3070](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3070), [#3085](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3085)).

## [0.2.44] - 2026-09-01

You can choose who sees your voice-channel and private-call activity. The
attachment stack is ready for the hosted storage cutover, and deletions keep
the media and activity cleanup they trigger.

**10 Total Changes** | 2 Added | 5 Changed | 3 Fixed

### Added

- **Presence:** Settings ▸ Rich Presence has audience and detail controls for server voice and private calls ([#3042](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3042)).
- **Server:** The server can require a minimum desktop version before attachment format changes ([#3053](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3053)).

### Changed

- **Presence:** The desktop keeps voice and call activity current internally ([#3038](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3038)).
- **Messages:** Encrypted attachment uploads negotiate their storage format with the server ([#3044](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3044)).
- **Desktop:** Desktop utilities are organized by concern, with no behavior change ([#3045](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3045)).
- **Dependencies:** `jose`, `lucide-react`, and the build-only `xmldom` resolution moved to reviewed releases ([#3069](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3069), [#3062](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3062), [#3078](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3078)).
- **Dependencies:** Admin, desktop, and media-plane development tooling was refreshed ([#3068](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3068), [#3063](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3063), [#3064](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3064), [#3066](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3066), [#3067](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3067), [#3059](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3059), [#3056](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3056), [#3060](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3060)).

### Fixed

- **Messages:** Encrypted attachments stay on the compatible storage format during rollouts ([#3051](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3051)).
- **Messages:** Large encrypted attachments are prepared for consistently sized upload pieces ([#3039](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3039)).
- **Invites:** An invite preview no longer shows details from a different invite while it loads ([#3037](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3037)).

## [0.2.43] - 2026-08-30

The app can reach the servers again after a certificate change locked every
installed copy out. Deleting your account removes the files it uploaded.

**2 Total Changes** | 1 Changed | 1 Fixed

### Changed

- **Desktop:** Desktop state is grouped by what it controls, with no behavior change ([#3033](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3033)).

### Fixed

- **Desktop:** The app checks server certificates the way a browser does, so a provider certificate change no longer locks everyone out.

## [0.2.42] - 2026-08-29

Interface fixes reach you again without an app update. Invite links arrive,
open, and show the server, and the GIF picker's Categories and Recent tabs
work.

**7 Total Changes** | 6 Fixed | 1 Security

### Fixed

- **Desktop:** Interface fixes reach you again without an app update ([#3014](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/3014)).
- **Invites:** "Open in Concord" on an invite link works ([#2363](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2363)).
- **Invites:** An invite that arrived while you were offline appears when you return ([#2363](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2363)).
- **Invites:** A server you join from a link appears in the sidebar at once ([#2363](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2363)).
- **GIFs:** The GIF picker's Categories and Recent tabs show content ([#2976](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2976)).
- **GIFs:** The GIF picker keeps its size when a tab is empty ([#2976](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2976)).

### Security

- **Desktop:** Screen-capture protection reports itself as off where it cannot be enforced ([#2990](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2990)).

## [0.2.41] - 2026-08-27

Attachments can be as large as your plan says, you can choose who may send you
a friend request, and server roles can be reordered. Encrypted voice and video
are no longer garbled on recent engine builds.

**9 Total Changes** | 3 Added | 1 Changed | 4 Fixed | 1 Security

### Added

- **Messages:** Attachments up to 256 MiB upload in encrypted pieces ([#2157](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2157)).
- **Friends:** Settings ▸ Privacy sets who may send you a friend request ([#2888](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2888), [#2911](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2911)).
- **Servers:** Server roles can be reordered by drag, keyboard, or toolbar, with Apply Order ([#2359](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2359)).

### Changed

- **Desktop:** Concord trusts a list of interface-signing keys, so a key change does not disable the cache ([#2958](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2958)).

### Fixed

- **Voice:** Voice and video are no longer garbled on recent engine builds ([#2866](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2866)).
- **Voice:** Picture-in-picture windows decrypt what they show ([#2870](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2870)).
- **Chat:** The connection no longer drops every few minutes ([#2873](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2873)).
- **Messages:** Mentions in DMs show names again ([#2368](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2368)).

### Security

- **Desktop:** An opt-in setting on macOS and Windows keeps Concord windows out of screen captures ([#2977](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2977)).

---

## [0.2.40] - 2026-08-20

Friend codes have a web page of their own. It shows who the code belongs to and
offers to open Concord, and it looks the same whether the code is live or not.

**5 Total Changes** | 1 Added | 3 Fixed | 1 Security

### Added

- **Friends:** Friend code links open a page with the owner's name and avatar, and a button that opens Concord. Dead codes show a neutral page of the same shape ([#945](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/945)).

### Fixed

- **Friends:** Several friend or invite links clicked quickly all open, in order ([#945](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/945)).
- **Friends:** A brief server problem no longer reports a working friend code as dead ([#945](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/945)).
- **Friends:** Revoking a friend code says when it fails ([#945](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/945)).

### Security

- **Friends:** A friend link clicked before sign-in no longer follows you into someone else's account ([#945](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/945)).

## [0.2.39] - 2026-07-31

A self-hosted server address is checked when the app connects, not only when
you type it. A server on your own network needs your approval in a dialog that
the web layer cannot draw or click.

**1 Total Changes** | 1 Security

### Security

- **Self-hosting:** A compromised web layer can no longer make the app read your private network ([#2668](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2668)).

## [0.2.38] - 2026-07-30

Encrypted channel keys reach every member of a busy server without stalling or
handing out a revoked key. The DM and server sidebars share one adaptive layout.

**5 Total Changes** | 2 Changed | 2 Fixed | 1 Security

### Changed

- **Desktop:** The DM and server sidebars share one adaptive layout ([#2510](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2510)).
- **Dependencies:** mediasoup 3.22.0 and the current React release ([#2513](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2513), [#2515](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2515), [#2517](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2517)).

### Fixed

- **Encryption:** Channel keys are delivered in batches ([#2503](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2503)).
- **Encryption:** Key distribution can be cancelled while it waits to retry ([#2541](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2541)).

### Security

- **Sign-in:** Backing out of a social sign-in no longer costs a later password sign-up its encryption keys ([#2655](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2655)).

## [0.2.37] - 2026-07-27

A stolen or superseded token can no longer outlive the reset meant to end it,
and a disabled account is disconnected at once. Recovery keys use P-384.

**4 Total Changes** | 2 Fixed | 2 Security

### Fixed

- **Desktop:** Electron 43.1.1 fixes crashes when the app archive is replaced while Concord runs ([#2492](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2492)).
- **Encryption:** The app bounds how many key requests it sends at once ([#2482](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2482)).

### Security

- **Encryption:** Recovery keys use P-384, and weaker curves are rejected ([#2355](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2355)).
- **Presence:** Going invisible or offline clears activity that was already published ([#2461](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2461)).

## [0.2.36] - 2026-07-26

Desktop actions that touch your camera, clipboard, updates, or permissions
verify that the request came from Concord Voice itself.

**1 Total Changes** | 1 Security

### Security

- **Desktop:** Screen capture, clipboard, update, permission, lifecycle, and developer controls act only for a permitted Concord frame ([#2351](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2351)).

## [0.2.35] - 2026-07-25

Windows updates install when you click Restart.

**1 Total Changes** | 1 Fixed

### Fixed

- **Desktop:** Windows updates install from the Restart button, and leftover installer files are cleaned up later ([#2402](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2402)).

## [0.2.34] - 2026-07-25

This release carries everything from 0.2.33, which was never published. Google
and Apple sign-in are bound to the current account state, and the "can't reach
Concord servers" warning clears itself.

**3 Total Changes** | 1 Fixed | 2 Security

### Fixed

- **Desktop:** The "can't reach Concord servers" warning clears itself once the app connects ([#2401](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/2401)).

### Security

- **Dependencies:** The desktop router update closes GHSA-QWWW-VCR4-C8H2 ([#2442](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2442)).
- **Encryption:** Key self-healing checks the recipient's current key version ([#2440](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2440)).

## [0.2.33] - 2026-07-24

This version was never published, and its contents shipped in 0.2.34.
Sessions, encryption keys, and password changes are tied to the exact
credentials that authorized them.

**8 Total Changes** | 3 Fixed | 5 Security

### Fixed

- **Encryption:** Key recovery stays reachable after a password sign-in ([#2435](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2435)).
- **Voice:** Private calls appear only once both sides are admitted ([#2407](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2407)).
- **Sign-in:** Sign-in and voice lifecycle code is simpler, with no behavior change ([#2421](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2421)).

### Security

- **Sign-in:** Two-step verification during a social sign-in completes inside the protected process ([#2436](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2436)).
- **Encryption:** Encryption keys are committed by the sign-in that created them ([#2434](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2434)).
- **Sign-in:** A password change that succeeded is never reported as a failure ([#2431](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2431)).
- **Sign-in:** A slow rejected request cannot end a rotated session ([#2432](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2432)).
- **Encryption:** A password change re-encrypts every encrypted setting in one transaction ([#2395](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2395)).

---

## [0.2.32] - 2026-07-22

Sign-in and session refresh stay with the account and server you chose, even
when two sign-ins overlap or you switch servers.

**2 Total Changes** | 1 Changed | 1 Fixed

### Changed

- **Dependencies:** mediasoup, Vite, the icon set, and the media server's request parser moved to current releases ([#2379](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2379), [#2384](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2384), [#2380](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2380), [#2389](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2389)).

### Fixed

- **Sign-in:** Sign-in and refresh stay with the right account and server, and a superseded sign-in clears its keys from memory ([#2374](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2374)).

## [0.2.31] - 2026-07-22

Groundwork for showing what your friends are doing. The server can publish
voice and call activity, and the desktop validates it without showing it yet.

**1 Total Changes** | 1 Changed

### Changed

- **Presence:** The server can publish authorized voice and call activity, and the desktop validates the new format ([#2391](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2391)).

## [0.2.30] - 2026-07-18

Reconnecting after a network drop restores what changed while you were away.
Moderators can remove a member's messages when they kick or ban them, and Apple
sign-in works on desktop.

**3 Total Changes** | 1 Fixed | 2 Security

### Fixed

- **Chat:** Reconnecting refreshes your memberships and back-fills the open conversation, and keeps drafts and queued messages ([#2327](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2327), [#2358](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2358)).

### Security

- **Encryption:** A password change that loses your encryption keys signs you out ([#2357](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2357)).
- **Encryption:** A sign-in that has ended cannot clear the keys of the one that replaced it ([#2337](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2337)).

## [0.2.29] - 2026-07-15

Moderators can remove a member's messages in bulk. The codec in Settings is the
one in use, and H.264 calls are encrypted per access unit. Operators get an
Admin console.

**3 Total Changes** | 1 Added | 2 Fixed

### Added

- **Servers:** Moderators can delete a member's messages across a channel, server, or conversation. The audit record keeps counts only ([#2290](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2290)).

### Fixed

- **Video:** The codec shown in Settings is the one in use ([#2242](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2242)).
- **Video:** H.264 video is encrypted per access unit, and HDR target selection is corrected ([#2298](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2298)).

## [0.2.28] - 2026-07-14

DM call previews say what happened, and Custom Status counts characters the way
you would.

**3 Total Changes** | 1 Changed | 2 Fixed

### Changed

- **Dependencies:** Desktop build and test tooling was refreshed ([#2265](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2265), [#2264](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2264), [#2261](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2261)).

### Fixed

- **Messages:** A DM call entry describes its outcome ([#2245](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2245)).
- **Presence:** Custom Status counts characters, not bytes ([#2250](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2250)).

## [0.2.27] - 2026-07-14

Activity History arrives: an opt-in, self-only record of your own voice and
call time. A call that drops to software encoding re-selects its codec.

**6 Total Changes** | 1 Added | 4 Fixed | 1 Security

### Added

- **Privacy:** Activity History is an opt-in, self-only record of your voice and call intervals, pruned on your schedule ([#1235](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/1235)).

### Fixed

- **Video:** Video re-selects a hardware-capable codec mid-call after a software fallback ([#2187](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2187)).
- **Chat:** A late layout change no longer scrolls you away from the newest message ([#2227](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2227)).
- **Messages:** Edited encrypted messages display correctly ([#2217](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2217)).
- **Desktop:** The outgoing-call and What's New dialogs no longer appear behind other windows ([#2225](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2225)).

### Security

- **Desktop:** The updater's parser no longer spends excessive CPU on crafted recovery-feed YAML ([#2247](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2247)).

## [0.2.26] - 2026-07-12

Everyone can share their screen at once, each stream has its own volume and
mute, and viewers get the resolution their window needs. Codec selection checks
the live call for hardware encoding.

**14 Total Changes** | 4 Added | 1 Changed | 7 Fixed | 2 Security

### Added

- **Screen share:** Everyone can share at once, and each viewer gets the quality that fits their window ([#2160](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2160), [#2185](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2185)).
- **Screen share:** Each shared screen has its own volume and mute ([#2169](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2169)).
- **Voice:** A voice tile view fills the available space ([#2177](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2177)).
- **Presence:** You can hide your Custom Status from specific people ([#2191](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2191)).

### Changed

- **Settings:** Settings ▸ Sounds and Notifications is now Notifications ([#2188](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2188)).

### Fixed

- **Video:** Hardware video encoding is confirmed from the live call ([#2184](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2184), [#2189](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2189)).
- **Voice:** Joining during a brief server blip retries instead of failing ([#2181](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2181)).
- **Voice:** Picture-in-picture windows close promptly when a call ends ([#2215](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2215)).
- **Screen share:** System audio is captured only for whole-screen shares ([#2165](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2165)).
- **Screen share:** Tuning into a second screen keeps the focused one ([#2156](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2156)).
- **Desktop:** Interface and app update states show separately ([#2183](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2183)).
- **Notifications:** Follow-up fixes from the desktop notification work ([#2167](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2167)).

### Security

- **Voice:** The media server checks permission to speak or share ([#2140](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2140)).
- **Screen share:** Screen-share resolution and frame rate follow your plan as a combined pixel rate ([#2172](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2172)).

## [0.2.25] - 2026-07-09

A full audit of channel and message permissions checks visibility on every path
that can reveal it. The composer adds emoji autocomplete and picker shortcuts.

**9 Total Changes** | 4 Added | 4 Fixed | 1 Security

### Added

- **Messages:** Type a `:shortcode:` for inline emoji suggestions ([#2081](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2081)).
- **Messages:** Ctrl+E opens emoji and Ctrl+G opens GIFs from the composer ([#2079](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2079)).
- **Screen share:** You choose which shared screens to watch ([#2126](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2126)).
- **Bug reports:** A preview shows the redacted diagnostic log before you send a report ([#2086](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2086), [#2082](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2082)).

### Fixed

- **Messages:** The composer no longer jumps when a picker first opens ([#2075](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2075), [#2085](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2085)).
- **Messages:** Emoji-only messages render large again ([#2073](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2073)).
- **Settings:** Privacy and Security settings no longer sign you out ([#2067](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2067)).
- **Accessibility:** Dialogs trap focus and announce themselves to screen readers ([#2089](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2089)).

### Security

- **Dependencies:** The tar library update blocks malicious archives in build tooling ([#2142](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2142)).

## [0.2.24] - 2026-07-05

Username search, the friend-request sound, password-reset email, and the
verification-code window work again. Voice adds a stage that shows who is
talking.

**8 Total Changes** | 2 Added | 6 Fixed

### Added

- **Voice:** A voice stage puts the active speaker in front and marks the call as encrypted ([#2059](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2059), [#2062](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2062)).
- **Sign-in:** The sign-in screen has a show-password toggle ([#2061](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2061)).

### Fixed

- **Encryption:** The app notices when your keychain cannot save your keys for next launch ([#2068](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2068)).
- **Friends:** Searching for a user by name works again ([#2057](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2057)).
- **Friends:** Friend requests make a sound again ([#2054](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2054)).
- **Voice:** One-to-one calls show a single bottom bar ([#2056](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2056)).
- **Settings:** Settings and help overlays can be closed without the keyboard ([#2064](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2064)).
- **GIFs:** A GIF that fails to load no longer signs you out ([#2051](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2051)).

---

## [0.2.23] - 2026-07-04

You can see and manage your subscription in the app, and call quality, upload
limits, and server features follow your plan. When bandwidth is tight, Concord
drops webcam first, then screen share, so voice stays clear.

**5 Total Changes** | 4 Added | 1 Fixed

### Added

- **Billing:** Settings ▸ Subscription shows your plan and status and redeems codes ([#2043](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2043)).
- **Billing:** Call quality, per-room camera and screen-share limits, and server features follow your plan. Webcam drops first, then screen share, before audio ([#2042](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2042), [#2039](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2039), [#2038](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2038)).
- **Billing:** Server-creation and search-depth limits scale with your subscription ([#2040](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2040)).
- **GIFs:** The GIF pipeline keeps animation and guards against oversized files ([#2041](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2041)).

### Fixed

- **Sign-in:** SSO sign-up gets a 15-minute token window and recovers if it expires ([#2047](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2047)).

## [0.2.22] - 2026-07-02

After you update, the next launch tells you what changed. This file became the
public record of every release, and CI refuses a version without an entry.

**2 Total Changes** | 2 Added

### Added

- **Desktop:** A "What's new" dialog covers every version since the one you had. It shows once and works offline ([#2034](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2034)).
- **Desktop:** This changelog is the canonical public record, and CI refuses a release without its entry ([#2034](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2034)).

## [0.2.21] - 2026-07-02

Windows verifies an update's signature before it installs, and public releases
carry build provenance you can check. Pinning works again, and scroll stays
where you left it.

**10 Total Changes** | 1 Added | 1 Changed | 7 Fixed | 1 Security

### Added

- **Billing:** Avatar, banner, and server-icon size limits scale with your plan ([#2010](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2010)).

### Changed

- **Operations:** Tooling, CI, and documentation upkeep ([#2016](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2016), [#2017](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2017), [#2019](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2019), [#2025](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2025)).

### Fixed

- **Messages:** Server message pinning works again, and pinned media stays in its panel ([#2011](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2011)).
- **Messages:** Switching channels quickly no longer snaps you to a stale position ([#2008](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2008)).
- **Notifications:** DM and notification previews say "Photo" instead of a placeholder ([#2015](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2015)).
- **Messages:** The composer menu renders above the placeholder text ([#2014](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2014)).
- **Server:** The client no longer makes permission checks it was never entitled to make ([#1990](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1990), [#2009](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2009)).
- **Desktop:** UI and app update checks share one path ([#2013](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2013)).
- **Sign-in:** The suggested identity at sign-up no longer carries a stray "@concordvoice.chat" suffix ([#2018](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2018)).

### Security

- **Desktop:** Windows checks the code signature of each update against the expected publisher ([#2023](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/2023)).

## [0.2.20] - 2026-06-30

Self-hosted servers get every feature with no plan limits. The licence, privacy
policy, and terms are one click away in About.

**1 Total Changes** | 1 Added

### Added

- **Settings:** Settings ▸ About shows the licence, terms, and other notices ([#1987](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1987)).

## [0.2.19] - 2026-06-30

You can sign in to a Concord Voice server that you run yourself. A client stuck
on an old interface can recover without a reinstall.

**2 Total Changes** | 1 Added | 1 Fixed

### Added

- **Self-hosting:** Desktop sign-in can route to an operator-run server ([#1982](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1982)).

### Fixed

- **Desktop:** The app checks the public release feed for updates, so a stranded client can recover ([#1984](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1984)).

## [0.2.18] - 2026-06-29

Certificate pinning is back on for connections to Concord Voice servers.

**1 Total Changes** | 1 Security

### Security

- **Desktop:** Certificate pinning for connections to Concord services is restored after it lapsed ([#1983](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1983)).

## [0.2.17] - 2026-06-29

You can react to DMs with emoji. The app connects reliably at launch, and a
certificate rotation no longer locks you out.

**2 Total Changes** | 2 Fixed

### Fixed

- **Chat:** A race in the WebSocket sign-in handshake no longer leaves you disconnected after launch ([#1978](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1978)).
- **Desktop:** The client trusts the rotated API certificate pin ([#1980](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1980)).

## [0.2.16] - 2026-06-29

You choose how much a notification shows on screen. Custom themes are free, and
opening DMs no longer interrupts your call.

**4 Total Changes** | 2 Added | 2 Fixed

### Added

- **Notifications:** A setting controls how much message content desktop notifications show ([#1970](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1970)).
- **Appearance:** Custom themes are free for everyone ([#1974](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1974)).

### Fixed

- **Voice:** Call audio keeps playing when you open DMs ([#1972](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1972)).
- **Desktop:** macOS relaunches after an update installs ([#1973](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1973)).

## [0.2.15] - 2026-06-29

Moderators can time a member out instead of removing them. Passkey registration
is stricter, and erasing your account revokes the session that asked for it.

**2 Total Changes** | 2 Added

### Added

- **Servers:** Moderators can time a member out for a set duration ([#1967](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1967)).
- **Desktop:** On first launch outside /Applications, macOS offers to move the app there ([#1966](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1966)).

## [0.2.14] - 2026-06-28

A voice channel can set one audio quality for everyone in it. Usernames are
case-insensitive everywhere, and self-hosted certificate failures are reported.

**5 Total Changes** | 2 Added | 1 Changed | 1 Fixed | 1 Security

### Added

- **Voice:** A channel can set one audio quality tier for every member, bounded by the server's tier ([#1946](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1946)).
- **Video:** Settings ▸ Audio & Video has SVC and simulcast toggles ([#1929](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1929)).

### Changed

- **Settings:** My Profile moved into Settings ▸ Account, and the SSO controls were polished ([#1930](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1930), [#1951](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1951)).

### Fixed

- **Notifications:** Notification settings match the macOS permission state ([#1960](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1960)).

### Security

- **Sign-in:** Email MFA setup is hardened for production ([#1961](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1961)).

## [0.2.13] - 2026-06-28

Invite bubbles name the person who invited you. Linux updates are verified
before they install, and the signed offline interface cache is live.

**4 Total Changes** | 2 Fixed | 2 Security

### Fixed

- **Invites:** Invite bubbles name the person who sent the invite ([#1909](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1909)).
- **Settings:** System Permissions settings are easier to find and understand ([#1910](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1910)).

### Security

- **Desktop:** Linux AppImage, deb, and rpm updates carry Ed25519 signatures, and an unverified update does not install ([#1923](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1923)).
- **Desktop:** The signed offline UI cache is live and verified before it runs ([#1907](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1907), [#1908](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1908)).

## [0.2.12] - 2026-06-27

Your camera and screen share stay live when the call switches video quality
layers.

**3 Total Changes** | 1 Changed | 2 Fixed

### Changed

- **Operations:** Engineering write-ups, storage-config groundwork, and static-analysis cleanup ([#1900](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1900), [#1901](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1901), [#1906](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1906)).

### Fixed

- **Video:** Camera and screen share stay live when video layers switch ([#1903](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1903)).
- **Accounts:** Age-verification status survives a reload ([#1904](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1904)).

## [0.2.11] - 2026-06-26

Hardware video encoding is offered only when your graphics hardware supports
it.

**1 Total Changes** | 1 Fixed

### Fixed

- **Video:** Hardware encoding uses only codecs your GPU accelerates ([#1879](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1879)).

## [0.2.10] - 2026-06-26

You can run your own Concord Voice instance. AV1 video no longer goes black in
encrypted calls.

**1 Total Changes** | 1 Fixed

### Fixed

- **Video:** AV1 video decrypts reliably in encrypted calls (frame crypto v4) ([#1896](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1896)).

## [0.2.9] - 2026-06-24

Video no longer goes black after a key rotates mid-call, and the offline
interface cache is signed.

**3 Total Changes** | 1 Added | 1 Fixed | 1 Security

### Added

- **Desktop:** The app keeps a signed last-known-good copy of the interface ([#1880](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1880)).

### Fixed

- **Video:** Video frames carry their key version, so video survives a mid-call key rotation ([#1885](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1885)).

### Security

- **Desktop:** Packaged builds accept only the official API address or a verified self-hosted server ([#1882](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1882)).

## [0.2.8] - 2026-06-24

Audio devices switch mid-call, DM calls open with sound, and encrypted video
keeps up with layered streams. Older DM attachments decrypt again.

**7 Total Changes** | 7 Fixed

### Fixed

- **Desktop:** The client retries the latest UI after a cold-start network problem, and session-only sign-in survives a reload ([#1872](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1872)).
- **Video:** Encrypted video stays in sync with layered and simulcast streams ([#1865](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1865)).
- **Voice:** You can switch audio devices mid-call ([#1866](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1866)).
- **Voice:** DM calls open the call view and play remote audio ([#1876](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1876)).
- **Messages:** Older DM attachments decrypt correctly ([#1867](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1867)).
- **Presence:** Your DM list shows accurate online status ([#1874](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1874)).
- **Messages:** Enlarged images are centered ([#1868](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1868)).

## [0.2.7] - 2026-06-23

> Versions 0.2.4 to 0.2.6 never shipped. Everything they carried ships here.

Images open in a lightbox, and invite links can be public. Camera quality adapts
in group calls, and video recovers once a key catches up.

**8 Total Changes** | 3 Added | 1 Changed | 4 Fixed

### Added

- **Messages:** Click an image to see it full size, zoom, and save it ([#1813](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1813)).
- **Invites:** Public invite links open a landing page ([#1821](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1821)).
- **Video:** SVC-first camera layers send each viewer the resolution they need ([#1831](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1831)).

### Changed

- **Dependencies:** Electron 42.4.1, mediasoup 3.20.9, and release-pipeline upkeep.

### Fixed

- **Video:** Encrypted video recovers after a key epoch desync ([#1784](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1784)).
- **Voice:** Output device changes apply mid-call ([#1823](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1823)).
- **Messages:** A batch of chat and UI fixes for DMs, mentions, lists, code, menus, and voice frames ([#1798](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1798) to [#1836](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1836)).
- **Desktop:** Linux packages launch reliably, show menu icons, and keep RPM sandbox permissions ([#1801](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1801), [#1825](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1825), [#1863](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1863)).

## [0.2.3] - 2026-06-22

The composer shows how many characters you have left and keeps what you typed
when you go over.

**2 Total Changes** | 1 Added | 1 Changed

### Added

- **Messages:** A live character counter flags over-limit text before you send ([#1709](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1709)).

### Changed

- **Operations:** Build, scanning, and documentation upkeep ([#1780](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1780), [#1781](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1781), [#1764](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1764), [#1783](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1783)).

## [0.2.2] - 2026-06-22

Premium features show what they unlock and can be redeemed with a code. Voice
crackle is fixed, and the app reconnects after a server deploy.

**7 Total Changes** | 4 Added | 1 Changed | 2 Fixed

### Added

- **Billing:** Premium lock badges, redemption codes, and server-enforced quality limits per plan ([#1724](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1724), [#1730](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1730), [#1737](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1737)).
- **Feedback:** A public Known Issues list is linked from the feedback dialog ([#1736](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1736), [#1769](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1769)).
- **Desktop:** Settings ▸ About has a "Load latest UI" button, and launch retries it ([#1779](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1779)).
- **GIFs:** New accounts load KLIPY GIFs automatically. Existing choices do not change ([#1774](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1774)).

### Changed

- **Operations:** Feedback triage, mirror fixes, and opt-in audio diagnostics ([#1731](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1731), [#1733](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1733), [#1762](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1762), [#1771](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1771), [#1772](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1772), [#1775](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1775), [#1776](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1776)).

### Fixed

- **Voice:** Small calls no longer clip or garble the first words of speech ([#1765](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1765), [#1777](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1777)).
- **Chat:** The app reconnects after a server deploy, and a sign-in blip keeps Remember Me ([#1770](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1770)).

---

## [0.2.1] - 2026-06-20

> Patch release. v0.2.0-Beta shipped the macOS client as a `.zip` only. This
> release attaches the signed and notarized `.dmg` installer as well.

Friend categories arrive: group your DMs with your own emoji and colors. The
grouping is encrypted with your key, so the server cannot read it.

**2 Total Changes** | 1 Added | 1 Fixed

### Added

- **Friends:** Friend categories group your DMs, encrypted with your key ([#1704](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1704)).

### Fixed

- **Desktop:** Releases attach the macOS `.dmg` installer as `ConcordVoice-<version>-macos-<arch>.dmg`. Auto-update stays on the `.zip` ([#1722](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1722)).

## [0.2.0-Beta] - 2026-06-20

> Release-level rollup of Phase 2A and Phase 2B. Per-revision detail is in the
> 0.1.12 to 0.1.18 entries below.

The Beta release. Sign in with Google or Apple, add two-step verification or a
passkey, and recover a locked account. Roles and permissions arrive with GIFs,
server moderation, and end-to-end encrypted attachments.

**71 Total Changes** | 30 Added | 7 Changed | 2 Removed | 26 Fixed | 6 Security

### Added

- **Sign-in:** Google sign-in and registration ([#808](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/808)).
- **Sign-in:** Sign in with Apple, aware of Apple's private relay ([#824](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/824)).
- **Accounts:** Zero-knowledge account key recovery ([#328](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/328)).
- **Servers:** Role- and server-based access control with audit logging ([#242](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/242), [#548](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/548)).
- **Servers:** Server ownership transfer with MFA, email confirmation, and reversal tokens ([#351](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/351)).
- **Sign-in:** Email verification on registration, later sent through Resend ([#273](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/273)).
- **Sign-in:** Registrations stay pending for 15 minutes until verified ([#688](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/688)).
- **Messages:** Reactions, replies, pinning, encrypted search, attachments, drafts, notifications, shortcuts, group DMs, and extended Markdown ([#459](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/459), [#463](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/463), [#465](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/465), [#468](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/468), [#470](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/470), [#477](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/477), [#478](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/478), [#479](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/479), [#472](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/472), [#711](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/711)).
- **GIFs:** KLIPY GIF search and picker through a privacy proxy ([#557](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/557)).
- **Notifications:** @mention routing in encrypted channels without decryption ([#310](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/310)).
- **Encryption:** DM key-epoch enforcement and revocation ([#298](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/298)).
- **Encryption:** Channel keys rotate when a member is removed.
- **Desktop:** Auto-updater with rollback, splash screen, progress, and error states ([#155](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/155)).
- **Desktop:** Server-proxied desktop updates with no per-client telemetry ([#264](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/264)).
- **Desktop:** Hot-update SPA pipeline with a bundle-hash deploy contract ([#429](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/429), [#773](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/773)).
- **Desktop:** The desktop falls back to the bundled SPA when a hot update fails ([#831](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/831), [#832](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/832), [#835](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/835)).
- **Chat:** WebSocket reconnect race fix and subscribe-barrier protocol ([#769](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/769)).
- **Server:** Public media proxy for public assets ([#570](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/570)).
- **Sign-in:** Token theft detection binds sessions to machine ID and IP ([#89](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/89), [#702](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/702)).
- **Sign-in:** The main process refreshes the access token before expiry ([#329](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/329)).
- **Appearance:** Per-user profile theming, profile cards, and avatar theming ([#251](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/251), [#252](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/252)).
- **Appearance:** Image crop editors for profile and server images ([#357](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/357)).
- **Accounts:** Username rules, period support, and a yearly change cooldown ([#330](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/330)).
- **Desktop:** OS-level permission management ([#321](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/321)).
- **Friends:** Friend requests with accept and decline ([#203](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/203)).
- **Notifications:** Notification sounds, per-category volumes, and looping DM call sounds ([#375](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/375), [#394](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/394), [#743](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/743), [#554](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/554)).
- **Desktop:** A Developer Mode setting enables DevTools in Alpha and Beta builds ([#567](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/567)).
- **Desktop:** macOS builds are signed and notarized ([#641](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/641)).
- **Desktop:** Windows `Setup.exe` is signed ([#649](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/649)).
- **Operations:** GitHub Actions CI with tests, coverage, SonarQube, and Semgrep ([#128](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/128), [#130](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/130), [#457](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/457)).

### Changed

- **Dependencies:** React 19.2.4, react-router-dom 7.13.1, Zustand 5.0.12, ESLint 10 flat config, and Vite 8.0.0 ([#181](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/181), [#182](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/182), [#183](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/183), [#184](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/184), [#185](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/185), [#186](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/186), [#287](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/287)).
- **Dependencies:** Go 1.26.1 with `govulncheck` ([#193](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/193)).
- **Dependencies:** Electron 41, mediasoup 3.19.18, mediasoup-client 3.18.7, and TypeScript 6.0.2.
- **Encryption:** The client derives the password key with Argon2id instead of PBKDF2 ([#117](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/117)).
- **Operations:** macOS notarization uses an App Store Connect API key ([#826](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/826)).
- **Operations:** Lower cognitive complexity across Go handlers and TypeScript code ([#418](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/418), [#419](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/419), [#498](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/498), [#505](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/505), [#550](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/550) to [#553](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/553)).
- **Operations:** Documentation audit for the Beta release gate ([#214](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/214), [#823](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/823)).

### Removed

- **Operations:** Sentry telemetry removed from all three services, and its MCP config removed ([#770](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/770), [#780](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/780), [#793](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/793), [#796](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/796), [#838](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/838)).
- **Desktop:** The deprecated `WebSocketMessage` type alias. `WebSocketEvent` is the canonical name ([#1185](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/1185), [#1184](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1184)).

### Fixed

- **Encryption:** Channel-key OperationError reports a structured diagnostic ([#765](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/765)).
- **Encryption:** WebRTC BUNDLE no longer misroutes encrypted voice and video between consumers ([#291](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/291), [#292](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/292), [#293](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/293)).
- **Encryption:** Media encryption moved from Insertable Streams to RTCRtpScriptTransform ([#355](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/355)).
- **Encryption:** A session-scoped cache stops the key request flood ([#241](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/241)).
- **Encryption:** Frame decryption recovers, and CSK rotation is hardened ([#232](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/232), [#284](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/284)).
- **Encryption:** DM key epochs, presence sync, and key distribution are fixed ([#298](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/298)).
- **Messages:** Replied-to messages decrypt on REST fetch ([#542](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/542)).
- **Messages:** DM threads update their preview and order in real time ([#541](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/541)).
- **Messages:** Message editing works in encrypted channels and DMs ([#220](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/220)).
- **Voice:** Black-screen recovery, codec selection, screen-share audio, and audio that persists across navigation ([#198](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/198), [#227](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/227), [#295](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/295), [#299](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/299), [#396](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/396)).
- **Chat:** A lost connection reconnects the WebSocket instead of reloading the page ([#194](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/194), [#439](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/439)).
- **Presence:** You no longer show as Offline while connected ([#1535](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1535)).
- **Voice:** The PiP window loads the SPA route ([#815](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/815)).
- **Voice:** PiP signaling and local user identification are fixed ([#415](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/415)).
- **Desktop:** Login on the bundled SPA fallback uses the `app://` scheme ([#832](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/832)).
- **Sign-in:** The `/mfa/verify` response parses `access_token` ([#814](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/814)).
- **Desktop:** The updater trust path is hardened on macOS, Windows, and CI ([#655](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/655)).
- **Operations:** CI verifies ASAR integrity ([#686](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/686)).
- **Desktop:** The preload script is bundled with esbuild for the sandbox ([#678](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/678)).
- **GIFs:** The KLIPY media proxy no longer returns 401, and its routes sit under `/gifs` ([#687](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/687), [#580](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/580)).
- **GIFs:** KLIPY GIFs render on every decrypt path ([#566](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/566)).
- **Desktop:** Escape closes only the top modal ([#480](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/480)).
- **Messages:** Server role styling no longer affects DMs ([#543](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/543)).
- **Accessibility:** Semantic HTML, keyboard navigation, and ARIA pass ([#380](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/380), [#427](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/427), [#482](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/482)).
- **Messages:** A Markdown syntax help dialog and help icon ([#748](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/748)).
- **Operations:** Beacon verification, the `/spa/` nginx route, and a defensive sentinel ([#766](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/766)).

### Security

- **Desktop:** Main-process logs no longer pass raw `Error` objects ([#714](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/714)).
- **Sign-in:** Ten token-suffix leaks are removed from the token manager ([#704](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/704)).
- **Desktop:** Passive navigation allows only `https:`. Clicked links still allow `http:`, `https:`, and `mailto:` ([#774](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/774)).
- **Desktop:** The updater pins the TLS certificate for `api.concordvoice.chat` ([#719](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/719)).
- **Server:** CORS rejects null or empty origins and validates custom headers ([#259](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/259)).
- **Dependencies:** npm overrides fix transitive vulnerabilities ([#289](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/289), [#314](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/314)).

**Known issues** (not counted as changes):

- The "No Internet" Retry button can stay stuck after the network returns. Quit and relaunch ([#817](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/817)).
- Chat Markdown has heading size, code block, and spacing errors ([#807](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/807)).
- The Pinned Messages panel drops media and shows GIFs as raw text ([#805](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/805)).
- The Member List "+ Add Role" dropdown is clipped inside its card ([#799](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/799)).
- The profile editor can lose unsaved edits when your user record refreshes ([#707](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/707)).

**Upgrading from v0.1.0-Alpha** (not counted as changes):

- No end-user breaking changes. New features are additive.
- The client re-wraps legacy PBKDF2 keys with Argon2id at next login (migration 000034) ([#117](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/117)).
- Passive navigation allows only `https:` ([#774](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/774), [#1172](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1172)).

---

## [0.1.41] - 2026-05-20

Windows and Linux get native window buttons, and the app gets a branded title
bar. You can now choose what the close and minimize buttons do.

**7 Total Changes** | 4 Added | 3 Changed

### Added

- **Desktop:** Windows and Linux show native close, minimize, and maximize buttons. macOS keeps its traffic lights ([#806](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/806)).
- **Desktop:** A branded title bar shows the app name, the version, and the active SPA build, and updates when the SPA updates.
- **Desktop:** The window remembers its size, position, and maximized state, and checks the saved position against your current displays.
- **Desktop:** Settings ▸ Appearance ▸ Client Behavior lets you send the close and minimize buttons to the tray, the taskbar or dock, or quit. Invalid combinations are greyed out with a reason. The tray icon itself ships with ([#1099](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/1099)).

### Changed

- **Desktop:** Four new window IPC channels and one SPA version event. Each handler validates its input.
- **Desktop:** Picture-in-picture windows no longer draw an OS shadow on macOS.
- **Appearance:** The Windows and Linux title bar follows your theme, including the system light or dark setting.

---

## [0.1.40] - 2026-05-20

v0.1.39 never published because the Linux build failed. This release carries
all of v0.1.39 plus the Linux build fix.

**2 Total Changes** | 1 Changed | 1 Fixed

### Fixed

- **Desktop:** Linux builds package again. A display-name change had renamed the Linux binary to one with a space, so the packager could not find it. Linux keeps `concord-voice`, and macOS and Windows keep "Concord Voice".

### Changed

- **Desktop:** The packaging test checks the binary name per platform.

---

## [0.1.39] - 2026-05-20

The release workflow publishes again after it skipped every release since
v0.1.34. This release also carries the unshipped v0.1.36 to v0.1.38 changes.

**7 Total Changes** | 5 Changed | 2 Fixed

### Changed

- **Desktop:** The product name is "Concord Voice" everywhere, including the Dock, the Windows registry, and the Linux desktop entry.
- **Desktop:** The company name is "Concord Voice LLC" in the license and About screen.
- **Notifications:** You can mute messages and voice separately for each server and DM ([#985](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/985), [#84](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/84)).
- **Messages:** The server no longer sends an `is_encrypted` field, because every room is encrypted. WebSocket messages without `key_version` 1 or higher are refused with close code 4400 ([#1042](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1042), [#201](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/201)).
- **Messages:** The desktop no longer reads `is_encrypted` ([#1031](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1031)).

### Fixed

- **Desktop:** The release workflow no longer skips publishing on a push to main.
- **Desktop:** The first WebSocket connection drop no longer logs noise, and the auth ticket no longer shows in the console ([#1046](https://github.com/Concord-Voice/Concord-Voice-Alpha/pull/1046)).

---

## [0.1.18] - 2026-04-09

The desktop reports crashes and errors, and scrubs private data before it
sends them.

**1 Total Changes** | 1 Added

### Added

- **Desktop:** Error tracking for the main and renderer processes. It fails closed and drops key material, personal data, and console logs before it sends a report ([#586](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/586)).

---

## [0.1.16] - 2026-04-08

Public images load without sign-in, and a quality pass fixes many small bugs.

**3 Total Changes** | 1 Added | 2 Fixed

### Added

- **Servers:** Public images load without sign-in ([#570](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/570)).

### Fixed

- **Appearance:** Avatars keep a fixed 40 by 40 pixel size, so the layout no longer shifts ([#570](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/570)).
- **Desktop:** A broad sweep fixes app, server, and infrastructure bugs ([#571](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/571)).

---

## [0.1.15] - 2026-04-07

GIF search arrives, and the server fetches GIFs for you so the GIF provider
never sees your address.

**9 Total Changes** | 2 Added | 1 Changed | 6 Fixed

### Added

- **GIFs:** GIF search and a GIF picker. The server fetches GIFs on your behalf, and the About screen credits the provider ([#483](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/483), [#557](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/557)).
- **Desktop:** Alpha builds have a Developer Mode switch that opens DevTools ([#567](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/567)).

### Changed

- **Dependencies:** Routine updates to build, test, and sign-in libraries ([#559](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/559), [#560](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/560), [#561](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/561), [#564](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/564), [#565](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/565)).

### Fixed

- **Desktop:** Windows builds work again ([#569](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/569)).
- **Messages:** Chat messages, GIFs, image crops, and SPA updates display correctly ([#566](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/566)).
- **GIFs:** The GIF provider logo follows your theme.
- **GIFs:** GIFs decrypt in history as well as in live chat, and every image size loads.
- **Desktop:** The SPA keeps its strict content security policy on every response.
- **GIFs:** The GIF picker and its settings work with a keyboard and screen reader.

---

## [0.1.14] - 2026-04-06

Server roles now control the right-click moderation actions. Voice code is
split into smaller parts.

**2 Total Changes** | 1 Changed | 1 Fixed

### Changed

- **Voice:** Voice settings, the voice service, encryption helpers, and codec choice are split into smaller parts ([#550](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/550), [#551](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/551), [#552](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/552), [#553](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/553)).

### Fixed

- **Servers:** Right-click kick, ban, and mute follow your server role ([#548](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/548)).

---

## [0.1.13] - 2026-04-04

Chat gets reactions, replies, pins, search, attachments, and group DMs.
Servers can mute and deafen members, and the voice server enforces it.

**25 Total Changes** | 13 Added | 5 Changed | 7 Fixed

### Added

- **Voice:** Server mute and deafen, enforced by the voice server ([#488](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/488)).
- **Messages:** Emoji reactions that sync live ([#169](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/169), [#459](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/459)).
- **Messages:** Replies that quote the original message ([#170](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/170), [#463](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/463)).
- **Messages:** Pinned messages with a pin list for each channel ([#171](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/171), [#465](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/465)).
- **Messages:** Encrypted search that decrypts and searches history on your device ([#172](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/172), [#468](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/468)).
- **Messages:** File and image attachments with preview and download ([#178](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/178), [#470](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/470)).
- **Messages:** Group DMs with admin controls ([#208](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/208)).
- **Messages:** Unsent drafts are saved for each channel ([#174](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/174), [#477](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/477)).
- **Notifications:** Desktop notifications for mentions and new DMs ([#175](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/175), [#478](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/478)).
- **Desktop:** Configurable keyboard shortcuts with a help overlay ([#176](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/176), [#479](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/479)).
- **Desktop:** One right-click menu across the app, with copy and role assignment ([#446](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/446)).
- **Desktop:** The SPA can update without a new desktop release ([#429](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/429)).
- **Development:** Shared chat logic for fetch, paging, decryption, and send ([#545](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/545)).

### Changed

- **Messages:** The message component is split into smaller parts ([#451](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/451)).
- **Messages:** The DM list updates live with the latest message ([#541](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/541)).
- **Dependencies:** TypeScript 6, ESLint 10, mediasoup, Electron, and other updates ([#411](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/411), [#414](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/414), [#511](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/511), [#528](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/528), [#529](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/529), [#532](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/532), [#536](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/536), [#538](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/538), [#539](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/539)).
- **Development:** Server and app code is simpler to read ([#418](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/418), [#419](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/419), [#498](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/498)).
- **Desktop:** Modals share one set of panels ([#365](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/365), [#481](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/481)).

### Fixed

- **Messages:** Replied-to messages decrypt when history loads, not only live ([#542](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/542)).
- **Messages:** Server role colors no longer appear in DMs ([#543](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/543)).
- **Servers:** Assigning a role from the right-click menu reports failures ([#447](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/447)).
- **Desktop:** Escape closes only the top modal ([#480](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/480)).
- **Video:** Video fills the voice area ([#443](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/443)).
- **Desktop:** A lost connection reconnects without a page reload ([#194](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/194), [#439](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/439)).
- **Accessibility:** Semantic markup, keyboard navigation, and screen-reader labels across the app ([#380](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/380), [#427](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/427)).

---

## [0.1.12] - 2026-03-27

Accounts get two-factor sign-in, security keys, and email verification.
Servers get roles and permissions, and the desktop updates itself.

**31 Total Changes** | 13 Added | 6 Changed | 10 Fixed | 2 Security

### Added

- **Accounts:** Two-factor sign-in with authenticator apps, security keys, backup codes, recovery contacts, and trusted devices ([#89](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/89)).
- **Servers:** Roles and permissions with an audit log ([#82](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/82)).
- **Accounts:** Email verification at sign-up ([#269](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/269)).
- **Desktop:** Automatic updates with rollback, a splash screen, and progress ([#155](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/155), [#381](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/381), [#387](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/387)).
- **Accounts:** A stolen sign-in token is revoked when it appears on another device or address ([#89](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/89)).
- **Accounts:** Sign-in tokens refresh before they expire ([#240](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/240), [#254](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/254)).
- **Messages:** Removing a member rotates the channel key ([#96](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/96)).
- **Messages:** Revoked DM keys are refused on the live connection ([#122](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/122)).
- **Messages:** Mentions reach people without the server reading the message ([#118](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/118)).
- **Desktop:** The app asks for OS permissions and respects them ([#197](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/197)).
- **Voice:** A self-hosted relay helps calls connect through strict networks ([#124](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/124)).
- **Development:** CI runs tests, coverage, and code quality checks in parallel ([#128](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/128), [#130](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/130)).
- **Desktop:** Install and update steps are logged to a file ([#383](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/383)).

### Changed

- **Dependencies:** React 19, React Router 7, Zustand 5, Vite 8, Go 1.26, Electron 41, and mediasoup 3.19 ([#181](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/181), [#182](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/182), [#183](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/183), [#287](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/287), [#193](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/193)).
- **Development:** ESLint 10 flat config and Redis client 5 ([#184](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/184), [#185](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/185), [#186](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/186), [#187](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/187)).
- **Messages:** Encryption keys are derived with Argon2id instead of PBKDF2 ([#117](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/117)).
- **Messages:** Shared message fetch, decrypt, and paging logic ([#177](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/177)).
- **Desktop:** The app is named "Concord Voice" on every platform, with the correct version, icon, and publisher ([#385](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/385), [#386](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/386)).
- **Desktop:** The updater no longer shares files with other Electron apps ([#382](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/382)).

### Fixed

- **Voice:** Encrypted voice and video no longer mix up streams ([#291](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/291)).
- **Voice:** The microphone works in encrypted voice on macOS ([#295](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/295)).
- **Video:** Codec choice and screen-share sound work ([#299](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/299)).
- **Voice:** Audio continues when you move to another view ([#396](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/396)).
- **Video:** Black screens and missing audio in calls are fixed ([#227](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/227)).
- **Messages:** Edits save ([#161](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/161)).
- **Appearance:** Profiles use the owner's color scheme ([#165](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/165)).
- **Desktop:** Clicking a popover's button again closes it ([#167](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/167)).
- **Screen share:** Screen sharing uses your video settings ([#198](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/198)).
- **Servers:** Changing a role no longer crashes the app ([#249](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/249)).

### Security

- **Operations:** The server refuses empty or null origins and checks custom headers ([#259](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/259)).
- **Dependencies:** Vulnerable indirect packages are pinned to fixed versions ([#289](https://github.com/Concord-Voice/Concord-Voice-Alpha/issues/289)).

---

## [0.1.0-alpha] - 2026-03-03

The first alpha: encrypted accounts, servers and text chat, voice and video,
and the desktop app.

**3 Total Changes** | 3 Added

### Added

- **Accounts:** Sign-up, sign-in, sessions, Argon2id passwords, and rate limits, with end-to-end encryption using RSA-OAEP 4096 and AES-256-GCM.
- **Servers:** Servers and channels, live encrypted messaging, presence, 12 color schemes, and an OpenAPI 3.0 reference.
- **Voice:** Voice, video, and screen sharing with 7 audio quality tiers, VP9, AV1, VP8, and H.264, channel categories, DMs, an emoji picker, a theme builder, and a mic test.
