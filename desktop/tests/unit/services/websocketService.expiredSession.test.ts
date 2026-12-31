/**
 * A refused ws-ticket (HTTP 401) must end: either with a fresh token or with a
 * sign-out. Runs the real service, API client, auth store and reset primitives;
 * only the network and the main-process refresh are stubbed.
 */
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useConnectionRecovery } from '@/renderer/hooks/voice/useConnectionRecovery';
import { ConnectionState, WebSocketService } from '@/renderer/services/messaging/websocketService';
import {
  _resetRefreshState,
  configureRefreshFailureReset,
  refreshAccessToken,
} from '@/renderer/services/system/apiClient';
import { gracefulReset, nuclearReset } from '@/renderer/services/system/resetService';
import { resetRuntimeServerBase } from '@/renderer/services/system/runtimeServerBase';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { useMFAChallengeStore } from '@/renderer/stores/auth/mfaChallengeStore';
import { useConnectionStore } from '@/renderer/stores/ui/connectionStore';
import { resetAllStores } from '../../helpers/store-helpers';

const TEN_MINUTES = 10 * 60_000;

describe('WebSocketService with an expired or revoked session', () => {
  const refreshToken = vi.fn();
  const fetchMock = vi.fn();
  let service: WebSocketService;
  let unsubscribe: () => void;

  const ticketRequests = () =>
    fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/auth/ws-ticket')).length;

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

  it('leaves no connection screen behind when the sign-out happens in the grace period', async () => {
    refreshToken.mockResolvedValue({ status: 'refresh_failed', rejected: true });
    const { result } = renderHook(() => useConnectionRecovery(service, async () => {}));

    result.current(ConnectionState.RECONNECTING);
    service.connect('stale-token');
    await vi.advanceTimersByTimeAsync(TEN_MINUTES);

    expect(useAuthStore.getState().accessToken).toBeNull();
    expect(useConnectionStore.getState().phase).toBe('stable');
  });

  it('stays signed in through a failed refresh and connects with the next token', async () => {
    refreshToken.mockResolvedValueOnce({ status: 'refresh_failed' });
    refreshToken.mockResolvedValue({ status: 'ok', accessToken: 'fresh-token' });

    service.connect('stale-token');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(useAuthStore.getState().accessToken).toBe('stale-token');

    await vi.advanceTimersByTimeAsync(60_000);
    expect(useAuthStore.getState().accessToken).toBe('fresh-token');
    const lastTicket = fetchMock.mock.calls.at(-1)?.[1] as RequestInit;
    expect(new Headers(lastTicket.headers).get('Authorization')).toBe('Bearer fresh-token');
  });
});
