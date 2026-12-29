//! Zero-dependency `wasm32-unknown-unknown` binding for `concord-media` v6.
//!
//! Uses only `i32`/`u32`/`f64` across the WASM ABI (no `i64`/`BigInt`, no
//! `wasm-bindgen`, no extra Cargo crates). On `wasm32`, randomness is supplied
//! by the host via `env.cm_random_bytes(ptr, len) -> i32` backed by
//! `crypto.getRandomValues`; any non-zero return fails closed.

use concord_media::{MediaError, MediaSession, NonceSource, Scheme, max_encrypted_len};
use zeroize::Zeroize;

pub const CONCORD_MEDIA_WASM_ABI_VERSION: u32 = 1;

pub const CM_OK: i32 = 0;
pub const CM_KEY_MISS: i32 = 1;
pub const CM_DROP_AUTH_FAILED: i32 = 2;
pub const CM_DROP_MALFORMED: i32 = 3;
pub const CM_DROP_UNENCRYPTED: i32 = 4;
pub const CM_DROP_UNSUPPORTED: i32 = 5;

pub const CM_ERR_INVALID_ARG: i32 = 10;
pub const CM_ERR_BUFFER_TOO_SMALL: i32 = 11;
pub const CM_ERR_NO_ENCRYPT_KEY: i32 = 12;
pub const CM_ERR_VERSION_DOWNGRADE: i32 = 13;
pub const CM_ERR_EPOCH_DOWNGRADE: i32 = 14;
pub const CM_ERR_EPOCH_GAP_TOO_LARGE: i32 = 15;
pub const CM_ERR_UNSUPPORTED: i32 = 16;
pub const CM_ERR_DESTROYED: i32 = 17;
pub const CM_ERR_INTERNAL: i32 = 18;

const MAX_SENDER_ID_LEN: usize = 256;
const MAX_FRAME_LEN: usize = 16 * 1024 * 1024;
const KEY_LEN: usize = 32;

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "env")]
unsafe extern "C" {
    fn cm_random_bytes(ptr: *mut u8, len: usize) -> i32;
}

/// Nonce source backed by the host CSPRNG import on `wasm32`.
#[derive(Default)]
struct HostNonceSource;

#[cfg(target_arch = "wasm32")]
impl NonceSource for HostNonceSource {
    fn fill_nonce(&mut self, out: &mut [u8; 12]) -> Result<(), MediaError> {
        let rc = unsafe { cm_random_bytes(out.as_mut_ptr(), out.len()) };
        if rc != 0 {
            out.zeroize();
            return Err(MediaError::Internal);
        }
        Ok(())
    }
}

/// Host-only deterministic nonce source for native `cargo test` runs.
/// Never compiled on `wasm32-unknown-unknown`.
#[cfg(not(target_arch = "wasm32"))]
impl NonceSource for HostNonceSource {
    fn fill_nonce(&mut self, out: &mut [u8; 12]) -> Result<(), MediaError> {
        use core::sync::atomic::{AtomicU64, Ordering};
        static COUNTER: AtomicU64 = AtomicU64::new(1);
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        out[..8].copy_from_slice(&n.to_be_bytes());
        out[8..].copy_from_slice(&0x5a3c_96e1u32.to_be_bytes());
        Ok(())
    }
}

/// Opaque session context owned by the WASM host.
pub struct WasmCtx {
    session: MediaSession,
    key_buf: [u8; KEY_LEN],
    sender_buf: Vec<u8>,
    in_buf: Vec<u8>,
    out_buf: Vec<u8>,
    last_miss_key_version: u32,
    last_miss_key_id: u16,
}

impl WasmCtx {
    fn new() -> Self {
        Self {
            session: MediaSession::new(),
            key_buf: [0u8; KEY_LEN],
            sender_buf: Vec::new(),
            in_buf: Vec::new(),
            out_buf: Vec::new(),
            last_miss_key_version: 0,
            last_miss_key_id: 0,
        }
    }

    fn clear_miss(&mut self) {
        self.last_miss_key_version = 0;
        self.last_miss_key_id = 0;
    }

