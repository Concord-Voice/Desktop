import { renderHook, act, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useChatController } from '@/renderer/hooks/messaging/useChatController';
import { useChatStore } from '@/renderer/stores/chat/chatStore';
import { useUserStore } from '@/renderer/stores/auth/userStore';
import { mockUser, mockMessage } from '../../mocks/fixtures';
import { resetAllStores } from '../../helpers/store-helpers';
import type { ChatContext } from '@/renderer/types/chat';
import { FIXTURE_PW, MINT_PATH } from '../../helpers/stepUpTokenWire';
import { confirmAndSettle, confirmInFlight } from '../../helpers/confirmDelete';

import type * as ApiClientModule from '@/renderer/services/system/apiClient';
// The delete flow's handling of the password step-up exchange (#3509): what a
// mint refusal and a refused token do to the refusal slot, and the
// stale-context guard across the mint round trip.

vi.mock(
  '@/renderer/services/auth/confirmPassword',
  () => import('../../helpers/fakeConfirmPassword')
);
vi.mock('@/renderer/services/messaging/websocketService', () => ({
  getWebSocketService: () => ({ getState: () => 'connected' }),
  ConnectionState: { CONNECTED: 'connected', DISCONNECTED: 'disconnected' },
}));
vi.mock('@/renderer/hooks/messaging/useMessaging', () => ({
  useMessaging: () => ({ sendMessage: vi.fn(), sendDMMessage: vi.fn() }),
}));
vi.mock('@/renderer/services/e2ee/e2eeService', () => ({
  e2eeService: {
    isInitialized: true,
    encryptForChannelWithVersion: vi.fn().mockResolvedValue({
      ciphertext: 'enc-edit',
      keyVersion: 2,
    }),
  },
}));
vi.mock('@/renderer/services/messaging/pinService', () => ({
  pinMessage: vi.fn(),
  unpinMessage: vi.fn(),
}));

const mockApiFetch = vi.fn();
vi.mock('@/renderer/services/system/apiClient', async (importOriginal) => {
  const actual = await importOriginal<typeof ApiClientModule>();
  return { ...actual, apiFetch: (...args: unknown[]) => mockApiFetch(...args) };
});

const channelCtx: ChatContext = { type: 'channel', id: 'channel-1', serverId: 'server-1' };
const otherCtx: ChatContext = { type: 'channel', id: 'channel-2', serverId: 'server-1' };

const PASSWORD_CHALLENGE = {
  error: 'Current password required to keep deleting messages',
  delete_rate_limited: true,
  password_required: true,
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Retry-After': '30' },
  });
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

async function refused(ctx: ChatContext = channelCtx) {
  useChatStore.getState().addMessage(ctx.id, { ...mockMessage, id: 'm1', channel_id: ctx.id });
  mockApiFetch.mockResolvedValueOnce(json(403, PASSWORD_CHALLENGE));
  const hook = renderHook(({ c }) => useChatController(c), { initialProps: { c: ctx } });
  await act(async () => {
    await hook.result.current.deleteMessage('m1');
  });
  await waitFor(() => expect(hook.result.current.deleteRefusal?.view.view).toBe('password'));
  return hook;
}

describe('useChatController password step-up token (#3509)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApiFetch.mockReset();
    resetAllStores();
    useUserStore.setState({ user: mockUser });
  });

  it('a mint refusal lands on the password field and the route is not retried', async () => {
    const hook = await refused();
    mockApiFetch.mockResolvedValueOnce(json(403, { error: 'Invalid password' }));

    const outcome = await confirmAndSettle(hook, { currentPassword: FIXTURE_PW });

    await waitFor(() =>
      expect(hook.result.current.deleteRefusal?.view).toEqual({
        view: 'password',
        error: 'That password is not correct.',
      })
    );
    expect(outcome).toEqual({ kind: 'refusal', refusal: { kind: 'invalidPassword' } });
    expect(mockApiFetch.mock.calls.map((c) => c[0])).toEqual(['/api/v1/messages/m1', MINT_PATH]);
  });

  // FE1: no typing answers it, so the slot ends Close-only with the lockout's words.
  it('the account lockout ends the challenge with its words, and no typing answers it', async () => {
    const hook = await refused();
    mockApiFetch.mockResolvedValueOnce(json(423, { error_code: 'account_locked' }));

    const outcome = await confirmAndSettle(hook, { currentPassword: FIXTURE_PW });

    await waitFor(() =>
      expect(hook.result.current.deleteRefusal?.view).toEqual({
        view: 'failed',
        message: 'Too many attempts. Try again in 30 seconds.',
      })
    );
    expect(outcome).toEqual({ kind: 'answered' });
  });

  // The server's own text no longer reaches the view: the hook words the reply
  // from the marked refusal in the outcome, so the view stays bare.
  it('a refused token re-prompts with a bare password view and a marked refusal', async () => {
    const hook = await refused();
    mockApiFetch.mockResolvedValueOnce(json(200, { step_up_token: 'stale', expires_in: 60 }));
    mockApiFetch.mockResolvedValueOnce(
      json(403, {
        ...PASSWORD_CHALLENGE,
        error: 'Your confirmation expired. Enter your password again.',
        step_up_token_invalid: true,
      })
    );

    const outcome = await confirmAndSettle(hook, { currentPassword: FIXTURE_PW });

    await waitFor(() =>
      expect(hook.result.current.deleteRefusal?.view).toEqual({ view: 'password' })
    );
    expect(outcome).toEqual({
      kind: 'refusal',
      refusal: { kind: 'passwordRequired', tokenExpired: true },
    });
  });

  it('a minted token, not the password, is what the delete route receives', async () => {
    const hook = await refused();
    mockApiFetch.mockResolvedValueOnce(json(200, { step_up_token: 'fresh', expires_in: 60 }));
    mockApiFetch.mockResolvedValueOnce(json(200, {}));

    const outcome = await confirmAndSettle(hook, { currentPassword: FIXTURE_PW });

    expect(outcome).toEqual({ kind: 'success' });
    const init = mockApiFetch.mock.calls[2][1] as RequestInit;
    expect(JSON.parse(init.body as string)).toEqual({ step_up_token: 'fresh' });
    expect(init.body).not.toContain(FIXTURE_PW);
  });

  it('a mint refusal that lands after the chat changed is discarded', async () => {
    const hook = await refused();
    const mint = deferred<Response>();
    mockApiFetch.mockReturnValueOnce(mint.promise);

    const pending = confirmInFlight(hook, { currentPassword: FIXTURE_PW });
    hook.rerender({ c: otherCtx });
    await act(async () => {
      mint.resolve(json(403, { error: 'Invalid password' }));
      await mint.promise;
      await pending;
    });

    expect(hook.result.current.deleteRefusal).toBeNull();
    expect(mockApiFetch).toHaveBeenCalledTimes(2);
  });
});

