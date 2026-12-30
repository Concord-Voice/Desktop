//! Hardened, fail-closed AV1 low-overhead-bitstream OBU parser and per-OBU v6 framing.
//!
//! Mirrors `av1ObuParser.ts` and the AV1 path in `mediaEncryption.ts` byte-for-byte.

use std::collections::HashSet;

use aes_gcm::{AeadInOut, Nonce, Tag};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use crate::{
    FRAME_AAD_DOMAIN, GCM_TAG_LEN, MEDIA_FRAME_MINI_HEADER_SIZE, MEDIA_FRAME_VERSION, MediaError,
    MediaFrameMiniHeader, NonceSource, Scheme, kdf::FrameKey,
};

pub const AV1_OBU_SEQUENCE_HEADER: u8 = 1;
pub const AV1_OBU_TEMPORAL_DELIMITER: u8 = 2;
pub const AV1_OBU_FRAME_HEADER: u8 = 3;
pub const AV1_OBU_TILE_GROUP: u8 = 4;
pub const AV1_OBU_METADATA: u8 = 5;
pub const AV1_OBU_FRAME: u8 = 6;
pub const AV1_OBU_PADDING: u8 = 15;

pub const MAX_OBUS: usize = 256;
pub const MAX_LEB128_BYTES: usize = 8;
pub const MAX_OBU_PAYLOAD: usize = 0x7fff_ffff;

/// Parsed raw OBU span inside an untrusted AV1 frame buffer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ParsedObu {
    pub start: usize,
    pub obu_type: u8,
    pub payload_offset: usize,
    pub payload_len: usize,
}

/// Canonical AV1 OBU entry prepared for manifest hashing and encrypt/decrypt.
#[derive(Debug, Clone)]
pub struct Av1CanonicalEntry<'a> {
    pub obu_type: u8,
    pub head: [u8; 2],
    pub head_len: usize,
    pub payload: &'a [u8],
    pub plain_len: usize,
    pub mini: Option<[u8; MEDIA_FRAME_MINI_HEADER_SIZE]>,
    pub iv: Option<[u8; 12]>,
}

/// Decoded key selector extracted from an encrypted AV1 frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Av1DecryptHeader {
    pub key_version: u32,
    pub key_id: u16,
}

fn parse_leb128(data: &[u8], offset: usize) -> Option<(usize, usize)> {
    let mut value: u64 = 0;
    let mut shift: u32 = 0;
    for i in 0..MAX_LEB128_BYTES {
        let b = *data.get(offset.checked_add(i)?)?;
        let chunk = u64::from(b & 0x7f) << shift;
        value = value.checked_add(chunk)?;
        shift += 7;
        if (b & 0x80) == 0 {
            if value > MAX_OBU_PAYLOAD as u64 {
                return None;
            }
            return Some((usize::try_from(value).ok()?, i + 1));
        }
        if value > MAX_OBU_PAYLOAD as u64 {
            return None;
        }
    }
    None
}

/// Encode a non-negative integer as minimal AV1 LEB128.
pub fn encode_leb128(mut value: usize, out: &mut Vec<u8>) {
    loop {
        let mut b = (value & 0x7f) as u8;
        value >>= 7;
        if value != 0 {
            b |= 0x80;
        }
        out.push(b);
        if value == 0 {
            break;
        }
    }
}