    fn zeroize_all(&mut self) {
        self.session.zeroize_and_destroy();
        self.key_buf.zeroize();
        self.sender_buf.zeroize();
        self.sender_buf.clear();
        self.in_buf.zeroize();
        self.in_buf.clear();
        self.out_buf.zeroize();
        self.out_buf.clear();
        self.clear_miss();
    }
}

impl Drop for WasmCtx {
    fn drop(&mut self) {
        self.zeroize_all();
    }
}

fn map_error(err: MediaError) -> i32 {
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

fn parse_now_ms(now_ms: f64) -> Result<u64, i32> {
    if !now_ms.is_finite() || now_ms < 0.0 || now_ms > (u64::MAX as f64) {
        return Err(CM_ERR_INVALID_ARG);
    }
    Ok(now_ms as u64)
}

fn parse_key_id(key_id: u32) -> Result<u16, i32> {
    u16::try_from(key_id).map_err(|_| CM_ERR_INVALID_ARG)
}

fn parse_scheme(scheme: u32) -> Result<Scheme, i32> {
    let byte = u8::try_from(scheme).map_err(|_| CM_DROP_UNSUPPORTED)?;
    Scheme::require_supported(byte).map_err(map_error)
}

fn validate_sender_len(sender_len: usize, buf: &[u8]) -> Result<&[u8], i32> {
    if sender_len == 0 || sender_len > MAX_SENDER_ID_LEN || sender_len > buf.len() {
        return Err(CM_ERR_INVALID_ARG);
    }
    Ok(&buf[..sender_len])
}

#[unsafe(no_mangle)]
pub extern "C" fn cm_wasm_abi_version() -> u32 {
    CONCORD_MEDIA_WASM_ABI_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn cm_wasm_ctx_new() -> *mut WasmCtx {
    Box::into_raw(Box::new(WasmCtx::new()))
}

/// # Safety
/// `ctx` must be null or a live pointer returned by `cm_wasm_ctx_new`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cm_wasm_ctx_zeroize(ctx: *mut WasmCtx) {
    if ctx.is_null() {
        return;
    }
    unsafe { (*ctx).zeroize_all() };
}

/// # Safety
/// `ctx` must be null or a live pointer returned by `cm_wasm_ctx_new`.
/// Must not be called again with the same pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cm_wasm_ctx_destroy(ctx: *mut WasmCtx) {
    if ctx.is_null() {
        return;
    }
    let mut boxed = unsafe { Box::from_raw(ctx) };
    boxed.zeroize_all();
}

/// Return pointer to the dedicated 32-byte key staging slot.
///
/// # Safety
/// `ctx` must be null or a live pointer returned by `cm_wasm_ctx_new`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cm_wasm_key_buf_ptr(ctx: *mut WasmCtx) -> *mut u8 {
    if ctx.is_null() {
        return core::ptr::null_mut();
    }
    let ctx_ref = unsafe { &mut *ctx };
    if ctx_ref.session.is_destroyed() {
        return core::ptr::null_mut();
    }
    ctx_ref.key_buf.as_mut_ptr()
}

/// Resize the reusable sender-ID buffer and return its pointer (or null on invalid length).
///
/// # Safety
/// `ctx` must be null or a live pointer returned by `cm_wasm_ctx_new`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cm_wasm_reserve_sender(ctx: *mut WasmCtx, len: usize) -> *mut u8 {
    if ctx.is_null() || len == 0 || len > MAX_SENDER_ID_LEN {
        return core::ptr::null_mut();
    }
    let ctx_ref = unsafe { &mut *ctx };
    if ctx_ref.session.is_destroyed() {
        return core::ptr::null_mut();
    }
    ctx_ref.sender_buf.resize(len, 0);
    ctx_ref.sender_buf.as_mut_ptr()
}

/// Resize the reusable input-frame buffer and return its pointer (or null on invalid length).
///
/// # Safety
/// `ctx` must be null or a live pointer returned by `cm_wasm_ctx_new`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cm_wasm_reserve_in(ctx: *mut WasmCtx, len: usize) -> *mut u8 {
    if ctx.is_null() || len > MAX_FRAME_LEN {
        return core::ptr::null_mut();
    }
    let ctx_ref = unsafe { &mut *ctx };
    if ctx_ref.session.is_destroyed() {
        return core::ptr::null_mut();
    }
    ctx_ref.in_buf.resize(len, 0);
    ctx_ref.in_buf.as_mut_ptr()
}

