#ifndef CONCORD_AUDIOCAP_RT_PLATFORM_WINDOWS_LOOPBACK_BACKEND_H_
#define CONCORD_AUDIOCAP_RT_PLATFORM_WINDOWS_LOOPBACK_BACKEND_H_

// The Windows ProcessLoopback capture backend's ENTIRE STATE MACHINE,
// header-only and free of any Windows or COM header, so every branch of it runs
// on the Linux ASAN/UBSAN/TSAN CI legs through a fake WasapiApi in
// test/windows_loopback_test.cc. loopback_backend.cc holds only the real Win32
// implementations of WasapiApi, the immortal ActivationHandler, RtlGetVersion,
// and the singleton rt::platformBackend() returns.
//
// JSF++ BINDS HERE WITH ZERO DEVIATIONS (AV 206, 207, 208, 209, 215, 115, 119,
// 142, 189, 197, 201, 20, 22, 24, 25, 1 all hold in full).

#include <atomic>
#include <cstddef>
#include <cstring>

#include "../../capture_backend.h"
#include "../../process_tree.h"
#include "../../quantum_pump.h"
#include "../../sink_gate.h"
#include "loopback_floor.h"
#include "wasapi_api.h"

namespace concord {
namespace audiocap {
namespace rt {
namespace windows {

/// Which stage refused the last start(), paired with failStatus_ (raw HRESULT
/// or Win32 error code) so diagnostics distinguish activation failure, timeout,
/// format rejection, and setup errors while keeping BackendStart closed.
///
/// APPEND ONLY.
enum class StartStage : u32 {
  kNone = 0u,
  kSnapshotProcesses,
  kCreateEvent,
  kSpawnThread,
  kComInit,
  kActivate,
  kActivateTimeout,
  kInitialize,
  kSetEventHandle,
  kGetCaptureClient,
  kStartClient,
};

class LoopbackBackend final : public CaptureBackend {
 public:
  /// Bounded activation wait inside the worker thread. Well inside
  /// audiocapHost.ts's START_ACK_TIMEOUT_MS (10000 ms).
  static constexpr u32 kActivateTimeoutMs    = 3000u;
  /// Outer synchronous start() wait on JS thread for worker setup completion.
  /// Exceeds kActivateTimeoutMs so the worker's own kActivateTimeout completes
  /// cleanly before the outer wait expires.
  static constexpr u32 kStartWaitTimeoutMs   = 4000u;
  /// Bounded stop() join budget. Healthy SetEvent(stopEvent_) wakes the worker
  /// in < 1 ms (~65-80 ms total including teardown.h's ~62 ms settle window);
  /// 80 ms absorbs slow cross-process IAudioClient::Stop() RPCs while keeping
  /// total teardown (~142 ms) inside audiocapHost.ts's STOP_QUIESCE_MS (150 ms).
  static constexpr u32 kBackendQuiesceMs     = 80u;
  /// Bounded capture-loop wait so silent/paused apps still advance
  /// QuantumPump::noteSilenceDeadline without busy-spinning or faulting.
  static constexpr u32 kCaptureWaitTimeoutMs = 1000u;
  /// Hard cap on packets drained per single wake event (bounds stop latency
  /// under bursty delivery).
  static constexpr u32 kMaxPacketsPerWake    = 64u;
  /// Hard cap on frames in a single WASAPI packet (1 full second at 48 kHz;
  /// normal packets are 480 frames / 10 ms). Prevents a malformed driver
  /// packet (especially with AUDCLNT_BUFFERFLAGS_SILENT) from pinning gate_.
  static constexpr u32 kMaxPacketFrames      = kSampleRate;
  /// Windows System Idle (0) and System (4) pseudo-PIDs (plus 1-3, never real
  /// user processes). Refused before any process-snapshot or COM call.
  static constexpr u32 kMinUserPid           = 5u;

  /// `majorVersion` and `buildNumber` are INJECTED from RtlGetVersion rather
  /// than read here, so the below-floor arm is provable on Linux without a
  /// Windows 10 machine.
  LoopbackBackend(const WasapiApi& wasapi, u32 majorVersion, u32 buildNumber) noexcept
      : wasapi_(wasapi),
        aboveFloor_(meetsLoopbackFloor(majorVersion, buildNumber)),
        host_({nullptr, nullptr, nullptr, nullptr}),
        gate_(),
        pump_(nullptr),
        stopRequested_(false),
        quiesceProved_(false),
        destroyFailures_(0u),
        failStage_(static_cast<u32>(StartStage::kNone)),
        failStatus_(kS_Ok),
        startResult_(static_cast<u8>(BackendStart::kDeviceError)),
        targetPid_(0u),
        launch_({nullptr, nullptr}),
        running_(false),
        armed_(false),
        spent_(false),
        abandoned_(false),
        thread_(nullptr),
        stopEvent_(nullptr),
        startDoneEvent_(nullptr),
        targetProc_(nullptr),
        zeroFrames_() {
    std::memset(zeroFrames_, 0, sizeof(zeroFrames_));
  }

