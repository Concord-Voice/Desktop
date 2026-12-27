import { render, screen, fireEvent, act, waitFor, within } from '../../../test-utils';
import ChannelList from '@/renderer/components/Channels/ChannelList';
import { useChannelStore } from '@/renderer/stores/chat/channelStore';
import { useServerStore } from '@/renderer/stores/chat/serverStore';
import { usePermissionStore } from '@/renderer/stores/chat/permissionStore';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { useClientConfigStore } from '@/renderer/stores/ui/clientConfigStore';
import { resetAllStores } from '../../../helpers/store-helpers';
import { mockChannel } from '../../../mocks/fixtures';
import { deferred } from '../../../helpers/deferred';
import { MANAGE_CHANNELS } from '@/renderer/utils/policy/permissions';
import { ANY_RANK_ADMIN_COPY } from '@/renderer/components/Permissions/anyRankRefusal';

// A dropped channel order is saved optimistically; a refusal or a failure re-reads the list, and
// the admin-only 403 says why (Security#71).
//
// Each test names, in its first comment line, the production mutation that turns it red.

const mockApiFetch = vi.hoisted(() => vi.fn());
vi.mock('@/renderer/services/system/apiClient', () => ({
  apiFetch: mockApiFetch,
  API_BASE: 'http://localhost:3001',
}));

const ADMIN_BODY = {
  error: 'Only the server owner or an Administrator can change "any rank" permissions',
  any_rank_requires_administrator: true,
  invalid_bits: '8589934592',
};
const reply = (ok: boolean, body: unknown = {}) => ({
  ok,
  status: ok ? 200 : 403,
  json: () => Promise.resolve(body),
});

const fetchChannels = vi.fn();

function seedList(serverId = 'server-1') {
  useServerStore.setState({ activeServerId: serverId });
  usePermissionStore.setState({ serverPermissions: { [serverId]: MANAGE_CHANNELS } });
  useChannelStore.setState({
    channels: [
      { ...mockChannel, id: 'ch-1', name: 'alpha', server_id: serverId, position: 1000 },
      { ...mockChannel, id: 'ch-2', name: 'beta', server_id: serverId, position: 1001 },
    ],
    channelGroups: [],
    isLoading: false,
    error: null,
    fetchChannels: fetchChannels as unknown as (serverId: string) => Promise<void>,
    clearChannels: vi.fn() as unknown as () => void,
  });
}

function seedGroups(count: number, serverId = 'server-1') {
  const now = '2026-12-27T00:00:00Z';
  useChannelStore.setState({
    channelGroups: Array.from({ length: count }, (_, position) => ({
      id: `group-${position}`,
      server_id: serverId,
      name: `group ${position}`,
      position,
      created_at: now,
      updated_at: now,
    })),
    channelGroupsOrderReady: true,
    channelGroupsOrderRevision: 'order-1',
  });
}

function setCollectionPages(enabled: boolean) {
  useClientConfigStore.setState({
    serverCapabilities: enabled ? ({ features: { collectionPagesV1: true } } as never) : null,
  });
}

function renderList(compact = false) {
  return render(
    <ChannelList
      compact={compact}
      onContextMenu={vi.fn()}
      onEmptyContextMenu={vi.fn()}
      onCategoryContextMenu={vi.fn()}
    />
  );
}

/** Drags alpha onto beta and drops it on the list. */
function dropAlphaOnBeta() {
  const store: Record<string, string> = {};
  const dataTransfer = {
    setData: (k: string, v: string) => {
      store[k] = v;
    },
    getData: (k: string) => store[k] ?? '',
    setDragImage: vi.fn(),
    types: [] as string[],
    effectAllowed: 'all',
    dropEffect: 'none',
  };
  const list = screen.getByLabelText('Server channels');
  const draggable = (name: string) =>
    within(list).getByText(name).closest('[draggable="true"]') as HTMLElement;
  fireEvent.dragStart(draggable('alpha'), { dataTransfer });
  fireEvent.dragOver(draggable('beta'), { dataTransfer });
  fireEvent.drop(list, { dataTransfer });
}

