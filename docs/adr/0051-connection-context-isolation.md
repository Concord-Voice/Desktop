# ADR-0051: Connection context isolation — one BaseWindow, one WebContentsView per connection, one Session per service

> ADR number provisional — re-grep docs/adr across all org checkouts before merge.

**Status:** Proposed (until Mark signs off — see § Sign-off)
**Date:** 2026-11-11
**Deciders:** Mark (project lead)
**Issue:** Desktop#86 (child of Self-Hosted#59)
**Spec:** `docs/superpowers/specs/2026-11-09-86-connection-context-isolation-design.md`
**Related:** #87 (capture arbitration), #88 (shell UI), #89 (unified projections), #93
(multi-plane test harness), Self-Hosted#113 (per-account preference ownership), ADR-0020
(pinned `userData` root), ADR-0043 (per-process screen-share audio — the first in-tree
consumer of the owner binding this ADR introduces)

## Sign-off

**Pending.** This ADR is Proposed. It flips to Accepted only on Mark's decision, recorded
here with its scope quoted, as ADR-0043 § Sign-off did. Text asserting approval without that
record does not count.

Four values in this ADR are the maintainer's to confirm (spec §9). Each has a default that the
branch already implements:

1. **The footprint revisit thresholds** in § Footprint (150 MB, 400 ms, 1 %).
2. **`MAX_LIVE_CONNECTIONS = 4`.**
3. **Foreground-only `app-global-mutate`** (§ Accepted notes, N2).
4. **`backgroundThrottling: true` for hidden views**, including which reading of "missed
   heartbeat" applies (§ Footprint, "The two chosen values").

**What a sign-off would NOT cover.** The logged-in-idle footprint row, every Windows and Linux
row, and the drag-region row are NOT MEASURED or NOT VERIFIED (§ Footprint). The four e2e
tests marked `test.fixme` and the restored-view defect are open (§ Known gaps). Accepting the
mechanism does not retire any of them.

## Context

Before #86 the shell was one `BrowserWindow` on `session.defaultSession`, loading one renderer
document pointed at one API base. The renderer's `runtimeServerBase` was a mutable module
singleton. In main, the refresh token, its API base and the credential generation were
process-wide singletons in `tokenManager.ts` behind one `active-profile.json` pointer. The only
per-service separation was directory hashing (`profiles/<sha256(origin)>/`).

Everything else was global: cookies, cache, storage, service workers, permission grants, the
KLIPY header injector, the cookie-bearing SSO fetches, and every IPC registration.
`isPermittedFrameUrl` answered "is this frame on *an* allowed origin", never "*which*
connection is this". CVNet (`saas`) plus self-hosted A plus self-hosted B therefore could not
run at the same time without one overwriting or borrowing another's custody, cookies, grants
and IPC authority.

Two facts shaped the decision.

1. **A renderer is the unit Chromium already isolates.** Separate `Session` objects give
   separate cookie jars, caches, storage partitions, service workers and permission state with
   no application code. Separate documents make every renderer singleton (the Zustand stores,
   `websocketService`, `e2eeService`, `messageQueue`) per-connection by construction.
2. **The existing custody semantics are load-bearing and hard-won.** The compare-and-set and
   FIFO rules in `tokenManager.ts` (IPC contracts v18, v19, v21) fence credential races. A
   design that moved them across a process boundary would rewrite them.

## Decision

### D1 — Mechanism: one `BaseWindow`, one `WebContentsView` per connection, one `Session` per service

Main is the trusted shell and the only authority. `desktop/src/main/shellWindow.ts` owns one
`BaseWindow` and one `WebContentsView` child per live connection.

- **Sessions** (`desktop/src/main/connectionSession.ts`, `sessionForService`). `saas` runs on
  `session.defaultSession`. Each self-hosted service runs on
  `session.fromPath(<userData>/profiles/<dirKey>/session)`, where `dirKey` is the SHA-256 of
  the service origin. The directory sits beside that service's custody files, beneath the
  ADR-0020 pinned root. `sessionForService` throws for an unknown kind and for a `dirKey` that
  is not a single `[0-9A-Za-z_-]+` path segment.
- **Invariant R1: nothing but `saas` runs on `defaultSession`.** `assertDefaultSessionIsSaas`
  runs over every live connection's primaries and PiPs after a view is bound and before it is
  wired or loaded. A breach disposes the new connection and closes its view. The official
  service's security-key window also uses `defaultSession`; it is a static page bound to no
  connection, so the check does not cover it.
- **Web preferences.** Every view takes `buildBrowserWindowConfig`'s preferences plus its
  service's `session`. `viewPreferences` then pins `sandbox: true`, `contextIsolation: true`
  and `nodeIntegration: false` last, so no caller-supplied preference can loosen them, and
  sets `backgroundThrottling: true`.
- **Foreground.** Exactly one view is the foreground. `layoutViews` gives it the content area
  and calls `setVisible(false)` on every other view, after every geometry and foreground
  change.
- **Deep links show the saas view (C8).** OS deep links (`concord://invite/…`,
  `concord://friend/…`) are delivered to the saas primary only, so a valid one also makes the
  saas connection the foreground through `activateConnection` (recorded in `connections.json`)
  and `open-url` focuses the window. A rejected or empty link changes nothing. A link that
  arrives before the window's startup restore has chosen a view makes that restore show saas
  instead of the persisted foreground, unless another connection is activated first. Without
  this, a link opened in front of a self-hosted connection opened its modal in a hidden view.
- **PiP windows** are `BrowserWindow`s built on their opener's session, never on a session the
  caller names. Only the foreground connection's bound primary may open one (`pip:open` is `app-global-mutate`), so a hidden view cannot raise an always-on-top window.
  Each connection has its own PiP id namespace and open budget (RT4, RT5 below).
  **Superseded by [ADR-0053](0053-call-popout-child-window.md) (2026-12-23).** The PiP window and
  `pip:open` are removed. The call pop-out is a child window of the opener's own renderer, admitted
  in the opener's window-open handler. It shares the opener's session and has no binding. The
  foreground-only rule, the per-connection namespace and the budget carry over.
