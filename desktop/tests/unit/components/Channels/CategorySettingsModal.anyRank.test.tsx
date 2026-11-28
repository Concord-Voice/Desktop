// Voice "any rank" through the real category modal, panel and grid, with MSW at
// the network seam (voice-any-rank spec §3.1, D6, D8, #327).
//
// Each test names, in its first comment line, the production mutation that turns it red.
import { render, screen, waitFor, within, userEvent } from '../../../test-utils';
import { resetAllStores } from '../../../helpers/store-helpers';
import { usePermissionStore } from '@/renderer/stores/chat/permissionStore';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { server as mswServer } from '../../../mocks/server';
import CategorySettingsModal from '@/renderer/components/Channels/CategorySettingsModal';
import type { ChannelGroup } from '@/renderer/types/chat';
import type { Role } from '@/renderer/types/server';
import {
  ANY_RANK_API_BASE,
  ANY_RANK_INTRO,
  MUTE_ANY_RANK_ALLOW,
  REFUSAL_BAD_REQUEST_NO_PARENT,
  REFUSAL_ESCALATION,
  listBody,
  roleOverride,
  stubList,
  stubPutRoute,
} from '../../../helpers/anyRankOverride';
import {
  CODE_LABEL,
  DIALOG_TITLE,
  FIXTURE_OTP,
  MFA_REQUIRED,
  stubStepUpRead,
} from '../../../helpers/gatedRoute';
import {
  MANAGE_CHANNELS,
  MUTE_MEMBERS,
  MUTE_MEMBERS_ANY_RANK,
  overridableMask,
} from '@/renderer/utils/policy/permissions';

beforeAll(() => mswServer.listen({ onUnhandledFrame: 'bypass' }));
afterAll(() => mswServer.close());
afterEach(() => mswServer.resetHandlers());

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
const ROUTE = `${ANY_RANK_API_BASE}/api/v1/categories/cat-1/overrides`;
const MASK = overridableMask('category');
const SUB_NAME = 'Mute any rank';

const renderModal = () =>
  render(
    <CategorySettingsModal isOpen category={category} serverId="server-1" onClose={vi.fn()} />
  );
const ready = () => screen.findByRole('radiogroup', { name: 'Mute Members' });
const muteRadio = (option: 'Allow' | 'Inherit' | 'Deny') =>
  within(screen.getByRole('radiogroup', { name: 'Mute Members' })).getByRole('radio', {
    name: option,
  });
const pageSave = () => {
  const dialog = screen.queryByRole('dialog', { name: DIALOG_TITLE });
  return screen
    .getAllByRole('button', { name: 'Save' })
    .find((b) => dialog === null || !dialog.contains(b)) as HTMLElement;
};
const dialogSave = () =>
  within(screen.getByRole('dialog', { name: DIALOG_TITLE })).getByRole('button', { name: 'Save' });

