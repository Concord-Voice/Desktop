# ADR-0053: Call pop-out as a display-only child window

**Status:** Accepted (design approved by Mark, 2026-12-23)
**Date:** 2026-12-23
**Deciders:** Mark (project lead)
**Pull request:** Desktop#517
**Spec:** `docs/superpowers/specs/2026-12-23-pip-call-popout-design.md`, with the frontend handoff
`docs/superpowers/specs/2026-12-23-pip-call-popout-frontend.md`
**Plan:** `docs/superpowers/plans/2026-12-23-pip-call-popout.md`
**Related:** [ADR-0051](0051-connection-context-isolation.md) (connection isolation; its PiP parts
are superseded here), [ADR-0052](0052-exclusive-capture-lease.md) (capture lease)

## Context

During a voice call a user can move the call into a small window that stays on top of other apps.
The old pop-out was a second copy of the app in its own window. It had its own media connection, fed
over a private `BroadcastChannel`, authenticated by a session token, with an RPC that carried frame
keys. It failed in six ways:

| # | Symptom | Cause |
|---|---|---|
| 1 | Camera feeds vanish | A `MediaStream` cannot be cloned, so the proxy stripped the stream fields before each broadcast. The pop-out then replaced its participants with the stripped copy. |
| 2 | One closed stream clears a person entirely | Any `producer-closed` event wiped that user's audio, camera and screen. |
| 3 | Remote voices go silent | The main window paused its own audio consumers once the pop-out signalled ready, and the pop-out never mounted the component that plays remote audio. The silence is inferred from the code, not run. |
| 4 | The pop-out dies outside the server view | The proxy was mounted only in that view, so opening direct messages unmounted it. |
| 5 | Video freezes when the main window is hidden | A hidden main document paused every camera and screen consumer. |
| 6 | "Screen share ended" while the share is live | The pop-out showed that text whenever it had no stream, for any reason. |

Causes 1 to 4 follow from running a second app, so they go away with it. Cause 5 would also break a
new pop-out, so the pause rule changes. Cause 6 is a copy rule.

The old design also widened the key surface: a named channel carried key material to a second
document.

## Decision

**The call pop-out is a display-only child window of the call's own renderer. The main window keeps
the connection, the decryption and all audio.**

- **D1 — Process and window model.** The page calls `window.open('', 'concord-pip:<id>')` from a
  click. Main allows it and builds a frameless, always-on-top window. The child
  never loads a document from the network or from disk and never navigates to another URL. It keeps
  its initial empty document, which the opener fills (its URL reads `about:blank`; in the adversarial
  test run on Linux (2026-12-23) it read empty after a page opened the pop-out with a `javascript:`
  URL, which main sees as `about:blank`, and which runs in the opener's own origin, unbound and with
  no bridge). It shares the opener's process, session and origin. React renders into it with
  `createPortal`, and each `<video>` uses a `MediaStream` the opener already holds. The child has no
  app, store, transport, key or IPC authority. There are two kinds: `call`, one per connection, and
  `screen-<userId>`, one per remote sharer. OS titles are fixed and carry no names.
- **D2 — Open and find with the empty URL only.** `window.open('', name)` returns a live window
  untouched. `window.open('about:blank', name)` on a live window erases its document, and no veto
  stops that.
