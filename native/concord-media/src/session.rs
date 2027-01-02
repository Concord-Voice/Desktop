//! Stateful Media E2EE v6 session: key custody, FIFO decrypt cache,
//! overlap retirement, peer revocation, and bounded self-healing ratcheting.

use std::collections::HashMap;
use std::sync::Arc;

use zeroize::Zeroize;

use crate::{
    MAX_EXPLICIT_EPOCH_GAP, MAX_SELF_HEAL_RATCHET_STEPS, MediaError, NonceSource, Scheme,
    av1::{av1_entries, decrypt_av1_entries_with_key, encrypt_av1_frame, prepare_av1_decrypt},
    fifo_map::FifoMap,
    h264::{decrypt_h264_with_key, encrypt_h264_frame, parse_h264_decrypt},
    kdf::{FrameKey, derive_frame_key, ratchet_key},
    whole_frame::{decrypt_whole_frame_with_key, encrypt_whole_frame, parse_whole_frame},
};

pub const MAX_DECRYPT_KEYS: usize = 2048;
pub const OVERLAP_RETIRE_MS: u64 = 10_000;
pub const RATCHET_WORK_WINDOW_MS: u64 = 15_000;
pub const RATCHET_KEY_BACKOFF_MS: u64 = 350;
pub const MAX_RATCHET_STEPS_PER_SENDER: u32 = 10;
pub const MAX_RATCHET_STEPS_GLOBAL: u32 = 64;
pub const MAX_RATCHET_WORK_TRACKED: usize = 2048;
pub const MAX_RATCHET_KEY_ATTEMPTS_TRACKED: usize = 512;

type SenderId = Box<[u8]>;
type DecryptKeyId = (SenderId, u32, u16);

#[derive(Clone)]
struct DecryptKeyEntry {
    key: Arc<FrameKey>,
    expires_ms: Option<u64>,
}

#[derive(Debug, Clone, Copy, Default)]
struct RatchetWindow {
    window_start_ms: Option<u64>,
    steps: u32,
}

/// Snapshot of encrypt state allowing lock-free AEAD encryption.
pub struct EncryptSnapshot {
    pub key: Arc<FrameKey>,
    pub key_version: u32,
    pub key_id: u16,
}

/// Snapshot of a decrypt key lookup or reserved ratchet derivation plan.
pub enum DecryptLookup {
    Hit {
        key: Arc<FrameKey>,
        revocation_gen: u64,
    },
    Ratchet {
        base_key: Arc<FrameKey>,
        steps: u16,
        revocation_gen: u64,
    },
}

/// Pure-Rust Media E2EE v6 session state.
///
/// Contains zero internal locks and zero wall-clock calls so callers control
/// synchronization (`RwLock` in FFI) and monotonic time (`now_ms: u64`).
pub struct MediaSession {
    destroyed: bool,
    current_key_id: u16,
    current_key_version: u32,
    encrypt_key: Option<Arc<FrameKey>>,
    decrypt_keys: FifoMap<DecryptKeyId, DecryptKeyEntry>,
    peer_revocation_gen: HashMap<SenderId, u64>,
    ratchet_work_by_sender: FifoMap<SenderId, RatchetWindow>,
    ratchet_work_global: RatchetWindow,
    ratchet_key_attempts: FifoMap<DecryptKeyId, u64>,
}

impl Default for MediaSession {
    fn default() -> Self {
        Self::new()
    }
}

impl Drop for MediaSession {
    fn drop(&mut self) {
        self.clear_all_state();
    }
}

impl MediaSession {
    /// Create an empty, uninitialized session.
    #[must_use]
    pub fn new() -> Self {
        Self {
            destroyed: false,
            current_key_id: 0,
            current_key_version: 0,
            encrypt_key: None,
            decrypt_keys: FifoMap::new(),
            peer_revocation_gen: HashMap::new(),
            ratchet_work_by_sender: FifoMap::new(),
            ratchet_work_global: RatchetWindow::default(),
            ratchet_key_attempts: FifoMap::new(),
        }
    }

    #[inline]
    fn assert_active(&self) -> Result<(), MediaError> {
        if self.destroyed {
            Err(MediaError::Destroyed)
        } else {
            Ok(())
        }
    }

