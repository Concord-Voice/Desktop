# Media Frame Crypto v6 Wave 2 — Implementation Plan (`PR 2 of 2`)

**Issue:** `Concord-Voice/Desktop#149` (`Closes #149`)
**Spec:** [`2026-12-29-149-concord-media-wasm-design.md`](../specs/2026-12-29-149-concord-media-wasm-design.md)
**Branch:** `feature/149-concord-media-wasm`

## Tasks

1. **Workspace & `concord-media` core prep**
   - Add `targets = ["wasm32-unknown-unknown"]` to `native/rust-toolchain.toml`.
   - Add `"concord-media-wasm"` to `native/Cargo.toml` workspace members.
   - Gate `getrandom` / `OsNonceSource` behind default feature `os-rng = ["dep:getrandom"]` in `native/concord-media/`.
   - Add `MediaSession::install_encrypt_key` + unit tests in `session.rs` / `tests/session_lifecycle.rs`.

2. **Zero-dependency `native/concord-media-wasm` crate**
   - `Cargo.toml` (`crate-type = ["cdylib", "rlib"]`, `default-features = false` on `concord-media`, `zeroize.workspace = true`).
   - `src/lib.rs` with `#[cfg(target_arch = "wasm32")]` `env.cm_random_bytes`, host test nonce fallback, dedicated zeroized `key_buf`, reusable `sender_buf`/`in_buf`/`out_buf`, miss metadata getters, pure `i32`/`u32`/`f64` ABI exports.
   - Host unit tests in `tests/wasm_abi.rs`.

3. **Build-from-source & Vite worker bundling**
   - Add `--wasm` mode to `desktop/scripts/build-native.mjs` (`shell: false`, `--locked`).
   - Add `build:wasm` and inline `npm run build:wasm &&` in `desktop/package.json` (`build:renderer`, `build:web`, `test`, `test:coverage`, `test:unit`).
   - Export `concordMediaWasmPlugin()` in `desktop/scripts/vite-shared.ts`; register in both `sharedPlugins()` and `worker.plugins` in `vite.config.ts` and `vite.web.config.ts`.
   - Declare `virtual:concord-media-wasm` in `desktop/src/renderer/vite-env.d.ts`.

4. **TypeScript WASM loader, adapter & `e2eeWorker.ts` cutover**
   - `desktop/src/renderer/services/e2ee/concordMediaWasm.ts`.
   - `desktop/src/renderer/services/e2ee/wasmMediaEncryption.ts`.
   - Cut over `desktop/src/renderer/workers/e2eeWorker.ts` (keep `e2eeProtocol.ts` unchanged).

5. **Tests & benchmark**
   - `desktop/tests/unit/services/e2ee/concordMediaWasm.test.ts` (reciprocal TS ↔ WASM golden vectors + custody/race/error-path tests, ≥90% coverage).
   - Update `desktop/tests/unit/workers/e2eeWorker.test.ts`.
   - `desktop/tests/benchmarks/concord-media-wasm.bench.mjs` (Opus, 1080p60, 4K frames vs TS WebCrypto).

6. **CI workflows & documentation**
   - Update `native-media.yml`, `voice-runtime-probes.yml`, `pr-ci.yml`, `build.yml`, `.github/ci/scan-relevance.yml`.
   - Write `docs/design/concord-media-wasm-tradeoffs.md` with real measured benchmark numbers.
   - Update `.claude/rules/domains/e2ee.md`, `mediaEncryption.ts` header comment, `native/README.md`, `CHANGELOG.md`.

7. **Verification & handoff**
   - Full Rust/WASM, Desktop build/web/typecheck/lint/format/Vitest/coverage, benchmark, IOC-gate, scan-relevance, workflow-lint, and changelog verification.
   - Commit cleanly and hand back for Phase 4 native `security-reviewer` prior to PR creation.
