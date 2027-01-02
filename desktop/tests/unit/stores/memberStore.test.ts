import { useMemberStore } from '@/renderer/stores/chat/memberStore';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { resetAllStores } from '../../helpers/store-helpers';
import { mockMember, mockMember2 } from '../../mocks/fixtures';
import { server } from '../../mocks/server';
import { http, HttpResponse } from 'msw';

const API_BASE = 'http://localhost:8080';

beforeAll(() => server.listen({ onUnhandledFrame: 'bypass' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());

describe('memberStore', () => {
  beforeEach(() => {
    resetAllStores();
    // clearMembers() preserves presence state — reset it explicitly for test isolation
    useMemberStore.setState({
      onlineUserIds: new Set(),
      userStatuses: new Map(),
      lastSeenByUser: new Map(),
      selfStatus: 'online',
    });
    useAuthStore.getState().setAccessToken('mock-token');
  });

  describe('fetchMembers', () => {
    it('fetches members from API', async () => {
      await useMemberStore.getState().fetchMembers('server-1');
      const state = useMemberStore.getState();
      expect(state.members).toHaveLength(2);
      expect(state.isLoading).toBe(false);
      expect(state.error).toBeNull();
    });

    it('populates lastSeenByUser from response', async () => {
      server.use(
        http.get(`${API_BASE}/api/v1/servers/server-1/members`, () =>
          HttpResponse.json({
            members: [
              { ...mockMember, last_seen: 1700000000 },
              { ...mockMember2, last_seen: null },
            ],
          })
        )
      );
      await useMemberStore.getState().fetchMembers('server-1');
      expect(useMemberStore.getState().lastSeenByUser.get('user-1')).toBe(1700000000);
      expect(useMemberStore.getState().lastSeenByUser.has('user-2')).toBe(false);
    });

    it('keeps a known role and treats an unknown one as member', async () => {
      server.use(
        http.get(`${API_BASE}/api/v1/servers/server-1/members`, () =>
          HttpResponse.json({
            members: [
              { ...mockMember, role: 'admin' },
              { ...mockMember2, role: 'x other' },
            ],
          })
        )
      );
      await useMemberStore.getState().fetchMembers('server-1');
      expect(useMemberStore.getState().members.map((m) => m.role)).toEqual(['admin', 'member']);
    });

    it('sets error on fetch failure', async () => {
      server.use(
        http.get(`${API_BASE}/api/v1/servers/server-1/members`, () =>
          HttpResponse.json({ error: 'Forbidden' }, { status: 403 })
        )
      );
      await useMemberStore.getState().fetchMembers('server-1');
      expect(useMemberStore.getState().error).toBe('Forbidden');
      expect(useMemberStore.getState().isLoading).toBe(false);
    });

    it('handles empty member list', async () => {
      server.use(
        http.get(`${API_BASE}/api/v1/servers/server-1/members`, () =>
          HttpResponse.json({ members: [] })
        )
      );
      await useMemberStore.getState().fetchMembers('server-1');
      expect(useMemberStore.getState().members).toHaveLength(0);
    });

    it('drops an older response that lands after a newer fetch (Security#71)', async () => {
      // Mutation: no request token, so server-A's late response replaces server-B's list.
      let releaseA!: () => void;
      const aHeld = new Promise<void>((r) => (releaseA = r));
      server.use(
        http.get(`${API_BASE}/api/v1/servers/server-a/members`, async () => {
          await aHeld;
          return HttpResponse.json({ members: [mockMember] });
        }),
        http.get(`${API_BASE}/api/v1/servers/server-b/members`, () =>
          HttpResponse.json({ members: [mockMember2] })
        )
      );
      const a = useMemberStore.getState().fetchMembers('server-a');
      await useMemberStore.getState().fetchMembers('server-b');
      releaseA();
      await a;
      const state = useMemberStore.getState();
      expect(state.membersServerId).toBe('server-b');
      expect(state.members.map((m) => m.user_id)).toEqual([mockMember2.user_id]);
      expect(state.isLoading).toBe(false);
    });

    it('drops a response that lands after the list was cleared', async () => {
      // Mutation: clearMembers does not retire the in-flight request.
      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      server.use(
        http.get(`${API_BASE}/api/v1/servers/server-1/members`, async () => {
          await held;
          return HttpResponse.json({ members: [mockMember] });
        })
      );
      const pending = useMemberStore.getState().fetchMembers('server-1');
      useMemberStore.getState().clearMembers();
      release();
      await pending;
      expect(useMemberStore.getState().members).toHaveLength(0);
      expect(useMemberStore.getState().membersServerId).toBeNull();
    });
  });

  describe('addMember', () => {
    it('adds a member', () => {
      useMemberStore.getState().addMember(mockMember);
      expect(useMemberStore.getState().members).toHaveLength(1);
      expect(useMemberStore.getState().members[0].user_id).toBe('user-1');
    });

    it('prevents duplicate members', () => {
      useMemberStore.getState().addMember(mockMember);
      useMemberStore.getState().addMember(mockMember);
      expect(useMemberStore.getState().members).toHaveLength(1);
    });
  });

  describe('removeMember', () => {
    it('removes a member by userId', () => {
      useMemberStore.getState().addMember(mockMember);
      useMemberStore.getState().addMember(mockMember2);
      useMemberStore.getState().removeMember('user-1');
      expect(useMemberStore.getState().members).toHaveLength(1);
      expect(useMemberStore.getState().members[0].user_id).toBe('user-2');
    });
  });

  describe('updateMemberProfile', () => {
    it('updates display_name for existing member', () => {
      useMemberStore.getState().addMember(mockMember);
      useMemberStore.getState().updateMemberProfile('user-1', { display_name: 'New Name' });
      expect(useMemberStore.getState().members[0].display_name).toBe('New Name');
    });

    it('updates username for existing member', () => {
      useMemberStore.getState().addMember(mockMember);
      useMemberStore.getState().updateMemberProfile('user-1', { username: 'newusername' });
      expect(useMemberStore.getState().members[0].username).toBe('newusername');
    });

    it('does nothing for nonexistent member', () => {
      useMemberStore.getState().addMember(mockMember);
      useMemberStore.getState().updateMemberProfile('nonexistent', { display_name: 'Test' });
      expect(useMemberStore.getState().members).toHaveLength(1);
      expect(useMemberStore.getState().members[0].display_name).toBe('Test User');
    });
  });

  describe('setOnlineUsers', () => {
    it('sets online user IDs', () => {
      useMemberStore.getState().setOnlineUsers(['user-1', 'user-2']);
      expect(useMemberStore.getState().onlineUserIds.has('user-1')).toBe(true);
      expect(useMemberStore.getState().onlineUserIds.has('user-2')).toBe(true);
    });

    it('preserves DND status when updating online users', () => {
      useMemberStore.getState().setUserStatus('user-1', 'dnd');
      useMemberStore.getState().setOnlineUsers(['user-1', 'user-2']);
      expect(useMemberStore.getState().userStatuses.get('user-1')).toBe('dnd');
    });

    it('sets new users to online by default', () => {
      useMemberStore.getState().setOnlineUsers(['user-1']);
      expect(useMemberStore.getState().userStatuses.get('user-1')).toBe('online');
    });
  });

  describe('setUserOnline', () => {
    it('adds user to onlineUserIds', () => {
      useMemberStore.getState().setUserOnline('user-1');
      expect(useMemberStore.getState().onlineUserIds.has('user-1')).toBe(true);
      expect(useMemberStore.getState().userStatuses.get('user-1')).toBe('online');
    });
  });

  describe('setUserOffline', () => {
    it('removes user from onlineUserIds', () => {
      useMemberStore.getState().setUserOnline('user-1');
      useMemberStore.getState().setUserOffline('user-1');
      expect(useMemberStore.getState().onlineUserIds.has('user-1')).toBe(false);
      expect(useMemberStore.getState().userStatuses.get('user-1')).toBe('offline');
    });
  });

  describe('setUserStatus', () => {
    it('sets specific status', () => {
      useMemberStore.getState().setUserStatus('user-1', 'dnd');
      expect(useMemberStore.getState().userStatuses.get('user-1')).toBe('dnd');
    });

    it('adds to onlineUserIds for online status', () => {
      useMemberStore.getState().setUserStatus('user-1', 'online');
      expect(useMemberStore.getState().onlineUserIds.has('user-1')).toBe(true);
    });

    it('adds to onlineUserIds for dnd status', () => {
      useMemberStore.getState().setUserStatus('user-1', 'dnd');
      expect(useMemberStore.getState().onlineUserIds.has('user-1')).toBe(true);
    });

    it('removes from onlineUserIds for offline status', () => {
      useMemberStore.getState().setUserStatus('user-1', 'online');
      useMemberStore.getState().setUserStatus('user-1', 'offline');
      expect(useMemberStore.getState().onlineUserIds.has('user-1')).toBe(false);
    });

    it('removes from onlineUserIds for invisible status', () => {
      useMemberStore.getState().setUserStatus('user-1', 'online');
      useMemberStore.getState().setUserStatus('user-1', 'invisible');
      expect(useMemberStore.getState().onlineUserIds.has('user-1')).toBe(false);
    });
  });

  describe('setUserLastSeen', () => {
    it('sets last seen timestamp', () => {
      useMemberStore.getState().setUserLastSeen('user-1', 1700000000);
      expect(useMemberStore.getState().lastSeenByUser.get('user-1')).toBe(1700000000);
    });
  });

  describe('setPresenceSnapshot', () => {
    it('bulk sets presence', () => {
      useMemberStore.getState().setPresenceSnapshot([
        { user_id: 'user-1', status: 'online' },
        { user_id: 'user-2', status: 'dnd' },
      ]);
      expect(useMemberStore.getState().onlineUserIds.has('user-1')).toBe(true);
      expect(useMemberStore.getState().onlineUserIds.has('user-2')).toBe(true);
      expect(useMemberStore.getState().userStatuses.get('user-2')).toBe('dnd');
    });

    it('does not add offline users to onlineUserIds', () => {
      useMemberStore.getState().setPresenceSnapshot([{ user_id: 'user-1', status: 'offline' }]);
      expect(useMemberStore.getState().onlineUserIds.has('user-1')).toBe(false);
      expect(useMemberStore.getState().userStatuses.get('user-1')).toBe('offline');
    });
  });

  describe('setSelfStatus', () => {
    it('sets self status', () => {
      useMemberStore.getState().setSelfStatus('dnd');
      expect(useMemberStore.getState().selfStatus).toBe('dnd');
    });

    it('defaults to online', () => {
      expect(useMemberStore.getState().selfStatus).toBe('online');
    });
  });

  describe('server enforcement fields', () => {
    it('should include server_muted and server_deafened in member data', () => {
      useMemberStore.getState().addMember({
        ...mockMember,
        user_id: 'u-enforced',
        username: 'enforced-user',
        server_muted: true,
        server_deafened: false,
      });
      const member = useMemberStore.getState().members.find((m) => m.user_id === 'u-enforced');
      expect(member?.server_muted).toBe(true);
      expect(member?.server_deafened).toBe(false);
    });

    it('updates and clears timed_out_until for existing members', () => {
      useMemberStore.getState().addMember(mockMember);
      useMemberStore.getState().setMemberTimeout('user-1', '2026-06-28T12:00:00Z');
      expect(useMemberStore.getState().members[0].timed_out_until).toBe('2026-06-28T12:00:00Z');

      useMemberStore.getState().setMemberTimeout('user-1', null);
      expect(useMemberStore.getState().members[0].timed_out_until).toBeNull();
    });
  });

  describe('clearMembers', () => {
    it('clears members list but preserves presence', () => {
      useMemberStore.getState().addMember(mockMember);
      useMemberStore.getState().setUserOnline('user-1');
      useMemberStore.getState().clearMembers();
      expect(useMemberStore.getState().members).toHaveLength(0);
      // Presence is preserved (not tied to specific server)
      expect(useMemberStore.getState().onlineUserIds.has('user-1')).toBe(true);
    });
  });

  describe('channel-scoped member list', () => {
    it('fetches channel members and merges last_seen', async () => {
      server.use(
        http.get(`${API_BASE}/api/v1/channels/ch-1/members`, () =>
          HttpResponse.json({
            members: [{ ...mockMember, last_seen: 1700000123 }],
          })
        )
      );

      await useMemberStore.getState().fetchChannelMembers('ch-1');
      const state = useMemberStore.getState();
      expect(state.channelMembersByChannel['ch-1']).toHaveLength(1);
      expect(state.channelMembersByChannel['ch-1'][0].user_id).toBe('user-1');
      expect(state.channelMembersLoading).toBe(false);
      expect(state.channelMembersError).toBeNull();
      expect(state.lastSeenByUser.get('user-1')).toBe(1700000123);
    });

    it('fails closed with error state on 404/failure', async () => {
      server.use(
        http.get(`${API_BASE}/api/v1/channels/ch-404/members`, () =>
          HttpResponse.json({ error: 'Channel not found or access denied' }, { status: 404 })
        )
      );

      await useMemberStore.getState().fetchChannelMembers('ch-404');
      const state = useMemberStore.getState();
      expect(state.channelMembersByChannel['ch-404']).toBeUndefined();
      expect(state.channelMembersError).toBe('Channel not found or access denied');
      expect(state.channelMembersLoading).toBe(false);
    });

    it('discards an in-flight channel fetch invalidated before it resolves', async () => {
      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      server.use(
        http.get(`${API_BASE}/api/v1/channels/ch-stale/members`, async () => {
          await held;
          return HttpResponse.json({ members: [mockMember] });
        })
      );

      const pending = useMemberStore.getState().fetchChannelMembers('ch-stale');
      expect(useMemberStore.getState().channelMembersLoading).toBe(true);
      useMemberStore.getState().invalidateChannelMembers(['ch-stale']);
      expect(useMemberStore.getState().channelMembersLoading).toBe(false);

      release();
      await pending;

      expect(useMemberStore.getState().channelMembersByChannel['ch-stale']).toBeUndefined();
      expect(useMemberStore.getState().channelMembersLoading).toBe(false);
    });

    it('invalidates selected channels or clears all cached channels', () => {
      useMemberStore.setState({
        channelMembersByChannel: { 'ch-a': [mockMember], 'ch-b': [mockMember2] },
      });

      useMemberStore.getState().invalidateChannelMembers(['ch-a']);
      expect(useMemberStore.getState().channelMembersByChannel['ch-a']).toBeUndefined();
      expect(useMemberStore.getState().channelMembersByChannel['ch-b']).toHaveLength(1);

      useMemberStore.getState().invalidateChannelMembers();
      expect(useMemberStore.getState().channelMembersByChannel).toEqual({});
    });

    it('toggles memberListScope between channel and all', () => {
      expect(useMemberStore.getState().memberListScope).toBe('channel');
      useMemberStore.getState().setMemberListScope('all');
      expect(useMemberStore.getState().memberListScope).toBe('all');
      useMemberStore.getState().setMemberListScope('channel');
      expect(useMemberStore.getState().memberListScope).toBe('channel');
    });

    it('propagates removeMember, updateMemberProfile, and setMemberTimeout to channel caches', () => {
      useMemberStore.setState({
        members: [mockMember, mockMember2],
        channelMembersByChannel: { 'ch-1': [mockMember, mockMember2] },
      });

      useMemberStore.getState().updateMemberProfile('user-1', { display_name: 'Renamed' });
      expect(useMemberStore.getState().channelMembersByChannel['ch-1'][0].display_name).toBe(
        'Renamed'
      );

      useMemberStore.getState().setMemberTimeout('user-1', '2026-06-28T12:00:00Z');
      expect(useMemberStore.getState().channelMembersByChannel['ch-1'][0].timed_out_until).toBe(
        '2026-06-28T12:00:00Z'
      );

      useMemberStore.getState().removeMember('user-1');
      expect(useMemberStore.getState().channelMembersByChannel['ch-1']).toHaveLength(1);
      expect(useMemberStore.getState().channelMembersByChannel['ch-1'][0].user_id).toBe('user-2');
    });

    it('tracks membersLoadingServerId during fetchMembers and clears it on settle/error', async () => {
      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      server.use(
        http.get(`${API_BASE}/api/v1/servers/server-loading/members`, async () => {
          await held;
          return HttpResponse.json({ members: [mockMember] });
        })
      );

      const pending = useMemberStore.getState().fetchMembers('server-loading');
      expect(useMemberStore.getState().membersLoadingServerId).toBe('server-loading');
      expect(useMemberStore.getState().membersServerId).toBeNull();

      release();
      await pending;
      expect(useMemberStore.getState().membersLoadingServerId).toBeNull();
      expect(useMemberStore.getState().membersServerId).toBe('server-loading');

      server.use(
        http.get(`${API_BASE}/api/v1/servers/server-err/members`, () =>
          HttpResponse.json({ error: 'Boom' }, { status: 500 })
        )
      );
      await useMemberStore.getState().fetchMembers('server-err');
      expect(useMemberStore.getState().membersLoadingServerId).toBeNull();
    });

    it('keeps channelMembersLoading true until all non-invalidated channel fetches settle', async () => {
      let releaseA!: () => void;
      let releaseB!: () => void;
      const heldA = new Promise<void>((r) => (releaseA = r));
      const heldB = new Promise<void>((r) => (releaseB = r));
      server.use(
        http.get(`${API_BASE}/api/v1/channels/ch-a/members`, async () => {
          await heldA;
          return HttpResponse.json({ members: [mockMember] });
        }),
        http.get(`${API_BASE}/api/v1/channels/ch-b/members`, async () => {
          await heldB;
          return HttpResponse.json({ members: [mockMember2] });
        })
      );

      const pendingA = useMemberStore.getState().fetchChannelMembers('ch-a', 'server-1');
      const pendingB = useMemberStore.getState().fetchChannelMembers('ch-b', 'server-1');
      expect(useMemberStore.getState().channelMembersLoading).toBe(true);

      // Invalidating uncached ch-a fences it without clearing loading for ch-b.
      useMemberStore.getState().invalidateChannelMembers(['ch-a']);
      expect(useMemberStore.getState().channelMembersLoading).toBe(true);

      releaseA();
      await pendingA;
      expect(useMemberStore.getState().channelMembersByChannel['ch-a']).toBeUndefined();
      expect(useMemberStore.getState().channelMembersLoading).toBe(true);

      releaseB();
      await pendingB;
      expect(useMemberStore.getState().channelMembersByChannel['ch-b']).toHaveLength(1);
      expect(useMemberStore.getState().channelMembersServerByChannel['ch-b']).toBe('server-1');
      expect(useMemberStore.getState().channelMembersLoading).toBe(false);
    });

    it('scopes removeMember and setMemberTimeout to the target server cache', () => {
      useMemberStore.setState({
        members: [mockMember, mockMember2],
        membersServerId: 'server-1',
        channelMembersByChannel: {
          'ch-s1': [mockMember, mockMember2],
          'ch-s2': [mockMember, mockMember2],
        },
        channelMembersServerByChannel: {
          'ch-s1': 'server-1',
          'ch-s2': 'server-2',
        },
      });

      useMemberStore.getState().setMemberTimeout('user-1', '2026-06-28T12:00:00Z', 'server-1');
      expect(useMemberStore.getState().channelMembersByChannel['ch-s1'][0].timed_out_until).toBe(
        '2026-06-28T12:00:00Z'
      );
      expect(
        useMemberStore.getState().channelMembersByChannel['ch-s2'][0].timed_out_until
      ).toBeUndefined();

      useMemberStore.getState().removeMember('user-1', 'server-1');
      expect(useMemberStore.getState().channelMembersByChannel['ch-s1']).toHaveLength(1);
      expect(useMemberStore.getState().channelMembersByChannel['ch-s2']).toHaveLength(2);
    });

    it('invalidates previous server channel caches when switching servers via fetchMembers', async () => {
      useMemberStore.setState({
        membersServerId: 'server-1',
        channelMembersByChannel: {
          'ch-s1': [mockMember],
          'ch-s2': [mockMember2],
        },
        channelMembersServerByChannel: {
          'ch-s1': 'server-1',
          'ch-s2': 'server-2',
        },
      });
      server.use(
        http.get(`${API_BASE}/api/v1/servers/server-2/members`, () =>
          HttpResponse.json({ members: [mockMember2] })
        )
      );

      await useMemberStore.getState().fetchMembers('server-2');
      expect(useMemberStore.getState().channelMembersByChannel['ch-s1']).toBeUndefined();
      expect(useMemberStore.getState().channelMembersByChannel['ch-s2']).toHaveLength(1);
    });
  });
});
