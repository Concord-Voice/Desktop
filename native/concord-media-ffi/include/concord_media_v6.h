/*
 * concord_media_v6.h — Frozen C11 ABI for Concord Media E2EE v6 (Wave 1).
 *
 * Thread safety:
 *   - CmCtx is internally synchronized (RwLock). Concurrent encrypt, decrypt,
 *     rotate, install, and revoke calls on the same CmCtx are safe.
 *   - Caller MUST quiesce all concurrent calls before calling cm_ctx_destroy().
 *   - Two-phase shutdown: call cm_ctx_zeroize(ctx) to wipe keys and tombstone
 *     the context (all subsequent calls return CM_ERR_DESTROYED), join worker
 *     threads, then call cm_ctx_destroy(ctx).
 *
 * Buffer ownership & aliasing:
 *   - Zero cross-ABI heap ownership: caller allocates all input/output buffers.
 *   - Input and output buffers MUST NOT overlap; overlapping ranges fail with
 *     CM_ERR_INVALID_ARG.
 *   - (NULL, 0) is accepted for empty 0-byte DTX inputs and empty optional salt.
 *   - No C enum types appear in the ABI (safe under -fshort-enums on ARMv7).
 */

#ifndef CONCORD_MEDIA_V6_H
#define CONCORD_MEDIA_V6_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define CONCORD_MEDIA_ABI_VERSION    1u
#define CONCORD_MEDIA_FRAME_VERSION  6u
#define CONCORD_MEDIA_CSK_LEN        32u
#define CONCORD_MEDIA_FRAME_KEY_LEN  32u
#define CONCORD_MEDIA_UUID_LEN       16u

/* Closed v6 codec scheme registry (fixed-width uint8_t). */
typedef uint8_t CmScheme;
#define CM_SCHEME_OPUS  ((CmScheme)1u)
#define CM_SCHEME_VP8   ((CmScheme)2u)
#define CM_SCHEME_VP9   ((CmScheme)3u)
#define CM_SCHEME_AV1   ((CmScheme)4u)
#define CM_SCHEME_H264  ((CmScheme)5u)
#define CM_SCHEME_HEVC  ((CmScheme)6u) /* Reserved for #77; returns CM_DROP_UNSUPPORTED */

/* Typed fail-closed status codes (fixed-width int32_t).
 * Any non-zero status means fail closed: drop the frame / reject the call. */
typedef int32_t CmStatus;
#define CM_OK                        ((CmStatus)0)
/* Per-frame drop outcomes (1..9). */
#define CM_KEY_MISS                  ((CmStatus)1)
#define CM_DROP_AUTH_FAILED          ((CmStatus)2)
#define CM_DROP_MALFORMED            ((CmStatus)3)
#define CM_DROP_UNENCRYPTED          ((CmStatus)4)
#define CM_DROP_UNSUPPORTED          ((CmStatus)5)
/* Lifecycle & API errors (10..19). */
#define CM_ERR_INVALID_ARG           ((CmStatus)10)
#define CM_ERR_BUFFER_TOO_SMALL      ((CmStatus)11)
#define CM_ERR_NO_ENCRYPT_KEY        ((CmStatus)12)
#define CM_ERR_VERSION_DOWNGRADE     ((CmStatus)13)
#define CM_ERR_EPOCH_DOWNGRADE       ((CmStatus)14)
#define CM_ERR_EPOCH_GAP_TOO_LARGE   ((CmStatus)15)
#define CM_ERR_UNSUPPORTED           ((CmStatus)16)
#define CM_ERR_DESTROYED             ((CmStatus)17)
#define CM_ERR_INTERNAL              ((CmStatus)18)

/* Opaque, thread-safe Media E2EE v6 context handle. */
typedef struct CmCtx CmCtx;

/* Key-miss descriptor populated on CM_KEY_MISS (24 bytes, zero padding). */
typedef struct CmKeyMiss {
    uint8_t sender_uuid16[16];
    uint32_t key_version;
    uint16_t key_id;
    uint16_t reserved; /* Always written as 0 */
} CmKeyMiss;

/* Returns CONCORD_MEDIA_ABI_VERSION. */
uint32_t cm_abi_version(void);

/* Context lifecycle. */
CmCtx *cm_ctx_new(void);
void cm_ctx_zeroize(CmCtx *ctx); /* NULL-safe; wipes keys and tombstones ctx */
void cm_ctx_destroy(CmCtx *ctx); /* NULL-safe; zeroizes on drop and frees */

/* Key custody & epoch management.
 * - uuid16 is formatted internally as canonical 36-byte lowercase RFC-4122 ASCII
 *   for HKDF info, matching mediaEncryption.ts UTF-8(senderUserId).
 * - key_version MUST be >= 1 (0 returns CM_ERR_INVALID_ARG).
 * - v6 REQUIRES opt_session_salt == NULL && opt_session_salt_len == 0
 *   (any non-null or non-zero value returns CM_ERR_UNSUPPORTED). */
CmStatus cm_install_csk(
    CmCtx *ctx,
    uint32_t key_version,
    const uint8_t csk32[32],
    const uint8_t local_uuid16[16],
    const uint8_t *opt_session_salt,
    size_t opt_session_salt_len);

CmStatus cm_install_peer_csk(
    CmCtx *ctx,
    uint32_t key_version,
    uint16_t key_id,
    const uint8_t csk32[32],
    const uint8_t peer_uuid16[16],
    const uint8_t *opt_session_salt,
    size_t opt_session_salt_len);

CmStatus cm_install_decrypt_key(
    CmCtx *ctx,
    uint32_t key_version,
    uint16_t key_id,
    const uint8_t frame_key32[32],
    const uint8_t peer_uuid16[16]);

CmStatus cm_rotate_epoch(CmCtx *ctx, uint16_t *opt_new_key_id);
CmStatus cm_catch_up_to_epoch(CmCtx *ctx, uint16_t target_key_id);
CmStatus cm_set_min_key_version(CmCtx *ctx, uint32_t key_version);
CmStatus cm_revoke_peer(CmCtx *ctx, const uint8_t peer_uuid16[16]);

CmStatus cm_current_key_id(const CmCtx *ctx, uint16_t *out_key_id);
CmStatus cm_current_key_version(const CmCtx *ctx, uint32_t *out_key_version);

/* Overflow-checked upper bound for encrypted output buffer length.
 * Returns 0 strictly on unsupported/reserved scheme (incl. HEVC=6) or overflow. */
size_t cm_max_encrypted_len(CmScheme scheme, size_t in_len);

/* Frame encryption/decryption.
 * - On CM_ERR_BUFFER_TOO_SMALL, *out_len receives required bytes; out_buf untouched.
 * - On all other non-CM_OK returns, *out_len is 0 and out_buf is untouched.
 * - On cm_decrypt_frame, *opt_miss (when non-NULL) is zeroed on entry and
 *   populated only when CM_KEY_MISS is returned. */
CmStatus cm_encrypt_frame(
    CmCtx *ctx,
    CmScheme scheme,
    const uint8_t *in_buf,
    size_t in_len,
    uint8_t *out_buf,
    size_t out_cap,
    size_t *out_len);

CmStatus cm_decrypt_frame(
    CmCtx *ctx,
    CmScheme scheme,
    const uint8_t sender_uuid16[16],
    const uint8_t *in_buf,
    size_t in_len,
    uint8_t *out_buf,
    size_t out_cap,
    size_t *out_len,
    CmKeyMiss *opt_miss);

#ifdef __cplusplus
}
#endif

#endif /* CONCORD_MEDIA_V6_H */
