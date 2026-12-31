use concord_media_wasm::{
    CM_DROP_AUTH_FAILED, CM_DROP_UNSUPPORTED, CM_ERR_DESTROYED, CM_ERR_INVALID_ARG, CM_KEY_MISS,
    CM_OK, CONCORD_MEDIA_WASM_ABI_VERSION, WasmCtx, cm_wasm_abi_version, cm_wasm_catch_up_to_epoch,
    cm_wasm_ctx_destroy, cm_wasm_ctx_new, cm_wasm_ctx_zeroize, cm_wasm_current_key_id,
    cm_wasm_current_key_version, cm_wasm_decrypt_frame, cm_wasm_encrypt_frame, cm_wasm_install_csk,
    cm_wasm_install_decrypt_key, cm_wasm_install_encrypt_key, cm_wasm_install_peer_csk,
    cm_wasm_key_buf_ptr, cm_wasm_last_miss_key_id, cm_wasm_last_miss_key_version,
    cm_wasm_max_encrypted_len, cm_wasm_out_len, cm_wasm_out_ptr, cm_wasm_reserve_in,
    cm_wasm_reserve_sender, cm_wasm_revoke_peer, cm_wasm_rotate_epoch,
};

struct CtxGuard(*mut WasmCtx);
impl CtxGuard {
    fn new() -> Self {
        let ptr = cm_wasm_ctx_new();
        assert!(!ptr.is_null());
        Self(ptr)
    }
}
impl Drop for CtxGuard {
    fn drop(&mut self) {
        unsafe { cm_wasm_ctx_destroy(self.0) };
    }
}

unsafe fn write_sender(ctx: *mut WasmCtx, sender: &[u8]) {
    let ptr = unsafe { cm_wasm_reserve_sender(ctx, sender.len()) };
    assert!(!ptr.is_null());
    unsafe { core::ptr::copy_nonoverlapping(sender.as_ptr(), ptr, sender.len()) };
}

unsafe fn write_key(ctx: *mut WasmCtx, key: &[u8; 32]) {
    let ptr = unsafe { cm_wasm_key_buf_ptr(ctx) };
    assert!(!ptr.is_null());
    unsafe { core::ptr::copy_nonoverlapping(key.as_ptr(), ptr, 32) };
}

unsafe fn write_in(ctx: *mut WasmCtx, data: &[u8]) {
    let ptr = unsafe { cm_wasm_reserve_in(ctx, data.len()) };
    assert!(!ptr.is_null());
    if !data.is_empty() {
        unsafe { core::ptr::copy_nonoverlapping(data.as_ptr(), ptr, data.len()) };
    }
}

unsafe fn read_out(ctx: *const WasmCtx) -> Vec<u8> {
    let len = unsafe { cm_wasm_out_len(ctx) };
    if len == 0 {
        return Vec::new();
    }
    let ptr = unsafe { cm_wasm_out_ptr(ctx) };
    unsafe { core::slice::from_raw_parts(ptr, len).to_vec() }
}

