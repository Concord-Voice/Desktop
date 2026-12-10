# Design Spec: Concord-Voice/Desktop#74 — Windows Per-Process Audio Capture Backend (ProcessLoopback)

**Issue:** Concord-Voice/Desktop#74 (formerly Alpha #3196; Parent Epic: #71; Unblocked by: #72 / PR #374, #73 / PR #204)
**Date:** 2026-12-06
**Status:** Complete (2026-12-06) — implemented and W1–W5 hardware verified on Windows 11 `10.0.26300` x64 (PR #375)
**Branch:** `feature/74-windows-process-loopback`
**Scope:** Single PR implementing `desktop/native/concord-audiocap/rt/platform/windows/`, Linux ASAN/UBSAN/TSAN coverage, CI wiring, and lockstep JSF++/ADR-0043 documentation.

---

## 1. Problem & Goal

On Windows 11 (builds `>= 20348`), `napi/addon.cc` already reports `perProcessAudio: true`, and the entire Electron utility-process host/child/preload/renderer/packaging stack (`audiocapHost.ts`, `audiocapChild.ts`, `ipc/audiocap.ts`, `screenAudioCapability.ts`, `forge.config.ts`, `build-desktop.yml`) is already wired for `win32`, yet `rt::platformBackend()` returns `nullptr` (`Start_JS` returns `NoBackend`).

Spike S2 (`ADR-0043 § D4 — RESULT of spike S2`, measured on Windows 11 `10.0.26300` x64) retired Risk 2 across 6/6 apps, proved Rung 1 (`WAVE_FORMAT_EXTENSIBLE` + `KSDATAFORMAT_SUBFORMAT_IEEE_FLOAT`, `48000 Hz`, `2 ch`, `32-bit float`, `AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK`, `hnsBufferDuration = 0`, `hnsPeriodicity = 0`) matches `rt::acceptsSourceFormat` directly with zero resampling or int16 conversion, documented that WASAPI silent exclude buffers may carry zero-filled frames without setting `AUDCLNT_BUFFERFLAGS_SILENT`, and settled the fail-closed OS floor at build `20348`.

**Goal:** Implement the Windows WASAPI ProcessLoopback backend under `rt/platform/windows/` with full structural parity to `rt/platform/macos/`, zero allocation on the steady-state audio path, fail-closed bidirectional host-subtree exclusion, bounded teardown inside `STOP_QUIESCE_MS = 150 ms`, and full Linux ASAN/UBSAN/TSAN state-machine coverage.

---

## 2. Panel Reconciliation Summary

| # | Conflict / Question | Resolution | Rationale |
|---|---|---|---|
| **D1** | Reuse `rt/process_tree.h` verbatim vs. Windows 3-state `ParentLookup` | **Windows 3-state `ParentLookup`** (`kFound` / `kChainRoot` / `kError`) + `GetProcessTimes` PID-reuse guard | Windows does not reparent orphans to PID 1 (`explorer.exe`'s parent `userinit.exe` exits at logon), so `rt::rootOutsideHost` would reject 100% of Explorer-launched apps. Reuse `rt::kMaxAncestorDepth` (32) and walk both directions (target not in host subtree AND target not an ancestor of host). |
| **D2** | `kBackendQuiesceMs = 80u` vs. `50u` | **`80u` (80 ms)** | Healthy `SetEvent(stopEvent_)` wakes the worker in `<1 ms` (`~65–80 ms` total including `teardown.h`'s ~62 ms Windows settle window). `80u` absorbs slow cross-process `IAudioClient::Stop()` RPCs while keeping timeout total (`~142 ms`) under `STOP_QUIESCE_MS = 150 ms`. |
| **D3** | Static `-lavrt.lib` vs. dynamic `avrt.dll` | **Dynamic `LoadLibraryExW(L"avrt.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32)`** | Static `-lavrt.lib` breaks `process.dlopen()` on stripped Windows Server SKUs lacking `avrt.dll`. `LOAD_LIBRARY_SEARCH_SYSTEM32` prevents DLL search-order hijacking (CWE-427) and degrades gracefully. |
| **D4** | Un-gate `HostServices::spawn/join` vs. Win32 `CreateThread` inside `WasapiApi` | **Keep `HostServices::spawn/join` synthetic-only; use `WasapiApi::spawnThread` / `CreateThread`** | `uv_thread_join()` is unbounded and would deadlock `stop()` on a wedged driver. Win32 `HANDLE` supports bounded `WaitForSingleObject(thread_, kBackendQuiesceMs)`. |
| **Q1** | `!target.allowDescendants` handling | **Fail closed (`kNoTarget`)** | WASAPI ProcessLoopback only has `INCLUDE_TARGET_PROCESS_TREE`; silently widening a single-PID non-tree request violates `#2161`. |
| **Q2** | Mid-capture HRESULT in `lastDeviceStatus()` | **Start-only (do not overwrite)** | Matches `rt/capture_backend.h:324`, `index.d.ts`, and `TapBackend`. Mid-capture errors latch `PumpFault::kDeviceLost`. |
| **Q3** | Floor predicate signature | **`meetsLoopbackFloor(u32 majorVersion, u32 buildNumber)`** | Honours PR #374 security review and mirrors `tap_floor.h`: fails closed on `majorVersion < 10u \|\| buildNumber == 0u`, admits `majorVersion > 10u` or `(majorVersion == 10u && buildNumber >= 20348u)`. `addon.cc` still formats `cap.osVersion` as `"%u"` build number (empty on `RtlGetVersion` failure). |
| **Q4** | `native-audiocap.yml` matrix rows | **Keep 4 rows** | `build-desktop.yml` already compiles `windows-x64` and `windows-arm64` on every PR. |
| **Q5** | `start()` timeout / `startDoneEvent_` vs. `teardown()` handle ownership | **Strict abandonment latch (`abandoned_`)** | Never close `thread_`, `stopEvent_`, or `startDoneEvent_` unless `waitThread` confirms worker exit. On join timeout, set `abandoned_ = true`, `quiesceProved_ = false`, bump `destroyFailures_`, abandon shared handles, and make subsequent `teardown()` calls immediate no-ops. |

---

## 3. Architecture & File Layout

### 3.1 New Files (5)

| File | JSF++ Scope | Responsibility |
|---|---|---|
| `desktop/native/concord-audiocap/rt/platform/windows/loopback_floor.h` | `rt/` — **zero deviations** | Pure floor predicate: `kLoopbackFloorMajor = 10u`, `kLoopbackFloorBuild = 20348u`, `meetsLoopbackFloor(u32 major, u32 build)`. Shared by `napi/addon.cc` and `rt::platformBackend()`. |
| `desktop/native/concord-audiocap/rt/platform/windows/wasapi_api.h` | `rt/` — **zero deviations** | Pure C++17 POD seam (`WasapiApi`, `InitRung`, `FormatEncoding`, `ParentLookup`, `WakeReason`, `ThreadStartBlock`, `u32` HRESULT/flag constants). Zero Win32/COM headers. `EXCLUDE_TARGET_PROCESS_TREE` is structurally unrepresentable. |
| `desktop/native/concord-audiocap/rt/platform/windows/loopback_backend.h` | `rt/` — **zero deviations** | Header-only `LoopbackBackend final : public CaptureBackend`, compiled and executed on Linux ASAN/UBSAN/TSAN. Owns pre-OS refusal ordering, bidirectional host-subtree exclusion, 4-rung float32 `Initialize` ladder, packet-drain loop, flagged + unflagged silence handling, `PumpFault::kDeviceLost` latching, atomic evidence getters, and bounded Q5-safe `teardown()`. |
| `desktop/native/concord-audiocap/rt/platform/windows/loopback_backend.cc` | `rt/` — **narrow named deviation (AV 206 start/teardown OS alloc + AV 207 static immortal handler/MMCSS cache)** | Sole file under `rt/platform/windows/` naming Win32/COM/WASAPI headers. Local `constexpr GUID`s + ABI `static_assert`s (no `<audioclientactivationparams.h>`, `<ksmedia.h>`, `<initguid.h>`, or `-luuid.lib`). Immortal static `IAgileObject` `ActivationHandler` (5-state atomic protocol, non-deleting `Release()`, zero `new`/`delete`). `CreateToolhelp32Snapshot` + `GetProcessTimes` parent resolver. Dynamic `avrt.dll` MMCSS. `RtlGetVersion` + `rt::platformBackend()` singleton. |
| `desktop/native/concord-audiocap/test/windows_loopback_test.cc` | `test/` | Linux ASAN/UBSAN/TSAN suite (53 cases across Groups A–G) exercising all state-machine branches, Phase 4/8 regressions, Q5 timeout/abandonment, and live 1 s `status()` concurrency under TSAN. |

### 3.2 Modified Files (6 + Docs)

1. `.claude/rules/domains/native-audio.md` *(protected / CODEOWNERS)* — Add pre-approved Windows JSF++ named deviation row **before** writing `loopback_backend.cc`; update stale "Windows has no backend" wording.
2. `docs/adr/0043-per-process-screen-share-audio-capture.md` — Add lockstep Windows JSF++ deviation row in `§ D3`, update `§ Windows parity`, and add `#74` as-built addendum + W1–W5 hardware verification record.
3. `desktop/native/concord-audiocap/rt/capture_backend.h` — Widen `#if defined(__APPLE__)` to `#if defined(__APPLE__) || defined(_WIN32)` around `CaptureBackend* platformBackend() noexcept;`.
4. `desktop/native/concord-audiocap/napi/addon.cc` — Include `../rt/platform/windows/loopback_floor.h`, read `(dwMajorVersion, dwBuildNumber)` via `RtlGetVersion`, call `meetsLoopbackFloor(major, build)`. Keep `HostServices::spawn/join` synthetic-only.
5. `desktop/native/concord-audiocap/binding.gyp` — Under `OS=='win'`: add `'sources': [ 'rt/platform/windows/loopback_backend.cc' ]`, `'RuntimeTypeInfo': 'false'`, `'libraries': [ '-luser32.lib', '-lole32.lib', '-lmmdevapi.lib' ]`.
6. `.github/workflows/native-audiocap.yml` *(protected / CODEOWNERS)* — Compile & run `test/windows_loopback_test.cc` in `rt-sanitizers` (`address+undefined` and `thread`); print Windows runner OS build; update shipped-vs-synthetic probe so `win32` expects `'NoTarget'` (with Windows floor diagnostic matching macOS).
7. `desktop/native/concord-audiocap/{README.md,index.d.ts,index.js}` — Comment/doc parity updates only (zero JS runtime API changes).

**Explicitly untouched:** `desktop/forge.config.ts`, `desktop/scripts/verify-asar-payload.sh`, `scripts/check-native-jsf-profile.sh`, `desktop/src/**`.

---

## 4. Exact Pre-Code JSF++ Named Deviation (Lockstep for `native-audio.md` & ADR-0043 § D3)

| Deviation | Scope | Why |
|---|---|---|
| AV 206 and AV 207 | `rt/platform/windows/loopback_backend.cc` **only** — not `loopback_floor.h`, not `wasapi_api.h`, not `loopback_backend.h`, not any other file under `rt/platform/` | The sole file that names Win32/COM/WASAPI, added by Desktop #74 (formerly Alpha #3196). **AV 206:** Windows process-loopback activation and worker lifecycle (`CoInitializeEx`, `ActivateAudioInterfaceAsync`, `IAudioClient::Initialize`, `GetService`, `CreateThread`, `CreateEventW`, `CreateToolhelp32Snapshot`, and best-effort `LoadLibraryExW(L"avrt.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32)`) allocate internally inside OS/COM libraries; there is no allocation-free Win32 entry point. Confined strictly to the start/teardown path — never the steady-state capture drain loop, which allocates nothing and honours AV 206 in full. The file itself uses no `new`, `delete`, `malloc`, or `free` (the `IActivateAudioInterfaceCompletionHandler`/`IAgileObject` is statically allocated with a non-deleting `Release()`), so `scripts/check-native-jsf-profile.sh` requires no exemption. **AV 207:** static storage (function-local static singletons) for the immortal `ActivationHandler`, cached `avrt.dll` MMCSS function pointers, and `platformBackend()` (cross-thread state is synchronized via `std::atomic` state latches and C++17 thread-safe static initialization; single capture per process is enforced by `spent_` and `g_captureArmed`), required because COM's async activation callback may fire on an OS MTA threadpool thread after an activation timeout and must never touch stack or freed storage. No AV 208, AV 209, or AV 215 deviation is taken (MSVC compiles with `ExceptionHandling: 0`, COM reports errors via `HRESULT`, all types use Win32/fixed-width typedefs, and packet buffers use array subscripting). |

---

## 5. Key Invariants & Contracts

### 5.1 Pre-OS Target Admission & Bidirectional Host-Subtree Exclusion
Refused synchronously on JS thread before any COM or thread call (`spent_` remains `false`):
- `!aboveFloor_` -> `kUnsupportedOs`
- `running_ || spent_` -> `kAlreadyRunning`
- `scope != kProcessList || pidCount != 1u || !allowDescendants || targetPid <= 4u || selfPid <= 4u || targetPid == selfPid` -> `kNoTarget`
- Before taking the Toolhelp32 snapshot, open a best-effort `OpenProcess(SYNCHRONIZE, FALSE, targetPid)` pin handle so the kernel cannot recycle `targetPid` between snapshot validation and `ActivateAudioInterfaceAsync` (CWE-367); if already signaled (`waitSingle(targetProc, 0u)`), fail closed with `kNoTarget`.
- `openProcessSnapshot` fails -> `kDeviceError` (`StartStage::kSnapshotProcesses`); truncated snapshot walks (`>= kMaxSnapshotWalk`) fail closed as `ParentLookup::kError`.
- `lookupParent(snap, selfPid, &hostRootPid) != kFound || hostRootPid <= 4u || targetPid == hostRootPid` -> `kNoTarget`
- **Walk 1 (target ancestry):** target climbs to `hostRootPid` or `selfPid`, OR `kError` (target exited), OR depth > `kMaxAncestorDepth` (32) -> `kNoTarget`
- **Walk 2 (host ancestry):** `hostRootPid` climbs to `targetPid` (e.g., `explorer.exe` or launching terminal), OR `kError`, OR depth > `kMaxAncestorDepth` (32) -> `kNoTarget`
- Chrome/Spotify/VLC launched by `explorer.exe` pass cleanly because `explorer.exe -> userinit.exe(absent)` returns `kChainRoot` without matching `hostRootPid` or `targetPid`.

### 5.2 4-Rung Float32-Only `Initialize` Ladder (Fresh `IAudioClient` per Rung)
1. `WAVE_FORMAT_EXTENSIBLE` (`KSDATAFORMAT_SUBFORMAT_IEEE_FLOAT`, `SPEAKER_FRONT_LEFT | SPEAKER_FRONT_RIGHT`), `48000 Hz`, `2 ch`, `hnsBufferDuration = 0`, `hnsPeriodicity = 0` *(S2-measured Rung 1)*
2. `WAVE_FORMAT_IEEE_FLOAT` (plain 18-byte `WAVEFORMATEX`), `48000 Hz`, `2 ch`, `0`, `0`
3. `WAVE_FORMAT_EXTENSIBLE`, `48000 Hz`, `2 ch`, `200000` (20 ms), `0`
4. `WAVE_FORMAT_IEEE_FLOAT`, `48000 Hz`, `2 ch`, `200000` (20 ms), `0`

All 4 rungs share a cumulative `kActivateTimeoutMs` (`3000 ms`) activation budget (comfortably inside `kStartWaitTimeoutMs = 4000 ms`) and re-check `stopRequested_` before/after activation and initialization. Non-format errors (`E_ACCESSDENIED` -> `kPermissionDenied`, `kStatusActivateTimeout` -> `kDeviceError` at `kActivateTimeout`, other fatal HRESULTs -> `kDeviceError`) abort immediately without retrying remaining rungs.

### 5.3 Packet Drain, Silence Handling, Target Exit & Timestamps
- **Timestamps:** `host_.nowNs()` (`uv_hrtime()`), exact monotonic domain as `QuantumPump::reset(uv_hrtime())`.
- **Flagged silence (`AUDCLNT_BUFFERFLAGS_SILENT`), packet bounds, & 0-frame packets:** `pData` is never read when `AUDCLNT_BUFFERFLAGS_SILENT` is set; submit member `zeroFrames_[kSampleBytes]` in bounded `kFrameCount` chunks (checking `stopRequested_ || gate_.closed()` per chunk) with advancing timestamps (`stamp + framesToNs(done)`), then `releaseBuffer(capture, frames)`. Packets exceeding `kMaxPacketFrames` (`kSampleRate` = 48000) release the buffer and latch `PumpFault::kDeviceLost`. Zero-frame `S_OK` packets advance `pump->noteSilenceDeadline(stamp)`.
- **Unflagged zero-filled packets (S2 finding #3):** submitted directly; `QuantumPump::anyNonZeroSample` tracks `callbackTotal` without bumping `signalTotal`.
- **Optional target exit handle (`OpenProcess(SYNCHRONIZE, FALSE, targetPid)`):** `NULL` on `ERROR_ACCESS_DENIED` (elevated/anti-cheat games) degrades gracefully to 2-handle wait `{stopEvent, packetEvent}`. When signaled (`WakeReason::kTargetExited`) or on fatal WASAPI HRESULT (`AUDCLNT_E_DEVICE_INVALIDATED`, `AUDCLNT_E_SERVICE_NOT_RUNNING`), latch `PumpFault::kDeviceLost` inside `gate_.tryEnter()` and unwind cleanly.
- **Wait timeout (`kCaptureWaitTimeoutMs = 1000u`):** calls `pump->noteSilenceDeadline(stamp)` inside `gate_.tryEnter()`; does NOT emit `PumpFault::kNoCallbacks` (idle apps emit zero loopback events).

### 5.4 Bounded Timeouts, Atomic Evidence & Q5 Teardown Safety
- `kActivateTimeoutMs = 3000u`, `kStartWaitTimeoutMs = 4000u`, `kBackendQuiesceMs = 80u`, `kCaptureWaitTimeoutMs = 1000u`.
- `pump_`, `stopRequested_`, `quiesceProved_`, `destroyFailures_` (lock-free saturating CAS), `failStatus_`, `failStage_`, `startResult_` are all `std::atomic` for TSAN-clean 1 s live `Status_JS` polling.
- Immortal static `ActivationHandler` (`IActivateAudioInterfaceCompletionHandler` + `IAgileObject`) uses 5-state atomic handshake (`kIdle`, `kPending`, `kCompleting`, `kCompleted`, `kAbandoned`) and non-deleting `Release()` -> zero UAF if `ActivateCompleted` fires after timeout.
- `teardown()` closes `gate_` FIRST, signals `stopEvent_`, runs bounded `waitThread(thread_, 80u)`. On timeout: sets `abandoned_ = true`, `quiesceProved_ = false`, bumps `destroyFailures_`, leaves live shared handles open (no invalid-handle/UAF), nulls `pump_`; subsequent `teardown()` calls return immediately.

---

## 6. Acceptance Criteria & Hardware Verification

- **JSF++ profile:** `./scripts/test-check-native-jsf-profile.sh` and `./scripts/check-native-jsf-profile.sh` green with zero edits to the guard script.
- **Sanitizers:** `test/windows_loopback_test.cc` (53 cases across Groups A–G) + `quantum_ring_test.cc` + `rt_contract_test.cc` + `macos_tap_test.cc` green on Linux ASAN+UBSAN (`-fno-sanitize-recover=all`) and TSAN.
- **Windows builds & probes:** `native-audiocap.yml` (`windows-latest x64`, shipped `NoTarget` vs synthetic `ok: true`) and `build-desktop.yml` (`windows-x64` + `windows-arm64` unsigned builds + `verify-asar-payload.sh`) green; `workflow-lint` + `check-native-ioc-gate.sh` green.
- **Pre-merge Windows 11 hardware verification (W1–W5 on physical Windows 11 `10.0.26300` x64):**
  - **W1 (Positive control):** Share Chrome / Spotify / VLC / 3D game -> remote audio clean, `signalTotal > 0`, `quiesceProved: true`, `destroyFailures: 0`.
  - **W2 (Paused/silent app):** Share paused app > 10 s -> `callbackTotal > 0`, `signalTotal == 0`, `silentSinceStart: true`, no fault.
  - **W3 (Host-subtree exclusion):** Share Concord's own window AND launching terminal/Explorer -> refused (`target-unresolved`), zero audio feedback.
  - **W4 (Teardown & source switch):** Switch shared windows and stop -> clean stop (`< 150 ms`), `reportLiveness` emitted, no leaked capture.
  - **W5 (Mid-share target exit / interrupt):** Close shared app mid-share -> `audiocap:interrupted` UI appears, video continues.
  - Results recorded in `docs/adr/0043-per-process-screen-share-audio-capture.md` as-built addendum before marking ready to merge.
