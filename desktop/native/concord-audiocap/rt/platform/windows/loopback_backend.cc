// THE ONLY FILE UNDER rt/platform/windows/ THAT NAMES WIN32, COM, OR WASAPI.
//
// Everything above it -- floor gating, refusal ordering, bidirectional
// host-subtree exclusion, the 4-rung float32 Initialize ladder, silent-packet
// synthesis, packet drain, and the bounded teardown barrier -- lives in
// loopback_backend.h and runs on the Linux ASAN/UBSAN/TSAN CI legs through a
// fake WasapiApi in test/windows_loopback_test.cc.
//
// Named JSF++ deviations (pre-approved 2026-12-06 in
// .claude/rules/domains/native-audio.md and ADR-0043 § D3):
//   - AV 206: Win32/COM start/teardown calls allocate internally inside OS
//     DLLs; zero new/delete/malloc/free in this file, and zero allocation in
//     the steady-state capture drain loop.
//   - AV 207: File-scope/function-local static immortal ActivationHandler and
//     cached avrt.dll MMCSS entry points (all cross-thread state is atomic).
// AV 208, AV 209, and AV 215 hold in full with no deviation.

#ifndef WIN32_LEAN_AND_MEAN
#  define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#  define NOMINMAX
#endif
#include <windows.h>
#include <audioclient.h>
#include <mmdeviceapi.h>
#include <mmreg.h>
#include <objbase.h>
#include <tlhelp32.h>

#include <atomic>
#include <cstddef>
#include <cstring>

#include "loopback_backend.h"

namespace concord {
namespace audiocap {
namespace rt {
namespace windows {
namespace {

// ---------------------------------------------------------------------------
// Local ProcessLoopback ABI definitions & GUIDs (no <audioclientactivationparams.h>,
// no <ksmedia.h>, no <initguid.h>, no -luuid.lib). Proven across MSVC and MinGW
// during Spike S2 (ADR-0043 § D4).
// ---------------------------------------------------------------------------

constexpr wchar_t kVirtualAudioDeviceProcessLoopback[] = L"VAD\\Process_Loopback";
constexpr DWORD kAudioClientActivationTypeProcessLoopback = 1u;
// PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE (1) is DELIBERATELY
// UNDECLARED anywhere in rt/platform/windows/ (#2161 invariant).
constexpr DWORD kProcessLoopbackModeIncludeTargetProcessTree = 0u;
constexpr DWORD kSpeakerStereoMask = 0x00000003u;  // SPEAKER_FRONT_LEFT | SPEAKER_FRONT_RIGHT
constexpr u32   kMaxSnapshotWalk   = 65536u;

struct LocalProcessLoopbackParams {
  DWORD targetProcessId;
  DWORD processLoopbackMode;
};

struct LocalAudioClientActivationParams {
  DWORD activationType;
  union {
    LocalProcessLoopbackParams processLoopbackParams;
  };
};

static_assert(sizeof(LocalProcessLoopbackParams) == 8u,
              "AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS ABI size");
static_assert(sizeof(LocalAudioClientActivationParams) == 12u,
              "AUDIOCLIENT_ACTIVATION_PARAMS ABI size");
static_assert(offsetof(LocalAudioClientActivationParams, processLoopbackParams) == 4u,
              "AUDIOCLIENT_ACTIVATION_PARAMS union offset");
static_assert(sizeof(WAVEFORMATEX) == 18u, "WAVEFORMATEX ABI size");
static_assert(sizeof(WAVEFORMATEXTENSIBLE) == 40u, "WAVEFORMATEXTENSIBLE ABI size");

constexpr GUID kIidIUnknown = {
    0x00000000u, 0x0000u, 0x0000u,
    {0xC0u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x46u}};
constexpr GUID kIidIAgileObject = {
    0x94EA2B94u, 0xE9CCu, 0x49E0u,
    {0xC0u, 0xFFu, 0xEEu, 0x64u, 0xCAu, 0x8Fu, 0x5Bu, 0x90u}};
constexpr GUID kIidIActivateAudioInterfaceCompletionHandler = {
    0x41D949ABu, 0x9862u, 0x444Au,
    {0x80u, 0xF6u, 0xC2u, 0x61u, 0x33u, 0x4Du, 0xA5u, 0xEBu}};
constexpr GUID kIidIAudioClient = {
    0x1CB9AD4Cu, 0xDBFAu, 0x4C32u,
    {0xB1u, 0x78u, 0xC2u, 0xF5u, 0x68u, 0xA7u, 0x03u, 0xB2u}};
constexpr GUID kIidIAudioCaptureClient = {
    0xC8ADBD64u, 0xE71Eu, 0x48A0u,
    {0xA4u, 0xDEu, 0x18u, 0x5Cu, 0x39u, 0x5Cu, 0xD3u, 0x17u}};
constexpr GUID kSubformatIeeeFloat = {
    0x00000003u, 0x0000u, 0x0010u,
    {0x80u, 0x00u, 0x00u, 0xAAu, 0x00u, 0x38u, 0x9Bu, 0x71u}};

bool guidEquals(const GUID& a, const GUID& b) noexcept {
  return std::memcmp(&a, &b, sizeof(GUID)) == 0;
}

// ---------------------------------------------------------------------------
// Immortal static IActivateAudioInterfaceCompletionHandler (+ IAgileObject).
//
// Zero heap allocation (no new/delete): Release() decrements refCount_ and
// never frees storage, so a COM threadpool callback firing after an activation
// timeout can never UAF. The 5-state atomic handshake guarantees that at most
// one side owns the activated IUnknown* and late completions drop it cleanly.
// ---------------------------------------------------------------------------

class ActivationHandler final : public IActivateAudioInterfaceCompletionHandler {
 public:
  static constexpr u32 kStateIdle       = 0u;
  static constexpr u32 kStatePending    = 1u;
  static constexpr u32 kStateCompleting = 2u;
  static constexpr u32 kStateCompleted  = 3u;
  static constexpr u32 kStateAbandoned  = 4u;

