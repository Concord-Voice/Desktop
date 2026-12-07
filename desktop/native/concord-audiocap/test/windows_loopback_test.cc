// concord-audiocap / rt/platform/windows — the WASAPI ProcessLoopback backend's
// state machine, 4-rung float32 Initialize ladder, bidirectional host-subtree
// exclusion, packet-drain loop, and Q5-safe teardown barrier.
//
// EVERY CASE HERE RUNS ON LINUX AND macOS. Zero Windows or COM headers are
// included: wasapi_api.h injects every OS primitive as a plain C function
// pointer, so ASAN/UBSAN/TSAN exercise the full state machine against a
// thread-safe fake WasapiApi.
//
// This file is test code and is NOT bound by the JSF++ profile.

#include "../rt/platform/windows/loopback_backend.h"
#include "../rt/platform/windows/loopback_floor.h"
#include "../rt/platform/windows/wasapi_api.h"

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <mutex>
#include <thread>
#include <vector>

static std::atomic<int> g_checks{0};

#define CHECK(cond)                                                            \
  do {                                                                         \
    g_checks.fetch_add(1, std::memory_order_relaxed);                          \
    if (!(cond)) {                                                             \
      std::fprintf(stderr, "CHECK failed: %s (%s:%d)\n", #cond, __FILE__,      \
                   __LINE__);                                                  \
      std::abort();                                                            \
    }                                                                          \
  } while (0)

namespace rt  = concord::audiocap::rt;
namespace win = concord::audiocap::rt::windows;

namespace {

// ---------------------------------------------------------------------------
// Little-endian quantum wire readers for independent verification of ring output.
// ---------------------------------------------------------------------------

rt::u16 readU16LE(const rt::u8* src, rt::u32 off) noexcept {
  return static_cast<rt::u16>(static_cast<rt::u16>(src[off]) |
                              (static_cast<rt::u16>(src[off + 1u]) << 8));
}

rt::u32 readU32LE(const rt::u8* src, rt::u32 off) noexcept {
  rt::u32 v = 0u;
  for (rt::u32 i = 0u; i < 4u; ++i) {
    v |= (static_cast<rt::u32>(src[off + i]) << (8u * i));
  }
  return v;
}

rt::u64 readU64LE(const rt::u8* src, rt::u32 off) noexcept {
  rt::u64 v = 0ull;
  for (rt::u32 i = 0u; i < 8u; ++i) {
    v |= (static_cast<rt::u64>(src[off + i]) << (8u * i));
  }
  return v;
}

// ---------------------------------------------------------------------------
// Thread-safe fake WasapiApi supporting BOTH synchronous fake-thread execution
// and real std::thread-backed worker execution.
// ---------------------------------------------------------------------------

enum class HandleKind : rt::u8 {
  kEvent = 0u,
  kThread = 1u,
  kSyncProc = 2u,
};

struct FakeHandle {
  HandleKind kind = HandleKind::kEvent;
  rt::u32 index = 0u;
};

struct FakeEvent {
  FakeHandle handle{HandleKind::kEvent, 0u};
  std::mutex mtx;
  std::condition_variable cv;
  bool manualReset = true;
  bool signaled = false;
  bool open = false;
  bool isStopEvent = false;
};

struct FakeThread {
  FakeHandle handle{HandleKind::kThread, 0u};
  std::mutex mtx;
  std::condition_variable cv;
  std::thread th;
  bool hasStdThread = false;
  bool exited = false;
  bool open = false;
};

struct FakeSyncProc {
  FakeHandle handle{HandleKind::kSyncProc, 0u};
  bool open = false;
};

struct FakeSnap {
  bool open = false;
};

struct FakeClient {
  bool open = false;
  bool initialized = false;
  bool started = false;
};

struct FakeCapture {
  bool open = false;
};

struct FakeMmcss {
  bool open = false;
};

struct ScriptedPacket {
  rt::u32 peekStatus = win::kS_Ok;
  rt::u32 peekFrames = rt::kFrameCount;
  rt::u32 getStatus = win::kS_Ok;
  rt::u32 getFrames = rt::kFrameCount;
  rt::u32 getFlags = 0u;
  bool nullData = false;
  std::vector<rt::u8> data;
  rt::u32 releaseStatus = win::kS_Ok;
  bool blockInGetBufferUntilStopEvent = false;
};

struct ScriptedWake {
  win::WakeReason reason = win::WakeReason::kAudio;
  std::vector<ScriptedPacket> packets;
  rt::u32 delayUs = 0u;
};

struct ParentEntry {
  win::ParentLookup kind = win::ParentLookup::kError;
  rt::u32 parent = 0u;
};

constexpr rt::u32 kMaxFakeEvents    = 32u;
constexpr rt::u32 kMaxFakeThreads   = 8u;
constexpr rt::u32 kMaxFakeSyncProcs = 8u;
constexpr rt::u32 kMaxFakeSnaps     = 8u;
constexpr rt::u32 kMaxFakeClients   = 16u;
constexpr rt::u32 kMaxFakeCaptures  = 16u;
constexpr rt::u32 kMaxFakeMmcss     = 8u;
constexpr rt::u32 kMaxFakePids      = 256u;

struct FakeWasapiState {
  // Execution mode & wait pacing
  bool useRealThread = true;
  rt::u32 waitTimeoutOverrideMs = 0u;

  // Process-tree fixtures
  rt::u32 selfPid = 2001u;
  rt::u32 openSnapshotStatus = win::kS_Ok;
  bool openSnapshotReturnsNullOnOk = false;
  bool openSnapshotReturnsNonNullOnFail = false;
  ParentEntry parentTable[kMaxFakePids];

  // COM / MMCSS scripting
  rt::u32 comInitStatus = win::kS_Ok;
  bool enterMmcssReturnsNull = false;

  // Event & thread creation failure scripting (1-based call index; 0 = none)
  rt::u32 failCreateEventOnCall = 0u;
  rt::u32 failCreateEventStatus = win::kE_Fail;
  bool createEventWritesNonNullOnFail = false;
  rt::u32 spawnThreadStatus = win::kS_Ok;
  bool spawnThreadWritesNonNullOnFail = false;

  // Activate / Initialize / Setup scripting
  rt::u32 activateStatusPerCall[8];
  rt::u32 activateStatusCount = 0u;
  rt::u32 activateDefaultStatus = win::kS_Ok;
  bool activateWritesNonNullOnFail = false;
  bool wedgeActivate = false;
  bool activateUnblocked = false;
  bool insideActivate = false;

  rt::u32 initStatusPerCall[8];
  rt::u32 initStatusCount = 0u;
  rt::u32 initDefaultStatus = win::kS_Ok;

  rt::u32 setEventHandleStatus = win::kS_Ok;
  rt::u32 getCaptureClientStatus = win::kS_Ok;
  rt::u32 startClientStatus = win::kS_Ok;
  rt::u32 stopClientStatus = win::kS_Ok;
  bool wedgeStopClient = false;
  bool stopClientUnblocked = false;
  bool insideStopClient = false;

  bool openTargetSyncHandleReturnsNull = false;
  bool targetProcSignaled = false;
  rt::u64 activateAdvanceClockNs = 0ull;

  // Synchronization for wakes, packets, and wedged hooks
  std::mutex mtx;
  std::condition_variable cv;
  bool stopEventSignaled = false;
  bool inGetBuffer = false;
  std::deque<ScriptedWake> wakeQueue;
  std::deque<ScriptedPacket> activePackets;
  std::vector<rt::u8> activeDataScratch;
  rt::u32 pendingReleaseStatus = win::kS_Ok;

  // Handle pools
  FakeEvent events[kMaxFakeEvents];
  FakeThread threads[kMaxFakeThreads];
  FakeSyncProc syncProcs[kMaxFakeSyncProcs];
  FakeSnap snaps[kMaxFakeSnaps];
  FakeClient clients[kMaxFakeClients];
  FakeCapture captures[kMaxFakeCaptures];
  FakeMmcss mmcss[kMaxFakeMmcss];

  // Call counters & recorded parameters
  rt::u32 totalOsCalls = 0u;
  rt::u32 currentPidCalls = 0u;
  rt::u32 openSnapshotCalls = 0u;
  rt::u32 lookupParentCalls = 0u;
  rt::u32 closeSnapshotCalls = 0u;

  rt::u32 createEventCalls = 0u;
  rt::u32 setEventCalls = 0u;
  rt::u32 closeHandleCalls = 0u;
  rt::u32 spawnThreadCalls = 0u;
  rt::u32 waitSingleCalls = 0u;

  rt::u32 openTargetSyncHandleCalls = 0u;
  rt::u32 comInitCalls = 0u;
  rt::u32 comUninitCalls = 0u;
  rt::u32 enterMmcssCalls = 0u;
  rt::u32 leaveMmcssCalls = 0u;

  rt::u32 activateCalls = 0u;
  rt::u32 lastActivateTargetPid = 0u;
  rt::u32 lastActivateTimeoutMs = 0u;
  rt::u32 initializeCalls = 0u;
  std::vector<win::InitRung> seenRungs;
  rt::u32 setEventHandleCalls = 0u;
  rt::u32 getCaptureClientCalls = 0u;
  rt::u32 startClientCalls = 0u;
  rt::u32 stopClientCalls = 0u;
  rt::u32 releaseCaptureCalls = 0u;
  rt::u32 releaseAudioClientCalls = 0u;

  rt::u32 waitCaptureEventCalls = 0u;
  bool lastWaitHadTargetSyncHandle = false;
  rt::u32 lastWaitTimeoutMs = 0u;
  rt::u32 getNextPacketSizeCalls = 0u;
  rt::u32 getBufferCalls = 0u;
  rt::u32 releaseBufferCalls = 0u;
  rt::u32 releaseBufferLastFrames = 0u;

