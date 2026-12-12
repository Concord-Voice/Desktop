#ifndef CONCORD_AUDIOCAP_RT_PLATFORM_LINUX_PW_FLOOR_H_
#define CONCORD_AUDIOCAP_RT_PLATFORM_LINUX_PW_FLOOR_H_

// THE ONE PLACE THE LINUX PIPEWIRE FLOOR IS WRITTEN DOWN.
//
// A PURE PREDICATE OVER A VERSION STRING that makes no OS or library call,
// mirroring rt/platform/macos/tap_floor.h and rt/platform/windows/loopback_floor.h.
// Both napi/addon.cc::probeCapability() and rt::platformBackend() consult this
// single predicate so probe and enforcement cannot drift.
//
// Enforced floor per ADR-0043 Linux amendment (Desktop #202, 2026-12-12):
// PipeWire >= 1.0.0. Directly measured on ubuntu:24.04 (1.0.5) and debian:sid
// (1.6.12); Ubuntu 22.04 (0.3.48) and Debian 12 (0.3.65) fall to video-only.

#include "../../quantum_header.h"

namespace concord {
namespace audiocap {
namespace rt {
namespace linux_pw {

constexpr u32 kPipeWireFloorMajor = 1u;
constexpr u32 kPipeWireFloorMinor = 0u;
constexpr u32 kPipeWireFloorPatch = 0u;

namespace detail {

inline bool parseComponent(const char* str, u32* pos, u32* outVal) noexcept {
  if (str == nullptr || pos == nullptr || outVal == nullptr) { return false; }
  u32 idx = *pos;
  if (str[idx] < '0' || str[idx] > '9') { return false; }
  u32 val = 0u;
  u32 digits = 0u;
  while (str[idx] >= '0' && str[idx] <= '9') {
    if (digits >= 6u) { return false; }  // refuse absurdly long numeric runs
    const u32 d = static_cast<u32>(str[idx] - '0');
    val = (val * 10u) + d;
    ++idx;
    ++digits;
  }
  *pos = idx;
  *outVal = val;
  return true;
}

}  // namespace detail

/// Strictly parses "MAJOR.MINOR" or "MAJOR.MINOR.PATCH" (no whitespace, no
/// suffix, no leading garbage). Fails closed on nullptr, empty, or malformed.
inline bool parsePipeWireVersion(const char* version,
                                 u32* outMajor,
                                 u32* outMinor,
                                 u32* outPatch) noexcept {
  if (version == nullptr || outMajor == nullptr || outMinor == nullptr ||
      outPatch == nullptr) {
    return false;
  }
  *outMajor = 0u;
  *outMinor = 0u;
  *outPatch = 0u;

  u32 pos = 0u;
  u32 major = 0u;
  u32 minor = 0u;
  u32 patch = 0u;

  if (!detail::parseComponent(version, &pos, &major)) { return false; }
  if (version[pos] != '.') { return false; }
  ++pos;
  if (!detail::parseComponent(version, &pos, &minor)) { return false; }
  if (version[pos] == '.') {
    ++pos;
    if (!detail::parseComponent(version, &pos, &patch)) { return false; }
  }
  if (version[pos] != '\0') { return false; }

  *outMajor = major;
  *outMinor = minor;
  *outPatch = patch;
  return true;
}

/// True iff `version` strictly parses as a PipeWire version >= 1.0.0.
inline bool meetsPipeWireFloor(const char* version) noexcept {
  u32 major = 0u;
  u32 minor = 0u;
  u32 patch = 0u;
  if (!parsePipeWireVersion(version, &major, &minor, &patch)) { return false; }
  if (major != kPipeWireFloorMajor) { return major > kPipeWireFloorMajor; }
  if (minor != kPipeWireFloorMinor) { return minor > kPipeWireFloorMinor; }
  return patch >= kPipeWireFloorPatch;
}

}  // namespace linux_pw
}  // namespace rt
}  // namespace audiocap
}  // namespace concord

#endif  // CONCORD_AUDIOCAP_RT_PLATFORM_LINUX_PW_FLOOR_H_
