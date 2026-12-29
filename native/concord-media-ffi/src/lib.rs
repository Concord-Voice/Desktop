//! Panic-safe C11 ABI wrapper over `concord-media`.
//!
//! Matches `include/concord_media_v6.h` symbol-for-symbol.

use core::ptr;
use core::slice;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::RwLock;
use std::time::Instant;

use concord_media::{
    MediaError, MediaSession, OsNonceSource, Scheme,
    av1::{av1_entries, decrypt_av1_entries_with_key, prepare_av1_decrypt},
    format_uuid16_ascii,
    h264::{decrypt_h264_with_key, parse_h264_decrypt},
    max_encrypted_len,
    session::{DecryptLookup, encrypt_with_snapshot, resolve_lookup},
    whole_frame::{decrypt_whole_frame_with_key, parse_whole_frame},
};
use zeroize::Zeroize;

pub const CONCORD_MEDIA_ABI_VERSION: u32 = 1;

pub type CmScheme = u8;
pub type CmStatus = i32;

pub const CM_SCHEME_OPUS: CmScheme = 1;
pub const CM_SCHEME_VP8: CmScheme = 2;
pub const CM_SCHEME_VP9: CmScheme = 3;
pub const CM_SCHEME_AV1: CmScheme = 4;
pub const CM_SCHEME_H264: CmScheme = 5;
pub const CM_SCHEME_HEVC: CmScheme = 6;

pub const CM_OK: CmStatus = 0;
pub const CM_KEY_MISS: CmStatus = 1;
pub const CM_DROP_AUTH_FAILED: CmStatus = 2;
pub const CM_DROP_MALFORMED: CmStatus = 3;
pub const CM_DROP_UNENCRYPTED: CmStatus = 4;
pub const CM_DROP_UNSUPPORTED: CmStatus = 5;

pub const CM_ERR_INVALID_ARG: CmStatus = 10;
pub const CM_ERR_BUFFER_TOO_SMALL: CmStatus = 11;
pub const CM_ERR_NO_ENCRYPT_KEY: CmStatus = 12;
pub const CM_ERR_VERSION_DOWNGRADE: CmStatus = 13;
pub const CM_ERR_EPOCH_DOWNGRADE: CmStatus = 14;
pub const CM_ERR_EPOCH_GAP_TOO_LARGE: CmStatus = 15;
pub const CM_ERR_UNSUPPORTED: CmStatus = 16;
pub const CM_ERR_DESTROYED: CmStatus = 17;
pub const CM_ERR_INTERNAL: CmStatus = 18;

/// Key-miss descriptor matching `struct CmKeyMiss` in `concord_media_v6.h`.
#[repr(C)]
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct CmKeyMiss {
    pub sender_uuid16: [u8; 16],
    pub key_version: u32,
    pub key_id: u16,
    pub reserved: u16,
}

const _: () = assert!(core::mem::size_of::<CmKeyMiss>() == 24);
const _: () = assert!(core::mem::align_of::<CmKeyMiss>() == 4);

/// Opaque, thread-safe context handle.
pub struct CmCtx {
    session: RwLock<MediaSession>,
    created_at: Instant,
}

impl CmCtx {
    fn new() -> Self {
        Self {
            session: RwLock::new(MediaSession::new()),
            created_at: Instant::now(),
        }
    }

    #[inline]
    fn now_ms(&self) -> u64 {
        u64::try_from(self.created_at.elapsed().as_millis()).unwrap_or(u64::MAX)
    }
}

fn map_error(err: MediaError) -> CmStatus {
    match err {
        MediaError::KeyMiss { .. } => CM_KEY_MISS,
        MediaError::AuthFailed => CM_DROP_AUTH_FAILED,
        MediaError::Malformed => CM_DROP_MALFORMED,
        MediaError::Unencrypted => CM_DROP_UNENCRYPTED,
        MediaError::Unsupported => CM_DROP_UNSUPPORTED,
        MediaError::InvalidArg => CM_ERR_INVALID_ARG,
        MediaError::BufferTooSmall { .. } => CM_ERR_BUFFER_TOO_SMALL,
        MediaError::NoEncryptKey => CM_ERR_NO_ENCRYPT_KEY,
        MediaError::VersionDowngrade => CM_ERR_VERSION_DOWNGRADE,
        MediaError::EpochDowngrade => CM_ERR_EPOCH_DOWNGRADE,
        MediaError::EpochGapTooLarge => CM_ERR_EPOCH_GAP_TOO_LARGE,
        MediaError::Destroyed => CM_ERR_DESTROYED,
        MediaError::Internal => CM_ERR_INTERNAL,
    }
}

