# Call pop-out rebuild: final spec

**Status:** final design, awaiting maintainer approval. **Decision record:** ADR 0053 (to be written in T7).
**Evidence versions:** Electron 45.7.0, Chromium 156.0.8078.129.

## 1. Summary

During a voice call you can move the call into a small window that stays on top of other apps. The window shows participant cards, camera video and one screen share, with controls for mute, deafen, camera, stop sharing and leave. You can also open one extra window for each remote screen share you are watching.

The pop-out only displays the call. The main window keeps the connection, the decryption and all audio, so opening, moving or closing a pop-out does not touch sound. Closing a pop-out never ends the call.

The old pop-out was a second copy of the app with its own media connection. This change deletes it.

**How to read this spec**

- Paths starting with `src/`, `scripts/` or `tests/` are under `desktop/`. `R/` means `desktop/src/renderer/`.
- "Handoff" is the frontend handoff for this work: `2026-12-23-pip-call-popout-frontend.md`, beside this file. Where the two differ, this spec wins; section 3.9 lists the differences.
- "Probe" is `scripts/pip-child-window-probe`. Probe rows P1 to P24 are listed in section 6.
- NOT MEASURED marks engine or OS behaviour that nobody has run. Section 6 says which of those block merge.
- The architect wrote this spec from code reading and the Linux probe run. The orchestrator then added the Windows and macOS probe results in section 6.

## 2. Why the old feature failed

| # | Symptom | Cause | Where |
|---|---|---|---|
| 1 | Camera feeds vanish | A `MediaStream` cannot be cloned, so the proxy strips all four stream fields before each broadcast. The pop-out then replaces its participants with that stripped copy, which erases feeds it had already attached. | `R/services/voice/pipSignalingProxy.ts:575-607`, `R/components/Voice/PipWindow.tsx:305-306` |
| 2 | One closed stream clears a person entirely | Any `producer-closed` event wipes that user's audio, camera and screen. | `PipWindow.tsx:314-327` |
| 3 | Remote voices go silent | The pop-out consumes microphones and signals ready. The main window then pauses its own consumers. The `#/pip` route never mounts `AudioOutputs`, which plays remote audio. The pausing and the missing mount are confirmed in code. The resulting silence is inferred, not run. | `PipWindow.tsx:308,340,346`, `pipSignalingProxy.ts:499-537`, `R/App.tsx:377-379,783-786` |
| 4 | The pop-out dies outside the server view | The proxy mounts only in `MainView`. Opening direct messages unmounts it. | `R/components/MainView/MainView.tsx:354` |
| 5 | Video freezes when the main window is hidden | A hidden main document pauses every camera and screen consumer. | `R/services/voice/voiceService.ts:8581-8585,8981-8992` |
| 6 | "Screen share ended" while the share is live | The pop-out shows that text whenever it has no stream, for any reason. | `PipWindow.tsx:572` |

Causes 1 to 4 follow from running a second app. They go away with it. Cause 5 would also break a new pop-out, so section 3.5 changes the pause rule. Cause 6 is a copy rule (handoff §5).

## 3. Design

### 3.1 Process and window model

- The renderer calls `window.open('', 'concord-pip:<id>')` from a click.
- Main allows it and builds a frameless, always-on-top `BrowserWindow`.
- The child document stays at `about:blank`. It shares the opener's process, session and origin (P1, P3).
- React renders into the child with `createPortal`. Each `<video>` there uses a `MediaStream` the opener already holds.
- The child has no app, store, media transport, key or IPC authority of its own.

There are two window kinds:

| Kind | `<id>` | How many | OS title (fixed, no names) |
|---|---|---|---|
| Call | `call` | one per connection | "Concord Voice call" |
| Screen | `screen-<userId>` | one per remote sharer | "Concord Voice screen share" |

The id uses the user, not the producer. A codec change replaces the producer, and a producer id would let a second click open a duplicate window.

**Open and find with the empty URL only.** `window.open('', name)` on a live window returns it untouched (P12). `window.open('about:blank', name)` on a live window erases its document, and no veto stops that (P13).

### 3.2 Admission and window creation (main)

Main decides in the opener's existing `setWindowOpenHandler` (`src/main/connectionSession.ts:578-589`). There is no arming IPC.

**Handler checks, all in the same tick.** The open is allowed only when every one holds:

1. `url === 'about:blank'`.
2. `frameName` is `concord-pip:` plus an id that passes `isPipId` and is either `call` or `screen-` plus at least one character.
3. `mayExternalize(contents, deps)` is true: the bound, live primary of the foreground connection (`connectionSession.ts:521-527`).
4. The opener's main-frame URL passes `isPermittedFrameUrlForKind` for its service kind.
5. The caps and rate pass: 12 windows per process, 6 per connection, 8 opens per 3 seconds per connection (`src/main/pipOpenPolicy.ts`).

Any other call keeps today's path unchanged: https goes to the OS browser when allowed, and the open is denied. The page sees a refusal as `null` (P10).

