import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { usePermissionStore } from '@/renderer/stores/chat/permissionStore';
import { useServerStore } from '@/renderer/stores/chat/serverStore';
import { useMemberStore } from '@/renderer/stores/chat/memberStore';
import { useUserStore } from '@/renderer/stores/auth/userStore';
import { resetAllStores } from '../../helpers/store-helpers';

// Mock side-effecting services so the hook mounts cleanly (mirrors the
// harness in useWebSocketMessages.richPresence.test.ts).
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

vi.mock('@/renderer/services/system/apiClient', () => ({
  apiFetch: vi.fn(),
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

import {
  useWebSocketMessages,
  MEMBER_REFETCH_DEBOUNCE_MS,
} from '@/renderer/hooks/messaging/useWebSocketMessages';
import { ROLES_REFRESH_JITTER_MS } from '@/renderer/services/system/permissionRefresh';
import { apiFetch } from '@/renderer/services/system/apiClient';
import { createMockWsService, requireHandler } from '../../helpers/wsServiceMock';

const ACTIVE_SERVER = '11111111-1111-4111-8111-111111111111';
const OTHER_SERVER = '22222222-2222-4222-8222-222222222222';
const UNKNOWN_SERVER = '99999999-9999-4999-8999-999999999999';
const ROLE_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ROLE_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

/** Roles the *server* considers authoritative after the reorder. */
const serverTruth = [
  { id: ROLE_B, name: 'B', position: 1, permissions: '0', color: null },
  { id: ROLE_A, name: 'A', position: 0, permissions: '0', color: null },
];

function rolesResponse(roles: unknown[]) {
  return { ok: true, json: () => Promise.resolve({ roles }) };
}

/** Dispatch one envelope through its captured handler and drain the refetch. */
async function dispatchEvent(
  ws: ReturnType<typeof createMockWsService>,
  type: string,
  data: Record<string, unknown>
) {
  const handler = requireHandler(ws, type);
  await act(async () => {
    handler({ type, data });
    await Promise.resolve();
    await Promise.resolve();
  });
}

/** Dispatch a `roles_reordered` envelope and drain the handler's refetch. */
async function dispatchReorder(
  ws: ReturnType<typeof createMockWsService>,
  serverId: string,
  roleIds: string[]
) {
  await dispatchEvent(ws, 'roles_reordered', { server_id: serverId, role_ids: roleIds });
}

/** A minimal `role_created` role DTO — the handler reads only `server_id`. */
function rolePayload(id: string, serverId: string) {
  return {
    id,
    server_id: serverId,
    name: 'New Role',
    position: 1,
    permissions: '0',
    is_default: false,
    is_managed: false,
    display_separately: false,
    mentionable: false,
    created_at: '2025-01-01T00:00:00Z',
    updated_at: '2025-01-01T00:00:00Z',
  };
}

async function settleRolesJitter() {
  await act(async () => {
    vi.advanceTimersByTime(ROLES_REFRESH_JITTER_MS);
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  resetAllStores();
  useAuthStore.getState().setAccessToken('mock-token');
  useServerStore.setState({
    activeServerId: ACTIVE_SERVER,
    servers: [
      { id: ACTIVE_SERVER, name: 'Active' },
      { id: OTHER_SERVER, name: 'Other' },
    ] as never,
  });
  vi.mocked(apiFetch)
    .mockReset()
    .mockResolvedValue(rolesResponse([]) as never);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useWebSocketMessages — roles_reordered (#2859)', () => {
  it('registers a roles_reordered handler', () => {
    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));
    expect(ws.handlers.get('roles_reordered')).toBeDefined();
  });

  it('refetches the roles of the server named in the payload', async () => {
    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));

    await dispatchReorder(ws, ACTIVE_SERVER, [ROLE_B, ROLE_A]);
    await settleRolesJitter();

    expect(apiFetch).toHaveBeenCalledWith(`/api/v1/servers/${ACTIVE_SERVER}/roles`);
  });

  it('refetches for a server that is NOT the active server', async () => {
    // The server-settings overlay is opened with an explicit serverId and can be
    // showing a server other than the active one — the exact window this handler
    // exists to close. An active-server gate here would be a silent regression.
    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));

    await dispatchReorder(ws, OTHER_SERVER, [ROLE_B, ROLE_A]);
    await settleRolesJitter();

    expect(useServerStore.getState().activeServerId).toBe(ACTIVE_SERVER);
    expect(apiFetch).toHaveBeenCalledWith(`/api/v1/servers/${OTHER_SERVER}/roles`);
  });

  it('ignores role events for an unknown server', async () => {
    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));

    await dispatchReorder(ws, UNKNOWN_SERVER, [ROLE_B, ROLE_A]);
    await settleRolesJitter();

    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('coalesces a burst of role events for the same server into one fetch', async () => {
    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));

    await dispatchReorder(ws, ACTIVE_SERVER, [ROLE_B, ROLE_A]);
    await dispatchEvent(ws, 'role_created', {
      server_id: ACTIVE_SERVER,
      role: rolePayload(ROLE_A, ACTIVE_SERVER),
    });
    await dispatchEvent(ws, 'role_deleted', { server_id: ACTIVE_SERVER, role_id: ROLE_B });
    await settleRolesJitter();

    const roleCalls = vi
      .mocked(apiFetch)
      .mock.calls.filter(([url]) => String(url).endsWith('/roles'));
    expect(roleCalls).toHaveLength(1);
    expect(roleCalls[0][0]).toBe(`/api/v1/servers/${ACTIVE_SERVER}/roles`);
  });

  it('cancels a pending roles refetch on unmount', async () => {
    const ws = createMockWsService();
    const { unmount } = renderHook(() => useWebSocketMessages(ws as never));

    await dispatchReorder(ws, ACTIVE_SERVER, [ROLE_B, ROLE_A]);
    unmount();
    await settleRolesJitter();

    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('takes the hierarchy from the refetch, not from the payload role_ids', async () => {
    // `role_ids` is the client-supplied id slice the server applied and carries
    // no positions, so reconciling from it locally would invent a hierarchy.
    vi.mocked(apiFetch).mockResolvedValueOnce(rolesResponse(serverTruth) as never);
    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));

    // Payload order deliberately disagrees with what the server returns.
    await dispatchReorder(ws, ACTIVE_SERVER, [ROLE_A, ROLE_B]);
    await settleRolesJitter();

    expect(usePermissionStore.getState().serverRoles[ACTIVE_SERVER]).toEqual(serverTruth);
  });

  it('unregisters the roles_reordered handler on unmount', () => {
    const ws = createMockWsService();
    const { unmount } = renderHook(() => useWebSocketMessages(ws as never));
    expect(ws.handlers.get('roles_reordered')).toBeDefined();

    unmount();

    expect(ws.handlers.get('roles_reordered')).toBeUndefined();
  });
});

