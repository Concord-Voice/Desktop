#include "concord_media_v6.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

_Static_assert(sizeof(CmKeyMiss) == 24, "CmKeyMiss must be 24 bytes");
_Static_assert(sizeof(CmScheme) == 1, "CmScheme must be 1 byte");
_Static_assert(sizeof(CmStatus) == 4, "CmStatus must be 4 bytes");

#define CHECK(cond)                                                               \
    do {                                                                          \
        if (!(cond)) {                                                            \
            fprintf(stderr, "CHECK failed at %s:%d: %s\n", __FILE__, __LINE__, #cond); \
            abort();                                                              \
        }                                                                         \
    } while (0)

int main(void) {
    CHECK(cm_abi_version() == CONCORD_MEDIA_ABI_VERSION);
    CHECK(cm_abi_version() == 1u);

    /* cm_max_encrypted_len checks */
    CHECK(cm_max_encrypted_len(CM_SCHEME_OPUS, 0u) == 39u);
    CHECK(cm_max_encrypted_len(CM_SCHEME_VP8, 0u) == 39u);
    CHECK(cm_max_encrypted_len(CM_SCHEME_VP9, 0u) == 39u);
    CHECK(cm_max_encrypted_len(CM_SCHEME_HEVC, 128u) == 0u);
    CHECK(cm_max_encrypted_len((CmScheme)255u, 128u) == 0u);
    CHECK(cm_max_encrypted_len(CM_SCHEME_OPUS, 10u) == 49u);

    const uint8_t csk[CONCORD_MEDIA_CSK_LEN] = {
        0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07,
        0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f,
        0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17,
        0x18, 0x19, 0x1a, 0x1b, 0x1c, 0x1d, 0x1e, 0x1f
    };
    const uint8_t sender_uuid[CONCORD_MEDIA_UUID_LEN] = {
        0x55, 0x0e, 0x84, 0x00, 0xe2, 0x9b, 0x41, 0xd4,
        0xa7, 0x16, 0x44, 0x66, 0x55, 0x44, 0x00, 0x00
    };
    const uint8_t receiver_uuid[CONCORD_MEDIA_UUID_LEN] = {
        0x55, 0x0e, 0x84, 0x00, 0xe2, 0x9b, 0x41, 0xd4,
        0xa7, 0x16, 0x44, 0x66, 0x55, 0x44, 0x00, 0x01
    };

    CmCtx *sender = cm_ctx_new();
    CmCtx *receiver = cm_ctx_new();
    CHECK(sender != NULL);
    CHECK(receiver != NULL);

    CHECK(cm_install_csk(sender, 1u, csk, sender_uuid, NULL, 0u) == CM_OK);
    CHECK(cm_install_csk(receiver, 1u, csk, receiver_uuid, NULL, 0u) == CM_OK);

    /* (NULL, 0) DTX pass-through */
    size_t dtx_len = 99u;
    CHECK(cm_encrypt_frame(sender, CM_SCHEME_OPUS, NULL, 0u, NULL, 0u, &dtx_len) == CM_OK);
    CHECK(dtx_len == 0u);

    /* Encrypt frame */
    const uint8_t pt[10] = { 0xf8, 0x10, 0x20, 0x30, 0x40, 0x50, 0x60, 0x70, 0x80, 0x90 };
    uint8_t wire[128];
    size_t wire_len = 0u;
    size_t max_len = cm_max_encrypted_len(CM_SCHEME_OPUS, sizeof(pt));
    CHECK(max_len <= sizeof(wire));

    /* CM_ERR_BUFFER_TOO_SMALL leaves canary untouched */
    uint8_t canary_buf[64];
    memset(canary_buf, 0xA5, sizeof(canary_buf));
    size_t needed = 0u;
    CHECK(cm_encrypt_frame(sender, CM_SCHEME_OPUS, pt, sizeof(pt), canary_buf, sizeof(pt) + 38u, &needed) == CM_ERR_BUFFER_TOO_SMALL);
    CHECK(needed == sizeof(pt) + 39u);
    for (size_t i = 0u; i < sizeof(canary_buf); i++) {
        CHECK(canary_buf[i] == 0xA5);
    }

    CHECK(cm_encrypt_frame(sender, CM_SCHEME_OPUS, pt, sizeof(pt), wire, sizeof(wire), &wire_len) == CM_OK);
    CHECK(wire_len == sizeof(pt) + 39u);

    /* Overlapping buffers refused */
    uint8_t overlap_buf[128];
    memcpy(overlap_buf, pt, sizeof(pt));
    size_t overlap_len = 0u;
    CHECK(cm_encrypt_frame(sender, CM_SCHEME_OPUS, overlap_buf, sizeof(pt), overlap_buf, sizeof(overlap_buf), &overlap_len) == CM_ERR_INVALID_ARG);
    CHECK(overlap_len == 0u);

    /* Decrypt misses before peer key is installed -> CM_KEY_MISS -> install -> CM_OK */
    uint8_t dec[128];
    size_t dec_len = 0u;
    CmKeyMiss miss;
    memset(&miss, 0xFF, sizeof(miss));
    CHECK(cm_decrypt_frame(receiver, CM_SCHEME_OPUS, sender_uuid, wire, wire_len, dec, sizeof(dec), &dec_len, &miss) == CM_KEY_MISS);
    CHECK(dec_len == 0u);
    CHECK(memcmp(miss.sender_uuid16, sender_uuid, CONCORD_MEDIA_UUID_LEN) == 0);
    CHECK(miss.key_version == 1u);
    CHECK(miss.key_id == 0u);
    CHECK(miss.reserved == 0u);

    CHECK(cm_install_peer_csk(receiver, miss.key_version, miss.key_id, csk, sender_uuid, NULL, 0u) == CM_OK);

    /* Decrypt CM_ERR_BUFFER_TOO_SMALL leaves canary untouched */
    memset(canary_buf, 0x5A, sizeof(canary_buf));
    CHECK(cm_decrypt_frame(receiver, CM_SCHEME_OPUS, sender_uuid, wire, wire_len, canary_buf, sizeof(pt) - 1u, &needed, &miss) == CM_ERR_BUFFER_TOO_SMALL);
    CHECK(needed == sizeof(pt));
    for (size_t i = 0u; i < sizeof(canary_buf); i++) {
        CHECK(canary_buf[i] == 0x5A);
    }

    CHECK(cm_decrypt_frame(receiver, CM_SCHEME_OPUS, sender_uuid, wire, wire_len, dec, sizeof(dec), &dec_len, &miss) == CM_OK);
    CHECK(dec_len == sizeof(pt));
    CHECK(memcmp(dec, pt, sizeof(pt)) == 0);

    /* Rotate epoch on sender & decrypt via self-healing ratchet, then revoke peer */
    uint16_t new_kid = 0u;
    CHECK(cm_rotate_epoch(sender, &new_kid) == CM_OK);
    CHECK(new_kid == 1u);
    CHECK(cm_encrypt_frame(sender, CM_SCHEME_OPUS, pt, sizeof(pt), wire, sizeof(wire), &wire_len) == CM_OK);
    CHECK(cm_decrypt_frame(receiver, CM_SCHEME_OPUS, sender_uuid, wire, wire_len, dec, sizeof(dec), &dec_len, &miss) == CM_OK);
    CHECK(dec_len == sizeof(pt));
    CHECK(memcmp(dec, pt, sizeof(pt)) == 0);

    CHECK(cm_revoke_peer(receiver, sender_uuid) == CM_OK);
    CHECK(cm_decrypt_frame(receiver, CM_SCHEME_OPUS, sender_uuid, wire, wire_len, dec, sizeof(dec), &dec_len, &miss) == CM_KEY_MISS);

    /* Zeroize tombstones context */
    cm_ctx_zeroize(sender);
    uint16_t kid = 0u;
    CHECK(cm_current_key_id(sender, &kid) == CM_ERR_DESTROYED);
    CHECK(cm_rotate_epoch(sender, &kid) == CM_ERR_DESTROYED);

    /* Destroy & NULL-safety */
    cm_ctx_destroy(sender);
    cm_ctx_destroy(receiver);
    cm_ctx_destroy(NULL);

    printf("c_abi_test passed\n");
    return 0;
}
