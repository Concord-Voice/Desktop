import { beforeEach, describe, expect, it, vi } from 'vitest';
import { formatCommunityInviteCode, formatFriendCode } from '../../../src/shared/serviceCodes';

const apiFetchMock = vi.fn();

vi.mock('../../../src/renderer/services/system/apiClient', () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
  safeJson: async (res: Response) => res.json(),
}));

import { useInviteStore } from '../../../src/renderer/stores/chat/inviteStore';
import { useFriendStore } from '../../../src/renderer/stores/chat/friendStore';

const UUID_A = '11111111-2222-4333-8444-555555555555';
const STRUCTURED_INVITE = formatCommunityInviteCode(UUID_A, 'my-guild')!;
const STRUCTURED_FRIEND = formatFriendCode(UUID_A, 'AbCd2345')!;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('service-bound invite & friend stores (Self-Hosted#114)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useInviteStore.getState().clearInvites();
  });

  it('uses POST /api/v1/invites/preview with JSON body for structured invites', async () => {
    apiFetchMock.mockResolvedValueOnce(
      jsonResponse({ valid: true, server_name: 'Ops', member_count: 5 })
    );

    const info = await useInviteStore.getState().getInviteInfo(STRUCTURED_INVITE);
    expect(info?.valid).toBe(true);
    expect(apiFetchMock).toHaveBeenCalledTimes(1);
    expect(apiFetchMock).toHaveBeenCalledWith('/api/v1/invites/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: STRUCTURED_INVITE }),
    });
  });

  it('falls back to legacy GET /api/v1/invites/:code on 404/405 for bare codes only', async () => {
    apiFetchMock
      .mockResolvedValueOnce(jsonResponse({ error: 'Not Found' }, 404))
      .mockResolvedValueOnce(jsonResponse({ valid: true, server_name: 'Legacy', member_count: 2 }));

    const info = await useInviteStore.getState().getInviteInfo('AbCd2345');
    expect(info?.server_name).toBe('Legacy');
    expect(apiFetchMock).toHaveBeenNthCalledWith(1, '/api/v1/invites/preview', expect.any(Object));
    expect(apiFetchMock).toHaveBeenNthCalledWith(2, '/api/v1/invites/AbCd2345');

    apiFetchMock.mockReset();
    apiFetchMock.mockResolvedValueOnce(jsonResponse({ error: 'Not Found' }, 404));
    const structured = await useInviteStore.getState().getInviteInfo(STRUCTURED_INVITE);
    expect(structured).toBeNull();
    expect(apiFetchMock).toHaveBeenCalledTimes(1);

    // Unknown future structured prefix (cvxx1.) must never fall back to URL-path GET.
    apiFetchMock.mockReset();
    apiFetchMock.mockResolvedValueOnce(jsonResponse({ error: 'Not Found' }, 404));
    const unknown = await useInviteStore.getState().getInviteInfo(`cvxx1.${UUID_A}.AbCd2345`);
    expect(unknown).toBeNull();
    expect(apiFetchMock).toHaveBeenCalledTimes(1);
  });

  it('uses POST body endpoints for friend code preview/claim and never falls back for structured codes', async () => {
    apiFetchMock.mockResolvedValueOnce(
      jsonResponse({ valid: true, user_id: 'u1', username: 'alice' })
    );
    const preview = await useFriendStore.getState().previewFriendCode(STRUCTURED_FRIEND);
    expect(preview).toEqual({
      valid: true,
      userId: 'u1',
      username: 'alice',
      displayName: undefined,
      avatarUrl: undefined,
    });
    expect(apiFetchMock).toHaveBeenCalledWith('/api/v1/friends/codes/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: STRUCTURED_FRIEND }),
    });

    apiFetchMock.mockReset();
    apiFetchMock.mockResolvedValueOnce(jsonResponse({ error: 'Method Not Allowed' }, 405));
    await expect(useFriendStore.getState().claimFriendCode(STRUCTURED_FRIEND)).rejects.toThrow(
      'Method Not Allowed'
    );
    expect(apiFetchMock).toHaveBeenCalledTimes(1);
    expect(apiFetchMock).toHaveBeenCalledWith('/api/v1/friends/codes/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: STRUCTURED_FRIEND }),
    });
  });

  it('falls back to legacy path routes on 404/405 for bare friend codes', async () => {
    apiFetchMock
      .mockResolvedValueOnce(jsonResponse({ error: 'Not Found' }, 404))
      .mockResolvedValueOnce(jsonResponse({ valid: true, user_id: 'u2', username: 'bob' }));

    const preview = await useFriendStore.getState().previewFriendCode('AbCd2345');
    expect(preview.username).toBe('bob');
    expect(apiFetchMock).toHaveBeenNthCalledWith(
      1,
      '/api/v1/friends/codes/preview',
      expect.any(Object)
    );
    expect(apiFetchMock).toHaveBeenNthCalledWith(2, '/api/v1/friends/codes/AbCd2345');

    apiFetchMock.mockReset();
    apiFetchMock
      .mockResolvedValueOnce(jsonResponse({ error: 'Not Found' }, 404))
      .mockResolvedValueOnce(
        jsonResponse({
          status: 'accepted',
          friendship_id: 'f1',
          user: { user_id: 'u2', username: 'bob' },
        })
      );

    const claim = await useFriendStore.getState().claimFriendCode('AbCd2345');
    expect(claim.status).toBe('accepted');
    expect(apiFetchMock).toHaveBeenNthCalledWith(
      1,
      '/api/v1/friends/codes/claim',
      expect.any(Object)
    );
    expect(apiFetchMock).toHaveBeenNthCalledWith(2, '/api/v1/friends/codes/AbCd2345/claim', {
      method: 'POST',
    });
  });

  it('rejects a community invite passed to friendStore before any apiFetch', async () => {
    await expect(useFriendStore.getState().previewFriendCode(STRUCTURED_INVITE)).rejects.toThrow(
      'Invalid friend code'
    );
    await expect(useFriendStore.getState().claimFriendCode(STRUCTURED_INVITE)).rejects.toThrow(
      'Invalid friend code'
    );
    expect(apiFetchMock).not.toHaveBeenCalled();
  });
});
