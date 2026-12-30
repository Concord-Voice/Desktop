use concord_media::{
    MAX_DECRYPT_KEYS, MAX_RATCHET_STEPS_GLOBAL, MAX_RATCHET_STEPS_PER_SENDER, MediaError,
    MediaSession, OVERLAP_RETIRE_MS, OsNonceSource, RATCHET_KEY_BACKOFF_MS, RATCHET_WORK_WINDOW_MS,
    Scheme, derive_frame_key, max_encrypted_len, ratchet_key,
};

const CSK: [u8; 32] = [0x42u8; 32];
const LOCAL_ID: &[u8] = b"00000000-0000-4000-8000-000000000001";
const PEER_A: &[u8] = b"550e8400-e29b-41d4-a716-446655440000";
const PEER_B: &[u8] = b"550e8400-e29b-41d4-a716-446655440001";

fn make_sender(sender_id: &[u8], key_version: u32, key_id: u16) -> MediaSession {
    let mut s = MediaSession::new();
    s.install_csk(key_version, &CSK, sender_id, 0).unwrap();
    let mut cur = 0u16;
    while cur < key_id {
        let step = (key_id - cur).min(100);
        cur += step;
        s.catch_up_to_epoch(cur, 0).unwrap();
    }
    s
}

fn encrypt_opus(sender: &MediaSession, payload: &[u8]) -> Vec<u8> {
    let mut rng = OsNonceSource;
    sender
        .encrypt_frame(Scheme::Opus.as_u8(), payload, &mut rng)
        .unwrap()
}

#[test]
fn fifo_2048_eviction_and_reinsert_refresh() {
    let mut receiver = MediaSession::new();
    let frame_key = derive_frame_key(&CSK, PEER_A).unwrap();
    let mut raw = *frame_key.raw_bytes();

    // Fill cache to exact capacity (MAX_DECRYPT_KEYS = 2048).
    for i in 0..MAX_DECRYPT_KEYS {
        let peer = format!("peer-{i:04}");
        receiver
            .install_decrypt_key(1, 0, raw, peer.as_bytes(), 0)
            .unwrap();
    }

    // Encrypt a frame under peer-0000 and peer-0001 using the exact same raw key.
    let mut sender_0 = MediaSession::new();
    sender_0.install_csk(1, &CSK, PEER_A, 0).unwrap();
    let wire_0 = encrypt_opus(&sender_0, b"hello-0");
    assert_eq!(
        receiver
            .decrypt_frame(Scheme::Opus.as_u8(), b"peer-0000", &wire_0, 1)
            .unwrap(),
        b"hello-0"
    );

    // Refresh peer-0000 to the back of the FIFO queue before inserting peer-2048.
    receiver
        .install_decrypt_key(1, 0, raw, b"peer-0000", 2)
        .unwrap();

    // Inserting the 2049th distinct key must evict the oldest (peer-0001, since peer-0000 moved to back).
    receiver
        .install_decrypt_key(1, 0, raw, b"peer-2048", 3)
        .unwrap();
    raw.fill(0);

    assert_eq!(
        receiver
            .decrypt_frame(Scheme::Opus.as_u8(), b"peer-0000", &wire_0, 4)
            .unwrap(),
        b"hello-0"
    );
    assert_eq!(
        receiver
            .decrypt_frame(Scheme::Opus.as_u8(), b"peer-2048", &wire_0, 4)
            .unwrap(),
        b"hello-0"
    );
    let evicted = receiver
        .decrypt_frame(Scheme::Opus.as_u8(), b"peer-0001", &wire_0, 4)
        .unwrap_err();
    assert_eq!(
        evicted,
        MediaError::KeyMiss {
            key_version: 1,
            key_id: 0
        }
    );
}

