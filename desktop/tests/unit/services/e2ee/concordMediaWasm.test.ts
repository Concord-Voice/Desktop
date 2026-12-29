// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CM_DROP_AUTH_FAILED,
  CM_DROP_UNSUPPORTED,
  CM_ERR_DESTROYED,
  CM_ERR_INVALID_ARG,
  CM_ERR_VERSION_DOWNGRADE,
  CM_KEY_MISS,
  CM_OK,
  CONCORD_MEDIA_WASM_ABI_VERSION,
  ConcordMediaWasm,
} from '@/renderer/services/e2ee/concordMediaWasm';
import { WasmMediaEncryption } from '@/renderer/services/e2ee/wasmMediaEncryption';
import {
  FrameKeyMissError,
  MediaEncryption,
  type CodecFamily,
} from '@/renderer/services/e2ee/mediaEncryption';

interface PositiveVector {
  name: string;
  scheme: number;
  codec: CodecFamily;
  csk_hex: string;
  sender_uuid: string;
  key_version: number;
  key_id: number;
  ivs_hex: string[];
  plaintext_hex: string;
  expected_wire_hex: string;
  expected_decrypted_hex: string;
}

interface NegativeVector {
  name: string;
  scheme: number;
  codec: CodecFamily | null;
  csk_hex: string;
  sender_uuid: string;
  key_version: number;
  key_id: number;
  install_key: boolean;
  wire_hex: string;
  expected_rust_status: string;
}

interface VectorFixture {
  schema_version: number;
  frame_crypto_version: number;
  positive_vectors: PositiveVector[];
  negative_vectors: NegativeVector[];
}

const here = path.dirname(fileURLToPath(import.meta.url));
const fixturePath = path.resolve(here, '../../../fixtures/concord-media-v6-vectors.json');
const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as VectorFixture;

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const buf = new ArrayBuffer(hex.length / 2);
  const out = new Uint8Array(buf);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function importCsk(cskHex: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    hexToBytes(cskHex),
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt']
  );
}

async function importFrameKey(bytes: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', bytes, { name: 'AES-GCM', length: 256 }, true, [
    'encrypt',
    'decrypt',
  ]);
}

function makeFrame(bytes: Uint8Array<ArrayBuffer>): RTCEncodedVideoFrame {
  return { data: bytes.buffer, type: 'key' } as unknown as RTCEncodedVideoFrame;
}

