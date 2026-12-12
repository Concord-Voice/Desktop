#ifndef CONCORD_AUDIOCAP_RT_PLATFORM_LINUX_PIPEWIRE_BACKEND_H_
#define CONCORD_AUDIOCAP_RT_PLATFORM_LINUX_PIPEWIRE_BACKEND_H_

// Linux PipeWire capture backend state machine and policy (Desktop #202).
//
// JSF++ BINDS HERE IN FULL (zero deviations). No PipeWire, SPA, or POSIX
// headers appear here; every OS/libpipewire call goes through `PwApi`
// (pw_api.h), so this entire state machine compiles and runs under Linux
// ASAN/UBSAN/TSAN against a fake PwApi table.

#include <atomic>

#include "../../capture_backend.h"
#include "pw_api.h"
#include "pw_floor.h"

namespace concord {
namespace audiocap {
namespace rt {
namespace linux_pw {

constexpr u32 kMaxSelfAncestorDepth = 32u;

/// Sanitizes an attacker-influenced PipeWire label string into `dst[0..cap-1]`:
/// strips ASCII control chars (< 0x20, 0x7F), C1 controls (U+0080..U+009F),
/// and Unicode BiDi override/isolate marks (U+061C, U+200E..U+200F,
/// U+202A..U+202E, U+2066..U+2069). Preserves valid UTF-8 boundaries and
/// always NUL-terminates.
inline void sanitizeLabel(const char* src, char* dst, u32 cap) noexcept {
  if (dst == nullptr || cap == 0u) { return; }
  dst[0] = '\0';
  if (src == nullptr) { return; }

  u32 in = 0u;
  u32 out = 0u;
  const u32 maxOut = cap - 1u;

  while (src[in] != '\0' && out < maxOut) {
    const u8 b0 = static_cast<u8>(src[in]);
    // 1-byte ASCII
    if (b0 < 0x80u) {
      if (b0 >= 0x20u && b0 != 0x7Fu) {
        dst[out] = static_cast<char>(b0);
        ++out;
      }
      ++in;
      continue;
    }
    // 2-byte UTF-8
    if ((b0 & 0xE0u) == 0xC0u) {
      if (src[in + 1u] == '\0') { break; }
      const u8 b1 = static_cast<u8>(src[in + 1u]);
      if ((b1 & 0xC0u) != 0x80u) { ++in; continue; }
      const bool isC1 = (b0 == 0xC2u && b1 >= 0x80u && b1 <= 0x9Fu);
      const bool isAlm = (b0 == 0xD8u && b1 == 0x9Cu);  // U+061C
      if (!isC1 && !isAlm) {
        if (out + 2u > maxOut) { break; }
        dst[out] = static_cast<char>(b0);
        dst[out + 1u] = static_cast<char>(b1);
        out += 2u;
      }
      in += 2u;
      continue;
    }
    // 3-byte UTF-8
    if ((b0 & 0xF0u) == 0xE0u) {
      if (src[in + 1u] == '\0' || src[in + 2u] == '\0') { break; }
      const u8 b1 = static_cast<u8>(src[in + 1u]);
      const u8 b2 = static_cast<u8>(src[in + 2u]);
      if ((b1 & 0xC0u) != 0x80u || (b2 & 0xC0u) != 0x80u) { ++in; continue; }
      const bool isBidi1 = (b0 == 0xE2u && b1 == 0x80u &&
                            (b2 == 0x8Eu || b2 == 0x8Fu ||
                             (b2 >= 0xAAu && b2 <= 0xAEu)));
      const bool isBidi2 = (b0 == 0xE2u && b1 == 0x81u &&
                            (b2 >= 0xA6u && b2 <= 0xA9u));
      if (!isBidi1 && !isBidi2) {
        if (out + 3u > maxOut) { break; }
        dst[out] = static_cast<char>(b0);
        dst[out + 1u] = static_cast<char>(b1);
        dst[out + 2u] = static_cast<char>(b2);
        out += 3u;
      }
      in += 3u;
      continue;
    }
    // 4-byte UTF-8
    if ((b0 & 0xF8u) == 0xF0u) {
      if (src[in + 1u] == '\0' || src[in + 2u] == '\0' || src[in + 3u] == '\0') {
        break;
      }
      const u8 b1 = static_cast<u8>(src[in + 1u]);
      const u8 b2 = static_cast<u8>(src[in + 2u]);
      const u8 b3 = static_cast<u8>(src[in + 3u]);
      if ((b1 & 0xC0u) != 0x80u || (b2 & 0xC0u) != 0x80u || (b3 & 0xC0u) != 0x80u) {
        ++in;
        continue;
      }
      if (out + 4u > maxOut) { break; }
      dst[out] = static_cast<char>(b0);
      dst[out + 1u] = static_cast<char>(b1);
      dst[out + 2u] = static_cast<char>(b2);
      dst[out + 3u] = static_cast<char>(b3);
      out += 4u;
      in += 4u;
      continue;
    }
    // Stray continuation or invalid leading byte: skip
    ++in;
  }
  dst[out] = '\0';
}

/// True iff `pid` is Concord itself or descends from `hostRootPid`/`selfPid`.
inline bool isInSelfTree(const PwApi& api, u32 pid) noexcept {
  if (pid == 0u) { return false; }
  const u32 selfPid = (api.selfPid != nullptr) ? api.selfPid(api.ctx) : 0u;
  const u32 rootPid = (api.hostRootPid != nullptr) ? api.hostRootPid(api.ctx) : 0u;
  if (selfPid != 0u && pid == selfPid) { return true; }
  if (rootPid > 1u && pid == rootPid) { return true; }
  if (api.parentPid == nullptr) { return false; }

  u32 cur = pid;
  for (u32 hop = 0u; hop < kMaxSelfAncestorDepth; ++hop) {
    const u32 parent = api.parentPid(api.ctx, cur);
    if (parent <= 1u || parent == cur) { return false; }
    if (selfPid != 0u && parent == selfPid) { return true; }
    if (rootPid > 1u && parent == rootPid) { return true; }
    cur = parent;
  }
  return false;
}

/// Pure, allocation-free PipeWire capture backend over `PwApi`.
class PipeWireBackend final : public CaptureBackend {
 public:
  explicit PipeWireBackend(const PwApi& api) noexcept
      : api_(api),
        sink_(nullptr),
        host_(nullptr),
        running_(false),
        spent_(false),
        faulted_(false),
        foreignLinkDetected_(false),
        overflowFault_(false),
        daemonError_(false),
        targetRemoved_(false),
        targetSeen_(false),
        targetSerial_(0u),
        targetClientId_(0u),
        captureNodeId_(0u),
        captureInFL_(0u),
        captureInFR_(0u),
        clients_(),
        clientCount_(0u),
        nodes_(),
        nodeCount_(0u),
        ports_(),
        portCount_(0u),
        links_(),
        linkCount_(0u) {}

