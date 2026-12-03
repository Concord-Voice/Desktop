// The override editor's inherited line through the real modals, panel and grid,
// with MSW at the network seam (voice-any-rank spec §3.2).
//
// Each test names, in its first comment line, the production mutation that turns it red.
import { render, screen, waitFor, userEvent } from '../../../test-utils';
import { http, HttpResponse } from 'msw';
import { resetAllStores } from '../../../helpers/store-helpers';
import { usePermissionStore } from '@/renderer/stores/chat/permissionStore';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { useMemberStore } from '@/renderer/stores/chat/memberStore';
import { server as mswServer } from '../../../mocks/server';
import ChannelSettingsModal from '@/renderer/components/Channels/ChannelSettingsModal';
import CategorySettingsModal from '@/renderer/components/Channels/CategorySettingsModal';
import type { Channel, ChannelGroup } from '@/renderer/types/chat';
import type { Role } from '@/renderer/types/server';
import {
  ANY_RANK_API_BASE,
  listBody,
  roleOverride,
  stubList,
  stubPutRoute,
} from '../../../helpers/anyRankOverride';
import { stubStepUpRead } from '../../../helpers/gatedRoute';
import {
  MANAGE_CHANNELS,
  MUTE_MEMBERS,
  MUTE_MEMBERS_ANY_RANK,
  overridableMask,
} from '@/renderer/utils/policy/permissions';

beforeAll(() => mswServer.listen({ onUnhandledFrame: 'bypass' }));
afterAll(() => mswServer.close());
afterEach(() => mswServer.resetHandlers());

const channel: Channel = {
  id: 'vc-1',
  server_id: 'server-1',
  name: 'lounge',
  type: 'voice',
  position: 0,
  group_id: undefined,
  sync_permissions: false,
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2025-01-01T00:00:00Z',
};
const category: ChannelGroup = {
  id: 'cat-1',
  server_id: 'server-1',
  name: 'General',
  position: 0,
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2025-01-01T00:00:00Z',
};
const role: Role = {
  id: 'role-1',
  server_id: 'server-1',
  name: 'Moderator',
  color: '#ff0000',
  position: 1,
  permissions: '0',
  is_default: false,
  is_managed: false,
  display_separately: false,
  mentionable: false,
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2025-01-01T00:00:00Z',
};

const CAPS = { voice_any_rank: true, effective_permissions: true };
const CHANNEL_LIST = `${ANY_RANK_API_BASE}/api/v1/channels/vc-1/overrides`;
const CHANNEL_EFFECTIVE = `${CHANNEL_LIST}/effective`;
const CATEGORY_LIST = `${ANY_RANK_API_BASE}/api/v1/categories/cat-1/overrides`;
const CATEGORY_EFFECTIVE = `${CATEGORY_LIST}/effective`;
const MASK = overridableMask('voice');
const IGNORED = 'Owners and Administrators are not affected by channel overrides.';
const UNAVAILABLE = 'Inherited value unavailable';

const userOverride = () => ({
  ...roleOverride('vc-1', 0n, 0n, 'user-1'),
  target_type: 'user' as const,
});

interface Reply {
  without?: bigint;
  ignored?: boolean;
  status?: number;
}

/** Serves the effective read; returns the `target_type:target_id` of each request. */
function stubEffective(url: string, reply: (target: string) => Reply): string[] {
  const seen: string[] = [];
  mswServer.use(
    http.get(url, ({ request }) => {
      const q = new URL(request.url).searchParams;
      const target = `${q.get('target_type')}:${q.get('target_id')}`;
      seen.push(target);
      const r = reply(target);
      if (r.status !== undefined && r.status !== 200) {
        return HttpResponse.json({ error: 'boom' }, { status: r.status });
      }
      const without = (r.without ?? 0n).toString();
      return HttpResponse.json({
        without_override: without,
        with_override: without,
        overrides_ignored: r.ignored ?? false,
      });
    })
  );
  return seen;
}

const renderChannel = () =>
  render(<ChannelSettingsModal isOpen channel={channel} serverId="server-1" onClose={vi.fn()} />);
const ready = () => screen.findByRole('radiogroup', { name: 'Mute Members' });
const lineText = () => {
  const ids = screen
    .queryByRole('radiogroup', { name: 'Mute Members' })
    ?.getAttribute('aria-describedby')
    ?.split(' ');
  const id = ids?.find((i) => i.endsWith('-inherited'));
  return id ? document.getElementById(id)?.textContent : undefined;
};
const pageSave = () => screen.getAllByRole('button', { name: 'Save' })[0];
const rail = (name: string) => screen.getByRole('button', { name: new RegExp(name) });
const allowMute = () =>
  userEvent.click(screen.getAllByRole('radio', { name: 'Allow' })[0] as HTMLElement);

