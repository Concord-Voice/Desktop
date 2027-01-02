import type {
  ConnectionId,
  Generation,
  GenerationReason,
  ServiceId,
} from '../shared/connectionIdentity';
import type { ServiceDescriptorSnapshot } from '../shared/serviceDescriptor';
import type {
  CompatibilityRefusalReason,
  CompatibilityRequiredFloors,
} from '../shared/serviceCompatibility';

/**
 * IPC Contract Version — the compatibility boundary between shell and renderer.
 *
 * This integer ONLY bumps when the IPC surface changes:
 * - New ipcMain.handle() channels added
 * - Existing channel signatures change
 * - Channels removed
 *
 * It does NOT bump for renderer-only changes (React components, CSS, services).
 *
 * The server's client config returns `spaIpcContract` — the minimum contract
 * version required by the remote SPA. If the shell's contract version is below
 * that, the shell falls back to its bundled SPA and triggers auto-update.
 *
 * History:
 * - v1: Initial contract (auth, clipboard, GPU, display, PiP, HW accel)
 * - v2: Auto-update channels (update:check/download/install/getAllowPrerelease/
 *        setAllowPrerelease), update events (available/not-available/progress/
 *        downloaded/error), app:getSystemInfo, app:getIpcContract
 * - v3: OS permission management channels (permission:checkAll, permission:check,
 *        permission:request, permission:openSettings), permission:changed event
 * - v4: Update safety (#383, #384): update:getLogPath handler,
 *        update:rollback event
 * - v5: Desktop notification support (#175): app:setBadgeCount,
 *        app:flashFrame, app:focusWindow handlers
 * - v6: Developer Mode toggle (TEMPORARY — remove before BETA):
 *        app:getDeveloperMode, app:setDeveloperMode handlers
 * - v7: Telemetry consent (#618): consent:getState, consent:setState
 *        handlers, consent:changed event. REMOVED in #757 along with the
 *        broader telemetry strip (sub-epic G #756) — these channels had zero
 *        renderer consumers after the consent surface was removed.
 * - v8: SPA self-heal (#753): spa:requestSelfHeal handler. Renderer signals
 *        chunk-load failures so main process can refetch /api/v1/client/config
 *        and reload via the existing resolveSpaSource() validators. See
 *        internal-reference
 * - v9: Bundled-SPA fallback observability (#830, deferred to #831):
 *        app:configFetchFailed event (main → renderer), emitted when
 *        spaLoader's resolveSpaSource() falls back to bundled for an
 *        unexpected reason (config fetch failed, network issue, spaUrl
 *        rejected, IPC contract mismatch). Renderer subscribes via
 *        SpaFallbackOverlay component and surfaces a dismissable banner.
 *        Server's spaIpcContract is NOT bumped to 9 — older v8 shells
 *        continue to work without the overlay, since webContents.send
 *        to a non-listening renderer is a harmless no-op.
 *        AMENDED by #2401 — see v20 below for the `kind` classification the
 *        payload gained. The "spaIpcContract is NOT bumped" note above is
 *        about the SERVER's required minimum and still holds; it is NOT a
 *        precedent against bumping this shell's own IPC_CONTRACT_VERSION,
 *        which #2401 does bump because the payload signature changed.
 * - v10: Forensic build-tag observability (#920 §5.13, #939):
 *        app:getBuildTag handler, returns the CI build tag baked into
 *        the packaged app at build time (via forge extraResource
 *        buildtag.json) or 'unknown' for local dev builds. Read-only;
 *        knowing the tag does not unlock any capability. Server's
 *        spaIpcContract is NOT bumped — the channel is additive, and no
 *        production renderer code currently consumes it. The surface
 *        is reserved for incident-response forensics where a deployed
 *        install needs runtime identification without filesystem access
 *        to the bundle source.
 * - v11: Client attestation token bridge (#677): attestation:get-token
 *        and attestation:clear-token handlers. Renderer reads the
 *        main-process-cached attestation token to attach as the
 *        X-Attestation-Token header on gated requests, and clears it
 *        after a 403 to force re-attestation. Server's spaIpcContract is
 *        NOT bumped — channels are additive and gated behind
 *        REQUIRE_CLIENT_ATTESTATION (default false).
 * - v12: updater:force-check handler (#677): renderer-triggered immediate
 *        update check, used by the attestation 403-retry path to pull a
 *        newer signed build when the server rejects the current client.
 *        Always uses the pinned generic feed (#719) — never honors a
 *        server-supplied URL. Server's spaIpcContract is NOT bumped —
 *        the channel is additive and gated behind REQUIRE_CLIENT_ATTESTATION
 *        (default false); older shells without it simply never call it.
 * - v13: Client-driven Apple SSO (#974): sso:appleSignIn handler (runs the
 *        full main-process Apple flow — PKCE, loopback, broker secret,
 *        Apple /auth/token, jose verification, /session POST) and the
 *        sso:appleCancel teardown channel. Server's spaIpcContract is NOT
 *        bumped — the channels are additive, and an older shell without
 *        them yields a clean renderer-side error (the legacy renderer-
 *        driven apple path no longer exists server-side; Callback 410s).
 * - v14: Client-driven Google SSO (#975): sso:googleSignIn handler (runs the
 *        full main-process Google flow — PKCE, loopback, Google /token with an
 *        embedded non-confidential client_secret, jose verification, /session
 *        POST) and the sso:googleCancel teardown channel. Server's spaIpcContract
 *        is NOT bumped — the channels are additive; the legacy renderer-driven
 *        google path no longer exists server-side (Callback route removed).
 * - v15: Window behavior controls (#806/#1099): window:setClientBehavior,
 *        window:quit, and window:setTitleBarOverlayColor.
 * - v16: Invite deep links (#1355): preload exposes onInviteReceived and main
 *        emits invite:received with a validated 8-character invite code only.
 * - v17: Self-hosted server discovery (#1618): selfHosted:probeServer handler
 *        validates a user-entered origin in the main process and probes
 *        /api/v1/client/config plus /api/v1/server/capabilities before the
 *        renderer may route auth storage to that origin.
 * - v18: Refresh ownership + session lineage (#2374): auth:refreshToken results
 *        and the auth:token-refreshed main-to-renderer event expose
 *        previousSessionId. auth:storeRefreshToken returns an opaque
 *        CredentialOwner; auth:clearTokensIfOwner and
 *        auth:storeE2EEKeysIfOwner provide main-process CAS operations for
 *        aborting stale login continuations without touching a successor.
 *        sso:appleSignIn and sso:googleSignIn accept an approved API origin;
 *        main stores the returned refresh credential and exposes only the
 *        access token, session ID, and opaque CredentialOwner to renderer.
 *        sso:completeRegistration and sso:completeLink keep the same custody
 *        boundary for the final first-user/link exchanges. Session restore
 *        exposes the owner-scoped pending-E2EE-unlock state so reload cannot
 *        enter the authenticated app before matching keys are available.
 * - v19: SSO MFA custody (#2424): the mfa_challenge sign-in result now carries
 *        the reserved CredentialOwner, and sso:completeMFA submits the MFA proof
 *        (TOTP code or WebAuthn assertion) in main, storing the resulting refresh
 *        credential under that owner and returning only the access token, session
 *        ID, and owner — extending the SSO refresh-token-never-in-renderer custody
 *        boundary to the MFA path.
 * - v20: SPA fallback diagnostic classification (#2401): the app:configFetchFailed
 *        payload gains an OPTIONAL `kind` ('unreachable' | 'rejected' | 'contract',
 *        SpaFallbackDiagnostic in shared/spaIpcTypes.ts) so the renderer can tell
 *        which of the six isUnexpectedBundled conditions fired. Only 'unreachable'
 *        is falsified by proof of reachability; 'rejected' (a refused spaUrl, incl.
 *        the #750 poisoned sentinel) and 'contract' (shell older than the deployed
 *        SPA) fire against a REACHABLE server, so retracting them on connectivity
 *        would silence a fail-loud sentinel.
 *
 *        The SERVER's spaIpcContract stays 19 — the field is additive and a
 *        renderer that receives no `kind` fails closed to non-retractable, i.e.
 *        degrades exactly to v19 behavior. Bumping the SHELL version is still
 *        correct per internal-reference ("bump when channels are added,
 *        removed, or change signature"): the payload signature changed. The two
 *        numbers are independent — IPC_CONTRACT_VERSION is what this shell
 *        implements, SPA_IPC_CONTRACT (spa.env) is the minimum the deployed SPA
 *        demands, and a 20-shell still satisfies a 19-minimum.
 * - v21: Orphaned SSO reservation release (#2394): the zero-argument
 *        sso:abandonReservation channel releases a credential reservation that
 *        has no live main-process continuation, reopening the pre-credential
 *        auth:storeE2EEKeys staging lane for password registration. Before it,
 *        an abandoned SSO attempt left the reservation resident forever and a
 *        later password registration silently lost restart-survival of its
 *        E2EE keys.
 *
 *        It takes NO renderer-supplied authority — main resolves the target
 *        from reservedCredentialOwner / pendingCompletion / pendingMFA, the
 *        same zero-arg posture as spa:reloadLatest. It requires the slot to be
 *        RESERVED and UNFILLED, so it is a structural no-op once a credential
 *        is published and cannot be used as a logout. Deliberately NOT routed
 *        through clearTokensIfOwner, which CAS-checks the generation only while
 *        publishRefreshToken preserves the generation across a rotation — that
 *        path could pass the CAS and wipe a live credential.
 *
 *        The SERVER's spaIpcContract stays 19, for the same reason as v20: the
 *        channel is additive, and a shell without it degrades to the pre-#2394
 *        bug (E2EE keys session-only, recoverable by unlock or re-login) —
 *        never to a weaker or unowned credential writer.
 * - v22: Friend-code deep links (#945): deeplink:friend-code (main -> renderer,
 *        { code }) and deeplink:renderer-ready (renderer -> main). A
 *        concord://friend/CODE deep link lands on this pair; invite:received
 *        keeps emitting a bare { code } forever.
 *
 *        A SECOND channel rather than a widened invite:received payload,
 *        because spaLoader's version gate is one-directional: it refuses an SPA
 *        NEWER than the shell but loads an older one indefinitely, and
 *        SPA_IPC_CONTRACT is an operator-set, hot-reloadable env var, so the
 *        window is unbounded by deploy. A { kind, code } payload on
 *        invite:received would reach a pre-22 SPA that ignores the unknown
 *        field and opens the SERVER-join modal with a friend code. On its own
 *        channel that SPA simply never subscribes and the deep link no-ops.
 *        Main keeps ONE {kind, code} queue with TWO independent readiness
 *        flags for the same reason — a shared flag would let an old SPA's
 *        invite subscription vouch for a friend subscription it never made.
 *
 *        The SERVER's spaIpcContract stays 19 — the channel is purely additive
 *        (v9/v10/v20/v21 precedent), and a shell without it simply never
 *        delivers the friend deep link.
 * - v23: Content protection (#2468): app:getContentProtection and
 *        app:setContentProtection expose the main-owned exact-boolean
 *        preference. The setter persists before applying it to live windows
 *        and rejects invalid or untrusted calls. The SERVER's spaIpcContract
 *        stays 19 because these default-off channels are additive.
 * - v24: `auth:clearTokens` signature change (#2363): accepts an optional
 *        `{ keepDeepLinks?: boolean }`. A SIGNATURE change, so it bumps —
 *        the first draft added the argument without bumping, which this file's
 *        own rule forbids.
 *
 *        The DEFAULT FORGETS, and login-side callers opt out. That direction is
 *        the whole point. An older SPA on this shell calls `clearTokens()` with
 *        no argument, and it must land on the SAFE side of the question: with a
 *        keep-by-default it would leave user A's delivered invite alive through
 *        a forced logout (`nuclearReset`, on a refresh failure with
 *        `rememberMe === false`) and replay it into user B's session. Forgetting
 *        by default costs an old SPA an invite at SSO start — the pre-#2363
 *        behaviour, recoverable by clicking the link again — and costs a current
 *        SPA nothing, because it sends the flag.
 *
 *        The SERVER's spaIpcContract stays 19: nothing here is required of the
 *        SPA. An old SPA that never sends the flag is safe by construction,
 *        which is precisely why the default was inverted rather than versioned
 *        and left permissive.
 * - v25: `deeplink:forget` (#2363): a renderer->main channel that forgets every
 *        deliverable deep link WITHOUT touching credentials. Every other edge
 *        that forgets also destroys them, and the one teardown that must not is a
 *        `rememberMe` refresh failure — the session has ended, but the disk
 *        tokens stay so the next launch can retry. Without this, main kept
 *        `gate.lastCode` alive across that teardown and a source swap inside the
 *        carry window replayed user A's invite into user B's renderer.
 *
 *        Sender-fenced like the auth channels beside it. The SERVER's
 *        spaIpcContract stays 19: an older SPA simply never calls it, and the
 *        pre-existing renderer-side fence still applies there.
 * - v26: PiP channel authentication (#3104 D6): the `pip:session` handler (a
 *        PiP's own main frame pulls its per-window capability; every other
 *        caller gets `null`) and the `pip:opened` event (main -> main window,
 *        `{ id, token }`, symmetric with `pip:closed`). Together they are the
 *        only disclosure paths for the secret that names the private
 *        BroadcastChannel the PiP RPC protocol now runs on — before this,
 *        `concord-pip` accepted RPC from any same-origin document and fanned
 *        every reply, including server-minted TURN credentials, back to all of
 *        them. The SERVER's spaIpcContract stays 19: a shell without these
 *        channels yields `undefined` from `getPipSession`, which the renderer
 *        treats as "no PiP voice" — degraded, never unauthenticated.
 * - v27: audiocap PCM relay (#3195, ADR-0043): one main -> preload channel,
 *        `audiocap:port`, carrying `port2` of the capture child's
 *        `MessageChannelMain`. The preload relay validates every quantum and
 *        forwards it to the main world over a SECOND, preload-created
 *        `MessageChannel` (design §5 Q6 "Option B′"), so the main world is
 *        structurally unable to send anything to the process that loads native
 *        code. A `MessagePort` cannot cross `contextBridge`, so the bridge
 *        carries only `audiocap.getPortMessageTag()` — the tag on the one-shot
 *        `window` message that delivers the main-world end.
 *
 *        The SERVER's spaIpcContract stays 19: the renderer feature-detects
 *        that function with `typeof fn !== 'function'`, and a shell without the
 *        relay loses per-process screen-share audio and falls back to
 *        video-only — never to a system mix (C9). Capability, not demand.
 * - v28: audiocap machine capability (#3198, ADR-0043 D6): one main -> renderer push,
 *        `audiocap:capability`, carrying `{ perProcessAudio: boolean }` — one bit, and
 *        nothing else. `osVersion` is deliberately NOT carried: it would put an OS build
 *        string into a main world that may be remote-SPA code served from a CDN origin,
 *        and it would be a second copy of a floor `platformBackend()` already enforces.
 *
 *        The push AUTHORISES NOTHING. It feeds the renderer's affordance ladder, which
 *        decides what to offer and what to say; enforcement lives in main and in `rt/`.
 *        That is why this channel has no sender check (a push has no sender) while
 *        #3198 PR 2's `audiocap:start` invoke does.
 *
 *        The SERVER's spaIpcContract stays 19: the renderer feature-detects with
 *        `typeof globalThis.electron?.audiocap?.onCapability !== 'function'`, and a shell
 *        without the push never leaves the pre-addon rungs — video-only, never a system
 *        mix (C9). Capability, not demand.
 * - v29: UI zoom bridge (#2367 part 2): `window.setZoomFactor(factor)` on the
 *        preload bridge calls `webFrame.setZoomFactor` for the calling frame, so
 *        UI Scale can be real page zoom (50–200%) instead of the `--ui-scale`
 *        variable. There is NO channel: nothing crosses to main, so there is no
 *        handler and no sender to check. It still bumps, because it is a new shell
 *        capability the renderer probes for — the question this number answers.
 *
 *        The preload does not trust the renderer's clamp (`src/preload/uiZoom.ts`):
 *        a non-number or non-finite factor is ignored, anything else is clamped to
 *        0.5–2, because the main world may be remote-SPA code. What it grants is no
 *        more than CSS `zoom` on the caller's own document: its own frame, inside a
 *        bounded range, and — measured — not the same-origin PiP window.
 *
 *        The SERVER's spaIpcContract stays 19: the renderer feature-detects with
 *        `typeof …window.setZoomFactor === 'function'`, and a shell without it keeps
 *        the legacy `--ui-scale` engine at 0.85–1.3. Capability, not demand.
 * - v30: audiocap mid-share interrupt (#3394 PR 2): one main -> renderer push,
 *        `audiocap:interrupted`, carrying `{ generation: number, reason:
 *        ScreenAudioInterruptReason }`, sent when a LIVE per-process capture ends
 *        without the user asking — a fault the tap latched mid-share, a child crash,
 *        or a protocol break after `started`. Sent to the main window only, and like
 *        `audiocap:capability` it has no sender to validate (a push has none). Main
 *        re-mints the object from the host's two fields; the preload bridge
 *        (`audiocap.onInterrupted`) re-checks both against `isAudiocapInterrupted`
 *        and forwards a NEW `{ generation, reason }`, so an extra key never reaches
 *        the main world. `onCapability` was narrowed to the same field-copy shape in
 *        the same change.
 *
 *        The push AUTHORISES NOTHING: it tells the renderer to tear down its own
 *        audio half of a share whose child is already gone. It carries no PID, no
 *        window handle and no diagnostic text.
 *
 *        The SERVER's spaIpcContract stays 19: the renderer feature-detects with
 *        `typeof globalThis.electron?.audiocap?.onInterrupted === 'function'`, and a
 *        shell below 30 simply does not tell the user — the share keeps its video and
 *        its app sound goes silent with no notice, which is the pre-30 behaviour.
 *        Capability, not demand.
 * - v31: `auth:refreshToken`'s `RefreshResult` gains `mfaWebauthnOptions`, the
 *        server's `webauthn_options` from a `suspicious_session_mfa` or
 *        `mfa_upgrade_required` challenge, passed through unparsed. The renderer
 *        parses it before the challenge modal mounts `WebAuthnPrompt`. Before this,
 *        main dropped the field, so the refresh modal could never offer the security
 *        key the server had already challenged for.
 *
 *        It also gains `mfaApiBase`, the origin main refreshed against. The renderer
 *        opens the challenge only when that is the server it is on, so a proof never
 *        goes to a server other than the one that issued the challenge.
 *
 *        It also gains `mfaDefaultMethod`, the server's advisory `default_method`
 *        (the factor the account used most recently), so the modal opens on that
 *        factor rather than always on the strongest one.
 *
 *        The SERVER's spaIpcContract stays 19: the fields are optional, and a shell
 *        below 31 omits them, which leaves the modal without a security key, without
 *        the server check and on the strongest method — the pre-31 behaviour.
 *        Capability, not demand.
 * - v32: `billing:open` opens Stripe's hosted Checkout or Customer Portal in a
 *        modal sheet (#1305, #2033 PR-3b). Main validates the sender frame and
 *        requires the URL's host to be exactly the kind's Stripe host; the view
 *        is sandboxed with no preload on an in-memory partition, and its main
 *        frame may navigate only to Stripe's hosts.
 *
 *        The SERVER's spaIpcContract stays 19: the renderer feature-detects
 *        `typeof globalThis.electron?.openBilling === 'function'`, and a shell
 *        below 32 gets no paid controls (no OS-browser fallback, spec R41).
 *        Capability, not demand.
 * - v33: Status-aware tray (spec 2026-10-29-tray-status-design §4). One renderer
 *        -> main invoke, `tray:setStatus`, carrying a closed-enum
 *        `TrayStatusSnapshot` (no free-text slot); main checks the sender frame,
 *        requires the main window's own main frame (a PiP shares the origin),
 *        rate-limits at 20/s and validates the exact shape before using it. One
 *        main -> renderer push, `tray:action`, carrying a closed-enum
 *        `TrayAction` that the preload re-validates. Open, Quit and the update
 *        actions stay in main. Also hardens `app:setBadgeCount`,
 *        `app:flashFrame` and `app:focusWindow` (sender check + payload shape);
 *        their signatures are unchanged.
 *
 *        The SERVER's spaIpcContract stays 19: the renderer feature-detects
 *        `typeof globalThis.electron?.traySetStatus === 'function'`, and a shell
 *        below 33 keeps its static Open/Quit tray. Capability, not demand.
 * - v34: SSO `complete-link` may return an MFA challenge; the existing
 *        `sso:completeMFA` bridge verifies it and keeps refresh custody in main.
 *        No new channel or server SPA minimum is required.
 * - v35: Connection context isolation (#86, spec 2026-11-09 §3.7). Every channel
 *        registers through `registerIpc` behind an admission class. New:
 *        `connection:whoAmI` (sendSync, once at preload evaluation → the
 *        document's `ConnectionIdentity` or null), `connection:create` (foreground
 *        primary; single-flight; probe → ceremony → open → activate),
 *        `connection:activate` (foreground primary → boolean), and the
 *        `connection:generation` push to the record's own webContents, which the
 *        preload accepts only when its generation is newer than the cached one.
 *        `connection:preferenceScope` (any bound primary → its own
 *        `{ serviceId, accountKey }`, or null until its custody holds an account).
 *        `auth:storeRefreshToken` gains an optional `serverUserId` (bounded,
 *        control-free; main hashes it into the account key and never stores it);
 *        an older shell ignores the field.
 *
 *        The SERVER's spaIpcContract stays 19: a renderer that finds no
 *        `electron.connection` bridge runs the legacy single-connection path, and
 *        only a bridge that answers null renders "connection unavailable".
 *        Capability, not demand.
 * - v36: Capture lease (#87, spec 2026-11-09 §3.9). Two invokes, both
 *        `connection-bound` with an explicit refusal: `capture:acquire`
 *        (`{ intent }` -> `CaptureAcquireResult`; an admission refusal maps to
 *        `rejected` with `not-foreground` kept and every other reason
 *        `untrusted-sender`) and `capture:release` (`{ intent }` -> boolean;
 *        refused -> `false`). Two pushes: `capture:lease` (`CaptureLeaseState`,
 *        which the preload validates, copies and replays to each new subscriber
 *        until superseded) and `capture:leaseRevoked` (`CaptureLeaseRevoked`, to
 *        the holder only, no replay). Changed semantics, no shape change:
 *        `media:getDesktopSources` returns `[]` to a non-holder; `audiocap:start`
 *        uses the holder gate in place of the refuse-while-owned rule;
 *        `tray:setStatus` is stored per connection and applied for the displayed
 *        one; `tray:action` routes to the displayed connection;
 *        `permission:changed` also goes to the holder; `sso:startLoopback`
 *        supersedes, one loopback per connection.
 *
 *        The SERVER's spaIpcContract stays 19: the renderer feature-detects
 *        `typeof globalThis.electron?.capture?.acquire === 'function'`; a shell
 *        below 36 keeps today's behaviour. Capability, not demand.
 * - v37: Account-erasure confirmation deep link: dedicated
 *        `deeplink:account-erasure-confirmation` main-to-renderer event plus
 *        `deeplink:account-erasure-ready` readiness signal. The payload carries
 *        only `{ requestId, token }`, is sender/session fenced in main, and never
 *        passes through invite/friend routing or persistent storage.
 * - v38: `gpu:getInfo` reply gains an optional `gpus: GpuDeviceSummary[]`
 *        (`shared/gpuInfo.ts`): every real adapter as `{ vendorKey, vendorLabel,
 *        model, inUse }`, at most 8, software and virtual adapters dropped.
 *        `vendor`/`device` now come from the PCI vendor id and the in-use entry,
 *        and read "No hardware detected" when no real GPU is present. No PCI id,
 *        driver string or version crosses the boundary. Additive: an older SPA
 *        reads only `vendor`/`device`, and the renderer normalises a pre-38 reply.
 *        The SERVER's spaIpcContract stays 19.
 * - v39: `selfHosted:mediaEndpoint` asks main to admit the exact media URL
 *        returned by an authorized voice join. It is `connection-bound`; main
 *        derives the paired API origin from the sender's binding and permits a
 *        native approval prompt only for an explicit foreground join. The
 *        renderer feature-detects this optional bridge, so a shell below 39
 *        retains its prior Hosted/browser/dev behaviour. The SERVER's
 *        spaIpcContract stays 19.
 * - v40: Linux PipeWire per-application audio enumeration and token-bound
 *        selection (Desktop #202). Adds `audiocap:listTargets`
 *        (`app-global-mutate`, foreground primary + capture-lease holder)
 *        returning `{ ok, truncated, targets: [{ token, label,
 *        unverifiedIdentity }] }` with main-minted opaque tokens (never exposing
 *        PipeWire client serials, PIDs, or node IDs to the renderer). Extends
 *        `audiocap:start` with optional `audioTargetToken` (required on Linux
 *        for both `window:` and `screen:` shares; ignored on macOS/Windows).
 *        The renderer feature-detects `audiocap.listTargets`, so shells below 40
 *        keep video-only on Linux. The SERVER's spaIpcContract stays 19.
 *   41 — Direct-device guarded link preview IPC (Desktop #15, PR 1 of 2).
 *        Adds `linkPreview:fetch` (`app-global-mutate`, foreground primary)
 *        and `linkPreview:clearCache` (`connection-bound`). Main performs
 *        public-only DNS-pinned HTTPS fetches and returns bounded metadata +
 *        magic-byte-validated thumbnail bytes. The renderer feature-detects
 *        `electron?.linkPreview?.fetch`, so shells below 41 degrade gracefully
 *        without external link previews. `SPA_MIN_CONTRACT` stays 19.
 * - v42: Rich media provider adapters, direct media previews, and tracking-param
 *        stripping (Desktop #15 PR 2 of 2): `LinkPreviewFetchRequest` gains optional
 *        `stripTrackingParams`, and `LinkPreviewData` gains optional `kind`,
 *        `mediaMeta`, and `media` (`blob:`-rendered audio/video/image). Additive
 *        payload fields only; `SPA_MIN_CONTRACT` stays 19.
 * - v43: Security-key window: `webauthn:ceremony` (`app-global-mutate`, foreground
 *        primary) runs one WebAuthn ceremony in a small modal window on the server's
 *        https origin, because Chromium refuses WebAuthn on `app://` and
 *        `spa-cache://`; `webauthn:cancel` (`connection-bound`, owner only) closes it.
 *        Main derives the relying party from the sender's binding. The renderer
 *        feature-detects `electron?.webauthn`, so a shell below 43 keeps today's
 *        refusal. `SPA_MIN_CONTRACT` stays 19.
 * - v44: Call pop-out rebuilt as a display-only child window. The renderer opens it
 *        with `window.open('', 'concord-pip:<id>')`, which main admits or denies, so
 *        opening needs no channel. Adds `pip:return` (`app-global-mutate`: only the
 *        connection in front, and it never switches connections) and moves
 *        `pip:setAlwaysOnTop` to `connection-bound` with a boolean reply; both sit
 *        under `electron.pip`. Removes `pip:open`, `pip:close`, `pip:session`, the
 *        `pip:opened` / `pip:closed` pushes and their bridge methods. The renderer
 *        feature-detects `electron.pip.setAlwaysOnTop`, and an older renderer finds
 *        no `openPipWindow` and hides its pop-out buttons. `SPA_MIN_CONTRACT` stays 19.
 * - v45: Update channel selector (#95): replaces `update:getAllowPrerelease` and
 *        `update:setAllowPrerelease` with `update:getChannel` (`app-global-read`),
 *        `update:setChannel` (`app-global-mutate`), and `update:channelChanged`
 *        push event. The renderer feature-detects `electron?.getUpdateChannel`,
 *        `setUpdateChannel`, and `onUpdateChannelChanged`, so pre-45 shells degrade
 *        cleanly. `SPA_MIN_CONTRACT` stays 19.
 * - v46: Splash-screen auto-update & hybrid post-update voice recovery: adds
 *        `update:getAutoUpdate` (`app-global-read`), `update:setAutoUpdate`
 *        (`app-global-mutate`), `update:autoUpdateChanged` push event,
 *        `update:getReleaseNotes` (`app-global-read`),
 *        `voice:savePendingUpdateRejoin` (`connection-bound`),
 *        `voice:consumePendingUpdateRejoin` (`connection-bound`), and closed-enum
 *        `tray:action` kind `'confirm-update-restart'`. Remote/older SPAs degrade
 *        cleanly with optional chaining. `SPA_MIN_CONTRACT` stays 19.
 * - v47: Main-issued registration nonce binding for staged E2EE keys and
 *        `apiBase` in `auth:restoreSession` replies: added
 *        `auth:stageRegistrationE2EEKeys` (`connection-bound`), returning
 *        `{ ok: true; registrationNonce: string } | { ok: false }`, and
 *        optional `registrationNonce` on `auth:storeRefreshToken`. Legacy
 *        `auth:storeE2EEKeys` stays registered and returns `false` so pre-v47
 *        SPAs degrade safely to session-only keys. `SPA_MIN_CONTRACT` stays 19.
 * - v48: SSO age assurance custody handoff (Desktop #50): adds zero-argument
 *        `sso:consumePendingAgeAssurance` (`connection-bound`). Main evaluates
 *        any provider age signal immediately, discards the raw token/bounds/`sub`,
 *        and holds only derived booleans + non-sensitive metadata until E2EE and
 *        user identity are ready. Additive; renderer feature-detects so pre-48
 *        shells degrade cleanly to DOB attestation. `SPA_MIN_CONTRACT` stays 19.
 * - v49: Self-hosted service identity and compatibility negotiation
 *        (Self-Hosted#112). Adds `connection:serviceDescriptor`
 *        (`connection-bound`), accepts `SelfHostedProbeInput` (`string |
 *        { url, port?, replaceIdentity? }`) on `selfHosted:probeServer`, adds
 *        `status: 'incompatible'` and optional `descriptor` on
 *        `SelfHostedProbeResult`, and adds `'incompatible' |
 *        'service-identity-mismatch'` to `ConnectionCreateResult` refusals.
 *        `SPA_MIN_CONTRACT` stays 19.
 * - v50: Shared Connections manager (Desktop#88). Adds six foreground-only
 *        (`app-global-mutate`) channels: `connection:list`, `connection:open`,
 *        `connection:checkReachability`, `connection:setLabel`,
 *        `connection:clearSignIn`, and `connection:forget`. Renderer
 *        feature-detects each method so `SPA_MIN_CONTRACT` stays 19.
 * - v51: Split login credential (ADR-0051 in Self-Hosted). Adds `credential:claimRealm`,
 *        `credential:confirmNewAccount` and `credential:resetAccountMemory`
 *        (`app-global-mutate`),
 *        `credential:recallAccount` and `credential:rememberAccount` (`connection-bound`).
 *        A shell without them cannot check the identity of a server, so the renderer
 *        does not sign in there with a password. `sso:completeRegistration` takes `auth`
 *        and `credentialDescriptor`, and `sso:completeLink` takes `auth`, where both took
 *        the password. Main refuses any other form, so neither can carry a password.
 * - v52: Invite codes for provider sign-up. `sso:googleSignIn` and
 *        `sso:appleSignIn` accept an optional second argument, the
 *        self-hosted service invite code. Older shells ignore it, so
 *        `SPA_MIN_CONTRACT` stays 51.
 * - v53: `auth:refreshToken`'s `RefreshResult` gains optional `rejected`: the
 *        server refused the refresh token (401/403), so a retry cannot succeed.
 *        Without it the renderer keeps retrying a refused chat connection, now
 *        with a refresh at most every 10 s, so `SPA_MIN_CONTRACT` stays 51.
 * - v54: Consented service-scoped CVNet SSO for self-hosted connections
 *        (Desktop#90). Adds `sso:cvnetSignIn` (`app-global-mutate`, self-hosted
 *        only) and `sso:cvnetCancel` (`connection-bound`, owner-only); widens
 *        `sso:completeRegistration` (with optional `ageAcknowledged`) and
 *        `sso:completeMFA` to accept `'cvnet'`; adds optional
 *        `existingAccountFallback` on sign-in/MFA completion results.
 *        `sso:completeLink` continues to reject `'cvnet'`. Additive and
 *        feature-detected in the renderer, so `SPA_MIN_CONTRACT` stays 51.
 * - v55: Unified owner-tagged presentation index (Desktop#89). Adds
 *        `presentation:publish` (`connection-bound`),
 *        `presentation:getSnapshot` (`connection-bound`),
 *        `presentation:activateTarget` (`app-global-mutate`),
 *        `presentation:notify` (`connection-bound`), and the
 *        `presentation:updated` / `presentation:navigate` main-to-renderer
 *        pushes. Main stamps owning service identity and label onto bounded
 *        display metadata and handles OS-click-only background notification
 *        activation. Additive and feature-detected in the renderer, so
 *        `SPA_MIN_CONTRACT` stays 51.
 * - v56: Service-bound community invite and friend code handoff
 *        (Self-Hosted#114). Adds `presentation:routeAction`
 *        (`app-global-mutate`, foreground-only) and the `presentation:action`
 *        push for Create Server / Join Server / Add Friend handoff to another
 *        approved connection; adds optional `advertisedServiceId` on
 *        `ConnectionCatalogEntry`. Additive and feature-detected, so
 *        `SPA_MIN_CONTRACT` stays 51.
 * - v57: Optional `channelId` on `PresentationNotifyTarget`
 *        (`presentation:notify`) and `PresentationNavigateEvent`
 *        (`presentation:navigate`) for `kind: 'community'`, so clicking a
 *        channel desktop notification opens the notified channel instead of
 *        only switching to its server. `presentation:activateTarget` remains
 *        strict 3-key. Additive (renderer retries once without `channelId`
 *        when a v55/v56 shell returns `false`), so `SPA_MIN_CONTRACT` stays 51.
 * - v58: Sign-out cleanup for the unified presentation index. Adds
 *        `presentation:clear` (`connection-bound`, zero arguments) so a
 *        connection clears its own presentation entry and closes its active
 *        notifications on sign-out paths that do not emit `credential-end`
 *        (e.g., `rememberMe: true` refresh failure). Additive and
 *        feature-detected in the renderer, so `SPA_MIN_CONTRACT` stays 51.
 * - v59: Connection-aware preferences (Self-Hosted#113, DoR §14). Adds
 *        `preferences:getGlobal` (`app-global-read`),
 *        `preferences:updateGlobal` (`app-global-mutate`),
 *        `preferences:readService` / `preferences:writeService` (`connection-bound`),
 *        `preferences:listCopySources` / `preferences:previewCopy` /
 *        `preferences:applyCopy` / `preferences:switchSettingsConnection`
 *        (`app-global-mutate`), plus `preferences:globalUpdated` and
 *        `preferences:openSection` main-to-renderer pushes. Additive and
 *        feature-detected in the renderer, so `SPA_MIN_CONTRACT` stays 51.
 */