describe('useWebSocketMessages — role_created / role_deleted (#2859)', () => {
  // These two events change the role SET the reorder band is derived from, so a
  // rail built before one of them keeps rendering a stale band. On Apply that
  // yields either a payload naming a deleted role (404 → `unexpected`, a dead
  // end the user cannot retry out of) or a payload MISSING a band member, which
  // the server renumbers around — committing duplicate positions under HTTP 200.
  it('registers role_created and role_deleted handlers', () => {
    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));

    expect(ws.handlers.get('role_created')).toBeDefined();
    expect(ws.handlers.get('role_deleted')).toBeDefined();
  });

  it('role_created refetches the roles of the server named in the payload', async () => {
    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));

    await dispatchEvent(ws, 'role_created', {
      server_id: ACTIVE_SERVER,
      role: rolePayload(ROLE_A, ACTIVE_SERVER),
    });
    await settleRolesJitter();

    expect(apiFetch).toHaveBeenCalledWith(`/api/v1/servers/${ACTIVE_SERVER}/roles`);
  });

  it('role_created refetches for a server that is NOT the active server', async () => {
    // Same property the roles_reordered handler carries: server settings can be
    // open on a server other than the active one, so an active-server gate here
    // would be a silent regression — and it is exactly the kind of gate a later
    // "only refetch what is on screen" optimisation would add.
    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));

    await dispatchEvent(ws, 'role_created', {
      server_id: OTHER_SERVER,
      role: rolePayload(ROLE_A, OTHER_SERVER),
    });
    await settleRolesJitter();

    expect(useServerStore.getState().activeServerId).toBe(ACTIVE_SERVER);
    expect(apiFetch).toHaveBeenCalledWith(`/api/v1/servers/${OTHER_SERVER}/roles`);
  });

  it('role_deleted refetches the roles of the server named in the payload', async () => {
    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));

    await dispatchEvent(ws, 'role_deleted', { server_id: ACTIVE_SERVER, role_id: ROLE_B });
    await settleRolesJitter();

    expect(apiFetch).toHaveBeenCalledWith(`/api/v1/servers/${ACTIVE_SERVER}/roles`);
  });

  it('role_deleted refetches for a server that is NOT the active server', async () => {
    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));

    await dispatchEvent(ws, 'role_deleted', { server_id: OTHER_SERVER, role_id: ROLE_B });
    await settleRolesJitter();

    expect(useServerStore.getState().activeServerId).toBe(ACTIVE_SERVER);
    expect(apiFetch).toHaveBeenCalledWith(`/api/v1/servers/${OTHER_SERVER}/roles`);
  });

  it('takes the refreshed role set from the fetch, not from the event payload', async () => {
    // `role_created` carries the new role DTO, but splicing it in locally would
    // invent positions for every other role. The refetch is the only source.
    vi.mocked(apiFetch).mockResolvedValueOnce(rolesResponse(serverTruth) as never);
    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));

    await dispatchEvent(ws, 'role_created', {
      server_id: ACTIVE_SERVER,
      role: rolePayload('cccccccc-cccc-4ccc-8ccc-cccccccccccc', ACTIVE_SERVER),
    });
    await settleRolesJitter();

    expect(usePermissionStore.getState().serverRoles[ACTIVE_SERVER]).toEqual(serverTruth);
  });

  it('unregisters both handlers on unmount', () => {
    const ws = createMockWsService();
    const { unmount } = renderHook(() => useWebSocketMessages(ws as never));
    expect(ws.handlers.get('role_created')).toBeDefined();
    expect(ws.handlers.get('role_deleted')).toBeDefined();

    unmount();

    expect(ws.handlers.get('role_created')).toBeUndefined();
    expect(ws.handlers.get('role_deleted')).toBeUndefined();
  });
});

