# Frontend handoff: call pop-out rebuild

This is the single frontend design for the pop-out. The frontend-designer wrote it from the ui-designer and ux-designer panel outputs. The final spec is `2026-12-23-pip-call-popout-design.md`, beside this file. Where the two differ, the spec wins; its section 3.9 lists the differences and answers the questions in section 10.

- Renderer paths are relative to `desktop/src/renderer/`.
- The author read code only. Nothing was run or rendered. Contrast ratios are computed by hand from token values.
- "Inferred" marks anything concluded without reading it directly.
- "Mode 3 input" means the design proposal that the final spec replaced.

**The design in five sentences.** There is one call pop-out and an optional pop-out per remote screen share. Both are display-only portals from the main window, with chrome that is always visible. The call pop-out shows the featured remote share when there is one, participant cards, one status line, and controls for mute, deafen, camera, stop sharing and leave. The stream pop-out shows one person's share with only Pin and Close. The main window keeps its voice bar and all audio.

---

## 1. Decisions (tradeoff record)

"Casualty" is what the losing side asked for and does not get.

### 1a. The twelve required decisions

| # | Tension | Ruling | Reason | Won | Casualty |
|---|---|---|---|---|---|
| 1 | Stage layout. UI: share plus speaker chip below 480x360. UX: cards always beside the share. | Three tiers. Mini shows share plus speaker chip. Standard and Large show share plus a card strip. | The maintainer asked for cards and streams together. At Mini a strip would leave no usable share. | UX from Standard up, UI in Mini | UI's "Roomy" tier. The default size gives up about a quarter of the stage height to the strip. |
| 2 | Share switching. UX: prev/next, "1 / 2", Tune In. UI: a count, no switcher. | None of the three in v1. The pop-out shows the featured share. Every other sharer has a `Monitor` badge on their card. | The architect's control list has none of them, and the main window already does all three. | UI, further reduced | UX prev/next, arrow keys, Tune In and share invite. UI "1 of 3". |
| 3 | Header. UI: Pin, Close. UX: Pin, Return, Close. | Pin, Return, Close. If the architect cuts Return, the header is Pin, Close and nothing else changes. | Return is in the architect's control list. A user with the main window in the tray needs a way back. | UX | UI's participant count in the header, cut for width. |
| 4 | Main entry while open. UX: segmented Show/Close. UI: "Pop in". | One button in both bar contexts. Closed: "Pop Out". Open: "Show Pop-Out", which closes the window and opens it again in front. | Someone clicking again is usually looking for the window. Closing is one click away in the pop-out. | UX's own smaller alternative | UX's segmented Close half. UI's "Pop in". |
| 5 | Stream pop-out when the share ends. UI: close at once. UX: wait 3 s, say "stopped", then close. | Follow the sharer. Wait 5 s, then close with no second message. | A codec change closes and recreates the producer. `voiceService.ts:633` allows a 3 s re-tune window, so 3 s would race it. | UX, longer wait | UI's instant close. UX's "Alex stopped sharing" message. |
| 6 | Card. UI: a `popout` variant of `ParticipantTile`. UX: a passive variant. | New `PopoutParticipantCard`. | `ParticipantTile` calls its menu, profile and volume hooks unconditionally. A variant would have to bypass each one. | Neither literally; UX's "passive" holds | UI's variant, and each speaker's own colour scheme on their card. |
| 7 | Active-toggle colour. UI: inverse fill. Main bar: accent fill. | Inverse fill, in the pop-out only. | `--on-accent` on `--accent-primary` is about 2.7:1. Icons need 3:1. | UI | The pop-out and main bar look different until the main bar is fixed (deferred). |
| 8 | Keyboard. Focus after Stop disappears: UI says Camera, UX says Mic. | Focus moves to the controls group container. | A repeated key press must not toggle a device. | Neither | Both named targets. |
| 9 | Status. UI: separate notices and chips in the flow. UX: one overlaid line. | One line, in the flow above the controls. | One line keeps the order clear. In the flow, it never covers a face or shared text. | UX on "one", UI on "in flow" | UI's `AlertTriangle` pair, `role="alert"` line and share chip. UX's overlay. |
| 10 | Announcements. UX: speak only while the pop-out has focus. UI: alert for errors. | One polite status region (an `<output>` element), always mounted, not gated on focus. | The user may be in another app when the call drops. The main window already has an alert for errors. | UX's single region | UX's focus gate. UI's alert. Duplicate speech is a Phase 4 check. |
| 11 | Remembered size, position, pin. | Main remembers bounds, because the opener reads wrong bounds (Mode 3 input, row e). The renderer remembers only the pin choice. | The renderer cannot measure the window. | UX's intent | Memory across app restarts, unless the architect allows it. |
| 12 | Motion. UI: rotating pending and reconnect glyphs. | Only button colour and speaking-border opacity animate, 150 ms. Nothing rotates. | The text already says "Reconnecting…". | UI on the rest | UI's `Loader2` and `RefreshCw` rotation, and `translateY` on press. |

