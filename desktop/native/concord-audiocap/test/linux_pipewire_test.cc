// Unit tests for rt/platform/linux/ (pw_floor.h, pw_api.h, pipewire_backend.h)
// against a fake PwApi table. Runs under Linux and macOS ASAN/UBSAN/TSAN with
// zero PipeWire runtime dependency (Desktop #202).

#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

#include "../rt/capture_backend.h"
#include "../rt/platform/linux/pipewire_backend.h"
#include "../rt/quantum_pump.h"
#include "../rt/quantum_ring.h"

namespace {

namespace rt = concord::audiocap::rt;
namespace lp = concord::audiocap::rt::linux_pw;

int g_checks = 0;
int g_failures = 0;

#define CHECK(expr)                                                           \
  do {                                                                        \
    ++g_checks;                                                               \
    if (!(expr)) {                                                            \
      std::fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #expr);    \
      ++g_failures;                                                           \
    }                                                                         \
  } while (0)

struct FakeLink {
  rt::u32 outNodeId;
  rt::u32 outPortId;
  rt::u32 inNodeId;
  rt::u32 inPortId;
  rt::u64 handle;
  bool    destroyed;
};

struct FakePw {
  bool        available = true;
  bool        daemonReachable = true;
  std::string daemonVersion = "1.0.5";
  rt::u32     selfPid = 500u;
  rt::u32     hostRootPid = 400u;
  rt::u32     captureNodeId = 900u;
  bool        startFails = false;
  rt::u32     stopCalls = 0u;
  rt::u64     nextHandle = 1u;

  std::vector<std::pair<rt::u32, rt::u32>> parentMap;
  std::vector<lp::ClientInfo> snapClients;
  std::vector<lp::NodeInfo>   snapNodes;
  std::vector<lp::PortInfo>   snapPorts;
  std::vector<FakeLink>       links;

  lp::RegistryCallbacks regCb = {};
  lp::StreamCallbacks   streamCb = {};
  void*                 backendCtx = nullptr;

  lp::PwApi api() {
    lp::PwApi a = {};
    a.ctx = this;
    a.isAvailable = [](void* c) noexcept -> bool {
      return static_cast<FakePw*>(c)->available;
    };
    a.probeDaemonVersion = [](void* c, char* buf, rt::u32 cap) noexcept -> bool {
      auto* f = static_cast<FakePw*>(c);
      if (!f->daemonReachable || buf == nullptr || cap == 0u) { return false; }
      std::snprintf(buf, cap, "%s", f->daemonVersion.c_str());
      return true;
    };
    a.selfPid = [](void* c) noexcept -> rt::u32 {
      return static_cast<FakePw*>(c)->selfPid;
    };
    a.hostRootPid = [](void* c) noexcept -> rt::u32 {
      return static_cast<FakePw*>(c)->hostRootPid;
    };
    a.parentPid = [](void* c, rt::u32 pid) noexcept -> rt::u32 {
      auto* f = static_cast<FakePw*>(c);
      for (const auto& kv : f->parentMap) {
        if (kv.first == pid) { return kv.second; }
      }
      return 1u;
    };
    a.startSession = [](void* c, const lp::RegistryCallbacks* rcb,
                        const lp::StreamCallbacks* scb, void* bctx,
                        rt::u32* outCapNode) noexcept -> bool {
      auto* f = static_cast<FakePw*>(c);
      if (f->startFails) { return false; }
      f->regCb = *rcb;
      f->streamCb = *scb;
      f->backendCtx = bctx;
      *outCapNode = f->captureNodeId;
      return true;
    };
    a.createLink = [](void* c, rt::u32 outN, rt::u32 outP,
                      rt::u32 inN, rt::u32 inP, rt::u64* outH) noexcept -> bool {
      auto* f = static_cast<FakePw*>(c);
      const rt::u64 h = f->nextHandle++;
      f->links.push_back({outN, outP, inN, inP, h, false});
      *outH = h;
      return true;
    };
    a.destroyLink = [](void* c, rt::u64 h) noexcept {
      auto* f = static_cast<FakePw*>(c);
      for (auto& lk : f->links) {
        if (lk.handle == h) { lk.destroyed = true; }
      }
    };
    a.stopSession = [](void* c) noexcept {
      auto* f = static_cast<FakePw*>(c);
      f->stopCalls++;
      for (auto& lk : f->links) { lk.destroyed = true; }
    };
    a.enumerateSnapshot = [](void* c, const lp::RegistryCallbacks* cb,
                             void* ctx) noexcept -> bool {
      auto* f = static_cast<FakePw*>(c);
      if (!f->daemonReachable) { return false; }
      for (const auto& cl : f->snapClients) { cb->onClientAdded(ctx, cl); }
      for (const auto& nd : f->snapNodes)   { cb->onNodeAdded(ctx, nd); }
      for (const auto& pt : f->snapPorts)   { cb->onPortAdded(ctx, pt); }
      return true;
    };
    return a;
  }

