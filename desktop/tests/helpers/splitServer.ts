import { createHash, publicEncrypt, constants, randomBytes } from 'node:crypto';
import { vi } from 'vitest';
import {
  arrayBufferToBase64,
  deriveKeyArgon2idExportable,
  derivePreferencesKeyArgon2id,
  encryptBlob,
  exportPublicKey,
  generateKeyPair,
  wrapPrivateKey,
} from '@/renderer/utils/crypto/crypto';
import {
  formatDescriptor,
  newDescriptor,
  upgradeProof,
  type AuthText,
} from '@/renderer/utils/crypto/splitCredential';

export const REALM = '11111111-1111-4111-8111-111111111111';
export const PASSWORD = 'Correct-Horse-1'; // pragma: allowlist secret
export const USER_ID = 'user-1';
export const DOCUMENTS = [
  'preferences',
  'saved_gifs',
  'friend_organization',
  'link_preview_policy',
  'presence_overrides',
] as const;

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
export const json = (body: unknown, status = 200) => Response.json(body, { status });
const fresh = (size: number) => new Uint8Array(randomBytes(size));

export interface LegacyAccount {
  readonly salt: Uint8Array;
  readonly publicKey: string;
  readonly wrapped: string;
  readonly wrap: CryptoKey;
  readonly prefs: CryptoKey;
}

/** A legacy account as an older app made it, with real keys. */
export async function legacyAccount(): Promise<LegacyAccount> {
  const salt = fresh(16);
  const wrap = await deriveKeyArgon2idExportable(PASSWORD, salt);
  const { privateKey, publicKey } = await generateKeyPair();
  return {
    salt,
    wrap,
    prefs: await derivePreferencesKeyArgon2id(PASSWORD, salt),
    publicKey: await exportPublicKey(publicKey),
    wrapped: arrayBufferToBase64(await wrapPrivateKey(privateKey, wrap)),
  };
}

/** The server's half of the sign-in and upgrade contract (docs/api/openapi.yaml, Self-Hosted). */
export function splitServer(account: LegacyAccount) {
  const ticket = fresh(32);
  const secret = fresh(32);
  const state = {
    legacySalt: fresh(16),
    descriptor: formatDescriptor(newDescriptor(REALM, 1)),
    /** Overrides for the next answers. */
    settings: {} as Record<string, unknown>,
    offer: {} as Record<string, unknown>,
    upgradeAnswers: [] as (() => Response | Promise<Response>)[],
    requests: [] as { path: string; body: string }[],
    documents: Object.fromEntries(
      DOCUMENTS.map((name) => [name, { version: '0', encrypted_data: '' }])
    ) as Record<(typeof DOCUMENTS)[number], { version: string; encrypted_data: string }>,
  };

  const settings = () =>
    json({
      credential_descriptor: state.descriptor,
      legacy_salt: b64(state.legacySalt),
      legacy_kdf: { alg: 'argon2id', memory_kib: 65536, iterations: 3, parallelism: 4 },
      nonce: b64(fresh(32)),
      ...state.settings,
    });

  const offer = () => {
    const challenge = publicEncrypt(
      {
        key: Buffer.from(account.publicKey, 'base64'),
        format: 'der',
        type: 'spki',
        padding: constants.RSA_PKCS1_OAEP_PADDING,
        oaepHash: 'sha256',
      },
      Buffer.concat([
        Buffer.from('concord-upgrade-challenge-v1\0'),
        createHash('sha256').update(ticket).digest(),
        secret,
      ])
    );
    return {
      credential_upgrade: {
        ticket: b64(ticket),
        challenge: b64(challenge),
        account_id: USER_ID,
        public_key: account.publicKey,
        wrapped_private_key: account.wrapped,
        key_derivation_salt: b64(account.salt),
        key_derivation_alg: 'argon2id',
        credential_realm: REALM,
        next_generation: 1,
        ...state.documents,
        ...state.offer,
      },
    };
  };

  /** Accepts a submission only with the right proof over exactly what it carries. */
  const upgrade = async (body: string): Promise<Response> => {
    const sent = JSON.parse(body);
    const proof = await upgradeProof(new Uint8Array(secret), new Uint8Array(ticket), {
      accountId: sent.account_id,
      descriptor: sent.credential_descriptor,
      auth: sent.auth as AuthText,
      wrappedPrivateKey: sent.wrapped_private_key,
      blobs: DOCUMENTS.map((name) => ({
        version: Number(sent[name].expected_version),
        data: sent[name].encrypted_data,
      })) as never,
    });
    if (sent.upgrade_proof !== proof) return json({ error: 'refused' }, 401);
    state.descriptor = sent.credential_descriptor;
    return json({ status: 'completed' });
  };

  const fetchMock = vi.fn(async (url: string, init?: RequestInit): Promise<Response> => {
    const { pathname } = new URL(url);
    const body = String(init?.body);
    state.requests.push({ path: pathname, body });
    if (pathname === '/api/v1/auth/credential-settings') return settings();
    if (pathname === '/api/v1/auth/credential-upgrade') {
      const scripted = state.upgradeAnswers.shift();
      return scripted ? scripted() : upgrade(body);
    }
    throw new Error(`unexpected request to ${pathname}`);
  });

  return {
    state,
    offer,
    fetch: fetchMock,
    sent: (path: string) => state.requests.filter((r) => r.path === path).map((r) => r.body),
    store: async (name: (typeof DOCUMENTS)[number], value: unknown, version = '3') => {
      state.documents[name] = { version, encrypted_data: await encryptBlob(value, account.prefs) };
    },
  };
}

/** `electron.credential` with a memory that knows nothing. */
export const credentialBridge = () => ({
  claimRealm: vi.fn(async (): Promise<unknown> => ({ status: 'ok' })),
  recallAccount: vi.fn(async (): Promise<unknown> => ({
    status: 'ok',
    split: false,
    publicKeys: [],
    serverKeys: [],
  })),
  rememberAccount: vi.fn(async (): Promise<unknown> => ({ status: 'ok' })),
  confirmNewAccount: vi.fn(async (): Promise<boolean> => false),
  resetAccountMemory: vi.fn(async (): Promise<boolean> => true),
});
