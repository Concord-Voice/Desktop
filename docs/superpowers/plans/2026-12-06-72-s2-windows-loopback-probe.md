# Implementation Plan: Concord-Voice/Desktop#72 (Stage 1) — Turnkey File-Output S2 Probe

**Spec:** `docs/superpowers/specs/2026-12-06-72-s2-windows-loopback-probe-design.md`
**Status:** Complete (Stage 1 executed on Windows `10.0.26300`; Stage 2 recorded in ADR-0043 and spike retired)
**Branch:** `feature/72-s2-windows-loopback`
**Checkout root:** repository root (`git rev-parse --show-toplevel`)
**Scratch directory for compiled test/handoff binaries:** `mktemp -d <out-of-tree-scratch-dir>/s2probe.XXXXXX` (never leave binaries in the repo tree).

---

### Task 1: Extend `verdict.h` with float32 metrics, `CorruptSamples`, `PairVerdict`, and sample helpers
**File:** `desktop/spikes/s2-windows-loopback/verdict.h`
1. Add `#include <cmath>` and `#include <cstddef>` (keeping header self-contained on both Unix and `_WIN32`).
2. Add `enum class SampleFormat { Unknown, Pcm16, Float32, Float32Extensible };`.
3. Update `CaptureResult`:
   - Add `SampleFormat sampleFormat = SampleFormat::Unknown;`, `float peakFloat = 0.0f;`, `uint64_t nonFiniteSamples = 0;`, `int64_t acceptedBufHns = -1;`, `int64_t acceptedPerHns = -1;`.
   - Replace `const char* staleWavPath = nullptr;` with `bool staleWavPresent = false;`.
4. Add `CorruptSamples` to `PassOutcome`; update `classify()` so `peakAbs > 0` -> `Audio`, then `nonFiniteSamples > 0u` -> `CorruptSamples`, then `discontinuities > 0u` -> `Discontinuous`, then `Silent`. Keep `conclusive()` returning `true` only for `Silent` and `Audio`.
5. Add `enum class PairVerdict { NoVerdictInclude, NoVerdictExclude, WorksConditional, Risk2Suspected, AmbiguousBothSilent, NotNarrowingOrContaminated };` and `static PairVerdict classifyPair(PassOutcome inc, PassOutcome exc)`.
6. Add pure helpers:
   - `static int16_t floatToPcm16(float sample)` (non-finite -> `0`, clamp `[-1.0f, 1.0f]`, scale & round to `[-32767, 32767]`).
   - `static void accumulateFloat32Samples(const float* samples, size_t count, int16_t* pcmOut, size_t pcmCapSamples, size_t* pcmUsedSamples, CaptureResult* res)`.
   - `static bool isRtFormatCompatible(const CaptureResult& r)`.