    fn clear_all_state(&mut self) {
        self.encrypt_key = None;
        self.decrypt_keys.clear();
        self.peer_revocation_gen.clear();
        self.ratchet_work_by_sender.clear();
        self.ratchet_key_attempts.clear();
        self.ratchet_work_global = RatchetWindow::default();
        self.current_key_id = 0;
        self.current_key_version = 0;
    }

    /// Zeroize all key material and permanently tombstone this session.
    /// Every subsequent operation fails closed with [`MediaError::Destroyed`].
    pub fn zeroize_and_destroy(&mut self) {
        self.destroyed = true;
        self.clear_all_state();
    }

    #[inline]
    pub fn is_destroyed(&self) -> bool {
        self.destroyed
    }

    pub fn current_key_id(&self) -> Result<u16, MediaError> {
        self.assert_active()?;
        Ok(self.current_key_id)
    }

    pub fn current_key_version(&self) -> Result<u32, MediaError> {
        self.assert_active()?;
        Ok(self.current_key_version)
    }

    pub fn peer_revocation_gen(&self, sender_id: &[u8]) -> u64 {
        self.peer_revocation_gen
            .get(sender_id)
            .copied()
            .unwrap_or(0)
    }

    /// Install a channel CSK for local encryption (`key_id = 0`) and advance
    /// `current_key_version` monotonically (retiring older decrypt versions
    /// with a 10 s overlap window).
    pub fn install_csk(
        &mut self,
        key_version: u32,
        csk: &[u8; 32],
        local_sender_id: &[u8],
        now_ms: u64,
    ) -> Result<(), MediaError> {
        self.assert_active()?;
        if key_version == 0 {
            return Err(MediaError::InvalidArg);
        }
        if key_version < self.current_key_version {
            return Err(MediaError::VersionDowngrade);
        }
        let derived = derive_frame_key(csk, local_sender_id)?;
        if key_version > self.current_key_version {
            self.retire_versions_below(key_version, now_ms);
            self.current_key_version = key_version;
        }
        self.encrypt_key = Some(Arc::new(derived));
        self.current_key_id = 0;
        Ok(())
    }

    /// Install a pre-derived 32-byte encrypt frame key at an explicit `(key_version, key_id)`.
    /// Rejects `key_version == 0` and version downgrades, retires older decrypt versions after
    /// [`OVERLAP_RETIRE_MS`], and always zeroizes the caller-supplied staging array.
    pub fn install_encrypt_key(
        &mut self,
        key_version: u32,
        key_id: u16,
        mut frame_key: [u8; 32],
        now_ms: u64,
    ) -> Result<(), MediaError> {
        let res = (|| {
            self.assert_active()?;
            if key_version == 0 {
                return Err(MediaError::InvalidArg);
            }
            if key_version < self.current_key_version {
                return Err(MediaError::VersionDowngrade);
            }
            let key = Arc::new(FrameKey::from_raw(frame_key));
            if key_version > self.current_key_version {
                self.retire_versions_below(key_version, now_ms);
                self.current_key_version = key_version;
            }
            self.encrypt_key = Some(key);
            self.current_key_id = key_id;
            Ok(())
        })();
        frame_key.zeroize();
        res
    }

    /// Monotonically advance `current_key_version`, retiring older decrypt keys
    /// after [`OVERLAP_RETIRE_MS`].
    pub fn set_min_key_version(&mut self, key_version: u32, now_ms: u64) -> Result<(), MediaError> {
        self.assert_active()?;
        if key_version == 0 {
            return Err(MediaError::InvalidArg);
        }
        if key_version < self.current_key_version {
            return Err(MediaError::VersionDowngrade);
        }
        if key_version > self.current_key_version {
            self.retire_versions_below(key_version, now_ms);
            self.current_key_version = key_version;
        }
        Ok(())
    }

    fn retire_versions_below(&mut self, new_version: u32, now_ms: u64) {
        let retire_at = now_ms.saturating_add(OVERLAP_RETIRE_MS);
        self.decrypt_keys.retain(|(_, ver, _), entry| {
            if *ver < new_version {
                entry.expires_ms =
                    Some(entry.expires_ms.map_or(retire_at, |cur| cur.min(retire_at)));
            }
            entry.expires_ms.is_none_or(|exp| exp > now_ms)
        });
    }