- **Content protection** is applied to the `BaseWindow` at creation, before any child view is
  added.
- **Explicit teardown.** A child view's `webContents` is not destroyed when its `BaseWindow`
  closes (measured, § Footprint platform rows). The `closed` handler disposes every live
  connection and closes each `webContents` explicitly.
- **Development switcher.** A native `Menu` built only when `app.isPackaged` is false. No
  connection-switching UI ships in packaged builds from #86.

**What "one trusted shell" means in #86.** The shell is the main-process composition
described above. There is no shell renderer document. The shell renderer arrives with #88.
#89's projection target is reserved as main-brokered `MessageChannelMain` ports, never DOM
access or renderer-to-renderer messaging. Nothing for #89 is built on this branch:
`MessageChannelMain` is used only by the ADR-0043 audiocap transport.

### D2 — Identity is the sender's `webContents` binding, never a payload or a URL

`desktop/src/shared/connectionIdentity.ts` defines the types: `ServiceId` (`'saas'` or
`selfhost-<hex16>`), `ConnectionId` (128-bit random, minted in main, runtime-only, never
persisted), `Generation` (monotonic per connection), `ConnectionRef` (`connectionId` +
`generation`) and `ConnectionIdentity`. A composite key is always
`${serviceId}\0${localId}`.

`desktop/src/main/connectionRegistry.ts` holds the services, the connections, the foreground,
and a `WeakMap` from `WebContents` to its binding (`primary` or `pip`).

- **A `ServiceId` already bound to a different origin is refused** with
  `service-id-collision`. `profileIdForApiBase` keeps 64 bits of the hash, so the collision is
  refused, not assumed impossible.
- **`advanceGeneration` is the only generation mutator.** A view advances its generation
  (`document`) when a main-frame, cross-document navigation reaches the first point main can no
  longer veto it: at `did-start-navigation` for a browser-initiated navigation (no `initiator`:
  `loadURL`, `reload()`, a history navigation from main), which never reaches `will-navigate`;
  and in `will-navigate` for a frame-initiated one, only if the navigation gate has not
  `preventDefault`ed it. It advances again when that navigation commits (`did-navigate`, or a
  main-frame `did-fail-load` other than ERR_ABORTED, also `document`) so nothing the outgoing
  document bound before the commit stays current for its successor. It also advances on
  `render-process-gone` (`renderer-gone`), on its custody's credential events
  (`credential-start`, `credential-end`), and on dispose (`disposed`). Refresh-token rotation
  and a network outage do not advance it: neither changes authority.
- **A navigation the gate cancels advances nothing (C12).** Electron emits
  `did-start-navigation` before `will-navigate`, where `installNavigationGate` refuses a target
  outside the connection's kind and sends an https one to the OS browser. The first cut advanced
  at the start, and that advance made every owner the still-committed document held stale: a
  bare https link click stopped a live app-audio share (the ADR-0043 cancelled-navigation loss,
  reintroduced one layer up), aborted an SSO or MFA ceremony and its loopbacks, and blanked the
  tray. The fix is at the trigger, not in each consumer: the consumers cannot tell the advances
  apart (one reason, `document`), and `isOwnerCurrent` would make their owners stale anyway.
  The generation hook's `will-navigate` listener relies on the gate running first, which holds
  because `web-contents-created` installs the gate before the view exists; a listener that ran
  first would see nothing prevented and advance, which is the stale-owner direction. Residual: a
  frame-initiated navigation that Chromium does not route through `will-navigate` (no network
  request) advances only at its commit. The gate cannot veto such a navigation either, and until
  it commits the outgoing document is still the committed main frame.
- **Owner binding** (`desktop/src/main/connectionCapability.ts`): `bindOwner`,
  `isOwnerCurrent`, `requireOwner`, `onGenerationAdvanced`. The binding is held in main and
  checked against the sender's registry entry, so there is no bearer token to leak. #87's
  capture lease consumes it.
- **Pushes.** `sendToConnection(ref, channel, …)` delivers only while `ref.generation` equals
  the record's generation at send time. `broadcastToPrimaries` carries updater and SPA-version
  pushes, which grant nothing.

### D3 — Every IPC registration goes through `registerIpc` with an admission class

`desktop/src/main/ipc/registry.ts` exports `registerIpc(channel, class, handler, opts)`.
Admission is synchronous and runs before the handler:

| Class | Admits | Refusal |
|---|---|---|
| `connection-bound` | any bound primary main frame; the handler receives that connection's record and custody | `untrusted-sender` |
| `app-global-read` | any bound primary main frame | `untrusted-sender` |
| `pip-scoped` (superseded by [ADR-0053](0053-call-popout-child-window.md): the class is removed, with the `pip` binding role) | a bound primary or PiP main frame | `untrusted-sender` |
| `app-global-mutate` | the foreground connection's primary only | `untrusted-sender`, `not-foreground` |
| `saas-only` | the `saas` primary only | `not-saas` |
| `exempt-low-stakes` | the foreground primary; a refusal is a silent `undefined` | — |

- **One sanctioned exception.** `connection:whoAmI` is a raw `ipcMain.on` in
  `ipc/connection.ts`, because `sendSync` is answered through `event.returnValue` in the same
  tick. Its admission is `requireConnectionSender`, the check `registerIpc` runs, and
  `returnValue` is always set (`null` on a throw).
- **Static enforcement.** An ESLint `no-restricted-syntax` rule bans
  `ipcMain.handle|on|once|handleOnce` outside the registry. Every channel has a row in
  `ipc/channelClassification.ts` (`CHANNEL_CLASSES`), and a test compares that table with the
  registry.