  // Live resource balances & error detectors
  rt::u32 openEventHandles = 0u;
  rt::u32 openThreadHandles = 0u;
  rt::u32 openSyncProcHandles = 0u;
  rt::u32 openSnapHandles = 0u;
  rt::u32 openClients = 0u;
  rt::u32 openCaptures = 0u;
  rt::u32 comBalance = 0u;
  rt::u32 mmcssBalance = 0u;
  rt::u32 doubleCloseCount = 0u;
  rt::u32 invalidHandleOps = 0u;
  bool clientReleasedBeforeNextActivate = true;
};

FakeWasapiState g_state;
std::atomic<rt::u64> g_nowNs{1000000000ull};
std::atomic<rt::u64> g_nowStepNs{1000000ull};

void joinAllFakeThreads() {
  for (rt::u32 i = 0u; i < kMaxFakeThreads; ++i) {
    std::thread toJoin;
    {
      std::lock_guard<std::mutex> lk(g_state.threads[i].mtx);
      if (g_state.threads[i].hasStdThread && g_state.threads[i].th.joinable()) {
        toJoin = std::move(g_state.threads[i].th);
        g_state.threads[i].hasStdThread = false;
      }
    }
    if (toJoin.joinable()) {
      toJoin.join();
    }
  }
}

void unblockWedgedHooksAndJoin() {
  {
    std::lock_guard<std::mutex> lk(g_state.mtx);
    g_state.activateUnblocked = true;
    g_state.stopClientUnblocked = true;
    g_state.stopEventSignaled = true;
    g_state.cv.notify_all();
  }
  joinAllFakeThreads();
}

void resetFake(bool realThread = true) {
  unblockWedgedHooksAndJoin();

  std::lock_guard<std::mutex> lk(g_state.mtx);
  g_state.useRealThread = realThread;
  g_state.waitTimeoutOverrideMs = 0u;

  g_state.selfPid = 2001u;
  g_state.openSnapshotStatus = win::kS_Ok;
  g_state.openSnapshotReturnsNullOnOk = false;
  g_state.openSnapshotReturnsNonNullOnFail = false;
  for (rt::u32 i = 0u; i < kMaxFakePids; ++i) {
    g_state.parentTable[i] = {win::ParentLookup::kError, 0u};
  }

  g_state.comInitStatus = win::kS_Ok;
  g_state.enterMmcssReturnsNull = false;

  g_state.failCreateEventOnCall = 0u;
  g_state.failCreateEventStatus = win::kE_Fail;
  g_state.createEventWritesNonNullOnFail = false;
  g_state.spawnThreadStatus = win::kS_Ok;
  g_state.spawnThreadWritesNonNullOnFail = false;

  for (rt::u32 i = 0u; i < 8u; ++i) {
    g_state.activateStatusPerCall[i] = win::kS_Ok;
    g_state.initStatusPerCall[i] = win::kS_Ok;
  }
  g_state.activateStatusCount = 0u;
  g_state.activateDefaultStatus = win::kS_Ok;
  g_state.activateWritesNonNullOnFail = false;
  g_state.wedgeActivate = false;
  g_state.activateUnblocked = false;
  g_state.insideActivate = false;

  g_state.initStatusCount = 0u;
  g_state.initDefaultStatus = win::kS_Ok;

  g_state.setEventHandleStatus = win::kS_Ok;
  g_state.getCaptureClientStatus = win::kS_Ok;
  g_state.startClientStatus = win::kS_Ok;
  g_state.stopClientStatus = win::kS_Ok;
  g_state.wedgeStopClient = false;
  g_state.stopClientUnblocked = false;
  g_state.insideStopClient = false;

  g_state.openTargetSyncHandleReturnsNull = false;
  g_state.targetProcSignaled = false;
  g_state.activateAdvanceClockNs = 0ull;

  g_state.stopEventSignaled = false;
  g_state.inGetBuffer = false;
  g_state.wakeQueue.clear();
  g_state.activePackets.clear();
  g_state.activeDataScratch.clear();
  g_state.pendingReleaseStatus = win::kS_Ok;

  for (rt::u32 i = 0u; i < kMaxFakeEvents; ++i) {
    std::lock_guard<std::mutex> evLk(g_state.events[i].mtx);
    g_state.events[i].handle = {HandleKind::kEvent, i};
    g_state.events[i].manualReset = true;
    g_state.events[i].signaled = false;
    g_state.events[i].open = false;
    g_state.events[i].isStopEvent = false;
  }
  for (rt::u32 i = 0u; i < kMaxFakeThreads; ++i) {
    std::lock_guard<std::mutex> thLk(g_state.threads[i].mtx);
    g_state.threads[i].handle = {HandleKind::kThread, i};
    g_state.threads[i].hasStdThread = false;
    g_state.threads[i].exited = false;
    g_state.threads[i].open = false;
  }
  for (rt::u32 i = 0u; i < kMaxFakeSyncProcs; ++i) {
    g_state.syncProcs[i].handle = {HandleKind::kSyncProc, i};
    g_state.syncProcs[i].open = false;
  }
  for (rt::u32 i = 0u; i < kMaxFakeSnaps; ++i) {
    g_state.snaps[i].open = false;
  }
  for (rt::u32 i = 0u; i < kMaxFakeClients; ++i) {
    g_state.clients[i].open = false;
    g_state.clients[i].initialized = false;
    g_state.clients[i].started = false;
  }
  for (rt::u32 i = 0u; i < kMaxFakeCaptures; ++i) {
    g_state.captures[i].open = false;
  }
  for (rt::u32 i = 0u; i < kMaxFakeMmcss; ++i) {
    g_state.mmcss[i].open = false;
  }

  g_state.totalOsCalls = 0u;
  g_state.currentPidCalls = 0u;
  g_state.openSnapshotCalls = 0u;
  g_state.lookupParentCalls = 0u;
  g_state.closeSnapshotCalls = 0u;

  g_state.createEventCalls = 0u;
  g_state.setEventCalls = 0u;
  g_state.closeHandleCalls = 0u;
  g_state.spawnThreadCalls = 0u;
  g_state.waitSingleCalls = 0u;

  g_state.openTargetSyncHandleCalls = 0u;
  g_state.comInitCalls = 0u;
  g_state.comUninitCalls = 0u;
  g_state.enterMmcssCalls = 0u;
  g_state.leaveMmcssCalls = 0u;

  g_state.activateCalls = 0u;
  g_state.lastActivateTargetPid = 0u;
  g_state.lastActivateTimeoutMs = 0u;
  g_state.initializeCalls = 0u;
  g_state.seenRungs.clear();
  g_state.setEventHandleCalls = 0u;
  g_state.getCaptureClientCalls = 0u;
  g_state.startClientCalls = 0u;
  g_state.stopClientCalls = 0u;
  g_state.releaseCaptureCalls = 0u;
  g_state.releaseAudioClientCalls = 0u;

  g_state.waitCaptureEventCalls = 0u;
  g_state.lastWaitHadTargetSyncHandle = false;
  g_state.lastWaitTimeoutMs = 0u;
  g_state.getNextPacketSizeCalls = 0u;
  g_state.getBufferCalls = 0u;
  g_state.releaseBufferCalls = 0u;
  g_state.releaseBufferLastFrames = 0u;

  g_state.openEventHandles = 0u;
  g_state.openThreadHandles = 0u;
  g_state.openSyncProcHandles = 0u;
  g_state.openSnapHandles = 0u;
  g_state.openClients = 0u;
  g_state.openCaptures = 0u;
  g_state.comBalance = 0u;
  g_state.mmcssBalance = 0u;
  g_state.doubleCloseCount = 0u;
  g_state.invalidHandleOps = 0u;
  g_state.clientReleasedBeforeNextActivate = true;

  g_nowNs.store(1000000000ull, std::memory_order_relaxed);
  g_nowStepNs.store(1000000ull, std::memory_order_relaxed);
}

void setParent(rt::u32 pid, win::ParentLookup kind, rt::u32 parent) {
  CHECK(pid < kMaxFakePids);
  g_state.parentTable[pid] = {kind, parent};
}

// Default clean desktop process tree:
//   explorer (10) -> kChainRoot (userinit exited)
//   hostRoot (20) -> 10
//   selfPid  (30) -> 20
//   target   (40) -> 10 (sibling app under explorer)
void setupValidDesktopTree() {
  g_state.selfPid = 30u;
  setParent(10u, win::ParentLookup::kChainRoot, 0u);
  setParent(20u, win::ParentLookup::kFound, 10u);
  setParent(30u, win::ParentLookup::kFound, 20u);
  setParent(40u, win::ParentLookup::kFound, 10u);
}

void pushWake(ScriptedWake w) {
  std::lock_guard<std::mutex> lk(g_state.mtx);
  g_state.wakeQueue.push_back(std::move(w));
  g_state.cv.notify_all();
}

void assertNoOsLeaks() {
  std::lock_guard<std::mutex> lk(g_state.mtx);
  CHECK(g_state.openEventHandles == 0u);
  CHECK(g_state.openThreadHandles == 0u);
  CHECK(g_state.openSyncProcHandles == 0u);
  CHECK(g_state.openSnapHandles == 0u);
  CHECK(g_state.openClients == 0u);
  CHECK(g_state.openCaptures == 0u);
  CHECK(g_state.comBalance == 0u);
  CHECK(g_state.mmcssBalance == 0u);
  CHECK(g_state.doubleCloseCount == 0u);
  CHECK(g_state.invalidHandleOps == 0u);
}

// ---------------------------------------------------------------------------
// Fake WasapiApi function callbacks
// ---------------------------------------------------------------------------

rt::u32 fakeCurrentPid() noexcept {
  std::lock_guard<std::mutex> lk(g_state.mtx);
  ++g_state.totalOsCalls;
  ++g_state.currentPidCalls;
  return g_state.selfPid;
}

rt::u32 fakeOpenProcessSnapshot(void** outSnap) noexcept {
  std::lock_guard<std::mutex> lk(g_state.mtx);
  ++g_state.totalOsCalls;
  ++g_state.openSnapshotCalls;
  *outSnap = nullptr;
  if (g_state.openSnapshotStatus != win::kS_Ok) {
    if (g_state.openSnapshotReturnsNonNullOnFail) {
      for (rt::u32 i = 0u; i < kMaxFakeSnaps; ++i) {
        if (!g_state.snaps[i].open) {
          g_state.snaps[i].open = true;
          ++g_state.openSnapHandles;
          *outSnap = &g_state.snaps[i];
          break;
        }
      }
    }
    return g_state.openSnapshotStatus;
  }
  if (g_state.openSnapshotReturnsNullOnOk) {
    return win::kS_Ok;
  }
  for (rt::u32 i = 0u; i < kMaxFakeSnaps; ++i) {
    if (!g_state.snaps[i].open) {
      g_state.snaps[i].open = true;
      ++g_state.openSnapHandles;
      *outSnap = &g_state.snaps[i];
      return win::kS_Ok;
    }
  }
  return win::kE_Fail;
}

win::ParentLookup fakeLookupParent(void* snap, rt::u32 pid, rt::u32* outParent) noexcept {
  std::lock_guard<std::mutex> lk(g_state.mtx);
  ++g_state.totalOsCalls;
  ++g_state.lookupParentCalls;
  *outParent = 0u;
  FakeSnap* s = static_cast<FakeSnap*>(snap);
  if (s == nullptr || !s->open) {
    ++g_state.invalidHandleOps;
    return win::ParentLookup::kError;
  }
  if (pid >= kMaxFakePids) {
    return win::ParentLookup::kError;
  }
  const ParentEntry& e = g_state.parentTable[pid];
  *outParent = e.parent;
  return e.kind;
}

void fakeCloseProcessSnapshot(void* snap) noexcept {
  std::lock_guard<std::mutex> lk(g_state.mtx);
  ++g_state.totalOsCalls;
  ++g_state.closeSnapshotCalls;
  FakeSnap* s = static_cast<FakeSnap*>(snap);
  if (s == nullptr) {
    ++g_state.invalidHandleOps;
    return;
  }
  if (!s->open) {
    ++g_state.doubleCloseCount;
    return;
  }
  s->open = false;
  --g_state.openSnapHandles;
}

rt::u32 fakeCreateEvent(bool manualReset, void** outEvent) noexcept {
  std::lock_guard<std::mutex> lk(g_state.mtx);
  ++g_state.totalOsCalls;
  const rt::u32 callIdx = ++g_state.createEventCalls;
  *outEvent = nullptr;

  auto allocEvent = [&](bool isStop) -> void* {
    for (rt::u32 i = 0u; i < kMaxFakeEvents; ++i) {
      std::lock_guard<std::mutex> evLk(g_state.events[i].mtx);
      if (!g_state.events[i].open) {
        g_state.events[i].open = true;
        g_state.events[i].manualReset = manualReset;
        g_state.events[i].signaled = false;
        g_state.events[i].isStopEvent = isStop;
        ++g_state.openEventHandles;
        return &g_state.events[i].handle;
      }
    }
    return nullptr;
  };

  if (g_state.failCreateEventOnCall == callIdx) {
    if (g_state.createEventWritesNonNullOnFail) {
      *outEvent = allocEvent(false);
    }
    return g_state.failCreateEventStatus;
  }

  void* h = allocEvent(callIdx == 1u);
  if (h == nullptr) {
    return win::kE_Fail;
  }
  *outEvent = h;
  return win::kS_Ok;
}

bool fakeSetEvent(void* event) noexcept {
  if (event == nullptr) {
    std::lock_guard<std::mutex> lk(g_state.mtx);
    ++g_state.totalOsCalls;
    ++g_state.setEventCalls;
    ++g_state.invalidHandleOps;
    return false;
  }
  FakeHandle* fh = static_cast<FakeHandle*>(event);
  if (fh->kind != HandleKind::kEvent || fh->index >= kMaxFakeEvents) {
    std::lock_guard<std::mutex> lk(g_state.mtx);
    ++g_state.totalOsCalls;
    ++g_state.setEventCalls;
    ++g_state.invalidHandleOps;
    return false;
  }

  bool isStop = false;
  FakeEvent& ev = g_state.events[fh->index];
  {
    std::unique_lock<std::mutex> evLk(ev.mtx);
    if (!ev.open) {
      evLk.unlock();
      std::lock_guard<std::mutex> lk(g_state.mtx);
      ++g_state.totalOsCalls;
      ++g_state.setEventCalls;
      ++g_state.invalidHandleOps;
      return false;
    }
    ev.signaled = true;
    isStop = ev.isStopEvent;
  }
  ev.cv.notify_all();

  {
    std::lock_guard<std::mutex> lk(g_state.mtx);
    ++g_state.totalOsCalls;
    ++g_state.setEventCalls;
    if (isStop) {
      g_state.stopEventSignaled = true;
      g_state.cv.notify_all();
    }
  }
  return true;
}

void fakeCloseHandle(void* handle) noexcept {
  if (handle == nullptr) {
    std::lock_guard<std::mutex> lk(g_state.mtx);
    ++g_state.totalOsCalls;
    ++g_state.closeHandleCalls;
    ++g_state.invalidHandleOps;
    return;
  }

  FakeHandle* fh = static_cast<FakeHandle*>(handle);
  if (fh->kind == HandleKind::kEvent && fh->index < kMaxFakeEvents) {
    FakeEvent& ev = g_state.events[fh->index];
    bool wasOpen = false;
    {
      std::lock_guard<std::mutex> evLk(ev.mtx);
      wasOpen = ev.open;
      ev.open = false;
    }
    std::lock_guard<std::mutex> lk(g_state.mtx);
    ++g_state.totalOsCalls;
    ++g_state.closeHandleCalls;
    if (!wasOpen) {
      ++g_state.doubleCloseCount;
    } else {
      --g_state.openEventHandles;
    }
    return;
  }

  if (fh->kind == HandleKind::kThread && fh->index < kMaxFakeThreads) {
    FakeThread& th = g_state.threads[fh->index];
    bool wasOpen = false;
    std::thread toJoin;
    {
      std::lock_guard<std::mutex> thLk(th.mtx);
      wasOpen = th.open;
      th.open = false;
      if (th.hasStdThread && th.th.joinable()) {
        toJoin = std::move(th.th);
        th.hasStdThread = false;
      }
    }
    if (toJoin.joinable()) {
      toJoin.join();
    }
    std::lock_guard<std::mutex> lk(g_state.mtx);
    ++g_state.totalOsCalls;
    ++g_state.closeHandleCalls;
    if (!wasOpen) {
      ++g_state.doubleCloseCount;
    } else {
      --g_state.openThreadHandles;
    }
    return;
  }

  if (fh->kind == HandleKind::kSyncProc && fh->index < kMaxFakeSyncProcs) {
    std::lock_guard<std::mutex> lk(g_state.mtx);
    ++g_state.totalOsCalls;
    ++g_state.closeHandleCalls;
    FakeSyncProc& sp = g_state.syncProcs[fh->index];
    if (!sp.open) {
      ++g_state.doubleCloseCount;
    } else {
      sp.open = false;
      --g_state.openSyncProcHandles;
    }
    return;
  }

  std::lock_guard<std::mutex> lk(g_state.mtx);
  ++g_state.totalOsCalls;
  ++g_state.closeHandleCalls;
  ++g_state.invalidHandleOps;
}

rt::u32 fakeSpawnThread(win::ThreadStartBlock* block, void** outThread) noexcept {
  rt::u32 status = win::kS_Ok;
  bool realThread = true;
  bool writeNonNull = false;
  rt::u32 slotIdx = kMaxFakeThreads;

  {
    std::lock_guard<std::mutex> lk(g_state.mtx);
    ++g_state.totalOsCalls;
    ++g_state.spawnThreadCalls;
    *outThread = nullptr;
    status = g_state.spawnThreadStatus;
    realThread = g_state.useRealThread;
    writeNonNull = g_state.spawnThreadWritesNonNullOnFail;

    if (status == win::kS_Ok || writeNonNull) {
      for (rt::u32 i = 0u; i < kMaxFakeThreads; ++i) {
        std::lock_guard<std::mutex> thLk(g_state.threads[i].mtx);
        if (!g_state.threads[i].open && !g_state.threads[i].hasStdThread) {
          g_state.threads[i].open = true;
          g_state.threads[i].exited = (status != win::kS_Ok);
          ++g_state.openThreadHandles;
          slotIdx = i;
          *outThread = &g_state.threads[i].handle;
          break;
        }
      }
      if (slotIdx >= kMaxFakeThreads && status == win::kS_Ok) {
        return win::kE_Fail;
      }
    }
  }

  if (status != win::kS_Ok) {
    return status;
  }

  FakeThread& slot = g_state.threads[slotIdx];
  if (realThread) {
    std::lock_guard<std::mutex> thLk(slot.mtx);
    slot.hasStdThread = true;
    slot.th = std::thread([&slot, block]() {
      block->entry(block->arg);
      {
        std::lock_guard<std::mutex> doneLk(slot.mtx);
        slot.exited = true;
      }
      slot.cv.notify_all();
    });
  } else {
    block->entry(block->arg);
    {
      std::lock_guard<std::mutex> doneLk(slot.mtx);
      slot.exited = true;
    }
    slot.cv.notify_all();
  }
  return win::kS_Ok;
}

bool fakeWaitSingle(void* handle, rt::u32 timeoutMs) noexcept {
  rt::u32 effectiveMs = timeoutMs;
  bool realThread = true;
  {
    std::lock_guard<std::mutex> lk(g_state.mtx);
    ++g_state.totalOsCalls;
    ++g_state.waitSingleCalls;
    realThread = g_state.useRealThread;
    if (g_state.waitTimeoutOverrideMs > 0u &&
        g_state.waitTimeoutOverrideMs < effectiveMs) {
      effectiveMs = g_state.waitTimeoutOverrideMs;
    }
  }

  if (handle == nullptr) {
    std::lock_guard<std::mutex> lk(g_state.mtx);
    ++g_state.invalidHandleOps;
    return false;
  }
  FakeHandle* fh = static_cast<FakeHandle*>(handle);

  if (fh->kind == HandleKind::kEvent && fh->index < kMaxFakeEvents) {
    FakeEvent& ev = g_state.events[fh->index];
    std::unique_lock<std::mutex> evLk(ev.mtx);
    if (!ev.open) {
      evLk.unlock();
      std::lock_guard<std::mutex> lk(g_state.mtx);
      ++g_state.invalidHandleOps;
      return false;
    }
    if (!ev.signaled && realThread && effectiveMs > 0u) {
      ev.cv.wait_for(evLk, std::chrono::milliseconds(effectiveMs),
                     [&]() { return ev.signaled; });
    }
    const bool res = ev.signaled;
    if (res && !ev.manualReset) {
      ev.signaled = false;
    }
    return res;
  }

  if (fh->kind == HandleKind::kThread && fh->index < kMaxFakeThreads) {
    FakeThread& th = g_state.threads[fh->index];
    std::unique_lock<std::mutex> thLk(th.mtx);
    if (!th.open) {
      thLk.unlock();
      std::lock_guard<std::mutex> lk(g_state.mtx);
      ++g_state.invalidHandleOps;
      return false;
    }
    if (!th.exited && realThread && effectiveMs > 0u) {
      th.cv.wait_for(thLk, std::chrono::milliseconds(effectiveMs),
                     [&]() { return th.exited; });
    }
    return th.exited;
  }

  if (fh->kind == HandleKind::kSyncProc && fh->index < kMaxFakeSyncProcs) {
    std::lock_guard<std::mutex> lk(g_state.mtx);
    if (!g_state.syncProcs[fh->index].open) {
      ++g_state.invalidHandleOps;
      return false;
    }
    return g_state.targetProcSignaled;
  }

  std::lock_guard<std::mutex> lk(g_state.mtx);
  ++g_state.invalidHandleOps;
  return false;
}

void* fakeOpenTargetSyncHandle(rt::u32) noexcept {
  std::lock_guard<std::mutex> lk(g_state.mtx);
  ++g_state.totalOsCalls;
  ++g_state.openTargetSyncHandleCalls;
  if (g_state.openTargetSyncHandleReturnsNull) {
    return nullptr;
  }
  for (rt::u32 i = 0u; i < kMaxFakeSyncProcs; ++i) {
    if (!g_state.syncProcs[i].open) {
      g_state.syncProcs[i].open = true;
      ++g_state.openSyncProcHandles;
      return &g_state.syncProcs[i].handle;
    }
  }
  return nullptr;
}

rt::u32 fakeComInitMta() noexcept {
  std::lock_guard<std::mutex> lk(g_state.mtx);
  ++g_state.totalOsCalls;
  ++g_state.comInitCalls;
  if (g_state.comInitStatus == win::kS_Ok ||
      g_state.comInitStatus == win::kS_False) {
    ++g_state.comBalance;
  }
  return g_state.comInitStatus;
}

void fakeComUninit() noexcept {
  std::lock_guard<std::mutex> lk(g_state.mtx);
  ++g_state.totalOsCalls;
  ++g_state.comUninitCalls;
  if (g_state.comBalance == 0u) {
    ++g_state.invalidHandleOps;
  } else {
    --g_state.comBalance;
  }
}

void* fakeEnterMmcss() noexcept {
  std::lock_guard<std::mutex> lk(g_state.mtx);
  ++g_state.totalOsCalls;
  ++g_state.enterMmcssCalls;
  if (g_state.enterMmcssReturnsNull) {
    return nullptr;
  }
  for (rt::u32 i = 0u; i < kMaxFakeMmcss; ++i) {
    if (!g_state.mmcss[i].open) {
      g_state.mmcss[i].open = true;
      ++g_state.mmcssBalance;
      return &g_state.mmcss[i];
    }
  }
  return nullptr;
}

void fakeLeaveMmcss(void* mmcssHandle) noexcept {
  std::lock_guard<std::mutex> lk(g_state.mtx);
  ++g_state.totalOsCalls;
  ++g_state.leaveMmcssCalls;
  FakeMmcss* m = static_cast<FakeMmcss*>(mmcssHandle);
  if (m == nullptr) {
    ++g_state.invalidHandleOps;
    return;
  }
  if (!m->open) {
    ++g_state.doubleCloseCount;
    return;
  }
  m->open = false;
  --g_state.mmcssBalance;
}

rt::u32 fakeActivateProcessLoopback(rt::u32 targetPid, rt::u32 timeoutMs,
                                    void** outClient) noexcept {
  std::unique_lock<std::mutex> lk(g_state.mtx);
  ++g_state.totalOsCalls;
  const rt::u32 idx = g_state.activateCalls++;
  g_state.lastActivateTargetPid = targetPid;
  g_state.lastActivateTimeoutMs = timeoutMs;
  if (g_state.activateAdvanceClockNs > 0ull) {
    g_nowNs.fetch_add(g_state.activateAdvanceClockNs, std::memory_order_relaxed);
  }
  *outClient = nullptr;

  if (g_state.openClients != 0u) {
    g_state.clientReleasedBeforeNextActivate = false;
  }

  if (g_state.wedgeActivate) {
    g_state.insideActivate = true;
    g_state.cv.notify_all();
    g_state.cv.wait_for(lk, std::chrono::seconds(10),
                        [&]() { return g_state.activateUnblocked; });
    g_state.insideActivate = false;
  }

  const rt::u32 st = (idx < g_state.activateStatusCount)
                         ? g_state.activateStatusPerCall[idx]
                         : g_state.activateDefaultStatus;

  if (st == win::kS_Ok || g_state.activateWritesNonNullOnFail) {
    for (rt::u32 i = 0u; i < kMaxFakeClients; ++i) {
      if (!g_state.clients[i].open) {
        g_state.clients[i].open = true;
        g_state.clients[i].initialized = false;
        g_state.clients[i].started = false;
        ++g_state.openClients;
        *outClient = &g_state.clients[i];
        break;
      }
    }
  }
  return st;
}

rt::u32 fakeInitializeClient(void* client, const win::InitRung& rung) noexcept {
  std::lock_guard<std::mutex> lk(g_state.mtx);
  ++g_state.totalOsCalls;
  const rt::u32 idx = g_state.initializeCalls++;
  g_state.seenRungs.push_back(rung);

  FakeClient* c = static_cast<FakeClient*>(client);
  if (c == nullptr || !c->open) {
    ++g_state.invalidHandleOps;
    return win::kE_Fail;
  }
  const rt::u32 st = (idx < g_state.initStatusCount)
                         ? g_state.initStatusPerCall[idx]
                         : g_state.initDefaultStatus;
  if (st == win::kS_Ok) {
    c->initialized = true;
  }
  return st;
}

rt::u32 fakeSetEventHandle(void* client, void* packetEvent) noexcept {
  std::lock_guard<std::mutex> lk(g_state.mtx);
  ++g_state.totalOsCalls;
  ++g_state.setEventHandleCalls;
  FakeClient* c = static_cast<FakeClient*>(client);
  if (c == nullptr || !c->open || packetEvent == nullptr) {
    ++g_state.invalidHandleOps;
    return win::kE_Fail;
  }
  return g_state.setEventHandleStatus;
}

rt::u32 fakeGetCaptureClient(void* client, void** outCapture) noexcept {
  std::lock_guard<std::mutex> lk(g_state.mtx);
  ++g_state.totalOsCalls;
  ++g_state.getCaptureClientCalls;
  *outCapture = nullptr;
  FakeClient* c = static_cast<FakeClient*>(client);
  if (c == nullptr || !c->open) {
    ++g_state.invalidHandleOps;
    return win::kE_Fail;
  }
  if (g_state.getCaptureClientStatus != win::kS_Ok) {
    return g_state.getCaptureClientStatus;
  }
  for (rt::u32 i = 0u; i < kMaxFakeCaptures; ++i) {
    if (!g_state.captures[i].open) {
      g_state.captures[i].open = true;
      ++g_state.openCaptures;
      *outCapture = &g_state.captures[i];
      return win::kS_Ok;
    }
  }
  return win::kE_Fail;
}

rt::u32 fakeStartClient(void* client) noexcept {
  std::lock_guard<std::mutex> lk(g_state.mtx);
  ++g_state.totalOsCalls;
  ++g_state.startClientCalls;
  FakeClient* c = static_cast<FakeClient*>(client);
  if (c == nullptr || !c->open) {
    ++g_state.invalidHandleOps;
    return win::kE_Fail;
  }
  if (g_state.startClientStatus == win::kS_Ok) {
    c->started = true;
  }
  return g_state.startClientStatus;
}

rt::u32 fakeStopClient(void* client) noexcept {
  std::unique_lock<std::mutex> lk(g_state.mtx);
  ++g_state.totalOsCalls;
  ++g_state.stopClientCalls;
  FakeClient* c = static_cast<FakeClient*>(client);
  if (c == nullptr || !c->open) {
    ++g_state.invalidHandleOps;
    return win::kE_Fail;
  }
  if (g_state.wedgeStopClient) {
    g_state.insideStopClient = true;
    g_state.cv.notify_all();
    g_state.cv.wait_for(lk, std::chrono::seconds(10),
                        [&]() { return g_state.stopClientUnblocked; });
    g_state.insideStopClient = false;
  }
  c->started = false;
  return g_state.stopClientStatus;
}

void fakeReleaseCaptureClient(void* capture) noexcept {
  std::lock_guard<std::mutex> lk(g_state.mtx);
  ++g_state.totalOsCalls;
  ++g_state.releaseCaptureCalls;
  FakeCapture* cap = static_cast<FakeCapture*>(capture);
  if (cap == nullptr) {
    ++g_state.invalidHandleOps;
    return;
  }
  if (!cap->open) {
    ++g_state.doubleCloseCount;
    return;
  }
  cap->open = false;
  --g_state.openCaptures;
}

void fakeReleaseAudioClient(void* client) noexcept {
  std::lock_guard<std::mutex> lk(g_state.mtx);
  ++g_state.totalOsCalls;
  ++g_state.releaseAudioClientCalls;
  FakeClient* c = static_cast<FakeClient*>(client);
  if (c == nullptr) {
    ++g_state.invalidHandleOps;
    return;
  }
  if (!c->open) {
    ++g_state.doubleCloseCount;
    return;
  }
  c->open = false;
  --g_state.openClients;
}

win::WakeReason fakeWaitCaptureEvent(void* stopEvent, void* packetEvent,
                                     void* targetProc, rt::u32 timeoutMs) noexcept {
  if (stopEvent == nullptr || packetEvent == nullptr) {
    std::lock_guard<std::mutex> lk(g_state.mtx);
    ++g_state.invalidHandleOps;
    return win::WakeReason::kError;
  }

  std::unique_lock<std::mutex> lk(g_state.mtx);
  ++g_state.totalOsCalls;
  ++g_state.waitCaptureEventCalls;
  g_state.lastWaitHadTargetSyncHandle = (targetProc != nullptr);
  g_state.lastWaitTimeoutMs = timeoutMs;

  if (g_state.stopEventSignaled) {
    return win::WakeReason::kStop;
  }

  if (g_state.useRealThread && g_state.wakeQueue.empty()) {
    g_state.cv.wait_for(lk, std::chrono::seconds(10), [&]() {
      return g_state.stopEventSignaled || !g_state.wakeQueue.empty();
    });
  }

  if (g_state.stopEventSignaled) {
    return win::WakeReason::kStop;
  }
  if (g_state.wakeQueue.empty()) {
    return g_state.useRealThread ? win::WakeReason::kTimeout : win::WakeReason::kStop;
  }

  ScriptedWake w = std::move(g_state.wakeQueue.front());
  g_state.wakeQueue.pop_front();
  if (w.delayUs > 0u) {
    lk.unlock();
    std::this_thread::sleep_for(std::chrono::microseconds(w.delayUs));
    lk.lock();
    if (g_state.stopEventSignaled) {
      return win::WakeReason::kStop;
    }
  }

  if (w.reason == win::WakeReason::kAudio) {
    for (std::size_t i = 0u; i < w.packets.size(); ++i) {
      g_state.activePackets.push_back(std::move(w.packets[i]));
    }
  }
  return w.reason;
}

rt::u32 fakeGetNextPacketSize(void* capture, rt::u32* outFrames) noexcept {
  std::lock_guard<std::mutex> lk(g_state.mtx);
  ++g_state.totalOsCalls;
  ++g_state.getNextPacketSizeCalls;
  *outFrames = 0u;
  FakeCapture* cap = static_cast<FakeCapture*>(capture);
  if (cap == nullptr || !cap->open) {
    ++g_state.invalidHandleOps;
    return win::kE_Fail;
  }
  if (g_state.activePackets.empty()) {
    return win::kS_Ok;
  }
  const ScriptedPacket& pkt = g_state.activePackets.front();
  if (pkt.peekStatus != win::kS_Ok) {
    const rt::u32 st = pkt.peekStatus;
    g_state.activePackets.pop_front();
    return st;
  }
  *outFrames = pkt.peekFrames;
  return win::kS_Ok;
}

rt::u32 fakeGetBuffer(void* capture, const rt::u8** outData, rt::u32* outFrames,
                      rt::u32* outFlags) noexcept {
  std::unique_lock<std::mutex> lk(g_state.mtx);
  ++g_state.totalOsCalls;
  ++g_state.getBufferCalls;
  *outData = nullptr;
  *outFrames = 0u;
  *outFlags = 0u;

  FakeCapture* cap = static_cast<FakeCapture*>(capture);
  if (cap == nullptr || !cap->open) {
    ++g_state.invalidHandleOps;
    return win::kE_Fail;
  }
  if (g_state.activePackets.empty()) {
    return win::kAudclntS_BufferEmpty;
  }

  if (g_state.activePackets.front().blockInGetBufferUntilStopEvent) {
    g_state.inGetBuffer = true;
    g_state.cv.notify_all();
    g_state.cv.wait_for(lk, std::chrono::seconds(10),
                        [&]() { return g_state.stopEventSignaled; });
    g_state.inGetBuffer = false;
  }

  ScriptedPacket pkt = std::move(g_state.activePackets.front());
  g_state.activePackets.pop_front();

  if (pkt.getStatus != win::kS_Ok) {
    return pkt.getStatus;
  }

  g_state.activeDataScratch = std::move(pkt.data);
  g_state.pendingReleaseStatus = pkt.releaseStatus;
  *outData = pkt.nullData
                 ? nullptr
                 : (g_state.activeDataScratch.empty() ? nullptr
                                                      : g_state.activeDataScratch.data());
  *outFrames = pkt.getFrames;
  *outFlags = pkt.getFlags;
  return win::kS_Ok;
}

rt::u32 fakeReleaseBuffer(void* capture, rt::u32 framesRead) noexcept {
  std::lock_guard<std::mutex> lk(g_state.mtx);
  ++g_state.totalOsCalls;
  ++g_state.releaseBufferCalls;
  g_state.releaseBufferLastFrames = framesRead;
  FakeCapture* cap = static_cast<FakeCapture*>(capture);
  if (cap == nullptr || !cap->open) {
    ++g_state.invalidHandleOps;
    return win::kE_Fail;
  }
  return g_state.pendingReleaseStatus;
}

win::WasapiApi fakeWasapi() {
  win::WasapiApi api{};
  api.currentPid = &fakeCurrentPid;
  api.openProcessSnapshot = &fakeOpenProcessSnapshot;
  api.lookupParent = &fakeLookupParent;
  api.closeProcessSnapshot = &fakeCloseProcessSnapshot;
  api.createEvent = &fakeCreateEvent;
  api.setEvent = &fakeSetEvent;
  api.closeHandle = &fakeCloseHandle;
  api.spawnThread = &fakeSpawnThread;
  api.waitSingle = &fakeWaitSingle;
  api.openTargetSyncHandle = &fakeOpenTargetSyncHandle;
  api.comInitMta = &fakeComInitMta;
  api.comUninit = &fakeComUninit;
  api.enterMmcss = &fakeEnterMmcss;
  api.leaveMmcss = &fakeLeaveMmcss;
  api.activateProcessLoopback = &fakeActivateProcessLoopback;
  api.initializeClient = &fakeInitializeClient;
  api.setEventHandle = &fakeSetEventHandle;
  api.getCaptureClient = &fakeGetCaptureClient;
  api.startClient = &fakeStartClient;
  api.stopClient = &fakeStopClient;
  api.releaseCaptureClient = &fakeReleaseCaptureClient;
  api.releaseAudioClient = &fakeReleaseAudioClient;
  api.waitCaptureEvent = &fakeWaitCaptureEvent;
  api.getNextPacketSize = &fakeGetNextPacketSize;
  api.getBuffer = &fakeGetBuffer;
  api.releaseBuffer = &fakeReleaseBuffer;
  return api;
}

// ---------------------------------------------------------------------------
// Test sink, host, and payload helpers
// ---------------------------------------------------------------------------

struct Sink {
  rt::u8 storage[static_cast<std::size_t>(rt::kRingSlots) *
                 static_cast<std::size_t>(rt::kQuantumBytes)];
  rt::QuantumRing ring;
  rt::QuantumPump pump;
  Sink()
      : storage(),
        ring(storage, sizeof(storage), rt::kRingSlots, rt::kQuantumBytes),
        pump(ring, nullptr, nullptr) {
    CHECK(ring.valid());
  }
};

rt::u64 fakeNowNs() noexcept {
  return g_nowNs.fetch_add(g_nowStepNs.load(std::memory_order_relaxed),
                           std::memory_order_relaxed);
}
void fakeSleep(rt::u32) noexcept {}

rt::HostServices fakeHost() {
  rt::HostServices h = {nullptr, nullptr, &fakeNowNs, &fakeSleep};
  return h;
}

rt::CaptureTarget oneTarget(rt::u32 pid) {
  rt::CaptureTarget t{};
  const rt::u32 pids[1] = {pid};
  CHECK(rt::buildTarget(pids, 1u, true, &t));
  return t;
}

std::vector<rt::u8> makeFloat32StereoBytes(rt::u32 frames, float value) {
  const std::size_t sampleCount = static_cast<std::size_t>(frames) * 2u;
  std::vector<rt::u8> out(sampleCount * sizeof(float));
  for (std::size_t i = 0u; i < sampleCount; ++i) {
    std::memcpy(&out[i * sizeof(float)], &value, sizeof(float));
  }
  return out;
}

std::vector<rt::u8> makePatternBytes(std::size_t bytes, rt::u8 pattern) {
  return std::vector<rt::u8>(bytes, pattern);
}

bool waitUntilCondition(bool (*pred)(), rt::u32 timeoutMs = 5000u) {
  const std::chrono::steady_clock::time_point deadline =
      std::chrono::steady_clock::now() + std::chrono::milliseconds(timeoutMs);
  while (std::chrono::steady_clock::now() < deadline) {
    {
      std::lock_guard<std::mutex> lk(g_state.mtx);
      if (pred()) {
        return true;
      }
    }
    std::this_thread::sleep_for(std::chrono::microseconds(200));
  }
  std::lock_guard<std::mutex> lk(g_state.mtx);
  return pred();
}

}  // namespace