describe('CategorySettingsModal any rank', () => {
  beforeEach(() => {
    resetAllStores();
    useAuthStore.getState().setAccessToken('mock-token');
    usePermissionStore.setState({
      fetchRoles: vi.fn().mockResolvedValue(true),
      serverRoles: { 'server-1': [role] },
      serverPermissions: { 'server-1': MANAGE_CHANNELS | MUTE_MEMBERS },
    });
    stubStepUpRead();
  });

  describe('mount rules', () => {
    it('shows the sub-switch when the category list GET advertised voice_any_rank', async () => {
      // Mutation: CategorySettingsModal never passes anyRankEnabled to the panel.
      stubList(ROUTE, listBody([roleOverride('cat-1', MUTE_MEMBERS)], MASK, CAPS));
      renderModal();
      expect(await screen.findByRole('switch', { name: SUB_NAME })).toBeInTheDocument();
    });

    it('does not show it without the capability', async () => {
      // Mutation: the category enables any rank unconditionally.
      stubList(
        ROUTE,
        listBody([roleOverride('cat-1', MUTE_MEMBERS)], MASK, { effective_permissions: true })
      );
      renderModal();
      await ready();
      await waitFor(() =>
        expect(usePermissionStore.getState().overrideCapabilities['category:cat-1']).toBeDefined()
      );
      expect(screen.queryByRole('switch', { name: SUB_NAME })).toBeNull();
    });
  });

  it('sends Mute Members plus Mute any rank as the exact allow string', async () => {
    // Mutation: the body serialises through Number, or the sub-switch sets another bit.
    stubList(ROUTE, listBody([roleOverride('cat-1', 0n)], MASK, CAPS));
    const bodies = stubPutRoute(ROUTE);
    renderModal();
    await ready();
    await userEvent.click(muteRadio('Allow'));
    await userEvent.click(screen.getByRole('switch', { name: SUB_NAME }));
    await userEvent.click(pageSave());
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toEqual({
      target_type: 'role',
      target_id: 'role-1',
      allow: MUTE_ANY_RANK_ALLOW,
      deny: '0',
    });
  });

  it('never carries bit 33 in deny', async () => {
    // Mutation: a deny path sets or keeps the any-rank bit.
    stubList(
      ROUTE,
      listBody([roleOverride('cat-1', MUTE_MEMBERS | MUTE_MEMBERS_ANY_RANK)], MASK, CAPS)
    );
    const bodies = stubPutRoute(ROUTE);
    renderModal();
    await ready();
    await userEvent.click(muteRadio('Deny'));
    await userEvent.click(pageSave());
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(BigInt(bodies[0].allow as string) & MUTE_MEMBERS_ANY_RANK).toBe(0n);
    expect(BigInt(bodies[0].deny as string) & MUTE_MEMBERS_ANY_RANK).toBe(0n);
  });

  describe('typed refusals', () => {
    const turnOnSubSwitch = async () => {
      await ready();
      await userEvent.click(screen.getByRole('switch', { name: SUB_NAME }));
      await userEvent.click(pageSave());
    };

    it('marks the sub-switch for a without-parent 400 and focuses it', async () => {
      // Mutation: the focus selector drops its `[role="switch"][aria-invalid="true"]` half.
      stubList(ROUTE, listBody([roleOverride('cat-1', MUTE_MEMBERS)], MASK, CAPS));
      stubPutRoute(ROUTE, { status: 400, body: REFUSAL_BAD_REQUEST_NO_PARENT });
      renderModal();
      await turnOnSubSwitch();
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Mute any rank needs Mute Members in the same override.'
      );
      const sub = screen.getByRole('switch', { name: SUB_NAME });
      expect(sub).toHaveAttribute('aria-invalid', 'true');
      expect(sub).toHaveFocus();
    });

    it('infers an escalation from the server permissions', async () => {
      // Mutation: the category modal passes no viewerPermissions.
      stubList(ROUTE, listBody([roleOverride('cat-1', MUTE_MEMBERS)], MASK, CAPS));
      stubPutRoute(ROUTE, { status: 403, body: REFUSAL_ESCALATION });
      renderModal();
      await turnOnSubSwitch();
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'You can only grant permissions you hold yourself. Remove Mute any rank, then save again.'
      );
      expect(screen.getByRole('switch', { name: SUB_NAME })).toHaveAttribute(
        'aria-invalid',
        'true'
      );
    });

    it('keeps the existing escalation copy when the server permissions are not cached', async () => {
      // Mutation: an unknown viewer is treated as holding nothing.
      usePermissionStore.setState({ serverPermissions: {} });
      stubList(ROUTE, listBody([roleOverride('cat-1', MUTE_MEMBERS)], MASK, CAPS));
      stubPutRoute(ROUTE, { status: 403, body: REFUSAL_ESCALATION });
      renderModal();
      await turnOnSubSwitch();
      expect(await screen.findByRole('alert')).toHaveTextContent(
        "You can't grant a permission you don't have."
      );
      expect(document.querySelector('[aria-invalid="true"]')).toBeNull();
    });
  });

  it('opens the any-rank step-up and re-sends the frozen request', async () => {
    // Mutation: the intro is always STEP_UP_INTRO.
    stubList(ROUTE, listBody([roleOverride('cat-1', 0n)], MASK, CAPS));
    const bodies = stubPutRoute(ROUTE, MFA_REQUIRED);
    renderModal();
    await ready();
    await userEvent.click(muteRadio('Allow'));
    await userEvent.click(screen.getByRole('switch', { name: SUB_NAME }));
    await userEvent.click(pageSave());
    await userEvent.type(await screen.findByLabelText(CODE_LABEL), FIXTURE_OTP);
    expect(screen.getByRole('dialog', { name: DIALOG_TITLE })).toHaveTextContent(ANY_RANK_INTRO);
    expect(pageSave()).toBeDisabled();
    await userEvent.click(dialogSave());
    await waitFor(() => expect(screen.queryByRole('dialog', { name: DIALOG_TITLE })).toBeNull());
    expect(bodies).toEqual([
      expect.objectContaining({ allow: MUTE_ANY_RANK_ALLOW }),
      expect.objectContaining({ allow: MUTE_ANY_RANK_ALLOW, mfa_code: FIXTURE_OTP }),
    ]);
  });

  it('drops a stale bit on save with the sub-switch mounted', async () => {
    // Mutation: the stale strip is skipped when anyRankEnabled.
    stubList(
      ROUTE,
      listBody(
        [roleOverride('cat-1', MUTE_MEMBERS | MUTE_MEMBERS_ANY_RANK | (1n << 40n))],
        MASK,
        CAPS
      )
    );
    const bodies = stubPutRoute(ROUTE);
    renderModal();
    await ready();
    await userEvent.click(pageSave());
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0].allow).toBe(MUTE_ANY_RANK_ALLOW);
  });
});
