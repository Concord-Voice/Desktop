import { useMemberStore } from '@/renderer/stores/chat/memberStore';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { resetAllStores } from '../../helpers/store-helpers';
import { server } from '../../mocks/server';
import { http, HttpResponse } from 'msw';

const API_BASE = 'http://localhost:8080';

beforeAll(() => server.listen({ onUnhandledFrame: 'bypass' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());

// Security#71 (voice-any-rank spec D11): the menus read the target's roles from
// `members` only when it was loaded for their server.
describe('memberStore.membersServerId', () => {
  beforeEach(() => {
    resetAllStores();
    useAuthStore.getState().setAccessToken('mock-token');
  });

  it('starts null', () => {
    expect(useMemberStore.getState().membersServerId).toBeNull();
  });

  it('is set by a successful fetchMembers, together with members', async () => {
    await useMemberStore.getState().fetchMembers('server-1');
    const state = useMemberStore.getState();
    expect(state.membersServerId).toBe('server-1');
    expect(state.members.length).toBeGreaterThan(0);
  });

  it('follows the most recent successful fetch', async () => {
    await useMemberStore.getState().fetchMembers('server-1');
    await useMemberStore.getState().fetchMembers('server-2');
    expect(useMemberStore.getState().membersServerId).toBe('server-2');
  });

  it('is unchanged by a failed fetch', async () => {
    await useMemberStore.getState().fetchMembers('server-1');
    server.use(
      http.get(`${API_BASE}/api/v1/servers/server-2/members`, () =>
        HttpResponse.json({ error: 'Forbidden' }, { status: 403 })
      )
    );
    await useMemberStore.getState().fetchMembers('server-2');
    expect(useMemberStore.getState().error).toBe('Forbidden');
    expect(useMemberStore.getState().membersServerId).toBe('server-1');
  });

  it('stays null when the first fetch fails', async () => {
    server.use(
      http.get(`${API_BASE}/api/v1/servers/server-1/members`, () =>
        HttpResponse.json({ error: 'boom' }, { status: 500 })
      )
    );
    await useMemberStore.getState().fetchMembers('server-1');
    expect(useMemberStore.getState().membersServerId).toBeNull();
  });

  it('is cleared by clearMembers', async () => {
    await useMemberStore.getState().fetchMembers('server-1');
    useMemberStore.getState().clearMembers();
    const state = useMemberStore.getState();
    expect(state.membersServerId).toBeNull();
    expect(state.members).toEqual([]);
  });
});
