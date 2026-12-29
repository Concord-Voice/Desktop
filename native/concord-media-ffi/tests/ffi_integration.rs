use core::ptr;
use std::sync::{Arc, Barrier};
use std::thread;

use concord_media_ffi::{
    CM_DROP_UNSUPPORTED, CM_ERR_BUFFER_TOO_SMALL, CM_ERR_DESTROYED, CM_ERR_INVALID_ARG,
    CM_ERR_UNSUPPORTED, CM_KEY_MISS, CM_OK, CM_SCHEME_AV1, CM_SCHEME_H264, CM_SCHEME_HEVC,
    CM_SCHEME_OPUS, CM_SCHEME_VP8, CM_SCHEME_VP9, CONCORD_MEDIA_ABI_VERSION, CmCtx, CmKeyMiss,
    cm_abi_version, cm_catch_up_to_epoch, cm_ctx_destroy, cm_ctx_new, cm_ctx_zeroize,
    cm_current_key_id, cm_current_key_version, cm_decrypt_frame, cm_encrypt_frame, cm_install_csk,
    cm_install_decrypt_key, cm_install_peer_csk, cm_max_encrypted_len, cm_revoke_peer,
    cm_rotate_epoch, cm_set_min_key_version,
};

const CSK: [u8; 32] = [0x33u8; 32];
const LOCAL_UUID: [u8; 16] = [
    0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x47, 0x88, 0x99, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff, 0x01,
];
const PEER_UUID: [u8; 16] = [
    0x55, 0x0e, 0x84, 0x00, 0xe2, 0x9b, 0x41, 0xd4, 0xa7, 0x16, 0x44, 0x66, 0x55, 0x44, 0x00, 0x00,
];

struct CtxGuard(*mut CmCtx);

impl CtxGuard {
    fn new() -> Self {
        let ptr = cm_ctx_new();
        assert!(!ptr.is_null());
        Self(ptr)
    }

    fn as_ptr(&self) -> *mut CmCtx {
        self.0
    }
}

impl Drop for CtxGuard {
    fn drop(&mut self) {
        unsafe {
            cm_ctx_destroy(self.0);
        }
    }
}

#[derive(Clone, Copy)]
struct SharedCtx(*mut CmCtx);
unsafe impl Send for SharedCtx {}
unsafe impl Sync for SharedCtx {}

#[test]
fn abi_version_and_null_safety() {
    assert_eq!(cm_abi_version(), CONCORD_MEDIA_ABI_VERSION);
    assert_eq!(cm_abi_version(), 1);
    unsafe {
        cm_ctx_zeroize(ptr::null_mut());
        cm_ctx_destroy(ptr::null_mut());
    }
}

#[test]
fn zeroize_tombstones_all_operations() {
    let ctx = CtxGuard::new();
    let p = ctx.as_ptr();
    unsafe {
        assert_eq!(
            cm_install_csk(p, 1, CSK.as_ptr(), LOCAL_UUID.as_ptr(), ptr::null(), 0),
            CM_OK
        );
        cm_ctx_zeroize(p);
        // Idempotent zeroize
        cm_ctx_zeroize(p);

        assert_eq!(
            cm_install_csk(p, 2, CSK.as_ptr(), LOCAL_UUID.as_ptr(), ptr::null(), 0),
            CM_ERR_DESTROYED
        );
        assert_eq!(
            cm_install_peer_csk(p, 1, 0, CSK.as_ptr(), PEER_UUID.as_ptr(), ptr::null(), 0),
            CM_ERR_DESTROYED
        );
        assert_eq!(
            cm_install_decrypt_key(p, 1, 0, CSK.as_ptr(), PEER_UUID.as_ptr()),
            CM_ERR_DESTROYED
        );
        let mut kid = 0u16;
        assert_eq!(cm_rotate_epoch(p, &mut kid), CM_ERR_DESTROYED);
        assert_eq!(cm_catch_up_to_epoch(p, 1), CM_ERR_DESTROYED);
        assert_eq!(cm_set_min_key_version(p, 2), CM_ERR_DESTROYED);
        assert_eq!(cm_revoke_peer(p, PEER_UUID.as_ptr()), CM_ERR_DESTROYED);
        assert_eq!(cm_current_key_id(p, &mut kid), CM_ERR_DESTROYED);
        let mut ver = 0u32;
        assert_eq!(cm_current_key_version(p, &mut ver), CM_ERR_DESTROYED);

        let pt = [0xf8u8, 0x01, 0x02];
        let mut out = [0u8; 128];
        let mut out_len = 0usize;
        assert_eq!(
            cm_encrypt_frame(
                p,
                CM_SCHEME_OPUS,
                pt.as_ptr(),
                pt.len(),
                out.as_mut_ptr(),
                out.len(),
                &mut out_len
            ),
            CM_ERR_DESTROYED
        );
        let wire = [0u8; 40];
        let mut miss = CmKeyMiss::default();
        assert_eq!(
            cm_decrypt_frame(
                p,
                CM_SCHEME_OPUS,
                PEER_UUID.as_ptr(),
                wire.as_ptr(),
                wire.len(),
                out.as_mut_ptr(),
                out.len(),
                &mut out_len,
                &mut miss
            ),
            CM_ERR_DESTROYED
        );
    }
}