export const IPC_CONTRACT_VERSION = 59;

export type {
  PresentationActionEvent,
  PresentationActionKind,
  PresentationActivateTarget,
  PresentationCommunityEntry,
  PresentationDmEntry,
  PresentationNavigateEvent,
  PresentationNotifyPayload,
  PresentationNotifyTarget,
  PresentationPublishCommunity,
  PresentationPublishDm,
  PresentationPublishPayload,
  PresentationRouteActionPayload,
  PresentationServiceState,
  PresentationServiceSummary,
  PresentationSnapshot,
  PresentationTargetKind,
} from '../shared/presentationIndex';

export type StageRegistrationE2EEKeysResult =
  { ok: true; registrationNonce: string } | { ok: false };

export type {
  LinkPreviewAspectRatio,
  LinkPreviewData,
  LinkPreviewErrorReason,
  LinkPreviewFetchRequest,
  LinkPreviewFetchResult,
  LinkPreviewKind,
  LinkPreviewMediaAsset,
  LinkPreviewMediaMeta,
  LinkPreviewMediaMime,
  LinkPreviewMediaType,
  LinkPreviewPolicy,
  LinkPreviewPolicyMode,
  LinkPreviewProvider,
  LinkPreviewThumbnail,
  LinkPreviewThumbnailMime,
  LinkPreviewTrigger,
} from '../shared/linkPreview';

