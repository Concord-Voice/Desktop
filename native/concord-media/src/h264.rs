//! Hardened H.264 Annex-B NAL parser, emulation-prevention stuffing, and v6 access-unit framing.
//!
//! Mirrors `h264NalUnit.ts` and the H.264 path in `mediaEncryption.ts` byte-for-byte.

use aes_gcm::{AeadInOut, Nonce, Tag};
use zeroize::Zeroizing;

use crate::{
    FRAME_AAD_DOMAIN, GCM_TAG_LEN, MEDIA_FRAME_MINI_HEADER_SIZE, MediaError, MediaFrameMiniHeader,
    NonceSource, Scheme, kdf::FrameKey,
};

pub const MAX_NAL_UNITS: usize = 256;
pub const MAX_UE_LEADING_ZERO_BITS: usize = 31;

/// H.264 NAL unit classification for v6 framing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum H264NalKind {
    Clear,
    Opaque,
    Slice,
}

/// Parsed Annex-B NAL unit span.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ParsedH264NalUnit {
    pub start_code_offset: usize,
    pub start_code_len: usize,
    pub nal_offset: usize,
    pub nal_len: usize,
    pub nal_type: u8,
    pub kind: H264NalKind,
}

/// Located clear/AAD boundary inside an H.264 Annex-B access unit.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct H264AccessUnitBoundary {
    pub clear_end: usize,
    pub first_vcl_is_terminal: bool,
}

/// Parsed header/selector metadata for an encrypted H.264 access unit.
#[derive(Debug, Clone)]
pub struct ParsedH264Decrypt {
    pub clear_end: usize,
    pub region: Vec<u8>,
    pub mini: MediaFrameMiniHeader,
}

#[inline]
fn start_code_len_at(data: &[u8], offset: usize) -> usize {
    if offset + 3 < data.len()
        && data[offset] == 0x00
        && data[offset + 1] == 0x00
        && data[offset + 2] == 0x00
        && data[offset + 3] == 0x01
    {
        return 4;
    }
    if offset + 2 < data.len()
        && data[offset] == 0x00
        && data[offset + 1] == 0x00
        && data[offset + 2] == 0x01
    {
        return 3;
    }
    0
}

#[inline]
fn classify_nal_type(nal_type: u8) -> Option<H264NalKind> {
    match nal_type {
        1 | 5 => Some(H264NalKind::Slice),
        6 | 12 => Some(H264NalKind::Opaque),
        7 | 8 | 9 | 10 | 11 | 13 | 15 => Some(H264NalKind::Clear),
        _ => None,
    }
}

/// Parse a complete Annex-B access unit into bounded NAL unit spans.
pub fn parse_h264_annex_b(data: &[u8]) -> Option<Vec<ParsedH264NalUnit>> {
    if data.is_empty() || start_code_len_at(data, 0) == 0 {
        return None;
    }

    let mut units = Vec::new();
    let mut start_code_offset = 0usize;

    while start_code_offset < data.len() {
        if units.len() >= MAX_NAL_UNITS {
            return None;
        }
        let sc_len = start_code_len_at(data, start_code_offset);
        if sc_len == 0 {
            return None;
        }
        let nal_offset = start_code_offset.checked_add(sc_len)?;
        if nal_offset >= data.len() {
            return None;
        }
        let mut next = nal_offset;
        while next < data.len() && start_code_len_at(data, next) == 0 {
            next += 1;
        }
        let nal_len = next.checked_sub(nal_offset)?;
        if nal_len == 0 {
            return None;
        }
        let header = *data.get(nal_offset)?;
        if (header & 0x80) != 0 {
            return None; // forbidden_zero_bit set
        }
        let nal_type = header & 0x1f;
        let kind = classify_nal_type(nal_type)?;
        units.push(ParsedH264NalUnit {
            start_code_offset,
            start_code_len: sc_len,
            nal_offset,
            nal_len,
            nal_type,
            kind,
        });
        if next == data.len() {
            break;
        }
        start_code_offset = next;
    }

    if units.is_empty() { None } else { Some(units) }
}

struct RbspBitReader {
    raw_offset: usize,
    raw_boundary: usize,
    zero_run: u8,
    current_byte: u8,
    bits_remaining: u8,
}

impl RbspBitReader {
    fn new() -> Self {
        Self {
            raw_offset: 0,
            raw_boundary: 0,
            zero_run: 0,
            current_byte: 0,
            bits_remaining: 0,
        }
    }

    fn load_byte(&mut self, payload: &[u8]) -> bool {
        while self.raw_offset < payload.len() {
            let byte = payload[self.raw_offset];
            self.raw_offset += 1;
            if self.zero_run == 2 && byte <= 0x02 {
                return false;
            }
            if self.zero_run == 2 && byte == 0x03 {
                if self.raw_offset >= payload.len() || payload[self.raw_offset] > 0x03 {
                    return false;
                }
                self.zero_run = 0;
                continue;
            }
            self.current_byte = byte;
            self.bits_remaining = 8;
            self.raw_boundary = self.raw_offset;
            self.zero_run = if byte == 0x00 {
                (self.zero_run + 1).min(2)
            } else {
                0
            };
            return true;
        }
        false
    }