#[test]
fn validation_guards_salt_key_version_zero_and_hevc() {
    let ctx = CtxGuard::new();
    let p = ctx.as_ptr();
    let salt = [0x01u8; 4];

    unsafe {
        // opt_session_salt rejected in v6
        assert_eq!(
            cm_install_csk(
                p,
                1,
                CSK.as_ptr(),
                LOCAL_UUID.as_ptr(),
                salt.as_ptr(),
                salt.len()
            ),
            CM_ERR_UNSUPPORTED
        );
        assert_eq!(
            cm_install_csk(p, 1, CSK.as_ptr(), LOCAL_UUID.as_ptr(), salt.as_ptr(), 0),
            CM_ERR_UNSUPPORTED
        );
        assert_eq!(
            cm_install_csk(p, 1, CSK.as_ptr(), LOCAL_UUID.as_ptr(), ptr::null(), 1),
            CM_ERR_UNSUPPORTED
        );
        assert_eq!(
            cm_install_peer_csk(
                p,
                1,
                0,
                CSK.as_ptr(),
                PEER_UUID.as_ptr(),
                salt.as_ptr(),
                salt.len()
            ),
            CM_ERR_UNSUPPORTED
        );

        // key_version == 0 rejected
        assert_eq!(
            cm_install_csk(p, 0, CSK.as_ptr(), LOCAL_UUID.as_ptr(), ptr::null(), 0),
            CM_ERR_INVALID_ARG
        );
        assert_eq!(
            cm_install_peer_csk(p, 0, 0, CSK.as_ptr(), PEER_UUID.as_ptr(), ptr::null(), 0),
            CM_ERR_INVALID_ARG
        );
        assert_eq!(
            cm_install_decrypt_key(p, 0, 0, CSK.as_ptr(), PEER_UUID.as_ptr()),
            CM_ERR_INVALID_ARG
        );
        assert_eq!(cm_set_min_key_version(p, 0), CM_ERR_INVALID_ARG);

        // HEVC reserved scheme
        assert_eq!(cm_max_encrypted_len(CM_SCHEME_HEVC, 100), 0);
        assert_eq!(
            cm_install_csk(p, 1, CSK.as_ptr(), LOCAL_UUID.as_ptr(), ptr::null(), 0),
            CM_OK
        );
        let pt = [1u8, 2, 3, 4];
        let mut out = [0u8; 128];
        let mut out_len = 999usize;
        assert_eq!(
            cm_encrypt_frame(
                p,
                CM_SCHEME_HEVC,
                pt.as_ptr(),
                pt.len(),
                out.as_mut_ptr(),
                out.len(),
                &mut out_len
            ),
            CM_DROP_UNSUPPORTED
        );
        assert_eq!(out_len, 0);
    }
}