  BackendStart start(const CaptureTarget& target, QuantumPump& sink,
                     const HostServices& host) noexcept override {
    if (running_.load(std::memory_order_acquire)) {
      return BackendStart::kAlreadyRunning;
    }
    if (spent_) { return BackendStart::kDeviceError; }
    if (target.scope != CaptureScope::kClientSerial ||
        target.clientSerial == 0u ||
        target.allowDescendants) {
      return BackendStart::kNoTarget;
    }
    if (api_.isAvailable == nullptr || !api_.isAvailable(api_.ctx)) {
      return BackendStart::kUnsupportedOs;
    }
    if (api_.probeDaemonVersion == nullptr) {
      return BackendStart::kUnsupportedOs;
    }
    char verBuf[kMaxVersionBytes];
    verBuf[0] = '\0';
    if (!api_.probeDaemonVersion(api_.ctx, verBuf, kMaxVersionBytes) ||
        !meetsPipeWireFloor(verBuf)) {
      return BackendStart::kUnsupportedOs;
    }
    if (api_.startSession == nullptr || api_.createLink == nullptr ||
        api_.destroyLink == nullptr || api_.stopSession == nullptr) {
      return BackendStart::kDeviceError;
    }

    resetTables();
    sink_ = &sink;
    host_ = &host;
    spent_ = true;
    targetSerial_ = target.clientSerial;
    faulted_.store(false, std::memory_order_release);
    foreignLinkDetected_.store(false, std::memory_order_release);
    overflowFault_.store(false, std::memory_order_release);
    daemonError_.store(false, std::memory_order_release);
    targetRemoved_.store(false, std::memory_order_release);
    targetSeen_.store(false, std::memory_order_release);

    const RegistryCallbacks regCb = makeRegistryCallbacks();
    const StreamCallbacks streamCb = {&PipeWireBackend::onProcessThunk};

    u32 capNodeId = 0u;
    running_.store(true, std::memory_order_release);
    if (!api_.startSession(api_.ctx, &regCb, &streamCb, this, &capNodeId) ||
        capNodeId == 0u) {
      running_.store(false, std::memory_order_release);
      sink_ = nullptr;
      host_ = nullptr;
      return BackendStart::kDeviceError;
    }
    // Note: if the adapter invoked onCaptureNodeReady while holding the
    // control-loop lock, captureNodeId_ is already published and reconciled.
    // Fallback for synchronous fake adapters that only return outCaptureNodeId.
    if (captureNodeId_ == 0u) {
      onCaptureNodeReady(capNodeId);
    }
    return BackendStart::kOk;
  }