// ===========================================================================
// A. Floor predicate & below-floor enforcement
// ===========================================================================

static void test_floor_predicateMatrix() {
  CHECK(win::meetsLoopbackFloor(0u, 26300u) == false);
  CHECK(win::meetsLoopbackFloor(6u, 26300u) == false);
  CHECK(win::meetsLoopbackFloor(9u, 99999u) == false);
  CHECK(win::meetsLoopbackFloor(10u, 0u) == false);
  CHECK(win::meetsLoopbackFloor(10u, 19045u) == false);
  CHECK(win::meetsLoopbackFloor(10u, 20347u) == false);
  CHECK(win::meetsLoopbackFloor(10u, 20348u) == true);
  CHECK(win::meetsLoopbackFloor(10u, 22621u) == true);
  CHECK(win::meetsLoopbackFloor(10u, 26300u) == true);
  CHECK(win::meetsLoopbackFloor(11u, 0u) == false);
  CHECK(win::meetsLoopbackFloor(11u, 1u) == true);
}

static void test_floor_availableForThisOsMatchesFloor() {
  resetFake();
  const win::WasapiApi api = fakeWasapi();

  win::LoopbackBackend belowBuild(api, 10u, 20347u);
  CHECK(belowBuild.availableForThisOs() == false);

  win::LoopbackBackend belowMajor(api, 9u, 99999u);
  CHECK(belowMajor.availableForThisOs() == false);

  win::LoopbackBackend zeroMajor(api, 0u, 26300u);
  CHECK(zeroMajor.availableForThisOs() == false);

  win::LoopbackBackend atFloor(api, 10u, 20348u);
  CHECK(atFloor.availableForThisOs() == true);

  win::LoopbackBackend win11(api, 10u, 26300u);
  CHECK(win11.availableForThisOs() == true);

  win::LoopbackBackend futureMajorZeroBuild(api, 11u, 0u);
  CHECK(futureMajorZeroBuild.availableForThisOs() == false);

  win::LoopbackBackend futureMajor(api, 11u, 1u);
  CHECK(futureMajor.availableForThisOs() == true);
}

