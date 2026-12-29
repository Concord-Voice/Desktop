//! Pure-Rust Media E2EE v6 frame crypto core.
//!
//! Zero binding types (`napi`, `uniffi`, `wasm-bindgen`), zero `unsafe` code,
//! and zero wall-clock calls (callers supply monotonic `now_ms: u64`).

#![forbid(unsafe_code)]

pub mod av1;
pub mod error;
pub mod fifo_map;
#[cfg(any(test, feature = "test-utils"))]
pub mod fuzz_entry;
pub mod h264;
pub mod kdf;
pub mod mini_header;
pub mod nonce;
pub mod scheme;
pub mod session;
pub mod uuid;
pub mod whole_frame;

pub use error::MediaError;
pub use kdf::{FrameKey, KeyBytes, RATCHET_INFO, SALT, derive_frame_key, ratchet_key};
pub use mini_header::{MEDIA_FRAME_MINI_HEADER_SIZE, MEDIA_FRAME_VERSION, MediaFrameMiniHeader};
#[cfg(any(test, feature = "test-utils"))]
pub use nonce::FixedNonceSource;
pub use nonce::NonceSource;
#[cfg(feature = "os-rng")]
pub use nonce::OsNonceSource;
pub use scheme::{Scheme, max_encrypted_len};
pub use session::{
    MAX_DECRYPT_KEYS, MAX_RATCHET_KEY_ATTEMPTS_TRACKED, MAX_RATCHET_STEPS_GLOBAL,
    MAX_RATCHET_STEPS_PER_SENDER, MAX_RATCHET_WORK_TRACKED, MediaSession, OVERLAP_RETIRE_MS,
    RATCHET_KEY_BACKOFF_MS, RATCHET_WORK_WINDOW_MS,
};
pub use uuid::format_uuid16_ascii;

/// Shared AAD domain separator (26 bytes, NUL-terminated).
pub(crate) const FRAME_AAD_DOMAIN: &[u8] = b"concord-voice/media-frame\0";
/// Magic bytes distinguishing encrypted v6 frames from unencrypted frames.
pub(crate) const MAGIC_0: u8 = 0xde;
pub(crate) const MAGIC_1: u8 = 0xad;
/// AES-256-GCM authentication tag size in bytes.
pub(crate) const GCM_TAG_LEN: usize = 16;
/// Maximum forward key_id allowed for explicit peer provisioning or catch-up steps.
pub(crate) const MAX_EXPLICIT_EPOCH_GAP: u16 = 100;
/// Maximum self-healing forward ratchet steps per frame.
pub(crate) const MAX_SELF_HEAL_RATCHET_STEPS: u16 = 10;