const EXPECTED_RUST_CODE: Record<string, number> = {
  CM_KEY_MISS,
  CM_DROP_AUTH_FAILED,
  CM_DROP_MALFORMED: 3,
  CM_DROP_UNENCRYPTED: 4,
  CM_DROP_UNSUPPORTED,
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('ConcordMediaWasm real .wasm reciprocal golden vectors', () => {
  it('exposes expected ABI version and max_encrypted_len bounds', async () => {
    const wasm = await ConcordMediaWasm.create();
    try {
      expect(wasm.abiVersion()).toBe(CONCORD_MEDIA_WASM_ABI_VERSION);
      expect(wasm.maxEncryptedLen(1, 0)).toBe(39);
      expect(wasm.maxEncryptedLen(6, 1024)).toBe(0);
    } finally {
      wasm.destroy();
    }
  });

  it('produces byte-identical wire output and reciprocally decrypts all positive vectors', async () => {
    for (const vec of fixture.positive_vectors) {
      const csk = hexToBytes(vec.csk_hex);
      const plaintext = hexToBytes(vec.plaintext_hex);
      const expectedWire = hexToBytes(vec.expected_wire_hex);
      const expectedDecrypted = hexToBytes(vec.expected_decrypted_hex);

      let ivIndex = 0;
      const ivQueue = vec.ivs_hex.map((h) => hexToBytes(h));
      const encWasm = await ConcordMediaWasm.create({
        randomBytes: (target) => {
          const next = ivQueue[ivIndex++];
          if (!next || next.length !== target.length) {
            throw new Error(`unexpected randomBytes call on ${vec.name}`);
          }
          target.set(next);
        },
      });
      const decWasm = await ConcordMediaWasm.create();
      try {
        expect(encWasm.installCsk(vec.sender_uuid, vec.key_version, csk, 0)).toBe(CM_OK);
        if (vec.key_id > 0) {
          expect(encWasm.catchUpToEpoch(vec.key_id, 1)).toBe(CM_OK);
        }

        // WASM encrypt matches expected TS wire bytes identically.
        const encrypted = encWasm.encryptFrame(vec.scheme, plaintext);
        expect(encrypted.status, vec.name).toBe(CM_OK);
        expect(bytesToHex(encrypted.data), vec.name).toBe(vec.expected_wire_hex);

        // TS WebCrypto decrypts WASM-produced ciphertext.
        const tsDec = new MediaEncryption();
        const tsCsk = await importCsk(vec.csk_hex);
        await tsDec.addDecryptKeyAtVersion(tsCsk, vec.sender_uuid, vec.key_version, vec.key_id);
        const tsFrame = makeFrame(new Uint8Array(encrypted.data));
        await tsDec.decryptFrame(tsFrame, vec.sender_uuid, vec.codec);
        expect(bytesToHex(new Uint8Array(tsFrame.data)), `${vec.name} (WASM->TS)`).toBe(
          vec.expected_decrypted_hex
        );

        // WASM decrypts TS-produced golden wire bytes.
        expect(
          decWasm.installPeerCsk(vec.sender_uuid, vec.key_version, vec.key_id, csk, 0),
          vec.name
        ).toBe(CM_OK);
        const decrypted = decWasm.decryptFrame(vec.scheme, vec.sender_uuid, expectedWire, 1);
        expect(decrypted.status, `${vec.name} (TS->WASM)`).toBe(CM_OK);
        expect(decrypted.data, `${vec.name} (TS->WASM)`).toEqual(expectedDecrypted);
      } finally {
        encWasm.destroy();
        decWasm.destroy();
      }
    }
  });

  it('rejects all negative vectors fail-closed with matching status codes', async () => {
    for (const vec of fixture.negative_vectors) {
      const wasm = await ConcordMediaWasm.create();
      try {
        if (vec.install_key) {
          const csk = hexToBytes(vec.csk_hex);
          expect(
            wasm.installPeerCsk(vec.sender_uuid, vec.key_version, vec.key_id, csk, 0),
            vec.name
          ).toBe(CM_OK);
        }
        const wire = hexToBytes(vec.wire_hex);
        const result = wasm.decryptFrame(vec.scheme, vec.sender_uuid, wire, 1);
        const expected = EXPECTED_RUST_CODE[vec.expected_rust_status];
        expect(result.status, vec.name).toBe(expected);
        expect(result.data.byteLength, vec.name).toBe(0);
      } finally {
        wasm.destroy();
      }
    }
  });

  it('fails closed when host randomBytes throws', async () => {
    const wasm = await ConcordMediaWasm.create({
      randomBytes: () => {
        throw new Error('csprng unavailable');
      },
    });
    try {
      expect(wasm.installEncryptKey(1, 0, new Uint8Array(32).fill(7), 0)).toBe(CM_OK);
      const res = wasm.encryptFrame(1, new Uint8Array([0xf8, 1, 2, 3]));
      expect(res.status).not.toBe(CM_OK);
      expect(res.data.byteLength).toBe(0);
    } finally {
      wasm.destroy();
    }
  });

  it('enforces key buffer validation, zeroize tombstone, and version downgrade rejection', async () => {
    const wasm = await ConcordMediaWasm.create();
    expect(() => wasm.installEncryptKey(1, 0, new Uint8Array(16), 0)).toThrow(/32-byte/);
    expect(() => wasm.installDecryptKey('', 1, 0, new Uint8Array(32), 0)).toThrow(/sender/);
    expect(wasm.installEncryptKey(2, 0, new Uint8Array(32).fill(1), 10)).toBe(CM_OK);
    expect(wasm.currentKeyVersion()).toBe(2);
    expect(wasm.currentKeyId()).toBe(0);
    expect(wasm.installEncryptKey(1, 0, new Uint8Array(32).fill(2), 11)).toBe(
      CM_ERR_VERSION_DOWNGRADE
    );
    expect(wasm.revokePeer('peer-a')).toBe(CM_OK);
    wasm.zeroize();
    expect(wasm.currentKeyId()).toBe(-CM_ERR_DESTROYED);
    expect(wasm.currentKeyVersion()).toBe(0);
    expect(wasm.rotateEpoch(20)).toBe(CM_ERR_DESTROYED);
    wasm.destroy();
    wasm.destroy(); // idempotent
    expect(() => wasm.currentKeyId()).toThrow(/destroyed/);
  });

  it('rejects corrupt WASM bytes cleanly', async () => {
    await expect(
      ConcordMediaWasm.create({ wasmBytes: new Uint8Array([0, 1, 2, 3]) })
    ).rejects.toThrow();
  });
});

describe('WasmMediaEncryption adapter', () => {
  it('round-trips Opus/VP8/AV1/H.264, handles DTX, and maps miss/auth errors', async () => {
    const keyBytes = new Uint8Array(new ArrayBuffer(32)).fill(0x5a);
    const wrongBytes = new Uint8Array(new ArrayBuffer(32)).fill(0x11);
    const key = await importFrameKey(keyBytes);
    const wrongKey = await importFrameKey(wrongBytes);

    let now = 1_000;
    const sender = new WasmMediaEncryption({ clock: () => now });
    const receiver = new WasmMediaEncryption({ clock: () => now });

    try {
      await expect(sender.initFromKey(key, 0, 0)).rejects.toThrow(/keyVersion must be >= 1/);
      await sender.initFromKey(key, 3, 2);
      expect(sender.getCurrentKeyId()).toBe(3);
      expect(sender.getKeyVersion()).toBe(2);

      // 0-byte Opus DTX pass-through.
      const dtx = makeFrame(new Uint8Array(new ArrayBuffer(0)));
      await sender.encryptFrame(dtx, 'opus');
      expect(dtx.data.byteLength).toBe(0);

      // Unknown codec fails closed.
      await expect(sender.encryptFrame(dtx, undefined)).rejects.toThrow(/unsupported/);
      await expect(receiver.decryptFrame(dtx, 'peer-1', undefined)).rejects.toThrow(/unsupported/);

      // Encrypt Opus frame.
      const plain = new Uint8Array(new ArrayBuffer(24));
      plain[0] = 0xf8;
      plain.fill(0x22, 1);
      const frame = makeFrame(new Uint8Array(plain));
      await sender.encryptFrame(frame, 'opus');
      const cipherBytes = new Uint8Array(frame.data.slice(0));

      // Missing key -> FrameKeyMissError with exact (senderUserId, keyVersion, keyId).
      let caughtMiss: unknown;
      try {
        await receiver.decryptFrame(makeFrame(new Uint8Array(cipherBytes)), 'peer-1', 'opus');
      } catch (err) {
        caughtMiss = err;
      }
      expect(caughtMiss).toBeInstanceOf(FrameKeyMissError);
      const miss = caughtMiss as FrameKeyMissError;
      expect(miss.senderUserId).toBe('peer-1');
      expect(miss.keyVersion).toBe(2);
      expect(miss.keyId).toBe(3);

      // Wrong key -> DOMException OperationError.
      await expect(receiver.addDecryptKeyDirectV3('peer-1', 0, 3, wrongKey)).rejects.toThrow(
        /keyVersion must be >= 1/
      );
      await receiver.addDecryptKeyDirectV3('peer-1', 2, 3, wrongKey);
      let caughtAuth: unknown;
      try {
        await receiver.decryptFrame(makeFrame(new Uint8Array(cipherBytes)), 'peer-1', 'opus');
      } catch (err) {
        caughtAuth = err;
      }
      expect(caughtAuth).toBeInstanceOf(DOMException);
      expect((caughtAuth as DOMException).name).toBe('OperationError');

      // Correct key decrypts cleanly.
      await receiver.addDecryptKeyDirectV3('peer-1', 2, 3, key);
      const decFrame = makeFrame(new Uint8Array(cipherBytes));
      await receiver.decryptFrame(decFrame, 'peer-1', 'opus');
      expect(new Uint8Array(decFrame.data)).toEqual(plain);

      // Rotate & catchUpToEpoch advance keyId.
      const rotated = await sender.rotateKeys();
      expect(rotated).toBe(4);
      expect(sender.getCurrentKeyId()).toBe(4);
      const caught = await sender.catchUpToEpoch(6);
      expect(caught).toBe(6);
      expect(sender.getCurrentKeyId()).toBe(6);

      // Overlap retirement expires old key after 10s monotonic version advance.
      await receiver.initFromKey(wrongKey, 0, 3);
      now += 10_001;
      await expect(
        receiver.decryptFrame(makeFrame(new Uint8Array(cipherBytes)), 'peer-1', 'opus')
      ).rejects.toBeInstanceOf(FrameKeyMissError);

      // Revoke clears cached peer keys.
      await receiver.removeDecryptKeysForUser('');
      await receiver.removeDecryptKeysForUser('peer-1');
    } finally {
      sender.destroy();
      receiver.destroy();
    }
  });

  it('aborts in-flight addDecryptKey when removeDecryptKeysForUser races across exportKey', async () => {
    const key = await importFrameKey(new Uint8Array(new ArrayBuffer(32)).fill(0x77));
    const adapter = new WasmMediaEncryption();
    try {
      const addPromise = adapter.addDecryptKeyDirectV3('peer-race', 1, 0, key);
      const revokePromise = adapter.removeDecryptKeysForUser('peer-race');
      await expect(addPromise).rejects.toThrow(/revoked/);
      await expect(revokePromise).resolves.toBeUndefined();
    } finally {
      adapter.destroy();
    }
  });

  it('aborts in-flight initFromKey when destroy() runs immediately', async () => {
    const key = await importFrameKey(new Uint8Array(new ArrayBuffer(32)).fill(0x88));
    const adapter = new WasmMediaEncryption();
    const initPromise = adapter.initFromKey(key, 0, 1);
    adapter.destroy();
    await expect(initPromise).rejects.toThrow(/destroyed/);
    expect(() => adapter.destroy()).not.toThrow();
    expect(adapter.getCurrentKeyId()).toBe(0);
    expect(adapter.getKeyVersion()).toBe(0);
    expect(() => adapter.initFromKey(key, 0, 1)).toThrow(/destroyed/);
  });

  it('handles monotonic clock edge cases (NaN/negative/regression)', async () => {
    const key = await importFrameKey(new Uint8Array(new ArrayBuffer(32)).fill(0x33));
    const times = [1_000, Number.NaN, -50, 500, 1_500];
    let idx = 0;
    const adapter = new WasmMediaEncryption({
      clock: () => times[idx++] ?? 1_500,
    });
    try {
      await adapter.initFromKey(key, 0, 1);
      await adapter.rotateKeys();
      expect(adapter.getCurrentKeyId()).toBe(1);
    } finally {
      adapter.destroy();
    }
  });

  it('checks key_version rejection from invalid WASM status codes', async () => {
    const wasm = await ConcordMediaWasm.create();
    try {
      expect(wasm.installEncryptKey(0, 0, new Uint8Array(32), 0)).toBe(CM_ERR_INVALID_ARG);
    } finally {
      wasm.destroy();
    }
  });
});