### 1b. Every `[PANEL]` flag

| Flag | Source | Ruling |
|---|---|---|
| always-visible controls / chrome | both | Always visible in both window kinds. UX accepted hover in the stream window; rejected, because hover is unreliable over drag regions and hidden chrome needs extra keyboard logic. |
| header at small size | UX | A dedicated 24 px row in Mini. No overlay header. |
| Return and Close both | UX | Both. They are different intents. |
| "+N" vs scrolling; overflow | both | Static "+N", no scrolling or paging, with the speaker swap. |
| status line | UX | Kept, in the flow (row 9). |
| no share auto-focus | UX | Upheld. An untuned share never takes the stage. |
| main-window control | UX | One button (row 4). |
| share vs cards | UI | Row 1. |
| active colour | UI | Row 7. |
| share switching | UI | Row 2. |
| local card | UI | Dropped in Mini unless you are alone or there are exactly two people. The camera button shows your state. |
| share end | UI | Row 5. |
| labels | UI | "Close pop-out" inside the pop-out, "Show Pop-Out" in the main bar. |

### 1c. Contradictions nobody flagged

| Conflict | Ruling |
|---|---|
| Card order. UI: join order. UX: camera-on, then alphabetical. | UX. It matches the main window's `UserFrameBar.tsx:43-52`. Local card last. |
| Default size. Both say 360x270. | 400x300, so that the card strip leaves a readable share. |
| Minimum. Both design for 200x150. | 240x180. At 200x150 a status line leaves about 65 px of stage. |
| UI's featured share is "`dominantScreenShareId`, remote only". | Wrong as written: your own share can be the dominant one while a remote share is tuned in (`voiceService.ts:636-660`, `8168`). Use the rule in section 3. |
| UI's camera icons: `VideoOff` when off, `Video` when on. | Reversed from the main bar. `VoiceControls.tsx:741-742` shows `Video` when off and `VideoOff` when on. Follow the main bar. |
| UI's mic notice uses `AlertTriangle` + `--text-warning-strong`. | Not allowed. That pair is reserved for the owner notice strip in the main window. |
| UX: "Leave call", "Mic paused. Leave and rejoin to use it." UI: "Mic paused. Rejoin to use it." | Reuse the shipped strings "Leave Voice" and "Microphone paused — leave and rejoin to use it". |
| Mode 3 input: stream window id `screen-<producerId>`. | Use `screen-<userId>`. The producer id changes on a codec change, so a second click would open a duplicate window. |
| UX: show the current shortcut in button titles. | Deferred. The formatter is private to `ShortcutOverlay.tsx:8`. |

---

## 2. Component inventory

No new Zustand store. All subscriptions are selective.

### New files

| Path | What it is | Props | Store fields read | Reuses |
|---|---|---|---|---|
| `services/voice/popoutWindows.ts` | Opens, replaces and closes child windows; mirrors styles and `<html>` attributes; attaches one `pagehide` listener per child. Exposes `isSupported`, `openCall(onRefused)`, `openScreen(userId, onRefused)`, `close(id)`, `closeAll()`, `setPinned(id, flag)`, `subscribe`, `getSnapshot`. | none | none | `useSyncExternalStore` pattern from `captureLeaseClient.isAcquirePending` |
| `components/Voice/PopoutHost.tsx` | Renders one portal per open window. Mounted in `App.tsx` `AuthenticatedLayout` beside `<AudioOutputs />`, in its own ErrorBoundary, when `isInVoice`. Closes all windows when it unmounts. | none | none | `popoutWindows` snapshot |
| `components/Voice/PopoutFrame.tsx` / `.css` | Root, header, stage slot, footer slot. Measures the root, sets `data-tier`, owns the `keydown` listener. | `id`, `kind: 'call' \| 'screen'`, `title`, `rootLabel`, `onReturn?`, `footer?`, `children` | none | `keyboardShortcutService.matchesCombo` (99), `.isEnabled` (64) |
| `components/Voice/CallPopout.tsx` / `.css` | Stage, status line and controls for the call. | `id` | `participants`, `activeSpeakerId`, `activeScreenShares`, `tunedInScreenShares`, `dominantScreenShareId`, `connectionState`, `activeChannelName`, `isDMCall`, `isGroupDM`, `isMuted`, `isDeafened`, `isVideoOn`, `isScreenSharing`, `mediaPolicyPaused`, `screenAudio`, `videoSlotError` | shared handlers below |
| `components/Voice/StreamPopout.tsx` | One sharer's screen, plus the 5 s wait. Styles live in `PopoutFrame.css`. | `id`, `sharerUserId` | `participants[sharerUserId]`, `activeScreenShares`, `tunedInScreenShares`, `connectionState`, `isMuted`, `isDeafened` | `PopoutScreen` |
| `components/Voice/PopoutScreen.tsx` | The fifth screen-share surface. | `sharerUserId`, `sharerName`, `stream`, **`remotePaused` (required)** | none | `useScreenTileVideo` with `role: 'focus'` |
| `components/Voice/PopoutParticipantCard.tsx` / `.css` | A passive card. | `participant`, `isLocal`, `isSharing`, `size: 'cell' \| 'strip' \| 'featured'` | `useAudioSettingsStore` `perParticipantVolume[userId]` | `VoiceDisconnectAvatar`, `VoiceDisconnectNameChip`, `VoiceDisconnectBadge.css`, `resolveUserAccentColors` (`utils/ui/schemeColors.ts:124`), `useRenderStateReporter` |
| `utils/ui/popoutLayout.ts` | Pure functions: `tierFor(w, h)`, `gridFor(count, w, h)`, `pickVisible(...)`, `featuredShare(...)`. Needs one unit test file. | n/a | none | none |
| `components/Voice/voiceControlActions.ts` | Moved out of `VoiceControls.tsx`: `muteTitle`, `deafenTitle`, `checkPermissionOrWarn`, `getVoiceService`, and the mute, deafen, camera, leave handlers. | n/a | none | existing code; `voiceService.leaveChannel()` ends the call locally when leaving fails (section 4) |

