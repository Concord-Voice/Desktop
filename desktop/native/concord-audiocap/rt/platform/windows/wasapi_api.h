#ifndef CONCORD_AUDIOCAP_RT_PLATFORM_WINDOWS_WASAPI_API_H_
#define CONCORD_AUDIOCAP_RT_PLATFORM_WINDOWS_WASAPI_API_H_

// THE SEAM THAT MAKES A WASAPI PROCESS-LOOPBACK BACKEND TESTABLE ON LINUX.
//
// Zero Windows or COM types appear here. Handles are opaque void*, HRESULTs and
// Win32 status codes are u32, and every OS primitive is injected through the
// WasapiApi POD table. Consequently this header -- and loopback_backend.h above
// it, which holds the entire state machine, 4-rung Initialize ladder,
// bidirectional host-subtree exclusion, packet-drain loop, and teardown barrier
// -- compiles and runs on the Linux ASAN/UBSAN/TSAN CI legs via a fake WasapiApi
// in test/windows_loopback_test.cc.
//
// loopback_backend.cc supplies the real Win32/COM/WASAPI implementations and is
// the ONLY file under rt/platform/windows/ that includes Windows headers.
//
// #2161 STRUCTURAL INVARIANT:
// PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE is unrepresentable in this
// seam. activateProcessLoopback() takes a single positive targetPid and ALWAYS
// uses PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE.

#include "../../quantum_header.h"

namespace concord {
namespace audiocap {
namespace rt {
namespace windows {

// Well-known HRESULT / Win32 status codes stored as u32 (AV 209: no bare long).
constexpr u32 kS_Ok                         = 0x00000000u;
constexpr u32 kS_False                      = 0x00000001u;
constexpr u32 kE_AccessDenied               = 0x80070005u;
constexpr u32 kE_InvalidArg                 = 0x80070057u;
constexpr u32 kE_Fail                       = 0x80004005u;
constexpr u32 kAudclntE_DeviceInvalidated   = 0x88890004u;
constexpr u32 kAudclntE_UnsupportedFormat   = 0x88890008u;
constexpr u32 kAudclntE_ServiceNotRunning   = 0x88890010u;
constexpr u32 kAudclntE_BufferSizeError     = 0x88890016u;
constexpr u32 kAudclntE_InvalidDevicePeriod = 0x88890020u;
constexpr u32 kAudclntS_BufferEmpty         = 0x08890001u;

constexpr u32 kStatusActivateTimeout        = 0x00000102u;  // WAIT_TIMEOUT
constexpr u32 kStatusWaitFailed             = 0xFFFFFFFFu;  // WAIT_FAILED

// AUDCLNT_BUFFERFLAGS bit values (from AudioClient.h).
constexpr u32 kBufferFlagDataDiscontinuity  = 0x1u;
constexpr u32 kBufferFlagSilent             = 0x2u;
constexpr u32 kBufferFlagTimestampError     = 0x4u;

/// Which float32 wire format header the Initialize ladder asks WASAPI for.
/// Both encode 48 kHz interleaved binary32 stereo matching rt::acceptsSourceFormat.
enum class FormatEncoding : u8 {
  kFloat32Extensible = 0u,  // WAVE_FORMAT_EXTENSIBLE + KSDATAFORMAT_SUBFORMAT_IEEE_FLOAT
  kFloat32Plain      = 1u,  // WAVE_FORMAT_IEEE_FLOAT (18-byte WAVEFORMATEX, cbSize = 0)
};

/// One rung of the IAudioClient::Initialize ladder. Each rung activates a fresh
/// IAudioClient because GetMixFormat is unsupported on ProcessLoopback clients
/// and a failed Initialize can taint the client instance.
struct InitRung {
  FormatEncoding encoding;
  u32            sampleRate;
  u16            channelCount;
  u64            hnsBufferDuration;  // 100 ns units (0 or 200000 = 20 ms)
  u64            hnsPeriodicity;     // 0 for AUDCLNT_SHAREMODE_SHARED
};

/// Three-state parent resolution over a single process snapshot.
///
/// Windows does NOT reparent orphan processes to PID 1: explorer.exe's parent
/// (userinit.exe) exits at logon, so a two-state lookup that requires climbing
/// to PID <= 1 (as rt/process_tree.h does on Unix) would reject every app
/// launched from Explorer. Separating "pid itself is missing" (kError) from
/// "pid exists and its parent is <= 4, exited, or proven PID-reused via
/// GetProcessTimes" (kChainRoot) lets valid desktop apps pass while still
/// failing closed when the target has exited or a walk exceeds the depth cap.
enum class ParentLookup : u8 {
  kFound     = 0u,  // pid in snapshot; parent in snapshot & creation-time valid -> *outParent set
  kChainRoot = 1u,  // pid in snapshot; parent <= 4, absent, or newer than pid (PID reused)
  kError     = 2u,  // pid absent from snapshot, self-parented, or snapshot invalid
};

/// Result of waiting on {stopEvent, packetEvent, [optional targetProc]} in the
/// worker's capture loop. stopEvent is always index 0 (highest priority).
enum class WakeReason : u8 {
  kStop         = 0u,
  kAudio        = 1u,
  kTargetExited = 2u,
  kTimeout      = 3u,
  kError        = 4u,
};

/// Trampoline payload passed to spawnThread. Owned as a member of LoopbackBackend
/// so spawnThread performs zero heap allocation for thread-start state.
struct ThreadStartBlock {
  void (*entry)(void*) noexcept;
  void* arg;
};

struct WasapiApi {
  // ── Process-tree snapshot & exclusion (JS thread, before spawning worker) ──
  u32          (*currentPid)() noexcept;
  u32          (*openProcessSnapshot)(void** outSnap) noexcept;
  ParentLookup (*lookupParent)(void* snap, u32 pid, u32* outParent) noexcept;
  void         (*closeProcessSnapshot)(void* snap) noexcept;

