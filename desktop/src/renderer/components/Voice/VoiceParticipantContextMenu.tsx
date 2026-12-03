import { useState } from 'react';
import { useNavigate } from 'react-router';
import { PhoneOff, MoveRight } from 'lucide-react';
import ContextMenu from '../ui/ContextMenu';
import {
  EnforcementMenuItems,
  VoiceRankAlert,
  isVoiceRankRefusal,
  type VoiceRankRefusal,
} from '../ui/EnforcementMenuItems';
import { ParticipantVolumeRow } from './ParticipantVolumeRow';
import { usePermissionStore } from '../../stores/chat/permissionStore';
import { useChannelStore } from '../../stores/chat/channelStore';
import { useUserStore } from '../../stores/auth/userStore';
import { useDMStore } from '../../stores/chat/dmStore';
import { useFriendRequestState } from '../../hooks/messaging/useFriendRequestState';
import { useVoiceMenuReach } from '../../hooks/voice/useVoiceMenuReach';
import {
  Permissions,
  MUTE_MEMBERS,
  DEAFEN_MEMBERS,
  MOVE_MEMBERS,
} from '../../utils/policy/permissions';
import { errorMessage } from '../../utils/runtime/redactError';
import {
  moveVoiceParticipant,
  disconnectVoiceParticipant,
} from '../../services/voice/voiceParticipantApi';
import './VoiceParticipantContextMenu.css';

/**
 * Minimal participant shape shared by both render sites: the channel-sidebar
 * voice list (`ChannelVoiceMember`) and the in-call `ParticipantTile`
 * (`VoiceParticipant`). Only the fields the menu reads are required.
 */
export interface VoiceMenuParticipant {
  userId: string;
  username: string;
  displayName?: string;
  isMuted: boolean;
  serverMuted: boolean;
  serverDeafened: boolean;
}

export interface VoiceParticipantContextMenuProps {
  participant: VoiceMenuParticipant;
  /** Server hosting this voice channel. */
  serverId: string;
  /** Voice channel the participant is currently in. */
  channelId: string;
  position: { x: number; y: number };
  onClose: () => void;
  /** Opens the profile card / full profile for this participant. */
  onViewProfile?: () => void;
  /**
   * Optional kick/ban handoff (mirrors MemberContextMenu). The danger-zone
   * confirm flow is owned by the host surface; these render only when supplied
   * AND the actor holds the matching permission.
   */
  onKick?: () => void;
  onBan?: () => void;
  /** Owner of the server — owner is never a kick/ban target. */
  ownerUserId?: string;
  /**
   * Render the per-participant volume slider (ParticipantVolumeRow). Only the
   * in-call tile surface (ParticipantTile) wants this — the channel-sidebar
   * surface lists participants we may not be in a call with, so it omits it.
   */
  showVolumeControl?: boolean;
}

const profileIcon = (
  <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
    <circle cx="8" cy="5" r="3" stroke="currentColor" strokeWidth="1.5" />
    <path
      d="M2 14c0-2.76 2.69-5 6-5s6 2.24 6 5"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
    />
  </svg>
);