#[test]
fn overlap_retirement_10s_boundary_for_version_and_epoch() {
    // Version overlap: decrypt succeeds at 9_999 ms, expires at 10_000 ms,
    // and decrypting at 9_999 ms does NOT extend the retirement deadline.
    let sender_v1 = make_sender(PEER_A, 1, 0);
    let wire_v1_a = encrypt_opus(&sender_v1, b"frame-a");
    let wire_v1_b = encrypt_opus(&sender_v1, b"frame-b");

    let mut receiver = MediaSession::new();
    receiver.install_csk(1, &CSK, LOCAL_ID, 0).unwrap();
    receiver.install_peer_csk(1, 0, &CSK, PEER_A, 0).unwrap();

    // Advance local key version to 2 at t = 0 -> v1 retires at t = 10_000.
    receiver.set_min_key_version(2, 0).unwrap();

    assert_eq!(
        receiver
            .decrypt_frame(
                Scheme::Opus.as_u8(),
                PEER_A,
                &wire_v1_a,
                OVERLAP_RETIRE_MS - 1
            )
            .unwrap(),
        b"frame-a"
    );
    assert_eq!(
        receiver
            .decrypt_frame(Scheme::Opus.as_u8(), PEER_A, &wire_v1_b, OVERLAP_RETIRE_MS)
            .unwrap_err(),
        MediaError::KeyMiss {
            key_version: 1,
            key_id: 0
        }
    );

    // Epoch overlap: rotate_epoch(1_000) retires key_id 0 at t = 11_000.
    let sender_e0 = make_sender(PEER_B, 2, 0);
    let wire_e0 = encrypt_opus(&sender_e0, b"epoch-0");
    receiver
        .install_peer_csk(2, 0, &CSK, PEER_B, 1_000)
        .unwrap();
    let new_kid = receiver.rotate_epoch(1_000).unwrap();
    assert_eq!(new_kid, 1);

    assert_eq!(
        receiver
            .decrypt_frame(
                Scheme::Opus.as_u8(),
                PEER_B,
                &wire_e0,
                1_000 + OVERLAP_RETIRE_MS - 1
            )
            .unwrap(),
        b"epoch-0"
    );
    assert_eq!(
        receiver
            .decrypt_frame(
                Scheme::Opus.as_u8(),
                PEER_B,
                &wire_e0,
                1_000 + OVERLAP_RETIRE_MS
            )
            .unwrap_err(),
        MediaError::KeyMiss {
            key_version: 2,
            key_id: 0
        }
    );
}

#[test]
fn monotonic_version_and_epoch_downgrade_rejected() {
    let mut session = MediaSession::new();
    session.install_csk(5, &CSK, LOCAL_ID, 0).unwrap();

    assert_eq!(
        session.install_csk(4, &CSK, LOCAL_ID, 1),
        Err(MediaError::VersionDowngrade)
    );
    assert_eq!(
        session.set_min_key_version(4, 1),
        Err(MediaError::VersionDowngrade)
    );
    assert_eq!(
        session.install_peer_csk(4, 0, &CSK, PEER_A, 1),
        Err(MediaError::VersionDowngrade)
    );

    let raw = *derive_frame_key(&CSK, PEER_A).unwrap().raw_bytes();
    assert_eq!(
        session.install_decrypt_key(4, 0, raw, PEER_A, 1),
        Err(MediaError::VersionDowngrade)
    );

    // Install epoch 3 at version 5, then reject epoch 2 for same (peer, version).
    session.install_peer_csk(5, 3, &CSK, PEER_A, 2).unwrap();
    assert_eq!(
        session.install_peer_csk(5, 2, &CSK, PEER_A, 3),
        Err(MediaError::EpochDowngrade)
    );
    assert_eq!(
        session.install_decrypt_key(5, 2, raw, PEER_A, 3),
        Err(MediaError::EpochDowngrade)
    );

    // Explicit gap > 100 rejected.
    assert_eq!(
        session.install_peer_csk(5, 101, &CSK, PEER_B, 4),
        Err(MediaError::EpochGapTooLarge)
    );
    assert_eq!(
        session.catch_up_to_epoch(101, 4),
        Err(MediaError::EpochGapTooLarge)
    );
}

