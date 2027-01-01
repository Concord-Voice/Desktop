import { useChannelStore } from '@/renderer/stores/chat/channelStore';
import { useChatStore } from '@/renderer/stores/chat/chatStore';
import { useUnreadStore } from '@/renderer/stores/chat/unreadStore';
import { useVoiceStore } from '@/renderer/stores/voice/voiceStore';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { useClientConfigStore } from '@/renderer/stores/ui/clientConfigStore';
import { e2eeService } from '@/renderer/services/e2ee/e2eeService';
import { clearIndex, indexMessage, isIndexed } from '@/renderer/services/messaging/searchService';
import { resetAllStores } from '../../helpers/store-helpers';
import { mockChannel, mockEncryptedChannel, mockMessage } from '../../mocks/fixtures';
import { server } from '../../mocks/server';
import { http, HttpResponse } from 'msw';
import { deferred } from '../../helpers/deferred';
import { captureAuthLifecycle } from '@/renderer/services/system/postLoginHydrationLifecycle';

const API_BASE = 'http://localhost:8080';

beforeAll(() => server.listen({ onUnhandledFrame: 'bypass' }));
afterAll(() => server.close());
afterEach(() => {
  vi.restoreAllMocks();
  server.resetHandlers();
});

describe('channelStore', () => {
  beforeEach(() => {
    resetAllStores();
    clearIndex();
    useAuthStore.getState().setAccessToken('mock-token');
  });

  describe('addChannel', () => {
    it('adds a channel', () => {
      useChannelStore.getState().addChannel(mockChannel);
      expect(useChannelStore.getState().channels).toHaveLength(1);
      expect(useChannelStore.getState().channels[0].name).toBe('general');
      expect(useChannelStore.getState().channelIdsByServer['server-1']).toEqual(['channel-1']);
    });
  });

  describe('updateChannel', () => {
    it('updates channel properties', () => {
      useChannelStore.getState().addChannel(mockChannel);
      useChannelStore.getState().updateChannel('channel-1', { name: 'renamed' });
      expect(useChannelStore.getState().channels[0].name).toBe('renamed');
    });

    it('does not affect other channels', () => {
      useChannelStore.getState().addChannel(mockChannel);
      useChannelStore.getState().addChannel(mockEncryptedChannel);
      useChannelStore.getState().updateChannel('channel-1', { name: 'renamed' });
      expect(useChannelStore.getState().channels[1].name).toBe('encrypted-chat');
    });
  });

  describe('removeChannel', () => {
    it('removes a channel', () => {
      useChannelStore.getState().addChannel(mockChannel);
      useChannelStore.getState().addChannel(mockEncryptedChannel);
      useChannelStore.getState().removeChannel('channel-1');
      expect(useChannelStore.getState().channels).toHaveLength(1);
      expect(useChannelStore.getState().channels[0].id).toBe('channel-2');
      expect(useChannelStore.getState().channelIdsByServer['server-1']).toEqual(['channel-2']);
    });

    it('cascades to clear messages and unreads', () => {
      useChannelStore.getState().addChannel(mockChannel);
      useChatStore.getState().addMessage('channel-1', mockMessage);
      useUnreadStore.getState().setUnreadCount('channel-1', 3);
      useChannelStore.getState().removeChannel('channel-1');
      expect(useChatStore.getState().messagesByChannel.has('channel-1')).toBe(false);
      expect(useUnreadStore.getState().unreadCounts.has('channel-1')).toBe(false);
    });

    it('removes only the deleted channel from the in-memory search index', () => {
      useChannelStore.getState().addChannel(mockChannel);
      useChannelStore.getState().addChannel(mockEncryptedChannel);
      indexMessage('removed-channel-message', 'revoked plaintext', 'channel-1');
      indexMessage('retained-channel-message', 'retained plaintext', 'channel-2');

      useChannelStore.getState().removeChannel('channel-1');

      expect(isIndexed('removed-channel-message')).toBe(false);
      expect(isIndexed('retained-channel-message')).toBe(true);
    });

    it('invalidates the E2EE generation before removing the search scope', () => {
      useChannelStore.getState().addChannel(mockChannel);
      indexMessage('generation-order-message', 'revoked plaintext', 'channel-1');
      const searchWasPresentAtInvalidation: boolean[] = [];
      const invalidateSpy = vi
        .spyOn(e2eeService, 'invalidateChannelKey')
        .mockImplementation(() =>
          searchWasPresentAtInvalidation.push(isIndexed('generation-order-message'))
        );

      useChannelStore.getState().removeChannel('channel-1');

      expect(invalidateSpy).toHaveBeenCalledOnce();
      expect(invalidateSpy).toHaveBeenCalledWith('channel-1');
      expect(searchWasPresentAtInvalidation).toEqual([true]);
      expect(isIndexed('generation-order-message')).toBe(false);
    });

    it('clears activeChannelId if the active channel is removed', () => {
      useChannelStore.getState().addChannel(mockChannel);
      useChannelStore.getState().setActiveChannel('channel-1');
      useChannelStore.getState().removeChannel('channel-1');
      expect(useChannelStore.getState().activeChannelId).toBeNull();
    });

    it('preserves activeChannelId when a different channel is removed', () => {
      useChannelStore.getState().addChannel(mockChannel);
      useChannelStore.getState().addChannel(mockEncryptedChannel);
      useChannelStore.getState().setActiveChannel('channel-1');
      useChannelStore.getState().removeChannel('channel-2');
      expect(useChannelStore.getState().activeChannelId).toBe('channel-1');
    });

    it('cleans up lastChannelByServer references', () => {
      useChannelStore.setState({
        lastChannelByServer: { 'server-1': 'channel-1', 'server-2': 'channel-2' },
      });
      useChannelStore.getState().addChannel(mockChannel);
      useChannelStore.getState().removeChannel('channel-1');
      expect(useChannelStore.getState().lastChannelByServer['server-1']).toBeUndefined();
      expect(useChannelStore.getState().lastChannelByServer['server-2']).toBe('channel-2');
    });
  });

  describe('setActiveChannel', () => {
    it('sets active channel', () => {
      useChannelStore.getState().setActiveChannel('channel-1');
      expect(useChannelStore.getState().activeChannelId).toBe('channel-1');
    });

    it('clears active channel with null', () => {
      useChannelStore.getState().setActiveChannel('channel-1');
      useChannelStore.getState().setActiveChannel(null);
      expect(useChannelStore.getState().activeChannelId).toBeNull();
    });

    it('tracks last-viewed channel per server when currentServerId is set', () => {
      useChannelStore.setState({ currentServerId: 'server-1' });
      useChannelStore.getState().setActiveChannel('channel-1');
      expect(useChannelStore.getState().lastChannelByServer['server-1']).toBe('channel-1');
    });

    it('does not set lastChannelByServer when currentServerId is null', () => {
      useChannelStore.setState({ currentServerId: null, lastChannelByServer: {} });
      useChannelStore.getState().setActiveChannel('channel-1');
      expect(Object.keys(useChannelStore.getState().lastChannelByServer)).toHaveLength(0);
    });
  });

  describe('fetchChannels', () => {
    const enableCollectionPages = () => {
      useClientConfigStore.setState({
        serverCapabilities: {
          auth: { oauthProviders: [] },
          features: { collectionPagesV1: true },
        } as never,
      });
    };

    const group = {
      id: 'group-1',
      server_id: 'server-1',
      name: 'One',
      position: 0,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    };
    const page = {
      channels: [mockChannel],
      next_cursor: null,
      channel_groups: [group],
      channel_groups_next_cursor: null,
      channel_groups_order_revision: 'revision-1',
    };
    const channelsUrl = `${API_BASE}/api/v1/servers/server-1/channels`;
    const groupsUrl = `${API_BASE}/api/v1/servers/server-1/channel-groups`;

    it.each([
      { channel_groups: [{ id: 'incomplete' }] },
      { channel_groups: null },
      { channel_groups_next_cursor: ' padded ' },
      { channel_groups_next_cursor: undefined },
      { channel_groups_order_revision: '' },
    ])('rejects malformed group metadata %j and retains the last list', async (invalid) => {
      enableCollectionPages();
      useChannelStore.getState().addChannel(mockEncryptedChannel);
      server.use(http.get(channelsUrl, () => HttpResponse.json({ ...page, ...invalid })));
      await useChannelStore.getState().fetchChannels('server-1');
      expect(useChannelStore.getState().channels).toEqual([mockEncryptedChannel]);
      expect(useChannelStore.getState().error).toBe('Failed to load channel groups');
    });

    it('rejects mixed group revisions without replacing the committed channels or revision', async () => {
      enableCollectionPages();
      useChannelStore.setState({
        currentServerId: 'server-1',
        channels: [mockEncryptedChannel],
        channelGroupsOrderRevision: 'last-complete',
      });
      server.use(
        http.get(channelsUrl, () =>
          HttpResponse.json({ ...page, channel_groups_next_cursor: 'more' })
        ),
        http.get(groupsUrl, () =>
          HttpResponse.json({ channel_groups: [], order_revision: 'newer', next_cursor: null })
        )
      );
      await useChannelStore.getState().fetchChannels('server-1');
      expect(useChannelStore.getState()).toMatchObject({
        channels: [mockEncryptedChannel],
        channelGroupsOrderRevision: 'last-complete',
        error: 'Channel group order changed while loading',
      });
    });

    it('restarts both collections only once when a group continuation repeatedly expires', async () => {
      enableCollectionPages();
      let reads = 0;
      server.use(
        http.get(channelsUrl, () => {
          reads++;
          return HttpResponse.json({
            ...page,
            channel_groups_next_cursor: reads < 3 ? 'expired' : null,
          });
        }),
        http.get(groupsUrl, () => HttpResponse.json({ code: 'invalid_page' }, { status: 400 }))
      );
      await useChannelStore.getState().fetchChannels('server-1');
      expect(reads).toBe(2);
      expect(useChannelStore.getState()).toMatchObject({
        channels: [],
        channelGroups: [],
        channelGroupsOrderReady: false,
      });
      expect(useChannelStore.getState().error).toBeTruthy();
    });

    it('accepts the same cursor on independent lists and keeps the first row for each ID', async () => {
      enableCollectionPages();
      server.use(
        http.get(channelsUrl, ({ request }) =>
          new URL(request.url).searchParams.has('cursor')
            ? HttpResponse.json({
                channels: [{ ...mockChannel, name: 'duplicate' }],
                next_cursor: null,
              })
            : HttpResponse.json({
                ...page,
                next_cursor: 'more',
                channel_groups_next_cursor: 'more',
              })
        ),
        http.get(groupsUrl, () =>
          HttpResponse.json({
            channel_groups: [{ ...group, name: 'duplicate' }],
            order_revision: 'revision-1',
            next_cursor: null,
          })
        )
      );
      await useChannelStore.getState().fetchChannels('server-1');
      expect(useChannelStore.getState().channels.map((c) => c.name)).toEqual([mockChannel.name]);
      expect(useChannelStore.getState().channelGroups).toEqual([group]);
    });

    it('replays live channel and group edits while the final page is in flight', async () => {
      enableCollectionPages();
      const state = useChannelStore.getState();
      state.addChannel(mockChannel);
      state.addChannelGroup(group);
      const started = deferred();
      const release = deferred();
      server.use(
        http.get(channelsUrl, () =>
          HttpResponse.json({ ...page, channel_groups_next_cursor: 'more' })
        ),
        http.get(groupsUrl, async () => {
          started.resolve();
          await release.promise;
          return HttpResponse.json({
            channel_groups: [],
            order_revision: 'revision-1',
            next_cursor: null,
          });
        })
      );
      const pending = state.fetchChannels('server-1');
      await started.promise;
      const addedGroup = { ...group, id: 'new', position: 1 };
      state.applyChannelGroupEvent({ ...group, name: 'renamed' });
      state.applyChannelGroupEvent(addedGroup);
      state.removeChannelGroup(group.id);
      state.addChannel(mockEncryptedChannel);
      state.updateChannel(mockChannel.id, { name: 'live edit' });
      state.reorderChannels([{ channel_id: mockChannel.id, group_id: addedGroup.id, position: 2 }]);
      release.resolve();
      await pending;
      expect(useChannelStore.getState()).toMatchObject({
        channels: [
          { id: mockChannel.id, name: 'live edit', position: 2, group_id: addedGroup.id },
          { id: mockEncryptedChannel.id },
        ],
        channelGroups: [addedGroup],
        channelGroupsOrderReady: false,
        channelGroupsOrderRevision: null,
      });
    });

    it('does not replace the selected server order with late metadata from the previous view', async () => {
      enableCollectionPages();
      const started = deferred();
      const release = deferred();
      server.use(
        http.get(channelsUrl, async () => {
          started.resolve();
          await release.promise;
          return HttpResponse.json(page);
        }),
        http.get(`${API_BASE}/api/v1/servers/server-2/channels`, () =>
          HttpResponse.json({
            ...page,
            channels: [],
            channel_groups: [],
            channel_groups_order_revision: 'new-server',
          })
        )
      );
      const pending = useChannelStore.getState().fetchChannels('server-1');
      await started.promise;
      await useChannelStore.getState().fetchChannels('server-2');
      release.resolve();
      await pending;
      expect(useChannelStore.getState()).toMatchObject({
        currentServerId: 'server-2',
        channels: [],
        channelGroups: [],
        channelGroupsOrderRevision: 'new-server',
        channelIdsByServer: { 'server-1': [mockChannel.id] },
      });
    });

    it('lets independent negotiated policy readers use the replacement snapshot', async () => {
      enableCollectionPages();
      const started = deferred();
      const release = deferred();
      let calls = 0;
      server.use(
        http.get(channelsUrl, async () => {
          const revision = ++calls;
          if (revision === 1) {
            started.resolve();
            await release.promise;
          }
          return HttpResponse.json({
            ...page,
            channels: [
              {
                ...mockChannel,
                expiration_window_seconds: 86400,
                expiration_updated_at: '2026-09-08T05:00:00Z',
                expiration_revision: revision,
                expiration_backfill_pending: false,
              },
            ],
          });
        })
      );
      const read = () =>
        useChannelStore.getState().fetchChannels('server-1', {
          targetId: mockChannel.id,
          lifecycle: captureAuthLifecycle(),
        });
      const chat = read();
      await started.promise;
      try {
        const modal = await read();
        expect(modal).toMatchObject({ kind: 'fresh', policy: { revision: 2 } });
        expect(await chat).toEqual(modal);
      } finally {
        release.resolve();
      }
    });

    it('discards an older traversal for the same server before it can replace a newer snapshot', async () => {
      enableCollectionPages();
      const started = deferred();
      const release = deferred();
      let visits = 0;
      server.use(
        http.get(channelsUrl, async () => {
          if (++visits === 1) {
            started.resolve();
            await release.promise;
            return HttpResponse.json(page);
          }
          return HttpResponse.json({
            ...page,
            channels: [mockEncryptedChannel],
            channel_groups_order_revision: 'newest',
          });
        })
      );
      const pending = useChannelStore.getState().fetchChannels('server-1', {
        targetId: mockChannel.id,
        lifecycle: captureAuthLifecycle(),
      });
      await started.promise;
      await useChannelStore.getState().fetchChannels('server-1');
      release.resolve();
      await expect(pending).resolves.toEqual({ kind: 'superseded' });
      expect(useChannelStore.getState()).toMatchObject({
        channels: [{ id: mockEncryptedChannel.id }],
        channelGroupsOrderRevision: 'newest',
        error: null,
        isLoading: false,
      });
    });

    it('does not restore a deleted group reference from a pending channel page', async () => {
      enableCollectionPages();
      server.use(
        http.get(channelsUrl, () => {
          useChannelStore.getState().removeChannelGroup(group.id);
          return HttpResponse.json({ ...page, channels: [{ ...mockChannel, group_id: group.id }] });
        })
      );
      await useChannelStore.getState().fetchChannels('server-1');
      expect(useChannelStore.getState()).toMatchObject({
        channels: [{ id: mockChannel.id, group_id: null }],
        channelGroups: [],
        channelGroupsOrderReady: false,
      });
    });

    it('applies a confirmed group move to the full order and ignores deleted groups', () => {
      const second = { ...group, id: 'group-2', position: 1 };
      const third = { ...group, id: 'group-3', position: 2 };
      useChannelStore.setState({ channelGroups: [group, second, third] });
      const state = useChannelStore.getState();
      state.applyChannelGroupMove({ ...third, position: 0 }, 'confirmed');
      state.applyChannelGroupMove({ ...group, id: 'unknown' }, 'other');
      expect(useChannelStore.getState()).toMatchObject({
        channelGroups: [
          { id: third.id, position: 0 },
          { id: group.id, position: 1 },
          { id: second.id, position: 2 },
        ],
        channelGroupsOrderRevision: 'confirmed',
        channelGroupsOrderReady: true,
      });
    });

    it('stages independent channel and group cursors before publishing a negotiated list', async () => {
      enableCollectionPages();
      const requests: string[] = [];
      const secondChannel = { ...mockEncryptedChannel, group_id: 'group-2' };
      server.use(
        http.get(`${API_BASE}/api/v1/servers/server-1/channels`, ({ request }) => {
          const url = new URL(request.url);
          requests.push(`${url.searchParams.get('page')}:${url.searchParams.get('cursor')}`);
          if (url.searchParams.get('cursor') === 'channels-2') {
            return HttpResponse.json({ channels: [secondChannel], next_cursor: null });
          }
          return HttpResponse.json({
            channels: [mockChannel],
            next_cursor: 'channels-2',
            channel_groups: [
              {
                id: 'group-1',
                server_id: 'server-1',
                name: 'One',
                position: 0,
                created_at: '2026-01-01T00:00:00Z',
                updated_at: '2026-01-01T00:00:00Z',
              },
            ],
            channel_groups_next_cursor: 'groups-2',
            channel_groups_order_revision: 'revision-1',
          });
        }),
        http.get(`${API_BASE}/api/v1/servers/server-1/channel-groups`, ({ request }) => {
          expect(new URL(request.url).searchParams.get('cursor')).toBe('groups-2');
          return HttpResponse.json({
            channel_groups: [
              {
                id: 'group-2',
                server_id: 'server-1',
                name: 'Two',
                position: 1,
                created_at: '2026-01-01T00:00:00Z',
                updated_at: '2026-01-01T00:00:00Z',
              },
            ],
            next_cursor: null,
            order_revision: 'revision-1',
          });
        })
      );

      await useChannelStore.getState().fetchChannels('server-1');

      expect(requests).toEqual(['v1:null', 'v1:channels-2']);
      expect(useChannelStore.getState().channels.map((channel) => channel.id)).toEqual([
        mockChannel.id,
        secondChannel.id,
      ]);
      expect(useChannelStore.getState().channelGroups.map((group) => group.id)).toEqual([
        'group-1',
        'group-2',
      ]);
      expect(useChannelStore.getState().channelGroupsOrderRevision).toBe('revision-1');
      expect(useChannelStore.getState().channelGroupsOrderReady).toBe(true);
    });

    it('does not restart on an invalid first page', async () => {
      enableCollectionPages();
      let calls = 0;
      server.use(
        http.get(`${API_BASE}/api/v1/servers/server-1/channels`, () => {
          calls++;
          return HttpResponse.json({ code: 'invalid_page' }, { status: 400 });
        })
      );
      await useChannelStore.getState().fetchChannels('server-1');
      expect(calls).toBe(1);
    });

    it.each(['channels', 'channel-groups'])(
      'discards a repeated %s cursor without publishing partial rows',
      async (collection) => {
        enableCollectionPages();
        let calls = 0;
        server.use(
          http.get(`${API_BASE}/api/v1/servers/server-1/channels`, () => {
            calls++;
            return HttpResponse.json({
              channels: [mockChannel],
              next_cursor: collection === 'channels' && calls < 3 ? 'again' : null,
              channel_groups: [],
              channel_groups_next_cursor: collection === 'channel-groups' ? 'again' : null,
              channel_groups_order_revision: 'revision-1',
            });
          }),
          http.get(`${API_BASE}/api/v1/servers/server-1/channel-groups`, () => {
            calls++;
            return HttpResponse.json({
              channel_groups: [],
              order_revision: 'revision-1',
              next_cursor: calls < 3 ? 'again' : null,
            });
          })
        );
        await useChannelStore.getState().fetchChannels('server-1');
        expect(calls).toBe(2);
        expect(useChannelStore.getState().channels).toHaveLength(0);
      }
    );

    it('restarts a negotiated traversal once for an invalid continuation cursor', async () => {
      enableCollectionPages();
      let firstPageRequests = 0;
      let continuationRequests = 0;
      server.use(
        http.get(`${API_BASE}/api/v1/servers/server-1/channels`, ({ request }) => {
          const cursor = new URL(request.url).searchParams.get('cursor');
          if (cursor === 'bad-cursor') {
            continuationRequests += 1;
            return HttpResponse.json({ code: 'invalid_page' }, { status: 400 });
          }
          firstPageRequests += 1;
          return HttpResponse.json({
            channels: [mockChannel],
            next_cursor: firstPageRequests === 1 ? 'bad-cursor' : null,
            channel_groups: [],
            channel_groups_next_cursor: null,
            channel_groups_order_revision: 'revision-1',
          });
        })
      );

      await useChannelStore.getState().fetchChannels('server-1');

      expect(firstPageRequests).toBe(2);
      expect(continuationRequests).toBe(1);
      expect(useChannelStore.getState().channels).toHaveLength(1);
    });

    it('fetches channels from API and sets first text channel as active', async () => {
      await useChannelStore.getState().fetchChannels('server-1');
      const state = useChannelStore.getState();
      expect(state.channels).toHaveLength(1);
      expect(state.channels[0].name).toBe('general');
      expect(state.activeChannelId).toBe('channel-1');
      expect(state.isLoading).toBe(false);
    });

    it('sets error on fetch failure', async () => {
      server.use(
        http.get(`${API_BASE}/api/v1/servers/server-1/channels`, () =>
          HttpResponse.json({ error: 'Forbidden' }, { status: 403 })
        )
      );
      await useChannelStore.getState().fetchChannels('server-1');
      expect(useChannelStore.getState().error).toBe('Forbidden');
      expect(useChannelStore.getState().isLoading).toBe(false);
    });

    it('saves current channel when switching servers', async () => {
      // Simulate being on server-1 with channel-1 active
      useChannelStore.setState({
        currentServerId: 'server-1',
        activeChannelId: 'channel-1',
      });

      // Switch to server-2
      server.use(
        http.get(`${API_BASE}/api/v1/servers/server-2/channels`, () =>
          HttpResponse.json({
            channels: [{ ...mockChannel, id: 'ch-2', server_id: 'server-2', name: 'lobby' }],
          })
        )
      );
      await useChannelStore.getState().fetchChannels('server-2');

      expect(useChannelStore.getState().lastChannelByServer['server-1']).toBe('channel-1');
      expect(useChannelStore.getState().currentServerId).toBe('server-2');
    });

    it('restores last-viewed channel when returning to a server', async () => {
      useChannelStore.setState({
        lastChannelByServer: { 'server-1': 'channel-1' },
      });

      await useChannelStore.getState().fetchChannels('server-1');
      expect(useChannelStore.getState().activeChannelId).toBe('channel-1');
    });

    it('falls back to first text channel if lastChannel is gone', async () => {
      useChannelStore.setState({
        lastChannelByServer: { 'server-1': 'nonexistent-channel' },
      });

      await useChannelStore.getState().fetchChannels('server-1');
      // Should pick first text channel from the API response
      expect(useChannelStore.getState().activeChannelId).toBe('channel-1');
    });

    it('handles empty channel list', async () => {
      server.use(
        http.get(`${API_BASE}/api/v1/servers/server-1/channels`, () =>
          HttpResponse.json({ channels: [] })
        )
      );
      await useChannelStore.getState().fetchChannels('server-1');
      expect(useChannelStore.getState().channels).toHaveLength(0);
      expect(useChannelStore.getState().activeChannelId).toBeNull();
    });

    it('does not clear activeChannelId when re-fetching same server', async () => {
      useChannelStore.setState({ currentServerId: 'server-1', activeChannelId: 'channel-1' });
      await useChannelStore.getState().fetchChannels('server-1');
      // Should not have cleared activeChannelId before fetching
      expect(useChannelStore.getState().activeChannelId).toBe('channel-1');
    });

    it('ignores malformed channel rows without purging cached channel state', async () => {
      useChannelStore.setState({
        channels: [mockChannel, mockEncryptedChannel],
        channelIdsByServer: { 'server-1': ['channel-1', 'channel-2'] },
        currentServerId: 'server-1',
        activeChannelId: 'channel-1',
      });
      useChatStore.getState().addMessage('channel-2', {
        ...mockMessage,
        id: 'retained-channel-message',
        channel_id: 'channel-2',
      });
      useUnreadStore.getState().setUnreadCount('channel-2', 3);
      indexMessage('retained-channel-message', 'retained plaintext', 'channel-2');
      server.use(
        http.get(`${API_BASE}/api/v1/servers/server-1/channels`, () =>
          HttpResponse.json({ channels: [{}] })
        )
      );

      await useChannelStore.getState().fetchChannels('server-1');

      expect(useChannelStore.getState().channelIdsByServer['server-1']).toEqual([
        'channel-1',
        'channel-2',
      ]);
      expect(useChatStore.getState().messagesByChannel.has('channel-2')).toBe(true);
      expect(useUnreadStore.getState().unreadCounts.get('channel-2')).toBe(3);
      expect(isIndexed('retained-channel-message')).toBe(true);
      expect(useChannelStore.getState().isLoading).toBe(false);
    });

    it('purges channels removed by an authoritative re-fetch', async () => {
      let requestCount = 0;
      server.use(
        http.get(`${API_BASE}/api/v1/servers/server-1/channels`, () => {
          requestCount++;
          return HttpResponse.json({
            channels: requestCount === 1 ? [mockChannel, mockEncryptedChannel] : [mockChannel],
          });
        })
      );

      await useChannelStore.getState().fetchChannels('server-1');
      useChatStore.getState().addMessage('channel-2', {
        ...mockMessage,
        id: 'removed-channel-message',
        channel_id: 'channel-2',
      });
      useUnreadStore.getState().setUnreadCount('channel-2', 3);
      indexMessage('removed-channel-message', 'revoked plaintext', 'channel-2');

      await useChannelStore.getState().fetchChannels('server-1');

      expect(useChannelStore.getState().channelIdsByServer['server-1']).toEqual(['channel-1']);
      expect(useChatStore.getState().messagesByChannel.has('channel-2')).toBe(false);
      expect(useUnreadStore.getState().unreadCounts.has('channel-2')).toBe(false);
      expect(isIndexed('removed-channel-message')).toBe(false);
    });

    it.each([
      ['removeChannel', () => useChannelStore.getState().removeChannel('channel-1'), ['channel-2']],
      [
        'removeServerChannels',
        () => useChannelStore.getState().removeServerChannels('server-1'),
        [],
      ],
      ['clearChannels', () => useChannelStore.getState().clearChannels(), []],
    ])('reconciles a stale response after %s', async (_name, revokeAccess, expectedIds) => {
      const started = deferred();
      const release = deferred();
      server.use(
        http.get(`${API_BASE}/api/v1/servers/server-1/channels`, async () => {
          started.resolve();
          await release.promise;
          return HttpResponse.json({ channels: [mockChannel, mockEncryptedChannel] });
        })
      );

      const fetchPromise = useChannelStore.getState().fetchChannels('server-1');
      await started.promise;
      revokeAccess();
      release.resolve();
      await fetchPromise;

      expect(useChannelStore.getState().channels.map((channel) => channel.id)).toEqual(expectedIds);
      expect(
        useChannelStore.getState().channels.some((channel) => channel.id === 'channel-1')
      ).toBe(false);
      expect(useChannelStore.getState().isLoading).toBe(false);
    });
  });

  describe('removeServerChannels', () => {
    it('purges a non-active server without clearing the active server', async () => {
      await useChannelStore.getState().fetchChannels('server-1');
      server.use(
        http.get(`${API_BASE}/api/v1/servers/server-2/channels`, () =>
          HttpResponse.json({
            channels: [{ ...mockChannel, id: 'server-2-channel', server_id: 'server-2' }],
          })
        )
      );
      await useChannelStore.getState().fetchChannels('server-2');
      indexMessage('server-1-message', 'revoked plaintext', 'channel-1');

      useChannelStore.getState().removeServerChannels('server-1');

      expect(useChannelStore.getState().channels.map((channel) => channel.id)).toEqual([
        'server-2-channel',
      ]);
      expect(useChannelStore.getState().currentServerId).toBe('server-2');
      expect(useChannelStore.getState().channelIdsByServer['server-1']).toBeUndefined();
      expect(isIndexed('server-1-message')).toBe(false);
    });
  });

  describe('clearChannels', () => {
    it('clears all channels', () => {
      useChannelStore.getState().addChannel(mockChannel);
      useChannelStore.getState().addChannel(mockEncryptedChannel);
      useChannelStore.getState().clearChannels();
      expect(useChannelStore.getState().channels).toHaveLength(0);
      expect(useChannelStore.getState().activeChannelId).toBeNull();
      expect(useChannelStore.getState().currentServerId).toBeNull();
    });

    it('removes every cleared channel from the in-memory search index', () => {
      useChannelStore.getState().addChannel(mockChannel);
      useChannelStore.getState().addChannel(mockEncryptedChannel);
      indexMessage('first-channel-message', 'first plaintext', 'channel-1');
      indexMessage('second-channel-message', 'second plaintext', 'channel-2');

      useChannelStore.getState().clearChannels();

      expect(isIndexed('first-channel-message')).toBe(false);
      expect(isIndexed('second-channel-message')).toBe(false);
    });

    it('invalidates every E2EE generation before removing its search scope', () => {
      useChannelStore.getState().addChannel(mockChannel);
      useChannelStore.getState().addChannel(mockEncryptedChannel);
      indexMessage('first-generation-order-message', 'first plaintext', 'channel-1');
      indexMessage('second-generation-order-message', 'second plaintext', 'channel-2');
      const indexedMessageByChannel: Record<string, string> = {
        'channel-1': 'first-generation-order-message',
        'channel-2': 'second-generation-order-message',
      };
      const observations: Array<{ channelId: string; searchScopePresent: boolean }> = [];
      const invalidateSpy = vi
        .spyOn(e2eeService, 'invalidateChannelKey')
        .mockImplementation((channelId) => {
          observations.push({
            channelId,
            searchScopePresent: isIndexed(indexedMessageByChannel[channelId] ?? ''),
          });
        });

      useChannelStore.getState().clearChannels();

      expect(invalidateSpy).toHaveBeenCalledTimes(2);
      expect(observations).toEqual([
        { channelId: 'channel-1', searchScopePresent: true },
        { channelId: 'channel-2', searchScopePresent: true },
      ]);
      expect(isIndexed('first-generation-order-message')).toBe(false);
      expect(isIndexed('second-generation-order-message')).toBe(false);
    });

    it('purges tracked channels that are not currently rendered', () => {
      useChannelStore.setState({
        channelIdsByServer: { 'server-1': ['unloaded-channel'] },
      });
      indexMessage('unloaded-message', 'revoked plaintext', 'unloaded-channel');

      useChannelStore.getState().clearChannels();

      expect(useChannelStore.getState().channelIdsByServer).toEqual({});
      expect(isIndexed('unloaded-message')).toBe(false);
    });
  });

  describe('clearChannelView', () => {
    it('preserves known server access state when no server is selected', () => {
      useChannelStore.setState({
        channels: [mockChannel],
        channelGroups: [],
        activeChannelId: mockChannel.id,
        currentServerId: mockChannel.server_id,
        channelIdsByServer: { [mockChannel.server_id]: [mockChannel.id] },
      });
      indexMessage('retained-message', 'retained plaintext', mockChannel.id);

      useChannelStore.getState().clearChannelView();

      expect(useChannelStore.getState().channels).toEqual([]);
      expect(useChannelStore.getState().channelIdsByServer).toEqual({
        [mockChannel.server_id]: [mockChannel.id],
      });
      expect(isIndexed('retained-message')).toBe(true);
    });

    it('does not let a pending fetch repopulate the cleared view', async () => {
      const started = deferred();
      const release = deferred();
      server.use(
        http.get(`${API_BASE}/api/v1/servers/server-1/channels`, async () => {
          started.resolve();
          await release.promise;
          return HttpResponse.json({ channels: [mockChannel] });
        })
      );

      const fetchPromise = useChannelStore.getState().fetchChannels('server-1');
      await started.promise;
      indexMessage('retained-during-fetch', 'retained plaintext', mockChannel.id);
      useChannelStore.getState().clearChannelView();
      release.resolve();
      await fetchPromise;

      expect(useChannelStore.getState().channels).toEqual([]);
      expect(useChannelStore.getState().activeChannelId).toBeNull();
      expect(useChannelStore.getState().currentServerId).toBeNull();
      expect(useChannelStore.getState().channelIdsByServer['server-1']).toEqual(['channel-1']);
      expect(isIndexed('retained-during-fetch')).toBe(true);
    });
  });
});

