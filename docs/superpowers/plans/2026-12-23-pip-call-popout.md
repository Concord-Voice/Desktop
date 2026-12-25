# Implementation Plan — Call Pop-Out Rebuild (ad hoc, `pip-call-popout`)

**Spec:** `docs/superpowers/specs/2026-12-23-pip-call-popout-design.md`
**Approach:** `dynamic` | **Mode:** `on-the-loop` | **PR:** #517 (one PR, squash-merge)

The paths below are relative to `desktop/` unless they start with `docs/` or `.github/`.

## Tasks

0. **T0 — Platform proof (rows P1 to P16 pass on Linux, Windows and macOS in CI; gates merge)**
   - `scripts/pip-child-window-probe/` runs in the `Desktop engine` workflow on `ubuntu-24.04` and `windows-latest`, and in the macOS arm64 build leg.
   - Add the automated rows T0-3 to T0-7 of the spec (section 6.2) to the probe: window creation without the page's options, a refused guest, real and script-made input (T0-4, since retired), opener audio, a hidden view and a minimized window, close then reopen.
   - Run the hand rows T0-9 to T0-13 on Windows and macOS when T5 is done. Record all results in the spec's platform matrix and in the `frontend.md` platform-behavior register.
   - Owner: orchestrator. Evidence: the check runs on PR 517 and the hand-run notes.
1. **T1 — Main process, preload and IPC contract (`frontend-developer`)**
   - `src/main/connectionSession.ts`: the window-open handler admits a pop-out open (`about:blank`, name `concord-pip:<id>`, caps and rate limit) and builds the window in `createWindow`. All other opens keep the current behavior.
   - New `src/main/callPopoutWindows.ts`: the window map, window options, creation guard (opener frame and session), bounds veto, bounds memory and clamp, content protection at creation, DevTools gate, menu removal and Ctrl+W on packaged Windows and Linux, teardown. `src/main/pipOpenPolicy.ts` keeps the caps, the rate limit and `isPipId`.
   - `src/main/main.ts`, `src/main/shellWindow.ts`: remove the old PiP block and `createPipWindow`. Close the pop-outs on generation advance and destroy them in `before-quit` and `before-quit-for-update`. `getContentProtectionWindows()` lists the pop-outs.
   - `src/preload/preload.ts`, `src/main/ipcContract.ts`, `src/main/ipc/*`: add `electron.pip.setAlwaysOnTop` and `electron.pip.returnToCall` (`connection-bound` and `app-global-mutate`, exact-key payloads, `false` when refused; the `pip:return` rule of spec section 3.4), remove the old bridge methods and channels, remove the `'pip'` binding role and the `pip-scoped` class, set `IPC_CONTRACT_VERSION` to 43. `SPA_MIN_CONTRACT` does not change.
   - Depends on: nothing. Tests: T6.
2. **T2 — Visibility rule (`frontend-developer`)**
   - `src/renderer/hooks/voice/useRenderStateReporter.ts`: use the element's own document and window for the observers and the `visibilitychange` listener.
   - `src/renderer/services/voice/voiceService.ts`: a consumer gets the `visibility` pause reason only when no surface in a visible document shows it. A visible pop-out keeps camera and screen consumers running while the main window is hidden.
   - `src/renderer/services/voice/consumerPauseCoordinator.ts`: remove the PiP ownership-transfer caller text and code.
   - Depends on: nothing. Tests: T6 (`voiceService.visibility.test.ts`).
3. **T3 — Pop-out service and host (`frontend-developer`)**
   - New `src/renderer/services/voice/popoutWindows.ts`: `window.open('', name, features)` only, feature detection, `pagehide` handling, close, pin memory in `localStorage`.
   - New `src/renderer/components/Voice/PopoutHost.tsx` and `PopoutFrame.tsx`: portal into the child document, stylesheet and `<html>` attribute mirror, document title, header (Pin, Return, Close), mute and deafen keys through `voiceService`.
   - `src/renderer/App.tsx`: mount `PopoutHost` beside `<AudioOutputs />`. Remove the `isPipWindow` branches and the `/pip/:pipId` route.
   - Depends on: T1 (bridge names). Tests: T6.
4. **T4 — Pop-out content (`frontend-developer`)**
   - New `CallPopout.tsx`, `StreamPopout.tsx`, `PopoutScreen.tsx`, `PopoutParticipantCard.tsx`, their CSS, and `src/renderer/utils/ui/popoutLayout.ts`.
   - All `<video>` elements are muted and take the `MediaStream` objects from `voiceStore.participants`. No audio element is created in a pop-out.
   - Depends on: T2, T3. Tests: T6.
