import { vi, describe, it, expect, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useChatStore } from '@/renderer/stores/chat/chatStore';
import { useChannelStore } from '@/renderer/stores/chat/channelStore';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { useUserStore } from '@/renderer/stores/auth/userStore';
import { useClientConfigStore } from '@/renderer/stores/ui/clientConfigStore';
import { getNegotiatedReactions } from '@/renderer/services/messaging/reactionService';
import { deferred } from '../../helpers/deferred';
import { resetAllStores } from '../../helpers/store-helpers';
import { mockChannel, mockMessage } from '../../mocks/fixtures';

vi.mock('@/renderer/services/messaging/reactionService', () => ({
  getNegotiatedReactions: vi.fn(),
}));

vi.mock('@/renderer/services/e2ee/e2eeService', () => ({
  e2eeService: {
    decryptMessage: vi.fn((content: string) => Promise.resolve(content)),
    hasKey: vi.fn().mockReturnValue(false),
    invalidateChannelKey: vi.fn(),
    revokeChannelAccess: vi.fn(),
  },
}));

vi.mock('@/renderer/services/system/ttsService', () => ({ speak: vi.fn() }));
vi.mock('@/renderer/services/system/preferencesSync', () => ({
  preferencesSyncService: { fetchAndApply: vi.fn() },
}));
vi.mock('@/renderer/services/system/apiClient', () => ({
  apiFetch: vi.fn().mockResolvedValue({
    ok: true,
    json: () => Promise.resolve({ participants: [] }),
  }),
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

beforeEach(() => {
  resetAllStores();
  useAuthStore.getState().setAccessToken('mock-token');
  useChannelStore.getState().addChannel(mockChannel);
  useChatStore.setState({ isConnected: true });
  useUserStore.setState({
    user: { id: 'user-1', username: 'testuser', email: 'test@test.com' } as never,
  });
});

describe('useWebSocketMessages — reaction handlers', () => {
  it('registers message_reaction_added handler', () => {
    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));
    expect(ws.handlers.has('message_reaction_added')).toBe(true);
  });

  it('registers message_reaction_removed handler', () => {
    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));
    expect(ws.handlers.has('message_reaction_removed')).toBe(true);
  });

  it('adds reaction to message on message_reaction_added', () => {
    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));

    // Seed a message in the store
    useChatStore.getState().addMessage('channel-1', { ...mockMessage, reactions: [] });

    const handler = ws.handlers.get('message_reaction_added')!;
    act(() => {
      handler({
        type: 'message_reaction_added',
        data: {
          channel_id: 'channel-1',
          message_id: 'msg-1',
          emoji: '👍',
          user_id: 'user-1',
          reaction_summary: {
            emoji: '👍',
            count: 1,
            users: [{ user_id: 'user-1', username: 'testuser' }],
            me: false, // server sends generic me flag; handler recalculates
          },
        },
      });
    });

    const messages = useChatStore.getState().messagesByChannel.get('channel-1');
    const msg = messages?.find((m) => m.id === 'msg-1');
    expect(msg?.reactions).toHaveLength(1);
    expect(msg?.reactions?.[0].emoji).toBe('👍');
    expect(msg?.reactions?.[0].count).toBe(1);
    expect(msg?.reactions?.[0].me).toBe(true); // recalculated: user-1 is self
  });

  it('updates existing reaction count on message_reaction_added', () => {
    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));

    useChatStore.getState().addMessage('channel-1', {
      ...mockMessage,
      reactions: [
        { emoji: '👍', count: 1, users: [{ user_id: 'user-2', username: 'other' }], me: false },
      ],
    });

    const handler = ws.handlers.get('message_reaction_added')!;
    act(() => {
      handler({
        type: 'message_reaction_added',
        data: {
          channel_id: 'channel-1',
          message_id: 'msg-1',
          emoji: '👍',
          user_id: 'user-1',
          reaction_summary: {
            emoji: '👍',
            count: 2,
            users: [
              { user_id: 'user-2', username: 'other' },
              { user_id: 'user-1', username: 'testuser' },
            ],
            me: false,
          },
        },
      });
    });

    const msg = useChatStore
      .getState()
      .messagesByChannel.get('channel-1')
      ?.find((m) => m.id === 'msg-1');
    expect(msg?.reactions?.[0].count).toBe(2);
    expect(msg?.reactions?.[0].me).toBe(true);
  });

  it('preserves the viewer state for a count-only negotiated summary from another actor', () => {
    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));

    useChatStore.getState().addMessage('channel-1', {
      ...mockMessage,
      reactions: [{ emoji: '👍', count: 1, users: [], me: true }],
    });

    const handler = ws.handlers.get('message_reaction_added')!;
    act(() => {
      handler({
        type: 'message_reaction_added',
        data: {
          channel_id: 'channel-1',
          message_id: 'msg-1',
          emoji: '👍',
          user_id: 'user-2',
          reaction_summary: { emoji: '👍', count: 2, me: false },
        },
      });
    });

    const msg = useChatStore
      .getState()
      .messagesByChannel.get('channel-1')
      ?.find((message) => message.id === 'msg-1');
    expect(msg?.reactions?.[0]).toEqual({ emoji: '👍', count: 2, users: [], me: true });
  });

  it.each([undefined, { emoji: 'different', count: 1, me: false }])(
    'reconciles an ambiguous negotiated removal without discarding the chip (%j)',
    async (summary) => {
      const ws = createMockWsService();
      const oldCapabilities = useClientConfigStore.getState().serverCapabilities;
      useClientConfigStore.getState().setServerCapabilities({
        auth: { oauthProviders: [] },
        features: { collectionPagesV1: true },
      });
      try {
        renderHook(() => useWebSocketMessages(ws as never));
        const reactions = [{ emoji: '👍', count: 3, me: true }];
        useChatStore.getState().addMessage('channel-1', { ...mockMessage, reactions });
        vi.mocked(getNegotiatedReactions).mockResolvedValueOnce({ reactions, nextCursor: null });
        await act(async () => {
          ws.handlers.get('message_reaction_removed')!({
            type: 'message_reaction_removed',
            data: {
              channel_id: 'channel-1',
              message_id: 'msg-1',
              user_id: 'user-2',
              emoji: '👍',
              reaction_summary: summary,
            },
          });
        });
        expect(getNegotiatedReactions).toHaveBeenCalledWith('msg-1');
        expect(useChatStore.getState().messagesByChannel.get('channel-1')?.[0].reactions).toEqual(
          reactions
        );
      } finally {
        useClientConfigStore.setState({ serverCapabilities: oldCapabilities });
        vi.mocked(getNegotiatedReactions).mockClear();
      }
    }
  );

  it.each([
    { action: 'added', me: true, newerSelf: false },
    { action: 'removed', me: false, newerSelf: false },
    { action: 'added', me: true, newerSelf: true },
    { action: 'removed', me: false, newerSelf: true },
  ])(
    'merges a peer count during a missing self $action summary (newer self event: $newerSelf)',
    async ({ action, me, newerSelf }) => {
      const ws = createMockWsService();
      const oldCapabilities = useClientConfigStore.getState().serverCapabilities;
      useClientConfigStore.getState().setServerCapabilities({
        auth: { oauthProviders: [] },
        features: { collectionPagesV1: true },
      });
      try {
        renderHook(() => useWebSocketMessages(ws as never));
        const emoji = '👍';
        const store = useChatStore.getState();
        store.addMessage('channel-1', {
          ...mockMessage,
          reactions: [{ emoji, count: 3, me: !me }],
        });
        const reply = deferred<Awaited<ReturnType<typeof getNegotiatedReactions>>>();
        vi.mocked(getNegotiatedReactions).mockReturnValueOnce(reply.promise);
        const data = { channel_id: 'channel-1', message_id: 'msg-1', emoji, user_id: 'user-1' };
        act(() => {
          const type = 'message_reaction_' + action;
          ws.handlers.get(type)!({ type, data });
          if (newerSelf) {
            const reverse = me ? 'message_reaction_removed' : 'message_reaction_added';
            ws.handlers.get(reverse)!({
              type: reverse,
              data: { ...data, reaction_summary: { emoji, count: 3, me: !me } },
            });
          }
          for (const count of [5, 6]) {
            ws.handlers.get('message_reaction_added')!({
              type: 'message_reaction_added',
              data: {
                ...data,
                user_id: 'user-' + count,
                reaction_summary: { emoji, count, me: true },
              },
            });
          }
        });
        expect(getNegotiatedReactions).toHaveBeenCalledTimes(1);
        await act(async () => {
          reply.resolve({ reactions: [{ emoji, count: me ? 4 : 2, me }], nextCursor: null });
        });
        const row = useChatStore.getState().messagesByChannel.get('channel-1')?.[0].reactions?.[0];
        expect(row).toMatchObject({ emoji, count: 6, me: newerSelf ? !me : me });
      } finally {
        useClientConfigStore.setState({ serverCapabilities: oldCapabilities });
        vi.mocked(getNegotiatedReactions).mockClear();
      }
    }
  );

  it.each([true, false])(
    'does not guess an unloaded peer reaction selection (included on refresh: %s)',
    async (included) => {
      const ws = createMockWsService();
      const oldCapabilities = useClientConfigStore.getState().serverCapabilities;
      useClientConfigStore.getState().setServerCapabilities({
        auth: { oauthProviders: [] },
        features: { collectionPagesV1: true },
      });
      try {
        renderHook(() => useWebSocketMessages(ws as never));
        const emoji = '👀';
        const read = () => useChatStore.getState().messagesByChannel.get('channel-1')?.[0];
        useChatStore.getState().addMessage('channel-1', {
          ...mockMessage,
          reactions: [],
          reactions_next_cursor: 'more',
        });
        const reply = deferred<Awaited<ReturnType<typeof getNegotiatedReactions>>>();
        vi.mocked(getNegotiatedReactions).mockReturnValueOnce(reply.promise);
        act(() => {
          ws.handlers.get('message_reaction_added')!({
            type: 'message_reaction_added',
            data: {
              channel_id: 'channel-1',
              message_id: 'msg-1',
              user_id: 'user-2',
              emoji,
              reaction_summary: { emoji, count: 4, me: false },
            },
          });
        });
        const before = read()?.reactions;
        const reactions = included ? [{ emoji, count: 4, me: true }] : [];
        const nextCursor = included ? null : 'still-more';
        await act(async () => {
          reply.resolve({ reactions, nextCursor });
        });
        expect(before).toEqual([]);
        expect(getNegotiatedReactions).toHaveBeenCalledTimes(1);
        expect(read()).toMatchObject({ reactions, reactions_next_cursor: nextCursor });
      } finally {
        useClientConfigStore.setState({ serverCapabilities: oldCapabilities });
        vi.mocked(getNegotiatedReactions).mockReset();
      }
    }
  );

  it('removes reaction group on message_reaction_removed with null summary', () => {
    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));

    useChatStore.getState().addMessage('channel-1', {
      ...mockMessage,
      reactions: [
        { emoji: '👍', count: 1, users: [{ user_id: 'user-1', username: 'testuser' }], me: true },
      ],
    });

    const handler = ws.handlers.get('message_reaction_removed')!;
    act(() => {
      handler({
        type: 'message_reaction_removed',
        data: {
          channel_id: 'channel-1',
          message_id: 'msg-1',
          emoji: '👍',
          user_id: 'user-1',
          reaction_summary: null,
        },
      });
    });

    const msg = useChatStore
      .getState()
      .messagesByChannel.get('channel-1')
      ?.find((m) => m.id === 'msg-1');
    expect(msg?.reactions).toHaveLength(0);
  });

  it('decrements reaction count on message_reaction_removed', () => {
    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));

    useChatStore.getState().addMessage('channel-1', {
      ...mockMessage,
      reactions: [
        {
          emoji: '👍',
          count: 2,
          users: [
            { user_id: 'user-1', username: 'testuser' },
            { user_id: 'user-2', username: 'other' },
          ],
          me: true,
        },
      ],
    });

    const handler = ws.handlers.get('message_reaction_removed')!;
    act(() => {
      handler({
        type: 'message_reaction_removed',
        data: {
          channel_id: 'channel-1',
          message_id: 'msg-1',
          emoji: '👍',
          user_id: 'user-1',
          reaction_summary: {
            emoji: '👍',
            count: 1,
            users: [{ user_id: 'user-2', username: 'other' }],
            me: false,
          },
        },
      });
    });

    const msg = useChatStore
      .getState()
      .messagesByChannel.get('channel-1')
      ?.find((m) => m.id === 'msg-1');
    expect(msg?.reactions?.[0].count).toBe(1);
    expect(msg?.reactions?.[0].me).toBe(false);
  });

  it('ignores reaction event for unknown message', () => {
    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));

    // No message in store
    const handler = ws.handlers.get('message_reaction_added')!;
    act(() => {
      handler({
        type: 'message_reaction_added',
        data: {
          channel_id: 'channel-1',
          message_id: 'nonexistent',
          emoji: '👍',
          user_id: 'user-1',
          reaction_summary: { emoji: '👍', count: 1, users: [], me: true },
        },
      });
    });

    // Should not crash — no messages in store
    const messages = useChatStore.getState().messagesByChannel.get('channel-1');
    expect(messages).toBeUndefined();
  });

  it('ignores reaction event with missing channel_id', () => {
    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));

    const handler = ws.handlers.get('message_reaction_added')!;
    // Should not crash with missing data
    act(() => {
      handler({ type: 'message_reaction_added', data: {} });
    });

    // Store should remain unchanged — no channel-1 messages created
    expect(useChatStore.getState().messagesByChannel.size).toBe(0);
  });

  it('unsubscribes reaction handlers on unmount', () => {
    const ws = createMockWsService();
    const { unmount } = renderHook(() => useWebSocketMessages(ws as never));

    expect(ws.handlers.has('message_reaction_added')).toBe(true);
    expect(ws.handlers.has('message_reaction_removed')).toBe(true);

    unmount();

    expect(ws.handlers.has('message_reaction_added')).toBe(false);
    expect(ws.handlers.has('message_reaction_removed')).toBe(false);
  });
});
