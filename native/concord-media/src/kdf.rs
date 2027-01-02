//! HKDF-SHA256 frame key derivation, ratcheting, and zeroized AES-256-GCM wrapper.

use core::fmt;

use aes_gcm::{Aes256Gcm, KeyInit};
use hkdf::Hkdf;
use sha2::Sha256;
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

use crate::MediaError;

/// Fixed HKDF-SHA256 salt matching `mediaEncryption.ts`.
pub const SALT: &[u8] = b"concord-voice-e2ee";
/// Fixed HKDF-SHA256 info label for forward ratcheting matching `mediaEncryption.ts`.
pub const RATCHET_INFO: &[u8] = b"concord-e2ee-ratchet";

/// Zeroized 32-byte key material with redacted `Debug` formatting.
#[derive(Zeroize, ZeroizeOnDrop)]
pub struct KeyBytes([u8; 32]);

impl KeyBytes {
    /// Wrap raw 32-byte key material.
    #[inline]
    pub const fn new(bytes: [u8; 32]) -> Self {
        Self(bytes)
    }

    /// Borrow the raw key bytes.
    #[inline]
    pub const fn as_bytes(&self) -> &[u8; 32] {
        &self.0
    }
}

impl fmt::Debug for KeyBytes {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("KeyBytes([REDACTED])")
    }
}

/// Pre-expanded AES-256-GCM cipher paired with its zeroized raw key bytes
/// (retained for forward HKDF ratcheting).
pub struct FrameKey {
    raw: KeyBytes,
    cipher: Aes256Gcm,
}

impl FrameKey {
    /// Construct a `FrameKey` from 32 raw bytes.
    pub fn from_raw(bytes: [u8; 32]) -> Self {
        let cipher = Aes256Gcm::new((&bytes).into());
        Self {
            raw: KeyBytes::new(bytes),
            cipher,
        }
    }

    /// Access the pre-expanded AES-256-GCM cipher.
    #[inline]
    pub fn cipher(&self) -> &Aes256Gcm {
        &self.cipher
    }

    /// Access the raw key bytes (e.g., for KDF golden-vector verification).
    #[inline]
    pub fn raw_bytes(&self) -> &[u8; 32] {
        self.raw.as_bytes()
    }
}

impl fmt::Debug for FrameKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("FrameKey([REDACTED])")
    }
}

/// Derive a per-sender AES-256-GCM frame key from a 32-byte channel CSK:
/// `HKDF-SHA256(ikm = csk, salt = "concord-voice-e2ee", info = sender_id)`.
pub fn derive_frame_key(csk: &[u8; 32], sender_id: &[u8]) -> Result<FrameKey, MediaError> {
    let hk = Hkdf::<Sha256>::new(Some(SALT), csk);
    let mut okm = Zeroizing::new([0u8; 32]);
    hk.expand(sender_id, &mut *okm)
        .map_err(|_| MediaError::Internal)?;
    Ok(FrameKey::from_raw(*okm))
}

/// Ratchet a frame key forward by one epoch:
/// `HKDF-SHA256(ikm = current, salt = "concord-voice-e2ee", info = "concord-e2ee-ratchet")`.
pub fn ratchet_key(current: &FrameKey) -> Result<FrameKey, MediaError> {
    let hk = Hkdf::<Sha256>::new(Some(SALT), current.raw.as_bytes());
    let mut okm = Zeroizing::new([0u8; 32]);
    hk.expand(RATCHET_INFO, &mut *okm)
        .map_err(|_| MediaError::Internal)?;
    Ok(FrameKey::from_raw(*okm))
}
