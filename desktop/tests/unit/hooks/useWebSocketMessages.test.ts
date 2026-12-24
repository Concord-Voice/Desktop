import { vi, describe, it, expect, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useChatStore } from '@/renderer/stores/chat/chatStore';
import { useChannelStore } from '@/renderer/stores/chat/channelStore';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import {
  useVoiceStore,
  VOICE_EVENT_RANK,
  channelVoiceMemberFromApi,
} from '@/renderer/stores/voice/voiceStore';
import { useDMStore } from '@/renderer/stores/chat/dmStore';
import { useUserStore } from '@/renderer/stores/auth/userStore';
import { useSubscriptionStore, FREE_ENTITLEMENT } from '@/renderer/stores/auth/subscriptionStore';
import { useBillingStore } from '@/renderer/stores/auth/billingStore';
import { useMemberStore } from '@/renderer/stores/chat/memberStore';
import { ConnectionState } from '@/renderer/services/messaging/websocketService';
import { resetAllStores } from '../../helpers/store-helpers';
import { mockChannel } from '../../mocks/fixtures';

// Mock e2eeService and ttsService to prevent side effects
vi.mock('@/renderer/services/e2ee/e2eeService', () => ({
  e2eeService: {
    decryptMessage: vi.fn((content: string) => Promise.resolve(content)),
    hasKey: vi.fn().mockReturnValue(false),
    invalidateChannelKey: vi.fn(),
    revokeChannelAccess: vi.fn(),
  },
}));

vi.mock('@/renderer/services/system/ttsService', () => ({
  speak: vi.fn(),
}));

vi.mock('@/renderer/services/system/preferencesSync', () => ({
  preferencesSyncService: { fetchAndApply: vi.fn() },
}));

vi.mock('@/renderer/services/system/apiClient', () => ({
  apiFetch: vi.fn().mockResolvedValue({
    ok: true,
    json: () => Promise.resolve({ participants: [] }),
  }),
}));

const mockPlay = vi.fn();
const mockPlayLoop = vi.fn();
const mockStopLoop = vi.fn();
const mockStopAllLoops = vi.fn();
const mockIsLooping = vi.fn().mockReturnValue(false);
vi.mock('@/renderer/services/system/notificationSoundService', () => ({
  notificationSoundService: {
    play: (...args: unknown[]) => mockPlay(...args),
    playLoop: (...args: unknown[]) => mockPlayLoop(...args),
    stopLoop: (...args: unknown[]) => mockStopLoop(...args),
    stopAllLoops: () => mockStopAllLoops(),
    isLooping: (...args: unknown[]) => mockIsLooping(...args),
    init: vi.fn(),
  },
}));

const mockReleaseVoiceJoin = vi.fn();
vi.mock('@/renderer/services/voice/captureLeaseClient', () => ({
  releaseVoiceJoinWhenCapturesSettle: (...args: unknown[]) => mockReleaseVoiceJoin(...args),
}));

import { useWebSocketMessages } from '@/renderer/hooks/messaging/useWebSocketMessages';
import { createMockWsService } from '../../helpers/wsServiceMock';

beforeEach(() => {
  resetAllStores();
  mockPlay.mockClear();
  mockPlayLoop.mockClear();
  mockStopLoop.mockClear();
  mockStopAllLoops.mockClear();
  mockIsLooping.mockReset().mockReturnValue(false);
  mockReleaseVoiceJoin.mockReset();
  useAuthStore.getState().setAccessToken('mock-token');
  useChannelStore.getState().addChannel(mockChannel);
  useChatStore.setState({ isConnected: true });
});

