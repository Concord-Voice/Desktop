import { renderHook, act } from '@testing-library/react';
import { useVoiceMenuReach, type VoiceMenuSubject } from '@/renderer/hooks/voice/useVoiceMenuReach';
import { useUserStore } from '@/renderer/stores/auth/userStore';
import { useServerStore } from '@/renderer/stores/chat/serverStore';
import { useChannelStore } from '@/renderer/stores/chat/channelStore';
import { useMemberStore } from '@/renderer/stores/chat/memberStore';
import { usePermissionStore } from '@/renderer/stores/chat/permissionStore';
import { useVoiceStore } from '@/renderer/stores/voice/voiceStore';
import {
  ADMINISTRATOR,
  BASE_PERMISSIONS,
  MOVE_MEMBERS,
  MUTE_MEMBERS,
  MUTE_MEMBERS_ANY_RANK,
} from '@/renderer/utils/policy/permissions';
import { resetAllStores } from '../../../helpers/store-helpers';
import { mockChannel, mockMember2, mockServer } from '../../../mocks/fixtures';

const SERVER_ID = 'server-1';
const OWNER_ID = 'user-owner';
const VIEWER_ID = 'user-viewer';
const TARGET_ID = 'user-2';
const VOICE_CHANNEL = 'voice-1';

const subject: VoiceMenuSubject = {
  serverId: SERVER_ID,
  targetId: TARGET_ID,
  channelId: VOICE_CHANNEL,
};

const mockFetchChannelPermissions = vi.fn().mockResolvedValue(undefined);

function roleAt(position: number) {
  return { role_id: `r${position}`, role_name: `R${position}`, position };
}

/** The viewer is bounded at `max` and holds the given permissions on the server and channel. */
function seedViewer(perms: bigint = BASE_PERMISSIONS | MUTE_MEMBERS | MOVE_MEMBERS, max = 1) {
  usePermissionStore.setState({
    roleVoiceAnyRank: { [SERVER_ID]: true },
    serverPermissions: { [SERVER_ID]: perms },
    roleViewer: { [SERVER_ID]: { kind: 'bounded', maxRolePosition: max } },
    channelPermissions: { [VOICE_CHANNEL]: perms },
    fetchChannelPermissions: mockFetchChannelPermissions,
  });
}

function seedMembers(serverId: string | null, positions: number[]) {
  useMemberStore.setState({
    members: [{ ...mockMember2, roles: positions.map(roleAt) }] as never,
    membersServerId: serverId,
  });
}

