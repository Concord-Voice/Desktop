//! Whole-frame Media E2EE v6 for Opus (1), VP8 (2), and VP9 (3).
//!
//! Wire format:
//!   `[clear_prefix: header_bytes][AES-256-GCM ciphertext][tag: 16][trailer: 23]`
//!
//! 23-byte trailer layout (NOTE: distinct field order from 22B mini-header!):
//!   offset  size  field
//!     0      1    header_bytes (1 for Opus, 1..=2 for VP8/VP9)
//!     1      2    key_id       (BE u16)
//!     3      4    key_version  (BE u32)
//!     7     12    iv           (96-bit CSPRNG)
//!    19      1    version      (= 6)
//!    20      1    scheme       (1=Opus, 2=VP8, 3=VP9)
//!    21      2    magic        (0xDE, 0xAD)
//!
//! AAD: `b"concord-voice/media-frame\0" || trailer (23B) || clear_prefix`

use aes_gcm::{AeadInOut, Nonce, Tag};
use zeroize::Zeroizing;

use crate::{
    FRAME_AAD_DOMAIN, GCM_TAG_LEN, MAGIC_0, MAGIC_1, MEDIA_FRAME_VERSION, MediaError, NonceSource,
    Scheme, kdf::FrameKey,
};

pub const TRAILER_SIZE_V6: usize = 23;
/// Minimum encrypted whole-frame size: 1 header byte + 16B tag + 23B trailer = 40B.
pub const MIN_WHOLE_FRAME_LEN: usize = 1 + GCM_TAG_LEN + TRAILER_SIZE_V6;

/// Parsed header/selector metadata from a whole-frame v6 wire buffer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ParsedWholeFrame {
    pub header_bytes: usize,
    pub key_id: u16,
    pub key_version: u32,
    pub iv: [u8; 12],
}

/// Encrypt a whole-frame v6 payload (Opus, VP8, or VP9).
///
/// Empty (`0`-byte) DTX frames pass through unchanged.
pub fn encrypt_whole_frame(
    key: &FrameKey,
    key_version: u32,
    key_id: u16,
    scheme: Scheme,
    plaintext: &[u8],
    nonce_source: &mut impl NonceSource,
) -> Result<Vec<u8>, MediaError> {
    let default_header = scheme
        .whole_frame_header_bytes()
        .ok_or(MediaError::Unsupported)?;

    // 0-byte DTX pass-through (matches mediaEncryption.ts #1742).
    if plaintext.is_empty() {
        return Ok(Vec::new());
    }

    let header_bytes = plaintext.len().min(default_header);
    let header = &plaintext[..header_bytes];
    let payload = &plaintext[header_bytes..];

    let mut iv = [0u8; 12];
    nonce_source.fill_nonce(&mut iv)?;

    let mut trailer = [0u8; TRAILER_SIZE_V6];
    trailer[0] = header_bytes as u8;
    trailer[1..3].copy_from_slice(&key_id.to_be_bytes());
    trailer[3..7].copy_from_slice(&key_version.to_be_bytes());
    trailer[7..19].copy_from_slice(&iv);
    trailer[19] = MEDIA_FRAME_VERSION;
    trailer[20] = scheme.as_u8();
    trailer[21] = MAGIC_0;
    trailer[22] = MAGIC_1;

    let mut aad = Vec::with_capacity(FRAME_AAD_DOMAIN.len() + TRAILER_SIZE_V6 + header_bytes);
    aad.extend_from_slice(FRAME_AAD_DOMAIN);
    aad.extend_from_slice(&trailer);
    aad.extend_from_slice(header);

    let mut out = Vec::with_capacity(header_bytes + payload.len() + GCM_TAG_LEN + TRAILER_SIZE_V6);
    out.extend_from_slice(header);
    let ct_start = out.len();
    out.extend_from_slice(payload);

    let nonce = Nonce::from(iv);
    let tag = key
        .cipher()
        .encrypt_inout_detached(&nonce, &aad, (&mut out[ct_start..]).into())
        .map_err(|_| MediaError::Internal)?;

    out.extend_from_slice(&tag);
    out.extend_from_slice(&trailer);
    Ok(out)
}

