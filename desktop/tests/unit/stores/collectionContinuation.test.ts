import { createElement } from 'react';
import { render, screen, userEvent, waitFor } from '../../test-utils';
import Modal from '@/renderer/components/ui/Modal';
import { http, HttpResponse } from 'msw';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { useChannelStore } from '@/renderer/stores/chat/channelStore';
import { useDMStore } from '@/renderer/stores/chat/dmStore';
import { usePermissionStore } from '@/renderer/stores/chat/permissionStore';
import { useClientConfigStore } from '@/renderer/stores/ui/clientConfigStore';
import { resetAllStores } from '../../helpers/store-helpers';
import { mockChannel } from '../../mocks/fixtures';
import { server } from '../../mocks/server';

const api = 'http://localhost:8080/api/v1';
const channels = api + '/servers/server-1/channels';
const groups = api + '/servers/server-1/channel-groups';
const conversations = api + '/dm/conversations';
const overrides = api + '/channels/channel-1/overrides';

beforeAll(() => server.listen({ onUnhandledFrame: 'bypass' }));
afterAll(() => server.close());
beforeEach(() => {
  resetAllStores();
  usePermissionStore.getState().reset();
  useAuthStore.getState().beginAuthLifecycle('test-token', 'session');
  useClientConfigStore.setState({
    serverCapabilities: { features: { collectionPagesV1: true } },
  } as never);
});
afterEach(() => {
  server.resetHandlers();
  resetAllStores();
  usePermissionStore.getState().reset();
});

function pageNumber(request: Request): number {
  return Number(new URL(request.url).searchParams.get('cursor') ?? '1');
}

function dmPage(n: number, end: number) {
  return HttpResponse.json({
    conversations: [
      {
        id: 'dm-' + n,
        is_group: false,
        is_personal: false,
        participants: [],
        last_message: null,
        unread_count: 0,
        created_at: '2026-01-01T00:00:00Z',
      },
    ],
    next_cursor: n === end ? null : String(n + 1),
  });
}

function serveDMs(end: number) {
  const reads: number[] = [];
  server.use(
    http.get(conversations, ({ request }) => {
      const n = pageNumber(request);
      reads.push(n);
      return dmPage(n, end);
    })
  );
  return reads;
}

function continueWalk() {
  screen.getByRole('button', { name: 'Continue loading' }).click();
}