Check 4 is needed because `mayExternalize` does not test the document's URL. `registerIpc` does, so without it this path would be weaker than the `app-global-mutate` channel it replaces.

**Why no arming IPC.** It would close no attack. A compromised main frame can call the IPC as easily as `window.open`. A stale document can call neither. No renderer option is left to validate. A subframe is caught below, where main can see the calling frame.

**`createWindow` steps, in order:**

1. Build the `BrowserWindow` with `show: false`, from main-chosen options plus the guest `webContents` and `webPreferences` that Electron passes in. Do not spread the rest of `options`, because the page's `features` string fills it (P9).
2. Apply content protection with the existing helper, `applyContentProtectionAtCreation`.
3. Guard: `child.webContents.opener` is non-null and has the same `frameTreeNodeId` as the opener's `mainFrame`, and `child.webContents.session` is the service's session (P2, P3). This refuses a subframe (P11) and a `noopener` call. The guard also requires that the opener's connection is still the foreground one. The handler checked that a moment earlier, and a connection that was disposed or left the front in between would get a window that nothing ends.
4. If the guard fails: do not show or record the window, return the guest `webContents`, and call `destroy()` on a later tick. Leave any existing window with that id alone. Measured: the window is never visible and the page sees it closed (P18).
5. Veto `content-bounds-updated`, so the page cannot move or size the window (P8).
6. Record the window under `<connectionId>:<id>` with the opener's `ConnectionRef`. If that key already holds a closing window, destroy the old one. A `closed` handler removes the entry only if it still points at its own window.
7. Show the window.

**Window options:** `frame: false`, `hasShadow: false`, `alwaysOnTop: true`, `skipTaskbar: true`, `resizable: true`, `fullscreenable: false`, `maximizable: false`, `minimizable: false`, `backgroundColor: '#000'`, and the fixed title. `minimizable: false` matters: a minimized window with no taskbar entry cannot be found again.

**The child stays unbound.** There is no `bindSender` call and no registry entry. The global `web-contents-created` hook (`src/main/main.ts:4360-4386`) already gives an unbound `webContents` a gate that refuses navigation (P7), denies `window.open`, and denies permissions. Every bridge call that arrives from it is refused, whether or not a preload bridge exists there. The design does not rely on the bridge being absent.

**Where the code goes.** A new module, `src/main/callPopoutWindows.ts`, owns the map, bounds, creation and teardown. `connectionSession.ts` reaches it through one new `ConnectionSessionDeps` member, so it does not import shell state. `pipOpenPolicy.ts` keeps the caps, the rate limit and `isPipId`.

### 3.3 Bounds, pin, menu and focus

| Topic | Rule |
|---|---|
| Sizes | Call: 400x300, minimum 240x180. Screen: 480x294, minimum 240x160. |
| Bounds memory | Main keeps the last bounds per kind, in memory, for the app session. The page reads wrong geometry (P9), so it cannot do this. |
| Position | First open: bottom right of the shell's display, with a small margin. Every open is clamped to a display work area. If another pop-out is already at that position, offset the new one. |
| Events | Listen to `move` and `resize`. `moved` and `resized` are macOS and Windows only (`electron.d.ts:2710`, `2810`). |
| Pin | Every window opens pinned. The renderer stores the choice per kind in `localStorage` under `concord:popout-pinned` and unpins after opening. |
| DevTools | On `devtools-opened`, close it unless `!app.isPackaged \|\| readDeveloperModePref()`. In production the default application menu applies to a focused pop-out, and DevTools there is a console in the app's own process. |
| Menu | Packaged Windows and Linux: `removeMenu()`, plus a main-side Ctrl+W close through `before-input-event` (precedent: `src/main/billing/billingWindow.ts:286`). macOS keeps the default menu. Its Reload and Close items reach the opener as `pagehide` (P14, P15). |
| A close the page holds | Ctrl+W, the macOS Close item and the OS ask the page first, and the page can hold that with `beforeunload` or be too busy to answer (P16). The window has no frame, so this is the user's only way to close a pop-out that the page will not close. On the window's `close` event (P22) main waits 1000 ms and then calls `destroy()` if the window is still there. |
| Zoom | The app's UI scale does not reach the pop-out (P6). On macOS a menu zoom affects pop-outs only. Accepted. |
| Focus an open window | "Show Pop-Out" calls `child.focus()`. On Linux X11 that does not move OS focus, although `BrowserWindow.focus()` from main does (P24, measured 2026-12-23 with a window manager). Windows and macOS: the probe prints the row in CI. The service reads `child.document.hasFocus()` 250 ms later, on the main window's timer. If the window did not take focus, the service closes and reopens it at the remembered bounds, with no second click; close then open of the same name in one task gives a new live window (P21). Do not add a "show" channel. |

### 3.4 Bridge and IPC contract

`electron.pip` is a new namespace with two methods.

