# Media Frame Crypto v6 in concord-media (PR 1 of 2 — Wave 1 C ABI)

**Issue:** `Concord-Voice/Desktop#149` (Parent Epic: `#148` under `#141`)
**Date:** 2026-12-29
**Status:** Approved (Phase 2 Design Panel — GO)
**Delivery Slice:** PR 1 of 2 (Wave 1 C ABI first). Wave 2 (`concord-media-wasm` + `e2eeWorker.ts` binding + 1080p60/4K benchmark + WASM custody trade-off doc) ships in PR 2 of 2. Wave 3 (`HEVC = 6` implementation + vectors) ships after `#77` merges its spec.

---

## 1. Problem & Goal

Media frame crypto **v6** currently exists only in TypeScript ([`mediaEncryption.ts`](../../../desktop/src/renderer/services/e2ee/mediaEncryption.ts)). The cross-platform C++20 Native Media Engine (`#56` / `#57` on Desktop and `Concord-Voice/Mobile#200` on iOS/Android) must emit and decrypt **v6** frames interoperably with Electron without duplicating framing logic in TS, Rust, and C++.

PR 1 ships the pure-Rust `concord-media` core crate (`#![forbid(unsafe_code)]`) and the thin, panic-safe C ABI staticlib (`concord-media-ffi`) with its frozen header (`concord_media_v6.h`) across 5 OSes (Linux, Windows, macOS, iOS, Android), verified against shared reciprocal TS↔Rust golden vectors.

---

## 2. Approved Cryptographic Backend & Tooling

Per `.claude/rules/domains/e2ee.md` § Prohibited, third-party crypto crates require explicit approval. This design uses the unified **Pure-Rust RustCrypto 2026 wave** (`edition = "2024"`, `rust-version = "1.88"`), approved for `native/concord-media`:

| Crate | Version | Features | Role |
|---|---|---|---|
| `aes-gcm` | `0.11.1` | `default-features = false, features = ["aes", "alloc", "zeroize"]` | AES-256-GCM AEAD (`cpufeatures` enables AES-NI / ARMv8-CE automatically); `getrandom` disabled in core to avoid dual-version conflicts on WASM later |
| `hkdf` | `0.13.0` | `default-features = false` | HKDF-SHA256 frame key derivation & ratcheting |
| `sha2` | `0.11.3` | `default-features = false, features = ["zeroize"]` | SHA-256 AV1 canonical manifest digest |
| `zeroize` | `1.9.2` | `features = ["derive"]` | `Zeroizing<[u8; 32]>`, `#[derive(Zeroize, ZeroizeOnDrop)]` |
| `getrandom` | `0.4.4` | `default-features = false` | OS CSPRNG (`getrandom::fill`) for 96-bit GCM IVs; `wasm_js` deferred to Wave 2 |

Context7 citations consulted during Phase 2: `/rustcrypto/aeads`, `/websites/rs_sha2_sha2`, `/rustcrypto/hashes`, `/websites/rs_zeroize_zeroize`, `/rust-random/getrandom`, `/embarkstudios/cargo-deny`. (`hkdf` is not indexed in Context7; version `0.13.0` was verified via live `cargo info hkdf`.)

---

## 3. Workspace Layout (Epic `#141`)

```text
native/
├── Cargo.toml                           # resolver = "2", members = ["concord-media", "concord-media-ffi"]
├── Cargo.lock                           # committed lockfile
├── rust-toolchain.toml                  # stable + rustfmt + clippy
├── deny.toml                            # cargo-deny v2 schema
├── README.md                            # build, cross-compile, fuzzing, ABI stability
├── scripts/
│   └── verify-windows-c-abi.cmd         # Windows MSVC C ABI verification script
├── concord-media/                       # #![forbid(unsafe_code)], zero binding types
│   ├── Cargo.toml                       # default = [], test-utils = []
│   ├── src/
│   │   ├── lib.rs
│   │   ├── error.rs
│   │   ├── scheme.rs
│   │   ├── uuid.rs
│   │   ├── kdf.rs
│   │   ├── nonce.rs
│   │   ├── mini_header.rs
│   │   ├── whole_frame.rs
│   │   ├── av1.rs
│   │   ├── h264.rs
│   │   ├── fifo_map.rs
│   │   ├── session.rs
│   │   └── fuzz_entry.rs
│   ├── tests/
│   │   ├── golden_vectors.rs
│   │   ├── session_lifecycle.rs
│   │   └── fuzz_smoke.rs
│   └── fuzz/                            # excluded from workspace members
│       ├── Cargo.toml
│       └── fuzz_targets/
│           ├── fuzz_av1_parser.rs
│           ├── fuzz_h264_parser.rs
│           ├── fuzz_whole_frame_decrypt.rs
│           └── fuzz_decrypt_dispatch.rs
└── concord-media-ffi/                   # staticlib + rlib, NO test-utils
    ├── Cargo.toml
    ├── include/
    │   └── concord_media_v6.h           # hand-written frozen C11 header
    ├── src/
    │   └── lib.rs
    └── tests/
        ├── c_abi_test.c
        └── ffi_integration.rs

desktop/tests/
├── fixtures/
│   └── concord-media-v6-vectors.json    # single shared TS <-> Rust golden vector fixture
└── unit/services/e2ee/
    └── mediaEncryptionVectors.test.ts   # Vitest reciprocal verifier

.github/workflows/
└── native-media.yml                     # reusable workflow_call-only CI
```

