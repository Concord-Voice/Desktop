# Call pop-out rebuild: final spec

**Status:** approved 2026-12-23. See ADR 0053.
**Evidence versions:** Electron 45.7.0, Chromium 156.0.8078.129.

## 1. Summary

During a voice call you can move the call into a small window that stays on top of other apps. The window shows participant cards, camera video and one screen share, with controls for mute, deafen, camera, stop sharing and leave. You can also open one extra window for each remote screen share you are watching.

The pop-out only displays the call. The main window keeps the connection, the decryption and all audio, so opening, moving or closing a pop-out does not touch sound. Closing a pop-out never ends the call.

The old pop-out was a second copy of the app with its own media connection. This change deletes it.

**How to read this spec**

- Paths starting with `src/`, `scripts/` or `tests/` are under `desktop/`. `R/` means `desktop/src/renderer/`.
- Line numbers refer to the merge base `42b01cb7`.
- "Handoff" is the frontend handoff for this work: `2026-12-23-pip-call-popout-frontend.md`, beside this file. Where the two differ, this spec wins; section 3.9 lists the differences.
- "Probe" is `scripts/pip-child-window-probe`. Probe rows P1 to P32 are listed in section 6.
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
- The child never loads a document from the network or from disk and never navigates to another URL. It keeps its initial empty document, which the opener fills (its URL reads `about:blank`; in the adversarial test run on Linux (2026-12-23) it read empty after a page opened the pop-out with a `javascript:` URL, which main sees as `about:blank`, and which runs in the opener's own origin, unbound and with no bridge). It shares the opener's process, session and origin (P1, P3).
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

Main also refuses every pop-out while the app is quitting or while main has a modal open (section 3.3), before it spends an open from the rate.

Any other call keeps today's path unchanged: https goes to the OS browser when allowed, and the open is denied. The page sees a refusal as `null` (P10).

Check 4 is needed because `mayExternalize` does not test the document's URL. `registerIpc` does, so without it this path would be weaker than the `app-global-mutate` channel it replaces.

**Why no arming IPC.** It would close no attack. A compromised main frame can call the IPC as easily as `window.open`. A stale document can call neither. No renderer option is left to validate. A subframe is caught below, where main can see the calling frame.

**`createWindow` steps, in order:**

1. Build the `BrowserWindow` with `show: false`, from main-chosen options plus the guest `webContents` and `webPreferences` that Electron passes in. Do not spread the rest of `options`, because the page's `features` string fills it (P9). Then call `setMaximizable(false)` on the window (see "Window options" below).
2. Apply content protection with the existing helper, `applyContentProtectionAtCreation`.
3. Guard: `child.webContents.opener` is non-null and has the same `frameTreeNodeId` as the opener's `mainFrame`, and `child.webContents.session` is the service's session (P2, P3). This refuses a subframe (P11) and a `noopener` call. The guard also requires that the opener's connection is still the foreground one. The handler checked that a moment earlier, and a connection that was disposed or left the front in between would get a window that nothing ends.
4. If the guard fails: do not show or record the window, return the guest `webContents`, and call `destroy()` on a later tick. Leave any existing window with that id alone. Measured: the window is never visible and the page sees it closed (P18). If `setMaximizable(false)` or content protection throws, main logs the error and ends the window the same way, so no hidden, unrecorded window is left.
5. Veto `content-bounds-updated`, so the page cannot move or size the window (P8).
6. Record the window under `<connectionId>:<id>` with the opener's `ConnectionRef`. If that key already holds a closing window, destroy the old one. A `closed` handler removes the entry only if it still points at its own window.
7. Show the window: `show()` while the shell window is focused, `showInactive()` otherwise. If main has a modal open, do not show it until that modal ends (section 3.3).

**Window options:** `frame: false`, `hasShadow: false`, `alwaysOnTop: true`, `skipTaskbar: true`, `resizable: true`, `fullscreenable: false`, `maximizable: false`, `minimizable: false`, `backgroundColor: '#000'`, and the fixed title. `minimizable: false` matters: a minimized window with no taskbar entry cannot be found again.

**`maximizable: false` is not enough on macOS.** Measured by hand on macOS 27.2.1 with Electron 45.7.0: a window built with that option still reported `isMaximizable()` as `true`. After `setMaximizable(false)` it reported `false`. So main also calls `setMaximizable(false)` right after it creates the window, on every OS (P26).

**Dialogs are off.** Main sets `disableDialogs: true` over the guest's `webPreferences`, next to `sandbox`, `contextIsolation`, `nodeIntegration` and `webviewTag`. The page can call `alert()` and `confirm()` on its pop-out. Without the preference, those open a native dialog that the pop-out owns, and closing it gives the keyboard to the pop-out, at a time that a page in a background connection chose. With it, both return at once and no dialog opens (P28). The preference does not cover `print()` (residual 8 in section 4.3).

**A pop-out may not download.** A page can start a download in its pop-out's document with no click: an anchor with `download` and a blob URL, then `click()`. Electron's default then opens the system Save dialog. The session's `will-download` names the pop-out's `webContents`, not the opener's (P31). So `connectionSession.ts` cancels any download whose `webContents` is unbound, before any dialog opens. A bound connection view's own downloads (attachments, backup codes, recovery key) are unchanged. A download with no `webContents` is not cancelled. File and colour pickers need a recent click in the pop-out, which residual 8 already covers. NOT MEASURED: which window owns the Save dialog, where the keyboard goes after it closes, and a WebAuthn prompt raised from the pop-out without a click.

**The child stays unbound.** There is no `bindSender` call and no registry entry. The global `web-contents-created` hook (`src/main/main.ts:4360-4386`) already gives an unbound `webContents` a gate that refuses navigation (P7), denies `window.open`, and denies permissions. Every bridge call that arrives from it is refused, whether or not a preload bridge exists there. The design does not rely on the bridge being absent.

**Where the code goes.** A new module, `src/main/callPopoutWindows.ts`, owns the map, bounds, creation and teardown. `connectionSession.ts` reaches it through one new `ConnectionSessionDeps` member, so it does not import shell state. `pipOpenPolicy.ts` keeps the caps, the rate limit and `isPipId`.

### 3.3 Bounds, pin, menu and focus

| Topic | Rule |
|---|---|
| Sizes | Call: 400x300, minimum 240x180. Screen: 480x294, minimum 240x160. |
| Bounds memory | Main keeps, per kind, the bounds to ask for next, in memory, for the app session. It never keeps the bounds a window reports, because at fractional display scaling those differ from the bounds asked for, and the pop-out would grow on every reopen (P30, section 6.5). On `move` and `resize` main stores asked + (reported now − reported at build). For width and height a change of one pixel or less is not counted, and the result is never below the kind's minimum size. Each live pop-out also keeps this value. The page reads wrong geometry (P9), so it cannot do this. |
| Position | Start from the bounds remembered for the kind. With none remembered, start at the default spot: the bottom right of the shell display's work area, with a 16 px margin. Clamp to the work area. |
| Position, default spot only | If the default spot overlaps another live pop-out, move once to the left of the first one it overlaps, with a 16 px gap and the same `y`, and clamp again. A remembered spot does not move this way, because the user chose it. Reason: in the hands-on check on macOS a screen pop-out opened exactly over the call pop-out (section 6.4). |
| Position, any spot | While the top-left corner is exactly the same as another live pop-out's, step 24 px in `x` and `y`, away from the nearer edges. Take at most one step per other live pop-out. This rule and the one above compare the bounds main would ask for, not the bounds the windows report, so an identical corner still matches when the two differ. |
| Position, windows ignored | The window being replaced under the same key, and any destroyed window, do not count in the two rules above. |
| Events | Listen to `move` and `resize`. `moved` and `resized` are macOS and Windows only (`electron.d.ts:2710`, `2810`). |
| Pin | Every window opens pinned. The renderer stores the choice per kind in `localStorage` under `concord:popout-pinned` and unpins after opening. |
| DevTools | On `devtools-opened`, close it unless `!app.isPackaged \|\| readDeveloperModePref()`. In production the default application menu applies to a focused pop-out, and DevTools there is a console in the app's own process. |
| Menu | Packaged Windows and Linux: `removeMenu()`, plus a main-side Ctrl+W close through `before-input-event` (precedent: `src/main/billing/billingWindow.ts:286`). macOS keeps the default menu. Its Reload and Close items reach the opener as `pagehide` (P14, P15). |
| A close the page holds | Ctrl+W, the macOS Close item and the OS ask the page first, and the page can hold that with `beforeunload` or be too busy to answer (P16). The window has no frame, so this is the user's only way to close a pop-out that the page will not close. On the window's `close` event (P22) main waits 1000 ms and then calls `destroy()` if the window is still there. |
| Zoom | The app's UI scale does not reach the pop-out (P6). On macOS a menu zoom affects pop-outs only. Accepted. |
| Keyboard on open | Main calls `show()` only while the shell window is focused, so a pop-out opened from there takes the keyboard like any new window. Otherwise it calls `showInactive()` (P29). The shell can be hidden to the tray or behind another app, or another pop-out can have the keyboard, and a new pop-out must not take the keyboard from there. `app:focusWindow` never shows a shell that is hidden to the tray, so an open that took the keyboard would give the page in front a new way to take it from another app. |
| While main has a modal open | A pop-out never covers a modal that holds main's one-modal slot (`src/main/modalMutex.ts`): the self-hosted approval, the capture move, the security-key window, the billing sheet and the Save dialog for an image. While the slot is held, main hides every recorded pop-out and admits no new one, and a pop-out created in that time is not shown. When the modal ends, main shows them with `showInactive()`, so none takes the keyboard (P32). Main does not test `isVisible()` before it hides one, because that can be `false` for a live window (an app hidden on macOS). The hide waits one microtask and runs only if the slot is still held, so a caller that takes the slot and frees it in the same task, without a dialog, hides nothing. Any new dialog that main raises must take the slot, and any new path that shows a pop-out must check it. Not covered: residuals 9 to 11 (section 4.3). |
| Focus an open window | "Show Pop-Out" closes the open window and opens it again at the remembered bounds, in the same click. A page script cannot raise its own window: `child.focus()` from the opener does not move OS focus on Linux X11, Windows or macOS, although `BrowserWindow.focus()` from main does (P24, measured 2026-12-23). Close then open of the same name in one task gives a new live window (P21). Known limit: the old window is closed before the new one is requested, so if main refuses the new open at the open-rate limit (`src/main/pipOpenPolicy.ts`), the user has no pop-out and sees the refusal text. Known limit: when main refuses inside `createWindow` (section 3.2, step 4), the page already holds a window, which reports closed a moment later, so no refusal text shows. For the app's own click this needs the connection to leave the front or be disposed between the handler and window creation, or a preparation step to throw. The next Pop Out click asks again. Do not add a "show" channel. |

### 3.4 Bridge and IPC contract

`electron.pip` is a new namespace with two methods.

| Method | Channel | Class | Payload | Reply | Refused |
|---|---|---|---|---|---|
| `setAlwaysOnTop(id, flag)` | `pip:setAlwaysOnTop` | `connection-bound` | exactly `{ id, flag }`; `isPipId(id)`; `typeof flag === 'boolean'` | `true` when applied | `false` |
| `returnToCall(id)` | `pip:return` | `app-global-mutate` | exactly `{ id }`; `id === 'call'` | `true` when the shell is shown and focused | `false` |

Both look up `<sender connectionId>:<id>`. Another connection's window is the same as an absent one.

**`pip:return` rule.** The channel is `app-global-mutate`, like `app:focusWindow`. The IPC registry admits only the primary of the connection in front, so a background connection is refused before the handler runs. The handler checks the exact-key payload, that the sender owns a live call pop-out and that the shell window exists. Then it restores, shows and focuses the shell. It never switches connections. Unlike `app:focusWindow`, which only restores and focuses, `pip:return` also shows a shell window that is hidden to the tray, because Return to call must work when the main window was closed to the tray; being in front is still required, and it still never switches connections.

Being in front grants the `app-global-mutate` channels, such as opening the OS browser. Main cannot tell a click on Return from any other input to the pop-out, because the page draws everything in that window. So input to the pop-out proves nothing about what the user asked for, and main keeps no record of it.

With another connection in front, the pop-out stays open and shows the refusal text in section 3.9. The user selects the call's connection in the main window.

**Contract numbers.** `IPC_CONTRACT_VERSION` goes from 43 to 44 (43 went to the security-key window, which merged first). `SPA_MIN_CONTRACT` stays 19.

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
- The screen rule runs on `visibilitychange`, on a screen render-state report, on a screen tile removal, and when a screen consumer is created. Today it runs only on `visibilitychange`.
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

**Shortcuts.** Key presses in the child do not reach the main document's listener. The pop-out's own `keydown` listener handles `toggle-mute` and `toggle-deafen` only, through `keyboardShortcutService.matchesCombo`. It calls the same guarded `voiceService` handlers as the buttons. Do not forward to the main document's handlers, which `useVoiceShortcuts` (`R/hooks/ui/useKeyboardShortcuts.ts`, mounted from `AuthenticatedLayout`) registers: the pop-out has already handled the key, so forwarding it would toggle twice (section 10).

### 3.7 Lifecycle and teardown

| Event | Result |
|---|---|
| User closes the pop-out | `pagehide` reaches the opener (P15). The portal unmounts. The call continues. |
| User closes it with Ctrl+W, the menu or the OS, and the page holds the close | Main destroys the window 1000 ms after `close` (section 3.3) |
| Pop-out reloads from the macOS menu | `pagehide` (P14). The opener closes the window. |
| Call ends, logout, or capture moves elsewhere | `PopoutHost` unmounts and closes every window |
| Reconnecting | Windows stay open, as `AudioOutputs` does |
| Internal rebuild: `retryResumeAfterOwnershipRefusal` (a reconnect refused for room ownership, or out of attempts) or `engageLegacyFallback` (E2EE legacy pipeline) | The client leaves and rejoins the call, so `PopoutHost` unmounts and every window closes. The user opens the pop-out again. |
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

**E2EE.** This change removes a key path and adds none. Consumers, receivers and decrypt transforms stay where they are, attached at receiver creation. No key, ICE credential or session token leaves the main document, so the frame-key RPC and its `BroadcastChannel` are deleted. Decrypted video is drawn by the process that already decrypts it. The fail-closed rules in `e2ee.md` do not change. When a receive consumer fails closed because its decrypt transform cannot be verified, its stream is removed from the participant. If it was a watched screen share, the share is also tuned out: the main window shows it as available again, and neither the pop-out nor the main window stays on "Loading {name}'s screen". A tune-in that ends with no consumer records no tune-in, and the share is offered again if it is still live. Paired shared sound that arrives after a tune-out is closed, unless another screen share of that user is tuned in. T6 checks `R/workers/e2eeProtocol.ts` for a decrypt-only path that only the old pop-out used.

### 3.9 Changes to the frontend handoff

| Handoff | Ruling |
|---|---|
| §4 Return: on `false`, leave the pop-out open | Also call `setVideoSlotError("Couldn't switch to the call. Open Concord Voice and select it there.")`. Otherwise the button does nothing visible. This is always the result when another connection is in front (section 3.4). |
| §1a row 4 and §4 "Show Pop-Out", first written as focusing the open window | It closes the open window and opens a new one in the same click (section 3.3). |
| §6: add no Ctrl/Cmd+W handler | Still true for the renderer. On packaged Windows and Linux main adds Ctrl+W, because `removeMenu()` removes the accelerator. |
| §5 card and screen placeholders | Mount the `<video>` first and cover it (section 3.5). |
| §10 questions | 1: it exists and shows the shell, but never switches connections (section 3.4). 2: yes, for the app session. 3: Measured (P24): it does not. The service closes and reopens the window. 4: `screen-<userId>` confirmed. |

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
| | | Hostile `features` string | Main ignores it. It cannot set `webSecurity` either: the probe compares the child's value with the opener's (P17) |
| | | A full-screen overlay used for phishing | Main sets size and position; the page cannot change them; not fullscreenable |
| | | An open while the shell is not focused takes the keyboard from another app or another pop-out | Main calls `show()` only while the shell window is focused, and `showInactive()` otherwise (section 3.3, P29) |
| Child document (new) | none; unbound | It navigates to a real site | Navigation gate refuses (P7) |
| | | It opens windows, or asks for the camera | Denied for an unbound sender |
| | | It calls the bridge | Refused; no binding |
| | | The page calls `alert()` or `confirm()` on it, and closing the dialog gives the pop-out the keyboard | `disableDialogs: true`, so no dialog opens (P28). `print()` is not covered: accepted residual 8 (section 4.3) |
| | | The page starts a download in it with no click, which opens the system Save dialog | Main cancels a download whose `webContents` is unbound, before any dialog (section 3.2, P31) |
| `pip:setAlwaysOnTop` (changed) | `connection-bound` | Pinning another connection's window | Key built from the sender's own connection |
| | | A connection in the background pins its own open pop-out, and so raises it above other windows again | No control closes this. Accepted residual 6 (section 4.3), confirmed by the maintainer on 2026-12-24 |
| `pip:return` (new) | `app-global-mutate` | A background connection promotes itself | The registry refuses it, and the handler never switches connections (section 3.4) |
| DevTools on a pop-out | menu accelerator | Console in the app process | Closed unless development or developer mode |
| Private `BroadcastChannel`, session token, frame-key RPC (removed) | n/a | Same-origin script reads key material | The surface no longer exists |

### 4.3 Accepted residuals

1. A compromised page can draw anything in its own pop-out, which stays on top after that connection goes to the background. The old pop-out allowed the same. Size, position and count are bounded, and the user can always close one: Ctrl+W, the macOS Close item or the OS close ends the window within a second, whatever the page does (section 3.3).
2. A user can be tricked into clicking in such a window. The click cannot bring a background connection to the front (section 3.4).
3. With content protection off, a pinned pop-out appears in your own whole-screen share, and can appear in the share picker. The existing setting covers it.
4. Content protection is best effort. The probe shows that the flag is on for a pop-out on macOS and Windows. Whether a screenshot then hides the pop-out is NOT MEASURED (T0-10).
5. A crash of the call's renderer also ends its pop-outs. They share a process.
6. `pip:setAlwaysOnTop` is `connection-bound`, so a connection in the background can set `flag` to `true` on its own existing pop-out and so raise it above other windows again. It cannot open a new pop-out, touch another connection's window, or change the size or position, and the user can always close the window. The stricter alternative is to accept `flag: true` only from the connection in front. It was not taken, because the pin button in a pop-out could then not pin again while another connection is in front. The maintainer confirmed this decision on 2026-12-24, together with Return to call working only for the connection in front.
7. A page that loops on `alert()` keeps running after main destroys its pop-out, because its script runs in the opener's renderer. In one measurement the main process grew from 167 MB to 807 MB in 12 s. The same page can fill memory faster with no pop-out, so the pop-out adds no new reach. Recorded, not fixed.
8. A pop-out the user clicks has the keyboard until the user clicks another window, whichever connection is in front. Keys typed next go to that pop-out's page. A compromised page can also call `print()` on its pop-out: the system print dialog opens over it, and closing that dialog is expected to leave the keyboard in the pop-out, because the pop-out owns the dialog (NOT MEASURED). Electron has no per-window switch for `print()`. `alert()` and `confirm()` cannot do this, because dialogs are off for a pop-out (P28). Script cannot move the keyboard to an open pop-out (P24), and a pop-out opened while the shell is not focused is shown without the keyboard (P29). In a native Wayland session that is NOT MEASURED (section 6.3). This is a recorded decision for the maintainer to confirm together with residual 6.
9. A pinned pop-out can cover the Save dialog that Electron raises for a download from a bound connection view. Main has no signal for when that dialog closes, so it does not take the modal slot (section 3.3). Recorded for the maintainer.
10. The engine's own video picture-in-picture window, which the chat media player uses, can cover a modal. Main has no window for it, so main cannot hide it. The page cannot position it. Recorded for the maintainer.
11. Startup and load-failure message boxes do not take the modal slot. They grant a page nothing. Recorded for the maintainer.
12. A pinned pop-out can cover the file-open dialog that the engine raises for an `<input type="file">` (attachments, avatar, banner, icon, bug report). The engine raises it, so no main-process code takes the modal slot for it. Unlike item 11, this dialog gives the page the files the user picks. How it stacks with an always-on-top pop-out on each system is NOT MEASURED. For the maintainer to confirm.
13. `connection:create` holds the modal slot until its probe of the new server ends, which can be about 20 seconds after the approval dialog closes for a slow server. Pop-outs stay hidden for that time, and a security-key request or an image save is refused. The billing sheet holds it until its storage wipe ends, which is short. For the maintainer to confirm.

### 4.4 What reviewers must check

- No `await` between the handler's checks and the returned decision.
- The creation guard runs before the window is shown or recorded, and a refused guest is destroyed.
- `createWindow` does not spread the renderer-influenced options.
- No code calls `bindSender` for a pop-out, and `BindingRole` has no `'pip'` member.
- `sandbox`, `contextIsolation` and `nodeIntegration` are never changed for the child.
- `disableDialogs` stays `true` for the child.
- The session's `will-download` listener cancels a download from an unbound `webContents`.
- The window is shown with `show()` only while the shell window is focused, and with `showInactive()` otherwise. It is never shown while main's modal slot is held, and every new dialog that main raises takes the slot.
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

The real app origins are NOT MEASURED by the probe. The e2e test runs on the dev origin, so `app://concord` is a hand check (T0-2).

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
| P17 | A window built from main's own options plus only the guest `webContents` and `webPreferences` works. Main's bounds apply, not the page's. The size is judged within 8 px, because at fractional display scaling a window reports itself a few pixels larger than main asked for (P30). A `features` string that asks for Node access, no isolation, no sandbox, a `<webview>` tag and no web security changes nothing. The row requires the child's `webSecurity` to equal the opener's; that part, with `webSecurity=no` in the hostile string, was added after the results above. A local run on Linux x64 under Xvfb (Electron 45.7.0, Chromium 156.0.8078.129, 2026-12-24) passed, with the child's `webSecurity` equal to the opener's (`true`). The Windows and macOS results for it wait for the next CI run. |
| P18 | A guest that main refuses inside `createWindow` is never visible and is destroyed. The page gets a window object that reports closed. |
| P19 | Retired. The product no longer reads `input-event`. |
| P20 | The opener's audio keeps playing when a child opens, when children close, and while the opener is out of sight. The child's video keeps playing while the shell window is hidden, while the opener's view is hidden with `setVisible(false)`, and while the shell window is minimized (the minimize row does not run under xvfb). |
| P21 | `close()`, then `window.open('', sameName)` in the same task, gives a new live window. "Show Pop-Out" depends on it, so the row is judged |
| P22 | Main hears the window's `close` event for a close that the page then holds with `beforeunload` |
| P23 | Electron accepts `sandbox`, `contextIsolation`, `nodeIntegration` and `webviewTag` set again on a guest's `webPreferences`, and the child reports those values |
| P24 | Whether the opener's script can move OS focus to its pop-out with `focus()`, with and without a user gesture and from a hidden view, against main's `BrowserWindow.focus()` as the control (reported, not judged). Linux X11 with a window manager (by hand), Windows x64 and macOS arm64 (CI), 2026-12-23: the control takes focus and the script never does. The Linux CI runner has no window manager, so the control fails there too and its row says nothing. A named open of the live pop-out (`window.open('', liveName)`, which asks main nothing) is measured the same way, with and without a gesture and from a hidden view. Linux X11 with a window manager (by hand), and Windows x64, macOS arm64 and Linux x64 (CI), 2026-12-24: it does not move focus in any of the three cases. Added after the results above. |
| P25 | An inline `<script>` appended to the child document does not run, and the child reports a `script-src` violation. So the child inherits the opener's content security policy. Added after the results above; no result is recorded yet. |
| P26 | `setMaximizable(false)` after creation makes a window built with `maximizable: false` report that it cannot be maximized, and it still does after always-on-top is turned off and on. Judged on macOS only. Other systems report the values without judging them, because Linux always reports a window as maximizable. The macOS and Windows results come from CI. Added after the results above. CI, 2026-12-24: macOS arm64 passed (not maximizable after the call and after the pin change); Windows x64 reported not maximizable as built, after the call and after the pin change. |
| P27 | Which window has the keyboard after a hidden opener's script closes its own pop-out while that pop-out has the keyboard (reported, not judged). Linux X11 with a window manager (by hand), and Windows x64 and Linux x64 (CI), 2026-12-24: the shell window. macOS arm64 (CI, 2026-12-24): the shell window did not have the keyboard 600 ms later, and which window had it was not recorded. On every system the pop-out was closed. The page in the background gains nothing either way: it gives up a keyboard it already had. Added after the results above. |
| P28 | `alert()` and `confirm()` on a pop-out open no dialog. The child reports `disableDialogs` as `true`, `alert()` called by the opener returns at once, and `confirm()` returns `false`. Judged. Linux X11 with a window manager (by hand, 2026-12-24): passed. Without the preference, `alert()` opens a native dialog and blocks the renderer that the opener shares with its pop-out. `prompt()` throws "prompt() is not supported." with or without it. `print()` opens the system print dialog and blocks, with or without it, so the probe does not call it. The Windows and macOS results come from CI. Added after the results above. CI on Windows x64, Linux x64 and macOS arm64, 2026-12-24: pass on all three. |
| P29 | Whether a window shown with `showInactive()` leaves the keyboard where it was (reported, not judged). Linux X11 with a window manager (by hand, 2026-12-24): with the shell window focused, a frameless always-on-top window became visible and did not get the keyboard, and the shell kept it. Native Wayland is NOT MEASURED (section 6.3). The Windows and macOS results come from CI. Added after the results above. CI on Windows x64, Linux x64 and macOS arm64, 2026-12-24: on all three the window became visible without the keyboard, and the shell kept it. |
| P30 | A window rebuilt at what main asked for plus what changed since it was built stays the same size over five generations (probe header item 18). Judged. The sizes of a window rebuilt at the reported bounds are reported beside it, not judged. The row cannot fail at a whole-number scale, because reported and asked bounds are equal there, and it says so. CI runners run at scale 1, so CI does not prove this row. It was run locally on Linux x64 at a forced scale of 1.5 (`--force-device-scale-factor=1.5` after the path), 2026-12-24: pass, five generations at 320x242, the same as the window rebuilt at the reported bounds at that scale, so on Linux at 1.5 this size does not separate the two rules either. The unit tests and the Windows measurement in section 6.5 separate them. The numbers are in section 6.5. Added after the results above. CI on Windows x64, Linux x64 and macOS arm64, 2026-12-24: pass on all three at scale 1, where the row cannot fail. On a Windows 11 machine at 150% scaling, 2026-12-24: pass, five generations at 322x243, where a window rebuilt at the reported bounds grew to 337 wide (section 6.5). |
| P31 | A download that the page starts in the pop-out's document, with no click, reaches the session's `will-download` once, and the event names the pop-out's `webContents`, not the opener's (probe header item 19). Judged. Measured on Linux, 2026-12-24. The probe cancels the download as the product does, so no Save dialog opens. Added after the results above. CI on Windows x64, Linux x64 and macOS arm64, 2026-12-24, and a Windows 11 machine at 150% scaling: pass on all, and the download named the pop-out. |
| P32 | Whether a pinned window that is hidden and shown again with `showInactive()` comes back where it was, still pinned and without the keyboard (probe header item 20; reported, not judged). Linux X11 with a window manager (2026-12-24, Electron 45.7.0): it was not visible while hidden. Afterwards it was visible and not focused, the shell kept the keyboard, it was still always on top, and its bounds had not changed. Windows x64 and macOS arm64 (CI, 2026-12-24): the same result. NOT MEASURED: native Wayland (section 6.3); a pinned pop-out when the app is hidden on macOS (Cmd+H), a modal is raised, and the app is then shown again; whether content protection survives a hide and show; where an unpinned pop-out that sat behind another app's window lands in the stacking order after a hide and `showInactive()`. Added after the results above. |

A separate React 19 portal harness also passed on Linux: clicks and key presses reach React handlers, updates work while the opener is hidden, and close and reopen are clean. It is not in the repository.

### 6.2 T0 checks

"Automated" rows go into the probe. "Hand" rows need a person at that OS. Record every result in the register row.

| # | Check | How | Where | If it fails |
|---|---|---|---|---|
| T0-1 | P1 to P16 | Automated | Windows x64, macOS arm64 | **Blocks merge.** If P1 to P5 fail, stop and return to the architect. **Result: passed on both (section 6.1).** |
| T0-2 | Open, play and style a pop-out from `app://concord`, `spa-cache://concord` and the remote renderer origin | Hand, packaged build | One OS each | **Blocks merge** |
| T0-3 | Creation with only the guest contents and main's own options; a refused guest never shows, is destroyed and does not crash; a hostile `features` string gives the child no Node access | Automated | Linux, Windows, macOS | **Blocks merge. Result: passed on the three (P17, P18).** |
| T0-4 | Retired. The product no longer reads `input-event` (P19). | n/a | n/a | n/a |
| T0-5 | Opener audio keeps playing while a pop-out opens, closes, and the opener is hidden | Automated | Linux, Windows, macOS | **Blocks merge. Result: passed on the three (P20).** |
| T0-6 | The child keeps playing when the opener's view is hidden with `setVisible(false)`, when the window is minimized, and for 6 minutes | Automated for the first two; hand for 6 minutes | Windows, macOS | **Blocks merge. Result: the two automated rows passed on Windows and macOS (P20). The 6-minute run passed on macOS on 2026-12-23, with the main window minimized; the page did not report itself hidden in that run (section 6.4). The 6-minute run on Windows: not run, still owed.** |
| T0-7 | Close, then `window.open('', sameName)` in the same task, gives a new window | Automated | Linux, Windows, macOS | The service waits for `closed` before it reopens. **Result: a new live window on the three (P21).** |
| T0-8 | `child.focus()` raises a covered pop-out | Automated, reported (P24) | Linux, Windows, macOS | Close and reopen in the same click. **Result: it does not on any of the three, so the service always closes and reopens.** |
| T0-9 | Always on top of another app's normal window; drag by the header; resize by the edge | Hand | Windows, macOS, Linux X11 | **Blocks merge. Result: always on top passed on macOS on 2026-12-23 (section 6.4). Drag and resize by hand on macOS: not done, still owed. Windows and Linux X11: not run, still owed.** |
| T0-10 | Content protection hides the pop-out from a screenshot | Hand | Windows, macOS | Record in the residuals |
| T0-11 | `removeMenu()` removes the Reload and DevTools keys; the DevTools gate closes it | Hand, packaged build | Windows, macOS | Block those keys in `before-input-event` |
| T0-12 | Hardware-decoded camera and screen video show in the pop-out | Hand, two clients | Windows, macOS | **Blocks merge. Result: macOS showed camera and screen video with hardware acceleration on, on 2026-12-23, with synthetic camera video (section 6.4). The decoder was not read and no real camera was used. Windows: not run, still owed.** |
| T0-13 | Behaviour over another app's full-screen Space, with and without `setVisibleOnAllWorkspaces` | Hand | macOS | Input to the question in section 11. **Result: not run.** |

The probe workflow has Ubuntu and Windows legs. The macOS arm64 build leg of `build-desktop.yml` runs the same probe runner on each pull request, so the automated rows have a macOS run with no workflow change.

### 6.3 Known platform limits

- **Wayland:** the compositor may ignore always-on-top. The Pin title already says some systems override it. Electron's typings also mark `showInactive()` as not supported on Wayland. What a pop-out opened while the shell is not focused does in a native Wayland session is NOT MEASURED. The Linux CI leg runs X11 under xvfb.
- **Windows exclusive full screen:** such apps, mostly games, cover the pop-out.
- **macOS full-screen Spaces:** v1 does not call `setVisibleOnAllWorkspaces`. Electron documents that the call changes the app's process type and "will hide the window and dock for a short time every time it is called". See section 11.

Two notes from the adversarial test run on Linux at head `19b97e1`, which proved no exploitable flaw:

- **Open rate and subframes:** a subframe of the opener's page can spend the opener's open-rate budget (8 opens per 3 seconds), although it can never get a window. The app creates no frames, so this needs a page that is already compromised. The only effect is that the user's own Pop Out click is refused for up to 3 seconds at a time.
- **A file dragged onto a pop-out:** the navigation gate should refuse it. This was reasoned from the code and is NOT MEASURED with a real drag.

### 6.4 Hands-on check on macOS (2026-12-23)

Build under test: pull request 517 at `19b97e1`, an unpackaged dev build, on macOS 27.2.1 with Electron 45.7.0. Two test clients ran with synthetic camera video and a mock keychain. The build is older than the two fixes named in the table.

| Row | Result |
|---|---|
| Open | The pop-out opened on `about:blank` in the opener's session and process, always on top, not minimizable, not full-screen capable. `isMaximizable()` was `true` although the window was built with `maximizable: false`; `setMaximizable(false)` after creation made it `false`. Fixed in this change (section 3.2). |
| Cards and camera | Remote camera 640x480, 60 new frames in 3 s. Every pop-out `<video>` was muted with no audio track. No audio element in the pop-out. |
| Call audio untouched | Same 3 peer connections, same transports and consumers, 50 audio packets per second, no added concealment, and the same level before opening, while open, after moving and after closing. |
| Main window hidden | Video steady at 20 frames per second and audio at 50 packets per second for 60 s minimized, 60 s hidden and 6 minutes minimized. With the test launch flags the page never reported itself hidden, so the hidden state was forced separately: the camera paused with no pop-out, played with one open, and paused again when it closed. |
| Pin | On and off both applied. |
| Above other apps | Above another app's normal window while pinned (window level 3); level 0 unpinned. Not on all workspaces. |
| Show pop-out again | The open pop-out was replaced in 158 ms at the same bounds. |
| Close and leave | Closing the pop-out kept the call. Leave ended the call and closed the pop-out. Return to call closed the pop-out and kept the call. |
| Controls | Mute and deafen worked from the pop-out (checked by sound level). |
| Themes | A theme change reached the pop-out in under 10 ms. |
| Screen share | A watched share showed at 1078x718 in the call pop-out and in its own pop-out, muted. The screen pop-out closed 5.1 s after the share stopped; the call pop-out stayed. The screen pop-out opened exactly over the call pop-out. Fixed in this change (section 3.3). |
| Other views | The pop-out kept working with Direct Messages and Settings open in the main window. |
| Hardware acceleration on | About 20 frames per second, no crash. Which decoder ran was not read. |
| Shortcuts | The mute and deafen shortcuts each toggled once with the pop-out focused. |

NOT MEASURED on macOS:

- a screen reader speaking the status line
- dragging by the header and resizing by the edge, by hand (T0-9)
- behaviour over another app's full-screen Space (T0-13)
- real cameras, and the real keychain
- a packaged build, and the `app://concord`, `spa-cache://concord` and remote origins (T0-2)
- a screenshot with content protection on (T0-10)
- the menu keys and the DevTools gate (T0-11)

Windows and Linux: no hand row was run.

### 6.5 Windows measurement, 2026-12-24

Electron 45.7.0, Chromium 156.0.8078.129, on a Windows 11 machine with one 5120 by 2160 display at 150% scaling. The windows were frameless, with the product's options. The 125%, 175% and 200% scales were forced on the same display. Linux numbers for the same question are below.

**A window reports itself larger than it was asked for, and grows when rebuilt at the reported bounds.** At a real 150%, 400x300 reports 402x303 and 480x294 reports 482x295. For 320x240:

| Scale | First window reports | Rebuilt at the reported bounds, six generations |
|---|---|---|
| 125%, forced | 326x246 | 326x246, 332x251, 338x256, 342x262, 348x267, 354x272 |
| 150%, real | 322x243 | widths 322, 325, 329, 333, 337, 341 |
| 175%, forced | 324x244 | grows to 345x264 |
| 200%, forced | 320x240 | no growth |

Over 256 size pairs, all 256 were exact at 200%, and none were at 125% or 175%.

**Moves.** A move made from outside the app (`SetWindowPos` on Windows, a window-manager move on Linux) keeps the size in pixels. At 125%, 150% and 175% it changes the reported size by at most 1 px per dimension and fires `resize`. The change did not add up over 12 to 16 moves. This is why a change of one pixel is not counted. `will-resize` never fired on Windows. Electron's own `setPosition` makes the real window larger at a fractional scale. The product never calls it on a pop-out.

**With the product's rule (section 3.3), on Windows at 125%, 150% and 175%:**

- The remembered size was exactly the asked size after 16 outside moves, in all nine cases.
- Six reopen generations kept 320x240.
- An outside resize of 40 px in width and 30 px in height was remembered within 1 px. At 150% the results were 360x270, 441x330 and 520x324.

**Linux, under xvfb with a window manager.** The scale was forced with `--force-device-scale-factor`. Scales 1 and 2 were exact.

| Scale | 320x240 reports | 400x300 reports | 480x294 reports |
|---|---|---|---|
| 1.25 | 320x247 | 400x307 | 480x300 |
| 1.5 | 320x242 | 400x302 | not recorded |

At 1.25, a 320x240 window rebuilt at the reported bounds had heights 247, 252, 256, 260, 264 and 268. The reported position can differ too: a window asked for at 40,50 was built at 40,48.

NOT MEASURED:

- a real mouse drag or edge resize on Windows (T0-9)
- 125% and 175% as real OS settings
- displays with different scale factors, and a move between them
- a real Linux desktop at fractional scaling
- fractional scaling on macOS, which uses an integer backing scale; bounds were exact there in the earlier hands-on check

## 7. Tasks

All tasks ship in one pull request, because a half-removed mechanism would leave two pop-outs.

| Task | Owner | Depends on | Tests owed | Acceptance evidence |
|---|---|---|---|---|
| **T0** New probe rows (T0-3 to T0-7), CI runs on the three OSes, register row | Main-process implementer; a person for hand rows | none; T0-9 to T0-13 need T5 | the probe itself | Section 6.2 results recorded. Gates merge. |
| **T1** Main, preload, IPC, contract 44 | Main-process implementer | none | Each handler check refused on its own; guard refusal; duplicate key; caps; every teardown reason; both quit hooks; bounds clamp; `pip:return` foreground, and background refused; exact-key payloads; `channelClassification`; preload bridge | Unit tests pass; `npm run typecheck` |
| **T2** Visibility rule and reporter | Frontend implementer | none | Every row of the 3.5 table crossed with main visible or hidden; surface removal; the reporter using a second document; the deadlock case | `voiceService.visibility.test.ts` passes, with its existing cases unchanged where all surfaces are in the main window |
| **T3** Host, window service, style mirror | Frontend implementer | T1 types | Open, find, close, stale `pagehide`, `closed` check, null open, late stylesheet, attribute change, StrictMode, unmount closes all | Unit tests pass |
| **T4** Content, controls, accessibility | Frontend implementer | handoff props | `popoutLayout` pure functions; control states; status priority; pause and resume re-attach; only muted videos; no pause calls on audio consumers; shortcut path | Unit tests pass; handoff §7 checks rendered |
| **T5** Entry points | Frontend implementer | T3, T4 | Shown and hidden by feature detection; open, show, refused | Unit tests pass |
| **T6** Delete the old mechanism | Main-process and frontend implementers | T1, T3, T5 | Suites for deleted files go; surviving suites lose only their pop-out cases | The search in section 8.2, row 10; lint and typecheck |
| **T7** e2e and docs | Test and docs writers | T1 to T6 | e2e, on the dev origin: the pop-out is on the opener's session, and a background connection is refused. The probe covers the shared process (P1). That the call survives closing it is a hand check (H18). Rewrite `connectionIsolation.spec.ts:288-302`. | `npm run test:e2e:electron`; docs in section 9 |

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
| 8 | Closing a pop-out never ends the call. Leaving the call closes every pop-out. | H18 |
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
| `docs/threat-model.md` | S1 (channel count and contract version; recount from the table, 86 expected after the security-key window added two), S7 and B5 (one allowed `window.open` shape), and objective 2 (line 159). |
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
- **Plan:** run T0-13 on a Mac. The hands-on check on 2026-12-23 did not run it, so the question is still open. If the pop-out can float over a full-screen app with no visible hide-and-show of the window or the Dock icon, turn it on in this change. If not, keep the default and record the limit.

The rest of the design does not depend on the answer.
