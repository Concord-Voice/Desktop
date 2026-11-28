// #326: the store records the catalog and the channel-scoped management
// capability from the permissions and override GETs, and a delete answers like
// the upserts (a typed outcome).
import { http, HttpResponse } from 'msw';
import { usePermissionStore } from '@/renderer/stores/chat/permissionStore';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { useChannelStore } from '@/renderer/stores/chat/channelStore';
import type { Channel, ChannelGroup } from '@/renderer/types/chat';
import { resetAllStores } from '../../helpers/store-helpers';
import { server } from '../../mocks/server';

const API_BASE = 'http://localhost:8080';

const channel = (id: string, serverId: string): Channel =>
  ({ id, server_id: serverId, name: id, type: 'text' }) as Channel;
const group = (id: string, serverId: string): ChannelGroup =>
  ({ id, server_id: serverId, name: id }) as ChannelGroup;

const CHANNEL_PERMS = `${API_BASE}/api/v1/channels/ch-1/permissions`;
const CHANNEL_OVERRIDES = `${API_BASE}/api/v1/channels/ch-1/overrides`;
const CATEGORY_OVERRIDES = `${API_BASE}/api/v1/categories/cat-1/overrides`;

const state = () => usePermissionStore.getState();

beforeAll(() => server.listen({ onUnhandledFrame: 'bypass' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());

beforeEach(() => {
  resetAllStores();
  useAuthStore.getState().beginAuthLifecycle('token-a', 'session-a');
  state().reset();
  useChannelStore.setState({
    channels: [channel('ch-1', 'srv-1')],
    channelGroups: [group('cat-1', 'srv-1')],
  });
});

describe('initial state', () => {
  it('starts with no catalog and no capability', () => {
    expect(state().overrideCatalog).toEqual({});
    expect(state().channelScopedManagement).toEqual({});
  });
});

describe('fetchChannelPermissions records the capability', () => {
  it('records it when advertised', async () => {
    server.use(
      http.get(CHANNEL_PERMS, () =>
        HttpResponse.json({
          permissions: '8',
          capabilities: { channel_scoped_management: true },
        })
      )
    );
    await state().fetchChannelPermissions('ch-1');
    expect(state().channelScopedManagement).toEqual({ 'srv-1': true });
    expect(state().channelPermissions['ch-1']).toBe(8n);
  });

  it.each([
    ['no capabilities block', {}],
    ['the flag false', { capabilities: { channel_scoped_management: false } }],
    ['the flag a string', { capabilities: { channel_scoped_management: 'true' } }],
  ])('does not record it for %s', async (_label, extra) => {
    server.use(http.get(CHANNEL_PERMS, () => HttpResponse.json({ permissions: '8', ...extra })));
    await state().fetchChannelPermissions('ch-1');
    expect(state().channelScopedManagement).toEqual({});
  });

  it('clears an earlier capability when the server stops advertising it', async () => {
    usePermissionStore.setState({ channelScopedManagement: { 'srv-1': true } });
    server.use(http.get(CHANNEL_PERMS, () => HttpResponse.json({ permissions: '8' })));
    await state().fetchChannelPermissions('ch-1');
    expect(state().channelScopedManagement).toEqual({});
  });

  it('records nothing for a channel whose server is unknown', async () => {
    useChannelStore.setState({ channels: [], channelGroups: [] });
    server.use(
      http.get(CHANNEL_PERMS, () =>
        HttpResponse.json({
          permissions: '8',
          capabilities: { channel_scoped_management: true },
        })
      )
    );
    await state().fetchChannelPermissions('ch-1');
    expect(state().channelScopedManagement).toEqual({});
    expect(state().channelPermissions['ch-1']).toBe(8n);
  });
});

describe('fetchChannelOverrides records the catalog and capability', () => {
  it('stores the decoded catalog under the channel id', async () => {
    server.use(
      http.get(CHANNEL_OVERRIDES, () =>
        HttpResponse.json({
          overrides: [],
          overridable_permissions: '1296104456',
          capabilities: { channel_scoped_management: true },
        })
      )
    );
    await state().fetchChannelOverrides('ch-1');
    expect(state().overrideCatalog).toEqual({ 'ch-1': 1296104456n });
    expect(state().channelScopedManagement).toEqual({ 'srv-1': true });
  });

  it('keeps an exact value above 2^53', async () => {
    const big = (1n << 62n) | 1024n;
    server.use(
      http.get(CHANNEL_OVERRIDES, () =>
        HttpResponse.json({ overrides: [], overridable_permissions: big.toString() })
      )
    );
    await state().fetchChannelOverrides('ch-1');
    expect(state().overrideCatalog['ch-1']).toBe(big);
  });

  it('records neither from a PR 1 server and clears an earlier catalog', async () => {
    usePermissionStore.setState({
      overrideCatalog: { 'ch-1': 8n },
      channelScopedManagement: { 'srv-1': true },
    });
    server.use(http.get(CHANNEL_OVERRIDES, () => HttpResponse.json({ overrides: [] })));
    await state().fetchChannelOverrides('ch-1');
    expect(state().overrideCatalog).toEqual({});
    expect(state().channelScopedManagement).toEqual({});
  });

  it.each([
    ['a number', 8],
    ['a non-decimal string', '0x8'],
    ['a negative string', '-1'],
    ['null', null],
  ])('treats %s as an absent catalog', async (_label, value) => {
    usePermissionStore.setState({ overrideCatalog: { 'ch-1': 8n } });
    server.use(
      http.get(CHANNEL_OVERRIDES, () =>
        HttpResponse.json({ overrides: [], overridable_permissions: value })
      )
    );
    await state().fetchChannelOverrides('ch-1');
    expect(state().overrideCatalog).toEqual({});
  });

  it("leaves other scopes' catalogs alone", async () => {
    usePermissionStore.setState({ overrideCatalog: { 'category:cat-1': 5n } });
    server.use(
      http.get(CHANNEL_OVERRIDES, () =>
        HttpResponse.json({ overrides: [], overridable_permissions: '8' })
      )
    );
    await state().fetchChannelOverrides('ch-1');
    expect(state().overrideCatalog).toEqual({ 'category:cat-1': 5n, 'ch-1': 8n });
  });

  it('does not record the capability for an unknown server id', async () => {
    useChannelStore.setState({ channels: [] });
    server.use(
      http.get(CHANNEL_OVERRIDES, () =>
        HttpResponse.json({
          overrides: [],
          overridable_permissions: '8',
          capabilities: { channel_scoped_management: true },
        })
      )
    );
    await state().fetchChannelOverrides('ch-1');
    expect(state().channelScopedManagement).toEqual({});
    expect(state().overrideCatalog).toEqual({ 'ch-1': 8n });
  });

  it('records nothing when the request fails', async () => {
    server.use(http.get(CHANNEL_OVERRIDES, () => HttpResponse.error()));
    await state().fetchChannelOverrides('ch-1');
    expect(state().overrideCatalog).toEqual({});
    expect(state().channelScopedManagement).toEqual({});
  });
});

describe('fetchCategoryOverrides records the catalog and capability', () => {
  it('stores the catalog under the category: key and the capability for the group server', async () => {
    server.use(
      http.get(CATEGORY_OVERRIDES, () =>
        HttpResponse.json({
          overrides: [],
          overridable_permissions: '1568669192',
          overridable_permissions_by_type: {
            text: '1296104456',
            bulletin: '1296104456',
            voice: '1568669192',
          },
          capabilities: { channel_scoped_management: true },
        })
      )
    );
    await state().fetchCategoryOverrides('cat-1');
    expect(state().overrideCatalog).toEqual({ 'category:cat-1': 1568669192n });
    expect(state().channelScopedManagement).toEqual({ 'srv-1': true });
  });

  it('clears both for a server that stops advertising them', async () => {
    usePermissionStore.setState({
      overrideCatalog: { 'category:cat-1': 8n },
      channelScopedManagement: { 'srv-1': true },
    });
    server.use(http.get(CATEGORY_OVERRIDES, () => HttpResponse.json({ overrides: [] })));
    await state().fetchCategoryOverrides('cat-1');
    expect(state().overrideCatalog).toEqual({});
    expect(state().channelScopedManagement).toEqual({});
  });

  it('does not record the capability for an unknown category', async () => {
    useChannelStore.setState({ channelGroups: [] });
    server.use(
      http.get(CATEGORY_OVERRIDES, () =>
        HttpResponse.json({
          overrides: [],
          capabilities: { channel_scoped_management: true },
        })
      )
    );
    await state().fetchCategoryOverrides('cat-1');
    expect(state().channelScopedManagement).toEqual({});
  });
});

describe('reset', () => {
  it('clears the catalog and the capability', () => {
    usePermissionStore.setState({
      overrideCatalog: { 'ch-1': 8n },
      channelScopedManagement: { 'srv-1': true },
    });
    state().reset();
    expect(state().overrideCatalog).toEqual({});
    expect(state().channelScopedManagement).toEqual({});
  });
});

describe('delete outcomes', () => {
  const seed = () =>
    usePermissionStore.setState({
      channelOverrides: {
        'ch-1': [
          {
            id: 'ov-1',
            channel_id: 'ch-1',
            target_type: 'role',
            target_id: 'role-1',
            allow: '0',
            deny: '8',
            created_at: '',
            updated_at: '',
          },
        ],
        'category:cat-1': [
          {
            id: 'ov-2',
            channel_id: 'cat-1',
            target_type: 'role',
            target_id: 'role-1',
            allow: '0',
            deny: '8',
            created_at: '',
            updated_at: '',
          },
        ],
      },
    });

  it('a channel delete answers ok and drops the row', async () => {
    seed();
    server.use(
      http.delete(`${CHANNEL_OVERRIDES}/ov-1`, () => new HttpResponse(null, { status: 204 }))
    );
    expect(await state().deleteChannelOverride('ch-1', 'ov-1')).toEqual({ ok: true });
    expect(state().channelOverrides['ch-1']).toEqual([]);
  });

  it('a category delete answers ok and drops the row', async () => {
    seed();
    server.use(
      http.delete(`${CATEGORY_OVERRIDES}/ov-2`, () => new HttpResponse(null, { status: 204 }))
    );
    expect(await state().deleteCategoryOverride('cat-1', 'ov-2')).toEqual({ ok: true });
    expect(state().channelOverrides['category:cat-1']).toEqual([]);
  });

  it('a refused channel delete carries its status and body and keeps the row', async () => {
    seed();
    server.use(
      http.delete(`${CHANNEL_OVERRIDES}/ov-1`, () =>
        HttpResponse.json({ permissions_synced: true }, { status: 409 })
      )
    );
    const outcome = await state().deleteChannelOverride('ch-1', 'ov-1');
    expect(outcome).toMatchObject({
      ok: false,
      kind: 'refused',
      status: 409,
      body: { permissions_synced: true },
    });
    expect(state().channelOverrides['ch-1']).toHaveLength(1);
  });

  it('a refused category delete carries its status and body and keeps the row', async () => {
    seed();
    server.use(
      http.delete(`${CATEGORY_OVERRIDES}/ov-2`, () =>
        HttpResponse.json({ error: 'Insufficient permissions' }, { status: 403 })
      )
    );
    const outcome = await state().deleteCategoryOverride('cat-1', 'ov-2');
    expect(outcome).toMatchObject({ ok: false, kind: 'refused', status: 403 });
    expect(state().channelOverrides['category:cat-1']).toHaveLength(1);
  });

  it('a network failure answers network', async () => {
    seed();
    server.use(http.delete(`${CHANNEL_OVERRIDES}/ov-1`, () => HttpResponse.error()));
    expect(await state().deleteChannelOverride('ch-1', 'ov-1')).toEqual({
      ok: false,
      kind: 'network',
    });
  });

  it('answers unknown, and keeps the row, when another account signed in mid-flight', async () => {
    seed();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let received: () => void = () => {};
    const arrived = new Promise<void>((resolve) => {
      received = resolve;
    });
    server.use(
      http.delete(`${CHANNEL_OVERRIDES}/ov-1`, async () => {
        received();
        await gate;
        return new HttpResponse(null, { status: 204 });
      })
    );
    const pending = state().deleteChannelOverride('ch-1', 'ov-1');
    await arrived;
    useAuthStore.getState().beginAuthLifecycle('token-b', 'session-b');
    release();
    expect(await pending).toEqual({ ok: false, kind: 'network' });
    expect(state().channelOverrides['ch-1']).toHaveLength(1);
  });

  it('a category delete answers unknown when another account signed in mid-flight', async () => {
    seed();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let received: () => void = () => {};
    const arrived = new Promise<void>((resolve) => {
      received = resolve;
    });
    server.use(
      http.delete(`${CATEGORY_OVERRIDES}/ov-2`, async () => {
        received();
        await gate;
        return new HttpResponse(null, { status: 204 });
      })
    );
    const pending = state().deleteCategoryOverride('cat-1', 'ov-2');
    await arrived;
    useAuthStore.getState().beginAuthLifecycle('token-b', 'session-b');
    release();
    expect(await pending).toEqual({ ok: false, kind: 'network' });
    expect(state().channelOverrides['category:cat-1']).toHaveLength(1);
  });
});