/// Parse a low-overhead AV1 bitstream into its OBU list.
/// Returns `None` on any malformation (fail-closed, never panics).
pub fn parse_av1_obus(data: &[u8]) -> Option<Vec<ParsedObu>> {
    let len = data.len();
    if len == 0 {
        return None;
    }

    let mut result = Vec::new();
    let mut offset = 0usize;

    while offset < len {
        if result.len() >= MAX_OBUS {
            return None;
        }
        let start = offset;
        let header_byte = *data.get(offset)?;
        if (header_byte & 0x80) != 0 {
            return None; // forbidden bit set
        }
        let obu_type = (header_byte >> 3) & 0x0f;
        let extension_flag = (header_byte >> 2) & 0x01;
        let has_size_field = (header_byte >> 1) & 0x01;
        offset = offset.checked_add(1)?;
        if extension_flag == 1 {
            if offset >= len {
                return None;
            }
            offset = offset.checked_add(1)?;
        }

        let payload_len = if has_size_field == 1 {
            let (val, consumed) = parse_leb128(data, offset)?;
            offset = offset.checked_add(consumed)?;
            val
        } else {
            len - offset
        };

        let payload_offset = offset;
        let next = payload_offset.checked_add(payload_len)?;
        if next > len {
            return None;
        }

        result.push(ParsedObu {
            start,
            obu_type,
            payload_offset,
            payload_len,
        });
        offset = next;
    }

    if result.is_empty() {
        None
    } else {
        Some(result)
    }
}

fn build_canonical_entry<'a>(
    data: &'a [u8],
    obu: ParsedObu,
    index: usize,
) -> Result<Option<Av1CanonicalEntry<'a>>, MediaError> {
    if obu.obu_type == AV1_OBU_TEMPORAL_DELIMITER {
        if index == 0
            && obu.payload_len == 0
            && obu.payload_offset == 2
            && data.len() >= 2
            && data[0] == 0x12
            && data[1] == 0x00
        {
            return Ok(None);
        }
        return Err(MediaError::Malformed);
    }

    let is_protected = matches!(obu.obu_type, AV1_OBU_FRAME | AV1_OBU_TILE_GROUP);
    let is_clear = matches!(
        obu.obu_type,
        AV1_OBU_SEQUENCE_HEADER | AV1_OBU_FRAME_HEADER | AV1_OBU_PADDING
    );
    if !is_protected && !is_clear {
        return Err(MediaError::Malformed);
    }

    let first = *data.get(obu.start).ok_or(MediaError::Malformed)?;
    if (first & 0x01) != 0 {
        return Err(MediaError::Malformed); // reserved header bit set
    }
    if (first & 0x02) == 0 {
        return Err(MediaError::Malformed); // has_size_field required
    }

    let mut head = [first | 0x02, 0];
    let head_len = if (first & 0x04) != 0 {
        let ext = *data.get(obu.start + 1).ok_or(MediaError::Malformed)?;
        if (ext & 0x07) != 0 {
            return Err(MediaError::Malformed); // reserved extension bits set
        }
        head[1] = ext;
        2
    } else {
        1
    };

    let end = obu
        .payload_offset
        .checked_add(obu.payload_len)
        .ok_or(MediaError::Malformed)?;
    let payload = data
        .get(obu.payload_offset..end)
        .ok_or(MediaError::Malformed)?;

    Ok(Some(Av1CanonicalEntry {
        obu_type: obu.obu_type,
        head,
        head_len,
        payload,
        plain_len: payload.len(),
        mini: None,
        iv: None,
    }))
}

/// Validate and canonicalize an AV1 frame's OBU list.
pub fn av1_entries(data: &[u8]) -> Result<Vec<Av1CanonicalEntry<'_>>, MediaError> {
    if data.is_empty() {
        return Err(MediaError::Malformed);
    }
    let obus = parse_av1_obus(data).ok_or(MediaError::Malformed)?;
    let mut entries = Vec::with_capacity(obus.len());
    let mut has_protected = false;

    for (i, obu) in obus.into_iter().enumerate() {
        if let Some(entry) = build_canonical_entry(data, obu, i)? {
            if matches!(entry.obu_type, AV1_OBU_FRAME | AV1_OBU_TILE_GROUP) {
                has_protected = true;
            }
            entries.push(entry);
        }
    }

    if !has_protected {
        return Err(MediaError::Malformed);
    }
    Ok(entries)
}

