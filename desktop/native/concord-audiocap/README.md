# concord-audiocap

Per-process screen-share audio capture. The decision, the alternatives, and every
constraint below live in
internal reference omitted;
this file is the operating manual.

## The boundary

```
rt/     real-time capture core   — JSF++ BINDS      (internal-reference)
napi/   Node-API binding layer   — JSF++ DOES NOT
test/   tests and the fuzz target
```

`rt/` runs on an OS audio callback thread, where an allocation is audible and an
exception is unbounded latency. `napi/` talks to V8, which allocates and throws by
nature. **Do not move code across that line to dodge a rule.** Move the rule's
justification instead, which means editing the ADR and
internal reference omitted — in
that order, before the code.

**Part** of the boundary is enforced mechanically, and the rest is a review
obligation — conflating the two is how a rule quietly stops being one.
`scripts/check-native-jsf-profile.sh` runs in pre-commit and in CI, and has its own
self-test because a guard that has stopped detecting anything reports a clean tree
and reads exactly like a pass. It has done so twice: a C++14 digit separator
(`48'000u`) once blanked the rest of the file, and `using namespace std;` once made
the whole AV 206 allowlist inert. Both were found in review of PR #3155, both now
have fixtures.

It mechanically checks **AV 206, 208, 189, 20, 22, 24, 25 and 209**. The rest of
the binding table in internal reference omitted
— AV 1, 115, 119, 142, 197, 201, 207, 215 — is **not** checked, and saying so is
the point: direct recursion (AV 119), `return p + 1;` (AV 215) and a 250-line
function (AV 1) all pass the guard today. Those are review obligations, not
guarantees.

## Where it loads, and who drives it