  ActivationHandler() noexcept
      : refCount_(1u),
        state_(kStateIdle),
        permanentlyAbandoned_(false),
        doneEvent_(nullptr),
        resultHr_(E_FAIL),
        resultUnk_(nullptr) {}

  ActivationHandler(const ActivationHandler&)            = delete;
  ActivationHandler& operator=(const ActivationHandler&) = delete;

  HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void** ppv) noexcept override {
    if (ppv == nullptr) { return E_POINTER; }
    if (guidEquals(riid, kIidIUnknown) ||
        guidEquals(riid, kIidIActivateAudioInterfaceCompletionHandler) ||
        guidEquals(riid, kIidIAgileObject)) {
      *ppv = static_cast<IActivateAudioInterfaceCompletionHandler*>(this);
      (void)AddRef();
      return S_OK;
    }
    *ppv = nullptr;
    return E_NOINTERFACE;
  }

  ULONG STDMETHODCALLTYPE AddRef() noexcept override {
    return static_cast<ULONG>(
        refCount_.fetch_add(1u, std::memory_order_relaxed) + 1u);
  }

  ULONG STDMETHODCALLTYPE Release() noexcept override {
    const u32 prev = refCount_.fetch_sub(1u, std::memory_order_acq_rel);
    return static_cast<ULONG>(prev > 0u ? (prev - 1u) : 0u);
  }