| Method | Channel | Class | Payload | Reply | Refused |
|---|---|---|---|---|---|
| `setAlwaysOnTop(id, flag)` | `pip:setAlwaysOnTop` | `connection-bound` | exactly `{ id, flag }`; `isPipId(id)`; `typeof flag === 'boolean'` | `true` when applied | `false` |
| `returnToCall(id)` | `pip:return` | `connection-bound` | exactly `{ id }`; `id === 'call'` | `true` when the shell shows that connection | `false` |

Both look up `<sender connectionId>:<id>`. Another connection's window is the same as an absent one.

**`pip:return` rule.** The sender's call pop-out must exist. Then:

- If the sender is the foreground connection, main shows, restores and focuses the shell.
- If the sender is in the background, main also requires a real input event delivered to that pop-out in the last 1000 ms. Main then activates the connection with `activateConnection`.

The input check stops a hidden connection promoting itself. Becoming the foreground grants the `app-global-mutate` channels, such as opening the OS browser. Each input allows one switch: main clears the recorded time when it uses it, so a connection cannot switch again on the same click after the user goes elsewhere. An `isFocused()` check is not enough, because a window can have focus with no input from the user.

Main records the time of `input-event` events of type `mouseUp`, `keyDown`, `rawKeyDown`, `keyUp`, `touchEnd`, `gestureTap` or `pointerUp` on the child. Electron documents `input-event` as "Emitted when an input event is sent to the WebContents". Measured on the three OSes (P19): a click, `mouseup`, `pointerup` or `keydown` that script makes emits none of these, and input delivered to the child emits `mouseUp`, `rawKeyDown` and `keyUp`.

A screen reader may press the button without an input event. In that case Return still works for the foreground connection, and a background connection gets the refusal text in section 3.9.

**Contract numbers.** `IPC_CONTRACT_VERSION` goes from 42 to 43. `SPA_MIN_CONTRACT` stays 19.

| Pairing | Result |
|---|---|
| Older renderer, new shell | It finds no `openPipWindow` and hides its entry points (`VoiceControls.tsx:556,674`, `PersistentVoiceBar.tsx:45,157`, `VoiceStage.tsx:273`). `onPipClosed` and `onPipOpened` are optional-chained. |
| New renderer, older shell | It finds no `electron.pip.setAlwaysOnTop` and hides its entry points. That shell denies the `window.open` anyway. |

**Other class changes.** `connection:whoAmI` admits a bound primary only. `app:getVersion` becomes `app-global-read`.

### 3.5 Visibility rule

A surface **shows** a source when its element intersects the viewport and its own document is visible.

| Source | Pause for `visibility` when |
|---|---|
| Camera, at least one surface known | no known surface shows it |
| Camera, no surface known | the main document is hidden |
| Screen | the main document is hidden and no screen surface shows it |

With every surface in the main window, this gives the same result as today.

- `setRemoteVideoRenderState` passes `visible && focusedWindow` to the camera pause check.
- The screen rule runs on `visibilitychange`, on a screen render-state report, and on a screen tile removal. Today it runs only on `visibilitychange`.
- `useRenderStateReporter` reads `visibilityState`, `visibilitychange`, `IntersectionObserver` and `ResizeObserver` from `el.ownerDocument` and its `defaultView`. It falls back to the globals when one is missing.
- The other pause reasons (`ignis`, `stream-mute`) do not change. The `manual` reason is deleted.
- Layer demand still uses the main window's pixel ratio. A pop-out on a sharper display may get a lower layer. This affects quality only.

**Deadlock to avoid.** The card must mount its laid-out `<video>` and its reporter as soon as the stream exists, with the avatar on top until the first frame. If it waits for a frame, a camera that starts while the main window is hidden is never reported as shown. It then stays paused, and the frame never arrives.

### 3.6 Renderer architecture

The handoff owns the detail: files and props (§2), layout and tokens (§3), controls and entry points (§4), states and copy (§5), keyboard and screen reader (§6). An implementer or reviewer must not get these points wrong:

1. `PopoutHost` mounts in `AuthenticatedLayout` beside `<AudioOutputs />`, under the same `isInVoice` test, in its own `ErrorBoundary`. Portal events bubble through the React tree, so no ancestor may have key or click handlers.
2. Open the window from the click handler, never from an effect.
3. In the same task as the open, attach one `pagehide` listener to the child window. On `pagehide`, unmount the portal and call `close()`. Ignore it from a window that is no longer the current one for its id.
4. Check `child.closed` before each use of a stored window. Electron does not promise `pagehide` after `destroy()`.
5. Mirror every attribute of `<html>` (theme, font, contrast, motion and the inline `style`) and every stylesheet in `<head>`. Keep both live with `MutationObserver`.
6. Take `document`, observers and timers from the child's own window. Never use `requestAnimationFrame`, which belongs to the hidden opener. Never use `instanceof HTMLElement` on a child element.
7. `PopoutScreen` is the fifth screen-share surface. It takes a required `remotePaused` prop, withholds the stream while paused, and has a test that pauses, resumes and sees the video re-attach.
8. Inside a pop-out, add no menu, tooltip component, toast or second portal. Those mount on the main document.
9. No new store. Remove the four pop-out fields from `voiceStore`.
10. UI text never says "PiP".

