# Desktop architecture

Concord Voice Desktop connects Windows, macOS, and Linux computers to CVNet or a self-hosted service. A service can contain several community servers. Each service has its own sign-in, connections to the backend, and encryption keys.

## From the window to the network

| Component | What it owns |
| --- | --- |
| [Electron main process](../desktop/src/main/main.ts) | Creates the shell window, manages credentials, checks permissions, and installs updates. |
| [Connection views](../desktop/src/main/shellWindow.ts) | Each service gets a separate `WebContentsView` inside one `BaseWindow`. The main process selects the foreground view. |
| [Preload bridge](../desktop/src/preload/preload.ts) | Exposes named operations through `window.electron`. Main-process handlers check which frame and connection made each request. |
| [React renderer](../desktop/src/renderer) | Draws the interface, handles interaction, and owns the chat, call, and settings state for its connection. |
| [Audio capture utility](../desktop/src/main/audiocapChild.ts) | Loads the native application-audio module in a separate process on supported systems. |

The [API client](../desktop/src/renderer/services/system/apiClient.ts) sends requests to the control plane. A separate [WebSocket](../desktop/src/renderer/services/messaging/websocketService.ts) carries chat and live events. The [voice service](../desktop/src/renderer/services/voice/voiceService.ts) uses Socket.IO for signaling and WebRTC for media.

The renderer runs in Chromium's sandbox with context isolation. It has no Node.js access. The main process binds each view to a connection before it grants access to native operations. See [the window configuration](../desktop/src/main/browserWindowConfig.ts) and [IPC sender checks](../desktop/src/main/ipc/connectionSender.ts).

## Connect and restore a session

CVNet uses the default Electron session. A self-hosted service gets its own browser storage, cookies, and cache. Its profile directory uses a hash of its normalized origin. The registry allows four live connections, including CVNet. See [the session setup](../desktop/src/main/connectionSession.ts) and [connection limit](../desktop/src/main/connectionRegistry.ts).

1. The user enters the self-hosted service address and optional port (defaults to `443`).
2. The main process normalizes the endpoint, checks SSRF/egress policy, and probes `GET /api/v1/service/descriptor` (falling back to `/api/v1/client/config` + `/api/v1/server/capabilities` only on HTTP `404`/`405`/`501`) under IPC contract v51 (`SPA_MIN_CONTRACT` is also `51`).
3. If the shell asks for approval, the user confirms the connection.
4. It checks compatibility floors (`protocolVersion`, `minDesktopVersion`, `minIpcContract`, `minSpaVersion`) per service and verifies any pinned `service.id` in `self-hosted-approvals.json` v2 before opening or restoring the view.
5. The shell opens the service view. The user signs in there.

The shell records connections in `connections.json`. On startup, it checks each saved entry against the approved services before it restores a view. The file records connection choices and contains no passwords or tokens. See [the connection flow](../desktop/src/main/ipc/connection.ts) and [restore rules](self-hosted-client.md).

The main process holds the refresh token. The renderer receives a short-lived access token and keeps it in memory.

With Remember Me, the main process uses Electron's OS-backed encryption before it writes credentials to the profile. If secure storage is unavailable, the refresh token stays in memory. Linux requires a working keyring for persistence. See [the token manager](../desktop/src/main/tokenManager.ts) and [storage checks](../desktop/src/main/secureStorage.ts).

## Messages, keys, and search

The renderer derives a wrapping key from the user's password with Argon2id. A separate derivation protects synced preferences. The renderer unwraps the account private key when it needs a channel key. RSA-OAEP with 4096-bit keys protects each recipient's copy of the channel key. See [the key lifecycle](../desktop/src/renderer/services/e2ee/e2eeService.ts) and [cryptographic operations](../desktop/src/renderer/utils/crypto/crypto.ts).

When the user sends a message, the chat view shows a local copy with a temporary ID. The renderer encrypts the body with AES-256-GCM. It sends the ciphertext and key version over the WebSocket. The client uses a nonce to match the delivered message to its local copy. Direct messages use the same encryption service. See [the channel sender](../desktop/src/renderer/hooks/messaging/useMessaging.ts) and [direct message sender](../desktop/src/renderer/services/messaging/dmMessageSender.ts).

The upload path encrypts attachments before transfer and records the key version with the file. The renderer selects chunked uploads when the service advertises support. Otherwise, it uploads the encrypted file in one request. See [the attachment uploader](../desktop/src/renderer/hooks/messaging/useFileUpload.ts).

The renderer decrypts messages it can read and builds a MiniSearch index in memory. To search older history, it requests encrypted pages by channel or conversation. It decrypts each page locally and checks the search terms there.

Both a message limit and a memory budget bound the index. The server receives history requests. Search terms and result text stay on the device. See [the search index](../desktop/src/renderer/services/messaging/searchService.ts) and [history search](../desktop/src/renderer/services/messaging/searchChunk.ts).