  void stop() noexcept override {
    if (!running_.exchange(false, std::memory_order_acq_rel)) {
      return;
    }
    // Quiesce all PipeWire control-thread and RT callbacks FIRST (stopSession
    // destroys all remaining link proxies on the control loop and joins the
    // thread loop), before touching non-atomic tables on the caller thread.
    if (api_.stopSession != nullptr) {
      api_.stopSession(api_.ctx);
    }
    resetTables();
    sink_ = nullptr;
    host_ = nullptr;
  }

  /// Enumerates eligible selectable PipeWire applications into `out`.
  /// Never returns Concord's own process tree, pass-through nodes, or >2ch nodes.
  bool enumerateTargets(EnumResult* out) const noexcept {
    if (out == nullptr) { return false; }
    out->count = 0u;
    out->truncated = false;
    out->ok = false;

    if (api_.isAvailable == nullptr || !api_.isAvailable(api_.ctx)) {
      return false;
    }
    if (api_.probeDaemonVersion == nullptr || api_.enumerateSnapshot == nullptr) {
      return false;
    }
    char verBuf[kMaxVersionBytes];
    verBuf[0] = '\0';
    if (!api_.probeDaemonVersion(api_.ctx, verBuf, kMaxVersionBytes) ||
        !meetsPipeWireFloor(verBuf)) {
      return false;
    }

    EnumCollector col(api_);
    const RegistryCallbacks cb = {
        nullptr,
        &EnumCollector::onClientAdded,
        nullptr,
        &EnumCollector::onNodeAdded,
        nullptr,
        &EnumCollector::onPortAdded,
        nullptr,
        nullptr,
        nullptr,
        nullptr,
        nullptr,
    };
    if (!api_.enumerateSnapshot(api_.ctx, &cb, &col)) {
      return false;
    }
    col.finalize(out);
    return out->ok;
  }

  // Diagnostic witnesses (tested in unit tests and queried on teardown).
  bool faulted() const noexcept { return faulted_.load(std::memory_order_acquire); }
  bool foreignLinkDetected() const noexcept {
    return foreignLinkDetected_.load(std::memory_order_acquire);
  }
  bool overflowFault() const noexcept {
    return overflowFault_.load(std::memory_order_acquire);
  }
  bool daemonError() const noexcept {
    return daemonError_.load(std::memory_order_acquire);
  }
  bool targetRemoved() const noexcept {
    return targetRemoved_.load(std::memory_order_acquire);
  }
  u32 activeLinkCount() const noexcept { return linkCount_; }
  u32 captureNodeId() const noexcept { return captureNodeId_; }

 private:
  struct ClientSlot {
    ClientInfo info;
    bool       isSelf;
  };

  struct OwnedLink {
    u32 outNodeId;
    u32 outPortId;
    u32 inPortId;
    u64 handle;
    u32 registryId;
  };

  // Stack-only collector for enumerateTargets() (zero heap allocation).
  struct EnumCollector {
    explicit EnumCollector(const PwApi& api) noexcept
        : api_(api),
          clients_(),
          clientCount_(0u),
          nodes_(),
          nodeCount_(0u),
          ports_(),
          portCount_(0u),
          overflowed_(false) {}

    static void onClientAdded(void* ctx, const ClientInfo& info) noexcept {
      EnumCollector* self = static_cast<EnumCollector*>(ctx);
      if (self->clientCount_ >= kMaxClients) { self->overflowed_ = true; return; }
      ClientSlot& slot = self->clients_[self->clientCount_];
      slot.info = info;
      slot.isSelf = (!info.isPulseProxy && isInSelfTree(self->api_, info.secPid));
      ++self->clientCount_;
    }