    /// Derive and install a peer decrypt key from a CSK for `(sender, key_version, key_id)`.
    pub fn install_peer_csk(
        &mut self,
        key_version: u32,
        key_id: u16,
        csk: &[u8; 32],
        peer_id: &[u8],
        now_ms: u64,
    ) -> Result<(), MediaError> {
        self.assert_active()?;
        if key_version == 0 {
            return Err(MediaError::InvalidArg);
        }
        if key_id > MAX_EXPLICIT_EPOCH_GAP {
            return Err(MediaError::EpochGapTooLarge);
        }
        let rev_gen = self.peer_revocation_gen(peer_id);
        let mut key = derive_frame_key(csk, peer_id)?;
        for _ in 0..key_id {
            key = ratchet_key(&key)?;
        }
        self.assert_active()?;
        if self.peer_revocation_gen(peer_id) != rev_gen {
            return Err(MediaError::KeyMiss {
                key_version,
                key_id,
            });
        }
        self.remember_decrypt_key(peer_id, key_version, key_id, Arc::new(key), now_ms)
    }

    /// Install a pre-derived 32-byte decrypt frame key (e.g., decrypt-only consumers).
    pub fn install_decrypt_key(
        &mut self,
        key_version: u32,
        key_id: u16,
        mut frame_key: [u8; 32],
        peer_id: &[u8],
        now_ms: u64,
    ) -> Result<(), MediaError> {
        let res = (|| {
            self.assert_active()?;
            if key_version == 0 {
                return Err(MediaError::InvalidArg);
            }
            let key = Arc::new(FrameKey::from_raw(frame_key));
            self.remember_decrypt_key(peer_id, key_version, key_id, key, now_ms)
        })();
        frame_key.zeroize();
        res
    }

    fn remember_decrypt_key(
        &mut self,
        sender_id: &[u8],
        key_version: u32,
        key_id: u16,
        key: Arc<FrameKey>,
        now_ms: u64,
    ) -> Result<(), MediaError> {
        self.assert_active()?;
        if key_version < self.current_key_version {
            return Err(MediaError::VersionDowngrade);
        }
        self.prune_expired(now_ms);

        let retire_at = now_ms.saturating_add(OVERLAP_RETIRE_MS);
        let mut has_newer_epoch = false;
        for ((s, v, kid), _) in self.decrypt_keys.iter() {
            if s.as_ref() == sender_id && *v == key_version && *kid > key_id {
                has_newer_epoch = true;
                break;
            }
        }
        if has_newer_epoch {
            return Err(MediaError::EpochDowngrade);
        }

        // Retire older epochs for the same (sender, key_version).
        self.decrypt_keys.retain(|(s, v, kid), entry| {
            if s.as_ref() == sender_id && *v == key_version && *kid < key_id {
                entry.expires_ms =
                    Some(entry.expires_ms.map_or(retire_at, |cur| cur.min(retire_at)));
            }
            true
        });

        let id: DecryptKeyId = (sender_id.into(), key_version, key_id);
        self.ratchet_key_attempts.remove(&id);
        self.decrypt_keys.insert(
            id,
            DecryptKeyEntry {
                key,
                expires_ms: None,
            },
        );
        self.decrypt_keys.evict_to(MAX_DECRYPT_KEYS);
        Ok(())
    }

    fn prune_expired(&mut self, now_ms: u64) {
        self.decrypt_keys
            .retain(|_, entry| entry.expires_ms.is_none_or(|exp| exp > now_ms));
    }

    /// Revoke all cached decrypt keys for `peer_id` and bump their revocation generation.
    pub fn revoke_peer(&mut self, peer_id: &[u8]) -> Result<(), MediaError> {
        self.assert_active()?;
        if peer_id.is_empty() {
            return Ok(());
        }
        let next_gen = self.peer_revocation_gen(peer_id).saturating_add(1);
        self.peer_revocation_gen.insert(peer_id.into(), next_gen);
        self.decrypt_keys
            .retain(|(s, _, _), _| s.as_ref() != peer_id);
        self.ratchet_key_attempts
            .retain(|(s, _, _), _| s.as_ref() != peer_id);
        Ok(())
    }

