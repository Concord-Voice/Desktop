// concord-audiocap / rt / platform / linux — PipeWire dlopen adapter (Desktop #202).
//
// Sole Linux file that names PipeWire/SPA headers and dlopen(). Approved JSF++
// deviations (AV 206 on pw_thread_loop control thread only, never on RT
// on_process; AV 207 function-local static singletons) live in ADR-0043 and
// .claude/rules/domains/native-audio.md.
//
// This file itself uses no new/delete/malloc/free, no <stdio.h>, no <time.h>,
// no bare int/long/float/double, and no exceptions, so
// scripts/check-native-jsf-profile.sh passes with zero exemptions.

#if defined(__linux__)

#include "pipewire_backend.h"

#include <dlfcn.h>
#include <fcntl.h>
#include <unistd.h>
#include <cstring>

#include <pipewire/pipewire.h>
#include <spa/param/audio/format-utils.h>
#include <spa/utils/dict.h>

namespace concord {
namespace audiocap {
namespace rt {
namespace linux_pw {
namespace {

using c_int = std::int32_t;
using c_uint = std::uint32_t;
using c_ssize = std::intptr_t;

// Soname-only dlopen (ADR-0043 Security Considerations: never a relative or
// user-writable path).
constexpr const char* kLibPipeWireSoname = "libpipewire-0.3.so.0";
constexpr u32 kMaxActiveProxies = kMaxLinks;

// Function-pointer table resolved from libpipewire-0.3.so.0 via dlsym.
struct PwDlTable {
  void* handle;
  bool  ready;

  void (*pw_init)(c_int*, char***);
  const char* (*pw_get_library_version)(void);
  struct pw_main_loop* (*pw_main_loop_new)(const struct spa_dict*);
  void (*pw_main_loop_destroy)(struct pw_main_loop*);
  struct pw_loop* (*pw_main_loop_get_loop)(struct pw_main_loop*);
  c_int (*pw_main_loop_run)(struct pw_main_loop*);
  c_int (*pw_main_loop_quit)(struct pw_main_loop*);

  struct pw_thread_loop* (*pw_thread_loop_new)(const char*, const struct spa_dict*);
  void (*pw_thread_loop_destroy)(struct pw_thread_loop*);
  struct pw_loop* (*pw_thread_loop_get_loop)(struct pw_thread_loop*);
  c_int (*pw_thread_loop_start)(struct pw_thread_loop*);
  void (*pw_thread_loop_stop)(struct pw_thread_loop*);
  void (*pw_thread_loop_lock)(struct pw_thread_loop*);
  void (*pw_thread_loop_unlock)(struct pw_thread_loop*);
  void (*pw_thread_loop_signal)(struct pw_thread_loop*, bool);
  c_int (*pw_thread_loop_timed_wait)(struct pw_thread_loop*, c_int);
  bool (*pw_thread_loop_in_thread)(struct pw_thread_loop*);

  struct pw_context* (*pw_context_new)(struct pw_loop*, struct pw_properties*, std::size_t);
  void (*pw_context_destroy)(struct pw_context*);
  struct pw_core* (*pw_context_connect)(struct pw_context*, struct pw_properties*, std::size_t);
  c_int (*pw_core_disconnect)(struct pw_core*);

  struct pw_properties* (*pw_properties_new)(const char*, ...);
  void (*pw_properties_free)(struct pw_properties*);
  c_int (*pw_properties_setf)(struct pw_properties*, const char*, const char*, ...);

  struct pw_stream* (*pw_stream_new_simple)(struct pw_loop*, const char*,
                                            struct pw_properties*,
                                            const struct pw_stream_events*, void*);
  void (*pw_stream_destroy)(struct pw_stream*);
  c_int (*pw_stream_connect)(struct pw_stream*, enum pw_direction, u32,
                             enum pw_stream_flags, const struct spa_pod**, u32);
  u32 (*pw_stream_get_node_id)(struct pw_stream*);
  struct pw_buffer* (*pw_stream_dequeue_buffer)(struct pw_stream*);
  c_int (*pw_stream_queue_buffer)(struct pw_stream*, struct pw_buffer*);

