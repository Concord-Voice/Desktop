# Media Frame Crypto v6 in `concord-media` (PR 2 of 2 — Wave 2 WASM Worker Binding)

**Issue:** `Concord-Voice/Desktop#149` (Parent Epic: `#148` under `#141`)
**Date:** 2026-12-29
**Status:** Approved (Phase 2 Design — GO WITH CHANGES applied)
**Delivery Slice:** PR 2 of 2 (Wave 2 — WASM worker binding, benchmark, custody trade-off doc). Wave 1 (`concord-media` + frozen C ABI `concord_media_v6.h`) shipped in `#599`. Wave 3 (`HEVC = 6` implementation + vectors) ships after `#77` merges its spec.

---

## 1. Goal

Bind the pure-Rust Media E2EE **v6** core (`native/concord-media`, `#![forbid(unsafe_code)]`) into Electron's `RTCRtpScriptTransform` Web Worker (`desktop/src/renderer/workers/e2eeWorker.ts`) via a **zero-dependency** `wasm32-unknown-unknown` `cdylib` (`native/concord-media-wasm`), keeping `e2eeProtocol.ts` **100% unchanged**.

---

## 2. Architecture Decisions

1. **Zero-dependency pure `wasm32-unknown-unknown` `cdylib` (`native/concord-media-wasm`)**
   - No `wasm-bindgen`, no `js-sys`, no `web-sys`, zero new external Cargo crates, zero `NOTICE.md` changes.
   - `native/concord-media/Cargo.toml` gates `getrandom` / `OsNonceSource` behind default feature `os-rng = ["dep:getrandom"]`.
   - `concord-media-wasm` depends only on `concord-media = { path = "../concord-media", default-features = false }` and `zeroize.workspace = true`.
   - Host CSPRNG import (`#[cfg(target_arch = "wasm32")]`): `env.cm_random_bytes(ptr, len) -> i32` backed by `crypto.getRandomValues` in TS; fails closed on any non-zero return. Non-`wasm32` targets use a deterministic test nonce source so `cargo clippy --workspace --all-targets` and `cargo test --workspace` run cleanly on host.
   - `MediaSession::install_encrypt_key(key_version, key_id, frame_key, now_ms)` added to `concord-media/src/session.rs` (rejects `key_version == 0` and version downgrades, retires older decrypt versions after 10 s, sets `current_key_id = key_id`, zeroizes stack copy).
   - Pure `i32`/`u32`/`f64` WASM ABI (no `i64`/`BigInt`), reusable scratch `in_buf`/`out_buf` (16 MiB cap, zero per-frame alloc/free in steady state), dedicated 32-byte `key_buf` zeroized by Rust before every key-install call returns, UTF-8 `sender_id` bytes (256 B cap), `cm_wasm_last_miss_key_version`/`cm_wasm_last_miss_key_id` for `CM_KEY_MISS`, and `cm_wasm_ctx_zeroize` tombstone wiping all buffers.
   - Do **not** set `panic = "abort"` at workspace `[profile.release]` (preserves `concord-media-ffi`'s `catch_unwind`).

2. **Build-from-source (zero compiled `.wasm` committed to Git)**
   - `native/rust-toolchain.toml` adds `targets = ["wasm32-unknown-unknown"]` so `rustup` provisions the target on every CI runner and developer workstation without touching `build-desktop.yml`/`release.yml`/`pilot-release.yml`.
   - `desktop/scripts/build-native.mjs` (already allowlisted by `.semgrep/concord-injection.yml`) handles `--wasm` at the top before `--arch`/`node-gyp`, invoking `cargo build --manifest-path native/Cargo.toml -p concord-media-wasm --target wasm32-unknown-unknown --release --locked` with `shell: false`.
   - Output stays in gitignored `native/target/wasm32-unknown-unknown/release/concord_media_wasm.wasm` (outside `desktop/{public,src,web}` so `web-build-info.ts` and `verify:web` stay clean).
   - `desktop/package.json` adds `"build:wasm"` and prepends `npm run build:wasm &&` inline to `build:renderer`, `build:web`, `test`, `test:coverage`, and `test:unit` (works with `ignore-scripts=true` and preserves `-- --shard=1/4` forwarding even in pinned `required-pr-build.yml`).
   - `desktop/scripts/vite-shared.ts` exports `concordMediaWasmPlugin()` serving `virtual:concord-media-wasm` (base64 `.wasm` loaded only inside the worker — **0 bytes** added to `index.html` initial gzipped budget). Wired into BOTH `sharedPlugins()` AND `worker: { plugins: () => [concordMediaWasmPlugin()] }` in `vite.config.ts` and `vite.web.config.ts`.

3. **Worker cutover & custody fences (`e2eeWorker.ts`)**
   - `desktop/src/renderer/services/e2ee/concordMediaWasm.ts`: typed low-level WASM loader/wrapper; never caches `Uint8Array(memory.buffer)` across WASM calls; validates bounds in `cm_random_bytes`; zero `any` / zero `!`.
   - `desktop/src/renderer/services/e2ee/wasmMediaEncryption.ts`: async-safe `WasmMediaEncryption` adapter with atomic `initFromKey(encryptKey, currentKeyId, keyVersion)`, FIFO `opQueue`, synchronous `destroyed` and `peerRevocationGen` fences across `await crypto.subtle.exportKey('raw', key)` with `rawKey.fill(0)` in `finally`, monotonic `Date.now()` clock wrapper, `CM_KEY_MISS` → `FrameKeyMissError(senderUserId, missKeyVersion, missKeyId, ...)`, and `CM_DROP_AUTH_FAILED` → `DOMException(..., 'OperationError')`.
   - `mediaEncryption.ts` remains intact for legacy `createEncodedStreams` (`voiceE2eeTransforms.ts`) and reciprocal TS ↔ WASM golden-vector tests.

4. **Benchmark, CI, and Documentation**
   - Benchmark at `desktop/tests/benchmarks/concord-media-wasm.bench.mjs` (outside `desktop/scripts/` to avoid Istanbul shebang/coverage issues) measuring Opus, 1080p60, and 4K frames across schemes `1..5` (WASM vs TS WebCrypto).
   - Custody & performance trade-off document at `docs/design/concord-media-wasm-tradeoffs.md`.
   - CI updates in `native-media.yml` (WASM clippy, `--no-default-features` test, release `.wasm` build, `wasm-parity` Vitest job), `voice-runtime-probes.yml` (`build:wasm` + `native/` paths), `pr-ci.yml` (`native-media-filter`), `build.yml` + `.github/ci/scan-relevance.yml` (`native/**` under `desktop:`).
   - Docs updates: `.claude/rules/domains/e2ee.md` (`paths:` + Wave 2 section), `mediaEncryption.ts` header comment, `native/README.md`, `CHANGELOG.md` (`## [Prerelease]`).

---

## 3. Acceptance Criteria

- [ ] 0 new external crates in `native/Cargo.lock`; `cargo fmt --check`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo clippy -p concord-media-wasm --target wasm32-unknown-unknown -- -D warnings`, `cargo test --workspace`, `cargo test -p concord-media --no-default-features`, and `cargo build -p concord-media-wasm --target wasm32-unknown-unknown --release --locked` all pass.
- [ ] Reciprocal TS ↔ WASM golden vectors (3 KDF, 18 positive, 37 negative) pass against the real compiled `.wasm` binary.
- [ ] `concordMediaWasm.ts` and `wasmMediaEncryption.ts` achieve ≥90% unit-test coverage with zero `any` / zero `!`.
- [ ] `e2eeProtocol.ts` is unchanged; `e2eeWorker.ts` runs `WasmMediaEncryption` and fails closed on init failure, destroyed context, or unsupported codec.
- [ ] `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm run build`, `npm run build:web`, and `npm run verify:web` pass (0 bytes added to `index.html` initial gzipped budget).
- [ ] Benchmark executed locally and real p50/p95/p99 numbers recorded in `docs/design/concord-media-wasm-tradeoffs.md`.
- [ ] `check-native-ioc-gate.sh`, `test-check-native-ioc-gate.sh`, `ci-scan-relevance.test.sh`, workflow lints, and `verify-changelog.sh` pass.
