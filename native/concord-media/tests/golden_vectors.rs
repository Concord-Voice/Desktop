use concord_media::{MediaError, MediaSession, derive_frame_key, format_uuid16_ascii, ratchet_key};
use serde::Deserialize;

#[cfg(feature = "test-utils")]
use concord_media::FixedNonceSource;

#[cfg(not(feature = "test-utils"))]
struct FixedNonceSource {
    nonces: Vec<[u8; 12]>,
    index: usize,
}

#[cfg(not(feature = "test-utils"))]
impl FixedNonceSource {
    fn new(nonces: Vec<[u8; 12]>) -> Self {
        Self { nonces, index: 0 }
    }
}

#[cfg(not(feature = "test-utils"))]
impl concord_media::NonceSource for FixedNonceSource {
    fn fill_nonce(&mut self, out: &mut [u8; 12]) -> Result<(), MediaError> {
        let Some(nonce) = self.nonces.get(self.index) else {
            return Err(MediaError::Internal);
        };
        *out = *nonce;
        self.index += 1;
        Ok(())
    }
}

const VECTORS_JSON: &str =
    include_str!("../../../desktop/tests/fixtures/concord-media-v6-vectors.json");

#[derive(Deserialize)]
struct VectorFile {
    schema_version: u32,
    frame_crypto_version: u8,
    kdf_vectors: Vec<KdfVector>,
    positive_vectors: Vec<PositiveVector>,
    negative_vectors: Vec<NegativeVector>,
}

#[derive(Deserialize)]
struct KdfVector {
    name: String,
    csk_hex: String,
    sender_uuid: String,
    sender_uuid16_hex: String,
    epoch: u16,
    expected_key_hex: String,
}

#[derive(Deserialize)]
struct PositiveVector {
    name: String,
    scheme: u8,
    csk_hex: String,
    sender_uuid: String,
    sender_uuid16_hex: String,
    key_version: u32,
    key_id: u16,
    ivs_hex: Vec<String>,
    plaintext_hex: String,
    expected_wire_hex: String,
    expected_decrypted_hex: String,
}

#[derive(Deserialize)]
struct NegativeVector {
    name: String,
    scheme: u8,
    csk_hex: String,
    sender_uuid: String,
    sender_uuid16_hex: String,
    key_version: u32,
    key_id: u16,
    install_key: bool,
    wire_hex: String,
    expected_rust_status: String,
}

fn decode_32(hex_str: &str) -> [u8; 32] {
    let bytes = hex::decode(hex_str).expect("valid hex");
    bytes.try_into().expect("32 bytes")
}

fn decode_16(hex_str: &str) -> [u8; 16] {
    let bytes = hex::decode(hex_str).expect("valid hex");
    bytes.try_into().expect("16 bytes")
}

fn decode_12(hex_str: &str) -> [u8; 12] {
    let bytes = hex::decode(hex_str).expect("valid hex");
    bytes.try_into().expect("12 bytes")
}

fn load_vectors() -> VectorFile {
    serde_json::from_str(VECTORS_JSON).expect("valid concord-media-v6-vectors.json")
}

#[test]
fn golden_kdf_vectors() {
    let vectors = load_vectors();
    assert_eq!(vectors.schema_version, 1);
    assert_eq!(vectors.frame_crypto_version, 6);
    assert!(!vectors.kdf_vectors.is_empty());

    for v in &vectors.kdf_vectors {
        let csk = decode_32(&v.csk_hex);
        let uuid16 = decode_16(&v.sender_uuid16_hex);
        let sender_ascii = format_uuid16_ascii(&uuid16);
        assert_eq!(
            sender_ascii.as_slice(),
            v.sender_uuid.as_bytes(),
            "UUID mismatch for {}",
            v.name
        );

        let mut key = derive_frame_key(&csk, &sender_ascii).expect("derive_frame_key");
        for _ in 0..v.epoch {
            key = ratchet_key(&key).expect("ratchet_key");
        }
        let expected = decode_32(&v.expected_key_hex);
        assert_eq!(
            key.raw_bytes(),
            &expected,
            "KDF mismatch for {} (epoch {})",
            v.name,
            v.epoch
        );
    }
}