describe('useWebSocketMessages', () => {
  it('registers message handlers on mount', () => {
    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));
    expect(ws.on).toHaveBeenCalled();
    expect(ws.handlers.size).toBeGreaterThan(0);
  });

  it('re-hydrates entitlements on WS (re)connect (#1297 reconnect convergence)', () => {
    const ws = createMockWsService();
    const hydrate = vi
      .spyOn(useSubscriptionStore.getState(), 'hydrate')
      .mockResolvedValue(undefined);
    renderHook(() => useWebSocketMessages(ws as never));
    expect(ws.onConnectionChange).toHaveBeenCalled();

    act(() => {
      ws.emitConnectionChange(ConnectionState.CONNECTED);
    });
    expect(hydrate).toHaveBeenCalledTimes(1);
  });

  it('handles incoming message', () => {
    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));

    const messageHandler = ws.handlers.get('message');
    expect(messageHandler).toBeDefined();

    if (messageHandler) {
      act(() => {
        messageHandler({
          type: 'message',
          data: {
            id: 'msg-ws-1',
            channel_id: 'channel-1',
            user_id: 'user-2',
            content: 'Hello from WebSocket',
            username: 'testuser2',
            created_at: '2025-01-01T12:00:00Z',
            updated_at: '2025-01-01T12:00:00Z',
          },
        });
      });

      const messages = useChatStore.getState().messagesByChannel.get('channel-1');
      expect(messages).toBeDefined();
      expect(messages?.some((m) => m.id === 'msg-ws-1')).toBe(true);
    }
  });

  it('handles message_deleted', () => {
    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));

    // Add a message first
    useChatStore.getState().addMessage('channel-1', {
      id: 'msg-del-1',
      channel_id: 'channel-1',
      user_id: 'user-1',
      content: 'To be deleted',
      username: 'testuser',
      status: 'delivered',
      created_at: '2025-01-01T12:00:00Z',
      updated_at: '2025-01-01T12:00:00Z',
    });

    const deleteHandler = ws.handlers.get('message_deleted');
    if (deleteHandler) {
      act(() => {
        deleteHandler({
          type: 'message_deleted',
          data: {
            message_id: 'msg-del-1',
            channel_id: 'channel-1',
          },
        });
      });

      const messages = useChatStore.getState().messagesByChannel.get('channel-1');
      expect(messages?.find((m) => m.id === 'msg-del-1')).toBeUndefined();
    }
  });

  it('handles typing indicator', () => {
    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));

    const typingHandler = ws.handlers.get('typing');
    if (typingHandler) {
      act(() => {
        typingHandler({
          type: 'typing',
          data: {
            channel_id: 'channel-1',
            user_id: 'user-2',
            username: 'testuser2',
          },
        });
      });
    }
    // Typing state is transient — just verify no crash
  });

  it('unregisters handlers on unmount', () => {
    const ws = createMockWsService();
    const { unmount } = renderHook(() => useWebSocketMessages(ws as never));
    const handlerCount = ws.handlers.size;
    expect(handlerCount).toBeGreaterThan(0);

    unmount();
    // Cleanup functions should have been called, clearing handlers
    expect(ws.handlers.size).toBeLessThan(handlerCount);
  });

  // Removed in #709: the entire `runtime payload guards` describe block
  // covered in-handler defensive guards added by #667 (PR #704) for
  // malformed server-sent payloads. Those guards were intentionally
  // removed when payload validation moved to the dispatch boundary
  // (services/messaging/websocketService.handleMessage zod safeParse). Equivalent
  // coverage now lives in tests/unit/services/websocketService.dispatch.test.ts,
  // which tests schema-invalid payload rejection BEFORE handlers run.
  // The deleted tests bypassed dispatch by calling handlers directly,
  // testing a layer that no longer exists.

  describe('notification sounds', () => {
    beforeEach(() => {
      mockPlay.mockClear();
    });

    it('plays message sound on incoming channel message from another user', () => {
      const ws = createMockWsService();
      // Set current user to user-1 so messages from user-2 trigger sound
      useAuthStore.getState().setAccessToken('mock-token');
      renderHook(() => useWebSocketMessages(ws as never));

      const handler = ws.handlers.get('message');
      if (handler) {
        act(() => {
          handler({
            type: 'message',
            data: {
              id: 'msg-sound-1',
              channel_id: 'channel-1',
              user_id: 'user-2',
              content: 'Hello',
              username: 'other',
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            },
          });
        });
        expect(mockPlay).toHaveBeenCalledWith('message', expect.any(Object));
      }
    });

    it('plays mention sound on unread_notify with mentioned flag', () => {
      const ws = createMockWsService();
      renderHook(() => useWebSocketMessages(ws as never));

      const handler = ws.handlers.get('unread_notify');
      if (handler) {
        act(() => {
          handler({
            type: 'unread_notify',
            data: {
              channel_id: 'channel-1',
              mentioned: true,
            },
          });
        });
        expect(mockPlay).toHaveBeenCalledWith('mention');
      }
    });

    it('plays message sound on unread_notify without mention', () => {
      const ws = createMockWsService();
      renderHook(() => useWebSocketMessages(ws as never));

      const handler = ws.handlers.get('unread_notify');
      if (handler) {
        act(() => {
          handler({
            type: 'unread_notify',
            data: {
              channel_id: 'channel-1',
              mentioned: false,
            },
          });
        });
        expect(mockPlay).toHaveBeenCalledWith('message');
      }
    });

    it('plays user-join sound on voice_participant_joined', () => {
      const ws = createMockWsService();
      renderHook(() => useWebSocketMessages(ws as never));

      const handler = ws.handlers.get('voice_participant_joined');
      if (handler) {
        act(() => {
          handler({
            type: 'voice_participant_joined',
            data: {
              channel_id: 'channel-1',
              user_id: 'user-2',
              username: 'other',
            },
          });
        });
        expect(mockPlay).toHaveBeenCalledWith('user-join');
      }
    });

    it('plays user-leave sound on voice_participant_left', () => {
      const ws = createMockWsService();
      renderHook(() => useWebSocketMessages(ws as never));

      const handler = ws.handlers.get('voice_participant_left');
      if (handler) {
        act(() => {
          handler({
            type: 'voice_participant_left',
            data: {
              channel_id: 'channel-1',
              user_id: 'user-2',
              username: 'other',
            },
          });
        });
        expect(mockPlay).toHaveBeenCalledWith('user-leave');
      }
    });

    it('plays friend-request sound on friend_request_received', () => {
      const ws = createMockWsService();
      renderHook(() => useWebSocketMessages(ws as never));

      const handler = ws.handlers.get('friend_request_received');
      if (handler) {
        act(() => {
          handler({
            type: 'friend_request_received',
            data: {
              id: 'fr-1',
              from_user_id: 'user-2',
              from_username: 'other',
              to_user_id: 'user-1',
              to_username: 'self',
              created_at: '2026-04-19T07:30:00Z',
            },
          });
        });
        expect(mockPlay).toHaveBeenCalledWith('friend-request');
      }
    });

    describe('DM call sounds', () => {
      it('plays incoming ring when someone starts a DM call we are not in', () => {
        const ws = createMockWsService();
        useUserStore.setState({ user: { id: 'user-1', username: 'me' } as never });
        renderHook(() => useWebSocketMessages(ws as never));

        const handler = ws.handlers.get('dm_voice_state_update');
        if (handler) {
          act(() => {
            handler({
              type: 'dm_voice_state_update',
              data: {
                conversation_id: 'dm-conv-1',
                action: 'joined',
                user_id: 'user-2',
              },
            });
          });
          expect(mockPlayLoop).toHaveBeenCalledWith('call-ringing');
        }
      });

      it.each(['left', 'room_empty'] as const)(
        'stops a background ringtone when its owning conversation emits %s',
        (action) => {
          const ws = createMockWsService();
          useUserStore.setState({ user: { id: 'user-1', username: 'me' } as never });
          mockIsLooping.mockImplementation((type: string) => type === 'call-ringing');
          renderHook(() => useWebSocketMessages(ws as never));
          const handler = ws.handlers.get('dm_voice_state_update');

          act(() => {
            handler?.({
              type: 'dm_voice_state_update',
              data: {
                conversation_id: 'dm-conv-1',
                action: 'joined',
                user_id: 'user-2',
              },
            });
            handler?.({
              type: 'dm_voice_state_update',
              data: {
                conversation_id: 'dm-conv-1',
                action,
                ...(action === 'left' ? { user_id: 'user-2' } : {}),
              },
            });
          });

          expect(mockPlayLoop).toHaveBeenCalledWith('call-ringing');
          expect(mockStopLoop).toHaveBeenCalledWith('call-ringing');
        }
      );

      it('keeps a group ringtone owned until the last active participant leaves', () => {
        const ws = createMockWsService();
        useUserStore.setState({ user: { id: 'user-1', username: 'me' } as never });
        mockIsLooping.mockImplementation((type: string) => type === 'call-ringing');
        renderHook(() => useWebSocketMessages(ws as never));
        const handler = ws.handlers.get('dm_voice_state_update');

        act(() => {
          handler?.({
            type: 'dm_voice_state_update',
            data: {
              conversation_id: 'dm-conv-1',
              action: 'joined',
              user_id: 'user-2',
            },
          });
          handler?.({
            type: 'dm_voice_state_update',
            data: {
              conversation_id: 'dm-conv-1',
              action: 'joined',
              user_id: 'user-3',
            },
          });
          handler?.({
            type: 'dm_voice_state_update',
            data: {
              conversation_id: 'dm-conv-1',
              action: 'left',
              user_id: 'user-3',
            },
          });
        });

        expect(mockStopLoop).not.toHaveBeenCalledWith('call-ringing');
        expect(mockPlay).not.toHaveBeenCalledWith('call-declined');

        act(() => {
          handler?.({
            type: 'dm_voice_state_update',
            data: {
              conversation_id: 'dm-conv-1',
              action: 'left',
              user_id: 'user-2',
            },
          });
        });

        expect(mockStopLoop).toHaveBeenCalledTimes(1);
        expect(mockStopLoop).toHaveBeenCalledWith('call-ringing');
      });

      it('does not let an unrelated terminal event stop a background ringtone', () => {
        const ws = createMockWsService();
        useUserStore.setState({ user: { id: 'user-1', username: 'me' } as never });
        mockIsLooping.mockReturnValue(true);
        renderHook(() => useWebSocketMessages(ws as never));
        const handler = ws.handlers.get('dm_voice_state_update');

        act(() => {
          handler?.({
            type: 'dm_voice_state_update',
            data: {
              conversation_id: 'dm-conv-1',
              action: 'joined',
              user_id: 'user-2',
            },
          });
          handler?.({
            type: 'dm_voice_state_update',
            data: {
              conversation_id: 'dm-conv-2',
              action: 'room_empty',
            },
          });
        });

        expect(mockPlayLoop).toHaveBeenCalledWith('call-ringing');
        expect(mockStopLoop).not.toHaveBeenCalledWith('call-ringing');
        expect(mockStopAllLoops).not.toHaveBeenCalled();
      });

      it('does not let a stale background owner stop a newer explicit call ringtone', () => {
        const ws = createMockWsService();
        useUserStore.setState({ user: { id: 'user-1', username: 'me' } as never });
        mockIsLooping.mockReturnValue(true);
        renderHook(() => useWebSocketMessages(ws as never));
        const handler = ws.handlers.get('dm_voice_state_update');

        act(() => {
          handler?.({
            type: 'dm_voice_state_update',
            data: {
              conversation_id: 'dm-conv-old',
              action: 'joined',
              user_id: 'user-2',
            },
          });
        });
        act(() => {
          useVoiceStore.getState().setCallState({
            kind: 'incoming-ringing',
            conversationId: 'dm-conv-new',
            ringId: 'ring-new',
            caller: { userId: 'user-3', username: 'new-caller' },
            expiresAt: Date.now() + 30_000,
            isGroup: false,
          });
        });
        expect(mockStopLoop).toHaveBeenCalledWith('call-ringing');
        mockStopLoop.mockClear();
        act(() => {
          handler?.({
            type: 'dm_voice_state_update',
            data: {
              conversation_id: 'dm-conv-old',
              action: 'room_empty',
            },
          });
        });

        expect(mockStopLoop).not.toHaveBeenCalledWith('call-ringing');
        expect(mockStopAllLoops).not.toHaveBeenCalled();
      });

      it('releases a background owner when a different explicit call takes over', () => {
        const ws = createMockWsService();
        useUserStore.setState({ user: { id: 'user-1', username: 'me' } as never });
        renderHook(() => useWebSocketMessages(ws as never));
        const handler = ws.handlers.get('dm_voice_state_update');

        act(() => {
          handler?.({
            type: 'dm_voice_state_update',
            data: {
              conversation_id: 'dm-conv-old',
              action: 'joined',
              user_id: 'user-2',
            },
          });
          useVoiceStore.getState().setCallState({
            kind: 'outgoing-ringing',
            conversationId: 'dm-conv-explicit',
            ringId: 'ring-explicit',
            calleeUserIds: ['user-3'],
            startedAt: Date.now(),
            declinedUserIds: [],
          });
          useVoiceStore.getState().setCallState({ kind: 'idle' });
          handler?.({
            type: 'dm_voice_state_update',
            data: {
              conversation_id: 'dm-conv-new',
              action: 'joined',
              user_id: 'user-4',
            },
          });
        });

        expect(mockPlayLoop).toHaveBeenCalledTimes(2);
        expect(mockPlayLoop).toHaveBeenLastCalledWith('call-ringing');
      });

      it('plays call-connected when someone joins our active DM call', () => {
        const ws = createMockWsService();
        useUserStore.setState({ user: { id: 'user-1', username: 'me' } as never });
        useVoiceStore.setState({
          isDMCall: true,
          dmConversationId: 'dm-conv-1',
        });
        renderHook(() => useWebSocketMessages(ws as never));

        const handler = ws.handlers.get('dm_voice_state_update');
        if (handler) {
          act(() => {
            handler({
              type: 'dm_voice_state_update',
              data: {
                conversation_id: 'dm-conv-1',
                action: 'joined',
                user_id: 'user-2',
              },
            });
          });
          expect(mockStopAllLoops).toHaveBeenCalled();
          expect(mockPlay).toHaveBeenCalledWith('call-connected');
        }
      });

      it('plays call-declined when caller leaves while ringing', () => {
        const ws = createMockWsService();
        useUserStore.setState({ user: { id: 'user-1', username: 'me' } as never });
        useVoiceStore.getState().setCallState({
          kind: 'incoming-ringing',
          conversationId: 'dm-conv-1',
          ringId: 'ring-1',
          caller: { userId: 'user-2', username: 'caller' },
          expiresAt: Date.now() + 30_000,
          isGroup: false,
        });
        mockIsLooping.mockImplementation((type: string) => type === 'call-ringing');
        renderHook(() => useWebSocketMessages(ws as never));

        const handler = ws.handlers.get('dm_voice_state_update');
        if (handler) {
          act(() => {
            handler({
              type: 'dm_voice_state_update',
              data: {
                conversation_id: 'dm-conv-1',
                action: 'left',
                user_id: 'user-2',
              },
            });
          });
          expect(mockStopLoop).toHaveBeenCalledWith('call-ringing');
          expect(mockPlay).toHaveBeenCalledWith('call-declined');
        }
      });

      it('stops all loops on room_empty', () => {
        const ws = createMockWsService();
        useUserStore.setState({ user: { id: 'user-1', username: 'me' } as never });
        useVoiceStore.setState({ isDMCall: true, dmConversationId: 'dm-conv-1' });
        renderHook(() => useWebSocketMessages(ws as never));

        const handler = ws.handlers.get('dm_voice_state_update');
        if (handler) {
          act(() => {
            handler({
              type: 'dm_voice_state_update',
              data: {
                conversation_id: 'dm-conv-1',
                action: 'room_empty',
              },
            });
          });
          expect(mockStopAllLoops).toHaveBeenCalled();
        }
      });

      // ── #4179: a terminal event tagged with another call's id must not
      // silence a successor ring in the same conversation ──
      describe('call_id scoping (#4179)', () => {
        const SUCCESSOR_RING_ID = '55555555-5555-4555-8555-555555555555';
        const PREVIOUS_CALL_ID = '66666666-6666-4666-8666-666666666666';

        function setupOutgoingRing() {
          const ws = createMockWsService();
          useUserStore.setState({ user: { id: 'user-1', username: 'me' } as never });
          useVoiceStore.getState().setCallState({
            kind: 'outgoing-ringing',
            conversationId: 'dm-conv-1',
            ringId: SUCCESSOR_RING_ID,
            calleeUserIds: ['user-2'],
            startedAt: Date.now(),
            declinedUserIds: [],
          });
          mockIsLooping.mockReturnValue(true);
          renderHook(() => useWebSocketMessages(ws as never));
          const handler = ws.handlers.get('dm_voice_state_update');
          expect(handler).toBeDefined();
          return handler as (msg: unknown) => void;
        }

        function emitRoomEmpty(handler: (msg: unknown) => void, callId?: string) {
          act(() => {
            handler({
              type: 'dm_voice_state_update',
              data: {
                conversation_id: 'dm-conv-1',
                action: 'room_empty',
                ...(callId === undefined ? {} : { call_id: callId }),
              },
            });
          });
        }

        it('leaves the ringback looping for a late room_empty from a previous call', () => {
          const handler = setupOutgoingRing();
          emitRoomEmpty(handler, PREVIOUS_CALL_ID);
          expect(mockStopAllLoops).not.toHaveBeenCalled();
          expect(mockStopLoop).not.toHaveBeenCalled();
        });

        it('stops the ringback for a room_empty tagged with the ringing call id', () => {
          const handler = setupOutgoingRing();
          emitRoomEmpty(handler, SUCCESSOR_RING_ID);
          expect(mockStopAllLoops).toHaveBeenCalledTimes(1);
        });

        it('stops the ringback for an untagged room_empty (older servers)', () => {
          const handler = setupOutgoingRing();
          emitRoomEmpty(handler);
          expect(mockStopAllLoops).toHaveBeenCalledTimes(1);
        });

        it('does not treat a tagged room_empty as matching a ring whose id is still pending', () => {
          const ws = createMockWsService();
          useUserStore.setState({ user: { id: 'user-1', username: 'me' } as never });
          useVoiceStore.getState().setCallState({
            kind: 'outgoing-ringing',
            conversationId: 'dm-conv-1',
            ringId: '',
            calleeUserIds: [],
            startedAt: Date.now(),
            declinedUserIds: [],
          });
          mockIsLooping.mockReturnValue(true);
          renderHook(() => useWebSocketMessages(ws as never));
          const handler = ws.handlers.get('dm_voice_state_update') as (msg: unknown) => void;
          emitRoomEmpty(handler, PREVIOUS_CALL_ID);
          expect(mockStopAllLoops).not.toHaveBeenCalled();
        });

        it.each([
          ['a previous call while joining a rung call', SUCCESSOR_RING_ID, PREVIOUS_CALL_ID, false],
          ['the call being joined', SUCCESSOR_RING_ID, SUCCESSOR_RING_ID, true],
          ['the live call during a direct join (no ring id)', '', PREVIOUS_CALL_ID, true],
        ] as const)(
          'while joining with isDMCall already set, a room_empty tagged with %s matches accordingly',
          (_label, ringId, callId, expectStop) => {
            const ws = createMockWsService();
            useUserStore.setState({ user: { id: 'user-1', username: 'me' } as never });
            // joinChannel sets isDMCall before the state reaches in-call.
            useVoiceStore.getState().setDMCall(true, 'dm-conv-1');
            useVoiceStore.getState().setCallState({
              kind: 'joining',
              conversationId: 'dm-conv-1',
              ringId,
            });
            mockIsLooping.mockReturnValue(true);
            renderHook(() => useWebSocketMessages(ws as never));
            const handler = ws.handlers.get('dm_voice_state_update') as (msg: unknown) => void;
            emitRoomEmpty(handler, callId);
            if (expectStop) {
              expect(mockStopAllLoops).toHaveBeenCalledTimes(1);
            } else {
              expect(mockStopAllLoops).not.toHaveBeenCalled();
            }
          }
        );

        it.each([
          ['a previous call', PREVIOUS_CALL_ID, false],
          ['the ringing call', SUCCESSOR_RING_ID, true],
          ['no call id', undefined, true],
        ] as const)(
          'an incoming ring treats a caller "left" tagged with %s accordingly',
          (_label, callId, expectStop) => {
            const ws = createMockWsService();
            useUserStore.setState({ user: { id: 'user-1', username: 'me' } as never });
            useVoiceStore.getState().setCallState({
              kind: 'incoming-ringing',
              conversationId: 'dm-conv-1',
              ringId: SUCCESSOR_RING_ID,
              caller: { userId: 'user-2', username: 'caller' },
              expiresAt: Date.now() + 30_000,
              isGroup: false,
            });
            mockIsLooping.mockImplementation((type: string) => type === 'call-ringing');
            renderHook(() => useWebSocketMessages(ws as never));
            const handler = ws.handlers.get('dm_voice_state_update') as (msg: unknown) => void;

            act(() => {
              handler({
                type: 'dm_voice_state_update',
                data: {
                  conversation_id: 'dm-conv-1',
                  action: 'left',
                  user_id: 'user-2',
                  ...(callId === undefined ? {} : { call_id: callId }),
                },
              });
            });

            if (expectStop) {
              expect(mockStopLoop).toHaveBeenCalledWith('call-ringing');
              expect(mockPlay).toHaveBeenCalledWith('call-declined');
            } else {
              expect(mockStopLoop).not.toHaveBeenCalledWith('call-ringing');
              expect(mockPlay).not.toHaveBeenCalledWith('call-declined');
            }
          }
        );
      });

      it('does not start or stop call loops for an unrelated background DM', () => {
        const ws = createMockWsService();
        useUserStore.setState({ user: { id: 'user-1', username: 'me' } as never });
        useVoiceStore.getState().setCallState({
          kind: 'incoming-ringing',
          conversationId: 'dm-conv-active',
          ringId: 'ring-active',
          caller: { userId: 'user-3', username: 'active-caller' },
          expiresAt: Date.now() + 30_000,
          isGroup: false,
        });
        mockIsLooping.mockReturnValue(true);
        renderHook(() => useWebSocketMessages(ws as never));

        const handler = ws.handlers.get('dm_voice_state_update');
        expect(handler).toBeDefined();
        act(() => {
          handler?.({
            type: 'dm_voice_state_update',
            data: {
              conversation_id: 'dm-conv-background',
              action: 'joined',
              user_id: 'user-2',
            },
          });
          handler?.({
            type: 'dm_voice_state_update',
            data: {
              conversation_id: 'dm-conv-background',
              action: 'left',
              user_id: 'user-2',
            },
          });
          handler?.({
            type: 'dm_voice_state_update',
            data: {
              conversation_id: 'dm-conv-background',
              action: 'room_empty',
            },
          });
        });

        expect(mockPlayLoop).not.toHaveBeenCalledWith('call-ringing');
        expect(mockStopLoop).not.toHaveBeenCalledWith('call-ringing');
        expect(mockPlay).not.toHaveBeenCalledWith('call-declined');
        expect(mockStopAllLoops).not.toHaveBeenCalled();
      });

      it('refreshes conversation previews after room_empty persists a completed call', () => {
        const ws = createMockWsService();
        const fetchSpy = vi
          .spyOn(useDMStore.getState(), 'fetchConversations')
          .mockResolvedValue(undefined);
        fetchSpy.mockClear();
        renderHook(() => useWebSocketMessages(ws as never));

        act(() => {
          ws.handlers.get('dm_voice_state_update')?.({
            type: 'dm_voice_state_update',
            data: {
              conversation_id: 'dm-conv-1',
              action: 'room_empty',
            },
          });
        });

        expect(fetchSpy).toHaveBeenCalledTimes(1);
      });

      it('ignores own dm_voice_state_update events', () => {
        const ws = createMockWsService();
        useUserStore.setState({ user: { id: 'user-1', username: 'me' } as never });
        renderHook(() => useWebSocketMessages(ws as never));

        const handler = ws.handlers.get('dm_voice_state_update');
        if (handler) {
          act(() => {
            handler({
              type: 'dm_voice_state_update',
              data: {
                conversation_id: 'dm-conv-1',
                action: 'joined',
                user_id: 'user-1', // Self
              },
            });
          });
          expect(mockPlayLoop).not.toHaveBeenCalled();
          expect(mockPlay).not.toHaveBeenCalled();
        }
      });

      // ─── #1219 R9: don't re-ring on subsequent group joins ──────────────

      it('does not restart the ringtone on a second group join', () => {
        const ws = createMockWsService();
        useUserStore.setState({ user: { id: 'user-1', username: 'me' } as never });
        // The call is already active (user-3 is in it). Because
        // handleDMCallSounds runs BEFORE applyDMVoiceState, the gate reads
        // this PRE-update roster: ≥1 participant means a join, not the ring.
        useVoiceStore.setState({
          activeDMCalls: { 'dm-conv-1': { participantIds: ['user-3'], total: 3 } },
        });
        renderHook(() => useWebSocketMessages(ws as never));

        const handler = ws.handlers.get('dm_voice_state_update');
        if (handler) {
          act(() => {
            handler({
              type: 'dm_voice_state_update',
              data: {
                conversation_id: 'dm-conv-1',
                action: 'joined',
                user_id: 'user-2',
              },
            });
          });
          expect(mockPlayLoop).not.toHaveBeenCalledWith('call-ringing');
        }
      });

      it('still rings on the initial group join (empty roster)', () => {
        const ws = createMockWsService();
        useUserStore.setState({ user: { id: 'user-1', username: 'me' } as never });
        // No prior roster → this is the initial ring.
        useVoiceStore.setState({ activeDMCalls: {} });
        renderHook(() => useWebSocketMessages(ws as never));

        const handler = ws.handlers.get('dm_voice_state_update');
        if (handler) {
          act(() => {
            handler({
              type: 'dm_voice_state_update',
              data: {
                conversation_id: 'dm-conv-1',
                action: 'joined',
                user_id: 'user-2',
              },
            });
          });
          expect(mockPlayLoop).toHaveBeenCalledWith('call-ringing');
        }
      });
    });

    describe('DM call terminal previews', () => {
      it.each(['caller', 'all_declined'] as const)(
        'refreshes conversations after a %s cancellation is persisted',
        (canceledBy) => {
          const ws = createMockWsService();
          const fetchSpy = vi
            .spyOn(useDMStore.getState(), 'fetchConversations')
            .mockResolvedValue(undefined);
          fetchSpy.mockClear();
          renderHook(() => useWebSocketMessages(ws as never));

          act(() => {
            ws.handlers.get('dm_voice_call_canceled')?.({
              type: 'dm_voice_call_canceled',
              data: {
                conversation_id: 'dm-conv-1',
                ring_id: 'ring-1',
                canceled_by: canceledBy,
              },
            });
          });

          expect(fetchSpy).toHaveBeenCalledTimes(1);
        }
      );

      describe('one timeline row per call (#98)', () => {
        const callEvent = (status: string) => ({
          type: 'dm_call_event',
          data: {
            conversation_id: 'dm-conv-1',
            message_id: 'ring-1',
            created_at: '2026-12-24T12:00:00Z',
            call_event_payload: {
              ring_id: 'ring-1',
              caller_user_id: 'user-2',
              started_at: '2026-12-24T12:00:00Z',
              status,
              duration_seconds: 0,
            },
          },
        });
        const setup = (loaded: boolean) => {
          const ws = createMockWsService();
          vi.spyOn(useDMStore.getState(), 'fetchConversations').mockResolvedValue(undefined);
          useDMStore.setState({ liveCalls: {}, endedCallIds: {} });
          useChatStore.setState({
            messagesByChannel: new Map(loaded ? [['dm-conv-1', []]] : []),
          });
          renderHook(() => useWebSocketMessages(ws as never));
          return (type: string, msg: unknown) =>
            act(() => (ws.handlers.get(type) as ((m: unknown) => void) | undefined)?.(msg));
        };
        const phase = () => useDMStore.getState().liveCalls['dm-conv-1']?.payload.status;
        const rows = () => useChatStore.getState().messagesByChannel.get('dm-conv-1');

        it('keeps live states out of history and stores the terminal row once', () => {
          const send = setup(true);
          send('dm_call_event', callEvent('started'));
          expect(phase()).toBe('started');
          expect(rows()).toEqual([]);
          send('dm_call_event', callEvent('missed'));
          send('dm_call_event', callEvent('missed'));
          send('dm_call_event', callEvent('started'));
          expect(phase()).toBeUndefined();
          expect(rows()).toHaveLength(1);
          expect(rows()?.[0]).toMatchObject({
            id: 'ring-1',
            type: 'call_event',
            call_event_payload: { status: 'missed' },
          });
        });

        it('keeps a terminal row that arrives before the first history fetch settles', () => {
          const send = setup(false);
          send('dm_call_event', callEvent('missed'));
          expect(rows()?.map((m) => m.id)).toEqual(['ring-1']);
        });

        it('ends the live row on the older events, but not when someone accepts', () => {
          const send = setup(true);
          const canceled = (canceled_by: string) => ({
            type: 'dm_voice_call_canceled',
            data: { conversation_id: 'dm-conv-1', ring_id: 'ring-1', canceled_by },
          });
          send('dm_call_event', callEvent('started'));
          send('dm_call_event', callEvent('answered'));
          send('dm_voice_call_canceled', canceled('someone_accepted'));
          expect(phase()).toBe('answered');
          send('dm_voice_call_canceled', canceled('server_error'));
          expect(phase()).toBeUndefined();
          expect(rows()).toEqual([]);
        });

        it.each([['ring-1'], [undefined]])(
          'ends an answered call on room_empty with call ID %s',
          (call_id) => {
            const send = setup(true);
            send('dm_call_event', callEvent('answered'));
            send('dm_voice_state_update', {
              type: 'dm_voice_state_update',
              data: { conversation_id: 'dm-conv-1', action: 'room_empty', call_id },
            });
            expect(phase()).toBeUndefined();
          }
        );
      });

      it('does not refresh when someone accepted because the call is still active', () => {
        const ws = createMockWsService();
        const fetchSpy = vi
          .spyOn(useDMStore.getState(), 'fetchConversations')
          .mockResolvedValue(undefined);
        fetchSpy.mockClear();
        renderHook(() => useWebSocketMessages(ws as never));

        act(() => {
          ws.handlers.get('dm_voice_call_canceled')?.({
            type: 'dm_voice_call_canceled',
            data: {
              conversation_id: 'dm-conv-1',
              ring_id: 'ring-1',
              canceled_by: 'someone_accepted',
            },
          });
        });

        expect(fetchSpy).not.toHaveBeenCalled();
      });

      it('refreshes conversations after a missed call is persisted', () => {
        const ws = createMockWsService();
        const fetchSpy = vi
          .spyOn(useDMStore.getState(), 'fetchConversations')
          .mockResolvedValue(undefined);
        fetchSpy.mockClear();
        renderHook(() => useWebSocketMessages(ws as never));

        act(() => {
          ws.handlers.get('dm_voice_call_timed_out')?.({
            type: 'dm_voice_call_timed_out',
            data: {
              conversation_id: 'dm-conv-1',
              ring_id: 'ring-1',
            },
          });
        });

        expect(fetchSpy).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe('entitlements', () => {
    it('entitlements_changed updates the subscription store', () => {
      useSubscriptionStore.setState({ entitlement: FREE_ENTITLEMENT, degraded: false });
      const ws = createMockWsService();
      renderHook(() => useWebSocketMessages(ws as never));

      const handler = ws.handlers.get('entitlements_changed');
      expect(handler).toBeDefined();
      act(() => {
        handler?.({
          type: 'entitlements_changed',
          data: { ...FREE_ENTITLEMENT, tier: 'premium', allowMusicMode: true },
        });
      });
      expect(useSubscriptionStore.getState().entitlement.tier).toBe('premium');
      expect(useSubscriptionStore.getState().entitlement.allowMusicMode).toBe(true);
    });

    it('re-reads the subscription on a push only while a purchase is Confirming (#2033)', () => {
      const fetchMe = vi.fn().mockResolvedValue(undefined);
      const original = useBillingStore.getState().fetchMe;
      useBillingStore.setState({ fetchMe });
      try {
        const ws = createMockWsService();
        renderHook(() => useWebSocketMessages(ws as never));
        const handler = ws.handlers.get('entitlements_changed');
        const push = {
          type: 'entitlements_changed',
          data: { ...FREE_ENTITLEMENT, tier: 'premium' },
        };
        act(() => handler?.(push));
        expect(fetchMe).not.toHaveBeenCalled();

        useBillingStore.setState({ pending: true });
        act(() => handler?.(push));
        expect(fetchMe).toHaveBeenCalledTimes(1);
      } finally {
        useBillingStore.setState({ fetchMe: original, pending: false });
      }
    });

    it('re-reads loaded billing details on a same-tier push (cancel, resume, payment recovery)', () => {
      const fetchMe = vi.fn().mockResolvedValue(undefined);
      const original = useBillingStore.getState().fetchMe;
      useBillingStore.setState({
        fetchMe,
        pending: false,
        me: { tier: 'premium' } as never,
      });
      try {
        const ws = createMockWsService();
        renderHook(() => useWebSocketMessages(ws as never));
        const handler = ws.handlers.get('entitlements_changed');
        act(() =>
          handler?.({
            type: 'entitlements_changed',
            data: { ...FREE_ENTITLEMENT, tier: 'premium' },
          })
        );
        expect(fetchMe).toHaveBeenCalledTimes(1);
      } finally {
        useBillingStore.setState({ fetchMe: original, me: null });
      }
    });

    it('re-reads the subscription and nudges once on a Wing invite (#2033 PR-5)', async () => {
      const fetchMe = vi.fn().mockResolvedValue(undefined);
      const original = useBillingStore.getState().fetchMe;
      useBillingStore.setState({ fetchMe });
      const { desktopNotificationService } =
        await import('@/renderer/services/system/desktopNotificationService');
      const notify = vi.spyOn(desktopNotificationService, 'notify').mockImplementation(() => {});
      vi.spyOn(desktopNotificationService, 'shouldNotifyAccount').mockReturnValue(true);
      try {
        const ws = createMockWsService();
        renderHook(() => useWebSocketMessages(ws as never));
        act(() =>
          ws.handlers.get('subscription_seat_invite')?.({
            type: 'subscription_seat_invite',
            data: { invite_id: 'seat-1', expires_at: '2026-10-31T00:00:00Z' },
          })
        );
        expect(fetchMe).toHaveBeenCalledTimes(1);
        expect(mockPlay).toHaveBeenCalledWith('friend-request');
        expect(notify).toHaveBeenCalledWith(
          expect.objectContaining({ title: 'Wing invite', targetType: 'account' })
        );

        act(() =>
          ws.handlers.get('subscription_seat_updated')?.({
            type: 'subscription_seat_updated',
            data: { seat_id: 'seat-1', state: 'active' },
          })
        );
        expect(fetchMe).toHaveBeenCalledTimes(2);
        expect(notify).toHaveBeenCalledTimes(1);

        act(() =>
          ws.handlers.get('subscription_boost_slot_updated')?.({
            type: 'subscription_boost_slot_updated',
            data: { slot_id: 'slot-1', tier: 'mach2', assigned_server_id: 'srv-1' },
          })
        );
        expect(fetchMe).toHaveBeenCalledTimes(3);

        const hydrateSpy = vi
          .spyOn(useSubscriptionStore.getState(), 'hydrate')
          .mockResolvedValue(undefined);
        hydrateSpy.mockClear();
        act(() =>
          ws.handlers.get('subscription_grace_started')?.({
            type: 'subscription_grace_started',
            data: { source_plan: 'squadron4_mach2', grace_until: '2027-01-12T00:00:00Z' },
          })
        );
        expect(fetchMe).toHaveBeenCalledTimes(4);
        expect(hydrateSpy).toHaveBeenCalled();
      } finally {
        useBillingStore.setState({ fetchMe: original });
        vi.restoreAllMocks();
      }
    });

    it('keeps a Wing invite silent under DND but still re-reads (#2033 PR-5)', async () => {
      const fetchMe = vi.fn().mockResolvedValue(undefined);
      const original = useBillingStore.getState().fetchMe;
      useBillingStore.setState({ fetchMe });
      useMemberStore.setState({ selfStatus: 'dnd' });
      const { desktopNotificationService } =
        await import('@/renderer/services/system/desktopNotificationService');
      const notify = vi.spyOn(desktopNotificationService, 'notify').mockImplementation(() => {});
      try {
        const ws = createMockWsService();
        renderHook(() => useWebSocketMessages(ws as never));
        act(() =>
          ws.handlers.get('subscription_seat_invite')?.({
            type: 'subscription_seat_invite',
            data: { invite_id: 'seat-1', expires_at: '2026-10-31T00:00:00Z' },
          })
        );
        expect(fetchMe).toHaveBeenCalledTimes(1);
        expect(mockPlay).not.toHaveBeenCalledWith('friend-request');
        expect(notify).not.toHaveBeenCalled();
      } finally {
        useBillingStore.setState({ fetchMe: original });
        useMemberStore.setState({ selfStatus: 'online' });
        vi.restoreAllMocks();
      }
    });

    it('re-reads the subscription after the reconnect hydrate while Confirming (#2033)', async () => {
      const fetchMe = vi.fn().mockResolvedValue(undefined);
      const original = useBillingStore.getState().fetchMe;
      useBillingStore.setState({ fetchMe });
      vi.spyOn(useSubscriptionStore.getState(), 'hydrate').mockResolvedValue(undefined);
      try {
        const ws = createMockWsService();
        renderHook(() => useWebSocketMessages(ws as never));
        act(() => ws.emitConnectionChange(ConnectionState.CONNECTED));
        await Promise.resolve();
        expect(fetchMe).not.toHaveBeenCalled();

        useBillingStore.setState({ pending: true });
        act(() => ws.emitConnectionChange(ConnectionState.CONNECTED));
        await vi.waitFor(() => expect(fetchMe).toHaveBeenCalledTimes(1));
      } finally {
        useBillingStore.setState({ fetchMe: original });
      }
    });

    it('re-reads loaded billing details after the reconnect hydrate (#2033)', async () => {
      const fetchMe = vi.fn().mockResolvedValue(undefined);
      const original = useBillingStore.getState().fetchMe;
      useBillingStore.setState({ fetchMe, pending: false, me: { tier: 'premium' } as never });
      vi.spyOn(useSubscriptionStore.getState(), 'hydrate').mockResolvedValue(undefined);
      try {
        const ws = createMockWsService();
        renderHook(() => useWebSocketMessages(ws as never));
        act(() => ws.emitConnectionChange(ConnectionState.CONNECTED));
        await vi.waitFor(() => expect(fetchMe).toHaveBeenCalledTimes(1));
      } finally {
        useBillingStore.setState({ fetchMe: original, me: null });
      }
    });
  });

  describe('voice roster v2, rapid join->leave fencing & soft-presence', () => {
    const CH_1 = '11111111-1111-4111-8111-111111111111';
    const SRV_1 = '22222222-2222-4222-8222-222222222222';
    const DM_1 = '33333333-3333-4333-8333-333333333333';
    const USER_SELF = '44444444-4444-4444-8444-444444444444';
    const USER_BOB = '55555555-5555-4555-8555-555555555555';

    it('hydrates channelVoiceMembers, activeDMCalls, and softDisconnectPrompt from voice_roster_snapshot', () => {
      const ws = createMockWsService();
      renderHook(() => useWebSocketMessages(ws as never));
      const handler = ws.handlers.get('voice_roster_snapshot');
      expect(handler).toBeDefined();

      const futureExpiry = new Date(Date.now() + 45_000).toISOString();
      act(() => {
        handler?.({
          type: 'voice_roster_snapshot',
          data: {
            snapshot_ts_us: 1_796_936_224_123_456,
            server_channels: {
              [CH_1]: {
                server_id: SRV_1,
                participants: [
                  {
                    user_id: USER_BOB,
                    username: 'bob',
                    display_name: 'Bob',
                    avatar_url: '/api/v1/media/avatars/bob',
                    is_muted: true,
                    is_deafened: false,
                    is_video_on: false,
                    is_screen_sharing: false,
                    server_muted: false,
                    server_deafened: false,
                    joined_at: '2026-12-10T20:55:00.000000Z',
                    connection_state: 'connected',
                    disconnected_at: null,
                    disconnect_expires_at: null,
                    event_ts_us: 1_000,
                  },
                ],
              },
            },
            dm_calls: {
              [DM_1]: {
                call_id: null,
                is_group: false,
                participants: [
                  {
                    user_id: USER_BOB,
                    username: 'bob',
                    display_name: 'Bob',
                    avatar_url: null,
                    is_muted: false,
                    is_deafened: false,
                    is_video_on: false,
                    is_screen_sharing: false,
                    server_muted: false,
                    server_deafened: false,
                    joined_at: '2026-12-10T20:55:00.000000Z',
                    connection_state: 'soft_disconnected',
                    disconnected_at: '2026-12-10T20:57:00.000000Z',
                    disconnect_expires_at: futureExpiry,
                    event_ts_us: 2_000,
                  },
                ],
              },
            },
            self_soft_disconnect: {
              scope: 'server_channel',
              server_id: SRV_1,
              server_name: 'Ops',
              channel_id: CH_1,
              channel_name: 'Standup',
              disconnected_at: '2026-12-10T20:57:00.000000Z',
              disconnect_expires_at: futureExpiry,
            },
          },
        });
      });

      const voice = useVoiceStore.getState();
      expect(voice.hasVoiceRosterSnapshot).toBe(true);
      expect(voice.channelVoiceMembers[CH_1]).toHaveLength(1);
      expect(voice.channelVoiceMembers[CH_1]?.[0]?.avatarUrl).toBe('/api/v1/media/avatars/bob');
      expect(voice.activeDMCalls[DM_1]?.participants[USER_BOB]?.connectionState).toBe(
        'soft_disconnected'
      );
      expect(voice.softDisconnectPrompt).toMatchObject({
        scope: 'server_channel',
        channelId: CH_1,
        channelName: 'Standup',
        serverName: 'Ops',
        coldStart: true,
        authGeneration: useAuthStore.getState().authGeneration,
      });
    });

    it('populates enriched fields on voice_state_update(joined) with ZERO 2s REST refetch timer', async () => {
      vi.useFakeTimers();
      try {
        const { apiFetch: mockApiFetch } = await import('@/renderer/services/system/apiClient');
        vi.mocked(mockApiFetch).mockClear();

        const ws = createMockWsService();
        renderHook(() => useWebSocketMessages(ws as never));
        const handler = ws.handlers.get('voice_state_update');

        act(() => {
          handler?.({
            type: 'voice_state_update',
            data: {
              channel_id: CH_1,
              action: 'joined',
              user_id: USER_BOB,
              username: 'bob',
              display_name: 'Bob',
              avatar_url: '/api/v1/media/avatars/bob',
              is_muted: true,
              is_deafened: false,
              server_muted: true,
              server_deafened: false,
              connection_state: 'connected',
              event_ts_us: 5_000,
            },
          });
        });

        await act(async () => {
          vi.advanceTimersByTime(5_000);
        });

        expect(mockApiFetch).not.toHaveBeenCalled();
        expect(useVoiceStore.getState().channelVoiceMembers[CH_1]?.[0]).toMatchObject({
          userId: USER_BOB,
          username: 'bob',
          displayName: 'Bob',
          avatarUrl: '/api/v1/media/avatars/bob',
          isMuted: true,
          isDeafened: false,
          serverMuted: true,
          serverDeafened: false,
          connectionState: 'connected',
          disconnectedAt: null,
          disconnectExpiresAt: null,
          eventTsUs: 5_000,
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it('drops stale joined frame after left at higher or equal event_ts_us (Review Focus #1)', () => {
      const ws = createMockWsService();
      renderHook(() => useWebSocketMessages(ws as never));
      const handler = ws.handlers.get('voice_state_update');

      act(() => {
        handler?.({
          type: 'voice_state_update',
          data: {
            channel_id: CH_1,
            action: 'left',
            user_id: USER_SELF,
            event_ts_us: 200,
          },
        });
        // Late joined with older tsUs
        handler?.({
          type: 'voice_state_update',
          data: {
            channel_id: CH_1,
            action: 'joined',
            user_id: USER_SELF,
            username: 'me',
            event_ts_us: 100,
          },
        });
        // Same-microsecond tie: joined (rank 1) < left (rank 3)
        handler?.({
          type: 'voice_state_update',
          data: {
            channel_id: CH_1,
            action: 'joined',
            user_id: USER_SELF,
            username: 'me',
            event_ts_us: 200,
          },
        });
      });

      expect(useVoiceStore.getState().channelVoiceMembers[CH_1]).toBeUndefined();
    });

    it('marks participant soft_disconnected without chime and suppresses join chime on reclaim', () => {
      const ws = createMockWsService();
      useUserStore.setState({ user: { id: USER_SELF, username: 'me' } as never });
      useVoiceStore.setState({ activeChannelId: CH_1 });
      useVoiceStore.getState().addChannelVoiceMember(CH_1, {
        userId: USER_BOB,
        username: 'bob',
        isMuted: false,
        isDeafened: false,
        serverMuted: false,
        serverDeafened: false,
      });

      renderHook(() => useWebSocketMessages(ws as never));
      const handler = ws.handlers.get('voice_state_update');

      act(() => {
        handler?.({
          type: 'voice_state_update',
          data: {
            channel_id: CH_1,
            action: 'soft_disconnected',
            user_id: USER_BOB,
            disconnected_at: '2026-12-10T20:57:00.000Z',
            disconnect_expires_at: '2026-12-10T20:58:00.000Z',
            event_ts_us: 300,
          },
        });
      });

      expect(useVoiceStore.getState().channelVoiceMembers[CH_1]?.[0]).toMatchObject({
        userId: USER_BOB,
        connectionState: 'soft_disconnected',
        disconnectedAt: '2026-12-10T20:57:00.000Z',
      });
      expect(mockPlay).not.toHaveBeenCalled();

      // Reclaim with reclaimed: true -> clears disconnect, no user-join chime
      act(() => {
        handler?.({
          type: 'voice_state_update',
          data: {
            channel_id: CH_1,
            action: 'joined',
            user_id: USER_BOB,
            username: 'bob',
            reclaimed: true,
            event_ts_us: 400,
          },
        });
      });

      expect(useVoiceStore.getState().channelVoiceMembers[CH_1]?.[0]).toMatchObject({
        userId: USER_BOB,
        connectionState: 'connected',
        disconnectedAt: null,
        disconnectExpiresAt: null,
      });
      expect(mockPlay).not.toHaveBeenCalled();
    });

    it('prunes channelVoiceMembers and clears matching softDisconnectPrompt on channel_access_revoked', () => {
      const ws = createMockWsService();
      useVoiceStore.getState().addChannelVoiceMember(CH_1, {
        userId: USER_BOB,
        username: 'bob',
        isMuted: false,
        isDeafened: false,
        serverMuted: false,
        serverDeafened: false,
      });
      useVoiceStore.getState().setSoftDisconnectPrompt({
        scope: 'server_channel',
        serverId: SRV_1,
        serverName: 'Ops',
        channelId: CH_1,
        channelName: 'Standup',
        disconnectedAt: '2026-12-10T20:57:00.000Z',
        disconnectExpiresAt: '2026-12-10T20:58:00.000Z',
        coldStart: true,
        privacyIntent: null,
        authGeneration: useAuthStore.getState().authGeneration,
        mode: 'countdown',
      });

      renderHook(() => useWebSocketMessages(ws as never));
      const handler = ws.handlers.get('channel_access_revoked');

      act(() => {
        handler?.({
          type: 'channel_access_revoked',
          data: {
            channel_id: CH_1,
            server_id: SRV_1,
            reason: 'temp_access_revoked',
          },
        });
      });

      expect(useVoiceStore.getState().channelVoiceMembers[CH_1]).toBeUndefined();
      expect(useVoiceStore.getState().softDisconnectPrompt).toBeNull();
      expect(mockReleaseVoiceJoin).toHaveBeenCalledTimes(1);
    });

    it('preserves softDisconnectPrompt on matching joined echo while mode is rejoining, but clears on left or different scope (D-3)', () => {
      const ws = createMockWsService();
      useUserStore.setState({ user: { id: USER_SELF, username: 'me' } as never });
      const OTHER_CH = '99999999-9999-4999-8999-999999999999';

      renderHook(() => useWebSocketMessages(ws as never));
      const voiceHandler = ws.handlers.get('voice_state_update');
      const dmHandler = ws.handlers.get('dm_voice_state_update');

      // 1. Server channel: matching joined during mode === 'rejoining' preserves prompt
      useVoiceStore.getState().setSoftDisconnectPrompt({
        scope: 'server_channel',
        serverId: SRV_1,
        serverName: 'Ops',
        channelId: CH_1,
        channelName: 'Standup',
        disconnectedAt: '2026-12-10T20:57:00.000Z',
        disconnectExpiresAt: '2026-12-10T20:58:00.000Z',
        coldStart: true,
        privacyIntent: null,
        authGeneration: useAuthStore.getState().authGeneration,
        mode: 'rejoining',
      });
      act(() => {
        voiceHandler?.({
          type: 'voice_state_update',
          data: {
            channel_id: CH_1,
            action: 'joined',
            user_id: USER_SELF,
            username: 'me',
            reclaimed: true,
            event_ts_us: 600,
          },
        });
      });
      expect(useVoiceStore.getState().softDisconnectPrompt?.mode).toBe('rejoining');

      // Matching left STILL clears immediately during mode === 'rejoining'
      act(() => {
        voiceHandler?.({
          type: 'voice_state_update',
          data: {
            channel_id: CH_1,
            action: 'left',
            user_id: USER_SELF,
            event_ts_us: 601,
          },
        });
      });
      expect(useVoiceStore.getState().softDisconnectPrompt).toBeNull();

      // 2. DM call: matching joined during mode === 'rejoining' preserves prompt
      useVoiceStore.getState().setSoftDisconnectPrompt({
        scope: 'dm_call',
        conversationId: DM_1,
        conversationName: 'Alice',
        isGroup: false,
        callId: null,
        disconnectedAt: '2026-12-10T20:57:00.000Z',
        disconnectExpiresAt: '2026-12-10T20:58:00.000Z',
        coldStart: true,
        privacyIntent: null,
        authGeneration: useAuthStore.getState().authGeneration,
        mode: 'rejoining',
      });
      act(() => {
        dmHandler?.({
          type: 'dm_voice_state_update',
          data: {
            conversation_id: DM_1,
            action: 'joined',
            user_id: USER_SELF,
            username: 'me',
            total: 2,
            event_ts_us: 700,
          },
        });
      });
      expect(useVoiceStore.getState().softDisconnectPrompt?.mode).toBe('rejoining');

      // Joining a DIFFERENT scope (server channel OTHER_CH) clears the DM prompt immediately
      act(() => {
        voiceHandler?.({
          type: 'voice_state_update',
          data: {
            channel_id: OTHER_CH,
            action: 'joined',
            user_id: USER_SELF,
            username: 'me',
            event_ts_us: 701,
          },
        });
      });
      expect(useVoiceStore.getState().softDisconnectPrompt).toBeNull();
    });

    it('legacy REST fallback omits client wall-clock so skewed client clock cannot ghost a recently-left user back in (D-1)', async () => {
      vi.useFakeTimers();
      try {
        const { apiFetch: mockApiFetch } = await import('@/renderer/services/system/apiClient');
        vi.mocked(mockApiFetch).mockReset();

        const ws = createMockWsService();
        renderHook(() => useWebSocketMessages(ws as never));
        const handler = ws.handlers.get('voice_state_update');

        // Server clock is 60s behind client Date.now(); server already recorded USER_BOB left
        const skewedServerLeftUs = (Date.now() - 60_000) * 1000;
        useVoiceStore.getState().recordVoiceEventCursor(CH_1, USER_BOB, skewedServerLeftUs, 3);

        // Legacy REST returns USER_BOB without event_ts_us and a fresh user without cursor
        const USER_CAROL = '550e8400-e29b-41d4-a716-446655440099';
        vi.mocked(mockApiFetch).mockResolvedValueOnce({
          ok: true,
          json: () =>
            Promise.resolve({
              participants: [
                { user_id: USER_BOB, username: 'bob' },
                { user_id: USER_CAROL, username: 'carol' },
              ],
            }),
        } as never);

        // Trigger legacy REST fallback via joined without username
        act(() => {
          handler?.({
            type: 'voice_state_update',
            data: {
              channel_id: CH_1,
              action: 'joined',
              user_id: USER_CAROL,
            },
          });
        });

        await act(async () => {
          await vi.advanceTimersByTimeAsync(2_100);
        });

        const members = useVoiceStore.getState().channelVoiceMembers[CH_1] ?? [];
        // USER_BOB has an existing server `left` cursor -> MUST NOT be ghosted back in!
        expect(members.map((m) => m.userId)).toEqual([USER_CAROL]);
        // Must NOT poison voiceEventCursor for USER_CAROL with client wall clock
        expect(useVoiceStore.getState().voiceEventCursor[CH_1]?.[USER_CAROL]).toBeUndefined();
      } finally {
        vi.useRealTimers();
      }
    });

    it('legacy REST fallback preserves connected peers, hydrates same-timestamp joined without username, keeps newer non-left state, and rejects departed peers (D-8)', async () => {
      vi.useFakeTimers();
      try {
        const { apiFetch: mockApiFetch } = await import('@/renderer/services/system/apiClient');
        vi.mocked(mockApiFetch).mockReset();

        const ws = createMockWsService();
        renderHook(() => useWebSocketMessages(ws as never));
        const handler = ws.handlers.get('voice_state_update');

        const USER_ALICE = '550e8400-e29b-41d4-a716-446655440011';
        const USER_CAROL = '550e8400-e29b-41d4-a716-446655440012';
        const USER_DAVE = '550e8400-e29b-41d4-a716-446655440013';

        // (i) USER_ALICE is connected with a recorded `joined` cursor (will receive untimestamped REST entry)
        useVoiceStore.getState().recordVoiceEventCursor(CH_1, USER_ALICE, 1_000, 1);
        useVoiceStore.getState().addChannelVoiceMember(CH_1, {
          userId: USER_ALICE,
          username: 'alice',
          isMuted: false,
          isDeafened: false,
          serverMuted: false,
          serverDeafened: false,
          connectionState: 'connected',
        });

        // (iii) USER_DAVE has a newer live `soft_disconnected` cursor at ts=3000 in the roster
        useVoiceStore.getState().recordVoiceEventCursor(CH_1, USER_DAVE, 3_000, 2);
        useVoiceStore.getState().addChannelVoiceMember(CH_1, {
          userId: USER_DAVE,
          username: 'dave',
          isMuted: false,
          isDeafened: false,
          serverMuted: false,
          serverDeafened: false,
          connectionState: 'soft_disconnected',
          disconnectedAt: '2026-12-10T20:57:00.000Z',
          disconnectExpiresAt: '2026-12-10T20:58:00.000Z',
          eventTsUs: 3_000,
        });

        // (iv) USER_BOB already departed (`left` cursor at ts=2500)
        useVoiceStore.getState().recordVoiceEventCursor(CH_1, USER_BOB, 2_500, 3);

        vi.mocked(mockApiFetch).mockResolvedValueOnce({
          ok: true,
          json: () =>
            Promise.resolve({
              participants: [
                // (i) Untimestamped REST entry for connected peer with existing `joined` cursor -> survive
                { user_id: USER_ALICE, username: 'alice' },
                // (ii) Same-timestamp REST entry hydrating USER_CAROL whose `joined` lacked username -> hydrate
                {
                  user_id: USER_CAROL,
                  username: 'carol',
                  display_name: 'Carol',
                  event_ts_us: 2_000,
                },
                // (iii) Stale REST entry (ts=1500 < 3000) for USER_DAVE -> preserve newer live soft_disconnected state
                {
                  user_id: USER_DAVE,
                  username: 'dave',
                  connection_state: 'connected',
                  event_ts_us: 1_500,
                },
                // (iv) Departed peer with `left` cursor -> rejected
                { user_id: USER_BOB, username: 'bob' },
              ],
            }),
        } as never);

        // (ii) Trigger REST fallback via timestamped `joined` delta without username (records cursor ts=2000, rank=joined)
        act(() => {
          handler?.({
            type: 'voice_state_update',
            data: {
              channel_id: CH_1,
              action: 'joined',
              user_id: USER_CAROL,
              event_ts_us: 2_000,
            },
          });
        });

        await act(async () => {
          await vi.advanceTimersByTimeAsync(2_100);
        });

        const members = useVoiceStore.getState().channelVoiceMembers[CH_1] ?? [];
        const byId = new Map(members.map((m) => [m.userId, m]));

        // (i) Connected peer survives untimestamped fallback
        expect(byId.get(USER_ALICE)).toMatchObject({ userId: USER_ALICE, username: 'alice' });
        // (ii) Same-timestamp joined peer is hydrated with username & displayName
        expect(byId.get(USER_CAROL)).toMatchObject({
          userId: USER_CAROL,
          username: 'carol',
          displayName: 'Carol',
        });
        // (iii) Newer non-left live state is preserved over stale REST entry
        expect(byId.get(USER_DAVE)).toMatchObject({
          userId: USER_DAVE,
          connectionState: 'soft_disconnected',
          eventTsUs: 3_000,
        });
        // (iv) Departed peer remains rejected
        expect(byId.get(USER_BOB)).toBeUndefined();
      } finally {
        vi.useRealTimers();
      }
    });

    it('drops stale in-flight legacy REST fallback if channel_access_revoked or voice_roster_snapshot lands before response (LOW 1)', async () => {
      const { apiFetch: mockApiFetch } = await import('@/renderer/services/system/apiClient');
      vi.mocked(mockApiFetch).mockReset();

      const ws = createMockWsService();
      renderHook(() => useWebSocketMessages(ws as never));
      const voiceHandler = ws.handlers.get('voice_state_update');
      const revokeHandler = ws.handlers.get('channel_access_revoked');
      const snapshotHandler = ws.handlers.get('voice_roster_snapshot');

      // Case 1: channel_access_revoked lands while legacy REST fallback is in flight
      let resolveRevokedFetch!: (value: unknown) => void;
      vi.mocked(mockApiFetch).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveRevokedFetch = resolve;
          }) as never
      );

      act(() => {
        voiceHandler?.({
          type: 'voice_state_update',
          data: {
            channel_id: CH_1,
            action: 'joined',
            user_id: USER_BOB,
          },
        });
      });

      // Channel access revoked BEFORE the REST fetch settles (even with empty cached members)
      act(() => {
        revokeHandler?.({
          type: 'channel_access_revoked',
          data: {
            channel_id: CH_1,
            server_id: SRV_1,
            reason: 'temp_access_revoked',
          },
        });
      });

      await act(async () => {
        resolveRevokedFetch({
          ok: true,
          json: async () => ({
            participants: [{ user_id: USER_BOB, username: 'bob' }],
          }),
        });
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(useVoiceStore.getState().channelVoiceMembers[CH_1]).toBeUndefined();

      // Case 2: authoritative voice_roster_snapshot lands while legacy REST fallback is in flight
      const CH_SNAP = '88888888-8888-4888-8888-888888888888';
      let resolveSnapshotRaceFetch!: (value: unknown) => void;
      vi.mocked(mockApiFetch).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSnapshotRaceFetch = resolve;
          }) as never
      );

      act(() => {
        voiceHandler?.({
          type: 'voice_state_update',
          data: {
            channel_id: CH_SNAP,
            action: 'joined',
            user_id: USER_BOB,
          },
        });
      });

      act(() => {
        snapshotHandler?.({
          type: 'voice_roster_snapshot',
          data: {
            snapshot_ts_us: Date.now() * 1000,
            server_channels: {},
            dm_calls: {},
            self_soft_disconnect: null,
          },
        });
      });

      await act(async () => {
        resolveSnapshotRaceFetch({
          ok: true,
          json: async () => ({
            participants: [{ user_id: USER_BOB, username: 'bob' }],
          }),
        });
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(useVoiceStore.getState().channelVoiceMembers[CH_SNAP]).toBeUndefined();
    });

    it('scopes legacy REST prune fencing per channel so unrelated channel or DM prunes do not abort an in-flight fetch (DS-3)', async () => {
      const { apiFetch: mockApiFetch } = await import('@/renderer/services/system/apiClient');
      vi.mocked(mockApiFetch).mockReset();

      const ws = createMockWsService();
      renderHook(() => useWebSocketMessages(ws as never));
      const voiceHandler = ws.handlers.get('voice_state_update');
      const revokeHandler = ws.handlers.get('channel_access_revoked');
      const dmDeletedHandler = ws.handlers.get('dm_group_deleted');

      const OTHER_CH = '77777777-7777-4777-8777-777777777777';
      let resolveCh1Fetch!: (value: unknown) => void;
      vi.mocked(mockApiFetch).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveCh1Fetch = resolve;
          }) as never
      );

      act(() => {
        voiceHandler?.({
          type: 'voice_state_update',
          data: {
            channel_id: CH_1,
            action: 'joined',
            user_id: USER_BOB,
          },
        });
      });

      // Prune an unrelated channel AND delete a DM while CH_1's legacy REST fetch is in flight
      act(() => {
        revokeHandler?.({
          type: 'channel_access_revoked',
          data: {
            channel_id: OTHER_CH,
            server_id: SRV_1,
            reason: 'temp_access_revoked',
          },
        });
        dmDeletedHandler?.({
          type: 'dm_group_deleted',
          data: { conversation_id: DM_1 },
        });
      });

      await act(async () => {
        resolveCh1Fetch({
          ok: true,
          json: async () => ({
            participants: [{ user_id: USER_BOB, username: 'bob' }],
          }),
        });
        await Promise.resolve();
        await Promise.resolve();
      });

      // CH_1 itself was NOT pruned -> its REST hydration succeeds
      expect(useVoiceStore.getState().channelVoiceMembers[CH_1]?.[0]).toMatchObject({
        userId: USER_BOB,
        username: 'bob',
      });
    });

    it('legacy REST fallback preserves a live peer who joined via WS while the REST fetch was pending', async () => {
      vi.useFakeTimers();
      try {
        const { apiFetch: mockApiFetch } = await import('@/renderer/services/system/apiClient');
        vi.mocked(mockApiFetch).mockReset();

        const ws = createMockWsService();
        renderHook(() => useWebSocketMessages(ws as never));
        const handler = ws.handlers.get('voice_state_update');

        const USER_CAROL = '550e8400-e29b-41d4-a716-446655440012';
        const USER_EVE = '550e8400-e29b-41d4-a716-446655440014';

        // REST response built before USER_EVE joined (max event_ts_us = 2000)
        vi.mocked(mockApiFetch).mockResolvedValueOnce({
          ok: true,
          json: () =>
            Promise.resolve({
              participants: [
                {
                  user_id: USER_CAROL,
                  username: 'carol',
                  event_ts_us: 2_000,
                },
              ],
            }),
        } as never);

        // Trigger delayed REST fallback via username-less joined for USER_CAROL
        act(() => {
          handler?.({
            type: 'voice_state_update',
            data: {
              channel_id: CH_1,
              action: 'joined',
              user_id: USER_CAROL,
              event_ts_us: 2_000,
            },
          });
        });

        // While the REST fetch is still pending, USER_EVE joins with full username at ts=4000
        act(() => {
          handler?.({
            type: 'voice_state_update',
            data: {
              channel_id: CH_1,
              action: 'joined',
              user_id: USER_EVE,
              username: 'eve',
              event_ts_us: 4_000,
            },
          });
        });

        await act(async () => {
          await vi.advanceTimersByTimeAsync(2_100);
        });

        const members = useVoiceStore.getState().channelVoiceMembers[CH_1] ?? [];
        const byId = new Map(members.map((m) => [m.userId, m]));
        expect(byId.get(USER_CAROL)).toMatchObject({ userId: USER_CAROL, username: 'carol' });
        expect(byId.get(USER_EVE)).toMatchObject({ userId: USER_EVE, username: 'eve' });
      } finally {
        vi.useRealTimers();
      }
    });

    it('does not let an earlier named legacy refresh remove a later join', async () => {
      const { apiFetch: mockApiFetch } = await import('@/renderer/services/system/apiClient');
      vi.mocked(mockApiFetch).mockReset();
      const USER_CAROL = '550e8400-e29b-41d4-a716-446655440012';

      let resolveAliceFetch!: (value: unknown) => void;
      let resolveBobFetch!: (value: unknown) => void;
      vi.mocked(mockApiFetch)
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveAliceFetch = resolve;
            }) as never
        )
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveBobFetch = resolve;
            }) as never
        );

      const ws = createMockWsService();
      renderHook(() => useWebSocketMessages(ws as never));
      const handler = ws.handlers.get('voice_state_update');

      act(() => {
        handler?.({
          type: 'voice_state_update',
          data: { channel_id: CH_1, action: 'joined', user_id: USER_BOB, username: 'bob' },
        });
        handler?.({
          type: 'voice_state_update',
          data: {
            channel_id: CH_1,
            action: 'joined',
            user_id: USER_CAROL,
            username: 'carol',
          },
        });
      });

      await act(async () => {
        resolveBobFetch({
          ok: true,
          json: async () => ({
            participants: [
              { user_id: USER_BOB, username: 'bob' },
              {
                user_id: USER_CAROL,
                username: 'carol',
                avatar_url: 'https://example.com/carol.png',
                is_muted: true,
              },
            ],
          }),
        });
        await Promise.resolve();
        await Promise.resolve();
      });

      await act(async () => {
        resolveAliceFetch({
          ok: true,
          json: async () => ({
            participants: [{ user_id: USER_BOB, username: 'bob' }],
          }),
        });
        await Promise.resolve();
        await Promise.resolve();
      });

      const byId = new Map(
        (useVoiceStore.getState().channelVoiceMembers[CH_1] ?? []).map((member) => [
          member.userId,
          member,
        ])
      );
      expect(byId.get(USER_BOB)).toMatchObject({ userId: USER_BOB, username: 'bob' });
      expect(byId.get(USER_CAROL)).toMatchObject({
        userId: USER_CAROL,
        avatarUrl: 'https://example.com/carol.png',
        isMuted: true,
      });
    });

    it('does not re-add a named legacy participant who left during its refresh', async () => {
      const { apiFetch: mockApiFetch } = await import('@/renderer/services/system/apiClient');
      vi.mocked(mockApiFetch).mockReset();

      let resolveFetch!: (value: unknown) => void;
      vi.mocked(mockApiFetch).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFetch = resolve;
          }) as never
      );

      const ws = createMockWsService();
      renderHook(() => useWebSocketMessages(ws as never));
      const handler = ws.handlers.get('voice_state_update');

      act(() => {
        handler?.({
          type: 'voice_state_update',
          data: { channel_id: CH_1, action: 'joined', user_id: USER_BOB, username: 'bob' },
        });
        handler?.({
          type: 'voice_state_update',
          data: { channel_id: CH_1, action: 'left', user_id: USER_BOB },
        });
      });

      await act(async () => {
        resolveFetch({
          ok: true,
          json: async () => ({
            participants: [{ user_id: USER_BOB, username: 'bob' }],
          }),
        });
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(useVoiceStore.getState().channelVoiceMembers[CH_1]).toBeUndefined();
    });

    it('clears softDisconnectPrompt on multi-device joined/left for selfId', () => {
      const ws = createMockWsService();
      useUserStore.setState({ user: { id: USER_SELF, username: 'me' } as never });
      useVoiceStore.getState().setSoftDisconnectPrompt({
        scope: 'server_channel',
        serverId: SRV_1,
        serverName: 'Ops',
        channelId: CH_1,
        channelName: 'Standup',
        disconnectedAt: '2026-12-10T20:57:00.000Z',
        disconnectExpiresAt: '2026-12-10T20:58:00.000Z',
        coldStart: true,
        privacyIntent: null,
        authGeneration: useAuthStore.getState().authGeneration,
        mode: 'countdown',
      });

      renderHook(() => useWebSocketMessages(ws as never));
      const handler = ws.handlers.get('voice_state_update');

      act(() => {
        handler?.({
          type: 'voice_state_update',
          data: {
            channel_id: CH_1,
            action: 'joined',
            user_id: USER_SELF,
            username: 'me',
            reclaimed: true,
            event_ts_us: 500,
          },
        });
      });

      expect(useVoiceStore.getState().softDisconnectPrompt).toBeNull();
    });

    it('prunes channel, server, and DM voice rosters/cursors/counts/prompts on revocation, deletion, removal, and hide (H-1)', () => {
      const ws = createMockWsService();
      useUserStore.setState({ user: { id: USER_SELF, username: 'me' } as never });
      renderHook(() => useWebSocketMessages(ws as never));

      const voiceHandler = ws.handlers.get('voice_state_update');
      const channelDeletedHandler = ws.handlers.get('channel_deleted');
      const serverDeletedHandler = ws.handlers.get('server_deleted');
      const memberRemovedHandler = ws.handlers.get('member_removed');
      const dmRemovedHandler = ws.handlers.get('dm_participant_removed');
      const dmGroupDeletedHandler = ws.handlers.get('dm_group_deleted');
      const dmHiddenHandler = ws.handlers.get('dm_conversation_hidden');

      const CH_2 = '99999999-9999-4999-8999-999999999999';
      const SRV_2 = '88888888-8888-4888-8888-888888888888';
      const CH_SRV2 = '77777777-7777-4777-8777-777777777777';
      const DM_2 = '66666666-6666-4666-8666-666666666666';
      const DM_3 = '55555555-5555-4555-8555-555555555555';

      // 1. voice_state_update with server_id indexes channelServerById; channel_deleted prunes it
      act(() => {
        voiceHandler?.({
          type: 'voice_state_update',
          data: {
            channel_id: CH_1,
            server_id: SRV_1,
            action: 'joined',
            user_id: USER_BOB,
            username: 'bob',
            event_ts_us: 1000,
          },
        });
      });
      expect(useVoiceStore.getState().channelServerById[CH_1]).toBe(SRV_1);
      useVoiceStore.getState().setSoftDisconnectPrompt({
        scope: 'server_channel',
        serverId: SRV_1,
        serverName: 'Ops',
        channelId: CH_1,
        channelName: 'Standup',
        disconnectedAt: '2026-12-10T20:57:00.000Z',
        disconnectExpiresAt: '2026-12-10T20:58:00.000Z',
        coldStart: true,
        privacyIntent: null,
        authGeneration: useAuthStore.getState().authGeneration,
        mode: 'countdown',
      });
      act(() => {
        channelDeletedHandler?.({ type: 'channel_deleted', data: { channel_id: CH_1 } });
      });
      expect(useVoiceStore.getState().channelVoiceMembers[CH_1]).toBeUndefined();
      expect(useVoiceStore.getState().voiceEventCursor[CH_1]).toBeUndefined();
      expect(useVoiceStore.getState().channelServerById[CH_1]).toBeUndefined();
      expect(useVoiceStore.getState().softDisconnectPrompt).toBeNull();

      // 2. self member_removed prunes all channels belonging to SRV_1 (even unviewed) + serverVoiceCounts + prompt
      act(() => {
        voiceHandler?.({
          type: 'voice_state_update',
          data: {
            channel_id: CH_2,
            server_id: SRV_1,
            action: 'joined',
            user_id: USER_BOB,
            username: 'bob',
            event_ts_us: 2000,
          },
        });
      });
      useVoiceStore.getState().setServerVoiceCounts({ [SRV_1]: 1, [SRV_2]: 1 });
      useVoiceStore.getState().setSoftDisconnectPrompt({
        scope: 'server_channel',
        serverId: SRV_1,
        serverName: 'Ops',
        channelId: CH_2,
        channelName: 'Unviewed VC',
        disconnectedAt: '2026-12-10T20:57:00.000Z',
        disconnectExpiresAt: '2026-12-10T20:58:00.000Z',
        coldStart: true,
        privacyIntent: null,
        authGeneration: useAuthStore.getState().authGeneration,
        mode: 'countdown',
      });
      act(() => {
        memberRemovedHandler?.({
          type: 'member_removed',
          data: { server_id: SRV_1, user_id: USER_SELF },
        });
      });
      expect(useVoiceStore.getState().channelVoiceMembers[CH_2]).toBeUndefined();
      expect(useVoiceStore.getState().voiceEventCursor[CH_2]).toBeUndefined();
      expect(useVoiceStore.getState().channelServerById[CH_2]).toBeUndefined();
      expect(useVoiceStore.getState().serverVoiceCounts[SRV_1]).toBeUndefined();
      expect(useVoiceStore.getState().serverVoiceCounts[SRV_2]).toBe(1);
      expect(useVoiceStore.getState().softDisconnectPrompt).toBeNull();

      // 3. server_deleted prunes SRV_2
      act(() => {
        voiceHandler?.({
          type: 'voice_state_update',
          data: {
            channel_id: CH_SRV2,
            server_id: SRV_2,
            action: 'joined',
            user_id: USER_BOB,
            username: 'bob',
            event_ts_us: 3000,
          },
        });
      });
      act(() => {
        serverDeletedHandler?.({ type: 'server_deleted', data: { server_id: SRV_2 } });
      });
      expect(useVoiceStore.getState().channelVoiceMembers[CH_SRV2]).toBeUndefined();
      expect(useVoiceStore.getState().serverVoiceCounts[SRV_2]).toBeUndefined();

      // 4. self dm_participant_removed, dm_group_deleted, dm_conversation_hidden all prune DM voice state
      useVoiceStore.getState().seedActiveDMCall(DM_1, [USER_BOB], 2);
      useVoiceStore.getState().recordVoiceEventCursor(DM_1, USER_BOB, 100, 1);
      useVoiceStore.getState().setSoftDisconnectPrompt({
        scope: 'dm_call',
        conversationId: DM_1,
        conversationName: 'Group 1',
        isGroup: true,
        callId: null,
        disconnectedAt: '2026-12-10T20:57:00.000Z',
        disconnectExpiresAt: '2026-12-10T20:58:00.000Z',
        coldStart: true,
        privacyIntent: null,
        authGeneration: useAuthStore.getState().authGeneration,
        mode: 'countdown',
      });
      act(() => {
        dmRemovedHandler?.({
          type: 'dm_participant_removed',
          data: { conversation_id: DM_1, user_id: USER_SELF },
        });
      });
      expect(useVoiceStore.getState().activeDMCalls[DM_1]).toBeUndefined();
      expect(useVoiceStore.getState().voiceEventCursor[DM_1]).toBeUndefined();
      expect(useVoiceStore.getState().softDisconnectPrompt).toBeNull();

      useVoiceStore.getState().seedActiveDMCall(DM_2, [USER_BOB], 2);
      useVoiceStore.getState().recordVoiceEventCursor(DM_2, USER_BOB, 200, 1);
      act(() => {
        dmGroupDeletedHandler?.({
          type: 'dm_group_deleted',
          data: { conversation_id: DM_2 },
        });
      });
      expect(useVoiceStore.getState().activeDMCalls[DM_2]).toBeUndefined();
      expect(useVoiceStore.getState().voiceEventCursor[DM_2]).toBeUndefined();

      useVoiceStore.getState().seedActiveDMCall(DM_3, [USER_BOB], 2);
      useVoiceStore.getState().recordVoiceEventCursor(DM_3, USER_BOB, 300, 1);
      act(() => {
        dmHiddenHandler?.({
          type: 'dm_conversation_hidden',
          data: { conversation_id: DM_3, hidden_at: '2026-12-10T20:57:00.000Z' },
        });
      });
      // Nonterminal Hide MUST retain activeDMCalls and voiceEventCursor so reopening keeps ongoing call roster (DS-2)
      expect(useVoiceStore.getState().activeDMCalls[DM_3]?.participantIds).toEqual([USER_BOB]);
      expect(useVoiceStore.getState().voiceEventCursor[DM_3]?.[USER_BOB]).toEqual({
        tsUs: 300,
        rank: 1,
      });
    });

    it('preserves soft_disconnected state and updates moderation/mute flags on Self-Hosted #595 dm_voice_state_update payloads, and preserves enforcement on reclaim', () => {
      const ws = createMockWsService();
      const USER_CAROL = '550e8400-e29b-41d4-a716-446655440012';
      const disconnectedAt = '2026-12-10T20:57:00.000Z';
      const disconnectExpiresAt = '2026-12-10T20:58:00.000Z';
      const initialTsUs = 2_000;

      useUserStore.setState({ user: { id: USER_SELF, username: 'me' } as never });
      useVoiceStore.getState().setDMCall(true, DM_1);
      useVoiceStore.getState().setConnectionState('connected');
      useVoiceStore.getState().seedActiveDMCall(DM_1, [USER_BOB, USER_CAROL], 3, {
        isGroup: true,
        participants: [
          channelVoiceMemberFromApi({
            user_id: USER_BOB,
            username: 'bob',
            display_name: 'Bob',
            is_muted: false,
            is_deafened: false,
            server_muted: false,
            server_deafened: false,
            connection_state: 'soft_disconnected',
            disconnected_at: disconnectedAt,
            disconnect_expires_at: disconnectExpiresAt,
            event_ts_us: initialTsUs,
          }),
          channelVoiceMemberFromApi({
            user_id: USER_CAROL,
            username: 'carol',
            connection_state: 'connected',
            event_ts_us: 1_500,
          }),
        ],
      });
      useVoiceStore.getState().addParticipant({
        userId: USER_BOB,
        username: 'bob',
        displayName: 'Bob',
        isMuted: false,
        isDeafened: false,
        serverMuted: false,
        serverDeafened: false,
        isVideoOn: false,
        isScreenSharing: false,
        isSpeaking: false,
        connectionState: 'soft_disconnected',
        disconnectedAt,
        disconnectExpiresAt,
        eventTsUs: initialTsUs,
      });
      useVoiceStore
        .getState()
        .recordVoiceEventCursor(DM_1, USER_BOB, initialTsUs, VOICE_EVENT_RANK.soft_disconnected);

      renderHook(() => useWebSocketMessages(ws as never));
      const dmHandler = ws.handlers.get('dm_voice_state_update');
      expect(dmHandler).toBeDefined();

      const dispatchBroadcast = (
        action:
          | 'server_muted'
          | 'server_deafened'
          | 'server_undeafened'
          | 'server_unmuted'
          | 'muted'
          | 'unmuted'
          | 'video_on'
      ) => {
        act(() => {
          dmHandler?.({
            type: 'dm_voice_state_update',
            data: {
              conversation_id: DM_1,
              user_id: USER_BOB,
              action,
            },
          });
        });
      };

      const preservedSoftDisconnect = {
        connectionState: 'soft_disconnected' as const,
        disconnectedAt,
        disconnectExpiresAt,
        eventTsUs: initialTsUs,
      };

      dispatchBroadcast('server_muted');
      expect(useVoiceStore.getState().activeDMCalls[DM_1]?.participants[USER_BOB]).toMatchObject({
        ...preservedSoftDisconnect,
        serverMuted: true,
        serverDeafened: false,
      });
      expect(useVoiceStore.getState().participants[USER_BOB]).toMatchObject({
        ...preservedSoftDisconnect,
        serverMuted: true,
        serverDeafened: false,
      });

      dispatchBroadcast('server_deafened');
      expect(useVoiceStore.getState().activeDMCalls[DM_1]?.participants[USER_BOB]).toMatchObject({
        ...preservedSoftDisconnect,
        serverDeafened: true,
        serverMuted: true,
      });
      expect(useVoiceStore.getState().participants[USER_BOB]).toMatchObject({
        ...preservedSoftDisconnect,
        serverDeafened: true,
        serverMuted: true,
      });

      dispatchBroadcast('server_undeafened');
      expect(useVoiceStore.getState().activeDMCalls[DM_1]?.participants[USER_BOB]).toMatchObject({
        ...preservedSoftDisconnect,
        serverDeafened: false,
        serverMuted: false,
      });
      expect(useVoiceStore.getState().participants[USER_BOB]).toMatchObject({
        ...preservedSoftDisconnect,
        serverDeafened: false,
        serverMuted: false,
      });

      dispatchBroadcast('server_muted');
      dispatchBroadcast('server_unmuted');
      expect(useVoiceStore.getState().activeDMCalls[DM_1]?.participants[USER_BOB]).toMatchObject({
        ...preservedSoftDisconnect,
        serverMuted: false,
        serverDeafened: false,
      });
      expect(useVoiceStore.getState().participants[USER_BOB]).toMatchObject({
        ...preservedSoftDisconnect,
        serverMuted: false,
        serverDeafened: false,
      });

      dispatchBroadcast('muted');
      expect(useVoiceStore.getState().activeDMCalls[DM_1]?.participants[USER_BOB]).toMatchObject({
        ...preservedSoftDisconnect,
        isMuted: true,
      });
      expect(useVoiceStore.getState().participants[USER_BOB]).toMatchObject(
        preservedSoftDisconnect
      );

      dispatchBroadcast('unmuted');
      expect(useVoiceStore.getState().activeDMCalls[DM_1]?.participants[USER_BOB]).toMatchObject({
        ...preservedSoftDisconnect,
        isMuted: false,
      });
      expect(useVoiceStore.getState().participants[USER_BOB]).toMatchObject(
        preservedSoftDisconnect
      );

      dispatchBroadcast('video_on');
      expect(useVoiceStore.getState().activeDMCalls[DM_1]?.participants[USER_BOB]).toMatchObject({
        ...preservedSoftDisconnect,
        isMuted: false,
        serverMuted: false,
        serverDeafened: false,
      });
      expect(useVoiceStore.getState().participants[USER_BOB]).toMatchObject(
        preservedSoftDisconnect
      );

      // Enforce server_deafened while soft_disconnected, then reclaim via joined without overrides
      dispatchBroadcast('server_deafened');
      act(() => {
        dmHandler?.({
          type: 'dm_voice_state_update',
          data: {
            conversation_id: DM_1,
            user_id: USER_BOB,
            action: 'joined',
            reclaimed: true,
            event_ts_us: 3_000,
          },
        });
      });

      expect(useVoiceStore.getState().activeDMCalls[DM_1]?.participants[USER_BOB]).toMatchObject({
        connectionState: 'connected',
        disconnectedAt: null,
        disconnectExpiresAt: null,
        eventTsUs: 3_000,
        serverMuted: true,
        serverDeafened: true,
      });
      expect(useVoiceStore.getState().participants[USER_BOB]).toMatchObject({
        connectionState: 'connected',
        disconnectedAt: null,
        disconnectExpiresAt: null,
        eventTsUs: 3_000,
        serverMuted: true,
        serverDeafened: true,
      });
    });

    it('scopes Group DM enforcement participant updates to the active DM call and ignores unknown participants', () => {
      const ws = createMockWsService();
      const DM_2 = '66666666-6666-4666-8666-666666666666';
      const DM_INACTIVE = '77777777-7777-4777-8777-777777777777';
      const USER_UNKNOWN = '88888888-8888-4888-8888-888888888888';
      const disconnectedAt = '2026-12-10T20:57:00.000Z';
      const disconnectExpiresAt = '2026-12-10T20:58:00.000Z';

      useUserStore.setState({ user: { id: USER_SELF, username: 'me' } as never });
      useVoiceStore.getState().seedActiveDMCall(DM_1, [USER_BOB], 3, {
        isGroup: true,
        participants: [
          channelVoiceMemberFromApi({
            user_id: USER_BOB,
            username: 'bob',
            is_muted: false,
            server_muted: false,
            server_deafened: false,
            connection_state: 'soft_disconnected',
            disconnected_at: disconnectedAt,
            disconnect_expires_at: disconnectExpiresAt,
            event_ts_us: 2_000,
          }),
        ],
      });

      // 1. Local user is in a server voice channel CH_1 with USER_BOB
      useVoiceStore.getState().setActiveChannel(CH_1, 'Standup', SRV_1);
      useVoiceStore.getState().setDMCall(false);
      useVoiceStore.getState().addParticipant({
        userId: USER_BOB,
        username: 'bob',
        isMuted: false,
        isDeafened: false,
        serverMuted: false,
        serverDeafened: false,
        isVideoOn: false,
        isScreenSharing: false,
        isSpeaking: false,
        connectionState: 'connected',
      });

      renderHook(() => useWebSocketMessages(ws as never));
      const dmHandler = ws.handlers.get('dm_voice_state_update');
      expect(dmHandler).toBeDefined();

      act(() => {
        dmHandler?.({
          type: 'dm_voice_state_update',
          data: {
            conversation_id: DM_1,
            user_id: USER_BOB,
            action: 'server_muted',
          },
        });
      });

      expect(useVoiceStore.getState().activeDMCalls[DM_1]?.participants[USER_BOB]).toMatchObject({
        serverMuted: true,
        connectionState: 'soft_disconnected',
      });
      expect(useVoiceStore.getState().participants[USER_BOB]).toMatchObject({
        serverMuted: false,
        serverDeafened: false,
        connectionState: 'connected',
      });

      // 2. Local user is in a DIFFERENT DM call DM_2 with USER_BOB
      useVoiceStore.getState().setActiveChannel(null);
      useVoiceStore.getState().setDMCall(true, DM_2);

      act(() => {
        dmHandler?.({
          type: 'dm_voice_state_update',
          data: {
            conversation_id: DM_1,
            user_id: USER_BOB,
            action: 'server_deafened',
          },
        });
      });

      expect(useVoiceStore.getState().activeDMCalls[DM_1]?.participants[USER_BOB]).toMatchObject({
        serverDeafened: true,
        serverMuted: true,
        connectionState: 'soft_disconnected',
      });
      expect(useVoiceStore.getState().participants[USER_BOB]).toMatchObject({
        serverMuted: false,
        serverDeafened: false,
        connectionState: 'connected',
      });

      // 3. Unknown participant in DM_1 and inactive DM_INACTIVE remain no-ops
      act(() => {
        dmHandler?.({
          type: 'dm_voice_state_update',
          data: {
            conversation_id: DM_1,
            user_id: USER_UNKNOWN,
            action: 'server_muted',
          },
        });
        dmHandler?.({
          type: 'dm_voice_state_update',
          data: {
            conversation_id: DM_INACTIVE,
            user_id: USER_BOB,
            action: 'server_deafened',
          },
        });
      });

      expect(
        useVoiceStore.getState().activeDMCalls[DM_1]?.participants[USER_UNKNOWN]
      ).toBeUndefined();
      expect(useVoiceStore.getState().participants[USER_UNKNOWN]).toBeUndefined();
      expect(useVoiceStore.getState().activeDMCalls[DM_INACTIVE]).toBeUndefined();
    });
  });
});