**Shortcuts.** Key presses in the child do not reach the main document's listener. The pop-out's own `keydown` listener handles `toggle-mute` and `toggle-deafen` only, through `keyboardShortcutService.matchesCombo`. It calls the same guarded `voiceService` handlers as the buttons. Do not forward to the registered shortcut handlers (`R/hooks/ui/useKeyboardShortcuts.ts`): `MainView` registers them, and a pop-out also runs while `MainView` is not mounted (section 10).

### 3.7 Lifecycle and teardown

| Event | Result |
|---|---|
| User closes the pop-out | `pagehide` reaches the opener (P15). The portal unmounts. The call continues. |
| User closes it with Ctrl+W, the menu or the OS, and the page holds the close | Main destroys the window 1000 ms after `close` (section 3.3) |
| Pop-out reloads from the macOS menu | `pagehide` (P14). The opener closes the window. |
| Call ends, logout, or capture moves elsewhere | `PopoutHost` unmounts and closes every window |
| Reconnecting | Windows stay open, as `AudioOutputs` does |
| Main window hidden, minimized or in the tray | Windows stay open and keep playing |
| Another connection comes to the front | Windows stay open. The call and the capture lease stay with their connection. |
| Opener document replaced, crashed or disposed | Main destroys its windows on generation reasons `document`, `renderer-gone` and `disposed`. Credential reasons do not. `disposed` also clears the open-rate history. |
| Main window closes | Its connections are disposed, so their pop-outs are destroyed |
| Quit or update install | Both quit hooks (`main.ts:2428`, `2442`) destroy every pop-out straight after `isQuitting = true`. Use `destroy()`, because `beforeunload` can hold a `close()` (P16). |

Main sends no "opened" or "closed" message. Main also must not destroy a pop-out on `did-start-navigation`: creating one produces the same event as a reload.

### 3.8 Audio and E2EE

**Audio.** Remote audio plays from `AudioOutputs` in the main document, and nothing here moves it.

- Every pop-out `<video>` is `muted` and takes only `videoStream` or `screenStream`.
- Pop-out code creates no `<audio>` element and no `AudioContext`.
- Opening or closing a pop-out adds or removes no pause reason on any audio consumer.
- The three old paths that touched audio are deleted: the pop-out's microphone consumers, the ready signal, and the `manual` pause.

**E2EE.** This change removes a key path and adds none. Consumers, receivers and decrypt transforms stay where they are, attached at receiver creation. No key, ICE credential or session token leaves the main document, so the frame-key RPC and its `BroadcastChannel` are deleted. Decrypted video is drawn by the process that already decrypts it. The fail-closed rules in `e2ee.md` do not change. T6 checks `R/workers/e2eeProtocol.ts` for a decrypt-only path that only the old pop-out used.

### 3.9 Changes to the frontend handoff

| Handoff | Ruling |
|---|---|
| §4 Return: on `false`, leave the pop-out open | Also call `setVideoSlotError("Couldn't switch to the call. Open Concord Voice and select it there.")`. Otherwise the button does nothing visible. |
| §6: add no Ctrl/Cmd+W handler | Still true for the renderer. On packaged Windows and Linux main adds Ctrl+W, because `removeMenu()` removes the accelerator. |
| §5 card and screen placeholders | Mount the `<video>` first and cover it (section 3.5). |
| §10 questions | 1: yes, with the rule in section 3.4. 2: yes, for the app session. 3: NOT MEASURED, with the fallback in section 3.3. 4: `screen-<userId>` confirmed. |

## 4. Security

### 4.1 Trust boundaries

The page is untrusted: it may be remote code or a self-hosted server's connection. Main decides whether a window exists, its size and position, its protection and its lifetime. The pop-out document has the page's authority over its own pixels and nothing more.

### 4.2 Surfaces

| Surface | Admission | Threat | Control |
|---|---|---|---|
| `window.open` allow path (changed) | five handler checks, then the creation guard | A hidden connection raises a window | Foreground check in the handler, and again in the creation guard |
| | | A subframe or `noopener` caller opens one | Opener frame compared with the main frame |
| | | A look-alike document at another URL opens one | Permitted-URL check for the service kind |
| | | Window flood | Caps and rate limit, per connection and per process |
| | | Hostile `features` string | Main ignores it |
| | | A full-screen overlay used for phishing | Main sets size and position; the page cannot change them; not fullscreenable |
| Child document (new) | none; unbound | It navigates to a real site | Navigation gate refuses (P7) |
| | | It opens windows, or asks for the camera | Denied for an unbound sender |
| | | It calls the bridge | Refused; no binding |
| `pip:setAlwaysOnTop` (changed) | `connection-bound` | Pinning another connection's window | Key built from the sender's own connection |
| `pip:return` (new) | `connection-bound` plus the rule in 3.4 | A background connection promotes itself | Real input to its own pop-out required, and each input allows one switch |
| DevTools on a pop-out | menu accelerator | Console in the app process | Closed unless development or developer mode |
| Private `BroadcastChannel`, session token, frame-key RPC (removed) | n/a | Same-origin script reads key material | The surface no longer exists |