#[inline]
fn validate_v6_salt(
    opt_session_salt: *const u8,
    opt_session_salt_len: usize,
) -> Result<(), CmStatus> {
    if !opt_session_salt.is_null() || opt_session_salt_len != 0 {
        return Err(CM_ERR_UNSUPPORTED);
    }
    Ok(())
}

/// Convert a raw C input `(ptr, len)` to `&[u8]`, mapping `(NULL, 0)` safely to `&[]`.
unsafe fn read_slice<'a>(ptr: *const u8, len: usize) -> Result<&'a [u8], CmStatus> {
    if len == 0 {
        return Ok(&[]);
    }
    if ptr.is_null() || len > isize::MAX as usize {
        return Err(CM_ERR_INVALID_ARG);
    }
    Ok(unsafe { slice::from_raw_parts(ptr, len) })
}

/// Convert a raw C fixed-size `[u8; N]` pointer into a copied array.
unsafe fn read_array<const N: usize>(ptr: *const u8) -> Result<[u8; N], CmStatus> {
    if ptr.is_null() {
        return Err(CM_ERR_INVALID_ARG);
    }
    let mut out = [0u8; N];
    unsafe {
        ptr::copy_nonoverlapping(ptr, out.as_mut_ptr(), N);
    }
    Ok(out)
}

/// Return `true` if `[a, a + a_len)` overlaps `[b, b + b_len)`.
fn ranges_overlap(a: *const u8, a_len: usize, b: *const u8, b_len: usize) -> bool {
    if a_len == 0 || b_len == 0 {
        return false;
    }
    let a_start = a.addr();
    let b_start = b.addr();
    let a_end = a_start.saturating_add(a_len);
    let b_end = b_start.saturating_add(b_len);
    a_start < b_end && b_start < a_end
}

/// Write materialized output bytes into caller buffer after validating capacity & non-overlap.
unsafe fn write_output(
    out_buf: *mut u8,
    out_cap: usize,
    out_len: *mut usize,
    data: &[u8],
) -> CmStatus {
    if data.len() > out_cap {
        unsafe { *out_len = data.len() };
        return CM_ERR_BUFFER_TOO_SMALL;
    }
    if !data.is_empty() {
        if out_buf.is_null() {
            return CM_ERR_INVALID_ARG;
        }
        unsafe {
            ptr::copy_nonoverlapping(data.as_ptr(), out_buf, data.len());
        }
    }
    unsafe { *out_len = data.len() };
    CM_OK
}

fn guard_status<F: FnOnce() -> CmStatus>(f: F) -> CmStatus {
    catch_unwind(AssertUnwindSafe(f)).unwrap_or(CM_ERR_INTERNAL)
}

#[unsafe(no_mangle)]
pub extern "C" fn cm_abi_version() -> u32 {
    catch_unwind(|| CONCORD_MEDIA_ABI_VERSION).unwrap_or(0)
}

#[unsafe(no_mangle)]
pub extern "C" fn cm_ctx_new() -> *mut CmCtx {
    catch_unwind(|| Box::into_raw(Box::new(CmCtx::new()))).unwrap_or(ptr::null_mut())
}

/// # Safety
/// `ctx` must be `NULL` or a valid pointer returned by `cm_ctx_new`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cm_ctx_zeroize(ctx: *mut CmCtx) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        if ctx.is_null() {
            return;
        }
        let ctx_ref = unsafe { &*ctx };
        let mut session = ctx_ref.session.write().unwrap_or_else(|e| e.into_inner());
        session.zeroize_and_destroy();
    }));
}

/// # Safety
/// `ctx` must be `NULL` or a valid pointer returned by `cm_ctx_new`, and all
/// concurrent calls using `ctx` must have finished.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cm_ctx_destroy(ctx: *mut CmCtx) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        if ctx.is_null() {
            return;
        }
        let boxed = unsafe { Box::from_raw(ctx) };
        {
            let mut session = boxed.session.write().unwrap_or_else(|e| e.into_inner());
            session.zeroize_and_destroy();
        }
        drop(boxed);
    }));
}