  /// Product OS floor (>= 10.0.20348, ADR-0043 § D4). platformBackend() checks
  /// this and returns nullptr below the floor.
  bool availableForThisOs() const noexcept { return aboveFloor_; }

  BackendStart start(const CaptureTarget& target, QuantumPump& sink,
                     const HostServices& host) noexcept override {
    if (!aboveFloor_) { return BackendStart::kUnsupportedOs; }
    if (running_)     { return BackendStart::kAlreadyRunning; }
    // One capture per process/instance: teardown() permanently closes gate_.
    if (spent_)       { return BackendStart::kAlreadyRunning; }

    // Pre-OS target admission. Refused BEFORE any snapshot, event, thread, or
    // COM call, leaving spent_ = false so a caller with a bad target does not
    // poison this instance.
    //
    // Windows WASAPI ProcessLoopback only offers single-root tree mode
    // (INCLUDE_TARGET_PROCESS_TREE); refusing kSystemMix, pidCount != 1, and
    // !allowDescendants prevents silent capture widening (#2161).
    if (target.scope != CaptureScope::kProcessList) { return BackendStart::kNoTarget; }
    if (target.pidCount != 1u)                      { return BackendStart::kNoTarget; }
    if (!target.allowDescendants)                   { return BackendStart::kNoTarget; }
    const u32 targetPid = target.pids[0];
    if (targetPid < kMinUserPid)                    { return BackendStart::kNoTarget; }

    // Bidirectional host-subtree exclusion (ADR-0043 § Windows parity).
    // Pins targetPid's EPROCESS with a best-effort SYNCHRONIZE handle BEFORE
    // taking the snapshot so the kernel cannot recycle the PID across the
    // validation -> ActivateAudioInterfaceAsync window (CWE-367).
    void* pinnedTargetProc = nullptr;
    const BackendStart validated = validateTarget(targetPid, &pinnedTargetProc);
    if (validated != BackendStart::kOk) {
      if (pinnedTargetProc != nullptr && wasapi_.closeHandle != nullptr) {
        wasapi_.closeHandle(pinnedTargetProc);
      }
      return validated;
    }

    // Verify required WasapiApi hooks before creating any OS resource.
    if (!apiComplete()) {
      if (pinnedTargetProc != nullptr && wasapi_.closeHandle != nullptr) {
        wasapi_.closeHandle(pinnedTargetProc);
      }
      return recordFail(StartStage::kCreateEvent, kE_InvalidArg);
    }

    // Create JS/worker coordination events (manual-reset so signals are never lost).
    {
      const u32 st = wasapi_.createEvent(true, &stopEvent_);
      if (st != kS_Ok || stopEvent_ == nullptr) {
        if (stopEvent_ != nullptr) { wasapi_.closeHandle(stopEvent_); stopEvent_ = nullptr; }
        if (pinnedTargetProc != nullptr) { wasapi_.closeHandle(pinnedTargetProc); }
        return recordFail(StartStage::kCreateEvent, st != kS_Ok ? st : kE_Fail);
      }
    }
    {
      const u32 st = wasapi_.createEvent(true, &startDoneEvent_);
      if (st != kS_Ok || startDoneEvent_ == nullptr) {
        if (startDoneEvent_ != nullptr) {
          wasapi_.closeHandle(startDoneEvent_);
          startDoneEvent_ = nullptr;
        }
        wasapi_.closeHandle(stopEvent_);
        stopEvent_ = nullptr;
        if (pinnedTargetProc != nullptr) { wasapi_.closeHandle(pinnedTargetProc); }
        return recordFail(StartStage::kCreateEvent, st != kS_Ok ? st : kE_Fail);
      }
    }

    // Publish shared read-only / atomic state BEFORE spawning the MTA worker.
    host_       = host;
    targetPid_  = targetPid;
    targetProc_ = pinnedTargetProc;
    stopRequested_.store(false, std::memory_order_release);
    startResult_.store(static_cast<u8>(BackendStart::kDeviceError),
                       std::memory_order_release);
    pump_.store(&sink, std::memory_order_release);
    launch_.entry = &LoopbackBackend::workerEntry;
    launch_.arg   = this;
    armed_        = true;

    {
      const u32 st = wasapi_.spawnThread(&launch_, &thread_);
      if (st != kS_Ok || thread_ == nullptr) {
        // Worker never launched, so start() still owns targetProc_.
        if (targetProc_ != nullptr) {
          wasapi_.closeHandle(targetProc_);
          targetProc_ = nullptr;
        }
        teardown();
        return recordFail(StartStage::kSpawnThread, st != kS_Ok ? st : kE_Fail);
      }
    }

    // Wait bounded for the worker's COM init + Activate + Initialize + Start.
    const bool signaled = wasapi_.waitSingle(startDoneEvent_, kStartWaitTimeoutMs);
    if (!signaled) {
      // Worker is wedged during startup (e.g. hung ActivateAudioInterfaceAsync).
      // Latch stopRequested_ first so a racing worker does not clobber the
      // timeout stage/status, then teardown() closes the gate, signals
      // stopEvent_, and either joins cleanly or abandons live handles safely (Q5).
      stopRequested_.store(true, std::memory_order_release);
      (void)recordFail(StartStage::kActivateTimeout, kStatusActivateTimeout);
      teardown();
      return BackendStart::kDeviceError;
    }

    const BackendStart res =
        static_cast<BackendStart>(startResult_.load(std::memory_order_acquire));
    if (res != BackendStart::kOk) {
      // Worker recorded failStage_ / failStatus_ before signaling startDoneEvent_.
      teardown();
      return res;
    }

    running_ = true;
    return BackendStart::kOk;
  }