- **Contract.** `IPC_CONTRACT_VERSION` is 34. `SPA_MIN_CONTRACT` stays 19.
- **New channels.** `connection:whoAmI` (one `sendSync` at preload evaluation),
  `connection:generation` (push to the owning primary), `connection:create`,
  `connection:activate` (both `app-global-mutate`) and `connection:preferenceScope`
  (`connection-bound`).
- **`apiBase` is a cross-check, not a selector.** A handler takes the origin from the sender's
  binding. `crossCheckApiBase` refuses a supplied value that canonicalises to another origin
  with `wrong-owner`, before any dial or custody call.
- **A view cannot be re-homed.** `selfHosted:probeServer` for another origin opens or
  activates that connection and answers `opened-in-connection`.
- **`connection:create` is stricter than the spec.** The spec says single-flight per origin.
  The code allows one create at a time for the whole app, because each probe runs an
  uncancellable DNS lookup on libuv's four-slot threadpool.

### D4 — Custody is one closure instance per service

`createProfileCustody(serviceId, apiOrigin)` in `desktop/src/main/tokenManager.ts` returns an
instance holding what used to be module state. `custodyFor` caches one instance per service
and throws `service-id-collision` when a cached id is bound to a different origin.

- **Every file path an instance touches derives from its own origin.** The cross-profile
  fallback chain (`inMemoryApiBase || readActiveApiBase() || DEFAULT`) is removed. The
  transitional routing shims that bridged the intermediate commits (`liveCustody`,
  `restoreTargetCustody`, `custodyForApiBase`) no longer exist in `desktop/src`.
- **Network ownership.** The cookie-bearing SSO requests in `ipc/sso.ts` go through
  `sessionFetchFor(sender.service)`, which is that service's `session.fetch`. Refresh and
  logout in `tokenManager.ts` stay on `net.fetch` with `credentials: 'omit'` (§ Accepted
  notes, N1).
- **SSO state** (`pendingCompletion`, `pendingMFA`) is keyed by `ConnectionId`. A loopback
  handle records its owner binding.
- **KLIPY header injection** is registered per session, for
  `<service.origin>/api/v1/klipy/media*` only.
- **The tray** belongs to `trayOwner()` if #87 has set one, else to the foreground primary.
  Main keeps each connection's last tray snapshot and renders the owner's, so a foreground
  switch shows the new connection's state at once, and a `tray:action` reaches only the
  connection the tray shows. A view's reset hooks (reload, crash, hang, close) forget its own
  snapshot and blank the tray only while the tray shows that connection.
- **The OS badge** is the sum of the per-connection counts, clamped to 9999.

### D5 — The renderer's server base is fixed at boot

`desktop/src/renderer/services/system/bootConnection.ts` reads
`electron.connection.whoAmI()`, which the preload cached from its one `sendSync`.

- **Absent bridge method** → the legacy single-connection path.
- **A valid identity** → connection mode. `setRuntimeServerBase` and `resetRuntimeServerBase`
  throw: the base is boot-immutable.
- **`null`, or anything `parseConnectionIdentity` refuses** → unavailable mode. The document
  mounts `ConnectionUnavailable` and its API base is `https://connection-unavailable.invalid`.
  It never falls back to the build-time `API_BASE`.

No store was refactored and no store was added.

### D6 — Persistence and migration are additive

`connections.json` (`desktop/src/main/connectionsFile.ts`) records which connections to
restore. It holds no secrets. A self-hosted entry is admitted only if the approvals ledger
already validates its origin: the ledger remains the only thing that mints trust.
`runConnectionMigration` (`desktop/src/main/connectionMigration.ts`) derives the first file
from the legacy pointer. Nothing is renamed, copied or deleted, so an older shell restores
from `active-profile.json` at unchanged paths. `pinUserDataPath` remains `main.ts`'s first
import.

The `saas` view always opens. Persisted entries add self-hosted views. The cap in D7
therefore counts `saas`: at most three self-hosted connections are live beside it.

### D7 — `MAX_LIVE_CONNECTIONS = 4` and `backgroundThrottling: true`

Both values and their measured basis are in § Footprint.

### D8 — Preference ownership handles for Self-Hosted#113

`desktop/src/main/preferenceOwnership.ts` derives a `PreferenceScope`
(`serviceId` + `accountKey`) from the sender's binding. `connection:preferenceScope` takes no
renderer arguments and answers `null` until the connection has an authenticated account. No
consumer exists yet.

## Options considered

**A1 — `BaseWindow` + one `WebContentsView` per connection. Chosen.** It uses Chromium's own
session and process isolation, keeps the custody semantics in main unchanged in kind, and
needs no store refactor.

**A2 — headless connection workers plus a full shell UI. Rejected.** Scope explosion into
#88, #89 and #90.

**A3 — per-connection `utilityProcess` custody. Rejected.** It rewrites the v18/v19/v21
compare-and-set semantics across a process boundary for marginal gain. This is the custody
half of dossier option B.

**Dossier B — a main broker. Rejected** by maintainer decision. It may be reopened only by the
footprint spike exceeding a threshold in § Footprint. The spike did not.

**Within-A fallback — one `BrowserWindow` per connection.** Not chosen. It is the first
fallback if a threshold is ever exceeded, ahead of any discussion of B.

Sub-decisions the design panel settled, with their evidence, are in spec §0 (R1–R8). The two
that shape the mechanism: `saas` stays on `defaultSession` because moving it would regenerate
the machine id, strand the remote SPA's local storage for every existing user, and break
downgrade; self-hosted services use `fromPath`, not `fromPartition`, so that one directory
holds a service's Chromium state and its custody files.

## Footprint

Source: `desktop/spikes/connection-footprint/results/macos-arm64.md` (Task 0). Host: Apple M5
Pro, 18 logical cores, 48 GB, macOS 27.2, Electron 45.0.0, darwin arm64, 2026-11-09. The
numbers are from the production bundle served over `app://`, which the maintainer ruled
decision-grade. The dev-renderer numbers (157–168 MB per connection) are not.

