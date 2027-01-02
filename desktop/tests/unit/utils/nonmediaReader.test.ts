// @vitest-environment node
import { readFileSync } from 'node:fs';
import { createHash, webcrypto } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  encodeNonmediaContext,
  parseNonmediaContext,
  type NonmediaContext,
} from '../../../src/renderer/utils/crypto/nonmediaContext';
import {
  channelKeyCapsuleLabel,
  openNonmediaTextEnvelope,
  sealNonmediaTextEnvelope,
  type NonmediaTextFormat,
} from '../../../src/renderer/utils/crypto/nonmediaEnvelope';

const corpusBytes = readFileSync(
  new URL('../../fixtures/nonmedia-e2ee-v1-vectors.json', import.meta.url)
);
const corpusPin =
  'fa59cd5708b3522e380f28b7e5de7ea980b0781b46e42ce89d13489b6b8edf76d0aa597e457432bf2cbf2a2158235ec7'; // pragma: allowlist secret

if (createHash('sha384').update(corpusBytes).digest('hex') !== corpusPin)
  throw new Error('ADR-0051 corpus SHA-384 mismatch before parse');

type Vector = {
  name: string;
  input: Record<string, string>;
  expect: { verdict: string; outputs?: Record<string, string> };
};

const vectors = (JSON.parse(corpusBytes.toString('utf8')) as { vectors: Vector[] }).vectors;
const vector = (name: string): Vector => {
  const item = vectors.find((entry) => entry.name === name);
  if (!item) throw new Error(`missing corpus vector: ${name}`);
  return item;
};
const base64 = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'base64'));
const base64Text = (text: string): string => Buffer.from(text, 'base64').toString('ascii');