### 4.3 Accepted residuals

1. A compromised page can draw anything in its own pop-out, which stays on top after that connection goes to the background. The old pop-out allowed the same. Size, position and count are bounded, and the user can always close one: Ctrl+W, the macOS Close item or the OS close ends the window within a second, whatever the page does (section 3.3).
2. A user can be tricked into clicking in such a window, which can then bring its own connection to the front. The connection becomes visible when that happens.
3. With content protection off, a pinned pop-out appears in your own whole-screen share, and can appear in the share picker. The existing setting covers it.
4. Content protection is best effort. The probe shows that the flag is on for a pop-out on macOS and Windows. Whether a screenshot then hides the pop-out is NOT MEASURED (T0-10).
5. A crash of the call's renderer also ends its pop-outs. They share a process.

### 4.4 What reviewers must check

- No `await` between the handler's checks and the returned decision.
- The creation guard runs before the window is shown or recorded, and a refused guest is destroyed.
- `createWindow` does not spread the renderer-influenced options.
- No code calls `bindSender` for a pop-out, and `BindingRole` has no `'pip'` member.
- `sandbox`, `contextIsolation` and `nodeIntegration` are never changed for the child.
- Both quit hooks use `destroy()`.
- No pop-out `<video>` is unmuted or takes a stream with an audio track.
- No log line contains a user id, window name or stream label.

## 5. What is removed

| Area | Removed |
|---|---|
| Main files | `src/main/pipSession.ts`, `src/main/pipUrl.ts` |
| Main code | The block at `main.ts:3883-4244`; `createPipWindow`, `destroyPip` and `pipWindows` in `shellWindow.ts`; `closePipsPinnedToStaleOrigin`; `isPipOpenOptions` and `PipOpenOptions` |
| Registry | `record.pips`, `pipSpaOrigins`, `pipSpaOriginFor`, the `pipSpaOrigin` parameter, the `'pip'` role, both `PIP_OR_PRIMARY` constants, the `pip-scoped` class |
| Channels | `pip:open`, `pip:close`, `pip:session`, and the pushes `pip:opened` and `pip:closed` |
| Preload | `openPipWindow`, `closePipWindow`, `setPipAlwaysOnTop`, `onPipClosed`, `onPipOpened`, `getPipSession` |
| Renderer files | `PipWindow.tsx`, `PipWindow.css`, `pipVoiceClient.ts`, `pipSignalingProxy.ts`, `pipSignalingTypes.ts` |
| Renderer code | The `#/pip` route and `isPipWindow` branches in `App.tsx`; the proxy hook in `MainView.tsx`; `voiceControlsPoppedOut`, `pipWindows` and their actions in `voiceStore.ts` |
| `voiceService.ts` | `pauseConsumer`, `resumeConsumer`, `emitPreferredLayersForConsumer`, `getConsumerIdsBySource`, `getRouterRtpCapabilities`, `getConsumerMeta`, `deriveFrameKeyForPip`, `forwardToServer`, `getIceServersForPip`. In the renderer source only the proxy calls them. |
| Lint | The `NC-1` selector in `eslint.config.mjs:416-448` keeps only `iceServers` |
| Other config | Two `.secrets.baseline` entries; `tests/unit/styles/contrast-pair-allowlist.txt:122-128`; the `#/pip/` filter at `scripts/media-policer-probe/probe.mjs:87` |
| Tests | The suites for deleted files; `tests/helpers/broadcastChannelMock.ts` and `fanoutBroadcastChannel.ts` if nothing else uses them |

`BindingRole` keeps its field and parameter with the single value `'primary'`. Removing the type would widen the diff for no behaviour change.

Rules passages that describe the old mechanism are listed in section 9.

## 6. Platform matrix

### 6.1 Probe rows

The probe uses a test scheme (`probe://app`), not the real app origins. It runs in CI on each pull request that touches it. Results on pull request 517:

| OS | Where it ran | Result |
|---|---|---|
| Linux x64 (xvfb) | `Desktop engine / ubuntu-24.04`, and by hand in the development container | Every judged row passed |
| Windows x64 | `Desktop engine / windows-latest` | Every judged row passed. In the first run one control row failed: the probe expected an exact 500x400 window after `resizeTo(500, 400)`, and a framed window on Windows reports its outer size, 516x408. That row now accepts the outer size. |
| macOS arm64 | `Build unsigned artifact (macos-arm64)` on a `macos-15` runner, which runs the same probe runner | Every judged row passed |

Rows that are reported, not judged, and differ by OS:

- Content protection applied in `createWindow` reads back as on for macOS and Windows. Linux has no content protection.
- The geometry the opener reads from the child is wrong on Linux and macOS and plausible on Windows. Main owns the bounds on every OS.
- With the opener hidden, the received stream rendered 91 frames in 3 seconds on Linux and Windows and 40 to 49 on the macOS runner. The rows are judged on frames advancing, not on a rate.
- The opener's `setInterval(100)` fires about once a second while its window is hidden and it plays no audio, and at the full rate while it plays audio. Pop-out code must not depend on either.