#[test]
fn golden_positive_encrypt_and_decrypt_vectors() {
    let vectors = load_vectors();
    assert!(!vectors.positive_vectors.is_empty());

    for v in &vectors.positive_vectors {
        let csk = decode_32(&v.csk_hex);
        let uuid16 = decode_16(&v.sender_uuid16_hex);
        let sender_ascii = format_uuid16_ascii(&uuid16);
        assert_eq!(
            sender_ascii.as_slice(),
            v.sender_uuid.as_bytes(),
            "{}",
            v.name
        );

        let plaintext = hex::decode(&v.plaintext_hex).expect("plaintext hex");
        let expected_wire = hex::decode(&v.expected_wire_hex).expect("expected_wire hex");
        let expected_decrypted =
            hex::decode(&v.expected_decrypted_hex).expect("expected_decrypted hex");
        let nonces: Vec<[u8; 12]> = v.ivs_hex.iter().map(|s| decode_12(s)).collect();

        // Encrypt path
        let mut sender = MediaSession::new();
        sender
            .install_csk(v.key_version, &csk, &sender_ascii, 0)
            .expect("install_csk");
        if v.key_id > 0 {
            sender
                .catch_up_to_epoch(v.key_id, 0)
                .expect("catch_up_to_epoch");
        }
        let mut nonce_source = FixedNonceSource::new(nonces);
        let wire = sender
            .encrypt_frame(v.scheme, &plaintext, &mut nonce_source)
            .unwrap_or_else(|e| panic!("encrypt failed for {}: {e}", v.name));
        assert_eq!(wire, expected_wire, "wire mismatch for {}", v.name);

        // Decrypt path
        let mut receiver = MediaSession::new();
        receiver
            .set_min_key_version(v.key_version, 0)
            .expect("set_min_key_version");
        receiver
            .install_peer_csk(v.key_version, v.key_id, &csk, &sender_ascii, 0)
            .expect("install_peer_csk");
        let decrypted = receiver
            .decrypt_frame(v.scheme, &sender_ascii, &expected_wire, 10)
            .unwrap_or_else(|e| panic!("decrypt failed for {}: {e}", v.name));
        assert_eq!(
            decrypted, expected_decrypted,
            "decrypted mismatch for {}",
            v.name
        );
    }
}

#[test]
fn golden_negative_vectors() {
    let vectors = load_vectors();
    assert!(!vectors.negative_vectors.is_empty());

    for v in &vectors.negative_vectors {
        let csk = decode_32(&v.csk_hex);
        let uuid16 = decode_16(&v.sender_uuid16_hex);
        let sender_ascii = format_uuid16_ascii(&uuid16);
        assert_eq!(
            sender_ascii.as_slice(),
            v.sender_uuid.as_bytes(),
            "{}",
            v.name
        );

        let wire = hex::decode(&v.wire_hex).expect("wire hex");
        let mut receiver = MediaSession::new();
        if v.install_key {
            receiver
                .set_min_key_version(v.key_version, 0)
                .expect("set_min_key_version");
            receiver
                .install_peer_csk(v.key_version, v.key_id, &csk, &sender_ascii, 0)
                .expect("install_peer_csk");
        }

        let err = receiver
            .decrypt_frame(v.scheme, &sender_ascii, &wire, 100)
            .expect_err(&format!("expected failure for {}", v.name));

        let ok = match v.expected_rust_status.as_str() {
            "CM_DROP_UNSUPPORTED" => matches!(err, MediaError::Unsupported),
            "CM_DROP_MALFORMED" => matches!(err, MediaError::Malformed),
            "CM_DROP_UNENCRYPTED" => matches!(err, MediaError::Unencrypted),
            "CM_DROP_AUTH_FAILED" => matches!(err, MediaError::AuthFailed),
            "CM_KEY_MISS" => matches!(err, MediaError::KeyMiss { .. }),
            other => panic!("unexpected expected_rust_status `{other}` in {}", v.name),
        };
        assert!(
            ok,
            "wrong error for {}: expected {}, got {err:?}",
            v.name, v.expected_rust_status
        );
    }
}