#[test]
fn key_miss_then_install_peer_csk_recovery_round_trip() {
    let sender = CtxGuard::new();
    let receiver = CtxGuard::new();

    unsafe {
        assert_eq!(
            cm_install_csk(
                sender.as_ptr(),
                4,
                CSK.as_ptr(),
                PEER_UUID.as_ptr(),
                ptr::null(),
                0
            ),
            CM_OK
        );
        let mut new_kid = 0u16;
        assert_eq!(cm_rotate_epoch(sender.as_ptr(), &mut new_kid), CM_OK);
        assert_eq!(new_kid, 1);

        assert_eq!(
            cm_install_csk(
                receiver.as_ptr(),
                4,
                CSK.as_ptr(),
                LOCAL_UUID.as_ptr(),
                ptr::null(),
                0
            ),
            CM_OK
        );

        let samples: &[(u8, &[u8])] = &[
            (CM_SCHEME_OPUS, b"\xf8\x01\x02\x03\x04\x05"),
            (CM_SCHEME_VP9, b"\x82\x49\x83\x42\x10\x20\x30"),
            (
                CM_SCHEME_AV1,
                &[0x12, 0x00, 0x0a, 0x02, 0xaa, 0xbb, 0x32, 0x04, 1, 2, 3, 4],
            ),
            (
                CM_SCHEME_H264,
                &[0x00, 0x00, 0x00, 0x01, 0x65, 0xb8, 0x11, 0x22, 0x33, 0x44],
            ),
        ];

        for &(scheme, plaintext) in samples {
            let cap = cm_max_encrypted_len(scheme, plaintext.len());
            assert!(cap > plaintext.len());
            let mut wire = vec![0u8; cap];
            let mut wire_len = 0usize;
            assert_eq!(
                cm_encrypt_frame(
                    sender.as_ptr(),
                    scheme,
                    plaintext.as_ptr(),
                    plaintext.len(),
                    wire.as_mut_ptr(),
                    wire.len(),
                    &mut wire_len
                ),
                CM_OK
            );
            wire.truncate(wire_len);

            let mut out = vec![0u8; wire_len + 64];
            let mut out_len = 0usize;
            let mut miss = CmKeyMiss {
                sender_uuid16: [0xff; 16],
                key_version: 99,
                key_id: 99,
                reserved: 99,
            };

            if scheme == CM_SCHEME_OPUS {
                // First decrypt misses before peer key is provisioned.
                assert_eq!(
                    cm_decrypt_frame(
                        receiver.as_ptr(),
                        scheme,
                        PEER_UUID.as_ptr(),
                        wire.as_ptr(),
                        wire.len(),
                        out.as_mut_ptr(),
                        out.len(),
                        &mut out_len,
                        &mut miss
                    ),
                    CM_KEY_MISS
                );
                assert_eq!(out_len, 0);
                assert_eq!(miss.sender_uuid16, PEER_UUID);
                assert_eq!(miss.key_version, 4);
                assert_eq!(miss.key_id, 1);
                assert_eq!(miss.reserved, 0);

                // Provision peer CSK for (v=4, key_id=1) and recover.
                assert_eq!(
                    cm_install_peer_csk(
                        receiver.as_ptr(),
                        miss.key_version,
                        miss.key_id,
                        CSK.as_ptr(),
                        PEER_UUID.as_ptr(),
                        ptr::null(),
                        0
                    ),
                    CM_OK
                );
            }

            assert_eq!(
                cm_decrypt_frame(
                    receiver.as_ptr(),
                    scheme,
                    PEER_UUID.as_ptr(),
                    wire.as_ptr(),
                    wire.len(),
                    out.as_mut_ptr(),
                    out.len(),
                    &mut out_len,
                    &mut miss
                ),
                CM_OK
            );
            assert_eq!(miss, CmKeyMiss::default());
            let expected_pt = if scheme == CM_SCHEME_AV1 {
                &plaintext[2..] // leading 12 00 TD stripped
            } else {
                plaintext
            };
            assert_eq!(&out[..out_len], expected_pt);
        }
    }
}

