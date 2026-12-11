import type { DMConversation } from '../../stores/chat/dmStore';
import type { PresenceStatus } from '../../stores/chat/memberStore';
import type { ActiveDMCallEntry } from '../../stores/voice/voiceStore';
import type { ProfileCardMember } from '../Members/MemberProfileCard';

export interface ResolvedDMCallParticipant {
  userId: string;
  username: string;
  displayName: string;
  rawDisplayName?: string;
  avatarUrl?: string;
  colorScheme?: string;
  role?: 'admin' | 'member';
  status?: PresenceStatus;
  isDisconnected: boolean;
  disconnectedAt: string | null;
}

function toPresenceStatus(value?: string): PresenceStatus | undefined {
  if (value === 'online' || value === 'offline' || value === 'dnd' || value === 'invisible') {
    return value;
  }
  return undefined;
}

/**
 * Merge live `activeDMCalls[conv.id]` participant records with the conversation's
 * member roster so call lists display avatars, names, and soft-disconnect state
 * even before the user opens the thread.
 */
export function resolveDMCallParticipants(
  conv: DMConversation | undefined,
  activeCall: ActiveDMCallEntry | undefined
): ResolvedDMCallParticipant[] {
  if (!activeCall || activeCall.participantIds.length === 0) return [];
  const convParticipants = conv?.participants ?? [];
  return activeCall.participantIds.map((uid) => {
    const voiceMember = activeCall.participants[uid];
    const convMember = convParticipants.find((p) => p.userId === uid);
    const rawDisplayName =
      voiceMember?.displayName?.trim() || convMember?.displayName?.trim() || undefined;
    const username = voiceMember?.username?.trim() || convMember?.username?.trim() || 'Unknown';
    const displayName = rawDisplayName || username;
    const isDisconnected =
      voiceMember?.connectionState === 'soft_disconnected' || Boolean(voiceMember?.disconnectedAt);

    return {
      userId: uid,
      username,
      displayName,
      rawDisplayName,
      avatarUrl: voiceMember?.avatarUrl ?? convMember?.avatarUrl,
      colorScheme: convMember?.colorScheme,
      role: convMember?.role,
      status: toPresenceStatus(convMember?.status),
      isDisconnected,
      disconnectedAt: voiceMember?.disconnectedAt ?? null,
    };
  });
}

export function toProfileCardMember(participant: ResolvedDMCallParticipant): ProfileCardMember {
  return {
    user_id: participant.userId,
    username: participant.username,
    display_name: participant.rawDisplayName,
    avatar_url: participant.avatarUrl,
    color_scheme: participant.colorScheme,
    role: participant.role,
  };
}
