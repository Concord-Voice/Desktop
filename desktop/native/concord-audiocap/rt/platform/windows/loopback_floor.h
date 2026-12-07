#ifndef CONCORD_AUDIOCAP_RT_PLATFORM_WINDOWS_LOOPBACK_FLOOR_H_
#define CONCORD_AUDIOCAP_RT_PLATFORM_WINDOWS_LOOPBACK_FLOOR_H_

// THE ONE PLACE THE WINDOWS PROCESS-LOOPBACK FLOOR IS WRITTEN DOWN.
//
// A PURE PREDICATE OVER INJECTED INTEGERS that makes no OS call, mirroring
// rt/platform/macos/tap_floor.h: the below-floor branch is provable in Linux
// ASAN/UBSAN/TSAN unit tests without owning a Windows 10 machine, and both
// napi/addon.cc::probeCapability() and rt::platformBackend() consult this one
// predicate so probe and enforcement cannot drift.
//
// Settled conservatively at build 20348 by Spike S2 (ADR-0043 § D4 — RESULT of
// spike S2, 2026-12-07): 6/6 app-matrix isolation and 48 kHz stereo float32
// capture confirmed on Windows 11 (10.0.26300); consumer Windows 10 22H2
// (19045) was unmeasured, so per D6's fail-closed policy the floor stays at
// 20348. Do not lower this constant without a conclusive hardware capture
// below 20348.

#include "../../quantum_header.h"

namespace concord {
namespace audiocap {
namespace rt {
namespace windows {

constexpr u32 kLoopbackFloorMajor = 10u;
constexpr u32 kLoopbackFloorBuild = 20348u;

/// True iff (majorVersion, buildNumber) from RtlGetVersion meets or exceeds
/// Windows 10.0.20348 (Server 2022 / Windows 11 baseline).
///
/// Fails closed on majorVersion == 0, buildNumber == 0, or majorVersion < 10
/// even if a bogus build number were ever supplied, and admits future Windows
/// major versions (> 10) with a non-zero build number.
inline bool meetsLoopbackFloor(u32 majorVersion, u32 buildNumber) noexcept {
  if (majorVersion < kLoopbackFloorMajor || buildNumber == 0u) { return false; }
  if (majorVersion > kLoopbackFloorMajor) { return true; }
  return buildNumber >= kLoopbackFloorBuild;
}

}  // namespace windows
}  // namespace rt
}  // namespace audiocap
}  // namespace concord

#endif  // CONCORD_AUDIOCAP_RT_PLATFORM_WINDOWS_LOOPBACK_FLOOR_H_