---

## 4. Frozen C ABI Contract (`concord_media_v6.h`)

### 4.1 ABI-Stable Types

No C `enum` types cross the ABI boundary (prevents `-fshort-enums` mismatch on `armv7-linux-androideabi`).

- `CONCORD_MEDIA_ABI_VERSION = 1u`
- `CONCORD_MEDIA_FRAME_VERSION = 6u`
- `CONCORD_MEDIA_CSK_LEN = 32u`
- `CONCORD_MEDIA_FRAME_KEY_LEN = 32u`
- `CONCORD_MEDIA_UUID_LEN = 16u`
- `typedef struct CmCtx CmCtx;`
- `typedef uint8_t CmScheme;` (`CM_SCHEME_OPUS=1`, `CM_SCHEME_VP8=2`, `CM_SCHEME_VP9=3`, `CM_SCHEME_AV1=4`, `CM_SCHEME_H264=5`, `CM_SCHEME_HEVC=6` reserved -> `CM_DROP_UNSUPPORTED`)
- `typedef int32_t CmStatus;`:
  - `CM_OK = 0`
  - Drop outcomes (1..5): `CM_KEY_MISS = 1`, `CM_DROP_AUTH_FAILED = 2`, `CM_DROP_MALFORMED = 3`, `CM_DROP_UNENCRYPTED = 4`, `CM_DROP_UNSUPPORTED = 5`
  - Lifecycle/API errors (10..18): `CM_ERR_INVALID_ARG = 10`, `CM_ERR_BUFFER_TOO_SMALL = 11`, `CM_ERR_NO_ENCRYPT_KEY = 12`, `CM_ERR_VERSION_DOWNGRADE = 13`, `CM_ERR_EPOCH_DOWNGRADE = 14`, `CM_ERR_EPOCH_GAP_TOO_LARGE = 15`, `CM_ERR_UNSUPPORTED = 16`, `CM_ERR_DESTROYED = 17`, `CM_ERR_INTERNAL = 18`
- `typedef struct CmKeyMiss { uint8_t sender_uuid16[16]; uint32_t key_version; uint16_t key_id; uint16_t reserved; } CmKeyMiss;` (24 bytes, zero implicit padding, asserted in both C and Rust).

### 4.2 Frozen Symbol Table (16 Functions)

- `uint32_t cm_abi_version(void);`
- `CmCtx *cm_ctx_new(void);`
- `void cm_ctx_zeroize(CmCtx *ctx);` — NULL-safe; wipes all key material and latches `destroyed = true` so subsequent calls fail closed with `CM_ERR_DESTROYED`.
- `void cm_ctx_destroy(CmCtx *ctx);` — NULL-safe; zeroizes on drop and frees. Caller must quiesce concurrent calls before calling.
- `CmStatus cm_install_csk(CmCtx *ctx, uint32_t key_version, const uint8_t csk32[32], const uint8_t local_uuid16[16], const uint8_t *opt_session_salt, size_t opt_session_salt_len);`
- `CmStatus cm_install_peer_csk(CmCtx *ctx, uint32_t key_version, uint16_t key_id, const uint8_t csk32[32], const uint8_t peer_uuid16[16], const uint8_t *opt_session_salt, size_t opt_session_salt_len);`
- `CmStatus cm_install_decrypt_key(CmCtx *ctx, uint32_t key_version, uint16_t key_id, const uint8_t frame_key32[32], const uint8_t peer_uuid16[16]);`
- `CmStatus cm_rotate_epoch(CmCtx *ctx, uint16_t *opt_new_key_id);`
- `CmStatus cm_catch_up_to_epoch(CmCtx *ctx, uint16_t target_key_id);`
- `CmStatus cm_set_min_key_version(CmCtx *ctx, uint32_t key_version);`
- `CmStatus cm_revoke_peer(CmCtx *ctx, const uint8_t peer_uuid16[16]);`
- `CmStatus cm_current_key_id(const CmCtx *ctx, uint16_t *out_key_id);`
- `CmStatus cm_current_key_version(const CmCtx *ctx, uint32_t *out_key_version);`
- `size_t cm_max_encrypted_len(CmScheme scheme, size_t in_len);`
- `CmStatus cm_encrypt_frame(CmCtx *ctx, CmScheme scheme, const uint8_t *in_buf, size_t in_len, uint8_t *out_buf, size_t out_cap, size_t *out_len);`
- `CmStatus cm_decrypt_frame(CmCtx *ctx, CmScheme scheme, const uint8_t sender_uuid16[16], const uint8_t *in_buf, size_t in_len, uint8_t *out_buf, size_t out_cap, size_t *out_len, CmKeyMiss *opt_miss);`