  HRESULT STDMETHODCALLTYPE ActivateCompleted(
      IActivateAudioInterfaceAsyncOperation* op) noexcept override {
    u32 expected = kStatePending;
    if (!state_.compare_exchange_strong(
            expected, kStateCompleting,
            std::memory_order_acq_rel, std::memory_order_acquire)) {
      // Worker already timed out and abandoned this operation: drain and drop
      // any activated interface without touching doneEvent_ or backend state.
      if (op != nullptr) {
        HRESULT   lateHr  = E_FAIL;
        IUnknown* lateUnk = nullptr;
        (void)op->GetActivateResult(&lateHr, &lateUnk);
        if (lateUnk != nullptr) {
          (void)lateUnk->Release();
        }
      }
      return S_OK;
    }

    HRESULT   hr  = E_FAIL;
    IUnknown* unk = nullptr;
    if (op != nullptr) {
      const HRESULT getHr = op->GetActivateResult(&hr, &unk);
      if (FAILED(getHr)) {
        hr = getHr;
        if (unk != nullptr) { (void)unk->Release(); unk = nullptr; }
      }
    }
    resultHr_  = hr;
    resultUnk_ = unk;
    u32 compExpected = kStateCompleting;
    if (!state_.compare_exchange_strong(
            compExpected, kStateCompleted,
            std::memory_order_acq_rel, std::memory_order_acquire)) {
      // Worker's 50 ms abandonment wait expired before GetActivateResult
      // finished; worker will not touch resultUnk_, so release unk here.
      resultUnk_ = nullptr;
      if (unk != nullptr) {
        (void)unk->Release();
      }
      return S_OK;
    }
    if (doneEvent_ != nullptr) {
      (void)SetEvent(doneEvent_);
    }
    return S_OK;
  }

  u32 activate(u32 targetPid, u32 timeoutMs, void** outClient) noexcept {
    *outClient = nullptr;
    if (permanentlyAbandoned_.load(std::memory_order_acquire)) {
      return kStatusActivateTimeout;
    }
    if (doneEvent_ == nullptr) {
      doneEvent_ = CreateEventW(nullptr, TRUE, FALSE, nullptr);
      if (doneEvent_ == nullptr) {
        const DWORD err = GetLastError();
        return err != 0u ? static_cast<u32>(HRESULT_FROM_WIN32(err)) : kE_Fail;
      }
    }
    (void)ResetEvent(doneEvent_);
    resultHr_  = E_FAIL;
    resultUnk_ = nullptr;
    state_.store(kStatePending, std::memory_order_release);

    LocalAudioClientActivationParams params;
    std::memset(&params, 0, sizeof(params));
    params.activationType = kAudioClientActivationTypeProcessLoopback;
    params.processLoopbackParams.targetProcessId = static_cast<DWORD>(targetPid);
    params.processLoopbackParams.processLoopbackMode =
        kProcessLoopbackModeIncludeTargetProcessTree;

    PROPVARIANT pv;
    std::memset(&pv, 0, sizeof(pv));
    pv.vt             = VT_BLOB;
    pv.blob.cbSize    = static_cast<ULONG>(sizeof(params));
    pv.blob.pBlobData = reinterpret_cast<BYTE*>(&params);

    IActivateAudioInterfaceAsyncOperation* op = nullptr;
    const HRESULT actHr = ActivateAudioInterfaceAsync(
        kVirtualAudioDeviceProcessLoopback, kIidIAudioClient, &pv, this, &op);
    if (FAILED(actHr) || op == nullptr) {
      state_.store(kStateIdle, std::memory_order_release);
      if (op != nullptr) { (void)op->Release(); }
      return FAILED(actHr) ? static_cast<u32>(actHr) : kE_Fail;
    }

    const DWORD waitRes = WaitForSingleObject(doneEvent_, static_cast<DWORD>(timeoutMs));
    if (waitRes == WAIT_OBJECT_0 &&
        state_.load(std::memory_order_acquire) == kStateCompleted) {
      const HRESULT hr  = resultHr_;
      IUnknown*     unk = resultUnk_;
      resultUnk_        = nullptr;
      state_.store(kStateIdle, std::memory_order_release);
      (void)op->Release();

      if (FAILED(hr) || unk == nullptr) {
        if (unk != nullptr) { (void)unk->Release(); }
        return FAILED(hr) ? static_cast<u32>(hr) : kE_Fail;
      }
      void*         client = nullptr;
      const HRESULT qiHr   = unk->QueryInterface(kIidIAudioClient, &client);
      (void)unk->Release();
      if (FAILED(qiHr) || client == nullptr) {
        if (client != nullptr) {
          (void)static_cast<IAudioClient*>(client)->Release();
        }
        return FAILED(qiHr) ? static_cast<u32>(qiHr) : kE_Fail;
      }
      *outClient = client;
      return kS_Ok;
    }

    // Timeout or wait failure: permanently abandon this singleton so no later
    // rung or caller can collide with an in-flight COM threadpool callback.
    permanentlyAbandoned_.store(true, std::memory_order_release);
    u32 expected = kStatePending;
    if (!state_.compare_exchange_strong(
            expected, kStateAbandoned,
            std::memory_order_acq_rel, std::memory_order_acquire)) {
      // Callback already entered kCompleting or kCompleted: wait briefly so it
      // can finish, then atomically claim cleanup ownership. If we win the
      // kCompleting -> kStateAbandoned CAS, the callback will see its own CAS
      // fail and release unk itself; if it already reached kStateCompleted, we
      // own releasing resultUnk_.
      if (expected == kStateCompleting) {
        (void)WaitForSingleObject(doneEvent_, 50u);
      }
      u32 compExpected = kStateCompleting;
      if (!state_.compare_exchange_strong(
              compExpected, kStateAbandoned,
              std::memory_order_acq_rel, std::memory_order_acquire) &&
          compExpected == kStateCompleted) {
        if (resultUnk_ != nullptr) {
          (void)resultUnk_->Release();
          resultUnk_ = nullptr;
        }
      }
    }
    (void)op->Release();
    return kStatusActivateTimeout;
  }