describe('useWebSocketMessages — role_assigned / role_unassigned (Security#71)', () => {
  // The voice menus compare the viewer's rank (`max_role_position` from the
  // roles GET) with a target's, so the viewer's own role change must refetch.
  const SELF = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const OTHER = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

  beforeEach(() => {
    useUserStore.setState({ user: { id: SELF } as never });
  });

  it.each(['role_assigned', 'role_unassigned'])(
    '%s naming the viewer refetches that server’s roles',
    async (type) => {
      const ws = createMockWsService();
      renderHook(() => useWebSocketMessages(ws as never));

      await dispatchEvent(ws, type, { server_id: OTHER_SERVER, user_id: SELF, role_id: ROLE_A });
      await settleRolesJitter();

      expect(apiFetch).toHaveBeenCalledTimes(1);
      expect(apiFetch).toHaveBeenCalledWith(`/api/v1/servers/${OTHER_SERVER}/roles`);
    }
  );

  it.each(['role_assigned', 'role_unassigned'])(
    '%s naming another member makes no request',
    async (type) => {
      const ws = createMockWsService();
      renderHook(() => useWebSocketMessages(ws as never));

      await dispatchEvent(ws, type, { server_id: ACTIVE_SERVER, user_id: OTHER, role_id: ROLE_A });
      await settleRolesJitter();

      expect(apiFetch).not.toHaveBeenCalled();
    }
  );

  describe('member list refetch', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      useMemberStore.setState({ membersServerId: ACTIVE_SERVER });
    });
    afterEach(() => {
      vi.useRealTimers();
    });
    const settleDebounce = () =>
      act(() => {
        vi.advanceTimersByTime(MEMBER_REFETCH_DEBOUNCE_MS);
      });
    const membersCalls = () =>
      vi.mocked(apiFetch).mock.calls.filter(([url]) => String(url).endsWith('/members'));
    const event = (serverId = ACTIVE_SERVER) => ({
      server_id: serverId,
      user_id: OTHER,
      role_id: ROLE_A,
    });

    it.each(['role_assigned', 'role_unassigned'])(
      '%s for any member refetches the member list of the server in view, after the burst',
      async (type) => {
        // Mutation: no member refetch, or one with no trailing wait.
        const ws = createMockWsService();
        renderHook(() => useWebSocketMessages(ws as never));

        await dispatchEvent(ws, type, event());
        expect(apiFetch).not.toHaveBeenCalled();
        settleDebounce();

        expect(apiFetch).toHaveBeenCalledTimes(1);
        expect(apiFetch).toHaveBeenCalledWith(`/api/v1/servers/${ACTIVE_SERVER}/members`);
      }
    );

    it('refetches once for a burst of role events', async () => {
      // Mutation: each event schedules its own fetch (the timer is not cleared).
      const ws = createMockWsService();
      renderHook(() => useWebSocketMessages(ws as never));

      await dispatchEvent(ws, 'role_assigned', event());
      await dispatchEvent(ws, 'role_unassigned', event());
      await dispatchEvent(ws, 'role_assigned', event());
      settleDebounce();

      expect(membersCalls()).toHaveLength(1);
    });

    it('refetches nothing when the server left view before the wait ended', async () => {
      // Mutation: the in-view check runs only when the event arrives.
      const ws = createMockWsService();
      renderHook(() => useWebSocketMessages(ws as never));

      await dispatchEvent(ws, 'role_assigned', event());
      useServerStore.setState({ activeServerId: OTHER_SERVER });
      settleDebounce();

      expect(apiFetch).not.toHaveBeenCalled();
    });

    it('leaves a member list alone when it is another server’s, or that server is not in view', async () => {
      // Mutation: either half of the in-view check is dropped.
      const ws = createMockWsService();
      renderHook(() => useWebSocketMessages(ws as never));

      useMemberStore.setState({ membersServerId: OTHER_SERVER });
      await dispatchEvent(ws, 'role_assigned', event(ACTIVE_SERVER));
      await dispatchEvent(ws, 'role_assigned', event(OTHER_SERVER));
      settleDebounce();

      expect(apiFetch).not.toHaveBeenCalled();
    });

    it('cancels a waiting refetch on unmount', async () => {
      // Mutation: cleanup does not clear the timer.
      const ws = createMockWsService();
      const { unmount } = renderHook(() => useWebSocketMessages(ws as never));

      await dispatchEvent(ws, 'role_assigned', event());
      unmount();
      settleDebounce();

      expect(apiFetch).not.toHaveBeenCalled();
    });
  });

  it('unregisters both handlers on unmount', () => {
    const ws = createMockWsService();
    const { unmount } = renderHook(() => useWebSocketMessages(ws as never));

    unmount();

    expect(ws.handlers.get('role_assigned')).toBeUndefined();
    expect(ws.handlers.get('role_unassigned')).toBeUndefined();
  });
});

