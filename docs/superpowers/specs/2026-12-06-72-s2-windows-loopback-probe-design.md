# Design Spec: Concord-Voice/Desktop#72 — Turnkey File-Output S2 Windows Application Loopback Probe & Closeout

**Issue:** Concord-Voice/Desktop#72 (Parent Epic: #71; Blocks: #74)
**Date:** 2026-12-06
**Status:** Complete (Stage 1 built & executed on Windows `10.0.26300`; Stage 2 recorded in ADR-0043 and spike retired)
**Scope:** Stage 1 throwaway hardware probe in `desktop/spikes/s2-windows-loopback/` and Stage 2 ADR-0043 / `concord-audiocap` closeout + spike retirement (no production behavior changes).

---

## 1. Stage 1 vs. Stage 2 Boundary

| Stage | Scope | Deliverable | Git / PR Surface |
|---|---|---|---|
| **Stage 1** *(this spec)* | Upgrade `desktop/spikes/s2-windows-loopback/` into a turnkey, single-binary, privacy-safe hardware probe; unit-test pure logic on macOS; cross-compile static `s2probe.exe`. | Static `s2probe.exe` built into `<out-of-tree-scratch-dir>/` (never committed) and handed to the operator for execution on their Windows machine. | Local feature branch `feature/72-s2-windows-loopback` under `desktop/spikes/s2-windows-loopback/` (no PR opened yet; no edits to `desktop/src/**`, `desktop/native/**`, `desktop/forge.config.ts`, or `docs/adr/**`). |
| **Stage 2** *(post-hardware intake)* | Ingest operator's returned `s2-<build>-<timestamp>/` bundle (`results.jsonl`, `summary.md`, `s2probe.log`). | Record `### D4 — RESULT of spike S2` in `docs/adr/0043-per-process-screen-share-audio-capture.md`; settle `kWindowsProcessLoopbackFloorBuild` + comment in `desktop/native/concord-audiocap/napi/addon.cc` per measured build; update `desktop/native/concord-audiocap/README.md`; delete `desktop/spikes/s2-windows-loopback/`. | Clean PR closing #72 (PR #374 also carries the maintainer-approved dev-only `tar` advisory waiver in `desktop/.audit-allowlist.json` and `desktop/osv-scanner.toml`). |

