// The two exported contract numbers, pinned (#3394 PR 2 introduced this file at 30;
// v31 adds `RefreshResult.mfaWebauthnOptions`; v32 adds `billing:open`, #1305; v33 adds
// `tray:setStatus` + the `tray:action` push; v34 lets SSO `complete-link` return an MFA
// challenge; v35 adds the `connection:*` channels and admission classes, #86; v36 adds
// the capture lease, #87; v44 rebuilds the call pop-out as a child window, ADR-0053;
// v45 adds update:getChannel, update:setChannel, and update:channelChanged, #95).
//
// This is deliberately its own file rather than folded into `main.test.ts`: the two
// exported numbers are the whole contract, and pinning them beside the 5,000-line
// suite would bury a one-line regression under unrelated noise. See
// `internal-reference` § "The two contract numbers" for what each governs.
import { describe, expect, it } from 'vitest';

import { IPC_CONTRACT_VERSION, SPA_MIN_CONTRACT } from '../../../src/main/ipcContract';

describe('IPC contract numbers', () => {
  it('ships contract 57 and demands 51', () => {
    // v36 (`electron.capture.*`) is feature-detected by the renderer
    // (`typeof globalThis.electron?.capture?.acquire === 'function'`), so a shell below
    // 36 keeps today's capture behaviour: capability, not demand.
    // v37 (account-erasure deep link) is a main-to-renderer event; an older SPA ignores it.
    // v33 (`tray:setStatus` / `tray:action`) is feature-detected by the renderer
    // (`typeof globalThis.electron?.traySetStatus === 'function'`), so an older shell
    // just keeps a static tray: capability, not demand.
    // `mfaWebauthnOptions` is optional (a shell without it leaves the refresh
    // challenge without a security key, as before), so the SPA's own minimum demand
    // does not move even though the shell's own capability does.
    // v39 (`electron.selfHosted.mediaEndpoint`) is feature-detected by voice
    // joining, so a renderer running in an older shell retains its baseline.
    // v40 (`electron.audiocap.listTargets` + optional `audioTargetToken` on `start`)
    // is feature-detected by the Linux app-audio chooser (Desktop #202), so shells
    // below 40 keep video-only on Linux.
    // v43 (`electron.webauthn`) is feature-detected by `utils/webauthnCeremony.ts`, so a
    // shell below 43 keeps refusing security keys on the bundled renderer.
    // v44 (the call pop-out as a child window) is feature-detected by the renderer
    // (`typeof globalThis.electron?.pip?.setAlwaysOnTop === 'function'`), so an older
    // shell just has no pop-out: capability, not demand.
    // v45 (`update:getChannel` / `update:setChannel` / `update:channelChanged`) is
    // feature-detected by AboutUpdateSection and ClientConfigService, so an older
    // shell falls back to Stable discovery without crashing.
    // v46 adds `update:getAutoUpdate`, `update:setAutoUpdate`, `update:autoUpdateChanged`,
    // `update:getReleaseNotes`, `voice:savePendingUpdateRejoin`, `voice:consumePendingUpdateRejoin`,
    // and tray action `'confirm-update-restart'` (all feature-detected in the renderer).
    // v47 adds `auth:stageRegistrationE2EEKeys` (feature-detected by
    // `stageRegistrationE2EESessionKeys`) and optional `registrationNonce` on
    // `storeRefreshToken`, plus optional `apiBase` on `restoreSession`.
    // v48 adds `sso:consumePendingAgeAssurance` (Desktop #50, feature-detected
    // by the renderer so pre-48 shells degrade cleanly to DOB attestation).
    // v49 (Self-Hosted#112) adds `connection:serviceDescriptor`, `SelfHostedProbeInput`,
    // and `status: 'incompatible'` on `selfHosted:probeServer`; feature-detected.
    // v50 (Desktop#88) adds six foreground-only `app-global-mutate` catalog channels:
    // `connection:list`, `connection:open`, `connection:checkReachability`,
    // `connection:setLabel`, `connection:clearSignIn`, and `connection:forget`;
    // all feature-detected in `useConnectionsCatalog`.
    // v51 adds the `credential:*` channels of the split login credential. The renderer does
    // not sign in with a password without them, so the demand moved from 19 to 51.
    // v52 adds an optional invite code argument to `sso:googleSignIn` and `sso:appleSignIn`.
    // v53 adds an optional `rejected` field to the `auth:refreshToken` result.
    // v54 (Desktop#90) adds `sso:cvnetSignIn` and `sso:cvnetCancel` for consented
    // service-scoped CVNet SSO on self-hosted connections; `SPA_MIN_CONTRACT` stays 51.
    // v55 (Desktop#89) adds `presentation:publish`, `presentation:getSnapshot`,
    // `presentation:activateTarget`, `presentation:notify`, and the
    // `presentation:updated` / `presentation:navigate` pushes for unified
    // owner-tagged cross-service navigation; `SPA_MIN_CONTRACT` stays 51.
    // v56 (Self-Hosted#114) adds `presentation:routeAction` and the
    // `presentation:action` push for cross-service modal action handoff;
    // `SPA_MIN_CONTRACT` stays 51.
    // v57 adds optional `channelId` on `PresentationNotifyTarget` and
    // `PresentationNavigateEvent` for `kind: 'community'` so channel
    // notification clicks open the notified channel; `SPA_MIN_CONTRACT` stays 51.
    // v58 adds `presentation:clear` (`connection-bound`, zero arguments) for
    // sign-out cleanup of the unified presentation index; `SPA_MIN_CONTRACT` stays 51.
    expect(IPC_CONTRACT_VERSION).toBe(58);
    expect(SPA_MIN_CONTRACT).toBe(51);
  });
});
