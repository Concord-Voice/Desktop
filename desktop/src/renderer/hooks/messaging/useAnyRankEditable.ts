import { useUserStore } from '../../stores/auth/userStore';
import { usePermissionStore } from '../../stores/chat/permissionStore';
import { useServerStore } from '../../stores/chat/serverStore';
import { ADMINISTRATOR, parseExactPermissions } from '../../utils/policy/permissions';

/**
 * Whether the viewer may change the "any rank" bits (33-35) on this server's
 * roles and overrides: only its Owner or an Administrator may (Security#71).
 * The Owner is known from the role viewer or the server's `owner_id`. The
 * Administrator bit comes from `permissionStore`, which has an entry only for a
 * server MainView has made active, and otherwise from the server list's
 * `permissions`, because Server Settings can open for another server. UX only;
 * the server re-authorizes every write.
 */
export function useAnyRankEditable(serverId: string): boolean {
  const ownerByRank = usePermissionStore((s) => s.roleViewer[serverId]?.kind === 'owner');
  const administratorByStore = usePermissionStore((s) => {
    const perms = s.serverPermissions[serverId];
    return perms === undefined ? undefined : (perms & ADMINISTRATOR) !== 0n;
  });
  const administratorByList = useServerStore((s) => {
    const raw = s.servers.find((server) => server.id === serverId)?.permissions;
    const perms = raw === undefined ? null : parseExactPermissions(raw);
    return perms !== null && (perms & ADMINISTRATOR) !== 0n;
  });
  const userId = useUserStore((s) => s.user?.id);
  const ownerId = useServerStore(
    (s) => s.servers.find((server) => server.id === serverId)?.owner_id
  );
  const ownerById = userId !== undefined && userId !== '' && ownerId === userId;
  return ownerByRank || (administratorByStore ?? administratorByList) || ownerById;
}