static void test_floor_startBelowFloorRefusesWithZeroWasapiCalls() {
  resetFake();
  setupValidDesktopTree();
  const win::WasapiApi api = fakeWasapi();
  win::LoopbackBackend backend(api, 10u, 20347u);
  Sink sink;
  const rt::CaptureTarget target = oneTarget(40u);

  CHECK(backend.start(target, sink.pump, fakeHost()) == rt::BackendStart::kUnsupportedOs);
  CHECK(g_state.totalOsCalls == 0u);
  assertNoOsLeaks();
}

// ===========================================================================
// B. Pre-OS target admission (zero OS calls asserted, leaves spent_ false)
// ===========================================================================

static void test_admit_systemMixEmptyRefusedAndLeavesUsable() {
  resetFake();
  setupValidDesktopTree();
  const win::WasapiApi api = fakeWasapi();
  win::LoopbackBackend backend(api, 10u, 26300u);
  Sink sink;

  rt::CaptureTarget mix{};
  mix.scope = rt::CaptureScope::kSystemMix;
  mix.pidCount = 0u;
  mix.allowDescendants = true;

  CHECK(backend.start(mix, sink.pump, fakeHost()) == rt::BackendStart::kNoTarget);
  CHECK(g_state.totalOsCalls == 0u);

  CHECK(backend.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kOk);
  backend.stop();
  assertNoOsLeaks();
}

static void test_admit_systemMixNonEmptyRefusedAndLeavesUsable() {
  resetFake();
  setupValidDesktopTree();
  const win::WasapiApi api = fakeWasapi();
  win::LoopbackBackend backend(api, 10u, 26300u);
  Sink sink;

  rt::CaptureTarget mix = oneTarget(40u);
  mix.scope = rt::CaptureScope::kSystemMix;

  CHECK(backend.start(mix, sink.pump, fakeHost()) == rt::BackendStart::kNoTarget);
  CHECK(g_state.totalOsCalls == 0u);

  CHECK(backend.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kOk);
  backend.stop();
  assertNoOsLeaks();
}

static void test_admit_pidCountZeroRefusedAndLeavesUsable() {
  resetFake();
  setupValidDesktopTree();
  const win::WasapiApi api = fakeWasapi();
  win::LoopbackBackend backend(api, 10u, 26300u);
  Sink sink;

  rt::CaptureTarget target{};
  target.scope = rt::CaptureScope::kProcessList;
  target.pidCount = 0u;
  target.allowDescendants = true;

  CHECK(backend.start(target, sink.pump, fakeHost()) == rt::BackendStart::kNoTarget);
  CHECK(g_state.totalOsCalls == 0u);

  CHECK(backend.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kOk);
  backend.stop();
  assertNoOsLeaks();
}

static void test_admit_pidCountTwoRefusedAndLeavesUsable() {
  resetFake();
  setupValidDesktopTree();
  const win::WasapiApi api = fakeWasapi();
  win::LoopbackBackend backend(api, 10u, 26300u);
  Sink sink;

  rt::CaptureTarget target = oneTarget(40u);
  target.pidCount = 2u;
  target.pids[1] = 41u;

  CHECK(backend.start(target, sink.pump, fakeHost()) == rt::BackendStart::kNoTarget);
  CHECK(g_state.totalOsCalls == 0u);

  CHECK(backend.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kOk);
  backend.stop();
  assertNoOsLeaks();
}

static void test_admit_pidCountOverMaxRefusedAndLeavesUsable() {
  resetFake();
  setupValidDesktopTree();
  const win::WasapiApi api = fakeWasapi();
  win::LoopbackBackend backend(api, 10u, 26300u);
  Sink sink;

  rt::CaptureTarget target = oneTarget(40u);
  target.pidCount = static_cast<rt::u8>(rt::kMaxTargetPids + 1u);

  CHECK(backend.start(target, sink.pump, fakeHost()) == rt::BackendStart::kNoTarget);
  CHECK(g_state.totalOsCalls == 0u);

  CHECK(backend.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kOk);
  backend.stop();
  assertNoOsLeaks();
}

static void test_admit_allowDescendantsFalseRefusedAndLeavesUsable() {
  resetFake();
  setupValidDesktopTree();
  const win::WasapiApi api = fakeWasapi();
  win::LoopbackBackend backend(api, 10u, 26300u);
  Sink sink;

  rt::CaptureTarget target{};
  const rt::u32 pids[1] = {40u};
  CHECK(rt::buildTarget(pids, 1u, false, &target));

  CHECK(backend.start(target, sink.pump, fakeHost()) == rt::BackendStart::kNoTarget);
  CHECK(g_state.totalOsCalls == 0u);

  CHECK(backend.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kOk);
  backend.stop();
  assertNoOsLeaks();
}

static void test_admit_systemPidsZeroThroughFourRefusedAndLeavesUsable() {
  resetFake();
  setupValidDesktopTree();
  const win::WasapiApi api = fakeWasapi();
  win::LoopbackBackend backend(api, 10u, 26300u);
  Sink sink;

  for (rt::u32 pid = 0u; pid <= 4u; ++pid) {
    rt::CaptureTarget target{};
    target.scope = rt::CaptureScope::kProcessList;
    target.pidCount = 1u;
    target.allowDescendants = true;
    target.pids[0] = pid;
    CHECK(backend.start(target, sink.pump, fakeHost()) == rt::BackendStart::kNoTarget);
    CHECK(g_state.totalOsCalls == 0u);
  }

  CHECK(backend.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kOk);
  backend.stop();
  assertNoOsLeaks();
}

// ===========================================================================
// C. Bidirectional host-subtree exclusion
// ===========================================================================

static void test_tree_siblingUnderExplorerWithExitedUserinitAdmitted() {
  resetFake();
  setupValidDesktopTree();
  // Also give target (40) a child (41) to confirm subtree targets under explorer work.
  setParent(41u, win::ParentLookup::kFound, 40u);
  const win::WasapiApi api = fakeWasapi();
  win::LoopbackBackend backend(api, 10u, 26300u);
  Sink sink;

  CHECK(backend.start(oneTarget(41u), sink.pump, fakeHost()) == rt::BackendStart::kOk);
  CHECK(g_state.openSnapshotCalls == 1u);
  CHECK(g_state.closeSnapshotCalls == 1u);
  backend.stop();
  assertNoOsLeaks();
}

static void test_tree_targetEqualsSelfPidRefused() {
  resetFake();
  setupValidDesktopTree();
  const win::WasapiApi api = fakeWasapi();
  win::LoopbackBackend backend(api, 10u, 26300u);
  Sink sink;

  CHECK(backend.start(oneTarget(g_state.selfPid), sink.pump, fakeHost()) ==
        rt::BackendStart::kNoTarget);
  CHECK(g_state.openSnapshotCalls == 0u);
  CHECK(g_state.createEventCalls == 0u);
  assertNoOsLeaks();
}

static void test_tree_targetEqualsHostRootPidRefused() {
  resetFake();
  setupValidDesktopTree();
  const win::WasapiApi api = fakeWasapi();
  win::LoopbackBackend backend(api, 10u, 26300u);
  Sink sink;

  CHECK(backend.start(oneTarget(20u), sink.pump, fakeHost()) ==
        rt::BackendStart::kNoTarget);
  CHECK(g_state.openSnapshotCalls == 1u);
  CHECK(g_state.closeSnapshotCalls == 1u);
  CHECK(g_state.createEventCalls == 0u);
  assertNoOsLeaks();
}

static void test_tree_targetChildOrGrandchildOfHostRootRefused() {
  resetFake();
  setupValidDesktopTree();
  // 20 (hostRoot) <- 21 (renderer) <- 22 (utility)
  setParent(21u, win::ParentLookup::kFound, 20u);
  setParent(22u, win::ParentLookup::kFound, 21u);

  const win::WasapiApi api = fakeWasapi();
  win::LoopbackBackend backend(api, 10u, 26300u);
  Sink sink;

  CHECK(backend.start(oneTarget(21u), sink.pump, fakeHost()) ==
        rt::BackendStart::kNoTarget);
  CHECK(backend.start(oneTarget(22u), sink.pump, fakeHost()) ==
        rt::BackendStart::kNoTarget);
  CHECK(g_state.createEventCalls == 0u);
  assertNoOsLeaks();
}

static void test_tree_targetChildOfSelfPidRefused() {
  resetFake();
  setupValidDesktopTree();
  setParent(31u, win::ParentLookup::kFound, g_state.selfPid);

  const win::WasapiApi api = fakeWasapi();
  win::LoopbackBackend backend(api, 10u, 26300u);
  Sink sink;

  CHECK(backend.start(oneTarget(31u), sink.pump, fakeHost()) ==
        rt::BackendStart::kNoTarget);
  CHECK(g_state.createEventCalls == 0u);
  assertNoOsLeaks();
}

static void test_tree_targetParentOrGrandparentOfHostRootRefused() {
  resetFake();
  // wt.exe (8) -> kChainRoot; explorer.exe (10) -> 8; hostRoot (20) -> 10; self (30) -> 20
  g_state.selfPid = 30u;
  setParent(8u, win::ParentLookup::kChainRoot, 0u);
  setParent(10u, win::ParentLookup::kFound, 8u);
  setParent(20u, win::ParentLookup::kFound, 10u);
  setParent(30u, win::ParentLookup::kFound, 20u);

  const win::WasapiApi api = fakeWasapi();
  win::LoopbackBackend backend(api, 10u, 26300u);
  Sink sink;

  // Parent (explorer.exe = 10)
  CHECK(backend.start(oneTarget(10u), sink.pump, fakeHost()) ==
        rt::BackendStart::kNoTarget);
  // Grandparent (wt.exe = 8)
  CHECK(backend.start(oneTarget(8u), sink.pump, fakeHost()) ==
        rt::BackendStart::kNoTarget);
  CHECK(g_state.createEventCalls == 0u);
  assertNoOsLeaks();
}

static void test_tree_targetMissingFromSnapshotRefused() {
  resetFake();
  setupValidDesktopTree();
  const win::WasapiApi api = fakeWasapi();
  win::LoopbackBackend backend(api, 10u, 26300u);
  Sink sink;

  // PID 99 defaults to ParentLookup::kError (absent from snapshot).
  CHECK(backend.start(oneTarget(99u), sink.pump, fakeHost()) ==
        rt::BackendStart::kNoTarget);
  CHECK(g_state.createEventCalls == 0u);
  assertNoOsLeaks();
}

static void test_tree_selfParentMissingExitedOrBelowMinPidRefused() {
  const win::WasapiApi api = fakeWasapi();
  Sink sink;

  // Case 1: selfPid parent lookup returns kChainRoot (exited parent).
  resetFake();
  setupValidDesktopTree();
  setParent(g_state.selfPid, win::ParentLookup::kChainRoot, 0u);
  {
    win::LoopbackBackend b(api, 10u, 26300u);
    CHECK(b.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kNoTarget);
    CHECK(g_state.createEventCalls == 0u);
    assertNoOsLeaks();
  }

  // Case 2: selfPid missing from snapshot (kError).
  resetFake();
  setupValidDesktopTree();
  setParent(g_state.selfPid, win::ParentLookup::kError, 0u);
  {
    win::LoopbackBackend b(api, 10u, 26300u);
    CHECK(b.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kNoTarget);
    CHECK(g_state.createEventCalls == 0u);
    assertNoOsLeaks();
  }

  // Case 3: selfPid parent < kMinUserPid (e.g. PID 4).
  resetFake();
  setupValidDesktopTree();
  setParent(g_state.selfPid, win::ParentLookup::kFound, 4u);
  {
    win::LoopbackBackend b(api, 10u, 26300u);
    CHECK(b.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kNoTarget);
    CHECK(g_state.createEventCalls == 0u);
    assertNoOsLeaks();
  }

  // Case 4: selfPid itself < kMinUserPid.
  resetFake();
  setupValidDesktopTree();
  g_state.selfPid = 4u;
  {
    win::LoopbackBackend b(api, 10u, 26300u);
    CHECK(b.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kNoTarget);
    CHECK(g_state.openSnapshotCalls == 0u);
    assertNoOsLeaks();
  }
}

