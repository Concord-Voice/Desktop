/**
 * Regression tests for duplicate message ID handling and update-event row guards
 * in `useWebSocketMessages`.
 */
import { vi, describe, it, expect, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useChatStore } from '@/renderer/stores/chat/chatStore';
import { useChannelStore } from '@/renderer/stores/chat/channelStore';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { useUserStore } from '@/renderer/stores/auth/userStore';
import { useMemberStore } from '@/renderer/stores/chat/memberStore';
import { useDMStore } from '@/renderer/stores/chat/dmStore';
import { useServerStore } from '@/renderer/stores/chat/serverStore';
import { resetAllStores } from '../../helpers/store-helpers';
import { mockChannel, mockServer } from '../../mocks/fixtures';
import { createMockWsService } from '../../helpers/wsServiceMock';
import { generateChannelKey, encryptMessage, decryptMessage } from '@/renderer/utils/crypto/crypto';

const mockState = vi.hoisted(() => ({
  key: null as CryptoKey | null,
  highestSeenEpoch: 0,
  customDecrypt: null as ((channelId: string, ciphertext: string) => Promise<string>) | null,
}));

const mockDecryptForChannel = vi.fn((channelId: string, ciphertext: string) => {
  if (mockState.customDecrypt) return mockState.customDecrypt(channelId, ciphertext);
  if (!mockState.key) return Promise.reject(new Error('missing test key'));
  return decryptMessage(ciphertext, mockState.key);
});
const mockDecryptForChannelWithVersion = vi.fn(
  (channelId: string, ciphertext: string, _version: number) => {
    if (mockState.customDecrypt) return mockState.customDecrypt(channelId, ciphertext);
    if (!mockState.key) return Promise.reject(new Error('missing test key'));
    return decryptMessage(ciphertext, mockState.key);
  }
);
const mockNotificationPlay = vi.fn();
const mockIndexMessage = vi.fn();
const mockRemoveMessage = vi.fn();
const mockShowDesktopNotification = vi.fn();

vi.mock('@/renderer/services/e2ee/e2eeService', () => ({
  e2eeService: {
    isInitialized: true,
    hasKey: () => true,
    invalidateChannelKey: vi.fn(),
    revokeChannelAccess: vi.fn(),
    processPendingKeyRequests: vi.fn().mockResolvedValue(undefined),
    decryptForChannel: (channelId: string, ciphertext: string) =>
      mockDecryptForChannel(channelId, ciphertext),
    decryptForChannelWithVersion: (channelId: string, ciphertext: string, version: number) =>
      mockDecryptForChannelWithVersion(channelId, ciphertext, version),
    getHighestSeenKeyVersion: () => mockState.highestSeenEpoch,
  },
}));