### macOS arm64 — per-connection delta (copied verbatim)

A cell with two values reads `throttle=true / throttle=false`. Memory figures are medians over
3 `login-idle` reps.

| added connection | Δ private footprint MB (login-idle) | that view's renderer footprint MB | Δ working set MB (login-idle; resident, includes shared pages) | Δ cold start ms, median of 2 (min-of-reps) | idle CPU of the added view, % one core |
|---|---|---|---|---|---|
| 1st (0→1 views; includes first-view process spin-up) | **45.9 / 46.3** | 36.6 / 36.5 | 182.4 / 178.8 | first view: 298 / 197 (242 / 175) | 0.02 / 0.01 (view 0, hidden by the screen lock) |
| 2nd (1→2) | **39.9 / 40.4** | 36.5 / 36.6 | 153.7 / 151.8 | −59 / +7 (−35 / +9) | 0.01 / 0.01 |
| 3rd (2→3) | **40.3 / 40.6** | 36.5 / 36.7 | 155.8 / 149.0 | +11 / +41 (+42 / +50) | 0.01 / 0.02 |

Total private footprint across all processes at login-idle is 56.0 MB with 0 views, 101.9
with 1, 141.9 with 2 and 182.2 with 3 (`throttle=true`).

### Revisit thresholds and their evaluation (copied verbatim)

Exceeding any threshold reopens the within-A fallback before any discussion of B (spec §9).

| threshold | production measurement | verdict |
|---|---|---|
| > 150 MB incremental private working set per idle **logged-in** connection | Logged-in: NOT MEASURED. Login-idle Δ `phys_footprint`: 45.9 / 46.3 MB (1st), 39.9 / 40.4 MB (2nd), 40.3 / 40.6 MB (3rd). The renderer alone is 36.5–37.3 MB. | **Not exceeded** on the login-idle proxy. A logged-in connection has about 104–110 MB of headroom before the threshold. The logged-in row must be measured on the post-T5/T7 build before the ADR records the number as final. |
| > 400 ms added cold start per added connection | −59 to +50 ms (medians and min-of-reps); first view 175–354 ms | **Not exceeded** |
| > 1 % idle CPU per hidden view, throttling on | 0.01–0.02 % of one core | **Not exceeded** |

### What was not measured

| platform / row | result |
|---|---|
| macOS arm64, `logged-in-idle` (the state the memory threshold is written for) | NOT MEASURED — no local control plane without secrets (2026-11-09) |
| macOS arm64, a fourth view | NOT MEASURED — the spike ran 0, 1, 2 and 3 views |
| macOS arm64, `-webkit-app-region: drag` inside a child view | NOT VERIFIED — needs a real OS drag with someone at the machine |
| Windows x64, every row (footprint, cold start, idle CPU, heartbeat, `titleBarOverlay` hit-testing, content protection, drag, close survival) | NOT MEASURED — executor has macOS arm64 only; no Windows/Linux host available 2026-11-09 |
| Linux x64, every row (footprint, cold start, idle CPU, heartbeat, `titleBarOverlay` hit-testing on X11, Wayland framed chrome, drag, close survival) | NOT MEASURED — executor has macOS arm64 only; no Windows/Linux host available 2026-11-09 |

The spike's own row for the unmeasured state reads:

| run set | window | reps | host compressor (end of run) |
|---|---|---|---|
| `logged-in-idle` | **NOT MEASURED — no local control plane without secrets (2026-11-09)** | — | — |

The macOS numbers do not transfer to Windows or Linux. `windows-x64.md` and `linux-x64.md` in
the same directory list the claims that stay open and how to close them.

**Two caveats on the macOS numbers.** The screen was locked for the whole production matrix,
so every view, including the foreground one, was hidden and not painting. A visible foreground
view will cost more GPU and compositor memory. And the deltas are login-idle: a logged-in
connection holds a websocket, decrypted state and populated stores, and will cost more than
the 40–46 MB measured here.

### The two chosen values

**`MAX_LIVE_CONNECTIONS = 4`** (`desktop/src/main/connectionRegistry.ts`). Basis: the delta
for the third connection is 40.3 / 40.6 MB against a 150 MB threshold, and the delta is flat
from the second connection to the third. The floor of 3 that CVNet + A + B requires holds.
**Caveat:** the value rests on the login-idle proxy, and on a three-view measurement. The
logged-in-idle row is NOT MEASURED. Re-check the value against that row when a local control
plane makes it measurable; a logged-in connection has about 104–110 MB of headroom before the
threshold.

**`backgroundThrottling: true`** for every view (`viewPreferences` in
`desktop/src/main/shellWindow.ts`). Basis: in a 10-minute run with three hidden views,
Chromium's intensive wake-up throttling stretched the 30 s page heartbeat to 60 s (maximum
gap 60.0 s; 65.0 s in the dev run). No gap reached the 120 s control-plane presence window. In
the dev runs the protocol pong and inbound frames were answered within 2 ms against the 60 s
`pongWait`. Against the server deadlines, no heartbeat was missed. The measured cost of
`false` at login-idle is not distinguishable from noise (40.4 vs 39.9 MB; 0.01–0.02 % of one
core either way).
**Caveat:** if "missed" is read as "the 30 s client cadence was not held", the rule flips to
`false`. Deadline timers in hidden views, such as the access-token refresh with its 60 s lead,
are aligned to one-minute wake-ups; that also needs the logged-in-idle row, which is NOT
MEASURED.

### macOS platform rows

- **`hiddenInset` traffic lights:** verified. They draw above the child view, on
  `defaultSession` and on a `fromPath` session.
- **Child `webContents` on `BaseWindow.close()`:** not destroyed. Both children and their
  renderer pids outlived `closed`; an explicit `webContents.close()` destroys them. D1's
  explicit teardown exists because of this row.