  // ── Thread & event primitives ──────────────────────────────────────────────
  u32  (*createEvent)(bool manualReset, void** outEvent) noexcept;
  bool (*setEvent)(void* event) noexcept;
  void (*closeHandle)(void* handle) noexcept;
  u32  (*spawnThread)(ThreadStartBlock* block, void** outThread) noexcept;
  /// Bounded wait on an event or thread handle. Returns true iff signaled
  /// before timeoutMs elapsed; false on timeout or wait error.
  bool (*waitSingle)(void* handle, u32 timeoutMs) noexcept;

  // ── Optional target-exit handle (worker thread only) ──────────────────────
  /// Best-effort OpenProcess(SYNCHRONIZE, FALSE, pid). Returns nullptr on
  /// ERROR_ACCESS_DENIED (elevated / PPL / anti-cheat processes); callers
  /// degrade cleanly to 2-handle wait {stopEvent, packetEvent}.
  void* (*openTargetSyncHandle)(u32 pid) noexcept;

  // ── COM MTA & best-effort MMCSS (worker thread only) ──────────────────────
  /// CoInitializeEx(nullptr, COINIT_MULTITHREADED). kS_Ok and kS_False both
  /// represent an initialized MTA apartment (and both owe comUninit()).
  u32   (*comInitMta)() noexcept;
  void  (*comUninit)() noexcept;
  /// Best-effort AvSetMmThreadCharacteristicsW(L"Pro Audio") via dynamic
  /// avrt.dll (LOAD_LIBRARY_SEARCH_SYSTEM32). Returns nullptr when unavailable.
  void* (*enterMmcss)() noexcept;
  void  (*leaveMmcss)(void* mmcssHandle) noexcept;

  // ── WASAPI ProcessLoopback lifecycle (worker thread only) ─────────────────
  /// ActivateAudioInterfaceAsync with VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK and
  /// PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE ONLY. Bounded by
  /// timeoutMs; returns kStatusActivateTimeout on timeout.
  u32  (*activateProcessLoopback)(u32 targetPid, u32 timeoutMs, void** outClient) noexcept;
  u32  (*initializeClient)(void* client, const InitRung& rung) noexcept;
  u32  (*setEventHandle)(void* client, void* packetEvent) noexcept;
  u32  (*getCaptureClient)(void* client, void** outCapture) noexcept;
  u32  (*startClient)(void* client) noexcept;
  u32  (*stopClient)(void* client) noexcept;
  void (*releaseCaptureClient)(void* capture) noexcept;
  void (*releaseAudioClient)(void* client) noexcept;

  // ── Capture loop & packet drain (worker thread only) ──────────────────────
  WakeReason (*waitCaptureEvent)(void* stopEvent, void* packetEvent,
                                 void* targetProc, u32 timeoutMs) noexcept;
  u32 (*getNextPacketSize)(void* capture, u32* outFrames) noexcept;
  u32 (*getBuffer)(void* capture, const u8** outData, u32* outFrames, u32* outFlags) noexcept;
  u32 (*releaseBuffer)(void* capture, u32 framesRead) noexcept;
};

}  // namespace windows
}  // namespace rt
}  // namespace audiocap
}  // namespace concord

#endif  // CONCORD_AUDIOCAP_RT_PLATFORM_WINDOWS_WASAPI_API_H_
