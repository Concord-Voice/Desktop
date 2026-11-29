// Voice "any rank" through the real channel modal, panel and grid, with MSW at
// the network seam (voice-any-rank spec §3.1, D4, D6, D8, #327).
//
// Each test names, in its first comment line, the production mutation that turns it red.
import { http, HttpResponse } from 'msw';
import { render, screen, waitFor, within, userEvent, act } from '../../../test-utils';
import { resetAllStores } from '../../../helpers/store-helpers';
import { usePermissionStore } from '@/renderer/stores/chat/permissionStore';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { server as mswServer } from '../../../mocks/server';
import ChannelSettingsModal from '@/renderer/components/Channels/ChannelSettingsModal';
import type { Channel } from '@/renderer/types/chat';
import type { Role } from '@/renderer/types/server';
import {
  ANY_RANK_API_BASE,
  ANY_RANK_INTRO,
  GENERAL_INTRO,
  MUTE_ANY_RANK_ALLOW,
  ADMIN_SERVER_TEXT,
  REFUSAL_ADMIN,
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
  ADMINISTRATOR,
  MANAGE_CHANNELS,
  MUTE_MEMBERS,
  MUTE_MEMBERS_ANY_RANK,
  overridableMask,
} from '@/renderer/utils/policy/permissions';

beforeAll(() => mswServer.listen({ onUnhandledFrame: 'bypass' }));
afterAll(() => mswServer.close());
afterEach(() => mswServer.resetHandlers());

