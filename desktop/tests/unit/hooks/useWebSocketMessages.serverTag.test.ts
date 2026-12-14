import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { useChannelStore } from '@/renderer/stores/chat/channelStore';
import { useChatStore } from '@/renderer/stores/chat/chatStore';
import { useServerStore } from '@/renderer/stores/chat/serverStore';
import { useMemberStore } from '@/renderer/stores/chat/memberStore';
import { useFriendStore } from '@/renderer/stores/chat/friendStore';
import { useUserStore } from '@/renderer/stores/auth/userStore';
import { resetAllStores } from '../../helpers/store-helpers';
import { mockChannel, mockServer, mockUser } from '../../mocks/fixtures';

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

vi.mock('@/renderer/services/system/presenceOverrideSync', () => ({
  presenceOverrideSyncService: { handleRemoteUpdate: vi.fn() },
}));

const mockApiFetch = vi.fn();
vi.mock('@/renderer/services/system/apiClient', () => ({
  apiFetch: (...args: unknown[]) => mockApiFetch(...args),
  safeJson: (res: Response) => res.json(),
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

const SAMPLE_TAG = { text: 'APEX', icon: 'flame', color: 'amber' };
const UPDATED_TAG = { text: 'CORE', icon: 'crown', color: 'violet' };

beforeEach(() => {
  resetAllStores();
  mockApiFetch.mockReset().mockResolvedValue({
    ok: true,
    json: () => Promise.resolve({ participants: [] }),
  });
  useAuthStore.getState().setAccessToken('mock-token');
  useChannelStore.getState().addChannel(mockChannel);
  useChatStore.setState({ isConnected: true });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('useWebSocketMessages — server_tag live sync (#2477)', () => {
  it('profile_updated syncs self server_tag, preserves badge_server_id, and calls fetchUser only when server_tag changes', () => {
    const fetchUserSpy = vi.fn().mockResolvedValue(undefined);
    useUserStore.setState({
      user: {
        ...mockUser,
        badge_server_id: 'srv-1',
        server_tag: SAMPLE_TAG,
      },
      fetchUser: fetchUserSpy,
    });

    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));
    const handler = ws.handlers.get('profile_updated');
    expect(handler).toBeDefined();

    // Unchanged server_tag: updates display_name, keeps badge_server_id, skips fetchUser
    act(() => {
      handler?.({
        type: 'profile_updated',
        data: {
          user_id: mockUser.id,
          username: mockUser.username,
          display_name: 'Renamed Self',
          server_tag: SAMPLE_TAG,
        },
      });
    });

    expect(useUserStore.getState().user?.display_name).toBe('Renamed Self');
    expect(useUserStore.getState().user?.badge_server_id).toBe('srv-1');
    expect(useUserStore.getState().user?.server_tag).toEqual(SAMPLE_TAG);
    expect(fetchUserSpy).not.toHaveBeenCalled();

    // Changed server_tag (e.g. downgraded/revoked or multi-device badge switch): updates server_tag,
    // preserves badge_server_id synchronously, and refreshes authoritative /users/me via fetchUser
    act(() => {
      handler?.({
        type: 'profile_updated',
        data: {
          user_id: mockUser.id,
          username: mockUser.username,
          display_name: 'Renamed Self',
          server_tag: null,
        },
      });
    });

    expect(useUserStore.getState().user?.server_tag).toBeNull();
    expect(useUserStore.getState().user?.badge_server_id).toBe('srv-1');
    expect(fetchUserSpy).toHaveBeenCalledTimes(1);
  });

  it('restarts an interrupted self badge refresh when a second profile_updated arrives mid-flight', async () => {
    let resolveFirst!: () => void;
    let resolveSecond!: () => void;
    const fetchUserSpy = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveFirst = resolve;
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveSecond = resolve;
          })
      );

    useUserStore.setState({
      user: {
        ...mockUser,
        badge_server_id: null,
        server_tag: null,
      },
      fetchUser: fetchUserSpy,
    });

    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));
    const handler = ws.handlers.get('profile_updated');

    // First event changes server_tag → starts fetchUser #1
    act(() => {
      handler?.({
        type: 'profile_updated',
        data: {
          user_id: mockUser.id,
          username: mockUser.username,
          display_name: 'Self',
          server_tag: SAMPLE_TAG,
        },
      });
    });
    expect(fetchUserSpy).toHaveBeenCalledTimes(1);

    // Second event arrives before fetchUser #1 completes (same server_tag, e.g. display_name change)
    // setUser cancels fetchUser #1, so the handler must restart fetchUser #2
    act(() => {
      handler?.({
        type: 'profile_updated',
        data: {
          user_id: mockUser.id,
          username: mockUser.username,
          display_name: 'Self Updated',
          server_tag: SAMPLE_TAG,
        },
      });
    });
    expect(fetchUserSpy).toHaveBeenCalledTimes(2);

    // Settling the canceled first fetch must not clear pending state before the second finishes
    await act(async () => {
      resolveFirst();
      await Promise.resolve();
    });

    await act(async () => {
      resolveSecond();
      await Promise.resolve();
    });

    // Once the latest fetch settles, an unchanged event does NOT trigger another fetch
    act(() => {
      handler?.({
        type: 'profile_updated',
        data: {
          user_id: mockUser.id,
          username: mockUser.username,
          display_name: 'Self Final',
          server_tag: SAMPLE_TAG,
        },
      });
    });
    expect(fetchUserSpy).toHaveBeenCalledTimes(2);
  });

  it('server_updated updates server_tag when present and preserves it when omitted on legacy 4-field events', () => {
    useServerStore.setState({ servers: [{ ...mockServer, server_tag: SAMPLE_TAG }] });

    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));
    const handler = ws.handlers.get('server_updated');
    expect(handler).toBeDefined();

    // Legacy 4-field event omits server_tag — must NOT wipe existing tag
    act(() => {
      handler?.({
        type: 'server_updated',
        data: {
          server_id: mockServer.id,
          name: 'Renamed Server',
          icon_url: null,
          banner_url: null,
        },
      });
    });

    expect(useServerStore.getState().servers[0].name).toBe('Renamed Server');
    expect(useServerStore.getState().servers[0].server_tag).toEqual(SAMPLE_TAG);

    // Explicit server_tag: null clears it
    act(() => {
      handler?.({
        type: 'server_updated',
        data: {
          server_id: mockServer.id,
          name: 'Renamed Server',
          icon_url: null,
          banner_url: null,
          server_tag: null,
        },
      });
    });
    expect(useServerStore.getState().servers[0].server_tag).toBeNull();

    // Updated server_tag propagates
    act(() => {
      handler?.({
        type: 'server_updated',
        data: {
          server_id: mockServer.id,
          name: 'Renamed Server',
          icon_url: null,
          banner_url: null,
          server_tag: UPDATED_TAG,
        },
      });
    });
    expect(useServerStore.getState().servers[0].server_tag).toEqual(UPDATED_TAG);
  });

  it('member_joined stores server_tag on the newly joined member', () => {
    useServerStore.setState({ servers: [mockServer], activeServerId: mockServer.id });
    useMemberStore.setState({ members: [], membersServerId: mockServer.id });

    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));
    const handler = ws.handlers.get('member_joined');
    expect(handler).toBeDefined();

    act(() => {
      handler?.({
        type: 'member_joined',
        data: {
          server_id: mockServer.id,
          user_id: 'user-joined-1',
          username: 'pilot1',
          display_name: 'Pilot One',
          server_tag: SAMPLE_TAG,
        },
      });
    });

    const members = useMemberStore.getState().members;
    expect(members.find((m) => m.user_id === 'user-joined-1')?.server_tag).toEqual(SAMPLE_TAG);
  });

  it('preserves server_tag on friend_request_accepted, friend_code_claimed, and optimistic acceptRequest', async () => {
    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));

    // Nested friend_request_accepted
    act(() => {
      ws.handlers.get('friend_request_accepted')?.({
        type: 'friend_request_accepted',
        data: {
          request_id: 'req-1',
          friend: {
            id: 'f-1',
            user_id: 'u-nested',
            username: 'nested_friend',
            server_tag: SAMPLE_TAG,
            status: 'online',
          },
        },
      });
    });
    expect(
      useFriendStore.getState().friends.find((f) => f.userId === 'u-nested')?.serverTag
    ).toEqual(SAMPLE_TAG);

    // Flat friend_request_accepted
    act(() => {
      ws.handlers.get('friend_request_accepted')?.({
        type: 'friend_request_accepted',
        data: {
          id: 'req-2',
          user_id: 'u-flat',
          username: 'flat_friend',
          server_tag: UPDATED_TAG,
        },
      });
    });
    expect(useFriendStore.getState().friends.find((f) => f.userId === 'u-flat')?.serverTag).toEqual(
      UPDATED_TAG
    );

    // Accepted friend_code_claimed
    act(() => {
      ws.handlers.get('friend_code_claimed')?.({
        type: 'friend_code_claimed',
        data: {
          status: 'accepted',
          friend: {
            id: 'f-3',
            user_id: 'u-claimed',
            username: 'claimed_friend',
            server_tag: SAMPLE_TAG,
            status: 'online',
          },
        },
      });
    });
    expect(
      useFriendStore.getState().friends.find((f) => f.userId === 'u-claimed')?.serverTag
    ).toEqual(SAMPLE_TAG);

    // Optimistic friendStore.acceptRequest carries pending.fromServerTag
    useFriendStore.getState().addRequest({
      id: 'req-opt',
      fromUserId: 'u-opt',
      fromUsername: 'opt_friend',
      fromServerTag: UPDATED_TAG,
      toUserId: mockUser.id,
      toUsername: mockUser.username,
      direction: 'received',
      createdAt: new Date().toISOString(),
    });
    mockApiFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({}) });
    await act(async () => {
      await useFriendStore.getState().acceptRequest('req-opt');
    });
    expect(useFriendStore.getState().friends.find((f) => f.userId === 'u-opt')?.serverTag).toEqual(
      UPDATED_TAG
    );
  });
});