/// # Safety
/// Pointer arguments must satisfy the `concord_media_v6.h` contract.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cm_install_csk(
    ctx: *mut CmCtx,
    key_version: u32,
    csk32: *const u8,
    local_uuid16: *const u8,
    opt_session_salt: *const u8,
    opt_session_salt_len: usize,
) -> CmStatus {
    guard_status(|| {
        if ctx.is_null() || key_version == 0 {
            return CM_ERR_INVALID_ARG;
        }
        if let Err(code) = validate_v6_salt(opt_session_salt, opt_session_salt_len) {
            return code;
        }
        let mut csk = match unsafe { read_array::<32>(csk32) } {
            Ok(v) => v,
            Err(code) => return code,
        };
        let uuid16 = match unsafe { read_array::<16>(local_uuid16) } {
            Ok(v) => v,
            Err(code) => {
                csk.zeroize();
                return code;
            }
        };
        let sender_ascii = format_uuid16_ascii(&uuid16);
        let ctx_ref = unsafe { &*ctx };
        let res = match ctx_ref.session.write() {
            Ok(mut session) => session
                .install_csk(key_version, &csk, &sender_ascii, ctx_ref.now_ms())
                .map_or_else(map_error, |()| CM_OK),
            Err(_) => CM_ERR_INTERNAL,
        };
        csk.zeroize();
        res
    })
}

/// # Safety
/// Pointer arguments must satisfy the `concord_media_v6.h` contract.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cm_install_peer_csk(
    ctx: *mut CmCtx,
    key_version: u32,
    key_id: u16,
    csk32: *const u8,
    peer_uuid16: *const u8,
    opt_session_salt: *const u8,
    opt_session_salt_len: usize,
) -> CmStatus {
    guard_status(|| {
        if ctx.is_null() || key_version == 0 {
            return CM_ERR_INVALID_ARG;
        }
        if let Err(code) = validate_v6_salt(opt_session_salt, opt_session_salt_len) {
            return code;
        }
        let mut csk = match unsafe { read_array::<32>(csk32) } {
            Ok(v) => v,
            Err(code) => return code,
        };
        let uuid16 = match unsafe { read_array::<16>(peer_uuid16) } {
            Ok(v) => v,
            Err(code) => {
                csk.zeroize();
                return code;
            }
        };
        let sender_ascii = format_uuid16_ascii(&uuid16);
        let ctx_ref = unsafe { &*ctx };
        let res = match ctx_ref.session.write() {
            Ok(mut session) => session
                .install_peer_csk(key_version, key_id, &csk, &sender_ascii, ctx_ref.now_ms())
                .map_or_else(map_error, |()| CM_OK),
            Err(_) => CM_ERR_INTERNAL,
        };
        csk.zeroize();
        res
    })
}

/// # Safety
/// Pointer arguments must satisfy the `concord_media_v6.h` contract.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cm_install_decrypt_key(
    ctx: *mut CmCtx,
    key_version: u32,
    key_id: u16,
    frame_key32: *const u8,
    peer_uuid16: *const u8,
) -> CmStatus {
    guard_status(|| {
        if ctx.is_null() || key_version == 0 {
            return CM_ERR_INVALID_ARG;
        }
        let mut frame_key = match unsafe { read_array::<32>(frame_key32) } {
            Ok(v) => v,
            Err(code) => return code,
        };
        let uuid16 = match unsafe { read_array::<16>(peer_uuid16) } {
            Ok(v) => v,
            Err(code) => {
                frame_key.zeroize();
                return code;
            }
        };
        let sender_ascii = format_uuid16_ascii(&uuid16);
        let ctx_ref = unsafe { &*ctx };
        let res = match ctx_ref.session.write() {
            Ok(mut session) => session
                .install_decrypt_key(
                    key_version,
                    key_id,
                    frame_key,
                    &sender_ascii,
                    ctx_ref.now_ms(),
                )
                .map_or_else(map_error, |()| CM_OK),
            Err(_) => CM_ERR_INTERNAL,
        };
        frame_key.zeroize();
        res
    })
}

/// # Safety
/// Pointer arguments must satisfy the `concord_media_v6.h` contract.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cm_rotate_epoch(ctx: *mut CmCtx, opt_new_key_id: *mut u16) -> CmStatus {
    guard_status(|| {
        if ctx.is_null() {
            return CM_ERR_INVALID_ARG;
        }
        let ctx_ref = unsafe { &*ctx };
        let Ok(mut session) = ctx_ref.session.write() else {
            return CM_ERR_INTERNAL;
        };
        match session.rotate_epoch(ctx_ref.now_ms()) {
            Ok(new_id) => {
                if !opt_new_key_id.is_null() {
                    unsafe { *opt_new_key_id = new_id };
                }
                CM_OK
            }
            Err(err) => map_error(err),
        }
    })
}

