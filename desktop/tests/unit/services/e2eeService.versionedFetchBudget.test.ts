import { describe, it, expect, vi, beforeEach } from 'vitest';
import { e2eeService } from '@/renderer/services/e2ee/e2eeService';
import { E2EEKeyUnavailableError } from '@/renderer/services/e2ee/e2eeErrors';
import { decryptBulkMessage } from '@/renderer/services/messaging/searchChunk';
import {
  CHANNEL_VERSIONED_FETCH_LIMIT,
  GLOBAL_VERSIONED_FETCH_LIMIT,
} from '@/renderer/services/e2ee/versionedKeyFetchBudget';
import { generateChannelKey, wrapChannelKey } from '@/renderer/utils/crypto/crypto';
import { generateRegistrationKeys } from '../../helpers/legacyKeys';
import type * as ApiClientModule from '@/renderer/services/system/apiClient';

const mockApiFetch = vi.fn();

vi.mock('@/renderer/services/system/apiClient', async (importOriginal) => {
  const actual = await importOriginal<typeof ApiClientModule>();
  return {
    ...actual,
    apiFetch: (...args: unknown[]) => mockApiFetch(...args),
  };
});

function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

describe('e2eeService versioned key fetch budget and per-channel 429 lockout', () => {
  const testPassword = 'TestPassword123!@#'; // pragma: allowlist secret
  let regKeys: Awaited<ReturnType<typeof generateRegistrationKeys>>;

  beforeEach(async () => {
    e2eeService.clearKeys();
    mockApiFetch.mockReset();
    regKeys = await generateRegistrationKeys(testPassword);
    await e2eeService.initialize(
      testPassword,
      regKeys.wrappedPrivateKey,
      regKeys.keyDerivationSalt
    );
  });

  it('rejects invalid non-integer or non-positive versions with INVALID_REQUEST', async () => {
    await expect(e2eeService.getChannelKeyByVersion('chan-1', 0)).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
    });
    await expect(e2eeService.getChannelKeyByVersion('chan-1', -2)).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
    });
    await expect(e2eeService.getChannelKeyByVersion('chan-1', 1.5)).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
    });
    expect(mockApiFetch).not.toHaveBeenCalled();
  });

  it('caps uncached versioned fetches per channel and isolates 429 lockouts', async () => {
    mockApiFetch.mockImplementation(async (url: unknown) => {
      const target = String(url);
      if (target.includes('unrelated-dm') || target.includes('other-channel')) {
        const key = await generateChannelKey();
        const wrapped = await wrapChannelKey(key, regKeys.publicKey);
        return jsonResponse(200, { key: { wrapped_key: wrapped, key_version: 1 } });
      }
      return jsonResponse(404, { code: 'NO_KEY_YET', pending: false });
    });

    await Promise.allSettled(
      Array.from({ length: 50 }, (_, i) =>
        e2eeService.decryptForChannelWithVersion('attacked-ch', 'AAAA', i + 2)
      )
    );
    const versionedCalls = mockApiFetch.mock.calls.filter(
      ([, , opts]) => (opts as { query?: { version?: number } } | undefined)?.query?.version != null
    );
    expect(versionedCalls).toHaveLength(CHANNEL_VERSIONED_FETCH_LIMIT);

    // Simulate a 429 on attacked-ch directly via getChannelKey.
    mockApiFetch.mockImplementationOnce(async () =>
      jsonResponse(429, { code: 'NO_KEY_YET' }, { 'Retry-After': '30' })
    );
    await expect(e2eeService.getChannelKey('attacked-ch')).rejects.toBeInstanceOf(
      E2EEKeyUnavailableError
    );

    // Unrelated channels continue fetching normally.
    await expect(e2eeService.getChannelKey('unrelated-dm')).resolves.toBeDefined();
    await expect(e2eeService.getChannelKeyByVersion('other-channel', 1)).resolves.toBeDefined();
  });

  it('caps cross-channel cold versioned fetch bursts at the global window limit', async () => {
    mockApiFetch.mockImplementation(async () =>
      jsonResponse(404, { code: 'NO_KEY_YET', pending: false })
    );

    await Promise.allSettled(
      Array.from({ length: 30 }, (_, i) =>
        e2eeService.decryptForChannelWithVersion(`dm-${i}`, 'AAAA', 4000 + i)
      )
    );
    const versionedCalls = mockApiFetch.mock.calls.filter(
      ([, , opts]) => (opts as { query?: { version?: number } } | undefined)?.query?.version != null
    );
    expect(versionedCalls).toHaveLength(GLOBAL_VERSIONED_FETCH_LIMIT);
  });

  it('enforces the epoch ceiling on warm channels without network or backoff pollution while allowing old epochs', async () => {
    const keyV5 = await generateChannelKey();
    const wrappedV5 = await wrapChannelKey(keyV5, regKeys.publicKey);
    const keyV2 = await generateChannelKey();
    const wrappedV2 = await wrapChannelKey(keyV2, regKeys.publicKey);

    mockApiFetch.mockImplementation(
      async (url: unknown, _init?: unknown, opts?: { query?: { version?: number } }) => {
        const target = String(url);
        if (target === '/api/v1/e2ee/keys/warm-ch' && opts?.query?.version === undefined) {
          return jsonResponse(200, { key: { wrapped_key: wrappedV5, key_version: 5 } });
        }
        if (target === '/api/v1/e2ee/keys/warm-ch' && opts?.query?.version === 2) {
          return jsonResponse(200, { key: { wrapped_key: wrappedV2, key_version: 2 } });
        }
        return jsonResponse(404, { code: 'NO_KEY_YET', pending: false });
      }
    );

    await e2eeService.getChannelKey('warm-ch');
    mockApiFetch.mockClear();

    await expect(e2eeService.getChannelKeyByVersion('warm-ch', 100)).rejects.toMatchObject({
      code: 'NO_KEY_YET',
      pending: false,
    });
    expect(mockApiFetch).not.toHaveBeenCalled();

    // Legitimate historical epoch still loads cleanly.
    await expect(e2eeService.getChannelKeyByVersion('warm-ch', 2)).resolves.toBeDefined();
    expect(mockApiFetch).toHaveBeenCalledWith('/api/v1/e2ee/keys/warm-ch', undefined, {
      query: { version: 2 },
    });
  });

  it('does not pollute keyMissBackoff on 429 and caps keyMissBackoff at 256 entries', async () => {
    mockApiFetch.mockResolvedValueOnce(
      jsonResponse(429, { code: 'NO_KEY_YET', pending: true }, { 'Retry-After': '10' })
    );
    await expect(e2eeService.getChannelKey('ch-429')).rejects.toBeInstanceOf(
      E2EEKeyUnavailableError
    );
    const backoffMap = (e2eeService as unknown as { keyMissBackoff: Map<string, unknown> })
      .keyMissBackoff;
    expect(backoffMap.has('ch-429')).toBe(false);

    mockApiFetch.mockImplementation(async () =>
      jsonResponse(404, { code: 'NO_KEY_YET', pending: false })
    );
    for (let i = 0; i < 270; i += 1) {
      await e2eeService.getChannelKey(`miss-ch-${i}`).catch(() => undefined);
    }
    expect(backoffMap.size).toBeLessThanOrEqual(256);
  });

  it('keeps rewrap 429 lockouts independent from key GETs', async () => {
    mockApiFetch.mockResolvedValueOnce(jsonResponse(429, {}, { 'Retry-After': '60' }));
    await e2eeService.requestRewrap('ch-rewrap-only');

    const key = await generateChannelKey();
    const wrapped = await wrapChannelKey(key, regKeys.publicKey);
    mockApiFetch.mockResolvedValueOnce(
      jsonResponse(200, { key: { wrapped_key: wrapped, key_version: 1 } })
    );
    await expect(e2eeService.getChannelKey('ch-rewrap-only')).resolves.toBeDefined();
  });

  it('classifies above-ceiling epoch rejection as unreadable in search chunk decryption', async () => {
    const keyV1 = await generateChannelKey();
    const wrappedV1 = await wrapChannelKey(keyV1, regKeys.publicKey);
    mockApiFetch.mockResolvedValueOnce(
      jsonResponse(200, { key: { wrapped_key: wrappedV1, key_version: 1 } })
    );
    await e2eeService.getChannelKey('search-ch');
    mockApiFetch.mockClear();

    const result = await decryptBulkMessage(
      {
        id: 'msg-hi',
        content: 'AAAA',
        key_version: 999,
        created_at: '2026-12-01T00:00:00Z',
        user_id: 'u-1',
      },
      'search-ch'
    );
    expect(result).toEqual({ kind: 'unreadable' });
    expect(mockApiFetch).not.toHaveBeenCalled();
  });
});