    /// Atomically ratchet the encrypt key and eligible decrypt keys forward by 1 epoch.
    pub fn rotate_epoch(&mut self, now_ms: u64) -> Result<u16, MediaError> {
        self.assert_active()?;
        let Some(current_encrypt) = self.encrypt_key.as_ref() else {
            return Err(MediaError::NoEncryptKey);
        };
        let old_key_id = self.current_key_id;
        let new_key_id = old_key_id
            .checked_add(1)
            .ok_or(MediaError::EpochGapTooLarge)?;
        let old_version = self.current_key_version;

        // Prepare encrypt + all decrypt ratchets BEFORE mutating session state.
        let new_encrypt = Arc::new(ratchet_key(current_encrypt)?);
        let mut sources: Vec<(DecryptKeyId, Arc<FrameKey>, u64)> = Vec::new();
        for ((s, v, kid), entry) in self.decrypt_keys.iter() {
            if *kid == old_key_id
                && *v >= old_version
                && entry.expires_ms.is_none_or(|exp| exp > now_ms)
            {
                let rev_gen = self.peer_revocation_gen(s.as_ref());
                sources.push(((s.clone(), *v, *kid), Arc::clone(&entry.key), rev_gen));
            }
        }

        let mut prepared: Vec<(DecryptKeyId, Arc<FrameKey>, u64)> =
            Vec::with_capacity(sources.len());
        for (id, base_key, rev_gen) in sources {
            let next_key = Arc::new(ratchet_key(&base_key)?);
            prepared.push((id, next_key, rev_gen));
        }

        // Atomic commit.
        let retire_at = now_ms.saturating_add(OVERLAP_RETIRE_MS);
        for ((sender, ver, _old_kid), next_key, rev_gen) in prepared {
            if self.peer_revocation_gen(sender.as_ref()) != rev_gen {
                continue;
            }
            let next_id: DecryptKeyId = (sender.clone(), ver, new_key_id);
            let old_id: DecryptKeyId = (sender.clone(), ver, old_key_id);
            let held_next_active = self
                .decrypt_keys
                .get(&next_id)
                .is_some_and(|e| e.expires_ms.is_none_or(|exp| exp > now_ms));

            if !held_next_active {
                let higher_held = self.has_epoch_at_or_above(
                    sender.as_ref(),
                    ver,
                    new_key_id.saturating_add(1),
                    now_ms,
                );
                let new_expires = if higher_held && new_key_id < u16::MAX {
                    let old_exp = self.decrypt_keys.get(&old_id).and_then(|e| e.expires_ms);
                    Some(old_exp.map_or(retire_at, |cur| cur.min(retire_at)))
                } else {
                    None
                };
                self.decrypt_keys.retain(|(s, v, kid), entry| {
                    if s.as_ref() == sender.as_ref() && *v == ver && *kid < new_key_id {
                        entry.expires_ms =
                            Some(entry.expires_ms.map_or(retire_at, |cur| cur.min(retire_at)));
                    }
                    true
                });
                self.ratchet_key_attempts.remove(&next_id);
                self.decrypt_keys.insert(
                    next_id,
                    DecryptKeyEntry {
                        key: next_key,
                        expires_ms: new_expires,
                    },
                );
            }
            if let Some(old_entry) = self.decrypt_keys.get_mut(&old_id) {
                old_entry.expires_ms = Some(
                    old_entry
                        .expires_ms
                        .map_or(retire_at, |cur| cur.min(retire_at)),
                );
            }
        }

        self.current_key_id = new_key_id;
        self.encrypt_key = Some(new_encrypt);
        self.prune_expired(now_ms);
        self.decrypt_keys.evict_to(MAX_DECRYPT_KEYS);
        Ok(new_key_id)
    }

    fn has_epoch_at_or_above(
        &self,
        sender_id: &[u8],
        key_version: u32,
        min_key_id: u16,
        now_ms: u64,
    ) -> bool {
        self.decrypt_keys.iter().any(|((s, v, kid), entry)| {
            s.as_ref() == sender_id
                && *v == key_version
                && *kid >= min_key_id
                && entry.expires_ms.is_none_or(|exp| exp > now_ms)
        })
    }

