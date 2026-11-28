/**
 * Who may manage a channel and its overrides (#326 spec §6, SH#452).
 *
 * A server-scope Manage Channels grant covers every channel. A server that
 * advertises `channel_scoped_management` also honours the channel's own
 * effective Manage Channel (bit 3) and, for overrides, Manage Permissions
 * (bit 30). Without the capability only the server-scope grant counts, which is
 * what older servers enforce. The server decides every write; this only picks
 * which entry points to show.
 */
import { usePermissionStore } from '../../stores/chat/permissionStore';
import { MANAGE_CHANNELS, MANAGE_CHANNEL_PERMISSIONS, hasPermission } from './permissions';

export interface ChannelManagementInputs {
  serverPerms: bigint;
  /** The channel's effective permissions, when fetched. */
  channelPerms?: bigint;
  /** The server advertised `channel_scoped_management`. */
  capability: boolean;
}

export function canManageChannel({
  serverPerms,
  channelPerms,
  capability,
}: ChannelManagementInputs): boolean {
  if (hasPermission(serverPerms, MANAGE_CHANNELS)) return true;
  return capability && channelPerms !== undefined && hasPermission(channelPerms, MANAGE_CHANNELS);
}

export function canManageChannelPermissions(inputs: ChannelManagementInputs): boolean {
  if (canManageChannel(inputs)) return true;
  const { channelPerms, capability } = inputs;
  return (
    capability &&
    channelPerms !== undefined &&
    hasPermission(channelPerms, MANAGE_CHANNEL_PERMISSIONS)
  );
}

export interface ChannelManagement {
  canManageChannel: boolean;
  canManagePermissions: boolean;
  /** Manages through a channel-scope grant only: server-scoped controls stay hidden. */
  delegated: boolean;
}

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
  const serverScope = hasPermission(serverPerms, MANAGE_CHANNELS);
  const manageChannel = canManageChannel(inputs);
  const managePermissions = canManageChannelPermissions(inputs);
  return {
    canManageChannel: manageChannel,
    canManagePermissions: managePermissions,
    delegated: !serverScope && managePermissions,
  };
}