  /// Synchronous, bounded, idempotent teardown. Mirrors TapBackend::stop().
  void stop() noexcept override { teardown(); }

  /// Live-readable from JS thread (1 s fault-watch poll in audiocapChild.ts)
  /// concurrently with the MTA worker thread. All three fields are atomic.
  bool quiesceProved() const noexcept override {
    return quiesceProved_.load(std::memory_order_acquire);
  }

  u32 destroyFailures() const noexcept override {
    return destroyFailures_.load(std::memory_order_acquire);
  }

  u32 lastDeviceStatus() const noexcept override {
    return failStatus_.load(std::memory_order_acquire);
  }

  StartStage failStage() const noexcept {
    return static_cast<StartStage>(failStage_.load(std::memory_order_acquire));
  }

 private:
  static constexpr u32 kInitLadderCount = 4u;

  static u64 framesToNs(u32 frames) noexcept {
    return (static_cast<u64>(frames) * 1000000000ull) / static_cast<u64>(kSampleRate);
  }

  static bool isRetryableInitError(u32 hr) noexcept {
    return hr == kAudclntE_UnsupportedFormat ||
           hr == kE_InvalidArg ||
           hr == kAudclntE_InvalidDevicePeriod ||
           hr == kAudclntE_BufferSizeError;
  }

  bool apiComplete() const noexcept {
    return wasapi_.createEvent != nullptr &&
           wasapi_.setEvent != nullptr &&
           wasapi_.closeHandle != nullptr &&
           wasapi_.spawnThread != nullptr &&
           wasapi_.waitSingle != nullptr &&
           wasapi_.comInitMta != nullptr &&
           wasapi_.comUninit != nullptr &&
           wasapi_.activateProcessLoopback != nullptr &&
           wasapi_.initializeClient != nullptr &&
           wasapi_.setEventHandle != nullptr &&
           wasapi_.getCaptureClient != nullptr &&
           wasapi_.startClient != nullptr &&
           wasapi_.stopClient != nullptr &&
           wasapi_.releaseCaptureClient != nullptr &&
           wasapi_.releaseAudioClient != nullptr &&
           wasapi_.waitCaptureEvent != nullptr &&
           wasapi_.getNextPacketSize != nullptr &&
           wasapi_.getBuffer != nullptr &&
           wasapi_.releaseBuffer != nullptr;
  }

  BackendStart recordFail(StartStage stage, u32 status) noexcept {
    failStatus_.store(status, std::memory_order_relaxed);
    failStage_.store(static_cast<u32>(stage), std::memory_order_release);
    return BackendStart::kDeviceError;
  }

  void recordStageStatus(StartStage stage, u32 status) noexcept {
    failStatus_.store(status, std::memory_order_relaxed);
    failStage_.store(static_cast<u32>(stage), std::memory_order_release);
  }

  void bumpDestroyFailure() noexcept {
    u32 current = destroyFailures_.load(std::memory_order_relaxed);
    while (current != 0xFFFFFFFFu) {
      if (destroyFailures_.compare_exchange_weak(
              current, current + 1u,
              std::memory_order_acq_rel, std::memory_order_relaxed)) {
        return;
      }
    }
  }