/// # Safety
/// Pointer arguments must satisfy the `concord_media_v6.h` contract.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cm_catch_up_to_epoch(ctx: *mut CmCtx, target_key_id: u16) -> CmStatus {
    guard_status(|| {
        if ctx.is_null() {
            return CM_ERR_INVALID_ARG;
        }
        let ctx_ref = unsafe { &*ctx };
        let Ok(mut session) = ctx_ref.session.write() else {
            return CM_ERR_INTERNAL;
        };
        session
            .catch_up_to_epoch(target_key_id, ctx_ref.now_ms())
            .map_or_else(map_error, |()| CM_OK)
    })
}

/// # Safety
/// Pointer arguments must satisfy the `concord_media_v6.h` contract.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cm_set_min_key_version(ctx: *mut CmCtx, key_version: u32) -> CmStatus {
    guard_status(|| {
        if ctx.is_null() || key_version == 0 {
            return CM_ERR_INVALID_ARG;
        }
        let ctx_ref = unsafe { &*ctx };
        let Ok(mut session) = ctx_ref.session.write() else {
            return CM_ERR_INTERNAL;
        };
        session
            .set_min_key_version(key_version, ctx_ref.now_ms())
            .map_or_else(map_error, |()| CM_OK)
    })
}

/// # Safety
/// Pointer arguments must satisfy the `concord_media_v6.h` contract.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cm_revoke_peer(ctx: *mut CmCtx, peer_uuid16: *const u8) -> CmStatus {
    guard_status(|| {
        if ctx.is_null() {
            return CM_ERR_INVALID_ARG;
        }
        let uuid16 = match unsafe { read_array::<16>(peer_uuid16) } {
            Ok(v) => v,
            Err(code) => return code,
        };
        let sender_ascii = format_uuid16_ascii(&uuid16);
        let ctx_ref = unsafe { &*ctx };
        let Ok(mut session) = ctx_ref.session.write() else {
            return CM_ERR_INTERNAL;
        };
        session
            .revoke_peer(&sender_ascii)
            .map_or_else(map_error, |()| CM_OK)
    })
}

/// # Safety
/// Pointer arguments must satisfy the `concord_media_v6.h` contract.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cm_current_key_id(ctx: *const CmCtx, out_key_id: *mut u16) -> CmStatus {
    guard_status(|| {
        if ctx.is_null() || out_key_id.is_null() {
            return CM_ERR_INVALID_ARG;
        }
        let ctx_ref = unsafe { &*ctx };
        let Ok(session) = ctx_ref.session.read() else {
            return CM_ERR_INTERNAL;
        };
        match session.current_key_id() {
            Ok(id) => {
                unsafe { *out_key_id = id };
                CM_OK
            }
            Err(err) => map_error(err),
        }
    })
}