static void test_tree_cycleAndDepthOverflowInTargetAndHostWalkRefused() {
  const win::WasapiApi api = fakeWasapi();
  Sink sink;

  // Case 1: 2-node cycle in target walk (40 -> 41 -> 40).
  resetFake();
  setupValidDesktopTree();
  setParent(40u, win::ParentLookup::kFound, 41u);
  setParent(41u, win::ParentLookup::kFound, 40u);
  {
    win::LoopbackBackend b(api, 10u, 26300u);
    CHECK(b.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kNoTarget);
    CHECK(g_state.createEventCalls == 0u);
    assertNoOsLeaks();
  }

  // Case 2: self-loop in target walk (40 -> 40).
  resetFake();
  setupValidDesktopTree();
  setParent(40u, win::ParentLookup::kFound, 40u);
  {
    win::LoopbackBackend b(api, 10u, 26300u);
    CHECK(b.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kNoTarget);
    CHECK(g_state.createEventCalls == 0u);
    assertNoOsLeaks();
  }

  // Case 3: depth > kMaxAncestorDepth (32) in target walk (35 hops to kChainRoot).
  resetFake();
  setupValidDesktopTree();
  for (rt::u32 p = 100u; p < 135u; ++p) {
    setParent(p, win::ParentLookup::kFound, p + 1u);
  }
  setParent(135u, win::ParentLookup::kChainRoot, 0u);
  {
    win::LoopbackBackend b(api, 10u, 26300u);
    CHECK(b.start(oneTarget(100u), sink.pump, fakeHost()) == rt::BackendStart::kNoTarget);
    CHECK(g_state.createEventCalls == 0u);
    assertNoOsLeaks();
  }

  // Case 4: 2-node cycle in host walk (20 -> 21 -> 20).
  resetFake();
  setupValidDesktopTree();
  setParent(20u, win::ParentLookup::kFound, 21u);
  setParent(21u, win::ParentLookup::kFound, 20u);
  {
    win::LoopbackBackend b(api, 10u, 26300u);
    CHECK(b.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kNoTarget);
    CHECK(g_state.createEventCalls == 0u);
    assertNoOsLeaks();
  }

  // Case 5: depth > kMaxAncestorDepth (32) in host walk (35 hops to kChainRoot).
  resetFake();
  setupValidDesktopTree();
  setParent(20u, win::ParentLookup::kFound, 150u);
  for (rt::u32 p = 150u; p < 185u; ++p) {
    setParent(p, win::ParentLookup::kFound, p + 1u);
  }
  setParent(185u, win::ParentLookup::kChainRoot, 0u);
  {
    win::LoopbackBackend b(api, 10u, 26300u);
    CHECK(b.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kNoTarget);
    CHECK(g_state.createEventCalls == 0u);
    assertNoOsLeaks();
  }
}

static void test_tree_openProcessSnapshotFailureIsDeviceError() {
  resetFake();
  setupValidDesktopTree();
  g_state.openSnapshotStatus = 0x80070005u;
  g_state.openSnapshotReturnsNonNullOnFail = true;

  const win::WasapiApi api = fakeWasapi();
  win::LoopbackBackend backend(api, 10u, 26300u);
  Sink sink;

  CHECK(backend.start(oneTarget(40u), sink.pump, fakeHost()) ==
        rt::BackendStart::kDeviceError);
  CHECK(backend.failStage() == win::StartStage::kSnapshotProcesses);
  CHECK(backend.lastDeviceStatus() == 0x80070005u);
  CHECK(g_state.closeSnapshotCalls == 1u);
  CHECK(g_state.createEventCalls == 0u);
  assertNoOsLeaks();

  // Also check kS_Ok with null snapshot pointer -> kE_Fail.
  resetFake();
  setupValidDesktopTree();
  g_state.openSnapshotStatus = win::kS_Ok;
  g_state.openSnapshotReturnsNullOnOk = true;
  CHECK(backend.start(oneTarget(40u), sink.pump, fakeHost()) ==
        rt::BackendStart::kDeviceError);
  CHECK(backend.failStage() == win::StartStage::kSnapshotProcesses);
  CHECK(backend.lastDeviceStatus() == win::kE_Fail);
  assertNoOsLeaks();
}

// ===========================================================================
// D. 4-rung float32 Initialize ladder & setup unwind
// ===========================================================================

static void test_init_rung0SucceedsImmediatelyWithExactS2Params() {
  resetFake();
  setupValidDesktopTree();
  const win::WasapiApi api = fakeWasapi();
  win::LoopbackBackend backend(api, 10u, 26300u);
  Sink sink;

  CHECK(backend.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kOk);
  {
    std::lock_guard<std::mutex> lk(g_state.mtx);
    CHECK(g_state.activateCalls == 1u);
    CHECK(g_state.lastActivateTargetPid == 40u);
    CHECK(g_state.lastActivateTimeoutMs == win::LoopbackBackend::kActivateTimeoutMs);
    CHECK(g_state.initializeCalls == 1u);
    CHECK(g_state.seenRungs.size() == 1u);
    CHECK(g_state.seenRungs[0].encoding == win::FormatEncoding::kFloat32Extensible);
    CHECK(g_state.seenRungs[0].sampleRate == 48000u);
    CHECK(g_state.seenRungs[0].channelCount == 2u);
    CHECK(g_state.seenRungs[0].hnsBufferDuration == 0ull);
    CHECK(g_state.seenRungs[0].hnsPeriodicity == 0ull);
  }
  backend.stop();
  assertNoOsLeaks();
}

static void test_init_rung0UnsupportedFormatWalksToRung1AndReleasesClient0() {
  resetFake();
  setupValidDesktopTree();
  g_state.initStatusCount = 2u;
  g_state.initStatusPerCall[0] = win::kAudclntE_UnsupportedFormat;
  g_state.initStatusPerCall[1] = win::kS_Ok;

  const win::WasapiApi api = fakeWasapi();
  win::LoopbackBackend backend(api, 10u, 26300u);
  Sink sink;

  CHECK(backend.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kOk);
  {
    std::lock_guard<std::mutex> lk(g_state.mtx);
    CHECK(g_state.activateCalls == 2u);
    CHECK(g_state.clientReleasedBeforeNextActivate == true);
    CHECK(g_state.releaseAudioClientCalls == 1u);
    CHECK(g_state.seenRungs.size() == 2u);
    CHECK(g_state.seenRungs[1].encoding == win::FormatEncoding::kFloat32Plain);
    CHECK(g_state.seenRungs[1].sampleRate == 48000u);
    CHECK(g_state.seenRungs[1].channelCount == 2u);
    CHECK(g_state.seenRungs[1].hnsBufferDuration == 0ull);
    CHECK(g_state.seenRungs[1].hnsPeriodicity == 0ull);
  }
  backend.stop();
  CHECK(g_state.releaseAudioClientCalls == 2u);
  assertNoOsLeaks();
}

static void test_init_walksRungs0Through3OnDifferentRetryableErrors() {
  resetFake();
  setupValidDesktopTree();
  g_state.initStatusCount = 4u;
  g_state.initStatusPerCall[0] = win::kAudclntE_UnsupportedFormat;
  g_state.initStatusPerCall[1] = win::kE_InvalidArg;
  g_state.initStatusPerCall[2] = win::kAudclntE_InvalidDevicePeriod;
  g_state.initStatusPerCall[3] = win::kS_Ok;

  const win::WasapiApi api = fakeWasapi();
  win::LoopbackBackend backend(api, 10u, 26300u);
  Sink sink;

  CHECK(backend.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kOk);
  {
    std::lock_guard<std::mutex> lk(g_state.mtx);
    CHECK(g_state.activateCalls == 4u);
    CHECK(g_state.clientReleasedBeforeNextActivate == true);
    CHECK(g_state.releaseAudioClientCalls == 3u);
    CHECK(g_state.seenRungs.size() == 4u);

    CHECK(g_state.seenRungs[0].encoding == win::FormatEncoding::kFloat32Extensible);
    CHECK(g_state.seenRungs[0].hnsBufferDuration == 0ull);
    CHECK(g_state.seenRungs[1].encoding == win::FormatEncoding::kFloat32Plain);
    CHECK(g_state.seenRungs[1].hnsBufferDuration == 0ull);
    CHECK(g_state.seenRungs[2].encoding == win::FormatEncoding::kFloat32Extensible);
    CHECK(g_state.seenRungs[2].hnsBufferDuration == 200000ull);
    CHECK(g_state.seenRungs[3].encoding == win::FormatEncoding::kFloat32Plain);
    CHECK(g_state.seenRungs[3].sampleRate == 48000u);
    CHECK(g_state.seenRungs[3].channelCount == 2u);
    CHECK(g_state.seenRungs[3].hnsBufferDuration == 200000ull);
    CHECK(g_state.seenRungs[3].hnsPeriodicity == 0ull);
  }
  backend.stop();
  CHECK(g_state.releaseAudioClientCalls == 4u);
  assertNoOsLeaks();
}

static void test_init_all4RungsFailRetryableReturnsUnsupportedFormatAndUnwinds() {
  resetFake();
  setupValidDesktopTree();
  g_state.initStatusCount = 4u;
  g_state.initStatusPerCall[0] = win::kAudclntE_UnsupportedFormat;
  g_state.initStatusPerCall[1] = win::kE_InvalidArg;
  g_state.initStatusPerCall[2] = win::kAudclntE_InvalidDevicePeriod;
  g_state.initStatusPerCall[3] = win::kAudclntE_BufferSizeError;

  const win::WasapiApi api = fakeWasapi();
  win::LoopbackBackend backend(api, 10u, 26300u);
  Sink sink;

  CHECK(backend.start(oneTarget(40u), sink.pump, fakeHost()) ==
        rt::BackendStart::kUnsupportedFormat);
  CHECK(backend.failStage() == win::StartStage::kInitialize);
  CHECK(backend.lastDeviceStatus() == win::kAudclntE_BufferSizeError);
  CHECK(g_state.activateCalls == 4u);
  CHECK(g_state.initializeCalls == 4u);
  CHECK(g_state.releaseAudioClientCalls == 4u);
  CHECK(g_state.comUninitCalls == 1u);
  CHECK(g_state.leaveMmcssCalls == 1u);
  assertNoOsLeaks();
}

static void test_init_nonRetryableErrorAbortsOnRung0() {
  resetFake();
  setupValidDesktopTree();
  g_state.initDefaultStatus = win::kE_Fail;

  const win::WasapiApi api = fakeWasapi();
  win::LoopbackBackend backend(api, 10u, 26300u);
  Sink sink;

  CHECK(backend.start(oneTarget(40u), sink.pump, fakeHost()) ==
        rt::BackendStart::kDeviceError);
  CHECK(backend.failStage() == win::StartStage::kInitialize);
  CHECK(backend.lastDeviceStatus() == win::kE_Fail);
  CHECK(g_state.activateCalls == 1u);
  CHECK(g_state.initializeCalls == 1u);
  CHECK(g_state.releaseAudioClientCalls == 1u);
  assertNoOsLeaks();
}

static void test_init_accessDeniedOnActivateAndInitializeReturnsPermissionDenied() {
  const win::WasapiApi api = fakeWasapi();
  Sink sink;

  // Case 1: kE_AccessDenied on activate (even if outClient was populated).
  resetFake();
  setupValidDesktopTree();
  g_state.activateDefaultStatus = win::kE_AccessDenied;
  g_state.activateWritesNonNullOnFail = true;
  {
    win::LoopbackBackend b(api, 10u, 26300u);
    CHECK(b.start(oneTarget(40u), sink.pump, fakeHost()) ==
          rt::BackendStart::kPermissionDenied);
    CHECK(b.failStage() == win::StartStage::kActivate);
    CHECK(b.lastDeviceStatus() == win::kE_AccessDenied);
    CHECK(g_state.activateCalls == 1u);
    CHECK(g_state.initializeCalls == 0u);
    CHECK(g_state.releaseAudioClientCalls == 1u);
    assertNoOsLeaks();
  }

  // Case 2: kE_AccessDenied on initialize.
  resetFake();
  setupValidDesktopTree();
  g_state.initDefaultStatus = win::kE_AccessDenied;
  {
    win::LoopbackBackend b(api, 10u, 26300u);
    CHECK(b.start(oneTarget(40u), sink.pump, fakeHost()) ==
          rt::BackendStart::kPermissionDenied);
    CHECK(b.failStage() == win::StartStage::kInitialize);
    CHECK(b.lastDeviceStatus() == win::kE_AccessDenied);
    CHECK(g_state.activateCalls == 1u);
    CHECK(g_state.initializeCalls == 1u);
    CHECK(g_state.releaseAudioClientCalls == 1u);
    assertNoOsLeaks();
  }
}

static void test_init_activateTimeoutAbortsImmediatelyWithoutRetry() {
  resetFake();
  setupValidDesktopTree();
  g_state.activateDefaultStatus = win::kStatusActivateTimeout;

  const win::WasapiApi api = fakeWasapi();
  win::LoopbackBackend backend(api, 10u, 26300u);
  Sink sink;

  CHECK(backend.start(oneTarget(40u), sink.pump, fakeHost()) ==
        rt::BackendStart::kDeviceError);
  CHECK(backend.failStage() == win::StartStage::kActivateTimeout);
  CHECK(backend.lastDeviceStatus() == win::kStatusActivateTimeout);
  CHECK(g_state.activateCalls == 1u);
  CHECK(g_state.initializeCalls == 0u);
  assertNoOsLeaks();
}

static void test_setup_partialFailuresAtEveryStageUnwindCleanly() {
  const win::WasapiApi api = fakeWasapi();
  Sink sink;

  // 1. createEvent fails on stopEvent (call 1), even writing non-null on fail
  resetFake();
  setupValidDesktopTree();
  g_state.failCreateEventOnCall = 1u;
  g_state.failCreateEventStatus = 0x8007000Eu;
  g_state.createEventWritesNonNullOnFail = true;
  {
    win::LoopbackBackend b(api, 10u, 26300u);
    CHECK(b.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kDeviceError);
    CHECK(b.failStage() == win::StartStage::kCreateEvent);
    CHECK(b.lastDeviceStatus() == 0x8007000Eu);
    assertNoOsLeaks();
  }

  // 2. createEvent fails on startDoneEvent (call 2) -> closes stopEvent
  resetFake();
  setupValidDesktopTree();
  g_state.failCreateEventOnCall = 2u;
  g_state.failCreateEventStatus = 0x8007000Eu;
  g_state.createEventWritesNonNullOnFail = true;
  {
    win::LoopbackBackend b(api, 10u, 26300u);
    CHECK(b.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kDeviceError);
    CHECK(b.failStage() == win::StartStage::kCreateEvent);
    // Closes startDoneEvent (non-null on fail), stopEvent, and pinned targetProc.
    CHECK(g_state.closeHandleCalls == 3u);
    assertNoOsLeaks();
  }

  // 3. spawnThread fails -> closes both JS events
  resetFake();
  setupValidDesktopTree();
  g_state.spawnThreadStatus = 0x80070008u;
  g_state.spawnThreadWritesNonNullOnFail = true;
  {
    win::LoopbackBackend b(api, 10u, 26300u);
    CHECK(b.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kDeviceError);
    CHECK(b.failStage() == win::StartStage::kSpawnThread);
    CHECK(b.lastDeviceStatus() == 0x80070008u);
    assertNoOsLeaks();
  }

  // 4. comInitMta fails -> does NOT call comUninit, closes handles
  resetFake();
  setupValidDesktopTree();
  g_state.comInitStatus = 0x80010106u;
  {
    win::LoopbackBackend b(api, 10u, 26300u);
    CHECK(b.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kDeviceError);
    CHECK(b.failStage() == win::StartStage::kComInit);
    CHECK(b.lastDeviceStatus() == 0x80010106u);
    CHECK(g_state.comUninitCalls == 0u);
    CHECK(g_state.enterMmcssCalls == 0u);
    assertNoOsLeaks();
  }

  // 5. createEvent fails on packetEvent (call 3) -> unwinds client, MMCSS, COM
  resetFake();
  setupValidDesktopTree();
  g_state.failCreateEventOnCall = 3u;
  g_state.failCreateEventStatus = 0x800700AAu;
  {
    win::LoopbackBackend b(api, 10u, 26300u);
    CHECK(b.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kDeviceError);
    CHECK(b.failStage() == win::StartStage::kCreateEvent);
    CHECK(b.lastDeviceStatus() == 0x800700AAu);
    CHECK(g_state.releaseAudioClientCalls == 1u);
    CHECK(g_state.leaveMmcssCalls == 1u);
    CHECK(g_state.comUninitCalls == 1u);
    assertNoOsLeaks();
  }

  // 6. setEventHandle fails -> unwinds packetEvent, client, MMCSS, COM
  resetFake();
  setupValidDesktopTree();
  g_state.setEventHandleStatus = 0x80004005u;
  {
    win::LoopbackBackend b(api, 10u, 26300u);
    CHECK(b.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kDeviceError);
    CHECK(b.failStage() == win::StartStage::kSetEventHandle);
    CHECK(b.lastDeviceStatus() == 0x80004005u);
    CHECK(g_state.releaseAudioClientCalls == 1u);
    CHECK(g_state.leaveMmcssCalls == 1u);
    CHECK(g_state.comUninitCalls == 1u);
    assertNoOsLeaks();
  }

  // 7. getCaptureClient fails -> unwinds packetEvent, client, MMCSS, COM
  resetFake();
  setupValidDesktopTree();
  g_state.getCaptureClientStatus = 0x88890004u;
  {
    win::LoopbackBackend b(api, 10u, 26300u);
    CHECK(b.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kDeviceError);
    CHECK(b.failStage() == win::StartStage::kGetCaptureClient);
    CHECK(b.lastDeviceStatus() == 0x88890004u);
    CHECK(g_state.releaseAudioClientCalls == 1u);
    CHECK(g_state.leaveMmcssCalls == 1u);
    CHECK(g_state.comUninitCalls == 1u);
    assertNoOsLeaks();
  }

  // 8. startClient fails -> stopClient NOT called; releases capture, client, packetEvent, MMCSS, COM
  resetFake();
  setupValidDesktopTree();
  g_state.startClientStatus = 0x88890010u;
  {
    win::LoopbackBackend b(api, 10u, 26300u);
    CHECK(b.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kDeviceError);
    CHECK(b.failStage() == win::StartStage::kStartClient);
    CHECK(b.lastDeviceStatus() == 0x88890010u);
    CHECK(g_state.stopClientCalls == 0u);
    CHECK(g_state.releaseCaptureCalls == 1u);
    CHECK(g_state.releaseAudioClientCalls == 1u);
    CHECK(g_state.leaveMmcssCalls == 1u);
    CHECK(g_state.comUninitCalls == 1u);
    assertNoOsLeaks();
  }
}

