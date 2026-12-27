import { render, screen, fireEvent, act, within, waitFor } from '../../../test-utils';
import { resetAllStores } from '../../../helpers/store-helpers';
import { deferred } from '../../../helpers/deferred';
import {
  usePermissionStore,
  type ChannelOverride,
  type PermissionWriteOutcome,
} from '@/renderer/stores/chat/permissionStore';
import { useMemberStore } from '@/renderer/stores/chat/memberStore';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { useClientConfigStore } from '@/renderer/stores/ui/clientConfigStore';
import { server } from '../../../mocks/server';
import { http, HttpResponse } from 'msw';
import { MANAGE_CHANNELS, MANAGE_CHANNEL_PERMISSIONS } from '@/renderer/utils/policy/permissions';
import type { Channel } from '@/renderer/types/chat';
import type { Role } from '@/renderer/types/server';

const API_BASE = 'http://localhost:8080';

// The grid has its own suites. Here it is a probe with two buttons that dirty
// the draft: bit 27 of allow and bit 26 of deny, both channel-scoped bits.
const ALLOW_BIT = 1n << 27n;
const DENY_BIT = 1n << 26n;
vi.mock('@/renderer/components/Permissions/PermissionGrid', () => ({
  default: ({
    value,
    onChange,
    deny,
    onDenyChange,
    mode,
    disabled: isDisabled,
  }: {
    value: bigint;
    onChange: (v: bigint) => void;
    deny: bigint;
    onDenyChange?: (v: bigint) => void;
    mode: string;
    disabled?: boolean;
  }) => (
    <div data-testid="permission-grid" data-mode={mode} data-disabled={isDisabled}>
      <button data-testid="set-allow" onClick={() => onChange(value | (1n << 27n))}>
        Set Allow
      </button>
      {onDenyChange && (
        <button data-testid="set-deny" onClick={() => onDenyChange(deny | (1n << 26n))}>
          Set Deny
        </button>
      )}
    </div>
  ),
}));

import ChannelSettingsModal from '@/renderer/components/Channels/ChannelSettingsModal';

const mockChannel: Channel = {
  id: 'channel-1',
  server_id: 'server-1',
  name: 'general',
  type: 'text',
  position: 0,
  group_id: 'group-1',
  sync_permissions: false,
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2025-01-01T00:00:00Z',
};

const mockChannelNoGroup: Channel = {
  ...mockChannel,
  id: 'channel-nogp',
  group_id: undefined,
};