**`PopoutParticipantCard` uses no `ParticipantTile.css` rules.** Those carry an aspect ratio, margins, hover states and `rgba`/`#fff` literals that are wrong here. It has no `useUserThemeScope`, menu, profile card, local mute toggle or click handler.

**`PopoutScreen` rule.** While `remotePaused` is true, pass `stream: undefined` and `isPaused: true` to the hook and render the placeholder. A fresh `<video>` then re-attaches on resume. This needs a pause-then-resume test, like the other four surfaces.

**Rules for all pop-out code**
- Every `<video>` is `muted`, `playsInline`, and takes only `videoStream` or `screenStream`. No `<audio>`, no `AudioContext`.
- Take `ResizeObserver`, `setTimeout` and `document` from `el.ownerDocument.defaultView`. Never use `instanceof HTMLElement` on a child element.
- No portal, menu, tooltip component or toast inside the pop-out. Use `title`.

### Changed files

| Path | Change |
|---|---|
| `App.tsx` | Mount `PopoutHost`. Remove the `#/pip` route and `isPipWindow` branches. |
| `components/MainView/MainView.tsx` | Remove the signalling proxy mount and `onPipOpened`/`onPipClosed` wiring. |
| `components/Voice/VoiceControls.tsx` / `.css` | Pop Out button in both contexts. Remove the `onPopOut` prop, "Pop Out User Frames", `buildPipOptions` and `handleOpenPip`. The share items list remote tuned shares only: today `Object.keys(tunedInScreenShares)` includes your own. The More button shows when `isScreenSharing`, or when pop-outs are supported and a remote share is tuned in; today's gate (832) would leave an empty menu. |
| `components/Voice/PersistentVoiceBar.tsx` | Never hide. Remove every `voiceControlsPoppedOut` use (24, 25, 58, 63-72, 122). |
| `components/Voice/VoiceStage.tsx` / `.css` | The corner button (273-291) shows only for a remote dominant share, gains an `aria-label`, and calls `openScreen(userId)`. |
| `hooks/voice/useRenderStateReporter.ts` | Take `document`, `IntersectionObserver` and `ResizeObserver` from the element's own window. Fall back as today when a constructor is missing. |
| `stores/voice/voiceStore.ts` | Delete `voiceControlsPoppedOut` and its setter, `pipWindows`, `addPipWindow`, `removePipWindow`. None has a user outside the files above. |
| `services/voice/voiceService.ts`, `consumerPauseCoordinator.ts` | The architect's visibility rule (task T2): do not pause a consumer that a visible pop-out shows. |

### Deleted renderer files

`components/Voice/PipWindow.tsx`, `components/Voice/PipWindow.css`, `services/voice/pipVoiceClient.ts`, `services/voice/pipSignalingProxy.ts`, `services/voice/pipSignalingTypes.ts`.

---

## 3. Layout

`PopoutFrame` measures its root with the child window's `ResizeObserver`, calls `tierFor`, and writes `data-tier` on the root. CSS selects on `data-tier`, so the breakpoints exist once. This replaces the ui-designer's `@container` queries.

### Window sizes (main applies these)

| Kind | Default | Minimum | Opens |
|---|---|---|---|
| `call` | 400x300 | 240x180 | pinned |
| `screen` | 480x294, exactly 16:9 below the header | 240x160 | pinned |

### Tiers for the call pop-out