  rt::u32 liveLinkCount() const {
    rt::u32 n = 0u;
    for (const auto& lk : links) { if (!lk.destroyed) { ++n; } }
    return n;
  }

  void deliverCapturePorts() {
    regCb.onPortAdded(backendCtx, {901u, captureNodeId, lp::PortDirection::kInput, lp::ChannelPos::kFL});
    regCb.onPortAdded(backendCtx, {902u, captureNodeId, lp::PortDirection::kInput, lp::ChannelPos::kFR});
  }
};

rt::HostServices dummyHost() {
  rt::HostServices h = {};
  h.nowNs = []() noexcept -> rt::u64 { return 1000u; };
  h.sleepMs = [](rt::u32) noexcept {};
  return h;
}

lp::ClientInfo makeClient(rt::u32 id, rt::u64 serial, rt::u32 secPid,
                          const char* label, bool pulse = false, bool flatpak = false) {
  lp::ClientInfo c = {};
  c.id = id;
  c.serial = serial;
  c.secPid = secPid;
  c.isPulseProxy = pulse;
  c.isFlatpak = flatpak;
  std::snprintf(c.label, sizeof(c.label), "%s", label);
  return c;
}

lp::NodeInfo makeNode(rt::u32 id, rt::u32 clientId, const char* label,
                      bool isStreamOut = true, bool hasLinkGroup = false) {
  lp::NodeInfo n = {};
  n.id = id;
  n.clientId = clientId;
  n.isStreamOutputAudio = isStreamOut;
  n.hasLinkGroup = hasLinkGroup;
  std::snprintf(n.label, sizeof(n.label), "%s", label);
  return n;
}

void testFloorPredicate() {
  CHECK(!lp::meetsPipeWireFloor(nullptr));
  CHECK(!lp::meetsPipeWireFloor(""));
  CHECK(!lp::meetsPipeWireFloor("0.3.48"));
  CHECK(!lp::meetsPipeWireFloor("0.3.65"));
  CHECK(!lp::meetsPipeWireFloor("0.3.71"));
  CHECK(!lp::meetsPipeWireFloor("0.99.99"));
  CHECK(!lp::meetsPipeWireFloor("1.0.5-beta"));
  CHECK(!lp::meetsPipeWireFloor(" 1.0.5"));
  CHECK(!lp::meetsPipeWireFloor("1"));
  CHECK(!lp::meetsPipeWireFloor("1.0.5.1"));
  CHECK(lp::meetsPipeWireFloor("1.0"));
  CHECK(lp::meetsPipeWireFloor("1.0.0"));
  CHECK(lp::meetsPipeWireFloor("1.0.5"));
  CHECK(lp::meetsPipeWireFloor("1.6.12"));
  CHECK(lp::meetsPipeWireFloor("2.0.0"));
}

void testBuildClientSerialTarget() {
  rt::CaptureTarget t = {};
  t.scope = rt::CaptureScope::kSystemMix;
  t.allowDescendants = true;
  CHECK(!rt::buildClientSerialTarget(0u, &t));
  CHECK(t.scope == rt::CaptureScope::kProcessList);
  CHECK(t.clientSerial == 0u);
  CHECK(!t.allowDescendants);

  CHECK(rt::buildClientSerialTarget(42u, &t));
  CHECK(t.scope == rt::CaptureScope::kClientSerial);
  CHECK(t.clientSerial == 42u);
  CHECK(t.pidCount == 0u);
  CHECK(!t.allowDescendants);
}

void testSanitizeLabel() {
  char out[32];
  // ASCII controls + BiDi override U+202E + ALM U+061C + isolate U+2066
  const char* hostile = "Foo\x01\x1F\x7F\xE2\x80\xAE" "Bar\xD8\x9C\xE2\x81\xA6" "Baz\xC2\x85!";
  lp::sanitizeLabel(hostile, out, sizeof(out));
  CHECK(std::strcmp(out, "FooBarBaz!") == 0);

  // Truncation respects UTF-8 multibyte boundary (é = 0xC3 0xA9)
  char smallBuf[4];
  lp::sanitizeLabel("ab\xC3\xA9", smallBuf, sizeof(smallBuf));
  CHECK(std::strcmp(smallBuf, "ab") == 0);
}

struct TestPump {
  rt::u8 storage[8u * rt::kQuantumBytes];
  rt::QuantumRing ring;
  rt::QuantumPump pump;
  TestPump()
      : storage(),
        ring(storage, sizeof(storage), 8u, rt::kQuantumBytes),
        pump(ring, [](void*) noexcept {}, nullptr) {}
};

void testAdmissionRefusals() {
  TestPump tp;
  const auto host = dummyHost();

  {
    FakePw fake;
    lp::PipeWireBackend be(fake.api());
    rt::CaptureTarget t = {};
    CHECK(be.start(t, tp.pump, host) == rt::BackendStart::kNoTarget);
    t.scope = rt::CaptureScope::kSystemMix;
    CHECK(be.start(t, tp.pump, host) == rt::BackendStart::kNoTarget);
    t.scope = rt::CaptureScope::kClientSerial;
    t.clientSerial = 0u;
    CHECK(be.start(t, tp.pump, host) == rt::BackendStart::kNoTarget);
    t.clientSerial = 77u;
    t.allowDescendants = true;
    CHECK(be.start(t, tp.pump, host) == rt::BackendStart::kNoTarget);
  }
  {
    FakePw fake;
    fake.available = false;
    lp::PipeWireBackend be(fake.api());
    rt::CaptureTarget t = {};
    CHECK(rt::buildClientSerialTarget(77u, &t));
    CHECK(be.start(t, tp.pump, host) == rt::BackendStart::kUnsupportedOs);
  }
  {
    FakePw fake;
    fake.daemonVersion = "0.3.65";
    lp::PipeWireBackend be(fake.api());
    rt::CaptureTarget t = {};
    CHECK(rt::buildClientSerialTarget(77u, &t));
    CHECK(be.start(t, tp.pump, host) == rt::BackendStart::kUnsupportedOs);
  }
}

void testExplicitLinksLateStreamAndAudioSubmit() {
  FakePw fake;
  lp::PipeWireBackend be(fake.api());
  TestPump tp;
  const auto host = dummyHost();

  rt::CaptureTarget t = {};
  CHECK(rt::buildClientSerialTarget(100u, &t));
  // Start with zero links succeeds (selected app not yet playing)
  CHECK(be.start(t, tp.pump, host) == rt::BackendStart::kOk);
  CHECK(be.activeLinkCount() == 0u);
  CHECK(!be.faulted());

  fake.deliverCapturePorts();
  fake.regCb.onClientAdded(fake.backendCtx, makeClient(10u, 100u, 1234u, "Player"));
  // Late stereo stream appears
  fake.regCb.onNodeAdded(fake.backendCtx, makeNode(20u, 10u, "Player"));
  fake.regCb.onPortAdded(fake.backendCtx, {21u, 20u, lp::PortDirection::kOutput, lp::ChannelPos::kFL});
  fake.regCb.onPortAdded(fake.backendCtx, {22u, 20u, lp::PortDirection::kOutput, lp::ChannelPos::kFR});
  CHECK(be.activeLinkCount() == 2u);
  CHECK(fake.liveLinkCount() == 2u);

  // Own links reported back by PipeWire registry do NOT trigger foreign-link fault
  fake.regCb.onLinkAdded(fake.backendCtx, {500u, 20u, 21u, 900u, 901u});
  fake.regCb.onLinkAdded(fake.backendCtx, {501u, 20u, 22u, 900u, 902u});
  CHECK(!be.foreignLinkDetected());
  CHECK(!be.faulted());

  // Pass-through node from same client is NOT linked
  fake.regCb.onNodeAdded(fake.backendCtx, makeNode(30u, 10u, "Loopback", true, true));
  fake.regCb.onPortAdded(fake.backendCtx, {31u, 30u, lp::PortDirection::kOutput, lp::ChannelPos::kFL});
  CHECK(be.activeLinkCount() == 2u);

  // Mono stream links to both FL and FR
  fake.regCb.onNodeAdded(fake.backendCtx, makeNode(40u, 10u, "MonoApp"));
  fake.regCb.onPortAdded(fake.backendCtx, {41u, 40u, lp::PortDirection::kOutput, lp::ChannelPos::kMono});
  CHECK(be.activeLinkCount() == 4u);

  // Audio callback delivers frames into QuantumPump
  rt::u8 pcm[rt::kSampleBytes];
  std::memset(pcm, 0, sizeof(pcm));
  fake.streamCb.onProcess(fake.backendCtx, pcm, rt::kFrameCount, rt::kChannels, 2000u);
  CHECK(tp.pump.activityTotal() == 1u);

  // Removing node drops its links
  fake.regCb.onNodeRemoved(fake.backendCtx, 40u);
  CHECK(be.activeLinkCount() == 2u);
  CHECK(fake.liveLinkCount() == 2u);

  be.stop();
  be.stop();  // idempotent
  CHECK(fake.stopCalls == 1u);
  CHECK(fake.liveLinkCount() == 0u);
}

void testForeignLinkFailsClosed() {
  FakePw fake;
  lp::PipeWireBackend be(fake.api());
  TestPump tp;
  const auto host = dummyHost();

  rt::CaptureTarget t = {};
  CHECK(rt::buildClientSerialTarget(100u, &t));
  CHECK(be.start(t, tp.pump, host) == rt::BackendStart::kOk);
  fake.deliverCapturePorts();
  fake.regCb.onClientAdded(fake.backendCtx, makeClient(10u, 100u, 1234u, "Player"));
  fake.regCb.onNodeAdded(fake.backendCtx, makeNode(20u, 10u, "Player"));
  fake.regCb.onPortAdded(fake.backendCtx, {21u, 20u, lp::PortDirection::kOutput, lp::ChannelPos::kFL});
  CHECK(be.activeLinkCount() == 1u);

  // Unsolicited foreign link (e.g. microphone node 777) into our capture node 900
  fake.regCb.onLinkAdded(fake.backendCtx, {600u, 777u, 778u, 900u, 901u});
  CHECK(be.foreignLinkDetected());
  CHECK(be.faulted());
  CHECK(be.activeLinkCount() == 0u);
  CHECK(fake.liveLinkCount() == 0u);

  // Subsequent audio callbacks are dropped
  rt::u8 pcm[rt::kSampleBytes];
  std::memset(pcm, 0, sizeof(pcm));
  fake.streamCb.onProcess(fake.backendCtx, pcm, rt::kFrameCount, rt::kChannels, 3000u);
  CHECK(tp.pump.activityTotal() == 0u);
  be.stop();
}

void testClientRemovalAndIdReuseRefused() {
  FakePw fake;
  lp::PipeWireBackend be(fake.api());
  TestPump tp;
  const auto host = dummyHost();

  rt::CaptureTarget t = {};
  CHECK(rt::buildClientSerialTarget(100u, &t));
  CHECK(be.start(t, tp.pump, host) == rt::BackendStart::kOk);
  fake.deliverCapturePorts();
  fake.regCb.onClientAdded(fake.backendCtx, makeClient(10u, 100u, 1234u, "Player"));
  fake.regCb.onNodeAdded(fake.backendCtx, makeNode(20u, 10u, "Player"));
  fake.regCb.onPortAdded(fake.backendCtx, {21u, 20u, lp::PortDirection::kOutput, lp::ChannelPos::kFL});
  CHECK(be.activeLinkCount() == 1u);

  // Target client exits
  fake.regCb.onClientRemoved(fake.backendCtx, 10u);
  CHECK(be.targetRemoved());
  CHECK(be.activeLinkCount() == 0u);

  // Later client reuses clientId 10 and even serial 100 -> MUST NEVER be linked
  fake.regCb.onClientAdded(fake.backendCtx, makeClient(10u, 100u, 9999u, "Impostor"));
  fake.regCb.onNodeAdded(fake.backendCtx, makeNode(25u, 10u, "Impostor"));
  fake.regCb.onPortAdded(fake.backendCtx, {26u, 25u, lp::PortDirection::kOutput, lp::ChannelPos::kFL});
  CHECK(be.activeLinkCount() == 0u);
  be.stop();
}

void testEnumerationExclusions() {
  FakePw fake;
  fake.parentMap = {{501u, 400u}};  // 501 descends from hostRootPid 400 (Concord child)

  // Client 1: Concord's own child -> MUST be excluded
  fake.snapClients.push_back(makeClient(1u, 1001u, 501u, "Concord"));
  fake.snapNodes.push_back(makeNode(11u, 1u, "Concord"));
  fake.snapPorts.push_back({111u, 11u, lp::PortDirection::kOutput, lp::ChannelPos::kFL});

  // Client 2: Pass-through (node.link-group != null) -> MUST be excluded
  fake.snapClients.push_back(makeClient(2u, 1002u, 2002u, "EasyEffects"));
  fake.snapNodes.push_back(makeNode(12u, 2u, "EasyEffects", true, true));
  fake.snapPorts.push_back({112u, 12u, lp::PortDirection::kOutput, lp::ChannelPos::kFL});

  // Client 3: 5.1 surround (kOther channel) -> MUST be excluded in v1
  fake.snapClients.push_back(makeClient(3u, 1003u, 2003u, "SurroundMovie"));
  fake.snapNodes.push_back(makeNode(13u, 3u, "SurroundMovie"));
  fake.snapPorts.push_back({113u, 13u, lp::PortDirection::kOutput, lp::ChannelPos::kFL});
  fake.snapPorts.push_back({114u, 13u, lp::PortDirection::kOutput, lp::ChannelPos::kOther});

  // Client 4: Valid native stereo app
  fake.snapClients.push_back(makeClient(4u, 1004u, 2004u, "Music\xE2\x80\xAE" "App"));
  fake.snapNodes.push_back(makeNode(14u, 4u, "MusicApp"));
  fake.snapPorts.push_back({115u, 14u, lp::PortDirection::kOutput, lp::ChannelPos::kFL});
  fake.snapPorts.push_back({116u, 14u, lp::PortDirection::kOutput, lp::ChannelPos::kFR});

  // Client 5: Valid pipewire-pulse browser (marked unverifiedIdentity=true)
  fake.snapClients.push_back(makeClient(5u, 1005u, 30u, "Chromium", true, false));
  fake.snapNodes.push_back(makeNode(15u, 5u, "Chromium"));
  fake.snapPorts.push_back({117u, 15u, lp::PortDirection::kOutput, lp::ChannelPos::kMono});

  lp::PipeWireBackend be(fake.api());
  lp::EnumResult res = {};
  CHECK(be.enumerateTargets(&res));
  CHECK(res.ok);
  CHECK(!res.truncated);
  CHECK(res.count == 2u);
  CHECK(res.entries[0].clientSerial == 1004u);
  CHECK(!res.entries[0].unverifiedIdentity);
  CHECK(std::strcmp(res.entries[0].label, "MusicApp") == 0);
  CHECK(res.entries[1].clientSerial == 1005u);
  CHECK(res.entries[1].unverifiedIdentity);
  CHECK(std::strcmp(res.entries[1].label, "Chromium") == 0);
}

void testOverflowAndDaemonError() {
  FakePw fake;
  lp::PipeWireBackend be(fake.api());
  TestPump tp;
  const auto host = dummyHost();

  rt::CaptureTarget t = {};
  CHECK(rt::buildClientSerialTarget(100u, &t));
  CHECK(be.start(t, tp.pump, host) == rt::BackendStart::kOk);

  // Exceed kMaxClients -> fail-closed overflow fault
  for (rt::u32 i = 1u; i <= lp::kMaxClients + 1u; ++i) {
    fake.regCb.onClientAdded(fake.backendCtx, makeClient(i, 5000u + i, 8000u + i, "App"));
  }
  CHECK(be.overflowFault());
  CHECK(be.faulted());
  be.stop();

  // Core error sets daemonError, faulted, and publishes fault to QuantumPump
  FakePw fake2;
  TestPump tp2;
  lp::PipeWireBackend be2(fake2.api());
  CHECK(be2.start(t, tp2.pump, host) == rt::BackendStart::kOk);
  fake2.regCb.onCoreError(fake2.backendCtx, -32);
  CHECK(be2.daemonError());
  CHECK(be2.faulted());
  CHECK(tp2.pump.counters().faulted);
  be2.stop();
}

void testEarlyCapturePortsAndLinkRecovery() {
  // 1. Capture ports arriving BEFORE startSession() returns are adopted
  FakePw fake;
  fake.startFails = false;
  auto api = fake.api();
  api.startSession = [](void* c, const lp::RegistryCallbacks* rcb,
                        const lp::StreamCallbacks* scb, void* bctx,
                        rt::u32* outCapNode) noexcept -> bool {
    auto* f = static_cast<FakePw*>(c);
    f->regCb = *rcb;
    f->streamCb = *scb;
    f->backendCtx = bctx;
    // Deliver capture ports and target BEFORE returning captureNodeId!
    f->regCb.onPortAdded(bctx, {901u, f->captureNodeId, lp::PortDirection::kInput, lp::ChannelPos::kFL});
    f->regCb.onPortAdded(bctx, {902u, f->captureNodeId, lp::PortDirection::kInput, lp::ChannelPos::kFR});
    f->regCb.onClientAdded(bctx, makeClient(10u, 100u, 1234u, "Player"));
    f->regCb.onNodeAdded(bctx, makeNode(20u, 10u, "Player"));
    f->regCb.onPortAdded(bctx, {21u, 20u, lp::PortDirection::kOutput, lp::ChannelPos::kFL});
    f->regCb.onPortAdded(bctx, {22u, 20u, lp::PortDirection::kOutput, lp::ChannelPos::kFR});
    *outCapNode = f->captureNodeId;
    return true;
  };
  lp::PipeWireBackend be(api);
  TestPump tp;
  const auto host = dummyHost();
  rt::CaptureTarget t = {};
  CHECK(rt::buildClientSerialTarget(100u, &t));
  CHECK(be.start(t, tp.pump, host) == rt::BackendStart::kOk);
  CHECK(be.activeLinkCount() == 2u);

  // 2. External link removal invalidates stale entry and recreates link
  fake.regCb.onLinkAdded(fake.backendCtx, {500u, 20u, 21u, 900u, 901u});
  fake.regCb.onLinkAdded(fake.backendCtx, {501u, 20u, 22u, 900u, 902u});
  const std::size_t linksBefore = fake.links.size();
  fake.regCb.onLinkRemoved(fake.backendCtx, 500u);
  CHECK(be.activeLinkCount() == 2u);
  CHECK(fake.links.size() == linksBefore + 1u);

  // 3. Port removal transitioning 5.1 -> stereo restores links immediately
  fake.regCb.onPortAdded(fake.backendCtx, {23u, 20u, lp::PortDirection::kOutput, lp::ChannelPos::kOther});
  CHECK(be.activeLinkCount() == 0u);
  fake.regCb.onPortRemoved(fake.backendCtx, 23u);
  CHECK(be.activeLinkCount() == 2u);

  // 4. Zero timestamp from adapter falls back to host.nowNs()
  rt::u8 pcm[rt::kSampleBytes];
  std::memset(pcm, 0, sizeof(pcm));
  fake.streamCb.onProcess(fake.backendCtx, pcm, rt::kFrameCount, rt::kChannels, 0u);
  rt::u8 outQ[rt::kQuantumBytes] = {};
  rt::u32 outBytes = 0u;
  CHECK(tp.ring.pop(outQ, sizeof(outQ), &outBytes) == rt::RingResult::kOk);
  rt::u64 tsNs = 0u;
  std::memcpy(&tsNs, &outQ[16], sizeof(tsNs));
  CHECK(tsNs == 1000u);
  be.stop();
}

}  // namespace

int main() {
  testFloorPredicate();
  testBuildClientSerialTarget();
  testSanitizeLabel();
  testAdmissionRefusals();
  testExplicitLinksLateStreamAndAudioSubmit();
  testForeignLinkFailsClosed();
  testClientRemovalAndIdReuseRefused();
  testEnumerationExclusions();
  testOverflowAndDaemonError();
  testEarlyCapturePortsAndLinkRecovery();

  std::printf("linux_pipewire_test: %d checks, %d failures\n", g_checks, g_failures);
  return g_failures == 0 ? 0 : 1;
}