    static void onNodeAdded(void* ctx, const NodeInfo& info) noexcept {
      EnumCollector* self = static_cast<EnumCollector*>(ctx);
      if (!info.isStreamOutputAudio || info.hasLinkGroup) { return; }
      if (self->nodeCount_ >= kMaxNodes) { self->overflowed_ = true; return; }
      self->nodes_[self->nodeCount_] = info;
      ++self->nodeCount_;
    }

    static void onPortAdded(void* ctx, const PortInfo& info) noexcept {
      EnumCollector* self = static_cast<EnumCollector*>(ctx);
      if (info.direction != PortDirection::kOutput) { return; }
      if (self->portCount_ >= kMaxPorts) { self->overflowed_ = true; return; }
      self->ports_[self->portCount_] = info;
      ++self->portCount_;
    }

    bool nodeHasEligibleLayout(u32 nodeId) const noexcept {
      u32 outPorts = 0u;
      bool sawMono = false;
      bool sawFL = false;
      bool sawFR = false;
      for (u32 i = 0u; i < portCount_; ++i) {
        if (ports_[i].nodeId != nodeId) { continue; }
        ++outPorts;
        if (ports_[i].channel == ChannelPos::kMono) {
          sawMono = true;
        } else if (ports_[i].channel == ChannelPos::kFL) {
          sawFL = true;
        } else if (ports_[i].channel == ChannelPos::kFR) {
          sawFR = true;
        } else {
          return false;
        }
      }
      if (outPorts == 0u || outPorts > 2u) { return false; }
      if (sawMono) { return outPorts == 1u; }
      return sawFL || sawFR;
    }

    void finalize(EnumResult* out) const noexcept {
      out->count = 0u;
      out->truncated = overflowed_;
      out->ok = true;

      for (u32 ci = 0u; ci < clientCount_; ++ci) {
        const ClientSlot& c = clients_[ci];
        if (c.info.serial == 0u) { continue; }

        // Require at least one eligible Stream/Output/Audio mono/stereo node.
        bool hasEligibleNode = false;
        bool nodeIsPulseProxy = false;
        const char* nodeLabel = nullptr;
        for (u32 ni = 0u; ni < nodeCount_; ++ni) {
          if (nodes_[ni].clientId != c.info.id) { continue; }
          if (!nodeHasEligibleLayout(nodes_[ni].id)) { continue; }
          hasEligibleNode = true;
          if (nodes_[ni].isPulseProxy) { nodeIsPulseProxy = true; }
          if (nodes_[ni].label[0] != '\0') { nodeLabel = nodes_[ni].label; }
          break;
        }
        if (!hasEligibleNode) { continue; }
        // Exclude Concord's own native process tree; pipewire-pulse clients
        // carry pipewire-pulse's secPid rather than the app's own PID.
        if (c.isSelf && !nodeIsPulseProxy) { continue; }

        if (out->count >= kMaxEnumEntries) {
          out->truncated = true;
          break;
        }
        EnumTargetEntry& entry = out->entries[out->count];
        entry.clientSerial = c.info.serial;
        entry.unverifiedIdentity =
            c.info.isPulseProxy || c.info.isFlatpak || nodeIsPulseProxy;
        const char* rawLabel = (c.info.label[0] != '\0')
            ? c.info.label
            : (nodeLabel != nullptr ? nodeLabel : "Audio Application");
        sanitizeLabel(rawLabel, entry.label, kMaxLabelBytes);
        if (entry.label[0] == '\0') {
          sanitizeLabel("Audio Application", entry.label, kMaxLabelBytes);
        }
        ++out->count;
      }
    }

    const PwApi& api_;
    ClientSlot   clients_[kMaxClients];
    u32          clientCount_;
    NodeInfo     nodes_[kMaxNodes];
    u32          nodeCount_;
    PortInfo     ports_[kMaxPorts];
    u32          portCount_;
    bool         overflowed_;
  };