Trusted-device recovery uses a separate P-384 ECDH key exchange between the devices. The client binds the recovery offer to its origin, account, and request context before it accepts the encrypted response. See [the recovery protocol](../desktop/src/renderer/utils/crypto/trustedDeviceRecovery.ts).

Direct-device link previews run through main-process guarded IPC (`linkPreview:fetch`, contract v41) with public-only DNS-pinned HTTPS fetches and zero renderer CSP loosening, keeping message URLs off Concord servers. The 4-state policy and domain exception lists use a purpose-tagged encrypted record (`link_preview_policy`) that is separate from the E2EE `PreferencesBlob`. When `features.linkPreviewPolicySync` is explicitly true, the renderer reads and conditionally writes that record through `/api/v1/users/me/link-preview-policy`; the server sees ciphertext only and sends `link_preview_policy_updated` with a version, so clients refetch rather than accept policy fields in an event. A missing record can import only a restricted legacy preference with both source versions checked in one transaction. Unknown capability, malformed data, decryption failure, or no verified choice remains Deny All. Password rotation includes this record as `sync_domains.link_preview_policy`; an older client that omits it is refused once a row exists, rather than leaving ciphertext under the old key.

## Collection pages and reactions

The renderer checks the connected server's `collectionPagesV1` capability. A paged refresh collects authorized rows in server order until the continuation is explicitly null. Channels and channel groups finish independently. Changes received during the refresh take precedence over older results. Revoked rows disappear immediately. A failed continuation cannot replace the list with a partial result.

After four pages of a channel, group, conversation or override list, the renderer pauses if more rows remain. **Continue loading** resumes at the saved cursor for up to four more pages. **Cancel** discards the staged rows and leaves the last complete view in place. The user can continue until the list is complete.

A group move sends the destination rank with the order revision from the complete list. If another user changed the order, refresh before moving again. A deferred DM preview means the latest message is available when the conversation opens. Its place in the list still reflects recent activity.

A reaction chip toggles your reaction. **View reactions** opens the same viewer from the message or its context menu. On a supporting server, opening the viewer shows counts and requests no names. Selecting an emoji requests its people. More emoji and more people use independent pages. Closing the viewer discards those people. Older servers retain legacy reads.

## Interface and accessibility

Each renderer keeps its own application state in Zustand stores. The React layout uses that state to show servers, channels, conversations, members, and calls. High Contrast changes the palette and focus rings. Reduce Animations limits motion. Supported shells apply interface scaling through the native page zoom bridge. See [the layout](../desktop/src/renderer/components/Layout/AppLayout.tsx), [stores](../desktop/src/renderer/stores), and [accessibility settings](../desktop/src/renderer/components/Settings/AccessibilitySection.tsx).

## Voice, video, and screen sharing

1. The client requests a voice join from the control plane for the channel or direct message.
2. The reply supplies media connection details and ICE servers for WebRTC.
3. The client joins the media room over Socket.IO and reads the router capabilities.
4. The mediasoup client creates transports to send local tracks and receive remote tracks.
5. The renderer attaches encryption and decryption transforms to the media streams.

A worker handles encoded frames. HKDF derives a sender key from the channel key and sender identity. AES-256-GCM protects the media payload before the media server forwards it. Room membership and stream routing still require server-side signaling. See [the voice service](../desktop/src/renderer/services/voice/voiceService.ts), [frame encryption](../desktop/src/renderer/services/e2ee/mediaEncryption.ts), and [worker](../desktop/src/renderer/workers/e2eeWorker.ts).

One connection at a time can hold the capture lease. If another connection owns the microphone, a native dialog lets the user keep the call or move it. Device tests also check the lease. On supported systems, the native audio utility sends samples from the selected application to the renderer through a dedicated port. The renderer turns those samples into a track for the screen share. See [the capture lease](../desktop/src/main/captureLease.ts), [native host](../desktop/src/main/audiocapHost.ts), and [audio bridge](../desktop/src/renderer/services/voice/screenAudioBridge.ts).

The renderer connects to the WebSocket with `?voice_roster_v2=1` so the control plane sends a single `voice_roster_snapshot` bootstrap followed by live `voice_state_update` and `dm_voice_state_update` deltas fenced by `(event_ts_us, rank)` inside `voiceStore` (48 Zustand stores total). Unclean drops retain soft-presence disconnect indicators across four voice surfaces (channel sidebar, DM and group DM lists/headers, pre-join `VoiceView` avatar roster, and in-call `ParticipantTile`). On client return, a non-interfering top-center [VoiceRejoinPrompt](../desktop/src/renderer/components/Voice/VoiceRejoinPrompt.tsx) portals into the active Settings `<dialog>` or `document.body` and gives the user a 10-second countdown (paused on focus or pending capture lease, bounded by server expiry) to rejoin or leave.

## Airspace directory and NSFW gating

Airspace is Concord's un-curated public server directory, served at `/app/airspace` via [AirspacePage](../desktop/src/renderer/components/Airspace/AirspacePage.tsx) and backed by [airspaceStore](../desktop/src/renderer/stores/directory/airspaceStore.ts). Servers opt in through [ServerDirectorySection](../desktop/src/renderer/components/Servers/ServerDirectorySection.tsx) in Server Settings, which manages listing metadata, permanent `@all` directory invites, invite rotation, and moderation delisting states.