  /// Walk `startPid`'s ancestry up to kMaxAncestorDepth hops using the single
  /// snapshot. Returns true iff the chain terminates cleanly at kChainRoot
  /// without ever visiting `forbiddenA` or `forbiddenB`. Fails closed on
  /// kError, self-loop, or depth overflow.
  bool chainClearOf(void* snap, u32 startPid, u32 forbiddenA, u32 forbiddenB) const noexcept {
    u32 current = startPid;
    for (u32 hop = 0u; hop <= kMaxAncestorDepth; ++hop) {
      if (current == forbiddenA || current == forbiddenB) { return false; }
      if (current < kMinUserPid) { return true; }
      u32 parent = 0u;
      const ParentLookup res = wasapi_.lookupParent(snap, current, &parent);
      if (res == ParentLookup::kChainRoot) { return true; }
      if (res != ParentLookup::kFound)     { return false; }
      if (parent == current)               { return false; }
      current = parent;
    }
    return false;
  }

  /// Bidirectional host-subtree exclusion (ADR-0043 § Windows parity):
  ///   1. Refuse if targetPid == selfPid or targetPid == hostRootPid.
  ///   2. Refuse if targetPid descends from hostRootPid or selfPid (Concord's
  ///      own window or any helper Concord spawned).
  ///   3. Refuse if hostRootPid descends from targetPid (e.g. sharing
  ///      explorer.exe or a launching terminal whose tree contains Concord —
  ///      INCLUDE_TARGET_PROCESS_TREE cannot exclude a child subtree).
  /// Sibling apps launched by explorer.exe pass because explorer.exe's parent
  /// (userinit.exe) has exited (kChainRoot) without matching either PID.
  BackendStart validateTarget(u32 targetPid, void** outTargetProc) noexcept {
    *outTargetProc = nullptr;
    if (wasapi_.currentPid == nullptr ||
        wasapi_.openProcessSnapshot == nullptr ||
        wasapi_.lookupParent == nullptr ||
        wasapi_.closeProcessSnapshot == nullptr) {
      return recordFail(StartStage::kSnapshotProcesses, kE_InvalidArg);
    }

    const u32 selfPid = wasapi_.currentPid();
    if (selfPid < kMinUserPid || targetPid == selfPid) {
      return BackendStart::kNoTarget;
    }

    // Best-effort SYNCHRONIZE pin opened BEFORE the snapshot so the kernel
    // keeps the EPROCESS alive in PspCidTable and prevents PID recycling
    // between snapshot validation and ActivateAudioInterfaceAsync.
    // nullptr (e.g. ERROR_ACCESS_DENIED on elevated anti-cheat games) degrades
    // cleanly to 2-handle wait without refusing capture.
    void* targetProc = nullptr;
    if (wasapi_.openTargetSyncHandle != nullptr && wasapi_.closeHandle != nullptr) {
      targetProc = wasapi_.openTargetSyncHandle(targetPid);
    }

    void* snap = nullptr;
    const u32 snapSt = wasapi_.openProcessSnapshot(&snap);
    if (snapSt != kS_Ok || snap == nullptr) {
      if (snap != nullptr) { wasapi_.closeProcessSnapshot(snap); }
      if (targetProc != nullptr) { wasapi_.closeHandle(targetProc); }
      return recordFail(StartStage::kSnapshotProcesses,
                        snapSt != kS_Ok ? snapSt : kE_Fail);
    }

    // This backend executes inside Electron's utilityProcess capture child
    // (selfPid = audiocapChild), whose parent (hostRootPid) is Electron main.
    // An exited launcher/updater only makes parent(hostRootPid) return
    // kChainRoot, which chainClearOf(snap, hostRootPid, ...) admits. If
    // lookupParent(selfPid) is not kFound, Electron main itself is gone or
    // unknown; fail closed rather than falling back to selfPid-only, matching
    // macOS tap_backend.mm + process_tree.h ("host unknown: capture nothing")
    // so sibling Concord renderer/audio processes can never be captured.
    u32 hostRootPid = 0u;
    const ParentLookup hostRes = wasapi_.lookupParent(snap, selfPid, &hostRootPid);
    BackendStart verdict = BackendStart::kNoTarget;
    if (hostRes == ParentLookup::kFound &&
        hostRootPid >= kMinUserPid &&
        hostRootPid != selfPid &&
        targetPid != hostRootPid) {
      const bool targetOutsideHost = chainClearOf(snap, targetPid, hostRootPid, selfPid);
      const bool hostOutsideTarget = chainClearOf(snap, hostRootPid, targetPid, selfPid);
      if (targetOutsideHost && hostOutsideTarget) {
        // If we hold a SYNCHRONIZE handle and it is already signaled, the
        // target exited before or during validation; fail closed.
        if (targetProc != nullptr && wasapi_.waitSingle != nullptr &&
            wasapi_.waitSingle(targetProc, 0u)) {
          verdict = BackendStart::kNoTarget;
        } else {
          verdict = BackendStart::kOk;
        }
      }
    }

    wasapi_.closeProcessSnapshot(snap);
    if (verdict == BackendStart::kOk) {
      *outTargetProc = targetProc;
    } else if (targetProc != nullptr) {
      wasapi_.closeHandle(targetProc);
    }
    return verdict;
  }

