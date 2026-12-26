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
import {
  MANAGE_CHANNELS,
  MANAGE_CHANNEL_PERMISSIONS,
  PERMISSION_CATEGORIES,
  VIEW_MEMBER_ACTIVITY,
  hasPermission,
  type PermissionCategory,
} from './permissions';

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

/**
 * The role-editor bits a server without `channel_scoped_management` does not
 * understand: Manage Permissions (bit 30) means nothing there, so its row is
 * hidden. The role list GET carries no capability on either server, so this
 * reads the flag the channel GETs recorded.
 */
export function roleHiddenBits(capability: boolean, memberActivity = true): bigint {
  return (
    (capability ? 0n : MANAGE_CHANNEL_PERMISSIONS) | (memberActivity ? 0n : VIEW_MEMBER_ACTIVITY)
  );
}

/** The role grid's groups without the Manage Permissions row. Built once. */
export const ROLE_CATALOG_WITHOUT_CHANNEL_SCOPE: PermissionCategory[] = PERMISSION_CATEGORIES.map(
  (category) => ({
    ...category,
    permissions: category.permissions.filter((p) => p.key !== 'MANAGE_CHANNEL_PERMISSIONS'),
  })
);

// The roles endpoint advertises bit 38 independently of the channel catalog.
function withoutActivity(groups: PermissionCategory[]) {
  return groups.map((group) => ({
    ...group,
    permissions: group.permissions.filter((row) => row.bit !== VIEW_MEMBER_ACTIVITY),
  }));
}
const withoutActivityOnly = withoutActivity(PERMISSION_CATEGORIES);
const withoutEither = withoutActivity(ROLE_CATALOG_WITHOUT_CHANNEL_SCOPE);

/** An undefined catalog keeps the grid's full default. */
export function roleCatalog(
  capability: boolean,
  memberActivity = true
): PermissionCategory[] | undefined {
  if (!memberActivity) return capability ? withoutActivityOnly : withoutEither;
  return capability ? undefined : ROLE_CATALOG_WITHOUT_CHANNEL_SCOPE;
}

/**
 * What a role save sends: the draft, except that a hidden bit goes back exactly
 * as loaded. An edit can then neither add nor drop a bit the user cannot see.
 */
export function roleRequestBits(draft: bigint, stored: bigint, hidden: bigint): bigint {
  return (draft & ~hidden) | (stored & hidden);
}