| | Mini | Standard | Large |
|---|---|---|---|
| Condition | width < 320 or height < 240 | everything else | width ≥ 560 and height ≥ 400 |
| Header / control bar | 24 / 36 px | 28 / 44 px | 32 / 52 px |
| Control button / icon | 28 / 14 px | 32 / 16 px | 36 / 18 px |
| Header button / icon | 24 / 12 px | 24 / 12 px | 24 / 12 px |
| Status line | 1 line | up to 2 lines | up to 2 lines |
| No share | 1 featured card, or 2 side by side when exactly 2 people are in the call | grid | grid, at most 16 cells |
| With a share | share plus a speaker chip | share plus a 56 px strip of 88x56 cards | share plus a 96 px strip of 128x96 cards |

Stage padding and gaps are 4 px (`calc(4px * var(--sp, 1))`). The stream pop-out has a 24 px header at every size and a full-bleed stage.

### Rules

1. **Featured share.** Take `dominantScreenShareId` if that share is remote and tuned in. Otherwise take the first remote share in `tunedInScreenShares`. Otherwise there is none. Your own share is never shown.
2. **Share video** uses `object-fit: contain` on `--bg-primary`, with a name chip at the bottom left: "{name}'s screen".
3. **Grid.** Choose the column count that gives the largest cell near 4:3. Minimum cell is 96x72. Cells fill the stage. Camera video uses `object-fit: cover`.
4. **Order.** Camera on first, then alphabetical by display name, local last.
5. **Overflow.** When people do not fit, the last cell is a static "+N". It is not a button.
6. **Speaker swap.** If `activeSpeakerId` is hidden, that person takes the last visible remote slot and keeps it for at least 3 s. Compare timestamps when the store changes. Do not add a timer.
7. **Mini featured card.** The active speaker, else the last speaker shown, else the first remote person, else you.
8. **Mini with a share.** The speaker chip shows the active speaker's name with `AudioLines`. It is absent when nobody speaks.
9. **Card content.** Video if the camera is on, connected and not paused; otherwise the avatar (56 px featured, 44 px cell, 24 px strip). Name chip at the bottom left, state badges at the bottom right.
10. **A paused peer camera looks exactly like camera-off.** No glyph.
11. **Drag regions** are the header text area and the empty control bar background. Buttons are `no-drag`. The stage is never a drag region.

### Tokens

No new tokens. All values below exist in every scheme in `styles/index.css`.

| Element | Tokens |
|---|---|
| Window, letterbox | `--bg-primary` |
| Header, control bar, status line | `--bg-secondary`, text `--text-primary`, 1 px `--border-color` divider |
| Card | `--bg-tertiary`, 1 px `--border-color`, `--radius-elevated` |
| Chips and badges | opaque `--bg-primary`, `--text-primary`, 11 px x `--font-scale`, `--radius-base` |
| Muted / deafened badge | `--danger` glyph on the opaque chip, never `--danger` text |
| Server muted / deafened badge | same glyph plus `Lock`, `--text-warning-strong` |
| Speaking | 2 px `--accent-primary` border on `::after`, plus an `AudioLines` glyph in the name chip |
| Placeholder | `--text-primary` on `--bg-tertiary` |
| Focus ring | `2px solid var(--state-focused)`, offset 2 px (0 in the header) |

---

## 4. Controls

All are native `<button type="button">` with a 1 px transparent border, an `aria-label` equal to the accessible name, and a `title`. Never use the native `disabled` attribute, because Chromium drops focus to `<body>`.

**Shared states**
- **Neutral:** `--bg-tertiary` fill, `--text-primary` icon.
- **Hover:** adds a `--text-secondary` border. The fill change alone is almost invisible in the dark default scheme.
- **On:** `--text-primary` fill, `--bg-primary` icon.
- **Locked:** `--text-warning-strong` glyph, dashed border, `Lock` corner badge, `aria-disabled="true"`, guarded click, full opacity.
- **Pending:** `aria-busy="true"`, `aria-disabled="true"`, guarded click, no spinner.

