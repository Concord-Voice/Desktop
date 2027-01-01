/**
 * SPA manifest verification PUBLIC key (#1870; rotated in #2958).
 *
 * This is the public half of the RSA-4096 keypair whose private half signs the
 * SPA manifest in the deploy pipeline. It lives in Infisical at
 * `prod:/sync/production/SPA_MANIFEST_SIGNING_KEY_V2`. Public keys are safe to
 * commit and bake into the binary.
 *
 * The first key (V1) is retired: the deploy signs with V2 only, so a manifest
 * signed by V1 is refused. The names keep their V2 suffix, and V1 must not be
 * trusted again.
 *
 * ── NEXT ROTATION ──────────────────────────────────────────────────────────
 * A binary trusts the keys it was BUILT with, so an incoming key has to ship
 * and reach users BEFORE anything signs with it:
 *   1. Add the incoming key to `SPA_MANIFEST_PUBLIC_KEYS_PEM` and release.
 *   2. Point the deploy at it and confirm that a real deploy verifies.
 *   3. THEN delete the outgoing key here, and its private half.
 *
 * ── FAIL-CLOSED ────────────────────────────────────────────────────────────
 * With no non-blank key configured, `isSpaManifestKeyConfigured()` returns
 * false and the verifier refuses ALL manifests — the cache stays disabled and
 * the client falls back to remote->bundled exactly as before this feature
 * shipped. A placeholder key can NEVER falsely verify a manifest, and adding a
 * key to this list can only ever ADD an accepted signer, never bypass the
 * signature check itself.
 */

/** The current signer (#2958). */
export const SPA_MANIFEST_PUBLIC_KEY_V2_PEM = `
-----BEGIN PUBLIC KEY-----
MIICIjANBgkqhkiG9w0BAQEFAAOCAg8AMIICCgKCAgEAkTKfO0U9umDgpHV03nv3
EJfwuGo4wLdUKDfMFqa8ThkmaEGiTVA/FqOKQB+H2nqfDBn9xOAj6/U2JHX2AHk7
y2Li6NIqzoOo7a2paBOglfDUSaNLmSi1ejS/qxhd39ynsyVMK46HhxOW7yF5C8Pl
oBdPCZ16GTqj1AkVNurOia85LKVJqclwdqA88YNFzQnQx/UMyf6/I7Z3R4gQK9UD
Qo/5ECowifO2/aThqONIYlLiyh5unZSIwNvrL/wzgDRraX/Wn9KrLsYbs9ngvER0
rnTqsIEklVzmfBLvPj8iJNadPw8kf67lINlV3lINC0mdxHobdpPhHBcniAgt6LKg
PjvnCkZ/Qpz6u8fwx+P8iEe+RrkNV4bX9Q9rebhQdqbE/HozmhDWJtWfCbMHA3c6
mxJfc83yuv1YR06/Kfnvq3LsK5Eaa4DYuStW3YqaWpdVLiJF9GKS+Z7pltTvo1Uj
QOkCwWh9OP2uf0utZCrOjMhg0nDtGh513rWJOQkna1isiakN9w06L1IXx6Hbi7eS
MN1ZVJ65hYR5QHN1Yi9ptVF3+AY8nz63WSCWvYbD7NQWOp+814Ua7H0J+fLYeZzi
1TlOksZ4wEuGniyTbpDDfwAfOptRHv8uzbW+xAMmy0VYLdgi/WKdCZzakveqQQCa
0v/GlAfhkC//60LHTkHxYPUCAwEAAQ==
-----END PUBLIC KEY-----
`;

/**
 * Every public key the client accepts as a manifest signer, most-current first.
 * A manifest is trusted when its signature verifies under ANY entry.
 */
export const SPA_MANIFEST_PUBLIC_KEYS_PEM: readonly string[] = [SPA_MANIFEST_PUBLIC_KEY_V2_PEM];

/**
 * True only when at least one non-placeholder public key is configured.
 *
 * Filters blanks BEFORE testing emptiness: a list of only placeholders must
 * report "dormant", not "configured with a key that never verifies".
 */
export function isSpaManifestKeyConfigured(): boolean {
  return SPA_MANIFEST_PUBLIC_KEYS_PEM.some((pem) => pem.trim().length > 0);
}
