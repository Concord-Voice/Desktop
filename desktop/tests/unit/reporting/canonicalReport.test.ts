import { describe, expect, it, vi } from 'vitest';
import fixture from '../../fixtures/report-canonical-v1.json';
import { e2eeService } from '../../../src/renderer/services/e2ee/e2eeService';
import {
  buildCanonicalMessageDigestBytes,
  buildCanonicalReportBytes,
  computeMessageDigest,
  formatCreatedAtUtc,
  MAX_MESSAGE_DIGESTS,
  validateMessageEvidence,
  validateReportEnvelope,
  type ReportEnvelope,
} from '../../../src/renderer/services/system/reporting/canonicalReport';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

describe('canonicalReport (report/v1 & msg-digest/v1 parity)', () => {
  it('reproduces fixture message_canonical_utf8 and message_digest_sha256 byte-for-byte', async () => {
    const canonicalBytes = await buildCanonicalMessageDigestBytes(
      fixture.message_evidence,
      sha256Hex
    );
    expect(decoder.decode(canonicalBytes)).toBe(fixture.message_canonical_utf8);

    const digest = await computeMessageDigest(fixture.message_evidence, sha256Hex);
    expect(digest).toBe(fixture.message_digest_sha256);
  });

  it('reproduces fixture canonical_utf8 byte-for-byte and verifies RSA-PSS signature', async () => {
    const env = fixture.envelope as ReportEnvelope;
    const canonicalBytes = buildCanonicalReportBytes(env);
    expect(decoder.decode(canonicalBytes)).toBe(fixture.canonical_utf8);

    const spkiBytes = base64ToBytes(fixture.public_key_spki_b64);
    const sigBytes = base64ToBytes(fixture.signature_b64);
    const pubKey = await crypto.subtle.importKey(
      'spki',
      spkiBytes as BufferSource,
      { name: 'RSA-PSS', hash: 'SHA-256' },
      false,
      ['verify']
    );
    const verified = await crypto.subtle.verify(
      { name: 'RSA-PSS', saltLength: 32 },
      pubKey,
      sigBytes as BufferSource,
      canonicalBytes as BufferSource
    );
    expect(verified).toBe(true);
  });

  it('sorts message and screenshot digests by lowercase UUID without mutating input', () => {
    const messageDigests = [
      { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', sha256: '2'.repeat(64) },
      { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', sha256: '1'.repeat(64) },
    ];
    const screenshotDigests = [
      { id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', sha256: '4'.repeat(64) },
      { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', sha256: '3'.repeat(64) },
    ];
    const env: ReportEnvelope = {
      ...(fixture.envelope as ReportEnvelope),
      target_user_id: undefined,
      message_digests: messageDigests,
      screenshot_digests: screenshotDigests,
    };

    const text = decoder.decode(buildCanonicalReportBytes(env));
    expect(text).toContain('target_user_id=none');
    expect(text).toContain(
      `message_digests=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa:${'1'.repeat(64)},bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb:${'2'.repeat(64)}`
    );
    expect(text).toContain(
      `screenshot_digests=cccccccc-cccc-4ccc-8ccc-cccccccccccc:${'3'.repeat(64)},dddddddd-dddd-4ddd-8ddd-dddddddddddd:${'4'.repeat(64)}`
    );
    expect(messageDigests[0].id).toBe('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
    expect(screenshotDigests[0].id).toBe('dddddddd-dddd-4ddd-8ddd-dddddddddddd');
  });

  it('renders none for empty digest lists and normalizes timestamps', () => {
    const env: ReportEnvelope = {
      ...(fixture.envelope as ReportEnvelope),
      message_digests: [],
      screenshot_digests: [],
    };
    const text = decoder.decode(buildCanonicalReportBytes(env));
    expect(text).toContain('message_digests=none\nscreenshot_digests=none');
    expect(formatCreatedAtUtc('2026-12-29T12:00:00.987Z')).toBe('2026-12-29T12:00:00Z');
    expect(() => formatCreatedAtUtc('not-a-date')).toThrow('invalid created_at');
  });

  it('rejects malformed envelopes, duplicate digests, and over-limit lists', () => {
    const base = fixture.envelope as ReportEnvelope;
    expect(() => validateReportEnvelope({ ...base, canonical_version: 2 })).toThrow();
    expect(() => validateReportEnvelope({ ...base, reporter_id: 'BAD' })).toThrow();
    expect(() => validateReportEnvelope({ ...base, nonce: 'zz'.repeat(32) })).toThrow();
    expect(() => validateReportEnvelope({ ...base, timestamp: 0 })).toThrow();
    expect(() => validateReportEnvelope({ ...base, key_version: 0 })).toThrow();
    expect(() => validateReportEnvelope({ ...base, client_version: 'bad version!' })).toThrow();
    expect(() =>
      validateReportEnvelope({
        ...base,
        message_digests: [
          { id: '33333333-3333-4333-8333-333333333333', sha256: 'a'.repeat(64) },
          { id: '33333333-3333-4333-8333-333333333333', sha256: 'b'.repeat(64) },
        ],
      })
    ).toThrow();
    const tooMany = Array.from({ length: MAX_MESSAGE_DIGESTS + 1 }, (_, i) => ({
      id: `${String(i).padStart(8, '0')}-0000-4000-8000-000000000000`,
      sha256: 'a'.repeat(64),
    }));
    expect(() => validateReportEnvelope({ ...base, message_digests: tooMany })).toThrow();
    expect(() =>
      validateReportEnvelope({ ...base, context_type: 'bogus' as ReportEnvelope['context_type'] })
    ).toThrow();
    expect(() => validateReportEnvelope({ ...base, context_id: 'BAD' })).toThrow();
    expect(() => validateReportEnvelope({ ...base, target_user_id: 'BAD' })).toThrow();
    expect(() =>
      validateReportEnvelope({ ...base, category: 'bogus' as ReportEnvelope['category'] })
    ).toThrow();
    expect(() =>
      validateMessageEvidence({ ...fixture.message_evidence, message_id: 'BAD' })
    ).toThrow();
    expect(() =>
      validateMessageEvidence({ ...fixture.message_evidence, author_id: 'BAD' })
    ).toThrow();
    expect(() =>
      validateMessageEvidence({ ...fixture.message_evidence, created_at: '2026-12-29' })
    ).toThrow();
    expect(() =>
      validateMessageEvidence({ ...fixture.message_evidence, key_version: 0 })
    ).toThrow();
    expect(() =>
      validateMessageEvidence({
        ...fixture.message_evidence,
        plaintext: 123 as unknown as string,
      })
    ).toThrow();
    expect(encoder.encode('ok').byteLength).toBe(2);
  });

  it('delegates e2eeService.signReportEnvelope and computes e2eeService.sha256Hex', async () => {
    const hash = await e2eeService.sha256Hex(encoder.encode('abc'));
    expect(hash).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');

    const signSpy = vi.spyOn(e2eeService, 'signAgeClaim').mockResolvedValue('sig-b64');
    const bytes = encoder.encode('report/v1');
    expect(await e2eeService.signReportEnvelope(bytes)).toBe('sig-b64');
    expect(signSpy).toHaveBeenCalledWith(bytes);
  });
});