  RegistryCallbacks makeRegistryCallbacks() noexcept {
    RegistryCallbacks cb = {
        &PipeWireBackend::onCaptureNodeReadyThunk,
        &PipeWireBackend::onClientAddedThunk,
        &PipeWireBackend::onClientRemovedThunk,
        &PipeWireBackend::onNodeAddedThunk,
        &PipeWireBackend::onNodeRemovedThunk,
        &PipeWireBackend::onPortAddedThunk,
        &PipeWireBackend::onPortRemovedThunk,
        &PipeWireBackend::onLinkAddedThunk,
        &PipeWireBackend::onLinkRemovedThunk,
        &PipeWireBackend::onCoreErrorThunk,
        &PipeWireBackend::onStreamErrorThunk,
    };
    return cb;
  }

  void resetTables() noexcept {
    targetSerial_ = 0u;
    targetClientId_ = 0u;
    captureNodeId_ = 0u;
    captureInFL_ = 0u;
    captureInFR_ = 0u;
    clientCount_ = 0u;
    nodeCount_ = 0u;
    portCount_ = 0u;
    linkCount_ = 0u;
  }

  void adoptEarlyCapturePorts() noexcept {
    if (captureNodeId_ == 0u) { return; }
    u32 dst = 0u;
    for (u32 i = 0u; i < portCount_; ++i) {
      if (ports_[i].nodeId == captureNodeId_ &&
          ports_[i].direction == PortDirection::kInput) {
        if (ports_[i].channel == ChannelPos::kFL) { captureInFL_ = ports_[i].id; }
        if (ports_[i].channel == ChannelPos::kFR) { captureInFR_ = ports_[i].id; }
      } else {
        ports_[dst] = ports_[i];
        ++dst;
      }
    }
    portCount_ = dst;
  }

  void publishPumpFault() noexcept {
    if (sink_ != nullptr) {
      sink_->fault(PumpFault::kDeviceLost);
    }
  }

  void triggerOverflowFault() noexcept {
    overflowFault_.store(true, std::memory_order_release);
    faulted_.store(true, std::memory_order_release);
    publishPumpFault();
    destroyAllOwnedLinks();
  }

  void destroyAllOwnedLinks() noexcept {
    for (u32 i = 0u; i < linkCount_; ++i) {
      if (links_[i].handle != 0u && api_.destroyLink != nullptr) {
        api_.destroyLink(api_.ctx, links_[i].handle);
      }
    }
    linkCount_ = 0u;
  }

  void destroyLinksForNode(u32 nodeId) noexcept {
    u32 dst = 0u;
    for (u32 i = 0u; i < linkCount_; ++i) {
      if (links_[i].outNodeId == nodeId) {
        if (links_[i].handle != 0u && api_.destroyLink != nullptr) {
          api_.destroyLink(api_.ctx, links_[i].handle);
        }
      } else {
        links_[dst] = links_[i];
        ++dst;
      }
    }
    linkCount_ = dst;
  }

  void destroyLinksForPort(u32 portId) noexcept {
    u32 dst = 0u;
    for (u32 i = 0u; i < linkCount_; ++i) {
      if (links_[i].outPortId == portId || links_[i].inPortId == portId) {
        if (links_[i].handle != 0u && api_.destroyLink != nullptr) {
          api_.destroyLink(api_.ctx, links_[i].handle);
        }
      } else {
        links_[dst] = links_[i];
        ++dst;
      }
    }
    linkCount_ = dst;
  }

  bool hasOwnedLink(u32 outNodeId, u32 outPortId, u32 inPortId) const noexcept {
    for (u32 i = 0u; i < linkCount_; ++i) {
      if (links_[i].outNodeId == outNodeId &&
          links_[i].outPortId == outPortId &&
          links_[i].inPortId == inPortId) {
        return true;
      }
    }
    return false;
  }

  void ensureLink(u32 outNodeId, u32 outPortId, u32 inPortId) noexcept {
    if (faulted_.load(std::memory_order_acquire)) { return; }
    if (outNodeId == 0u || outPortId == 0u || inPortId == 0u ||
        captureNodeId_ == 0u) {
      return;
    }
    if (hasOwnedLink(outNodeId, outPortId, inPortId)) { return; }
    if (linkCount_ >= kMaxLinks) {
      triggerOverflowFault();
      return;
    }
    // Insert ownership slot BEFORE createLink so any synchronous/concurrent
    // onLinkAdded callback recognizes this link as ours and never faults.
    const u32 slotIdx = linkCount_;
    links_[slotIdx] = {outNodeId, outPortId, inPortId, 0u, 0u};
    ++linkCount_;
    u64 handle = 0u;
    if (!api_.createLink(api_.ctx, outNodeId, outPortId,
                         captureNodeId_, inPortId, &handle) ||
        handle == 0u) {
      // Roll back the tentative slot.
      for (u32 i = slotIdx; i + 1u < linkCount_; ++i) {
        links_[i] = links_[i + 1u];
      }
      --linkCount_;
      return;
    }
    links_[slotIdx].handle = handle;
  }