describe('override editor inherited line', () => {
  beforeEach(() => {
    resetAllStores();
    useAuthStore.getState().setAccessToken('mock-token');
    usePermissionStore.setState({
      fetchRoles: vi.fn().mockResolvedValue(true),
      serverRoles: { 'server-1': [role] },
      serverPermissions: { 'server-1': MANAGE_CHANNELS | MUTE_MEMBERS },
    });
    useMemberStore.setState({
      members: [
        {
          user_id: 'user-1',
          username: 'testuser',
          display_name: 'Test User',
          role: 'member' as const,
          joined_at: '2025-01-01T00:00:00Z',
          roles: [],
        },
      ],
    });
    stubStepUpRead();
  });

  describe('channel modal', () => {
    it('shows the server answer for a role target and a member target, naming no role', async () => {
      // Mutation: the target sent is not the selected target, or the line folds roles client-side.
      stubList(CHANNEL_LIST, listBody([roleOverride('vc-1', 0n), userOverride()], MASK, CAPS));
      const seen = stubEffective(CHANNEL_EFFECTIVE, (t) =>
        t === 'user:user-1' ? { without: MUTE_MEMBERS | MUTE_MEMBERS_ANY_RANK } : { without: 0n }
      );
      renderChannel();
      await ready();
      await waitFor(() => expect(lineText()).toContain('Denied'));
      expect(seen).toContain('role:role-1');
      await userEvent.click(rail('Test User'));
      await waitFor(() => expect(lineText()).toContain('Allowed, any rank'));
      expect(seen).toContain('user:user-1');
      expect(document.body.textContent).not.toMatch(/from role/i);
    });

    it('says unavailable and makes no request when the capability is off', async () => {
      // Mutation: the panel fetches without checking the advertised capability.
      stubList(CHANNEL_LIST, listBody([roleOverride('vc-1', 0n)], MASK, { voice_any_rank: true }));
      const seen = stubEffective(CHANNEL_EFFECTIVE, () => ({ without: MUTE_MEMBERS }));
      renderChannel();
      await ready();
      await waitFor(() =>
        expect(usePermissionStore.getState().overrideCapabilities['vc-1']).toBeDefined()
      );
      await waitFor(() => expect(lineText()).toBe(UNAVAILABLE));
      expect(seen).toEqual([]);
    });

    it('says unavailable when the read fails', async () => {
      // Mutation: an error answer is rendered as Denied.
      stubList(CHANNEL_LIST, listBody([roleOverride('vc-1', 0n)], MASK, CAPS));
      const seen = stubEffective(CHANNEL_EFFECTIVE, () => ({ status: 500 }));
      renderChannel();
      await ready();
      await waitFor(() => expect(seen.length).toBeGreaterThan(0));
      await waitFor(() => expect(lineText()).toBe(UNAVAILABLE));
    });

    it('shows one pane line and no row lines when overrides are ignored', async () => {
      // Mutation: inheritedFrom ignores overridesIgnored.
      stubList(CHANNEL_LIST, listBody([roleOverride('vc-1', 0n)], MASK, CAPS));
      stubEffective(CHANNEL_EFFECTIVE, () => ({ without: MUTE_MEMBERS, ignored: true }));
      renderChannel();
      await ready();
      expect(await screen.findByText(IGNORED)).toBeInTheDocument();
      expect(document.querySelector('.permission-inherited')).toBeNull();
    });
  });

  describe('refetch triggers', () => {
    it('requests the new target when switching', async () => {
      // Mutation: the select/switch effect is not keyed on the selected target.
      stubList(CHANNEL_LIST, listBody([roleOverride('vc-1', 0n), userOverride()], MASK, CAPS));
      const seen = stubEffective(CHANNEL_EFFECTIVE, () => ({ without: 0n }));
      renderChannel();
      await ready();
      await waitFor(() => expect(seen).toEqual(['role:role-1']));
      await userEvent.click(rail('Test User'));
      await waitFor(() => expect(seen).toContain('user:user-1'));
    });

    it('requests again for the saved target after a successful save', async () => {
      // Mutation: the save-success refresh is dropped.
      stubList(CHANNEL_LIST, listBody([roleOverride('vc-1', 0n)], MASK, CAPS));
      const seen = stubEffective(CHANNEL_EFFECTIVE, () => ({ without: 0n }));
      const bodies = stubPutRoute(CHANNEL_LIST);
      renderChannel();
      await ready();
      await waitFor(() => expect(seen).toHaveLength(1));
      await allowMute();
      await userEvent.click(pageSave());
      await waitFor(() => expect(bodies).toHaveLength(1));
      await waitFor(() => expect(seen).toEqual(['role:role-1', 'role:role-1']));
    });

    it('does not request again after a failed save', async () => {
      // Mutation: the refresh runs for any settled save, not only a landed one.
      stubList(CHANNEL_LIST, listBody([roleOverride('vc-1', 0n)], MASK, CAPS));
      const seen = stubEffective(CHANNEL_EFFECTIVE, () => ({ without: 0n }));
      const bodies = stubPutRoute(CHANNEL_LIST, { status: 500, body: { error: 'x' } });
      renderChannel();
      await ready();
      await waitFor(() => expect(seen).toHaveLength(1));
      await allowMute();
      await userEvent.click(pageSave());
      await waitFor(() => expect(bodies).toHaveLength(1));
      await screen.findByRole('alert');
      expect(seen).toHaveLength(1);
    });
  });

  describe('category modal', () => {
    it('reads the categories path', async () => {
      // Mutation: the store builds the channels path for a category scope.
      stubList(
        CATEGORY_LIST,
        listBody([roleOverride('cat-1', 0n)], overridableMask('category'), CAPS)
      );
      const seen = stubEffective(CATEGORY_EFFECTIVE, () => ({ without: MUTE_MEMBERS }));
      render(
        <CategorySettingsModal isOpen category={category} serverId="server-1" onClose={vi.fn()} />
      );
      await ready();
      await waitFor(() => expect(lineText()).toContain('Allowed'));
      expect(seen).toEqual(['role:role-1']);
    });
  });
});