/// Validate a non-empty whole-frame v6 wire buffer before key lookup.
///
/// Exact validation order matches `mediaEncryption.ts`:
/// 1. Trailing `0xDE 0xAD` magic (`Unencrypted`)
/// 2. Minimum length `>= 40` (`Malformed`)
/// 3. `trailer[19] == 6` (`Unsupported`)
/// 4. `trailer[20] == expected_scheme` (`Malformed`)
/// 5. `header_bytes in 1..=2 && header_bytes < len - 23 && ct_len >= 16` (`Malformed`)
pub fn parse_whole_frame(wire: &[u8], scheme: Scheme) -> Result<ParsedWholeFrame, MediaError> {
    if scheme.whole_frame_header_bytes().is_none() {
        return Err(MediaError::Unsupported);
    }

    let n = wire.len();
    let has_magic = n >= 2 && wire[n - 2] == MAGIC_0 && wire[n - 1] == MAGIC_1;
    if !has_magic {
        return Err(MediaError::Unencrypted);
    }
    if n < MIN_WHOLE_FRAME_LEN {
        return Err(MediaError::Malformed);
    }

    let trailer = &wire[n - TRAILER_SIZE_V6..];
    if trailer[19] != MEDIA_FRAME_VERSION {
        return Err(MediaError::Unsupported);
    }
    if trailer[20] != scheme.as_u8() {
        return Err(MediaError::Malformed);
    }

    let header_bytes = trailer[0] as usize;
    let body_end = n - TRAILER_SIZE_V6;
    if !(1..=2).contains(&header_bytes) || header_bytes >= body_end {
        return Err(MediaError::Malformed);
    }
    let ct_with_tag_len = body_end - header_bytes;
    if ct_with_tag_len < GCM_TAG_LEN {
        return Err(MediaError::Malformed);
    }

    let key_id = u16::from_be_bytes([trailer[1], trailer[2]]);
    let key_version = u32::from_be_bytes([trailer[3], trailer[4], trailer[5], trailer[6]]);
    let mut iv = [0u8; 12];
    iv.copy_from_slice(&trailer[7..19]);

    Ok(ParsedWholeFrame {
        header_bytes,
        key_id,
        key_version,
        iv,
    })
}

/// Decrypt a previously parsed non-empty whole-frame v6 payload.
pub fn decrypt_whole_frame_with_key(
    key: &FrameKey,
    wire: &[u8],
    parsed: &ParsedWholeFrame,
) -> Result<Vec<u8>, MediaError> {
    let n = wire.len();
    let trailer = &wire[n - TRAILER_SIZE_V6..];
    let body_end = n - TRAILER_SIZE_V6;
    let header = &wire[..parsed.header_bytes];
    let ct_and_tag = &wire[parsed.header_bytes..body_end];
    if ct_and_tag.len() < GCM_TAG_LEN {
        return Err(MediaError::Malformed);
    }

    let ct_len = ct_and_tag.len() - GCM_TAG_LEN;
    let ct = &ct_and_tag[..ct_len];
    let tag_slice = &ct_and_tag[ct_len..];
    let tag = Tag::try_from(tag_slice).map_err(|_| MediaError::Malformed)?;

    let mut aad = Vec::with_capacity(FRAME_AAD_DOMAIN.len() + TRAILER_SIZE_V6 + header.len());
    aad.extend_from_slice(FRAME_AAD_DOMAIN);
    aad.extend_from_slice(trailer);
    aad.extend_from_slice(header);

    let mut out = Zeroizing::new(Vec::with_capacity(header.len() + ct_len));
    out.extend_from_slice(header);
    out.extend_from_slice(ct);

    let nonce = Nonce::from(parsed.iv);
    key.cipher()
        .decrypt_inout_detached(&nonce, &aad, (&mut out[header.len()..]).into(), &tag)
        .map_err(|_| MediaError::AuthFailed)?;

    // Take ownership out of Zeroizing only after authentication succeeds.
    Ok(core::mem::take(&mut *out))
}