  bool isNodeChannelLayoutEligible(u32 nodeId) const noexcept {
    u32 outPorts = 0u;
    bool sawMono = false;
    bool sawFL = false;
    bool sawFR = false;
    for (u32 i = 0u; i < portCount_; ++i) {
      if (ports_[i].nodeId != nodeId ||
          ports_[i].direction != PortDirection::kOutput) {
        continue;
      }
      ++outPorts;
      if (ports_[i].channel == ChannelPos::kMono) {
        sawMono = true;
      } else if (ports_[i].channel == ChannelPos::kFL) {
        sawFL = true;
      } else if (ports_[i].channel == ChannelPos::kFR) {
        sawFR = true;
      } else {
        return false;
      }
    }
    if (outPorts == 0u || outPorts > 2u) { return false; }
    if (sawMono) { return outPorts == 1u; }
    return sawFL || sawFR;
  }

  void reconcileLinks() noexcept {
    if (faulted_.load(std::memory_order_acquire) ||
        targetRemoved_.load(std::memory_order_acquire)) {
      return;
    }
    if (targetClientId_ == 0u || captureNodeId_ == 0u ||
        captureInFL_ == 0u || captureInFR_ == 0u) {
      return;
    }
    for (u32 ni = 0u; ni < nodeCount_; ++ni) {
      const NodeInfo& n = nodes_[ni];
      if (n.clientId != targetClientId_) { continue; }
      if (!n.isStreamOutputAudio || n.hasLinkGroup) { continue; }
      if (!isNodeChannelLayoutEligible(n.id)) {
        destroyLinksForNode(n.id);
        continue;
      }
      for (u32 pi = 0u; pi < portCount_; ++pi) {
        const PortInfo& p = ports_[pi];
        if (p.nodeId != n.id || p.direction != PortDirection::kOutput) {
          continue;
        }
        if (p.channel == ChannelPos::kMono) {
          ensureLink(n.id, p.id, captureInFL_);
          ensureLink(n.id, p.id, captureInFR_);
        } else if (p.channel == ChannelPos::kFL) {
          ensureLink(n.id, p.id, captureInFL_);
        } else if (p.channel == ChannelPos::kFR) {
          ensureLink(n.id, p.id, captureInFR_);
        }
      }
    }
  }

  void onClientAdded(const ClientInfo& info) noexcept {
    if (faulted_.load(std::memory_order_acquire)) { return; }
    if (clientCount_ >= kMaxClients) {
      triggerOverflowFault();
      return;
    }
    const bool isSelf = (!info.isPulseProxy && isInSelfTree(api_, info.secPid));
    clients_[clientCount_] = {info, isSelf};
    ++clientCount_;

    if (!targetRemoved_.load(std::memory_order_acquire) &&
        targetClientId_ == 0u &&
        info.serial == targetSerial_ &&
        !isSelf) {
      targetClientId_ = info.id;
      targetSeen_.store(true, std::memory_order_release);
      reconcileLinks();
    }
  }

  void onClientRemoved(u32 clientId) noexcept {
    u32 dst = 0u;
    for (u32 i = 0u; i < clientCount_; ++i) {
      if (clients_[i].info.id != clientId) {
        clients_[dst] = clients_[i];
        ++dst;
      }
    }
    clientCount_ = dst;

    if (targetClientId_ != 0u && clientId == targetClientId_) {
      // Target client removed: clear permanently so a reused id/serial is never linked.
      destroyAllOwnedLinks();
      targetClientId_ = 0u;
      targetRemoved_.store(true, std::memory_order_release);
    }
  }