describe('dormant ADR-0051 reader', () => {
  it.each([
    ['message-v1', 'm1'],
    ['blob-v1', 'b1'],
    ['account-ek-wrap-v1', 'ek1'],
    ['recovery-wrap-v1', 'rw1-private'],
    ['recovery-prefs-wrap-v1', 'rw1-preferences'],
  ] as const)(
    'opens the pinned %s ciphertext only under its expected context',
    async (tag, format) => {
      const sample = vector(`aead/decrypt/${tag}/base`);
      const expected = parseNonmediaContext(base64(sample.input.expected_context_b64));
      expect(expected.tag).toBe(tag);
      const key = await webcrypto.subtle.importKey(
        'raw',
        base64(sample.input.key_b64),
        'AES-GCM',
        false,
        ['decrypt']
      );
      const envelope = base64Text(sample.input.envelope_b64);
      const plaintext = await openNonmediaTextEnvelope(format, envelope, key, expected as never);
      expect(Buffer.from(plaintext)).toEqual(
        Buffer.from(sample.expect.outputs?.plaintext_b64 ?? '', 'base64')
      );

      const altered = { ...expected, fields: [...expected.fields] } as NonmediaContext;
      (altered.fields as unknown[])[0] = '22222222-2222-4222-8222-222222222222';
      await expect(
        openNonmediaTextEnvelope(format, envelope, key, altered as never)
      ).rejects.toThrow();
      await expect(
        openNonmediaTextEnvelope(
          format,
          envelope.replace(/^[^:]+:/, 'wrong:'),
          key,
          expected as never
        )
      ).rejects.toThrow();
    }
  );

  it('decodes every byte value 0x00-0xFF of the payload exactly', async () => {
    const sample = vector('aead/decrypt/message-v1/base');
    const expected = parseNonmediaContext(base64(sample.input.expected_context_b64));
    const aad = encodeNonmediaContext(expected as never);
    const rawKey = base64(sample.input.key_b64);
    const key = await webcrypto.subtle.importKey('raw', rawKey, 'AES-GCM', false, [
      'encrypt',
      'decrypt',
    ]);
    const iv = new Uint8Array(12).fill(7);
    const gcm = { name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 };
    // GCM is a stream cipher: choose the plaintext so the ciphertext is exactly 0..255.
    const keystream = new Uint8Array(
      await webcrypto.subtle.encrypt(gcm, key, new Uint8Array(256))
    ).slice(0, 256);
    const plaintext = keystream.map((k, i) => k ^ i);
    const sealed = new Uint8Array(await webcrypto.subtle.encrypt(gcm, key, plaintext));
    expect([...sealed.slice(0, 256)]).toEqual([...Array(256).keys()]);
    const envelope = `m1:${Buffer.concat([iv, sealed]).toString('base64')}`;

    const opened = await openNonmediaTextEnvelope('m1', envelope, key, expected as never);
    expect(Buffer.from(opened)).toEqual(Buffer.from(plaintext));

    // One flipped ciphertext byte must fail GCM authentication, not decode quietly.
    const tampered = Buffer.concat([iv, sealed]);
    tampered[12] ^= 0x01;
    await expect(
      openNonmediaTextEnvelope('m1', `m1:${tampered.toString('base64')}`, key, expected as never)
    ).rejects.toThrow();
  });

  it('does not choose the other recovery context for the shared rw1 prefix', async () => {
    const sample = vector('aead/decrypt/recovery-wrap-v1/base');
    const privateContext = parseNonmediaContext(base64(sample.input.expected_context_b64));
    const preferences = vector('aead/decrypt/recovery-prefs-wrap-v1/base');
    const preferencesContext = parseNonmediaContext(base64(preferences.input.expected_context_b64));
    const key = await webcrypto.subtle.importKey(
      'raw',
      base64(sample.input.key_b64),
      'AES-GCM',
      false,
      ['decrypt']
    );

    await expect(
      openNonmediaTextEnvelope(
        'rw1-preferences',
        base64Text(sample.input.envelope_b64),
        key,
        preferencesContext as never
      )
    ).rejects.toThrow();
    await expect(
      openNonmediaTextEnvelope(
        'rw1-private',
        base64Text(sample.input.envelope_b64),
        key,
        privateContext as never
      )
    ).resolves.toBeDefined();
  });

  it('rejects noncanonical or unregistered context before use', () => {
    const sample = vector('aead/decrypt/message-v1/base');
    const canonical = base64(sample.input.expected_context_b64);
    const context = parseNonmediaContext(canonical);
    expect(encodeNonmediaContext(context)).toEqual(canonical);
    expect(() =>
      parseNonmediaContext(
        new TextEncoder().encode(new TextDecoder().decode(canonical).replace(',1,', ', 1,'))
      )
    ).toThrow();
    expect(() => encodeNonmediaContext({ ...context, tag: 'unregistered' } as never)).toThrow();
  });

  it('rejects every pinned malformed or invalid context parse case', () => {
    const rejected = vectors.filter(
      (entry) => entry.name.startsWith('context/parse/') && entry.expect.verdict === 'reject'
    );
    expect(rejected.length).toBeGreaterThanOrEqual(8);
    for (const entry of rejected) {
      expect(() => parseNonmediaContext(base64(entry.input.context_b64)), entry.name).toThrow();
    }
  });

  it('parses every pinned accepted context without changing its bytes', () => {
    const accepted = vectors.filter(
      (entry) => entry.name.startsWith('context/encode/') && entry.expect.verdict === 'accept'
    );
    expect(accepted.length).toBeGreaterThanOrEqual(7);
    for (const entry of accepted) {
      const source = base64(entry.expect.outputs?.context_b64 ?? '');
      expect(encodeNonmediaContext(parseNonmediaContext(source)), entry.name).toEqual(source);
    }
  });

  it('derives the capsule label from validated context bytes', () => {
    const sample = vector('rsa-label/derive/channel-key-capsule-v1/base');
    const context = {
      tag: 'channel-key-capsule-v1',
      fields: sample.input.context_fields,
    } as unknown as Extract<NonmediaContext, { tag: 'channel-key-capsule-v1' }>;
    expect(channelKeyCapsuleLabel(context)).toEqual(base64(sample.expect.outputs?.label_b64 ?? ''));
  });

  it('seals and opens b1: connection_vault envelopes bound to serviceUuid and userId', async () => {
    const key = await webcrypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
      'encrypt',
      'decrypt',
    ]);
    const serviceUuid = '11111111-1111-4111-8111-111111111111';
    const userId = '22222222-2222-4222-8222-222222222222';
    const plaintext = new Uint8Array(4096).fill(42);
    const context: Extract<NonmediaContext, { tag: 'blob-v1' }> = {
      tag: 'blob-v1',
      fields: [serviceUuid, userId, 'connection_vault', 1],
    };

    const envelope = await sealNonmediaTextEnvelope('b1', plaintext, key, context);
    expect(envelope.startsWith('b1:')).toBe(true);
    expect(await openNonmediaTextEnvelope('b1', envelope, key, context)).toEqual(plaintext);

    await expect(
      openNonmediaTextEnvelope('b1', envelope, key, {
        tag: 'blob-v1',
        fields: ['33333333-3333-4333-8333-333333333333', userId, 'connection_vault', 1],
      })
    ).rejects.toThrow();
    await expect(
      openNonmediaTextEnvelope('b1', envelope, key, {
        tag: 'blob-v1',
        fields: [serviceUuid, '44444444-4444-4444-8444-444444444444', 'connection_vault', 1],
      })
    ).rejects.toThrow();
    await expect(
      openNonmediaTextEnvelope('b1', envelope, key, {
        tag: 'blob-v1',
        fields: [serviceUuid, userId, 'preferences', 1],
      })
    ).rejects.toThrow();
  });
});