`index.js` **throws** unless `process.type === 'utility'` (ADR-0043 D5): a
memory-safety bug in `rt/` must not own the process holding SSO tokens and the
update path. The guard is gated on `process.versions.electron`, so unit tests
importing this module under plain Node still exercise the path logic — which also
means CI's `node -e "require(...)"` load step proves nothing about the guard. The
job that does is `electron-host-probe` in `build.yml`, a main-only Electron app
asserting the require **fails** (#3195).

The `utilityProcess` that hosts it, the control channel main uses to drive
`start`/`stop`, and the PCM path out to the renderer are all TypeScript and live
outside this package: `src/main/audiocapHost.ts`, `src/main/audiocapChild.ts`,
`src/preload/audiocapRelay.ts`, `src/renderer/services/voice/screenAudioBridge.ts`.
The [main-process host](../../src/main/audiocapHost.ts) manages the
[utility-process child](../../src/main/audiocapChild.ts). The
[preload relay](../../src/preload/audiocapRelay.ts) delivers the audio channel to
the [renderer bridge](../../src/renderer/services/voice/screenAudioBridge.ts).

## What exists today

`capability()` — the input to ADR-0043 D6's capability ladder.

```js
const { capability } = require('./native/concord-audiocap');
capability();
// { platform: 'darwin', osVersion: '14.4.1', perProcessAudio: true, reason: '' }
```

A false `perProcessAudio` means the ladder's bottom rung applies: **share video
only, and say so in the UI.** It never means fall back to a system mix — a window
target must never obtain one. That is #2161's invariant, and widening the capture
on a capability miss is that same defect wearing native clothes.

`start(options, onQuantumAvailable)` / `drain(into)` / `stop()` / `status()` — the
PCM transport seam (#3195, #3197).

**macOS has a real backend since #3197 PR 2.** `start()` on a macOS 14.4+ machine
no longer answers `NoBackend`; with no target supplied it answers `NoTarget`,
which is the refusal happening _before_ any Core Audio call. The state machine
lives in `rt/platform/macos/tap_backend.h` — header-only and free of any Apple
header, over a POD of function pointers in `hal_api.h` — so all of it runs on the
Linux ASAN/UBSAN/TSAN legs against a fake HAL. `tap_backend.mm` is fourteen
wrappers (four of them the process-tree entries #3394 PR 2 added — see below),
a version read and the singleton, and is the only file here that names Core Audio.

**`status()` carries two counters R9 forced.** Consent denial does not fail
`start()`: every Core Audio call returns `noErr` and the IOProc fires on schedule
carrying zeros, so `callbackTotal` cannot see it. `signalTotal` counts callbacks
that admitted at least one non-zero sample, and `silentSinceStart` latches once
callbacks have arrived, `signalTotal` is still zero and a 10 s budget has elapsed.

**`silentSinceStart` is ADVISORY and must not be read as a permission verdict.**
A granted tap on a paused or muted app produces byte-identical all-zero output —
measured — so nothing at this seam distinguishes the two. It never faults, never
stops a capture, and is cleared permanently by the first non-zero sample.

**`allowDescendants` is honoured on macOS too, since #3394 PR 2.**
`CATapDescription` has no process-tree flag of its own, so the backend expands
one owner PID into its object-holding descendants itself (`rt/process_tree.h`):
it snapshots the HAL's process-object list at `start()`, keeps every pid whose
parent chain reaches the owner before it reaches the host's own subtree, and
refuses rather than subset. It requires exactly one PID — any other count is
`BadOptions`.

**`status()` gained a LIVE reader in the same PR, and `silentSinceStart` is
deliberately not it.** The capture child now polls `status()` once a second for
the life of a running capture (the fault watch) and forwards only
`faulted`/`faultReason` off it, turning a latched pump fault into one posted
`fault{stage:'run'}`. `silentSinceStart` stays one-shot and advisory as above,
with no mid-share reader of its own — the live poll never inspects it.

```js
const { start, drain, stop } = require('./native/concord-audiocap');
start(
  { quantumMs: 10, sampleRate: 48000, channels: 2, frameCount: 480, ringSlots: 8 },
  onQuantumAvailable
);
// { ok: true }  in a CI/test build
// RELEASE build, and it is PLATFORM-DEPENDENT since #3197 PR 2 & Desktop #74:
//   macOS 14.4+ / Windows 10.0.20348+ -> { ok: false, reason: 'NoTarget' }
//                  (a real backend refused this target -- no targetPids supplied)
//   elsewhere   -> { ok: false, reason: 'NoBackend' } (no producer compiled in)
// -- see below
```

`options` is checked for **exact equality** with the constants compiled into
[`rt/quantum_header.h`](rt/quantum_header.h), which mirror
`src/shared/audiocapProtocol.ts`. It is not a negotiation: a mismatch means the two
ends of the transport disagree about the wire, which is a fault to report
(`BadOptions`) rather than a geometry to adopt.

`onQuantumAvailable` is a **bare availability edge with no payload**. It is a
threadsafe function with `max_queue_size = 1`, always called non-blocking, so
signals coalesce; audio flows through the ring, never through that queue. Drain in a
loop until `drain()` returns `{ ok: false }` or you reach your credit bound — a
missing signal is not a missing quantum.

`drain(into)` takes a 3872-byte `ArrayBuffer` and fills it in place. It allocates
nothing on the payload path, and it **fails closed when capture is not running**, so
a signal still pending when `stop()` lands cannot deliver audio for a share that has
ended.

`stop()` does **not** join a producer thread. Teardown is a POST-CONDITION —
"when `stop()` returns, no further sink call occurs from any thread and every OS
artefact is destroyed" — rather than a mechanism, so a thread-driven backend can
satisfy it by joining and a callback-driven one (a Core Audio `IOProc`, a WASAPI
callback) by stopping and destroying the OS artefact directly. `rt/sink_gate.h`
enforces the post-condition independently of whether a backend keeps its word:
`stop()` calls the backend's own stop, closes the gate, and waits bounded for
in-flight sink calls to quiesce **and for the pump's activity witness
(`QuantumPump::activityTotal()`, moved by both `noteCallback()` and `submit()`) to
hold still** — the gate alone answers "is anyone inside right now", never "does a
producer still exist". The release-or-abandon decision is then read from the
`poisoned` latch rather than from what that wait saw: the handle is released only
when the wait quiesced AND the process is not already poisoned, because `stop()` is
idempotent and a later run finding a quiet gate must not release a handle an earlier
one deliberately abandoned. On timeout it abandons the threadsafe-function
handle rather than releasing it and latches a process-lifetime `poisoned` flag
(`rt/teardown.h`); a poisoned process answers every later `start()` with
`Poisoned` and can only be killed. `rt/capture_backend.h` is the platform-neutral
contract both #3196 and #3197 implement against, `rt/quantum_pump.h` regroups
whatever-sized OS callback deliveries into fixed 480-frame quanta, and
`rt/frame_pack.h` is the pure channel/layout repacketizer — mono is duplicated to
stereo by a byte shuffle, never mixed or resampled. Neither file does
floating-point arithmetic on a sample, which keeps both inside the JSF++ profile
with no new deviation.

**macOS (14.4+) and Windows (10.0.20348+) both ship real platform backends; Linux does not.**
On Linux (and below either OS floor) a release build has no producer and `start()` returns
`NoBackend`, which the host resolves to video-only with a reason — never to a system mix (#2161).

On **macOS 14.4 and above** (`rt/platform/macos/`, shipped with #3197 PR 2) and **Windows
10.0.20348 and above** (`rt/platform/windows/`, shipped with Desktop #74 / formerly Alpha #3196),
`platformBackend()` returns the platform singleton and `start()` reaches target validation,
answering `NoTarget` when no target is supplied rather than `NoBackend`. Below any product floor (`rt/platform/macos/tap_floor.h` / `rt/platform/windows/loopback_floor.h` /
`rt/platform/linux/pw_floor.h`), `platformBackend()` returns `nullptr` and `NoBackend` is still the
answer.

On **Linux x64** with **PipeWire 1.0.0 and above** (`rt/platform/linux/`, Desktop #202),
`platformBackend()` returns the PipeWire singleton once `libpipewire-0.3.so.0` loads via `dlopen`
and the live daemon reports a version at or above `1.0.0`. Otherwise (missing `libpipewire`,
unreachable daemon, or below floor) it returns `nullptr` and `NoBackend` is the answer. Linux arm64
remains video-only until a native arm64 CI runner exists.

The Windows floor is settled at build
`20348` per `docs/adr/0043-per-process-screen-share-audio-capture.md` (`§ D4 — RESULT of spike S2`:
6/6 app-matrix isolation and 48 kHz float32 extensible capture confirmed on Windows 11
`10.0.26300`; Windows 10 22H2 `19045` unmeasured, so the fail-closed floor stays at `20348` and
the throwaway S2 spike was retired).

## Build

```bash
cd desktop
npm run build:native          # Electron ABI (what the app loads)
npm run build:native:node     # Node ABI
```

Both produce `native/concord-audiocap/build/Release/concord_audiocap.node`, which is
gitignored — it is per-platform build output, never committed.

**The synthetic source is opt-in at CONFIGURE time, and that is constraint C10.**

```bash
npm run build:native -- --synthetic   # adds concord_audiocap_synthetic.node
```

Do not call `node-gyp` directly. `desktop/scripts/build-native.mjs` passes
`-Daudiocap_synthetic=1` itself, and a raw call drops the Electron runtime headers.

A default build produces one target. The CI/test variant is a second `.node` with a
second name, and `index.js` can only ever resolve `concord_audiocap.node` — so the
synthetic binary is not merely excluded from `app.asar`, it is never compiled on the
release path and is unreachable through the shipped loader even in a dev tree. If a
change here ever requires editing `EXPECTED_NATIVE` in `scripts/verify-asar-payload.sh`
or the `native/` lookahead in `forge.config.ts`, the gyp gate is wrong — not the
allowlist.

**One build serves both runtimes, and that is measured rather than assumed.** This
is an N-API addon (`NAPI_VERSION=8`), and N-API is ABI-stable across runtimes: the
Electron-targeted artifact loaded cleanly under Node 26, whose `NODE_MODULE_VERSION`
differs from Electron 43's. A NAN or raw-V8 addon would have been rejected. So
`--runtime` selects headers and, on Windows, the `node.lib` to link against — it does
not make the artifact runtime-specific. Do not add a per-runtime rebuild step on the
assumption that one is required.

**No new runtime dependency, and one new _declaration_.** The seam uses the plain C
`node_api.h` rather than `node-addon-api`, which is ADR-0043 D1's own supply-chain
argument applied to our own build, and satisfies AV 208 at the seam by construction —
the C API has no exceptions to disable.

`node-gyp` did change: it moves from a **transitive** dependency of electron-forge to
a declared `devDependency`, at the version already resolved in the lockfile. Nothing
new enters the dependency tree, but calling that "no new dependencies" overstates it —
the declaration exists so a forge minor bump cannot take the toolchain away, and it is
a change a reviewer should see rather than one the wording glosses over.

## Test

```bash
cd desktop/native/concord-audiocap
clang++ -std=c++17 -Wall -Wextra -Werror -g -O1 -pthread \
    test/quantum_ring_test.cc -o /tmp/quantum_ring_test && /tmp/quantum_ring_test
clang++ -std=c++17 -Wall -Wextra -Werror -g -O1 -pthread \
    test/rt_contract_test.cc -o /tmp/rt_contract_test && /tmp/rt_contract_test
clang++ -std=c++17 -Wall -Wextra -Werror -g -O1 -pthread -I. \
    test/macos_tap_test.cc -o /tmp/macos_tap_test && /tmp/macos_tap_test
clang++ -std=c++17 -Wall -Wextra -Werror -g -O1 -pthread -I. \
    test/windows_loopback_test.cc -o /tmp/windows_loopback_test && /tmp/windows_loopback_test
```

The macOS adapter regression test is local-only. It substitutes Core Audio calls, so it checks
cleanup-handle forwarding without starting a real audio capture session. CI does not run this test
yet.

```bash
clang++ -std=c++17 -Wall -Wextra -Werror -fobjc-arc -pthread -I. \
    test/macos_partial_handle_test.mm -framework Foundation -framework CoreAudio \
    -o /tmp/macos_partial_handle_test && /tmp/macos_partial_handle_test
```

The same file checks that the tap stamps callbacks in the `mach_continuous_time` domain, the one
`uv_hrtime` reads on Electron 45. On a Mac that has not slept since boot the two clocks agree and
that check reports VACUOUS. Add `-DCONCORD_TEST_SLEPT_SECONDS=5` to the command above to run it
against a simulated 5 s of sleep, where it fails if either branch of `nowStampNs` is in the wrong
domain.

`rt_contract_test.cc` is the backend-contract, gate and teardown suite; it uses a bare
`CHECK` macro and no framework, and **only its exit status is a signal**. Its printed
check count varies between runs by design — the concurrent cases `CHECK` inside spin
loops, so the total tracks machine load, not coverage.

**A local macOS compile is not sufficient verification.** macOS uses libc++ and the
CI runners use libstdc++, and the two differ in what they supply _transitively_.
`std::abort()` compiled clean here and failed both sanitizer legs on the first CI run
because `<cstdlib>` was missing — libc++ happened to pull it in, libstdc++ did not. So
every include in these files names the symbols it is there for, and adding a `std::`
facility means adding its header even when the local build already passes without it.

**Nor is a local build of the addon itself.** `scripts/build-native.mjs` spawns
node-gyp's JS entry point under `process.execPath` rather than the
`node_modules/.bin` shim, because on Windows that shim is a `.cmd` and since Node
18.20 / 20.12 — the CVE-2024-27980 argument-injection fix — `spawn` REFUSES to
execute a `.cmd` or `.bat` with `shell: false`, failing with a bare `EINVAL` that
names neither the file type nor the reason. macOS and Linux never hit it. The
obvious workaround, `shell: true`, is precisely what that CVE was about.

**Sanitizers run in CI, not here.** ASAN and TSAN map large fixed shadow regions,
which a sandboxed local shell can refuse — the runtime then hangs or segfaults with
no diagnostic, which looks like a test failure and is not one. `native-audiocap.yml`
runs two sanitizer configurations on Linux runners — `address+undefined` and
`thread`, each compiling and running all four `rt/` suites (`test/quantum_ring_test.cc`,
`test/rt_contract_test.cc`, `test/macos_tap_test.cc`, and `test/windows_loopback_test.cc`)
under the same flags — plus a libFuzzer smoke leg of two
targets at 60 seconds each, `fuzz_quantum_ring` and `fuzz_quantum_pump`. That budget
was **split, not doubled**: adding the pump target did not lengthen the job.

`-fno-sanitize-recover=all` is set on the UBSAN leg deliberately. UBSAN's default is
to print and continue, which exits 0 and reports a green job while having found the
defect. Nothing downstream re-checks this, so a job that exits green already
holding the answer is the one outcome worth engineering against. Note these legs
are visible, not merge-blocking — the org baseline ruleset (`17153062`) requires only
`Gitar` and `SonarCloud Code Analysis`, and the Alpha-only `24957423` adds
`Required PR build result` (ADR-0043 § Verification explains why adding these is not
a one-line follow-up).

### The tests were falsified, and two results are worth carrying forward

Seven mutations were injected into the ring and each had to turn the suite red.
Two findings came out of it:

- **A single-threaded test structurally cannot catch a weakened memory ordering.**
  Relaxing `push()`'s release store left every sequential test green. The concurrent
  producer/consumer test catches it on **arm64**, whose weak ordering makes the
  reordering observable — but CI runs on x86-64, where TSO makes a relaxed store
  behave almost identically to a release store and that same test would very likely
  stay green. TSAN is in the matrix because it detects the missing happens-before
  edge directly rather than hoping the hardware reorders during this run.
- **`(int32_t)w - (int32_t)r` is not a mutation.** It has the same bit pattern as the
  unsigned subtraction in two's complement, so for the small differences this ring
  deals in it returns an identical answer — UB under the standard, but not a
  behavioural defect. The wrap-safety property is genuinely broken by comparing
  _absolute_ values (`|| w < r`), and that is what the rollover test pins.

## Transport probe

`desktop/scripts/audiocap-transport-probe/` runs main, the capture utility process and a sandboxed
renderer on production code, with the synthetic source, and checks that every quantum reaches the
bridge's write bit-exact. It also proves that a slow consumer drops cleanly and that a killed
capture child raises exactly one crash interrupt. Its isolation pass checks that the page's main
world has no `require` or `process`, and, on macOS only, that `lsof` lists the staged addon in the
capture process and in neither main nor the renderer. On other platforms that half is skipped and
the pass prints `skip lsof`.

Build, from `desktop/`:

```bash
npm run build:native -- --synthetic
npm run build:main
npm run build:preload
```

Run, from `desktop/`:

```bash
./node_modules/.bin/electron scripts/audiocap-transport-probe             # standing passes
./node_modules/.bin/electron scripts/audiocap-transport-probe --measure   # adds latency and heap
./node_modules/.bin/electron scripts/audiocap-transport-probe --measure --seconds=10
```

`--seconds=N` shortens each measured window for iteration. `N` is a positive integer, and the flag
needs `--measure`; the record uses 60.

Each `--inject=` value breaks one thing on purpose, so a pass that cannot fail is caught:

| Value | What it does | What must fail |
|---|---|---|
| `bitflip` | Flips one bit in each quantum before the bit-exact check | The content check (exit 1) |
| `nostall` | Makes the renderer stall return at once | The slow-consumer pass, which sees no drop (exit 1) |
| `measuredrop` | Adds a 300 ms stall inside the latency window; needs `--measure` | The latency pass, which is void (exit 2) |

| Exit code | Meaning |
|---|---|
| 0 | Every invariant held |
| 1 | An invariant or limit was violated |
| 2 | The probe could not run, including a void measurement or a cleanup step that failed |

`--measure` runs only on a developer Mac with the probe window visible and unobstructed. It prints
one JSON block between `=== MEASURE JSON BEGIN ===` and `=== MEASURE JSON END ===`. It is never a
CI gate. The recorded figures are in ADR-0043, "As-built addendum: issue 73 closeout (transport
measurements)".

## Why the ring is slot-oriented

A byte-oriented ring splits a write across the wrap point, which is where
essentially every ring-buffer bug lives. `QuantumRing` is a ring of **fixed-size
slots**: a producer claims one whole slot, a consumer releases one whole slot, and
nothing is ever split. It costs a little tail padding on a short quantum and removes
an entire defect class from the one component the ADR requires be fuzzed. For code
reachable across a trust boundary that trade is the right way round.

A full ring is a **drop, never a block** — ADR-0043 D4c: back-pressure inside a
real-time callback can only ever be expressed as a drop, and the drop is the newest
quantum. `overrun()` counts them, because a bound that fails as quietly as no bound
buys nothing.

It **saturates rather than wrapping**, and that is the whole reason it is not a
plain `fetch_add`: this counter is the drop _witness_ — it is stamped into every
quantum header and surfaced in the UI — and a wrapped `u32` reads as "no drops",
which is the one answer it must never be able to give.

**There is exactly one drop site, by construction.** `ringSlots == creditBound == 8`,
so a consumer that refuses to drain past its credit bound _is_ a ring that fills:
credit exhaustion and ring overflow are the same event, counted once, with nothing
to reconcile between them. A second bound anywhere — a queue behind the signal, a
free list, a catch-up batch on the sender — would create a second drop site that
nothing counts.

**The counter reaches the consumer up to `ringSlots` quanta late, and the `seq` gap
does not.** `overrunTotal` is stamped at _capture_ time, beside a capture-time
timestamp, so the quanta already queued when a drop happens still carry the older
count; a consumer resuming after a stall drains those first. The independent witness
— a gap in `seq` — is visible on the very first quantum after the stall. Both
observers are required, and this is why: neither is a substitute for the other.