  static void workerEntry(void* arg) noexcept {
    LoopbackBackend* self = static_cast<LoopbackBackend*>(arg);
    if (self == nullptr) { return; }
    self->runWorker();
  }

  /// Activates a fresh IAudioClient per rung across the 4 float32 48 kHz stereo
  /// rungs (Rung 0 = S2-measured Rung 1). On kOk, *outClient holds the
  /// initialized IAudioClient.
  BackendStart activateAndInit(void** outClient) noexcept {
    static_assert(kSampleRate == 48000u && kChannels == 2u,
                  "Windows loopback rungs match QuantumPump's 48 kHz stereo float32 contract");
    *outClient = nullptr;
    const InitRung rungs[kInitLadderCount] = {
      {FormatEncoding::kFloat32Extensible, kSampleRate, kChannels, 0ull,      0ull},
      {FormatEncoding::kFloat32Plain,      kSampleRate, kChannels, 0ull,      0ull},
      {FormatEncoding::kFloat32Extensible, kSampleRate, kChannels, 200000ull, 0ull},
      {FormatEncoding::kFloat32Plain,      kSampleRate, kChannels, 200000ull, 0ull},
    };

    // Bound cumulative activation wait across all 4 rungs to kActivateTimeoutMs
    // so slow multi-rung retries cannot overrun kStartWaitTimeoutMs (4000 ms).
    const u64 budgetStartNs = (host_.nowNs != nullptr) ? host_.nowNs() : 0ull;
    const u64 budgetNs      = static_cast<u64>(kActivateTimeoutMs) * 1000000ull;

    u32 lastInitHr = kAudclntE_UnsupportedFormat;
    for (u32 i = 0u; i < kInitLadderCount; ++i) {
      if (stopRequested_.load(std::memory_order_acquire)) {
        // Do not overwrite failStage_/failStatus_ already set by start() timeout.
        return BackendStart::kDeviceError;
      }

      u32 rungTimeoutMs = kActivateTimeoutMs;
      if (i > 0u && host_.nowNs != nullptr) {
        const u64 now = host_.nowNs();
        if (now >= budgetStartNs) {
          const u64 elapsedNs = now - budgetStartNs;
          if (elapsedNs >= budgetNs) {
            recordStageStatus(StartStage::kActivateTimeout, kStatusActivateTimeout);
            return BackendStart::kDeviceError;
          }
          const u64 remMs = (budgetNs - elapsedNs) / 1000000ull;
          rungTimeoutMs = (remMs == 0ull) ? 1u : static_cast<u32>(remMs);
          if (rungTimeoutMs > kActivateTimeoutMs) {
            rungTimeoutMs = kActivateTimeoutMs;
          }
        }
      }

      void* client = nullptr;
      const u32 actHr = wasapi_.activateProcessLoopback(
          targetPid_, rungTimeoutMs, &client);
      if (stopRequested_.load(std::memory_order_acquire)) {
        if (client != nullptr) { wasapi_.releaseAudioClient(client); }
        return BackendStart::kDeviceError;
      }
      if (actHr != kS_Ok || client == nullptr) {
        if (client != nullptr) { wasapi_.releaseAudioClient(client); }
        if (actHr == kE_AccessDenied) {
          recordStageStatus(StartStage::kActivate, actHr);
          return BackendStart::kPermissionDenied;
        }
        if (actHr == kStatusActivateTimeout) {
          recordStageStatus(StartStage::kActivateTimeout, actHr);
          return BackendStart::kDeviceError;
        }
        recordStageStatus(StartStage::kActivate, actHr != kS_Ok ? actHr : kE_Fail);
        return BackendStart::kDeviceError;
      }

      const u32 initHr = wasapi_.initializeClient(client, rungs[i]);
      if (stopRequested_.load(std::memory_order_acquire)) {
        wasapi_.releaseAudioClient(client);
        return BackendStart::kDeviceError;
      }
      if (initHr == kS_Ok) {
        *outClient = client;
        return BackendStart::kOk;
      }

      wasapi_.releaseAudioClient(client);
      if (initHr == kE_AccessDenied) {
        recordStageStatus(StartStage::kInitialize, initHr);
        return BackendStart::kPermissionDenied;
      }
      if (!isRetryableInitError(initHr)) {
        recordStageStatus(StartStage::kInitialize, initHr);
        return BackendStart::kDeviceError;
      }
      lastInitHr = initHr;
    }

    recordStageStatus(StartStage::kInitialize, lastInitHr);
    return BackendStart::kUnsupportedFormat;
  }