NSFW content access enforces a fail-closed dual gate in [useCanAccessNsfw](../desktop/src/renderer/hooks/ui/useCanAccessNsfw.ts) combining durable 18+ age verification ([ageStatusStore](../desktop/src/renderer/stores/auth/ageStatusStore.ts)) with the server-synced `nsfw_access_enabled` preference in [privacyStore](../desktop/src/renderer/stores/ui/privacyStore.ts). Channels marked `is_nsfw` render [NsfwChannelGate](../desktop/src/renderer/components/Channels/NsfwChannelGate.tsx) across text and voice surfaces when gated, and Airspace hides NSFW servers and the NSFW filter toggle whenever the viewer is ineligible or opted out.

## Interface delivery and application updates

The installer includes a renderer. Self-hosted connections use that bundled interface. CVNet can load its web interface when the configured origin and IPC contract pass the shell's checks. On eligible temporary failures, the shell tries a verified local copy before it opens the bundled interface. A signed manifest and file hashes protect the cached copy. See [the renderer selection logic](../desktop/src/main/spaLoader.ts) and [cache verification](../desktop/src/main/spaCache).

A desktop application update can change Electron, the native modules, and the preload bridge. The Desktop release workflow builds unsigned artifacts. It attests to the origin of each artifact.

Release-Ops verifies, signs, and publishes the release. Windows checks the publisher chain. Linux checks a detached signature. macOS uses platform code signing and notarization. See [the release procedure](release.md) and [updater](../desktop/src/main/updater.ts).

High-risk releases use a two-layer staged-rollout gate: optional `stagingPercentage` in `latest*.yml` plus a mutable `rollout-policy.json` override (`rollout-policy` branch) evaluated against a strictly local cohort salt. A 60-second post-update stability window and local crash-loop blocklist protect binary rollouts without automatic telemetry, while a 30-minute local crash-loop guard falls back to the bundled renderer if the hosted remote SPA repeatedly crashes on startup. See [staged rollout](../desktop/src/main/stagedRollout.ts), [update safety](../desktop/src/main/updateSafety.ts), [SPA crash guard](../desktop/src/main/spaCrashGuard.ts), and [the staged-rollout playbook](runbooks/staged-rollout-playbook.md).

## Web client build

`npm run build:web` builds the same renderer for a browser and writes it to `desktop/dist/web`. Its page still shows the notice that Concord needs the desktop app, and nothing deploys it yet. The desktop build in `dist/renderer` is separate and never contains web files. Both builds share their plugins, aliases and chunk rules. See [the web config](../desktop/vite.web.config.ts) and [the shared pieces](../desktop/scripts/vite-shared.ts).

The build writes two files for the host. `_headers` carries the Content Security Policy and cache rules from [one source file](../desktop/scripts/web-headers.ts). `version.json` names the version and commit. The version takes its major and minor numbers from `desktop/package.json` and counts the first-parent commits of the commit it builds for the third, so the build needs full Git history. That number means something only for a commit on `main`. `npm run verify:web` checks the output for header changes, a version that does not match the checkout, files that the commit does not hold, source maps and [the size budget](../desktop/scripts/web-build-checks.ts). It does not check that the commit is on `main`.

Whoever serves `dist/web` must keep these rules:

- A missing file under `assets/` returns 404 with `Cache-Control: no-store`, never `index.html`. `_headers` rules match the URL, not the status, so the host needs its own rule for this. Keep `404.html` from the output: without it, some hosts answer every unknown path with `index.html` and status 200. After each deployment, request a missing asset and check the answer.
- The host applies `_headers` or sends the same headers itself, on the page and on every file under `assets/`. The page has no policy of its own, so a host that ignores the file serves no Content Security Policy. The media-encryption worker takes its policy from its own response. Cloudflare does not apply `_headers` to responses that Worker code makes, so a function that answers `assets/` must add the full set itself, which the desktop functions do not do. After each deployment, check the live policy on the page and on the `e2eeWorker` file.
- `dist/web` sits at the root of its host. The cache rules name root paths, so a host that uses a path prefix adds it to them.
- A new media host goes into `web-headers.ts` before a server hands it out. Otherwise the browser blocks voice.
- A deployment builds a commit on `main` from a clean checkout, and fails unless `git merge-base --is-ancestor HEAD origin/main` succeeds.

## Related guides

- [System guide for this revision](https://github.com/Concord-Voice/.github/blob/b34cc002e721b713df2d8bb729ff02699f733691/docs/architecture.md)
- [Current architecture overview](https://concordvoice.com/architecture/)
- [Desktop usage and settings](https://github.com/Concord-Voice/Desktop/wiki)
- [Self-hosted connection behavior](self-hosted-client.md)
- [Application audio capture design](adr/0043-per-process-screen-share-audio-capture.md)
