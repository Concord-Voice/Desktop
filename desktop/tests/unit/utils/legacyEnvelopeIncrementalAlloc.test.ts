// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { webcrypto } from 'node:crypto';
import {
  decryptAttachmentStream,
  LEGACY_MAX_ENVELOPE_BYTES,
  AttachmentIntegrityError,
} from '@/renderer/utils/crypto/attachmentChunkedCrypto';
import { encryptFile } from '@/renderer/utils/crypto/attachmentCrypto';

const subtle = globalThis.crypto?.subtle ?? webcrypto.subtle;

async function generateTestKey(): Promise<CryptoKey> {
  return subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
}

describe('legacy envelope incremental buffering', () => {
  it('does not pre-allocate declaredLength bytes before stream data arrives', async () => {
    const key = await generateTestKey();
    const declaredLength = LEGACY_MAX_ENVELOPE_BYTES - 1024;
    const beforeBytes = process.memoryUsage().arrayBuffers;
    let peakDeltaBytes = 0;

    const stalledStream = new ReadableStream<Uint8Array>({
      start(controller) {
        // First 28 bytes do not match chunked envelope geometry -> legacy path.
        controller.enqueue(new Uint8Array(28));
      },
      pull(controller) {
        peakDeltaBytes = Math.max(peakDeltaBytes, process.memoryUsage().arrayBuffers - beforeBytes);
        controller.close();
      },
    });

    await expect(
      decryptAttachmentStream(stalledStream, declaredLength, key, 'application/octet-stream')
    ).rejects.toBeInstanceOf(AttachmentIntegrityError);

    expect(peakDeltaBytes).toBeLessThan(1024 * 1024);
  });

  it('still rejects streams claiming more than LEGACY_MAX_ENVELOPE_BYTES', async () => {
    const key = await generateTestKey();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(28));
        controller.close();
      },
    });

    await expect(
      decryptAttachmentStream(
        stream,
        LEGACY_MAX_ENVELOPE_BYTES + 1,
        key,
        'application/octet-stream'
      )
    ).rejects.toBeInstanceOf(AttachmentIntegrityError);
  });

  it('decrypts a valid legacy envelope delivered across multiple small chunks', async () => {
    const key = await generateTestKey();
    const plaintext = new TextEncoder().encode('hello incremental legacy envelope');
    const encrypted = new Uint8Array(await encryptFile(plaintext.buffer, key));

    const chunkedStream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < encrypted.byteLength; i += 7) {
          controller.enqueue(encrypted.slice(i, i + 7));
        }
        controller.close();
      },
    });

    const blob = await decryptAttachmentStream(
      chunkedStream,
      encrypted.byteLength,
      key,
      'text/plain'
    );
    expect(await blob.text()).toBe('hello incremental legacy envelope');
  });

  it('handles zero-byte stream chunks interleaved with legacy payload bytes', async () => {
    const key = await generateTestKey();
    const plaintext = new TextEncoder().encode('empty chunks ok');
    const encrypted = new Uint8Array(await encryptFile(plaintext.buffer, key));

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encrypted.slice(0, 28));
        controller.enqueue(new Uint8Array(0));
        controller.enqueue(encrypted.slice(28, 35));
        controller.enqueue(new Uint8Array(0));
        controller.enqueue(encrypted.slice(35));
        controller.close();
      },
    });

    const blob = await decryptAttachmentStream(stream, encrypted.byteLength, key, 'text/plain');
    expect(await blob.text()).toBe('empty chunks ok');
  });
});
