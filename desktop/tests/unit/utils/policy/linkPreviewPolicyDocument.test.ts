import { describe, expect, it } from 'vitest';
import { LINK_PREVIEW_LIMITS } from '@/shared/linkPreview';
import { decryptBlob, encryptBlob } from '@/renderer/utils/crypto/crypto';
import {
  createLinkPreviewPolicyDocument,
  parseLinkPreviewPolicyDocument,
  parseRestrictiveLegacyLinkPreviewPolicy,
} from '@/renderer/utils/policy/linkPreviewPolicyDocument';

const restrictedPolicy = {
  mode: 'allow_exceptions' as const,
  allowDomains: ['docs.example.test'],
  denyDomains: [],
  stripTrackingParams: false,
};

function maximumLengthDomain(index: number, marker: string): string {
  return `${`${marker}${index}`.padEnd(63, marker)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(61)}`;
}

async function makeThrowawayPreferencesKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

describe('linkPreviewPolicyDocument', () => {
  it('round-trips a complete policy document without altering its restrictive fields', () => {
    const document = createLinkPreviewPolicyDocument(restrictedPolicy);

    expect(parseLinkPreviewPolicyDocument(document)).toEqual(restrictedPolicy);
  });

  it('encrypts and decrypts both maximum 253-character domain lists within the transport budget', async () => {
    const policy = {
      mode: 'deny_exceptions' as const,
      allowDomains: Array.from({ length: LINK_PREVIEW_LIMITS.maxDomainsPerList }, (_, index) =>
        maximumLengthDomain(index, 'a')
      ),
      denyDomains: Array.from({ length: LINK_PREVIEW_LIMITS.maxDomainsPerList }, (_, index) =>
        maximumLengthDomain(index, 'e')
      ),
      stripTrackingParams: true,
    };
    const document = createLinkPreviewPolicyDocument(policy);
    const key = await makeThrowawayPreferencesKey();

    const ciphertext = await encryptBlob(document, key);

    expect(ciphertext.length).toBeGreaterThan(65536);
    expect(ciphertext.length).toBeLessThanOrEqual(196608);
    expect(await decryptBlob<typeof document>(ciphertext, key)).toEqual(document);
    expect(parseLinkPreviewPolicyDocument(document)).toEqual(policy);
  });

  it('accepts a maximum valid policy and legacy missing tracking as restrictive stripping', () => {
    const domains = Array.from(
      { length: LINK_PREVIEW_LIMITS.maxDomainsPerList },
      (_, index) => `d${index}.example.test`
    );
    const maximum = {
      v: 1,
      kind: 'link_preview_policy',
      policy: {
        mode: 'deny_exceptions',
        allowDomains: domains,
        denyDomains: domains.map((domain) => `blocked-${domain}`),
        stripTrackingParams: true,
      },
    };

    expect(parseLinkPreviewPolicyDocument(maximum)).toEqual(maximum.policy);
    expect(
      parseRestrictiveLegacyLinkPreviewPolicy({
        mode: 'allow_exceptions',
        allowDomains: ['docs.example.test'],
        denyDomains: [],
      })
    ).toEqual({
      mode: 'allow_exceptions',
      allowDomains: ['docs.example.test'],
      denyDomains: [],
      stripTrackingParams: true,
    });
  });

  it.each([
    ['unknown document version', { v: 2, kind: 'link_preview_policy', policy: restrictedPolicy }],
    ['wrong document kind', { v: 1, kind: 'other', policy: restrictedPolicy }],
    [
      'unexpected policy key',
      {
        v: 1,
        kind: 'link_preview_policy',
        policy: { ...restrictedPolicy, inferred: true },
      },
    ],
    [
      'bad deny entry',
      {
        v: 1,
        kind: 'link_preview_policy',
        policy: { ...restrictedPolicy, denyDomains: ['127.0.0.1'] },
      },
    ],
    [
      'noncanonical allow entry',
      {
        v: 1,
        kind: 'link_preview_policy',
        policy: { ...restrictedPolicy, allowDomains: ['DOCS.EXAMPLE.TEST'] },
      },
    ],
    [
      'duplicate domain',
      {
        v: 1,
        kind: 'link_preview_policy',
        policy: { ...restrictedPolicy, allowDomains: ['docs.example.test', 'docs.example.test'] },
      },
    ],
    [
      'too many domains',
      {
        v: 1,
        kind: 'link_preview_policy',
        policy: {
          ...restrictedPolicy,
          allowDomains: Array.from(
            { length: LINK_PREVIEW_LIMITS.maxDomainsPerList + 1 },
            (_, index) => `d${index}.example.test`
          ),
        },
      },
    ],
  ])('rejects %s rather than accepting a partial policy', (_label, value) => {
    expect(parseLinkPreviewPolicyDocument(value)).toBeNull();
  });

  it('never migrates ambiguous legacy unrestricted policies', () => {
    expect(
      parseRestrictiveLegacyLinkPreviewPolicy({
        mode: 'allow_all',
        allowDomains: [],
        denyDomains: [],
        stripTrackingParams: false,
      })
    ).toBeNull();
    expect(
      parseRestrictiveLegacyLinkPreviewPolicy({
        mode: 'deny_exceptions',
        allowDomains: [],
        denyDomains: [],
      })
    ).toBeNull();
  });
});
