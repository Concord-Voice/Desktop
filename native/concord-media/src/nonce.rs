//! Nonce (96-bit GCM IV) source abstraction.

use crate::MediaError;

/// Trait supplying fresh 12-byte AES-256-GCM nonces.
pub trait NonceSource {
    /// Fill `out` with a fresh 96-bit nonce.
    fn fill_nonce(&mut self, out: &mut [u8; 12]) -> Result<(), MediaError>;
}

/// OS CSPRNG nonce source backed by `getrandom::fill`.
#[cfg(feature = "os-rng")]
#[derive(Debug, Default, Clone, Copy)]
pub struct OsNonceSource;

#[cfg(feature = "os-rng")]
impl NonceSource for OsNonceSource {
    fn fill_nonce(&mut self, out: &mut [u8; 12]) -> Result<(), MediaError> {
        getrandom::fill(out).map_err(|_| MediaError::Internal)
    }
}

/// Deterministic nonce sequence for golden-vector encryption tests ONLY.
///
/// Compiled strictly under `#[cfg(any(test, feature = "test-utils"))]`.
/// NEVER enabled in `concord-media-ffi` or production builds.
#[cfg(any(test, feature = "test-utils"))]
#[derive(Debug, Clone)]
pub struct FixedNonceSource {
    nonces: Vec<[u8; 12]>,
    index: usize,
}

#[cfg(any(test, feature = "test-utils"))]
impl FixedNonceSource {
    /// Create a fixed nonce source that yields `nonces` in order.
    pub fn new(nonces: Vec<[u8; 12]>) -> Self {
        Self { nonces, index: 0 }
    }
}

#[cfg(any(test, feature = "test-utils"))]
impl NonceSource for FixedNonceSource {
    fn fill_nonce(&mut self, out: &mut [u8; 12]) -> Result<(), MediaError> {
        let Some(nonce) = self.nonces.get(self.index) else {
            return Err(MediaError::Internal);
        };
        *out = *nonce;
        self.index += 1;
        Ok(())
    }
}