    /// Catch up monotonically to `target_key_id` (capped at `100` forward steps).
    pub fn catch_up_to_epoch(&mut self, target_key_id: u16, now_ms: u64) -> Result<(), MediaError> {
        self.assert_active()?;
        if self.encrypt_key.is_none() {
            return Err(MediaError::NoEncryptKey);
        }
        while self.current_key_id < target_key_id {
            let steps = target_key_id - self.current_key_id;
            if steps > MAX_EXPLICIT_EPOCH_GAP {
                return Err(MediaError::EpochGapTooLarge);
            }
            self.rotate_epoch(now_ms)?;
        }
        Ok(())
    }

    /// Snapshot the current encrypt key for lock-free encryption.
    pub fn snapshot_encrypt(&self) -> Result<EncryptSnapshot, MediaError> {
        self.assert_active()?;
        let Some(key) = self.encrypt_key.as_ref() else {
            return Err(MediaError::NoEncryptKey);
        };
        Ok(EncryptSnapshot {
            key: Arc::clone(key),
            key_version: self.current_key_version,
            key_id: self.current_key_id,
        })
    }

    /// Fast read-only cache lookup for decrypt.
    pub fn lookup_decrypt_hit(
        &self,
        sender_id: &[u8],
        key_version: u32,
        key_id: u16,
        now_ms: u64,
    ) -> Result<Option<(Arc<FrameKey>, u64)>, MediaError> {
        self.assert_active()?;
        let id: DecryptKeyId = (sender_id.into(), key_version, key_id);
        let rev_gen = self.peer_revocation_gen(sender_id);
        if let Some(entry) = self.decrypt_keys.get(&id)
            && entry.expires_ms.is_none_or(|exp| exp > now_ms)
        {
            return Ok(Some((Arc::clone(&entry.key), rev_gen)));
        }
        Ok(None)
    }

    /// Reserve bounded ratchet work for a cache miss (requires `&mut self`).
    /// Returns a snapshot so HKDF + AES-GCM can run outside the write lock.
    pub fn prepare_decrypt_or_ratchet(
        &mut self,
        sender_id: &[u8],
        key_version: u32,
        key_id: u16,
        now_ms: u64,
    ) -> Result<DecryptLookup, MediaError> {
        self.assert_active()?;
        let id: DecryptKeyId = (sender_id.into(), key_version, key_id);
        let rev_gen = self.peer_revocation_gen(sender_id);

        if let Some(entry) = self.decrypt_keys.get(&id) {
            if entry.expires_ms.is_none_or(|exp| exp > now_ms) {
                return Ok(DecryptLookup::Hit {
                    key: Arc::clone(&entry.key),
                    revocation_gen: rev_gen,
                });
            }
            self.decrypt_keys.remove(&id);
        }

        // Find nearest live base key with same (sender, key_version) and kid < key_id.
        let mut best: Option<(u16, Arc<FrameKey>)> = None;
        for ((s, v, kid), entry) in self.decrypt_keys.iter() {
            if s.as_ref() != sender_id
                || *v != key_version
                || entry.expires_ms.is_some_and(|exp| exp <= now_ms)
            {
                continue;
            }
            if *kid < key_id && best.as_ref().is_none_or(|(b, _)| *kid > *b) {
                best = Some((*kid, Arc::clone(&entry.key)));
            }
        }

        let Some((base_key_id, base_key)) = best else {
            return Err(MediaError::KeyMiss {
                key_version,
                key_id,
            });
        };
        let steps = key_id - base_key_id;
        if steps > MAX_SELF_HEAL_RATCHET_STEPS {
            return Err(MediaError::KeyMiss {
                key_version,
                key_id,
            });
        }

        self.reserve_ratchet_work(sender_id, key_version, key_id, u32::from(steps), now_ms)?;
        Ok(DecryptLookup::Ratchet {
            base_key,
            steps,
            revocation_gen: rev_gen,
        })
    }

