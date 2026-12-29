import { MicOff, HeadphoneOff, Lock } from 'lucide-react';
import ContextMenu from './ContextMenu';
import { apiFetch } from '../../services/system/apiClient';
import { apiPath } from '../../services/system/apiPath';
import { errorMessage } from '../../utils/runtime/redactError';
import type { VoiceReach } from '../../utils/policy/voiceActionReach';
import './EnforcementMenuItems.css';

interface ServerContext {
  type: 'server';
  serverId: string;
  canMute: boolean;
  canDeafen: boolean;
  canModerate: boolean;
}

interface DM1on1Context {
  type: 'dm_1on1';
  conversationId: string;
}

interface DMGroupContext {
  type: 'dm_group';
  conversationId: string;
  isAdmin: boolean;
}

type EnforcementContext = ServerContext | DM1on1Context | DMGroupContext;

export interface EnforcementMenuItemsProps {
  targetUserId: string;
  targetServerMuted: boolean;
  targetServerDeafened: boolean;
  targetIsMuted: boolean;
  targetIsInVoice: boolean;
  context: EnforcementContext;
  /**
   * Rank-aware visibility for a server context whose server advertises
   * `voice_any_rank` (Security#71, spec D13). When set it decides all four items,
   * and the context's `canMute`, `canDeafen` and `canModerate` are not read.
   * Null or absent keeps today's gating.
   */
  reach?: VoiceReach | null;
  /**
   * Called instead of closing when the server refuses an action because the
   * target is ranked above the viewer (spec D9). Absent: the menu closes.
   */
  onRankRefused?: () => void;
  onClose: () => void;
}

/** The server's 403 text for a target out of reach, the same as its existing hierarchy refusal. */
const RANK_REFUSAL_ERROR = 'Cannot moderate a member with equal or higher role position';

/**
 * Whether a voice-action response is the server's rank refusal (spec D9): a 403
 * whose JSON `error` is exactly the hierarchy text. Any other answer, including
 * an unreadable body, is not.
 */
export async function isVoiceRankRefusal(res: Response): Promise<boolean> {
  if (res.status !== 403) return false;
  try {
    const body: unknown = await res.json();
    return (
      typeof body === 'object' &&
      body !== null &&
      'error' in body &&
      body.error === RANK_REFUSAL_ERROR
    );
  } catch {
    return false;
  }
}

/** The target a menu's voice action was last refused for on rank, and how many times. */
export interface VoiceRankRefusal {
  targetId: string;
  count: number;
}

/**
 * The menu's line for a rank refusal (spec D9). A host renders one per menu, only
 * while the refusal's target is still the menu's target, and keys it by the count
 * so a repeated refusal is announced again.
 */
export function VoiceRankAlert() {
  return (
    <div className="ctx-enforcement-alert" role="alert">
      That member is ranked above you.
    </div>
  );
}

function getIconClass(active: boolean, hard: boolean): string {
  if (!active) return 'ctx-enforcement-icon--inactive';
  if (hard) return 'ctx-enforcement-icon--active-hard';
  return 'ctx-enforcement-icon--active-user';
}

function EnforcementIcon({
  icon: Icon,
  active,
  hard,
}: Readonly<{
  icon: typeof MicOff;
  active: boolean;
  hard: boolean;
}>) {
  return (
    <span className="ctx-enforcement-icon-group">
      <Icon size={16} className={getIconClass(active, hard)} />
      {hard && <Lock size={8} className="ctx-enforcement-lock" />}
    </span>
  );
}

interface ItemVisibility {
  userMute: boolean;
  userDeafen: boolean;
  hardMute: boolean;
  hardDeafen: boolean;
}

function computeVisibility(
  context: EnforcementContext,
  targetIsInVoice: boolean,
  reach: VoiceReach | null
): ItemVisibility {
  if (context.type === 'server' && reach) {
    return {
      userMute: targetIsInVoice && reach.sessionMute === 'show',
      userDeafen: targetIsInVoice && reach.sessionDeafen === 'show',
      hardMute: reach.serverMute === 'show',
      hardDeafen: reach.serverDeafen === 'show',
    };
  }
  if (context.type === 'server') {
    return {
      userMute: targetIsInVoice && context.canMute,
      userDeafen: targetIsInVoice && context.canDeafen,
      hardMute: context.canMute && context.canModerate,
      hardDeafen: context.canDeafen && context.canModerate,
    };
  }
  if (context.type === 'dm_group') {
    return {
      userMute: targetIsInVoice,
      userDeafen: false,
      hardMute: context.isAdmin,
      hardDeafen: context.isAdmin,
    };
  }
  // dm_1on1
  return {
    userMute: targetIsInVoice,
    userDeafen: false,
    hardMute: false,
    hardDeafen: false,
  };
}

function buildBasePath(context: EnforcementContext, targetUserId: string): string {
  if (context.type === 'server') {
    return apiPath`/api/v1/servers/${context.serverId}/voice/${targetUserId}`;
  }
  return apiPath`/api/v1/dm/conversations/${context.conversationId}/voice/${targetUserId}`;
}

export function EnforcementMenuItems({
  targetUserId,
  targetServerMuted,
  targetServerDeafened,
  targetIsMuted,
  targetIsInVoice,
  context,
  reach = null,
  onRankRefused,
  onClose,
}: Readonly<EnforcementMenuItemsProps>) {
  const handleAction = async (path: string, method: string) => {
    try {
      const res = await apiFetch(path, { method });
      // A rank refusal keeps the menu open so the host can say why (spec D9).
      if (onRankRefused && (await isVoiceRankRefusal(res))) {
        onRankRefused();
        return;
      }
    } catch (err) {
      console.error('Enforcement action failed', errorMessage(err));
    }
    onClose();
  };

  const vis = computeVisibility(context, targetIsInVoice, reach);

  if (!vis.userMute && !vis.userDeafen && !vis.hardMute && !vis.hardDeafen) {
    return null;
  }

  let basePath: string | null = null;
  try {
    basePath = buildBasePath(context, targetUserId);
  } catch {
    return null;
  }

  return (
    <>
      <ContextMenu.Separator />

      {/* User-level (soft) actions */}
      {vis.userMute && (
        <ContextMenu.Item
          icon={<EnforcementIcon icon={MicOff} active={targetIsMuted} hard={false} />}
          label="Mute"
          onClick={() => handleAction(`${basePath}/user-mute`, 'POST')}
        />
      )}
      {vis.userDeafen && (
        <ContextMenu.Item
          icon={<EnforcementIcon icon={HeadphoneOff} active={false} hard={false} />}
          label="Deafen"
          onClick={() => handleAction(`${basePath}/user-deafen`, 'POST')}
        />
      )}

      {/* Server-wide (hard) enforcement */}
      {(vis.hardMute || vis.hardDeafen) && <ContextMenu.Separator />}
      {vis.hardMute && (
        <ContextMenu.Item
          icon={<EnforcementIcon icon={MicOff} active={targetServerMuted} hard={true} />}
          label={targetServerMuted ? 'Remove Server Mute' : 'Server Mute'}
          onClick={() => handleAction(`${basePath}/mute`, targetServerMuted ? 'DELETE' : 'POST')}
        />
      )}
      {vis.hardDeafen && (
        <ContextMenu.Item
          icon={<EnforcementIcon icon={HeadphoneOff} active={targetServerDeafened} hard={true} />}
          label={targetServerDeafened ? 'Remove Server Deafen' : 'Server Deafen'}
          onClick={() =>
            handleAction(`${basePath}/deafen`, targetServerDeafened ? 'DELETE' : 'POST')
          }
        />
      )}
    </>
  );
}