- **D3 — Main admits the open in the window-open handler.** Five checks run in one tick: the URL is
  `about:blank`; the name is a valid pop-out id; the opener is the bound, live primary of the
  foreground connection; its main-frame URL is permitted for its service kind; and the caps and rate
  pass (12 windows per process, 6 per connection, 8 opens per 3 seconds per connection). Main also
  refuses while the app is quitting, or while main has a modal open (see "Main-owned modals,
  2026-12-24"). Inside `createWindow`, a guard then compares the opening frame
  with the opener's main frame, and the child's session with the service's, before the window is shown
  or recorded. A window that main fails to prepare is destroyed like one the guard refuses. Main builds
  the window from its own options and never spreads the ones the page's `features` string fills.
  Main also sets `disableDialogs: true` for the child, because `alert()` or `confirm()` on a pop-out
  would open a native dialog that the pop-out owns, and closing it gives the pop-out the keyboard at
  a time the page chose. For a similar reason main cancels a download that a pop-out starts: the page
  can start one with no click, and it would open the system Save dialog. Main shows the window with
  `show()` only while the shell window is focused, and with `showInactive()` otherwise, so a pop-out
  opened while the shell is in the tray, behind another app or behind a focused pop-out does not take
  the keyboard from there.
- **D4 — The child stays unbound.** It is never passed to `bindSender`. The existing gate for an
  unbound `webContents` refuses its navigation, `window.open` and permission requests, and the IPC
  registry refuses every call that arrives from it.
- **D5 — Main owns bounds, menu and DevTools.** The page cannot move or size the window. Main
  remembers, per kind and for the app session, the bounds to ask for next: what it asked for plus
  what changed since the window was built. It never stores the bounds a window reports, because at
  fractional display scaling those are larger than the bounds asked for, and the pop-out would grow
  on every reopen. Main clamps each open to a display work area. DevTools closes on a pop-out unless the build is unpackaged or developer mode is on.
- **D6 — Two bridge methods.** `electron.pip.setAlwaysOnTop(id, flag)` uses `pip:setAlwaysOnTop`,
  which is `connection-bound`, so a connection in the background can still pin its own pop-out
  (accepted risk 6). `electron.pip.returnToCall(id)` uses `pip:return`, which is
  `app-global-mutate`. Both take exact-key payloads. `pip:return` shows and focuses the shell for the
  connection in front and never switches connections; a background connection is refused. Being in
  front grants the `app-global-mutate` channels, and main cannot tell a click on Return from any
  other input to the pop-out, because the page draws everything in that window.
  `IPC_CONTRACT_VERSION` is 44 and `SPA_MIN_CONTRACT` stays 19.
- **D7 — Visibility rule.** A surface shows a source when its element intersects the viewport and its
  own document is visible. A camera pauses for visibility when no known surface shows it, or, with no
  surface known, when the main document is hidden. A screen pauses when the main document is hidden
  and no screen surface shows it. With every surface in the main window, the result is the same as
  before.
- **D8 — Teardown.** Closing a pop-out never ends the call. The opener closes its pop-outs when the
  call ends. Main destroys them on generation reasons `document`, `renderer-gone` and `disposed`, and
  in both quit hooks with `destroy()`, because `beforeunload` can hold a `close()`. For the same
  reason main destroys a pop-out 1000 ms after its `close` event, so Ctrl+W, the menu and the OS
  always close a window that has no frame of its own.
- **D9 — Audio and E2EE do not move.** Remote audio plays from the main document. Every pop-out
  `<video>` is muted and video-only. Consumers, receivers and decrypt transforms stay where they are,
  attached at receiver creation. No key, ICE credential or session token leaves the main document.

## Supersession of ADR-0051

ADR-0053 supersedes the PiP parts of ADR-0051, which are marked in place there: the PiP window
bullet of D1, the `pip-scoped` class and the `pip` binding role, S-2, S-3, the PiP parts of RT3, and
the mechanisms of RT4 and RT5. The rules behind RT4 and RT5 stand: a per-connection id namespace and
a per-connection budget under a process-wide ceiling.

## Options rejected

- **Keep the second app and fix it.** Four of the six failures come from running a second app. Fixing
  each one keeps the second media connection, the session token and the path that hands frame keys to
  another document.
- **Move the media connection into the pop-out.** Opening, closing or crashing the pop-out would then
  touch the connection, the decrypt transforms and the audio. The chosen design keeps all three in
  one document, so a pop-out can close at any time without changing the call.
- **The browser's built-in document picture-in-picture API.** The probe reports it as present in this
  shell, but it gives main no control of the window. Main must decide whether a pop-out exists, its
  size and position, its content protection and its lifetime.
- **An arming IPC before the open.** It would close no attack. A compromised main frame can call the
  IPC as easily as `window.open`. A stale document can call neither. No renderer option is left to
  validate, and the creation guard catches a subframe, where main can see the calling frame.

## Verification results

`desktop/scripts/pip-child-window-probe` runs in CI on each pull request that touches it. Versions:
Electron 45.7.0, Chromium 156.0.8078.129. The probe uses a test scheme, so the real app origins are
NOT MEASURED by it.

| OS | Result of the judged probe rows (spec section 6.1) |
|---|---|
| Linux x64 | Every judged row passed |
| Windows x64 | Every judged row passed. One control row first expected an exact inner size; it now accepts the outer size that a framed Windows window reports |
| macOS arm64 | Every judged row passed |

The rows are listed in the spec's section 6.1. They cover the shared process and session, playback of
received streams that pass a script transform, playback while the opener is hidden, the navigation
and bounds vetoes, the empty-URL rule, `pagehide`, `destroy()` against `beforeunload`, creation from
main's own options, a refused guest, and the opener's audio.

Keyboard and dialog results, 2026-12-24. "By hand" means Linux X11 with a window manager:

- **Dialogs (P28, judged).** By hand, with `disableDialogs: true`, `alert()` on a pop-out returns at
  once, `confirm()` returns `false`, and no dialog opens. `prompt()` throws with or without the
  preference. `print()` opens the system print dialog and blocks, with or without it. In CI on Windows x64, Linux x64 and
  macOS arm64, 2026-12-24, the row passed.
- **`showInactive()` (P29, reported, not judged).** By hand, the window became visible and the shell
  kept the keyboard. In CI on Windows x64, Linux x64 and macOS arm64, 2026-12-24, the
  result was the same. Native
  Wayland is NOT MEASURED (accepted risk 9).
- **Downloads (P31, judged).** Measured on Linux with Electron 45.7.0: a page can start a download in
  its pop-out's document with no click, and the session's `will-download` names the pop-out's
  webContents, not the opener's. Electron's default then opens the system Save dialog. Main now
  cancels a download whose webContents is unbound, before any dialog. A connection view's own
  downloads are unchanged. Which window owns the Save dialog, and where the keyboard goes after it
  closes, were NOT MEASURED. A WebAuthn prompt raised from the pop-out without a click is also NOT
  MEASURED. In CI on Windows x64, Linux x64 and macOS arm64, 2026-12-24, the
  download named the pop-out on all three.
- **A named open of a live pop-out (P24, reported, not judged).** By hand, and in CI on Windows x64,
  macOS arm64 and Linux x64, `window.open('', liveName)` moved no OS focus, with a gesture, without
  one, and from a hidden view.
- **A hidden opener closes its own focused pop-out (P27, reported, not judged).** The shell window
  had the keyboard afterwards by hand, and in CI on Windows x64 and Linux x64. In CI on macOS arm64
  the shell window did not have it 600 ms later, and which window had it was not recorded. The
  pop-out was closed on every system. The page in the background gains nothing either way: it gives
  up a keyboard it already had.

### Bounds at fractional scaling, 2026-12-24

At fractional display scaling a frameless window reports itself a few pixels larger than main asked
for. A window rebuilt at the reported bounds is larger again. Measured with Electron 45.7.0 and the
product's window options:

- **Windows 11, real 150% scaling.** A window asked for at 320x240 reports 322x243. Rebuilt at the
  reported bounds, its width goes 322, 325, 329, 333, 337, 341. It also grows at a forced 125% and
  175%. At 200% it is exact.
- **Linux, forced scale.** 320x240 reports 320x247 at 1.25 and 320x242 at 1.5. Scales 1 and 2 are
  exact.
- **With the rule in D5, on Windows at 125%, 150% and 175%.** Six reopens kept 320x240. The remembered
  size was exactly the asked size after 16 moves made from outside the app.

Probe row P30 covers the rule. It cannot fail at a whole-number scale, and CI runners run at scale 1,
so CI does not prove it. It was run locally at a forced scale of 1.5. The CI results are pending the
next CI run.

NOT MEASURED: a real mouse drag or edge resize on Windows, 125% and 175% as real OS settings, displays
with different scale factors, and a real Linux desktop at fractional scaling. The full numbers are in
[section 6.5 of the spec](../superpowers/specs/2026-12-23-pip-call-popout-design.md#65-windows-measurement-2026-12-24).

### Main-owned modals, 2026-12-24

**Decision.** A pop-out never covers a modal that holds main's one-modal slot (`modalMutex.ts`). The
slot covers the self-hosted approval, the capture move, the security-key window, the billing sheet
and now the Save dialog for an image. While it is held, main hides every pop-out and admits no new
one, and a pop-out created in that time is not shown. When the modal ends, main shows them again with
`showInactive()`, so none takes the keyboard. The hide waits one microtask and runs only if the slot
is still held, so a request that takes the slot and frees it in the same task, without a dialog hides nothing.
While another modal is open, an image save is answered as cancelled and raises no dialog.

**Measured** (P32, reported, not judged), Linux X11 with a window manager, Electron 45.7.0: a pinned
window was not visible while hidden. After `showInactive()` it was visible and not focused, the shell
kept the keyboard, the window was still always on top, and its bounds had not changed. In CI on Windows x64 and macOS arm64, 2026-12-24, the
result was the same.

**Not covered:** accepted risks 10 to 12.

**NOT MEASURED:**

- Hide and `showInactive()` on Windows, macOS and native Wayland. Electron's typings mark
  `showInactive()` as not supported on Wayland.
- A pinned pop-out when the app is hidden on macOS (Cmd+H), a modal is raised, and the app is then
  shown again.
- Whether content protection survives a hide and show.

### T0 checks

[Section 6.2 of the spec](../superpowers/specs/2026-12-23-pip-call-popout-design.md#62-t0-checks) is
the record of checks and results. The automated T0 checks have passed.

A [hands-on check on macOS](../superpowers/specs/2026-12-23-pip-call-popout-design.md#64-hands-on-check-on-macos-2026-12-23)
ran on 2026-12-23, with an unpackaged dev build and synthetic camera video. The pinned pop-out stayed
above another app's normal window, and the call's audio did not change when the pop-out opened, moved
or closed. Video and audio stayed steady for 6 minutes with the main window minimized.

The check also found that macOS leaves a window built with `maximizable: false` maximizable. Main now
also calls `setMaximizable(false)` after creation. Probe row P26 covers this; no CI result is recorded
yet.

These hand checks block merge, and each still has a part that is owed:

- **T0-2:** open, play and style a pop-out from `app://concord`, `spa-cache://concord` and the remote
  renderer origin, in a packaged build. Not run.
- **T0-6:** the 6-minute run with the main window hidden. Passed on macOS with the
  window minimized; the page did not report itself hidden in that run. Windows is owed.
- **T0-9:** always on top of another app's normal window; drag; resize. Always on top passed on
  macOS. Drag and resize on macOS, and all of it on Windows and Linux X11, are owed.
- **T0-12:** hardware-decoded camera and screen video show in the pop-out. Both showed on macOS with
  hardware acceleration on, but the decoder was not read and no real camera was used. Windows is
  owed.

These hand checks do not block merge and were not run: T0-10 (a screenshot with content protection
on), T0-11 (menu keys and the DevTools gate) and T0-13 (another app's full-screen Space on macOS).

## Accepted risks

1. **A compromised page can draw anything in its own pop-out**, which stays on top after that
   connection goes to the background. The old pop-out allowed the same. Size, position and count are
   bounded.
2. **A user can be tricked into clicking in such a window.** The click cannot bring a background
   connection to the front (D6).
3. **With content protection off, a pinned pop-out appears in your own whole-screen share**, and can
   appear in the share picker. The existing setting covers it.
4. **Content protection is best effort.** The probe shows that the flag is on for a pop-out on macOS
   and Windows. Whether a screenshot then hides the pop-out is NOT MEASURED (T0-10).
5. **A crash of the call's renderer also ends its pop-outs.** They share a process.
6. **A connection in the background can raise its own pop-out again.** `pip:setAlwaysOnTop` is
   `connection-bound`, so that connection can set `flag` to `true` on its own existing pop-out, which
   raises it above other windows. It cannot open a new pop-out, touch another connection's window, or
   change the size or position, and the user can always close the window. The stricter alternative is
   to accept `flag: true` only from the connection in front. It was not taken, because the pin button
   in a pop-out could then not pin again while another connection is in front. The maintainer
   confirmed this decision on 2026-12-24, together with Return to call working only for the
   connection in front.
7. **A subframe can spend the open-rate budget.** A subframe of the opener's page can use up the
   opener's 8 opens per 3 seconds, although it can never get a window. The app creates no frames, so
   this needs a page that is already compromised. The only effect is that the user's own Pop Out
   click is refused for up to 3 seconds at a time.
8. **A file dragged onto a pop-out.** The navigation gate should refuse it. This was reasoned from the
   code and is NOT MEASURED with a real drag. An independent read of the code (2026-12-24) confirmed
   the reasoning: `navigateOnDragDrop` is off by default and is set nowhere, a navigation of an
   unbound `webContents` is vetoed, and no React ancestor of the pop-out host has a drop handler.
9. **A pop-out the user clicks has the keyboard until the user clicks another window**, whichever
   connection is in front. Keys typed next go to that pop-out's page. A compromised page can also
   call `print()` on its pop-out: the system print dialog opens over it, and closing that dialog is
   expected to leave the keyboard in the pop-out, because the pop-out owns the dialog (NOT MEASURED).
   Electron has no per-window switch for `print()`. `alert()` and `confirm()` cannot do this, because
   dialogs are off for a pop-out. Script cannot move the keyboard to an open pop-out (P24), and a
   pop-out opened while the shell is not focused is shown without the keyboard (P29). Electron's
   typings mark `showInactive()` as not supported on Wayland, so what such a pop-out does in a native
   Wayland session is NOT MEASURED; the Linux CI leg runs X11 under xvfb. This is a recorded decision
   for the maintainer to confirm together with item 6. It is residual 8 in the spec's section 4.3.
10. **A pinned pop-out can cover the Save dialog of a download from a connection view.** Electron
    raises that dialog, and main has no signal for when it closes, so it does not take the modal slot.
11. **The engine's own video picture-in-picture window can cover a modal.** The chat media player uses
    it. Main has no window for it, so main cannot hide it. The page cannot position it.
12. **Startup and load-failure message boxes do not take the slot.** They grant a page nothing.
13. **A pinned pop-out can cover the file-open dialog of an `<input type="file">`.** The engine
    raises it, so no main-process code takes the slot for it. It gives the page the files the user
    picks. How it stacks with an always-on-top pop-out on each system is NOT MEASURED.
14. **`connection:create` holds the slot until its probe of the new server ends**, up to about 20
    seconds after the approval dialog closes for a slow server. Pop-outs stay hidden for that time,
    and a security-key request or an image save is refused. The billing sheet holds it until its
    storage wipe ends.

Items 10 to 14 are recorded for the maintainer. They are residuals 9 to 13 in the spec's section 4.3.
Also NOT MEASURED: where an unpinned pop-out that sat behind another app's window lands in the
stacking order after a hide and `showInactive()`.

Items 7 and 8 come from the adversarial test run on Linux at head `19b97e1`, which proved no
exploitable flaw.

## Open questions

1. **macOS full-screen Spaces.** Whether a pinned pop-out also floats over other apps in full screen.
   Default: no, it stays on top in its own Space. Turning it on needs `setVisibleOnAllWorkspaces`,
   which Electron documents as briefly hiding the window and the Dock icon on each call. T0-13 shows
   how that looks. The rest of the design does not depend on the answer. Section 11 of the spec has
   the decision rule, which waits for hand check T0-13.

## Consequences

- One media connection, one set of consumers and one decrypt path per call, however many pop-outs are
  open. Opening, moving or closing a pop-out does not touch sound.
- The pop-out keeps working in direct messages, in settings, on another server, with another
  connection in front, and with the main window hidden, minimized or in the tray.
- The private `BroadcastChannel`, the session token, the frame-key RPC, the `pip-scoped` class and
  the channels `pip:open`, `pip:close` and `pip:session` are removed. The separate controls-only
  pop-out is gone.
- `window.open` now has one allowed shape, so the window-open handler is a security boundary that
  creates windows. Reviewers check that no `await` separates its checks from its decision.
- Renderer code for a pop-out must use the child's own `document`, observers and timers. The rules are
  in `.claude/rules/domains/frontend.md` § "Call pop-out".
- The design depends on engine behaviour that no signature expresses. Re-run the probe on every
  Electron bump.
- Older and newer renderer and shell pairings hide the entry points and lose only the pop-out.
- Known limits: on Wayland the compositor may ignore always-on-top; on Windows an app in exclusive
  full screen covers the pop-out; bounds do not survive an app restart; a pop-out on a sharper
  display may get a lower video layer.
- Known limit, recorded and not fixed: a page that loops on `alert()` keeps running after main destroys
  its pop-out, because its script runs in the opener's renderer. In one measurement the main process
  grew from 167 MB to 807 MB in 12 s. The same page can fill memory faster with no pop-out, so the
  pop-out adds no new reach.

## Verification

- **Engine:** `desktop/scripts/pip-child-window-probe`, on Linux x64, Windows x64 and macOS arm64 in
  CI.
- **Unit** (Vitest, from `desktop/`): each handler check refused on its own, the creation guard, every
  teardown reason, both quit hooks, `pip:return` refused for a background connection, the visibility
  table crossed with a visible or hidden main window, and the `PopoutScreen` pause-then-resume
  re-attach.
- **End to end** (`npm run test:e2e:electron`): checks that the pop-out is on the opener's session and
  that a background connection is refused, on the dev origin. The probe covers the shared process
  (P1). That the call survives closing is a hand check (handoff section 8, item 18).
- **By hand:** T0-2, T0-9 to T0-13, the 6-minute run of T0-6, and the acceptance list in the frontend
  handoff.
