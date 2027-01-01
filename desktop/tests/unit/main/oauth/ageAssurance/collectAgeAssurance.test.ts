// @vitest-environment node
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { collectAgeAssurance } from '@/main/oauth/ageAssurance/collectAgeAssurance';
import {
  defaultAppleAgeAssuranceAdapter,
  defaultGoogleAgeAssuranceAdapter,
} from '@/main/oauth/ageAssurance/defaultAdapters';
import { computeSubjectHash } from '@/main/oauth/ageAssurance/subjectHash';
import type { AgeAssuranceProviderAdapter } from '@/main/oauth/ageAssurance/types';

const FIXED_NOW = new Date(Date.UTC(2026, 0, 2, 15, 30, 0)); // 2026-01-02

describe('computeSubjectHash', () => {
  it('produces the deterministic SHA-256 hex vector for the v1 domain-separated input', () => {
    const expected = createHash('sha256')
      .update('concord-age-assurance-sub/v1:apple:subject-123', 'utf8')
      .digest('hex');

    const actual = computeSubjectHash('apple', 'subject-123');
    expect(actual).toBe(expected);
    expect(actual).toMatch(/^[0-9a-f]{64}$/);
    expect(computeSubjectHash('apple', 'subject-123')).toBe(actual);
  });

  it('produces distinct hashes for apple vs google with the same sub', () => {
    const appleHash = computeSubjectHash('apple', 'shared-sub-42');
    const googleHash = computeSubjectHash('google', 'shared-sub-42');
    expect(appleHash).not.toBe(googleHash);
  });

  it('throws on an empty subject', () => {
    expect(() => computeSubjectHash('apple', '')).toThrow(/empty subject/i);
    expect(() => computeSubjectHash('google', '')).toThrow(/empty subject/i);
  });
});