  void onNodeAdded(const NodeInfo& info) noexcept {
    if (faulted_.load(std::memory_order_acquire)) { return; }
    if (nodeCount_ >= kMaxNodes) {
      triggerOverflowFault();
      return;
    }
    nodes_[nodeCount_] = info;
    ++nodeCount_;
    // If a pipewire-pulse node arrives for a client whose serial matches
    // targetSerial_ (pipewire-pulse carries client.api on Node, not Client),
    // bind targetClientId_ now.
    if (info.isPulseProxy && !targetRemoved_.load(std::memory_order_acquire) &&
        targetClientId_ == 0u) {
      for (u32 ci = 0u; ci < clientCount_; ++ci) {
        if (clients_[ci].info.id == info.clientId &&
            clients_[ci].info.serial == targetSerial_) {
          targetClientId_ = info.clientId;
          targetSeen_.store(true, std::memory_order_release);
          break;
        }
      }
    }
    reconcileLinks();
  }

  void onNodeRemoved(u32 nodeId) noexcept {
    destroyLinksForNode(nodeId);
    u32 dst = 0u;
    for (u32 i = 0u; i < nodeCount_; ++i) {
      if (nodes_[i].id != nodeId) {
        nodes_[dst] = nodes_[i];
        ++dst;
      }
    }
    nodeCount_ = dst;
  }

  void onPortAdded(const PortInfo& info) noexcept {
    if (faulted_.load(std::memory_order_acquire)) { return; }
    if (captureNodeId_ != 0u && info.nodeId == captureNodeId_ &&
        info.direction == PortDirection::kInput) {
      if (info.channel == ChannelPos::kFL) { captureInFL_ = info.id; }
      if (info.channel == ChannelPos::kFR) { captureInFR_ = info.id; }
      reconcileLinks();
      return;
    }
    if (portCount_ >= kMaxPorts) {
      triggerOverflowFault();
      return;
    }
    ports_[portCount_] = info;
    ++portCount_;
    reconcileLinks();
  }

  void onPortRemoved(u32 portId) noexcept {
    destroyLinksForPort(portId);
    if (portId == captureInFL_) { captureInFL_ = 0u; }
    if (portId == captureInFR_) { captureInFR_ = 0u; }
    u32 dst = 0u;
    for (u32 i = 0u; i < portCount_; ++i) {
      if (ports_[i].id != portId) {
        ports_[dst] = ports_[i];
        ++dst;
      }
    }
    portCount_ = dst;
    // Reconcile after port removal so a node dropping extra channels to become
    // an eligible mono/stereo layout restores capture links immediately.
    reconcileLinks();
  }

  void onLinkAdded(const LinkInfo& info) noexcept {
    if (captureNodeId_ == 0u || info.inNodeId != captureNodeId_) { return; }
    // Containment invariant: ANY link into our capture node that we did not
    // create ourselves fails the capture closed immediately.
    for (u32 i = 0u; i < linkCount_; ++i) {
      if (links_[i].outNodeId == info.outNodeId &&
          links_[i].outPortId == info.outPortId &&
          links_[i].inPortId == info.inPortId) {
        links_[i].registryId = info.id;
        return;
      }
    }
    foreignLinkDetected_.store(true, std::memory_order_release);
    faulted_.store(true, std::memory_order_release);
    publishPumpFault();
    destroyAllOwnedLinks();
  }

  void onLinkRemoved(u32 linkId) noexcept {
    if (linkId == 0u) { return; }
    bool removedOwned = false;
    u32 dst = 0u;
    for (u32 i = 0u; i < linkCount_; ++i) {
      if (links_[i].registryId == linkId) {
        if (links_[i].handle != 0u && api_.destroyLink != nullptr) {
          api_.destroyLink(api_.ctx, links_[i].handle);
        }
        removedOwned = true;
      } else {
        links_[dst] = links_[i];
        ++dst;
      }
    }
    linkCount_ = dst;
    if (removedOwned) {
      reconcileLinks();
    }
  }

  void onCoreError(std::int32_t code) noexcept {
    (void)code;
    daemonError_.store(true, std::memory_order_release);
    faulted_.store(true, std::memory_order_release);
    publishPumpFault();
  }

  void onStreamError(std::int32_t code) noexcept {
    (void)code;
    daemonError_.store(true, std::memory_order_release);
    faulted_.store(true, std::memory_order_release);
    publishPumpFault();
  }

  void onProcess(const u8* interleavedF32, u32 frameCount,
                 u16 channels, u64 nowNs) noexcept {
    if (!running_.load(std::memory_order_acquire) ||
        faulted_.load(std::memory_order_acquire)) {
      return;
    }
    if (sink_ == nullptr || interleavedF32 == nullptr || frameCount == 0u) {
      return;
    }
    const u64 stampNs =
        (nowNs != 0u) ? nowNs
                      : ((host_ != nullptr && host_->nowNs != nullptr) ? host_->nowNs() : 0u);
    const u8* planes[1] = {interleavedF32};
    (void)sink_->submit(planes, channels, true, frameCount, stampNs);
  }