#[test]
fn higher_epoch_preserved_on_rotate_epoch_without_extending_overlap() {
    let sender_e0 = make_sender(PEER_A, 1, 0);
    let sender_e1 = make_sender(PEER_A, 1, 1);
    let sender_e2 = make_sender(PEER_A, 1, 2);

    let wire_e0 = encrypt_opus(&sender_e0, b"e0");
    let wire_e1 = encrypt_opus(&sender_e1, b"e1");
    let wire_e2 = encrypt_opus(&sender_e2, b"e2");

    let mut receiver = MediaSession::new();
    receiver.install_csk(1, &CSK, LOCAL_ID, 0).unwrap();
    receiver.install_peer_csk(1, 0, &CSK, PEER_A, 0).unwrap();

    // Self-heal to epoch 2 at t = 0; this retires epoch 0 at t = 10_000.
    assert_eq!(
        receiver
            .decrypt_frame(Scheme::Opus.as_u8(), PEER_A, &wire_e2, 0)
            .unwrap(),
        b"e2"
    );

    // Local rotation from 0 -> 1 at t = 5_000 installs intermediate epoch 1 with
    // the original overlap cutoff (t = 10_000), while epoch 2 remains permanent.
    assert_eq!(receiver.rotate_epoch(5_000).unwrap(), 1);

    assert_eq!(
        receiver
            .decrypt_frame(Scheme::Opus.as_u8(), PEER_A, &wire_e0, 9_999)
            .unwrap(),
        b"e0"
    );
    assert_eq!(
        receiver
            .decrypt_frame(Scheme::Opus.as_u8(), PEER_A, &wire_e1, 9_999)
            .unwrap(),
        b"e1"
    );

    // At t = 10_000, both epoch 0 and intermediate epoch 1 expire, but epoch 2 survives.
    assert_eq!(
        receiver
            .decrypt_frame(Scheme::Opus.as_u8(), PEER_A, &wire_e0, 10_000)
            .unwrap_err(),
        MediaError::KeyMiss {
            key_version: 1,
            key_id: 0
        }
    );
    assert_eq!(
        receiver
            .decrypt_frame(Scheme::Opus.as_u8(), PEER_A, &wire_e1, 10_000)
            .unwrap_err(),
        MediaError::KeyMiss {
            key_version: 1,
            key_id: 1
        }
    );
    assert_eq!(
        receiver
            .decrypt_frame(Scheme::Opus.as_u8(), PEER_A, &wire_e2, 100_000)
            .unwrap(),
        b"e2"
    );
}

