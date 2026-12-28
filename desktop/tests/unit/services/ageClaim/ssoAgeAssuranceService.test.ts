// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PendingSSOAgeAssurance } from '@/shared/sso';
import { useAgeStatusStore } from '@/renderer/stores/auth/ageStatusStore';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import {
  resetRuntimeServerBase,
  setRuntimeServerBase,
} from '@/renderer/services/system/runtimeServerBase';
import { resetAllStores } from '../../../helpers/store-helpers';

const { mockSubmitSignedAgeClaim, mockNuclearReset } = vi.hoisted(() => ({
  mockSubmitSignedAgeClaim: vi.fn(),
  mockNuclearReset: vi.fn(),
}));

vi.mock('@/renderer/services/system/ageClaim/ageClaimService', () => ({
  submitSignedAgeClaim: (input: unknown) => mockSubmitSignedAgeClaim(input),
}));

vi.mock('@/renderer/services/system/resetService', () => ({
  nuclearReset: () => mockNuclearReset(),
}));

import {
  AGE_REQUIREMENT_DISABLED_NOTICE,
  submitPendingSSOAgeAssurance,
} from '@/renderer/services/system/ageClaim/ssoAgeAssuranceService';

const SUB_HASH = 'e'.repeat(64);

function makePending(overrides: Partial<PendingSSOAgeAssurance> = {}): PendingSSOAgeAssurance {
  return {
    provider: 'apple',
    validAge: true,
    nsfwAuth: true,
    assuredDate: '2026-06-19',
    subHash: SUB_HASH,
    ...overrides,
  };
}