    fn reserve_ratchet_work(
        &mut self,
        sender_id: &[u8],
        key_version: u32,
        key_id: u16,
        steps: u32,
        now_ms: u64,
    ) -> Result<(), MediaError> {
        let id: DecryptKeyId = (sender_id.into(), key_version, key_id);
        if let Some(&last_ms) = self.ratchet_key_attempts.get(&id)
            && now_ms.saturating_sub(last_ms) < RATCHET_KEY_BACKOFF_MS
        {
            return Err(MediaError::KeyMiss {
                key_version,
                key_id,
            });
        }

        let prev_sender = self
            .ratchet_work_by_sender
            .get(&sender_id.into())
            .copied()
            .unwrap_or_default();
        let sender_in_window = prev_sender
            .window_start_ms
            .is_some_and(|start| now_ms.saturating_sub(start) < RATCHET_WORK_WINDOW_MS);
        let sender_steps = if sender_in_window {
            prev_sender.steps
        } else {
            0
        };

        let global_in_window = self
            .ratchet_work_global
            .window_start_ms
            .is_some_and(|start| now_ms.saturating_sub(start) < RATCHET_WORK_WINDOW_MS);
        let global_steps = if global_in_window {
            self.ratchet_work_global.steps
        } else {
            0
        };

        if sender_steps.saturating_add(steps) > MAX_RATCHET_STEPS_PER_SENDER
            || global_steps.saturating_add(steps) > MAX_RATCHET_STEPS_GLOBAL
        {
            return Err(MediaError::KeyMiss {
                key_version,
                key_id,
            });
        }

        self.ratchet_work_by_sender.insert(
            sender_id.into(),
            RatchetWindow {
                window_start_ms: if sender_in_window {
                    prev_sender.window_start_ms
                } else {
                    Some(now_ms)
                },
                steps: sender_steps + steps,
            },
        );
        self.ratchet_work_by_sender
            .evict_to(MAX_RATCHET_WORK_TRACKED);

        self.ratchet_work_global = RatchetWindow {
            window_start_ms: if global_in_window {
                self.ratchet_work_global.window_start_ms
            } else {
                Some(now_ms)
            },
            steps: global_steps + steps,
        };

        self.ratchet_key_attempts.insert(id, now_ms);
        self.ratchet_key_attempts
            .evict_to(MAX_RATCHET_KEY_ATTEMPTS_TRACKED);
        Ok(())
    }

    /// Commit a ratcheted key after AES-GCM authentication succeeds, provided
    /// the session is still active and the peer was not revoked in flight.
    pub fn commit_derived_decrypt_key(
        &mut self,
        sender_id: &[u8],
        key_version: u32,
        key_id: u16,
        key: Arc<FrameKey>,
        expected_revocation_gen: u64,
        now_ms: u64,
    ) -> Result<(), MediaError> {
        self.assert_active()?;
        if self.peer_revocation_gen(sender_id) != expected_revocation_gen {
            return Err(MediaError::KeyMiss {
                key_version,
                key_id,
            });
        }
        self.remember_decrypt_key(sender_id, key_version, key_id, key, now_ms)
    }

    /// Verify a peer was not revoked while decrypt ran with a cached key.
    pub fn verify_peer_not_revoked(
        &self,
        sender_id: &[u8],
        key_version: u32,
        key_id: u16,
        expected_revocation_gen: u64,
    ) -> Result<(), MediaError> {
        self.assert_active()?;
        if self.peer_revocation_gen(sender_id) != expected_revocation_gen {
            return Err(MediaError::KeyMiss {
                key_version,
                key_id,
            });
        }
        Ok(())
    }

    /// Encrypt a frame for `scheme` using this session's current encrypt key.
    pub fn encrypt_frame(
        &self,
        scheme_byte: u8,
        plaintext: &[u8],
        nonce_source: &mut impl NonceSource,
    ) -> Result<Vec<u8>, MediaError> {
        let scheme = Scheme::require_supported(scheme_byte)?;
        let snap = self.snapshot_encrypt()?;
        encrypt_with_snapshot(&snap, scheme, plaintext, nonce_source)
    }