const voiceChannel: Channel = {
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
const textChannel: Channel = { ...voiceChannel, id: 'tc-1', name: 'general', type: 'text' };
const bulletinChannel: Channel = { ...voiceChannel, id: 'bc-1', name: 'news', type: 'bulletin' };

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
const otherRole: Role = { ...role, id: 'role-2', name: 'Admin', position: 2 };

const CAPS = { voice_any_rank: true, effective_permissions: true };
const listUrl = (c: Channel) => `${ANY_RANK_API_BASE}/api/v1/channels/${c.id}/overrides`;
const MASK = overridableMask('voice');
const SUB_NAME = 'Mute any rank';
const MUTE_ADMIN_REFUSAL = { ...REFUSAL_ADMIN, invalid_bits: String(MUTE_MEMBERS_ANY_RANK) };
const ADMIN_SAVE_COPY =
  'Only the Owner or an Administrator can change "any rank". Reload and try again.';
const ADMIN_DELETE_COPY =
  'Only the Owner or an Administrator can remove an override that includes any rank.';
const NOT_EDITABLE_NOTE = 'Only the Owner or an Administrator can change this.';
const ANY_RANK_BITS = 7n << 33n;
const asNonAdmin = () =>
  usePermissionStore.setState({
    roleViewer: { 'server-1': { kind: 'bounded', maxRolePosition: 5 } },
    serverPermissions: { 'server-1': MANAGE_CHANNELS | MUTE_MEMBERS },
  });

const renderModal = (channel: Channel = voiceChannel) =>
  render(<ChannelSettingsModal isOpen channel={channel} serverId="server-1" onClose={vi.fn()} />);

const muteGroup = () => screen.getByRole('radiogroup', { name: 'Mute Members' });
const muteRadio = (option: 'Allow' | 'Inherit' | 'Deny') =>
  within(muteGroup()).getByRole('radio', { name: option });
const subSwitch = () => screen.queryByRole('switch', { name: SUB_NAME });
const ready = () => screen.findByRole('radiogroup', { name: 'Mute Members' });
const dialogSave = () =>
  within(screen.getByRole('dialog', { name: DIALOG_TITLE })).getByRole('button', { name: 'Save' });
const pageSave = () => {
  const dialog = screen.queryByRole('dialog', { name: DIALOG_TITLE });
  return screen
    .getAllByRole('button', { name: 'Save' })
    .find((b) => dialog === null || !dialog.contains(b)) as HTMLElement;
};

describe('ChannelSettingsModal any rank', () => {
  beforeEach(() => {
    resetAllStores();
    useAuthStore.getState().setAccessToken('mock-token');
    usePermissionStore.setState({
      fetchRoles: vi.fn().mockResolvedValue(true),
      serverRoles: { 'server-1': [role, otherRole] },
      serverPermissions: { 'server-1': MANAGE_CHANNELS | MUTE_MEMBERS },
      // The Owner may change "any rank" without holding bit 62 (Security#71).
      roleViewer: { 'server-1': { kind: 'owner' } },
    });
    stubStepUpRead();
  });

  describe('mount rules', () => {
    it('shows the sub-switch on a voice channel whose list GET advertised voice_any_rank', async () => {
      // Mutation: ChannelSettingsModal never passes anyRankEnabled to the panel.
      stubList(listUrl(voiceChannel), listBody([roleOverride('vc-1', MUTE_MEMBERS)], MASK, CAPS));
      renderModal();
      expect(await screen.findByRole('switch', { name: SUB_NAME })).toHaveAttribute(
        'aria-checked',
        'false'
      );
    });

    it('does not show it when the list GET did not advertise it', async () => {
      // Mutation: the modal enables any rank for every voice channel.
      stubList(
        listUrl(voiceChannel),
        listBody([roleOverride('vc-1', MUTE_MEMBERS)], MASK, { effective_permissions: true })
      );
      renderModal();
      await screen.findByRole('radiogroup', { name: 'Mute Members' });
      await waitFor(() =>
        expect(usePermissionStore.getState().overrideCapabilities['vc-1']).toBeDefined()
      );
      expect(subSwitch()).toBeNull();
    });

    it('does not show it when the list GET said false', async () => {
      // Mutation: the capability check tests presence instead of `=== true`.
      stubList(
        listUrl(voiceChannel),
        listBody([roleOverride('vc-1', MUTE_MEMBERS)], MASK, { voice_any_rank: false })
      );
      renderModal();
      await screen.findByRole('radiogroup', { name: 'Mute Members' });
      await waitFor(() =>
        expect(usePermissionStore.getState().overrideCapabilities['vc-1']).toBeDefined()
      );
      expect(subSwitch()).toBeNull();
    });

    it.each([
      ['text', textChannel],
      ['bulletin', bulletinChannel],
    ])('never shows it on a %s channel, even when advertised', async (_type, channel) => {
      // Mutation: `channel.type === 'voice' &&` is dropped from anyRankEnabled
      // (a text channel has no Mute row, so the panel-prop probe suite pins the gate).
      stubList(listUrl(channel), listBody([roleOverride(channel.id, 0n)], MASK, CAPS));
      renderModal(channel);
      await screen.findByRole('radiogroup', { name: 'Send Messages' });
      await waitFor(() =>
        expect(usePermissionStore.getState().overrideCapabilities[channel.id]?.voiceAnyRank).toBe(
          true
        )
      );
      expect(screen.queryByRole('switch', { name: /any rank/ })).toBeNull();
      expect(screen.queryByRole('radiogroup', { name: 'Mute Members' })).toBeNull();
    });
  });

  describe('the upsert body', () => {
    it('sends Mute Members plus Mute any rank as the exact allow string', async () => {
      // Mutation: the sub-switch sets the wrong bit, or the body serialises through Number.
      stubList(listUrl(voiceChannel), listBody([roleOverride('vc-1', 0n)], MASK, CAPS));
      const bodies = stubPutRoute(listUrl(voiceChannel));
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

    it.each(['Deny', 'Inherit'] as const)(
      'keeps bit 33 in allow and never in deny when Mute Members goes to %s',
      async (option) => {
        // Mutation: the grid clears the sub-bit when its parent leaves Allow, or a deny path sets it.
        stubList(
          listUrl(voiceChannel),
          listBody([roleOverride('vc-1', MUTE_MEMBERS | MUTE_MEMBERS_ANY_RANK)], MASK, CAPS)
        );
        const bodies = stubPutRoute(listUrl(voiceChannel));
        renderModal();
        await ready();
        await userEvent.click(muteRadio(option));
        await userEvent.click(pageSave());
        await waitFor(() => expect(bodies).toHaveLength(1));
        expect(bodies[0].allow).toBe(MUTE_MEMBERS_ANY_RANK.toString());
        expect(BigInt(bodies[0].deny as string) & MUTE_MEMBERS_ANY_RANK).toBe(0n);
        expect(bodies[0].deny).toBe(option === 'Deny' ? MUTE_MEMBERS.toString() : '0');
      }
    );

    it('shows the stored flag on the sub-switch while the parent is Inherit', async () => {
      // Mutation: the sub-switch mounts only while the parent is Allow.
      stubList(
        listUrl(voiceChannel),
        listBody([roleOverride('vc-1', MUTE_MEMBERS_ANY_RANK)], MASK, CAPS)
      );
      renderModal();
      await ready();
      expect(screen.getByRole('switch', { name: SUB_NAME })).toHaveAttribute(
        'aria-checked',
        'true'
      );
    });
  });

  describe('the editable gate (Security#71)', () => {
    const speakAllow = () =>
      within(screen.getByRole('radiogroup', { name: 'Speak' })).getByRole('radio', {
        name: 'Allow',
      });

    it('is editable for an Administrator who is not the Owner', async () => {
      // Mutation: the hook ignores bit 62 in the server permissions.
      usePermissionStore.setState({
        roleViewer: {},
        serverPermissions: { 'server-1': MANAGE_CHANNELS | MUTE_MEMBERS | ADMINISTRATOR },
      });
      stubList(listUrl(voiceChannel), listBody([roleOverride('vc-1', MUTE_MEMBERS)], MASK, CAPS));
      renderModal();
      await ready();
      expect(screen.getByRole('switch', { name: SUB_NAME })).not.toHaveAttribute(
        'aria-disabled',
        'true'
      );
    });

    it('disables the switch for a non-admin and a click changes nothing', async () => {
      // Mutation: ChannelSettingsModal passes anyRankEditable={true}.
      asNonAdmin();
      stubList(listUrl(voiceChannel), listBody([roleOverride('vc-1', MUTE_MEMBERS)], MASK, CAPS));
      const bodies = stubPutRoute(listUrl(voiceChannel));
      renderModal();
      await ready();
      const sub = screen.getByRole('switch', { name: SUB_NAME });
      expect(sub).toHaveAttribute('aria-disabled', 'true');
      expect(screen.getAllByText(NOT_EDITABLE_NOTE).length).toBeGreaterThan(0);
      await userEvent.click(sub);
      expect(sub).toHaveAttribute('aria-checked', 'false');
      await userEvent.click(speakAllow());
      await userEvent.click(pageSave());
      await waitFor(() => expect(bodies).toHaveLength(1));
      expect(BigInt(bodies[0].allow as string) & ANY_RANK_BITS).toBe(0n);
    });

    it('keeps a stored flag in the save of a non-admin', async () => {
      // Mutation: the save strips bits 33-35 the editor could not change.
      asNonAdmin();
      stubList(
        listUrl(voiceChannel),
        listBody([roleOverride('vc-1', MUTE_MEMBERS | MUTE_MEMBERS_ANY_RANK)], MASK, CAPS)
      );
      const bodies = stubPutRoute(listUrl(voiceChannel));
      renderModal();
      await ready();
      await userEvent.click(speakAllow());
      await userEvent.click(pageSave());
      await waitFor(() => expect(bodies).toHaveLength(1));
      expect(BigInt(bodies[0].allow as string) & MUTE_MEMBERS_ANY_RANK).toBe(MUTE_MEMBERS_ANY_RANK);
    });

    it('disables Remove for a non-admin on an override that carries any rank, with the note', async () => {
      // Mutation: removeLocked is dropped from the Remove button.
      asNonAdmin();
      stubList(
        listUrl(voiceChannel),
        listBody([roleOverride('vc-1', MUTE_MEMBERS_ANY_RANK)], MASK, CAPS)
      );
      const deletes: string[] = [];
      mswServer.use(
        http.delete(`${listUrl(voiceChannel)}/:overrideId`, ({ params }) => {
          deletes.push(String(params.overrideId));
          return new HttpResponse(null, { status: 204 });
        })
      );
      renderModal();
      await ready();
      const remove = screen.getByRole('button', { name: /^Remove overrides for / });
      // Locked by any rank, Remove stays focusable (aria-disabled) so its note is reachable.
      expect(remove).toHaveAttribute('aria-disabled', 'true');
      expect(remove).not.toBeDisabled();
      act(() => remove.focus());
      expect(remove).toHaveFocus();
      await userEvent.click(remove);
      expect(screen.getByText(ADMIN_DELETE_COPY)).toBeInTheDocument();
      expect(deletes, 'a click on the locked Remove sends nothing').toEqual([]);
    });

    it('leaves Remove enabled for a non-admin on an override without any rank', async () => {
      // Mutation: removeLocked locks every override.
      asNonAdmin();
      stubList(listUrl(voiceChannel), listBody([roleOverride('vc-1', MUTE_MEMBERS)], MASK, CAPS));
      renderModal();
      await ready();
      expect(screen.getByRole('button', { name: /^Remove overrides for / })).toBeEnabled();
    });
  });

  describe('typed refusals through the panel', () => {
    const turnOnSubSwitch = async () => {
      await ready();
      await userEvent.click(screen.getByRole('switch', { name: SUB_NAME }));
      await userEvent.click(pageSave());
    };

    it('words an admin-only 403 with our copy, marks the sub-switch and moves focus to it', async () => {
      // Mutation: the focus selector drops its `[role="switch"][aria-invalid="true"]` half.
      stubList(listUrl(voiceChannel), listBody([roleOverride('vc-1', MUTE_MEMBERS)], MASK, CAPS));
      stubPutRoute(listUrl(voiceChannel), { status: 403, body: MUTE_ADMIN_REFUSAL });
      renderModal();
      await turnOnSubSwitch();
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(ADMIN_SAVE_COPY);
      expect(alert).not.toHaveTextContent(ADMIN_SERVER_TEXT);
      const sub = screen.getByRole('switch', { name: SUB_NAME });
      expect(sub).toHaveAttribute('aria-invalid', 'true');
      expect(sub).toHaveFocus();
    });

    it('words an admin-only 403 on an override delete with the delete copy', async () => {
      // Mutation: the delete path words the refusal as a save.
      stubList(
        listUrl(voiceChannel),
        listBody([roleOverride('vc-1', MUTE_MEMBERS_ANY_RANK)], MASK, CAPS)
      );
      mswServer.use(
        http.delete(`${listUrl(voiceChannel)}/:overrideId`, () =>
          HttpResponse.json(MUTE_ADMIN_REFUSAL, { status: 403 })
        )
      );
      renderModal();
      await ready();
      await userEvent.click(screen.getByRole('button', { name: /^Remove overrides for / }));
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(ADMIN_DELETE_COPY);
      expect(alert).not.toHaveTextContent(ADMIN_SERVER_TEXT);
    });

    it('says any rank cannot be denied for a sub_permission_deny 400 and marks nothing', async () => {
      // Mutation: the sub_permission_deny branch is dropped from describeOverrideRefusal.
      stubList(listUrl(voiceChannel), listBody([roleOverride('vc-1', MUTE_MEMBERS)], MASK, CAPS));
      stubPutRoute(listUrl(voiceChannel), {
        status: 400,
        body: { error: 'x', sub_permission_deny: true },
      });
      renderModal();
      await turnOnSubSwitch();
      expect(await screen.findByRole('alert')).toHaveTextContent(
        "Any rank can't be denied. Turn it off instead."
      );
      expect(document.querySelector('[aria-invalid="true"]')).toBeNull();
    });

    it('infers an escalation from the channel permissions when they are cached', async () => {
      // Mutation: the inference reads server permissions before channel permissions.
      usePermissionStore.setState({
        // The channel lacks any rank here; the server holds it. The channel decides.
        channelPermissions: { 'vc-1': MANAGE_CHANNELS | MUTE_MEMBERS },
        serverPermissions: {
          'server-1': MANAGE_CHANNELS | MUTE_MEMBERS | MUTE_MEMBERS_ANY_RANK,
        },
      });
      stubList(listUrl(voiceChannel), listBody([roleOverride('vc-1', MUTE_MEMBERS)], MASK, CAPS));
      stubPutRoute(listUrl(voiceChannel), { status: 403, body: REFUSAL_ESCALATION });
      renderModal();
      await turnOnSubSwitch();
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'You can only grant permissions you hold yourself. Remove Mute any rank, then save again.'
      );
      const sub = screen.getByRole('switch', { name: SUB_NAME });
      expect(sub).toHaveAttribute('aria-invalid', 'true');
      expect(sub).toHaveFocus();
    });

    it('infers an escalation from the server permissions when the channel is not cached', async () => {
      // Mutation: the inference ignores the server fallback (viewerPerms = channelPerms only).
      stubList(listUrl(voiceChannel), listBody([roleOverride('vc-1', MUTE_MEMBERS)], MASK, CAPS));
      stubPutRoute(listUrl(voiceChannel), { status: 403, body: REFUSAL_ESCALATION });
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
  });

  describe('the step-up intro (D6)', () => {
    it('says any rank needs the second factor when only any rank is newly granted, and re-sends the frozen request', async () => {
      // Mutation: the intro is always STEP_UP_INTRO.
      stubList(listUrl(voiceChannel), listBody([roleOverride('vc-1', 0n)], MASK, CAPS));
      const bodies = stubPutRoute(listUrl(voiceChannel), MFA_REQUIRED);
      renderModal();
      await ready();
      await userEvent.click(muteRadio('Allow'));
      await userEvent.click(screen.getByRole('switch', { name: SUB_NAME }));
      await userEvent.click(pageSave());
      await userEvent.type(await screen.findByLabelText(CODE_LABEL), FIXTURE_OTP);
      expect(screen.getByRole('dialog', { name: DIALOG_TITLE })).toHaveTextContent(ANY_RANK_INTRO);
      await userEvent.click(dialogSave());
      await waitFor(() => expect(screen.queryByRole('dialog', { name: DIALOG_TITLE })).toBeNull());
      expect(bodies).toHaveLength(2);
      expect(bodies[0].allow).toBe(MUTE_ANY_RANK_ALLOW);
      expect(bodies[1]).toEqual({ ...bodies[0], mfa_code: FIXTURE_OTP });
    });

    it('never prompts for any rank when a parent is re-enabled over a set flag', async () => {
      // Mutation: newlyGranted ignores the stored override and counts the flag as new.
      stubList(
        listUrl(voiceChannel),
        listBody([roleOverride('vc-1', MUTE_MEMBERS_ANY_RANK)], MASK, CAPS)
      );
      stubPutRoute(listUrl(voiceChannel), MFA_REQUIRED);
      renderModal();
      await ready();
      await userEvent.click(muteRadio('Allow'));
      await userEvent.click(pageSave());
      await screen.findByLabelText(CODE_LABEL);
      const dialog = screen.getByRole('dialog', { name: DIALOG_TITLE });
      expect(dialog).not.toHaveTextContent(ANY_RANK_INTRO);
    });

    it('keeps the general intro when the any-rank bit was already stored', async () => {
      // Mutation: newlyGranted is the whole allow instead of allow minus the stored override's.
      stubList(
        listUrl(voiceChannel),
        listBody([roleOverride('vc-1', MUTE_MEMBERS | MUTE_MEMBERS_ANY_RANK)], MASK, CAPS)
      );
      stubPutRoute(listUrl(voiceChannel), MFA_REQUIRED);
      renderModal();
      await ready();
      await userEvent.click(
        within(screen.getByRole('radiogroup', { name: 'Speak' })).getByRole('radio', {
          name: 'Allow',
        })
      );
      await userEvent.click(pageSave());
      await screen.findByLabelText(CODE_LABEL);
      const dialog = screen.getByRole('dialog', { name: DIALOG_TITLE });
      expect(dialog).toHaveTextContent(GENERAL_INTRO);
      expect(dialog).not.toHaveTextContent(ANY_RANK_INTRO);
    });

    it('counts the whole allow of a new override', async () => {
      // Mutation: a new override's newlyGranted is computed against another override's allow.
      stubList(
        listUrl(voiceChannel),
        listBody([roleOverride('vc-1', MUTE_MEMBERS | MUTE_MEMBERS_ANY_RANK)], MASK, CAPS)
      );
      const bodies = stubPutRoute(listUrl(voiceChannel), MFA_REQUIRED);
      renderModal();
      await ready();
      await userEvent.click(screen.getByRole('button', { name: '+ Add role or member' }));
      await userEvent.selectOptions(screen.getByLabelText('Add a role or member'), 'role:role-2');
      await userEvent.click(muteRadio('Allow'));
      await userEvent.click(screen.getByRole('switch', { name: SUB_NAME }));
      await userEvent.click(pageSave());
      await screen.findByLabelText(CODE_LABEL);
      expect(screen.getByRole('dialog', { name: DIALOG_TITLE })).toHaveTextContent(ANY_RANK_INTRO);
      expect(bodies[0]).toMatchObject({ target_id: 'role-2', allow: MUTE_ANY_RANK_ALLOW });
    });
  });

  describe('#327 behaviour with anyRankEnabled', () => {
    it('holds the write lock while the step-up dialog stands over the editor', async () => {
      // Mutation: the lock is released when the step-up opens.
      stubList(listUrl(voiceChannel), listBody([roleOverride('vc-1', 0n)], MASK, CAPS));
      stubPutRoute(listUrl(voiceChannel), MFA_REQUIRED);
      renderModal();
      await ready();
      await userEvent.click(muteRadio('Allow'));
      await userEvent.click(screen.getByRole('switch', { name: SUB_NAME }));
      await userEvent.click(pageSave());
      await screen.findByLabelText(CODE_LABEL);
      expect(pageSave()).toBeDisabled();
      expect(screen.getByRole('button', { name: /^Remove overrides for / })).toBeDisabled();
    });

    it('drops a stale bit on save while the sub-switch is mounted', async () => {
      // Mutation: the stale strip is skipped when anyRankEnabled.
      const stale = 1n << 40n;
      stubList(
        listUrl(voiceChannel),
        listBody([roleOverride('vc-1', MUTE_MEMBERS | MUTE_MEMBERS_ANY_RANK | stale)], MASK, CAPS)
      );
      const bodies = stubPutRoute(listUrl(voiceChannel));
      renderModal();
      await ready();
      expect(screen.getByRole('switch', { name: SUB_NAME })).toHaveAttribute(
        'aria-checked',
        'true'
      );
      await userEvent.click(pageSave());
      await waitFor(() => expect(bodies).toHaveLength(1));
      expect(bodies[0].allow).toBe(MUTE_ANY_RANK_ALLOW);
    });
  });
});