static void test_setup_comInitSFalseIsAdmittedAndStillCallsComUninit() {
  resetFake();
  setupValidDesktopTree();
  g_state.comInitStatus = win::kS_False;

  const win::WasapiApi api = fakeWasapi();
  win::LoopbackBackend backend(api, 10u, 26300u);
  Sink sink;

  CHECK(backend.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kOk);
  backend.stop();
  CHECK(g_state.comInitCalls == 1u);
  CHECK(g_state.comUninitCalls == 1u);
  assertNoOsLeaks();
}

// ===========================================================================
// E. Packet drain, silence handling (flagged + unflagged), & target exit
// ===========================================================================

static void test_drain_normal48kStereoFloat32PacketEmitsQuantumWithHostStamp() {
  resetFake();
  setupValidDesktopTree();
  g_nowNs.store(555000000ull, std::memory_order_relaxed);
  g_nowStepNs.store(0ull, std::memory_order_relaxed);

  ScriptedPacket pkt;
  pkt.peekFrames = rt::kFrameCount;
  pkt.getFrames = rt::kFrameCount;
  pkt.getFlags = 0u;
  pkt.data = makeFloat32StereoBytes(rt::kFrameCount, 0.25f);

  ScriptedWake w;
  w.reason = win::WakeReason::kAudio;
  w.packets.push_back(pkt);
  pushWake(w);

  const win::WasapiApi api = fakeWasapi();
  win::LoopbackBackend backend(api, 10u, 26300u);
  Sink sink;
  CHECK(backend.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kOk);

  CHECK(waitUntilCondition([]() { return g_state.releaseBufferCalls >= 1u; }));
  backend.stop();

  const rt::PumpCounters c = sink.pump.counters();
  CHECK(c.callbackTotal == 1u);
  CHECK(c.quantaTotal == 1u);
  CHECK(c.signalTotal == 1u);
  CHECK(c.silentSinceStart == false);
  CHECK(c.faulted == false);
  CHECK(g_state.releaseBufferCalls == 1u);
  CHECK(g_state.releaseBufferLastFrames == rt::kFrameCount);

  rt::u8 quantum[rt::kQuantumBytes]{};
  rt::u32 bytes = 0u;
  CHECK(sink.ring.pop(quantum, sizeof(quantum), &bytes) == rt::RingResult::kOk);
  CHECK(bytes == rt::kQuantumBytes);
  CHECK(readU16LE(quantum, rt::kOffMagic) == rt::kMagic);
  CHECK(readU32LE(quantum, rt::kOffSampleRate) == rt::kSampleRate);
  CHECK(readU16LE(quantum, rt::kOffChannels) == rt::kChannels);
  CHECK(readU16LE(quantum, rt::kOffFrameCount) == rt::kFrameCount);
  CHECK(readU64LE(quantum, rt::kOffCaptureTimestampNs) == 555000000ull);
  CHECK(std::memcmp(&quantum[rt::kHeaderBytes], pkt.data.data(), rt::kSampleBytes) == 0);
  assertNoOsLeaks();
}

static void test_drain_syncFakeThreadModeDrainsAudioCleanly() {
  resetFake(false);  // synchronous fake-thread mode (no std::thread spawned)
  setupValidDesktopTree();
  g_nowNs.store(777000000ull, std::memory_order_relaxed);
  g_nowStepNs.store(0ull, std::memory_order_relaxed);

  ScriptedPacket pkt;
  pkt.peekFrames = rt::kFrameCount;
  pkt.getFrames = rt::kFrameCount;
  pkt.data = makeFloat32StereoBytes(rt::kFrameCount, -0.5f);
  ScriptedWake w;
  w.reason = win::WakeReason::kAudio;
  w.packets.push_back(pkt);
  pushWake(w);

  const win::WasapiApi api = fakeWasapi();
  win::LoopbackBackend backend(api, 10u, 26300u);
  Sink sink;
  CHECK(backend.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kOk);
  backend.stop();

  const rt::PumpCounters c = sink.pump.counters();
  CHECK(c.callbackTotal == 1u);
  CHECK(c.quantaTotal == 1u);
  CHECK(c.signalTotal == 1u);
  CHECK(backend.quiesceProved() == true);
  CHECK(backend.destroyFailures() == 0u);
  assertNoOsLeaks();
}

static void test_drain_unflaggedAllZeroFloat32PacketBumpsCallbackOnly() {
  resetFake();
  setupValidDesktopTree();

  ScriptedPacket pkt;
  pkt.peekFrames = rt::kFrameCount;
  pkt.getFrames = rt::kFrameCount;
  pkt.getFlags = 0u;
  pkt.data = makeFloat32StereoBytes(rt::kFrameCount, 0.0f);

  ScriptedWake w;
  w.reason = win::WakeReason::kAudio;
  w.packets.push_back(pkt);
  pushWake(w);

  const win::WasapiApi api = fakeWasapi();
  win::LoopbackBackend backend(api, 10u, 26300u);
  Sink sink;
  CHECK(backend.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kOk);

  CHECK(waitUntilCondition([]() { return g_state.releaseBufferCalls >= 1u; }));
  backend.stop();

  const rt::PumpCounters c = sink.pump.counters();
  CHECK(c.callbackTotal == 1u);
  CHECK(c.quantaTotal == 1u);
  CHECK(c.signalTotal == 0u);
  CHECK(c.faulted == false);

  rt::u8 quantum[rt::kQuantumBytes]{};
  rt::u32 bytes = 0u;
  CHECK(sink.ring.pop(quantum, sizeof(quantum), &bytes) == rt::RingResult::kOk);
  for (rt::u32 i = rt::kHeaderBytes; i < rt::kQuantumBytes; ++i) {
    CHECK(quantum[i] == 0u);
  }
  assertNoOsLeaks();
}

static void test_drain_flaggedSilentWithGarbageBytesEmitsExactZero() {
  resetFake();
  setupValidDesktopTree();

  ScriptedPacket pkt;
  pkt.peekFrames = rt::kFrameCount;
  pkt.getFrames = rt::kFrameCount;
  pkt.getFlags = win::kBufferFlagSilent;
  pkt.data = makePatternBytes(rt::kSampleBytes, 0xA5u);  // non-zero garbage

  ScriptedWake w;
  w.reason = win::WakeReason::kAudio;
  w.packets.push_back(pkt);
  pushWake(w);

  const win::WasapiApi api = fakeWasapi();
  win::LoopbackBackend backend(api, 10u, 26300u);
  Sink sink;
  CHECK(backend.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kOk);

  CHECK(waitUntilCondition([]() { return g_state.releaseBufferCalls >= 1u; }));
  backend.stop();

  const rt::PumpCounters c = sink.pump.counters();
  CHECK(c.callbackTotal == 1u);
  CHECK(c.quantaTotal == 1u);
  CHECK(c.signalTotal == 0u);
  CHECK(g_state.releaseBufferCalls == 1u);
  CHECK(g_state.releaseBufferLastFrames == rt::kFrameCount);

  rt::u8 quantum[rt::kQuantumBytes]{};
  rt::u32 bytes = 0u;
  CHECK(sink.ring.pop(quantum, sizeof(quantum), &bytes) == rt::RingResult::kOk);
  for (rt::u32 i = rt::kHeaderBytes; i < rt::kQuantumBytes; ++i) {
    CHECK(quantum[i] == 0u);
  }
  assertNoOsLeaks();
}

static void test_drain_flaggedSilentWithNullDataEmitsExactZero() {
  resetFake();
  setupValidDesktopTree();

  ScriptedPacket pkt;
  pkt.peekFrames = rt::kFrameCount;
  pkt.getFrames = rt::kFrameCount;
  pkt.getFlags = win::kBufferFlagSilent;
  pkt.nullData = true;  // proves pData is never dereferenced

  ScriptedWake w;
  w.reason = win::WakeReason::kAudio;
  w.packets.push_back(pkt);
  pushWake(w);

  const win::WasapiApi api = fakeWasapi();
  win::LoopbackBackend backend(api, 10u, 26300u);
  Sink sink;
  CHECK(backend.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kOk);

  CHECK(waitUntilCondition([]() { return g_state.releaseBufferCalls >= 1u; }));
  backend.stop();

  const rt::PumpCounters c = sink.pump.counters();
  CHECK(c.callbackTotal == 1u);
  CHECK(c.quantaTotal == 1u);
  CHECK(c.signalTotal == 0u);
  CHECK(g_state.releaseBufferCalls == 1u);
  CHECK(g_state.releaseBufferLastFrames == rt::kFrameCount);

  rt::u8 quantum[rt::kQuantumBytes]{};
  rt::u32 bytes = 0u;
  CHECK(sink.ring.pop(quantum, sizeof(quantum), &bytes) == rt::RingResult::kOk);
  for (rt::u32 i = rt::kHeaderBytes; i < rt::kQuantumBytes; ++i) {
    CHECK(quantum[i] == 0u);
  }
  assertNoOsLeaks();
}

static void test_drain_multiQuantumFlaggedSilentChunksWithAdvancingTimestamps() {
  resetFake();
  setupValidDesktopTree();
  constexpr rt::u64 kBaseStamp = 2000000000ull;
  g_nowNs.store(kBaseStamp, std::memory_order_relaxed);
  g_nowStepNs.store(0ull, std::memory_order_relaxed);

  ScriptedPacket pkt;
  pkt.peekFrames = 1440u;
  pkt.getFrames = 1440u;
  pkt.getFlags = win::kBufferFlagSilent;
  pkt.nullData = true;

  ScriptedWake w;
  w.reason = win::WakeReason::kAudio;
  w.packets.push_back(pkt);
  pushWake(w);

  const win::WasapiApi api = fakeWasapi();
  win::LoopbackBackend backend(api, 10u, 26300u);
  Sink sink;
  CHECK(backend.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kOk);

  CHECK(waitUntilCondition([]() { return g_state.releaseBufferCalls >= 1u; }));
  backend.stop();

  const rt::PumpCounters c = sink.pump.counters();
  CHECK(c.callbackTotal == 1u);
  CHECK(c.quantaTotal == 3u);
  CHECK(c.signalTotal == 0u);
  CHECK(g_state.releaseBufferCalls == 1u);
  CHECK(g_state.releaseBufferLastFrames == 1440u);

  for (rt::u32 q = 0u; q < 3u; ++q) {
    rt::u8 quantum[rt::kQuantumBytes]{};
    rt::u32 bytes = 0u;
    CHECK(sink.ring.pop(quantum, sizeof(quantum), &bytes) == rt::RingResult::kOk);
    CHECK(bytes == rt::kQuantumBytes);
    CHECK(readU32LE(quantum, rt::kOffSeq) == q);
    CHECK(readU64LE(quantum, rt::kOffCaptureTimestampNs) ==
          kBaseStamp + static_cast<rt::u64>(q) * 10000000ull);
    for (rt::u32 i = rt::kHeaderBytes; i < rt::kQuantumBytes; ++i) {
      CHECK(quantum[i] == 0u);
    }
  }
  assertNoOsLeaks();
}

static void test_drain_bufferEmptyBreaksWithoutReleaseBufferOrFault() {
  resetFake();
  setupValidDesktopTree();

  ScriptedPacket pkt;
  pkt.peekFrames = rt::kFrameCount;
  pkt.getStatus = win::kAudclntS_BufferEmpty;

  ScriptedWake w;
  w.reason = win::WakeReason::kAudio;
  w.packets.push_back(pkt);
  pushWake(w);

  const win::WasapiApi api = fakeWasapi();
  win::LoopbackBackend backend(api, 10u, 26300u);
  Sink sink;
  CHECK(backend.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kOk);

  CHECK(waitUntilCondition([]() { return g_state.getBufferCalls >= 1u; }));
  backend.stop();

  const rt::PumpCounters c = sink.pump.counters();
  CHECK(g_state.releaseBufferCalls == 0u);
  CHECK(c.callbackTotal == 0u);
  CHECK(c.quantaTotal == 0u);
  CHECK(c.faulted == false);
  assertNoOsLeaks();
}

static void test_drain_deviceInvalidatedAndServiceNotRunningLatchDeviceLost() {
  const rt::u32 fatalCodes[2] = {
      win::kAudclntE_DeviceInvalidated,
      win::kAudclntE_ServiceNotRunning,
  };
  const win::WasapiApi api = fakeWasapi();

  for (rt::u32 ci = 0u; ci < 2u; ++ci) {
    const rt::u32 err = fatalCodes[ci];

    // Site 1: getNextPacketSize fails
    {
      resetFake();
      setupValidDesktopTree();
      ScriptedPacket pkt;
      pkt.peekStatus = err;
      ScriptedWake w;
      w.reason = win::WakeReason::kAudio;
      w.packets.push_back(pkt);
      pushWake(w);

      win::LoopbackBackend b(api, 10u, 26300u);
      Sink sink;
      CHECK(b.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kOk);
      CHECK(waitUntilCondition([]() { return g_state.releaseAudioClientCalls >= 1u; }));
      b.stop();
      const rt::PumpCounters c = sink.pump.counters();
      CHECK(c.faulted == true);
      CHECK(c.faultReason == static_cast<rt::u8>(rt::PumpFault::kDeviceLost));
      CHECK(g_state.releaseBufferCalls == 0u);
      assertNoOsLeaks();
    }

    // Site 2: getBuffer fails
    {
      resetFake();
      setupValidDesktopTree();
      ScriptedPacket pkt;
      pkt.peekFrames = rt::kFrameCount;
      pkt.getStatus = err;
      ScriptedWake w;
      w.reason = win::WakeReason::kAudio;
      w.packets.push_back(pkt);
      pushWake(w);

      win::LoopbackBackend b(api, 10u, 26300u);
      Sink sink;
      CHECK(b.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kOk);
      CHECK(waitUntilCondition([]() { return g_state.releaseAudioClientCalls >= 1u; }));
      b.stop();
      const rt::PumpCounters c = sink.pump.counters();
      CHECK(c.faulted == true);
      CHECK(c.faultReason == static_cast<rt::u8>(rt::PumpFault::kDeviceLost));
      CHECK(g_state.releaseBufferCalls == 0u);
      assertNoOsLeaks();
    }

    // Site 3: releaseBuffer fails
    {
      resetFake();
      setupValidDesktopTree();
      ScriptedPacket pkt;
      pkt.peekFrames = rt::kFrameCount;
      pkt.getFrames = rt::kFrameCount;
      pkt.data = makeFloat32StereoBytes(rt::kFrameCount, 0.1f);
      pkt.releaseStatus = err;
      ScriptedWake w;
      w.reason = win::WakeReason::kAudio;
      w.packets.push_back(pkt);
      pushWake(w);

      win::LoopbackBackend b(api, 10u, 26300u);
      Sink sink;
      CHECK(b.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kOk);
      CHECK(waitUntilCondition([]() { return g_state.releaseAudioClientCalls >= 1u; }));
      b.stop();
      const rt::PumpCounters c = sink.pump.counters();
      CHECK(c.faulted == true);
      CHECK(c.faultReason == static_cast<rt::u8>(rt::PumpFault::kDeviceLost));
      CHECK(g_state.releaseBufferCalls == 1u);
      assertNoOsLeaks();
    }
  }
}