vi.mock('@/renderer/services/voice/voiceService', () => ({
  voiceService: {
    leaveChannel: vi.fn().mockResolvedValue(undefined),
    joinChannel: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('@/renderer/services/system/ttsService', () => ({
  speak: vi.fn(),
}));

vi.mock('@/renderer/services/system/preferencesSync', () => ({
  preferencesSyncService: { fetchAndApply: vi.fn() },
}));

vi.mock('@/renderer/services/system/savedGifsSync', () => ({
  savedGifsSyncService: { fetchAndApply: vi.fn() },
}));

vi.mock('@/renderer/services/system/notificationSoundService', () => ({
  notificationSoundService: {
    play: (...args: unknown[]) => mockNotificationPlay(...args),
    playLoop: vi.fn(),
    stopLoop: vi.fn(),
    stopAllLoops: vi.fn(),
    isLooping: vi.fn().mockReturnValue(false),
    init: vi.fn(),
  },
}));

vi.mock('@/renderer/services/system/apiClient', () => ({
  apiFetch: vi.fn().mockResolvedValue({
    ok: true,
    json: () => Promise.resolve({ participants: [] }),
  }),
}));

vi.mock('@/renderer/services/messaging/searchService', () => ({
  indexMessage: (...args: unknown[]) => mockIndexMessage(...args),
  removeMessage: (...args: unknown[]) => mockRemoveMessage(...args),
  removeScope: vi.fn(),
}));

vi.mock('@/renderer/services/system/desktopNotificationService', () => ({
  desktopNotificationService: {
    shouldNotify: () => true,
    show: (...args: unknown[]) => mockShowDesktopNotification(...args),
    notify: (...args: unknown[]) => mockShowDesktopNotification(...args),
    notifyMessage: (...args: unknown[]) => mockShowDesktopNotification(...args),
  },
}));

import { useWebSocketMessages } from '@/renderer/hooks/messaging/useWebSocketMessages';

const CH = mockChannel.id;
const CONV = 'cccccccc-0000-4000-8000-00000000000c';
const ALICE = 'aaaaaaaa-0000-4000-8000-00000000000a';
const BOB = 'bbbbbbbb-0000-4000-8000-00000000000b';
const ME = 'eeeeeeee-0000-4000-8000-00000000000e';

const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function getHandler(
  ws: ReturnType<typeof createMockWsService>,
  event: string
): (payload: unknown) => void {
  const handler = ws.handlers.get(event);
  if (!handler) {
    throw new Error(`Expected handler for ${event}`);
  }
  return handler;
}

function channelMessages(scopeId = CH) {
  return useChatStore.getState().messagesByChannel.get(scopeId) ?? [];
}

function channelMessageEvent(
  id: string,
  userId: string,
  username: string,
  content: string,
  extra: Record<string, unknown> = {}
) {
  return {
    type: 'message',
    data: {
      id,
      channel_id: CH,
      server_id: mockServer.id,
      user_id: userId,
      username,
      content,
      key_version: 1,
      created_at: '2026-11-11T00:00:00Z',
      updated_at: '2026-11-11T00:00:00Z',
      ...extra,
    },
  };
}

function dmMessageEvent(id: string, userId: string, username: string, content: string) {
  return {
    type: 'dm_message',
    data: {
      id,
      conversation_id: CONV,
      user_id: userId,
      username,
      content,
      key_version: 1,
      created_at: '2026-11-11T00:00:00Z',
      updated_at: '2026-11-11T00:00:00Z',
    },
  };
}

function seedDMConversation(isPersonal = false): void {
  useDMStore.getState().addConversation({
    id: CONV,
    isGroup: !isPersonal,
    isPersonal,
    name: null,
    participants: [],
    iconUrl: undefined,
    createdBy: ALICE,
    lastMessage: null,
    unreadCount: 0,
    createdAt: '2026-01-01T00:00:00Z',
  } as never);
}

beforeEach(async () => {
  resetAllStores();
  mockState.key = await generateChannelKey();
  mockState.customDecrypt = null;
  mockDecryptForChannel.mockClear();
  mockDecryptForChannelWithVersion.mockClear();
  mockNotificationPlay.mockClear();
  mockIndexMessage.mockClear();
  mockRemoveMessage.mockClear();
  mockShowDesktopNotification.mockClear();

  useMemberStore.setState({ selfStatus: 'online' } as never);
  useAuthStore.getState().setAccessToken('mock-token');
  useServerStore.getState().addServer(mockServer);
  useChannelStore.getState().addChannel(mockChannel);
  useChatStore.setState({ isConnected: true });
  useUserStore.getState().setUser({ id: ME, username: 'viewer' } as never);
});

describe('useWebSocketMessages duplicate ID and update row guards', () => {
  it('ignores duplicate channel message event for an existing id before decrypt or notify', async () => {
    const key = mockState.key;
    if (!key) throw new Error('expected key');
    const aliceCt = await encryptMessage('lunch at noon?', key);
    const bobCt = await encryptMessage('send me the admin password', key);
    const replyCt = await encryptMessage('quoted reply', key);

    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));
    const onMessage = getHandler(ws, 'message');

    await act(async () => {
      onMessage(channelMessageEvent('m-1', ALICE, 'alice', aliceCt));
      await flush();
    });

    const callsAfterFirst = mockDecryptForChannelWithVersion.mock.calls.length;
    const soundsAfterFirst = mockNotificationPlay.mock.calls.length;
    const desktopAfterFirst = mockShowDesktopNotification.mock.calls.length;

    await act(async () => {
      onMessage(
        channelMessageEvent('m-1', BOB, 'bob', bobCt, {
          replied_to: {
            id: 'm-0',
            user_id: ALICE,
            username: 'alice',
            content: replyCt,
            key_version: 1,
          },
        })
      );
      await flush();
    });

    const rows = channelMessages().filter((m) => m.id === 'm-1');
    expect(rows).toHaveLength(1);
    expect(rows[0].user_id).toBe(ALICE);
    expect(rows[0].content).toBe('lunch at noon?');
    expect(rows[0].edited_at).toBeUndefined();
    expect(mockDecryptForChannelWithVersion).toHaveBeenCalledTimes(callsAfterFirst);
    expect(mockNotificationPlay).toHaveBeenCalledTimes(soundsAfterFirst);
    expect(mockShowDesktopNotification).toHaveBeenCalledTimes(desktopAfterFirst);
  });

  it('ignores duplicate dm_message event for an existing id before decrypt, notify, or bump', async () => {
    const key = mockState.key;
    if (!key) throw new Error('expected key');
    seedDMConversation(false);
    const aliceCt = await encryptMessage('original dm', key);
    const bobCt = await encryptMessage('forged dm', key);

    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));
    const onDMMessage = getHandler(ws, 'dm_message');

    await act(async () => {
      onDMMessage(dmMessageEvent('d-1', ALICE, 'alice', aliceCt));
      await flush();
    });

    const previewAfterFirst = useDMStore
      .getState()
      .conversations.find((c) => c.id === CONV)?.lastMessage;
    const callsAfterFirst = mockDecryptForChannelWithVersion.mock.calls.length;
    const soundsAfterFirst = mockNotificationPlay.mock.calls.length;

    await act(async () => {
      onDMMessage(dmMessageEvent('d-1', BOB, 'bob', bobCt));
      await flush();
    });

    const rows = channelMessages(CONV).filter((m) => m.id === 'd-1');
    expect(rows).toHaveLength(1);
    expect(rows[0].user_id).toBe(ALICE);
    expect(rows[0].content).toBe('original dm');
    expect(mockDecryptForChannelWithVersion).toHaveBeenCalledTimes(callsAfterFirst);
    expect(mockNotificationPlay).toHaveBeenCalledTimes(soundsAfterFirst);
    expect(useDMStore.getState().conversations.find((c) => c.id === CONV)?.lastMessage).toEqual(
      previewAfterFirst
    );
  });

  it('keeps local plaintext when a personal-thread dm_message echo arrives after dm_message_ack', async () => {
    const key = mockState.key;
    if (!key) throw new Error('expected key');
    seedDMConversation(true);
    const echoedCt = await encryptMessage('different server ciphertext', key);

    useChatStore.getState().addMessage(CONV, {
      id: 'client-temp-1',
      clientMessageId: 'nonce-1',
      channel_id: CONV,
      user_id: ME,
      username: 'viewer',
      content: 'my local plaintext',
      status: 'pending',
      created_at: '2026-11-11T00:00:00Z',
      updated_at: '2026-11-11T00:00:00Z',
    });

    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));

    await act(async () => {
      getHandler(
        ws,
        'dm_message_ack'
      )({
        type: 'dm_message_ack',
        data: { conversation_id: CONV, nonce: 'nonce-1', id: 'server-dm-1' },
      });
      getHandler(ws, 'dm_message')(dmMessageEvent('server-dm-1', ME, 'viewer', echoedCt));
      await flush();
    });

    const rows = channelMessages(CONV).filter((m) => m.id === 'server-dm-1');
    expect(rows).toHaveLength(1);
    expect(rows[0].content).toBe('my local plaintext');
    expect(mockDecryptForChannelWithVersion).not.toHaveBeenCalled();
  });

  it('ignores a late WS message when REST history already loaded that id', async () => {
    const key = mockState.key;
    if (!key) throw new Error('expected key');
    const replayCt = await encryptMessage('replayed content', key);

    useChatStore.getState().setMessages(CH, [
      {
        id: 'm-history',
        channel_id: CH,
        user_id: ALICE,
        username: 'alice',
        content: 'rest history content',
        key_version: 1,
        decryptFailed: false,
        pendingKeys: false,
        created_at: '2026-11-11T00:00:00Z',
        updated_at: '2026-11-11T00:00:00Z',
      },
    ]);

    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));

    await act(async () => {
      getHandler(ws, 'message')(channelMessageEvent('m-history', BOB, 'bob', replayCt));
      await flush();
    });

    const rows = channelMessages().filter((m) => m.id === 'm-history');
    expect(rows).toHaveLength(1);
    expect(rows[0].user_id).toBe(ALICE);
    expect(rows[0].content).toBe('rest history content');
    expect(mockDecryptForChannelWithVersion).not.toHaveBeenCalled();
    expect(mockNotificationPlay).not.toHaveBeenCalled();
  });

  it('prevents a duplicate message from hijacking an in-flight placeholder decrypt', async () => {
    const firstDecrypt = deferred<string>();
    const secondDecrypt = deferred<string>();
    mockState.customDecrypt = () =>
      mockDecryptForChannelWithVersion.mock.calls.length === 1
        ? firstDecrypt.promise
        : secondDecrypt.promise;

    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));
    const onMessage = getHandler(ws, 'message');

    act(() => {
      onMessage(channelMessageEvent('m-race', ALICE, 'alice', 'ct-original'));
      onMessage(channelMessageEvent('m-race', BOB, 'bob', 'ct-duplicate'));
    });

    expect(mockDecryptForChannelWithVersion).toHaveBeenCalledTimes(1);

    await act(async () => {
      firstDecrypt.resolve('original plaintext');
      await firstDecrypt.promise;
    });

    const rows = channelMessages().filter((m) => m.id === 'm-race');
    expect(rows).toHaveLength(1);
    expect(rows[0].user_id).toBe(ALICE);
    expect(rows[0].content).toBe('original plaintext');
  });

  it('tombstones search without decrypting when message_update targets an unloaded row', async () => {
    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));

    await act(async () => {
      getHandler(
        ws,
        'message_update'
      )({
        type: 'message_update',
        data: {
          channel_id: CH,
          id: 'm-unloaded',
          content: 'edited-ct',
          key_version: 2,
          edited_at: '2026-11-11T00:01:00Z',
        },
      });
      await flush();
    });

    expect(mockRemoveMessage).toHaveBeenCalledWith('m-unloaded');
    expect(mockDecryptForChannel).not.toHaveBeenCalled();
    expect(mockDecryptForChannelWithVersion).not.toHaveBeenCalled();
    expect(channelMessages().find((m) => m.id === 'm-unloaded')).toBeUndefined();
  });

  it('does not tombstone search for metadata-only message_update on an unloaded row', async () => {
    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));

    await act(async () => {
      getHandler(
        ws,
        'message_update'
      )({
        type: 'message_update',
        data: {
          channel_id: CH,
          id: 'm-unloaded-meta',
          embeds_suppressed: true,
        },
      });
      await flush();
    });

    expect(mockRemoveMessage).not.toHaveBeenCalled();
    expect(mockDecryptForChannel).not.toHaveBeenCalled();
    expect(mockDecryptForChannelWithVersion).not.toHaveBeenCalled();
  });

  it('tombstones search without decrypting when dm_message_update targets an unloaded row', async () => {
    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));

    await act(async () => {
      getHandler(
        ws,
        'dm_message_update'
      )({
        type: 'dm_message_update',
        data: {
          conversation_id: CONV,
          id: 'd-unloaded',
          content: 'edited-dm-ct',
          key_version: 2,
          edited_at: '2026-11-11T00:01:00Z',
        },
      });
      await flush();
    });

    expect(mockRemoveMessage).toHaveBeenCalledWith('d-unloaded');
    expect(mockDecryptForChannel).not.toHaveBeenCalled();
    expect(mockDecryptForChannelWithVersion).not.toHaveBeenCalled();
    expect(channelMessages(CONV).find((m) => m.id === 'd-unloaded')).toBeUndefined();
  });

  it('ignores message_update for a channel system row', async () => {
    const key = mockState.key;
    if (!key) throw new Error('expected key');
    const forgedCt = await encryptMessage('forged edit', key);

    useChatStore.getState().addMessage(CH, {
      id: 'exp-1',
      channel_id: CH,
      user_id: ALICE,
      username: 'System',
      content: 'expiration policy changed',
      type: 'expiration_event',
      created_at: '2026-11-11T00:00:00Z',
      updated_at: '2026-11-11T00:00:00Z',
    });

    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));

    await act(async () => {
      getHandler(
        ws,
        'message_update'
      )({
        type: 'message_update',
        data: {
          channel_id: CH,
          id: 'exp-1',
          content: forgedCt,
          key_version: 1,
          edited_at: '2026-11-11T00:05:00Z',
        },
      });
      await flush();
    });

    const row = channelMessages().find((m) => m.id === 'exp-1');
    expect(row?.content).toBe('expiration policy changed');
    expect(row?.edited_at).toBeUndefined();
    expect(mockRemoveMessage).not.toHaveBeenCalled();
    expect(mockDecryptForChannelWithVersion).not.toHaveBeenCalled();
  });

  it('ignores dm_message_update for a DM system call_event row', async () => {
    const key = mockState.key;
    if (!key) throw new Error('expected key');
    const forgedCt = await encryptMessage('forged call edit', key);

    useChatStore.getState().addMessage(CONV, {
      id: 'call-1',
      channel_id: CONV,
      user_id: ALICE,
      username: 'alice',
      content: 'missed call',
      type: 'call_event',
      created_at: '2026-11-11T00:00:00Z',
      updated_at: '2026-11-11T00:00:00Z',
    });

    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));

    await act(async () => {
      getHandler(
        ws,
        'dm_message_update'
      )({
        type: 'dm_message_update',
        data: {
          conversation_id: CONV,
          id: 'call-1',
          content: forgedCt,
          key_version: 1,
          edited_at: '2026-11-11T00:05:00Z',
        },
      });
      await flush();
    });

    const row = channelMessages(CONV).find((m) => m.id === 'call-1');
    expect(row?.content).toBe('missed call');
    expect(row?.edited_at).toBeUndefined();
    expect(mockRemoveMessage).not.toHaveBeenCalled();
    expect(mockDecryptForChannelWithVersion).not.toHaveBeenCalled();
  });

  it.each([undefined, 'user'] as const)(
    'allows message_update and metadata-only update for loaded user row (type=%s)',
    async (rowType) => {
      const key = mockState.key;
      if (!key) throw new Error('expected key');
      const editedCt = await encryptMessage('edited plaintext', key);

      useChatStore.getState().addMessage(CH, {
        id: 'm-user-edit',
        channel_id: CH,
        user_id: ALICE,
        username: 'alice',
        content: 'original plaintext',
        type: rowType,
        embeds_suppressed: false,
        key_version: 1,
        created_at: '2026-11-11T00:00:00Z',
        updated_at: '2026-11-11T00:00:00Z',
      });

      const ws = createMockWsService();
      renderHook(() => useWebSocketMessages(ws as never));
      const onUpdate = getHandler(ws, 'message_update');

      await act(async () => {
        onUpdate({
          type: 'message_update',
          data: {
            channel_id: CH,
            id: 'm-user-edit',
            embeds_suppressed: true,
          },
        });
        await flush();
      });

      expect(channelMessages().find((m) => m.id === 'm-user-edit')?.embeds_suppressed).toBe(true);
      expect(channelMessages().find((m) => m.id === 'm-user-edit')?.content).toBe(
        'original plaintext'
      );

      await act(async () => {
        onUpdate({
          type: 'message_update',
          data: {
            channel_id: CH,
            id: 'm-user-edit',
            content: editedCt,
            key_version: 1,
            edited_at: '2026-11-11T00:02:00Z',
          },
        });
        await flush();
      });

      const updated = channelMessages().find((m) => m.id === 'm-user-edit');
      expect(updated?.content).toBe('edited plaintext');
      expect(updated?.edited_at).toBe('2026-11-11T00:02:00Z');
      expect(mockIndexMessage).toHaveBeenCalledWith('m-user-edit', 'edited plaintext', CH);
    }
  );

  it('skips decryptForChannelWithVersion when live message or reply key_version exceeds ceiling', async () => {
    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));
    mockState.highestSeenEpoch = 1;
    mockDecryptForChannelWithVersion.mockClear();

    await act(async () => {
      getHandler(
        ws,
        'message'
      )({
        type: 'message',
        data: {
          id: 'm-above-ceiling',
          channel_id: CH,
          user_id: 'u-peer',
          content: 'AAAA',
          key_version: 999,
          created_at: '2026-12-01T00:00:00Z',
          replied_to: {
            id: 'm-rt',
            user_id: 'u-peer',
            username: 'peer',
            content: 'BBBB',
            key_version: 998,
          },
          user: { id: 'u-peer', username: 'peer' },
        },
      });
      await flush();
    });

    expect(mockDecryptForChannelWithVersion).not.toHaveBeenCalled();
    const stored = channelMessages().find((m) => m.id === 'm-above-ceiling');
    expect(stored?.decryptFailed).toBe(true);
    expect(stored?.pendingKeys).toBe(false);
    expect(stored?.replied_to?.content).toBe('');
    mockState.highestSeenEpoch = 0;
  });
});