| Control | Icon | Accessible name | Title | States | Action |
|---|---|---|---|---|---|
| Pin | `Pin`; filled when on | "Keep on top" (fixed) | "Keep on top. Some systems and full-screen apps can override this." | `aria-pressed` | `popoutWindows.setPinned(id, next)` → `electron.pip.setAlwaysOnTop(id, next)`. If it returns `false`, keep the old state. |
| Return (call only) | `Maximize2` | "Return to call" | "Return to call" | pending | 1. `notificationNavigationStore.setPendingNavigation(...)`. 2. Clear `videoSlotError` only if it holds an earlier refusal of Return to call, then call `electron.pip.returnToCall(id)`. Any other error stays for the main window to show. 3. On `true`, close the pop-out. On `false`, leave it open and show the refusal text in the status line (design spec, section 3.9). The refusal replaces any other error. The answer is `false` when another connection is in front. |
| Close | `X` | "Close pop-out" | Call: "Close pop-out. You stay in the call." Stream: "Close pop-out" | neutral hover, not red | `popoutWindows.close(id)` |
| Mute | off `Mic`, on `MicOff` | `muteTitle(micPoliced, isServerMuted, isMuted)` | same | on when muted; locked when `mediaPolicyPaused.mic` is set or server-muted | `voiceService.toggleMute()` |
| Deafen | off `Headphones`, on `HeadphoneOff` | `deafenTitle(isServerDeafened, isDeafened)` | same | on when deafened; locked when server-deafened | `voiceService.toggleDeafen()` |
| Camera | off `Video`, on `VideoOff` | "Start Video" / "Stop Video" | same; while reconnecting, "Reconnecting…" | on, pending, locked while reconnecting | `checkPermissionOrWarn('camera', …)` when turning on, then `voiceService.toggleVideo()` |
| Stop sharing | `MonitorOff` | "Stop Sharing" | same | rendered only while `isScreenSharing`; pending | `voiceService.toggleScreenShare()` with no arguments. Guard: do nothing if `isScreenSharing` is already false, because the same call starts a share. |
| Leave | `PhoneOff` | "Leave Voice" | same | `--danger` fill, `--on-danger` icon, hover `--danger-hover`; pending after click | `leaveVoice()`, the same function as the main window's Leave button. No confirmation. It calls `voiceService.leaveChannel()`, which holds the fallback. When a plain leave fails, the service ends the call locally (`emergencyCleanup`), so the camera, microphone and screen capture stop. The sound loops stop too. It does not do this if a join took the call over in the meantime. A newer join that still waits for the capture lease decides first: the service ends the call only after that join settles without taking the call over. The button's handler logs the error. |

Layout: Mute, Deafen, Camera and Stop are centred with 4 px gaps, then a 12 px gap, then Leave. Five 28 px buttons need about 170 px, so they fit at 240.

When a mute, deafen or camera toggle fails, the handler logs a fixed text with no reason ("Toggling mute failed"). This is intended: bug reports carry the log, and an error can hold details.

`setPendingNavigation` takes `{type: 'channel', targetId: activeChannelId, serverId: activeServerId}` for a server call, or `{type: 'dm', targetId: dmConversationId}` for a direct call. `App.tsx:241-262` consumes it. That selecting the channel shows the voice view is inferred.

### Main-window entry points

Each is hidden unless `typeof electron?.pip?.setAlwaysOnTop === 'function'`.

| Entry | Icon | Label | `aria-label` and title | Action |
|---|---|---|---|---|
| Voice bar, both contexts, closed | `PictureInPicture2` | "Pop Out" | "Pop out call" | `popoutWindows.openCall()` |
| Voice bar, both contexts, open | `PictureInPicture2` | "Show Pop-Out" | "Show pop-out" | same call; closes the open window and opens it again |
| More menu, one per remote tuned share | none | "Pop Out {name}'s Screen" | none | `openScreen(userId)` |
| Stage corner button | `PictureInPicture2` | none | label "Pop out {name}'s screen only", title "Pop out this screen only" | `openScreen(userId)` |

- Call `open…()` from the click handler, never from an effect.
- If `window.open` returns `null`, call `setVideoSlotError("Couldn't open the pop-out. Close one or try again.")`. This one string replaces "Could not open PiP. Close one or retry." at `VoiceControls.tsx:678`, `PersistentVoiceBar.tsx:55` and `VoiceStage.tsx:284`.
- The UI never says "PiP".

---

## 5. State and copy

### Status line (call pop-out)

One line above the controls. The highest matching row wins. When no row matches, the line takes no height but stays mounted. Its full text is also in `title`.

| Priority | Condition | Text | Source |
|---|---|---|---|
| 1 | `videoSlotError` set | the string as is | existing. The pop-out clears it itself after 5 s, on the pop-out window's own timer. The timer runs whenever an error is set, also while the call reconnects. The line then goes back to "Reconnecting…" if the call is still reconnecting. The main window's voice bar clears it too when it is mounted. A reconnect also clears it, as soon as the server authorizes the rejoin (`resumeAfterReconnect` calls `resetScreenShareConsumption`), so the text can show for less than 5 s. The camera and screen permission check (`checkPermissionOrWarn`) clears the error before it asks, so the same error set again is announced again and gets a new 5 s. Known limit: when the pop-out closes before the 5 s end and no voice bar is mounted, the error stays in the store, because the unmount only cancels the timer, so the text can show when the next surface mounts. Turning on the camera or starting a share clears it (`checkPermissionOrWarn`). |
| 2 | `connectionState === 'reconnecting'` | "Reconnecting…" | new |
| 3 | `mediaPolicyPaused.mic` set | "Microphone paused — leave and rejoin to use it" | existing, `VoiceControls.tsx:67` |
| 4a | `mediaPolicyPaused.camera` set | "Your camera was paused. Turn it off and on to try again." | new |
| 4b | `mediaPolicyPaused.screen` set | "Your screen share was paused. Stop it, then share again from the main window." | new |
| 5 | `screenAudio.mode === 'interrupted'` or `mediaPolicyPaused['screen-audio']` set | "Shared sound stopped. Check the main window." | new. The full text is in `utils/policy/screenAudioInterruptCopy.ts:7`, which names a control the pop-out lacks. |
| 6 | `isScreenSharing` | "You're sharing your screen" | new |

