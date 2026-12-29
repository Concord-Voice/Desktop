//! RFC-4122 16-byte UUID to canonical 36-byte lowercase hyphenated ASCII formatter.

const HEX_LOWER: &[u8; 16] = b"0123456789abcdef";

/// Format raw 16-byte UUID into canonical lowercase hyphenated RFC-4122 ASCII
/// (`xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`), matching TypeScript's
/// `UTF-8(senderUserId)` HKDF `info` input byte-for-byte.
#[must_use]
pub fn format_uuid16_ascii(uuid16: &[u8; 16]) -> [u8; 36] {
    let mut out = [0u8; 36];
    let mut oi = 0usize;
    for (i, &b) in uuid16.iter().enumerate() {
        if matches!(i, 4 | 6 | 8 | 10) {
            out[oi] = b'-';
            oi += 1;
        }
        out[oi] = HEX_LOWER[(b >> 4) as usize];
        out[oi + 1] = HEX_LOWER[(b & 0x0f) as usize];
        oi += 2;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::format_uuid16_ascii;

    #[test]
    fn formats_canonical_lowercase_uuid() {
        let bytes: [u8; 16] = [
            0x55, 0x0e, 0x84, 0x00, 0xe2, 0x9b, 0x41, 0xd4, 0xa7, 0x16, 0x44, 0x66, 0x55, 0x44,
            0x00, 0x00,
        ];
        assert_eq!(
            &format_uuid16_ascii(&bytes),
            b"550e8400-e29b-41d4-a716-446655440000"
        );
    }
}