 private:
  std::atomic<u32>  refCount_;
  std::atomic<u32>  state_;
  std::atomic<bool> permanentlyAbandoned_;
  HANDLE            doneEvent_;
  HRESULT           resultHr_;
  IUnknown*         resultUnk_;
};

// ---------------------------------------------------------------------------
// Process snapshot & creation-time PID-reuse helpers.
// ---------------------------------------------------------------------------

u64 fileTimeToU64(const FILETIME& ft) noexcept {
  return (static_cast<u64>(ft.dwHighDateTime) << 32u) |
         static_cast<u64>(ft.dwLowDateTime);
}

bool readProcessCreateTime(u32 pid, u64* outTime) noexcept {
  *outTime = 0ull;
  HANDLE h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE,
                         static_cast<DWORD>(pid));
  if (h == nullptr) { return false; }
  FILETIME createFt;
  FILETIME exitFt;
  FILETIME kernelFt;
  FILETIME userFt;
  std::memset(&createFt, 0, sizeof(createFt));
  std::memset(&exitFt,   0, sizeof(exitFt));
  std::memset(&kernelFt, 0, sizeof(kernelFt));
  std::memset(&userFt,   0, sizeof(userFt));
  const BOOL ok = GetProcessTimes(h, &createFt, &exitFt, &kernelFt, &userFt);
  (void)CloseHandle(h);
  if (ok == 0) { return false; }
  *outTime = fileTimeToU64(createFt);
  return true;
}

enum class SnapshotLookup : u8 {
  kFound = 0u,
  kNotFound,
  kTruncated,
};

SnapshotLookup findInSnapshot(HANDLE snap, u32 targetPid, u32* outParentPid) noexcept {
  PROCESSENTRY32W entry;
  std::memset(&entry, 0, sizeof(entry));
  entry.dwSize = static_cast<DWORD>(sizeof(entry));
  if (Process32FirstW(snap, &entry) == 0) { return SnapshotLookup::kNotFound; }
  for (u32 step = 0u; step < kMaxSnapshotWalk; ++step) {
    if (static_cast<u32>(entry.th32ProcessID) == targetPid) {
      if (outParentPid != nullptr) {
        *outParentPid = static_cast<u32>(entry.th32ParentProcessID);
      }
      return SnapshotLookup::kFound;
    }
    if (Process32NextW(snap, &entry) == 0) { return SnapshotLookup::kNotFound; }
  }
  return SnapshotLookup::kTruncated;
}

u32 winCurrentPid() noexcept {
  return static_cast<u32>(GetCurrentProcessId());
}

u32 winOpenProcessSnapshot(void** outSnap) noexcept {
  if (outSnap == nullptr) { return kE_InvalidArg; }
  *outSnap = nullptr;
  HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0u);
  if (snap == INVALID_HANDLE_VALUE) {
    const DWORD err = GetLastError();
    return err != 0u ? static_cast<u32>(HRESULT_FROM_WIN32(err)) : kE_Fail;
  }
  *outSnap = static_cast<void*>(snap);
  return kS_Ok;
}

ParentLookup winLookupParent(void* snap, u32 pid, u32* outParent) noexcept {
  if (snap == nullptr || outParent == nullptr) { return ParentLookup::kError; }
  *outParent = 0u;
  HANDLE hSnap = static_cast<HANDLE>(snap);

  u32 ppid = 0u;
  if (findInSnapshot(hSnap, pid, &ppid) != SnapshotLookup::kFound) {
    return ParentLookup::kError;
  }
  if (ppid == pid)                        { return ParentLookup::kError; }
  if (ppid < LoopbackBackend::kMinUserPid) { return ParentLookup::kChainRoot; }

  // If the recorded parent PID is no longer in the snapshot (e.g. userinit.exe
  // above explorer.exe), the chain terminates cleanly at kChainRoot. If the
  // snapshot walk hit kMaxSnapshotWalk without exhausting entries, fail closed.
  const SnapshotLookup parentLookup = findInSnapshot(hSnap, ppid, nullptr);
  if (parentLookup == SnapshotLookup::kTruncated) { return ParentLookup::kError; }
  if (parentLookup == SnapshotLookup::kNotFound)  { return ParentLookup::kChainRoot; }

  // PID-reuse check: if both creation times are readable and the parent was
  // created strictly AFTER the child, the parent PID was recycled. If either
  // OpenProcess is denied (elevated/system ancestor), stay fail-closed (kFound).
  u64 childCreate  = 0ull;
  u64 parentCreate = 0ull;
  if (readProcessCreateTime(pid, &childCreate) &&
      readProcessCreateTime(ppid, &parentCreate) &&
      parentCreate > childCreate) {
    return ParentLookup::kChainRoot;
  }

  *outParent = ppid;
  return ParentLookup::kFound;
}

void winCloseProcessSnapshot(void* snap) noexcept {
  if (snap != nullptr) {
    (void)CloseHandle(static_cast<HANDLE>(snap));
  }
}

// ---------------------------------------------------------------------------
// Thread, event, optional target-exit handle, COM, and dynamic MMCSS wrappers.
// ---------------------------------------------------------------------------

u32 winCreateEvent(bool manualReset, void** outEvent) noexcept {
  if (outEvent == nullptr) { return kE_InvalidArg; }
  *outEvent = nullptr;
  HANDLE ev = CreateEventW(nullptr, manualReset ? TRUE : FALSE, FALSE, nullptr);
  if (ev == nullptr) {
    const DWORD err = GetLastError();
    return err != 0u ? static_cast<u32>(HRESULT_FROM_WIN32(err)) : kE_Fail;
  }
  *outEvent = static_cast<void*>(ev);
  return kS_Ok;
}

bool winSetEvent(void* event) noexcept {
  if (event == nullptr) { return false; }
  return SetEvent(static_cast<HANDLE>(event)) != 0;
}

void winCloseHandle(void* handle) noexcept {
  if (handle != nullptr) {
    (void)CloseHandle(static_cast<HANDLE>(handle));
  }
}

DWORD WINAPI winThreadTrampoline(LPVOID param) noexcept {
  ThreadStartBlock* block = static_cast<ThreadStartBlock*>(param);
  if (block != nullptr && block->entry != nullptr) {
    block->entry(block->arg);
  }
  return 0u;
}

u32 winSpawnThread(ThreadStartBlock* block, void** outThread) noexcept {
  if (block == nullptr || block->entry == nullptr || outThread == nullptr) {
    return kE_InvalidArg;
  }
  *outThread = nullptr;
  HANDLE th = CreateThread(nullptr, 0u, &winThreadTrampoline, block, 0u, nullptr);
  if (th == nullptr) {
    const DWORD err = GetLastError();
    return err != 0u ? static_cast<u32>(HRESULT_FROM_WIN32(err)) : kE_Fail;
  }
  *outThread = static_cast<void*>(th);
  return kS_Ok;
}

bool winWaitSingle(void* handle, u32 timeoutMs) noexcept {
  if (handle == nullptr) { return false; }
  return WaitForSingleObject(static_cast<HANDLE>(handle),
                             static_cast<DWORD>(timeoutMs)) == WAIT_OBJECT_0;
}

void* winOpenTargetSyncHandle(u32 pid) noexcept {
  HANDLE h = OpenProcess(SYNCHRONIZE, FALSE, static_cast<DWORD>(pid));
  return static_cast<void*>(h);
}

u32 winComInitMta() noexcept {
  return static_cast<u32>(CoInitializeEx(nullptr, COINIT_MULTITHREADED));
}

void winComUninit() noexcept {
  CoUninitialize();
}

struct MmcssApi {
  typedef HANDLE(WINAPI* SetFn)(LPCWSTR, LPDWORD);
  typedef BOOL(WINAPI* RevertFn)(HANDLE);