### Stage placeholders

| Condition | Text | Surface |
|---|---|---|
| Tuned in, not paused, no first frame yet | "Loading {name}'s screen" | both. Overlay it on the `<video>` and remove it on `loadeddata`. Do not unmount the `<video>`. |
| `remotePaused` | "Screen share paused" | both. Existing, `VoiceStage.tsx:97`. |
| Sharer has no tuned-in share | "Waiting for {name}'s screen" | stream only, 5 s, then the window closes |
| Reconnecting | "Reconnecting…" | stream only |

- Never show "Screen share ended" or an unlabelled black area.
- The call pop-out does not wait. When its share goes away it shows cards at once.

### Stream pop-out lifecycle

1. Look up the sharer's current tuned-in producer by `userId` on every render.
2. If there is none, start a 5 s timer with the **child** window's `setTimeout`. The main window's timers slow down when it is hidden.
3. If a tuned-in share from that person returns, cancel the timer and show it.
4. While reconnecting, do not run the timer. Start it when the connection returns.
5. If the sharer leaves the call, or the call ends, close at once.
6. Tuning out in the main window looks the same as step 2, so the window closes 5 s later.

### State matrix

| Component | Loading | Empty | Error | Disabled / locked | Reduced motion |
|---|---|---|---|---|---|
| Call stage | avatars, or "Loading {name}'s screen" | alone: your own card, no extra text | none; the status line reports it | reconnecting: avatars replace all video | swaps are already instant |
| Participant card | avatar until the first frame | n/a | avatar if `srcObject` fails to play | disconnected: the existing `WifiOff` avatar and chip | speaking border appears with no fade |
| `PopoutScreen` | "Loading…" overlay | "Waiting for…" (stream only) | stays on "Loading…"; no timeout in v1 | "Screen share paused" | no motion |
| Status line | n/a | zero height, still mounted | row 1 | n/a | no motion |
| Controls | pending state | Stop is not rendered | handler logs, status line shows `videoSlotError` | locked state | no colour transition |
| Header | n/a | name falls back (section 6) | A failed pin keeps its old state. When main refuses Return to call, or the request fails, the pop-out stays open and the status line shows "Couldn't switch to the call. Open Concord Voice and select it there." A second refused press shows and times the message again, because Return clears its own earlier refusal first. It leaves any other error for the main window to show, and a refusal replaces that error. | none; Return to call is always offered on the call pop-out | no colour transition |
| Main entry button | n/a | hidden when unsupported | the refusal string | hidden while disconnected | existing rules |
| `PopoutHost` | n/a | renders nothing | its ErrorBoundary closes the windows; the call and audio continue | n/a | n/a |

Both pop-out video elements ignore a rejected `play()` without a log, as `VoiceStage.tsx` and `ParticipantTile.tsx` do: a normal stream swap can reject it, and the user sees the avatar or "Loading…" as above.

---

## 6. Keyboard and screen reader

**Focus**
- On open, focus the child window and then the root (`tabIndex={-1}`), not a button. A repeated Enter must not toggle the mic.
- Tab order: Pin, Return, Close, Mute, Deafen, Camera, Stop Sharing, Leave. Stream pop-out: Pin, Close.
- If Stop Sharing disappears while focused, focus the controls container (a `<fieldset>`, which has the group role, with `aria-label="Call controls"` and `tabIndex={-1}`). Do this only when `isScreenSharing` changes from true to false, never on mount, where the frame focuses the root.
- Escape does nothing.
- Add no Ctrl/Cmd+W handler. The default menu's Close accelerator ends the window, and the `pagehide` listener cleans up (Mode 3 input, row l).

**Mute and deafen shortcuts** work in both window kinds.
- `PopoutFrame` adds one `keydown` listener to the child document. It ignores `event.repeat`.
- If `keyboardShortcutService.isEnabled()` and `matchesCombo(event, combo)` is true for `toggle-mute` or `toggle-deafen` in `useKeyboardShortcutStore`, it calls `preventDefault()` and runs the same guarded handler as the button. Rebound keys therefore work.
- **Do not forward the event to the registered app handlers.** `useVoiceShortcuts` (`hooks/ui/useKeyboardShortcuts.ts`), mounted from `AuthenticatedLayout`, registers them for the main document. The pop-out has already handled the key, so forwarding it would toggle twice. See section 10.
- No other app shortcut runs in the pop-out.
- The stream pop-out has no mic button, so its header shows a static `MicOff` and/or `HeadphoneOff` glyph while you are muted or deafened, with the accessible text "You're muted" and "You're deafened". This fills a gap in both specs: otherwise the shortcut would have no visible result.

