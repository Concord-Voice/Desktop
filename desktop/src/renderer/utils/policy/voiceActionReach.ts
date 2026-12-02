/**
 * Which voice actions a viewer is offered on a member (Security#71, voice-any-rank
 * spec §3.4).
 *
 * Mirrors the server's voice rank rule: Mute, Deafen, Move and Disconnect reach a
 * member of equal or lower rank with the parent bit, and a member ranked above the
 * viewer only with the parent and its any-rank bit, tested all-of. Callers use this
 * only when the server sends the `voice_any_rank` capability and keep today's
 * gating otherwise. An unknown input shows the action and the server decides; the
 * server re-authorizes every action.
 */
import type { RoleViewer } from '../../types/server';
import {
  ADMINISTRATOR,
  DEAFEN_MEMBERS,
  DEAFEN_MEMBERS_ANY_RANK,
  MOVE_MEMBERS,
  MOVE_MEMBERS_ANY_RANK,
  MUTE_MEMBERS,
  MUTE_MEMBERS_ANY_RANK,
  hasAllPermissions,
} from './permissions';

export interface VoiceReachInput {
  viewerId: string;
  targetId: string;
  /** The server Owner's user ID; null when unknown. */
  ownerId: string | null;
  /** The viewer's server permissions; null when unknown. */
  viewerServerPerms: bigint | null;
  /** The viewer's permissions in the target's current voice channel; null when unknown. */
  viewerChannelPerms: bigint | null;
  viewerRank: RoleViewer;
  /** The target's highest role position; null when unknown. */
  targetMaxPosition: number | null;
}

export type VoiceActionVisibility = 'show' | 'hide';

export interface VoiceReach {
  readonly sessionMute: VoiceActionVisibility;
  readonly sessionDeafen: VoiceActionVisibility;
  readonly serverMute: VoiceActionVisibility;
  readonly serverDeafen: VoiceActionVisibility;
  readonly move: VoiceActionVisibility;
  readonly disconnect: VoiceActionVisibility;
}

/** The viewer's standing against the target. `unknown` leaves the rank to the server. */
type Rank = 'at-or-above' | 'below' | 'unknown';

const ALL_HIDDEN: VoiceReach = Object.freeze({
  sessionMute: 'hide',
  sessionDeafen: 'hide',
  serverMute: 'hide',
  serverDeafen: 'hide',
  move: 'hide',
  disconnect: 'hide',
});

/** The server's order: Owner, then Administrator, then an Owner target, then positions. */
function rankOf(input: VoiceReachInput): Rank {
  const { ownerId, viewerRank, viewerServerPerms, targetMaxPosition } = input;
  const targetIsOwner = ownerId !== null && input.targetId === ownerId;

  if (viewerRank.kind === 'owner' || (ownerId !== null && input.viewerId === ownerId)) {
    return 'at-or-above';
  }
  if (viewerServerPerms !== null && (viewerServerPerms & ADMINISTRATOR) !== 0n) {
    return targetIsOwner ? 'below' : 'at-or-above';
  }
  if (targetIsOwner) return 'below';
  if (viewerRank.kind === 'bounded' && targetMaxPosition !== null) {
    return viewerRank.maxRolePosition >= targetMaxPosition ? 'at-or-above' : 'below';
  }
  return 'unknown';
}

/** The parent alone, unless the target is ranked above the viewer. */
function needFor(parent: bigint, anyRank: bigint, rank: Rank): bigint {
  return rank === 'below' ? parent | anyRank : parent;
}

/** Unknown permissions leave the decision to the server; known ones must hold the need. */
function allows(perms: bigint | null, need: bigint): boolean {
  return perms === null || hasAllPermissions(perms, need);
}

function visibility(allowed: boolean): VoiceActionVisibility {
  return allowed ? 'show' : 'hide';
}

export function voiceActionReach(input: VoiceReachInput): VoiceReach {
  // Self is never offered a voice action, as today.
  if (input.viewerId === input.targetId) return ALL_HIDDEN;

  const rank = rankOf(input);
  const mute = needFor(MUTE_MEMBERS, MUTE_MEMBERS_ANY_RANK, rank);
  const deafen = needFor(DEAFEN_MEMBERS, DEAFEN_MEMBERS_ANY_RANK, rank);
  const move = needFor(MOVE_MEMBERS, MOVE_MEMBERS_ANY_RANK, rank);

  // Session actions, Move and Disconnect are decided in the target's channel.
  const inChannel = (need: bigint) => visibility(allows(input.viewerChannelPerms, need));
  // Server mute and deafen need the server grant, and the channel's too when known.
  const inServer = (need: bigint) =>
    visibility(allows(input.viewerServerPerms, need) && allows(input.viewerChannelPerms, need));

  return {
    sessionMute: inChannel(mute),
    sessionDeafen: inChannel(deafen),
    serverMute: inServer(mute),
    serverDeafen: inServer(deafen),
    move: inChannel(move),
    disconnect: inChannel(move),
  };
}