function dropGroupZeroAfterGroupOne() {
  const store: Record<string, string> = {};
  const dataTransfer = {
    setData: (key: string, value: string) => {
      store[key] = value;
    },
    getData: (key: string) => store[key] ?? '',
    setDragImage: vi.fn(),
    types: [] as string[],
    effectAllowed: 'all',
    dropEffect: 'none',
  };
  // The browser's transient drag preview lives outside the actual channel list.
  const list = within(screen.getByLabelText('Server channels'));
  const source = list.getByLabelText('group 0 channel group');
  const target = list.getByLabelText('group 1 channel group');
  fireEvent.dragStart(source, { dataTransfer });
  fireEvent.dragOver(target, { dataTransfer, clientY: 100 });
  fireEvent.drop(target, { dataTransfer });
}

function groupPatchCalls() {
  return mockApiFetch.mock.calls.filter(([url]) =>
    /\/channel-groups\/group-\d+$/.test(String(url))
  );
}

describe('ChannelList reorder refusals', () => {
  beforeEach(() => {
    resetAllStores();
    mockApiFetch.mockReset();
    mockApiFetch.mockResolvedValue(reply(true));
    fetchChannels.mockReset();
    seedList();
  });

  const reorderCalls = () =>
    mockApiFetch.mock.calls.filter(([url]) => String(url).endsWith('/channels/reorder'));

  it('sends the reorder and re-reads nothing when the server accepts it', async () => {
    // Mutation: a successful reorder re-reads the list anyway.
    mockApiFetch.mockResolvedValue(reply(true));
    renderList();
    fetchChannels.mockClear();
    dropAlphaOnBeta();
    await waitFor(() => expect(reorderCalls()).toHaveLength(1));
    await act(async () => {});
    expect(fetchChannels).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('re-reads the list when the reorder is refused with a plain error, and says nothing', async () => {
    // Mutation: a non-ok response keeps the optimistic order (no fetchChannels).
    mockApiFetch.mockResolvedValue(reply(false, { error: 'Forbidden' }));
    renderList();
    fetchChannels.mockClear();
    dropAlphaOnBeta();
    await waitFor(() => expect(fetchChannels).toHaveBeenCalledWith('server-1'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('re-reads the list when the refusal body is not JSON', async () => {
    // Mutation: the body read is not caught, so the revert never runs.
    mockApiFetch.mockResolvedValue({
      ok: false,
      status: 502,
      json: () => Promise.reject(new Error('bad json')),
    });
    renderList();
    fetchChannels.mockClear();
    dropAlphaOnBeta();
    await waitFor(() => expect(fetchChannels).toHaveBeenCalledWith('server-1'));
  });

  it('re-reads the list on a network error', async () => {
    // Mutation: the catch no longer re-reads the list.
    mockApiFetch.mockRejectedValue(new Error('offline'));
    renderList();
    fetchChannels.mockClear();
    dropAlphaOnBeta();
    await waitFor(() => expect(fetchChannels).toHaveBeenCalledWith('server-1'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows the move copy, not the server text, for an admin-only 403, and re-reads the list', async () => {
    // Mutation: the refusal is not worded, or the server's error text is shown.
    mockApiFetch.mockResolvedValue(reply(false, ADMIN_BODY));
    renderList();
    fetchChannels.mockClear();
    dropAlphaOnBeta();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(ANY_RANK_ADMIN_COPY.move);
    expect(alert).not.toHaveTextContent('server owner');
    expect(fetchChannels).toHaveBeenCalledWith('server-1');
  });

  it('dismisses the notice and moves focus into the list, not <body>', async () => {
    // Mutation: dismiss does not move focus, so it falls to <body>.
    mockApiFetch.mockResolvedValue(reply(false, ADMIN_BODY));
    renderList();
    dropAlphaOnBeta();
    await screen.findByRole('alert');
    const dismiss = screen.getByRole('button', { name: 'Dismiss' });
    dismiss.focus();
    fireEvent.click(dismiss);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);
    expect(screen.getByRole('tree').contains(document.activeElement)).toBe(true);
  });

  it('clears an earlier notice when the next drop starts', async () => {
    // Mutation: a new drop leaves the old notice showing.
    mockApiFetch.mockResolvedValueOnce(reply(false, ADMIN_BODY)).mockResolvedValue(reply(true));
    renderList();
    dropAlphaOnBeta();
    await screen.findByRole('alert');
    dropAlphaOnBeta();
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });

  it('lands nothing once the auth lifecycle changed before the refusal arrived', async () => {
    // Mutation: the lifecycle check is dropped from stillHere().
    const pending = deferred<ReturnType<typeof reply>>();
    mockApiFetch.mockReturnValue(pending.promise);
    renderList();
    fetchChannels.mockClear();
    dropAlphaOnBeta();
    await waitFor(() => expect(reorderCalls()).toHaveLength(1));
    act(() => {
      useAuthStore.getState().beginAuthLifecycle('token-b', 'session-b');
    });
    await act(async () => {
      pending.resolve(reply(false, ADMIN_BODY));
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(fetchChannels).not.toHaveBeenCalled();
  });

  it('lands nothing once another server is in view, on a refusal or a network error', async () => {
    // Mutation: the active-server check is dropped from stillHere().
    for (const settle of ['refuse', 'fail'] as const) {
      resetAllStores();
      seedList();
      fetchChannels.mockReset();
      const pending = deferred<ReturnType<typeof reply>>();
      mockApiFetch.mockReset();
      mockApiFetch.mockReturnValue(pending.promise);
      const view = renderList();
      fetchChannels.mockClear();
      dropAlphaOnBeta();
      await waitFor(() => expect(reorderCalls()).toHaveLength(1));
      act(() => {
        useServerStore.setState({ activeServerId: 'server-2' });
      });
      fetchChannels.mockClear();
      await act(async () => {
        if (settle === 'refuse') pending.resolve(reply(false, ADMIN_BODY));
        else pending.reject(new Error('offline'));
      });
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(fetchChannels).not.toHaveBeenCalledWith('server-1');
      view.unmount();
    }
  });

  it('drops the notice on a server switch, so it does not return with the server', async () => {
    // Mutation: the notice is kept (not cleared) when activeServerId changes.
    mockApiFetch.mockResolvedValue(reply(false, ADMIN_BODY));
    renderList();
    dropAlphaOnBeta();
    await screen.findByRole('alert');
    act(() => {
      useServerStore.setState({ activeServerId: 'server-2' });
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    act(() => {
      useServerStore.setState({ activeServerId: 'server-1' });
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('moves focus to the list container in compact mode when no item can take focus', async () => {
    // Mutation: dismissMoveRefusal drops the `?? listRef.current` fallback, so focus falls to <body>.
    mockApiFetch.mockResolvedValue(reply(false, ADMIN_BODY));
    renderList(true);
    dropAlphaOnBeta();
    await screen.findByRole('alert');
    const list = screen.getByLabelText('Server channels');
    expect(list).toHaveAttribute('tabindex', '-1');
    // Nothing inside the list can take focus.
    Array.from(list.children).forEach((child) => child.setAttribute('inert', ''));
    const dismiss = screen.getByRole('button', { name: 'Dismiss' });
    dismiss.focus();
    fireEvent.click(dismiss);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(list);
  });

  describe('overlapping drops', () => {
    type Reply = ReturnType<typeof reply>;
    /** Every reorder PUT waits on its own deferred, in drop order. */
    function holdSaves() {
      const saves: ReturnType<typeof deferred<Reply>>[] = [];
      mockApiFetch.mockImplementation(() => {
        const d = deferred<Reply>();
        saves.push(d);
        return d.promise;
      });
      return saves;
    }
    const twoDrops = async (saves: unknown[]) => {
      renderList();
      fetchChannels.mockClear();
      dropAlphaOnBeta();
      await waitFor(() => expect(saves).toHaveLength(1));
      dropAlphaOnBeta();
      await waitFor(() => expect(saves).toHaveLength(2));
    };
    const settle = (d: { resolve: (r: Reply) => void }, r: Reply) =>
      act(async () => {
        d.resolve(r);
      });

    it('an older refusal says nothing and leaves one re-read to the last save to settle', async () => {
      // Mutation: a superseded refusal shows its notice or re-reads on its own, or the
      // pending re-read is lost (no savesInFlight / rereadPending bookkeeping).
      const saves = holdSaves();
      await twoDrops(saves);
      await settle(saves[0], reply(false, ADMIN_BODY));
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(fetchChannels).not.toHaveBeenCalled();
      await settle(saves[1], reply(true));
      expect(fetchChannels).toHaveBeenCalledTimes(1);
      expect(fetchChannels).toHaveBeenCalledWith('server-1');
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('re-reads once when the latest succeeds first and the older one is refused after', async () => {
      // Mutation: a success clears the pending re-read, or the older refusal's re-read is skipped.
      const saves = holdSaves();
      await twoDrops(saves);
      await settle(saves[1], reply(true));
      expect(fetchChannels).not.toHaveBeenCalled();
      await settle(saves[0], reply(false, ADMIN_BODY));
      expect(fetchChannels).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('shows the latest refusal at once and re-reads when the last save settles', async () => {
      // Mutation: the notice waits for the older save, or the re-read runs before it settles.
      const saves = holdSaves();
      await twoDrops(saves);
      await settle(saves[1], reply(false, ADMIN_BODY));
      expect(screen.getByRole('alert')).toHaveTextContent(ANY_RANK_ADMIN_COPY.move);
      expect(fetchChannels).not.toHaveBeenCalled();
      await settle(saves[0], reply(true));
      expect(fetchChannels).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('alert')).toBeInTheDocument();
    });

    // The list stays mounted across servers and accounts (MainView renders it with no key).
    const oneDrop = async (saves: unknown[], count: number) => {
      dropAlphaOnBeta();
      await waitFor(() => expect(saves).toHaveLength(count));
    };

    it('re-reads a refused save at once while another server’s save is still in flight', async () => {
      // Mutation: one in-flight count for every server, so server-1's save holds back server-2's re-read.
      const saves = holdSaves();
      renderList();
      await oneDrop(saves, 1);
      act(() => seedList('server-2'));
      fetchChannels.mockClear();
      await oneDrop(saves, 2);
      await settle(saves[1], reply(false, { error: 'Forbidden' }));
      expect(fetchChannels).toHaveBeenCalledWith('server-2');
      await settle(saves[0], reply(false, { error: 'Forbidden' }));
      expect(fetchChannels).not.toHaveBeenCalledWith('server-1');
    });

    it('re-reads nothing after a success when the failure belonged to another server', async () => {
      // Mutation: one pending re-read flag for every server, so server-1's failure re-reads server-2.
      const saves = holdSaves();
      renderList();
      await oneDrop(saves, 1);
      act(() => seedList('server-2'));
      await settle(saves[0], reply(false, { error: 'Forbidden' }));
      fetchChannels.mockClear();
      await oneDrop(saves, 2);
      await settle(saves[1], reply(true));
      expect(fetchChannels).not.toHaveBeenCalled();
    });

    it('re-reads a refused save at once while the previous account’s save is still in flight', async () => {
      // Mutation: the bookkeeping is keyed on the server alone, not the account too.
      const saves = holdSaves();
      renderList();
      await oneDrop(saves, 1);
      act(() => {
        useAuthStore.getState().beginAuthLifecycle('token-b', 'session-b');
      });
      fetchChannels.mockClear();
      await oneDrop(saves, 2);
      await settle(saves[1], reply(false, { error: 'Forbidden' }));
      expect(fetchChannels).toHaveBeenCalledTimes(1);
      await settle(saves[0], reply(false, { error: 'Forbidden' }));
      expect(fetchChannels).toHaveBeenCalledTimes(1);
    });
  });
});

describe('ChannelList negotiated category reorder', () => {
  beforeEach(() => {
    resetAllStores();
    mockApiFetch.mockReset();
    fetchChannels.mockReset();
    seedList();
  });

  it('keeps a negotiated refresh pending through a legacy startup request', () => {
    // Mutation: capability discovery consumes the transition while the list is loading.
    setCollectionPages(false);
    useChannelStore.setState({ isLoading: true, channelGroupsOrderReady: false });
    renderList();
    expect(fetchChannels).toHaveBeenCalledTimes(1);
    fetchChannels.mockClear();
    act(() => setCollectionPages(true));
    expect(fetchChannels).not.toHaveBeenCalled();
    act(() => useChannelStore.setState({ isLoading: false }));
    expect(fetchChannels).toHaveBeenCalledExactlyOnceWith('server-1');
    // A failed negotiated read should not trigger a retry loop.
    act(() => useChannelStore.setState({ isLoading: true }));
    act(() => useChannelStore.setState({ isLoading: false }));
    expect(fetchChannels).toHaveBeenCalledTimes(1);
  });

  it('starts only one read when the capability is already available on mount', () => {
    setCollectionPages(true);
    useChannelStore.setState({ channelGroupsOrderReady: false });
    renderList();
    expect(fetchChannels).toHaveBeenCalledExactlyOnceWith('server-1');
  });

  it.each([
    ['server', 'refusal'],
    ['server', 'success'],
    ['server', 'network error'],
    ['account', 'refusal'],
    ['account', 'success'],
  ])('ignores a late category save after switching %s (%s)', async (scope, outcome) => {
    // Mutation: a stale callback restores the old server or changes the new view's order.
    setCollectionPages(true);
    seedGroups(2);
    const group = useChannelStore.getState().channelGroups[0];
    const pending = deferred<ReturnType<typeof reply>>();
    mockApiFetch.mockReturnValue(pending.promise);
    renderList();
    dropGroupZeroAfterGroupOne();
    await waitFor(() => expect(groupPatchCalls()).toHaveLength(1));
    act(() => {
      if (scope === 'server') {
        seedList('server-2');
        seedGroups(2, 'server-2');
      } else {
        useAuthStore.getState().beginAuthLifecycle('token-b', 'session-b');
      }
    });
    fetchChannels.mockClear();
    await act(async () => {
      if (outcome === 'network error') pending.reject(new Error('offline'));
      else
        pending.resolve(
          reply(outcome === 'success', {
            channel_group: { ...group, position: 1 },
            order_revision: 'stale',
          })
        );
    });
    expect(fetchChannels).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(useChannelStore.getState().channelGroupsOrderRevision).toBe('order-1');
    expect(useChannelStore.getState().channelGroups[0].id).toBe('group-0');
  });

  it('keeps a newer order snapshot when a category move response arrives late', async () => {
    setCollectionPages(true);
    seedGroups(2);
    const group = useChannelStore.getState().channelGroups[0];
    const pending = deferred<ReturnType<typeof reply>>();
    mockApiFetch.mockReturnValue(pending.promise);
    renderList();
    dropGroupZeroAfterGroupOne();
    await waitFor(() => expect(groupPatchCalls()).toHaveLength(1));
    act(() => {
      useChannelStore.setState({ channelGroupsOrderRevision: 'order-3' });
    });
    await act(async () => {
      pending.resolve(
        reply(true, {
          channel_group: { ...group, position: 1 },
          order_revision: 'order-2',
        })
      );
    });
    expect(useChannelStore.getState().channelGroupsOrderRevision).toBe('order-3');
    expect(useChannelStore.getState().channelGroups[0].id).toBe('group-0');
  });

  it('moves one category with one conditional request at the 500-group boundary', async () => {
    // Mutation: negotiated ordering falls through to 500 legacy PATCH requests.
    setCollectionPages(true);
    seedGroups(500);
    mockApiFetch.mockResolvedValue(
      reply(true, {
        channel_group: {
          id: 'group-0',
          server_id: 'server-1',
          name: 'group 0',
          position: 1,
          created_at: '2026-12-27T00:00:00Z',
          updated_at: '2026-12-27T00:00:00Z',
        },
        order_revision: 'order-2',
      })
    );
    renderList();
    fetchChannels.mockClear();
    dropGroupZeroAfterGroupOne();
    await waitFor(() => expect(groupPatchCalls()).toHaveLength(1));
    const [, init] = groupPatchCalls()[0];
    expect(init).toMatchObject({
      method: 'PATCH',
      body: JSON.stringify({ destination_rank: 1, order_revision: 'order-1' }),
    });
    await waitFor(() =>
      expect(useChannelStore.getState().channelGroupsOrderRevision).toBe('order-2')
    );
    expect(fetchChannels).not.toHaveBeenCalled();
  });

  it('shows an order-changed explanation and re-reads after a conditional conflict', async () => {
    // Mutation: a 409 leaves a stale group order or displays the server body.
    setCollectionPages(true);
    seedGroups(2);
    mockApiFetch.mockResolvedValue({
      ok: false,
      status: 409,
      json: () => Promise.resolve({ error: 'order_changed' }),
    });
    renderList();
    fetchChannels.mockClear();
    dropGroupZeroAfterGroupOne();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Channel group order changed. Reloading the current order.');
    expect(fetchChannels).toHaveBeenCalledWith('server-1');
    expect(groupPatchCalls()).toHaveLength(1);
  });

  it('keeps the legacy multi-update path for a server without the negotiated capability', async () => {
    // Mutation: old servers receive the conditional rank payload they do not understand.
    setCollectionPages(false);
    seedGroups(2);
    mockApiFetch.mockResolvedValue(reply(true));
    renderList();
    fetchChannels.mockClear();
    dropGroupZeroAfterGroupOne();
    await waitFor(() => expect(groupPatchCalls()).toHaveLength(2));
    expect(groupPatchCalls().map(([, init]) => JSON.parse(String(init.body)))).toEqual([
      { position: 0 },
      { position: 1 },
    ]);
    expect(fetchChannels).not.toHaveBeenCalled();
  });
});