export type {
  CaptureAcquireResult,
  CaptureIntent,
  CaptureLeaseRevoked,
  CaptureLeaseState,
} from '../shared/captureLease';

/** `connection:create` reply (#86 §3.7). The renderer never learns more than the reason. */
export type ConnectionCreateResult =
  | { status: 'opened'; serviceId: ServiceId }
  | {
      status: 'rejected';
      reason:
        | 'untrusted-sender'
        | 'not-foreground'
        | 'invalid-origin'
        | 'declined'
        | 'busy'
        | 'limit'
        | 'service-id-collision'
        | 'incompatible'
        | 'service-identity-mismatch';
    };

/** `connection:generation` push payload, sent only to the record's own webContents. */
export interface ConnectionGenerationPush {
  connectionId: ConnectionId;
  generation: Generation;
  reason: GenerationReason;
}

/**
 * The oldest shell this repository's RENDERER actually runs on.
 *
 * NOT the same question as `IPC_CONTRACT_VERSION`, and the two must never be
 * synced. That constant is a CAPABILITY — "this shell implements 25". This one
 * is a DEMAND — "the deployed SPA needs at least 51". `deploy-spa.sh` publishes
 * THIS value as `SPA_IPC_CONTRACT`, the control plane serves it as
 * `spaIpcContract`, and `spaLoader.ts` drops any shell below it to its bundled
 * renderer. So every point this number sits above the oldest installed shell is
 * a client taken off the remote SPA.
 *
 * WHY IT IS 51. The split login credential needs the `credential:*` channels: without
 * them the renderer cannot check the identity of a server and does not sign in with a
 * password. Before that it stayed at 19, because every other surface added since v19 is
 * feature-detected or optional-chained on the renderer side — `electron?.forgetDeepLinks?.()`,
 * `if (typeof subscribe !== 'function') return`, `if (!getContentProtection)
 * return`. A shell that lacks the channel loses the feature and nothing else.
 * That is what makes the gap free: the headroom is earned by renderer code that
 * degrades, not granted by an offset policy.
 *
 * RAISE THIS ONLY when the renderer genuinely cannot degrade — an unguarded call
 * into a channel older shells do not implement, or a payload the renderer must
 * receive to be correct. Adding a channel is NOT such a change; guarding the call
 * is nearly always cheaper than the release this number's movement forces.
 *
 * Raising it obliges a client release carrying it, because a shell only reaches
 * users in a build. `classify-release.sh` fails a PR that raises it without a
 * version bump, and `deploy-spa.sh` refuses to publish a minimum no released
 * shell satisfies. Do not "fix" either gate by pointing it back at
 * IPC_CONTRACT_VERSION — that conflation is what took the entire installed base
 * onto bundled renderers on 2026-08-28 (#2967 bumped the capability 23 -> 25,
 * the deploy published 25 as the demand, and every client fell back).
 */