describe('channelStore expiration policy contract', () => {
  beforeEach(() => {
    resetAllStores();
    clearIndex();
    useAuthStore.getState().setAccessToken('mock-token');
  });

  it.each(['commit', 'revoke', 'remove', 'clear'] as const)(
    'settles independent legacy readers from the replacement after multiple refreshes (%s)',
    async (outcome) => {
      const first = deferred<void>();
      const second = deferred<void>();
      const third = deferred<void>();
      const release = deferred<void>();
      const finish = deferred<void>();
      let visits = 0;
      server.use(
        http.get(`${API_BASE}/api/v1/servers/server-1/channels`, async () => {
          const index = ++visits;
          [first, second, third][index - 1].resolve();
          await (index === 3 ? finish : release).promise;
          return HttpResponse.json({
            channels: [
              {
                ...mockChannel,
                name: `snapshot-${index}`,
                expiration_window_seconds: 86400,
                expiration_updated_at: '2026-09-08T05:00:00Z',
                expiration_revision: index,
                expiration_backfill_pending: false,
              },
            ],
          });
        })
      );
      const store = useChannelStore.getState();
      const read = () =>
        store.fetchChannels('server-1', {
          targetId: mockChannel.id,
          lifecycle: captureAuthLifecycle(),
        });
      try {
        const chat = read();
        await first.promise;
        const modal = read();
        await second.promise;
        const refresh = store.fetchChannels('server-1');
        await third.promise;
        if (outcome === 'revoke') store.removeServerChannels('server-1');
        if (outcome === 'remove') store.removeChannel(mockChannel.id);
        if (outcome === 'clear') store.clearChannelView();
        finish.resolve();
        await refresh;
        const results = await Promise.all([chat, modal]);
        if (outcome === 'commit') {
          for (const result of results) {
            expect(result).toMatchObject({ kind: 'fresh', policy: { revision: 3 } });
          }
          expect(useChannelStore.getState().channels[0].name).toBe('snapshot-3');
        } else {
          const kind = outcome === 'remove' ? 'missing' : 'superseded';
          expect(results).toEqual([{ kind }, { kind }]);
          expect(useChannelStore.getState().channels).toEqual([]);
        }
      } finally {
        release.resolve();
        finish.resolve();
      }
    }
  );

  it('returns a fresh result only after the requested GET and preserves a live selection', async () => {
    useChannelStore.setState({ currentServerId: 'server-1', activeChannelId: 'channel-1' });
    const started = deferred();
    const release = deferred();
    server.use(
      http.get(`${API_BASE}/api/v1/servers/server-1/channels`, async () => {
        started.resolve();
        await release.promise;
        return HttpResponse.json({
          channels: [
            {
              ...mockChannel,
              id: 'channel-1',
              expiration_window_seconds: 86400,
              expiration_updated_at: '2026-09-08T05:00:00Z',
              expiration_revision: 4,
              expiration_backfill_pending: false,
            },
            {
              ...mockChannel,
              id: 'channel-2',
              expiration_window_seconds: 86400,
              expiration_updated_at: '2026-09-08T05:00:00Z',
              expiration_revision: 4,
              expiration_backfill_pending: false,
            },
          ],
        });
      })
    );
    const fetchPromise = useChannelStore.getState().fetchChannels('server-1', {
      targetId: 'channel-1',
      lifecycle: captureAuthLifecycle(),
    });
    await started.promise;
    useChannelStore.getState().setActiveChannel('channel-2');
    try {
      release.resolve();
      await expect(fetchPromise).resolves.toEqual({
        kind: 'fresh',
        policy: {
          windowSeconds: 86400,
          updatedAt: '2026-09-08T05:00:00Z',
          revision: 4,
          backfillPending: false,
        },
      });
    } finally {
      release.resolve();
    }
    expect(useChannelStore.getState().activeChannelId).toBe('channel-2');
  });

  it('reports malformed channel rows as a fetch error for the active server view', async () => {
    const serverAChannel = { ...mockChannel, id: 'channel-a', server_id: 'server-a' };
    useChannelStore.setState({
      channels: [serverAChannel],
      currentServerId: 'server-a',
      activeChannelId: 'channel-a',
      channelIdsByServer: { 'server-a': ['channel-a'] },
    });
    server.use(
      http.get(`${API_BASE}/api/v1/servers/server-b/channels`, () =>
        HttpResponse.json({ channels: [{}] })
      )
    );

    const result = await useChannelStore.getState().fetchChannels('server-b', {
      targetId: 'channel-b',
      lifecycle: captureAuthLifecycle(),
    });

    expect(result).toEqual({ kind: 'unavailable' });
    expect(useChannelStore.getState().currentServerId).toBe('server-b');
    expect(useChannelStore.getState().channels).toEqual([serverAChannel]);
    expect(useChannelStore.getState().error).toBe('Failed to load channels');
    expect(useChannelStore.getState().isLoading).toBe(false);
  });

  it.each([
    ['malformed 200', { channels: 'malformed' }],
    ['valid channel list', { channels: [{ ...mockChannel, server_id: 'server-a' }] }],
  ])(
    'supersedes a stale server-A read after selecting server-B (%s)',
    async (_label, staleResponse) => {
      const started = deferred();
      const release = deferred();
      const serverAChannel = { ...mockChannel, id: 'channel-a', server_id: 'server-a' };
      const serverBChannel = { ...mockChannel, id: 'channel-b', server_id: 'server-b' };
      useChannelStore.setState({
        channels: [serverAChannel],
        currentServerId: 'server-a',
        activeChannelId: 'channel-a',
        channelIdsByServer: { 'server-a': ['channel-a'] },
      });
      indexMessage('server-a-message', 'retained server A message', 'channel-a');
      server.use(
        http.get(`${API_BASE}/api/v1/servers/server-a/channels`, async () => {
          started.resolve();
          await release.promise;
          return HttpResponse.json(staleResponse);
        }),
        http.get(`${API_BASE}/api/v1/servers/server-b/channels`, () =>
          HttpResponse.json({ channels: [serverBChannel] })
        )
      );

      const staleRead = useChannelStore.getState().fetchChannels('server-a', {
        targetId: 'channel-a',
        lifecycle: captureAuthLifecycle(),
      });
      await started.promise;
      try {
        await useChannelStore.getState().fetchChannels('server-b');
        expect(useChannelStore.getState().currentServerId).toBe('server-b');
        expect(useChannelStore.getState().activeChannelId).toBe('channel-b');
        release.resolve();
        await expect(staleRead).resolves.toEqual({ kind: 'superseded' });
      } finally {
        release.resolve();
      }
      expect(useChannelStore.getState().currentServerId).toBe('server-b');
      expect(useChannelStore.getState().activeChannelId).toBe('channel-b');
      expect(useChannelStore.getState().channelIdsByServer['server-a']).toEqual(['channel-a']);
      expect(isIndexed('server-a-message')).toBe(true);
    }
  );

  it('keeps the current policy when a lower revision is applied', () => {
    useChannelStore.getState().addChannel(mockChannel);
    useChannelStore.getState().applyExpirationPolicy('channel-1', {
      windowSeconds: 86400,
      updatedAt: '2026-09-08T05:00:00Z',
      revision: 4,
      backfillPending: false,
    });
    useChannelStore.getState().applyExpirationPolicy('channel-1', {
      windowSeconds: 3600,
      updatedAt: '2026-09-08T04:00:00Z',
      revision: 3,
      backfillPending: true,
    });
    expect(useChannelStore.getState().channels[0].expirationPolicy).toEqual({
      windowSeconds: 86400,
      updatedAt: '2026-09-08T05:00:00Z',
      revision: 4,
      backfillPending: false,
    });
  });

  it('reads expiration_include_pinned off a list row into the policy and keeps it off the channel (#3459)', async () => {
    useChannelStore.setState({ currentServerId: 'server-1' });
    server.use(
      http.get(`${API_BASE}/api/v1/servers/server-1/channels`, () =>
        HttpResponse.json({
          channels: [
            {
              ...mockChannel,
              expiration_window_seconds: 86400,
              expiration_updated_at: '2026-09-08T05:00:00Z',
              expiration_revision: 4,
              expiration_backfill_pending: false,
              expiration_include_pinned: false,
            },
          ],
        })
      )
    );
    await useChannelStore.getState().fetchChannels('server-1');
    const channel = useChannelStore.getState().channels.find((item) => item.id === mockChannel.id);
    expect(channel?.expirationPolicy).toStrictEqual({
      windowSeconds: 86400,
      updatedAt: '2026-09-08T05:00:00Z',
      revision: 4,
      backfillPending: false,
      includePinned: false,
    });
    // The wire field is consumed by the parser and must not leak onto the Channel itself.
    expect(channel).not.toHaveProperty('expiration_include_pinned');
  });

  it('a row with a malformed expiration_include_pinned reads as an unavailable policy (#3459)', async () => {
    useChannelStore.setState({ currentServerId: 'server-1', activeChannelId: mockChannel.id });
    server.use(
      http.get(`${API_BASE}/api/v1/servers/server-1/channels`, () =>
        HttpResponse.json({
          channels: [
            {
              ...mockChannel,
              expiration_window_seconds: 86400,
              expiration_updated_at: '2026-09-08T05:00:00Z',
              expiration_revision: 4,
              expiration_backfill_pending: false,
              expiration_include_pinned: 'yes',
            },
          ],
        })
      )
    );
    await expect(
      useChannelStore.getState().fetchChannels('server-1', {
        targetId: mockChannel.id,
        lifecycle: captureAuthLifecycle(),
      })
    ).resolves.toEqual({ kind: 'unavailable' });
  });

  it.each([
    ['missing target', { channels: [{ ...mockChannel, id: 'channel-2' }] }, 'missing'],
    [
      'invalid policy',
      {
        channels: [
          {
            ...mockChannel,
            expiration_window_seconds: 300,
            expiration_updated_at: 'bad',
            expiration_revision: 4,
            expiration_backfill_pending: false,
          },
        ],
      },
      'unavailable',
    ],
  ])('reports optional read %s', async (_label, body, expected) => {
    server.use(
      http.get(`${API_BASE}/api/v1/servers/server-1/channels`, () => HttpResponse.json(body))
    );
    await expect(
      useChannelStore.getState().fetchChannels('server-1', {
        targetId: 'channel-1',
        lifecycle: captureAuthLifecycle(),
      })
    ).resolves.toEqual({ kind: expected });
  });

  it('supersedes a stale generation but accepts ordinary credential rotation', async () => {
    const started = deferred();
    const release = deferred();
    server.use(
      http.get(`${API_BASE}/api/v1/servers/server-1/channels`, async () => {
        started.resolve();
        await release.promise;
        return HttpResponse.json({ channels: [mockChannel] });
      })
    );
    const staleLifecycle = captureAuthLifecycle();
    const staleRead = useChannelStore
      .getState()
      .fetchChannels('server-1', { targetId: 'channel-1', lifecycle: staleLifecycle });
    await started.promise;
    useAuthStore.getState().clearAccessToken();
    try {
      release.resolve();
      await expect(staleRead).resolves.toEqual({ kind: 'superseded' });
    } finally {
      release.resolve();
    }

    resetAllStores();
    useAuthStore.getState().setAccessToken('mock-token');
    server.use(
      http.get(`${API_BASE}/api/v1/servers/server-1/channels`, () =>
        HttpResponse.json({
          channels: [
            {
              ...mockChannel,
              expiration_window_seconds: 86400,
              expiration_updated_at: '2026-09-08T05:00:00Z',
              expiration_revision: 4,
              expiration_backfill_pending: false,
            },
          ],
        })
      )
    );
    const lifecycle = captureAuthLifecycle();
    useAuthStore
      .getState()
      .rotateAuthCredentials(lifecycle.authGeneration, 'rotated-token', 'rotated-session');
    await expect(
      useChannelStore.getState().fetchChannels('server-1', { targetId: 'channel-1', lifecycle })
    ).resolves.toEqual({
      kind: 'fresh',
      policy: {
        windowSeconds: 86400,
        updatedAt: '2026-09-08T05:00:00Z',
        revision: 4,
        backfillPending: false,
      },
    });
  });

  it('persists only navigation and survives a storage quota failure in memory', () => {
    useChannelStore.setState({ currentServerId: 'server-1', activeChannelId: 'channel-1' });
    useChannelStore.getState().addChannel({
      ...mockChannel,
      expirationPolicy: {
        windowSeconds: 86400,
        updatedAt: '2026-09-08T05:00:00Z',
        revision: 4,
        backfillPending: false,
      },
    });
    const stored = JSON.parse(localStorage.getItem('concord-channels') ?? '{}');
    expect(stored.state).toMatchObject({
      activeChannelId: 'channel-1',
      currentServerId: 'server-1',
    });
    expect(stored.state).not.toHaveProperty('channels');

    // A refused write degrades to in-memory state: the store's own value is
    // already correct, and only its survival across a restart is lost.
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
      throw new DOMException('quota', 'QuotaExceededError');
    });
    try {
      expect(() => useChannelStore.getState().setActiveChannel('channel-2')).not.toThrow();
      expect(setItem).toHaveBeenCalled();
      expect(useChannelStore.getState().activeChannelId).toBe('channel-2');
    } finally {
      setItem.mockRestore();
    }
  });

  it('does not throw or lose a definitive policy when persistence repeatedly fails', () => {
    useChannelStore.getState().addChannel(mockChannel);
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError');
    });
    try {
      expect(() =>
        useChannelStore.getState().applyExpirationPolicy('channel-1', {
          windowSeconds: 86400,
          updatedAt: '2026-09-08T05:00:00Z',
          revision: 4,
          backfillPending: false,
        })
      ).not.toThrow();
      expect(setItem).toHaveBeenCalled();
      expect(useChannelStore.getState().channels[0].expirationPolicy?.revision).toBe(4);
    } finally {
      setItem.mockRestore();
    }
  });

  it('rehydrates persisted navigation', async () => {
    const channelId = '22222222-2222-4222-8222-222222222222';
    const serverId = '11111111-1111-4111-8111-111111111111';
    localStorage.setItem(
      'concord-channels',
      JSON.stringify({
        state: { activeChannelId: channelId, currentServerId: serverId },
        version: 0,
      })
    );
    await useChannelStore.persist.rehydrate();
    expect(useChannelStore.getState().activeChannelId).toBe(channelId);
    expect(useChannelStore.getState().currentServerId).toBe(serverId);
  });

  it.each([
    ['missing list', {}],
    ['non-array list', { channels: 'nope' }],
    ['non-object row', { channels: [null] }],
  ])('reports %s unavailable and preserves cached rows', async (_label, body) => {
    useChannelStore.getState().addChannel({
      ...mockChannel,
      expirationPolicy: {
        windowSeconds: 86400,
        updatedAt: '2026-09-08T05:00:00Z',
        revision: 4,
        backfillPending: false,
      },
    });
    server.use(
      http.get(`${API_BASE}/api/v1/servers/server-1/channels`, () => HttpResponse.json(body))
    );
    await expect(
      useChannelStore
        .getState()
        .fetchChannels('server-1', { targetId: 'channel-1', lifecycle: captureAuthLifecycle() })
    ).resolves.toEqual({ kind: 'unavailable' });
    expect(useChannelStore.getState().channels[0].expirationPolicy?.revision).toBe(4);
  });

  it('reports a valid empty list as missing', async () => {
    server.use(
      http.get(`${API_BASE}/api/v1/servers/server-1/channels`, () =>
        HttpResponse.json({ channels: [] })
      )
    );
    await expect(
      useChannelStore
        .getState()
        .fetchChannels('server-1', { targetId: 'channel-1', lifecycle: captureAuthLifecycle() })
    ).resolves.toEqual({ kind: 'missing' });
  });

  it('supersedes an obsolete snapshot before making a network request', async () => {
    let called = false;
    server.use(
      http.get(`${API_BASE}/api/v1/servers/server-1/channels`, () => {
        called = true;
        return HttpResponse.json({ channels: [mockChannel] });
      })
    );
    const lifecycle = captureAuthLifecycle();
    useAuthStore.getState().clearAccessToken();
    await expect(
      useChannelStore.getState().fetchChannels('server-1', { targetId: 'channel-1', lifecycle })
    ).resolves.toEqual({ kind: 'superseded' });
    expect(called).toBe(false);
  });

  it('supersedes a discarded view even when its HTTP request fails', async () => {
    const started = deferred();
    const release = deferred();
    server.use(
      http.get(`${API_BASE}/api/v1/servers/server-1/channels`, async () => {
        started.resolve();
        await release.promise;
        return HttpResponse.json({ error: 'down' }, { status: 503 });
      })
    );
    const read = useChannelStore
      .getState()
      .fetchChannels('server-1', { targetId: 'channel-1', lifecycle: captureAuthLifecycle() });
    await started.promise;
    try {
      useChannelStore.getState().clearChannelView();
      release.resolve();
      await expect(read).resolves.toEqual({ kind: 'superseded' });
    } finally {
      release.resolve();
    }
  });

  it('prunes channel and server voice state on removeChannel and removeServerChannels (H-1)', () => {
    useChannelStore.setState({
      channels: [mockChannel],
      channelIdsByServer: { 'server-1': ['channel-1'] },
      currentServerId: 'server-1',
    });
    const voice = useVoiceStore.getState();
    voice.recordChannelServer('channel-1', 'server-1');
    voice.recordChannelServer('unviewed-ch', 'server-1');
    voice.setChannelVoiceMembers('channel-1', [
      {
        userId: 'u-1',
        username: 'alice',
        isMuted: false,
        isDeafened: false,
        serverMuted: false,
        serverDeafened: false,
      },
    ]);
    voice.setChannelVoiceMembers('unviewed-ch', [
      {
        userId: 'u-2',
        username: 'bob',
        isMuted: false,
        isDeafened: false,
        serverMuted: false,
        serverDeafened: false,
      },
    ]);
    voice.setServerVoiceCounts({ 'server-1': 2, 'server-2': 1 });

    useChannelStore.getState().removeChannel('channel-1');
    expect(useVoiceStore.getState().channelVoiceMembers['channel-1']).toBeUndefined();
    expect(useVoiceStore.getState().channelServerById['channel-1']).toBeUndefined();
    expect(useVoiceStore.getState().channelVoiceMembers['unviewed-ch']).toHaveLength(1);

    useChannelStore.getState().removeServerChannels('server-1');
    expect(useVoiceStore.getState().channelVoiceMembers['unviewed-ch']).toBeUndefined();
    expect(useVoiceStore.getState().channelServerById['unviewed-ch']).toBeUndefined();
    expect(useVoiceStore.getState().serverVoiceCounts['server-1']).toBeUndefined();
    expect(useVoiceStore.getState().serverVoiceCounts['server-2']).toBe(1);
  });

  it('rejects unsafe serverId segments in fetchChannels before issuing a request', async () => {
    await useChannelStore.getState().fetchChannels('../admin');
    expect(useChannelStore.getState().error).toBe('API path segment must be a safe single segment');
  });

  describe('setActiveChannelForServer', () => {
    it('preserves target channel across cross-server fetchChannels without corrupting the previous server', async () => {
      const targetChannels = [
        { ...mockChannel, id: 'ch-default', server_id: 'srv-9', name: 'general', position: 0 },
        { ...mockChannel, id: 'ch-notified', server_id: 'srv-9', name: 'alerts', position: 1 },
      ];
      server.use(
        http.get(`${API_BASE}/api/v1/servers/srv-9/channels`, () =>
          HttpResponse.json({ channels: targetChannels, next_cursor: null })
        ),
        http.get(`${API_BASE}/api/v1/servers/srv-9/channel-groups`, () =>
          HttpResponse.json({ channel_groups: [], next_cursor: null })
        )
      );

      useChannelStore.setState({
        currentServerId: 'srv-prev',
        activeChannelId: 'ch-prev',
        lastChannelByServer: { 'srv-prev': 'ch-prev', 'srv-9': 'ch-default' },
      });

      useChannelStore.getState().setActiveChannelForServer('srv-9', 'ch-notified');

      // Does not clobber the currently visible server's activeChannelId or lastChannelByServer
      expect(useChannelStore.getState().activeChannelId).toBe('ch-prev');
      expect(useChannelStore.getState().lastChannelByServer['srv-prev']).toBe('ch-prev');
      expect(useChannelStore.getState().lastChannelByServer['srv-9']).toBe('ch-notified');

      await useChannelStore.getState().fetchChannels('srv-9');

      expect(useChannelStore.getState().lastChannelByServer['srv-prev']).toBe('ch-prev');
      expect(useChannelStore.getState().activeChannelId).toBe('ch-notified');
    });

    it('updates activeChannelId immediately when the target server is already loaded', () => {
      useChannelStore.setState({
        currentServerId: 'srv-9',
        activeChannelId: 'ch-default',
        lastChannelByServer: { 'srv-9': 'ch-default' },
      });

      useChannelStore.getState().setActiveChannelForServer('srv-9', 'ch-notified');

      expect(useChannelStore.getState().activeChannelId).toBe('ch-notified');
      expect(useChannelStore.getState().lastChannelByServer['srv-9']).toBe('ch-notified');
    });

    it('preserves target channel on cold start when currentServerId is null', async () => {
      const targetChannels = [
        { ...mockChannel, id: 'ch-default', server_id: 'srv-9', name: 'general', position: 0 },
        { ...mockChannel, id: 'ch-notified', server_id: 'srv-9', name: 'alerts', position: 1 },
      ];
      server.use(
        http.get(`${API_BASE}/api/v1/servers/srv-9/channels`, () =>
          HttpResponse.json({ channels: targetChannels, next_cursor: null })
        ),
        http.get(`${API_BASE}/api/v1/servers/srv-9/channel-groups`, () =>
          HttpResponse.json({ channel_groups: [], next_cursor: null })
        )
      );

      useChannelStore.setState({
        currentServerId: null,
        activeChannelId: null,
        lastChannelByServer: {},
      });

      useChannelStore.getState().setActiveChannelForServer('srv-9', 'ch-notified');
      await useChannelStore.getState().fetchChannels('srv-9');

      expect(useChannelStore.getState().activeChannelId).toBe('ch-notified');
    });
  });
});