static void test_drain_wakeTargetExitedLatchesDeviceLostAndExitsCleanly() {
  resetFake();
  setupValidDesktopTree();

  ScriptedWake w;
  w.reason = win::WakeReason::kTargetExited;
  pushWake(w);

  const win::WasapiApi api = fakeWasapi();
  win::LoopbackBackend backend(api, 10u, 26300u);
  Sink sink;
  CHECK(backend.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kOk);

  CHECK(waitUntilCondition([]() { return g_state.releaseAudioClientCalls >= 1u; }));
  backend.stop();

  const rt::PumpCounters c = sink.pump.counters();
  CHECK(c.faulted == true);
  CHECK(c.faultReason == static_cast<rt::u8>(rt::PumpFault::kDeviceLost));
  CHECK(backend.quiesceProved() == true);
  CHECK(backend.destroyFailures() == 0u);
  assertNoOsLeaks();
}

static void test_drain_nullTargetSyncHandleDegradesGracefullyTo2HandleWait() {
  resetFake();
  setupValidDesktopTree();
  g_state.openTargetSyncHandleReturnsNull = true;

  ScriptedPacket pkt;
  pkt.peekFrames = rt::kFrameCount;
  pkt.getFrames = rt::kFrameCount;
  pkt.data = makeFloat32StereoBytes(rt::kFrameCount, 0.3f);

  ScriptedWake w;
  w.reason = win::WakeReason::kAudio;
  w.packets.push_back(pkt);
  pushWake(w);

  const win::WasapiApi api = fakeWasapi();
  win::LoopbackBackend backend(api, 10u, 26300u);
  Sink sink;
  CHECK(backend.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kOk);

  CHECK(waitUntilCondition([]() { return g_state.releaseBufferCalls >= 1u; }));
  backend.stop();

  CHECK(g_state.openTargetSyncHandleCalls == 1u);
  CHECK(g_state.lastWaitHadTargetSyncHandle == false);
  const rt::PumpCounters c = sink.pump.counters();
  CHECK(c.callbackTotal == 1u);
  CHECK(c.signalTotal == 1u);
  CHECK(c.faulted == false);
  assertNoOsLeaks();
}

static void test_drain_wakeTimeoutAdvancesSilenceDeadlineWithoutFaultOrCallback() {
  resetFake();
  setupValidDesktopTree();
  g_nowStepNs.store(0ull, std::memory_order_relaxed);
  g_nowNs.store(5000000000ull, std::memory_order_relaxed);  // 5 s (below 10 s budget)

  const win::WasapiApi api = fakeWasapi();
  win::LoopbackBackend backend(api, 10u, 26300u);
  Sink sink;
  sink.pump.reset(1000000000ull);  // captureStartNs = 1 s; budget elapsed at 11 s

  ScriptedWake w1;
  w1.reason = win::WakeReason::kTimeout;
  pushWake(w1);

  CHECK(backend.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kOk);
  CHECK(waitUntilCondition([]() { return g_state.waitCaptureEventCalls >= 2u; }));

  {
    const rt::PumpCounters c = sink.pump.counters();
    CHECK(c.callbackTotal == 0u);
    CHECK(c.faulted == false);
    CHECK(c.silentSinceStart == false);
  }

  // Advance past captureStartNs + kSilenceBudgetNs (1 s + 10 s = 11 s).
  g_nowNs.store(11000000000ull, std::memory_order_relaxed);
  ScriptedWake w2;
  w2.reason = win::WakeReason::kTimeout;
  pushWake(w2);
  CHECK(waitUntilCondition([]() { return g_state.waitCaptureEventCalls >= 3u; }));

  const rt::PumpCounters c = sink.pump.counters();
  CHECK(c.callbackTotal == 0u);
  CHECK(c.faulted == false);
  CHECK(c.silentSinceStart == true);

  backend.stop();
  assertNoOsLeaks();
}

// ===========================================================================
// F. Teardown barrier, Q5 abandonment, & 3 TSAN concurrency tests
// ===========================================================================

static void test_stop_cleanTeardownClosesGateBeforeWakeJoinsAndCleansAllHandles() {
  resetFake();
  setupValidDesktopTree();

  // Stage a packet whose getBuffer blocks until stop() calls setEvent(stopEvent_).
  // When unblocked inside setEvent(stopEvent_), gate_ MUST already be closed so
  // the packet never enters pump_ (callbackTotal stays 0) while releaseBuffer runs.
  ScriptedPacket pkt;
  pkt.peekFrames = rt::kFrameCount;
  pkt.getFrames = rt::kFrameCount;
  pkt.data = makeFloat32StereoBytes(rt::kFrameCount, 0.5f);
  pkt.blockInGetBufferUntilStopEvent = true;

  ScriptedWake w;
  w.reason = win::WakeReason::kAudio;
  w.packets.push_back(pkt);
  pushWake(w);

  const win::WasapiApi api = fakeWasapi();
  win::LoopbackBackend backend(api, 10u, 26300u);
  Sink sink;
  CHECK(backend.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kOk);

  CHECK(waitUntilCondition([]() { return g_state.inGetBuffer; }));
  backend.stop();

  CHECK(g_state.releaseBufferCalls == 1u);
  CHECK(sink.pump.counters().callbackTotal == 0u);
  CHECK(sink.pump.counters().quantaTotal == 0u);
  CHECK(backend.quiesceProved() == true);
  CHECK(backend.destroyFailures() == 0u);
  CHECK(g_state.stopClientCalls == 1u);
  CHECK(g_state.releaseCaptureCalls == 1u);
  CHECK(g_state.releaseAudioClientCalls == 1u);
  CHECK(g_state.leaveMmcssCalls == 1u);
  CHECK(g_state.comUninitCalls == 1u);
  assertNoOsLeaks();
}

static void test_stop_stopClientFailureIncrementsDestroyFailuresAndReleasesAll() {
  resetFake();
  setupValidDesktopTree();
  g_state.stopClientStatus = win::kAudclntE_DeviceInvalidated;

  const win::WasapiApi api = fakeWasapi();
  win::LoopbackBackend backend(api, 10u, 26300u);
  Sink sink;
  CHECK(backend.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kOk);

  backend.stop();
  CHECK(backend.quiesceProved() == true);
  CHECK(backend.destroyFailures() == 1u);
  CHECK(g_state.stopClientCalls == 1u);
  CHECK(g_state.releaseCaptureCalls == 1u);
  CHECK(g_state.releaseAudioClientCalls == 1u);
  CHECK(g_state.leaveMmcssCalls == 1u);
  CHECK(g_state.comUninitCalls == 1u);
  assertNoOsLeaks();
}

static void test_stop_preStartNoOpDoubleStopIdempotentAndPostStartRefused() {
  const win::WasapiApi api = fakeWasapi();
  Sink sink;

  // 1. Pre-start stop() is a no-op and leaves instance usable.
  resetFake();
  setupValidDesktopTree();
  {
    win::LoopbackBackend b(api, 10u, 26300u);
    b.stop();
    CHECK(g_state.totalOsCalls == 0u);
    CHECK(b.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kOk);

    // 2. Second start() while running -> kAlreadyRunning with zero OS calls.
    // Wait until the worker has parked in waitCaptureEvent so totalOsCalls is
    // quiescent, and read it under g_state.mtx for TSAN cleanliness.
    CHECK(waitUntilCondition([]() { return g_state.waitCaptureEventCalls >= 1u; }));
    rt::u32 callsBefore = 0u;
    {
      std::lock_guard<std::mutex> lk(g_state.mtx);
      callsBefore = g_state.totalOsCalls;
    }
    CHECK(b.start(oneTarget(40u), sink.pump, fakeHost()) ==
          rt::BackendStart::kAlreadyRunning);
    {
      std::lock_guard<std::mutex> lk(g_state.mtx);
      CHECK(g_state.totalOsCalls == callsBefore);
    }

    // 3. Double stop() is idempotent.
    b.stop();
    const rt::u32 callsAfterStop = g_state.totalOsCalls;
    b.stop();
    CHECK(g_state.totalOsCalls == callsAfterStop);

    // 4. Second start() after clean stop() -> kAlreadyRunning with zero OS calls.
    CHECK(b.start(oneTarget(40u), sink.pump, fakeHost()) ==
          rt::BackendStart::kAlreadyRunning);
    CHECK(g_state.totalOsCalls == callsAfterStop);
    assertNoOsLeaks();
  }

  // 5. Second start() after failed post-spawn start() -> kAlreadyRunning with zero OS calls.
  resetFake();
  setupValidDesktopTree();
  g_state.startClientStatus = win::kE_Fail;
  {
    win::LoopbackBackend b(api, 10u, 26300u);
    CHECK(b.start(oneTarget(40u), sink.pump, fakeHost()) ==
          rt::BackendStart::kDeviceError);
    const rt::u32 callsAfterFail = g_state.totalOsCalls;
    g_state.startClientStatus = win::kS_Ok;
    CHECK(b.start(oneTarget(40u), sink.pump, fakeHost()) ==
          rt::BackendStart::kAlreadyRunning);
    CHECK(g_state.totalOsCalls == callsAfterFail);
    assertNoOsLeaks();
  }
}

static void test_tsan1_liveStatusPollDuringConcurrentCapture() {
  resetFake();
  setupValidDesktopTree();

  constexpr rt::u32 kNumQuanta = 60u;
  for (rt::u32 i = 0u; i < kNumQuanta; ++i) {
    ScriptedPacket pkt;
    pkt.peekFrames = rt::kFrameCount;
    pkt.getFrames = rt::kFrameCount;
    pkt.data = makeFloat32StereoBytes(rt::kFrameCount, 0.125f);

    ScriptedWake w;
    w.reason = win::WakeReason::kAudio;
    w.delayUs = 200u;  // keeps worker active concurrently while main polls status
    w.packets.push_back(pkt);
    pushWake(w);
  }

  const win::WasapiApi api = fakeWasapi();
  win::LoopbackBackend backend(api, 10u, 26300u);
  Sink sink;
  CHECK(backend.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kOk);

  // Concurrently poll all status getters and drain the SPSC ring like Status_JS + child drain.
  rt::u32 popped = 0u;
  rt::u8 scratch[rt::kQuantumBytes]{};
  const std::chrono::steady_clock::time_point deadline =
      std::chrono::steady_clock::now() + std::chrono::seconds(10);
  while (popped < kNumQuanta && std::chrono::steady_clock::now() < deadline) {
    (void)backend.quiesceProved();
    CHECK(backend.destroyFailures() == 0u);
    CHECK(backend.lastDeviceStatus() == win::kS_Ok);
    CHECK(backend.failStage() == win::StartStage::kNone);
    const rt::PumpCounters c = sink.pump.counters();
    CHECK(c.faulted == false);

    rt::u32 outBytes = 0u;
    if (sink.ring.pop(scratch, sizeof(scratch), &outBytes) == rt::RingResult::kOk) {
      CHECK(outBytes == rt::kQuantumBytes);
      ++popped;
    } else {
      std::this_thread::yield();
    }
  }
  CHECK(popped == kNumQuanta);

  backend.stop();
  const rt::PumpCounters finalC = sink.pump.counters();
  CHECK(finalC.callbackTotal >= 50u);
  CHECK(finalC.quantaTotal >= 50u);
  CHECK(finalC.signalTotal >= 50u);
  CHECK(backend.quiesceProved() == true);
  CHECK(backend.destroyFailures() == 0u);
  assertNoOsLeaks();
}

static void test_tsan2_wedgedStopClientTeardownTimeoutAbandonsSafely() {
  resetFake();
  setupValidDesktopTree();
  g_state.waitTimeoutOverrideMs = 30u;  // fast bounded timeout (< 100 ms)
  g_state.wedgeStopClient = true;

  const win::WasapiApi api = fakeWasapi();
  win::LoopbackBackend backend(api, 10u, 26300u);
  Sink sink;
  CHECK(backend.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kOk);
  CHECK(waitUntilCondition([]() { return g_state.waitCaptureEventCalls >= 1u; }));

  // stop() wakes worker, worker parks inside stopClient, waitSingle(thread_) times out.
  backend.stop();
  CHECK(backend.quiesceProved() == false);
  CHECK(backend.destroyFailures() >= 1u);

  const rt::u32 failuresAfterFirstStop = backend.destroyFailures();
  rt::u32 closeCallsAfterFirstStop = 0u;
  rt::u32 waitCallsBeforeSecondStop = 0u;
  {
    std::lock_guard<std::mutex> lk(g_state.mtx);
    closeCallsAfterFirstStop = g_state.closeHandleCalls;
    waitCallsBeforeSecondStop = g_state.waitSingleCalls;
    CHECK(g_state.insideStopClient == true);
    // Live JS handles MUST remain open while worker is still alive.
    CHECK(g_state.openThreadHandles == 1u);
    CHECK(g_state.openEventHandles >= 2u);
  }

  // Second stop() must be an immediate no-op (no double close, no extra wait).
  backend.stop();
  {
    std::lock_guard<std::mutex> lk(g_state.mtx);
    CHECK(g_state.waitSingleCalls == waitCallsBeforeSecondStop);
    CHECK(g_state.closeHandleCalls == closeCallsAfterFirstStop);
  }
  CHECK(backend.destroyFailures() == failuresAfterFirstStop);

  // Unblock wedged worker cleanly before scope exit (zero ASAN/TSAN leaks).
  unblockWedgedHooksAndJoin();
  CHECK(g_state.invalidHandleOps == 0u);
  CHECK(g_state.doubleCloseCount == 0u);
}