- **Drag region inside a child view:** NOT VERIFIED (table above).

## Accepted notes

**N1 — Shared `net.fetch` TLS/HSTS cache for credential-less main calls.** Token refresh and
logout stay on `net.fetch` with `credentials: 'omit'`. They share the default network stack,
and therefore its TLS session and HSTS caches, across services. No cookie jar is involved.
Accepted: keeping main's `net.fetch` on the default session's trust posture is what Linux
update-signature verification relies on, and no TLS code changes on this branch.

**N2 — Foreground `app-global-mutate` exposure.** A compromised **foreground** document can
still reach developer mode, hardware acceleration, relaunch, `update:*`, content protection,
`permission:request` / `openSettings` and `connection:create` / `activate`. That is the set
the single renderer could reach before #86. A **background** document cannot. Accepted; #88's
shell re-targets this class, and #87 may widen it for a capture-lease holder.

## Accepted security findings and their fixes

Three findings were raised in review of this branch, accepted, and fixed on it (S-1 to S-3); the
Phase-4 red-team findings fixed on it follow them.

**S-1 — A background connection could start system-audio capture, and a start from B silently
replaced A's live share (MEDIUM).** `audiocap:start` was `connection-bound`.
Fix, in `desktop/src/main/ipc/audiocap.ts`:

- `audiocap:start` is `app-global-mutate`: only the foreground connection's primary may start.
- A start while **another** connection owns a live share is refused with `protocol-fault`.
  Nothing is superseded. The owner restarting its own share is still allowed.
- `audiocap:stop` is `connection-bound` and owner-only through `requireOwner`: a stop from any
  other connection, from a PiP, or from a document whose generation has advanced is refused.
- The renderer-loss watch is per connection (`wireAudiocapRendererLoss(contents, connectionId)`
  in `desktop/src/main/audiocapHost.ts`). A reload, failed load or crash of one connection's
  view ends a capture only that connection owns, and moves only that connection's loss count,
  which is the count a pending `audiocap:start` reads. Before this, every view's loss killed the
  process's one capture whoever owned it, with no interrupt to the owner.

#87's capture lease later replaces the refusal with a consent handoff.

**S-2 — A PiP stayed admitted after the remote SPA was turned off or moved (MEDIUM, revocation
bypass).** A PiP was checked against its own pinned remote-SPA origin whenever any current
origin existed.
Fix, in `spaOriginForSender` (`desktop/src/main/ipc/connectionSender.ts`): a PiP is admitted
for the remote SPA only while the origin pinned when it was loaded **equals the current**
remote-SPA origin. A current origin of `null` admits no remote SPA for anyone. An unpinned or
mismatched PiP fails closed.
**Superseded by [ADR-0053](0053-call-popout-child-window.md) (2026-12-23).** A pop-out loads no
origin and has no binding, so there is no pin and no admission to revoke. The origin pin is removed.

**S-3 — The S-2 fix stranded open PiPs.** A frameless PiP whose pin went stale could no longer
call its own `pip:close`.
Fix, in `desktop/src/main/main.ts`: `closePipsPinnedToStaleOrigin` is subscribed with
`onSpaStateChange`, and `setRemoteSpaState` is the only writer of the remote-SPA origin. Every
write destroys each PiP whose pin no longer equals the current origin.
**Superseded by [ADR-0053](0053-call-popout-child-window.md) (2026-12-23).**
`closePipsPinnedToStaleOrigin` and `pip:close` are removed. The opener closes its pop-outs, and main
destroys them when the opener's document is replaced, crashes or is disposed.

**RT1 — A sign-in from connection B cancelled connection A's in-flight Google or Apple sign-in
(MEDIUM, Phase-4 red-team).** `googleFlow.ts` and `appleFlow.ts` each hold one process-wide
`activeFlow` and start every run by cancelling it. Only the explicit `sso:googleCancel` /
`sso:appleCancel` were owner-checked, so a START was an unguarded cancel: A's loopback closed,
A resolved `sso_cancelled`, and the only live consent tab was B's. B could repeat it on every
retry. Fix, in `signIn` (`desktop/src/main/ipc/sso.ts`), the S-1 shape:

- A sign-in is refused, before any custody effect, while ANOTHER connection owns that
  provider's flow (`flowOwner`). It rejects with `<channel> rejected: another connection's
  sign-in is in flight`, the same rejected-invoke shape as the unapproved-origin refusal.
  Nothing is superseded; a connection may still restart its own flow.
- On `disposed`, the owner's provider flow is cancelled and its `flowOwner` slot cleared.
  Without that the refusal would lock the provider for every other connection until restart,
  because the reset in `signIn`'s `finally` requires the generation entry dispose deletes.

**RT2 — A hidden connection could start a sign-in (MEDIUM, Phase-4 red-team).**
`sso:googleSignIn` and `sso:appleSignIn` were `connection-bound`, so a background view could
open a "Concord Voice" consent tab naming any `client_id` its server chose, and main would
redeem the code with the embedded Google client secret and post the id_token to that server.
Fix: both are `app-global-mutate`. `sso:googleCancel` / `sso:appleCancel` stay
`connection-bound` and owner-only, so a hidden owner can still cancel its own flow.

`desktop/tests/unit/main/ipc/ssoCrossConnection.test.ts` pins both and runs the REAL provider
flow modules; `sso.test.ts` mocks them, which is why neither finding showed there.
**Release on any advance (review finding on the RT1 fix, MEDIUM).** The first RT1 fix released
the provider only on `disposed`, so after the owner reloaded or lost its renderer, every other
connection's sign-in on that provider was refused until the stale flow's 5-minute timeout. Any
generation advance of the owner now cancels its flow and releases the provider (R4 in the same
test file); the flow's finish was already fenced. Decision (Mark, 2026-11-11): accept this;
reject letting the foreground supersede a background owner's flow, because that reopens RT1
(a view that becomes foreground could take over a sign-in in progress). The
unverified relay lead in the red-team report (a self-hosted server replaying CVNet's
`state`/id_token at CVNet's `/session`) is server-side and predates #86.

**RT3 — A self-hosted view could reload the saas view and then drop it to the bundled app
(MEDIUM, Phase-4 red-team).** The global `web-contents-created` hook wired `did-fail-load` to
`handleDidFailLoad` on every contents with no connection check, the filter looked only at the
URL, and recovery always targets the saas view. A self-hosted page inserting
`<iframe src="https://spa.concordvoice.chat/assets/x.js">` is refused by Chromium and reported on
its OWN contents as a subframe `did-fail-load`; the first event reloaded CVNet's view (dropping a
call or a share), the second loaded `app://concord/index.html` there and nulled the remote-SPA
origin, destroying CVNet's PiPs and exhausting self-heal for the session. No IPC admission was
involved, so a background view could do it. Fix:

- `main.ts` calls `handleDidFailLoad` only when `isLiveSaasPrimary(contents)` (`boundRecordFor`
  names the live saas record's own primary).
- Defence in depth: `attemptSelfHeal` takes the `requester` and returns `noop` unless it is the
  saas view it would recover, before the in-flight join; `spa:requestSelfHeal` passes
  `event.sender`.
- The `did-fail-load` filter is main-frame only. The subframe branch was reachable only by a
  document framing the SPA origin; no legitimate frame does, and the SPA's chunk failures use
  `spa:requestSelfHeal`.

**Residual (RT3):** a failed load in a saas PiP no longer triggers self-heal of the main saas
view; the PiP's own document is not recovered by it either way.
**The PiP parts of RT3 are superseded by [ADR-0053](0053-call-popout-child-window.md)
(2026-12-23).** A pop-out keeps its initial empty document and loads nothing that can fail, so the
residual no longer applies. The three fixes above stand.

**RT4 — One PiP id namespace for all connections: a squat and an existence oracle (LOW/MED,
Phase-4 red-team).** `pipWindows` in `main.ts` was one process-wide `Map` keyed by the id the
renderer supplies. A self-hosted view that opened a PiP named `controls-main` (the fixed id of
CVNet's voice-controls pop-out) made CVNet's pop-out fail with "PiP could not be opened" while it
stayed open, and a `pip:open` of that id was refused while CVNet held it and opened otherwise, so
the view could tell when CVNet's controls were popped out. Fix, in `main.ts`:

- Every entry is keyed `<owner connectionId>:<id>` by `pipKey`, and every lookup builds the key
  from the sender's own connectionId: `pip:open`, `forgetWindow`, and `resolvePipSender` (which
  `resolveOwnedPip` now passes `sender.ref.connectionId`, so `pip:close`, `pip:setAlwaysOnTop`
  and `pip:session` too). Another connection's PiP of the same id is exactly an absent one, and
  the connection check is enforced by the key; `resolveOwnedPip` keeps its owner re-check as
  defence in depth.
- The key is unambiguous because neither half can contain `:`: connection ids are base64url,
  and a PiP id must pass `isPipId` (`pipOpenPolicy.ts`, the open schema's alphabet), which every
  lookup now applies. Before, the `pip:*` lookups accepted any non-empty string.
- Iterations over every PiP (quit, content protection, `closePipsPinnedToStaleOrigin`) stay
  process-wide on purpose.

**The mechanism of RT4 is superseded by [ADR-0053](0053-call-popout-child-window.md)
(2026-12-23); its rule stands.** `pipWindows`, `pip:open`, `pip:close` and `pip:session` are removed.
Pop-outs are recorded under `<connectionId>:<id>` in `callPopoutWindows.ts`, and
`pip:setAlwaysOnTop` and `pip:return` build the key from the sender's own connection. `pip:return` is
`app-global-mutate`, so a background connection is refused. `isPipId` still bounds the id.

**RT5 — One PiP open budget for all connections (LOW, Phase-4 red-team).** The 12-window cap
and the 8-per-3 s token bucket were shared, so one connection's opens could leave another with
no PiP. Foreground-only `pip:open` already narrowed this to a connection opening while it was
foreground. Fix, in `pipOpenPolicy.ts` and `main.ts`:

- The token bucket is per connection (8 new windows in 3 s each).
- A connection may hold at most `MAX_PIP_WINDOWS_PER_CONNECTION` = 6 live PiPs, under the
  unchanged process-wide `MAX_PIP_WINDOWS` = 12. Six is half the ceiling, so with one other
  connection a connection always has room, and the ceiling cannot become an oracle about that
  other connection. Six still covers the voice controls, the frames grid and four screen-share
  pop-outs. Before, one connection could hold all 12.
- The window count is derived from `pipWindows`, which teardown empties through each PiP's
  `closed`; a `disposed` generation drops the connection's rate history
  (`releasePipOpenBudget`). Connection ids are never minted twice, so the release refills no one.

`desktop/tests/unit/main/pipOpenPolicy.test.ts` and
`desktop/tests/unit/main/callPopoutWindows.test.ts` cover the per-connection ids, caps and open rate.
**Residual (RT5):** with three or more connections, two of them can fill the ceiling, and a
refused open then tells the third that the others hold 12 PiPs. Each connection's PiPs are
visible always-on-top windows, so this is not hidden activity. The churn bound is now per
connection: the process-wide creation rate is 8 per 3 s times the number of connections that
can be foreground in that window.
**The mechanism of RT5 is superseded by [ADR-0053](0053-call-popout-child-window.md)
(2026-12-23); its limits stand.** `pipOpenPolicy.ts` keeps the caps (12 per process, 6 per
connection) and the rate (8 opens in 3 s per connection), and a `disposed` generation still drops
the rate history. The window-open handler applies them instead of `pip:open`. The voice-controls and
frames-grid pop-outs are gone.

**RT6 — A background connection could restore and focus the window (LOW, Phase-4 red-team).**
`app:focusWindow` was `connection-bound`, so a hidden view could restore a minimized window
and focus it at a moment it chose, pulling the user's keystrokes into the foreground
connection's document. Fix: `app:focusWindow` is `app-global-mutate`. Its one renderer caller
is the notification click (`desktopNotificationService.handleClick`). The foreground
connection's click still focuses the window. A background connection's click now records its
pending navigation and does not focus the window. Before the fix that click focused the window
onto the foreground connection, not onto the clicked one, so it never took the user to the
target either. **Residual (RT6):** a click on a background connection's notification does not
bring the app forward. Doing that would need main to own the notification and to switch to that
connection on the click (main-owned activation). That is a design change, not built here.

**RT7 — A background connection could stop another connection's taskbar flash (LOW, Phase-4
red-team).** `app:flashFrame` wrote the window directly, so B's `flashFrame(false)` cancelled the
flash CVNet started for a mention. Fix, in `main.ts`:

- Main keeps one flash request per connection (`flashRequests`). `true` adds the sender's
  connection and `false` removes only the sender's own request. The window flashes while any
  request is outstanding, and main calls `flashFrame` only when that changes.
- The window's `focus` answers every request (Electron's documented pairing). A `disposed`
  generation removes the connection's request.