/// # Safety
/// `ctx` must be null or a live pointer returned by `cm_wasm_ctx_new`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cm_wasm_out_ptr(ctx: *const WasmCtx) -> *const u8 {
    if ctx.is_null() {
        return core::ptr::null();
    }
    unsafe { (*ctx).out_buf.as_ptr() }
}

/// # Safety
/// `ctx` must be null or a live pointer returned by `cm_wasm_ctx_new`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cm_wasm_out_len(ctx: *const WasmCtx) -> usize {
    if ctx.is_null() {
        return 0;
    }
    unsafe { (*ctx).out_buf.len() }
}

/// # Safety
/// `ctx` must be null or a live pointer returned by `cm_wasm_ctx_new`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cm_wasm_last_miss_key_version(ctx: *const WasmCtx) -> u32 {
    if ctx.is_null() {
        return 0;
    }
    unsafe { (*ctx).last_miss_key_version }
}

/// # Safety
/// `ctx` must be null or a live pointer returned by `cm_wasm_ctx_new`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cm_wasm_last_miss_key_id(ctx: *const WasmCtx) -> u32 {
    if ctx.is_null() {
        return 0;
    }
    u32::from(unsafe { (*ctx).last_miss_key_id })
}

/// Return current key_id (`0..=65535`) or negated status code on error.
///
/// # Safety
/// `ctx` must be null or a live pointer returned by `cm_wasm_ctx_new`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cm_wasm_current_key_id(ctx: *const WasmCtx) -> i32 {
    if ctx.is_null() {
        return -CM_ERR_INVALID_ARG;
    }
    match unsafe { (*ctx).session.current_key_id() } {
        Ok(id) => i32::from(id),
        Err(err) => -map_error(err),
    }
}

/// Return current key_version (`>= 1` once initialized, `0` if uninitialized/destroyed/null).
///
/// # Safety
/// `ctx` must be null or a live pointer returned by `cm_wasm_ctx_new`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cm_wasm_current_key_version(ctx: *const WasmCtx) -> u32 {
    if ctx.is_null() {
        return 0;
    }
    unsafe { (*ctx).session.current_key_version().unwrap_or(0) }
}

/// Install a pre-derived 32-byte encrypt frame key from `key_buf`.
/// Always zeroizes `key_buf` before returning.
///
/// # Safety
/// `ctx` must be null or a live pointer returned by `cm_wasm_ctx_new`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cm_wasm_install_encrypt_key(
    ctx: *mut WasmCtx,
    key_version: u32,
    key_id: u32,
    now_ms: f64,
) -> i32 {
    if ctx.is_null() {
        return CM_ERR_INVALID_ARG;
    }
    let ctx_ref = unsafe { &mut *ctx };
    let res = (|| {
        let kid = parse_key_id(key_id)?;
        let now = parse_now_ms(now_ms)?;
        let key = ctx_ref.key_buf;
        ctx_ref
            .session
            .install_encrypt_key(key_version, kid, key, now)
            .map_err(map_error)
    })();
    ctx_ref.key_buf.zeroize();
    match res {
        Ok(()) => CM_OK,
        Err(code) => code,
    }
}

/// Install a pre-derived 32-byte decrypt frame key from `key_buf` for `sender_buf[..sender_len]`.
/// Always zeroizes `key_buf` before returning.
///
/// # Safety
/// `ctx` must be null or a live pointer returned by `cm_wasm_ctx_new`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cm_wasm_install_decrypt_key(
    ctx: *mut WasmCtx,
    key_version: u32,
    key_id: u32,
    sender_len: usize,
    now_ms: f64,
) -> i32 {
    if ctx.is_null() {
        return CM_ERR_INVALID_ARG;
    }
    let ctx_ref = unsafe { &mut *ctx };
    let res = (|| {
        let kid = parse_key_id(key_id)?;
        let now = parse_now_ms(now_ms)?;
        let sender = validate_sender_len(sender_len, &ctx_ref.sender_buf)?;
        let key = ctx_ref.key_buf;
        ctx_ref
            .session
            .install_decrypt_key(key_version, kid, key, sender, now)
            .map_err(map_error)
    })();
    ctx_ref.key_buf.zeroize();
    match res {
        Ok(()) => CM_OK,
        Err(code) => code,
    }
}