  void (*pw_proxy_destroy)(struct pw_proxy*);
};

template <typename Fn>
bool loadSym(void* handle, const char* name, Fn* out) noexcept {
  void* sym = dlsym(handle, name);
  if (sym == nullptr) { return false; }
  std::memcpy(out, &sym, sizeof(Fn));
  return true;
}

const PwDlTable& pwDl() noexcept {
  // Approved AV 207: function-local static singleton initialized once under
  // C++17 thread-safe static initialization.
  static PwDlTable tbl = []() noexcept {
    PwDlTable t = {};
    t.handle = dlopen(kLibPipeWireSoname, RTLD_NOW | RTLD_LOCAL);
    if (t.handle == nullptr) { return t; }
    bool ok = true;
    ok = ok && loadSym(t.handle, "pw_init", &t.pw_init);
    ok = ok && loadSym(t.handle, "pw_get_library_version", &t.pw_get_library_version);
    ok = ok && loadSym(t.handle, "pw_main_loop_new", &t.pw_main_loop_new);
    ok = ok && loadSym(t.handle, "pw_main_loop_destroy", &t.pw_main_loop_destroy);
    ok = ok && loadSym(t.handle, "pw_main_loop_get_loop", &t.pw_main_loop_get_loop);
    ok = ok && loadSym(t.handle, "pw_main_loop_run", &t.pw_main_loop_run);
    ok = ok && loadSym(t.handle, "pw_main_loop_quit", &t.pw_main_loop_quit);
    ok = ok && loadSym(t.handle, "pw_thread_loop_new", &t.pw_thread_loop_new);
    ok = ok && loadSym(t.handle, "pw_thread_loop_destroy", &t.pw_thread_loop_destroy);
    ok = ok && loadSym(t.handle, "pw_thread_loop_get_loop", &t.pw_thread_loop_get_loop);
    ok = ok && loadSym(t.handle, "pw_thread_loop_start", &t.pw_thread_loop_start);
    ok = ok && loadSym(t.handle, "pw_thread_loop_stop", &t.pw_thread_loop_stop);
    ok = ok && loadSym(t.handle, "pw_thread_loop_lock", &t.pw_thread_loop_lock);
    ok = ok && loadSym(t.handle, "pw_thread_loop_unlock", &t.pw_thread_loop_unlock);
    ok = ok && loadSym(t.handle, "pw_thread_loop_signal", &t.pw_thread_loop_signal);
    ok = ok && loadSym(t.handle, "pw_thread_loop_timed_wait", &t.pw_thread_loop_timed_wait);
    ok = ok && loadSym(t.handle, "pw_thread_loop_in_thread", &t.pw_thread_loop_in_thread);
    ok = ok && loadSym(t.handle, "pw_context_new", &t.pw_context_new);
    ok = ok && loadSym(t.handle, "pw_context_destroy", &t.pw_context_destroy);
    ok = ok && loadSym(t.handle, "pw_context_connect", &t.pw_context_connect);
    ok = ok && loadSym(t.handle, "pw_core_disconnect", &t.pw_core_disconnect);
    ok = ok && loadSym(t.handle, "pw_properties_new", &t.pw_properties_new);
    ok = ok && loadSym(t.handle, "pw_properties_free", &t.pw_properties_free);
    ok = ok && loadSym(t.handle, "pw_properties_setf", &t.pw_properties_setf);
    ok = ok && loadSym(t.handle, "pw_stream_new_simple", &t.pw_stream_new_simple);
    ok = ok && loadSym(t.handle, "pw_stream_destroy", &t.pw_stream_destroy);
    ok = ok && loadSym(t.handle, "pw_stream_connect", &t.pw_stream_connect);
    ok = ok && loadSym(t.handle, "pw_stream_get_node_id", &t.pw_stream_get_node_id);
    ok = ok && loadSym(t.handle, "pw_stream_dequeue_buffer", &t.pw_stream_dequeue_buffer);
    ok = ok && loadSym(t.handle, "pw_stream_queue_buffer", &t.pw_stream_queue_buffer);
    ok = ok && loadSym(t.handle, "pw_proxy_destroy", &t.pw_proxy_destroy);
    if (!ok) {
      dlclose(t.handle);
      t.handle = nullptr;
      return t;
    }
    t.pw_init(nullptr, nullptr);
    t.ready = true;
    return t;
  }();
  return tbl;
}

void copyCString(const char* src, char* dst, u32 cap) noexcept {
  if (dst == nullptr || cap == 0u) { return; }
  dst[0] = '\0';
  if (src == nullptr) { return; }
  u32 i = 0u;
  while (i + 1u < cap && src[i] != '\0') {
    dst[i] = src[i];
    ++i;
  }
  dst[i] = '\0';
}

u64 parseU64(const char* s) noexcept {
  if (s == nullptr || s[0] == '\0') { return 0u; }
  u64 v = 0u;
  u32 i = 0u;
  while (s[i] >= '0' && s[i] <= '9') {
    if (i >= 20u) { return 0u; }
    v = (v * 10u) + static_cast<u64>(s[i] - '0');
    ++i;
  }
  if (s[i] != '\0') { return 0u; }
  return v;
}

u32 parseU32(const char* s) noexcept {
  const u64 v = parseU64(s);
  if (v > 0xFFFFFFFFu) { return 0u; }
  return static_cast<u32>(v);
}

void formatU32(u32 val, char* dst, u32 cap) noexcept {
  if (dst == nullptr || cap < 2u) { return; }
  char tmp[16];
  u32 n = 0u;
  if (val == 0u) {
    tmp[n++] = '0';
  } else {
    u32 x = val;
    while (x > 0u && n < 15u) {
      tmp[n++] = static_cast<char>('0' + (x % 10u));
      x /= 10u;
    }
  }
  u32 out = 0u;
  while (n > 0u && out + 1u < cap) {
    --n;
    dst[out++] = tmp[n];
  }
  dst[out] = '\0';
}

bool strEq(const char* a, const char* b) noexcept {
  if (a == nullptr || b == nullptr) { return false; }
  u32 i = 0u;
  while (a[i] != '\0' && b[i] != '\0') {
    if (a[i] != b[i]) { return false; }
    ++i;
  }
  return a[i] == b[i];
}

u32 strLen(const char* s) noexcept {
  if (s == nullptr) { return 0u; }
  u32 i = 0u;
  while (s[i] != '\0') { ++i; }
  return i;
}

ChannelPos parseChannelPos(const char* ch) noexcept {
  if (ch == nullptr) { return ChannelPos::kOther; }
  if (strEq(ch, "MONO")) { return ChannelPos::kMono; }
  if (strEq(ch, "FL")) { return ChannelPos::kFL; }
  if (strEq(ch, "FR")) { return ChannelPos::kFR; }
  return ChannelPos::kOther;
}

PortDirection parsePortDir(const char* dir) noexcept {
  if (dir == nullptr) { return PortDirection::kUnknown; }
  if (strEq(dir, "out")) { return PortDirection::kOutput; }
  if (strEq(dir, "in")) { return PortDirection::kInput; }
  return PortDirection::kUnknown;
}

void dispatchRegistryGlobal(const RegistryCallbacks* regCb, void* cbCtx,
                            u32 id, const char* type,
                            const struct spa_dict* props) noexcept {
  if (regCb == nullptr || type == nullptr || props == nullptr) { return; }

  if (strEq(type, PW_TYPE_INTERFACE_Client) &&
      regCb->onClientAdded != nullptr) {
    ClientInfo info = {};
    info.id = id;
    info.serial = parseU64(spa_dict_lookup(props, PW_KEY_OBJECT_SERIAL));
    info.secPid = parseU32(spa_dict_lookup(props, PW_KEY_SEC_PID));
    const char* api = spa_dict_lookup(props, PW_KEY_CLIENT_API);
    info.isPulseProxy = (api != nullptr && strEq(api, "pipewire-pulse"));
    const char* acc = spa_dict_lookup(props, PW_KEY_ACCESS);
    info.isFlatpak = (acc != nullptr && strEq(acc, "flatpak"));
    const char* appName = spa_dict_lookup(props, PW_KEY_APP_NAME);
    if (appName == nullptr || appName[0] == '\0') {
      appName = spa_dict_lookup(props, PW_KEY_APP_PROCESS_BINARY);
    }
    copyCString(appName, info.label, kMaxLabelBytes);
    regCb->onClientAdded(cbCtx, info);
    return;
  }

  if (strEq(type, PW_TYPE_INTERFACE_Node) &&
      regCb->onNodeAdded != nullptr) {
    NodeInfo info = {};
    info.id = id;
    info.clientId = parseU32(spa_dict_lookup(props, PW_KEY_CLIENT_ID));
    const char* mc = spa_dict_lookup(props, PW_KEY_MEDIA_CLASS);
    info.isStreamOutputAudio =
        (mc != nullptr && strEq(mc, "Stream/Output/Audio"));
    const char* lg = spa_dict_lookup(props, PW_KEY_NODE_LINK_GROUP);
    info.hasLinkGroup = (lg != nullptr && lg[0] != '\0');
    const char* api = spa_dict_lookup(props, PW_KEY_CLIENT_API);
    info.isPulseProxy = (api != nullptr && strEq(api, "pipewire-pulse"));
    const char* appName = spa_dict_lookup(props, PW_KEY_APP_NAME);
    if (appName == nullptr || appName[0] == '\0') {
      appName = spa_dict_lookup(props, PW_KEY_NODE_NAME);
    }
    copyCString(appName, info.label, kMaxLabelBytes);
    regCb->onNodeAdded(cbCtx, info);
    return;
  }

  if (strEq(type, PW_TYPE_INTERFACE_Port) &&
      regCb->onPortAdded != nullptr) {
    PortInfo info = {};
    info.id = id;
    info.nodeId = parseU32(spa_dict_lookup(props, PW_KEY_NODE_ID));
    info.direction = parsePortDir(spa_dict_lookup(props, PW_KEY_PORT_DIRECTION));
    info.channel = parseChannelPos(spa_dict_lookup(props, PW_KEY_AUDIO_CHANNEL));
    regCb->onPortAdded(cbCtx, info);
    return;
  }

  if (strEq(type, PW_TYPE_INTERFACE_Link) &&
      regCb->onLinkAdded != nullptr) {
    LinkInfo info = {};
    info.id = id;
    info.outNodeId = parseU32(spa_dict_lookup(props, PW_KEY_LINK_OUTPUT_NODE));
    info.outPortId = parseU32(spa_dict_lookup(props, PW_KEY_LINK_OUTPUT_PORT));
    info.inNodeId = parseU32(spa_dict_lookup(props, PW_KEY_LINK_INPUT_NODE));
    info.inPortId = parseU32(spa_dict_lookup(props, PW_KEY_LINK_INPUT_PORT));
    regCb->onLinkAdded(cbCtx, info);
  }
}

// --- Process-tree helpers via /proc/<pid>/stat -------------------------------

u32 linuxSelfPid(void* /*ctx*/) noexcept {
  const pid_t p = getpid();
  return (p > 0) ? static_cast<u32>(p) : 0u;
}

u32 linuxHostRootPid(void* /*ctx*/) noexcept {
  const pid_t p = getppid();
  return (p > 1) ? static_cast<u32>(p) : 0u;
}

u32 linuxParentPid(void* /*ctx*/, u32 pid) noexcept {
  if (pid <= 1u) { return 0u; }
  char path[48];
  copyCString("/proc/", path, sizeof(path));
  char num[16];
  formatU32(pid, num, sizeof(num));
  u32 len = strLen(path);
  copyCString(num, &path[len], static_cast<u32>(sizeof(path)) - len);
  len = strLen(path);
  copyCString("/stat", &path[len], static_cast<u32>(sizeof(path)) - len);

  const c_int fd = open(path, O_RDONLY | O_CLOEXEC);
  if (fd < 0) { return 0u; }
  char buf[256];
  const c_ssize n = read(fd, buf, sizeof(buf) - 1u);
  close(fd);
  if (n <= 0) { return 0u; }
  buf[n] = '\0';

  // /proc/<pid>/stat format: "<pid> (<comm>) <state> <ppid> ..."
  // Find the LAST ')' to skip any spaces/parens inside <comm>.
  u32 lastParen = 0u;
  bool found = false;
  for (u32 i = 0u; i < static_cast<u32>(n); ++i) {
    if (buf[i] == ')') { lastParen = i; found = true; }
  }
  if (!found || lastParen + 4u >= static_cast<u32>(n)) { return 0u; }
  // After ") <state> " comes ppid.
  u32 idx = lastParen + 2u;  // skip ") "
  while (idx < static_cast<u32>(n) && buf[idx] != ' ') { ++idx; }
  while (idx < static_cast<u32>(n) && buf[idx] == ' ') { ++idx; }
  u32 ppid = 0u;
  bool anyDigit = false;
  while (idx < static_cast<u32>(n) && buf[idx] >= '0' && buf[idx] <= '9') {
    ppid = (ppid * 10u) + static_cast<u32>(buf[idx] - '0');
    anyDigit = true;
    ++idx;
  }
  return anyDigit ? ppid : 0u;
}

// --- Daemon version probe & synchronous enumeration --------------------------

struct ProbeState {
  struct pw_main_loop* loop;
  char*                outVer;
  u32                  outCap;
  bool                 gotInfo;
  c_int                syncSeq;
};

void onProbeCoreInfo(void* userdata, const struct pw_core_info* info) noexcept {
  ProbeState* st = static_cast<ProbeState*>(userdata);
  if (info != nullptr && info->version != nullptr) {
    copyCString(info->version, st->outVer, st->outCap);
    st->gotInfo = true;
  }
}

void onProbeCoreDone(void* userdata, u32 id, c_int seq) noexcept {
  ProbeState* st = static_cast<ProbeState*>(userdata);
  if (id == PW_ID_CORE && seq == st->syncSeq) {
    pwDl().pw_main_loop_quit(st->loop);
  }
}

void onProbeCoreError(void* userdata, u32 /*id*/, c_int /*seq*/,
                      c_int /*res*/, const char* /*msg*/) noexcept {
  ProbeState* st = static_cast<ProbeState*>(userdata);
  pwDl().pw_main_loop_quit(st->loop);
}

bool linuxIsAvailable(void* /*ctx*/) noexcept {
  return pwDl().ready;
}

bool linuxProbeDaemonVersion(void* /*ctx*/, char* outBuf, u32 outCap) noexcept {
  if (outBuf == nullptr || outCap == 0u) { return false; }
  outBuf[0] = '\0';
  const PwDlTable& dl = pwDl();
  if (!dl.ready) { return false; }

  struct pw_main_loop* loop = dl.pw_main_loop_new(nullptr);
  if (loop == nullptr) { return false; }
  struct pw_context* ctx = dl.pw_context_new(dl.pw_main_loop_get_loop(loop), nullptr, 0u);
  if (ctx == nullptr) {
    dl.pw_main_loop_destroy(loop);
    return false;
  }
  struct pw_core* core = dl.pw_context_connect(ctx, nullptr, 0u);
  if (core == nullptr) {
    dl.pw_context_destroy(ctx);
    dl.pw_main_loop_destroy(loop);
    return false;
  }

  ProbeState st = {loop, outBuf, outCap, false, 0};
  struct spa_hook listener = {};
  struct pw_core_events coreEvents = {};
  coreEvents.version = PW_VERSION_CORE_EVENTS;
  coreEvents.info = &onProbeCoreInfo;
  coreEvents.done = &onProbeCoreDone;
  coreEvents.error = &onProbeCoreError;
  pw_core_add_listener(core, &listener, &coreEvents, &st);
  st.syncSeq = pw_core_sync(core, PW_ID_CORE, 0);
  dl.pw_main_loop_run(loop);

  spa_hook_remove(&listener);
  dl.pw_core_disconnect(core);
  dl.pw_context_destroy(ctx);
  dl.pw_main_loop_destroy(loop);
  return st.gotInfo && outBuf[0] != '\0';
}

struct EnumSyncState {
  struct pw_main_loop*     loop;
  const RegistryCallbacks* regCb;
  void*                    cbCtx;
  c_int                    syncSeq;
  bool                     done;
  bool                     failed;
};

void onEnumGlobal(void* userdata, u32 id, u32 /*perms*/, const char* type,
                  u32 /*version*/, const struct spa_dict* props) noexcept {
  EnumSyncState* st = static_cast<EnumSyncState*>(userdata);
  dispatchRegistryGlobal(st->regCb, st->cbCtx, id, type, props);
}

void onEnumDone(void* userdata, u32 id, c_int seq) noexcept {
  EnumSyncState* st = static_cast<EnumSyncState*>(userdata);
  if (id == PW_ID_CORE && seq == st->syncSeq) {
    st->done = true;
    pwDl().pw_main_loop_quit(st->loop);
  }
}

void onEnumCoreError(void* userdata, u32 /*id*/, c_int /*seq*/,
                     c_int /*res*/, const char* /*msg*/) noexcept {
  EnumSyncState* st = static_cast<EnumSyncState*>(userdata);
  st->failed = true;
  pwDl().pw_main_loop_quit(st->loop);
}

bool linuxEnumerateSnapshot(void* /*ctx*/, const RegistryCallbacks* regCb,
                            void* cbCtx) noexcept {
  const PwDlTable& dl = pwDl();
  if (!dl.ready || regCb == nullptr) { return false; }

  struct pw_main_loop* loop = dl.pw_main_loop_new(nullptr);
  if (loop == nullptr) { return false; }
  struct pw_context* ctx = dl.pw_context_new(dl.pw_main_loop_get_loop(loop), nullptr, 0u);
  if (ctx == nullptr) {
    dl.pw_main_loop_destroy(loop);
    return false;
  }
  struct pw_core* core = dl.pw_context_connect(ctx, nullptr, 0u);
  if (core == nullptr) {
    dl.pw_context_destroy(ctx);
    dl.pw_main_loop_destroy(loop);
    return false;
  }
  struct pw_registry* reg = pw_core_get_registry(core, PW_VERSION_REGISTRY, 0u);
  if (reg == nullptr) {
    dl.pw_core_disconnect(core);
    dl.pw_context_destroy(ctx);
    dl.pw_main_loop_destroy(loop);
    return false;
  }

  EnumSyncState st = {loop, regCb, cbCtx, 0, false, false};
  struct spa_hook coreListener = {};
  struct spa_hook regListener = {};
  struct pw_core_events coreEvents = {};
  coreEvents.version = PW_VERSION_CORE_EVENTS;
  coreEvents.done = &onEnumDone;
  coreEvents.error = &onEnumCoreError;
  struct pw_registry_events regEvents = {};
  regEvents.version = PW_VERSION_REGISTRY_EVENTS;
  regEvents.global = &onEnumGlobal;
  pw_core_add_listener(core, &coreListener, &coreEvents, &st);
  pw_registry_add_listener(reg, &regListener, &regEvents, &st);

  st.syncSeq = pw_core_sync(core, PW_ID_CORE, 0);
  dl.pw_main_loop_run(loop);

  spa_hook_remove(&regListener);
  spa_hook_remove(&coreListener);
  dl.pw_proxy_destroy(reinterpret_cast<struct pw_proxy*>(reg));
  dl.pw_core_disconnect(core);
  dl.pw_context_destroy(ctx);
  dl.pw_main_loop_destroy(loop);
  return st.done && !st.failed;
}

// --- Live capture session ----------------------------------------------------

struct ProxySlot {
  u64              handle;
  struct pw_proxy* proxy;
};

struct LiveSession {
  struct pw_thread_loop* loop;
  struct pw_context*     context;
  struct pw_core*        core;
  struct pw_registry*    registry;
  struct pw_stream*      stream;
  struct spa_hook        coreListener;
  struct spa_hook        regListener;
  RegistryCallbacks      regCb;
  StreamCallbacks        streamCb;
  void*                  backendCtx;
  u32                    captureNodeId;
  bool                   nodeIdReady;
  u64                    nextHandle;
  ProxySlot              proxies[kMaxActiveProxies];
  u32                    proxyCount;
};

LiveSession& liveSession() noexcept {
  static LiveSession s = {};
  return s;
}

void onLiveCoreError(void* userdata, u32 /*id*/, c_int /*seq*/,
                     c_int res, const char* /*msg*/) noexcept {
  LiveSession* s = static_cast<LiveSession*>(userdata);
  if (s->regCb.onCoreError != nullptr) {
    s->regCb.onCoreError(s->backendCtx, res);
  }
}

void onLiveGlobal(void* userdata, u32 id, u32 /*perms*/, const char* type,
                  u32 /*version*/, const struct spa_dict* props) noexcept {
  LiveSession* s = static_cast<LiveSession*>(userdata);
  dispatchRegistryGlobal(&s->regCb, s->backendCtx, id, type, props);
}

void onLiveGlobalRemove(void* userdata, u32 id) noexcept {
  LiveSession* s = static_cast<LiveSession*>(userdata);
  if (s->regCb.onClientRemoved != nullptr) { s->regCb.onClientRemoved(s->backendCtx, id); }
  if (s->regCb.onNodeRemoved != nullptr) { s->regCb.onNodeRemoved(s->backendCtx, id); }
  if (s->regCb.onPortRemoved != nullptr) { s->regCb.onPortRemoved(s->backendCtx, id); }
  if (s->regCb.onLinkRemoved != nullptr) { s->regCb.onLinkRemoved(s->backendCtx, id); }
}

void onLiveStreamStateChanged(void* userdata, enum pw_stream_state /*old*/,
                              enum pw_stream_state state,
                              const char* /*error*/) noexcept {
  LiveSession* s = static_cast<LiveSession*>(userdata);
  const PwDlTable& dl = pwDl();
  const u32 id = dl.pw_stream_get_node_id(s->stream);
  if (!s->nodeIdReady && id != SPA_ID_INVALID && id != 0u) {
    s->captureNodeId = id;
    s->nodeIdReady = true;
    dl.pw_thread_loop_signal(s->loop, false);
  }
  if (state == PW_STREAM_STATE_ERROR && s->regCb.onStreamError != nullptr) {
    s->regCb.onStreamError(s->backendCtx, -1);
  }
}

void onLiveStreamProcess(void* userdata) noexcept {
  // RT audio callback thread — ZERO allocations, ZERO locks (AV 206).
  LiveSession* s = static_cast<LiveSession*>(userdata);
  const PwDlTable& dl = pwDl();
  struct pw_buffer* b = dl.pw_stream_dequeue_buffer(s->stream);
  if (b == nullptr) { return; }
  struct spa_buffer* buf = b->buffer;
  if (buf != nullptr && buf->n_datas > 0u && buf->datas[0].data != nullptr &&
      buf->datas[0].chunk != nullptr && buf->datas[0].maxsize > 0u &&
      buf->datas[0].chunk->size > 0u) {
    const u32 maxsize = buf->datas[0].maxsize;
    const u32 off = buf->datas[0].chunk->offset % maxsize;
    const u32 avail = maxsize - off;
    const u32 rawSize = buf->datas[0].chunk->size;
    const u32 byteSize = (rawSize < avail) ? rawSize : avail;
    const u32 bytesPerFrame = 4u * kChannels;
    const u32 frames = byteSize / bytesPerFrame;
    if (frames > 0u && s->streamCb.onProcess != nullptr) {
      const u8* base = static_cast<const u8*>(buf->datas[0].data);
      s->streamCb.onProcess(s->backendCtx, &base[off], frames, kChannels, 0u);
    }
  }
  dl.pw_stream_queue_buffer(s->stream, b);
}

bool linuxStartSession(void* /*ctx*/,
                       const RegistryCallbacks* regCb,
                       const StreamCallbacks* streamCb,
                       void* backendCtx,
                       u32* outCaptureNodeId) noexcept {
  if (regCb == nullptr || streamCb == nullptr || outCaptureNodeId == nullptr) {
    return false;
  }
  *outCaptureNodeId = 0u;
  const PwDlTable& dl = pwDl();
  if (!dl.ready) { return false; }

  LiveSession& s = liveSession();
  if (s.loop != nullptr) { return false; }
  s = {};
  s.regCb = *regCb;
  s.streamCb = *streamCb;
  s.backendCtx = backendCtx;
  s.nextHandle = 1u;

  s.loop = dl.pw_thread_loop_new("concord-pw", nullptr);
  if (s.loop == nullptr) { return false; }
  if (dl.pw_thread_loop_start(s.loop) != 0) {
    dl.pw_thread_loop_destroy(s.loop);
    s.loop = nullptr;
    return false;
  }

  dl.pw_thread_loop_lock(s.loop);
  s.context = dl.pw_context_new(dl.pw_thread_loop_get_loop(s.loop), nullptr, 0u);
  if (s.context != nullptr) {
    s.core = dl.pw_context_connect(s.context, nullptr, 0u);
  }
  if (s.core != nullptr) {
    static const struct pw_core_events coreEvents = []() noexcept {
      struct pw_core_events e = {};
      e.version = PW_VERSION_CORE_EVENTS;
      e.error = &onLiveCoreError;
      return e;
    }();
    pw_core_add_listener(s.core, &s.coreListener, &coreEvents, &s);
    s.registry = pw_core_get_registry(s.core, PW_VERSION_REGISTRY, 0u);
  }
  if (s.registry != nullptr) {
    static const struct pw_registry_events regEvents = []() noexcept {
      struct pw_registry_events e = {};
      e.version = PW_VERSION_REGISTRY_EVENTS;
      e.global = &onLiveGlobal;
      e.global_remove = &onLiveGlobalRemove;
      return e;
    }();
    pw_registry_add_listener(s.registry, &s.regListener, &regEvents, &s);
  }

  // Containment invariant: autoconnect OFF, no target.object, no stream.capture.sink.
  struct pw_properties* props = dl.pw_properties_new(
      PW_KEY_MEDIA_TYPE, "Audio",
      PW_KEY_MEDIA_CATEGORY, "Capture",
      PW_KEY_MEDIA_ROLE, "Communication",
      PW_KEY_NODE_NAME, "concord-audiocap",
      PW_KEY_NODE_AUTOCONNECT, "false",
      PW_KEY_NODE_ALWAYS_PROCESS, "false",
      nullptr);

  if (s.registry != nullptr && props != nullptr) {
    static const struct pw_stream_events streamEvents = []() noexcept {
      struct pw_stream_events e = {};
      e.version = PW_VERSION_STREAM_EVENTS;
      e.state_changed = &onLiveStreamStateChanged;
      e.process = &onLiveStreamProcess;
      return e;
    }();
    s.stream = dl.pw_stream_new_simple(dl.pw_thread_loop_get_loop(s.loop),
                                       "concord-audiocap", props,
                                       &streamEvents, &s);
  } else if (props != nullptr) {
    dl.pw_properties_free(props);
  }

  bool ok = false;
  if (s.stream != nullptr) {
    u8 podBuf[1024];
    struct spa_pod_builder b = SPA_POD_BUILDER_INIT(podBuf, sizeof(podBuf));
    struct spa_audio_info_raw info = {};
    info.format = SPA_AUDIO_FORMAT_F32;
    info.rate = kSampleRate;
    info.channels = kChannels;
    info.position[0] = SPA_AUDIO_CHANNEL_FL;
    info.position[1] = SPA_AUDIO_CHANNEL_FR;
    const struct spa_pod* params[1];
    params[0] = spa_format_audio_raw_build(&b, SPA_PARAM_EnumFormat, &info);

    const c_int connRes = dl.pw_stream_connect(
        s.stream,
        PW_DIRECTION_INPUT,
        PW_ID_ANY,
        static_cast<enum pw_stream_flags>(PW_STREAM_FLAG_MAP_BUFFERS |
                                          PW_STREAM_FLAG_RT_PROCESS),
        params,
        1u);
    if (connRes == 0) {
      if (!s.nodeIdReady) {
        dl.pw_thread_loop_timed_wait(s.loop, 2);
      }
      if (s.nodeIdReady && s.captureNodeId != 0u) {
        if (s.regCb.onCaptureNodeReady != nullptr) {
          s.regCb.onCaptureNodeReady(s.backendCtx, s.captureNodeId);
        }
        *outCaptureNodeId = s.captureNodeId;
        ok = true;
      }
    }
  }
  dl.pw_thread_loop_unlock(s.loop);

  if (!ok) {
    // Clean up failed session.
    dl.pw_thread_loop_lock(s.loop);
    if (s.stream != nullptr) { dl.pw_stream_destroy(s.stream); s.stream = nullptr; }
    if (s.registry != nullptr) {
      spa_hook_remove(&s.regListener);
      dl.pw_proxy_destroy(reinterpret_cast<struct pw_proxy*>(s.registry));
      s.registry = nullptr;
    }
    if (s.core != nullptr) {
      spa_hook_remove(&s.coreListener);
      dl.pw_core_disconnect(s.core);
      s.core = nullptr;
    }
    if (s.context != nullptr) { dl.pw_context_destroy(s.context); s.context = nullptr; }
    dl.pw_thread_loop_unlock(s.loop);
    dl.pw_thread_loop_stop(s.loop);
    dl.pw_thread_loop_destroy(s.loop);
    s.loop = nullptr;
  }
  return ok;
}

bool linuxCreateLink(void* /*ctx*/, u32 outNodeId, u32 outPortId,
                     u32 inNodeId, u32 inPortId, u64* outHandle) noexcept {
  if (outHandle == nullptr) { return false; }
  *outHandle = 0u;
  const PwDlTable& dl = pwDl();
  LiveSession& s = liveSession();
  if (!dl.ready || s.loop == nullptr || s.core == nullptr) { return false; }

  const bool needLock = !dl.pw_thread_loop_in_thread(s.loop);
  if (needLock) { dl.pw_thread_loop_lock(s.loop); }

  bool ok = false;
  if (s.proxyCount < kMaxActiveProxies) {
    char outNodeStr[16];
    char outPortStr[16];
    char inNodeStr[16];
    char inPortStr[16];
    formatU32(outNodeId, outNodeStr, sizeof(outNodeStr));
    formatU32(outPortId, outPortStr, sizeof(outPortStr));
    formatU32(inNodeId, inNodeStr, sizeof(inNodeStr));
    formatU32(inPortId, inPortStr, sizeof(inPortStr));

    struct pw_properties* props = dl.pw_properties_new(
        PW_KEY_LINK_OUTPUT_NODE, outNodeStr,
        PW_KEY_LINK_OUTPUT_PORT, outPortStr,
        PW_KEY_LINK_INPUT_NODE, inNodeStr,
        PW_KEY_LINK_INPUT_PORT, inPortStr,
        PW_KEY_OBJECT_LINGER, "false",
        nullptr);
    if (props != nullptr) {
      struct pw_proxy* proxy = static_cast<struct pw_proxy*>(
          pw_core_create_object(s.core, "link-factory", PW_TYPE_INTERFACE_Link,
                                PW_VERSION_LINK, &props->dict, 0u));
      dl.pw_properties_free(props);
      if (proxy != nullptr) {
        const u64 h = s.nextHandle++;
        s.proxies[s.proxyCount++] = {h, proxy};
        *outHandle = h;
        ok = true;
      }
    }
  }

  if (needLock) { dl.pw_thread_loop_unlock(s.loop); }
  return ok;
}

void linuxDestroyLink(void* /*ctx*/, u64 handle) noexcept {
  const PwDlTable& dl = pwDl();
  LiveSession& s = liveSession();
  if (!dl.ready || s.loop == nullptr || handle == 0u) { return; }

  const bool needLock = !dl.pw_thread_loop_in_thread(s.loop);
  if (needLock) { dl.pw_thread_loop_lock(s.loop); }

  u32 dst = 0u;
  for (u32 i = 0u; i < s.proxyCount; ++i) {
    if (s.proxies[i].handle == handle) {
      if (s.proxies[i].proxy != nullptr) {
        dl.pw_proxy_destroy(s.proxies[i].proxy);
      }
    } else {
      s.proxies[dst++] = s.proxies[i];
    }
  }
  s.proxyCount = dst;

  if (needLock) { dl.pw_thread_loop_unlock(s.loop); }
}

void linuxStopSession(void* /*ctx*/) noexcept {
  const PwDlTable& dl = pwDl();
  LiveSession& s = liveSession();
  if (!dl.ready || s.loop == nullptr) { return; }

  dl.pw_thread_loop_lock(s.loop);
  for (u32 i = 0u; i < s.proxyCount; ++i) {
    if (s.proxies[i].proxy != nullptr) {
      dl.pw_proxy_destroy(s.proxies[i].proxy);
    }
  }
  s.proxyCount = 0u;
  if (s.stream != nullptr) { dl.pw_stream_destroy(s.stream); s.stream = nullptr; }
  if (s.registry != nullptr) {
    spa_hook_remove(&s.regListener);
    dl.pw_proxy_destroy(reinterpret_cast<struct pw_proxy*>(s.registry));
    s.registry = nullptr;
  }
  if (s.core != nullptr) {
    spa_hook_remove(&s.coreListener);
    dl.pw_core_disconnect(s.core);
    s.core = nullptr;
  }
  if (s.context != nullptr) { dl.pw_context_destroy(s.context); s.context = nullptr; }
  dl.pw_thread_loop_unlock(s.loop);

  dl.pw_thread_loop_stop(s.loop);
  dl.pw_thread_loop_destroy(s.loop);
  s.loop = nullptr;
}

const PwApi& realPwApi() noexcept {
  static const PwApi api = {
      nullptr,
      &linuxIsAvailable,
      &linuxProbeDaemonVersion,
      &linuxSelfPid,
      &linuxHostRootPid,
      &linuxParentPid,
      &linuxStartSession,
      &linuxCreateLink,
      &linuxDestroyLink,
      &linuxStopSession,
      &linuxEnumerateSnapshot,
  };
  return api;
}

}  // namespace

bool probeLinuxCapability(char* outVersion, u32 outCap,
                          bool* outLibraryLoaded,
                          bool* outDaemonReachable) noexcept {
  if (outVersion != nullptr && outCap > 0u) { outVersion[0] = '\0'; }
  if (outLibraryLoaded != nullptr) { *outLibraryLoaded = false; }
  if (outDaemonReachable != nullptr) { *outDaemonReachable = false; }

  if (!linuxIsAvailable(nullptr)) { return false; }
  if (outLibraryLoaded != nullptr) { *outLibraryLoaded = true; }

  char ver[kMaxVersionBytes];
  ver[0] = '\0';
  if (!linuxProbeDaemonVersion(nullptr, ver, kMaxVersionBytes)) { return false; }
  if (outDaemonReachable != nullptr) { *outDaemonReachable = true; }
  copyCString(ver, outVersion, outCap);
  return meetsPipeWireFloor(ver);
}

bool enumerateLinuxTargets(EnumResult* out) noexcept {
  static PipeWireBackend enumerator(realPwApi());
  return enumerator.enumerateTargets(out);
}

}  // namespace linux_pw

CaptureBackend* platformBackend() noexcept {
  char ver[linux_pw::kMaxVersionBytes];
  bool libLoaded = false;
  bool daemonOk = false;
  if (!linux_pw::probeLinuxCapability(ver, linux_pw::kMaxVersionBytes,
                                      &libLoaded, &daemonOk)) {
    return nullptr;
  }
  static linux_pw::PipeWireBackend backend(linux_pw::realPwApi());
  return &backend;
}

}  // namespace rt
}  // namespace audiocap
}  // namespace concord

#endif  // defined(__linux__)
