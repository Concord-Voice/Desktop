// Checked-in admission class of every IPC channel main registers (spec
// 2026-11-09-86-connection-context-isolation §3.7). `registerIpc` refuses a channel
// absent from this table and a class that differs from it, and
// tests/unit/main/ipc/channelClassification.test.ts compares the table against the
// tree's `registerIpc` call sites in both directions.
//
// Classes (ipc/registry.ts): connection-bound → any bound primary, custody from its
// own binding; app-global-read → any bound primary, grants nothing per connection;
// app-global-mutate → the foreground primary only; saas-only → the `saas` primary;
// exempt-low-stakes → the foreground primary, a silent no-op otherwise.
//
// Changing a row is a security decision: a wider class lets a background or
// self-hosted connection reach the channel. Record the reason in electron.md
// § IPC contract v35.

import type { AdmissionClass } from './registry';

export const CHANNEL_CLASSES: Readonly<Record<string, AdmissionClass>> = Object.freeze({
  // connection:* (contract v35). `connection:whoAmI` is the one `ipcMain.on` +
  // `returnValue` channel in ipc/connection.ts; it never goes through registerIpc,
  // and its row records who may read an identity (a bound primary).
  'connection:whoAmI': 'connection-bound',
  'connection:create': 'app-global-mutate',
  'connection:activate': 'app-global-mutate',
  // #86 T9: each primary reads only its own scope, so any bound primary may ask.
  'connection:preferenceScope': 'connection-bound',
  'connection:serviceDescriptor': 'connection-bound',
  // Desktop #88 (contract v50): foreground-only catalog, reachability, and lifecycle
  // channels. All six are app-global-mutate (matching media:getDesktopSources,
  // audiocap:listTargets, and selfHosted:probeServer) so a hidden background view
  // can never enumerate other services, trigger LAN/VPN egress, or mutate another
  // connection's profile or approval state.
  'connection:list': 'app-global-mutate',
  'connection:open': 'app-global-mutate',
  'connection:checkReachability': 'app-global-mutate',
  'connection:setLabel': 'app-global-mutate',
  'connection:clearSignIn': 'app-global-mutate',
  'connection:forget': 'app-global-mutate',

  // App facts.
  'app:getVersion': 'app-global-read',
  'app:getPlatform': 'app-global-read',
  'app:getIpcContract': 'app-global-read',
  'app:getBuildTag': 'app-global-read',
  'app:getSystemInfo': 'app-global-read',
  'gpu:getInfo': 'app-global-read',
  'screen:getDisplayInfo': 'app-global-read',
  'window:getVersionString': 'app-global-read',
  'auth:getCapabilities': 'app-global-read',

  // App-wide settings and lifecycle: the foreground connection only.
  'app:getHardwareAcceleration': 'app-global-read',
  'app:setHardwareAcceleration': 'app-global-mutate',
  'app:getContentProtection': 'app-global-read',
  'app:setContentProtection': 'app-global-mutate',
  'app:getDeveloperMode': 'app-global-read',
  'app:setDeveloperMode': 'app-global-mutate',
  'app:relaunch': 'app-global-mutate',
  'app:quit': 'app-global-mutate',
  'window:quit': 'app-global-mutate',
  'update:check': 'app-global-mutate',
  'update:download': 'app-global-mutate',
  'update:install': 'app-global-mutate',
  'update:getChannel': 'app-global-read',
  'update:setChannel': 'app-global-mutate',
  'update:getAutoUpdate': 'app-global-read',
  'update:setAutoUpdate': 'app-global-mutate',
  'update:getReleaseNotes': 'app-global-read',
  'update:getLogPath': 'app-global-read',
  'updater:force-check': 'app-global-mutate',
  'permission:checkAll': 'app-global-read',
  'permission:check': 'app-global-read',
  'permission:request': 'app-global-mutate',
  'permission:openSettings': 'app-global-mutate',
  // A hidden view must not replace the clipboard behind the visible one.
  'clipboard:writeText': 'app-global-mutate',
  // #86 Task 7B: the screen-share picker's sources carry a thumbnail of every window
  // and screen, so a hidden view must not enumerate them (as for audiocap:start).
  'media:getDesktopSources': 'app-global-mutate',
  // #86 Task 7B pass 2 (accepted security finding): a hidden connection must not start
  // system-audio capture, so a start is admitted from the foreground primary only. The
  // handler re-checks foreground after its await, and (#87) admits only the capture-lease
  // holder, before the await and again after it; another connection's share ends early
  // only through the lease's consent handoff. audiocap:stop stays connection-bound: a
  // hidden owner may still end its own share, and the handler admits the owner alone.
  'audiocap:start': 'app-global-mutate',
  // Desktop #202 (contract v40): enumerating active Linux PipeWire playback
  // applications reveals what apps are running on the desktop, so a hidden
  // connection must not enumerate them — foreground primary + lease holder only,
  // matching media:getDesktopSources and audiocap:start.
  'audiocap:listTargets': 'app-global-mutate',
  // #195 (merged from main): only the foreground primary may probe a self-hosted
  // server: the native approval ceremony and the DNS work it starts are process-wide,
  // and a probe of another origin opens and activates that connection.
  'selfHosted:probeServer': 'app-global-mutate',
  // # lifecycle media-origin policy (contract v39): the sender's own bound API
  // origin is the authority. The handler independently permits a native consent
  // prompt only for the foreground primary and an explicit user join.
  'selfHosted:mediaEndpoint': 'connection-bound',
  // #86 Phase-4 red-team RT2 (accepted security finding): an SSO sign-in opens the
  // system browser on a consent tab and redeems the code with the embedded client
  // secret, so a hidden view must not start one; the foreground primary only, like
  // audiocap:start. The handler (ipc/sso.ts signIn) also refuses while ANOTHER
  // connection owns that provider's flow (RT1). sso:appleCancel / sso:googleCancel
  // stay connection-bound and owner-only, so a hidden owner may still cancel its own.
  'sso:appleSignIn': 'app-global-mutate',
  'sso:googleSignIn': 'app-global-mutate',
  'sso:cvnetSignIn': 'app-global-mutate',
  // #86 Task 7B (tray:setStatus): connection-bound so the registry admits any bound primary; the
  // handler keeps each connection's snapshot as its own and renders only the tray source's:
  // trayOwner() when the #87 capture lease names one (a stale owner shows a neutral tray), else
  // the foreground primary (#86 B1).
  'tray:setStatus': 'connection-bound',
  'voice:savePendingUpdateRejoin': 'connection-bound',
  'voice:consumePendingUpdateRejoin': 'connection-bound',
  // #87 (contract v36): the capture lease. Connection-bound so a background primary can
  // release, and a holder re-acquire, from where it is; a FRESH acquire and the consent
  // ceremony are foreground-only inside captureLease.ts.
  'capture:acquire': 'connection-bound',
  'capture:release': 'connection-bound',

  // Window chrome: the foreground primary, a silent no-op otherwise.
  'window:setTitleBarOverlayColor': 'exempt-low-stakes',
  // #86 C7: connection-bound so each primary can push its own stored value while hidden;
  // the handler keeps one value per service and the [X]/[-] intercepts read only the
  // foreground service's (as for tray:setStatus), so a hidden view still cannot re-arm them.
  'window:setClientBehavior': 'connection-bound',

  // Per connection: custody, credentials and documents come from the binding.
  'auth:storeRefreshToken': 'connection-bound',
  'auth:restoreSession': 'connection-bound',
  'auth:stageRegistrationE2EEKeys': 'connection-bound',
  'auth:storeE2EEKeys': 'connection-bound',
  'auth:storeE2EEKeysIfOwner': 'connection-bound',
  'auth:refreshToken': 'connection-bound',
  'auth:logout': 'connection-bound',
  'auth:clearTokens': 'connection-bound',
  'auth:clearTokensIfOwner': 'connection-bound',
  'auth:getMachineId': 'connection-bound',
  'attestation:get-token': 'connection-bound',
  'attestation:clear-token': 'connection-bound',
  'sso:startLoopback': 'connection-bound',
  'sso:awaitCallback': 'connection-bound',
  'sso:cancelLoopback': 'connection-bound',
  'sso:completeRegistration': 'connection-bound',
  'sso:completeLink': 'connection-bound',
  'sso:completeMFA': 'connection-bound',
  'sso:abandonReservation': 'connection-bound',
  'sso:consumePendingAgeAssurance': 'connection-bound',
  'sso:appleCancel': 'connection-bound',
  'sso:googleCancel': 'connection-bound',
  'sso:cvnetCancel': 'connection-bound',
  'audiocap:stop': 'connection-bound',
  // #86 (C6, accepted security finding): the OS browser opens over every connection, so a
  // hidden view must not launch one behind the visible connection; the foreground primary
  // only, like image:saveAs.
  'open-external': 'app-global-mutate',
  'image:saveAs': 'app-global-mutate',
  // Desktop #15 (contract v41): direct-device link preview fetch contacts third-party
  // hosts with the user's IP. Foreground primary only so a hidden background connection
  // can never trigger egress behind the visible connection.
  'linkPreview:fetch': 'app-global-mutate',
  'linkPreview:clearCache': 'connection-bound',
  'app:setBadgeCount': 'connection-bound',
  'app:flashFrame': 'connection-bound',
  'app:focusWindow': 'app-global-mutate',
  // Desktop #89 (contract v55–v58): unified owner-tagged presentation index. Background
  // views publish their own bounded display metadata, clear their own entry on sign-out
  // (`presentation:clear`), read the display-only snapshot, and request OS notifications
  // (main stamps the owner and activates only on click). Activating/switching to another
  // service's target (`presentation:activateTarget`) or handing off a modal action
  // (`presentation:routeAction`) is foreground-only.
  'presentation:publish': 'connection-bound',
  'presentation:clear': 'connection-bound',
  'presentation:getSnapshot': 'connection-bound',
  'presentation:activateTarget': 'app-global-mutate',
  'presentation:routeAction': 'app-global-mutate',
  'presentation:notify': 'connection-bound',
  // Contract v59 (Self-Hosted#113): trusted device-global and per-(service, account)
  // preferences, explicit one-time read-only copy, and foreground Settings switching.
  'preferences:getGlobal': 'app-global-read',
  'preferences:updateGlobal': 'app-global-mutate',
  'preferences:readService': 'connection-bound',
  'preferences:writeService': 'connection-bound',
  'preferences:listCopySources': 'app-global-mutate',
  'preferences:previewCopy': 'app-global-mutate',
  'preferences:applyCopy': 'app-global-mutate',
  'preferences:switchSettingsConnection': 'app-global-mutate',
  'spa:requestSelfHeal': 'connection-bound',
  // Contract v43: the security-key window is a modal child of the shared shell, so a
  // hidden connection must not raise it over the visible one. Cancel is owner-only, so a
  // connection that just left the foreground may still end its own.
  'webauthn:ceremony': 'app-global-mutate',
  'webauthn:cancel': 'connection-bound',

  // A connection's own call pop-outs (contract v44). pip:setAlwaysOnTop is connection-bound
  // because a call goes on in the background: main looks the window up under the sender's
  // connection, so another connection's pop-out is an absent one. pip:return shows and focuses
  // the shell, so only the connection in front may call it, as with app:focusWindow. Unlike
  // that channel it also shows a shell hidden to the tray, which Return to call needs. It never
  // switches connections: being in front grants the other app-global-mutate rows.
  'pip:setAlwaysOnTop': 'connection-bound',
  'pip:return': 'app-global-mutate',

  // Contract v51. The claim and the reset can open a native question over the shared window.
  // The other two answer from the sender's own address, also for a restored session in the
  // background.
  'credential:claimRealm': 'app-global-mutate',
  'credential:confirmNewAccount': 'app-global-mutate',
  'credential:resetAccountMemory': 'app-global-mutate',
  'credential:recallAccount': 'connection-bound',
  'credential:rememberAccount': 'connection-bound',

  // saas only: deep links, the remote-SPA cache and billing.
  'deeplink:forget': 'saas-only',
  'deeplink:renderer-ready': 'saas-only',
  'deeplink:account-erasure-ready': 'saas-only',
  'invite:renderer-ready': 'saas-only',
  'spa:reloadLatest': 'saas-only',
  'spa:checkForUpdate': 'saas-only',
  // #86 (C10, accepted security finding): the billing sheet is a modal child over the
  // shared shell, so ipc/billing.ts also narrows this row to the FOREGROUND connection; a
  // hidden saas view behind a self-hosted one is refused.
  'billing:open': 'saas-only',
});
