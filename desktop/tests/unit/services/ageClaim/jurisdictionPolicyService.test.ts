import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_AGE_JURISDICTION_POLICY } from '@/shared/age';
import {
  ensureAgeJurisdictionPolicyLoaded,
  fetchAgeJurisdictionPolicy,
  resetAgeJurisdictionPolicyCache,
} from '@/renderer/services/system/ageClaim/jurisdictionPolicyService';
import { useJurisdictionGateStore } from '@/renderer/stores/auth/jurisdictionGateStore';

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

describe('jurisdictionPolicyService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAgeJurisdictionPolicyCache();
  });

  afterEach(() => {
    resetAgeJurisdictionPolicyCache();
  });

  it('fetches, validates, and caches GET /api/v1/age/policy', async () => {
    const customPolicy = {
      ...DEFAULT_AGE_JURISDICTION_POLICY,
      policy_version: '2026-12-29.2',
    };
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => customPolicy,
    });

    const first = await ensureAgeJurisdictionPolicyLoaded('https://api.example.com');
    const second = await ensureAgeJurisdictionPolicyLoaded('https://api.example.com');

    expect(first.policy_version).toBe('2026-12-29.2');
    expect(second.policy_version).toBe('2026-12-29.2');
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch).toHaveBeenCalledWith(
      'https://api.example.com/api/v1/age/policy',
      expect.objectContaining({
        method: 'GET',
        credentials: 'omit',
        headers: { Accept: 'application/json' },
      })
    );
    expect(useJurisdictionGateStore.getState().policyLoaded).toBe(true);
  });

  it('falls back cleanly to DEFAULT_AGE_JURISDICTION_POLICY on 404 or network failure', async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 404 });
    const notFound = await fetchAgeJurisdictionPolicy('https://api.example.com');
    expect(notFound).toEqual(DEFAULT_AGE_JURISDICTION_POLICY);

    resetAgeJurisdictionPolicyCache();
    mockFetch.mockRejectedValueOnce(new Error('offline'));
    const offline = await fetchAgeJurisdictionPolicy('https://api.example.com');
    expect(offline).toEqual(DEFAULT_AGE_JURISDICTION_POLICY);
  });

  it('falls back to default policy on invalid schema payload', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        ...DEFAULT_AGE_JURISDICTION_POLICY,
        vpn_policy: { ...DEFAULT_AGE_JURISDICTION_POLICY.vpn_policy, forces_level_2: true },
      }),
    });
    const result = await fetchAgeJurisdictionPolicy('https://api.example.com');
    expect(result).toEqual(DEFAULT_AGE_JURISDICTION_POLICY);
  });
});