### 4.3 Boundary Rules

- `sender_uuid16[16]` is formatted internally as canonical 36-byte lowercase hyphenated RFC-4122 ASCII for HKDF `info`, matching `mediaEncryption.ts`'s `UTF-8(senderUserId)`.
- `opt_session_salt` is reserved for future versions: v6 requires `opt_session_salt == NULL && opt_session_salt_len == 0` (`CM_ERR_UNSUPPORTED` otherwise).
- `key_version == 0` is rejected with `CM_ERR_INVALID_ARG` across all C ABI key/version entrypoints.
- `cm_max_encrypted_len` returns `0` strictly for unsupported/reserved schemes (`HEVC = 6`, unknown) or `size_t` overflow:
  - Opus/VP8/VP9 (`1..3`): `in_len.checked_add(39)` (returns `39` for 0-byte DTX).
  - AV1 (`4`): `max_obus = (in_len / 2).clamp(1, 256); in_len.checked_add(max_obus * 39)`.
  - H.264 (`5`): `base = in_len.checked_add(38)?; base.checked_add(in_len.checked_add(39)? / 2)`.
- Input and output buffers MUST NOT overlap; `concord-media-ffi` checks pointer ranges and returns `CM_ERR_INVALID_ARG` before constructing slices.
- `(NULL, 0)` maps safely to `&[]` (supports 0-byte Opus DTX); `(NULL, len > 0)` returns `CM_ERR_INVALID_ARG`.
- `*opt_miss` (when non-null) is zeroed on entry to `cm_decrypt_frame`. `*out_len` is zeroed on error except `CM_ERR_BUFFER_TOO_SMALL`, where it receives the required size and `out_buf` is untouched.
- Every `extern "C"` entrypoint wraps its body in `std::panic::catch_unwind`; poisoned `RwLock` returns `CM_ERR_INTERNAL`.

---

## 5. Exact TypeScript v6 Wire Parity

- HKDF constants: `SALT = b"concord-voice-e2ee"`, `RATCHET_INFO = b"concord-e2ee-ratchet"`.
- AAD domain: `b"concord-voice/media-frame\0"` (26 bytes, NUL-terminated).
- Whole-frame v6 (`Opus=1`, `VP8=2`, `VP9=3`): 0-byte DTX pass-through; 1-byte clamping on VP8/VP9; 23-byte trailer `[headerBytes:1][keyId:2 BE][keyVersion:4 BE][IV:12][version:1 (=6)][scheme:1][0xDE 0xAD]`; AAD = `domain || trailer || header`.
- Mini-header (22 bytes, AV1 & H.264): `[0xDE 0xAD][IV:12][keyId:2 BE][keyVersion:4 BE][version:1 (=6)][scheme:1]`.
- AV1 per-OBU (`4`): `MAX_OBUS = 256`, `MAX_LEB128_BYTES = 8`, `MAX_OBU_PAYLOAD = 0x7fff_ffff`; reject forbidden (`0x80`), reserved (`0x01`), `has_size_field == 0`, reserved ext bits (`0x07`); strip at most ONE exact leading empty TD (`12 00`); clear `{1, 3, 15}`, protected `{4, 6}` (`>= 1`); canonical minimal LEB128; SHA-256 manifest digest; AAD ordinal `i` is the **canonical manifest entry index** (including clear OBUs); all protected OBUs share `(keyVersion, keyId)` and have distinct 12B IVs; authenticate all before emitting output or committing derived keys.
- H.264 Annex-B (`5`): `MAX_NAL_UNITS = 256`, 4B/3B start code required at offset 0, forbidden bit 0, NAL types slice `{1, 5}`, opaque `{6, 12}`, clear `{7, 8, 9, 10, 11, 13, 15}`; skip 3 `ue(v)` fields (`MAX_UE_LEADING_ZERO_BITS = 31`); `first_vcl_is_terminal` required on decrypt only; AAD = `domain || mini || u32be(clearPrefix.len) || clearPrefix`; emulation-prevention stuffing/unstuffing with `trailing_zero_run(clearPrefix) ∈ {0, 1, 2}`.

