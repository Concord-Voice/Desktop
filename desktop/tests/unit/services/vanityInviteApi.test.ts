import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  deleteVanityInvite,
  fetchVanityInvite,
  updateVanityInvite,
  VanityInviteApiError,
  vanityInviteStepUpSeed,
} from '@/renderer/services/system/vanityInviteApi';
import { apiFetchInContext } from '@/renderer/services/system/requestContext';

type RequestContextModule = typeof import('@/renderer/services/system/requestContext');

vi.mock('@/renderer/services/system/requestContext', async (importOriginal) => {
  const actual = (await importOriginal()) as RequestContextModule;
  return {
    ...actual,
    apiFetchInContext: vi.fn(),
    captureApiRequestContext: vi.fn(() => ({ authGeneration: 1, runtimeServerSelection: 's1' })),
  };
});

describe('vanityInviteApi', () => {
  const mockApiFetchInContext = vi.mocked(apiFetchInContext);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('fetchVanityInvite returns parsed status', async () => {
    mockApiFetchInContext.mockResolvedValue({
      ok: true,
      json: async () => ({ slug: 'my-guild', active: true, can_manage: true }),
    } as Response);

    const status = await fetchVanityInvite('srv-1');
    expect(status).toEqual({ slug: 'my-guild', active: true, can_manage: true });
    expect(mockApiFetchInContext).toHaveBeenCalledWith(
      '/api/v1/servers/srv-1/vanity-invite',
      { method: 'GET' },
      expect.anything()
    );
  });

  it('updateVanityInvite sends slug and optional mfa_code and parses cooldown errors', async () => {
    mockApiFetchInContext.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ slug: 'alpha', active: true, can_manage: true }),
    } as Response);

    await updateVanityInvite('srv-1', 'alpha', '654321');
    expect(mockApiFetchInContext).toHaveBeenCalledWith(
      '/api/v1/servers/srv-1/vanity-invite',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug: 'alpha', mfa_code: '654321' }),
      },
      expect.anything()
    );

    mockApiFetchInContext.mockResolvedValueOnce({
      ok: false,
      status: 429,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => ({
        error: 'Cooldown active',
        code: 'vanity_invite_cooldown',
        cooldown_until: '2026-12-20T00:00:00Z',
      }),
    } as Response);

    await expect(updateVanityInvite('srv-1', 'beta')).rejects.toMatchObject({
      name: 'VanityInviteApiError',
      status: 429,
      code: 'vanity_invite_cooldown',
      cooldownUntil: '2026-12-20T00:00:00Z',
      message: 'Cooldown active',
    });
  });

  it('deleteVanityInvite omits body without mfaCode and sends JSON with mfaCode', async () => {
    mockApiFetchInContext.mockResolvedValue({
      ok: true,
      json: async () => ({ slug: null, active: false, can_manage: true }),
    } as Response);

    await deleteVanityInvite('srv-1');
    expect(mockApiFetchInContext).toHaveBeenNthCalledWith(
      1,
      '/api/v1/servers/srv-1/vanity-invite',
      { method: 'DELETE' },
      expect.anything()
    );

    await deleteVanityInvite('srv-1', '999888');
    expect(mockApiFetchInContext).toHaveBeenNthCalledWith(
      2,
      '/api/v1/servers/srv-1/vanity-invite',
      {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mfa_code: '999888' }),
      },
      expect.anything()
    );
  });

  it('vanityInviteStepUpSeed extracts step-up refusals and ignores non-step-up errors', () => {
    const mfaErr = new VanityInviteApiError('MFA required', 403, 'mfa_required', undefined, {
      code: 'mfa_required',
      mfa_required: true,
      methods: ['totp'],
    });
    expect(vanityInviteStepUpSeed(mfaErr)).toMatchObject({ kind: 'mfaRequired' });
    expect(vanityInviteStepUpSeed(new Error('other'))).toBeNull();
  });
});