describe('useChatController post-grace edit step-up', () => {
  const dmCtx: ChatContext = { type: 'dm', id: 'dm-1' };

  beforeEach(() => {
    vi.clearAllMocks();
    mockApiFetch.mockReset();
    resetAllStores();
    useUserStore.setState({ user: mockUser });
  });

  it('mints a messages.edit token on channel edit refusal and retries PATCH with step_up_token', async () => {
    useChatStore.getState().addMessage(channelCtx.id, {
      ...mockMessage,
      id: 'm1',
      channel_id: channelCtx.id,
    });
    mockApiFetch
      .mockResolvedValueOnce(json(403, PASSWORD_CHALLENGE))
      .mockResolvedValueOnce(json(200, { step_up_token: 'edit-tok', expires_in: 60 }))
      .mockResolvedValueOnce(
        json(200, { message: { content: 'enc-edit', edited_at: '2026-01-01T00:00:00Z' } })
      );

    const hook = renderHook(({ c }) => useChatController(c), { initialProps: { c: channelCtx } });
    await act(async () => {
      await hook.result.current.editMessage('m1', 'edited text');
    });
    expect(hook.result.current.deleteRefusal).toMatchObject({
      messageId: 'm1',
      action: 'edit',
      purpose: 'messages.edit',
      view: { view: 'password' },
    });

    const outcome = await confirmAndSettle(hook, { currentPassword: FIXTURE_PW });
    expect(outcome).toEqual({ kind: 'success' });
    expect(hook.result.current.deleteRefusal).toBeNull();

    const mintCall = mockApiFetch.mock.calls.find((call) => call[0] === MINT_PATH);
    expect(JSON.parse((mintCall?.[1] as RequestInit).body as string)).toMatchObject({
      purpose: 'messages.edit',
    });
    const retryInit = mockApiFetch.mock.calls[2][1] as RequestInit;
    expect(mockApiFetch.mock.calls[2][0]).toBe('/api/v1/messages/m1');
    expect(JSON.parse(retryInit.body as string)).toMatchObject({ step_up_token: 'edit-tok' });
    expect(retryInit.body).not.toContain(FIXTURE_PW);
  });

  it('retries DM edit with mfa_code using dm.message_edit purpose', async () => {
    useChatStore.getState().addMessage(dmCtx.id, {
      ...mockMessage,
      id: 'm1',
      channel_id: dmCtx.id,
    });
    mockApiFetch
      .mockResolvedValueOnce(
        json(403, { delete_rate_limited: true, mfa_required: true, methods: ['totp'] })
      )
      .mockResolvedValueOnce(
        json(200, { message: { content: 'enc-edit', edited_at: '2026-01-01T00:00:00Z' } })
      );

    const hook = renderHook(({ c }) => useChatController(c), { initialProps: { c: dmCtx } });
    await act(async () => {
      await hook.result.current.editMessage('m1', 'edited dm');
    });
    expect(hook.result.current.deleteRefusal).toMatchObject({
      messageId: 'm1',
      action: 'edit',
      purpose: 'dm.message_edit',
      view: { view: 'confirm', methods: ['totp'] },
    });

    const outcome = await confirmAndSettle(hook, { mfaCode: '123456' });
    expect(outcome).toEqual({ kind: 'success' });
    expect(mockApiFetch.mock.calls[1][0]).toBe('/api/v1/dm/conversations/dm-1/messages/m1');
    expect(JSON.parse((mockApiFetch.mock.calls[1][1] as RequestInit).body as string)).toMatchObject(
      { mfa_code: '123456' }
    );
  });

  it('keeps password refusal on invalid mint password and clears slot on dismiss', async () => {
    useChatStore.getState().addMessage(channelCtx.id, {
      ...mockMessage,
      id: 'm1',
      channel_id: channelCtx.id,
    });
    mockApiFetch
      .mockResolvedValueOnce(json(403, PASSWORD_CHALLENGE))
      .mockResolvedValueOnce(json(403, { error: 'Invalid password' }));

    const hook = renderHook(({ c }) => useChatController(c), { initialProps: { c: channelCtx } });
    await act(async () => {
      await hook.result.current.editMessage('m1', 'edited text');
    });
    const outcome = await confirmAndSettle(hook, { currentPassword: FIXTURE_PW });
    expect(outcome).toEqual({ kind: 'refusal', refusal: { kind: 'invalidPassword' } });
    expect(mockApiFetch).toHaveBeenCalledTimes(2);

    act(() => hook.result.current.dismissDeleteRefusal());
    expect(hook.result.current.deleteRefusal).toBeNull();
  });
});