#[test]
fn overlapping_buffers_dtx_null_zero_and_buffer_too_small_canary() {
    let ctx = CtxGuard::new();
    let p = ctx.as_ptr();
    unsafe {
        assert_eq!(
            cm_install_csk(p, 1, CSK.as_ptr(), LOCAL_UUID.as_ptr(), ptr::null(), 0),
            CM_OK
        );
        assert_eq!(
            cm_install_peer_csk(p, 1, 0, CSK.as_ptr(), PEER_UUID.as_ptr(), ptr::null(), 0),
            CM_OK
        );

        // (NULL, 0) DTX frames for Opus, VP8, VP9
        for scheme in [CM_SCHEME_OPUS, CM_SCHEME_VP8, CM_SCHEME_VP9] {
            let mut out_len = 777usize;
            assert_eq!(
                cm_encrypt_frame(p, scheme, ptr::null(), 0, ptr::null_mut(), 0, &mut out_len),
                CM_OK
            );
            assert_eq!(out_len, 0);

            out_len = 777usize;
            let mut miss = CmKeyMiss::default();
            assert_eq!(
                cm_decrypt_frame(
                    p,
                    scheme,
                    PEER_UUID.as_ptr(),
                    ptr::null(),
                    0,
                    ptr::null_mut(),
                    0,
                    &mut out_len,
                    &mut miss
                ),
                CM_OK
            );
            assert_eq!(out_len, 0);
        }

        // Overlapping buffers rejected
        let mut shared = [0xf8u8; 128];
        let mut out_len = 0usize;
        assert_eq!(
            cm_encrypt_frame(
                p,
                CM_SCHEME_OPUS,
                shared.as_ptr(),
                16,
                shared.as_mut_ptr(),
                64,
                &mut out_len
            ),
            CM_ERR_INVALID_ARG
        );
        assert_eq!(
            cm_encrypt_frame(
                p,
                CM_SCHEME_OPUS,
                shared.as_ptr(),
                16,
                shared.as_mut_ptr().add(4),
                64,
                &mut out_len
            ),
            CM_ERR_INVALID_ARG
        );
        assert_eq!(
            cm_decrypt_frame(
                p,
                CM_SCHEME_OPUS,
                PEER_UUID.as_ptr(),
                shared.as_ptr(),
                48,
                shared.as_mut_ptr().add(8),
                48,
                &mut out_len,
                ptr::null_mut()
            ),
            CM_ERR_INVALID_ARG
        );

        // CM_ERR_BUFFER_TOO_SMALL preserves canary on both encrypt and decrypt
        let pt = [0xf8u8, 1, 2, 3, 4, 5, 6, 7];
        let expected_wire_len = pt.len() + 39;
        let mut enc_canary = vec![0xAAu8; expected_wire_len];
        assert_eq!(
            cm_encrypt_frame(
                p,
                CM_SCHEME_OPUS,
                pt.as_ptr(),
                pt.len(),
                enc_canary.as_mut_ptr(),
                expected_wire_len - 1,
                &mut out_len
            ),
            CM_ERR_BUFFER_TOO_SMALL
        );
        assert_eq!(out_len, expected_wire_len);
        assert!(enc_canary.iter().all(|&b| b == 0xAA));

        // Encrypt properly, then test decrypt CM_ERR_BUFFER_TOO_SMALL canary
        let mut wire = vec![0u8; expected_wire_len];
        assert_eq!(
            cm_encrypt_frame(
                p,
                CM_SCHEME_OPUS,
                pt.as_ptr(),
                pt.len(),
                wire.as_mut_ptr(),
                wire.len(),
                &mut out_len
            ),
            CM_OK
        );
        assert_eq!(
            cm_install_peer_csk(p, 1, 0, CSK.as_ptr(), LOCAL_UUID.as_ptr(), ptr::null(), 0),
            CM_OK
        );
        let mut dec_canary = vec![0x55u8; pt.len()];
        assert_eq!(
            cm_decrypt_frame(
                p,
                CM_SCHEME_OPUS,
                LOCAL_UUID.as_ptr(),
                wire.as_ptr(),
                wire.len(),
                dec_canary.as_mut_ptr(),
                pt.len() - 1,
                &mut out_len,
                ptr::null_mut()
            ),
            CM_ERR_BUFFER_TOO_SMALL
        );
        assert_eq!(out_len, pt.len());
        assert!(dec_canary.iter().all(|&b| b == 0x55));
    }
}