  void onCaptureNodeReady(u32 captureNodeId) noexcept {
    if (captureNodeId == 0u || captureNodeId_ != 0u) { return; }
    captureNodeId_ = captureNodeId;
    adoptEarlyCapturePorts();
    reconcileLinks();
  }

  static void onCaptureNodeReadyThunk(void* ctx, u32 captureNodeId) noexcept {
    static_cast<PipeWireBackend*>(ctx)->onCaptureNodeReady(captureNodeId);
  }
  static void onClientAddedThunk(void* ctx, const ClientInfo& info) noexcept {
    static_cast<PipeWireBackend*>(ctx)->onClientAdded(info);
  }
  static void onClientRemovedThunk(void* ctx, u32 clientId) noexcept {
    static_cast<PipeWireBackend*>(ctx)->onClientRemoved(clientId);
  }
  static void onNodeAddedThunk(void* ctx, const NodeInfo& info) noexcept {
    static_cast<PipeWireBackend*>(ctx)->onNodeAdded(info);
  }
  static void onNodeRemovedThunk(void* ctx, u32 nodeId) noexcept {
    static_cast<PipeWireBackend*>(ctx)->onNodeRemoved(nodeId);
  }
  static void onPortAddedThunk(void* ctx, const PortInfo& info) noexcept {
    static_cast<PipeWireBackend*>(ctx)->onPortAdded(info);
  }
  static void onPortRemovedThunk(void* ctx, u32 portId) noexcept {
    static_cast<PipeWireBackend*>(ctx)->onPortRemoved(portId);
  }
  static void onLinkAddedThunk(void* ctx, const LinkInfo& info) noexcept {
    static_cast<PipeWireBackend*>(ctx)->onLinkAdded(info);
  }
  static void onLinkRemovedThunk(void* ctx, u32 linkId) noexcept {
    static_cast<PipeWireBackend*>(ctx)->onLinkRemoved(linkId);
  }
  static void onCoreErrorThunk(void* ctx, std::int32_t code) noexcept {
    static_cast<PipeWireBackend*>(ctx)->onCoreError(code);
  }
  static void onStreamErrorThunk(void* ctx, std::int32_t code) noexcept {
    static_cast<PipeWireBackend*>(ctx)->onStreamError(code);
  }
  static void onProcessThunk(void* ctx, const u8* interleavedF32, u32 frameCount,
                             u16 channels, u64 nowNs) noexcept {
    static_cast<PipeWireBackend*>(ctx)->onProcess(interleavedF32, frameCount,
                                                  channels, nowNs);
  }

  PwApi                   api_;
  QuantumPump*            sink_;
  const HostServices*     host_;
  std::atomic<bool>       running_;
  bool                    spent_;
  std::atomic<bool>       faulted_;
  std::atomic<bool>       foreignLinkDetected_;
  std::atomic<bool>       overflowFault_;
  std::atomic<bool>       daemonError_;
  std::atomic<bool>       targetRemoved_;
  std::atomic<bool>       targetSeen_;
  u64                     targetSerial_;
  u32                     targetClientId_;
  u32                     captureNodeId_;
  u32                     captureInFL_;
  u32                     captureInFR_;
  ClientSlot              clients_[kMaxClients];
  u32                     clientCount_;
  NodeInfo                nodes_[kMaxNodes];
  u32                     nodeCount_;
  PortInfo                ports_[kMaxPorts];
  u32                     portCount_;
  OwnedLink               links_[kMaxLinks];
  u32                     linkCount_;
};

/// Platform-side capability and enumeration entry points implemented in
/// rt/platform/linux/pipewire_backend.cc (and stubbed/absent on non-Linux).
bool probeLinuxCapability(char* outVersion, u32 outCap,
                          bool* outLibraryLoaded,
                          bool* outDaemonReachable) noexcept;
bool enumerateLinuxTargets(EnumResult* out) noexcept;

}  // namespace linux_pw
}  // namespace rt
}  // namespace audiocap
}  // namespace concord

#endif  // CONCORD_AUDIOCAP_RT_PLATFORM_LINUX_PIPEWIRE_BACKEND_H_