describe('collectAgeAssurance', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('evaluates signal, hashes sub, discards rawToken/sub/bounds, and emits zero logs', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => undefined);

    const sentinelToken = 'SENTINEL_RAW_TOKEN_99999';
    const sentinelSub = 'SENTINEL_OIDC_SUB_88888';
    const lowerBound = 16;
    const upperBound = 17;

    const adapter: AgeAssuranceProviderAdapter = {
      fetchAgeSignal: vi.fn(async () => ({
        status: 'available',
        signal: {
          kind: 'apple_declared_age_range',
          lowerBound,
          upperBound,
          rawToken: sentinelToken,
        },
      })),
    };

    const result = await collectAgeAssurance({
      provider: 'apple',
      verifiedSub: sentinelSub,
      adapter,
      signal: new AbortController().signal,
      now: () => FIXED_NOW,
    });

    expect(result).toEqual({
      provider: 'apple',
      validAge: true,
      nsfwAuth: false,
      assuredDate: '2026-01-02',
      subHash: computeSubjectHash('apple', sentinelSub),
    });
    expect(Object.keys(result!).sort()).toEqual([
      'assuredDate',
      'nsfwAuth',
      'provider',
      'subHash',
      'validAge',
    ]);

    const { subHash: _hash, ...nonHashFields } = result!;
    const serialized = JSON.stringify(result);
    const nonHashSerialized = JSON.stringify(nonHashFields);
    expect(serialized).not.toContain(sentinelToken);
    expect(serialized).not.toContain(sentinelSub);
    expect(nonHashSerialized).not.toContain(String(lowerBound));
    expect(nonHashSerialized).not.toContain(String(upperBound));

    expect(logSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
    expect(debugSpy).not.toHaveBeenCalled();
  });

  it('includes parentalSupervision in the exact key set when reported by the provider', async () => {
    const adapter: AgeAssuranceProviderAdapter = {
      fetchAgeSignal: vi.fn(async () => ({
        status: 'available',
        signal: {
          kind: 'google_play_age_signals',
          ageLower: 18,
          ageUpper: null,
          ageRangeSource: 'supervised',
          rawToken: 'SENTINEL_GOOGLE_TOKEN',
        },
      })),
    };

    const result = await collectAgeAssurance({
      provider: 'google',
      verifiedSub: 'SENTINEL_GOOGLE_SUB',
      adapter,
      signal: new AbortController().signal,
      now: () => FIXED_NOW,
    });

    expect(result).toEqual({
      provider: 'google',
      validAge: true,
      nsfwAuth: false,
      assuredDate: '2026-01-02',
      subHash: computeSubjectHash('google', 'SENTINEL_GOOGLE_SUB'),
      parentalSupervision: true,
    });
    expect(Object.keys(result!).sort()).toEqual([
      'assuredDate',
      'nsfwAuth',
      'parentalSupervision',
      'provider',
      'subHash',
      'validAge',
    ]);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('SENTINEL_GOOGLE_TOKEN');
    expect(serialized).not.toContain('SENTINEL_GOOGLE_SUB');
    expect(serialized).not.toContain('18');
  });

  it('default adapters return platform_unsupported and collectAgeAssurance returns null', async () => {
    const controller = new AbortController();
    await expect(
      defaultAppleAgeAssuranceAdapter.fetchAgeSignal({
        provider: 'apple',
        signal: controller.signal,
      })
    ).resolves.toEqual({ status: 'unavailable', reason: 'platform_unsupported' });

    await expect(
      defaultGoogleAgeAssuranceAdapter.fetchAgeSignal({
        provider: 'google',
        signal: controller.signal,
      })
    ).resolves.toEqual({ status: 'unavailable', reason: 'platform_unsupported' });

    await expect(
      collectAgeAssurance({
        provider: 'apple',
        verifiedSub: 'sub-apple',
        adapter: defaultAppleAgeAssuranceAdapter,
        signal: controller.signal,
      })
    ).resolves.toBeNull();

    await expect(
      collectAgeAssurance({
        provider: 'google',
        verifiedSub: 'sub-google',
        adapter: defaultGoogleAgeAssuranceAdapter,
        signal: controller.signal,
      })
    ).resolves.toBeNull();
  });

  it('resolves null on a throwing adapter and logs only a fixed message without raw error details', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => undefined);

    const secretErrorText = 'SECRET_PROVIDER_TOKEN=xyz123 sub=secret-user-id';
    const adapter: AgeAssuranceProviderAdapter = {
      fetchAgeSignal: vi.fn(async () => {
        throw new Error(secretErrorText);
      }),
    };

    await expect(
      collectAgeAssurance({
        provider: 'apple',
        verifiedSub: 'sub-1',
        adapter,
        signal: new AbortController().signal,
      })
    ).resolves.toBeNull();

    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith('[ageAssurance] provider unavailable');
    expect(JSON.stringify(warnSpy.mock.calls)).not.toContain(secretErrorText);
    expect(logSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
    expect(debugSpy).not.toHaveBeenCalled();
  });

  it('returns null without calling the adapter when signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchAgeSignal = vi.fn();

    await expect(
      collectAgeAssurance({
        provider: 'google',
        verifiedSub: 'sub-1',
        adapter: { fetchAgeSignal },
        signal: controller.signal,
      })
    ).resolves.toBeNull();

    expect(fetchAgeSignal).not.toHaveBeenCalled();
  });

  it('returns null when signal aborts mid-fetch', async () => {
    const controller = new AbortController();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const adapter: AgeAssuranceProviderAdapter = {
      fetchAgeSignal: vi.fn(async () => {
        controller.abort();
        return {
          status: 'available',
          signal: {
            kind: 'apple_declared_age_range',
            lowerBound: 18,
            upperBound: null,
          },
        };
      }),
    };

    await expect(
      collectAgeAssurance({
        provider: 'apple',
        verifiedSub: 'sub-1',
        adapter,
        signal: controller.signal,
      })
    ).resolves.toBeNull();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('returns null when signal aborts and adapter throws, without warning', async () => {
    const controller = new AbortController();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const adapter: AgeAssuranceProviderAdapter = {
      fetchAgeSignal: vi.fn(async () => {
        controller.abort();
        throw new Error('aborted');
      }),
    };

    await expect(
      collectAgeAssurance({
        provider: 'apple',
        verifiedSub: 'sub-1',
        adapter,
        signal: controller.signal,
      })
    ).resolves.toBeNull();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('returns null when verifiedSub is empty or mapped signal is ambiguous/invalid', async () => {
    const fetchAgeSignal = vi.fn(async () => ({
      status: 'available' as const,
      signal: {
        kind: 'apple_declared_age_range' as const,
        lowerBound: 13,
        upperBound: 17,
      },
    }));

    await expect(
      collectAgeAssurance({
        provider: 'apple',
        verifiedSub: '',
        adapter: { fetchAgeSignal },
        signal: new AbortController().signal,
      })
    ).resolves.toBeNull();
    expect(fetchAgeSignal).not.toHaveBeenCalled();

    await expect(
      collectAgeAssurance({
        provider: 'apple',
        verifiedSub: 'sub-1',
        adapter: { fetchAgeSignal },
        signal: new AbortController().signal,
      })
    ).resolves.toBeNull();
    expect(fetchAgeSignal).toHaveBeenCalledTimes(1);
  });
});