export const SPA_MIN_CONTRACT = 51;

/**
 * Opaque main-process identity for one stored credential lifecycle.
 *
 * Renderers may retain and return this value for conditional operations, but
 * must not derive ordering or user identity from it.
 */
export type CredentialOwner = number;

/**
 * Result shape returned by performRefresh() in the main process and
 * relayed to the renderer via the auth:refreshToken IPC channel.
 * Single source of truth — used by tokenManager, preload, and renderer.
 */
export interface RefreshResult {
  status: string;
  /** The server refused the refresh token itself (401/403); a retry cannot succeed (v53). */
  rejected?: boolean;
  accessToken?: string;
  sessionId?: string;
  previousSessionId?: string;
  mfaChallengeToken?: string;
  mfaMethods?: string[];
  mfaRecoveryOnlyMethods?: string[];
  /** The server's `webauthn_options`, unparsed (v31). */
  mfaWebauthnOptions?: unknown;
  /** The origin main refreshed against, which issued the challenge (v31). */
  mfaApiBase?: string;
  /** The server's advisory `default_method` for the challenge (v31). */
  mfaDefaultMethod?: string;
}

/**
 * Result shape returned by `auth:restoreSession` in the main process and
 * relayed to the renderer via preload. Single source of truth.
 */
export interface RestoreSessionResult {
  status: string;
  accessToken?: string;
  sessionId?: string;
  apiBase?: string;
  e2eeKeys?: {
    wrappingKeyBase64: string;
    preferencesKeyBase64: string;
    wrappedPrivateKeyBase64: string;
    credentialDescriptor?: string;
  } | null;
  rememberMe?: boolean;
  credentialOwner?: CredentialOwner;
  pendingE2EEUnlock?: boolean;
}

