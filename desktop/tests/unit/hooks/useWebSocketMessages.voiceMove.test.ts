/**
 * useWebSocketMessages.voiceMove.test.ts — #487 Scope B/P4 handler coverage.
 *
 * Covers the two directed voice WS handlers:
 *   - voice_move → voiceService.joinChannel(to_channel_id), with no leave first
 *   - channel_access_revoked → removeChannel + clearMessages + invalidateChannelKey
 *     (+ leaveRevokedChannel only when currently in that voice channel)
 *
 * Per internal-reference: resetAllStores() in beforeEach; behavior-not-
 * implementation. We do NOT test schema-rejection in-handler bails — those are
 * covered at the dispatch boundary (websocketService.dispatch.test.ts).
 */

import { vi, describe, it, expect, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useChatStore } from '@/renderer/stores/chat/chatStore';
import { useChannelStore } from '@/renderer/stores/chat/channelStore';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { useUserStore } from '@/renderer/stores/auth/userStore';
import { useVoiceStore } from '@/renderer/stores/voice/voiceStore';
import { resetAllStores } from '../../helpers/store-helpers';
import { mockChannel } from '../../mocks/fixtures';

// ── Mocks ────────────────────────────────────────────────────────────────

const mockLeaveChannel = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
const mockLeaveRevokedChannel = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
const mockJoinChannel = vi.fn<(channelId: string) => Promise<void>>().mockResolvedValue(undefined);
const mockIsLeaving = vi.fn<() => boolean>().mockReturnValue(false);
vi.mock('@/renderer/services/voice/voiceService', () => ({
  voiceService: {
    isLeaving: () => mockIsLeaving(),
    leaveChannel: (...args: unknown[]) => mockLeaveChannel(...(args as [])),
    leaveRevokedChannel: () => mockLeaveRevokedChannel(),
    joinChannel: (channelId: string) => mockJoinChannel(channelId),
  },
}));

const mockInvalidateChannelKey = vi.fn();
const mockRevokeChannelAccess = vi.fn();
vi.mock('@/renderer/services/e2ee/e2eeService', () => ({
  e2eeService: {
    decryptMessage: vi.fn((content: string) => Promise.resolve(content)),
    hasKey: vi.fn().mockReturnValue(false),
    invalidateChannelKey: (...args: unknown[]) => mockInvalidateChannelKey(...args),
    revokeChannelAccess: (...args: unknown[]) => mockRevokeChannelAccess(...args),
    isInitialized: false,
    processPendingKeyRequests: vi.fn(),
  },
}));

vi.mock('@/renderer/services/system/ttsService', () => ({ speak: vi.fn() }));
vi.mock('@/renderer/services/system/preferencesSync', () => ({
  preferencesSyncService: { fetchAndApply: vi.fn() },
}));
vi.mock('@/renderer/services/system/savedGifsSync', () => ({
  savedGifsSyncService: { fetchAndApply: vi.fn() },
}));
vi.mock('@/renderer/services/system/apiClient', () => ({
  apiFetch: vi
    .fn()
    .mockResolvedValue({ ok: true, json: () => Promise.resolve({ participants: [] }) }),
}));
vi.mock('@/renderer/services/system/notificationSoundService', () => ({
  notificationSoundService: {
    play: vi.fn(),
    playLoop: vi.fn(),
    stopLoop: vi.fn(),
    stopAllLoops: vi.fn(),
    isLooping: vi.fn().mockReturnValue(false),
    init: vi.fn(),
  },
}));

import { useWebSocketMessages } from '@/renderer/hooks/messaging/useWebSocketMessages';
import { createMockWsService } from '../../helpers/wsServiceMock';

// ── Mock wsService that captures handlers ──────────────────────────────────

const UUID_FROM = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const UUID_TO = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const UUID_SERVER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const UUID_USER = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const REVOKE_CHANNEL = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

beforeEach(() => {
  resetAllStores();
  mockLeaveChannel.mockClear().mockResolvedValue(undefined);
  mockLeaveRevokedChannel.mockClear();
  mockJoinChannel.mockClear().mockResolvedValue(undefined);
  mockIsLeaving.mockClear().mockReturnValue(false);
  mockInvalidateChannelKey.mockClear();
  mockRevokeChannelAccess.mockClear();
  useAuthStore.getState().setAccessToken('mock-token');
  useUserStore.setState({ user: { id: UUID_USER, username: 'me' } as never });
  useChannelStore.getState().addChannel(mockChannel);
  useChatStore.setState({ isConnected: true });
});

