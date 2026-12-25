import { describe, it, expect, vi, beforeAll } from 'vitest';
import { createHash, generateKeyPairSync, sign as cryptoSign, type KeyObject } from 'node:crypto';
import { writeFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LinuxArtifactExpectation } from '../../../src/main/verifyLinuxSignature';

const keyHolder = vi.hoisted(() => ({ publicKeyPem: '' }));

vi.mock('../../../src/main/linuxUpdatePublicKey', () => ({
  get LINUX_UPDATE_PUBLIC_KEY_PEM() {
    return keyHolder.publicKeyPem;
  },
}));

let privateKey: KeyObject;

beforeAll(() => {
  const kp = generateKeyPairSync('ed25519');
  privateKey = kp.privateKey;
  keyHolder.publicKeyPem = kp.publicKey.export({ type: 'spki', format: 'pem' }) as string;
});

async function writeArtifact(
  bytes: Buffer,
  filename = 'ConcordVoice-1.2.3-linux-x64.AppImage'
): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'linsig-'));
  const p = join(dir, filename);
  await writeFile(p, bytes);
  return p;
}

function sha512Base64(bytes: Buffer): string {
  return createHash('sha512').update(bytes).digest('base64');
}

function buildEnvelope(
  payloadObj: Record<string, unknown>,
  signingKey: KeyObject = privateKey,
  schemaVersion: unknown = 1
): Buffer {
  const payloadBytes = Buffer.from(JSON.stringify(payloadObj), 'utf-8');
  const sigBytes = cryptoSign(null, payloadBytes, signingKey);
  return Buffer.from(
    JSON.stringify({
      schemaVersion,
      payload: payloadBytes.toString('base64'),
      signature: sigBytes.toString('base64'),
    }),
    'utf-8'
  );
}

function bufFetch(body: Buffer, status = 200) {
  return vi.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    arrayBuffer: async () =>
      body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) as ArrayBuffer,
  }));
}

const DEFAULT_EXPECTED: LinuxArtifactExpectation = {
  expectedName: 'ConcordVoice-1.2.3-linux-x64.AppImage',
  expectedVersion: '1.2.3',
  expectedType: 'appimage',
  expectedArch: 'x64',
};

