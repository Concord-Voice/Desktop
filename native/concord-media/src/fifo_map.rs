//! Zero-dependency insertion-ordered bounded map matching JS `Map` FIFO eviction.

use std::collections::{HashMap, VecDeque};
use std::hash::Hash;

/// Insertion-ordered bounded map.
///
/// Mirrors JavaScript `Map` insertion order: inserting an existing key moves
/// it to the back (most-recently-inserted), and evicting removes the front
/// (oldest-inserted) entry.
#[derive(Debug, Clone)]
pub struct FifoMap<K, V> {
    entries: HashMap<K, (u64, V)>,
    order: VecDeque<(K, u64)>,
    next_seq: u64,
}

impl<K, V> Default for FifoMap<K, V> {
    fn default() -> Self {
        Self::new()
    }
}

impl<K, V> FifoMap<K, V> {
    #[must_use]
    pub fn new() -> Self {
        Self {
            entries: HashMap::new(),
            order: VecDeque::new(),
            next_seq: 0,
        }
    }

    #[inline]
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn clear(&mut self) {
        self.entries.clear();
        self.order.clear();
        self.next_seq = 0;
    }
}

impl<K: Eq + Hash + Clone, V> FifoMap<K, V> {
    #[inline]
    pub fn get(&self, key: &K) -> Option<&V> {
        self.entries.get(key).map(|(_, v)| v)
    }

    #[inline]
    pub fn get_mut(&mut self, key: &K) -> Option<&mut V> {
        self.entries.get_mut(key).map(|(_, v)| v)
    }

    /// Insert `key`/`value` at the back (refreshing insertion order if present).
    pub fn insert(&mut self, key: K, value: V) -> Option<V> {
        let seq = self.next_seq;
        self.next_seq = self.next_seq.wrapping_add(1);
        self.order.push_back((key.clone(), seq));
        let prev = self.entries.insert(key, (seq, value)).map(|(_, v)| v);
        // Periodically compact stale sequence tombstones to bound VecDeque memory.
        if self.order.len() > self.entries.len().saturating_mul(2).saturating_add(64) {
            self.compact();
        }
        prev
    }

    /// Remove `key` if present.
    pub fn remove(&mut self, key: &K) -> Option<V> {
        self.entries.remove(key).map(|(_, v)| v)
    }

    /// Evict the oldest-inserted entry if present.
    pub fn pop_oldest(&mut self) -> Option<(K, V)> {
        while let Some((key, seq)) = self.order.pop_front() {
            let matches = self.entries.get(&key).is_some_and(|(cur, _)| *cur == seq);
            if matches {
                return self.entries.remove(&key).map(|(_, v)| (key, v));
            }
        }
        None
    }

    /// Enforce maximum entry count by evicting oldest-inserted entries.
    pub fn evict_to(&mut self, max_len: usize) {
        while self.entries.len() > max_len {
            if self.pop_oldest().is_none() {
                break;
            }
        }
    }

    /// Retain only entries matching `pred`.
    pub fn retain<F>(&mut self, mut pred: F)
    where
        F: FnMut(&K, &mut V) -> bool,
    {
        self.entries.retain(|k, (_, v)| pred(k, v));
        if self.order.len() > self.entries.len().saturating_mul(2).saturating_add(64) {
            self.compact();
        }
    }

    /// Iterate over all live `(key, value)` pairs (unordered).
    pub fn iter(&self) -> impl Iterator<Item = (&K, &V)> {
        self.entries.iter().map(|(k, (_, v))| (k, v))
    }

    fn compact(&mut self) {
        self.order
            .retain(|(k, seq)| self.entries.get(k).is_some_and(|(cur, _)| cur == seq));
    }
}