  SetFn    setFn{nullptr};
  RevertFn revertFn{nullptr};
};

MmcssApi loadMmcss() noexcept {
  MmcssApi api;
  // LOAD_LIBRARY_SEARCH_SYSTEM32 prevents DLL search-order hijacking (CWE-427).
  // The module remains loaded for process lifetime so function pointers stay valid.
  HMODULE mod = LoadLibraryExW(L"avrt.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
  if (mod != nullptr) {
    const MmcssApi::SetFn setFn = reinterpret_cast<MmcssApi::SetFn>(
        reinterpret_cast<void*>(GetProcAddress(mod, "AvSetMmThreadCharacteristicsW")));
    const MmcssApi::RevertFn revertFn = reinterpret_cast<MmcssApi::RevertFn>(
        reinterpret_cast<void*>(GetProcAddress(mod, "AvRevertMmThreadCharacteristics")));
    if (setFn != nullptr && revertFn != nullptr) {
      api.setFn    = setFn;
      api.revertFn = revertFn;
    }
  }
  return api;
}

const MmcssApi& cachedMmcss() noexcept {
  static const MmcssApi api = loadMmcss();
  return api;
}

void* winEnterMmcss() noexcept {
  const MmcssApi& api = cachedMmcss();
  if (api.setFn == nullptr) { return nullptr; }
  DWORD taskIndex = 0u;
  HANDLE h = api.setFn(L"Pro Audio", &taskIndex);
  return static_cast<void*>(h);
}

void winLeaveMmcss(void* mmcssHandle) noexcept {
  if (mmcssHandle == nullptr) { return; }
  const MmcssApi& api = cachedMmcss();
  if (api.revertFn != nullptr) {
    (void)api.revertFn(static_cast<HANDLE>(mmcssHandle));
  }
}

// ---------------------------------------------------------------------------
// WASAPI ProcessLoopback wrappers.
// ---------------------------------------------------------------------------

u32 winActivateProcessLoopback(u32 targetPid, u32 timeoutMs, void** outClient) noexcept {
  if (outClient == nullptr) { return kE_InvalidArg; }
  static ActivationHandler handler;
  return handler.activate(targetPid, timeoutMs, outClient);
}

u32 winInitializeClient(void* client, const InitRung& rung) noexcept {
  if (client == nullptr) { return kE_InvalidArg; }
  IAudioClient* ac = static_cast<IAudioClient*>(client);
  const DWORD flags = AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK;
  const REFERENCE_TIME bufHns = static_cast<REFERENCE_TIME>(rung.hnsBufferDuration);
  const REFERENCE_TIME perHns = static_cast<REFERENCE_TIME>(rung.hnsPeriodicity);

  if (rung.encoding == FormatEncoding::kFloat32Extensible) {
    WAVEFORMATEXTENSIBLE wfex;
    std::memset(&wfex, 0, sizeof(wfex));
    wfex.Format.wFormatTag      = WAVE_FORMAT_EXTENSIBLE;
    wfex.Format.nChannels       = static_cast<WORD>(rung.channelCount);
    wfex.Format.nSamplesPerSec  = static_cast<DWORD>(rung.sampleRate);
    wfex.Format.wBitsPerSample  = 32u;
    wfex.Format.nBlockAlign     = static_cast<WORD>(rung.channelCount * 4u);
    wfex.Format.nAvgBytesPerSec = static_cast<DWORD>(rung.sampleRate) *
                                  static_cast<DWORD>(wfex.Format.nBlockAlign);
    wfex.Format.cbSize          = static_cast<WORD>(
        sizeof(WAVEFORMATEXTENSIBLE) - sizeof(WAVEFORMATEX));
    wfex.Samples.wValidBitsPerSample = 32u;
    wfex.dwChannelMask               = kSpeakerStereoMask;
    wfex.SubFormat                   = kSubformatIeeeFloat;
    return static_cast<u32>(ac->Initialize(
        AUDCLNT_SHAREMODE_SHARED, flags, bufHns, perHns, &wfex.Format, nullptr));
  }

  WAVEFORMATEX wf;
  std::memset(&wf, 0, sizeof(wf));
  wf.wFormatTag      = WAVE_FORMAT_IEEE_FLOAT;
  wf.nChannels       = static_cast<WORD>(rung.channelCount);
  wf.nSamplesPerSec  = static_cast<DWORD>(rung.sampleRate);
  wf.wBitsPerSample  = 32u;
  wf.nBlockAlign     = static_cast<WORD>(rung.channelCount * 4u);
  wf.nAvgBytesPerSec = static_cast<DWORD>(rung.sampleRate) *
                       static_cast<DWORD>(wf.nBlockAlign);
  wf.cbSize          = 0u;
  return static_cast<u32>(ac->Initialize(
      AUDCLNT_SHAREMODE_SHARED, flags, bufHns, perHns, &wf, nullptr));
}

u32 winSetEventHandle(void* client, void* packetEvent) noexcept {
  if (client == nullptr || packetEvent == nullptr) { return kE_InvalidArg; }
  return static_cast<u32>(
      static_cast<IAudioClient*>(client)->SetEventHandle(static_cast<HANDLE>(packetEvent)));
}

u32 winGetCaptureClient(void* client, void** outCapture) noexcept {
  if (client == nullptr || outCapture == nullptr) { return kE_InvalidArg; }
  *outCapture = nullptr;
  return static_cast<u32>(
      static_cast<IAudioClient*>(client)->GetService(kIidIAudioCaptureClient, outCapture));
}

u32 winStartClient(void* client) noexcept {
  if (client == nullptr) { return kE_InvalidArg; }
  return static_cast<u32>(static_cast<IAudioClient*>(client)->Start());
}

u32 winStopClient(void* client) noexcept {
  if (client == nullptr) { return kE_InvalidArg; }
  return static_cast<u32>(static_cast<IAudioClient*>(client)->Stop());
}

void winReleaseCaptureClient(void* capture) noexcept {
  if (capture != nullptr) {
    (void)static_cast<IAudioCaptureClient*>(capture)->Release();
  }
}

void winReleaseAudioClient(void* client) noexcept {
  if (client != nullptr) {
    (void)static_cast<IAudioClient*>(client)->Release();
  }
}

WakeReason winWaitCaptureEvent(void* stopEvent, void* packetEvent,
                               void* targetProc, u32 timeoutMs) noexcept {
  if (stopEvent == nullptr || packetEvent == nullptr) { return WakeReason::kError; }
  HANDLE handles[3] = {
      static_cast<HANDLE>(stopEvent),
      static_cast<HANDLE>(packetEvent),
      nullptr,
  };
  DWORD count = 2u;
  if (targetProc != nullptr) {
    handles[2] = static_cast<HANDLE>(targetProc);
    count      = 3u;
  }
  const DWORD w = WaitForMultipleObjects(count, handles, FALSE,
                                         static_cast<DWORD>(timeoutMs));
  if (w == WAIT_OBJECT_0)                { return WakeReason::kStop; }
  if (w == WAIT_OBJECT_0 + 1u)           { return WakeReason::kAudio; }
  if (count == 3u && w == WAIT_OBJECT_0 + 2u) { return WakeReason::kTargetExited; }
  if (w == WAIT_TIMEOUT)                 { return WakeReason::kTimeout; }
  return WakeReason::kError;
}

u32 winGetNextPacketSize(void* capture, u32* outFrames) noexcept {
  if (capture == nullptr || outFrames == nullptr) { return kE_InvalidArg; }
  *outFrames = 0u;
  UINT32 n = 0u;
  const HRESULT hr = static_cast<IAudioCaptureClient*>(capture)->GetNextPacketSize(&n);
  if (SUCCEEDED(hr)) { *outFrames = static_cast<u32>(n); }
  return static_cast<u32>(hr);
}

u32 winGetBuffer(void* capture, const u8** outData, u32* outFrames, u32* outFlags) noexcept {
  if (capture == nullptr || outData == nullptr || outFrames == nullptr ||
      outFlags == nullptr) {
    return kE_InvalidArg;
  }
  *outData   = nullptr;
  *outFrames = 0u;
  *outFlags  = 0u;
  BYTE*  pData  = nullptr;
  UINT32 frames = 0u;
  DWORD  flags  = 0u;
  const HRESULT hr = static_cast<IAudioCaptureClient*>(capture)->GetBuffer(
      &pData, &frames, &flags, nullptr, nullptr);
  if (SUCCEEDED(hr)) {
    *outData   = reinterpret_cast<const u8*>(pData);
    *outFrames = static_cast<u32>(frames);
    *outFlags  = static_cast<u32>(flags);
  }
  return static_cast<u32>(hr);
}

u32 winReleaseBuffer(void* capture, u32 framesRead) noexcept {
  if (capture == nullptr) { return kE_InvalidArg; }
  return static_cast<u32>(
      static_cast<IAudioCaptureClient*>(capture)->ReleaseBuffer(
          static_cast<UINT32>(framesRead)));
}

const WasapiApi& realWasapi() noexcept {
  static const WasapiApi api = {
      winCurrentPid,
      winOpenProcessSnapshot,
      winLookupParent,
      winCloseProcessSnapshot,
      winCreateEvent,
      winSetEvent,
      winCloseHandle,
      winSpawnThread,
      winWaitSingle,
      winOpenTargetSyncHandle,
      winComInitMta,
      winComUninit,
      winEnterMmcss,
      winLeaveMmcss,
      winActivateProcessLoopback,
      winInitializeClient,
      winSetEventHandle,
      winGetCaptureClient,
      winStartClient,
      winStopClient,
      winReleaseCaptureClient,
      winReleaseAudioClient,
      winWaitCaptureEvent,
      winGetNextPacketSize,
      winGetBuffer,
      winReleaseBuffer,
  };
  return api;
}

struct OsVersion {
  u32 major;
  u32 build;
};

OsVersion readWindowsVersion() noexcept {
  OsVersion out = {0u, 0u};
  typedef LONG(WINAPI* RtlGetVersionFn)(PRTL_OSVERSIONINFOW);
  HMODULE nt = GetModuleHandleW(L"ntdll.dll");
  if (nt == nullptr) { return out; }
  RtlGetVersionFn fn = reinterpret_cast<RtlGetVersionFn>(
      reinterpret_cast<void*>(GetProcAddress(nt, "RtlGetVersion")));
  if (fn == nullptr) { return out; }
  RTL_OSVERSIONINFOW vi;
  std::memset(&vi, 0, sizeof(vi));
  vi.dwOSVersionInfoSize = static_cast<ULONG>(sizeof(vi));
  if (fn(&vi) != 0) { return out; }
  out.major = static_cast<u32>(vi.dwMajorVersion);
  out.build = static_cast<u32>(vi.dwBuildNumber);
  return out;
}

}  // namespace
}  // namespace windows

/// Above the Windows 10.0.20348 floor (ADR-0043 § D4), returns the singleton
/// ProcessLoopback backend; below it (or on unreadable version), returns
/// nullptr, which Start_JS resolves to "NoBackend".
CaptureBackend* platformBackend() noexcept {
  const windows::OsVersion ver = windows::readWindowsVersion();
  static windows::LoopbackBackend backend(windows::realWasapi(), ver.major, ver.build);
  if (backend.availableForThisOs()) { return &backend; }
  return nullptr;
}

}  // namespace rt
}  // namespace audiocap
}  // namespace concord