describe('verifyLinuxArtifact', () => {
  it('returns verified:true for a valid signed .sig.json envelope', async () => {
    const { verifyLinuxArtifact } = await import('../../../src/main/verifyLinuxSignature');
    const bytes = Buffer.from('the real artifact bytes');
    const file = await writeArtifact(bytes);
    const envelope = buildEnvelope({
      name: DEFAULT_EXPECTED.expectedName,
      version: DEFAULT_EXPECTED.expectedVersion,
      type: DEFAULT_EXPECTED.expectedType,
      arch: DEFAULT_EXPECTED.expectedArch,
      sha512: sha512Base64(bytes),
    });
    expect(
      await verifyLinuxArtifact(
        file,
        'https://api/x.sig.json',
        bufFetch(envelope),
        DEFAULT_EXPECTED
      )
    ).toEqual({ verified: true });
  });

  it('refuses a raw legacy 64-byte .sig file with no fallback', async () => {
    const { verifyLinuxArtifact } = await import('../../../src/main/verifyLinuxSignature');
    const bytes = Buffer.from('artifact bytes');
    const file = await writeArtifact(bytes);
    const rawSig = cryptoSign(null, bytes, privateKey);
    const r = await verifyLinuxArtifact(
      file,
      'https://api/x.sig.json',
      bufFetch(rawSig),
      DEFAULT_EXPECTED
    );
    expect(r).toMatchObject({ verified: false, kind: 'unavailable' });
  });

  it('rejects a validly signed envelope from an older version', async () => {
    const { verifyLinuxArtifact } = await import('../../../src/main/verifyLinuxSignature');
    const bytes = Buffer.from('older artifact bytes');
    const file = await writeArtifact(bytes);
    const envelope = buildEnvelope({
      name: 'ConcordVoice-1.2.3-linux-x64.AppImage',
      version: '1.2.2',
      type: 'appimage',
      arch: 'x64',
      sha512: sha512Base64(bytes),
    });
    const r = await verifyLinuxArtifact(
      file,
      'https://api/x.sig.json',
      bufFetch(envelope),
      DEFAULT_EXPECTED
    );
    expect(r).toMatchObject({
      verified: false,
      kind: 'tampered',
      reason: 'manifest version mismatch',
    });
  });

  it('rejects a validly signed envelope for a different package type', async () => {
    const { verifyLinuxArtifact } = await import('../../../src/main/verifyLinuxSignature');
    const bytes = Buffer.from('deb bytes');
    const file = await writeArtifact(bytes);
    const envelope = buildEnvelope({
      name: 'ConcordVoice-1.2.3-linux-x64.AppImage',
      version: '1.2.3',
      type: 'deb',
      arch: 'x64',
      sha512: sha512Base64(bytes),
    });
    const r = await verifyLinuxArtifact(
      file,
      'https://api/x.sig.json',
      bufFetch(envelope),
      DEFAULT_EXPECTED
    );
    expect(r).toMatchObject({
      verified: false,
      kind: 'tampered',
      reason: 'manifest package type mismatch',
    });
  });

  it('rejects a validly signed envelope for a different architecture or filename', async () => {
    const { verifyLinuxArtifact } = await import('../../../src/main/verifyLinuxSignature');
    const bytes = Buffer.from('artifact bytes');
    const file = await writeArtifact(bytes);
    const wrongArch = buildEnvelope({
      name: DEFAULT_EXPECTED.expectedName,
      version: '1.2.3',
      type: 'appimage',
      arch: 'arm64',
      sha512: sha512Base64(bytes),
    });
    expect(
      await verifyLinuxArtifact(
        file,
        'https://api/x.sig.json',
        bufFetch(wrongArch),
        DEFAULT_EXPECTED
      )
    ).toMatchObject({
      verified: false,
      kind: 'tampered',
      reason: 'manifest architecture mismatch',
    });

    const wrongName = buildEnvelope({
      name: 'ConcordVoice-1.2.3-linux-arm64.AppImage',
      version: '1.2.3',
      type: 'appimage',
      arch: 'x64',
      sha512: sha512Base64(bytes),
    });
    expect(
      await verifyLinuxArtifact(
        file,
        'https://api/x.sig.json',
        bufFetch(wrongName),
        DEFAULT_EXPECTED
      )
    ).toMatchObject({ verified: false, kind: 'tampered', reason: 'manifest filename mismatch' });
  });

  it('flags a tampered artifact digest or wrong signing key as kind:tampered', async () => {
    const { verifyLinuxArtifact } = await import('../../../src/main/verifyLinuxSignature');
    const file = await writeArtifact(Buffer.from('tampered bytes'));
    const envelope = buildEnvelope({
      name: DEFAULT_EXPECTED.expectedName,
      version: '1.2.3',
      type: 'appimage',
      arch: 'x64',
      sha512: sha512Base64(Buffer.from('original bytes')),
    });
    expect(
      await verifyLinuxArtifact(
        file,
        'https://api/x.sig.json',
        bufFetch(envelope),
        DEFAULT_EXPECTED
      )
    ).toMatchObject({ verified: false, kind: 'tampered', reason: 'artifact digest mismatch' });

    const otherKey = generateKeyPairSync('ed25519').privateKey;
    const wrongKeyEnv = buildEnvelope(
      {
        name: DEFAULT_EXPECTED.expectedName,
        version: '1.2.3',
        type: 'appimage',
        arch: 'x64',
        sha512: sha512Base64(Buffer.from('tampered bytes')),
      },
      otherKey
    );
    expect(
      await verifyLinuxArtifact(
        file,
        'https://api/x.sig.json',
        bufFetch(wrongKeyEnv),
        DEFAULT_EXPECTED
      )
    ).toMatchObject({
      verified: false,
      kind: 'tampered',
      reason: 'manifest signature does not verify',
    });
  });

  it('treats non-2xx, thrown fetch, oversized, bad schemaVersion, and non-canonical base64 as kind:unavailable', async () => {
    const { verifyLinuxArtifact } = await import('../../../src/main/verifyLinuxSignature');
    const bytes = Buffer.from('artifact bytes');
    const file = await writeArtifact(bytes);

    expect(
      await verifyLinuxArtifact(
        file,
        'https://api/x.sig.json',
        bufFetch(Buffer.from('{}'), 404),
        DEFAULT_EXPECTED
      )
    ).toMatchObject({ verified: false, kind: 'unavailable' });

    const throwingFetch = vi.fn(async () => {
      throw new Error('network down');
    });
    expect(
      await verifyLinuxArtifact(file, 'https://api/x.sig.json', throwingFetch, DEFAULT_EXPECTED)
    ).toMatchObject({ verified: false, kind: 'unavailable' });

    expect(
      await verifyLinuxArtifact(
        file,
        'https://api/x.sig.json',
        bufFetch(Buffer.alloc(20_000, 'a')),
        DEFAULT_EXPECTED
      )
    ).toMatchObject({ verified: false, kind: 'unavailable' });

    const badSchema = buildEnvelope(
      {
        name: DEFAULT_EXPECTED.expectedName,
        version: '1.2.3',
        type: 'appimage',
        arch: 'x64',
        sha512: sha512Base64(bytes),
      },
      privateKey,
      2
    );
    expect(
      await verifyLinuxArtifact(
        file,
        'https://api/x.sig.json',
        bufFetch(badSchema),
        DEFAULT_EXPECTED
      )
    ).toMatchObject({ verified: false, kind: 'unavailable' });

    const nonCanonical = Buffer.from(
      JSON.stringify({
        schemaVersion: 1,
        payload: `${Buffer.from('{}').toString('base64')}\n`,
        signature: Buffer.alloc(64).toString('base64'),
      }),
      'utf-8'
    );
    expect(
      await verifyLinuxArtifact(
        file,
        'https://api/x.sig.json',
        bufFetch(nonCanonical),
        DEFAULT_EXPECTED
      )
    ).toMatchObject({ verified: false, kind: 'unavailable' });

    const duplicateKey = Buffer.from(
      '{"schemaVersion":2,"schemaVersion":1,"payload":"e30=","signature":"' +
        Buffer.alloc(64).toString('base64') +
        '"}',
      'utf-8'
    );
    expect(
      await verifyLinuxArtifact(
        file,
        'https://api/x.sig.json',
        bufFetch(duplicateKey),
        DEFAULT_EXPECTED
      )
    ).toMatchObject({
      verified: false,
      kind: 'unavailable',
      reason: 'manifest envelope has duplicate JSON keys',
    });

    let cancelled = false;
    const oversizedStreamFetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      body: {
        getReader() {
          return {
            read: async () => ({ done: false, value: new Uint8Array(20_000) }),
            cancel: async () => {
              cancelled = true;
            },
            releaseLock: () => undefined,
          };
        },
      },
      arrayBuffer: async () => new ArrayBuffer(0),
    }));
    expect(
      await verifyLinuxArtifact(
        file,
        'https://api/x.sig.json',
        oversizedStreamFetch,
        DEFAULT_EXPECTED
      )
    ).toMatchObject({
      verified: false,
      kind: 'unavailable',
      reason: 'manifest envelope size out of bounds',
    });
    expect(cancelled).toBe(true);
  });
});
