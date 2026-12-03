import { render, screen } from '../../../test-utils';
import { mockChannel } from '../../../mocks/fixtures';
import { resetAllStores } from '../../../helpers/store-helpers';
import { usePermissionStore } from '@/renderer/stores/chat/permissionStore';
import {
  MANAGE_ALL_MESSAGES,
  MANAGE_CHANNELS,
  MANAGE_CHANNEL_PERMISSIONS,
  BASE_PERMISSIONS,
} from '@/renderer/utils/policy/permissions';
import ChannelContextMenu from '@/renderer/components/Channels/ChannelContextMenu';

// The channel-permissions endpoint is not deployed everywhere yet, so every
// network call here is a mock.
vi.mock('@/renderer/services/system/apiClient', () => ({
  apiFetch: vi.fn().mockResolvedValue({ ok: true }),
}));

vi.mock('@/renderer/services/messaging/websocketService', () => ({
  getWebSocketService: () => ({ subscribeServer: vi.fn(), unsubscribeServer: vi.fn() }),
}));

const SERVER_ID = 'server-1';

describe('ChannelContextMenu — channel-scoped management (#326)', () => {
  const fetchChannelPermissions = vi.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    resetAllStores();
    vi.clearAllMocks();
    fetchChannelPermissions.mockResolvedValue(undefined);
    usePermissionStore.setState({ fetchChannelPermissions } as never);
  });

  const renderMenu = (onPurgeMessages?: () => void) =>
    render(
      <ChannelContextMenu
        channel={mockChannel}
        position={{ x: 100, y: 100 }}
        serverId={SERVER_ID}
        onClose={vi.fn()}
        onEditChannel={vi.fn()}
        onDeleteChannel={vi.fn()}
        onChannelPermissions={vi.fn()}
        onPurgeMessages={onPurgeMessages}
      />
    );

  const grant = (opts: { server?: bigint; channel?: bigint; capability?: boolean }) =>
    usePermissionStore.setState({
      serverPermissions: { [SERVER_ID]: opts.server ?? BASE_PERMISSIONS },
      channelPermissions: opts.channel === undefined ? {} : { [mockChannel.id]: opts.channel },
      channelScopedManagement: opts.capability ? { [SERVER_ID]: true } : {},
    });

  const separators = () => document.querySelectorAll('.ctx-menu-separator').length;

  const shown = () => ({
    edit: screen.queryByText('Edit Channel') !== null,
    permissions: screen.queryByText('Channel Permissions') !== null,
    remove: screen.queryByText('Delete Channel') !== null,
  });

  describe('fetching the right-clicked channel permissions', () => {
    it('fetches them when channelPermissions has no entry for the channel', () => {
      grant({});
      renderMenu();
      expect(fetchChannelPermissions).toHaveBeenCalledTimes(1);
      expect(fetchChannelPermissions).toHaveBeenCalledWith(mockChannel.id);
    });

    it('does not fetch when the channel permissions are already known', () => {
      grant({ channel: BASE_PERMISSIONS, capability: true });
      renderMenu();
      expect(fetchChannelPermissions).not.toHaveBeenCalled();
    });

    it('swallows a failed fetch and still renders the menu', async () => {
      fetchChannelPermissions.mockRejectedValue(new Error('offline'));
      grant({});
      renderMenu();
      await Promise.resolve();
      expect(screen.getByText('Mark as Read')).toBeInTheDocument();
    });
  });

  describe('which management entries show', () => {
    it('server-scope manager: Edit, Permissions and Delete', () => {
      grant({ server: MANAGE_CHANNELS, channel: MANAGE_CHANNELS, capability: true });
      renderMenu();
      expect(shown()).toEqual({ edit: true, permissions: true, remove: true });
    });

    it('server-scope manager without the capability: Edit, Permissions and Delete', () => {
      grant({ server: MANAGE_CHANNELS });
      renderMenu();
      expect(shown()).toEqual({ edit: true, permissions: true, remove: true });
    });

    it('delegated with channel bit 3: Edit, Permissions and Delete', () => {
      grant({ channel: MANAGE_CHANNELS, capability: true });
      renderMenu();
      expect(shown()).toEqual({ edit: true, permissions: true, remove: true });
    });

    it('delegated with bit 30 only: Permissions, with Edit and Delete hidden', () => {
      grant({ channel: MANAGE_CHANNEL_PERMISSIONS, capability: true });
      renderMenu();
      expect(shown()).toEqual({ edit: false, permissions: true, remove: false });
    });

    it('capability off with channel bits: everything hidden', () => {
      grant({ channel: MANAGE_CHANNELS | MANAGE_CHANNEL_PERMISSIONS, capability: false });
      renderMenu();
      expect(shown()).toEqual({ edit: false, permissions: false, remove: false });
    });

    it('plain member: everything hidden', () => {
      grant({ channel: BASE_PERMISSIONS, capability: true });
      renderMenu();
      expect(shown()).toEqual({ edit: false, permissions: false, remove: false });
    });

    it('hides the entries again for a member whose permissions are not fetched yet', () => {
      grant({ capability: true });
      renderMenu();
      expect(shown()).toEqual({ edit: false, permissions: false, remove: false });
    });
  });

  describe('separators', () => {
    // The header's separator is always there.
    it('a plain member sees only the header separator', () => {
      grant({ channel: BASE_PERMISSIONS, capability: true });
      renderMenu();
      expect(separators()).toBe(1);
    });

    it('opens the manage group with one more separator for a delegated manager', () => {
      grant({ channel: MANAGE_CHANNEL_PERMISSIONS, capability: true });
      renderMenu();
      expect(separators()).toBe(2);
    });

    it('opens the manage group with one more separator for a server-scope manager', () => {
      grant({ server: MANAGE_CHANNELS });
      renderMenu();
      expect(separators()).toBe(2);
    });

    it('opens the destructive cluster itself for a purge-only member', () => {
      grant({ channel: MANAGE_ALL_MESSAGES, capability: true });
      renderMenu(vi.fn());
      expect(screen.getByText('Purge Messages')).toBeInTheDocument();
      expect(separators()).toBe(2);
    });

    it('does not add a second separator for Purge when the manage group is open', () => {
      grant({ channel: MANAGE_CHANNELS | MANAGE_ALL_MESSAGES, capability: true });
      renderMenu(vi.fn());
      expect(screen.getByText('Purge Messages')).toBeInTheDocument();
      expect(separators()).toBe(2);
    });
  });
});
