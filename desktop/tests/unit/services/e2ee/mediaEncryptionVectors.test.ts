// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  FrameKeyMissError,
  MEDIA_E2EE_FRAME_CRYPTO_VERSION,
  MediaEncryption,
  deriveFrameKey,
  ratchetKey,
  type CodecFamily,
} from '@/renderer/services/e2ee/mediaEncryption';

interface KdfVector {
  name: string;
  csk_hex: string;
  sender_uuid: string;
  sender_uuid16_hex: string;
  epoch: number;
  expected_key_hex: string;
}

interface PositiveVector {
  name: string;
  scheme: number;
  codec: CodecFamily;
  csk_hex: string;
  sender_uuid: string;
  sender_uuid16_hex: string;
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
  sender_uuid16_hex: string;
  key_version: number;
  key_id: number;
  install_key: boolean;
  wire_hex: string;
  expected_rust_status: string;
  expected_ts_error_regex: string;
}

interface VectorFixture {
  schema_version: number;
  frame_crypto_version: number;
  kdf_vectors: KdfVector[];
  positive_vectors: PositiveVector[];
  negative_vectors: NegativeVector[];
}

const here = path.dirname(fileURLToPath(import.meta.url));
const fixturePath = path.resolve(here, '../../../fixtures/concord-media-v6-vectors.json');
const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as VectorFixture;

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  if (hex.length % 2 !== 0) {
    throw new Error(`Invalid hex length: ${hex.length}`);
  }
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

function makeFrame(bytes: Uint8Array<ArrayBuffer>): RTCEncodedVideoFrame {
  return { data: bytes.buffer, type: 'key' } as unknown as RTCEncodedVideoFrame;
}

function stubDeterministicIvs(ivsHex: string[]): Uint8Array[] {
  const queue = ivsHex.map((hex) => hexToBytes(hex));
  vi.spyOn(crypto, 'getRandomValues').mockImplementation(((array: ArrayBufferView) => {
    if (!(array instanceof Uint8Array)) {
      throw new TypeError('expected Uint8Array for deterministic IV');
    }
    const nextIv = queue.shift();
    if (!nextIv || nextIv.length !== array.length) {
      throw new Error(
        `unexpected getRandomValues call (expected ${nextIv?.length ?? 0}, got ${array.length})`
      );
    }
    array.set(nextIv);
    return array;
  }) as typeof crypto.getRandomValues);
  return queue;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('concord-media-v6 shared golden vectors', () => {
  it('matches schema and frame crypto version metadata', () => {
    expect(fixture.schema_version).toBe(1);
    expect(fixture.frame_crypto_version).toBe(MEDIA_E2EE_FRAME_CRYPTO_VERSION);
    expect(fixture.kdf_vectors.length).toBeGreaterThanOrEqual(3);
    expect(fixture.positive_vectors.length).toBeGreaterThanOrEqual(18);
    expect(fixture.negative_vectors.length).toBeGreaterThanOrEqual(30);
  });

  describe('KDF vectors', () => {
    it.each(fixture.kdf_vectors)(
      '$name (epoch $epoch)',
      async ({ csk_hex, sender_uuid, epoch, expected_key_hex }) => {
        const csk = await importCsk(csk_hex);
        let key = await deriveFrameKey(csk, sender_uuid);
        for (let i = 0; i < epoch; i++) {
          key = await ratchetKey(key);
        }
        const raw = new Uint8Array(await crypto.subtle.exportKey('raw', key));
        expect(bytesToHex(raw)).toBe(expected_key_hex);
      }
    );
  });

  describe('positive encrypt & decrypt vectors', () => {
    it.each(fixture.positive_vectors)('$name ($codec)', async (vec) => {
      const csk = await importCsk(vec.csk_hex);

      // Sender encrypts with deterministic IVs matching ivs_hex
      const sender = new MediaEncryption();
      sender.setKeyVersion(vec.key_version);
      await sender.init(csk, vec.sender_uuid);
      if (vec.key_id > 0) {
        await sender.catchUpToEpoch(vec.key_id);
      }

      const remainingIvs = stubDeterministicIvs(vec.ivs_hex);
      const encryptFrameObj = makeFrame(hexToBytes(vec.plaintext_hex));
      await sender.encryptFrame(encryptFrameObj, vec.codec);
      expect(remainingIvs).toHaveLength(0);
      expect(bytesToHex(new Uint8Array(encryptFrameObj.data))).toBe(vec.expected_wire_hex);

      // Receiver decrypts the canonical wire vector
      const receiver = new MediaEncryption();
      receiver.setKeyVersion(vec.key_version);
      await receiver.addDecryptKeyAtVersion(csk, vec.sender_uuid, vec.key_version, vec.key_id);

      const decryptFrameObj = makeFrame(hexToBytes(vec.expected_wire_hex));
      await receiver.decryptFrame(decryptFrameObj, vec.sender_uuid, vec.codec);
      expect(bytesToHex(new Uint8Array(decryptFrameObj.data))).toBe(vec.expected_decrypted_hex);

      sender.destroy();
      receiver.destroy();
    });
  });

  describe('negative fail-closed vectors', () => {
    it.each(fixture.negative_vectors)('$name -> $expected_rust_status', async (vec) => {
      const csk = await importCsk(vec.csk_hex);
      const receiver = new MediaEncryption();
      if (vec.install_key) {
        receiver.setKeyVersion(vec.key_version);
        await receiver.addDecryptKeyAtVersion(csk, vec.sender_uuid, vec.key_version, vec.key_id);
      }

      const frame = makeFrame(hexToBytes(vec.wire_hex));
      const codecArg: CodecFamily | undefined =
        vec.codec !== null
          ? vec.codec
          : vec.scheme === 6
            ? ('hevc' as unknown as CodecFamily)
            : undefined;

      let caught: unknown;
      try {
        await receiver.decryptFrame(frame, vec.sender_uuid, codecArg);
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeDefined();
      const errText =
        caught instanceof Error ? `${caught.name}: ${caught.message}` : String(caught);
      expect(errText).toMatch(new RegExp(vec.expected_ts_error_regex, 'i'));

      if (vec.expected_rust_status === 'CM_KEY_MISS') {
        expect(caught).toBeInstanceOf(FrameKeyMissError);
      }

      receiver.destroy();
    });
  });
});