#[test]
fn multithreaded_concurrent_encrypt_decrypt_rotate_revoke_stress() {
    let ctx = CtxGuard::new();
    let shared = SharedCtx(ctx.as_ptr());

    unsafe {
        assert_eq!(
            cm_install_csk(
                shared.0,
                1,
                CSK.as_ptr(),
                LOCAL_UUID.as_ptr(),
                ptr::null(),
                0
            ),
            CM_OK
        );
        assert_eq!(
            cm_install_peer_csk(
                shared.0,
                1,
                0,
                CSK.as_ptr(),
                LOCAL_UUID.as_ptr(),
                ptr::null(),
                0
            ),
            CM_OK
        );
        assert_eq!(
            cm_install_peer_csk(
                shared.0,
                1,
                0,
                CSK.as_ptr(),
                PEER_UUID.as_ptr(),
                ptr::null(),
                0
            ),
            CM_OK
        );
    }

    // Prepare a valid peer ciphertext at v=1, key_id=0 for decrypt workers.
    let peer_sender = CtxGuard::new();
    let mut peer_wire = vec![0u8; 128];
    let mut peer_wire_len = 0usize;
    let peer_pt = [0xf8u8, 0xaa, 0xbb, 0xcc, 0xdd];
    unsafe {
        assert_eq!(
            cm_install_csk(
                peer_sender.as_ptr(),
                1,
                CSK.as_ptr(),
                PEER_UUID.as_ptr(),
                ptr::null(),
                0
            ),
            CM_OK
        );
        assert_eq!(
            cm_encrypt_frame(
                peer_sender.as_ptr(),
                CM_SCHEME_OPUS,
                peer_pt.as_ptr(),
                peer_pt.len(),
                peer_wire.as_mut_ptr(),
                peer_wire.len(),
                &mut peer_wire_len
            ),
            CM_OK
        );
    }
    peer_wire.truncate(peer_wire_len);

    let barrier = Arc::new(Barrier::new(6));
    let mut handles = Vec::new();

    // 2 encryptor + self-decryptor threads
    for t in 0..2u8 {
        let b = Arc::clone(&barrier);
        handles.push(thread::spawn(move || {
            let ctx = shared;
            b.wait();
            let pt = [0xf8u8, t, 0x10, 0x20, 0x30, 0x40];
            let mut wire = [0u8; 128];
            let mut out = [0u8; 128];
            for _ in 0..200 {
                let mut wlen = 0usize;
                let st = unsafe {
                    cm_encrypt_frame(
                        ctx.0,
                        CM_SCHEME_OPUS,
                        pt.as_ptr(),
                        pt.len(),
                        wire.as_mut_ptr(),
                        wire.len(),
                        &mut wlen,
                    )
                };
                assert_eq!(st, CM_OK);

                let mut olen = 0usize;
                let mut miss = CmKeyMiss::default();
                let dst = unsafe {
                    cm_decrypt_frame(
                        ctx.0,
                        CM_SCHEME_OPUS,
                        LOCAL_UUID.as_ptr(),
                        wire.as_ptr(),
                        wlen,
                        out.as_mut_ptr(),
                        out.len(),
                        &mut olen,
                        &mut miss,
                    )
                };
                // Concurrent rotate_epoch may leave self key slightly ahead or within overlap.
                assert!(matches!(dst, CM_OK | CM_KEY_MISS));
                if dst == CM_OK {
                    assert_eq!(&out[..olen], &pt);
                }
            }
        }));
    }

    // 2 peer decryptor threads (observe CM_OK before revoke, then CM_KEY_MISS after)
    for _ in 0..2 {
        let b = Arc::clone(&barrier);
        let wire_copy = peer_wire.clone();
        handles.push(thread::spawn(move || {
            let ctx = shared;
            b.wait();
            let mut out = [0u8; 128];
            for _ in 0..200 {
                let mut olen = 0usize;
                let mut miss = CmKeyMiss::default();
                let st = unsafe {
                    cm_decrypt_frame(
                        ctx.0,
                        CM_SCHEME_OPUS,
                        PEER_UUID.as_ptr(),
                        wire_copy.as_ptr(),
                        wire_copy.len(),
                        out.as_mut_ptr(),
                        out.len(),
                        &mut olen,
                        &mut miss,
                    )
                };
                assert!(matches!(st, CM_OK | CM_KEY_MISS));
            }
        }));
    }

    // 1 rotator thread
    {
        let b = Arc::clone(&barrier);
        handles.push(thread::spawn(move || {
            let ctx = shared;
            b.wait();
            for _ in 0..8 {
                let mut kid = 0u16;
                let st = unsafe { cm_rotate_epoch(ctx.0, &mut kid) };
                assert_eq!(st, CM_OK);
                let mut cur = 0u16;
                assert_eq!(unsafe { cm_current_key_id(ctx.0, &mut cur) }, CM_OK);
                assert!(cur >= kid);
            }
        }));
    }

    // 1 revoker + re-installer thread
    {
        let b = Arc::clone(&barrier);
        handles.push(thread::spawn(move || {
            let ctx = shared;
            b.wait();
            for i in 0..20 {
                if i % 2 == 0 {
                    assert_eq!(unsafe { cm_revoke_peer(ctx.0, PEER_UUID.as_ptr()) }, CM_OK);
                } else {
                    assert_eq!(
                        unsafe {
                            cm_install_peer_csk(
                                ctx.0,
                                1,
                                0,
                                CSK.as_ptr(),
                                PEER_UUID.as_ptr(),
                                ptr::null(),
                                0,
                            )
                        },
                        CM_OK
                    );
                }
            }
        }));
    }

    for h in handles {
        h.join().expect("worker thread panicked");
    }

    unsafe {
        cm_ctx_zeroize(shared.0);
    }
}