const mockRole: Role = {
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

const mockRole2: Role = {
  ...mockRole,
  id: 'role-2',
  name: 'Admin',
  position: 2,
};

// Bits 10 and 11 are in the text-channel catalog, so these are not stale.
const mockRoleOverride: ChannelOverride = {
  id: 'override-1',
  channel_id: 'channel-1',
  target_type: 'role',
  target_id: 'role-1',
  allow: (1n << 10n).toString(),
  deny: (1n << 11n).toString(),
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2025-01-01T00:00:00Z',
};

const mockRole2Override: ChannelOverride = {
  ...mockRoleOverride,
  id: 'override-3',
  target_id: 'role-2',
};

const mockUserOverride: ChannelOverride = {
  id: 'override-2',
  channel_id: 'channel-1',
  target_type: 'user',
  target_id: 'user-1',
  allow: (1n << 12n).toString(),
  deny: '0',
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2025-01-01T00:00:00Z',
};

const SAVE_RETRY = "Couldn't save this override. Your changes are still here. Try again.";
const DELETE_RETRY = "Couldn't remove this override. Try again.";
const EMPTY = 'No overrides yet. Add a role or member to change what they can do here.';

// --- Helpers ---

const rail = () => screen.getByRole('navigation', { name: 'Who this applies to' });
const railItem = (name: string) =>
  within(rail()).getByRole('button', { name: new RegExp(`^${name}`) });
const addButton = () => within(rail()).getByRole('button', { name: '+ Add role or member' });
const saveButton = () => screen.getByRole('button', { name: 'Save' });
const removeButton = () => screen.getByRole('button', { name: /^Remove overrides for / });
const openAdd = () => {
  fireEvent.click(addButton());
  return screen.getByLabelText('Add a role or member') as HTMLSelectElement;
};
const addTarget = (value: string) => {
  fireEvent.change(openAdd(), { target: { value } });
};

function renderModal(channel: Channel = mockChannel) {
  return render(
    <ChannelSettingsModal isOpen channel={channel} serverId="server-1" onClose={vi.fn()} />
  );
}

/** A viewer who manages this channel only through a channel-scope grant. */
function delegate(bits: bigint = MANAGE_CHANNELS) {
  usePermissionStore.setState({
    serverPermissions: { 'server-1': 0n },
    channelPermissions: { 'channel-1': bits },
    channelScopedManagement: { 'server-1': true },
  });
}

describe('ChannelSettingsModal', () => {
  const mockOnClose = vi.fn();
  const mockFetchChannelOverrides = vi.fn();
  const mockFetchRoles = vi.fn();
  const mockUpsertChannelOverride = vi.fn().mockResolvedValue({ ok: true });
  const mockDeleteChannelOverride = vi.fn().mockResolvedValue({ ok: true });
  const mockSetCategorySync = vi.fn().mockResolvedValue({ ok: true });

  beforeEach(() => {
    resetAllStores();
    vi.clearAllMocks();
    mockUpsertChannelOverride.mockResolvedValue({ ok: true });
    mockDeleteChannelOverride.mockResolvedValue({ ok: true });
    mockSetCategorySync.mockResolvedValue({ ok: true });

    usePermissionStore.setState({
      fetchChannelOverrides: mockFetchChannelOverrides,
      fetchRoles: mockFetchRoles,
      upsertChannelOverride: mockUpsertChannelOverride,
      deleteChannelOverride: mockDeleteChannelOverride,
      setCategorySync: mockSetCategorySync,
      serverRoles: { 'server-1': [mockRole, mockRole2] },
      channelOverrides: {},
      // A server-scope manager unless a test says otherwise (see `delegate`).
      serverPermissions: { 'server-1': MANAGE_CHANNELS },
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
        {
          user_id: 'user-2',
          username: 'anotheruser',
          display_name: 'Another User',
          role: 'member' as const,
          joined_at: '2025-01-01T00:00:00Z',
          roles: [],
        },
      ],
    });
  });

  it('uses native status output while negotiated overrides are incomplete', () => {
    useClientConfigStore.setState({
      serverCapabilities: { features: { collectionPagesV1: true } } as never,
    });
    usePermissionStore.setState({
      overrideReadStates: { 'channel-1': { status: 'loading' } },
    });
    renderModal();
    expect(screen.getByRole('status')).toHaveTextContent('Loading permission overrides…');
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });

  it('retains an alert and an explicit retry after a negotiated override read fails', () => {
    useClientConfigStore.setState({
      serverCapabilities: { features: { collectionPagesV1: true } } as never,
    });
    usePermissionStore.setState({
      overrideReadStates: { 'channel-1': { status: 'error', retryAfter: '30 seconds' } },
    });
    renderModal();
    expect(screen.getByRole('alert')).toHaveTextContent('Retry after 30 seconds.');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(mockFetchChannelOverrides).toHaveBeenCalledTimes(2);
  });

  it('renders nothing when closed', () => {
    const { container } = render(
      <ChannelSettingsModal
        isOpen={false}
        channel={mockChannel}
        serverId="server-1"
        onClose={mockOnClose}
      />
    );
    expect(container.querySelector('.modal-overlay')).not.toBeInTheDocument();
  });

  it('renders modal title with channel name', () => {
    renderModal();
    expect(screen.getByText(/Channel Permissions.*#general/)).toBeInTheDocument();
  });

  it('opens in the wide modal', () => {
    renderModal();
    expect(document.querySelector('.modal-container.modal-wide')).toBeInTheDocument();
  });

  it('fetches channel overrides and roles when opened', () => {
    const view = renderModal();
    expect(mockFetchChannelOverrides).toHaveBeenCalledWith('channel-1', expect.any(AbortSignal));
    const signal = mockFetchChannelOverrides.mock.calls.at(-1)![1] as AbortSignal;
    expect(signal.aborted).toBe(false);
    view.unmount();
    expect(signal.aborted).toBe(true);
    expect(mockFetchRoles).toHaveBeenCalledWith('server-1');
  });

  it('shows the panel default empty message when there are no overrides', () => {
    renderModal();
    expect(screen.getByText(EMPTY)).toBeInTheDocument();
  });

  // --- Override display ---

  it('lists a role override in the rail under Roles', () => {
    usePermissionStore.setState({ channelOverrides: { 'channel-1': [mockRoleOverride] } });
    renderModal();
    expect(within(rail()).getByText('Roles')).toBeInTheDocument();
    expect(railItem('Moderator')).toBeInTheDocument();
  });

  it('lists a user override in the rail under Members', () => {
    usePermissionStore.setState({ channelOverrides: { 'channel-1': [mockUserOverride] } });
    renderModal();
    expect(within(rail()).getByText('Members')).toBeInTheDocument();
    expect(railItem('Test User')).toBeInTheDocument();
  });

  it('announces allow and deny counts on the rail item', () => {
    usePermissionStore.setState({ channelOverrides: { 'channel-1': [mockRoleOverride] } });
    renderModal();
    expect(within(rail()).getByText('1 allowed, 1 denied')).toBeInTheDocument();
  });

  it('shows Unknown Role for a missing role target', () => {
    usePermissionStore.setState({
      channelOverrides: { 'channel-1': [{ ...mockRoleOverride, target_id: 'gone-role' }] },
    });
    renderModal();
    expect(railItem('Unknown Role')).toBeInTheDocument();
  });

  it('shows Unknown User for a missing user target', () => {
    usePermissionStore.setState({
      channelOverrides: { 'channel-1': [{ ...mockUserOverride, target_id: 'gone-user' }] },
    });
    renderModal();
    expect(railItem('Unknown User')).toBeInTheDocument();
  });

  it('shows the username when display_name is not set', () => {
    useMemberStore.setState({
      members: [
        {
          user_id: 'user-1',
          username: 'rawusername',
          role: 'member' as const,
          joined_at: '2025-01-01T00:00:00Z',
          roles: [],
        },
      ],
    });
    usePermissionStore.setState({ channelOverrides: { 'channel-1': [mockUserOverride] } });
    renderModal();
    expect(railItem('rawusername')).toBeInTheDocument();
  });

  // --- Override editing ---

  it('opens on the first override and shows its pane', () => {
    usePermissionStore.setState({ channelOverrides: { 'channel-1': [mockRoleOverride] } });
    renderModal();
    expect(screen.getByRole('heading', { name: 'Moderator' })).toBeInTheDocument();
    expect(screen.getByTestId('permission-grid')).toHaveAttribute('data-mode', 'override');
    expect(saveButton()).toBeDisabled();
  });

  it('keeps Save disabled until the draft changes, then saves the changed bits', async () => {
    usePermissionStore.setState({ channelOverrides: { 'channel-1': [mockRoleOverride] } });
    renderModal();
    expect(saveButton()).toBeDisabled();

    fireEvent.click(screen.getByTestId('set-allow'));
    expect(saveButton()).not.toBeDisabled();
    await act(async () => {
      fireEvent.click(saveButton());
    });

    expect(mockUpsertChannelOverride).toHaveBeenCalledWith('channel-1', {
      target_type: 'role',
      target_id: 'role-1',
      allow: ((1n << 10n) | ALLOW_BIT).toString(),
      deny: (1n << 11n).toString(),
    });
  });

  it('Discard changes drops the draft and disables Save again', () => {
    usePermissionStore.setState({ channelOverrides: { 'channel-1': [mockRoleOverride] } });
    renderModal();
    fireEvent.click(screen.getByTestId('set-deny'));
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
  });

  it('removes an override from its pane footer', async () => {
    usePermissionStore.setState({ channelOverrides: { 'channel-1': [mockRoleOverride] } });
    renderModal();
    expect(removeButton()).toHaveAccessibleName('Remove overrides for Moderator');

    await act(async () => {
      fireEvent.click(removeButton());
    });

    expect(mockDeleteChannelOverride).toHaveBeenCalledWith('channel-1', 'override-1');
  });

  // --- Add flow ---

  it('offers every role and member in the add select', () => {
    renderModal();
    const select = openAdd();
    expect(within(select).getByRole('option', { name: 'Moderator' })).toBeInTheDocument();
    expect(within(select).getByRole('option', { name: 'Admin' })).toBeInTheDocument();
    expect(within(select).getByRole('option', { name: 'Test User' })).toBeInTheDocument();
    expect(within(select).getByRole('option', { name: 'Another User' })).toBeInTheDocument();
  });

  it('leaves out targets that already have an override', () => {
    usePermissionStore.setState({ channelOverrides: { 'channel-1': [mockRoleOverride] } });
    renderModal();
    const select = openAdd();
    expect(within(select).queryByRole('option', { name: 'Moderator' })).not.toBeInTheDocument();
    expect(within(select).getByRole('option', { name: 'Admin' })).toBeInTheDocument();
  });

  it('adds a role as an unsaved draft and writes nothing until a change is saved', async () => {
    renderModal();
    addTarget('role:role-1');

    expect(mockUpsertChannelOverride).not.toHaveBeenCalled();
    expect(railItem('Moderator')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Moderator' })).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();

    fireEvent.click(screen.getByTestId('set-allow'));
    await act(async () => {
      fireEvent.click(saveButton());
    });
    expect(mockUpsertChannelOverride).toHaveBeenCalledWith('channel-1', {
      target_type: 'role',
      target_id: 'role-1',
      allow: ALLOW_BIT.toString(),
      deny: '0',
    });
  });

  it('adds a member the same way', async () => {
    renderModal();
    addTarget('user:user-1');
    fireEvent.click(screen.getByTestId('set-deny'));
    await act(async () => {
      fireEvent.click(saveButton());
    });
    expect(mockUpsertChannelOverride).toHaveBeenCalledWith('channel-1', {
      target_type: 'user',
      target_id: 'user-1',
      allow: '0',
      deny: DENY_BIT.toString(),
    });
  });

  it('does not call upsert when the add select is cancelled', () => {
    renderModal();
    openAdd();
    fireEvent.click(within(rail()).getByRole('button', { name: 'Cancel' }));
    expect(addButton()).toBeInTheDocument();
    expect(mockUpsertChannelOverride).not.toHaveBeenCalled();
  });

  // --- Catalog and accepted bits (#326 D2) ---

  it('falls back to the pinned catalog and flags a bit outside it as stale', () => {
    usePermissionStore.setState({
      channelOverrides: { 'channel-1': [{ ...mockRoleOverride, allow: '1' }] },
    });
    renderModal();
    expect(screen.getByText('Settings that no longer apply here (1)')).toBeInTheDocument();
  });

  it('uses the server-advertised mask for the channel when the store has one', () => {
    usePermissionStore.setState({
      channelOverrides: { 'channel-1': [{ ...mockRoleOverride, allow: '1' }] },
      overrideCatalog: { 'channel-1': 1n | (1n << 10n) | (1n << 11n) },
    });
    renderModal();
    expect(screen.queryByText(/Settings that no longer apply here/)).not.toBeInTheDocument();
  });

  it('uses the voice catalog for a voice channel', () => {
    const voice: Channel = { ...mockChannel, type: 'voice' };
    // Bit 16 is a voice-only setting: stale on a text channel, valid on a voice one.
    const withVoiceBit = { ...mockRoleOverride, allow: (1n << 16n).toString() };
    usePermissionStore.setState({ channelOverrides: { 'channel-1': [withVoiceBit] } });
    const { unmount } = renderModal(voice);
    expect(screen.queryByText(/Settings that no longer apply here/)).not.toBeInTheDocument();
    unmount();

    renderModal(mockChannel);
    expect(screen.getByText('Settings that no longer apply here (1)')).toBeInTheDocument();
  });

  // --- Category Sync Toggle ---

  it('shows sync toggle when channel has a group_id', () => {
    renderModal();
    expect(screen.getByText('Sync with category permissions')).toBeInTheDocument();
    expect(screen.getByRole('switch')).toBeInTheDocument();
  });

  it('does not show sync toggle when channel has no group_id', () => {
    renderModal(mockChannelNoGroup);
    expect(screen.queryByText('Sync with category permissions')).not.toBeInTheDocument();
  });

  it('toggles sync on when switch is clicked', async () => {
    renderModal();
    const toggle = screen.getByRole('switch');
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    await act(async () => {
      fireEvent.click(toggle);
    });
    expect(mockSetCategorySync).toHaveBeenCalledWith('channel-1', true);
  });

  it('toggles sync via keyboard Enter', async () => {
    renderModal();
    await act(async () => {
      fireEvent.keyDown(screen.getByRole('switch'), { key: 'Enter' });
    });
    expect(mockSetCategorySync).toHaveBeenCalledWith('channel-1', true);
  });

  it('toggles sync via keyboard Space', async () => {
    renderModal();
    await act(async () => {
      fireEvent.keyDown(screen.getByRole('switch'), { key: ' ' });
    });
    expect(mockSetCategorySync).toHaveBeenCalledWith('channel-1', true);
  });

  it('shows the synced notice and takes the editing controls away when synced', async () => {
    usePermissionStore.setState({ channelOverrides: { 'channel-1': [mockRoleOverride] } });
    renderModal();

    await act(async () => {
      fireEvent.click(screen.getByRole('switch'));
    });

    expect(screen.getByText(/Permissions are synced with the parent category/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '+ Add role or member' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /^Remove overrides for / })
    ).not.toBeInTheDocument();
    expect(screen.getByTestId('permission-grid')).toHaveAttribute('data-disabled', 'true');
  });

  it('shows sync hint text when synced', async () => {
    renderModal();
    await act(async () => {
      fireEvent.click(screen.getByRole('switch'));
    });
    expect(screen.getByText(/will be replaced with category permissions/)).toBeInTheDocument();
  });

  // setCategorySync re-reads the replaced overrides itself, so the result
  // lands even when this modal has closed (#3406 review, round 8). The modal
  // must not read them a second time; the store-level test pins the re-read.
  it('leaves the override re-read to the store when sync is enabled', async () => {
    renderModal();
    mockFetchChannelOverrides.mockClear();

    await act(async () => {
      fireEvent.click(screen.getByRole('switch'));
    });

    expect(mockSetCategorySync).toHaveBeenCalledWith('channel-1', true);
    expect(mockFetchChannelOverrides).not.toHaveBeenCalled();
  });

  it('does not update synced state if setCategorySync fails', async () => {
    mockSetCategorySync.mockResolvedValue({ ok: false, kind: 'network' });
    renderModal();
    const toggle = screen.getByRole('switch');
    await act(async () => {
      fireEvent.click(toggle);
    });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
  });

  describe('a sync the server refused over "any rank" (Security#71)', () => {
    const SYNC_COPY =
      'Turning on sync would change "any rank" on this channel. Only the Owner or an Administrator can do that.';
    const adminRefusal = {
      ok: false,
      kind: 'refused',
      status: 403,
      body: {
        error: 'Only the server owner or an Administrator can change "any rank" permissions',
        any_rank_requires_administrator: true,
        invalid_bits: '8589934592',
      },
      context: { accountId: 'acct-1' },
    };
    const click = async () => {
      await act(async () => {
        fireEvent.click(screen.getByRole('switch'));
      });
    };

    it('shows the sync copy in an alert and leaves the switch off', async () => {
      // Mutation: the refused outcome is not worded, or the server's text is shown.
      mockSetCategorySync.mockResolvedValue(adminRefusal);
      renderModal();
      await click();
      expect(screen.getByRole('alert')).toHaveTextContent(SYNC_COPY);
      expect(screen.getByRole('alert')).not.toHaveTextContent('server owner');
      expect(screen.getByRole('switch')).toHaveAttribute('aria-checked', 'false');
    });

    it('clears on the next toggle', async () => {
      // Mutation: the refusal is not cleared when a new sync starts.
      mockSetCategorySync.mockResolvedValueOnce(adminRefusal);
      renderModal();
      await click();
      expect(screen.getByRole('alert')).toBeInTheDocument();
      await click();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('clears when the modal is reopened', async () => {
      // Mutation: the reopen effect does not reset the refusal.
      mockSetCategorySync.mockResolvedValue(adminRefusal);
      const view = renderModal();
      await click();
      expect(screen.getByRole('alert')).toBeInTheDocument();
      const modal = (open: boolean) => (
        <ChannelSettingsModal
          isOpen={open}
          channel={mockChannel}
          serverId="server-1"
          onClose={vi.fn()}
        />
      );
      view.rerender(modal(false));
      view.rerender(modal(true));
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    describe('a sync that settles after the modal moved to another channel', () => {
      const channelB: Channel = { ...mockChannel, id: 'channel-2', name: 'random' };
      const modal = (channel: Channel) => (
        <ChannelSettingsModal isOpen channel={channel} serverId="server-1" onClose={vi.fn()} />
      );

      it('shows no alert on the new channel for the old channel refusal', async () => {
        // Mutation: handleSyncToggle applies its outcome without checking the channel in view.
        const pending = deferred<unknown>();
        mockSetCategorySync.mockReturnValue(pending.promise);
        const view = renderModal();
        await click();
        view.rerender(modal(channelB));
        expect(screen.getByRole('switch')).toHaveAttribute('aria-checked', 'false');
        await act(async () => {
          pending.resolve(adminRefusal);
        });
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        expect(screen.getByRole('switch')).toHaveAttribute('aria-checked', 'false');
      });

      it('leaves the new channel switch off when the old channel sync succeeds', async () => {
        // Mutation: handleSyncToggle sets synced for whichever channel is now in view.
        const pending = deferred<unknown>();
        mockSetCategorySync.mockReturnValue(pending.promise);
        const view = renderModal();
        await click();
        view.rerender(modal(channelB));
        await act(async () => {
          pending.resolve({ ok: true });
        });
        expect(screen.getByRole('switch')).toHaveAttribute('aria-checked', 'false');
        expect(
          screen.queryByText(/Permissions are synced with the parent category/)
        ).not.toBeInTheDocument();
      });
    });

    it.each([
      ['a network failure', { ok: false, kind: 'network' }],
      ['an aborted write', { ok: false, kind: 'aborted' }],
      ['another refusal', { ...adminRefusal, body: { error: 'Forbidden' } }],
      [
        'an admin flag that is not true',
        { ...adminRefusal, body: { any_rank_requires_administrator: 'yes' } },
      ],
    ])('shows nothing for %s', async (_name, outcome) => {
      // Mutation: any failure is worded as the admin refusal.
      mockSetCategorySync.mockResolvedValue(outcome);
      renderModal();
      await click();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.getByRole('switch')).toHaveAttribute('aria-checked', 'false');
    });
  });

  it('keeps the grid disabled and hides the footer when the channel starts synced', () => {
    usePermissionStore.setState({ channelOverrides: { 'channel-1': [mockRoleOverride] } });
    renderModal({ ...mockChannel, sync_permissions: true });

    expect(railItem('Moderator')).toBeInTheDocument();
    expect(screen.getByTestId('permission-grid')).toHaveAttribute('data-disabled', 'true');
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '+ Add role or member' })).not.toBeInTheDocument();
  });

  it('initializes synced state from channel.sync_permissions', () => {
    renderModal({ ...mockChannel, sync_permissions: true });
    expect(screen.getByRole('switch')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText(/Permissions are synced with the parent category/)).toBeInTheDocument();
  });

  // --- Delegated manager (#326 D11, D12) ---

  describe('a delegated manager (channel-scope grant, capability on)', () => {
    it('replaces the sync switch with its state and says who can change it', () => {
      delegate();
      renderModal();
      expect(screen.queryByRole('switch')).not.toBeInTheDocument();
      expect(screen.getByText('Off')).toBeInTheDocument();
      expect(screen.getByText('Only a server manager can change this.')).toBeInTheDocument();
    });

    it('shows On when the channel is synced', () => {
      delegate();
      renderModal({ ...mockChannel, sync_permissions: true });
      expect(screen.queryByRole('switch')).not.toBeInTheDocument();
      expect(screen.getByText('On')).toBeInTheDocument();
    });

    it('is delegated through Manage Permissions (bit 30) alone', () => {
      delegate(MANAGE_CHANNEL_PERMISSIONS);
      renderModal();
      expect(screen.queryByRole('switch')).not.toBeInTheDocument();
      expect(screen.getByText('Only a server manager can change this.')).toBeInTheDocument();
    });

    it('still edits overrides', async () => {
      delegate();
      usePermissionStore.setState({
        roleViewer: { 'server-1': { kind: 'bounded', maxRolePosition: 5 } },
        channelOverrides: { 'channel-1': [mockRoleOverride] },
      });
      renderModal();
      fireEvent.click(screen.getByTestId('set-allow'));
      await act(async () => {
        fireEvent.click(saveButton());
      });
      expect(mockUpsertChannelOverride).toHaveBeenCalledTimes(1);
    });

    it('locks roles ranked at or above the ceiling and leaves them out of the add select', () => {
      delegate();
      usePermissionStore.setState({
        roleViewer: { 'server-1': { kind: 'bounded', maxRolePosition: 2 } },
        channelOverrides: { 'channel-1': [mockRoleOverride, mockRole2Override] },
      });
      renderModal();

      // Opens on the first role the viewer may edit, not on the locked one.
      expect(screen.getByRole('heading', { name: 'Moderator' })).toBeInTheDocument();
      expect(within(railItem('Admin')).getByText('Ranked above you')).toBeInTheDocument();
      expect(within(railItem('Moderator')).queryByText('Ranked above you')).not.toBeInTheDocument();

      fireEvent.click(railItem('Admin'));
      expect(screen.getByText(/ranked at or above yours/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
      expect(screen.getByTestId('permission-grid')).toHaveAttribute('data-disabled', 'true');

      const select = openAdd();
      expect(within(select).queryByRole('option', { name: 'Admin' })).not.toBeInTheDocument();
    });

    it('locks every role while the role viewer is not bounded', () => {
      delegate();
      usePermissionStore.setState({
        roleViewer: { 'server-1': { kind: 'unknown' } },
        channelOverrides: { 'channel-1': [mockRole2Override, mockRoleOverride] },
      });
      renderModal();
      expect(within(railItem('Admin')).getByText('Ranked above you')).toBeInTheDocument();
      expect(within(railItem('Moderator')).getByText('Ranked above you')).toBeInTheDocument();
    });

    it('stays delegated when the channel permissions are evicted while open', () => {
      delegate(MANAGE_CHANNEL_PERMISSIONS);
      usePermissionStore.setState({
        roleViewer: { 'server-1': { kind: 'bounded', maxRolePosition: 2 } },
        channelOverrides: { 'channel-1': [mockRole2Override] },
      });
      renderModal();
      // permissionRefresh evicts every channel but the active one on a role change.
      act(() => usePermissionStore.setState({ channelPermissions: {} }));
      expect(screen.queryByRole('switch')).not.toBeInTheDocument();
      expect(screen.getByText('Only a server manager can change this.')).toBeInTheDocument();
      expect(within(railItem('Admin')).getByText('Ranked above you')).toBeInTheDocument();
    });
  });

  describe('a viewer who is not delegated', () => {
    const bounded = { 'server-1': { kind: 'bounded', maxRolePosition: 2 } } as const;

    it('keeps the sync switch and no hint for a server-scope manager', () => {
      usePermissionStore.setState({
        serverPermissions: { 'server-1': MANAGE_CHANNELS },
        channelPermissions: { 'channel-1': MANAGE_CHANNELS },
        channelScopedManagement: { 'server-1': true },
      });
      renderModal();
      expect(screen.getByRole('switch')).toBeInTheDocument();
      expect(screen.queryByText('Only a server manager can change this.')).not.toBeInTheDocument();
    });

    it('ignores the rank ceiling for a server-scope manager', () => {
      usePermissionStore.setState({
        serverPermissions: { 'server-1': MANAGE_CHANNELS },
        roleViewer: bounded,
        channelOverrides: { 'channel-1': [mockRole2Override] },
      });
      renderModal();
      expect(within(railItem('Admin')).queryByText('Ranked above you')).not.toBeInTheDocument();
      expect(within(openAdd()).getByRole('option', { name: 'Moderator' })).toBeInTheDocument();
    });

    it('keeps server-scoped controls closed without server-scope Manage Channels, even without the capability', () => {
      usePermissionStore.setState({
        serverPermissions: { 'server-1': 0n },
        channelPermissions: { 'channel-1': MANAGE_CHANNELS },
        channelScopedManagement: {},
        roleViewer: bounded,
        channelOverrides: { 'channel-1': [mockRole2Override] },
      });
      renderModal();
      expect(screen.queryByRole('switch')).not.toBeInTheDocument();
      expect(screen.getByText('Only a server manager can change this.')).toBeInTheDocument();
    });
  });
});

/**
 * V6-V7 (#3406 regression): the real store actions against a mocked network,
 * not `setState` stubs, because the property pinned is that `handleUpsert` /
 * `handleDelete` hand the store's write outcome to `OverridePanel`. A stubbed
 * store would hide that. Before #3406 both awaited the store with no `return`,
 * so `OverridePanel` always saw `undefined` and closed whatever the server said.
 */
describe('ChannelSettingsModal — V6-V7 regression (#3406)', () => {
  beforeAll(() => server.listen({ onUnhandledFrame: 'bypass' }));
  afterAll(() => server.close());
  afterEach(() => server.resetHandlers());

  beforeEach(() => {
    resetAllStores();
    vi.clearAllMocks();
    useAuthStore.getState().setAccessToken('mock-token');
    usePermissionStore.setState({
      fetchRoles: vi.fn(),
      serverRoles: { 'server-1': [mockRole, mockRole2] },
      serverPermissions: { 'server-1': MANAGE_CHANNELS },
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
  });

  it('V6: a rejected PUT sends decimal-string bits and keeps the editor open with the alert; a retry the server accepts closes it', async () => {
    // Bit 61 is past 2^53, so a number round trip would corrupt it. The server
    // advertises a mask wide enough to keep it, so it is not stripped as stale.
    const big = 1n << 61n;
    const advertised = ((1n << 62n) - 1n).toString();
    const bigOverride: ChannelOverride = {
      ...mockRoleOverride,
      allow: big.toString(),
      deny: '0',
    };
    usePermissionStore.setState({
      channelOverrides: { 'channel-1': [bigOverride] },
      overrideCatalog: { 'channel-1': (1n << 62n) - 1n },
    });

    let call = 0;
    const bodies: Array<{ allow: unknown; deny: unknown }> = [];
    server.use(
      http.put(`${API_BASE}/api/v1/channels/channel-1/overrides`, async ({ request }) => {
        call += 1;
        bodies.push((await request.json()) as { allow: unknown; deny: unknown });
        if (call === 1) return new HttpResponse(null, { status: 400 });
        return HttpResponse.json({});
      }),
      http.get(`${API_BASE}/api/v1/channels/channel-1/overrides`, () =>
        HttpResponse.json({ overrides: [bigOverride], overridable_permissions: advertised })
      )
    );

    renderModal();
    fireEvent.click(screen.getByTestId('set-allow'));

    await act(async () => {
      fireEvent.click(saveButton());
    });

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(SAVE_RETRY);
    // The alert sits in the sticky footer beside Save.
    expect(alert.closest('.override-pane-footer')).not.toBeNull();
    // The body is a decimal string, exact through BigInt, not a number.
    expect(bodies[0]).toMatchObject({ allow: (big | ALLOW_BIT).toString(), deny: '0' });
    // The editor stays, with the draft still dirty.
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    expect(saveButton()).not.toBeDisabled();

    await act(async () => {
      fireEvent.click(saveButton());
    });

    // The alert and the dirty marker go only once the accepted retry lands.
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();
    expect(call).toBe(2);
  });

  it('V7: a DELETE returning 500 leaves the row with the delete alert; a 200 removes it', async () => {
    usePermissionStore.setState({ channelOverrides: { 'channel-1': [mockRoleOverride] } });

    let call = 0;
    server.use(
      http.get(`${API_BASE}/api/v1/channels/channel-1/overrides`, () =>
        HttpResponse.json({ overrides: call < 2 ? [mockRoleOverride] : [] })
      ),
      http.delete(`${API_BASE}/api/v1/channels/channel-1/overrides/override-1`, () => {
        call += 1;
        if (call === 1) return new HttpResponse(null, { status: 500 });
        return new HttpResponse(null, { status: 204 });
      })
    );

    renderModal();

    await act(async () => {
      fireEvent.click(removeButton());
    });

    expect(await screen.findByRole('alert')).toHaveTextContent(DELETE_RETRY);
    expect(railItem('Moderator')).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(removeButton());
    });

    // The empty state renders only once the last override is gone.
    expect(await screen.findByText(EMPTY)).toBeInTheDocument();
    expect(within(rail()).queryByRole('button', { name: /^Moderator/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

// Codex's fourth round on #3406: the category-sync switch hides the override
// editor, so a sync that lands while an override write is in flight hides that
// write's failure, and the two writes race on the server. The switch and the
// panel's writes now exclude each other.
describe('ChannelSettingsModal — sync and override writes exclude each other (#3406)', () => {
  function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((res) => {
      resolve = res;
    });
    return { promise, resolve };
  }

  beforeEach(() => {
    resetAllStores();
    vi.clearAllMocks();
    useMemberStore.setState({ members: [] });
    usePermissionStore.setState({ serverPermissions: { 'server-1': MANAGE_CHANNELS } });
  });

  it('keeps the sync switch inert while an override save is in flight', async () => {
    const save = deferred<PermissionWriteOutcome>();
    const setCategorySync = vi.fn().mockResolvedValue({ ok: true });
    usePermissionStore.setState({
      fetchChannelOverrides: vi.fn(),
      fetchRoles: vi.fn(),
      upsertChannelOverride: vi.fn().mockReturnValue(save.promise),
      deleteChannelOverride: vi.fn().mockResolvedValue({ ok: true }),
      setCategorySync,
      serverRoles: { 'server-1': [mockRole, mockRole2] },
      channelOverrides: { 'channel-1': [mockRoleOverride] },
    });
    renderModal();

    fireEvent.click(screen.getByTestId('set-allow'));
    act(() => {
      fireEvent.click(saveButton());
    });

    const toggle = screen.getByRole('switch');
    expect(toggle).toHaveAttribute('aria-disabled', 'true');
    await act(async () => {
      fireEvent.click(toggle);
    });
    expect(setCategorySync).not.toHaveBeenCalled();

    await act(async () => {
      save.resolve({ ok: false, kind: 'network' });
    });
    expect(screen.getByRole('alert')).toHaveTextContent(SAVE_RETRY);
    expect(screen.getByRole('switch')).not.toHaveAttribute('aria-disabled', 'true');
  });

  it('locks the override writes while a sync is in flight', async () => {
    const sync = deferred<boolean>();
    usePermissionStore.setState({
      fetchChannelOverrides: vi.fn(),
      fetchRoles: vi.fn(),
      upsertChannelOverride: vi.fn().mockResolvedValue({ ok: true }),
      deleteChannelOverride: vi.fn().mockResolvedValue({ ok: true }),
      setCategorySync: vi.fn().mockReturnValue(sync.promise),
      serverRoles: { 'server-1': [mockRole, mockRole2] },
      channelOverrides: { 'channel-1': [mockRoleOverride] },
    });
    renderModal();

    fireEvent.click(screen.getByTestId('set-allow'));
    expect(saveButton()).not.toBeDisabled();
    act(() => {
      fireEvent.click(screen.getByRole('switch'));
    });

    expect(saveButton()).toBeDisabled();
    expect(removeButton()).toBeDisabled();
    expect(addButton()).toBeDisabled();
    expect(railItem('Moderator')).toBeDisabled();

    await act(async () => {
      sync.resolve(false);
    });
    expect(saveButton()).not.toBeDisabled();
    expect(removeButton()).not.toBeDisabled();
    expect(addButton()).not.toBeDisabled();
  });
});