The real app origins are NOT MEASURED by the probe. The e2e test in T7 covers `app://concord`.

| Row | Behaviour |
|---|---|
| P1 | The child shares the opener's process and is scriptable from it |
| P2 | Main can read the opening frame inside `createWindow` |
| P3 | The child runs in the opener's session |
| P4 | Local streams, and received streams that pass a script transform, play in the child. They keep playing with the opener's window hidden for about 4.5 seconds. |
| P5 | Opener script and observers keep working on the child while the opener is hidden |
| P6 | The opener's stylesheets and theme attribute apply. Its zoom does not reach the child. |
| P7 | The child cannot be navigated to a real URL and cannot open a window |
| P8 | The bounds veto stops `resizeTo` and `moveTo` |
| P9 | The `features` string reaches main as options. The opener reads wrong window geometry. |
| P10 | A denied open returns `null` |
| P11 | A subframe's open reaches the handler, and main can tell it apart |
| P12 | `window.open('', liveName)` returns the live window untouched |
| P13 | `window.open('about:blank', liveName)` erases it; no veto fires (reported, not judged) |
| P14 | A child reload fires `pagehide` in the opener |
| P15 | Closing the child fires `pagehide` in the opener |
| P16 | `beforeunload` can hold `close()` but not `destroy()` |
| P17 | A window built from main's own options plus only the guest `webContents` and `webPreferences` works. Main's bounds apply, not the page's. A `features` string that asks for Node access, no isolation, no sandbox and a `<webview>` tag changes nothing. |
| P18 | A guest that main refuses inside `createWindow` is never visible and is destroyed. The page gets a window object that reports closed. |
| P19 | Script-made click and key events on the child do not reach main as `input-event`. Input delivered to the child does. |
| P20 | The opener's audio keeps playing when a child opens, when children close, and while the opener is out of sight. The child's video keeps playing while the shell window is hidden, while the opener's view is hidden with `setVisible(false)`, and while the shell window is minimized (the minimize row does not run under xvfb). |
| P21 | `close()`, then `window.open('', sameName)` in the same task, gives a new live window (reported, not judged) |
| P22 | Main hears the window's `close` event for a close that the page then holds with `beforeunload` |
| P23 | Electron accepts `sandbox`, `contextIsolation`, `nodeIntegration` and `webviewTag` set again on a guest's `webPreferences`, and the child reports those values |
| P24 | Whether the opener's script can move OS focus to its pop-out with `focus()`, with and without a user gesture and from a hidden view, against main's `BrowserWindow.focus()` as the control (reported, not judged). Linux X11 with a window manager, 2026-12-23: the control takes focus and the script never does. A headless runner has no window manager, so the control fails there too and the row says nothing. |

A separate React 19 portal harness also passed on Linux: clicks and key presses reach React handlers, updates work while the opener is hidden, and close and reopen are clean. It is not in the repository. The e2e test in T7 replaces it.

### 6.2 T0 checks

"Automated" rows go into the probe. "Hand" rows need a person at that OS. Record every result in the register row.

| # | Check | How | Where | If it fails |
|---|---|---|---|---|
| T0-1 | P1 to P16 | Automated | Windows x64, macOS arm64 | **Blocks merge.** If P1 to P5 fail, stop and return to the architect. **Result: passed on both (section 6.1).** |
| T0-2 | Open, play and style a pop-out from `app://concord`, `spa-cache://concord` and the remote renderer origin | The T7 e2e test for `app://`; hand for the others | One OS each | **Blocks merge** |
| T0-3 | Creation with only the guest contents and main's own options; a refused guest never shows, is destroyed and does not crash; a hostile `features` string gives the child no Node access | Automated | Linux, Windows, macOS | **Blocks merge. Result: passed on the three (P17, P18).** |
| T0-4 | Real input emits `input-event`; `element.click()` and a dispatched event do not | Automated; "real" input is injected with `sendInputEvent` | Linux, Windows, macOS | `pip:return` serves the foreground connection only. **Result: passed on the three (P19).** |
| T0-5 | Opener audio keeps playing while a pop-out opens, closes, and the opener is hidden | Automated | Linux, Windows, macOS | **Blocks merge. Result: passed on the three (P20).** |
| T0-6 | The child keeps playing when the opener's view is hidden with `setVisible(false)`, when the window is minimized, and for 6 minutes | Automated for the first two; hand for 6 minutes | Windows, macOS | **Blocks merge. Result: the two automated rows passed on Windows and macOS (P20). The 6-minute run is still owed.** |
| T0-7 | Close, then `window.open('', sameName)` in the same task, gives a new window | Automated | Linux, Windows, macOS | The service waits for `closed` before it reopens. **Result: a new live window on the three (P21).** |
| T0-8 | `child.focus()` raises a covered pop-out | Automated, reported (P24); hand if the CI control fails | Linux, Windows, macOS | Close and reopen in the same click. **Result on Linux: it does not, so the service closes and reopens.** |
| T0-9 | Always on top of another app's normal window; drag by the header; resize by the edge | Hand | Windows, macOS, Linux X11 | **Blocks merge** |
| T0-10 | Content protection hides the pop-out from a screenshot | Hand | Windows, macOS | Record in the residuals |
| T0-11 | `removeMenu()` removes the Reload and DevTools keys; the DevTools gate closes it | Hand, packaged build | Windows, macOS | Block those keys in `before-input-event` |
| T0-12 | Hardware-decoded camera and screen video show in the pop-out | Hand, two clients | Windows, macOS | **Blocks merge** |
| T0-13 | Behaviour over another app's full-screen Space, with and without `setVisibleOnAllWorkspaces` | Hand | macOS | Input to the question in section 11 |