### Task 2: Create pure C++17 `report.h` for RFC-8259 JSONL and ADR-0043 `summary.md`
**File:** `desktop/spikes/s2-windows-loopback/report.h`
1. Include `"verdict.h"` plus pure C++17 stdlib headers only (zero Windows headers).
2. Implement `jsonEscape(std::string_view)` (RFC 8259 escaping of `"`, `\`, control chars `< 0x20`, preserving valid UTF-8) and `mdEscapeCell(std::string_view)`.
3. Implement name-mapping helpers for `SampleFormat`, `PassOutcome`, and `PairVerdict`.
4. Define `SessionMeta`, `LadderAttempt`, `DescendantProc`, `OperatorCheck`, `AppRunRecord`, `SlotSkippedRecord` (strictly excluding window titles, usernames, hostnames, and absolute paths).
5. Implement `formatSessionStartJsonl()`, `formatAppRunJsonl()`, `formatSlotSkippedJsonl()`, `formatSessionEndJsonl()`, and `formatSummaryMarkdown()` (handling all 3 Risk 3 states, accepted `Initialize` rung & RT float32 compatibility, and ADR-0043 per-app table).

### Task 3: Expand `verdict_test.cc` and verify natively on macOS (+ Python JSONL parse check)
**File:** `desktop/spikes/s2-windows-loopback/verdict_test.cc`
1. Include `"report.h"` alongside `"verdict.h"`.
2. Add tests for all 10 `PassOutcome` arms (including `CorruptSamples`), 1024-state exhaustive sweep, `floatToPcm16()`, `accumulateFloat32Samples()`, `isRtFormatCompatible()`, all 6 `PairVerdict` arms, `jsonEscape()`/`mdEscapeCell()`, emitted JSONL records, privacy checks, and all 3 Risk 3 summary states.
3. Add `--dump-sample-jsonl` mode so verification pipes emitted JSONL directly into Python `json.loads`.
4. Compile & run into `<out-of-tree-scratch-dir>/...` with `clang++ -std=c++17 -Wall -Wextra -Werror`.

### Task 4: Upgrade `s2probe.cpp` for float32 ladder, privacy-safe bundle output, and turnkey `--matrix` mode
**File:** `desktop/spikes/s2-windows-loopback/s2probe.cpp`
1. Add `<mmreg.h>`, `<shellapi.h>`, `<share.h>`, `<io.h>`, `"report.h"`, local `constexpr GUID kSubformatIeeeFloat`, `kSpeakerMaskStereo`, `kSpeakerMaskMono`, and `static_assert` on `WAVEFORMATEX` (18) / `WAVEFORMATEXTENSIBLE` (40).
2. Add `logPrintf` (stdout + `s2probe.log`, `vsnprintf` + `va_copy` + `fflush`) and `consoleOnlyPrintf` (stdout only — window titles in picker and absolute bundle path).
3. Update `runCapture()` with 5-format x 4-timing ladder (`Float32Extensible` 48k/2ch -> `Float32` 48k/2ch -> `Pcm16` 48k/2ch -> `Pcm16` 44.1k/2ch -> `Pcm16` 48k/1ch), recording every rung into `std::vector<LadderAttempt>`, single 16-bit PCM capture buffer with on-the-fly float32->PCM16 conversion, wide `_wfopen_s`/`_wremove`, and `res.staleWavPresent`.
4. Replace `printProcessTree` with bounded BFS `collectDescendants()` (cap 64, visited-PID set, leaf exe names only).
5. Implement Unicode-safe `BundleWriter` (`CommandLineToArgvW`, `GetModuleFileNameW`, default `<exeDir>\s2-results` with `%USERPROFILE%\Desktop\s2-results` fallback when `--out-dir` omitted, fail-closed when `--out-dir` explicit, collision-safe `s2-<build>-<YYYYMMDD-HHMMSS>\` + `wavs\`, flushed `results.jsonl`, atomic `summary.md` rewrite via `MoveFileExW` with lock retry).
6. Implement interactive `--matrix` mode (default on `argc == 1`): strict `readPromptLine()`, 6 canonical slots (`chrome`, `electron`, `spotify`, `vlc`, `game_3d`, `java`) + custom/retry, numbered window picker with post-pick `IsWindow`/`GetWindowThreadProcessId` TOCTOU re-check, targeted 1-key `OperatorCheck` prompts, double-click pause guard, preserving `--help`/`-h`, `--list`, `--hwnd`, `--pid`, `--seconds` (default `8`), `--out`, `--out-dir`.

### Task 5: Update `build.cmd` and `README.md`, cross-compile static `s2probe.exe`, and verify all acceptance criteria
**Files:** `desktop/spikes/s2-windows-loopback/build.cmd`, `desktop/spikes/s2-windows-loopback/README.md`
1. Add `shell32.lib` to `build.cmd` `/link` line.
2. Update `desktop/spikes/s2-windows-loopback/README.md` (fix stale `client\desktop\...` path, document double-click `--matrix` workflow, privacy guarantees, bundle layout, and static MinGW cross-compile command).
3. Run full Stage 1 verification in `mktemp -d <out-of-tree-scratch-dir>/s2probe.XXXXXX`:
   - Native macOS `clang++ -std=c++17 -Wall -Wextra -Werror verdict_test.cc` + Python `json.loads` validation on `--dump-sample-jsonl`.
   - MinGW cross-compile of `verdict_test.cc`.
   - Static MinGW cross-compile of `s2probe.cpp` (`-Wall -Wextra -Werror -static -static-libgcc -static-libstdc++ -lole32 -lmmdevapi -luser32 -lshell32`).
   - `x86_64-w64-mingw32-objdump -p` verifying stock Windows OS DLLs only.
   - Stage clean `s2probe.exe` in `<out-of-tree-scratch-dir>/s2probe-handoff/s2probe.exe` for operator transfer; confirm zero binaries in `git status`.