**Names**

| Element | Accessible name |
|---|---|
| Call root (`role="region"`) | "Call pop-out, {call name}" |
| Stream root (`role="region"`) | "Screen pop-out, {name}'s screen" |
| Call name | `activeChannelName`, else "Group voice call" or "Direct message call" (existing, `VoiceView.tsx:94`), else "Voice call" |
| Card (`<li>` in a `<ul aria-label="People in this call">`) | visible name plus hidden text, for example "Ann, speaking, muted, sharing a screen" |
| "+N" cell | "3 more people: {names}" |
| Screen `<video>` | "{name}'s screen" |
| OS window title | "Concord Voice call" / "Concord Voice screen share", with no personal names |

Card states in text: speaking, muted, deafened, muted by a moderator, deafened by a moderator, muted by you, sharing a screen, disconnected. Icons are `aria-hidden`.

Mute, Deafen and Camera change their name and have no `aria-pressed`, so nobody hears "Unmute, pressed". Pin has a fixed name with `aria-pressed`.

**Announcements**
- The status line element is the only live region in the call pop-out: an `<output>` element (it has the status role), always mounted.
- In the stream pop-out, one `<output>` element holds the placeholder text. Its children are `<span>` elements, because `<output>` takes phrasing content only.
- Do not announce speaking, joins, leaves or your own toggles.

**Accessibility pass on the merged design**

| Check (WCAG 2.1 AA) | Result |
|---|---|
| 1.4.1 no colour-only signals | Speaking has `AudioLines`. Locks have `Lock`. On and off use different glyphs. |
| 1.4.11 icon contrast | The inverse fill passes by construction. The speaking border alone fails in light Concord (about 2.5:1), so the glyph is required. |
| 2.1.1 keyboard | Every control is a native button. Moving and resizing the window depends on the OS. |
| 2.4.3 focus order | Matches the visual order. The one disappearing control is handled. |
| 2.5.3 label in name | "Pop Out" is in "Pop out call". "Show Pop-Out" matches "Show pop-out". |
| 4.1.3 status messages | One polite region per window. |
| Target size | 24 px minimum in the header, 28 px in the controls. |
| 200% text | `--font-scale` grows the chips and status line. The name keeps its ellipsis and the full text is in `title`. Needs the check in section 7. |

**Pin memory.** `popoutWindows` keeps one `localStorage` key, `concord:popout-pinned`, holding `{ call: boolean, screen: boolean }`. Validate it on read; bad data means pinned. When the stored choice is unpinned, call `setAlwaysOnTop(id, false)` after opening.

**Motion.** Two transitions only, both `var(--motion-duration-fast)`: button colour and border, and speaking-border opacity. The `@media (prefers-reduced-motion: reduce)` block is last in each CSS file and removes both. The mirrored `data-reduce-animations` attribute covers the in-app setting.

---

## 7. Theming checks for Phase 4 (rendered)

Do each in dark and light unless noted.

1. Default Concord: mute on and off are clearly different at 240x180.
2. Default Concord, light: the speaking card is identifiable from the glyph alone.
3. Default Concord, dark: hover is visible on every control.
4. Eclipse and Hacker, dark: header, stage and controls are distinguishable on black.
5. Cotton Candy, light: the `--danger` muted glyph on its chip is at least 3:1 (computed about 3.3:1).
6. Every scheme: the locked mic glyph (`--text-warning-strong` on `--bg-tertiary`) is at least 3:1.
7. Every scheme: the focus ring is visible on the header and on an "on" button.
8. High contrast: cards and buttons have a 1 px `--border-color` border under `[data-high-contrast='true']`.
9. Name chips stay readable over bright and dark camera video.
10. The user's font, including the dyslexia font, and the largest font scale apply in the pop-out. Nothing overlaps at 240x180.
11. Changing scheme, theme or font while the pop-out is open updates it at once.
12. Contrast ratchet: the deleted `PipWindow.css` rows in `tests/unit/styles/contrast-pair-allowlist.txt` go. The old danger button was listed there at 3.83:1. If the ratchet flags the new Leave button, report it; do not add a row silently. The button holds only an icon, which needs 3:1.

---

## 8. Acceptance checks (by hand)

Use two or three clients unless a check says otherwise.

