import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useDMStore, type DMConversation } from '@/renderer/stores/chat/dmStore';
import { captureApiRequestContext } from '@/renderer/services/system/requestContext';

const mockApiFetch = vi.fn();
vi.mock('@/renderer/services/system/apiClient', () => ({
  apiFetch: (...args: unknown[]) => mockApiFetch(...args),
}));

const conv: DMConversation = {
  id: 'conv-123e4567-e89b-12d3-a456-426614174000',
  isGroup: true,
  isPersonal: false,
  name: 'Team',
  createdBy: 'user-1',
  participants: [{ userId: 'user-1', username: 'alice', role: 'admin' }],
  lastMessage: null,
  unreadCount: 0,
  createdAt: '2026-01-01T00:00:00Z',
};

describe('dmStore.deleteGroupWithStepUp', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useDMStore.setState({ conversations: [conv] });
  });

  it('removes conversation and returns ok on 200 without step-up payload', async () => {
    mockApiFetch.mockResolvedValueOnce({ ok: true, status: 200 });
    const ctx = captureApiRequestContext();

    const result = await useDMStore.getState().deleteGroupWithStepUp(conv.id, undefined, ctx);

    expect(result).toEqual({ kind: 'ok' });
    expect(useDMStore.getState().conversations).toHaveLength(0);
    expect(mockApiFetch).toHaveBeenCalledWith(
      `/api/v1/dm/conversations/${conv.id}`,
      { method: 'DELETE' },
      { context: ctx }
    );
  });

  it('sends mfa_code when provided', async () => {
    mockApiFetch.mockResolvedValueOnce({ ok: true, status: 200 });

    const result = await useDMStore
      .getState()
      .deleteGroupWithStepUp(conv.id, { mfaCode: '123456' });

    expect(result).toEqual({ kind: 'ok' });
    expect(mockApiFetch).toHaveBeenCalledWith(`/api/v1/dm/conversations/${conv.id}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mfa_code: '123456' }),
    });
  });

  it('sends step_up_token when provided', async () => {
    mockApiFetch.mockResolvedValueOnce({ ok: true, status: 200 });

    const result = await useDMStore
      .getState()
      .deleteGroupWithStepUp(conv.id, { stepUpToken: 'tok-xyz' });

    expect(result).toEqual({ kind: 'ok' });
    expect(mockApiFetch).toHaveBeenCalledWith(`/api/v1/dm/conversations/${conv.id}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ step_up_token: 'tok-xyz' }),
    });
  });

  it('returns refused with status and parsed body on non-2xx', async () => {
    mockApiFetch.mockResolvedValueOnce({
      ok: false,
      status: 403,
      json: () => Promise.resolve({ password_required: true }),
    });

    const result = await useDMStore.getState().deleteGroupWithStepUp(conv.id);

    expect(result).toEqual({ kind: 'refused', status: 403, body: { password_required: true } });
    expect(useDMStore.getState().conversations).toHaveLength(1);
  });

  it('maps AbortError to aborted and other errors to transport', async () => {
    const abortErr = Object.assign(new Error('Aborted'), { name: 'AbortError' });
    mockApiFetch.mockRejectedValueOnce(abortErr);
    expect(await useDMStore.getState().deleteGroupWithStepUp(conv.id)).toEqual({ kind: 'aborted' });

    mockApiFetch.mockRejectedValueOnce(new Error('network down'));
    expect(await useDMStore.getState().deleteGroupWithStepUp(conv.id)).toEqual({
      kind: 'transport',
    });
  });
});