describe('submitPendingSSOAgeAssurance', () => {
  const originalElectron = globalThis.electron;
  let mockConsume: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockSubmitSignedAgeClaim.mockReset();
    mockNuclearReset.mockReset();
    resetAllStores();
    resetRuntimeServerBase();
    useAuthStore.getState().beginAuthLifecycle('access-1', 'session-1');

    mockConsume = vi.fn().mockResolvedValue(null);
    (globalThis as unknown as { electron?: unknown }).electron = {
      ...originalElectron,
      sso: {
        consumePendingAgeAssurance: mockConsume,
      },
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetRuntimeServerBase();
    (globalThis as unknown as { electron?: unknown }).electron = originalElectron;
  });

  it('happy path 16-17 updates ageStatusStore with validAge=true, nsfwAuth=false', async () => {
    const pending = makePending({
      provider: 'google',
      validAge: true,
      nsfwAuth: false,
      parentalSupervision: true,
    });
    mockConsume.mockResolvedValueOnce(pending);
    mockSubmitSignedAgeClaim.mockResolvedValueOnce({
      ok: true,
      validAge: true,
      nsfwAuth: false,
    });

    await submitPendingSSOAgeAssurance({ retryDelayMs: 0 });

    expect(mockSubmitSignedAgeClaim).toHaveBeenCalledTimes(1);
    expect(mockSubmitSignedAgeClaim).toHaveBeenCalledWith({
      signal: { kind: 'derived', validAge: true, nsfwAuth: false },
      assurance: {
        provider: 'google',
        assuredDate: '2026-06-19',
        subHash: SUB_HASH,
        parentalSupervision: true,
      },
    });
    expect(useAgeStatusStore.getState().status).toEqual({
      state: 'verified',
      validAge: true,
      nsfwAuth: false,
    });
    expect(useAgeStatusStore.getState().fetched).toBe(true);
    expect(mockNuclearReset).not.toHaveBeenCalled();
  });

  it('happy path 18+ updates ageStatusStore with validAge=true, nsfwAuth=true and omits undefined parentalSupervision', async () => {
    mockConsume.mockResolvedValueOnce(makePending({ validAge: true, nsfwAuth: true }));
    mockSubmitSignedAgeClaim.mockResolvedValueOnce({
      ok: true,
      validAge: true,
      nsfwAuth: true,
    });

    await submitPendingSSOAgeAssurance({ retryDelayMs: 0 });

    const submitted = mockSubmitSignedAgeClaim.mock.calls[0][0] as {
      assurance: Record<string, unknown>;
    };
    expect(Object.hasOwn(submitted.assurance, 'parentalSupervision')).toBe(false);
    expect(useAgeStatusStore.getState().status).toEqual({
      state: 'verified',
      validAge: true,
      nsfwAuth: true,
    });
    expect(useAgeStatusStore.getState().fetched).toBe(true);
    expect(mockNuclearReset).not.toHaveBeenCalled();
  });

  it.each<{ label: string; claimResult: unknown }>([
    {
      label: 'ok with validAge=false',
      claimResult: { ok: true, validAge: false, nsfwAuth: false },
    },
    { label: '403 account_disabled', claimResult: { ok: false, code: 'account_disabled' } },
  ])(
    'underage ($label) applies (false, false), stages loginNotice BEFORE nuclearReset()',
    async ({ claimResult }) => {
      mockConsume.mockResolvedValueOnce(makePending({ validAge: false, nsfwAuth: false }));
      mockSubmitSignedAgeClaim.mockResolvedValueOnce(claimResult);

      const events: string[] = [];
      const origSetLoginNotice = useAuthStore.getInitialState().setLoginNotice;
      useAuthStore.setState({
        setLoginNotice: (notice) => {
          events.push(`setLoginNotice:${notice}`);
          origSetLoginNotice(notice);
        },
      });
      mockNuclearReset.mockImplementation(() => {
        events.push('nuclearReset');
      });

      try {
        await submitPendingSSOAgeAssurance({ retryDelayMs: 0 });
      } finally {
        useAuthStore.setState({ setLoginNotice: origSetLoginNotice });
      }

      expect(useAgeStatusStore.getState().status).toEqual({
        state: 'verified',
        validAge: false,
        nsfwAuth: false,
      });
      expect(useAuthStore.getState().loginNotice).toBe(AGE_REQUIREMENT_DISABLED_NOTICE);
      expect(events).toEqual([`setLoginNotice:${AGE_REQUIREMENT_DISABLED_NOTICE}`, 'nuclearReset']);
    }
  );

  it('degrades silently on pre-v43 shells missing consumePendingAgeAssurance', async () => {
    (globalThis as unknown as { electron?: unknown }).electron = {
      ...originalElectron,
      sso: {},
    };
    await expect(submitPendingSSOAgeAssurance({ retryDelayMs: 0 })).resolves.toBeUndefined();

    (globalThis as unknown as { electron?: unknown }).electron = undefined;
    await expect(submitPendingSSOAgeAssurance({ retryDelayMs: 0 })).resolves.toBeUndefined();

    expect(mockSubmitSignedAgeClaim).not.toHaveBeenCalled();
    expect(useAgeStatusStore.getState().status).toEqual({ state: 'loading' });
    expect(mockNuclearReset).not.toHaveBeenCalled();
  });

  it('degrades silently when consumePendingAgeAssurance returns null or throws', async () => {
    mockConsume.mockResolvedValueOnce(null);
    await expect(submitPendingSSOAgeAssurance({ retryDelayMs: 0 })).resolves.toBeUndefined();

    mockConsume.mockRejectedValueOnce(new Error('ipc refused'));
    await expect(submitPendingSSOAgeAssurance({ retryDelayMs: 0 })).resolves.toBeUndefined();

    expect(mockSubmitSignedAgeClaim).not.toHaveBeenCalled();
    expect(useAgeStatusStore.getState().status).toEqual({ state: 'loading' });
    expect(mockNuclearReset).not.toHaveBeenCalled();
  });

  it.each([
    'unavailable',
    'stale_key_version',
    'invalid_signature',
    'replayed_nonce',
    'stale_timestamp',
  ])(
    'retries once on transient/rotational code %s and succeeds on second attempt',
    async (code) => {
      mockConsume.mockResolvedValueOnce(makePending());
      mockSubmitSignedAgeClaim
        .mockResolvedValueOnce({ ok: false, code })
        .mockResolvedValueOnce({ ok: true, validAge: true, nsfwAuth: true });

      await submitPendingSSOAgeAssurance({ retryDelayMs: 0 });

      expect(mockSubmitSignedAgeClaim).toHaveBeenCalledTimes(2);
      expect(useAgeStatusStore.getState().status).toEqual({
        state: 'verified',
        validAge: true,
        nsfwAuth: true,
      });
      expect(mockNuclearReset).not.toHaveBeenCalled();
    }
  );

  it('runs disable teardown when retry lands on account_disabled', async () => {
    mockConsume.mockResolvedValueOnce(makePending({ validAge: false, nsfwAuth: false }));
    mockSubmitSignedAgeClaim
      .mockResolvedValueOnce({ ok: false, code: 'stale_key_version' })
      .mockResolvedValueOnce({ ok: false, code: 'account_disabled' });

    await submitPendingSSOAgeAssurance({ retryDelayMs: 0 });

    expect(mockSubmitSignedAgeClaim).toHaveBeenCalledTimes(2);
    expect(useAgeStatusStore.getState().status).toEqual({
      state: 'verified',
      validAge: false,
      nsfwAuth: false,
    });
    expect(useAuthStore.getState().loginNotice).toBe(AGE_REQUIREMENT_DISABLED_NOTICE);
    expect(mockNuclearReset).toHaveBeenCalledTimes(1);
  });

  it('degrades cleanly on exhausted retries without throwing or resetting', async () => {
    mockConsume.mockResolvedValueOnce(makePending());
    mockSubmitSignedAgeClaim
      .mockResolvedValueOnce({ ok: false, code: 'unavailable' })
      .mockResolvedValueOnce({ ok: false, code: 'stale_key_version' });

    await expect(submitPendingSSOAgeAssurance({ retryDelayMs: 0 })).resolves.toBeUndefined();

    expect(mockSubmitSignedAgeClaim).toHaveBeenCalledTimes(2);
    expect(useAgeStatusStore.getState().status).toEqual({ state: 'loading' });
    expect(useAgeStatusStore.getState().fetched).toBe(false);
    expect(useAuthStore.getState().loginNotice).toBeNull();
    expect(mockNuclearReset).not.toHaveBeenCalled();
  });

  it('degrades cleanly without retrying on non-disable 403 (setup_required)', async () => {
    mockConsume.mockResolvedValueOnce(makePending());
    mockSubmitSignedAgeClaim.mockResolvedValueOnce({ ok: false, code: 'setup_required' });

    await expect(submitPendingSSOAgeAssurance({ retryDelayMs: 0 })).resolves.toBeUndefined();

    expect(mockSubmitSignedAgeClaim).toHaveBeenCalledTimes(1);
    expect(useAgeStatusStore.getState().status).toEqual({ state: 'loading' });
    expect(useAgeStatusStore.getState().fetched).toBe(false);
    expect(useAuthStore.getState().loginNotice).toBeNull();
    expect(mockNuclearReset).not.toHaveBeenCalled();
  });

  it('aborts without submitting when ApiRequestContext becomes stale during consume()', async () => {
    mockConsume.mockImplementationOnce(async () => {
      useAuthStore.getState().clearAccessToken();
      return makePending();
    });

    await submitPendingSSOAgeAssurance({ retryDelayMs: 0 });

    expect(mockSubmitSignedAgeClaim).not.toHaveBeenCalled();
    expect(useAgeStatusStore.getState().status).toEqual({ state: 'loading' });
    expect(mockNuclearReset).not.toHaveBeenCalled();
  });

  it('aborts without mutating stores or resetting when ApiRequestContext becomes stale during submit', async () => {
    mockConsume.mockResolvedValueOnce(makePending({ validAge: false, nsfwAuth: false }));
    mockSubmitSignedAgeAssuranceResultStaleDuringSubmit();

    await submitPendingSSOAgeAssurance({ retryDelayMs: 0 });

    expect(mockSubmitSignedAgeClaim).toHaveBeenCalledTimes(1);
    expect(useAgeStatusStore.getState().status).toEqual({ state: 'loading' });
    expect(useAuthStore.getState().loginNotice).toBeNull();
    expect(mockNuclearReset).not.toHaveBeenCalled();
  });

  it('aborts before retry when server selection changes mid-await', async () => {
    mockConsume.mockResolvedValueOnce(makePending());
    mockSubmitSignedAgeClaim.mockImplementationOnce(async () => {
      setRuntimeServerBase('https://other-server.example');
      return { ok: false, code: 'unavailable' };
    });

    await submitPendingSSOAgeAssurance({ retryDelayMs: 0 });

    expect(mockSubmitSignedAgeClaim).toHaveBeenCalledTimes(1);
    expect(useAgeStatusStore.getState().status).toEqual({ state: 'loading' });
    expect(useAuthStore.getState().loginNotice).toBeNull();
    expect(mockNuclearReset).not.toHaveBeenCalled();
  });

  function mockSubmitSignedAgeAssuranceResultStaleDuringSubmit(): void {
    mockSubmitSignedAgeClaim.mockImplementationOnce(async () => {
      useAuthStore.getState().beginAuthLifecycle('next-user-token', 'next-session');
      return { ok: false, code: 'account_disabled' };
    });
  }
});