5. **T5 — Entry points (`frontend-developer`)**
   - `VoiceControls.tsx/.css`, `PersistentVoiceBar.tsx`, `VoiceStage.tsx/.css`, `MainView.tsx`, new `voiceControlActions.ts`. `voiceStore.ts`: remove `voiceControlsPoppedOut`, `pipWindows`, `addPipWindow`, `removePipWindow`.
   - Depends on: T3, T4. Tests: T6.
6. **T6 — Remove the old mechanism; tests (`frontend-developer` removes, `test-writer` writes tests)**
   - Delete `PipWindow.tsx/.css`, `pipVoiceClient.ts`, `pipSignalingProxy.ts`, `pipSignalingTypes.ts`, `src/main/pipSession.ts`, `src/main/pipUrl.ts`, the proxy-only methods of `voiceService.ts` (spec section 5), the `manual` pause reason, and the tests of those files.
   - Update `eslint.config.mjs`, `scripts/media-policer-probe/probe.mjs`, `.secrets.baseline`, `tests/unit/styles/contrast-pair-allowlist.txt`, `tests/integration/preload-sandbox-contract.test.ts`, `tests/e2e/connectionIsolation.spec.ts`.
   - New unit tests: main admission and teardown, IPC classification and contract version, visibility rule, service, host and mirror, each pop-out component, layout helper, entry points. `PopoutScreen` gets the pause-then-resume re-attach test.
   - Coverage on new code: 80% or more.
   - Depends on: T1 to T5.
7. **T7 — e2e and docs (`test-writer` for the e2e; `docs-writer` for docs; the orchestrator reviews the paths)**
   - e2e on the dev origin: open the pop-out, check that it is on the opener's session and that a background connection is refused. The probe covers the shared process (P1). That the call survives closing it is a hand check (handoff section 8, item 18). Rewrite `tests/e2e/connectionIsolation.spec.ts:288-302`.
   - `.claude/rules/domains/electron.md`, `.claude/rules/domains/frontend.md` (with the platform-behavior register row), `.claude/rules/domains/e2ee.md`.
   - New `docs/adr/0053-*.md`. Amend `docs/adr/0051-*.md` and `docs/adr/0052-*.md`. Update `docs/threat-model.md`, `desktop/tests/README.md` and the root `CHANGELOG.md`. The full list is spec section 9.
   - Depends on: T1 to T6.
8. **Validation and review**
   - From `desktop/`: `npm run typecheck`, `npm run lint`, `npm test`, `npm run test:e2e:electron`.
   - Phase 4: `security-reviewer` on T1 before T5 starts, then on the whole diff. Then a hands-on check of the pop-out in the running app in the dark and the light theme (handoff sections 7 and 8).
   - Phase 8: `/enhanced-pr-review` with the reviewers in spec section 7.

## Acceptance evidence

| Claim | Evidence |
| --- | --- |
| The approach works on each platform | `Desktop engine` check runs (Linux, Windows) and the macOS arm64 build leg; hand rows T0-9 to T0-13 |
| Cameras, cards and shared screens show in the pop-out | Component tests, and the hands-on check with two clients |
| Audio does not change when a pop-out opens or closes | Unit test that no consumer, producer or audio element changes; hands-on check |
| The pop-out stays on top | Hands-on check on macOS; `alwaysOnTop` row of the probe |
| Video continues when the main window is hidden or minimized | Visibility-rule unit tests; probe row; hands-on check |
| The old mechanism is gone | No match for the old names in `src/` (except history notes in `ipcContract.ts`) and the lint configuration. In `tests/`, the suites for the new pop-out name the old surface to check that it is gone. Older files still use the old words in test names, comments and sample URLs for behavior that is still valid, such as refusing another `webContents` or a hash route: `audiocapIpc.test.ts`, `ipc/trayStatusIpc.test.ts`, `spaSelfHealMainFrame.test.ts`, `frameValidation.test.ts`, `ipc/lifecycleSenderAdmission.test.ts`, `spaLoader.test.ts` and `pipOpenPolicy.test.ts` (all under `tests/unit/main/`) |
| Quality gate | New blocker and critical issues: 0. New high-confidence hotspots: 0. New-code coverage: 80% or more |