describe('useWebSocketMessages — live RBAC/SBAC events', () => {
  const CH_1 = 'eeeeeee1-eeee-4eee-8eee-eeeeeeeeeeee';

  beforeEach(() => {
    vi.useFakeTimers();
    useServerStore.setState({ activeServerId: ACTIVE_SERVER });
    useMemberStore.setState({ membersServerId: ACTIVE_SERVER, memberListScope: 'channel' });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    [
      'role_updated',
      { server_id: ACTIVE_SERVER, role_id: ROLE_A, role: rolePayload(ROLE_A, ACTIVE_SERVER) },
    ],
    [
      'ownership_transferred',
      { server_id: ACTIVE_SERVER, old_owner_id: ROLE_A, new_owner_id: ROLE_B },
    ],
    ['ownership_transfer_reversed', { server_id: ACTIVE_SERVER, owner_id: ROLE_A }],
  ])('%s triggers a debounced live RBAC refresh', async (type, data) => {
    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));

    await dispatchEvent(ws, type, data);
    act(() => {
      vi.advanceTimersByTime(MEMBER_REFETCH_DEBOUNCE_MS);
    });

    const urls = vi.mocked(apiFetch).mock.calls.map(([url]) => String(url));
    expect(urls).toContain(`/api/v1/servers/${ACTIVE_SERVER}/roles`);
    expect(urls).toContain(`/api/v1/servers/${ACTIVE_SERVER}/permissions`);
    expect(urls).toContain(`/api/v1/servers/${ACTIVE_SERVER}/channels`);
    expect(urls).toContain(`/api/v1/servers/${ACTIVE_SERVER}/members`);
  });

  it('channel_permissions_updated refreshes channel list, overrides, and effective overrides live', async () => {
    const ws = createMockWsService();
    const effectiveKey = `${CH_1}|role:${ROLE_A}`;
    const existingEffective = {
      status: 'ok' as const,
      without: 1n,
      with: 3n,
      overridesIgnored: false,
    };
    const fetchChannelOverridesSpy = vi.fn().mockResolvedValue(undefined);
    const fetchEffectivePermissionsSpy = vi.fn().mockResolvedValue(undefined);
    usePermissionStore.setState({
      channelOverrides: { [CH_1]: [] },
      effectivePermissions: { [effectiveKey]: existingEffective },
      fetchChannelOverrides: fetchChannelOverridesSpy,
      fetchEffectivePermissions: fetchEffectivePermissionsSpy,
    });
    renderHook(() => useWebSocketMessages(ws as never));

    await dispatchEvent(ws, 'channel_permissions_updated', {
      server_id: ACTIVE_SERVER,
      channel_ids: [CH_1],
    });
    act(() => {
      vi.advanceTimersByTime(MEMBER_REFETCH_DEBOUNCE_MS);
    });

    const urls = vi.mocked(apiFetch).mock.calls.map(([url]) => String(url));
    expect(urls).toContain(`/api/v1/servers/${ACTIVE_SERVER}/channels`);
    expect(fetchChannelOverridesSpy).toHaveBeenCalledWith(CH_1);
    expect(fetchEffectivePermissionsSpy).toHaveBeenCalledWith(
      { kind: 'channel', id: CH_1 },
      { type: 'role', id: ROLE_A }
    );
    // Existing entry is kept visible during the live re-fetch (never deleted).
    expect(usePermissionStore.getState().effectivePermissions[effectiveKey]).toEqual(
      existingEffective
    );
  });

  it('invalidates cached channel rosters for inactive servers on member events', async () => {
    const CH_ACTIVE = 'eeeeeee1-eeee-4eee-8eee-eeeeeeeeeeee';
    const CH_OTHER = 'fffffff1-ffff-4fff-8fff-ffffffffffff';
    const seed = () => {
      useMemberStore.setState({
        membersServerId: ACTIVE_SERVER,
        channelMembersByChannel: {
          [CH_ACTIVE]: [],
          [CH_OTHER]: [],
        },
        channelMembersServerByChannel: {
          [CH_ACTIVE]: ACTIVE_SERVER,
          [CH_OTHER]: OTHER_SERVER,
        },
      });
    };

    const ws = createMockWsService();
    renderHook(() => useWebSocketMessages(ws as never));

    seed();
    await dispatchEvent(ws, 'member_joined', {
      server_id: OTHER_SERVER,
      user_id: ROLE_A,
      username: 'alice',
    });
    expect(useMemberStore.getState().channelMembersByChannel[CH_OTHER]).toBeUndefined();
    expect(useMemberStore.getState().channelMembersByChannel[CH_ACTIVE]).toBeDefined();

    seed();
    await dispatchEvent(ws, 'member_removed', {
      server_id: OTHER_SERVER,
      user_id: ROLE_A,
    });
    expect(useMemberStore.getState().channelMembersByChannel[CH_OTHER]).toBeUndefined();
    expect(useMemberStore.getState().channelMembersByChannel[CH_ACTIVE]).toBeDefined();

    seed();
    await dispatchEvent(ws, 'member_timeout', {
      server_id: OTHER_SERVER,
      user_id: ROLE_A,
      timed_out_until: null,
    });
    expect(useMemberStore.getState().channelMembersByChannel[CH_OTHER]).toBeUndefined();
    expect(useMemberStore.getState().channelMembersByChannel[CH_ACTIVE]).toBeDefined();
  });

  it('unregisters the new RBAC/SBAC handlers on unmount', () => {
    const ws = createMockWsService();
    const { unmount } = renderHook(() => useWebSocketMessages(ws as never));
    expect(ws.handlers.get('role_updated')).toBeDefined();
    expect(ws.handlers.get('channel_permissions_updated')).toBeDefined();
    expect(ws.handlers.get('ownership_transferred')).toBeDefined();
    expect(ws.handlers.get('ownership_transfer_reversed')).toBeDefined();

    unmount();

    expect(ws.handlers.get('role_updated')).toBeUndefined();
    expect(ws.handlers.get('channel_permissions_updated')).toBeUndefined();
    expect(ws.handlers.get('ownership_transferred')).toBeUndefined();
    expect(ws.handlers.get('ownership_transfer_reversed')).toBeUndefined();
  });
});