/// Install a 32-byte channel CSK from `key_buf` for local sender `sender_buf[..sender_len]`.
/// Always zeroizes `key_buf` before returning.
///
/// # Safety
/// `ctx` must be null or a live pointer returned by `cm_wasm_ctx_new`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cm_wasm_install_csk(
    ctx: *mut WasmCtx,
    key_version: u32,
    sender_len: usize,
    now_ms: f64,
) -> i32 {
    if ctx.is_null() {
        return CM_ERR_INVALID_ARG;
    }
    let ctx_ref = unsafe { &mut *ctx };
    let res = (|| {
        let now = parse_now_ms(now_ms)?;
        let sender = validate_sender_len(sender_len, &ctx_ref.sender_buf)?;
        ctx_ref
            .session
            .install_csk(key_version, &ctx_ref.key_buf, sender, now)
            .map_err(map_error)
    })();
    ctx_ref.key_buf.zeroize();
    match res {
        Ok(()) => CM_OK,
        Err(code) => code,
    }
}

/// Install a 32-byte peer CSK from `key_buf` for `sender_buf[..sender_len]`.
/// Always zeroizes `key_buf` before returning.
///
/// # Safety
/// `ctx` must be null or a live pointer returned by `cm_wasm_ctx_new`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cm_wasm_install_peer_csk(
    ctx: *mut WasmCtx,
    key_version: u32,
    key_id: u32,
    sender_len: usize,
    now_ms: f64,
) -> i32 {
    if ctx.is_null() {
        return CM_ERR_INVALID_ARG;
    }
    let ctx_ref = unsafe { &mut *ctx };
    let res = (|| {
        let kid = parse_key_id(key_id)?;
        let now = parse_now_ms(now_ms)?;
        let sender = validate_sender_len(sender_len, &ctx_ref.sender_buf)?;
        ctx_ref
            .session
            .install_peer_csk(key_version, kid, &ctx_ref.key_buf, sender, now)
            .map_err(map_error)
    })();
    ctx_ref.key_buf.zeroize();
    match res {
        Ok(()) => CM_OK,
        Err(code) => code,
    }
}

/// Revoke all cached decrypt keys for `sender_buf[..sender_len]`.
///
/// # Safety
/// `ctx` must be null or a live pointer returned by `cm_wasm_ctx_new`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cm_wasm_revoke_peer(ctx: *mut WasmCtx, sender_len: usize) -> i32 {
    if ctx.is_null() {
        return CM_ERR_INVALID_ARG;
    }
    let ctx_ref = unsafe { &mut *ctx };
    let Ok(sender) = validate_sender_len(sender_len, &ctx_ref.sender_buf) else {
        return CM_ERR_INVALID_ARG;
    };
    match ctx_ref.session.revoke_peer(sender) {
        Ok(()) => CM_OK,
        Err(err) => map_error(err),
    }
}

/// Advance the active session epoch by 1.
///
/// # Safety
/// `ctx` must be null or a live pointer returned by `cm_wasm_ctx_new`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cm_wasm_rotate_epoch(ctx: *mut WasmCtx, now_ms: f64) -> i32 {
    if ctx.is_null() {
        return CM_ERR_INVALID_ARG;
    }
    let Ok(now) = parse_now_ms(now_ms) else {
        return CM_ERR_INVALID_ARG;
    };
    let ctx_ref = unsafe { &mut *ctx };
    match ctx_ref.session.rotate_epoch(now) {
        Ok(_) => CM_OK,
        Err(err) => map_error(err),
    }
}