  void latchPumpFault(PumpFault reason) noexcept {
    if (!gate_.tryEnter()) { return; }
    QuantumPump* pump = pump_.load(std::memory_order_acquire);
    if (pump != nullptr) {
      pump->fault(reason);
    }
    gate_.leave();
  }

  void submitSilentFrames(QuantumPump& pump, u32 totalFrames, u64 baseStampNs) const noexcept {
    const u8* planes[1] = {zeroFrames_};
    u32 done = 0u;
    while (done < totalFrames) {
      if (stopRequested_.load(std::memory_order_acquire) || gate_.closed()) {
        break;
      }
      u32 chunk = totalFrames - done;
      if (chunk > static_cast<u32>(kFrameCount)) {
        chunk = static_cast<u32>(kFrameCount);
      }
      (void)pump.submit(planes, kChannels, true, chunk,
                        baseStampNs + framesToNs(done));
      done = done + chunk;
    }
  }

  void advanceSilenceDeadline() noexcept {
    if (!gate_.tryEnter()) { return; }
    QuantumPump* pump = pump_.load(std::memory_order_acquire);
    if (pump != nullptr) {
      const u64 stamp = (host_.nowNs != nullptr) ? host_.nowNs() : 0ull;
      pump->noteSilenceDeadline(stamp);
    }
    gate_.leave();
  }

  /// Drains up to kMaxPacketsPerWake queued WASAPI packets. Returns false if a
  /// fatal WASAPI error occurred (after latching PumpFault::kDeviceLost).
  bool drainPackets(void* capture, u64* nextFrameStampNs) noexcept {
    for (u32 pkt = 0u; pkt < kMaxPacketsPerWake; ++pkt) {
      if (stopRequested_.load(std::memory_order_acquire) || gate_.closed()) {
        return true;
      }

      u32 nextFrames = 0u;
      const u32 peekHr = wasapi_.getNextPacketSize(capture, &nextFrames);
      if (peekHr != kS_Ok) {
        latchPumpFault(PumpFault::kDeviceLost);
        return false;
      }
      if (nextFrames == 0u) {
        if (pkt == 0u) { advanceSilenceDeadline(); }
        return true;
      }

      const u8* data   = nullptr;
      u32       frames = 0u;
      u32       flags  = 0u;
      const u32 getHr  = wasapi_.getBuffer(capture, &data, &frames, &flags);
      if (getHr == kAudclntS_BufferEmpty) {
        if (pkt == 0u) { advanceSilenceDeadline(); }
        return true;
      }
      if (getHr != kS_Ok) {
        latchPumpFault(PumpFault::kDeviceLost);
        return false;
      }

      const bool oversize = (frames > kMaxPacketFrames);
      const u64  now      = (host_.nowNs != nullptr) ? host_.nowNs() : 0ull;
      // Keep emitted quantum timestamps strictly monotonic across queued
      // multi-packet bursts while tracking host_.nowNs() in steady state.
      const u64  stamp    = (now >= *nextFrameStampNs) ? now : *nextFrameStampNs;
      bool       submittedFrames = false;
      if (!oversize && gate_.tryEnter()) {
        QuantumPump* pump = pump_.load(std::memory_order_acquire);
        if (pump != nullptr) {
          pump->noteCallback();
          if (frames == 0u) {
            pump->noteSilenceDeadline(stamp);
          } else if ((flags & kBufferFlagSilent) != 0u) {
            // MSDN: when AUDCLNT_BUFFERFLAGS_SILENT is set, pData may hold
            // uninitialized bytes or nullptr; never read pData.
            submitSilentFrames(*pump, frames, stamp);
            submittedFrames = true;
          } else if (data == nullptr) {
            (void)pump->submit(nullptr, 0u, true, 0u, stamp);
          } else {
            const u8* planes[1] = {data};
            (void)pump->submit(planes, kChannels, true, frames, stamp);
            submittedFrames = true;
          }
        }
        gate_.leave();
      }
      if (submittedFrames) {
        *nextFrameStampNs = stamp + framesToNs(frames);
      }

      const u32 relHr = wasapi_.releaseBuffer(capture, frames);
      if (oversize || relHr != kS_Ok) {
        latchPumpFault(PumpFault::kDeviceLost);
        return false;
      }
    }
    return true;
  }

