//! 22-byte codec-neutral media mini-header for AV1 and H.264 v6 frames.
//!
//! Layout (cleartext for key selection; authenticated in frame AAD):
//!   offset  size  field
//!     0      2    magic       0xDE 0xAD
//!     2     12    iv          fresh 96-bit CSPRNG value
//!    14      2    key_id      big-endian u16
//!    16      4    key_version big-endian u32
//!    20      1    version     6
//!    21      1    scheme      codec-specific v6 scheme byte

use crate::{MAGIC_0, MAGIC_1, MediaError};

pub const MEDIA_FRAME_MINI_HEADER_SIZE: usize = 22;
pub const MEDIA_FRAME_VERSION: u8 = 6;

/// Decoded 22-byte codec-neutral mini-header.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MediaFrameMiniHeader {
    pub iv: [u8; 12],
    pub key_id: u16,
    pub key_version: u32,
    pub scheme: u8,
}

impl MediaFrameMiniHeader {
    /// Encode into its 22-byte wire representation.
    #[must_use]
    pub fn encode(&self) -> [u8; MEDIA_FRAME_MINI_HEADER_SIZE] {
        let mut out = [0u8; MEDIA_FRAME_MINI_HEADER_SIZE];
        out[0] = MAGIC_0;
        out[1] = MAGIC_1;
        out[2..14].copy_from_slice(&self.iv);
        out[14..16].copy_from_slice(&self.key_id.to_be_bytes());
        out[16..20].copy_from_slice(&self.key_version.to_be_bytes());
        out[20] = MEDIA_FRAME_VERSION;
        out[21] = self.scheme;
        out
    }

    /// Decode a 22-byte mini-header from the start of `buf`.
    ///
    /// Distinguishes `version != 6` ([`MediaError::Unsupported`]) from a
    /// missing/malformed header or magic mismatch ([`MediaError::Malformed`]).
    pub fn decode(buf: &[u8]) -> Result<Self, MediaError> {
        if buf.len() < MEDIA_FRAME_MINI_HEADER_SIZE {
            return Err(MediaError::Malformed);
        }
        if buf[0] != MAGIC_0 || buf[1] != MAGIC_1 {
            return Err(MediaError::Malformed);
        }
        if buf[20] != MEDIA_FRAME_VERSION {
            return Err(MediaError::Unsupported);
        }
        let mut iv = [0u8; 12];
        iv.copy_from_slice(&buf[2..14]);
        let key_id = u16::from_be_bytes([buf[14], buf[15]]);
        let key_version = u32::from_be_bytes([buf[16], buf[17], buf[18], buf[19]]);
        Ok(Self {
            iv,
            key_id,
            key_version,
            scheme: buf[21],
        })
    }
}