#[test]
fn ratchet_work_budgets_backoff_and_no_commit_on_auth_failure() {
    assert_eq!(MAX_RATCHET_STEPS_PER_SENDER, 10);
    assert_eq!(MAX_RATCHET_STEPS_GLOBAL, 64);

    // 1. Backoff (350 ms) and no key commit on GCM auth failure.
    let sender_1 = make_sender(PEER_A, 1, 1);
    let valid_wire_1 = encrypt_opus(&sender_1, b"valid-1");
    let mut forged_wire_1 = valid_wire_1.clone();
    forged_wire_1[0] ^= 0x80; // tampers authenticated clear TOC byte

    let mut receiver = MediaSession::new();
    receiver.install_peer_csk(1, 0, &CSK, PEER_A, 0).unwrap();

    // First attempt at t = 0 performs 1 ratchet step, fails GCM auth, must NOT commit key_id=1.
    assert_eq!(
        receiver
            .decrypt_frame(Scheme::Opus.as_u8(), PEER_A, &forged_wire_1, 0)
            .unwrap_err(),
        MediaError::AuthFailed
    );
    assert!(
        receiver
            .lookup_decrypt_hit(PEER_A, 1, 1, 0)
            .unwrap()
            .is_none(),
        "ratcheted key must not be committed after GCM auth failure"
    );

    // Within 350 ms backoff window -> throttled as KeyMiss.
    assert_eq!(
        receiver
            .decrypt_frame(
                Scheme::Opus.as_u8(),
                PEER_A,
                &valid_wire_1,
                RATCHET_KEY_BACKOFF_MS - 1
            )
            .unwrap_err(),
        MediaError::KeyMiss {
            key_version: 1,
            key_id: 1
        }
    );

    // At exactly 350 ms -> succeeds and commits key_id=1.
    assert_eq!(
        receiver
            .decrypt_frame(
                Scheme::Opus.as_u8(),
                PEER_A,
                &valid_wire_1,
                RATCHET_KEY_BACKOFF_MS
            )
            .unwrap(),
        b"valid-1"
    );

    // 2. Per-frame cap (<=10 steps) and per-sender 15s budget (10 steps).
    let sender_11 = make_sender(PEER_B, 1, 11);
    let wire_11 = encrypt_opus(&sender_11, b"gap-11");
    let sender_10 = make_sender(PEER_B, 1, 10);
    let wire_10 = encrypt_opus(&sender_10, b"gap-10");
    let sender_9 = make_sender(PEER_B, 1, 9);
    let wire_9 = encrypt_opus(&sender_9, b"gap-9");

    let mut budget_rx = MediaSession::new();
    budget_rx.install_peer_csk(1, 0, &CSK, PEER_B, 0).unwrap();

    // Gap 11 > 10 fails immediately without consuming sender budget.
    assert_eq!(
        budget_rx
            .decrypt_frame(Scheme::Opus.as_u8(), PEER_B, &wire_11, 0)
            .unwrap_err(),
        MediaError::KeyMiss {
            key_version: 1,
            key_id: 11
        }
    );

    // Gap 10 consumes all 10 sender steps in window [0, 15_000).
    assert_eq!(
        budget_rx
            .decrypt_frame(Scheme::Opus.as_u8(), PEER_B, &wire_10, 0)
            .unwrap(),
        b"gap-10"
    );

    // Re-seed base key at epoch 0 via fresh session to verify sender window rejection before 15s.
    let mut sender_budget_rx = MediaSession::new();
    sender_budget_rx
        .install_peer_csk(1, 0, &CSK, PEER_B, 0)
        .unwrap();
    let mut forged_10 = wire_10.clone();
    forged_10[0] ^= 0x01;
    assert_eq!(
        sender_budget_rx
            .decrypt_frame(Scheme::Opus.as_u8(), PEER_B, &forged_10, 0)
            .unwrap_err(),
        MediaError::AuthFailed
    );
    // Attempting epoch 9 (9 steps) at t = 14_999 exceeds 10 steps/sender/15s -> KeyMiss.
    assert_eq!(
        sender_budget_rx
            .decrypt_frame(
                Scheme::Opus.as_u8(),
                PEER_B,
                &wire_9,
                RATCHET_WORK_WINDOW_MS - 1
            )
            .unwrap_err(),
        MediaError::KeyMiss {
            key_version: 1,
            key_id: 9
        }
    );
    // At t = 15_000, window resets and epoch 9 succeeds.
    assert_eq!(
        sender_budget_rx
            .decrypt_frame(
                Scheme::Opus.as_u8(),
                PEER_B,
                &wire_9,
                RATCHET_WORK_WINDOW_MS
            )
            .unwrap(),
        b"gap-9"
    );

    // 3. Global 15s budget (64 steps across senders).
    let mut global_rx = MediaSession::new();
    for idx in 0..6u8 {
        let sid = format!("550e8400-e29b-41d4-a716-4466554401{idx:02x}");
        let s = make_sender(sid.as_bytes(), 1, 10);
        let w = encrypt_opus(&s, b"g");
        global_rx
            .install_peer_csk(1, 0, &CSK, sid.as_bytes(), 0)
            .unwrap();
        assert_eq!(
            global_rx
                .decrypt_frame(Scheme::Opus.as_u8(), sid.as_bytes(), &w, 100)
                .unwrap(),
            b"g"
        );
    }
    // 60 global steps used; 7th sender asking for 5 steps (65 > 64) fails, 4 steps (64 <= 64) succeeds.
    let sid_7 = b"550e8400-e29b-41d4-a716-4466554401ff";
    global_rx.install_peer_csk(1, 0, &CSK, sid_7, 0).unwrap();
    let w_5 = encrypt_opus(&make_sender(sid_7, 1, 5), b"g5");
    let w_4 = encrypt_opus(&make_sender(sid_7, 1, 4), b"g4");
    assert_eq!(
        global_rx
            .decrypt_frame(Scheme::Opus.as_u8(), sid_7, &w_5, 100)
            .unwrap_err(),
        MediaError::KeyMiss {
            key_version: 1,
            key_id: 5
        }
    );
    assert_eq!(
        global_rx
            .decrypt_frame(Scheme::Opus.as_u8(), sid_7, &w_4, 100)
            .unwrap(),
        b"g4"
    );
}