  /// Dedicated MTA worker thread body. Owns COM apartment, MMCSS, IAudioClient,
  /// IAudioCaptureClient, packetEvent, and optional pinned targetProc handle
  /// end-to-end (closing targetProc on every exit path, including COM init failure).
  void runWorker() noexcept {
    void* mmcss       = nullptr;
    void* client      = nullptr;
    void* capture     = nullptr;
    void* packetEvent = nullptr;
    void* targetProc  = targetProc_;
    bool  comInited   = false;
    bool  started     = false;

    BackendStart res = BackendStart::kDeviceError;
    const u32 comHr = wasapi_.comInitMta();
    if (comHr != kS_Ok && comHr != kS_False) {
      if (!stopRequested_.load(std::memory_order_acquire)) {
        recordStageStatus(StartStage::kComInit, comHr);
      }
      startResult_.store(static_cast<u8>(BackendStart::kDeviceError),
                         std::memory_order_release);
      (void)wasapi_.setEvent(startDoneEvent_);
      if (targetProc != nullptr) { wasapi_.closeHandle(targetProc); }
      return;
    }
    comInited = true;

    if (wasapi_.enterMmcss != nullptr) {
      mmcss = wasapi_.enterMmcss();
    }

    res = activateAndInit(&client);
    if (res == BackendStart::kOk && !stopRequested_.load(std::memory_order_acquire)) {
      const u32 evHr = wasapi_.createEvent(false, &packetEvent);
      if (evHr != kS_Ok || packetEvent == nullptr) {
        if (!stopRequested_.load(std::memory_order_acquire)) {
          recordStageStatus(StartStage::kCreateEvent, evHr != kS_Ok ? evHr : kE_Fail);
        }
        res = BackendStart::kDeviceError;
      }
    }
    if (res == BackendStart::kOk && !stopRequested_.load(std::memory_order_acquire)) {
      const u32 setHr = wasapi_.setEventHandle(client, packetEvent);
      if (setHr != kS_Ok) {
        if (!stopRequested_.load(std::memory_order_acquire)) {
          recordStageStatus(StartStage::kSetEventHandle, setHr);
        }
        res = BackendStart::kDeviceError;
      }
    }
    if (res == BackendStart::kOk && !stopRequested_.load(std::memory_order_acquire)) {
      const u32 capHr = wasapi_.getCaptureClient(client, &capture);
      if (capHr != kS_Ok || capture == nullptr) {
        if (!stopRequested_.load(std::memory_order_acquire)) {
          recordStageStatus(StartStage::kGetCaptureClient,
                            capHr != kS_Ok ? capHr : kE_Fail);
        }
        res = BackendStart::kDeviceError;
      }
    }
    if (res == BackendStart::kOk && !stopRequested_.load(std::memory_order_acquire)) {
      const u32 stHr = wasapi_.startClient(client);
      if (stHr != kS_Ok) {
        if (!stopRequested_.load(std::memory_order_acquire)) {
          recordStageStatus(StartStage::kStartClient, stHr);
        }
        res = BackendStart::kDeviceError;
      } else {
        started = true;
      }
    }
    if (stopRequested_.load(std::memory_order_acquire)) {
      res = BackendStart::kDeviceError;
    }

    // Publish start verdict and wake JS thread's start().
    startResult_.store(static_cast<u8>(res), std::memory_order_release);
    (void)wasapi_.setEvent(startDoneEvent_);

    // Steady-state capture drain loop (zero allocations).
    if (res == BackendStart::kOk) {
      u64 nextFrameStampNs = 0ull;
      while (!stopRequested_.load(std::memory_order_acquire) && !gate_.closed()) {
        const WakeReason wake = wasapi_.waitCaptureEvent(
            stopEvent_, packetEvent, targetProc, kCaptureWaitTimeoutMs);
        if (wake == WakeReason::kStop) { break; }
        if (wake == WakeReason::kTargetExited || wake == WakeReason::kError) {
          latchPumpFault(PumpFault::kDeviceLost);
          break;
        }
        if (wake == WakeReason::kTimeout) {
          advanceSilenceDeadline();
          continue;
        }
        if (!drainPackets(capture, &nextFrameStampNs)) { break; }
      }
    }

    // Unconditional COM / Win32 cleanup on the owning MTA thread.
    // IAudioClient::Stop() returns S_OK when stopping a running stream or
    // S_FALSE if the audio engine already stopped it; only FAILED codes count.
    if (started && client != nullptr) {
      const u32 stopHr = wasapi_.stopClient(client);
      if (stopHr != kS_Ok && stopHr != kS_False) {
        bumpDestroyFailure();
      }
    }
    if (capture != nullptr)     { wasapi_.releaseCaptureClient(capture); }
    if (client != nullptr)      { wasapi_.releaseAudioClient(client); }
    if (targetProc != nullptr)  { wasapi_.closeHandle(targetProc); }
    if (packetEvent != nullptr) { wasapi_.closeHandle(packetEvent); }
    if (mmcss != nullptr && wasapi_.leaveMmcss != nullptr) {
      wasapi_.leaveMmcss(mmcss);
    }
    if (comInited) { wasapi_.comUninit(); }
  }