describe('useWebSocketMessages — voice_move handler (#487)', () => {
  it('registers a voice_move handler on mount', () => {
    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));
    expect(ws.handlers.get('voice_move')).toBeDefined();
  });

  async function sendVoiceMove() {
    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));
    const handler = ws.handlers.get('voice_move');
    expect(handler).toBeDefined();

    await act(async () => {
      handler?.({
        type: 'voice_move',
        data: {
          user_id: UUID_USER,
          from_channel_id: UUID_FROM,
          to_channel_id: UUID_TO,
          server_id: UUID_SERVER,
        },
      });
      // Allow a rejected join to reach its handler.
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  const beInChannel = (channelId: string) =>
    useVoiceStore.setState({
      activeChannelId: channelId,
      activeChannelName: 'voice',
      activeServerId: UUID_SERVER,
      connectionState: 'connected',
    });

  it('joins the target on voice_move and does not leave first', async () => {
    beInChannel(UUID_FROM);
    await sendVoiceMove();

    expect(mockJoinChannel).toHaveBeenCalledExactlyOnceWith(UUID_TO);
    expect(mockLeaveChannel).not.toHaveBeenCalled();
  });

  it('does not throw when the join rejects (error is logged)', async () => {
    beInChannel(UUID_FROM);
    mockJoinChannel.mockRejectedValueOnce(new Error('boom'));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await sendVoiceMove();

      expect(errSpy).toHaveBeenCalledWith('[WebSocket] voice_move handling failed:', 'boom');
    } finally {
      errSpy.mockRestore();
    }
  });

  it("logs 'voice_move_failed' when the rejection is not an Error", async () => {
    beInChannel(UUID_FROM);
    mockJoinChannel.mockRejectedValueOnce('boom');
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await sendVoiceMove();

      expect(errSpy).toHaveBeenCalledWith(
        '[WebSocket] voice_move handling failed:',
        'voice_move_failed'
      );
    } finally {
      errSpy.mockRestore();
    }
  });

  it('ignores voice_move when the user is in no call', async () => {
    await sendVoiceMove();

    expect(mockJoinChannel).not.toHaveBeenCalled();
  });

  it('ignores voice_move when the user is in a different channel', async () => {
    beInChannel(REVOKE_CHANNEL);

    await sendVoiceMove();

    expect(mockJoinChannel).not.toHaveBeenCalled();
  });

  it('ignores voice_move while a leave is in progress', async () => {
    beInChannel(UUID_FROM);
    mockIsLeaving.mockReturnValue(true);

    await sendVoiceMove();

    expect(mockJoinChannel).not.toHaveBeenCalled();
  });

  it('ignores voice_move targeting another user', async () => {
    beInChannel(UUID_FROM);
    useUserStore.setState({
      user: { id: '99999999-9999-4999-8999-999999999999', username: 'other' } as never,
    });

    await sendVoiceMove();

    expect(mockJoinChannel).not.toHaveBeenCalled();
  });

  it('ignores voice_move when voice connectionState is disconnected', async () => {
    beInChannel(UUID_FROM);
    useVoiceStore.setState({ connectionState: 'disconnected' });

    await sendVoiceMove();

    expect(mockJoinChannel).not.toHaveBeenCalled();
  });
});

describe('useWebSocketMessages — channel_access_revoked handler (#487 P4)', () => {
  it('registers a channel_access_revoked handler on mount', () => {
    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));
    expect(ws.handlers.get('channel_access_revoked')).toBeDefined();
  });

  it('removes the channel, purges its messages, and invalidates the key', () => {
    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));
    const handler = ws.handlers.get('channel_access_revoked');

    // Seed a channel + a cached message for it.
    useChannelStore.getState().addChannel({ ...mockChannel, id: REVOKE_CHANNEL });
    useChatStore.getState().addMessage(REVOKE_CHANNEL, {
      id: 'msg-revoke-1',
      channel_id: REVOKE_CHANNEL,
      user_id: 'user-1',
      content: 'secret',
      username: 'u',
      status: 'delivered',
      created_at: '2025-01-01T12:00:00Z',
      updated_at: '2025-01-01T12:00:00Z',
    });
    expect(useChannelStore.getState().channels.some((c) => c.id === REVOKE_CHANNEL)).toBe(true);
    expect(useChatStore.getState().messagesByChannel.get(REVOKE_CHANNEL)).toBeDefined();

    act(() => {
      handler?.({
        type: 'channel_access_revoked',
        data: { channel_id: REVOKE_CHANNEL, server_id: UUID_SERVER, reason: 'temp_access_revoked' },
      });
    });

    expect(useChannelStore.getState().channels.some((c) => c.id === REVOKE_CHANNEL)).toBe(false);
    expect(useChatStore.getState().messagesByChannel.get(REVOKE_CHANNEL)).toBeUndefined();
    expect(mockRevokeChannelAccess).toHaveBeenCalledTimes(1);
    expect(mockRevokeChannelAccess).toHaveBeenCalledWith(REVOKE_CHANNEL);
  });

  it('leaves voice when currently in the revoked channel', () => {
    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));
    const handler = ws.handlers.get('channel_access_revoked');

    useVoiceStore.getState().setActiveChannel(REVOKE_CHANNEL, 'voice', UUID_SERVER);

    act(() => {
      handler?.({
        type: 'channel_access_revoked',
        data: { channel_id: REVOKE_CHANNEL, server_id: UUID_SERVER, reason: 'temp_access_revoked' },
      });
    });

    expect(mockLeaveRevokedChannel).toHaveBeenCalledTimes(1);
  });

  it('does NOT leave voice when in a different channel', () => {
    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));
    const handler = ws.handlers.get('channel_access_revoked');

    useVoiceStore.getState().setActiveChannel(UUID_TO, 'other-voice', UUID_SERVER);

    act(() => {
      handler?.({
        type: 'channel_access_revoked',
        data: { channel_id: REVOKE_CHANNEL, server_id: UUID_SERVER, reason: 'temp_access_revoked' },
      });
    });

    expect(mockLeaveRevokedChannel).not.toHaveBeenCalled();
  });
});