---

## 6. Concurrency, Bounds & Zeroization

- `CmCtx` owns `RwLock<MediaSession>` + monotonic `Instant` clock (`now_ms`).
- Encrypt snapshots `Arc<FrameKey>` + `(key_id, key_version)` under read lock and runs AEAD lock-free.
- Decrypt checks cache under read lock (hit -> clone `Arc`, release, decrypt lock-free). On ratchet miss, acquires write lock, enforces budgets (`<=10` steps/frame, `<=10`/sender/15s, `<=64`/global/15s, `350 ms` per-key backoff), snapshots base key + `peer_revocation_gen`, releases lock, ratchets + decrypts, then re-acquires write lock to verify `!destroyed && revocation_gen == captured` before committing the derived key.
- Decrypt cache is insertion-ordered FIFO (`MAX_DECRYPT_KEYS = 2048`), 10 s (`10_000 ms`) overlap retirement on version advance or epoch rotation, monotonic version/epoch enforcement, and `u16::MAX` wraparound guard (`CM_ERR_EPOCH_GAP_TOO_LARGE`).
- `KeyBytes` derives `Zeroize` + `ZeroizeOnDrop` with redacted `Debug`. Intermediate OKM buffers use `Zeroizing<[u8; 32]>`.

---

## 7. Verification, Fuzzing & 5-OS CI

- Shared fixture `desktop/tests/fixtures/concord-media-v6-vectors.json` verified reciprocally by Vitest (`mediaEncryptionVectors.test.ts`), `cargo test --workspace`, and C11 `c_abi_test.c`.
- 4 `libfuzzer-sys` targets under `native/concord-media/fuzz/` sharing entrypoints with a stable-Rust deterministic corpus + PRNG mutation smoke test (`fuzz_smoke`) in PR CI.
- Reusable `.github/workflows/native-media.yml` (`on: workflow_call:` only, `needs: [ioc, detect-changes]` in `pr-ci.yml` via a separate `dorny/paths-filter`, leaving `.github/ci/scan-relevance.yml` untouched) covering `fmt`, `clippy -D warnings`, `test`, C11 ASAN+UBSAN, C++20 header syntax check, `cargo audit`, `cargo deny check`, `fuzz-smoke`, and 9 staticlib targets across Linux, Windows, macOS (arm64/x64), iOS (arm64/sim), and Android (arm64/armv7/x86_64 at API 26 matching Mobile `minSdkVersion`).
- `scripts/check-native-ioc-gate.sh` extended to pin `native-media.yml` IOC gating.
- `NOTICE.md` gets a separate `## Native Media Encryption Library (concord-media)` section outside the 281-package npm tables so `scripts/update-notice-md.py --desktop-only --check` passes.
- Docs updated in PR 1: `.claude/rules/domains/e2ee.md`, `desktop/src/renderer/services/e2ee/mediaEncryption.ts` header comment, `native/README.md`, `NOTICE.md`.

---

## 8. Acceptance Criteria

- [ ] 0 new blocker/critical issues; 0 new high-confidence security hotspots; Semgrep SAST, `cargo audit`, and `cargo deny check` clean.
- [ ] `#![forbid(unsafe_code)]` in `concord-media`; `cargo clippy --workspace --all-targets -- -D warnings` clean.
- [ ] Reciprocal v6 golden vectors pass across TS (`mediaEncryption.ts`), Rust core, and C ABI for schemes `1..5`, plus full negative matrix.
- [ ] C11 + C++20 header compile and ASAN+UBSAN C ABI test pass.
- [ ] All 9 staticlib targets across 5 OSes build/link cleanly in `native-media.yml`.
- [ ] `scripts/check-native-ioc-gate.sh`, `scripts/test-check-native-ioc-gate.sh`, and `scripts/update-notice-md.py --desktop-only --check` pass.
- [ ] Docs updated: `.claude/rules/domains/e2ee.md`, `mediaEncryption.ts` header comment, `native/README.md`, `NOTICE.md`.