    fn read_bit(&mut self, payload: &[u8]) -> Option<u8> {
        if self.bits_remaining == 0 && !self.load_byte(payload) {
            return None;
        }
        self.bits_remaining -= 1;
        Some((self.current_byte >> self.bits_remaining) & 0x01)
    }

    fn skip_ue(&mut self, payload: &[u8]) -> bool {
        let mut leading_zeros = 0usize;
        loop {
            let Some(bit) = self.read_bit(payload) else {
                return false;
            };
            if bit == 1 {
                break;
            }
            leading_zeros += 1;
            if leading_zeros > MAX_UE_LEADING_ZERO_BITS {
                return false;
            }
        }
        for _ in 0..leading_zeros {
            if self.read_bit(payload).is_none() {
                return false;
            }
        }
        true
    }
}

/// Locate raw EBSP byte length covering `first_mb_in_slice`, `slice_type`,
/// and `pic_parameter_set_id` inside the slice payload (after the 1B NAL header).
pub fn find_h264_slice_prefix_len(payload: &[u8]) -> Option<usize> {
    if payload.is_empty() {
        return None;
    }
    let mut reader = RbspBitReader::new();
    for _ in 0..3 {
        if !reader.skip_ue(payload) {
            return None;
        }
    }
    Some(reader.raw_boundary)
}

/// Locate the clear/AAD boundary of an H.264 Annex-B access unit.
pub fn locate_h264_boundary(data: &[u8]) -> Result<H264AccessUnitBoundary, MediaError> {
    if data.is_empty() {
        return Err(MediaError::Malformed);
    }
    let units = parse_h264_annex_b(data).ok_or(MediaError::Malformed)?;
    let (first_vcl_index, first_vcl) = units
        .iter()
        .enumerate()
        .find(|(_, u)| u.kind == H264NalKind::Slice)
        .ok_or(MediaError::Malformed)?;

    let slice_payload_start = first_vcl.nal_offset + 1;
    let slice_payload_end = first_vcl.nal_offset + first_vcl.nal_len;
    let slice_prefix_len =
        find_h264_slice_prefix_len(&data[slice_payload_start..slice_payload_end])
            .ok_or(MediaError::Malformed)?;

    Ok(H264AccessUnitBoundary {
        clear_end: slice_payload_start + slice_prefix_len,
        first_vcl_is_terminal: first_vcl_index == units.len() - 1,
    })
}

/// Count trailing `0x00` bytes capped at 2 (initial zero run for emulation stuffing).
#[inline]
pub fn trailing_zero_run(data: &[u8]) -> u8 {
    let mut count = 0u8;
    for &b in data.iter().rev() {
        if b == 0x00 && count < 2 {
            count += 1;
        } else {
            break;
        }
    }
    count
}

/// Emulation-prevention stuffing for a terminal Annex-B byte region.
pub fn stuff_h264_bytes(data: &[u8], preceding_zero_run: u8) -> Option<Vec<u8>> {
    if preceding_zero_run > 2 {
        return None;
    }
    let mut out = Vec::with_capacity(data.len().saturating_add(data.len().saturating_add(1) / 2));
    let mut zero_run = preceding_zero_run;
    for &byte in data {
        if zero_run == 2 && byte <= 0x03 {
            out.push(0x03);
            zero_run = 0;
        }
        out.push(byte);
        zero_run = if byte == 0x00 {
            (zero_run + 1).min(2)
        } else {
            0
        };
    }
    Some(out)
}

/// Reverse `stuff_h264_bytes`, rejecting any sequence it could not produce.
pub fn unstuff_h264_bytes(data: &[u8], preceding_zero_run: u8) -> Option<Vec<u8>> {
    if preceding_zero_run > 2 {
        return None;
    }
    let mut out = Vec::with_capacity(data.len());
    let mut zero_run = preceding_zero_run;
    let mut i = 0usize;
    while i < data.len() {
        let byte = data[i];
        if zero_run == 2 {
            if byte <= 0x02 {
                return None;
            }
            if byte == 0x03 {
                if i + 1 >= data.len() || data[i + 1] > 0x03 {
                    return None;
                }
                zero_run = 0;
                i += 1;
                continue;
            }
        }
        out.push(byte);
        zero_run = if byte == 0x00 {
            (zero_run + 1).min(2)
        } else {
            0
        };
        i += 1;
    }
    Some(out)
}