#[test]
fn peer_revocation_generation_blocks_decrypt_rotation_and_inflight_commit() {
    let sender_a = make_sender(PEER_A, 1, 0);
    let sender_a_e1 = make_sender(PEER_A, 1, 1);
    let sender_b_e1 = make_sender(PEER_B, 1, 1);

    let wire_a0 = encrypt_opus(&sender_a, b"a0");
    let wire_a1 = encrypt_opus(&sender_a_e1, b"a1");
    let wire_b1 = encrypt_opus(&sender_b_e1, b"b1");

    let mut receiver = MediaSession::new();
    receiver.install_csk(1, &CSK, LOCAL_ID, 0).unwrap();
    receiver.install_peer_csk(1, 0, &CSK, PEER_A, 0).unwrap();
    receiver.install_peer_csk(1, 0, &CSK, PEER_B, 0).unwrap();
    assert_eq!(receiver.peer_revocation_gen(PEER_A), 0);

    // Prepare an in-flight ratchet for PEER_A epoch 1 before revocation.
    let lookup = receiver
        .prepare_decrypt_or_ratchet(PEER_A, 1, 1, 10)
        .unwrap();
    let (derived_key, derived, rev_gen) = concord_media::session::resolve_lookup(lookup).unwrap();
    assert!(derived);
    assert_eq!(rev_gen, 0);

    // Revoke PEER_A while ratchet was in flight.
    receiver.revoke_peer(PEER_A).unwrap();
    assert_eq!(receiver.peer_revocation_gen(PEER_A), 1);

    // In-flight commit and cached-key verification must fail closed with KeyMiss.
    assert_eq!(
        receiver
            .commit_derived_decrypt_key(PEER_A, 1, 1, derived_key, rev_gen, 20)
            .unwrap_err(),
        MediaError::KeyMiss {
            key_version: 1,
            key_id: 1
        }
    );
    assert_eq!(
        receiver
            .verify_peer_not_revoked(PEER_A, 1, 0, rev_gen)
            .unwrap_err(),
        MediaError::KeyMiss {
            key_version: 1,
            key_id: 0
        }
    );

    // Rotating local epoch preserves PEER_B while keeping PEER_A revoked.
    assert_eq!(receiver.rotate_epoch(30).unwrap(), 1);
    assert_eq!(
        receiver
            .decrypt_frame(Scheme::Opus.as_u8(), PEER_A, &wire_a0, 40)
            .unwrap_err(),
        MediaError::KeyMiss {
            key_version: 1,
            key_id: 0
        }
    );
    assert_eq!(
        receiver
            .decrypt_frame(Scheme::Opus.as_u8(), PEER_A, &wire_a1, 40)
            .unwrap_err(),
        MediaError::KeyMiss {
            key_version: 1,
            key_id: 1
        }
    );
    assert_eq!(
        receiver
            .decrypt_frame(Scheme::Opus.as_u8(), PEER_B, &wire_b1, 40)
            .unwrap(),
        b"b1"
    );

    // Re-keying via ratchet_key sanity check to keep unused import warning clear.
    let k0 = derive_frame_key(&CSK, PEER_A).unwrap();
    assert_ne!(k0.raw_bytes(), ratchet_key(&k0).unwrap().raw_bytes());
}

