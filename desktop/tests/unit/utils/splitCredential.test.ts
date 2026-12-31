// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CredentialError,
  PasswordEncodingError,
  decodeExact,
  decoyLegacyProof,
  deriveSplitCredential,
  formatDescriptor,
  legacyLoginProof,
  newDescriptor,
  openUpgradeChallenge,
  parseDescriptor,
  upgradeProof,
  type UpgradeSubmission,
} from '@/renderer/utils/crypto/splitCredential';

// nonmediaVectors.test.ts pins this file's bytes.
const { vectors } = JSON.parse(
  readFileSync(new URL('../../fixtures/nonmedia-e2ee-v1-vectors.json', import.meta.url), 'ascii')
) as {
  vectors: {
    name: string;
    operation: string;
    input: Record<string, never>;
    expect: { verdict: string; outputs?: Record<string, string> };
  }[];
};
// Forms that the typed interface cannot express, or that the caller's decoder refuses first.
const unrepresentable = new Set([
  'credential/derive/invalid-password-utf8',
  'credential/legacy-proof/invalid-password-utf8',
  'credential/legacy-proof/weak-parameters',
  'credential/legacy-proof/weak-iterations',
  'credential/legacy-proof/other-parallelism',
  'credential/upgrade-proof/missing-field',
  'credential/upgrade-proof/extra-field',
  'credential/upgrade-proof/leading-zero-version',
]);

const cases = (operation: string) =>
  vectors
    .filter((v) => v.name.startsWith(`credential/${operation}/`) && !unrepresentable.has(v.name))
    .map((v) => [v.name, v] as const);

const bytes = (b64: string) => new Uint8Array(Buffer.from(b64, 'base64'));
const text = (b64: string) => Buffer.from(b64, 'base64').toString();
const raw = async (key: CryptoKey) =>
  Buffer.from(await crypto.subtle.exportKey('raw', key)).toString('base64');
const realm = '11111111-1111-4111-8111-111111111111';

const run: Record<string, (i: Record<string, never>) => Promise<unknown>> = {
  descriptor: async (i) => {
    const d = parseDescriptor(text(i.descriptor_b64), i.authenticated_realm);
    expect(formatDescriptor(d)).toBe(text(i.descriptor_b64));
    return {
      realm: d.realm,
      subject_b64: Buffer.from(d.subject).toString('base64'),
      generation: d.generation,
      salt_b64: Buffer.from(d.salt).toString('base64'),
      m_kib: 65536,
      t: 3,
      p: 4,
    };
  },
  derive: async (i) => {
    const c = await deriveSplitCredential(text(i.password_utf8_b64), {
      realm: i.realm,
      subject: bytes(i.subject_b64),
      generation: i.generation,
      salt: bytes(i.salt_b64),
    });
    return { auth_b64: c.auth, wrap_b64: await raw(c.wrap), prefs_b64: await raw(c.prefs) };
  },
  'legacy-proof': async (i) => ({
    proof_b64: await legacyLoginProof(
      text(i.password_utf8_b64),
      bytes(i.legacy_salt_b64),
      {
        realm: i.realm,
        subject: bytes(i.subject_b64),
        generation: 1,
        salt: new Uint8Array(16),
      },
      text(i.email_utf8_b64),
      bytes(i.nonce_b64)
    ),
  }),
  'upgrade-challenge': async (i) => {
    const pair = await crypto.subtle.generateKey(
      {
        name: 'RSA-OAEP',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      false,
      ['encrypt', 'decrypt']
    );
    const sealed = await crypto.subtle.encrypt(
      { name: 'RSA-OAEP' },
      pair.publicKey,
      bytes(i.challenge_b64)
    );
    const secret = await openUpgradeChallenge(
      pair.privateKey,
      bytes(i.ticket_b64),
      new Uint8Array(sealed)
    );
    return { secret_b64: Buffer.from(secret).toString('base64') };
  },
  'upgrade-proof': async (i) => {
    const f = (i.submission_fields as string[]).map(text);
    const blobs = [4, 6, 8, 10, 12].map((n) => ({ version: Number(f[n]), data: f[n + 1] }));
    return {
      proof_b64: await upgradeProof(bytes(i.secret_b64), bytes(i.ticket_b64), {
        accountId: f[0],
        descriptor: f[1],
        auth: f[2],
        wrappedPrivateKey: f[3],
        blobs: blobs as unknown as UpgradeSubmission['blobs'],
      }),
    };
  },
};

describe('split credential against the shared vectors', () => {
  for (const operation of Object.keys(run)) {
    it.each(cases(operation))('%s', { timeout: 30_000 }, async (_, v) => {
      if (v.expect.verdict === 'accept') {
        expect(v.expect.outputs).toMatchObject((await run[operation](v.input)) as object);
      } else {
        await expect(run[operation](v.input)).rejects.toThrow(CredentialError);
      }
    });
  }

  it('refuses a password without a UTF-8 form', async () => {
    const d = newDescriptor(realm, 1);
    await expect(deriveSplitCredential('p\ud800', d)).rejects.toThrow(PasswordEncodingError);
    await expect(
      legacyLoginProof('\udc00p', new Uint8Array(16), d, 'a@b.invalid', new Uint8Array(32))
    ).rejects.toThrow(PasswordEncodingError);
  });
});

describe('split credential values', () => {
  it('makes a fresh canonical descriptor each time', () => {
    const [a, b] = [newDescriptor(realm, 2), newDescriptor(realm, 2)];
    expect(parseDescriptor(formatDescriptor(a), realm)).toEqual(a);
    expect(a.subject).not.toEqual(b.subject);
    expect(a.salt).not.toEqual(b.salt);
  });

  it.each([
    ['another realm form', 'not-a-realm', 1],
    ['generation zero', realm, 0],
    ['a generation past the bound', realm, 2 ** 53],
  ])('refuses %s', (_, r, generation) => {
    expect(() => newDescriptor(r, generation)).toThrow(CredentialError);
  });

  it.each(['{}', '[]', 'null', `["split-auth-wrap-v1"${' '.repeat(300)}]`])(
    'refuses the descriptor %s',
    (value) => {
      expect(() => parseDescriptor(value, realm)).toThrow(CredentialError);
    }
  );

  it('makes a decoy proof of the same shape', () => {
    expect(decodeExact(decoyLegacyProof(), 32)).toHaveLength(32);
    expect(decoyLegacyProof()).not.toBe(decoyLegacyProof());
  });

  it('refuses a challenge that the key does not open', async () => {
    const pair = await crypto.subtle.generateKey(
      {
        name: 'RSA-OAEP',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      false,
      ['encrypt', 'decrypt']
    );
    await expect(
      openUpgradeChallenge(pair.privateKey, new Uint8Array(32), new Uint8Array(256))
    ).rejects.toThrow(CredentialError);
  });
});