- A `true` while the window is focused, or with no window, is dropped. The renderer drops its
  own the same way, but a hidden view cannot see the window's focus. Its request would stay
  outstanding and the next real flash would not start.

`desktop/tests/unit/main/main.test.ts` § "RT6/RT7" ports the red-team PoCs WIN-1 and WIN-2; WIN-3
(the badge sum) was already defended and is the badge suite beside it.
**Residual (RT7):** a background connection can still start a flash while the window is not
focused. It cannot stop one it did not start.

### The development-build `saas` origin pin

The `saas` service's API origin is resolved once, in main, by `pinFirstPartyApiOrigin()`
(`desktop/src/main/firstPartyOrigin.ts`), then fixed for the life of the process.

- **Packaged builds** return the production origin and read no environment variable.
- **Unpackaged builds** take the origin of `getApiBaseUrl()`, for example
  `http://localhost:8080`. A malformed override pins production, which no local server
  answers.
- The function takes no argument, so neither a renderer nor an IPC payload can name the
  origin.

`profileIdForApiBase` maps both the production origin and the pinned origin to `saas`. In an
unpackaged build the `saas` profile directory stays origin-keyed: only the production origin
uses the profile root.

### Accepted classification changes

Each row is a security decision taken in review. The table of record is
`desktop/src/main/ipc/channelClassification.ts`.

| Channel | Class on this branch | Why |
|---|---|---|
| `audiocap:start` | `app-global-mutate` | S-1 |
| `sso:appleSignIn`, `sso:googleSignIn` | `app-global-mutate`; the handler also refuses while another connection owns that provider's flow | RT2, RT1 |
| `spa:requestSelfHeal` (and the `did-fail-load` self-heal trigger, no channel) | `connection-bound`; `attemptSelfHeal` acts only when the requester is the saas view, and `did-fail-load` reaches it only from the saas primary's main frame | RT3 |
| `app:focusWindow` | `app-global-mutate` | RT6 |
| `app:flashFrame` | `connection-bound`; one flash request per connection, so a connection withdraws only its own | RT7 |
| `image:saveAs` | `app-global-mutate` | the native Save dialog is modal over the shared window and the path the user picks receives the sender's bytes, so a hidden view must not raise it over the foreground one |
| `open-external` | `app-global-mutate` | the OS browser opens over every connection, so a hidden view must not launch phishing pages behind the visible one (C6); a PiP stays refused, as under `connection-bound` |
| `window.open` and `will-navigate` externalization (navigation gate, no channel) | the foreground connection's bound primary only, the sender `open-external` admits; anything else is denied and nothing opens | both need no click, so without it a hidden view reached the OS browser by script after C6 closed the IPC (C6b) |
| `media:getDesktopSources` | `app-global-mutate` | a hidden view must not enumerate capture sources |
| `clipboard:writeText` | `app-global-mutate` | a hidden view must not replace the clipboard |
| `tray:setStatus` | `connection-bound`; the handler keeps each connection's snapshot as its own and renders only the tray owner's, else the foreground primary's | a background snapshot is kept, not refused, because the renderer sends only on change; #87 only calls `setTrayOwner` |
| `window:setClientBehavior` | `connection-bound`; the handler keeps one value per service and the close/minimize intercepts read the foreground service's, else the default | each view has its own stored setting, and one shared value made [X] follow whichever connection wrote last (C7); a hidden view's value applies only while it is in front |
| `attestation:get-token`, `attestation:clear-token` | `connection-bound`, narrowed in the handler to `saas` | the token cache is minted for the `saas` control plane; a non-`saas` connection neither reads nor clears it |
| `permission:changed` (push) | sent to the requesting connection only | a status change is not broadcast to other connections |
| `window:getVersionString` | `app-global-read` | primaries only |
| `app:getVersion` | `pip-scoped`; superseded by [ADR-0053](0053-call-popout-child-window.md): `app-global-read` | PiP documents are admitted as well as primaries; under ADR-0053 a pop-out has no app and no binding, so primaries only |
| `spa:reloadLatest`, `spa:checkForUpdate`, `deeplink:*`, `invite:renderer-ready` | `saas-only` | first-party surfaces; none of them opens a window over the shell |
| `billing:open` | `saas-only`, narrowed in the handler to the foreground connection; a refusal keeps the existing `untrusted sender` rejection | a first-party surface, and the billing sheet is a modal child over the shared shell window, so a hidden saas view behind a self-hosted one must not raise trusted-looking payment UI over the connection on screen (C10); a PiP stays refused (primary only) |
| `connection:create`, `connection:activate` | `app-global-mutate` | only the foreground may open or switch a connection |