The probe workflow has Ubuntu and Windows legs. The macOS arm64 build leg of `build-desktop.yml` runs the same probe runner on each pull request, so the automated rows have a macOS run with no workflow change.

### 6.3 Known platform limits

- **Wayland:** the compositor may ignore always-on-top. The Pin title already says some systems override it.
- **Windows exclusive full screen:** such apps, mostly games, cover the pop-out.
- **macOS full-screen Spaces:** v1 does not call `setVisibleOnAllWorkspaces`. Electron documents that the call changes the app's process type and "will hide the window and dock for a short time every time it is called". See section 11.

## 7. Tasks

All tasks ship in one pull request, because a half-removed mechanism would leave two pop-outs.

| Task | Owner | Depends on | Tests owed | Acceptance evidence |
|---|---|---|---|---|
| **T0** New probe rows (T0-3 to T0-7), CI runs on the three OSes, register row | Main-process implementer; a person for hand rows | none; T0-9 to T0-13 need T5 | the probe itself | Section 6.2 results recorded. Gates merge. |
| **T1** Main, preload, IPC, contract 43 | Main-process implementer | none | Each handler check refused on its own; guard refusal; duplicate key; caps; every teardown reason; both quit hooks; bounds clamp; `pip:return` foreground, background with input, background without; exact-key payloads; `channelClassification`; preload bridge | Unit tests pass; `npm run typecheck` |
| **T2** Visibility rule and reporter | Frontend implementer | none | Every row of the 3.5 table crossed with main visible or hidden; surface removal; the reporter using a second document; the deadlock case | `voiceService.visibility.test.ts` passes, with its existing cases unchanged where all surfaces are in the main window |
| **T3** Host, window service, style mirror | Frontend implementer | T1 types | Open, find, close, stale `pagehide`, `closed` check, null open, late stylesheet, attribute change, StrictMode, unmount closes all | Unit tests pass |
| **T4** Content, controls, accessibility | Frontend implementer | handoff props | `popoutLayout` pure functions; control states; status priority; pause and resume re-attach; only muted videos; no pause calls on audio consumers; shortcut path | Unit tests pass; handoff §7 checks rendered |
| **T5** Entry points | Frontend implementer | T3, T4 | Shown and hidden by feature detection; open, show, refused | Unit tests pass |
| **T6** Delete the old mechanism | Main-process and frontend implementers | T1, T3, T5 | Suites for deleted files go; surviving suites lose only their pop-out cases | The search in section 8.2, row 10; lint and typecheck |
| **T7** e2e and docs | Test and docs writers | T1 to T6 | e2e: open the pop-out in a real build; it shares the opener's session and process; the call survives closing it. Rewrite `connectionIsolation.spec.ts:288-302`. | `npm run test:e2e:electron`; docs in section 9 |

- T1, T2 and the unblocked part of T4 can run in parallel.
- Run the automated T0 rows first. A failure in P1 to P5 on Windows or macOS changes the design.
- **Phase 4 review:** security-reviewer on T1 before T5 starts.
- **Phase 8 review:** security-reviewer, code-reviewer, frontend-reviewer, docs-reviewer, scope-reviewer. Also request E2EE coverage. If no verified specialist is available, record it as unmet.
- **Protected paths touched:** `desktop/src/preload/`, `desktop/src/main/ipc`, `/e2ee`, `.github/workflows/`, `.secrets.baseline`.

## 8. Acceptance criteria

### 8.1 Mandatory

| Criterion | Threshold |
|---|---|
| New blocker or critical issues | ≤ 0 |
| New high-confidence security hotspots | ≤ 0 |
| New code coverage | ≥ 80% |

### 8.2 Functional

Handoff §8 has the full hand-check list. "H" numbers refer to it.

