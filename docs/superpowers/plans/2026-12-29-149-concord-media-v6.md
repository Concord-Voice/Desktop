# Media Frame Crypto v6 in concord-media — Implementation Plan (PR 1 of 2)

**Issue:** `Concord-Voice/Desktop#149`
**Spec:** [`docs/superpowers/specs/2026-12-29-149-concord-media-v6-design.md`](../specs/2026-12-29-149-concord-media-v6-design.md)
**Branch:** `feature/149-concord-media-v6`
**Mode:** `On-the-Loop` / `Dynamic` (PR 1 of 2 — Wave 1 C ABI first; Wave 2 WASM in PR 2; Wave 3 HEVC=6 post-`#77`).

## Tasks

1. **Workspace & `concord-media` Pure-Rust Core** (inline)
   - Create `native/Cargo.toml` (`edition = "2024"`, `rust-version = "1.88"`, `license = "LicenseRef-CVSL-1.1"`), `native/rust-toolchain.toml`, `native/deny.toml`.
   - Create `native/concord-media/` (`#![forbid(unsafe_code)]`, pure-Rust RustCrypto `aes-gcm 0.11.1`, `hkdf 0.13.0`, `sha2 0.11.3`, `zeroize 1.9.2`, `getrandom 0.4.4`).
   - Implement modules: `error`, `scheme`, `uuid`, `kdf`, `nonce`, `mini_header`, `whole_frame`, `av1`, `h264`, `fifo_map`, `session`, `fuzz_entry`.
   - Verify `cargo check --workspace` (resolving exact `Cargo.lock` once, then `--locked`).

2. **`concord-media-ffi` & Frozen `concord_media_v6.h`** (inline)
   - Create `native/concord-media-ffi/Cargo.toml` (`staticlib` + `rlib`, NO `test-utils`), `include/concord_media_v6.h` (fixed-width `CmScheme`/`CmStatus`, 24-byte `CmKeyMiss`, 16 symbols, `cm_ctx_zeroize` tombstone semantics).
   - Implement `native/concord-media-ffi/src/lib.rs` (`catch_unwind` firewall, `RwLock<MediaSession>`, monotonic `Instant`, overlap & `(NULL, 0)` guards, `key_version == 0` rejection, `opt_session_salt` rejection).

3. **Shared Golden Vectors, Tests & Fuzz Targets** (`test-writer` subagent — D3 isolation)
   - `desktop/tests/fixtures/concord-media-v6-vectors.json`
   - `desktop/tests/unit/services/e2ee/mediaEncryptionVectors.test.ts`
   - `native/concord-media/tests/golden_vectors.rs`
   - `native/concord-media/tests/session_lifecycle.rs`
   - `native/concord-media/tests/fuzz_smoke.rs`
   - `native/concord-media-ffi/tests/ffi_integration.rs`
   - `native/concord-media-ffi/tests/c_abi_test.c`
   - `native/concord-media/fuzz/` (4 `libfuzzer-sys` targets).

4. **5-OS CI Workflow, IOC Gate & Docs** (inline / `docs-writer`)
   - `.github/workflows/native-media.yml` (`on: workflow_call:` only, 9 targets across 5 OSes, Android API 26, SHA-pinned actions, `cargo audit`, `cargo deny`, `fuzz-smoke`, C11 ASAN+UBSAN, C++20 header check).
   - Wire into `.github/workflows/pr-ci.yml` with separate `dorny/paths-filter` (do NOT touch `.github/ci/scan-relevance.yml`).
   - Extend `scripts/check-native-ioc-gate.sh` and `scripts/test-check-native-ioc-gate.sh`.
   - Update `.claude/rules/domains/e2ee.md`, `desktop/src/renderer/services/e2ee/mediaEncryption.ts` header comment, `native/README.md`, and `NOTICE.md` (dedicated section outside the 281-package npm tables).

5. **Phase 4 Validate & Security Review**
   - Run `cargo fmt --check`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo test --workspace`, `fuzz_smoke`, release staticlib build, C11 ASAN+UBSAN `c_abi_test`, C++20 header syntax check.
   - Run Desktop `npm run typecheck`, `npm run lint`, and Vitest media encryption suites.
   - Run workflow lints, `check-native-ioc-gate.sh`, `test-check-native-ioc-gate.sh`, and `update-notice-md.py --desktop-only --check`.
   - Dispatch `security-reviewer` natively on bounded `git diff main..HEAD`.

6. **Phases 5–7.5 (Auto in `On-the-Loop`) → Hand Back at Phase 8**
   - Push `feature/149-concord-media-v6`, open draft PR (`Refs #149`), run `pr-creation` metadata sync, monitor CI to green, flip ready, wait for Phase 7.5 bot reviews, and stop at Phase 8.
