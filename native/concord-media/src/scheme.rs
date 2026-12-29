//! Closed v6 codec scheme registry and overflow-checked buffer sizing.

use crate::MediaError;

/// Closed Media E2EE v6 scheme registry.
///
/// Matches `FRAME_SCHEMES` in `mediaEncryption.ts` byte-for-byte.
/// `Hevc (6)` is reserved for coordination with issue `#77` and fails closed
/// with [`MediaError::Unsupported`] in Wave 1.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum Scheme {
    Opus = 1,
    Vp8 = 2,
    Vp9 = 3,
    Av1 = 4,
    H264 = 5,
    Hevc = 6,
}

impl Scheme {
    /// Parse a wire/ABI scheme byte, failing closed on unknown values.
    #[inline]
    pub const fn from_u8(value: u8) -> Option<Self> {
        match value {
            1 => Some(Self::Opus),
            2 => Some(Self::Vp8),
            3 => Some(Self::Vp9),
            4 => Some(Self::Av1),
            5 => Some(Self::H264),
            6 => Some(Self::Hevc),
            _ => None,
        }
    }

    /// Return the active (non-reserved) scheme or [`MediaError::Unsupported`].
    #[inline]
    pub const fn require_supported(value: u8) -> Result<Self, MediaError> {
        match Self::from_u8(value) {
            Some(Self::Hevc) | None => Err(MediaError::Unsupported),
            Some(s) => Ok(s),
        }
    }

    /// Numeric wire identifier.
    #[inline]
    pub const fn as_u8(self) -> u8 {
        self as u8
    }

    /// Default clear prefix bytes for whole-frame codecs (`Opus=1`, `VP8/VP9=2`).
    #[inline]
    pub const fn whole_frame_header_bytes(self) -> Option<usize> {
        match self {
            Self::Opus => Some(1),
            Self::Vp8 | Self::Vp9 => Some(2),
            Self::Av1 | Self::H264 | Self::Hevc => None,
        }
    }
}

/// Overflow-checked upper bound for encrypted output buffer size.
///
/// Returns `0` strictly as an error sentinel for unsupported/reserved schemes
/// (`HEVC = 6`, unknown) or `usize` overflow. For 0-byte Opus/VP8/VP9 DTX frames,
/// returns `39` so callers checking `cap == 0` never reject valid DTX inputs.
#[must_use]
pub fn max_encrypted_len(scheme_byte: u8, in_len: usize) -> usize {
    match Scheme::from_u8(scheme_byte) {
        // Whole-frame v6: 16B GCM tag + 23B trailer = 39B.
        Some(Scheme::Opus | Scheme::Vp8 | Scheme::Vp9) => in_len.checked_add(39).unwrap_or(0),
        // AV1 per-OBU: every accepted OBU has has_size_field=1 (>=2B input),
        // count <= 256. Each protected OBU adds 22B mini-header + 16B tag +
        // at most 1B LEB128 growth (128^k - 1 + 38 < 128^(k+1)) = 39B.
        Some(Scheme::Av1) => {
            let max_obus = (in_len / 2).clamp(1, 256);
            max_obus
                .checked_mul(39)
                .and_then(|overhead| in_len.checked_add(overhead))
                .unwrap_or(0)
        }
        // H.264 Annex-B: region = suffix + 22B mini + 16B tag <= in_len + 38.
        // Worst-case 0x03 emulation stuffing with preceding_zero_run = 2 adds
        // ceil(region / 2) = (region + 1) / 2 <= (in_len + 39) / 2 bytes.
        Some(Scheme::H264) => in_len
            .checked_add(38)
            .and_then(|base| in_len.checked_add(39).and_then(|s| base.checked_add(s / 2)))
            .unwrap_or(0),
        Some(Scheme::Hevc) | None => 0,
    }
}