const dmIcon = (
  <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
    <path
      d="M2 3h12v9H4l-2 2V3z"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

const friendIcon = (
  <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
    <circle cx="7" cy="5" r="3" stroke="currentColor" strokeWidth="1.5" />
    <path
      d="M1 14c0-2.76 2.24-5 6-5"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
    />
    <path d="M12 10v4M10 12h4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);

const kickIcon = (
  <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
    <path
      d="M10 2l4 4-4 4M14 6H6M2 2v12"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

const banIcon = (
  <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
    <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.5" />
    <path d="M3.75 3.75l8.5 8.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);

export function VoiceParticipantContextMenu({
  participant,
  serverId,
  channelId,
  position,
  onClose,
  onViewProfile,
  onKick,
  onBan,
  ownerUserId,
  showVolumeControl = false,
}: Readonly<VoiceParticipantContextMenuProps>) {
  const navigate = useNavigate();
  const currentUserId = useUserStore((s) => s.user?.id);
  const hasServerPerm = usePermissionStore((s) => s.hasServerPermission);
  const channels = useChannelStore((s) => s.channels);

  // #1241: freeze at open — the menu's item set must not mutate after paint.
  const friendReq = useFriendRequestState(participant.userId, { freezeAtOpen: true });
  const { isFriend, hasPendingRequest } = friendReq;

  // Security#71: rank-aware voice items, frozen at open; null keeps today's gating.
  const reach = useVoiceMenuReach({ serverId, targetId: participant.userId, channelId });

  const [showMoveTargets, setShowMoveTargets] = useState(false);
  // Spec D9: which target the server last refused on rank, and how often, so a
  // repeat is announced again and a menu moved to another target does not show it.
  const [rankRefusal, setRankRefusal] = useState<VoiceRankRefusal | null>(null);

  const isSelf = participant.userId === currentUserId;
  const targetIsOwner = !!ownerUserId && participant.userId === ownerUserId;

  // Permission gates. Voice actions are hidden for self; the server is
  // authoritative (these are UX affordances, not the enforcement boundary).
  const canMute = hasServerPerm(serverId, MUTE_MEMBERS) && !isSelf;
  const canDeafen = hasServerPerm(serverId, DEAFEN_MEMBERS) && !isSelf;
  const canMove = hasServerPerm(serverId, MOVE_MEMBERS) && !isSelf;
  // With the reach, EnforcementMenuItems decides each of its items itself.
  const showEnforcement = reach !== null || canMute || canDeafen;
  const showMove = reach ? reach.move === 'show' : canMove;
  const showDisconnect = reach ? reach.disconnect === 'show' : canMove;
  const canKick =
    !!onKick && hasServerPerm(serverId, Permissions.KICK) && !isSelf && !targetIsOwner;
  const canBan = !!onBan && hasServerPerm(serverId, Permissions.BAN) && !isSelf && !targetIsOwner;

  // Same-server voice channels, excluding the participant's current one.
  const moveTargets = channels.filter(
    (c) => c.type === 'voice' && c.server_id === serverId && c.id !== channelId
  );

  const handleSendDM = async () => {
    try {
      await useDMStore.getState().openDM(participant.userId);
      navigate('/app/dms');
    } catch (error) {
      console.error('Failed to open DM:', errorMessage(error));
    }
    onClose();
  };

  const handleSendFriendRequest = () => {
    void friendReq.send();
    onClose();
  };

  const targetId = participant.userId;
  const noteRankRefusal = () =>
    setRankRefusal((prev) => ({ targetId, count: (prev?.count ?? 0) + 1 }));

  const handleDisconnect = async () => {
    try {
      const res = await disconnectVoiceParticipant(serverId, targetId);
      if (await isVoiceRankRefusal(res)) {
        noteRankRefusal();
        return;
      }
    } catch (error) {
      console.error('Disconnect participant failed:', errorMessage(error));
    }
    onClose();
  };

  const handleMove = async (targetChannelId: string) => {
    try {
      const res = await moveVoiceParticipant(serverId, targetId, targetChannelId);
      if (await isVoiceRankRefusal(res)) {
        noteRankRefusal();
        return;
      }
    } catch (error) {
      console.error('Move participant failed:', errorMessage(error));
    }
    onClose();
  };

  return (
    <ContextMenu position={position} onClose={onClose}>
      <ContextMenu.Header>{participant.displayName || participant.username}</ContextMenu.Header>

      {/* Per-participant volume — only on the in-call tile surface, and never for self. */}
      {showVolumeControl && !isSelf && <ParticipantVolumeRow userId={participant.userId} />}

      <ContextMenu.Separator />

      {/* View Profile — always available */}
      {onViewProfile && (
        <ContextMenu.Item
          icon={profileIcon}
          label="View Profile"
          onClick={() => {
            onViewProfile();
            onClose();
          }}
        />
      )}

      {/* Send DM / Friend Request — hidden for self */}
      {!isSelf && <ContextMenu.Item icon={dmIcon} label="Send DM" onClick={handleSendDM} />}
      {/* #1241: `visible` carries self AND the privacy verdict. */}
      {friendReq.visible && (
        <ContextMenu.Item
          icon={friendIcon}
          label={friendReq.label}
          disabled={isFriend || hasPendingRequest}
          onClick={handleSendFriendRequest}
        />
      )}

      {/* Voice enforcement — mute/deafen (already voice-aware) */}
      {showEnforcement && (
        <EnforcementMenuItems
          targetUserId={participant.userId}
          targetServerMuted={participant.serverMuted}
          targetServerDeafened={participant.serverDeafened}
          targetIsMuted={participant.isMuted}
          targetIsInVoice={true}
          context={{
            type: 'server',
            serverId,
            canMute,
            canDeafen,
            canModerate: !targetIsOwner,
          }}
          reach={reach}
          onRankRefused={noteRankRefusal}
          onClose={onClose}
        />
      )}

      {/* Move-to submenu + Disconnect — gated on MOVE_MEMBERS, or on the reach.
          The submenu lists every other voice channel; the server checks the
          destination (spec D14). */}
      {(showMove || showDisconnect) && (
        <>
          <ContextMenu.Separator />
          {showMove && (
            <div className="ctx-menu-item-wrapper">
              <ContextMenu.Item
                icon={<MoveRight size={16} />}
                label="Move to"
                hasSubMenu
                onClick={() => setShowMoveTargets((v) => !v)}
              />
              {showMoveTargets && (
                <ContextMenu.SubMenu>
                  {moveTargets.length === 0 ? (
                    <ContextMenu.Item
                      icon={<span style={{ width: 16 }} />}
                      label="No other voice channels"
                      disabled
                      onClick={() => {}}
                    />
                  ) : (
                    moveTargets.map((c) => (
                      <ContextMenu.Item
                        key={c.id}
                        icon={<span style={{ width: 16 }} />}
                        label={c.name}
                        onClick={() => handleMove(c.id)}
                      />
                    ))
                  )}
                </ContextMenu.SubMenu>
              )}
            </div>
          )}
          {showDisconnect && (
            <ContextMenu.Item
              icon={<PhoneOff size={16} />}
              label="Disconnect"
              danger
              onClick={handleDisconnect}
            />
          )}
        </>
      )}

      {rankRefusal?.targetId === participant.userId && <VoiceRankAlert key={rankRefusal.count} />}

      {/* Danger zone — kick/ban (only when host supplies handlers + perms) */}
      {(canKick || canBan) && <ContextMenu.Separator />}
      {canKick && (
        <ContextMenu.Item
          icon={kickIcon}
          label="Kick"
          danger
          onClick={() => {
            onKick?.();
            onClose();
          }}
        />
      )}
      {canBan && (
        <ContextMenu.Item
          icon={banIcon}
          label="Ban"
          danger
          onClick={() => {
            onBan?.();
            onClose();
          }}
        />
      )}
    </ContextMenu>
  );
}

export default VoiceParticipantContextMenu;