describe('useVoiceMenuReach', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAllStores();
    useUserStore.setState({ user: { id: VIEWER_ID, username: 'me' } as never });
    useServerStore.setState({ servers: [{ ...mockServer, id: SERVER_ID, owner_id: OWNER_ID }] });
    seedViewer();
  });

  describe('keeps today gating (null)', () => {
    it('is null for a DM menu', () => {
      const { result } = renderHook(() => useVoiceMenuReach({ ...subject, serverId: '' }));
      expect(result.current).toBeNull();
    });

    it('is null when no user is signed in', () => {
      useUserStore.setState({ user: null });
      const { result } = renderHook(() => useVoiceMenuReach(subject));
      expect(result.current).toBeNull();
    });

    it('is null when the server did not advertise the capability', () => {
      usePermissionStore.setState({ roleVoiceAnyRank: {} });
      const { result } = renderHook(() => useVoiceMenuReach(subject));
      expect(result.current).toBeNull();
    });

    it('is null when only another server advertised the capability', () => {
      usePermissionStore.setState({ roleVoiceAnyRank: { 'server-9': true } });
      const { result } = renderHook(() => useVoiceMenuReach(subject));
      expect(result.current).toBeNull();
    });

    it('does not fetch channel permissions when null', () => {
      usePermissionStore.setState({ roleVoiceAnyRank: {}, channelPermissions: {} });
      renderHook(() => useVoiceMenuReach(subject));
      expect(mockFetchChannelPermissions).not.toHaveBeenCalled();
    });
  });

  describe('with the capability', () => {
    it('returns a reach for a server menu', () => {
      seedMembers(SERVER_ID, [1]);
      const { result } = renderHook(() => useVoiceMenuReach(subject));
      expect(result.current).toMatchObject({ sessionMute: 'show', move: 'show' });
    });

    it('takes the Owner from serverStore (D12): the Owner viewer reaches everyone', () => {
      useUserStore.setState({ user: { id: OWNER_ID, username: 'owner' } as never });
      usePermissionStore.setState({
        serverPermissions: { [SERVER_ID]: BASE_PERMISSIONS | MUTE_MEMBERS },
        channelPermissions: { [VOICE_CHANNEL]: BASE_PERMISSIONS | MUTE_MEMBERS },
        roleViewer: { [SERVER_ID]: { kind: 'unknown' } },
      });
      seedMembers(SERVER_ID, [9]);
      const { result } = renderHook(() => useVoiceMenuReach(subject));
      expect(result.current?.serverMute).toBe('show');
    });

    it('takes the Owner from serverStore (D12): an Owner target is out of reach', () => {
      seedMembers(SERVER_ID, [0]);
      const { result } = renderHook(() => useVoiceMenuReach({ ...subject, targetId: OWNER_ID }));
      // Not an Administrator and no any-rank bit: the Owner outranks the viewer.
      expect(result.current?.serverMute).toBe('hide');
    });

    it('an Administrator reaches the Owner target', () => {
      usePermissionStore.setState({
        serverPermissions: { [SERVER_ID]: ADMINISTRATOR },
        channelPermissions: { [VOICE_CHANNEL]: ADMINISTRATOR },
      });
      const { result } = renderHook(() => useVoiceMenuReach({ ...subject, targetId: OWNER_ID }));
      // Administrator holds every bit, including the any-rank one.
      expect(result.current?.serverMute).toBe('show');
    });

    describe('target position (D11)', () => {
      it('hides a higher-ranked target when the member list is this server', () => {
        seedMembers(SERVER_ID, [1, 3]);
        const { result } = renderHook(() => useVoiceMenuReach(subject));
        expect(result.current?.serverMute).toBe('hide');
        expect(result.current?.move).toBe('hide');
      });

      it('ranks the target by the server roles after a reorder the member list missed', () => {
        // Mutation: read role.position from the member list only.
        seedMembers(SERVER_ID, [3]);
        usePermissionStore.setState({
          serverRoles: { [SERVER_ID]: [{ id: 'r3', position: 1 }] as never },
        });
        const { result } = renderHook(() => useVoiceMenuReach(subject));
        expect(result.current?.serverMute).toBe('show');
      });

      it('ignores a role the loaded server roles no longer hold (deleted)', () => {
        // Mutation: fall back to the member list's position for a missing role.
        seedMembers(SERVER_ID, [3]);
        usePermissionStore.setState({
          serverRoles: { [SERVER_ID]: [{ id: 'other', position: 0 }] as never },
        });
        const { result } = renderHook(() => useVoiceMenuReach(subject));
        expect(result.current?.serverMute).toBe('show');
      });

      it('uses the member list positions before the server roles load', () => {
        seedMembers(SERVER_ID, [3]);
        const { result } = renderHook(() => useVoiceMenuReach(subject));
        expect(result.current?.serverMute).toBe('hide');
      });

      it('shows an equal-ranked target with the parent alone', () => {
        seedMembers(SERVER_ID, [1]);
        const { result } = renderHook(() => useVoiceMenuReach(subject));
        expect(result.current?.serverMute).toBe('show');
      });

      it('treats the target as unknown when the member list is another server (actions show)', () => {
        seedMembers('server-other', [5]);
        const { result } = renderHook(() => useVoiceMenuReach(subject));
        expect(result.current?.serverMute).toBe('show');
        expect(result.current?.move).toBe('show');
      });

      it('treats the target as unknown when no member list is loaded', () => {
        useMemberStore.setState({ members: [], membersServerId: null });
        const { result } = renderHook(() => useVoiceMenuReach(subject));
        expect(result.current?.serverMute).toBe('show');
      });

      it('treats an absent target as unknown', () => {
        useMemberStore.setState({
          members: [{ ...mockMember2, user_id: 'someone-else', roles: [roleAt(9)] }] as never,
          membersServerId: SERVER_ID,
        });
        const { result } = renderHook(() => useVoiceMenuReach(subject));
        expect(result.current?.serverMute).toBe('show');
      });

      it('ranks a member with no roles at 0: a viewer bounded at 0 reaches them', () => {
        seedViewer(BASE_PERMISSIONS | MUTE_MEMBERS, 0);
        seedMembers(SERVER_ID, []);
        const { result } = renderHook(() => useVoiceMenuReach(subject));
        expect(result.current?.serverMute).toBe('show');
      });

      it('a viewer bounded at 0 does not reach a rank-1 target', () => {
        seedViewer(BASE_PERMISSIONS | MUTE_MEMBERS, 0);
        seedMembers(SERVER_ID, [1]);
        const { result } = renderHook(() => useVoiceMenuReach(subject));
        expect(result.current?.serverMute).toBe('hide');
      });

      it('shows a higher-ranked target to a viewer holding the any-rank bit', () => {
        seedViewer(BASE_PERMISSIONS | MUTE_MEMBERS | MUTE_MEMBERS_ANY_RANK, 1);
        seedMembers(SERVER_ID, [3]);
        const { result } = renderHook(() => useVoiceMenuReach(subject));
        expect(result.current?.serverMute).toBe('show');
        expect(result.current?.sessionMute).toBe('show');
      });
    });

    describe('channel permissions (D10)', () => {
      it('reads the cached channel permissions', () => {
        usePermissionStore.setState({
          serverPermissions: { [SERVER_ID]: BASE_PERMISSIONS },
          channelPermissions: { [VOICE_CHANNEL]: BASE_PERMISSIONS | MUTE_MEMBERS | MOVE_MEMBERS },
        });
        seedMembers(SERVER_ID, [1]);
        const { result } = renderHook(() => useVoiceMenuReach(subject));
        expect(result.current).toMatchObject({
          sessionMute: 'show',
          move: 'show',
          disconnect: 'show',
          // Server mute needs the server grant as well.
          serverMute: 'hide',
        });
        expect(mockFetchChannelPermissions).not.toHaveBeenCalled();
      });

      it('hides an action the cached channel permissions deny', () => {
        usePermissionStore.setState({
          channelPermissions: { [VOICE_CHANNEL]: BASE_PERMISSIONS },
        });
        seedMembers(SERVER_ID, [1]);
        const { result } = renderHook(() => useVoiceMenuReach(subject));
        expect(result.current?.sessionMute).toBe('hide');
        expect(result.current?.move).toBe('hide');
      });

      it('shows the action this open when uncached and fetches once in the background', () => {
        usePermissionStore.setState({ channelPermissions: {} });
        seedMembers(SERVER_ID, [1]);
        const { result, rerender } = renderHook(() => useVoiceMenuReach(subject));
        expect(result.current?.sessionMute).toBe('show');
        expect(result.current?.move).toBe('show');
        expect(mockFetchChannelPermissions).toHaveBeenCalledTimes(1);
        expect(mockFetchChannelPermissions).toHaveBeenCalledWith(VOICE_CHANNEL);
        rerender();
        rerender();
        expect(mockFetchChannelPermissions).toHaveBeenCalledTimes(1);
      });

      it('uses the cached value on the next open (a remount)', () => {
        usePermissionStore.setState({ channelPermissions: {} });
        seedMembers(SERVER_ID, [1]);
        const first = renderHook(() => useVoiceMenuReach(subject));
        expect(first.result.current?.move).toBe('show');
        first.unmount();

        // The background read lands: the viewer has no Move in that channel.
        usePermissionStore.setState({
          channelPermissions: { [VOICE_CHANNEL]: BASE_PERMISSIONS | MUTE_MEMBERS },
        });
        const second = renderHook(() => useVoiceMenuReach(subject));
        expect(second.result.current?.move).toBe('hide');
        expect(mockFetchChannelPermissions).toHaveBeenCalledTimes(1);
      });

      it('does not change the frozen reach when the cache lands after mount', () => {
        usePermissionStore.setState({ channelPermissions: {} });
        seedMembers(SERVER_ID, [1]);
        const { result } = renderHook(() => useVoiceMenuReach(subject));
        act(() => {
          usePermissionStore.setState({
            channelPermissions: { [VOICE_CHANNEL]: BASE_PERMISSIONS },
          });
        });
        expect(result.current?.move).toBe('show');
      });

      it('looks up the target voice channel from the sidebar rosters when none is given', () => {
        useChannelStore.setState({
          channels: [{ ...mockChannel, id: VOICE_CHANNEL, type: 'voice', server_id: SERVER_ID }],
        });
        useVoiceStore.setState({
          channelVoiceMembers: {
            [VOICE_CHANNEL]: [
              {
                userId: TARGET_ID,
                username: 'u2',
                isMuted: false,
                isDeafened: false,
                serverMuted: false,
                serverDeafened: false,
              },
            ],
          },
        });
        usePermissionStore.setState({
          channelPermissions: { [VOICE_CHANNEL]: BASE_PERMISSIONS },
        });
        seedMembers(SERVER_ID, [1]);
        const { result } = renderHook(() =>
          useVoiceMenuReach({ serverId: SERVER_ID, targetId: TARGET_ID })
        );
        expect(result.current?.sessionMute).toBe('hide');
      });

      it('fetches nothing when the target is in no voice channel', () => {
        seedMembers(SERVER_ID, [1]);
        renderHook(() => useVoiceMenuReach({ serverId: SERVER_ID, targetId: TARGET_ID }));
        expect(mockFetchChannelPermissions).not.toHaveBeenCalled();
      });
    });
  });

  describe('freeze at open', () => {
    it('keeps the reach when the stores change after mount', () => {
      seedMembers(SERVER_ID, [1]);
      const { result } = renderHook(() => useVoiceMenuReach(subject));
      const before = result.current;
      expect(before?.serverMute).toBe('show');

      act(() => {
        usePermissionStore.setState({
          serverPermissions: { [SERVER_ID]: BASE_PERMISSIONS },
          channelPermissions: { [VOICE_CHANNEL]: BASE_PERMISSIONS },
          roleVoiceAnyRank: {},
        });
        seedMembers(SERVER_ID, [8]);
        useServerStore.setState({ servers: [] });
      });

      expect(result.current).toBe(before);
      expect(result.current?.serverMute).toBe('show');
    });

    it('keeps the reach across re-renders', () => {
      seedMembers(SERVER_ID, [1]);
      const { result, rerender } = renderHook(() => useVoiceMenuReach(subject));
      const before = result.current;
      act(() => {
        seedMembers(SERVER_ID, [8]);
      });
      rerender();
      rerender();
      expect(result.current).toBe(before);
      expect(result.current?.serverMute).toBe('show');
    });

    it('a null reach stays null when the capability arrives later', () => {
      usePermissionStore.setState({ roleVoiceAnyRank: {} });
      const { result } = renderHook(() => useVoiceMenuReach(subject));
      expect(result.current).toBeNull();
      act(() => {
        usePermissionStore.setState({ roleVoiceAnyRank: { [SERVER_ID]: true } });
      });
      expect(result.current).toBeNull();
    });

    it('re-reads for a new subject (another target)', () => {
      useMemberStore.setState({
        members: [
          { ...mockMember2, user_id: 'low', roles: [roleAt(1)] },
          { ...mockMember2, user_id: 'high', roles: [roleAt(5)] },
        ] as never,
        membersServerId: SERVER_ID,
      });
      const { result, rerender } = renderHook((s: VoiceMenuSubject) => useVoiceMenuReach(s), {
        initialProps: { ...subject, targetId: 'low' },
      });
      expect(result.current?.serverMute).toBe('show');
      rerender({ ...subject, targetId: 'high' });
      expect(result.current?.serverMute).toBe('hide');
      rerender({ ...subject, targetId: 'low' });
      expect(result.current?.serverMute).toBe('show');
    });

    it('re-reads for a new channel and fetches the new channel once', () => {
      usePermissionStore.setState({ channelPermissions: {} });
      seedMembers(SERVER_ID, [1]);
      const { rerender } = renderHook((s: VoiceMenuSubject) => useVoiceMenuReach(s), {
        initialProps: subject,
      });
      rerender({ ...subject, channelId: 'voice-2' });
      expect(mockFetchChannelPermissions).toHaveBeenCalledTimes(2);
      expect(mockFetchChannelPermissions).toHaveBeenLastCalledWith('voice-2');
    });
  });
});