it('commits a terminal fourth page without prompting', async () => {
  const reads = serveDMs(4);
  await useDMStore.getState().fetchConversations();
  expect(reads).toEqual([1, 2, 3, 4]);
  expect(useDMStore.getState().conversations).toHaveLength(4);
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('resumes each burst at its cursor and publishes only after the terminal page', async () => {
  const reads = serveDMs(9);
  const pending = useDMStore.getState().fetchConversations();
  const first = await screen.findByRole('dialog', { name: 'Load more conversations?' });
  expect(reads).toEqual([1, 2, 3, 4]);
  expect(useDMStore.getState().conversations).toHaveLength(0);
  continueWalk();
  await vi.waitFor(() => expect(first.isConnected).toBe(false));
  await screen.findByRole('dialog', { name: 'Load more conversations?' });
  expect(reads).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  expect(useDMStore.getState().conversations).toHaveLength(0);
  continueWalk();
  await pending;
  expect(reads).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  expect(useDMStore.getState().conversations.map((row) => row.id)).toEqual(
    reads.map((n) => 'dm-' + n)
  );
  expect(screen.queryByRole('dialog')).toBeNull();
});

it.each(['cancel', 'switch', 'clear'])(
  'stops staged reads on %s without fetching page five',
  async (action) => {
    const reads = serveDMs(5);
    const pending = useDMStore.getState().fetchConversations();
    await screen.findByRole('dialog', { name: 'Load more conversations?' });
    if (action === 'cancel') screen.getByRole('button', { name: 'Cancel' }).click();
    if (action === 'switch') useAuthStore.getState().beginAuthLifecycle('new-token', 'new-session');
    if (action === 'clear') useDMStore.getState().clearDMs();
    await pending;
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(reads).toHaveLength(4);
    expect(useDMStore.getState()).toMatchObject({ conversations: [], isLoading: false });
  }
);

it('keeps the budget across a single invalid continuation restart', async () => {
  const reads: number[] = [];
  server.use(
    http.get(conversations, ({ request }) => {
      const n = pageNumber(request);
      reads.push(n);
      if (reads.length === 3) return HttpResponse.json({ code: 'invalid_page' }, { status: 400 });
      return dmPage(n, 3);
    })
  );
  const pending = useDMStore.getState().fetchConversations();
  await screen.findByRole('dialog');
  expect(reads).toEqual([1, 2, 3, 1, 2]);
  continueWalk();
  await pending;
  expect(reads).toEqual([1, 2, 3, 1, 2, 3]);
  expect(useDMStore.getState().conversations).toHaveLength(3);
});

it('stops a nonterminal walk with changing cursors but no new IDs', async () => {
  let reads = 0;
  server.use(
    http.get(conversations, () =>
      HttpResponse.json({
        conversations: [{ id: 'duplicate' }],
        next_cursor: String(++reads),
      })
    )
  );
  await useDMStore.getState().fetchConversations();
  expect(reads).toBe(2);
  expect(useDMStore.getState().error).toContain('no progress');
});

function group(n: number) {
  return {
    id: 'group-' + n,
    server_id: 'server-1',
    name: 'Group',
    position: n,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };
}

it('budgets channels and groups independently and retains the prior view on cancel', async () => {
  const channelReads: number[] = [];
  const groupReads: number[] = [];
  useChannelStore.setState({ currentServerId: 'server-1', channels: [mockChannel] });
  server.use(
    http.get(channels, ({ request }) => {
      const n = pageNumber(request);
      channelReads.push(n);
      return HttpResponse.json({
        channels: [{ ...mockChannel, id: 'staged-' + n }],
        next_cursor: n === 5 ? null : String(n + 1),
        channel_groups: [group(1)],
        channel_groups_next_cursor: '2',
        channel_groups_order_revision: 'revision',
      });
    }),
    http.get(groups, ({ request }) => {
      const n = pageNumber(request);
      groupReads.push(n);
      return HttpResponse.json({
        channel_groups: [group(n)],
        next_cursor: n === 5 ? null : String(n + 1),
        order_revision: 'revision',
      });
    })
  );
  const pending = useChannelStore.getState().fetchChannels('server-1');
  await screen.findByRole('dialog', { name: 'Load more channels?' });
  expect(channelReads).toHaveLength(4);
  expect(groupReads).toEqual([]);
  continueWalk();
  await screen.findByRole('dialog', { name: 'Load more channel groups?' });
  expect(channelReads).toEqual([1, 2, 3, 4, 5]);
  expect(groupReads).toEqual([2, 3, 4]);
  screen.getByRole('button', { name: 'Cancel' }).click();
  await pending;
  expect(useChannelStore.getState()).toMatchObject({
    channels: [mockChannel],
    channelGroups: [],
    isLoading: false,
  });
});

it.each(['channel', 'category'])('retires a closed %s editor continuation', async (kind) => {
  const editor = new AbortController();
  let reads = 0;
  const channel = kind === 'channel';
  server.use(
    http.get(channel ? overrides : api + '/categories/group-1/overrides', () => {
      reads++;
      return HttpResponse.json({
        overrides: [{ id: 'row-' + reads }],
        next_cursor: String(reads + 1),
      });
    })
  );
  const store = usePermissionStore.getState();
  const pending = channel
    ? store.fetchChannelOverrides('channel-1', editor.signal)
    : store.fetchCategoryOverrides('group-1', editor.signal);
  await screen.findByRole('dialog', { name: 'Load more permission overrides?' });
  editor.abort();
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await pending;
  expect(reads).toBe(4);
  expect(usePermissionStore.getState().channelOverrides).toEqual({});
});

it('dismisses a stale override prompt when a newer read starts', async () => {
  let reads = 0;
  server.use(
    http.get(overrides, () => {
      reads++;
      return HttpResponse.json({
        overrides: [{ id: 'override-' + reads }],
        next_cursor: reads === 5 ? null : String(reads + 1),
      });
    })
  );
  const pending = usePermissionStore.getState().fetchChannelOverrides('channel-1');
  await screen.findByRole('dialog', { name: 'Load more permission overrides?' });
  expect(reads).toBe(4);
  await usePermissionStore.getState().fetchChannelOverrides('channel-1');
  await pending;
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(usePermissionStore.getState().channelOverrides['channel-1']).toEqual([
    { id: 'override-5' },
  ]);
  expect(reads).toBe(5);
});

it('clears a paused category read on reset without restoring its status', async () => {
  let reads = 0;
  server.use(
    http.get(api + '/categories/group-1/overrides', () => {
      reads++;
      return HttpResponse.json({
        overrides: [{ id: 'override-' + reads }],
        next_cursor: String(reads + 1),
      });
    })
  );
  const pending = usePermissionStore.getState().fetchCategoryOverrides('group-1');
  await screen.findByRole('dialog', { name: 'Load more permission overrides?' });
  usePermissionStore.getState().reset();
  await pending;
  expect(reads).toBe(4);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(usePermissionStore.getState().overrideReadStates).toEqual({});
});

it.each(['Enter', 'Escape'])(
  'keeps keyboard focus in the override prompt until %s and then restores the editor',
  async (key) => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      createElement(Modal, {
        title: 'Channel settings',
        isOpen: true,
        onClose,
        children: createElement('button', null, 'Permissions'),
      })
    );
    const invoker = screen.getByRole('button', { name: 'Permissions' });
    invoker.focus();
    const reads: number[] = [];
    server.use(
      http.get(overrides, ({ request }) => {
        const n = pageNumber(request);
        reads.push(n);
        return HttpResponse.json({
          overrides: [{ id: 'override-' + n }],
          next_cursor: n === 5 ? null : String(n + 1),
        });
      })
    );

    const pending = usePermissionStore.getState().fetchChannelOverrides('channel-1');
    const more = await screen.findByRole('button', { name: 'Continue loading' });
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    expect(cancel).toHaveFocus();
    await user.tab();
    expect(more).toHaveFocus();
    await user.tab();
    expect(cancel).toHaveFocus();
    await user.tab({ shift: true });
    expect(more).toHaveFocus();
    await user.keyboard('{' + key + '}');
    await pending;

    expect(reads).toHaveLength(key === 'Enter' ? 5 : 4);
    expect(more).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(invoker).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledOnce();
  }
);
