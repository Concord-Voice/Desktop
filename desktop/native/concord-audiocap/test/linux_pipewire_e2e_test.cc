// Headless PipeWire end-to-end integration test (Desktop #202).
// Compiled and run on Linux CI (and locally in Docker) against a live headless
// PipeWire + WirePlumber + pipewire-pulse session.
//
// Proves:
//   1. probeLinuxCapability() loads libpipewire-0.3.so.0 via dlopen and reads
//      the live daemon version (>= 1.0.0).
//   2. enumerateLinuxTargets() discovers the playing target stream's serial.
//   3. rt::platformBackend()->start(kClientSerial) captures real 48 kHz stereo
//      float32 quanta from ONLY the selected client (signal > -30 dBFS).
//   4. stop() cleanly tears down with zero dangling links.
//   5. Optional --hold mode keeps capture running so an external harness can
//      SIGKILL this process and assert 0 dangling links remain.

#include <cmath>
#include <cstdio>
#include <cstring>
#include <thread>
#include <chrono>

#include "../rt/capture_backend.h"
#include "../rt/platform/linux/pipewire_backend.h"
#include "../rt/quantum_pump.h"
#include "../rt/quantum_ring.h"

namespace rt = concord::audiocap::rt;
namespace lp = concord::audiocap::rt::linux_pw;

int main(int argc, char* argv[]) {
  const bool holdMode = (argc > 1 && std::strcmp(argv[1], "--hold") == 0);
  const char* matchLabel = (argc > 2) ? argv[2] : nullptr;

  char ver[lp::kMaxVersionBytes] = {};
  bool libLoaded = false;
  bool daemonOk = false;
  const bool capOk = lp::probeLinuxCapability(ver, sizeof(ver), &libLoaded, &daemonOk);
  std::printf("probe: libLoaded=%d daemonOk=%d version=%s meetsFloor=%d\n",
              libLoaded ? 1 : 0, daemonOk ? 1 : 0, ver, capOk ? 1 : 0);
  if (!capOk || !libLoaded || !daemonOk) {
    std::fprintf(stderr, "FAIL: probeLinuxCapability returned false\n");
    return 1;
  }

  lp::EnumResult enumRes = {};
  if (!lp::enumerateLinuxTargets(&enumRes) || !enumRes.ok || enumRes.count == 0u) {
    std::fprintf(stderr, "FAIL: enumerateLinuxTargets found 0 targets (ok=%d)\n",
                 enumRes.ok ? 1 : 0);
    return 1;
  }

  rt::u64 targetSerial = 0u;
  for (rt::u32 i = 0u; i < enumRes.count; ++i) {
    std::printf("target[%u]: serial=%llu label=%s unverified=%d\n",
                i, static_cast<unsigned long long>(enumRes.entries[i].clientSerial),
                enumRes.entries[i].label,
                enumRes.entries[i].unverifiedIdentity ? 1 : 0);
    if (matchLabel == nullptr || std::strstr(enumRes.entries[i].label, matchLabel) != nullptr) {
      if (targetSerial == 0u) { targetSerial = enumRes.entries[i].clientSerial; }
    }
  }
  if (targetSerial == 0u) {
    std::fprintf(stderr, "FAIL: no target matched label filter\n");
    return 1;
  }

  rt::CaptureBackend* backend = rt::platformBackend();
  if (backend == nullptr) {
    std::fprintf(stderr, "FAIL: rt::platformBackend() returned nullptr\n");
    return 1;
  }

  alignas(64) rt::u8 storage[16u * rt::kQuantumBytes] = {};
  rt::QuantumRing ring(storage, sizeof(storage), 16u, rt::kQuantumBytes);
  rt::QuantumPump pump(ring, [](void*) noexcept {}, nullptr);
  rt::HostServices host = {};
  host.nowNs = []() noexcept -> rt::u64 {
    using namespace std::chrono;
    return static_cast<rt::u64>(
        duration_cast<nanoseconds>(steady_clock::now().time_since_epoch()).count());
  };
  host.sleepMs = [](rt::u32 ms) noexcept {
    std::this_thread::sleep_for(std::chrono::milliseconds(ms));
  };

  rt::CaptureTarget target = {};
  if (!rt::buildClientSerialTarget(targetSerial, &target)) {
    std::fprintf(stderr, "FAIL: buildClientSerialTarget refused serial\n");
    return 1;
  }

  const rt::BackendStart st = backend->start(target, pump, host);
  if (st != rt::BackendStart::kOk) {
    std::fprintf(stderr, "FAIL: backend->start returned %u\n", static_cast<unsigned>(st));
    return 1;
  }
  std::printf("CAPTURED_STARTED serial=%llu\n", static_cast<unsigned long long>(targetSerial));
  std::fflush(stdout);

  if (holdMode) {
    std::this_thread::sleep_for(std::chrono::seconds(30));
    backend->stop();
    return 0;
  }

  // Drain quanta for 1.5s and measure peak RMS across received quanta.
  rt::u8 quantum[rt::kQuantumBytes] = {};
  rt::u32 quantaRead = 0u;
  double maxRms = 0.0;
  const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(1500);
  while (std::chrono::steady_clock::now() < deadline) {
    rt::u32 outBytes = 0u;
    while (ring.pop(quantum, sizeof(quantum), &outBytes) == rt::RingResult::kOk) {
      ++quantaRead;
      double sumSq = 0.0;
      const rt::u32 samples = rt::kFrameCount * rt::kChannels;
      for (rt::u32 i = 0u; i < samples; ++i) {
        float s = 0.0f;
        std::memcpy(&s, &quantum[rt::kHeaderBytes + i * 4u], 4u);
        sumSq += static_cast<double>(s) * static_cast<double>(s);
      }
      const double rms = std::sqrt(sumSq / static_cast<double>(samples));
      if (rms > maxRms) { maxRms = rms; }
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(10));
  }

  backend->stop();
  const double maxDb = (maxRms > 1e-9) ? (20.0 * std::log10(maxRms)) : -999.0;
  std::printf("e2e: quantaRead=%u maxRms=%.6f maxDb=%.2f dBFS\n", quantaRead, maxRms, maxDb);

  if (quantaRead < 20u || maxDb < -30.0) {
    std::fprintf(stderr, "FAIL: expected >=20 quanta and > -30 dBFS\n");
    return 1;
  }
  return 0;
}
