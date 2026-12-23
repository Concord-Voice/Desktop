> ADR number provisional — re-grep docs/adr across all org checkouts before merge.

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
  click. Main allows it and builds a frameless, always-on-top window. The child stays at
  `about:blank` and shares the opener's process, session and origin. React renders into it with
  `createPortal`, and each `<video>` uses a `MediaStream` the opener already holds. The child has no
  app, store, transport, key or IPC authority. There are two kinds: `call`, one per connection, and
  `screen-<userId>`, one per remote sharer. OS titles are fixed and carry no names.
- **D2 — Open and find with the empty URL only.** `window.open('', name)` returns a live window
  untouched. `window.open('about:blank', name)` on a live window erases its document, and no veto
  stops that.
- **D3 — Main admits the open in the window-open handler.** Five checks run in one tick: the URL is
  `about:blank`; the name is a valid pop-out id; the opener is the bound, live primary of the
  foreground connection; its main-frame URL is permitted for its service kind; and the caps and rate
  pass (12 windows per process, 6 per connection, 8 opens per 3 seconds per connection). Inside
  `createWindow`, a guard then compares the opening frame with the opener's main frame, and the
  child's session with the service's, before the window is shown or recorded. Main builds the window
  from its own options and never spreads the ones the page's `features` string fills.
- **D4 — The child stays unbound.** It is never passed to `bindSender`. The existing gate for an
  unbound `webContents` refuses its navigation, `window.open` and permission requests, and the IPC
  registry refuses every call that arrives from it.
- **D5 — Main owns bounds, menu and DevTools.** The page cannot move or size the window. Main
  remembers the last bounds per kind for the app session and clamps each open to a display work
  area. DevTools closes on a pop-out unless the build is unpackaged or developer mode is on.
- **D6 — Two bridge methods.** `electron.pip.setAlwaysOnTop(id, flag)` uses `pip:setAlwaysOnTop`, and
  `electron.pip.returnToCall(id)` uses `pip:return`. Both are `connection-bound` with exact-key
  payloads. A background connection's `pip:return` also needs a real input event on its own pop-out
  in the last 1000 ms, because becoming the foreground grants the `app-global-mutate` channels. Each
  input allows one switch. An `isFocused()` check is not enough: a window can have focus with no
  input from the user.
  `IPC_CONTRACT_VERSION` is 43 and `SPA_MIN_CONTRACT` stays 19.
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

| OS | Result of rows P1 to P21 |
|---|---|
| Linux x64 | Every judged row passed |
| Windows x64 | Every judged row passed. One control row first expected an exact inner size; it now accepts the outer size that a framed Windows window reports |
| macOS arm64 | Every judged row passed |

The rows are listed in the spec's section 6.1. They cover the shared process and session, playback of
received streams that pass a script transform, playback while the opener is hidden, the navigation
and bounds vetoes, the empty-URL rule, `pagehide`, `destroy()` against `beforeunload`, creation from
main's own options, a refused guest, real against script-made input, and the opener's audio.

### T0 checks

The spec's section 6.2 is the record of results. At the time of this ADR the automated checks have
passed and the checks done by hand are still owed.

| # | Check | How | If it fails |
|---|---|---|---|
| T0-1 | P1 to P16 on Windows x64 and macOS arm64 | Automated | Blocks merge. **Passed on both** |
| T0-2 | Open, play and style from `app://concord`, `spa-cache://concord` and the remote renderer origin | e2e for `app://`; hand for the others | Blocks merge |
| T0-3 | Creation from main's own options; a refused guest never shows and is destroyed; a hostile `features` string gives no Node access | Automated | Blocks merge. **Passed on the three** |
| T0-4 | Real input emits `input-event`; script-made input does not | Automated | `pip:return` serves the foreground connection only. **Passed on the three** |
| T0-5 | Opener audio keeps playing while a pop-out opens and closes and the opener is hidden | Automated | Blocks merge. **Passed on the three** |
| T0-6 | The child keeps playing with the opener's view hidden, the window minimized, and for 6 minutes | Automated; hand for 6 minutes | Blocks merge. **The two automated rows passed on Windows and macOS; the 6-minute run is owed** |
| T0-7 | Close, then open the same name in the same task, gives a new window | Automated | The service waits for `closed` before it reopens. **A new window on the three** |
| T0-8 | `child.focus()` raises a covered pop-out | Automated, reported | Close and reopen in the same click. **It does not on Linux, Windows or macOS** |
| T0-9 | Always on top of another app's normal window; drag; resize | Hand | Blocks merge |
| T0-10 | Content protection hides the pop-out from a screenshot | Hand | Recorded in the residuals |
| T0-11 | `removeMenu()` removes the Reload and DevTools keys; the DevTools gate closes it | Hand, packaged build | Block those keys in `before-input-event` |
| T0-12 | Hardware-decoded camera and screen video show in the pop-out | Hand, two clients | Blocks merge |
| T0-13 | Behaviour over another app's full-screen Space on macOS | Hand | Input to the open question below |

## Accepted risks

1. **A compromised page can draw anything in its own pop-out**, which stays on top after that
   connection goes to the background. The old pop-out allowed the same. Size, position and count are
   bounded.
2. **A user can be tricked into clicking in such a window**, which can then bring its own connection
   to the front. The connection becomes visible when that happens.
3. **With content protection off, a pinned pop-out appears in your own whole-screen share**, and can
   appear in the share picker. The existing setting covers it.
4. **Content protection is best effort.** The probe shows that the flag is on for a pop-out on macOS
   and Windows. Whether a screenshot then hides the pop-out is NOT MEASURED (T0-10).
5. **A crash of the call's renderer also ends its pop-outs.** They share a process.

## Open questions

1. **macOS full-screen Spaces.** Whether a pinned pop-out also floats over other apps in full screen.
   Default: no, it stays on top in its own Space. Turning it on needs `setVisibleOnAllWorkspaces`,
   which Electron documents as briefly hiding the window and the Dock icon on each call. T0-13 shows
   how that looks. The rest of the design does not depend on the answer.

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

## Verification

- **Engine:** `desktop/scripts/pip-child-window-probe`, on Linux x64, Windows x64 and macOS arm64 in
  CI.
- **Unit** (Vitest, from `desktop/`): each handler check refused on its own, the creation guard, every
  teardown reason, both quit hooks, the `pip:return` rule, the visibility table crossed with a visible
  or hidden main window, and the `PopoutScreen` pause-then-resume re-attach.
- **End to end:** open the pop-out in a real build, check that it shares the opener's session and
  process, and that the call survives closing it (`npm run test:e2e:electron`).
- **By hand:** T0-8 to T0-13, the parts of T0-2 and T0-6 marked for hand, and the acceptance list in
  the frontend handoff.