fn h264_aad(mini: &[u8], clear_prefix: &[u8]) -> Result<Vec<u8>, MediaError> {
    let prefix_len = u32::try_from(clear_prefix.len()).map_err(|_| MediaError::Malformed)?;
    let mut aad = Vec::with_capacity(
        FRAME_AAD_DOMAIN.len() + MEDIA_FRAME_MINI_HEADER_SIZE + 4 + clear_prefix.len(),
    );
    aad.extend_from_slice(FRAME_AAD_DOMAIN);
    aad.extend_from_slice(mini);
    aad.extend_from_slice(&prefix_len.to_be_bytes());
    aad.extend_from_slice(clear_prefix);
    Ok(aad)
}

/// Encrypt an H.264 Annex-B access unit suffix with one AES-256-GCM operation.
pub fn encrypt_h264_frame(
    key: &FrameKey,
    key_version: u32,
    key_id: u16,
    plaintext: &[u8],
    nonce_source: &mut impl NonceSource,
) -> Result<Vec<u8>, MediaError> {
    let boundary = locate_h264_boundary(plaintext)?;
    let clear_prefix = &plaintext[..boundary.clear_end];
    let suffix = &plaintext[boundary.clear_end..];

    let mut iv = [0u8; 12];
    nonce_source.fill_nonce(&mut iv)?;
    let mini = MediaFrameMiniHeader {
        iv,
        key_id,
        key_version,
        scheme: Scheme::H264.as_u8(),
    }
    .encode();

    let aad = h264_aad(&mini, clear_prefix)?;
    let mut region = Vec::with_capacity(MEDIA_FRAME_MINI_HEADER_SIZE + suffix.len() + GCM_TAG_LEN);
    region.extend_from_slice(&mini);
    let ct_start = region.len();
    region.extend_from_slice(suffix);
    let nonce = Nonce::from(iv);
    let tag = key
        .cipher()
        .encrypt_inout_detached(&nonce, &aad, (&mut region[ct_start..]).into())
        .map_err(|_| MediaError::Internal)?;
    region.extend_from_slice(&tag);

    let stuffed =
        stuff_h264_bytes(&region, trailing_zero_run(clear_prefix)).ok_or(MediaError::Malformed)?;
    let mut out = Vec::with_capacity(clear_prefix.len() + stuffed.len());
    out.extend_from_slice(clear_prefix);
    out.extend_from_slice(&stuffed);
    Ok(out)
}

/// Validate and unstuff an encrypted H.264 Annex-B access unit before key lookup.
pub fn parse_h264_decrypt(wire: &[u8]) -> Result<ParsedH264Decrypt, MediaError> {
    let boundary = locate_h264_boundary(wire)?;
    // Decrypt requires first VCL NAL to be terminal (stuffing prevents raw start codes).
    if !boundary.first_vcl_is_terminal {
        return Err(MediaError::Malformed);
    }
    let clear_prefix = &wire[..boundary.clear_end];
    let region = unstuff_h264_bytes(&wire[boundary.clear_end..], trailing_zero_run(clear_prefix))
        .ok_or(MediaError::Malformed)?;
    let mini = MediaFrameMiniHeader::decode(&region)?;
    if mini.scheme != Scheme::H264.as_u8() {
        return Err(MediaError::Malformed);
    }
    if region.len() < MEDIA_FRAME_MINI_HEADER_SIZE + GCM_TAG_LEN {
        return Err(MediaError::Malformed);
    }
    Ok(ParsedH264Decrypt {
        clear_end: boundary.clear_end,
        region,
        mini,
    })
}

/// Decrypt a previously parsed H.264 Annex-B access unit.
pub fn decrypt_h264_with_key(
    key: &FrameKey,
    wire: &[u8],
    parsed: &ParsedH264Decrypt,
) -> Result<Vec<u8>, MediaError> {
    let clear_prefix = &wire[..parsed.clear_end];
    let mini_bytes = &parsed.region[..MEDIA_FRAME_MINI_HEADER_SIZE];
    let ct_and_tag = &parsed.region[MEDIA_FRAME_MINI_HEADER_SIZE..];
    if ct_and_tag.len() < GCM_TAG_LEN {
        return Err(MediaError::Malformed);
    }
    let ct_len = ct_and_tag.len() - GCM_TAG_LEN;
    let ct = &ct_and_tag[..ct_len];
    let tag = Tag::try_from(&ct_and_tag[ct_len..]).map_err(|_| MediaError::Malformed)?;
    let aad = h264_aad(mini_bytes, clear_prefix)?;

    let mut out = Zeroizing::new(Vec::with_capacity(clear_prefix.len() + ct_len));
    out.extend_from_slice(clear_prefix);
    out.extend_from_slice(ct);
    let nonce = Nonce::from(parsed.mini.iv);
    key.cipher()
        .decrypt_inout_detached(&nonce, &aad, (&mut out[clear_prefix.len()..]).into(), &tag)
        .map_err(|_| MediaError::AuthFailed)?;

    Ok(core::mem::take(&mut *out))
}