/// Catch up the active session epoch to `target_key_id`.
///
/// # Safety
/// `ctx` must be null or a live pointer returned by `cm_wasm_ctx_new`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cm_wasm_catch_up_to_epoch(
    ctx: *mut WasmCtx,
    target_key_id: u32,
    now_ms: f64,
) -> i32 {
    if ctx.is_null() {
        return CM_ERR_INVALID_ARG;
    }
    let Ok(target) = parse_key_id(target_key_id) else {
        return CM_ERR_INVALID_ARG;
    };
    let Ok(now) = parse_now_ms(now_ms) else {
        return CM_ERR_INVALID_ARG;
    };
    let ctx_ref = unsafe { &mut *ctx };
    match ctx_ref.session.catch_up_to_epoch(target, now) {
        Ok(()) => CM_OK,
        Err(err) => map_error(err),
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn cm_wasm_max_encrypted_len(scheme: u32, in_len: usize) -> usize {
    let Ok(byte) = u8::try_from(scheme) else {
        return 0;
    };
    max_encrypted_len(byte, in_len)
}

/// Encrypt `in_buf[..in_len]` into `out_buf`.
///
/// # Safety
/// `ctx` must be null or a live pointer returned by `cm_wasm_ctx_new`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cm_wasm_encrypt_frame(
    ctx: *mut WasmCtx,
    scheme: u32,
    in_len: usize,
) -> i32 {
    if ctx.is_null() {
        return CM_ERR_INVALID_ARG;
    }
    let ctx_ref = unsafe { &mut *ctx };
    ctx_ref.out_buf.zeroize();
    ctx_ref.out_buf.clear();
    if in_len > MAX_FRAME_LEN || in_len > ctx_ref.in_buf.len() {
        return CM_ERR_INVALID_ARG;
    }
    let parsed_scheme = match parse_scheme(scheme) {
        Ok(s) => s,
        Err(code) => return code,
    };
    let snap = match ctx_ref.session.snapshot_encrypt() {
        Ok(s) => s,
        Err(err) => return map_error(err),
    };
    let mut nonce_source = HostNonceSource;
    match concord_media::session::encrypt_with_snapshot(
        &snap,
        parsed_scheme,
        &ctx_ref.in_buf[..in_len],
        &mut nonce_source,
    ) {
        Ok(encrypted) => {
            ctx_ref.out_buf = encrypted;
            CM_OK
        }
        Err(err) => map_error(err),
    }
}

/// Decrypt `in_buf[..in_len]` for `sender_buf[..sender_len]` into `out_buf`.
///
/// # Safety
/// `ctx` must be null or a live pointer returned by `cm_wasm_ctx_new`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cm_wasm_decrypt_frame(
    ctx: *mut WasmCtx,
    scheme: u32,
    sender_len: usize,
    in_len: usize,
    now_ms: f64,
) -> i32 {
    if ctx.is_null() {
        return CM_ERR_INVALID_ARG;
    }
    let ctx_ref = unsafe { &mut *ctx };
    ctx_ref.out_buf.zeroize();
    ctx_ref.out_buf.clear();
    ctx_ref.clear_miss();

    if in_len > MAX_FRAME_LEN || in_len > ctx_ref.in_buf.len() {
        return CM_ERR_INVALID_ARG;
    }
    let now = match parse_now_ms(now_ms) {
        Ok(v) => v,
        Err(code) => return code,
    };
    let sender = match validate_sender_len(sender_len, &ctx_ref.sender_buf) {
        Ok(s) => s,
        Err(code) => return code,
    };
    let parsed_scheme = match parse_scheme(scheme) {
        Ok(s) => s,
        Err(code) => return code,
    };

    match ctx_ref.session.decrypt_frame(
        parsed_scheme.as_u8(),
        sender,
        &ctx_ref.in_buf[..in_len],
        now,
    ) {
        Ok(plaintext) => {
            ctx_ref.out_buf = plaintext;
            CM_OK
        }
        Err(MediaError::KeyMiss {
            key_version,
            key_id,
        }) => {
            ctx_ref.last_miss_key_version = key_version;
            ctx_ref.last_miss_key_id = key_id;
            CM_KEY_MISS
        }
        Err(err) => map_error(err),
    }
}
