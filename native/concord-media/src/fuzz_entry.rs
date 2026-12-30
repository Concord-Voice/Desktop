//! Shared fuzzing entrypoints used by both `libfuzzer-sys` targets under `fuzz/`
//! and the stable-Rust `fuzz_smoke` integration test in PR CI.

use crate::{
    MediaSession, Scheme,
    av1::{av1_entries, parse_av1_obus, prepare_av1_decrypt},
    h264::{
        locate_h264_boundary, parse_h264_annex_b, parse_h264_decrypt, stuff_h264_bytes,
        unstuff_h264_bytes,
    },
    whole_frame::parse_whole_frame,
};

/// Fuzz AV1 OBU parser and canonicalizer. Must never panic on arbitrary bytes.
pub fn fuzz_av1_parser(data: &[u8]) {
    let _ = parse_av1_obus(data);
    if let Ok(mut entries) = av1_entries(data) {
        let _ = prepare_av1_decrypt(&mut entries);
    }
}

/// Fuzz H.264 Annex-B parser, slice prefix locator, and stuffing round-trip.
pub fn fuzz_h264_parser(data: &[u8]) {
    let _ = parse_h264_annex_b(data);
    let _ = locate_h264_boundary(data);
    let _ = parse_h264_decrypt(data);
    if let Some((&run_byte, payload)) = data.split_first() {
        let preceding = run_byte % 3;
        if let Some(stuffed) = stuff_h264_bytes(payload, preceding) {
            let unstuffed = unstuff_h264_bytes(&stuffed, preceding);
            assert_eq!(unstuffed.as_deref(), Some(payload));
        }
        let _ = unstuff_h264_bytes(payload, preceding);
    }
}

/// Fuzz whole-frame v6 parser/decryptor across Opus, VP8, and VP9.
pub fn fuzz_whole_frame_decrypt(data: &[u8]) {
    for scheme in [Scheme::Opus, Scheme::Vp8, Scheme::Vp9] {
        let _ = parse_whole_frame(data, scheme);
    }
    let mut session = MediaSession::new();
    let _ = session.install_csk(1, &[0x42u8; 32], b"550e8400-e29b-41d4-a716-446655440000", 0);
    for scheme in [1u8, 2u8, 3u8] {
        let _ = session.decrypt_frame(scheme, b"550e8400-e29b-41d4-a716-446655440000", data, 100);
    }
}

/// Fuzz full scheme dispatch across all byte values and arbitrary frame data.
pub fn fuzz_decrypt_dispatch(data: &[u8]) {
    let Some((&scheme, payload)) = data.split_first() else {
        return;
    };
    let mut session = MediaSession::new();
    let sender = b"550e8400-e29b-41d4-a716-446655440000";
    let _ = session.install_peer_csk(1, 0, &[0x11u8; 32], sender, 0);
    let _ = session.decrypt_frame(scheme, sender, payload, 100);
}