fn av1_manifest(entries: &[Av1CanonicalEntry<'_>]) -> Result<Vec<u8>, MediaError> {
    let count = u16::try_from(entries.len()).map_err(|_| MediaError::Malformed)?;
    let mut out = Vec::new();
    out.extend_from_slice(&count.to_be_bytes());
    for (i, entry) in entries.iter().enumerate() {
        let idx = u16::try_from(i).map_err(|_| MediaError::Malformed)?;
        let plain_len = u32::try_from(entry.plain_len).map_err(|_| MediaError::Malformed)?;
        out.extend_from_slice(&idx.to_be_bytes());
        out.push(entry.obu_type);
        out.push(entry.head_len as u8);
        out.extend_from_slice(&entry.head[..entry.head_len]);
        out.push(u8::from(entry.mini.is_some()));
        out.extend_from_slice(&plain_len.to_be_bytes());
        if let Some(mini) = &entry.mini {
            out.extend_from_slice(mini);
        } else {
            out.extend_from_slice(entry.payload);
        }
    }
    Ok(out)
}

fn build_av1_aad(
    manifest_len: usize,
    manifest_digest: &[u8; 32],
    ordinal: usize,
) -> Result<[u8; 66], MediaError> {
    let mlen = u32::try_from(manifest_len).map_err(|_| MediaError::Malformed)?;
    let ord = u16::try_from(ordinal).map_err(|_| MediaError::Malformed)?;
    let mut aad = [0u8; 66];
    let mut off = 0usize;
    aad[off..off + FRAME_AAD_DOMAIN.len()].copy_from_slice(FRAME_AAD_DOMAIN);
    off += FRAME_AAD_DOMAIN.len();
    aad[off] = MEDIA_FRAME_VERSION;
    aad[off + 1] = Scheme::Av1.as_u8();
    off += 2;
    aad[off..off + 4].copy_from_slice(&mlen.to_be_bytes());
    off += 4;
    aad[off..off + 32].copy_from_slice(manifest_digest);
    off += 32;
    aad[off..off + 2].copy_from_slice(&ord.to_be_bytes());
    Ok(aad)
}

fn sha256_bytes(data: &[u8]) -> [u8; 32] {
    let digest = Sha256::digest(data);
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    out
}

/// Encrypt an AV1 frame using per-OBU v6 framing and a canonical ordered manifest.
pub fn encrypt_av1_frame(
    key: &FrameKey,
    key_version: u32,
    key_id: u16,
    plaintext: &[u8],
    nonce_source: &mut impl NonceSource,
) -> Result<Vec<u8>, MediaError> {
    let mut entries = av1_entries(plaintext)?;
    for entry in &mut entries {
        if !matches!(entry.obu_type, AV1_OBU_FRAME | AV1_OBU_TILE_GROUP) {
            continue;
        }
        let mut iv = [0u8; 12];
        nonce_source.fill_nonce(&mut iv)?;
        let mini = MediaFrameMiniHeader {
            iv,
            key_id,
            key_version,
            scheme: Scheme::Av1.as_u8(),
        }
        .encode();
        entry.iv = Some(iv);
        entry.mini = Some(mini);
    }

    let manifest = av1_manifest(&entries)?;
    let manifest_digest = sha256_bytes(&manifest);
    let mut out = Vec::with_capacity(plaintext.len() + entries.len() * 39);

    for (i, entry) in entries.iter().enumerate() {
        out.extend_from_slice(&entry.head[..entry.head_len]);
        if let (Some(mini), Some(iv)) = (&entry.mini, &entry.iv) {
            let aad = build_av1_aad(manifest.len(), &manifest_digest, i)?;
            let new_payload_len = MEDIA_FRAME_MINI_HEADER_SIZE
                .checked_add(entry.payload.len())
                .and_then(|v| v.checked_add(GCM_TAG_LEN))
                .ok_or(MediaError::Malformed)?;
            encode_leb128(new_payload_len, &mut out);
            out.extend_from_slice(mini);
            let ct_start = out.len();
            out.extend_from_slice(entry.payload);
            let nonce = Nonce::from(*iv);
            let tag = key
                .cipher()
                .encrypt_inout_detached(&nonce, &aad, (&mut out[ct_start..]).into())
                .map_err(|_| MediaError::Internal)?;
            out.extend_from_slice(&tag);
        } else {
            encode_leb128(entry.payload.len(), &mut out);
            out.extend_from_slice(entry.payload);
        }
    }

    Ok(out)
}

/// Prepare and validate an encrypted AV1 frame before key lookup.
///
/// Checks that every protected OBU has a valid v6 mini-header with `scheme == 4`,
/// shares the exact same `(key_version, key_id)`, and uses a distinct 12B IV.
pub fn prepare_av1_decrypt<'a>(
    entries: &mut [Av1CanonicalEntry<'a>],
) -> Result<Av1DecryptHeader, MediaError> {
    let mut header: Option<Av1DecryptHeader> = None;
    let mut seen_ivs: HashSet<[u8; 12]> = HashSet::new();

    for entry in entries.iter_mut() {
        if !matches!(entry.obu_type, AV1_OBU_FRAME | AV1_OBU_TILE_GROUP) {
            continue;
        }
        let mini = MediaFrameMiniHeader::decode(entry.payload)?;
        if mini.scheme != Scheme::Av1.as_u8() {
            return Err(MediaError::Malformed);
        }
        if entry.payload.len() < MEDIA_FRAME_MINI_HEADER_SIZE + GCM_TAG_LEN {
            return Err(MediaError::Malformed);
        }
        if let Some(prev) = header {
            if mini.key_version != prev.key_version || mini.key_id != prev.key_id {
                return Err(MediaError::Malformed);
            }
        } else {
            header = Some(Av1DecryptHeader {
                key_version: mini.key_version,
                key_id: mini.key_id,
            });
        }
        if !seen_ivs.insert(mini.iv) {
            return Err(MediaError::Malformed); // duplicate OBU IV rejected
        }
        let mut mini_bytes = [0u8; MEDIA_FRAME_MINI_HEADER_SIZE];
        mini_bytes.copy_from_slice(&entry.payload[..MEDIA_FRAME_MINI_HEADER_SIZE]);
        entry.mini = Some(mini_bytes);
        entry.iv = Some(mini.iv);
        entry.plain_len = entry.payload.len() - MEDIA_FRAME_MINI_HEADER_SIZE - GCM_TAG_LEN;
    }

    header.ok_or(MediaError::Malformed)
}

/// Authenticate ALL protected OBUs and emit canonical decrypted AV1 output.
pub fn decrypt_av1_entries_with_key(
    key: &FrameKey,
    entries: &[Av1CanonicalEntry<'_>],
) -> Result<Vec<u8>, MediaError> {
    let manifest = av1_manifest(entries)?;
    let manifest_digest = sha256_bytes(&manifest);
    let mut out = Zeroizing::new(Vec::new());

    for (i, entry) in entries.iter().enumerate() {
        out.extend_from_slice(&entry.head[..entry.head_len]);
        if let (Some(_mini), Some(iv)) = (&entry.mini, &entry.iv) {
            let ct_and_tag = entry
                .payload
                .get(MEDIA_FRAME_MINI_HEADER_SIZE..)
                .ok_or(MediaError::Malformed)?;
            if ct_and_tag.len() < GCM_TAG_LEN {
                return Err(MediaError::Malformed);
            }
            let ct_len = ct_and_tag.len() - GCM_TAG_LEN;
            let ct = &ct_and_tag[..ct_len];
            let tag = Tag::try_from(&ct_and_tag[ct_len..]).map_err(|_| MediaError::Malformed)?;
            let aad = build_av1_aad(manifest.len(), &manifest_digest, i)?;

            encode_leb128(ct_len, &mut out);
            let pt_start = out.len();
            out.extend_from_slice(ct);
            let nonce = Nonce::from(*iv);
            key.cipher()
                .decrypt_inout_detached(&nonce, &aad, (&mut out[pt_start..]).into(), &tag)
                .map_err(|_| MediaError::AuthFailed)?;
        } else {
            encode_leb128(entry.payload.len(), &mut out);
            out.extend_from_slice(entry.payload);
        }
    }

    Ok(core::mem::take(&mut *out))
}