static void test_tsan3_wedgedActivateProcessLoopbackStartTimeoutAbandonsSafely() {
  resetFake();
  setupValidDesktopTree();
  g_state.waitTimeoutOverrideMs = 30u;  // fast bounded timeout (< 100 ms)
  g_state.wedgeActivate = true;

  const win::WasapiApi api = fakeWasapi();
  win::LoopbackBackend backend(api, 10u, 26300u);
  Sink sink;

  // start() times out waiting on startDoneEvent_, calls teardown(), which times out
  // waiting on thread_ and abandons live handles safely (Q5).
  CHECK(backend.start(oneTarget(40u), sink.pump, fakeHost()) ==
        rt::BackendStart::kDeviceError);
  CHECK(backend.failStage() == win::StartStage::kActivateTimeout);
  CHECK(backend.lastDeviceStatus() == win::kStatusActivateTimeout);
  CHECK(backend.quiesceProved() == false);
  CHECK(backend.destroyFailures() >= 1u);

  const rt::u32 failuresAfterStart = backend.destroyFailures();
  rt::u32 closeCallsAfterStart = 0u;
  rt::u32 waitCallsBeforeStop = 0u;
  {
    std::lock_guard<std::mutex> lk(g_state.mtx);
    closeCallsAfterStart = g_state.closeHandleCalls;
    waitCallsBeforeStop = g_state.waitSingleCalls;
    CHECK(g_state.insideActivate == true);
    // Live JS handles MUST remain open while wedged worker is alive.
    CHECK(g_state.openThreadHandles == 1u);
    CHECK(g_state.openEventHandles == 2u);
  }

  // Subsequent stop() (e.g. Start_JS unwind) is an immediate no-op preserving evidence.
  backend.stop();
  {
    std::lock_guard<std::mutex> lk(g_state.mtx);
    CHECK(g_state.waitSingleCalls == waitCallsBeforeStop);
    CHECK(g_state.closeHandleCalls == closeCallsAfterStart);
  }
  CHECK(backend.failStage() == win::StartStage::kActivateTimeout);
  CHECK(backend.lastDeviceStatus() == win::kStatusActivateTimeout);
  CHECK(backend.quiesceProved() == false);
  CHECK(backend.destroyFailures() == failuresAfterStart);

  // Unblock wedged worker cleanly before scope exit (zero ASAN/TSAN leaks).
  // Note: worker will still call setEvent(startDoneEvent_) on exit, proving
  // startDoneEvent_ was genuinely kept alive across Q5 abandonment, and must
  // NOT call Initialize/Start after stopRequested_ was set on timeout.
  unblockWedgedHooksAndJoin();
  CHECK(g_state.invalidHandleOps == 0u);
  CHECK(g_state.doubleCloseCount == 0u);
  CHECK(g_state.initializeCalls == 0u);
  CHECK(g_state.startClientCalls == 0u);
}

static void test_stop_stopClientSFalseIsCleanNotDestroyFailure() {
  resetFake(true);
  setupValidDesktopTree();
  g_state.stopClientStatus = win::kS_False;
  Sink sink;
  win::LoopbackBackend backend(fakeWasapi(), 10u, 26300u);

  CHECK(backend.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kOk);
  backend.stop();

  CHECK(g_state.stopClientCalls == 1u);
  CHECK(backend.destroyFailures() == 0u);
  CHECK(backend.quiesceProved() == true);
  assertNoOsLeaks();
}

static void test_activate_cumulativeBudgetStopsRetryBeforeStartTimeout() {
  resetFake(true);
  setupValidDesktopTree();
  g_nowNs.store(1000000000ull, std::memory_order_relaxed);
  g_nowStepNs.store(0ull, std::memory_order_relaxed);
  g_state.activateAdvanceClockNs = 1600000000ull;  // 1600 ms per activation
  g_state.initDefaultStatus = win::kAudclntE_UnsupportedFormat;

  Sink sink;
  win::LoopbackBackend backend(fakeWasapi(), 10u, 26300u);

  CHECK(backend.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kDeviceError);
  // Rung 0 runs (3000 ms timeout, takes 1600 ms); rung 1 runs (1400 ms timeout,
  // takes 1600 ms -> 3200 ms elapsed >= 3000 ms budget); rung 2 aborts immediately.
  CHECK(g_state.activateCalls == 2u);
  CHECK(g_state.lastActivateTimeoutMs == 1400u);
  CHECK(backend.failStage() == win::StartStage::kActivateTimeout);
  CHECK(backend.lastDeviceStatus() == win::kStatusActivateTimeout);
  assertNoOsLeaks();
}

static void test_target_pinnedSyncHandleAlreadyExitedFailsClosed() {
  resetFake(true);
  setupValidDesktopTree();
  g_state.targetProcSignaled = true;
  Sink sink;
  win::LoopbackBackend backend(fakeWasapi(), 10u, 26300u);

  CHECK(backend.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kNoTarget);
  CHECK(g_state.openTargetSyncHandleCalls == 1u);
  CHECK(g_state.openSyncProcHandles == 0u);
  CHECK(g_state.spawnThreadCalls == 0u);

  // Target refusal must not poison the backend instance (spent_ stays false).
  g_state.targetProcSignaled = false;
  CHECK(backend.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kOk);
  backend.stop();
  assertNoOsLeaks();
}

static void test_drain_oversizeSilentPacketFaultsDeviceLostAndReleasesBuffer() {
  resetFake(true);
  setupValidDesktopTree();
  Sink sink;
  win::LoopbackBackend backend(fakeWasapi(), 10u, 26300u);
  CHECK(backend.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kOk);

  ScriptedPacket pkt;
  pkt.peekFrames = win::LoopbackBackend::kMaxPacketFrames + 1u;
  pkt.getFrames = win::LoopbackBackend::kMaxPacketFrames + 1u;
  pkt.getFlags = win::kBufferFlagSilent;
  pkt.nullData = true;
  ScriptedWake w;
  w.reason = win::WakeReason::kAudio;
  w.packets.push_back(pkt);
  pushWake(w);

  CHECK(waitUntilCondition([]() { return g_state.releaseBufferCalls >= 1u; }));
  backend.stop();

  const rt::PumpCounters c = sink.pump.counters();
  CHECK(c.faulted == true);
  CHECK(c.faultReason == static_cast<rt::u8>(rt::PumpFault::kDeviceLost));
  CHECK(c.quantaTotal == 0u);
  CHECK(g_state.releaseBufferCalls == 1u);
  assertNoOsLeaks();
}

static void test_drain_zeroFramePacketAdvancesSilenceDeadline() {
  resetFake(true);
  setupValidDesktopTree();
  g_nowStepNs.store(0ull, std::memory_order_relaxed);
  g_nowNs.store(5000000000ull, std::memory_order_relaxed);

  Sink sink;
  sink.pump.reset(1000000000ull);  // captureStartNs = 1 s; budget elapsed at 11 s
  win::LoopbackBackend backend(fakeWasapi(), 10u, 26300u);
  CHECK(backend.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kOk);

  ScriptedPacket pkt0;
  pkt0.peekFrames = 1u;  // non-zero peek so GetBuffer is called; GetBuffer returns 0 frames
  pkt0.getFrames = 0u;
  pkt0.nullData = true;
  ScriptedWake w0;
  w0.reason = win::WakeReason::kAudio;
  w0.packets.push_back(pkt0);
  pushWake(w0);
  CHECK(waitUntilCondition([]() { return g_state.releaseBufferCalls >= 1u; }));
  CHECK(sink.pump.counters().silentSinceStart == false);

  g_nowNs.store(12000000000ull, std::memory_order_relaxed);  // > 10 s silence budget
  ScriptedPacket pkt1;
  pkt1.peekFrames = 1u;
  pkt1.getFrames = 0u;
  pkt1.nullData = true;
  ScriptedWake w1;
  w1.reason = win::WakeReason::kAudio;
  w1.packets.push_back(pkt1);
  pushWake(w1);
  CHECK(waitUntilCondition([]() { return g_state.releaseBufferCalls >= 2u; }));

  backend.stop();
  const rt::PumpCounters c = sink.pump.counters();
  CHECK(c.silentSinceStart == true);
  CHECK(c.faulted == false);
  assertNoOsLeaks();
}

static void test_drain_backToBackMultiQuantumBurstTimestampsStayStrictlyMonotonic() {
  resetFake(true);
  setupValidDesktopTree();
  constexpr rt::u64 kBaseStamp = 3000000000ull;
  g_nowNs.store(kBaseStamp, std::memory_order_relaxed);
  g_nowStepNs.store(1000ull, std::memory_order_relaxed);  // +1 us per nowNs() call

  ScriptedPacket p0;
  p0.peekFrames = 960u;
  p0.getFrames = 960u;
  p0.data = makeFloat32StereoBytes(960u, 0.25f);

  ScriptedPacket p1;
  p1.peekFrames = 960u;
  p1.getFrames = 960u;
  p1.data = makeFloat32StereoBytes(960u, 0.50f);

  ScriptedWake w;
  w.reason = win::WakeReason::kAudio;
  w.packets.push_back(p0);
  w.packets.push_back(p1);
  pushWake(w);

  Sink sink;
  win::LoopbackBackend backend(fakeWasapi(), 10u, 26300u);
  CHECK(backend.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kOk);
  CHECK(waitUntilCondition([]() { return g_state.releaseBufferCalls >= 2u; }));
  backend.stop();

  const rt::PumpCounters c = sink.pump.counters();
  CHECK(c.quantaTotal == 4u);
  rt::u64 prevStamp = 0ull;
  for (rt::u32 q = 0u; q < 4u; ++q) {
    rt::u8 quantum[rt::kQuantumBytes]{};
    rt::u32 bytes = 0u;
    CHECK(sink.ring.pop(quantum, sizeof(quantum), &bytes) == rt::RingResult::kOk);
    CHECK(bytes == rt::kQuantumBytes);
    CHECK(readU32LE(quantum, rt::kOffSeq) == q);
    const rt::u64 ts = readU64LE(quantum, rt::kOffCaptureTimestampNs);
    CHECK(ts == kBaseStamp + 1000ull + static_cast<rt::u64>(q) * 10000000ull);
    if (q > 0u) {
      CHECK(ts > prevStamp);
    }
    prevStamp = ts;
  }
  assertNoOsLeaks();
}

static void test_drain_repeatedEmptyAudioWakesAdvanceSilenceDeadline() {
  resetFake(true);
  setupValidDesktopTree();
  g_nowStepNs.store(0ull, std::memory_order_relaxed);
  g_nowNs.store(5000000000ull, std::memory_order_relaxed);

  Sink sink;
  sink.pump.reset(1000000000ull);  // captureStartNs = 1 s; budget elapsed at 11 s
  win::LoopbackBackend backend(fakeWasapi(), 10u, 26300u);
  CHECK(backend.start(oneTarget(40u), sink.pump, fakeHost()) == rt::BackendStart::kOk);

  // Empty wake 1 (nextFrames == 0) before deadline
  ScriptedWake w0;
  w0.reason = win::WakeReason::kAudio;
  pushWake(w0);
  CHECK(waitUntilCondition([]() { return g_state.getNextPacketSizeCalls >= 1u; }));
  CHECK(sink.pump.counters().silentSinceStart == false);

  // Advance past 10 s silence budget; empty wake 2 (AUDCLNT_S_BUFFER_EMPTY)
  g_nowNs.store(12000000000ull, std::memory_order_relaxed);
  ScriptedPacket emptyBuf;
  emptyBuf.peekFrames = 480u;
  emptyBuf.getStatus = win::kAudclntS_BufferEmpty;
  ScriptedWake w1;
  w1.reason = win::WakeReason::kAudio;
  w1.packets.push_back(emptyBuf);
  pushWake(w1);
  CHECK(waitUntilCondition([]() { return g_state.getBufferCalls >= 1u; }));

  backend.stop();
  const rt::PumpCounters c = sink.pump.counters();
  CHECK(c.silentSinceStart == true);
  CHECK(c.faulted == false);
  CHECK(c.callbackTotal == 0u);
  assertNoOsLeaks();
}

int main() {
  // Group A: Floor predicate & below-floor enforcement
  test_floor_predicateMatrix();
  test_floor_availableForThisOsMatchesFloor();
  test_floor_startBelowFloorRefusesWithZeroWasapiCalls();

  // Group B: Pre-OS target admission
  test_admit_systemMixEmptyRefusedAndLeavesUsable();
  test_admit_systemMixNonEmptyRefusedAndLeavesUsable();
  test_admit_pidCountZeroRefusedAndLeavesUsable();
  test_admit_pidCountTwoRefusedAndLeavesUsable();
  test_admit_pidCountOverMaxRefusedAndLeavesUsable();
  test_admit_allowDescendantsFalseRefusedAndLeavesUsable();
  test_admit_systemPidsZeroThroughFourRefusedAndLeavesUsable();

  // Group C: Bidirectional host-subtree exclusion
  test_tree_siblingUnderExplorerWithExitedUserinitAdmitted();
  test_tree_targetEqualsSelfPidRefused();
  test_tree_targetEqualsHostRootPidRefused();
  test_tree_targetChildOrGrandchildOfHostRootRefused();
  test_tree_targetChildOfSelfPidRefused();
  test_tree_targetParentOrGrandparentOfHostRootRefused();
  test_tree_targetMissingFromSnapshotRefused();
  test_tree_selfParentMissingExitedOrBelowMinPidRefused();
  test_tree_cycleAndDepthOverflowInTargetAndHostWalkRefused();
  test_tree_openProcessSnapshotFailureIsDeviceError();

  // Group D: 4-rung float32 Initialize ladder & setup unwind
  test_init_rung0SucceedsImmediatelyWithExactS2Params();
  test_init_rung0UnsupportedFormatWalksToRung1AndReleasesClient0();
  test_init_walksRungs0Through3OnDifferentRetryableErrors();
  test_init_all4RungsFailRetryableReturnsUnsupportedFormatAndUnwinds();
  test_init_nonRetryableErrorAbortsOnRung0();
  test_init_accessDeniedOnActivateAndInitializeReturnsPermissionDenied();
  test_init_activateTimeoutAbortsImmediatelyWithoutRetry();
  test_setup_partialFailuresAtEveryStageUnwindCleanly();
  test_setup_comInitSFalseIsAdmittedAndStillCallsComUninit();

  // Group E: Packet drain, silence handling, & target exit
  test_drain_normal48kStereoFloat32PacketEmitsQuantumWithHostStamp();
  test_drain_syncFakeThreadModeDrainsAudioCleanly();
  test_drain_unflaggedAllZeroFloat32PacketBumpsCallbackOnly();
  test_drain_flaggedSilentWithGarbageBytesEmitsExactZero();
  test_drain_flaggedSilentWithNullDataEmitsExactZero();
  test_drain_multiQuantumFlaggedSilentChunksWithAdvancingTimestamps();
  test_drain_bufferEmptyBreaksWithoutReleaseBufferOrFault();
  test_drain_deviceInvalidatedAndServiceNotRunningLatchDeviceLost();
  test_drain_wakeTargetExitedLatchesDeviceLostAndExitsCleanly();
  test_drain_nullTargetSyncHandleDegradesGracefullyTo2HandleWait();
  test_drain_wakeTimeoutAdvancesSilenceDeadlineWithoutFaultOrCallback();

  // Group F: Teardown barrier, Q5 abandonment, & 3 TSAN concurrency tests
  test_stop_cleanTeardownClosesGateBeforeWakeJoinsAndCleansAllHandles();
  test_stop_stopClientFailureIncrementsDestroyFailuresAndReleasesAll();
  test_stop_preStartNoOpDoubleStopIdempotentAndPostStartRefused();
  test_tsan1_liveStatusPollDuringConcurrentCapture();
  test_tsan2_wedgedStopClientTeardownTimeoutAbandonsSafely();
  test_tsan3_wedgedActivateProcessLoopbackStartTimeoutAbandonsSafely();

  // Group G: Phase 4 review regressions (S_FALSE stop, cumulative budget, PID pin, silence bounds)
  test_stop_stopClientSFalseIsCleanNotDestroyFailure();
  test_activate_cumulativeBudgetStopsRetryBeforeStartTimeout();
  test_target_pinnedSyncHandleAlreadyExitedFailsClosed();
  test_drain_oversizeSilentPacketFaultsDeviceLostAndReleasesBuffer();
  test_drain_zeroFramePacketAdvancesSilenceDeadline();
  test_drain_backToBackMultiQuantumBurstTimestampsStayStrictlyMonotonic();
  test_drain_repeatedEmptyAudioWakesAdvanceSilenceDeadline();

  unblockWedgedHooksAndJoin();
  std::printf("windows_loopback_test: %d checks passed\n", g_checks.load());
  return 0;
}
