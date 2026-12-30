# `native/` — Shared First-Party Native Workspace

Shared Rust crates for Concord Voice clients (Epic `#141`). Electron-only native addons remain in `desktop/native/`.

## Crates

| Crate | Purpose | Unsafe Policy |
|---|---|---|
| `concord-media` | Pure-Rust Media E2EE v6 frame crypto core (schemes `1..5`, reserved `6` for HEVC `#77`) | `#![forbid(unsafe_code)]` |
| `concord-media-ffi` | Panic-safe C11 ABI `staticlib` + frozen [`include/concord_media_v6.h`](concord-media-ffi/include/concord_media_v6.h) | FFI boundary only; `catch_unwind` on every `extern "C"` symbol |
| `concord-media-wasm` | Zero-dependency `wasm32-unknown-unknown` `cdylib` for Electron's `e2eeWorker.ts` | Pure `i32`/`u32`/`f64` ABI; host `env.cm_random_bytes` CSPRNG; `key_buf` zeroized on return |

## Toolchain & Verification

Pinned via [`rust-toolchain.toml`](rust-toolchain.toml) (`stable`, `rustfmt`, `clippy`; MSRV `1.88`, edition `2024`):

```bash
cd native
cargo fmt --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
cargo test -p concord-media --features test-utils
cargo test -p concord-media --features test-utils --release --test fuzz_smoke -- --ignored
cargo build -p concord-media-ffi --release --locked
cargo test -p concord-media --no-default-features --locked
cargo clippy -p concord-media-wasm --target wasm32-unknown-unknown --locked -- -D warnings
cargo build -p concord-media-wasm --target wasm32-unknown-unknown --release --locked
```

### WASM Worker Build & Benchmark (Wave 2)

```bash
cd desktop
npm run build:wasm
node tests/benchmarks/concord-media-wasm.bench.mjs
```

See [`docs/design/concord-media-wasm-tradeoffs.md`](../docs/design/concord-media-wasm-tradeoffs.md) for measured 1080p60/4K latency and key-custody trade-offs.

### C11 & C++20 Header Verification

Run from the repository root (`cd ..` if you are inside `native/`):

```bash
# C11 ABI + ASAN/UBSAN test (Linux; omit -ldl on macOS if unneeded)
cc -std=c11 -Wall -Wextra -Werror -fsanitize=address,undefined -fno-sanitize-recover=all \
  -Inative/concord-media-ffi/include \
  native/concord-media-ffi/tests/c_abi_test.c \
  native/target/release/libconcord_media_ffi.a \
  -lpthread -ldl -lm -o /tmp/c_abi_test
/tmp/c_abi_test && rm -f /tmp/c_abi_test

# C++20 header syntax check
c++ -std=c++20 -Wall -Wextra -Werror -fsyntax-only -x c++ \
  native/concord-media-ffi/include/concord_media_v6.h
```

## Cross-Compilation Targets (Wave 1)

`concord-media-ffi` builds static libraries for:

- **Linux:** `x86_64-unknown-linux-gnu`
- **Windows:** `x86_64-pc-windows-msvc`
- **macOS:** `aarch64-apple-darwin`, `x86_64-apple-darwin`
- **iOS:** `aarch64-apple-ios`, `aarch64-apple-ios-sim`
- **Android (API 26):** `aarch64-linux-android`, `armv7-linux-androideabi`, `x86_64-linux-android`

## Shared Golden Vectors

Both `cargo test --workspace` and Desktop Vitest verify byte-for-byte parity against [`desktop/tests/fixtures/concord-media-v6-vectors.json`](../desktop/tests/fixtures/concord-media-v6-vectors.json).

## Fuzzing

The 4 `libfuzzer-sys` targets under `concord-media/fuzz/` share entrypoints with `concord_media::fuzz_entry` and the stable-Rust `fuzz_smoke` CI test:

```bash
cd native/concord-media
cargo +nightly fuzz run fuzz_av1_parser
cargo +nightly fuzz run fuzz_h264_parser
cargo +nightly fuzz run fuzz_whole_frame_decrypt
cargo +nightly fuzz run fuzz_decrypt_dispatch
```

## Security & ABI Notes

- `concord-media-ffi` never enables `concord-media/test-utils` (OS CSPRNG only; `fuzz_entry` and `FixedNonceSource` are gated behind `test-utils`).
- No C `enum` types appear in `concord_media_v6.h` (`CmScheme = uint8_t`, `CmStatus = int32_t`).
- `cm_ctx_zeroize` wipes all key material and tombstones the handle (`CM_ERR_DESTROYED`).
- Input and output buffers must not overlap.
- `opt_session_salt` must be `NULL` with length `0` in v6 (`CM_ERR_UNSUPPORTED` otherwise).
- `key_version == 0` is rejected in both `concord-media` and at the C ABI boundary (`CM_ERR_INVALID_ARG`).