## Known gaps on this branch

These are stated so that nobody reads the ADR as claiming more than the code does.

1. **A self-hosted view restored at startup boots its first document with
   `whoAmI() === null`.** The e2e fixture measured this on every cold start. The SPA starts in
   unavailable mode, and a reload gets a valid identity. The fixture reloads once and records
   a `product-defect` annotation. The cause is not established and the defect is not fixed.
2. **Four of the eleven e2e tests are `test.fixme`**, each with its measured reason in the
   spec file: `app://concord` in a fresh `fromPath` session (the unpackaged launch registers
   no `app://`), the superseded audiocap request, the legacy SPA path (`contextBridge` freezes
   `window.electron`, so the bridge key cannot be removed), and the duplicate-id fixture (the
   stub planes do not implement the post-login bootstrap). The legacy path and the composite
   keys are covered by unit tests only.
3. **Logged-in-idle footprint, Windows, Linux and the drag region** are NOT MEASURED or NOT
   VERIFIED (§ Footprint).
4. **`tests/**` is neither type-checked nor linted** in this repo. That predates #86.

## Consequences

**Accepted costs.** One renderer process per live connection, at about 40–46 MB of private
memory each at login-idle on macOS arm64. A hard cap of four live connections, three of them
self-hosted. Hidden views run under Chromium's background throttling. Device-level UI settings
are not shared between services: a new self-hosted connection starts from defaults until
Self-Hosted#113. Every new IPC channel now needs a classification row, and the audit test
fails without one.

**What becomes easier.** Forgetting a service is one directory. A compromised document is
contained to its own connection's custody, session and generation. #87, #88 and #89 build on
`ConnectionRef`, the owner binding and `sendToConnection` without touching custody.

**What becomes harder.** Any main-process code that wants "the window's `webContents`" must
now say which connection it means. Window chrome depends on how each OS composes a child view
with a frameless window, and two of three platforms are unmeasured.

**Downgrade.** An older shell ignores `connections.json` and restores from
`active-profile.json` at unchanged paths. Only self-hosted local UI storage in the new
`session/` directories is lost.

**To revisit.** The thresholds and both chosen values when the logged-in-idle row is measured.
The Windows and Linux rows before a release ships #86 on those platforms. N2 with #88.

## Verification

Unit and integration tests (Vitest), by file under `desktop/tests/`:

- **Identity and composite keys:** `unit/shared/connectionIdentity.test.ts`
- **Registry, generations, collision, live cap:** `unit/main/connectionRegistry.test.ts`
- **Owner binding:** `unit/main/connectionCapability.test.ts`
- **Sender admission matrix and the PiP origin pin (S-2):**
  `unit/main/ipc/connectionSender.test.ts` (the pin cases are superseded by
  [ADR-0053](0053-call-popout-child-window.md))
- **Admission classes and the classification audit:** `unit/main/ipc/registry.test.ts`,
  `unit/main/ipc/channelClassification.test.ts`, `unit/main/eslint-no-raw-ipcmain.test.ts`
- **Wrong-owner table:** `unit/main/ipc/wrongOwner.test.ts`, `unit/main/ipc/sso.test.ts`
- **Connection channels and the preload bridge:** `unit/main/ipc/connection.test.ts`,
  `unit/main/preloadConnectionBridge.test.ts`, `unit/main/ipcContract.test.ts`
- **Sessions, R1, permission and navigation gates:** `unit/main/connectionSession.test.ts`
- **Window composition, teardown, restore:** `unit/main/shellWindow.test.ts`,
  `unit/main/quitLifecycle.deadlock.test.ts`, `unit/main/main.test.ts`
- **Custody per instance and across instances:** `unit/services/tokenManager.test.ts`,
  `unit/services/tokenManager.crossInstance.test.ts`
- **Audiocap ownership (S-1):** `unit/main/audiocapIpc.test.ts`, and the per-connection
  renderer-loss watch in `unit/main/audiocapHost.test.ts`
- **Tray and attestation narrowing:** `unit/main/ipc/trayStatusIpc.test.ts`,
  `unit/main/ipc/attestation.test.ts`
- **Persistence and migration:** `unit/main/connectionsFile.test.ts`,
  `unit/main/connectionMigration.test.ts`, `unit/main/pinUserDataPath.test.ts`
- **Preference ownership:** `unit/main/preferenceOwnership.test.ts`
- **First-party origin pin:** `unit/main/apiBaseUrl.test.ts`
- **Renderer boot contract:** `unit/renderer/bootConnection.test.ts`,
  `unit/services/runtimeServerBase.test.ts`
- **Hard constraints kept green:** `integration/preload-sandbox-contract.test.ts`,
  `unit/main/browserWindowConfig.test.ts`

End to end, in real Electron: `desktop/tests/e2e/connectionIsolation.spec.ts`, run with
`npm run test:e2e:electron` after `npm run build` (see `desktop/tests/README.md`). Two
in-process stub control planes return identical user ids. Seven tests run: cookie jars,
`localStorage` and `BroadcastChannel`, a wrong-owner `electron.*` call, logout in A leaving B
authenticated, a stale push after reload, the PiP session, and an outage on A that bumps no
generation. Four are `test.fixme` (§ Known gaps, item 2). The spec was written and run on
macOS arm64 only. Full CVNet + A + B against real control planes is #93's harness.
**The PiP session test is superseded by [ADR-0053](0053-call-popout-child-window.md)
(2026-12-23).** Its replacement checks that a call pop-out is on the opener's session and that a
background connection is refused, on the dev origin. The probe covers the shared process (P1). That
the call survives closing the pop-out is a hand check (item 18 in section 8 of the frontend
handoff).

Not automated: the visual check of the `BaseWindow` composition in every shipped theme, and
the per-platform chrome rows in § Footprint.
