#ifndef CONCORD_AUDIOCAP_RT_PLATFORM_LINUX_PW_API_H_
#define CONCORD_AUDIOCAP_RT_PLATFORM_LINUX_PW_API_H_

// PipeWire-header-free function-pointer seam for the Linux capture backend
// (Desktop #202, mirroring rt/platform/macos/hal_api.h and
// rt/platform/windows/wasapi_api.h).
//
// JSF++ BINDS HERE IN FULL (zero deviations). No PipeWire, SPA, or POSIX
// headers may appear here so rt/platform/linux/pipewire_backend.h compiles
// and runs on every sanitizer and fuzz leg against a fake PwApi table.

#include "../../quantum_header.h"

namespace concord {
namespace audiocap {
namespace rt {
namespace linux_pw {

// Fixed table capacities approved in ADR-0043 Linux amendment (Desktop #202)
// and .claude/rules/domains/native-audio.md.
constexpr u32 kMaxClients     = 256u;
constexpr u32 kMaxNodes       = 512u;
constexpr u32 kMaxPorts       = 1024u;
constexpr u32 kMaxLinks       = 64u;
constexpr u32 kMaxEnumEntries = 64u;
constexpr u32 kMaxLabelBytes  = 128u;
constexpr u32 kMaxVersionBytes = 64u;

/// Channel position for mono/stereo v1 link matching.
enum class ChannelPos : u8 {
  kOther = 0u,
  kMono  = 1u,
  kFL    = 2u,
  kFR    = 3u
};

enum class PortDirection : u8 {
  kUnknown = 0u,
  kOutput  = 1u,
  kInput   = 2u
};

struct ClientInfo {
  u32  id;
  u64  serial;
  u32  secPid;         // kernel-verified pipewire.sec.pid (0 if absent)
  bool isPulseProxy;   // true if client.api == "pipewire-pulse"
  bool isFlatpak;      // true if pipewire.access == "flatpak"
  char label[kMaxLabelBytes];
};

struct NodeInfo {
  u32  id;
  u32  clientId;
  bool isStreamOutputAudio;  // media.class == "Stream/Output/Audio"
  bool hasLinkGroup;         // node.link-group != null (pass-through exclusion)
  bool isPulseProxy;         // client.api == "pipewire-pulse" (carried on Node global)
  char label[kMaxLabelBytes];
};

struct PortInfo {
  u32           id;
  u32           nodeId;
  PortDirection direction;
  ChannelPos    channel;
};

struct LinkInfo {
  u32 id;
  u32 outNodeId;
  u32 outPortId;
  u32 inNodeId;
  u32 inPortId;
};

struct EnumTargetEntry {
  u64  clientSerial;
  bool unverifiedIdentity;  // true for pipewire-pulse or flatpak clients
  char label[kMaxLabelBytes];
};

struct EnumResult {
  EnumTargetEntry entries[kMaxEnumEntries];
  u32             count;
  bool            truncated;
  bool            ok;
};

/// Registry & daemon events delivered on the PipeWire control thread.
struct RegistryCallbacks {
  void (*onCaptureNodeReady)(void* ctx, u32 captureNodeId) noexcept;
  void (*onClientAdded)(void* ctx, const ClientInfo& info) noexcept;
  void (*onClientRemoved)(void* ctx, u32 clientId) noexcept;
  void (*onNodeAdded)(void* ctx, const NodeInfo& info) noexcept;
  void (*onNodeRemoved)(void* ctx, u32 nodeId) noexcept;
  void (*onPortAdded)(void* ctx, const PortInfo& info) noexcept;
  void (*onPortRemoved)(void* ctx, u32 portId) noexcept;
  void (*onLinkAdded)(void* ctx, const LinkInfo& info) noexcept;
  void (*onLinkRemoved)(void* ctx, u32 linkId) noexcept;
  void (*onCoreError)(void* ctx, std::int32_t code) noexcept;
  void (*onStreamError)(void* ctx, std::int32_t code) noexcept;
};

/// RT audio callback delivered on PipeWire's data-loop thread.
struct StreamCallbacks {
  void (*onProcess)(void* ctx, const u8* interleavedF32, u32 frameCount,
                    u16 channels, u64 nowNs) noexcept;
};

struct PwApi {
  void* ctx;

  /// True iff libpipewire-0.3.so.0 loaded cleanly and required symbols resolved.
  bool (*isAvailable)(void* ctx) noexcept;

  /// Probes the running PipeWire daemon version into `outBuf` (NUL-terminated).
  /// Returns false if the daemon is unreachable or version cannot be read.
  bool (*probeDaemonVersion)(void* ctx, char* outBuf, u32 outCap) noexcept;

  /// Process-tree helpers for host self-exclusion (rt/process_tree.h).
  u32 (*selfPid)(void* ctx) noexcept;
  u32 (*hostRootPid)(void* ctx) noexcept;
  u32 (*parentPid)(void* ctx, u32 pid) noexcept;

  /// Connects pw_thread_loop + core + registry + autoconnect-off capture stream.
  /// Writes the capture stream's PipeWire node ID into `*outCaptureNodeId`.
  bool (*startSession)(void* ctx,
                       const RegistryCallbacks* regCb,
                       const StreamCallbacks* streamCb,
                       void* backendCtx,
                       u32* outCaptureNodeId) noexcept;

  /// Creates a client-owned link-factory link (object.linger = false).
  /// Returns a non-zero opaque handle in `*outHandle` on success.
  bool (*createLink)(void* ctx,
                     u32 outNodeId,
                     u32 outPortId,
                     u32 inNodeId,
                     u32 inPortId,
                     u64* outHandle) noexcept;

  /// Destroys a previously created client-owned link proxy.
  void (*destroyLink)(void* ctx, u64 handle) noexcept;

  /// Stops the thread loop, destroys all proxies, and disconnects the stream.
  /// Post-condition: no callback in regCb or streamCb may fire after return.
  void (*stopSession)(void* ctx) noexcept;

  /// Synchronously snapshots current clients/nodes/ports into `regCb`.
  bool (*enumerateSnapshot)(void* ctx,
                            const RegistryCallbacks* regCb,
                            void* cbCtx) noexcept;
};

}  // namespace linux_pw
}  // namespace rt
}  // namespace audiocap
}  // namespace concord

#endif  // CONCORD_AUDIOCAP_RT_PLATFORM_LINUX_PW_API_H_