1. Join a call and click Pop Out. One window opens, on top of other apps, with a card for each person. The main window and its voice bar do not change.
2. Turn a camera on and off on another client. The video appears and disappears on that person's card only. Repeat ten times while people mute and unmute; no other feed vanishes.
3. Listen while opening, moving, resizing, unpinning and closing the pop-out. Remote audio never drops, doubles or changes volume.
4. Minimize the main window for 5 minutes. Camera and screen video keep moving, and audio continues. Repeat with the main window hidden to the tray.
5. Open direct messages, then settings, then another server. The pop-out keeps working.
6. Tune in to a share. The pop-out shows it with the card strip. Stop the share; cards return at once.
7. Have someone share while you are not tuned in. Their card shows the `Monitor` badge and the layout does not change.
8. Share your own screen while also tuned in to another share. The pop-out shows the other person's share, never yours. The status line reads "You're sharing your screen".
9. Click Stop Sharing with the keyboard. The share ends, and pressing the key again does nothing.
10. Open a stream pop-out. Have the sharer change their codec. The window stays and the picture returns.
11. Have the sharer stop. The window shows "Waiting for {name}'s screen" and closes after about 5 seconds.
12. Drop the network for 10 seconds. The pop-out stays open and shows "Reconnecting…" with avatars. Video returns after reconnecting without reopening the window.
13. Press the mute shortcut in each pop-out kind. Another client confirms that your audio stops and starts. Rebind the shortcut and repeat.
14. Have a moderator server-mute you. The mic button shows the lock and its reason, and neither the click nor the shortcut unmutes you.
15. Click Pop Out while the pop-out is open and covered. A new window opens in front at the same place; only one is open.
16. Unpin, close and reopen. It opens unpinned. Resize, close and reopen; it opens at the last size (if main keeps bounds).
17. Click Return to call with the main window in the tray. The main window shows the call, and the pop-out closes. Click it again with another connection in front. The main window does not switch, the pop-out stays open, and its status line shows "Couldn't switch to the call. Open Concord Voice and select it there."
18. Click Close. The window goes and you stay in the call. Click Leave Voice in a new pop-out. The call ends and all pop-outs close.
19. Resize the call window to 240x180 with four people and a share. All controls are visible and usable, and nothing overlaps.
20. With ten people, the "+N" cell appears. When a hidden person speaks, they become visible for at least 3 seconds.
21. Use only the keyboard: reach every control in the order in section 6, with a visible focus ring. Escape does nothing.
22. With NVDA and with VoiceOver, open the pop-out, trigger a reconnect and a camera error. Each is spoken. Note whether anything is spoken twice. Then open a screen pop-out, and note whether the placeholder text and the video label are both spoken.
23. Open pop-outs until one is refused. The error appears in the main window and nothing else breaks.
24. Turn on reduced motion. No transitions play in the pop-out.
25. Run the new app on an old desktop shell. No pop-out entry points appear.

---

## 9. Deferred

| Item | Worth adding when |
|---|---|
| Share switcher and "1 of N" | users regularly tune in to several shares in the pop-out |
| Tune In button and share invite | people ask to start watching without opening the main window |
| "Can't show this screen here" after 10 s | "Loading…" is seen to hang in practice |
| "You're the only one here" text | testing shows a lone card looks broken |
| Warning that viewers of your screen see the pop-out | the existing content-protection setting proves insufficient |
| Separate copy for rate and count refusals | main returns a reason |
| Shortcut in button titles | the formatter in `ShortcutOverlay.tsx` is made shared |
| Active-colour fix in the main voice bar | next voice-bar change; it fails 3:1 today |
| Notice when a call ends while only the pop-out is visible | users report it "just vanished" |
| Announcing a shortcut mute to screen readers | together with the main window, which I did not see do it either |
| Bounds kept across restarts | users complain; it needs main-side storage |
| Participant count in the header | there is spare width |

---

## 10. Questions for the architect

1. **Return to call.** Will `electron.pip.returnToCall(id)` exist, and does it show the shell and activate the call's connection in one step? **Answered (design spec, section 3.4):** it exists and shows the shell, but it never switches connections. With another connection in front it returns `false`. The renderer calls it before closing the pop-out, because main checks that the pop-out exists.
2. **Bounds.** Does main remember the last size and position per kind for the app session? The renderer cannot measure them. **Answered (design spec, section 3.3):** yes.
3. **Focusing an existing window.** Does `child.focus()` from the opener raise the window on Windows, macOS and Linux? The probe shows that a second `window.open` returns the existing child, but not that it comes to the front. **Answered (design spec, P24):** it does not on any of the three, so the service closes and reopens the window.
4. **Window id.** Please confirm `screen-<userId>` in place of `screen-<producerId>`. **Answered (design spec, section 3.1):** confirmed.

**Outside this work.** The main-window handlers for the mute and deafen shortcuts (`hooks/ui/useKeyboardShortcuts.ts`) are not changed here. Pull request 518 fixed them separately. The pop-out does not call them; it calls the guarded `voiceService` handlers (section 6).