#[test]
fn abi_round_trip_key_zeroize_and_miss_metadata() {
    assert_eq!(cm_wasm_abi_version(), CONCORD_MEDIA_WASM_ABI_VERSION);
    assert_eq!(cm_wasm_max_encrypted_len(6, 1024), 0);
    assert_eq!(cm_wasm_max_encrypted_len(1, 0), 39);

    let enc = CtxGuard::new();
    let dec = CtxGuard::new();
    let key = [0x42u8; 32];
    let sender = b"peer-wasm-test";

    unsafe {
        write_key(enc.0, &key);
        assert_eq!(cm_wasm_install_encrypt_key(enc.0, 2, 5, 100.0), CM_OK);
        // Key staging buffer must be zeroized before returning.
        let key_after = core::slice::from_raw_parts(cm_wasm_key_buf_ptr(enc.0), 32);
        assert_eq!(key_after, &[0u8; 32]);
        assert_eq!(cm_wasm_current_key_version(enc.0), 2);
        assert_eq!(cm_wasm_current_key_id(enc.0), 5);

        let pt = b"\xf8hello-opus-wasm";
        write_in(enc.0, pt);
        assert_eq!(cm_wasm_encrypt_frame(enc.0, 1, pt.len()), CM_OK);
        let ct = read_out(enc.0);

        // Missing key populates miss version & id.
        write_sender(dec.0, sender);
        write_in(dec.0, &ct);
        assert_eq!(
            cm_wasm_decrypt_frame(dec.0, 1, sender.len(), ct.len(), 200.0),
            CM_KEY_MISS
        );
        assert_eq!(cm_wasm_last_miss_key_version(dec.0), 2);
        assert_eq!(cm_wasm_last_miss_key_id(dec.0), 5);

        // Wrong key returns AUTH_FAILED.
        write_key(dec.0, &[0x99u8; 32]);
        assert_eq!(
            cm_wasm_install_decrypt_key(dec.0, 2, 5, sender.len(), 200.0),
            CM_OK
        );
        write_in(dec.0, &ct);
        assert_eq!(
            cm_wasm_decrypt_frame(dec.0, 1, sender.len(), ct.len(), 201.0),
            CM_DROP_AUTH_FAILED
        );

        // Correct key decrypts cleanly.
        write_key(dec.0, &key);
        assert_eq!(
            cm_wasm_install_decrypt_key(dec.0, 2, 5, sender.len(), 202.0),
            CM_OK
        );
        write_in(dec.0, &ct);
        assert_eq!(
            cm_wasm_decrypt_frame(dec.0, 1, sender.len(), ct.len(), 203.0),
            CM_OK
        );
        assert_eq!(read_out(dec.0), pt);
    }
}

#[test]
fn validation_csk_rotate_revoke_and_tombstone() {
    let ctx = CtxGuard::new();
    let csk = [0x11u8; 32];
    let sender = b"local-user-1";

    unsafe {
        // Invalid args.
        assert_eq!(
            cm_wasm_install_encrypt_key(ctx.0, 1, 0, f64::NAN),
            CM_ERR_INVALID_ARG
        );
        assert_eq!(
            cm_wasm_install_encrypt_key(ctx.0, 1, 0, -1.0),
            CM_ERR_INVALID_ARG
        );
        assert_eq!(
            cm_wasm_install_encrypt_key(ctx.0, 1, u32::from(u16::MAX) + 1, 0.0),
            CM_ERR_INVALID_ARG
        );
        assert!(cm_wasm_reserve_sender(ctx.0, 257).is_null());
        assert!(cm_wasm_reserve_sender(ctx.0, 0).is_null());

        // CSK install, rotate, catch-up, peer CSK, revoke.
        write_sender(ctx.0, sender);
        write_key(ctx.0, &csk);
        assert_eq!(cm_wasm_install_csk(ctx.0, 1, sender.len(), 10.0), CM_OK);
        assert_eq!(cm_wasm_rotate_epoch(ctx.0, 20.0), CM_OK);
        assert_eq!(cm_wasm_current_key_id(ctx.0), 1);
        assert_eq!(cm_wasm_catch_up_to_epoch(ctx.0, 4, 30.0), CM_OK);
        assert_eq!(cm_wasm_current_key_id(ctx.0), 4);
        write_key(ctx.0, &csk);
        assert_eq!(
            cm_wasm_install_peer_csk(ctx.0, 1, 0, sender.len(), 30.0),
            CM_OK
        );
        assert_eq!(cm_wasm_revoke_peer(ctx.0, sender.len()), CM_OK);

        // HEVC reserved.
        write_in(ctx.0, b"payload");
        assert_eq!(cm_wasm_encrypt_frame(ctx.0, 6, 7), CM_DROP_UNSUPPORTED);

        // Zeroize tombstones context.
        cm_wasm_ctx_zeroize(ctx.0);
        assert!(cm_wasm_key_buf_ptr(ctx.0).is_null());
        assert_eq!(cm_wasm_current_key_version(ctx.0), 0);
        assert_eq!(cm_wasm_current_key_id(ctx.0), -CM_ERR_DESTROYED);
        assert_eq!(cm_wasm_rotate_epoch(ctx.0, 40.0), CM_ERR_DESTROYED);
    }
}