**Single-machine partial-result rule:** The operator has one physical Windows machine. If it runs Windows 10 22H2 (build 19045) and produces at least one conclusive pass, both Risk 2 and Risk 3 are settled. If it runs Windows 11 (>= 22621), Risk 2 is settled while Risk 3 (Win 10 22H2) remains honestly recorded as unmeasured and `kWindowsProcessLoopbackFloorBuild` stays at `20348` (per ADR-0043's explicit allowance for partial results).

---

## 2. Panel Reconciliation Summary

### Disagreements Resolved (D1–D5)

| # | Conflict | Winner | Rationale |
|---|---|---|---|
| **D1** | Persist `windowTitle` in `results.jsonl` + tee picker output to `s2probe.log` vs. keep titles, usernames, and absolute paths strictly off disk | **System-engineer** | Window titles (browser tabs, DMs, emails) and `%USERPROFILE%` paths are PII with zero diagnostic value for Risk 2 / Risk 3. Leaf exe name, PID, slot ID, and descendant image names carry 100% of the signal. Numbered window picker and full bundle-path announcement write to `consoleOnlyPrintf` only. |
| **D2** | Keep `const char* staleWavPath` in `CaptureResult` vs. replace with `bool staleWavPresent = false` | **System-engineer** | Eliminates raw-pointer lifetime hazards once `CaptureResult` is stored in `AppRunRecord` vectors and avoids narrow/wide path impedance with `_wremove`. |
| **D3** | Deferred float32 -> PCM16 conversion at WAV write time vs. on-the-fly conversion in the capture loop | **System-engineer** | Halves peak capture RAM (~1.5 MB vs ~3.0 MB per 8 s pass) and avoids a second buffer allocation while computing `peakFloat`, `peakAbs`, and `nonFiniteSamples` from raw float32 packets before quantization. |
| **D4** | Include `<ksmedia.h>` / `<initguid.h>` + link `-luuid` vs. local `constexpr GUID` + speaker masks + `static_assert` | **System-engineer** | Matches `s2probe.cpp`'s zero-SDK-floor ABI philosophy, avoids `<initguid.h>` ordering traps across MinGW/MSVC, and guarantees ABI layout at compile time (`sizeof(WAVEFORMATEX) == 18`, `sizeof(WAVEFORMATEXTENSIBLE) == 40`). |
| **D5** | Direct-children-only `printProcessTree` vs. bounded BFS full descendant tree (cap 64, visited-PID set) | **System-engineer** | `INCLUDE_TARGET_PROCESS_TREE` captures grandchildren too (e.g. launcher -> engine -> audio helper). Bounded BFS with cycle protection gives accurate Risk 2 visibility without unbounded memory/time. |

### Open Questions Resolved (Q1–Q3)

- **Q1 (All-NaN/Inf float32 buffer):** Dedicated 10th `PassOutcome::CorruptSamples` (non-conclusive), avoiding a misleading `CaptureError (hr=0x00000000 S_OK)` line. Exhaustive sweep in `verdict_test.cc` widens to 1024 states, asserting `Silent` implies `discontinuities == 0 && nonFiniteSamples == 0`.
- **Q2 (Default `--seconds` in `--matrix` mode):** Keep `8` seconds (overridable via `--seconds N`), consistent with CLI mode and existing probe docs.
- **Q3 (`--out-dir DIR` subdirectory behavior):** Always create `<DIR>/s2-<build>-<YYYYMMDD-HHMMSS>/` (appending `-2`, `-3`, ... on same-second collision) so passing `--out-dir` never clobbers prior sessions or scatters files.

---

## 3. Problem & Goals

1. **Zero CLI friction across systems:** Operator double-clicks a single static `s2probe.exe` on Windows, picks each app from a numbered list (no hex HWNDs, no PowerShell execution-policy hurdles, no VS installation), answers targeted 1-key verification prompts, and transfers one self-contained `s2-<build>-<timestamp>/` folder back to macOS.
2. **Direct #74 format readiness:** Probe `48000 Hz / 2 ch / 32-bit float` (`WAVEFORMATEXTENSIBLE` then `WAVE_FORMAT_IEEE_FLOAT`) ahead of the existing 16-bit PCM fallback ladder so #74 learns whether `rt/platform/windows/` can feed `rt::acceptsSourceFormat` without int16->float32 conversion.
3. **Privacy-safe intake artifacts:** Persisted files (`results.jsonl`, `summary.md`, `s2probe.log`) contain **no** window titles, usernames, hostnames, or absolute user-profile paths.
4. **Crash-safe & testable:** Every pure decision, sample-conversion, JSONL serialization, and Markdown summary routine lives in Windows-free headers unit-tested on macOS/Linux/Windows; results flush after every slot.

---

## 4. Architecture & File Layout

All Stage 1 edits stay inside `desktop/spikes/s2-windows-loopback/`:

- `verdict.h` — Pure C++17 decision & sample-math layer (self-contained on Unix and `_WIN32`).
- `report.h` — New pure C++17 serialization & Markdown summary header (zero Windows headers).
- `s2probe.cpp` — Win32 WASAPI capture engine, bounded BFS process-tree snapshot, wide-path bundle writer, `logPrintf` vs `consoleOnlyPrintf`, and interactive `--matrix` default mode (preserving existing CLI flags).
- `verdict_test.cc` — Native C++17 unit test suite covering both `verdict.h` and `report.h` (including 1024-state exhaustive sweep and RFC-8259 JSON escaping).
- `build.cmd` — MSVC build script updated to link `shell32.lib` alongside `ole32.lib mmdevapi.lib user32.lib`.
- `README.md` — Updated with corrected `desktop\spikes\s2-windows-loopback` path, turnkey double-click workflow, and bundle schema.

---

## 5. Detailed Component Design

### 5.1 Pure Decision & Sample Layer (`verdict.h`)

- **Enums:**
  - `enum class SampleFormat { Unknown, Pcm16, Float32, Float32Extensible };`
  - `enum class PassOutcome` (10 values):
    `ActivationFailed`, `InitializeFailed`, `SetupFailed`, `CaptureError`, `NoData`, `Truncated`, `CorruptSamples`, `Discontinuous`, `Silent`, `Audio`.
  - `enum class PairVerdict`:
    `NoVerdictInclude`, `NoVerdictExclude`, `WorksConditional`, `Risk2Suspected`, `AmbiguousBothSilent`, `NotNarrowingOrContaminated`.
- **`CaptureResult` fields (delta from existing):**
  - Add `SampleFormat sampleFormat = SampleFormat::Unknown;`
  - Add `float peakFloat = 0.0f;`
  - Add `uint64_t nonFiniteSamples = 0;`
  - Add `int64_t acceptedBufHns = -1;`
  - Add `int64_t acceptedPerHns = -1;`
  - Replace `const char* staleWavPath = nullptr;` with `bool staleWavPresent = false;`
- **`classify(const CaptureResult& r)` precedence:**
  1. `!r.activated` -> `ActivationFailed`
  2. `!r.initialized` -> `r.ladderComplete ? InitializeFailed : ActivationFailed`
  3. `!r.captured` -> `SetupFailed`
  4. `FAILED(r.captureError)` -> `CaptureError`
  5. `r.framesSeen == 0u` -> `NoData`
  6. `r.framesExpected > 0u && r.framesSeen * 2u < r.framesExpected` -> `Truncated`
  7. `r.peakAbs > 0` -> `Audio`
  8. `r.nonFiniteSamples > 0u` -> `CorruptSamples`
  9. `r.discontinuities > 0u` -> `Discontinuous`
  10. Otherwise -> `Silent`
- **`conclusive(PassOutcome o)`:** `o == PassOutcome::Silent || o == PassOutcome::Audio` (`CorruptSamples` is non-conclusive).
- **`classifyPair(PassOutcome inc, PassOutcome exc)`:** Single source of truth used by both console output and `report.h`.
- **Pure float32 helpers:**
  - `int16_t floatToPcm16(float sample)`: non-finite (`!std::isfinite(sample)`) -> `0`; clamps to `[-1.0f, 1.0f]`; scales to `[-32767, 32767]` (rounding to nearest integer).
  - `void accumulateFloat32Samples(const float* samples, size_t count, int16_t* pcmOut, size_t pcmCapSamples, size_t* pcmUsedSamples, CaptureResult* res)`:
    - Inspects every raw float32 sample *before* quantization.
    - Non-finite sample increments `res->nonFiniteSamples` and writes `0` to `pcmOut` (when within capacity).
    - Finite sample updates `res->peakFloat = max(res->peakFloat, fabsf(s))`; if `fabsf(s) > 0.0f`, computes scaled int16 magnitude clamped to `[1, 32767]` (so quiet finite float audio like `1e-5f` never quantizes `peakAbs` to `0` and impersonates `Silent`) and updates `res->peakAbs`.
    - Writes `floatToPcm16(s)` into `pcmOut` while `*pcmUsedSamples < pcmCapSamples`.
  - `bool isRtFormatCompatible(const CaptureResult& r)`: returns `true` iff `r.initialized && r.rate == 48000u && (r.channels == 1u || r.channels == 2u) && (r.sampleFormat == SampleFormat::Float32 || r.sampleFormat == SampleFormat::Float32Extensible)`.

### 5.2 Pure Report & Serialization Layer (`report.h`)

Zero Windows headers; pure C++17 stdlib (`<cstdint>`, `<cstdio>`, `<string>`, `<string_view>`, `<vector>`).

- **Escaping:**
  - `std::string jsonEscape(std::string_view s)`: RFC 8259 compliant — escapes `"`, `\`, `\b`, `\f`, `\n`, `\r`, `\t`, and all other control characters `< 0x20` as `\u00XX`; passes valid UTF-8 bytes >= 0x20 through unchanged.
  - `std::string mdEscapeCell(std::string_view s)`: escapes `|`, `\`, backticks, and collapses `\r`/`\n` to spaces for safe Markdown tables.
- **Data records:**
  - `SessionMeta`: `schemaVersion` (`1`), `osMajor`, `osMinor`, `osBuild`, `arch` (`"x64"`), `startedUtc` (ISO-8601), `defaultSeconds`, `bundleName` (relative folder name `s2-<build>-<timestamp>`, never an absolute path).
  - `LadderAttempt`: `SampleFormat format`, `uint32_t rate`, `uint16_t channels`, `uint16_t bits`, `int64_t bufHns`, `int64_t perHns`, `HRESULT hr`, `std::string hrName`, `bool succeeded`.
  - `DescendantProc`: `uint32_t pid`, `uint32_t parentPid`, `uint32_t depth`, `std::string image` (leaf exe name only).
  - `OperatorCheck`: `std::string targetStillPlayingInExclude` (`""|"yes"|"no"|"unsure"`), `std::string targetAudibleDuringRun` (`""|"yes"|"no"`), `std::string excludeWavHeardTarget` (`""|"yes"|"no"|"unsure"`), `std::string notes`.
  - `AppRunRecord`: `std::string slot`, `uint32_t runIndex`, `std::string timestampUtc`, `uint64_t hwnd`, `uint32_t pid`, `std::string image` (leaf exe name only — **no window title**), `bool processTreeTruncated`, `std::vector<DescendantProc> descendants`, `CaptureResult inc`, `std::vector<LadderAttempt> incLadder`, `std::string incWavRelPath`, `CaptureResult exc`, `std::vector<LadderAttempt> excLadder`, `std::string excWavRelPath`, `PassOutcome incOutcome`, `PassOutcome excOutcome`, `PairVerdict pairVerdict`, `OperatorCheck operatorCheck`.
  - `SlotSkippedRecord`: `std::string slot`, `std::string timestampUtc`, `std::string reason`.
- **Serializers:**
  - `formatSessionStartJsonl(const SessionMeta&)` -> `{"schemaVersion":1,"type":"session_start",...}`
  - `formatAppRunJsonl(const AppRunRecord&)` -> `{"schemaVersion":1,"type":"app_run",...}`
  - `formatSlotSkippedJsonl(const SlotSkippedRecord&)` -> `{"schemaVersion":1,"type":"slot_skipped",...}`
  - `formatSessionEndJsonl(const SessionMeta&, size_t measuredCount, size_t skippedCount, const std::string& endedUtc)` -> `{"schemaVersion":1,"type":"session_end",...}`
  - `formatSummaryMarkdown(const SessionMeta&, const std::vector<AppRunRecord>&, const std::vector<SlotSkippedRecord>&)`:
    - Header with measured OS version (`major.minor.build`) and explicit Risk 3 assessment (`< 20348` conclusive vs `< 20348` inconclusive vs `>= 20348` Win 10 explicitly unmeasured).
    - Accepted `Initialize` format/timing summary + `rt::acceptsSourceFormat` compatibility (`yes`/`no`).
    - Per-app ADR-0043 Markdown table (`Slot | Image | Include | Exclude | Pair Verdict | RT Float32 | Operator Check | Notes`).

### 5.3 Win32 / MinGW + MSVC Capture & Bundle Engine (`s2probe.cpp`)

- **Headers & ABI safety:**
  - Include `<mmreg.h>`, `<shellapi.h>`, `<share.h>`, `<io.h>` in addition to existing Win32 headers.
  - Do **not** include `<ksmedia.h>`, `<initguid.h>`, or `<audioclientactivationparams.h>`, and do **not** link `-luuid`.
  - Define local `constexpr GUID kSubformatIeeeFloat`, `kSpeakerMaskStereo`, `kSpeakerMaskMono`, plus `static_assert(sizeof(WAVEFORMATEX) == 18)` and `static_assert(sizeof(WAVEFORMATEXTENSIBLE) == 40)`.
- **Format & Timing Ladder:**
  1. `48000 Hz, 2 ch, 32-bit float` (`SampleFormat::Float32Extensible`)
  2. `48000 Hz, 2 ch, 32-bit float` (`SampleFormat::Float32`)
  3. `48000 Hz, 2 ch, 16-bit int` (`SampleFormat::Pcm16`)
  4. `44100 Hz, 2 ch, 16-bit int` (`SampleFormat::Pcm16`)
  5. `48000 Hz, 1 ch, 16-bit int` (`SampleFormat::Pcm16`)
  Each paired with timings `{0, 0}`, `{200000, 0}`, `{200000, 200000}`, `{1000000, 0}`. Fresh `IAudioClient` per rung; every attempt recorded in `std::vector<LadderAttempt>`.
- **On-the-fly PCM16 WAV capture buffer:**
  - Single allocation sized for 16-bit output: `capSamples = rate * channels * (seconds + 1)`.
  - Float32 packets convert on the fly via `accumulateFloat32Samples()`; `writeWav()` always writes standard 16-bit `WAVE_FORMAT_PCM` using wide paths (`_wfopen_s`, `_wremove`).
- **Bounded BFS descendant tree:**
  - Single `CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)` snapshot; BFS with visited-PID cycle guard, capped at `64` descendants, leaf exe names only.
- **Unicode-safe bundle creation & atomic summary updates:**
  - `CommandLineToArgvW()` CLI parsing; `GetModuleFileNameW()` for `<exeDir>`.
  - Default base dir `<exeDir>\s2-results`; single fallback to `%USERPROFILE%\Desktop\s2-results` if `<exeDir>` is unwritable when `--out-dir` was omitted; fail closed if `--out-dir` was explicitly given.
  - Always create `<baseDir>\s2-<build>-<YYYYMMDD-HHMMSS>\` (collision-safe `-2`, `-3`, ...) plus `wavs\`.
  - `results.jsonl`: append-only, flushed per line (`_wfsopen` with `_SH_DENYWR`).
  - `summary.md`: written to `summary.md.tmp` then moved atomically via `MoveFileExW(..., MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)` (with brief retry on transient Defender/editor lock).
  - `s2probe.log`: flushed per `logPrintf` call (`vsnprintf` + `va_copy`).
- **Privacy separation:**
  - `consoleOnlyPrintf`: stdout only — window picker (titles) and full absolute bundle path.
  - `logPrintf`: stdout + `s2probe.log` — never receives window titles, usernames, hostnames, or absolute user-profile paths.
- **Interactive `--matrix` UX (default on `argc == 1`):**
  - Canonical 6-app matrix (`chrome`, `electron`, `spotify`, `vlc`, `game_3d`, `java`) + optional custom/retry loop.
  - Numbered window picker with `[R]` refresh, `[M]` manual PID, `[S]` skip, `[Q]` finish early, and immediate post-pick `IsWindow`/`GetWindowThreadProcessId` TOCTOU re-check.
  - Targeted 1-key verification prompt per `PairVerdict` stored in `OperatorCheck`, optional 1-line note, `[T]` retry / `[N]` next.
  - Double-click pause guard: pause `"Press Enter to exit..."` ONLY when stdin is an interactive console AND (`matrixMode` OR `GetConsoleProcessList(pids, 2) == 1`).
- **Existing CLI flags preserved:** `--help`/`-h`, `--list`, `--hwnd`, `--pid`, `--seconds` (default `8`), `--out`, `--matrix`, `--out-dir`.

---

## 6. Quality Gate & Stage 1 Acceptance Criteria

- **Quality gate:** `n/a` (no production code changes; `.claude/repo-config.json` does not configure `.quality_gate.enabled`).
- **Stage 1 verification criteria:**
  1. Native macOS `clang++ -std=c++17 -Wall -Wextra -Werror verdict_test.cc` passes all assertions (10 outcomes, 1024-state exhaustive sweep, float32 math/NaN/quiet-signal, 6 `PairVerdict` arms, RFC-8259 JSON escaping validated via Python `json.loads`, privacy check, 3 Risk 3 summary states).
  2. Static MinGW cross-compile of `s2probe.cpp` (`-Wall -Wextra -Werror -static -static-libgcc -static-libstdc++ -lole32 -lmmdevapi -luser32 -lshell32`) and `verdict_test.cc` succeed with zero warnings.
  3. `x86_64-w64-mingw32-objdump -p s2probe.exe | grep "DLL Name:"` lists only stock Windows 10/11 OS DLLs (zero `libgcc`, `libstdc++`, or `libwinpthread` imports).
  4. `build.cmd` updated with `shell32.lib` for MSVC parity.
  5. Compiled `s2probe.exe` staged in `<out-of-tree-scratch-dir>/` (never committed inside the git checkout).
  6. **Docs to update:** Stage 1 updates `desktop/spikes/s2-windows-loopback/README.md`. Stage 2 updates `docs/adr/0043-per-process-screen-share-audio-capture.md`, `desktop/native/concord-audiocap/napi/addon.cc`, and `desktop/native/concord-audiocap/README.md`, and deletes `desktop/spikes/s2-windows-loopback/`.