  /// Q5-safe idempotent teardown barrier.
  ///
  /// Called from stop() AND every post-spawn failed-start arm. Never closes
  /// thread_, stopEvent_, or startDoneEvent_ unless waitSingle(thread_) proves
  /// the worker has exited; on timeout, sets abandoned_ = true and leaves live
  /// handles open so a wedged worker cannot hit invalid-handle UB before main
  /// reaps the utility process.
  void teardown() noexcept {
    if (abandoned_) { return; }
    if (!armed_ && !running_ && thread_ == nullptr &&
        stopEvent_ == nullptr && startDoneEvent_ == nullptr) {
      return;
    }

    running_ = false;
    spent_   = true;
    armed_   = false;

    // 1. Close gate FIRST so no further packet enters pump_.
    gate_.close();

    // 2. Wake the worker (manual-reset event; stays signaled permanently).
    stopRequested_.store(true, std::memory_order_release);
    if (stopEvent_ != nullptr) {
      (void)wasapi_.setEvent(stopEvent_);
    }

    // 3. Bounded join on the worker thread.
    bool workerExited = true;
    if (thread_ != nullptr) {
      workerExited = wasapi_.waitSingle(thread_, kBackendQuiesceMs);
    }

    if (workerExited) {
      if (thread_ != nullptr)         { wasapi_.closeHandle(thread_);         thread_         = nullptr; }
      if (startDoneEvent_ != nullptr) { wasapi_.closeHandle(startDoneEvent_); startDoneEvent_ = nullptr; }
      if (stopEvent_ != nullptr)      { wasapi_.closeHandle(stopEvent_);      stopEvent_      = nullptr; }
      quiesceProved_.store(gate_.quiesced(), std::memory_order_release);
    } else {
      abandoned_ = true;
      quiesceProved_.store(false, std::memory_order_release);
      bumpDestroyFailure();
      // Deliberately do NOT close thread_, startDoneEvent_, or stopEvent_:
      // the live worker may still wait on or signal them until child exit.
    }

    pump_.store(nullptr, std::memory_order_release);
  }

  WasapiApi               wasapi_;
  const bool              aboveFloor_;
  HostServices            host_;
  SinkGate                gate_;
  std::atomic<QuantumPump*> pump_;
  std::atomic<bool>       stopRequested_;
  std::atomic<bool>       quiesceProved_;
  std::atomic<u32>        destroyFailures_;
  std::atomic<u32>        failStage_;
  std::atomic<u32>        failStatus_;
  std::atomic<u8>         startResult_;
  u32                     targetPid_;
  ThreadStartBlock        launch_;

  // JS-thread-only control state.
  bool                    running_;
  bool                    armed_;
  bool                    spent_;
  bool                    abandoned_;
  void*                   thread_;
  void*                   stopEvent_;
  void*                   startDoneEvent_;
  // Pinned SYNCHRONIZE handle transferred from start() to runWorker() on spawn.
  void*                   targetProc_;

  // Fixed zero buffer for AUDCLNT_BUFFERFLAGS_SILENT synthesis (3840 bytes,
  // zero-initialized once at construction, never modified).
  u8                      zeroFrames_[kSampleBytes];
};

}  // namespace windows
}  // namespace rt
}  // namespace audiocap
}  // namespace concord

#endif  // CONCORD_AUDIOCAP_RT_PLATFORM_WINDOWS_LOOPBACK_BACKEND_H_