export type SelfHostedProbeInput =
  | string
  | {
      url: string;
      port?: string;
      replaceIdentity?: boolean;
    };

export type SelfHostedProbeResult =
  | {
      status: 'ok';
      apiBase: string;
      clientConfig: unknown;
      capabilities: unknown;
      descriptor?: ServiceDescriptorSnapshot;
    }
  | {
      status: 'incompatible';
      apiBase: string;
      reasons: readonly CompatibilityRefusalReason[];
      required: CompatibilityRequiredFloors;
      descriptor?: ServiceDescriptorSnapshot;
    }
  | {
      status: 'error';
      code: string;
      message: string;
    }
  // #86 (contract v35, additive): a probe from one connection's view of ANOTHER
  // approved origin opens that origin in its own connection and activates it. The
  // probing view is never re-homed, so it receives no apiBase to navigate to.
  | { status: 'opened-in-connection'; serviceId: ServiceId };

export type {
  ConnectionCatalogEntry,
  ConnectionListResult,
  ConnectionMutationResult,
  ConnectionPersistence,
  ConnectionReachabilityRefusal,
  ConnectionReachabilityResult,
  ConnectionReachabilitySnapshot,
  ConnectionStatus,
} from '../shared/connectionCatalog';

/** Result of main's exact API/media-pair admission for an authorized voice join (v39). */
export type SelfHostedMediaEndpointResult = 'allowed' | 'denied' | 'reloading';
