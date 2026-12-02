import { useEffect, useState } from 'react';
import { useChannelStore } from '../../stores/chat/channelStore';
import { useMemberStore } from '../../stores/chat/memberStore';
import { usePermissionStore } from '../../stores/chat/permissionStore';
import { useServerStore } from '../../stores/chat/serverStore';
import { useUserStore } from '../../stores/auth/userStore';
import { useVoiceStore } from '../../stores/voice/voiceStore';
import type { RoleViewer } from '../../types/server';
import { voiceActionReach, type VoiceReach } from '../../utils/policy/voiceActionReach';

export interface VoiceMenuSubject {
  /** The menu's server; '' for a DM. */
  serverId: string;
  targetId: string;
  /**
   * The voice channel the target is in, when the caller knows it. Omitted: the
   * target's voice channel on this server is looked up at open, if they are in one.
   */
  channelId?: string;
}

interface FrozenReach {
  /** The subject this was read for. A different subject reads again. */
  subjectKey: string;
  reach: VoiceReach | null;
  /** The target's channel, when the viewer's permissions there were not cached at open. */
  uncachedChannelId: string | null;
}

const UNKNOWN_RANK: RoleViewer = { kind: 'unknown' };

function subjectKeyOf({ serverId, targetId, channelId }: VoiceMenuSubject): string {
  return JSON.stringify([serverId, targetId, channelId ?? null]);
}

/** The target's voice channel on this server, from the sidebar's voice rosters. */
function targetVoiceChannelOf(serverId: string, targetId: string): string | null {
  const { channelVoiceMembers } = useVoiceStore.getState();
  const channel = useChannelStore
    .getState()
    .channels.find(
      (c) =>
        c.server_id === serverId &&
        (channelVoiceMembers[c.id] ?? []).some((m) => m.userId === targetId)
    );
  return channel?.id ?? null;
}

/**
 * The target's highest role position, known only when `memberStore` holds this
 * server's members (spec D11): another server's list would rank the wrong member.
 * A member always holds the default role, which the server keeps at position 0,
 * so an empty role list ranks at 0. A role reorder or delete refreshes the
 * server's roles but not the member list. So once the server's roles are loaded,
 * each role's position comes from them, and a role they do not hold (deleted)
 * does not count. Before they load, the member list's positions are used.
 */
function targetMaxPositionOf(serverId: string, targetId: string): number | null {
  const { membersServerId, members } = useMemberStore.getState();
  if (membersServerId !== serverId) return null;
  const member = members.find((m) => m.user_id === targetId);
  if (!member) return null;
  const roles = usePermissionStore.getState().serverRoles[serverId];
  const positionOf = roles && new Map(roles.map((r) => [r.id, r.position]));
  return member.roles.reduce(
    (max, role) => Math.max(max, positionOf ? (positionOf.get(role.role_id) ?? 0) : role.position),
    0
  );
}

function readReach(subject: VoiceMenuSubject): FrozenReach {
  const subjectKey = subjectKeyOf(subject);
  const { serverId, targetId } = subject;
  const viewerId = useUserStore.getState().user?.id;
  const permissions = usePermissionStore.getState();
  // A DM menu and an older server keep today's gating (spec D12, §3.4).
  if (serverId === '' || !viewerId || permissions.roleVoiceAnyRank[serverId] !== true) {
    return { subjectKey, reach: null, uncachedChannelId: null };
  }

  const channelId = subject.channelId ?? targetVoiceChannelOf(serverId, targetId);
  const channelPerms = channelId === null ? undefined : permissions.channelPermissions[channelId];
  const ownerId = useServerStore.getState().servers.find((s) => s.id === serverId)?.owner_id;
  const reach = voiceActionReach({
    viewerId,
    targetId,
    ownerId: ownerId ?? null,
    viewerServerPerms: permissions.serverPermissions[serverId] ?? null,
    viewerChannelPerms: channelPerms ?? null,
    viewerRank: permissions.roleViewer[serverId] ?? UNKNOWN_RANK,
    targetMaxPosition: targetMaxPositionOf(serverId, targetId),
  });
  return {
    subjectKey,
    reach,
    uncachedChannelId: channelId !== null && channelPerms === undefined ? channelId : null,
  };
}

/**
 * Rank-aware visibility of a menu's voice actions (Security#71, spec §3.4).
 *
 * Null when the menu keeps today's gating: a DM menu, or a server whose
 * `GET /servers/{id}/roles` did not advertise `voice_any_rank`. Otherwise the
 * `voiceActionReach` result for this viewer and target.
 *
 * Computed once when the menu opens and frozen, like the friend-request verdict
 * (#1241): the inputs are read with `getState()` rather than subscribed, because
 * the item set must not change after paint and an open menu has no use for a
 * newer value. When the viewer's permissions in the target's channel are not
 * cached, this open treats them as unknown and a background read fills the cache
 * for the next one (spec D10). The server re-authorizes every action.
 */
export function useVoiceMenuReach(subject: VoiceMenuSubject): VoiceReach | null {
  const fetchChannelPermissions = usePermissionStore((s) => s.fetchChannelPermissions);
  const [frozen, setFrozen] = useState<FrozenReach>(() => readReach(subject));

  // A menu that moves from one member to another reconciles rather than
  // remounting (its close is deferred 150 ms), so the subject is checked on
  // every render. Re-seeding during render is React's way to adjust state when
  // a prop changes: it re-renders before paint, so no wrong-subject frame shows.
  if (frozen.subjectKey !== subjectKeyOf(subject)) {
    setFrozen(readReach(subject));
  }

  const { uncachedChannelId } = frozen;
  useEffect(() => {
    if (uncachedChannelId !== null) void fetchChannelPermissions(uncachedChannelId);
  }, [uncachedChannelId, fetchChannelPermissions]);

  return frozen.reach;
}
