# `concord-media-wasm` — Performance & Key-Custody Trade-Offs

**Issue:** `Concord-Voice/Desktop#149` (Wave 2 — PR 2 of 2)  
**Artifact:** `native/concord-media-wasm` (`wasm32-unknown-unknown`, `cdylib`, **163 KB** release binary, zero external Cargo crates beyond `concord-media` + `zeroize`)  
**Benchmark Script:** [`desktop/tests/benchmarks/concord-media-wasm.bench.mjs`](../../desktop/tests/benchmarks/concord-media-wasm.bench.mjs)

---

## 1. Per-Frame Latency Benchmark (WASM vs TS WebCrypto)

Measured locally on **Apple Silicon (arm64, macOS, Node 24, `BENCH_ITERATIONS=200`)**, timing combined **encrypt + decrypt** per frame against the 60 fps frame budget (`16.67 ms`):

| Scenario | Size (B) | WASM p50 (ms) | WASM p95 (ms) | WASM p99 (ms) | % of 16.67 ms (p95) | TS WebCrypto p95 (ms) |
|---|---:|---:|---:|---:|---:|---:|
| Opus 80B | 80 | 0.007 | 0.019 | 0.055 | **0.11%** | 0.042 |
| VP8 1080p60 delta 15KB | 15,360 | 0.176 | 0.246 | 0.303 | **1.48%** | 0.054 |
| VP9 1080p60 key 65KB | 66,560 | 0.742 | 0.804 | 0.845 | **4.83%** | 0.067 |
| AV1 1080p60 delta 15KB | 15,363 | 0.171 | 0.196 | 0.214 | **1.18%** | 0.037 |
| H.264 1080p60 key 65KB | 66,584 | 0.964 | 1.132 | 1.192 | **6.79%** | 0.065 |
| VP9 4K delta 45KB | 46,080 | 0.506 | 0.556 | 0.607 | **3.33%** | 0.057 |
| AV1 4K key 250KB | 256,004 | 2.823 | 2.939 | 3.054 | **17.63%** | 0.148 |
| H.264 4K key 250KB | 256,024 | 3.645 | 3.779 | 3.946 | **22.67%** | 0.144 |

### Key Takeaways
- **All scenarios fit inside the 16.67 ms 60 fps budget** for combined encrypt+decrypt (1.18%–6.79% for 1080p60; 3.33%–22.67% for 4K keyframes, and 4K screen share typically encodes keyframes every 1–2 seconds rather than every frame).
- **Opus audio is ~2.2× faster in WASM (p95 0.019 ms vs 0.042 ms)** because synchronous linear-memory execution avoids WebCrypto's async microtask/IPC boundary.
- **Large video frames are faster in WebCrypto** because `wasm32-unknown-unknown` runs pure software AES/GHASH without AES-NI or ARMv8-CE hardware instructions (whereas BoringSSL inside Chromium WebCrypto and native `concord-media-ffi` use hardware acceleration).
- If future 4K60 multi-stream screen-share telemetry shows CPU saturation in Electron's worker, Desktop migrates media frame crypto to the native C ABI (`concord-media-ffi`, `#56` / `#57`), which runs hardware-accelerated AES-NI / ARMv8-CE completely outside JS.

---

## 2. Key-Custody Trade-Offs: WASM Linear Memory vs Non-Extractable `CryptoKey`s

| Dimension | Legacy TS WebCrypto (`mediaEncryption.ts`) | Worker WASM (`concord-media-wasm`) | Native C ABI (`concord-media-ffi`, `#56`/`#57`/`Mobile#200`) |
|---|---|---|---|
| **Key extractability** | **Already `extractable: true`** (required so `ratchetKey()` can call `crypto.subtle.exportKey('raw', key)` for HKDF epoch rotation) | Same `e2eeProtocol.ts` message contract; `exportKey('raw')` runs once per key install inside the Worker, staging `Uint8Array` is zeroized in `finally`, and Rust zeroizes `key_buf` before returning | **No keys in JS** — native engine owns CSK, HKDF, ratcheting, and frame keys |
| **Memory visibility to JS** | Compromised same-origin script inside the Worker can already call `exportKey('raw')` on the `CryptoKey` | Compromised same-origin script inside the Worker can read `wasm.exports.memory.buffer` (same trust boundary as `extractable: true` `CryptoKey`s) | Isolated in native process memory; JS never sees key bytes |
| **Zeroization guarantees** | Best-effort GC of exported `ArrayBuffer`s | Explicit `ZeroizeOnDrop` on keys, immediate `key_buf.zeroize()`, and `cm_wasm_ctx_zeroize` wiping `in_buf`/`out_buf`/session + tombstoning handle | Explicit `ZeroizeOnDrop` + `cm_ctx_zeroize` tombstone |
| **Wire-format single source of truth** | Duplicated TS parser/framing logic | **Single pure-Rust `concord-media` core** shared across Electron, Desktop native, iOS, and Android | **Single pure-Rust `concord-media` core** |
| **Randomness source** | `crypto.getRandomValues` | Host import `env.cm_random_bytes` -> `crypto.getRandomValues` (fail-closed on error) | OS CSPRNG (`getrandom`) |
| **CSP / packaging impact** | Requires `'wasm-unsafe-eval'` (already present for `hash-wasm`) | **0 new bytes** in `index.html` initial gzipped budget (inlined in worker chunk via `virtual:concord-media-wasm`); 0 compiled `.wasm` files committed to Git | Platform staticlib |

### Why WASM Is Net-Positive Over Keeping Duplicate TS Framing
1. **No regression in JS key custody:** `mediaEncryption.ts` already marks frame `CryptoKey`s `extractable: true` for HKDF ratcheting, so moving frame crypto into `concord-media-wasm` does **not** weaken the existing Worker trust boundary — same-origin code inside the Worker is already out-of-model per `.claude/rules/domains/e2ee.md`.
2. **Eliminates framing drift across 3 languages:** One audited `#![forbid(unsafe_code)]` Rust implementation now powers both Electron's `RTCRtpScriptTransform` Worker and the native C ABI (`concord_media_v6.h`).
3. **Stronger lifecycle hygiene:** `WasmMediaEncryption` enforces atomic `initFromKey(key, keyId, keyVersion)`, synchronous `destroyed` and `peerRevocationGen` fences across async `exportKey`, explicit zeroization of every staging buffer, and fail-closed rejection on unknown codecs or `HEVC = 6` until `#77` lands.
