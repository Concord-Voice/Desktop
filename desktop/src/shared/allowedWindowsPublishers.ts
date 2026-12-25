// Single source of truth for the Windows Authenticode publisher allow-list.
//
// Two consumers, one value (#2020):
//  - Build time: scripts/generate-app-update.mts emits this as `publisherName`
//    in the packaged app-update.yml — the ONLY input electron-updater's
//    NsisUpdater.verifySignature reads. Without the key on disk the Windows
//    install-time gate short-circuits to pass and the #644 issuer-pin hook
//    never runs.
//  - Runtime: src/main/updater.ts passes it to setFeedURL (provider config)
//    and the #644 verifyUpdateCodeSignature hook receives it back as the
//    publisherNames argument, populated by electron-updater from the on-disk
//    value.
//
// Array syntax supports multiple allowed publishers (useful during
// cert-rotation transitions across LLC renames). See #404, #644, #2020.
export const ALLOWED_WINDOWS_PUBLISHERS: readonly string[] = Object.freeze(['Concord Voice LLC']);

/**
 * SHA-256 of the SubjectPublicKeyInfo (DER) for Microsoft Identity Verification
 * Root Certificate Authority 2020 (valid 2020-2045).
 *
 * Pinning the root SPKI rather than the leaf or root certificate thumbprint
 * survives both 72-hour Trusted Signing leaf rotation and root certificate
 * cross-signing/re-issuance of the same root keypair.
 */
export const ALLOWED_WINDOWS_ROOT_SPKI_SHA256: readonly string[] = Object.freeze([
  'dedb13bcde2375995a1c37bd68a7c4a82af5cbb9c4df821b62d5733009028f07',
]);

/** Full leaf Subject DN attributes pinned for Concord Voice Windows releases. */
export const ALLOWED_WINDOWS_LEAF_SUBJECT_RDNS: Readonly<Record<string, string>> = Object.freeze({
  C: 'US',
  ST: 'Virginia',
  L: 'Richmond',
  O: 'Concord Voice LLC',
  CN: 'Concord Voice LLC',
});

/** Standard X.509 Extended Key Usage OID for Code Signing. */
export const CODE_SIGNING_EKU_OID = '1.3.6.1.5.5.7.3.3';
