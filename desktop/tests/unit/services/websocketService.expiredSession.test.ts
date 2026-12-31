/**
 * A refused ws-ticket (HTTP 401) must end: either with a fresh token or with a
 * sign-out. Runs the real service, API client, auth store and reset primitives;
 * only the network and the main-process refresh are stubbed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocketService } from '@/renderer/services/messaging/websocketService';
import {
  _resetRefreshState,
  apiFetch,
  configureRefreshFailureReset,
  refreshAccessToken,
} from '@/renderer/services/system/apiClient';
import { holdForCredentialChange } from '@/renderer/services/system/credentialChangeHold';
import { gracefulReset, nuclearReset } from '@/renderer/services/system/resetService';
import { resetRuntimeServerBase } from '@/renderer/services/system/runtimeServerBase';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { useMFAChallengeStore } from '@/renderer/stores/auth/mfaChallengeStore';
import { resetAllStores } from '../../helpers/store-helpers';

const TEN_MINUTES = 10 * 60_000;

describe('WebSocketService with an expired or revoked session', () => {
  const refreshToken = vi.fn();
  const fetchMock = vi.fn();
  let service: WebSocketService;
  let unsubscribe: () => void;

  const ticketRequests = () =>
    fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/auth/ws-ticket')).length;

  /** What a refresh does to the store: a new token in the same auth generation. */
  const rotateTo = (token: string) => {
    const { authGeneration, sessionId } = useAuthStore.getState();
    useAuthStore.getState().rotateAuthCredentials(authGeneration, token, sessionId);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    resetAllStores();
    resetRuntimeServerBase();
    _resetRefreshState();
    refreshToken.mockReset();
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => new Response('{}', { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    configureRefreshFailureReset({ gracefulReset, nuclearReset });
    globalThis.electron = { refreshToken } as unknown as NonNullable<typeof globalThis.electron>;

    useAuthStore.getState().setAccessToken('stale-token');
    useAuthStore.getState().setSessionId('session-1');
    useAuthStore.getState().setRememberMe(true);
    service = new WebSocketService('ws://localhost:8080/api/v1/ws');
    // What useWebSocket does when the token changes.
    unsubscribe = useAuthStore.subscribe((state, previous) => {
      if (state.accessToken === previous.accessToken) return;
      if (state.accessToken) service.connect(state.accessToken);
      else service.disconnect();
    });
  });

  afterEach(() => {
    unsubscribe();
    service.disconnect();
    globalThis.electron = undefined;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it.each([
    ['the server refuses the refresh token', { status: 'refresh_failed', rejected: true }],
    ['no refresh token is left', { status: 'no_token' }],
  ])('signs out and stops asking for tickets when %s', async (_name, result) => {
    refreshToken.mockResolvedValue(result);

    service.connect('stale-token');
    await vi.advanceTimersByTimeAsync(TEN_MINUTES);

    expect(useAuthStore.getState().accessToken).toBeNull();
    expect(ticketRequests()).toBe(1);
  });

  it('signs out when another caller already had the refresh refused', async () => {
    refreshToken.mockResolvedValue({ status: 'refresh_failed', rejected: true });
    await refreshAccessToken();

    service.connect('stale-token');
    await vi.advanceTimersByTimeAsync(TEN_MINUTES);

    expect(useAuthStore.getState().accessToken).toBeNull();
    expect(refreshToken).toHaveBeenCalledOnce();
  });

  it('signs out when the user cancels the challenge the refresh asks for', async () => {
    refreshToken.mockResolvedValue({
      status: 'mfa_required',
      mfaChallengeToken: 'challenge',
      mfaMethods: ['totp'],
    });

    service.connect('stale-token');
    await vi.advanceTimersByTimeAsync(TEN_MINUTES);
    // One prompt, and no requests behind it while it waits.
    expect(refreshToken).toHaveBeenCalledOnce();
    expect(ticketRequests()).toBe(1);

    useMFAChallengeStore.getState().clearChallenge();
    await vi.advanceTimersByTimeAsync(TEN_MINUTES);
    expect(useAuthStore.getState().accessToken).toBeNull();
    expect(ticketRequests()).toBe(1);
  });

  it('clears the stored tokens too when the user did not ask to be remembered', async () => {
    useAuthStore.getState().setRememberMe(false);
    const clearTokens = vi.fn();
    Object.assign(globalThis.electron as object, { clearTokens });
    refreshToken.mockResolvedValue({ status: 'refresh_failed', rejected: true });

    service.connect('stale-token');
    await vi.advanceTimersByTimeAsync(TEN_MINUTES);

    expect(useAuthStore.getState().accessToken).toBeNull();
    expect(clearTokens).toHaveBeenCalled();
    expect(ticketRequests()).toBe(1);
  });

  it('does not refresh when the token rotated while the ticket request was out', async () => {
    let respond: (res: Response) => void = () => {};
    fetchMock.mockReturnValueOnce(new Promise<Response>((resolve) => (respond = resolve)));
    unsubscribe();
    service.connect('stale-token');
    await vi.advanceTimersByTimeAsync(0);

    rotateTo('fresh-token');
    respond(new Response('{}', { status: 401 }));
    await vi.advanceTimersByTimeAsync(0);

    expect(refreshToken).not.toHaveBeenCalled();
    expect(useAuthStore.getState().accessToken).toBe('fresh-token');
  });

  it('keeps the next account signed in when the last one has its refresh refused', async () => {
    let refuse: (result: object) => void = () => {};
    refreshToken.mockReturnValueOnce(new Promise((resolve) => (refuse = resolve)));
    unsubscribe();
    service.connect('stale-token');
    await vi.advanceTimersByTimeAsync(0);
    expect(refreshToken).toHaveBeenCalledOnce();

    useAuthStore.getState().beginAuthLifecycle('other-account', 'session-2');
    refuse({ status: 'refresh_failed', rejected: true });
    await vi.advanceTimersByTimeAsync(0);

    expect(useAuthStore.getState().accessToken).toBe('other-account');
  });

  it('forgets a refusal once the main process has renewed the token itself', async () => {
    refreshToken.mockResolvedValueOnce({ status: 'refresh_failed', rejected: true });
    await refreshAccessToken();
    rotateTo('pushed-token');

    refreshToken.mockResolvedValue({ status: 'refresh_failed' });
    await vi.advanceTimersByTimeAsync(TEN_MINUTES);

    expect(ticketRequests()).toBeGreaterThan(1);
    expect(useAuthStore.getState().accessToken).toBe('pushed-token');
  });

  it('waits for a password or email change before it acts on a refused ticket', async () => {
    refreshToken.mockResolvedValue({ status: 'refresh_failed', rejected: true });
    const release = holdForCredentialChange();

    service.connect('stale-token');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(refreshToken).not.toHaveBeenCalled();
    expect(useAuthStore.getState().accessToken).toBe('stale-token');

    release();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(useAuthStore.getState().accessToken).toBeNull();
  });

  it('does not sign out when a change starts while the refresh is out', async () => {
    let refuse: (result: object) => void = () => {};
    refreshToken.mockReturnValueOnce(new Promise((resolve) => (refuse = resolve)));
    service.connect('stale-token');
    await vi.advanceTimersByTimeAsync(0);

    const release = holdForCredentialChange();
    refuse({ status: 'refresh_failed', rejected: true });
    await vi.advanceTimersByTimeAsync(0);
    release();

    expect(useAuthStore.getState().accessToken).toBe('stale-token');
  });

  it('holds only for the session that started the change', async () => {
    refreshToken.mockResolvedValue({ status: 'refresh_failed', rejected: true });
    const release = holdForCredentialChange(); // the request does not settle in time

    useAuthStore.getState().beginAuthLifecycle('other-account', 'session-2');
    await vi.advanceTimersByTimeAsync(TEN_MINUTES);
    release();

    expect(useAuthStore.getState().accessToken).toBeNull();
  });

  it('leaves the next API request its own refresh after a failed one', async () => {
    refreshToken.mockResolvedValueOnce({ status: 'refresh_failed' });
    refreshToken.mockResolvedValue({ status: 'ok', accessToken: 'fresh-token' });
    fetchMock.mockImplementation(
      async (_url, init: RequestInit) =>
        new Response('{}', {
          status:
            new Headers(init.headers).get('Authorization') === 'Bearer fresh-token' ? 200 : 401,
        })
    );
    service.connect('stale-token');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(refreshToken).toHaveBeenCalledOnce();

    const response = await apiFetch('/api/v1/channels/1/messages');

    expect(response.status).toBe(200);
    expect(useAuthStore.getState().accessToken).toBe('fresh-token');
  });

  it('accepts a refresh that continues from a session main pushed meanwhile', async () => {
    let answer: (result: object) => void = () => {};
    refreshToken.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    service.connect('stale-token');
    await vi.advanceTimersByTimeAsync(0);

    const { authGeneration, rotateAuthCredentials } = useAuthStore.getState();
    rotateAuthCredentials(authGeneration, 'pushed-token', 'session-2');
    answer({
      status: 'ok',
      accessToken: 'newest-token',
      sessionId: 'session-3',
      previousSessionId: 'session-2',
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(useAuthStore.getState()).toMatchObject({
      accessToken: 'newest-token',
      sessionId: 'session-3',
    });
  });

  it('stays signed in through a failed refresh and connects with the next token', async () => {
    refreshToken.mockResolvedValueOnce({ status: 'refresh_failed' });
    refreshToken.mockResolvedValue({ status: 'ok', accessToken: 'fresh-token' });
    fetchMock.mockImplementation(async (_url, init: RequestInit) =>
      new Headers(init.headers).get('Authorization') === 'Bearer fresh-token'
        ? Response.json({ ticket: 'ticket-1' })
        : new Response('{}', { status: 401 })
    );
    const socket = vi.fn(function (this: object) {
      Object.assign(this, { close: vi.fn(), send: vi.fn(), readyState: 0 });
    });
    vi.stubGlobal('WebSocket', socket);

    service.connect('stale-token');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(useAuthStore.getState().accessToken).toBe('stale-token');

    await vi.advanceTimersByTimeAsync(60_000);
    expect(useAuthStore.getState().accessToken).toBe('fresh-token');
    expect(refreshToken).toHaveBeenCalledTimes(2);
    expect(String((socket.mock.calls[0] as unknown[])[0])).toContain('ticket=ticket-1');
  });
});