    /// Decrypt a frame for `scheme` from `sender_id` at monotonic time `now_ms`.
    pub fn decrypt_frame(
        &mut self,
        scheme_byte: u8,
        sender_id: &[u8],
        wire: &[u8],
        now_ms: u64,
    ) -> Result<Vec<u8>, MediaError> {
        self.assert_active()?;
        let scheme = Scheme::require_supported(scheme_byte)?;

        if matches!(scheme, Scheme::Opus | Scheme::Vp8 | Scheme::Vp9) && wire.is_empty() {
            return Ok(Vec::new());
        }

        match scheme {
            Scheme::Opus | Scheme::Vp8 | Scheme::Vp9 => {
                let parsed = parse_whole_frame(wire, scheme)?;
                let lookup = self.prepare_decrypt_or_ratchet(
                    sender_id,
                    parsed.key_version,
                    parsed.key_id,
                    now_ms,
                )?;
                let (key, derived, rev_gen) = resolve_lookup(lookup)?;
                let pt = decrypt_whole_frame_with_key(&key, wire, &parsed)?;
                self.finalize_decrypt(
                    sender_id,
                    parsed.key_version,
                    parsed.key_id,
                    key,
                    derived,
                    rev_gen,
                    now_ms,
                )?;
                Ok(pt)
            }
            Scheme::Av1 => {
                let mut entries = av1_entries(wire)?;
                let header = prepare_av1_decrypt(&mut entries)?;
                let lookup = self.prepare_decrypt_or_ratchet(
                    sender_id,
                    header.key_version,
                    header.key_id,
                    now_ms,
                )?;
                let (key, derived, rev_gen) = resolve_lookup(lookup)?;
                let pt = decrypt_av1_entries_with_key(&key, &entries)?;
                self.finalize_decrypt(
                    sender_id,
                    header.key_version,
                    header.key_id,
                    key,
                    derived,
                    rev_gen,
                    now_ms,
                )?;
                Ok(pt)
            }
            Scheme::H264 => {
                let parsed = parse_h264_decrypt(wire)?;
                let lookup = self.prepare_decrypt_or_ratchet(
                    sender_id,
                    parsed.mini.key_version,
                    parsed.mini.key_id,
                    now_ms,
                )?;
                let (key, derived, rev_gen) = resolve_lookup(lookup)?;
                let pt = decrypt_h264_with_key(&key, wire, &parsed)?;
                self.finalize_decrypt(
                    sender_id,
                    parsed.mini.key_version,
                    parsed.mini.key_id,
                    key,
                    derived,
                    rev_gen,
                    now_ms,
                )?;
                Ok(pt)
            }
            Scheme::Hevc => Err(MediaError::Unsupported),
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn finalize_decrypt(
        &mut self,
        sender_id: &[u8],
        key_version: u32,
        key_id: u16,
        key: Arc<FrameKey>,
        derived: bool,
        rev_gen: u64,
        now_ms: u64,
    ) -> Result<(), MediaError> {
        if derived {
            self.commit_derived_decrypt_key(sender_id, key_version, key_id, key, rev_gen, now_ms)
        } else {
            self.verify_peer_not_revoked(sender_id, key_version, key_id, rev_gen)
        }
    }
}

/// Lock-free encryption helper operating on an [`EncryptSnapshot`].
pub fn encrypt_with_snapshot(
    snap: &EncryptSnapshot,
    scheme: Scheme,
    plaintext: &[u8],
    nonce_source: &mut impl NonceSource,
) -> Result<Vec<u8>, MediaError> {
    match scheme {
        Scheme::Opus | Scheme::Vp8 | Scheme::Vp9 => encrypt_whole_frame(
            &snap.key,
            snap.key_version,
            snap.key_id,
            scheme,
            plaintext,
            nonce_source,
        ),
        Scheme::Av1 => encrypt_av1_frame(
            &snap.key,
            snap.key_version,
            snap.key_id,
            plaintext,
            nonce_source,
        ),
        Scheme::H264 => encrypt_h264_frame(
            &snap.key,
            snap.key_version,
            snap.key_id,
            plaintext,
            nonce_source,
        ),
        Scheme::Hevc => Err(MediaError::Unsupported),
    }
}

/// Lock-free helper to derive a ratcheted candidate key from a [`DecryptLookup`].
pub fn resolve_lookup(lookup: DecryptLookup) -> Result<(Arc<FrameKey>, bool, u64), MediaError> {
    match lookup {
        DecryptLookup::Hit {
            key,
            revocation_gen,
        } => Ok((key, false, revocation_gen)),
        DecryptLookup::Ratchet {
            base_key,
            steps,
            revocation_gen,
        } => {
            let mut key = ratchet_key(&base_key)?;
            for _ in 1..steps {
                key = ratchet_key(&key)?;
            }
            Ok((Arc::new(key), true, revocation_gen))
        }
    }
}
