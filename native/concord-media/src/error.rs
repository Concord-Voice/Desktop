//! Typed error enum for Media E2EE v6 operations.

use core::fmt;

/// Typed, fail-closed error returned by `concord-media` core operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MediaError {
    /// Decrypt key absent or self-healing ratchet throttled/budget-exhausted.
    KeyMiss { key_version: u32, key_id: u16 },
    /// AES-256-GCM authentication tag verification failed.
    AuthFailed,
    /// Malformed framing, length, scheme mismatch, OBU/LEB128/IV dup, or H.264 stuffing error.
    Malformed,
    /// Non-empty whole-frame payload missing the `0xDE 0xAD` magic trailer.
    Unencrypted,
    /// Unknown/reserved codec scheme (incl. HEVC=6) or wire version != 6.
    Unsupported,
    /// Invalid argument passed to the API.
    InvalidArg,
    /// Output buffer capacity too small; `required` holds the exact needed byte count.
    BufferTooSmall { required: usize },
    /// Encrypt/rotate/catch-up called before installing a channel CSK.
    NoEncryptKey,
    /// Attempted to install or lower to a `key_version` below `current_key_version`.
    VersionDowngrade,
    /// Attempted to install an older `key_id` for `(sender, key_version)`.
    EpochDowngrade,
    /// Requested `key_id > 100`, catch-up `> 100` steps, or `u16::MAX` wraparound.
    EpochGapTooLarge,
    /// Context was zeroized and permanently tombstoned.
    Destroyed,
    /// Internal error (e.g., OS CSPRNG failure).
    Internal,
}

impl fmt::Display for MediaError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::KeyMiss {
                key_version,
                key_id,
            } => {
                write!(f, "no decrypt key for v={key_version} key_id={key_id}")
            }
            Self::AuthFailed => f.write_str("frame authentication failed"),
            Self::Malformed => f.write_str("malformed media frame"),
            Self::Unencrypted => f.write_str("unencrypted media frame received"),
            Self::Unsupported => f.write_str("unsupported media frame version or scheme"),
            Self::InvalidArg => f.write_str("invalid argument"),
            Self::BufferTooSmall { required } => {
                write!(f, "output buffer too small (required {required})")
            }
            Self::NoEncryptKey => f.write_str("no encrypt key installed"),
            Self::VersionDowngrade => f.write_str("key version downgrade rejected"),
            Self::EpochDowngrade => f.write_str("key epoch downgrade rejected"),
            Self::EpochGapTooLarge => f.write_str("key epoch gap too large"),
            Self::Destroyed => f.write_str("media context destroyed"),
            Self::Internal => f.write_str("internal error"),
        }
    }
}

impl std::error::Error for MediaError {}
