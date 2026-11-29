import { useUserStore } from '../../stores/auth/userStore';
import { usePermissionStore } from '../../stores/chat/permissionStore';
import { useServerStore } from '../../stores/chat/serverStore';
import { ADMINISTRATOR } from '../../utils/policy/permissions';

/**
 * Whether the viewer may change the "any rank" bits (33-35) on this server's
 * roles and overrides: only its Owner or an Administrator may (Security#71).
 * The Owner is known from the role viewer or the server's `owner_id`. UX only;
 * the server re-authorizes every write.
 */
export function useAnyRankEditable(serverId: string): boolean {
  const ownerByRank = usePermissionStore((s) => s.roleViewer[serverId]?.kind === 'owner');
  const administrator = usePermissionStore(
    (s) => ((s.serverPermissions[serverId] ?? 0n) & ADMINISTRATOR) !== 0n
  );
  const userId = useUserStore((s) => s.user?.id);
  const ownerId = useServerStore(
    (s) => s.servers.find((server) => server.id === serverId)?.owner_id
  );
  const ownerById = userId !== undefined && userId !== '' && ownerId === userId;
  return ownerByRank || administrator || ownerById;
}
