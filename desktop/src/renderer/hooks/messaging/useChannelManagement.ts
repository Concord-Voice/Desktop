import { usePermissionStore } from '../../stores/chat/permissionStore';
import {
  canManageChannel,
  canManageChannelPermissions,
} from '../../utils/policy/channelManagement';
import { MANAGE_CHANNELS, hasPermission } from '../../utils/policy/permissions';

export interface ChannelManagement {
  canManageChannel: boolean;
  canManagePermissions: boolean;
  /**
   * The viewer has no server-scope Manage Channels, so server-scoped controls
   * (sync, category, roles at or above their rank) stay closed. It does not
   * depend on the channel's cached permissions, which a refresh can evict while
   * a modal is open.
   */
  delegated: boolean;
}

/** Which channel-management entry points to show (#326 spec §6). */
export function useChannelManagement(
  serverId: string | null | undefined,
  channelId: string | null | undefined
): ChannelManagement {
  const serverPerms = usePermissionStore((s) =>
    serverId ? (s.serverPermissions[serverId] ?? 0n) : 0n
  );
  const channelPerms = usePermissionStore((s) =>
    channelId ? s.channelPermissions[channelId] : undefined
  );
  const capability = usePermissionStore((s) =>
    serverId ? s.channelScopedManagement[serverId] === true : false
  );
  const inputs = { serverPerms, channelPerms, capability };
  return {
    canManageChannel: canManageChannel(inputs),
    canManagePermissions: canManageChannelPermissions(inputs),
    delegated: !hasPermission(serverPerms, MANAGE_CHANNELS),
  };
}