#[test]
fn u16_max_wraparound_returns_epoch_gap_too_large() {
    let mut session = MediaSession::new();
    session.install_csk(1, &CSK, LOCAL_ID, 0).unwrap();

    // Advance in <= 100 step increments to u16::MAX.
    let mut target = 0u16;
    while target < u16::MAX {
        let delta = (u16::MAX - target).min(100);
        target += delta;
        session.catch_up_to_epoch(target, 0).unwrap();
    }
    assert_eq!(session.current_key_id().unwrap(), u16::MAX);
    assert_eq!(session.rotate_epoch(1), Err(MediaError::EpochGapTooLarge));
}

#[test]
fn max_encrypted_len_handles_overflow_dtx_and_hevc() {
    assert_eq!(max_encrypted_len(Scheme::Opus.as_u8(), 0), 39);
    assert_eq!(max_encrypted_len(Scheme::Vp8.as_u8(), 0), 39);
    assert_eq!(max_encrypted_len(Scheme::Vp9.as_u8(), 0), 39);
    assert_eq!(max_encrypted_len(Scheme::Av1.as_u8(), 0), 39);
    assert_eq!(max_encrypted_len(Scheme::H264.as_u8(), 0), 57);

    assert_eq!(max_encrypted_len(Scheme::Hevc.as_u8(), 1024), 0);
    assert_eq!(max_encrypted_len(0, 1024), 0);
    assert_eq!(max_encrypted_len(7, 1024), 0);
    assert_eq!(max_encrypted_len(255, 1024), 0);

    for scheme in [1u8, 2, 3, 4, 5] {
        assert_eq!(
            max_encrypted_len(scheme, usize::MAX),
            0,
            "overflow at usize::MAX must return 0 for scheme {scheme}"
        );
        assert_eq!(
            max_encrypted_len(scheme, usize::MAX - 10),
            0,
            "near-overflow must return 0 for scheme {scheme}"
        );
    }
}

#[test]
fn key_version_zero_rejected_in_core() {
    let mut session = MediaSession::new();
    let frame_key = [0x33u8; 32];
    assert_eq!(
        session.install_csk(0, &CSK, LOCAL_ID, 0),
        Err(MediaError::InvalidArg)
    );
    assert_eq!(
        session.set_min_key_version(0, 0),
        Err(MediaError::InvalidArg)
    );
    assert_eq!(
        session.install_peer_csk(0, 0, &CSK, PEER_A, 0),
        Err(MediaError::InvalidArg)
    );
    assert_eq!(
        session.install_decrypt_key(0, 0, frame_key, PEER_A, 0),
        Err(MediaError::InvalidArg)
    );
    assert_eq!(
        session.install_encrypt_key(0, 0, frame_key, 0),
        Err(MediaError::InvalidArg)
    );
}

#[test]
fn install_encrypt_key_supports_explicit_epoch_and_enforces_monotonic_version() {
    let mut session = MediaSession::new();
    let enc_key_v2 = [0x44u8; 32];
    let peer_key_v1 = [0x55u8; 32];

    session
        .install_decrypt_key(1, 0, peer_key_v1, PEER_A, 0)
        .unwrap();
    session
        .install_encrypt_key(2, 7, enc_key_v2, 1_000)
        .unwrap();
    assert_eq!(session.current_key_version().unwrap(), 2);
    assert_eq!(session.current_key_id().unwrap(), 7);

    // Version downgrade must fail closed.
    assert_eq!(
        session.install_encrypt_key(1, 8, enc_key_v2, 1_001),
        Err(MediaError::VersionDowngrade)
    );
    assert_eq!(session.current_key_version().unwrap(), 2);
    assert_eq!(session.current_key_id().unwrap(), 7);

    // Zeroized context rejects install_encrypt_key.
    session.zeroize_and_destroy();
    assert_eq!(
        session.install_encrypt_key(3, 0, enc_key_v2, 2_000),
        Err(MediaError::Destroyed)
    );
}