#[test]
fn encrypt_and_decrypt_reject_lengths_above_isize_max() {
    let ctx = cm_ctx_new();
    assert!(!ctx.is_null());
    let in_buf = [0u8; 16];
    let mut out_buf = [0u8; 64];
    let mut out_len = 999usize;

    let enc_in = unsafe {
        cm_encrypt_frame(
            ctx,
            CM_SCHEME_OPUS,
            in_buf.as_ptr(),
            usize::MAX,
            out_buf.as_mut_ptr(),
            out_buf.len(),
            &mut out_len,
        )
    };
    assert_eq!(enc_in, CM_ERR_INVALID_ARG);
    assert_eq!(out_len, 0);

    out_len = 999;
    let enc_out = unsafe {
        cm_encrypt_frame(
            ctx,
            CM_SCHEME_OPUS,
            in_buf.as_ptr(),
            in_buf.len(),
            out_buf.as_mut_ptr(),
            usize::MAX,
            &mut out_len,
        )
    };
    assert_eq!(enc_out, CM_ERR_INVALID_ARG);
    assert_eq!(out_len, 0);

    out_len = 999;
    let dec_in = unsafe {
        cm_decrypt_frame(
            ctx,
            CM_SCHEME_OPUS,
            PEER_UUID.as_ptr(),
            in_buf.as_ptr(),
            usize::MAX,
            out_buf.as_mut_ptr(),
            out_buf.len(),
            &mut out_len,
            ptr::null_mut(),
        )
    };
    assert_eq!(dec_in, CM_ERR_INVALID_ARG);
    assert_eq!(out_len, 0);

    out_len = 999;
    let dec_out = unsafe {
        cm_decrypt_frame(
            ctx,
            CM_SCHEME_OPUS,
            PEER_UUID.as_ptr(),
            in_buf.as_ptr(),
            in_buf.len(),
            out_buf.as_mut_ptr(),
            usize::MAX,
            &mut out_len,
            ptr::null_mut(),
        )
    };
    assert_eq!(dec_out, CM_ERR_INVALID_ARG);
    assert_eq!(out_len, 0);

    unsafe { cm_ctx_destroy(ctx) };
}
