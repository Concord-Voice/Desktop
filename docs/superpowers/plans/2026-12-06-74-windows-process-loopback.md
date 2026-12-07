# Implementation Plan: Concord-Voice/Desktop#74 — Windows ProcessLoopback Backend

**Spec:** `docs/superpowers/specs/2026-12-06-74-windows-process-loopback-design.md`
**Status:** Complete (2026-12-06) — Tasks 1–7 complete, W1–W5 hardware verified on Windows 11 `10.0.26300` x64 (PR #375)
**Branch:** `feature/74-windows-process-loopback`
**Checkout root:** repository root (`git rev-parse --show-toplevel`)

---

### Task 1: Pre-Code JSF++ Deviation & ADR-0043 Governance Gate
**Files:** `.claude/rules/domains/native-audio.md` *(protected)*, `docs/adr/0043-per-process-screen-share-audio-capture.md`
1. Add the approved Windows named-deviation row (`AV 206` OS/COM start/teardown internal allocation only + `AV 207` immortal static `ActivationHandler` and cached `avrt.dll` MMCSS pointers, scoped strictly to `rt/platform/windows/loopback_backend.cc`) to `.claude/rules/domains/native-audio.md` § Named deviations and `docs/adr/0043-per-process-screen-share-audio-capture.md` § D3 in lockstep.
2. Update stale "Windows backend is not built yet" prose in `.claude/rules/domains/native-audio.md` and `ADR-0043 § Windows parity`.

### Task 2: Pure Floor Predicate & `napi/addon.cc` Refactor
**Files:** `desktop/native/concord-audiocap/rt/platform/windows/loopback_floor.h`, `desktop/native/concord-audiocap/napi/addon.cc`
1. Create `rt/platform/windows/loopback_floor.h` (zero Win32 headers, zero JSF++ deviations): `kLoopbackFloorMajor = 10u`, `kLoopbackFloorBuild = 20348u`, `meetsLoopbackFloor(u32 majorVersion, u32 buildNumber)`.
2. Update `napi/addon.cc` (`#if defined(_WIN32)`): include `../rt/platform/windows/loopback_floor.h`, delete local `kWindowsProcessLoopbackFloorBuild`, return `(dwMajorVersion, dwBuildNumber)` from `RtlGetVersion`, and test via `meetsLoopbackFloor(major, build)` while keeping `cap.osVersion` formatted as `"%u"` build number. Update stale comments noting Windows now has a backend; keep `kHostServices` (`spawn`/`join` synthetic-only) unchanged.

### Task 3: Pure `WasapiApi` Seam & Header-Only `LoopbackBackend` State Machine
**Files:** `desktop/native/concord-audiocap/rt/platform/windows/wasapi_api.h`, `desktop/native/concord-audiocap/rt/platform/windows/loopback_backend.h`
1. Create `wasapi_api.h` (zero Win32 headers, zero JSF++ deviations): `u32` HRESULT/flag constants, `FormatEncoding`, `InitRung`, `ParentLookup`, `WakeReason`, `ThreadStartBlock`, and `WasapiApi` function-pointer table (INCLUDE-only activation; `EXCLUDE_TARGET_PROCESS_TREE` structurally unrepresentable).
2. Create `loopback_backend.h` (zero Win32 headers, zero JSF++ deviations):
   - `StartStage` enum and `LoopbackBackend final : public CaptureBackend`.
   - Pre-OS refusals (`!aboveFloor_`, `running_ || spent_`, `scope != kProcessList`, `pidCount != 1u`, `!allowDescendants`, `pid <= 4u`) leaving `spent_ = false`.
   - Bidirectional host-subtree exclusion (`validateTarget`) using single snapshot + 3-state `ParentLookup` + `rt::kMaxAncestorDepth` (32).
   - Synchronous bounded `start()` spawning MTA worker thread, 4-rung float32-only `Initialize` ladder (fresh `IAudioClient` per rung, validated via `rt::acceptsSourceFormat`), steady-state zero-alloc packet drain loop (`kBufferFlagSilent` fixed zero buffer chunking, unflagged zero-filled pass-through, `host_.nowNs()` timestamping, `kMaxPacketsPerWake = 64u`, `WakeReason::kTargetExited` / fatal HRESULT -> `PumpFault::kDeviceLost`, `WakeReason::kTimeout` -> `noteSilenceDeadline` only).
   - Q5-safe idempotent `teardown()` (`gate_.close()` -> `signalEvent` -> bounded `waitThread(thread_, 80u)` -> clean handle close OR `abandoned_ = true`, `quiesceProved_ = false`, saturating `destroyFailures_` bump, no close of live handles).
   - TSAN-safe atomic evidence getters (`quiesceProved()`, `destroyFailures()`, `lastDeviceStatus()`, `failStage()`).

### Task 4: Linux ASAN/UBSAN/TSAN Test Suite
**File:** `desktop/native/concord-audiocap/test/windows_loopback_test.cc`
1. Implement 53 unit and concurrency tests (Groups A–G) against a scripted fake `WasapiApi` covering:
   - Floor boundary matrix (`major < 10`, `10.0`, `10.19045`, `10.20347`, `10.20348`, `10.26300`, `11.1`, `0.26300`).
   - All pre-OS refusals (zero OS calls asserted).
   - Bidirectional host-subtree exclusion (Explorer sibling admitted via `kChainRoot`, self, host, host descendant, host parent/grandparent, target missing `kError`, dead/recycled host, cycle/depth > 32, snapshot error).
   - 4-rung `Initialize` ladder, fresh-client unwind, `E_ACCESSDENIED`, `kStatusActivateTimeout`, partial setup unwinds.
   - Packet drain: normal float32, unflagged zero-fill, flagged `SILENT` with garbage/null `pData` + multi-quantum chunking, `AUDCLNT_S_BufferEmpty`, `AUDCLNT_E_DEVICE_INVALIDATED`, `kTargetExited`, `openTargetSyncHandle == nullptr` graceful degradation, `kTimeout` silence deadline.
   - Teardown order, `stopClient` error counting, `spent_` vs pre-OS retry, idempotent double `teardown()`, Q5 start-timeout & teardown-timeout abandonment, and 3 TSAN multi-threaded tests (live 1 s `status()` polling, wedged `stopClient`, wedged `activate`).
2. Compile and run locally with `clang++ -std=c++17 -Wall -Wextra -Werror -fsanitize=address,undefined` and `-fsanitize=thread` (plus existing `quantum_ring_test`, `rt_contract_test`, `macos_tap_test`).

### Task 5: Thin Win32/COM/WASAPI Adapter & Build Wiring
**Files:** `desktop/native/concord-audiocap/rt/platform/windows/loopback_backend.cc`, `desktop/native/concord-audiocap/rt/capture_backend.h`, `desktop/native/concord-audiocap/binding.gyp`
1. Implement `loopback_backend.cc` with zero `new`/`delete`, local `constexpr GUID`s + ABI `static_assert`s, immortal static `IAgileObject` `ActivationHandler` (5-state atomic protocol), `CreateToolhelp32Snapshot` + `GetProcessTimes` `lookupParent`, dynamic `LoadLibraryExW(L"avrt.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32)` MMCSS, `RtlGetVersion` `(dwMajorVersion, dwBuildNumber)` check, and `rt::platformBackend()` singleton.
2. Widen `rt/capture_backend.h` `#if defined(__APPLE__) || defined(_WIN32)`.
3. Update `binding.gyp` (`OS=='win'`: add `rt/platform/windows/loopback_backend.cc`, `'RuntimeTypeInfo': 'false'`, `'-luser32.lib'`, `'-lole32.lib'`, `'-lmmdevapi.lib'`).
4. Verify `./scripts/test-check-native-jsf-profile.sh`, `./scripts/check-native-jsf-profile.sh`, and MinGW syntax check (`x86_64-w64-mingw32-g++ -std=c++17 -Wall -Wextra -Werror -fsyntax-only` on `loopback_backend.cc`).

### Task 6: CI Workflow & Addon Docs Wiring
**Files:** `.github/workflows/native-audiocap.yml` *(protected)*, `desktop/native/concord-audiocap/{README.md,index.d.ts,index.js}`
1. Update `.github/workflows/native-audiocap.yml`:
   - Compile and run `test/windows_loopback_test.cc` in `rt-sanitizers` (`address+undefined` and `thread`).
   - Record Windows runner OS build in `addon-build` (`windows-latest`).
   - Update `"Prove the define separates the two binaries"` so `win32` expects `'NoTarget'` (with Windows floor diagnostic matching macOS) and document `windows-arm64` coverage via `build-desktop.yml`.
2. Update `desktop/native/concord-audiocap/{README.md,index.d.ts,index.js}` comments to reflect Windows ProcessLoopback parity.
3. Verify `./scripts/check-native-ioc-gate.sh` and `./scripts/test-check-native-ioc-gate.sh`.

### Task 7: Draft PR, CI Green & Pre-Merge Windows 11 Hardware Verification (W1–W5)
1. Push `feature/74-windows-process-loopback`, open draft PR (`Closes #74`), confirm all CI legs green (`native-audiocap` including `windows-latest x64` + Linux ASAN/UBSAN/TSAN + `jsf-profile`, `build-desktop.yml` `windows-x64` & `windows-arm64`, `workflow-lint`, Vitest, SonarCloud, Semgrep, CodeQL).
2. Run W1–W5 hardware verification on physical Windows 11 (`10.0.26300` x64) using the unsigned `windows-x64` artifact (or dev build) and record results in `docs/adr/0043-per-process-screen-share-audio-capture.md` as-built addendum before marking ready for review.
