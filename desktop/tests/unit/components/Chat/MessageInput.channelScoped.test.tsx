import { render, act } from '../../../test-utils';
import MessageInput from '@/renderer/components/Chat/MessageInput';
import { usePermissionStore } from '@/renderer/stores/chat/permissionStore';
import { MANAGE_CHANNELS, MANAGE_CHANNEL_PERMISSIONS } from '@/renderer/utils/policy/permissions';
import { resetAllStores } from '../../../helpers/store-helpers';

// The composer's own behavior is covered by MessageInput.test.tsx. These cases
// pin the overrides warm-up for a channel-scope manager (#326).
vi.mock('@/renderer/components/User/UserPanel', () => ({
  default: () => <div data-testid="user-panel" />,
}));

const SERVER = 'server-1';
const CHANNEL = 'channel-1';

describe('MessageInput — overrides warm-up for a delegated manager (#326)', () => {
  const fetchChannelOverrides = vi.fn().mockResolvedValue(undefined);
  const fetchChannelPermissions = vi.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    resetAllStores();
    vi.clearAllMocks();
    fetchChannelOverrides.mockResolvedValue(undefined);
    fetchChannelPermissions.mockResolvedValue(undefined);
    usePermissionStore.setState({
      fetchChannelOverrides,
      fetchChannelPermissions,
      serverPermissions: {},
      channelPermissions: {},
      channelScopedManagement: {},
    } as never);
  });

  const mount = () =>
    render(<MessageInput onSendMessage={vi.fn()} serverId={SERVER} channelId={CHANNEL} />);

  it('warms the overrides for a delegated manager when the capability is on', () => {
    usePermissionStore.setState({
      channelPermissions: { [CHANNEL]: MANAGE_CHANNEL_PERMISSIONS },
      channelScopedManagement: { [SERVER]: true },
    });
    mount();
    expect(fetchChannelOverrides).toHaveBeenCalledWith(CHANNEL);
  });

  it('warms the overrides for a delegated manager with channel bit 3', () => {
    usePermissionStore.setState({
      channelPermissions: { [CHANNEL]: MANAGE_CHANNELS },
      channelScopedManagement: { [SERVER]: true },
    });
    mount();
    expect(fetchChannelOverrides).toHaveBeenCalledWith(CHANNEL);
  });

  it('does not warm the overrides when the capability is off', () => {
    usePermissionStore.setState({
      channelPermissions: { [CHANNEL]: MANAGE_CHANNELS | MANAGE_CHANNEL_PERMISSIONS },
    });
    mount();
    expect(fetchChannelOverrides).not.toHaveBeenCalled();
  });

  it('does not re-run the channel-permissions fetch when the grant appears', () => {
    mount();
    expect(fetchChannelPermissions).toHaveBeenCalledTimes(1);
    expect(fetchChannelOverrides).not.toHaveBeenCalled();

    // The permissions GET lands: it records the grant and the capability.
    act(() => {
      usePermissionStore.setState({
        channelPermissions: { [CHANNEL]: MANAGE_CHANNEL_PERMISSIONS },
        channelScopedManagement: { [SERVER]: true },
      });
    });

    expect(fetchChannelOverrides).toHaveBeenCalledTimes(1);
    expect(fetchChannelOverrides).toHaveBeenCalledWith(CHANNEL);
    expect(fetchChannelPermissions).toHaveBeenCalledTimes(1);
  });
});