/// # Safety
/// Pointer arguments must satisfy the `concord_media_v6.h` contract.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cm_current_key_version(
    ctx: *const CmCtx,
    out_key_version: *mut u32,
) -> CmStatus {
    guard_status(|| {
        if ctx.is_null() || out_key_version.is_null() {
            return CM_ERR_INVALID_ARG;
        }
        let ctx_ref = unsafe { &*ctx };
        let Ok(session) = ctx_ref.session.read() else {
            return CM_ERR_INTERNAL;
        };
        match session.current_key_version() {
            Ok(ver) => {
                unsafe { *out_key_version = ver };
                CM_OK
            }
            Err(err) => map_error(err),
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn cm_max_encrypted_len(scheme: CmScheme, in_len: usize) -> usize {
    catch_unwind(|| max_encrypted_len(scheme, in_len)).unwrap_or(0)
}

/// # Safety
/// Pointer arguments must satisfy the `concord_media_v6.h` contract.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cm_encrypt_frame(
    ctx: *mut CmCtx,
    scheme: CmScheme,
    in_buf: *const u8,
    in_len: usize,
    out_buf: *mut u8,
    out_cap: usize,
    out_len: *mut usize,
) -> CmStatus {
    guard_status(|| {
        if out_len.is_null() {
            return CM_ERR_INVALID_ARG;
        }
        unsafe { *out_len = 0 };
        if ctx.is_null() || (out_buf.is_null() && out_cap > 0) {
            return CM_ERR_INVALID_ARG;
        }
        if in_len > isize::MAX as usize || out_cap > isize::MAX as usize {
            return CM_ERR_INVALID_ARG;
        }
        if ranges_overlap(in_buf, in_len, out_buf, out_cap) {
            return CM_ERR_INVALID_ARG;
        }
        let input = match unsafe { read_slice(in_buf, in_len) } {
            Ok(s) => s,
            Err(code) => return code,
        };
        let parsed_scheme = match Scheme::require_supported(scheme) {
            Ok(s) => s,
            Err(err) => return map_error(err),
        };

        let ctx_ref = unsafe { &*ctx };
        // Snapshot encrypt key under read lock, then run AEAD lock-free.
        let snap = {
            let Ok(session) = ctx_ref.session.read() else {
                return CM_ERR_INTERNAL;
            };
            match session.snapshot_encrypt() {
                Ok(s) => s,
                Err(err) => return map_error(err),
            }
        };

        let mut nonce_source = OsNonceSource;
        let encrypted = match encrypt_with_snapshot(&snap, parsed_scheme, input, &mut nonce_source)
        {
            Ok(bytes) => bytes,
            Err(err) => return map_error(err),
        };

        {
            let Ok(session) = ctx_ref.session.read() else {
                return CM_ERR_INTERNAL;
            };
            if session.is_destroyed() {
                return CM_ERR_DESTROYED;
            }
        }

        unsafe { write_output(out_buf, out_cap, out_len, &encrypted) }
    })
}

fn record_miss(opt_miss: *mut CmKeyMiss, sender_uuid16: [u8; 16], key_version: u32, key_id: u16) {
    if !opt_miss.is_null() {
        unsafe {
            *opt_miss = CmKeyMiss {
                sender_uuid16,
                key_version,
                key_id,
                reserved: 0,
            };
        }
    }
}

fn acquire_decrypt_key(
    ctx: &CmCtx,
    sender_ascii: &[u8; 36],
    key_version: u32,
    key_id: u16,
    now_ms: u64,
) -> Result<(std::sync::Arc<concord_media::FrameKey>, bool, u64), MediaError> {
    // Fast path: read-lock cache hit.
    {
        let session = ctx.session.read().map_err(|_| MediaError::Internal)?;
        if let Some((key, rev_gen)) =
            session.lookup_decrypt_hit(sender_ascii, key_version, key_id, now_ms)?
        {
            return Ok((key, false, rev_gen));
        }
    }
    // Slow path: write-lock ratchet reservation, then derive outside lock.
    let lookup: DecryptLookup = {
        let mut session = ctx.session.write().map_err(|_| MediaError::Internal)?;
        session.prepare_decrypt_or_ratchet(sender_ascii, key_version, key_id, now_ms)?
    };
    resolve_lookup(lookup)
}

/// # Safety
/// Pointer arguments must satisfy the `concord_media_v6.h` contract.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cm_decrypt_frame(
    ctx: *mut CmCtx,
    scheme: CmScheme,
    sender_uuid16: *const u8,
    in_buf: *const u8,
    in_len: usize,
    out_buf: *mut u8,
    out_cap: usize,
    out_len: *mut usize,
    opt_miss: *mut CmKeyMiss,
) -> CmStatus {
    guard_status(|| {
        if !opt_miss.is_null() {
            unsafe { *opt_miss = CmKeyMiss::default() };
        }
        if out_len.is_null() {
            return CM_ERR_INVALID_ARG;
        }
        unsafe { *out_len = 0 };
        if ctx.is_null() || (out_buf.is_null() && out_cap > 0) {
            return CM_ERR_INVALID_ARG;
        }
        if in_len > isize::MAX as usize || out_cap > isize::MAX as usize {
            return CM_ERR_INVALID_ARG;
        }
        if ranges_overlap(in_buf, in_len, out_buf, out_cap) {
            return CM_ERR_INVALID_ARG;
        }
        let uuid16 = match unsafe { read_array::<16>(sender_uuid16) } {
            Ok(v) => v,
            Err(code) => return code,
        };
        let input = match unsafe { read_slice(in_buf, in_len) } {
            Ok(s) => s,
            Err(code) => return code,
        };
        let parsed_scheme = match Scheme::require_supported(scheme) {
            Ok(s) => s,
            Err(err) => return map_error(err),
        };

        let ctx_ref = unsafe { &*ctx };
        let now_ms = ctx_ref.now_ms();
        // Verify context is active before parsing/DTX pass-through.
        {
            let Ok(session) = ctx_ref.session.read() else {
                return CM_ERR_INTERNAL;
            };
            if session.is_destroyed() {
                return CM_ERR_DESTROYED;
            }
        }

        if matches!(parsed_scheme, Scheme::Opus | Scheme::Vp8 | Scheme::Vp9) && input.is_empty() {
            return CM_OK;
        }

        let sender_ascii = format_uuid16_ascii(&uuid16);

        let (key_version, key_id, key, derived, rev_gen, mut plaintext) = match parsed_scheme {
            Scheme::Opus | Scheme::Vp8 | Scheme::Vp9 => {
                let parsed = match parse_whole_frame(input, parsed_scheme) {
                    Ok(p) => p,
                    Err(err) => return map_error(err),
                };
                let (key, derived, rev_gen) = match acquire_decrypt_key(
                    ctx_ref,
                    &sender_ascii,
                    parsed.key_version,
                    parsed.key_id,
                    now_ms,
                ) {
                    Ok(v) => v,
                    Err(
                        err @ MediaError::KeyMiss {
                            key_version,
                            key_id,
                        },
                    ) => {
                        record_miss(opt_miss, uuid16, key_version, key_id);
                        return map_error(err);
                    }
                    Err(err) => return map_error(err),
                };
                let pt = match decrypt_whole_frame_with_key(&key, input, &parsed) {
                    Ok(v) => v,
                    Err(err) => return map_error(err),
                };
                (parsed.key_version, parsed.key_id, key, derived, rev_gen, pt)
            }
            Scheme::Av1 => {
                let mut entries = match av1_entries(input) {
                    Ok(e) => e,
                    Err(err) => return map_error(err),
                };
                let header = match prepare_av1_decrypt(&mut entries) {
                    Ok(h) => h,
                    Err(err) => return map_error(err),
                };
                let (key, derived, rev_gen) = match acquire_decrypt_key(
                    ctx_ref,
                    &sender_ascii,
                    header.key_version,
                    header.key_id,
                    now_ms,
                ) {
                    Ok(v) => v,
                    Err(
                        err @ MediaError::KeyMiss {
                            key_version,
                            key_id,
                        },
                    ) => {
                        record_miss(opt_miss, uuid16, key_version, key_id);
                        return map_error(err);
                    }
                    Err(err) => return map_error(err),
                };
                let pt = match decrypt_av1_entries_with_key(&key, &entries) {
                    Ok(v) => v,
                    Err(err) => return map_error(err),
                };
                (header.key_version, header.key_id, key, derived, rev_gen, pt)
            }
            Scheme::H264 => {
                let parsed = match parse_h264_decrypt(input) {
                    Ok(p) => p,
                    Err(err) => return map_error(err),
                };
                let (key, derived, rev_gen) = match acquire_decrypt_key(
                    ctx_ref,
                    &sender_ascii,
                    parsed.mini.key_version,
                    parsed.mini.key_id,
                    now_ms,
                ) {
                    Ok(v) => v,
                    Err(
                        err @ MediaError::KeyMiss {
                            key_version,
                            key_id,
                        },
                    ) => {
                        record_miss(opt_miss, uuid16, key_version, key_id);
                        return map_error(err);
                    }
                    Err(err) => return map_error(err),
                };
                let pt = match decrypt_h264_with_key(&key, input, &parsed) {
                    Ok(v) => v,
                    Err(err) => return map_error(err),
                };
                (
                    parsed.mini.key_version,
                    parsed.mini.key_id,
                    key,
                    derived,
                    rev_gen,
                    pt,
                )
            }
            Scheme::Hevc => return CM_DROP_UNSUPPORTED,
        };

        // Re-check revocation & context liveness before committing/emitting plaintext.
        let commit_res = if derived {
            match ctx_ref.session.write() {
                Ok(mut session) => session.commit_derived_decrypt_key(
                    &sender_ascii,
                    key_version,
                    key_id,
                    key,
                    rev_gen,
                    ctx_ref.now_ms(),
                ),
                Err(_) => Err(MediaError::Internal),
            }
        } else {
            match ctx_ref.session.read() {
                Ok(session) => {
                    session.verify_peer_not_revoked(&sender_ascii, key_version, key_id, rev_gen)
                }
                Err(_) => Err(MediaError::Internal),
            }
        };

        if let Err(err) = commit_res {
            plaintext.zeroize();
            if let MediaError::KeyMiss {
                key_version,
                key_id,
            } = err
            {
                record_miss(opt_miss, uuid16, key_version, key_id);
            }
            return map_error(err);
        }

        let status = unsafe { write_output(out_buf, out_cap, out_len, &plaintext) };
        plaintext.zeroize();
        status
    })
}