| # | Criterion | Verified by |
|---|---|---|
| 1 | Every participant has a card in the pop-out. Cameras appear and disappear on the right card, and no other feed is affected. | T4 unit tests; H1, H2 with two or three clients |
| 2 | A tuned-in remote share shows in the call pop-out, and in its own screen pop-out. | T4 unit tests; H6, H10 |
| 3 | A paused share shows its placeholder, and its video returns on resume. | T4 re-attach test |
| 4 | The pop-out stays above other apps' normal windows while pinned. | T0-9; H1, H16 |
| 5 | Remote audio does not drop, double or change volume when a pop-out opens, moves, resizes or closes. | T4 unit tests; T0-5; H3 |
| 6 | Video and audio continue with the main window minimized or in the tray for 5 minutes. | T2 unit tests; T0-6; H4 |
| 7 | The pop-out keeps working in direct messages, settings, another server, and with another connection in front. | T3 unit tests; H5, H17 |
| 8 | Closing a pop-out never ends the call. Leaving the call closes every pop-out. | T7 e2e; H18 |
| 9 | Mute and deafen from the pop-out, by button or shortcut, stop and restore audio, and respect a moderator's lock. | T4 unit tests; H13, H14 |
| 10 | No old mechanism remains: a search of `desktop/src` for `BroadcastChannel`, `pip-scoped`, `#/pip`, `openPipWindow` and `getPipSession` finds nothing except history notes in `ipcContract.ts`. | T6 |
| 11 | A subframe, a background connection, an unknown name and an over-limit open are each refused. | T1 unit tests; T0-3 |
| 12 | Old and new renderer and shell pairings hide the entry points and break nothing else. | T5 unit tests; H25 |
| 13 | Docs in section 9 ship in the same pull request. | docs-reviewer |

Today only the old pop-out constructs a `BroadcastChannel` in `desktop/src`.

## 9. Docs to update

| Path | Change |
|---|---|
| `.claude/rules/domains/electron.md` | Replace § "PiP channel authentication" and the PiP parts of § "Sender-frame validation" and § "Window quit lifecycle". Remove `pip-scoped` from the admission table. Update content protection, `whoAmI`, zoom, audiocap, open-external and self-heal notes that name PiP. Old references: lines 111-113, 927, 970, 1068, 1122, 1172, 1214-1217, 1275, 1339, 1492-1525, 1572-1599, 1659, 1826, 1851-1853. |
| `.claude/rules/domains/frontend.md` | Platform-behavior register: add the child-window row, citing `scripts/pip-child-window-probe` and the T0 results. Change "All FOUR screen render surfaces" (line 1217) to five. Replace the PiP ICE, capture-lease and channel-authentication passages (1232-1253, 1474, 1590-1684, 1769-1806, 2534). |
| `.claude/rules/domains/e2ee.md` | Remove the PiP key section (662-704). State that a pop-out holds no key. |
| `docs/adr/0053-*.md` (new) | The display-only child window, the options rejected, and the residuals in section 4.3. Check that 0053 is still free before merge. |
| `docs/adr/0051-connection-context-isolation.md` | Amend the PiP bullets (90-92), the class table (163, 581), findings S-2, S-3, RT3, RT4 and RT5, and the test list. Mark them superseded by 0053. |
| `docs/adr/0052-exclusive-capture-lease.md` | Line 118: a pop-out is unbound, so its requests are denied as unbound. |
| `docs/threat-model.md` | S1 (channel count and contract version; recount from the table, 84 expected), S7 and B5 (one allowed `window.open` shape), and objective 2 (line 159). |
| `desktop/tests/README.md` | Remove the `BroadcastChannel` helper note if T6 deletes those helpers. |
| `CHANGELOG.md` | One **Voice** line under Fixed in `[Prerelease]`: the call pop-out was rebuilt, video and screens show, audio stays in the main window. One line under Removed for the separate controls-only pop-out. |

Leave history alone: ADR-0043, dated specs and plans, and old changelog entries.

## 10. Out of scope and deferred

- **Chat media player picture-in-picture** is a different feature and is not touched: `Chat/AttachmentDisplay.tsx`, `MediaControlsBar.tsx`, `ThemedMediaPlayer.tsx`, `useMediaPlayer.ts`.
- **Mute and deafen shortcuts in the main window.** Their handlers (`useKeyboardShortcuts.ts`) are not changed here. Pull request 518 fixed them separately: they now make the same `voiceService` calls as the buttons.
- Starting a screen share from the pop-out. The picker opens in the main window, which may be hidden.
- Bounds that survive an app restart.
- Matching layer demand to the pop-out's own display density.
- Everything in handoff §9.

## 11. Open question for the maintainer

**On macOS, should a pinned pop-out also float over other apps in full screen?**

- **Default in this spec: no.** The pop-out stays on top in its own Space. You will not see it while another app is full screen.
- **If yes:** main calls `setVisibleOnAllWorkspaces` with `visibleOnFullScreen`. Electron says this briefly hides the window and the Dock icon each time it is called. T0-13 shows how that looks in practice.
- **Plan:** run T0-13 on a Mac during the hands-on check. If the pop-out can float over a full-screen app with no visible hide-and-show of the window or the Dock icon, turn it on in this change. If not, keep the default and record the limit.

The rest of the design does not depend on the answer.
