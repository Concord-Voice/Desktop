/**
 * useWebSocketMessages - All WebSocket message handler subscriptions.
 *
 * Extracted from useWebSocket to isolate message routing from connection management.
 * Registers all `wsService.on(...)` handlers in a single useEffect and cleans up on unmount.
 */

import { useEffect } from 'react';
import { useChatStore } from '../../stores/chat/chatStore';
import {
  inheritReactionSelection,
  refreshReactionSummary,
} from '../../services/messaging/messageReactions';
import {
  isCollectionPagesV1Enabled,
  useClientConfigStore,
} from '../../stores/ui/clientConfigStore';
import {
  MESSAGE_STORAGE_CAPACITY_ERROR,
  type Channel,
  type ChannelGroup,
  type MessageWithStatus,
  type ReactionSummary,
} from '../../types/chat';
import { useChannelStore } from '../../stores/chat/channelStore';
import { useServerStore } from '../../stores/chat/serverStore';
import { useMemberStore } from '../../stores/chat/memberStore';
import { usePermissionStore } from '../../stores/chat/permissionStore';
import { useUserStore } from '../../stores/auth/userStore';
import { useUnreadStore } from '../../stores/chat/unreadStore';
import { getWebSocketService, ConnectionState } from '../../services/messaging/websocketService';
import {
  handleCallInvited,
  handleCallCanceled,
  handleCallDeclined,
  handleCallTimedOut,
} from '../../services/voice/voiceService/callStateMachine';
import { voiceService } from '../../services/voice/voiceService';
import { OPEN_AFTERBURNER_POOL_STATES } from '../../components/Servers/serverBoostCopy';
import {
  ServerRoleSchema,
  type DMExpirationEventPayload,
  type ExpirationEventPayload,
  type PresenceSnapshotPayload,
  type WebSocketEvent,
} from '../../types/ws-events';
import type { ExpirationPolicy } from '../../services/messaging/expirationPolicyApi';
import { e2eeService } from '../../services/e2ee/e2eeService';
import { E2EEKeyUnavailableError, isPendingKeyError } from '../../services/e2ee/e2eeErrors';
import { isEpochAboveCeiling } from '../../services/e2ee/versionedKeyFetchBudget';
import { createPermissionRefresh } from '../../services/system/permissionRefresh';
import { preferencesSyncService } from '../../services/system/preferencesSync';
import { savedGifsSyncService } from '../../services/system/savedGifsSync';
import { friendOrgSyncService } from '../../services/system/friendOrgSync';
import { presenceOverrideSyncService } from '../../services/system/presenceOverrideSync';
import { linkPreviewPolicySyncService } from '../../services/system/linkPreviewPolicySync';
import { apiFetch } from '../../services/system/apiClient';
import {
  evictAuthenticatedMediaUrl,
  invalidateAuthenticatedMediaUrl,
} from '../ui/useAuthenticatedMediaUrl';
import {
  useVoiceStore,
  channelVoiceMemberFromApi,
  VOICE_EVENT_RANK,
  type ApiVoiceParticipant,
  type ChannelVoiceMember,
  type SoftDisconnectPromptState,
  type VoiceEventRank,
  type VoiceParticipant,
} from '../../stores/voice/voiceStore';
import {
  captureAuthLifecycle,
  isSameAuthLifecycle,
} from '../../services/system/postLoginHydrationLifecycle';
import { useConnectionStore } from '../../stores/ui/connectionStore';
import { useDMStore } from '../../stores/chat/dmStore';
import { useFriendStore } from '../../stores/chat/friendStore';
import { useFriendOrgStore } from '../../stores/chat/friendOrgStore';
import { useBillingStore } from '../../stores/auth/billingStore';
import { useSubscriptionStore } from '../../stores/auth/subscriptionStore';
import { useRichPresenceStore, type OtherPresenceByUser } from '../../stores/ui/richPresenceStore';
import { speak as ttsSpeak } from '../../services/system/ttsService';
import { notificationSoundService } from '../../services/system/notificationSoundService';
import {
  isChannelMuted,
  isDMMuted,
  hasChannelMuteOverride,
} from '../../stores/ui/notificationPrefsStore';

/**
 * True if the user has Do Not Disturb on. DND suppresses ALL notification
 * surfacing (badges, sounds, desktop notifications, server-dot marking) —
 * the WebSocket events still arrive and the chat content still updates,
 * the client just doesn't draw attention to anything.
 *
 * Per issue #84, when DND turns off the client backfills unread counts for
 * the active server (the visible one) so the user sees the right state
 * without waiting for new traffic. That refetch is wired in App.tsx via a
 * status-transition effect, not here.
 */
function isDoNotDisturb(): boolean {
  return useMemberStore.getState().selfStatus === 'dnd';
}
import { indexMessage, removeMessage, removeScope } from '../../services/messaging/searchService';
import { unwrapGifEnvelope } from '../../utils/messaging/gifEnvelope';
import { callEventMessage, isLiveCallStatus } from '../../utils/messaging/liveCall';
import { formatMessagePreview } from '../../utils/messaging/messagePreview';
import { summarizeWsServerError } from '../../utils/runtime/wsDiagnostics';
import {
  desktopNotificationService,
  type NotificationType,
} from '../../services/system/desktopNotificationService';

type ChannelMessagePayload = Extract<WebSocketEvent, { type: 'message' }>['data'];
type DMMessagePayload = Extract<WebSocketEvent, { type: 'dm_message' }>['data'];
type ErrorPayload = Extract<WebSocketEvent, { type: 'error' }>['data'];
type UpdateMessage = ReturnType<typeof useChatStore.getState>['updateMessage'];

/** Trailing wait before a role event refetches the member list (Security#71). */
export const MEMBER_REFETCH_DEBOUNCE_MS = 500;

/** TTS helper: speak message if it's in a voice-linked text channel and not from self */
function speakIfVoiceLinked(text: string, channelId: string, senderId: string, senderName: string) {
  const selfId = useUserStore.getState().user?.id;
  if (senderId === selfId) return;
  const ch = useChannelStore.getState().channels.find((c) => c.id === channelId);
  if (!ch?.linked_voice_channel_id) return;
  const voiceActiveId = useVoiceStore.getState().activeChannelId;
  if (voiceActiveId !== ch.linked_voice_channel_id) return;
  ttsSpeak(text, senderName);
}

function notificationPreviewBody(
  content: string,
  gifSlug: string | undefined,
  data: Pick<ChannelMessagePayload | DMMessagePayload, 'attachments'>
): string {
  return formatMessagePreview({
    content,
    gifSlug,
    attachments: data.attachments,
    fallback: '',
  });
}

function shouldSurfaceChannelNotification(data: ChannelMessagePayload, channelId: string): boolean {
  const selfId = useUserStore.getState().user?.id;
  return (
    data.user_id !== selfId &&
    !isChannelMuted(channelId, data.server_id ?? null) &&
    !isDoNotDisturb()
  );
}

function shouldSurfaceDMNotification(data: DMMessagePayload, conversationId: string): boolean {
  const selfId = useUserStore.getState().user?.id;
  return data.user_id !== selfId && !isDMMuted(conversationId) && !isDoNotDisturb();
}

function shouldShowChannelDesktopNotification(
  data: ChannelMessagePayload,
  channelId: string
): boolean {
  const notifType: NotificationType = data.mentioned === true ? 'mention' : 'message';
  const activeChannelId = useChannelStore.getState().activeChannelId;

  return desktopNotificationService.shouldNotify({
    type: notifType,
    isWindowFocused: document.hasFocus(),
    isActiveChannel: channelId === activeChannelId,
  });
}

function viewerReactionSummary(
  summary: ReactionSummary,
  prior: ReactionSummary | undefined,
  actorUserId: string,
  selfId: string | undefined,
  negotiated: boolean
): ReactionSummary {
  const legacyMe = summary.users?.some((user) => user.user_id === selfId);
  // A broadcast's me field belongs to the actor. Another user's change
  // must preserve the viewer's state, even when the event omits users.
  const me = actorUserId === selfId ? (legacyMe ?? summary.me) : (prior?.me ?? legacyMe ?? false);
  const users = negotiated ? undefined : (summary.users ?? prior?.users ?? []);
  const row = { ...summary, users, me };
  if (negotiated && actorUserId !== selfId) inheritReactionSelection(row, prior);
  return row;
}

function buildOtherPresenceFromSnapshot(
  users: PresenceSnapshotPayload['users'],
  selfId: string | undefined
): OtherPresenceByUser {
  const nextRichPresence: OtherPresenceByUser = {};
  for (const user of users ?? []) {
    if (user.user_id === selfId || !user.rich_presence) continue;
    const { server_voice: serverVoice, private_call: privateCall } = user.rich_presence;
    const userPresence: OtherPresenceByUser[string] = {};
    if (serverVoice) userPresence.server_voice = { category: 'server_voice', ...serverVoice };
    if (privateCall) userPresence.private_call = { category: 'private_call', ...privateCall };
    if (Object.keys(userPresence).length > 0) nextRichPresence[user.user_id] = userPresence;
  }
  return nextRichPresence;
}

function applyEnhancedPresenceSnapshot(
  users: NonNullable<PresenceSnapshotPayload['users']>,
  selfId: string | undefined
): void {
  useMemberStore.getState().setPresenceSnapshot(users);

  const selfEntry = selfId ? users.find((u) => u.user_id === selfId) : undefined;
  if (selfEntry) useMemberStore.getState().setSelfStatus(selfEntry.status);

  const dmState = useDMStore.getState();
  const friendState = useFriendStore.getState();
  for (const user of users) {
    dmState.updateParticipantProfile(user.user_id, { status: user.status });
    friendState.updateFriendPresence(user.user_id, user.status);
  }
}

function applyLegacyPresenceSnapshot(
  userIds: NonNullable<PresenceSnapshotPayload['online_user_ids']>,
  selfId: string | undefined
): void {
  useMemberStore.getState().setOnlineUsers(userIds);

  // Legacy snapshots carry no per-user status; presence in the online list
  // promotes a stale offline self, but must not downgrade dnd/invisible.
  if (selfId && userIds.includes(selfId) && useMemberStore.getState().selfStatus === 'offline') {
    useMemberStore.getState().setSelfStatus('online');
  }

  const dmState = useDMStore.getState();
  const friendState = useFriendStore.getState();
  for (const userId of userIds) {
    dmState.updateParticipantProfile(userId, { status: 'online' });
    friendState.updateFriendPresence(userId, 'online');
  }
}

function shouldShowDMDesktopNotification(conversationId: string): boolean {
  return desktopNotificationService.shouldNotify({
    type: 'dm',
    isWindowFocused: document.hasFocus(),
    isActiveChannel: conversationId === useDMStore.getState().activeConversationId,
  });
}

function notifyChannelMessagePreview(
  channelId: string,
  data: ChannelMessagePayload,
  content: string,
  gifSlug: string | undefined,
  shouldNotifyDesktop: boolean
): void {
  if (!shouldNotifyDesktop) return;

  const channelName = useChannelStore.getState().channels.find((c) => c.id === channelId)?.name;
  desktopNotificationService.notify({
    title: `${data.username || 'Unknown'} in #${channelName || 'channel'}`,
    senderDisplayName: data.username || 'Unknown',
    body: notificationPreviewBody(content, gifSlug, data),
    targetType: 'channel',
    targetId: channelId,
    serverId: data.server_id,
    senderId: data.user_id,
  });
}

function notifyDMMessagePreview(
  conversationId: string,
  data: DMMessagePayload,
  content: string,
  gifSlug: string | undefined,
  shouldNotifyDesktop: boolean
): void {
  if (!shouldNotifyDesktop) return;

  desktopNotificationService.notify({
    title: `DM from ${data.display_name || data.username || 'Unknown'}`,
    senderDisplayName: data.display_name || data.username || 'Unknown',
    body: notificationPreviewBody(content, gifSlug, data),
    targetType: 'dm',
    targetId: conversationId,
    senderId: data.user_id,
  });
}

// ── Extracted handlers to reduce cognitive complexity ─────────────────────

/** Lookup table for voice participant state updates (avoids nested switch). */
const VOICE_PARTICIPANT_UPDATES: Record<string, Record<string, boolean>> = {
  muted: { isMuted: true },
  unmuted: { isMuted: false },
  video_on: { isVideoOn: true },
  video_off: { isVideoOn: false },
  screen_on: { isScreenSharing: true },
  screen_off: { isScreenSharing: false },
  server_muted: { serverMuted: true },
  server_unmuted: { serverMuted: false },
  server_deafened: { serverDeafened: true, serverMuted: true },
  server_undeafened: { serverDeafened: false, serverMuted: false },
};

/** Returns true if a voice-linked text channel notification should be suppressed. */
function shouldSuppressLinkedTextNotification(channelId: string): boolean {
  const channel = useChannelStore.getState().channels.find((c) => c.id === channelId);
  if (!channel?.linked_voice_channel_id) return false;
  return useVoiceStore.getState().activeChannelId !== channel.linked_voice_channel_id;
}

/**
 * Mark a server and optionally its mention state as having unreads.
 *
 * `precise` records whether this mark was mute-resolved. Pass true ONLY when a
 * concrete channel gated the mark via `isChannelMuted` in `handleUnreadNotify`
 * (channel-wins resolution ran, so it already means "has an unmuted unread").
 * A `channel_id`-less `unread_notify` has had NO mute resolution — the guard at
 * the top of `handleUnreadNotify` is skipped when `channelId` is falsy — so it
 * must stay approximate and let ServerBar's server-level `!isMuted` gate apply.
 * Marking such a notify precise would light the dot on a server the user muted
 * at the server level (regression of the #84 / epic #1029 mute contract).
 *
 * `channelWins` records that the gating channel had its own mute override, so a
 * background server's precise mark survives a later server mute (the demote
 * sweep in useServerChannelSubscriptions skips channel-wins servers).
 */
function markServerUnreadWithMention(
  serverId: string,
  isMentioned: boolean,
  precise: boolean,
  channelWins = false
): void {
  const unreadStore = useUnreadStore.getState();
  unreadStore.markServerUnread(serverId, precise, channelWins);
  if (isMentioned) unreadStore.markServerMention(serverId);
}

/**
 * Route an unread notify for a server that is NOT the currently active one.
 *
 * Extracted from handleUnreadNotify so that function stays under the cognitive
 * complexity ceiling (typescript:S3776). The branch carries its own meaning —
 * "this server is in the background" — which the flat form hid.
 */
function applyBackgroundServerUnread(
  serverId: string,
  channelId: string | undefined,
  isMentioned: boolean
): void {
  // A late notify for a server the user has left: nothing could clear its dot. An
  // empty list is not loaded yet, so it proves nothing.
  const { servers } = useServerStore.getState();
  if (servers.length > 0 && !servers.some((server) => server.id === serverId)) return;
  // Precise only when a concrete channel gated the mark in the caller (that
  // `isChannelMuted` guard runs solely for a present `channelId`). A
  // `channel_id`-less notify has had no mute resolution, so keep it
  // approximate and let ServerBar's server-level `!isMuted` gate suppress
  // muted servers.
  //
  // channelWins: when that concrete channel carries its own mute override, the
  // not-muted verdict came from the channel-wins branch (not the server
  // fallback), so this precise mark must outlive a later server mute; the
  // background demote sweep leaves channel-wins servers alone.
  const channelWins = channelId ? hasChannelMuteOverride(channelId) : false;
  // This path never reaches incrementUnread — which is exactly why
  // unreadCounts is active-server-only. The cross-server map has to be
  // maintained here or a background server's unread never counts (#2403).
  if (channelId) useUnreadStore.getState().bumpChannelUnread(channelId, serverId);
  markServerUnreadWithMention(serverId, isMentioned, Boolean(channelId), channelWins);
}

/**
 * Route an unread notify for a channel on the ACTIVE server. Extracted from
 * handleUnreadNotify alongside applyBackgroundServerUnread, and for the same
 * reason.
 */
function applyActiveChannelUnread(
  channelId: string,
  serverId: string | undefined,
  isMentioned: boolean
): void {
  const activeChannelId = useChannelStore.getState().activeChannelId;
  if (channelId === activeChannelId) return;

  useUnreadStore.getState().incrementUnread(channelId);
  if (serverId) useUnreadStore.getState().bumpChannelUnread(channelId, serverId);
  if (isMentioned) useUnreadStore.getState().incrementMention(channelId);
  // `channelId` is guaranteed present here (the caller returns without it), so
  // the mute resolution ran — this mark is precise.
  if (serverId) markServerUnreadWithMention(serverId, isMentioned, true);

  // Notification sound for unfocused-channel messages
  if (isMentioned) {
    notificationSoundService.play('mention');
  } else {
    notificationSoundService.play('message');
  }
}

/** Handle unread notification from server subscription. */
function handleUnreadNotify(msg: Extract<WebSocketEvent, { type: 'unread_notify' }>): void {
  const { data } = msg;
  // Schema (UnreadNotifySchema) already narrows both to `string | undefined`;
  // no `as` cast needed. See internal-reference § WebSocket payload validation.
  const channelId = data.channel_id;
  const serverId = data.server_id;

  if (channelId && shouldSuppressLinkedTextNotification(channelId)) return;

  // DND check: when Do Not Disturb is on, drop every notification side
  // effect outright. Sits BEFORE the mute check because DND is the
  // broader-stroke override — it doesn't matter what the user's per-target
  // prefs are when they've explicitly asked for quiet.
  if (isDoNotDisturb()) return;

  // Mute check: a muted channel (or its parent server, when the channel has
  // no explicit override) must NOT increment unread counters, mark the
  // server as having unread, OR play a sound. The resolution order lives in
  // isChannelMuted — channel pref wins outright, server pref is the
  // fallback. Bail at the top so every downstream side-effect is skipped.
  if (channelId && isChannelMuted(channelId, serverId ?? null)) return;

  const isMentioned = data.mentioned === true;
  const activeServerId = useServerStore.getState().activeServerId;

  if (serverId && serverId !== activeServerId) {
    applyBackgroundServerUnread(serverId, channelId, isMentioned);
    return;
  }

  if (!channelId) return;
  applyActiveChannelUnread(channelId, serverId, isMentioned);
}

/** Context bag for voice membership change handling — reduces parameter count. */
interface VoiceMembershipContext {
  channelId: string;
  action: string;
  userId: string | undefined;
  data: Extract<WebSocketEvent, { type: 'voice_state_update' }>['data'];
  localUserId: string | undefined;
  isLocalUserInChannel: boolean;
  voiceStore: ReturnType<typeof useVoiceStore.getState>;
}

/** Map a voice lifecycle action to its monotonic tie-breaking rank, or null for non-lifecycle actions. */
function voiceLifecycleRank(action: string): VoiceEventRank | null {
  if (action === 'joined') return VOICE_EVENT_RANK.joined;
  if (action === 'soft_disconnected') return VOICE_EVENT_RANK.soft_disconnected;
  if (action === 'left') return VOICE_EVENT_RANK.left;
  return null;
}

/**
 * Fence a voice lifecycle delta against the per-(scope, user) `(event_ts_us, rank)` cursor.
 * Returns false if the delta is stale and should be dropped without store mutation or sound.
 */
function acceptAndRecordVoiceCursor(
  voiceStore: ReturnType<typeof useVoiceStore.getState>,
  scopeId: string,
  action: string,
  userId: string | undefined,
  eventTsUs: number | undefined
): boolean {
  const rank = voiceLifecycleRank(action);
  if (rank === null || !userId || typeof eventTsUs !== 'number') return true;
  if (!voiceStore.shouldAcceptVoiceEvent(scopeId, userId, eventTsUs, rank)) return false;
  voiceStore.recordVoiceEventCursor(scopeId, userId, eventTsUs, rank);
  return true;
}

/** Play join/leave notification sound when a remote user enters or exits the local channel. */
function playVoicePresenceSound(
  action: string,
  userId: string | undefined,
  localUserId: string | undefined,
  isLocalUserInChannel: boolean
): void {
  if (!isLocalUserInChannel || !userId || userId === localUserId) return;
  notificationSoundService.play(action === 'joined' ? 'user-join' : 'user-leave');
}

function matchesSoftDisconnectPrompt(
  prompt: SoftDisconnectPromptState,
  scope: 'server_channel' | 'dm_call',
  scopeId: string
): boolean {
  if (prompt.scope !== scope) return false;
  return prompt.scope === 'server_channel'
    ? prompt.channelId === scopeId
    : prompt.conversationId === scopeId;
}

/**
 * Clear soft-disconnect prompt when the local user joins/leaves/empties the slot.
 * Preserves the prompt on matching `joined` while `mode === 'rejoining'` so
 * `executeSoftDisconnectRejoin` can finish `joinChannel`, announce cold-start muted
 * rejoin, or transition to `mode: 'error'` on post-join setup failure (D-3).
 */
function clearPromptForVoiceLifecycleEvent(
  voiceStore: ReturnType<typeof useVoiceStore.getState>,
  scope: 'server_channel' | 'dm_call',
  scopeId: string,
  action: string,
  userId: string | undefined,
  localUserId: string | undefined
): void {
  const prompt = voiceStore.softDisconnectPrompt;
  if (!prompt) return;

  const isSameScope = matchesSoftDisconnectPrompt(prompt, scope, scopeId);
  const isSelf = userId !== undefined && userId === localUserId;

  if (isSelf && action === 'joined') {
    if (isSameScope && prompt.mode === 'rejoining') return;
    voiceStore.clearSoftDisconnectPrompt();
    return;
  }

  if (isSameScope && (action === 'room_empty' || (isSelf && action === 'left'))) {
    voiceStore.clearSoftDisconnectPrompt();
  }
}

/** Clear matching soft-disconnect prompt on multi-device joined/left or room_empty. */
function clearPromptForServerChannelEvent(
  voiceStore: ReturnType<typeof useVoiceStore.getState>,
  channelId: string,
  action: string,
  userId: string | undefined,
  localUserId: string | undefined
): void {
  clearPromptForVoiceLifecycleEvent(
    voiceStore,
    'server_channel',
    channelId,
    action,
    userId,
    localUserId
  );
}

/** Build a partial `VoiceParticipant` patch when a soft-disconnected or active peer joins/reclaims. */
function buildReconnectedParticipantPatch(data: {
  avatar_url?: string | null;
  is_muted?: boolean;
  is_deafened?: boolean;
  server_muted?: boolean;
  server_deafened?: boolean;
  event_ts_us?: number;
}): Partial<VoiceParticipant> {
  const patch: Partial<VoiceParticipant> = {
    connectionState: 'connected',
    disconnectedAt: null,
    disconnectExpiresAt: null,
  };
  if (data.avatar_url !== undefined) patch.avatarUrl = data.avatar_url ?? undefined;
  if (data.is_muted !== undefined) patch.isMuted = data.is_muted;
  if (data.is_deafened !== undefined) patch.isDeafened = data.is_deafened;
  if (data.server_muted !== undefined) patch.serverMuted = data.server_muted;
  if (data.server_deafened !== undefined) patch.serverDeafened = data.server_deafened;
  if (data.event_ts_us !== undefined) patch.eventTsUs = data.event_ts_us;
  return patch;
}

/** Build a connected `ChannelVoiceMember` entry for a server-channel `joined` delta. */
function buildJoinedChannelVoiceMember(
  userId: string,
  data: VoiceMembershipContext['data'],
  existingMember: ChannelVoiceMember | undefined
): ChannelVoiceMember {
  return {
    userId,
    // Use `||` (not `??`) so empty strings fall back cleanly (PR #1184 review).
    username: data.username || existingMember?.username || 'Unknown',
    displayName: data.display_name ?? existingMember?.displayName,
    avatarUrl:
      data.avatar_url !== undefined ? (data.avatar_url ?? undefined) : existingMember?.avatarUrl,
    isMuted: data.is_muted ?? existingMember?.isMuted ?? false,
    isDeafened: data.is_deafened ?? existingMember?.isDeafened ?? false,
    serverMuted: data.server_muted ?? existingMember?.serverMuted ?? false,
    serverDeafened: data.server_deafened ?? existingMember?.serverDeafened ?? false,
    connectionState: 'connected',
    disconnectedAt: null,
    disconnectExpiresAt: null,
    eventTsUs: data.event_ts_us,
  };
}

/** Handle server-channel `joined` action with enriched fields & reclaim chime suppression. */
function handleServerVoiceJoined(ctx: VoiceMembershipContext): void {
  const { channelId, userId, data, voiceStore, isLocalUserInChannel, localUserId } = ctx;
  if (!userId) return;

  const existingMember = voiceStore.channelVoiceMembers[channelId]?.find(
    (m) => m.userId === userId
  );
  const existingParticipant = isLocalUserInChannel ? voiceStore.participants[userId] : undefined;
  const wasSoftDisconnected =
    existingMember?.connectionState === 'soft_disconnected' ||
    existingParticipant?.connectionState === 'soft_disconnected';

  const member = buildJoinedChannelVoiceMember(userId, data, existingMember);

  if (existingMember) {
    voiceStore.updateChannelVoiceMember(channelId, userId, member);
  } else {
    voiceStore.addChannelVoiceMember(channelId, member);
  }

  if (existingParticipant) {
    voiceStore.updateParticipant(userId, buildReconnectedParticipantPatch(data));
  }

  const suppressJoinSound = data.reclaimed === true || wasSoftDisconnected;
  if (!suppressJoinSound) {
    playVoicePresenceSound('joined', userId, localUserId, isLocalUserInChannel);
  }

  // A username-less legacy event needs the established whole-channel refresh.
  if (!data.username) {
    void fetchLegacyChannelVoiceParticipants(channelId);
  } else if (data.connection_state === undefined) {
    const expectedMember = useVoiceStore
      .getState()
      .channelVoiceMembers[channelId]?.find((channelMember) => channelMember.userId === userId);
    if (expectedMember) {
      void fetchLegacyChannelVoiceParticipants(channelId, expectedMember);
    }
  }
}

/** Handle server-channel `soft_disconnected` action (no chime). */
function handleServerVoiceSoftDisconnected(ctx: VoiceMembershipContext): void {
  const { channelId, userId, data, voiceStore } = ctx;
  if (!userId) return;

  const disconnectedAt = data.disconnected_at ?? null;
  const disconnectExpiresAt = data.disconnect_expires_at ?? null;
  const existingMember = voiceStore.channelVoiceMembers[channelId]?.find(
    (m) => m.userId === userId
  );

  if (!existingMember && data.username) {
    voiceStore.addChannelVoiceMember(channelId, {
      userId,
      username: data.username,
      displayName: data.display_name ?? undefined,
      avatarUrl: data.avatar_url ?? undefined,
      isMuted: data.is_muted ?? false,
      isDeafened: data.is_deafened ?? false,
      serverMuted: data.server_muted ?? false,
      serverDeafened: data.server_deafened ?? false,
      connectionState: 'soft_disconnected',
      disconnectedAt,
      disconnectExpiresAt,
      eventTsUs: data.event_ts_us,
    });
  }

  voiceStore.markParticipantSoftDisconnected(
    channelId,
    userId,
    disconnectedAt,
    disconnectExpiresAt,
    false
  );
}

/** Handle joined/soft_disconnected/left/room_empty — sidebar member list + sounds. */
function handleVoiceMembershipChange(ctx: VoiceMembershipContext): void {
  const { action, channelId, userId, voiceStore, isLocalUserInChannel, localUserId } = ctx;

  if (action === 'joined') {
    handleServerVoiceJoined(ctx);
  } else if (action === 'soft_disconnected') {
    handleServerVoiceSoftDisconnected(ctx);
  } else if (action === 'left' && userId) {
    const wasMember = voiceStore.channelVoiceMembers[channelId]?.some(
      (member) => member.userId === userId
    );
    voiceStore.removeChannelVoiceMember(channelId, userId);
    if (
      isLocalUserInChannel &&
      voiceStore.participants[userId]?.connectionState === 'soft_disconnected'
    ) {
      voiceStore.removeParticipant(userId);
    }
    if (wasMember) {
      playVoicePresenceSound(action, userId, localUserId, isLocalUserInChannel);
    }
  } else if (action === 'room_empty') {
    voiceStore.setChannelVoiceMembers(channelId, []);
  }

  clearPromptForServerChannelEvent(voiceStore, channelId, action, userId, localUserId);
}

/** Enforcement actions: server_muted / server_unmuted / server_deafened / server_undeafened. */
const ENFORCEMENT_ACTIONS = new Set([
  'server_muted',
  'server_unmuted',
  'server_deafened',
  'server_undeafened',
]);

/** Toast messages for enforcement actions targeting the local user. */
const ENFORCEMENT_TOAST_MESSAGES: Record<string, string> = {
  server_muted: 'You have been server-muted by a moderator',
  server_unmuted: 'A moderator has removed your server mute',
  server_deafened: 'You have been server-deafened by a moderator',
  server_undeafened: 'A moderator has removed your server deafen',
};

/** Handle server mute/deafen enforcement — update sidebar member + notify local user. */
function handleVoiceEnforcementAction(
  action: string,
  channelId: string,
  userId: string,
  localUserId: string | undefined,
  voiceStore: ReturnType<typeof useVoiceStore.getState>
): void {
  const update = VOICE_PARTICIPANT_UPDATES[action];
  if (update) {
    voiceStore.updateChannelVoiceMember(channelId, userId, update);
  }

  // Toast notification when local user is targeted
  if (userId === localUserId) {
    const message = ENFORCEMENT_TOAST_MESSAGES[action];
    if (message) {
      console.debug('[Voice]', message);
    }
  }
}

/** Update detailed participants when the active channel matches — extracted for complexity. */
function updateActiveParticipant(
  voiceStore: ReturnType<typeof useVoiceStore.getState>,
  channelId: string,
  action: string,
  userId: string | undefined
): void {
  if (voiceStore.activeChannelId !== channelId || !userId) return;
  const update = VOICE_PARTICIPANT_UPDATES[action];
  if (update) voiceStore.updateParticipant(userId, update);
}

/** Handle voice state updates — sidebar members + active participants. */
function handleVoiceStateUpdate(
  msg: Extract<WebSocketEvent, { type: 'voice_state_update' }>
): void {
  const { data } = msg;
  const channelId = data.channel_id;
  const action = data.action;
  const userId = data.user_id;
  const voiceStore = useVoiceStore.getState();

  if (!acceptAndRecordVoiceCursor(voiceStore, channelId, action, userId, data.event_ts_us)) {
    return;
  }

  if (data.server_id) {
    voiceStore.recordChannelServer(channelId, data.server_id);
  }

  const localUserId = useUserStore.getState().user?.id;

  // Update channel voice members (sidebar display)
  handleVoiceMembershipChange({
    action,
    channelId,
    userId,
    data,
    localUserId,
    isLocalUserInChannel: voiceStore.activeChannelId === channelId,
    voiceStore,
  });

  // Update detailed participants for the active channel
  updateActiveParticipant(voiceStore, channelId, action, userId);

  // Update sidebar voice members for enforcement changes
  if (ENFORCEMENT_ACTIONS.has(action) && userId) {
    handleVoiceEnforcementAction(action, channelId, userId, localUserId, voiceStore);
  }
}

/**
 * Handle a directed `voice_move` signal (#487 Scope B). The server has already
 * granted any temporary SBAC override on the destination channel BEFORE
 * sending this signal (grant-before-signal ordering), so the client is clear
 * to leave its current voice channel and join the target. The cooperative
 * leave+rejoin (D2) lets the existing AuthorizeJoin / Socket.IO / produce-
 * consume flow handle the actual media transition.
 *
 * The move is one `joinChannel` call, and that join leaves the active channel itself, keeping
 * the user's mute and deafen. Do not leave first. A leave here would close the session of a
 * join still in flight, which `joinChannel` refuses instead, and a Leave the user presses
 * during the move could not cancel it.
 */
function handleVoiceMove(msg: Extract<WebSocketEvent, { type: 'voice_move' }>): void {
  const { user_id: userId, from_channel_id: fromChannelId, to_channel_id: toChannelId } = msg.data;
  const currentUserId = useUserStore.getState().user?.id;
  const { activeChannelId, connectionState } = useVoiceStore.getState();

  // Require the move to target this signed-in user in their current live call.
  if (
    !currentUserId ||
    userId !== currentUserId ||
    !activeChannelId ||
    activeChannelId !== fromChannelId ||
    connectionState === 'disconnected' ||
    voiceService.isLeaving()
  ) {
    return;
  }

  // Errors are logged, not thrown: a failed move must not crash the WS dispatch loop.
  voiceService.joinChannel(toChannelId).catch((err: unknown) => {
    // Inline the message so the last console.error arg is not a bare
    // identifier (no-restricted-syntax raw-err guard, observability.md).
    console.error(
      '[WebSocket] voice_move handling failed:',
      err instanceof Error ? err.message : 'voice_move_failed'
    );
  });
}

/**
 * Handle a directed `channel_access_revoked` signal (#487 P4). A temporary
 * channel grant the user held was revoked server-side. Converge the client
 * to the post-revoke state: drop the channel from the sidebar, purge its
 * cached messages, invalidate the cached E2EE channel key (the server rotates
 * the CSK so post-visit traffic is undecryptable), and leave voice if the
 * user is currently connected to that channel.
 */
function handleChannelAccessRevoked(
  msg: Extract<WebSocketEvent, { type: 'channel_access_revoked' }>
): void {
  const { channel_id: channelId } = msg.data;

  // removeChannel also fences pending E2EE generations before purging the
  // search scope. All payload fields are schema-required here.
  useChannelStore.getState().removeChannel(channelId);

  // Purge cached messages for the now-inaccessible channel.
  useChatStore.getState().clearMessages(channelId);

  // Prune channel voice roster, event cursor, channel-server index, and matching soft-disconnect prompt.
  useVoiceStore.getState().pruneChannelVoiceState(channelId);

  // If currently in this channel's voice, leave it (the server also
  // force-disconnects the live peer via voice.enforce.disconnect; this is the
  // client-side convergence so local state isn't stranded).
  if (useVoiceStore.getState().activeChannelId === channelId) {
    voiceService.leaveRevokedChannel().catch((err: unknown) => {
      // Inline message — see voice_move handler note re no-restricted-syntax.
      console.error(
        '[WebSocket] channel_access_revoked leave failed:',
        err instanceof Error ? err.message : 'leave_on_revoke_failed'
      );
    });
  }
}

function legacyParticipantRank(participant: ApiVoiceParticipant): VoiceEventRank {
  return participant.connection_state === 'soft_disconnected' || participant.disconnected_at
    ? VOICE_EVENT_RANK.soft_disconnected
    : VOICE_EVENT_RANK.joined;
}

function shouldAcceptLegacyParticipant(
  voiceStore: ReturnType<typeof useVoiceStore.getState>,
  channelId: string,
  participant: ApiVoiceParticipant
): boolean {
  const existingCursor = voiceStore.voiceEventCursor[channelId]?.[participant.user_id];
  if (typeof participant.event_ts_us !== 'number') {
    return existingCursor?.rank !== VOICE_EVENT_RANK.left;
  }
  const rank = legacyParticipantRank(participant);
  if (
    voiceStore.shouldAcceptVoiceEvent(channelId, participant.user_id, participant.event_ts_us, rank)
  ) {
    return true;
  }
  return (
    existingCursor !== undefined &&
    existingCursor.rank !== VOICE_EVENT_RANK.left &&
    existingCursor.tsUs === participant.event_ts_us &&
    rank >= existingCursor.rank
  );
}

function preserveAbsentNewerLiveMembers(
  voiceStore: ReturnType<typeof useVoiceStore.getState>,
  channelId: string,
  existingById: Map<string, ChannelVoiceMember>,
  restIds: Set<string>,
  maxRestTsUs: number,
  merged: Map<string, ChannelVoiceMember>
): void {
  const channelCursors = voiceStore.voiceEventCursor[channelId];
  if (!channelCursors) return;
  for (const [userId, existingMember] of existingById) {
    if (restIds.has(userId)) continue;
    const cursor = channelCursors[userId];
    if (cursor && cursor.rank !== VOICE_EVENT_RANK.left && cursor.tsUs > maxRestTsUs) {
      merged.set(userId, existingMember);
    }
  }
}

function mergeLegacyChannelVoiceMembers(
  voiceStore: ReturnType<typeof useVoiceStore.getState>,
  channelId: string,
  raw: ApiVoiceParticipant[]
): ChannelVoiceMember[] {
  const existingById = new Map(
    (voiceStore.channelVoiceMembers[channelId] ?? []).map((member) => [member.userId, member])
  );
  const merged = new Map<string, ChannelVoiceMember>();
  const restIds = new Set<string>();
  let maxRestTsUs = 0;

  for (const participant of raw) {
    restIds.add(participant.user_id);
    if (typeof participant.event_ts_us === 'number' && participant.event_ts_us > maxRestTsUs) {
      maxRestTsUs = participant.event_ts_us;
    }
    if (shouldAcceptLegacyParticipant(voiceStore, channelId, participant)) {
      merged.set(participant.user_id, channelVoiceMemberFromApi(participant));
      continue;
    }
    const existingCursor = voiceStore.voiceEventCursor[channelId]?.[participant.user_id];
    const existingMember = existingById.get(participant.user_id);
    if (existingMember && existingCursor && existingCursor.rank !== VOICE_EVENT_RANK.left) {
      merged.set(participant.user_id, existingMember);
    }
  }

  preserveAbsentNewerLiveMembers(voiceStore, channelId, existingById, restIds, maxRestTsUs, merged);
  return Array.from(merged.values());
}

function resolveChannelServerId(
  voiceStore: ReturnType<typeof useVoiceStore.getState>,
  channelId: string
): string | undefined {
  return (
    voiceStore.channelServerById[channelId] ??
    useChannelStore.getState().channels.find((c) => c.id === channelId)?.server_id
  );
}

function wasChannelPrunedDuringLegacyFetch(
  voiceStore: ReturnType<typeof useVoiceStore.getState>,
  channelId: string,
  startServerId: string | undefined,
  startChannelPruneGen: number,
  startServerPruneGen: number
): boolean {
  if ((voiceStore.voicePruneGenerationByChannel[channelId] ?? 0) !== startChannelPruneGen) {
    return true;
  }
  const serverId = startServerId ?? resolveChannelServerId(voiceStore, channelId);
  if (!serverId) return false;
  return (voiceStore.voicePruneGenerationByServer[serverId] ?? 0) !== startServerPruneGen;
}

/**
 * Single-channel REST fallback invoked ONLY when a legacy server emits `joined`
 * without `username` or `connection_state`. Named sparse events merge only their
 * still-current member. Username-less events retain whole-channel reconciliation.
 * Both paths are fenced on `authGeneration`, `hasVoiceRosterSnapshot`,
 * per-channel/per-server prune generations, and `(event_ts_us, rank)` without
 * ever falling back to client wall-clock time so skewed clocks, revocations, or
 * authoritative snapshots cannot be clobbered by a delayed REST response while
 * unrelated channel/DM prunes do not abort this fetch (D-1, D-8, LOW 1, DS-3).
 */
async function fetchLegacyChannelVoiceParticipants(
  channelId: string,
  expectedNamedMember?: ChannelVoiceMember
): Promise<void> {
  const startVoiceState = useVoiceStore.getState();
  if (startVoiceState.hasVoiceRosterSnapshot) return;
  const authSnapshot = captureAuthLifecycle();
  const startServerId = resolveChannelServerId(startVoiceState, channelId);
  const startChannelPruneGen = startVoiceState.voicePruneGenerationByChannel[channelId] ?? 0;
  const startServerPruneGen = startServerId
    ? (startVoiceState.voicePruneGenerationByServer[startServerId] ?? 0)
    : 0;
  try {
    const res = await apiFetch(`/api/v1/channels/${channelId}/voice/participants`);
    if (!res.ok || !isSameAuthLifecycle(authSnapshot)) return;
    const json = (await res.json()) as { participants?: ApiVoiceParticipant[] };
    if (!isSameAuthLifecycle(authSnapshot)) return;
    const voiceStore = useVoiceStore.getState();
    if (
      voiceStore.hasVoiceRosterSnapshot ||
      wasChannelPrunedDuringLegacyFetch(
        voiceStore,
        channelId,
        startServerId,
        startChannelPruneGen,
        startServerPruneGen
      )
    ) {
      return;
    }
    const raw = json.participants || [];
    if (expectedNamedMember) {
      const currentMember = voiceStore.channelVoiceMembers[channelId]?.find(
        (member) => member.userId === expectedNamedMember.userId
      );
      if (currentMember !== expectedNamedMember) return;
      const participant = raw.find((member) => member.user_id === expectedNamedMember.userId);
      if (!participant || !shouldAcceptLegacyParticipant(voiceStore, channelId, participant))
        return;
      voiceStore.updateChannelVoiceMember(
        channelId,
        expectedNamedMember.userId,
        channelVoiceMemberFromApi(participant)
      );
      return;
    }
    const members = mergeLegacyChannelVoiceMembers(voiceStore, channelId, raw);
    voiceStore.setChannelVoiceMembers(channelId, members);
  } catch {
    /* non-critical */
  }
}

interface DecryptedMessageContent {
  content: string;
  gif_slug?: string;
  key_version?: number;
  decryptFailed: boolean;
  pendingKeys: boolean;
}

interface MessageContentOperationOwner {
  active: boolean;
  nextToken: number;
  latestOperations: Map<string, number>;
}

const MESSAGE_CONTENT_OPERATION_KINDS = ['message-content', 'reply-decrypt'] as const;
type MessageContentOperationKind = (typeof MESSAGE_CONTENT_OPERATION_KINDS)[number];

interface MessageContentOperation {
  owner: MessageContentOperationOwner;
  messageKey: string;
  token: number;
}

function findStoredMessage(scopeId: string, messageId: string): MessageWithStatus | undefined {
  return useChatStore
    .getState()
    .messagesByChannel.get(scopeId)
    ?.find((message) => message.id === messageId);
}

function isEditableUserMessage(message: MessageWithStatus | undefined): boolean {
  return message !== undefined && (!message.type || message.type === 'user');
}

function createMessageContentOperationOwner(): MessageContentOperationOwner {
  return { active: true, nextToken: 0, latestOperations: new Map() };
}

function messageContentOperationKey(
  channelId: string,
  messageId: string,
  kind: MessageContentOperationKind
): string {
  return `${channelId}\u0000${messageId}\u0000${kind}`;
}

function messageContentPlaceholderKey(channelId: string, messageId: string): string {
  return `${channelId}\u0000${messageId}`;
}

function beginMessageContentOperation(
  owner: MessageContentOperationOwner,
  channelId: string,
  messageId: string,
  kind: MessageContentOperationKind
): MessageContentOperation {
  const messageKey = messageContentOperationKey(channelId, messageId, kind);
  const token = ++owner.nextToken;
  owner.latestOperations.set(messageKey, token);
  return { owner, messageKey, token };
}

function invalidateMessageContentOperation(
  owner: MessageContentOperationOwner,
  channelId: string,
  messageId: string
): void {
  for (const kind of MESSAGE_CONTENT_OPERATION_KINDS) {
    owner.latestOperations.delete(messageContentOperationKey(channelId, messageId, kind));
  }
}

/**
 * Invalidate every in-flight message-content operation for a whole scope.
 *
 * A purge deletes an unbounded set of messages and the event carries no IDs, so
 * the per-message invalidator cannot be used. Keys are
 * `${channelId}\u0000${messageId}\u0000${kind}`, and the NUL separator cannot
 * appear in a UUID, so a prefix match is exact.
 *
 * This is the #1741 content-invariant lane: a live deletion must never be
 * restorable by a decrypt continuation that started before the purge landed.
 */
function invalidateMessageContentOperationsForScope(
  owner: MessageContentOperationOwner,
  scopeId: string
): void {
  const prefix = `${scopeId}\u0000`;
  for (const key of owner.latestOperations.keys()) {
    if (key.startsWith(prefix)) {
      owner.latestOperations.delete(key);
    }
  }
}

function deactivateMessageContentOperationOwner(owner: MessageContentOperationOwner): void {
  owner.active = false;
  owner.latestOperations.clear();
}

function claimMessageContentOperation(operation?: MessageContentOperation): boolean {
  if (!operation) return true;
  if (!operation.owner.active) return false;
  if (operation.owner.latestOperations.get(operation.messageKey) !== operation.token) return false;
  operation.owner.latestOperations.delete(operation.messageKey);
  return true;
}

interface DecryptAndStoreMessageContentOptions {
  channelId: string;
  messageId: string;
  ciphertext: string;
  keyVersion: number | undefined;
  storeContent: (content: DecryptedMessageContent) => boolean;
  operation?: MessageContentOperation;
  onPlaintext?: (text: string, gifSlug?: string) => void;
  onDecryptFailed?: () => void;
  onSettled?: () => void;
}

function decryptAndStoreMessageContent({
  channelId,
  messageId,
  ciphertext,
  keyVersion,
  storeContent,
  operation,
  onPlaintext,
  onDecryptFailed,
  onSettled,
}: DecryptAndStoreMessageContentOptions): void {
  if (!e2eeService.isInitialized) {
    if (!claimMessageContentOperation(operation)) return;
    onSettled?.();
    if (
      !storeContent({
        content: '',
        gif_slug: undefined,
        key_version: keyVersion,
        decryptFailed: true,
        pendingKeys: false,
      })
    ) {
      removeMessage(messageId);
      return;
    }
    removeMessage(messageId);
    onDecryptFailed?.();
    return;
  }

  // Decrypt with the epoch the row is labelled with; 1 is not "current".
  const knownEpoch = e2eeService.getHighestSeenKeyVersion?.(channelId) ?? 0;
  let decryptPromise: Promise<string>;
  if (keyVersion && isEpochAboveCeiling(keyVersion, knownEpoch)) {
    decryptPromise = Promise.reject(new E2EEKeyUnavailableError('NO_KEY_YET', false));
  } else if (keyVersion) {
    decryptPromise = e2eeService.decryptForChannelWithVersion(channelId, ciphertext, keyVersion);
  } else {
    decryptPromise = e2eeService.decryptForChannel(channelId, ciphertext);
  }

  decryptPromise
    .then((plaintext) => {
      if (!claimMessageContentOperation(operation)) return;
      onSettled?.();
      // E2EE GIF messages are encrypted as JSON: {"text":"...","gif_slug":"..."}
      const { text: content, gifSlug } = unwrapGifEnvelope(plaintext);
      if (
        !storeContent({
          content,
          gif_slug: gifSlug,
          key_version: keyVersion,
          decryptFailed: false,
          pendingKeys: false,
        })
      ) {
        removeMessage(messageId);
        return;
      }
      // Passively index decrypted content for search
      if (content) {
        indexMessage(messageId, content, channelId);
      } else {
        removeMessage(messageId);
      }
      onPlaintext?.(content, gifSlug);
    })
    .catch((err) => {
      if (!claimMessageContentOperation(operation)) return;
      onSettled?.();
      const isPending = isPendingKeyError(err);
      if (
        !storeContent({
          content: '',
          gif_slug: undefined,
          key_version: keyVersion,
          decryptFailed: !isPending,
          pendingKeys: isPending,
        })
      ) {
        removeMessage(messageId);
        return;
      }
      removeMessage(messageId);
      onDecryptFailed?.();
    });
}

type DMCallSoundState = { backgroundRingtoneConversationId: string | null };

interface DMCallSoundContext {
  conversationId: string;
  userId: string | undefined;
  soundState: DMCallSoundState;
  voiceState: ReturnType<typeof useVoiceStore.getState>;
  isInThisCall: boolean;
  isMatchingCall: boolean;
  ownsBackgroundRingtone: boolean;
  ownsAudibleBackgroundRingtone: boolean;
}

function handleJoinedDMCallSound(context: DMCallSoundContext): void {
  const { conversationId, soundState, voiceState, isInThisCall } = context;
  if (isInThisCall) {
    // Other party answered our call — stop ringback, play connected.
    notificationSoundService.stopAllLoops();
    notificationSoundService.play('call-connected');
    soundState.backgroundRingtoneConversationId = null;
    return;
  }
  if (voiceState.callState.kind !== 'idle') return;

  // Only ring for the initial join. This runs before applyDMVoiceState, so a
  // non-empty roster means the group call was already active.
  const alreadyActive = (voiceState.activeDMCalls[conversationId]?.participantIds.length ?? 0) > 0;
  if (alreadyActive || soundState.backgroundRingtoneConversationId !== null) return;
  soundState.backgroundRingtoneConversationId = conversationId;
  notificationSoundService.playLoop('call-ringing');
}

function handleLeftDMCallSound(context: DMCallSoundContext): void {
  const {
    conversationId,
    userId,
    soundState,
    voiceState,
    isMatchingCall,
    ownsBackgroundRingtone,
    ownsAudibleBackgroundRingtone,
  } = context;
  // This handler runs before applyDMVoiceState mutates the roster. A member
  // leaving a group call is not terminal while anyone else remains.
  const participantIds = voiceState.activeDMCalls[conversationId]?.participantIds ?? [];
  const hasRemainingParticipant =
    userId !== undefined && participantIds.some((participantId) => participantId !== userId);
  if (hasRemainingParticipant) return;

  if (
    (isMatchingCall || ownsAudibleBackgroundRingtone) &&
    notificationSoundService.isLooping('call-ringing')
  ) {
    notificationSoundService.stopLoop('call-ringing');
    notificationSoundService.play('call-declined');
  }
  if (ownsBackgroundRingtone) soundState.backgroundRingtoneConversationId = null;
}

function handleEmptyDMCallSound(context: DMCallSoundContext): void {
  const { soundState, isMatchingCall, ownsBackgroundRingtone, ownsAudibleBackgroundRingtone } =
    context;
  // A background call ending must not silence another conversation's ring.
  if (isMatchingCall) {
    notificationSoundService.stopAllLoops();
  } else if (ownsAudibleBackgroundRingtone) {
    notificationSoundService.stopLoop('call-ringing');
  }
  if (ownsBackgroundRingtone) soundState.backgroundRingtoneConversationId = null;
}

/** Handle DM call sound notifications based on voice state changes. */
function handleDMCallSounds(
  conversationId: string,
  action: string,
  userId: string | undefined,
  soundState: DMCallSoundState,
  callId?: string
): void {
  const voiceState = useVoiceStore.getState();
  if (userId === useUserStore.getState().user?.id) return;

  const isInThisCall = voiceState.isDMCall && voiceState.dmConversationId === conversationId;
  const callState = voiceState.callState;
  const isRingOrJoinForConversation =
    (callState.kind === 'outgoing-ringing' ||
      callState.kind === 'incoming-ringing' ||
      callState.kind === 'joining') &&
    callState.conversationId === conversationId;
  // #4179: a late terminal event from the previous call must not silence a
  // successor ring or join. A ring id is the call id. An outgoing ring whose
  // id is still '' (POST in flight) has no joined peer, so a tagged event is
  // never about it; a direct join ('joining' with no ring id) targets the
  // conversation's live call, so a tagged event is about it. Untagged events
  // (older servers) keep matching.
  const isTaggedForAnotherCall =
    callId !== undefined &&
    isRingOrJoinForConversation &&
    callState.ringId !== callId &&
    !(callState.kind === 'joining' && callState.ringId === '');
  const isMatchingRingingConversation = isRingOrJoinForConversation && !isTaggedForAnotherCall;
  const ownsBackgroundRingtone = soundState.backgroundRingtoneConversationId === conversationId;
  const context: DMCallSoundContext = {
    conversationId,
    userId,
    soundState,
    voiceState,
    isInThisCall,
    // joinChannel sets isDMCall before the state reaches in-call, so the
    // stale-tag check must also gate isInThisCall during a ring or join.
    isMatchingCall: !isTaggedForAnotherCall && (isInThisCall || isMatchingRingingConversation),
    ownsBackgroundRingtone,
    ownsAudibleBackgroundRingtone: ownsBackgroundRingtone && callState.kind === 'idle',
  };

  if (action === 'joined') handleJoinedDMCallSound(context);
  if (action === 'left') handleLeftDMCallSound(context);
  if (action === 'room_empty') handleEmptyDMCallSound(context);
}

/** Extract ChannelVoiceMember flag overrides implied by a non-lifecycle voice action. */
function extractDMVoiceActionMemberPatch(
  action: string
): Pick<Partial<ChannelVoiceMember>, 'isMuted' | 'serverMuted' | 'serverDeafened'> | undefined {
  const update = VOICE_PARTICIPANT_UPDATES[action];
  if (!update) return undefined;
  const patch: Pick<Partial<ChannelVoiceMember>, 'isMuted' | 'serverMuted' | 'serverDeafened'> = {};
  if (typeof update.isMuted === 'boolean') patch.isMuted = update.isMuted;
  if (typeof update.serverMuted === 'boolean') patch.serverMuted = update.serverMuted;
  if (typeof update.serverDeafened === 'boolean') patch.serverDeafened = update.serverDeafened;
  return patch;
}

/** Resolve lifecycle connection state and timestamps for a DM call roster member delta. */
function resolveDMParticipantConnectionFields(
  data: Extract<WebSocketEvent, { type: 'dm_voice_state_update' }>['data'],
  existingMember: ChannelVoiceMember | undefined
): Pick<
  ChannelVoiceMember,
  'connectionState' | 'disconnectedAt' | 'disconnectExpiresAt' | 'eventTsUs'
> {
  if (data.action === 'soft_disconnected') {
    return {
      connectionState: 'soft_disconnected',
      disconnectedAt: data.disconnected_at ?? existingMember?.disconnectedAt ?? null,
      disconnectExpiresAt:
        data.disconnect_expires_at ?? existingMember?.disconnectExpiresAt ?? null,
      eventTsUs: data.event_ts_us ?? existingMember?.eventTsUs,
    };
  }
  if (data.action === 'joined') {
    return {
      connectionState: data.connection_state ?? 'connected',
      disconnectedAt: null,
      disconnectExpiresAt: null,
      eventTsUs: data.event_ts_us ?? existingMember?.eventTsUs,
    };
  }
  return {
    connectionState: existingMember?.connectionState ?? data.connection_state ?? 'connected',
    disconnectedAt: existingMember?.disconnectedAt ?? null,
    disconnectExpiresAt: existingMember?.disconnectExpiresAt ?? null,
    eventTsUs: existingMember?.eventTsUs,
  };
}

/** Build an enriched DM call roster member from a WS delta, existing entry, or DM conversation list. */
function buildDMVoiceParticipant(
  data: Extract<WebSocketEvent, { type: 'dm_voice_state_update' }>['data'],
  existingMember: ChannelVoiceMember | undefined,
  convParticipant: { username: string; displayName?: string; avatarUrl?: string } | undefined
): ChannelVoiceMember | undefined {
  const userId = data.user_id;
  if (!userId) return undefined;
  const resolvedUsername = data.username || existingMember?.username || convParticipant?.username;
  if (!resolvedUsername) return undefined;

  const actionPatch = extractDMVoiceActionMemberPatch(data.action);
  const connectionFields = resolveDMParticipantConnectionFields(data, existingMember);
  return {
    userId,
    username: resolvedUsername,
    displayName: data.display_name ?? existingMember?.displayName ?? convParticipant?.displayName,
    avatarUrl:
      data.avatar_url !== undefined
        ? (data.avatar_url ?? undefined)
        : (existingMember?.avatarUrl ?? convParticipant?.avatarUrl),
    isMuted: data.is_muted ?? actionPatch?.isMuted ?? existingMember?.isMuted ?? false,
    isDeafened: data.is_deafened ?? existingMember?.isDeafened ?? false,
    serverMuted:
      data.server_muted ?? actionPatch?.serverMuted ?? existingMember?.serverMuted ?? false,
    serverDeafened:
      data.server_deafened ??
      actionPatch?.serverDeafened ??
      existingMember?.serverDeafened ??
      false,
    ...connectionFields,
  };
}

/** Handle DM enforcement and non-lifecycle participant updates (server mute/deafen in group DMs). */
function handleDMVoiceEnforcement(
  action: string,
  userId: string | undefined,
  localUserId: string | undefined,
  isInThisDMCall: boolean,
  voiceStore: ReturnType<typeof useVoiceStore.getState>
): void {
  if (!userId) return;
  const update = VOICE_PARTICIPANT_UPDATES[action];
  if (update && isInThisDMCall) {
    voiceStore.updateParticipant(userId, update);
  }
  if (ENFORCEMENT_ACTIONS.has(action) && userId === localUserId) {
    const message = ENFORCEMENT_TOAST_MESSAGES[action];
    if (message) {
      console.debug('[Voice]', message);
    }
  }
}

/** Clear matching DM soft-disconnect prompt on multi-device joined/left or room_empty. */
function clearPromptForDMCallEvent(
  voiceStore: ReturnType<typeof useVoiceStore.getState>,
  conversationId: string,
  action: string,
  userId: string | undefined,
  localUserId: string | undefined
): void {
  clearPromptForVoiceLifecycleEvent(
    voiceStore,
    'dm_call',
    conversationId,
    action,
    userId,
    localUserId
  );
}

function resolveExistingDMParticipant(
  voiceStore: ReturnType<typeof useVoiceStore.getState>,
  conversationId: string,
  userId: string | undefined,
  isInThisDMCall: boolean
): {
  existingMember: ChannelVoiceMember | undefined;
  existingParticipant: VoiceParticipant | undefined;
  wasSoftDisconnected: boolean;
} {
  if (!userId) {
    return {
      existingMember: undefined,
      existingParticipant: undefined,
      wasSoftDisconnected: false,
    };
  }
  const existingMember = voiceStore.activeDMCalls[conversationId]?.participants?.[userId];
  const existingParticipant = isInThisDMCall ? voiceStore.participants[userId] : undefined;
  const wasSoftDisconnected =
    existingMember?.connectionState === 'soft_disconnected' ||
    existingParticipant?.connectionState === 'soft_disconnected';
  return { existingMember, existingParticipant, wasSoftDisconnected };
}

function shouldSuppressDMVoiceSound(
  action: string,
  reclaimed: boolean | undefined,
  wasSoftDisconnected: boolean
): boolean {
  if (action === 'soft_disconnected') return true;
  return action === 'joined' && (reclaimed === true || wasSoftDisconnected);
}

function reconcileActiveDMCallParticipant(params: {
  voiceStore: ReturnType<typeof useVoiceStore.getState>;
  conversationId: string;
  action: string;
  userId: string | undefined;
  isInThisDMCall: boolean;
  existingParticipant: VoiceParticipant | undefined;
  data: Extract<WebSocketEvent, { type: 'dm_voice_state_update' }>['data'];
}): void {
  const { voiceStore, conversationId, action, userId, isInThisDMCall, existingParticipant, data } =
    params;
  if (!userId) return;
  if (action === 'soft_disconnected') {
    voiceStore.markParticipantSoftDisconnected(
      conversationId,
      userId,
      data.disconnected_at ?? null,
      data.disconnect_expires_at ?? null,
      true
    );
    return;
  }
  if (action === 'joined' && existingParticipant) {
    voiceStore.updateParticipant(userId, buildReconnectedParticipantPatch(data));
    return;
  }
  if (
    action === 'left' &&
    isInThisDMCall &&
    existingParticipant?.connectionState === 'soft_disconnected'
  ) {
    voiceStore.removeParticipant(userId);
  }
}

/** Handle `dm_voice_state_update` with `(event_ts_us, rank)` fencing and soft-presence support. */
function handleDMVoiceStateUpdate(
  msg: Extract<WebSocketEvent, { type: 'dm_voice_state_update' }>,
  dmCallSoundState: DMCallSoundState
): void {
  const { data } = msg;
  const { conversation_id: conversationId, action, user_id: userId, call_id: callId } = data;
  const voiceStore = useVoiceStore.getState();

  if (!acceptAndRecordVoiceCursor(voiceStore, conversationId, action, userId, data.event_ts_us)) {
    return;
  }

  console.debug('[WebSocket] DM voice state update:', action, conversationId, userId);

  const localUserId = useUserStore.getState().user?.id;
  const isInThisDMCall = voiceStore.isDMCall && voiceStore.dmConversationId === conversationId;
  handleDMVoiceEnforcement(action, userId, localUserId, isInThisDMCall, voiceStore);
  const { existingMember, existingParticipant, wasSoftDisconnected } = resolveExistingDMParticipant(
    voiceStore,
    conversationId,
    userId,
    isInThisDMCall
  );

  // DM call sound notifications. MUST run BEFORE applyDMVoiceState below:
  // the R9 ringtone-suppression gate reads the PRE-update activeDMCalls
  // roster to distinguish the initial ring (empty roster) from a
  // subsequent group join (#1219 R9). Suppress chimes on soft_disconnected
  // and on reclaimed joins (E-4).
  if (!shouldSuppressDMVoiceSound(action, data.reclaimed, wasSoftDisconnected)) {
    handleDMCallSounds(conversationId, action, userId, dmCallSoundState, callId);
  }

  const conv = useDMStore.getState().conversations.find((c) => c.id === conversationId);
  const convParticipant = userId ? conv?.participants.find((p) => p.userId === userId) : undefined;
  const participant = buildDMVoiceParticipant(data, existingMember, convParticipant);

  // Active DM-call roster reducer (#1219 R4, voice roster v2).
  voiceStore.applyDMVoiceState(conversationId, action, userId, conv?.participants.length ?? 0, {
    callId: callId ?? undefined,
    isGroup: conv?.isGroup,
    participant,
  });

  reconcileActiveDMCallParticipant({
    voiceStore,
    conversationId,
    action,
    userId,
    isInThisDMCall,
    existingParticipant,
    data,
  });

  clearPromptForDMCallEvent(voiceStore, conversationId, action, userId, localUserId);

  // room_empty is broadcast only after the completed call-event row is
  // persisted, so this refetch safely advances the sidebar preview.
  if (action === 'room_empty') {
    useDMStore.getState().endCall(conversationId, callId ?? undefined);
    refreshDMConversationPreviews();
  }
}

function refreshDMConversationPreviews(): void {
  useDMStore
    .getState()
    .fetchConversations()
    .catch(() => console.error('[DM] Unexpected conversation-preview refresh failure'));
}

function capacityRefusalScope(data: ErrorPayload): string | undefined {
  if (data.code !== 'message_storage_capacity' || !data.nonce) return undefined;
  if (data.channel_id === undefined) return data.conversation_id;
  return data.conversation_id === undefined ? data.channel_id : undefined;
}

function reconcileRejectedDMPreview(conversationId: string, nonce: string): void {
  const dmStore = useDMStore.getState();
  const preview = dmStore.conversations.find(
    (conversation) => conversation.id === conversationId
  )?.lastMessage;
  if (preview?.clientMessageId !== nonce) return;

  dmStore.bumpConversation(conversationId, null);
  refreshDMConversationPreviews();
}

function handleMessageStorageCapacityRefusal(
  data: ErrorPayload,
  updateMessage: UpdateMessage
): boolean {
  const scopeId = capacityRefusalScope(data);
  const nonce = data.nonce;
  if (!scopeId || !nonce) return false;

  const optimisticMessage = useChatStore
    .getState()
    .messagesByChannel.get(scopeId)
    ?.find(
      (message) =>
        message.id === nonce &&
        message.clientMessageId === nonce &&
        (message.status === 'pending' || message.status === 'sent')
    );
  if (!optimisticMessage) return false;

  updateMessage(scopeId, optimisticMessage.id, {
    status: 'failed',
    error: MESSAGE_STORAGE_CAPACITY_ERROR,
  });
  if (data.conversation_id) reconcileRejectedDMPreview(scopeId, nonce);
  return true;
}

function decryptReplyPreview(
  owner: MessageContentOperationOwner,
  channelId: string,
  messageId: string,
  repliedTo: MessageWithStatus['replied_to'],
  updateMessage: (channelId: string, messageId: string, updates: Partial<MessageWithStatus>) => void
): void {
  if (!repliedTo?.content || !e2eeService.isInitialized) return;
  const replyOperation = beginMessageContentOperation(owner, channelId, messageId, 'reply-decrypt');
  const rtKv = repliedTo.key_version;
  const replyKnownEpoch = e2eeService.getHighestSeenKeyVersion?.(channelId) ?? 0;
  if (rtKv && isEpochAboveCeiling(rtKv, replyKnownEpoch)) {
    claimMessageContentOperation(replyOperation);
    return;
  }
  const decryptFn = rtKv
    ? e2eeService.decryptForChannelWithVersion(channelId, repliedTo.content, rtKv)
    : e2eeService.decryptForChannel(channelId, repliedTo.content);
  decryptFn
    .then((plaintext) => {
      if (!claimMessageContentOperation(replyOperation)) return;
      updateMessage(channelId, messageId, {
        replied_to: { ...repliedTo, content: plaintext },
      });
    })
    .catch(() => {
      claimMessageContentOperation(replyOperation);
      // Keep the reply preview fail-closed and blank; never render ciphertext.
    });
}

export function useWebSocketMessages(wsService: ReturnType<typeof getWebSocketService>) {
  const addMessage = useChatStore((s) => s.addMessage);
  const updateMessage = useChatStore((s) => s.updateMessage);
  const updateMessageStatus = useChatStore((s) => s.updateMessageStatus);
  const updateUserInMessages = useChatStore((s) => s.updateUserInMessages);
  const deleteMessage = useChatStore((s) => s.deleteMessage);
  const setTyping = useChatStore((s) => s.setTyping);

  useEffect(() => {
    const dmCallSoundState: { backgroundRingtoneConversationId: string | null } = {
      backgroundRingtoneConversationId: null,
    };
    const unsubscribeDMCallSoundState = useVoiceStore.subscribe((state) => {
      const owner = dmCallSoundState.backgroundRingtoneConversationId;
      const callState = state.callState;
      if (owner === null || callState.kind === 'idle') return;
      const callOwnsBackgroundRingtone =
        (callState.kind === 'outgoing-ringing' ||
          callState.kind === 'incoming-ringing' ||
          callState.kind === 'joining') &&
        callState.conversationId === owner;
      if (callOwnsBackgroundRingtone) return;

      notificationSoundService.stopLoop('call-ringing');
      dmCallSoundState.backgroundRingtoneConversationId = null;
    });
    // Owns the jittered and debounced permission refetches (#3456). Created per
    // effect so its timers are cleared with the handlers that arm them.
    const permissionRefresh = createPermissionRefresh();
    const messageContentOperationOwner = createMessageContentOperationOwner();
    const pendingMessagePlaceholders = new Map<string, { channelId: string; messageId: string }>();
    const settleMessagePlaceholder = (channelId: string, messageId: string) =>
      pendingMessagePlaceholders.delete(messageContentPlaceholderKey(channelId, messageId));
    /**
     * Settle every placeholder for a whole scope.
     *
     * A purge carries no message IDs, so the per-message settler cannot be
     * used. Placeholder keys are `${channelId}\u0000${messageId}` — the same
     * NUL shape as the operation keys — so a prefix match is exact. Without
     * this the scope invalidator makes the decrypt continuation return before
     * `onSettled`, orphaning the row until unmount (#1741 names placeholders
     * explicitly).
     */
    const settleMessagePlaceholdersForScope = (scopeId: string) => {
      const prefix = `${scopeId}\u0000`;
      for (const key of pendingMessagePlaceholders.keys()) {
        if (key.startsWith(prefix)) {
          pendingMessagePlaceholders.delete(key);
        }
      }
    };
    const storeMessageContent = (
      channelId: string,
      messageId: string,
      content: DecryptedMessageContent
    ): boolean => {
      const messageExists = useChatStore
        .getState()
        .messagesByChannel.get(channelId)
        ?.some((message) => message.id === messageId);
      if (!messageExists) return false;
      updateMessage(channelId, messageId, content);
      return true;
    };

    // Message handler
    const unsubMessage = wsService.on('message', (msg) => {
      // msg.data is narrowed to MessagePayload (validated at the dispatch
      // boundary via zod — see services/messaging/websocketService.ts handleMessage).
      // channel_id and user_id are schema-required UUIDs, so the PR #704
      // hand-written runtime guards are now structurally guaranteed.
      const data = msg.data;
      const channelId = data.channel_id;
      const userId = data.user_id;
      if (!channelId || !userId) return;

      const messageId = data.id || crypto.randomUUID();
      // Treat a 'message' event for an already-stored id as a duplicate no-op.
      // Legitimate edits arrive via 'message_update'; ignoring duplicate 'message'
      // frames prevents re-decrypting or overwriting an existing row (including
      // optimistic acked rows, REST-fetched history, in-flight placeholders, and
      // system rows) and suppresses duplicate sounds/notifications.
      if (findStoredMessage(channelId, messageId)) return;

      const keyVersion = data.key_version;
      // Wire types allow `string | null` on nullable fields (e.g.
      // display_name) where downstream Zustand types use `string | undefined`.
      // Normalize null → undefined at this boundary so the store stays
      // null-free.
      const baseMessage = {
        id: messageId,
        channel_id: channelId,
        user_id: userId,
        username: data.username || 'Unknown',
        display_name: data.display_name ?? undefined,
        avatar_url: data.avatar_url ?? undefined,
        server_tag: data.server_tag ?? undefined,
        key_version: keyVersion,
        reply_to_id: data.reply_to_id || undefined,
        replied_to: data.replied_to
          ? {
              ...data.replied_to,
              display_name: data.replied_to.display_name ?? undefined,
            }
          : undefined,
        attachments: data.attachments || undefined,
        embeds_suppressed: data.embeds_suppressed === true ? true : undefined,
        created_at: data.created_at || new Date().toISOString(),
        updated_at: data.updated_at || new Date().toISOString(),
      };

      const shouldSurfaceNotification = shouldSurfaceChannelNotification(data, channelId);
      const shouldNotifyDesktop =
        shouldSurfaceNotification && shouldShowChannelDesktopNotification(data, channelId);

      if (shouldSurfaceNotification) {
        notificationSoundService.play('message', { focused: true });
      }

      const maybeSpeakTTS = (text: string) =>
        speakIfVoiceLinked(text, channelId, userId, data.display_name || data.username || '');

      // Insert a fail-closed row before decrypting so an edit received while the
      // original decrypt is pending has an existing message to update.
      addMessage(channelId, {
        ...baseMessage,
        content: '',
        replied_to: baseMessage.replied_to ? { ...baseMessage.replied_to, content: '' } : undefined,
        decryptFailed: false,
        pendingKeys: false,
      });
      pendingMessagePlaceholders.set(messageContentPlaceholderKey(channelId, baseMessage.id), {
        channelId,
        messageId: baseMessage.id,
      });
      decryptAndStoreMessageContent({
        channelId,
        messageId: baseMessage.id,
        ciphertext: data.content ?? '',
        keyVersion,
        storeContent: (content) => storeMessageContent(channelId, baseMessage.id, content),
        operation: beginMessageContentOperation(
          messageContentOperationOwner,
          channelId,
          baseMessage.id,
          'message-content'
        ),
        onPlaintext: (text, gifSlug) => {
          maybeSpeakTTS(text);
          notifyChannelMessagePreview(channelId, data, text, gifSlug, shouldNotifyDesktop);
        },
        onDecryptFailed: () =>
          notifyChannelMessagePreview(channelId, data, '', undefined, shouldNotifyDesktop),
        onSettled: () => settleMessagePlaceholder(channelId, baseMessage.id),
      });

      // Decrypt replied_to content. `rt` is the normalized form from
      // baseMessage (display_name already coerced null → undefined), so
      // the spread below preserves the store-compatible shape.
      decryptReplyPreview(
        messageContentOperationOwner,
        channelId,
        baseMessage.id,
        baseMessage.replied_to,
        updateMessage
      );

      // NOTE: Unread tracking is handled exclusively by the 'unread_notify' handler
      // (server-level subscription). The 'message' event only arrives for the active
      // channel the user is subscribed to, so no unread increment is needed here.
    });

    // Message update handler — msg.data narrowed to MessageUpdatePayload.
    // edited_at is `string | null | undefined` at the wire; downstream state
    // wants `string | undefined`, so normalize at this boundary.
    const unsubUpdate = wsService.on('message_update', (msg) => {
      const data = msg.data;
      if (!data.channel_id || !data.id) return;
      const existingMessage = findStoredMessage(data.channel_id, data.id);
      if (!existingMessage) {
        // Keep search-index tombstoning for unloaded channels so stale indexed
        // plaintext is evicted even when the channel is not currently hydrated.
        if (data.content !== undefined) {
          removeMessage(data.id);
        }
        return;
      }
      if (!isEditableUserMessage(existingMessage)) {
        return;
      }
      const metadata = {
        ...(data.edited_at !== undefined && { edited_at: data.edited_at ?? undefined }),
        updated_at: data.updated_at || data.edited_at || new Date().toISOString(),
        ...(data.embeds_suppressed !== undefined && {
          embeds_suppressed: data.embeds_suppressed,
        }),
      };

      updateMessage(data.channel_id, data.id, metadata);
      if (data.content === undefined) return;

      // An authoritative edit supersedes any indexed/backfilled plaintext
      // immediately. A successful decrypt below will re-index the new content.
      removeMessage(data.id);
      decryptAndStoreMessageContent({
        channelId: data.channel_id,
        messageId: data.id,
        ciphertext: data.content,
        keyVersion: data.key_version,
        storeContent: (content) => storeMessageContent(data.channel_id, data.id, content),
        operation: beginMessageContentOperation(
          messageContentOperationOwner,
          data.channel_id,
          data.id,
          'message-content'
        ),
        onSettled: () => settleMessagePlaceholder(data.channel_id, data.id),
      });
    });

    // Message delete handler — msg.data narrowed to MessageDeletePayload.
    const unsubDelete = wsService.on('message_delete', (msg) => {
      const data = msg.data;
      invalidateMessageContentOperation(messageContentOperationOwner, data.channel_id, data.id);
      settleMessagePlaceholder(data.channel_id, data.id);
      removeMessage(data.id);
      deleteMessage(data.channel_id, data.id);
    });

    // Bulk purge — an invalidation signal, never a diff. A whole-server purge emits
    // one channel_purged PER CHANNEL with deleted_count: 0, so the count is not
    // usable here; clear the scope and let the refetch establish truth.
    //
    // Ordering mirrors the canonical scope-loss pairing in channelStore /
    // dmStore: fence in-flight decrypts first, then drop searchable plaintext,
    // then clear the store. `removeScope` is load-bearing — it discards the
    // decrypted rows the local index holds, fences running backfills so one
    // cannot RE-index purged plaintext after the purge lands, and dismisses
    // copies already emitted into an open search pane.
    const clearScopeState = (scopeId: string, preserveLocalIntent = false) => {
      const currentUserId = useUserStore.getState().user?.id;
      const localIntent =
        preserveLocalIntent && currentUserId
          ? (useChatStore.getState().messagesByChannel.get(scopeId) ?? [])
              .filter(
                (message) =>
                  message.user_id === currentUserId &&
                  message.id === message.clientMessageId &&
                  (message.status === 'pending' || message.status === 'failed')
              )
              .map((message) => ({ ...message, replied_to: undefined }))
          : [];
      invalidateMessageContentOperationsForScope(messageContentOperationOwner, scopeId);
      settleMessagePlaceholdersForScope(scopeId);
      removeScope(scopeId);
      useChatStore.getState().clearMessages(scopeId);
      if (localIntent.length > 0) useChatStore.getState().setMessages(scopeId, localIntent);
    };

    // Every channel of one server the client knows about. `channels` holds the
    // current server's fetched list; `channelIdsByServer` retains ids seen for
    // other servers. Unioning both mirrors `removeServerChannels`, and the bound
    // is the correct one: the deletion is already authoritative server-side, and
    // a channel the client has never loaded holds no local plaintext to clear.
    const clearServerScopes = (serverId: string, preserveLocalIntent = false) => {
      const channelState = useChannelStore.getState();
      const scopeIds = new Set(channelState.channelIdsByServer[serverId] ?? []);
      for (const channel of channelState.channels) {
        if (channel.server_id === serverId) scopeIds.add(channel.id);
      }
      for (const scopeId of scopeIds) clearScopeState(scopeId, preserveLocalIntent);
    };

    // ONE clearing lane, two producers. The WebSocket echo is not sufficient on
    // its own: `channel_purged` reaches only subscribers of the purged channel —
    // in practice the one the client has mounted — so an actor who purges a
    // channel they are not currently viewing never receives their own purge, and
    // that channel's decrypted plaintext would stay searchable (#1741 forbids a
    // live deletion remaining reachable via the search path). `PurgeMessagesModal`
    // dispatches this same event locally on every terminal outcome, so the clear
    // belongs on the EVENT rather than inside each handler — that is what makes
    // the actor's own purge converge whether or not the echo reaches them.
    //
    // `bumpConversation` drops the conversation-list preview, a second copy of
    // decrypted plaintext held outside chatStore. It no-ops on an id it does not
    // know, so a channel scope passes through it harmlessly.
    //
    // Every listener here is synchronous, so the clear completes before any
    // refetch a sibling listener queues can observe the store.
    //
    // The detail's two fields carry DIFFERENT instructions and are not
    // alternatives: `scopeId` names the scope to REFETCH (null meaning "whatever
    // is mounted", which is how a server purge addresses a channel it cannot
    // name), while `serverId` names a server whose known channels must be
    // CLEARED. A server purge sets both.
    const handleMessagesPurged = (e: Event) => {
      const detail = (e as CustomEvent).detail as
        { scopeId?: string | null; serverId?: string } | undefined;
      if (detail?.serverId) clearServerScopes(detail.serverId);
      const scopeId = detail?.scopeId;
      if (typeof scopeId !== 'string') return;
      clearScopeState(scopeId);
      useDMStore.getState().bumpConversation(scopeId, null);
    };
    globalThis.addEventListener('messages-purged', handleMessagesPurged);

    // Message-expiration system rows (#1351). The server writes the durable row on
    // the SAME transaction as the policy update, so by the time this event arrives
    // the row already exists server-side; this inserts the client's copy so it
    // renders without a refetch. addMessage dedupes by id, so the actor receiving
    // their own broadcast — the server excludes nobody — cannot double the row.
    //
    // No decrypt pass: content is '' by construction and was never encrypted. The
    // synthesized row carries type + expiration_event_payload, which is exactly what
    // MessageList's dispatch branch requires; a row missing either one falls through
    // to the ordinary renderer and would attempt to decrypt that empty content.
    const addExpirationEventRow = (
      scopeId: string,
      data: ExpirationEventPayload | DMExpirationEventPayload,
      applyPolicy: (policy: ExpirationPolicy) => void
    ) => {
      addMessage(scopeId, {
        id: data.id,
        channel_id: scopeId,
        user_id: data.actor_user_id,
        // The row's own author fields feed MessageList's actorName; an empty pair
        // (the server's lookup-failure degradation) renders "Someone", which is a
        // true-but-vague record rather than a dropped one.
        //
        // The empty string is stored verbatim here because `username` is typed `string`,
        // and it is UNUSABLE as a name — `MessageList` composes `display_name || username`
        // and hands the result to MessageExpirationEventMessage, whose `sanitizeActorName`
        // maps '' to undefined so the "someone" fallback fires. That single seam owns the
        // decision; a `?? 'Someone'` in the component alone did NOT, because `??` does not
        // catch '', which is how this rendered with a blank actor.
        username: data.actor_username,
        display_name: data.actor_display_name || undefined,
        content: '',
        type: 'expiration_event',
        expiration_event_payload: {
          kind: data.kind,
          actor_user_id: data.actor_user_id,
          window_seconds: data.window_seconds,
          // The same three fields the durable row carries (#3459), copied only when the event
          // sent them so a live row and a fetched one are the same shape. `previous_*` are what
          // let MessageExpirationEventMessage tell a pins-only change from a window change.
          ...(data.previous_window_seconds === undefined
            ? {}
            : { previous_window_seconds: data.previous_window_seconds }),
          ...(data.include_pinned === undefined ? {} : { include_pinned: data.include_pinned }),
          ...(data.previous_include_pinned === undefined
            ? {}
            : { previous_include_pinned: data.previous_include_pinned }),
          changed_at: data.created_at,
        },
        created_at: data.created_at,
        updated_at: data.created_at,
      });
      // `includePinned` is spread in only when sent, so an event from a server that predates
      // #3459 yields a policy with the key ABSENT rather than `includePinned: undefined`: the
      // merge's equal-revision drop rule reads absence, and an explicit undefined would be a
      // second shape for the same fact.
      applyPolicy({
        windowSeconds: data.window_seconds,
        updatedAt: data.updated_at,
        revision: data.revision,
        backfillPending: data.backfill_pending,
        ...(data.include_pinned === undefined ? {} : { includePinned: data.include_pinned }),
      });
    };

    const unsubExpirationEvent = wsService.on('expiration_event', (msg) => {
      addExpirationEventRow(msg.data.channel_id, msg.data, (policy) =>
        useChannelStore.getState().applyExpirationPolicy(msg.data.channel_id, policy)
      );
    });

    const unsubDMExpirationEvent = wsService.on('dm_expiration_event', (msg) => {
      addExpirationEventRow(msg.data.conversation_id, msg.data, (policy) =>
        useDMStore.getState().applyExpirationPolicy(msg.data.conversation_id, policy)
      );
    });

    const purgeScope = (scopeId: string) => {
      globalThis.dispatchEvent(new CustomEvent('messages-purged', { detail: { scopeId } }));
    };

    const unsubChannelPurged = wsService.on('channel_purged', (msg) => {
      purgeScope(msg.data.channel_id);
    });

    // dmStore already routes conversation clears through chatStore.clearMessages,
    // so the DM scope uses the same primitive keyed by conversation_id.
    const unsubDmPurged = wsService.on('dm_purged', (msg) => {
      purgeScope(msg.data.conversation_id);
    });

    const unsubDMHidden = wsService.on('dm_conversation_hidden', (msg) => {
      if (msg.data.hidden_at !== null) {
        // Hide only discards this local view. The member still belongs to the
        // conversation, so neither terminal E2EE revocation nor activeDMCalls
        // pruning should fire here (DS-2).
        useDMStore.getState().discardConversationView(msg.data.conversation_id);
      }
      void useDMStore.getState().fetchConversations();
    });

    const unsubDMCleared = wsService.on('dm_conversation_cleared', (msg) => {
      purgeScope(msg.data.conversation_id);
      void useDMStore.getState().fetchConversations();
    });

    // Server-wide purge. `channel_purged` only reaches clients subscribed to that
    // one channel — i.e. the channel they have mounted — so on its own it would
    // leave every OTHER purged channel's decrypted plaintext in the local search
    // index, still reachable via multi-scope search.
    //
    // The echo dispatches rather than clearing directly, so the WS lane and the
    // actor's local lane run the SAME enumeration. That symmetry is load-bearing:
    // a server purge whose HTTP call fails is exactly the case where the echo is
    // least likely to arrive (a transport rejection means the WebSocket is
    // plausibly down too), so the actor's own dispatch must be able to clear the
    // server's scopes on its own.
    //
    // The scope stays null — `useMessageFetch` reads that as "refetch whatever is
    // mounted", which covers the mounted scope even when it was not enumerable,
    // instead of relying on the channel list being complete. A server id can
    // never equal a channel id, so a scoped dispatch could not address it anyway.
    const unsubServerPurged = wsService.on('server_purged', (msg) => {
      globalThis.dispatchEvent(
        new CustomEvent('messages-purged', {
          detail: { scopeId: null, serverId: msg.data.server_id },
        })
      );
    });

    // Reaction event handler (shared logic for added/removed)
    const applyReactionUpdate = (
      channelId: string,
      messageId: string,
      emoji: string,
      summary: ReactionSummary | null,
      actorUserId: string,
      removal = false
    ) => {
      const negotiated = isCollectionPagesV1Enabled(
        useClientConfigStore.getState().serverCapabilities
      );
      const message = useChatStore
        .getState()
        .messagesByChannel.get(channelId)
        ?.find((m) => m.id === messageId);
      if (!message) return;

      const currentReactions = message.reactions ?? [];
      const selfId = useUserStore.getState().user?.id;
      const idx = currentReactions.findIndex((r) => r.emoji === emoji);
      // A peer count cannot tell whether we selected a symbol on a later page.
      // Keep it behind the cursor unless the viewer-specific read includes it.
      const unknownViewer = idx < 0 && message.reactions_next_cursor && actorUserId !== selfId;
      if (negotiated && (summary?.emoji !== emoji || (unknownViewer && summary.count > 0))) {
        void refreshReactionSummary(channelId, messageId).catch(() => undefined);
        return;
      }
      if (summary?.emoji !== emoji && (!removal || summary)) return;

      let updatedReactions;
      if (summary && summary.count > 0) {
        updatedReactions = [...currentReactions];
        const prior = currentReactions[idx];
        const withMe = viewerReactionSummary(summary, prior, actorUserId, selfId, negotiated);
        if (idx >= 0) {
          updatedReactions[idx] = withMe;
        } else {
          updatedReactions.push(withMe);
        }
      } else {
        updatedReactions = currentReactions.filter((r) => r.emoji !== emoji);
      }

      updateMessage(channelId, messageId, { reactions: updatedReactions });
    };

    // Reaction handlers — msg.data narrowed to MessageReaction{Added,Removed}Payload.
    const unsubReactionAdded = wsService.on('message_reaction_added', (msg) => {
      const data = msg.data;
      applyReactionUpdate(
        data.channel_id,
        data.message_id,
        data.emoji,
        data.reaction_summary ?? null,
        data.user_id
      );
    });

    const unsubReactionRemoved = wsService.on('message_reaction_removed', (msg) => {
      const data = msg.data;
      applyReactionUpdate(
        data.channel_id,
        data.message_id,
        data.emoji,
        data.reaction_summary ?? null,
        data.user_id,
        true
      );
    });

    // Pin event handlers — msg.data narrowed to MessagePinnedPayload / MessageUnpinnedPayload.
    const unsubMessagePinned = wsService.on('message_pinned', (msg) => {
      const data = msg.data;
      updateMessage(data.channel_id, data.message_id, {
        pinned_at: data.pinned_at,
        pinned_by: data.pinned_by,
      });
    });

    const unsubMessageUnpinned = wsService.on('message_unpinned', (msg) => {
      const data = msg.data;
      // channel_id is optional in the schema (DM path uses conversation_id);
      // the channel path of this handler bails out if absent. The DM path
      // is wired separately via the dm_message_delete/unpin flow.
      if (!data.channel_id) return;
      updateMessage(data.channel_id, data.message_id, {
        pinned_at: undefined,
        pinned_by: undefined,
      });
    });

    // Typing indicator handler — msg.data narrowed to TypingPayload.
    const unsubTyping = wsService.on('typing', (msg) => {
      const data = msg.data;
      setTyping(data.channel_id, data.user_id, data.is_typing, data.username ?? '');
    });

    // Message acknowledgment handler — msg.data narrowed to MessageAckPayload.
    // nonce is optional (the client-side correlation token); when absent, the
    // ack cannot be matched to a pending temp message so this is a no-op.
    const unsubAck = wsService.on('message_ack', (msg) => {
      const data = msg.data;
      if (data.nonce) {
        updateMessageStatus(data.channel_id, data.nonce, 'delivered', data.id);
      }
    });

    // Member joined — msg.data narrowed to MemberJoinedPayload.
    // server_id + user_id are schema-required.
    const unsubMemberJoined = wsService.on('member_joined', (msg) => {
      const data = msg.data;
      const activeServerId = useServerStore.getState().activeServerId;

      // Only update if the event is for the currently viewed server
      if (data.server_id === activeServerId) {
        // Schema types `role` permissively (z.string().optional()) but the
        // store interface narrows to the 3 known roles. Validate at the
        // boundary so an unexpected server-emitted role (e.g., a new role
        // added server-side before the client is updated) falls back to
        // 'member' instead of poisoning role-based UI/permission logic.
        // (PR #1184 review.)
        const role = ServerRoleSchema.parse(data.role);
        const memberStore = useMemberStore.getState();
        memberStore.addMember({
          user_id: data.user_id,
          username: data.username || 'Unknown',
          display_name: data.display_name ?? undefined,
          avatar_url: data.avatar_url ?? undefined,
          server_tag: data.server_tag ?? undefined,
          role,
          joined_at: new Date().toISOString(),
          roles: [],
        });
        memberStore.invalidateChannelMembersForServer(
          data.server_id,
          useChannelStore.getState().channelIdsByServer[data.server_id]
        );
        const activeChannelId = useChannelStore.getState().activeChannelId;
        if (
          activeChannelId &&
          memberStore.memberListScope === 'channel' &&
          usePermissionStore.getState().channelMembersCapability[data.server_id] === true
        ) {
          void memberStore.fetchChannelMembers(activeChannelId, data.server_id);
        }
      } else {
        useMemberStore
          .getState()
          .invalidateChannelMembersForServer(
            data.server_id,
            useChannelStore.getState().channelIdsByServer[data.server_id]
          );
      }
    });

    // Profile updated — msg.data narrowed to ProfileUpdatedPayload.
    // user_id + username are schema-required; nullable fields normalized
    // null → undefined at the store boundary.
    const unsubProfileUpdated = wsService.on('profile_updated', (msg) => {
      const data = msg.data;
      const userId = data.user_id;
      if (data.avatar_url) {
        invalidateAuthenticatedMediaUrl(data.avatar_url);
      } else if (data.avatar_url === null) {
        evictAuthenticatedMediaUrl(`/api/v1/media/avatars/${userId}`);
      }
      if (data.header_image_url) {
        invalidateAuthenticatedMediaUrl(data.header_image_url);
      } else if (data.header_image_url === null) {
        evictAuthenticatedMediaUrl(`/api/v1/media/banners/${userId}`);
      }

      const serverTagUpdate = data.server_tag !== undefined ? { server_tag: data.server_tag } : {};
      const camelServerTagUpdate =
        data.server_tag !== undefined ? { serverTag: data.server_tag } : {};

      // Keep self userStore's worn server_tag and self-only badge_server_id in
      // sync synchronously from the WebSocket frame with zero /users/me HTTP
      // fanout. Servers that omit badge_server_id preserve the existing value.
      const currentSelf = useUserStore.getState().user;
      if (
        currentSelf &&
        currentSelf.id === userId &&
        (data.server_tag !== undefined || data.badge_server_id !== undefined)
      ) {
        const badgeServerUpdate =
          data.badge_server_id !== undefined ? { badge_server_id: data.badge_server_id } : {};
        useUserStore.getState().setUser({
          ...currentSelf,
          username: data.username,
          display_name: data.display_name ?? undefined,
          avatar_url: data.avatar_url ?? undefined,
          header_image_url: data.header_image_url ?? undefined,
          ...serverTagUpdate,
          ...badgeServerUpdate,
        });
      }

      // Update all messages from this user across all channels
      updateUserInMessages(userId, {
        username: data.username,
        display_name: data.display_name ?? undefined,
        avatar_url: data.avatar_url ?? undefined,
        ...serverTagUpdate,
      });

      // Update member list if applicable
      useMemberStore.getState().updateMemberProfile(userId, {
        username: data.username,
        display_name: data.display_name ?? undefined,
        avatar_url: data.avatar_url ?? undefined,
        header_image_url: data.header_image_url ?? undefined,
        color_scheme: data.color_scheme ?? undefined,
        ...serverTagUpdate,
      });

      // Update DM participant profiles
      useDMStore.getState().updateParticipantProfile(userId, {
        username: data.username,
        displayName: data.display_name ?? undefined,
        avatarUrl: data.avatar_url ?? undefined,
        colorScheme: data.color_scheme ?? undefined,
        ...camelServerTagUpdate,
      });

      // Update friend profiles
      useFriendStore.getState().updateFriendProfile(userId, {
        username: data.username,
        displayName: data.display_name ?? undefined,
        avatarUrl: data.avatar_url ?? undefined,
        colorScheme: data.color_scheme ?? undefined,
        ...camelServerTagUpdate,
      });

      // Update voice participant (active call tiles)
      const voiceState = useVoiceStore.getState();
      if (voiceState.participants[userId]) {
        voiceState.updateParticipant(userId, {
          username: data.username,
          displayName: data.display_name ?? undefined,
          avatarUrl: data.avatar_url ?? undefined,
        });
      }

      // Update channel voice members (sidebar)
      for (const [channelId, members] of Object.entries(voiceState.channelVoiceMembers)) {
        const idx = members.findIndex((m) => m.userId === userId);
        if (idx !== -1) {
          const updated = [...members];
          updated[idx] = {
            ...updated[idx],
            username: data.username,
            displayName: data.display_name ?? undefined,
            avatarUrl: data.avatar_url ?? undefined,
          };
          voiceState.setChannelVoiceMembers(channelId, updated);
        }
      }

      // Update available screen shares
      if (voiceState.availableScreenShares.some((s) => s.userId === userId)) {
        useVoiceStore.setState({
          availableScreenShares: voiceState.availableScreenShares.map((s) =>
            s.userId === userId
              ? { ...s, username: data.username, displayName: data.display_name ?? undefined }
              : s
          ),
        });
      }
    });

    // Server updated — msg.data narrowed to ServerUpdatedPayload.
    // server_id is schema-required; remaining fields are optional (two
    // emit variants per schema comment).
    const unsubServerUpdated = wsService.on('server_updated', (msg) => {
      const data = msg.data;
      if (data.icon_url) {
        invalidateAuthenticatedMediaUrl(data.icon_url);
      } else if (data.icon_url === null) {
        evictAuthenticatedMediaUrl(`/api/v1/media/server-icons/${data.server_id}`);
      }
      if (data.banner_url) {
        invalidateAuthenticatedMediaUrl(data.banner_url);
      } else if (data.banner_url === null) {
        evictAuthenticatedMediaUrl(`/api/v1/media/server-banners/${data.server_id}`);
      }

      // Only include `allow_embedded_content` when the payload supplies a
      // boolean. One `server_updated` variant (services/control-plane/internal/
      // websocket/hub.go:2244-2252) omits the field entirely; defaulting it to
      // `false` would silently flip the user's setting off on that variant.
      useServerStore.getState().updateServer(data.server_id, {
        name: data.name,
        icon_url: data.icon_url ?? undefined,
        banner_url: data.banner_url ?? undefined,
        ...(data.server_tag !== undefined ? { server_tag: data.server_tag } : {}),
        ...(typeof data.allow_embedded_content === 'boolean'
          ? { allow_embedded_content: data.allow_embedded_content }
          : {}),
        ...(typeof data.allow_role_subscription_management === 'boolean'
          ? { allow_role_subscription_management: data.allow_role_subscription_management }
          : {}),
        ...(typeof data.allow_afterburner === 'boolean'
          ? { allow_afterburner: data.allow_afterburner }
          : {}),
      });
    });

    const unsubServerTierChanged = wsService.on('server_tier_changed', (msg) => {
      const data = msg.data;
      useServerStore.getState().updateServer(data.server_id, {
        server_tier: data.tier,
      });
    });

    const unsubAfterburnerPoolUpdated = wsService.on('afterburner_pool_updated', (msg) => {
      const data = msg.data;
      useServerStore.getState().updateServer(data.server_id, {
        afterburner_pool_state: OPEN_AFTERBURNER_POOL_STATES.has(data.state)
          ? (data.state as 'pledging' | 'activating' | 'active' | 'dissolving')
          : null,
      });
    });

    // Channel updated — msg.data narrowed to ChannelUpdatedPayload.
    // channel_id schema-required; `type` is z.string().optional() on the
    // wire but the store narrows to the 3 known channel kinds, so cast at
    // the boundary. Keep this in sync with `Channel.type` in types/chat.ts.
    // (PR #1184 review: previously omitted 'bulletin'.)
    const unsubChannelUpdated = wsService.on('channel_updated', (msg) => {
      const data = msg.data;
      useChannelStore.getState().updateChannel(data.channel_id, {
        name: data.name,
        type: data.type as 'text' | 'voice' | 'bulletin' | undefined,
        ...(data.is_nsfw !== undefined ? { is_nsfw: data.is_nsfw } : {}),
        emoji: data.emoji ?? undefined,
        group_id: data.group_id ?? null,
      });
    });

    // Channel created — msg.data narrowed to ChannelCreatedPayload (envelope
    // required; channel object schema-validated at dispatch).
    // The wire shape (ChannelPayloadSchema) needs an `as Channel` cast
    // because the store type aliases that the renderer uses are richer
    // (e.g. derived UI state); the wire fields are a strict subset.
    const unsubChannelCreated = wsService.on('channel_created', (msg) => {
      const channel = msg.data.channel as unknown as Channel;
      const activeServerId = useServerStore.getState().activeServerId;
      if (channel.server_id === activeServerId) {
        useChannelStore.getState().addChannel(channel);
      }
    });

    // Channel deleted — msg.data narrowed to ChannelDeletedPayload.
    const unsubChannelDeleted = wsService.on('channel_deleted', (msg) => {
      useChannelStore.getState().removeChannel(msg.data.channel_id);
      useVoiceStore.getState().pruneChannelVoiceState(msg.data.channel_id);
    });

    // Channel group created — msg.data narrowed to ChannelGroupCreatedPayload.
    const unsubGroupCreated = wsService.on('channel_group_created', (msg) => {
      const group = msg.data.channel_group as unknown as ChannelGroup;
      const activeServerId = useServerStore.getState().activeServerId;
      if (group.server_id === activeServerId) {
        useChannelStore.getState().applyChannelGroupEvent(group);
      }
    });

    // Channel group updated — msg.data narrowed to ChannelGroupUpdatedPayload.
    const unsubGroupUpdated = wsService.on('channel_group_updated', (msg) => {
      const group = msg.data.channel_group as unknown as ChannelGroup;
      if (group.server_id === useServerStore.getState().activeServerId) {
        useChannelStore.getState().applyChannelGroupEvent(group);
      }
    });

    // Channel group deleted — msg.data narrowed to ChannelGroupDeletedPayload.
    const unsubGroupDeleted = wsService.on('channel_group_deleted', (msg) => {
      useChannelStore.getState().removeChannelGroup(msg.data.group_id);
    });

    // Channels reordered — msg.data narrowed to ChannelsReorderedPayload.
    // channels array is schema-required, each entry validated against
    // ChannelReorderEntrySchema. No inline cast needed.
    const unsubChannelsReordered = wsService.on('channels_reordered', (msg) => {
      useChannelStore.getState().reorderChannels(
        msg.data.channels.map((c) => ({
          channel_id: c.channel_id,
          group_id: c.group_id,
          position: c.position,
        }))
      );
    });

    // Roles reordered — msg.data narrowed to RolesReorderedPayload.
    //
    // The payload carries only the ids the actor moved and no positions (see
    // RolesReorderedSchema), so the new hierarchy can only come from a refetch;
    // this is what makes a concurrent admin's reorder land in this client.
    // Deliberately NOT gated on activeServerId: the server-settings overlay is
    // opened with an explicit serverId and can be showing a server that is not
    // the active one, which is exactly the window this handler exists to close.
    // `fetchRoles` swallows its own errors and never rejects, so `void` is the
    // whole of the error handling it needs.
    const unsubRolesReordered = wsService.on('roles_reordered', (msg) => {
      permissionRefresh.rolesChanged(msg.data.server_id);
    });

    // Role created / deleted — the role SET changed, which is what the reorder
    // band is derived from, so these two are correctness for the hierarchy rail
    // rather than mere freshness.
    //
    // Without them a rail built before the change keeps rendering a stale band.
    // On Apply that produces one of two bad outcomes, and the quiet one is the
    // dangerous one: a payload naming a DELETED role trips the server's
    // `affected != len` rollback and returns 404, which the store maps to
    // `unexpected` — the draft is preserved and every retry fails identically,
    // a dead end until the panel is reopened. A payload MISSING a role that
    // belongs to the band is worse: the server renumbers only the named ids and
    // leaves the omitted one where it is, committing duplicate positions with
    // HTTP 200 and no error anywhere.
    //
    // Refetching narrows that window; it does not close it, because a role can
    // still be created between the last event and the Apply click. The Apply
    // path therefore reconciles before it builds (see RoleHierarchyList).
    //
    // `role_updated` stays schema-only: it changes a role's attributes, not the
    // set of roles the band is drawn from. The voice menus compare the viewer's
    // rank (`max_role_position`, from the roles GET) with the target's (from the
    // member list), so `role_assigned` and `role_unassigned` refetch the roles
    // when they name the viewer, and the member list when it is that server's
    // and the server is in view (Security#71).
    const unsubRoleCreated = wsService.on('role_created', (msg) => {
      permissionRefresh.rolesChanged(msg.data.server_id);
    });

    const fullRbacRefresh = (serverId: string) => {
      permissionRefresh.rbacChanged(serverId, {
        refreshRoles: true,
        refreshServerPerms: true,
        refreshChannels: true,
        refreshServers: true,
        refreshMembers: true,
        refreshChannelMembers: true,
      });
    };

    const unsubRoleUpdated = wsService.on('role_updated', (msg) => {
      fullRbacRefresh(msg.data.server_id);
    });

    const unsubRoleDeleted = wsService.on('role_deleted', (msg) => {
      permissionRefresh.rolesChanged(msg.data.server_id);
      permissionRefresh.rbacChanged(msg.data.server_id, {
        refreshServerPerms: true,
        refreshChannels: true,
        refreshServers: msg.data.server_id === useServerStore.getState().activeServerId,
        refreshMembers: true,
        refreshChannelMembers: true,
      });
    });

    // A bulk role change sends one event per member, so permissionRefresh
    // coalesces the refetch burst per server. Self-targeted changes coalesce
    // roles through rolesChanged and refresh effective permissions, channels,
    // servers (when active), and members.
    const refetchRanks = ({ server_id, user_id }: { server_id: string; user_id: string }) => {
      if (user_id === useUserStore.getState().user?.id) {
        permissionRefresh.rolesChanged(server_id);
        permissionRefresh.rbacChanged(server_id, {
          refreshServerPerms: true,
          refreshChannels: true,
          refreshServers: server_id === useServerStore.getState().activeServerId,
          refreshMembers: true,
          refreshChannelMembers: true,
        });
        return;
      }
      permissionRefresh.rbacChanged(server_id, {
        refreshMembers: true,
        refreshChannelMembers: true,
      });
    };
    const unsubRoleAssigned = wsService.on('role_assigned', (msg) => refetchRanks(msg.data));
    const unsubRoleUnassigned = wsService.on('role_unassigned', (msg) => refetchRanks(msg.data));

    const unsubChannelPermissionsUpdated = wsService.on('channel_permissions_updated', (msg) => {
      permissionRefresh.channelPermissionsUpdated(msg.data.server_id, msg.data.channel_ids);
    });

    const unsubOwnershipTransferred = wsService.on('ownership_transferred', (msg) => {
      fullRbacRefresh(msg.data.server_id);
    });

    const unsubOwnershipTransferReversed = wsService.on('ownership_transfer_reversed', (msg) => {
      fullRbacRefresh(msg.data.server_id);
    });

    // Permission-change events (#3456). The payloads carry no direction and no
    // permission data: they only say "re-read", and the schedule (jitter, drop
    // while pending, debounce, no retry) lives in `permissionRefresh`.
    const unsubServerPermissionsChanged = wsService.on('server_permissions_changed', (msg) => {
      permissionRefresh.serverPermissionsChanged(msg.data.server_id);
    });

    const unsubPermissionsChanged = wsService.on('permissions_changed', () => {
      permissionRefresh.ownPermissionsChanged();
    });

    // Server deleted — msg.data narrowed to ServerDeletedPayload.
    const unsubServerDeleted = wsService.on('server_deleted', (msg) => {
      useServerStore.getState().removeServer(msg.data.server_id);
      useVoiceStore.getState().pruneServerVoiceState(msg.data.server_id);
    });

    // Member removed — msg.data narrowed to MemberRemovedPayload.
    const unsubMemberRemoved = wsService.on('member_removed', (msg) => {
      const { server_id: serverId, user_id: removedUserId } = msg.data;

      const selfId = useUserStore.getState().user?.id;
      if (removedUserId === selfId) {
        // Current user was removed/left — purge server data entirely
        useServerStore.getState().removeServer(serverId);
        useVoiceStore.getState().pruneServerVoiceState(serverId);
      } else {
        // Another member was removed — update the member list
        const activeServerId = useServerStore.getState().activeServerId;
        if (serverId === activeServerId) {
          useMemberStore.getState().removeMember(removedUserId, serverId);
        } else {
          useMemberStore
            .getState()
            .invalidateChannelMembersForServer(
              serverId,
              useChannelStore.getState().channelIdsByServer[serverId]
            );
        }
      }
    });

    // Member timeout changed; msg.data narrowed to MemberTimeoutPayload.
    const unsubMemberTimeout = wsService.on('member_timeout', (msg) => {
      const { server_id: serverId, user_id: userId, timed_out_until: timedOutUntil } = msg.data;
      const activeServerId = useServerStore.getState().activeServerId;
      if (serverId === activeServerId) {
        useMemberStore.getState().setMemberTimeout(userId, timedOutUntil ?? null, serverId);
      } else {
        useMemberStore
          .getState()
          .invalidateChannelMembersForServer(
            serverId,
            useChannelStore.getState().channelIdsByServer[serverId]
          );
      }
    });

    // Lightweight unread notification handler — from server subscription
    const unsubUnreadNotify = wsService.on('unread_notify', (msg) => {
      handleUnreadNotify(msg);
    });

    // Key needed handler — auto-process pending key requests for new members
    const unsubKeyNeeded = wsService.on('key_needed', (msg) => {
      // PII/metadata-minimization (CWE-532): KeyNeededPayload carries server_id +
      // user_id + channel_ids, which together reveal key-distribution access
      // patterns. Log only the channel count — sufficient for debugging without
      // creating a per-user correlation record. See internal-reference
      console.debug(
        '[WebSocket] key_needed event received, channel_count:',
        msg.data.channel_ids.length
      );
      if (e2eeService.isInitialized) {
        e2eeService.processPendingKeyRequests().catch((err) => {
          console.debug('[WebSocket] processPendingKeyRequests failed:', err);
        });
      } else {
        console.debug('[WebSocket] key_needed ignored — E2EE not initialized');
      }
    });

    // Key revocation — msg.data narrowed to KeyRevocationPayload. ALL
    // fields are .optional() in the schema (two emit shapes: server-channel
    // rotation vs friend-block). The handler is a no-op when channel_id
    // is absent (friend-block branch) — that's the intended structural
    // behavior, not a defensive guard.
    const unsubKeyRevocation = wsService.on('key_revocation', (msg) => {
      const data = msg.data;
      const channelId = data.channel_id;

      if (!channelId) return;
      console.debug(
        '[WebSocket] key_revocation:',
        channelId,
        'new_epoch:',
        data.new_epoch,
        'reason:',
        data.reason
      );

      // Invalidate cached key for this channel
      e2eeService.invalidateChannelKey(channelId);

      // Dispatch event for rotation coordinator
      globalThis.dispatchEvent(
        new CustomEvent('e2ee-key-rotation', {
          detail: {
            channelId,
            newEpoch: data.new_epoch,
            removedUserId: data.removed_user_id,
            reason: data.reason,
          },
        })
      );
    });

    // Key delivered — msg.data narrowed to KeyDeliveredPayload.
    // channel_id + user_id are schema-required UUIDs.
    const unsubKeyDelivered = wsService.on('key_delivered', (msg) => {
      const { channel_id: channelId, user_id: targetUserId } = msg.data;

      // Only act if this key delivery is for the current user
      const selfId = useUserStore.getState().user?.id;
      if (targetUserId !== selfId) return;

      // Invalidate the cached key so it gets re-fetched
      e2eeService.invalidateChannelKey(channelId);

      // Dispatch event so ChatView can re-fetch and decrypt messages
      globalThis.dispatchEvent(new CustomEvent('e2ee-key-delivered', { detail: { channelId } }));
    });

    // Preferences updated handler — another device pushed new preferences
    const unsubPreferencesUpdated = wsService.on('preferences_updated', () => {
      void preferencesSyncService.fetchAndApply();
    });

    // Saved GIFs updated handler — another device saved/removed a GIF
    const unsubSavedGifsUpdated = wsService.on('saved_gifs_updated', () => {
      void savedGifsSyncService.fetchAndApply();
    });

    // Friend organization updated — another device changed categories (#324)
    const unsubFriendOrgUpdated = wsService.on('friend_organization_updated', () => {
      void friendOrgSyncService.fetchAndApply();
    });

    const unsubLinkPreviewPolicyUpdated = wsService.on('link_preview_policy_updated', (msg) => {
      void linkPreviewPolicySyncService.handleRemoteUpdate(msg.data.version);
    });
    const unsubConnectionVaultUpdated = wsService.on('connection_vault_updated', (msg) => {
      void import('../../services/system/connectionVaultSync').then(
        ({ connectionVaultSyncService }) =>
          connectionVaultSyncService.handleRemoteUpdate(msg.data.version)
      );
    });

    const unsubPresenceOverridesUpdated = wsService.on('presence_overrides_updated', (msg) => {
      void presenceOverrideSyncService.handleRemoteUpdate(msg.data.version).catch(() => {
        console.warn('[PresenceOverrideSync] remote-update refetch failed');
      });
    });

    // Entitlements changed (#1297) — server pushes the full capability set on
    // any tier change. The wire payload is validated at the dispatch boundary,
    // so update the store directly — no re-fetch round-trip.
    // Once billing details are loaded (#2033), any push re-reads the subscription:
    // a cancel, resume, payment recovery or a code-covered purchase changes the
    // row without changing the tier, and only the read can show it.
    const unsubEntitlements = wsService.on('entitlements_changed', (msg) => {
      useSubscriptionStore.getState().setEntitlement(msg.data);
      const billing = useBillingStore.getState();
      if (billing.pending || billing.me !== null) void billing.fetchMe();
    });

    // Wing seats (#2033 PR-5): both events carry ids only, so re-read /me.
    // A new invite also nudges, once, unless the user is in DND (presence or
    // notification settings), as friend_request_received does. No nav dot.
    const unsubSeatInvite = wsService.on('subscription_seat_invite', (msg) => {
      void useBillingStore.getState().fetchMe();
      if (isDoNotDisturb()) return;
      notificationSoundService.play('friend-request');
      if (desktopNotificationService.shouldNotifyAccount()) {
        desktopNotificationService.notify({
          title: 'Wing invite',
          senderDisplayName: 'Concord',
          body: 'A friend invited you to their Wing. Open Settings ▸ Subscription to answer.',
          targetType: 'account',
          targetId: msg.data.invite_id,
          senderId: '',
        });
      }
    });
    const unsubSeatUpdated = wsService.on('subscription_seat_updated', () => {
      void useBillingStore.getState().fetchMe();
    });
    const unsubBoostSlotUpdated = wsService.on('subscription_boost_slot_updated', () => {
      void useBillingStore.getState().fetchMe();
    });
    const unsubGraceStarted = wsService.on('subscription_grace_started', () => {
      void useBillingStore.getState().fetchMe();
      void useSubscriptionStore.getState().hydrate();
    });

    // A purge event can be lost if the server exits before its in-memory
    // delivery retry completes. On an interruption, discard every locally
    // known server channel's plaintext, including channels that are no longer
    // mounted. The mounted channel refetches on connection-recovered; other
    // channels refetch when opened. Fence in-flight decrypts and search
    // backfills through the same scope-loss path used by a live purge.
    let serverScopesClearedForOutage = false;

    // Re-hydrate the entitlement set on every WS (re)connect so the capability
    // set converges after a reconnect — independent of whether a live
    // entitlements_changed push was delivered before the socket dropped (e.g. a
    // downgrade push racing the server's DisconnectUser). hydrate() fails closed
    // to the free floor, so a failed/raced re-hydrate never escalates. (#1297 /
    // Gitar review: hydratePostLogin only covers fresh login/SSO/restore.)
    let hasCompletedInitialConnect = false;
    const unsubEntitlementsResync = wsService.onConnectionChange((state) => {
      if (
        state === ConnectionState.DISCONNECTED ||
        state === ConnectionState.RECONNECTING ||
        state === ConnectionState.ERROR
      ) {
        if (!serverScopesClearedForOutage) {
          const channelState = useChannelStore.getState();
          const serverIds = new Set(Object.keys(channelState.channelIdsByServer));
          for (const channel of channelState.channels) serverIds.add(channel.server_id);
          for (const serverId of serverIds) clearServerScopes(serverId, true);
          serverScopesClearedForOutage = true;
        }
      } else if (state === ConnectionState.CONNECTED) {
        serverScopesClearedForOutage = false;
      }
      if (
        state === ConnectionState.DISCONNECTED ||
        state === ConnectionState.RECONNECTING ||
        state === ConnectionState.CONNECTED ||
        state === ConnectionState.ERROR
      ) {
        useRichPresenceStore.getState().clearAllOtherPresence();
      }
      if (state === ConnectionState.CONNECTED) {
        const isReconnect = hasCompletedInitialConnect;
        hasCompletedInitialConnect = true;
        useSubscriptionStore
          .getState()
          .hydrate(undefined, isReconnect ? { force: true } : { allowFreshCache: true })
          .then(() => {
            // A push lost during the outage is never seen (#2033), so the
            // reconnect hydrate re-reads loaded billing details too.
            const billing = useBillingStore.getState();
            if (billing.pending || billing.me !== null) return billing.fetchMe();
            return undefined;
          })
          .catch((err) => {
            // hydrate() is internally fail-closed and never rejects; this handler
            // only satisfies no-floating-promises without the `void` operator (S3735).
            console.debug('entitlement re-hydrate on reconnect failed:', err);
          });
      }
    });

    const richPresenceSelfId = () =>
      wsService.getConnectionInfo()?.userId ?? useUserStore.getState().user?.id;

    // Presence snapshot — msg.data narrowed to PresenceSnapshotPayload.
    // Both `users` (enhanced) and `online_user_ids` (legacy back-compat)
    // are schema-optional; the handler prefers `users` when present.
    const unsubPresenceSnapshot = wsService.on('presence_snapshot', (msg) => {
      const selfId = richPresenceSelfId();
      const { users, online_user_ids: onlineUserIds } = msg.data;
      useRichPresenceStore
        .getState()
        .replaceOtherPresence(buildOtherPresenceFromSnapshot(users, selfId));

      // #803: selfStatus is the source of truth MemberList/UserPopover read for
      // the self-user, but nothing reconciled it with the server — so a stale or
      // default value left the connected user showing Offline. The server's
      // snapshot includes self via resolveVisibleStatus, which is self-aware: the
      // self viewer always gets their REAL status (online/dnd/invisible), never
      // the broadcast-to-others 'offline'. So it is safe to adopt the self entry
      // here. The `presence` broadcast handler below intentionally still skips
      // self (that path carries raw status and is not self-aware).
      if (users) applyEnhancedPresenceSnapshot(users, selfId);
      else if (onlineUserIds) applyLegacyPresenceSnapshot(onlineUserIds, selfId);
    });

    // Presence change — msg.data narrowed to PresencePayload.
    // user_id (UUID) + status (PresenceStatusSchema enum) are schema-required.
    const unsubPresence = wsService.on('presence', (msg) => {
      const { user_id: userId, status, timestamp } = msg.data;

      // The server sends the real status to a user's own devices as the
      // acknowledgement of a successful status change. Other viewers receive
      // offline for Invisible, so never adopt an offline self broadcast.
      const selfId = useUserStore.getState().user?.id;
      if (userId === selfId) {
        if (status !== 'offline') {
          useMemberStore.getState().setSelfStatus(status);
        }
        return;
      }

      useMemberStore.getState().setUserStatus(userId, status);

      if (status === 'offline' && timestamp) {
        useMemberStore.getState().setUserLastSeen(userId, timestamp);
      }

      // Also update DM participant and friend presence
      useDMStore.getState().updateParticipantProfile(userId, { status });
      useFriendStore.getState().updateFriendPresence(userId, status);
    });

    // Server online counts handler — updates online_count on server objects after presence changes
    const unsubServerOnlineCounts = wsService.on('server_online_counts', (msg) => {
      // msg.data is narrowed to ServerOnlineCountsPayload via generic on()
      const counts = msg.data.counts;
      if (counts) {
        useServerStore.getState().updateOnlineCounts(counts);
      }
    });

    // Server voice counts handler — updates voice counts for tooltip display
    const unsubServerVoiceCounts = wsService.on('server_voice_counts', (msg) => {
      // msg.data is narrowed to ServerVoiceCountsPayload via generic on()
      const counts = msg.data.counts;
      if (counts) {
        useVoiceStore.getState().setServerVoiceCounts(counts);
      }
    });

    // Voice roster bootstrap snapshot handler (v2-only)
    const unsubVoiceRosterSnapshot = wsService.on('voice_roster_snapshot', (msg) => {
      if (msg.data.self_soft_disconnect) {
        const uid = useUserStore.getState().user?.id;
        if (uid) void globalThis.electron?.consumePendingUpdateRejoin?.(uid);
      }
      useVoiceStore
        .getState()
        .applyVoiceRosterSnapshot(msg.data, captureAuthLifecycle().authGeneration);
    });

    // Voice state update handler — from control plane via NATS
    const unsubVoiceState = wsService.on('voice_state_update', (msg) => {
      handleVoiceStateUpdate(msg);
    });

    // Voice move handler (#487) — directed signal: leave current VC, join target.
    const unsubVoiceMove = wsService.on('voice_move', (msg) => {
      handleVoiceMove(msg);
    });

    // Channel access revoked handler (#487 P4) — directed signal: purge the
    // channel from the sidebar + cached messages + cached key, leave voice if in it.
    const unsubChannelAccessRevoked = wsService.on('channel_access_revoked', (msg) => {
      handleChannelAccessRevoked(msg);
    });

    // ── DM event handlers ──────────────────────────────────────────────

    // DM message handler (mirrors 'message' handler for server channels)
    const unsubDMMessage = wsService.on('dm_message', (msg) => {
      // msg.data narrowed to DMMessagePayload — conversation_id + user_id
      // are schema-required UUIDs; the PR #704 runtime guards (length/typeof
      // checks) are now structurally guaranteed at the dispatch boundary.
      // channel_id is an optional back-compat alias; conversation_id is the
      // canonical key.
      const data = msg.data;
      const conversationId = data.conversation_id;
      if (!conversationId) return;

      const messageId = data.id || crypto.randomUUID();
      if (findStoredMessage(conversationId, messageId)) return;

      const dmKeyVersion = data.key_version;
      const baseMessage = {
        id: messageId,
        channel_id: conversationId,
        user_id: data.user_id,
        username: data.username || 'Unknown',
        display_name: data.display_name ?? undefined,
        avatar_url: data.avatar_url ?? undefined,
        server_tag: data.server_tag ?? undefined,
        key_version: dmKeyVersion,
        attachments: data.attachments || undefined,
        created_at: data.created_at || new Date().toISOString(),
        updated_at: data.updated_at || new Date().toISOString(),
      };

      // Update conversation list preview (keeps thread list in sync)
      const lastMessagePreview = {
        content: data.content || '',
        userId: data.user_id,
        username: data.username || 'Unknown',
        createdAt: data.created_at || new Date().toISOString(),
        ...(dmKeyVersion ? { keyVersion: dmKeyVersion } : {}),
        ...(data.attachments?.length
          ? {
              attachmentType: data.attachments[0].file_type,
              attachmentMime: data.attachments[0].mime_type,
            }
          : {}),
      };

      const selfId = useUserStore.getState().user?.id;
      const shouldSurfaceNotification = shouldSurfaceDMNotification(data, conversationId);
      const shouldNotifyDesktop =
        shouldSurfaceNotification && shouldShowDMDesktopNotification(conversationId);

      if (shouldSurfaceNotification) {
        notificationSoundService.play('dm', { focused: true });
      }

      // Keep the row present while decrypting so a newer edit can supersede
      // this operation without being dropped by updateMessage.
      addMessage(conversationId, {
        ...baseMessage,
        content: '',
        decryptFailed: false,
        pendingKeys: false,
      });
      pendingMessagePlaceholders.set(messageContentPlaceholderKey(conversationId, baseMessage.id), {
        channelId: conversationId,
        messageId: baseMessage.id,
      });
      decryptAndStoreMessageContent({
        channelId: conversationId,
        messageId: baseMessage.id,
        ciphertext: data.content ?? '',
        keyVersion: dmKeyVersion,
        storeContent: (content) => storeMessageContent(conversationId, baseMessage.id, content),
        operation: beginMessageContentOperation(
          messageContentOperationOwner,
          conversationId,
          baseMessage.id,
          'message-content'
        ),
        onPlaintext: (text, gifSlug) =>
          notifyDMMessagePreview(conversationId, data, text, gifSlug, shouldNotifyDesktop),
        onDecryptFailed: () =>
          notifyDMMessagePreview(conversationId, data, '', undefined, shouldNotifyDesktop),
        onSettled: () => settleMessagePlaceholder(conversationId, baseMessage.id),
      });

      // Bump conversation to the top of the DM list with updated preview.
      // No-ops gracefully if the conversation isn't in state yet (initial-load race).
      // Only bump for messages from OTHER users — local sends already bumped optimistically.
      if (data.user_id !== selfId) {
        useDMStore.getState().bumpConversation(conversationId, lastMessagePreview);
      }
    });

    // DM message ack handler — msg.data narrowed to DMMessageAckPayload.
    // nonce, id, conversation_id are all schema-required.
    const unsubDMAck = wsService.on('dm_message_ack', (msg) => {
      const data = msg.data;
      updateMessageStatus(data.conversation_id, data.nonce, 'delivered', data.id);
    });

    // DM message update handler — msg.data narrowed to DMMessageUpdatePayload.
    const unsubDMUpdate = wsService.on('dm_message_update', (msg) => {
      const data = msg.data;
      if (!data.conversation_id || !data.id) return;
      const existingMessage = findStoredMessage(data.conversation_id, data.id);
      if (!existingMessage) {
        removeMessage(data.id);
        return;
      }
      if (!isEditableUserMessage(existingMessage)) {
        return;
      }
      const metadata = {
        ...(data.edited_at !== undefined && { edited_at: data.edited_at }),
        updated_at: data.updated_at || data.edited_at || new Date().toISOString(),
      };
      updateMessage(data.conversation_id, data.id, metadata);
      // Tombstone the prior plaintext before the asynchronous edit decrypt so
      // an older backfill cannot publish stale content in the interim.
      removeMessage(data.id);
      decryptAndStoreMessageContent({
        channelId: data.conversation_id,
        messageId: data.id,
        ciphertext: data.content,
        keyVersion: data.key_version,
        storeContent: (content) => storeMessageContent(data.conversation_id, data.id, content),
        operation: beginMessageContentOperation(
          messageContentOperationOwner,
          data.conversation_id,
          data.id,
          'message-content'
        ),
        onSettled: () => settleMessagePlaceholder(data.conversation_id, data.id),
      });
    });

    // DM message delete handler — msg.data narrowed to DMMessageDeletePayload.
    const unsubDMDelete = wsService.on('dm_message_delete', (msg) => {
      const data = msg.data;
      invalidateMessageContentOperation(
        messageContentOperationOwner,
        data.conversation_id,
        data.id
      );
      settleMessagePlaceholder(data.conversation_id, data.id);
      removeMessage(data.id);
      deleteMessage(data.conversation_id, data.id);
    });

    // DM typing indicator handler — msg.data narrowed to DMTypingPayload.
    const unsubDMTyping = wsService.on('dm_typing', (msg) => {
      const data = msg.data;
      setTyping(data.conversation_id, data.user_id, data.is_typing ?? false, data.username ?? '');
    });

    // DM unread notification — msg.data narrowed to DMUnreadNotifyPayload.
    // conversation_id is schema-required UUID; the runtime shape guard is
    // structural now.
    const unsubDMUnread = wsService.on('dm_unread_notify', (msg) => {
      const data = msg.data;
      const conversationId = data.conversation_id;
      const isDMMentioned = data.mentioned === true;

      // DND check: same rationale as in handleUnreadNotify — the broadest
      // suppression sits first.
      if (isDoNotDisturb()) return;

      // Mute check for DMs (#84 / epic #1029 close audit): a muted DM still
      // ACCUMULATES its hidden unread count so that unmuting later reveals
      // messages that arrived while muted. The ConversationList badge and the
      // ServerBar PM badge are render-gated on mute (nothing shows while muted),
      // and there is no unmute-time refetch to recover a dropped count — so
      // bailing here (the pre-audit behavior) permanently lost muted-window
      // unreads. Only the VISIBLE affordances are suppressed: the notification
      // sound, and the last-message preview advance (muting should make the
      // conversation feel quiet, not surface new content behind the user's
      // back — the original #84 intent).
      const muted = isDMMuted(conversationId);

      // Update last message preview if provided — skipped while muted per #84.
      if (!muted && data.last_message) {
        useDMStore.getState().updateLastMessage(conversationId, {
          content: data.last_message.content || '',
          userId: data.last_message.user_id || data.user_id || '',
          username: data.last_message.username || '',
          createdAt: data.last_message.created_at || new Date().toISOString(),
          keyVersion: data.last_message.key_version,
          attachmentType: data.last_message.attachment_type,
          attachmentMime: data.last_message.attachment_mime,
        });
      }

      if (conversationId === useDMStore.getState().activeConversationId) {
        useDMStore.getState().clearUnread(conversationId);
        useUnreadStore.getState().clearUnread(conversationId);
        return;
      }

      useDMStore.getState().incrementUnread(conversationId);
      if (isDMMentioned) {
        useUnreadStore.getState().incrementMention(conversationId);
      }

      // Notification sound for unfocused DM messages — silenced while muted.
      if (!muted) {
        notificationSoundService.play('dm');
      }
    });

    // DM conversation created — msg.data narrowed to DMConversationCreatedPayload.
    // The conversation envelope (id, is_group, created_at, participants) is
    // schema-validated at the dispatch boundary, so the per-field runtime
    // guards are structural now. Each participant in the array is
    // schema-narrowed to ParticipantSchema — no per-element type guard needed.
    const unsubDMConvCreated = wsService.on('dm_conversation_created', (msg) => {
      const conv = msg.data.conversation;
      // participants is schema-optional (server may omit on empty
      // conversations) — default to [] so map() is safe and the store gets
      // a normalized empty array rather than undefined.
      const participants = (conv.participants ?? []).map((p) => ({
        userId: p.user_id,
        username: p.username,
        displayName: p.display_name ?? undefined,
        avatarUrl: p.avatar_url ?? undefined,
        colorScheme: p.color_scheme ?? undefined,
        serverTag: p.server_tag ?? undefined,
        role: p.role,
      }));

      useDMStore.getState().addConversation({
        id: conv.id,
        isGroup: conv.is_group,
        isPersonal: conv.is_personal ?? false,
        name: conv.name ?? null,
        participants,
        iconUrl: conv.icon_url ?? undefined,
        createdBy: conv.created_by ?? undefined,
        lastMessage: null,
        unreadCount: 0,
        createdAt: conv.created_at,
      });
    });

    // DM participant added — msg.data narrowed to DMParticipantAddedPayload.
    // conversation_id + user_id schema-required; username/display_name/etc
    // are cast-only fields (server omits, handler tolerates absence).
    const unsubDMParticipantAdded = wsService.on('dm_participant_added', (msg) => {
      const data = msg.data;
      const conversationId = data.conversation_id;

      const dmStore = useDMStore.getState();
      const conv = dmStore.conversations.find((c) => c.id === conversationId);
      if (!conv) {
        console.debug(
          '[WebSocket] dm_participant_added: conversation not loaded, fetching',
          conversationId
        );
        dmStore.fetchConversations();
        return;
      }

      // Add participant locally if not already present
      if (!conv.participants.some((p) => p.userId === data.user_id)) {
        dmStore.updateConversation(conversationId, {
          participants: [
            ...conv.participants,
            {
              userId: data.user_id,
              username: data.username || 'Unknown',
              displayName: data.display_name ?? undefined,
              avatarUrl: data.avatar_url ?? undefined,
              colorScheme: data.color_scheme ?? undefined,
              role: 'member',
            },
          ],
        });
      }
    });

    // DM participant removed — msg.data narrowed to DMParticipantRemovedPayload.
    const unsubDMParticipantRemoved = wsService.on('dm_participant_removed', (msg) => {
      const { conversation_id: conversationId, user_id: removedUserId } = msg.data;

      // Check if we were the one removed
      const currentUser = useUserStore.getState().user;
      if (removedUserId === currentUser?.id) {
        useDMStore.getState().removeConversation(conversationId);
        useVoiceStore.getState().pruneDMVoiceState(conversationId);
        return;
      }

      // Remove participant from conversation locally
      const dmStore = useDMStore.getState();
      const conv = dmStore.conversations.find((c) => c.id === conversationId);
      if (conv) {
        dmStore.updateConversation(conversationId, {
          participants: conv.participants.filter((p) => p.userId !== removedUserId),
        });
      }
    });

    // DM member role changed — msg.data narrowed to DMRoleChangedPayload.
    // role is z.enum(['admin', 'member']) so the cast is gone.
    const unsubDMRoleChanged = wsService.on('dm_role_changed', (msg) => {
      const { conversation_id: conversationId, user_id: userId, role } = msg.data;

      const dmStore = useDMStore.getState();
      const conv = dmStore.conversations.find((c) => c.id === conversationId);
      if (conv) {
        dmStore.updateConversation(conversationId, {
          participants: conv.participants.map((p) => (p.userId === userId ? { ...p, role } : p)),
        });
      }
    });

    // DM group deleted — msg.data narrowed to DMGroupDeletedPayload.
    const unsubDMGroupDeleted = wsService.on('dm_group_deleted', (msg) => {
      useDMStore.getState().removeConversation(msg.data.conversation_id);
      useVoiceStore.getState().pruneDMVoiceState(msg.data.conversation_id);
    });

    // Group DM name/icon updated — msg.data narrowed to DMConversationUpdatedPayload.
    // Always target the canonical route derived from the validated UUID so a
    // crafted icon_url cannot invalidate unrelated media cache entries.
    const unsubDMConvUpdated = wsService.on('dm_conversation_updated', (msg) => {
      const data = msg.data;
      const iconPath = `/api/v1/media/dm-icons/${data.conversation_id}`;
      if (data.icon_url) {
        invalidateAuthenticatedMediaUrl(iconPath);
      } else if (data.icon_url === null) {
        evictAuthenticatedMediaUrl(iconPath);
      }
      useDMStore.getState().updateConversation(data.conversation_id, {
        ...(data.name !== undefined ? { name: data.name } : {}),
        ...(data.icon_url !== undefined ? { iconUrl: data.icon_url ?? undefined } : {}),
      });
    });

    // DM subscribed confirmation
    const unsubDMSubscribed = wsService.on('dm_subscribed', (msg) => {
      // msg.data is narrowed to DMSubscribedPayload via generic on()
      console.debug(
        '[WebSocket] Subscribed to DM:',
        msg.data.conversation_id || msg.data.channel_id
      );
    });

    // ── Friend event handlers ────────────────────────────────────────────

    // msg.data narrowed to FriendRequestPayload via the FriendRequestReceivedSchema.
    // id, from_user_id, from_username, created_at are schema-required.
    //
    // NOTE(#981): to_user_id and to_username are .optional() in the schema
    // pending the server-side fix that emits them. Until that lands, drop
    // records missing the to_* fields rather than polluting the request
    // list with one-sided records. Once #981 is fixed (server emits
    // to_* fields), tighten the schema to required and remove this guard.
    const unsubFriendRequestReceived = wsService.on('friend_request_received', (msg) => {
      const data = msg.data;

      // Play the friend-request sound up front (#1955). The event is delivered
      // over this authenticated user's socket, so a request genuinely arrived —
      // the sound must not depend on the to_* fields the server doesn't emit yet
      // (#981). The to_* guard below only suppresses the one-sided LIST record,
      // not the notification; keeping the sound here means it fires even while
      // the record is dropped. It still honors presence DND (DND suppresses ALL
      // notification surfacing — see isDoNotDisturb above).
      if (!isDoNotDisturb()) {
        notificationSoundService.play('friend-request');
      }

      if (!data.to_user_id || !data.to_username) {
        // PII-minimization (CWE-532): never log the full payload — it carries
        // from_username / from_display_name / from_avatar_url. Emit only the
        // request id + structural flags identifying which to_* fields were
        // missing. See internal-reference
        console.warn('friend_request_received: missing to_* fields (see #981)', {
          id: data.id,
          has_to_user_id: !!data.to_user_id,
          has_to_username: !!data.to_username,
        });
        return;
      }
      useFriendStore.getState().addRequest({
        id: data.id,
        fromUserId: data.from_user_id,
        fromUsername: data.from_username,
        fromDisplayName: data.from_display_name ?? undefined,
        fromAvatarUrl: data.from_avatar_url ?? undefined,
        fromServerTag: data.from_server_tag ?? null,
        toUserId: data.to_user_id,
        toUsername: data.to_username,
        toDisplayName: data.to_display_name ?? undefined,
        toAvatarUrl: data.to_avatar_url ?? undefined,
        toServerTag: data.to_server_tag ?? null,
        direction: 'received',
        createdAt: data.created_at,
      });
    });

    // msg.data narrowed to FriendRequestAcceptedPayload. Schema is permissive
    // (flat + nested forms both accepted). Handler branches on which form
    // arrived. Backend currently emits flat form.
    const unsubFriendRequestAccepted = wsService.on('friend_request_accepted', (msg) => {
      const data = msg.data;
      const store = useFriendStore.getState();

      // Remove the pending request (backend sends "id", not "request_id")
      const requestId = data.request_id || data.id;
      if (requestId) {
        store.removeRequest(requestId);
      }

      // Add the new friend — handle both nested and flat payload formats.
      if (data.friend) {
        store.addFriend({
          id: data.friend.id,
          userId: data.friend.user_id,
          username: data.friend.username,
          displayName: data.friend.display_name ?? undefined,
          avatarUrl: data.friend.avatar_url ?? undefined,
          colorScheme: data.friend.color_scheme ?? undefined,
          serverTag: data.friend.server_tag ?? null,
          status: data.friend.status || 'offline',
        });
      } else if (data.user_id && data.username) {
        store.addFriend({
          id: requestId || '',
          userId: data.user_id,
          username: data.username,
          displayName: data.display_name ?? undefined,
          avatarUrl: data.avatar_url ?? undefined,
          colorScheme: data.color_scheme ?? undefined,
          serverTag: data.server_tag ?? null,
          status: 'online',
        });
      }
    });

    // msg.data narrowed to FriendRemovedPayload — user_id is schema-required.
    const unsubFriendRemoved = wsService.on('friend_removed', (msg) => {
      const friendStore = useFriendStore.getState();
      friendStore.removeFriendByUserId(msg.data.user_id);
      const updated = useFriendStore.getState();
      if (updated.friendsHydrated) {
        // Full prune is safe only once the friend roster has hydrated.
        const validFriendIds = updated.friends.map((f) => f.userId);
        useFriendOrgStore.getState().pruneFriends(validFriendIds);
      } else {
        // Before hydration, remove only the explicitly removed friend so
        // an empty roster cannot wipe existing category assignments.
        useFriendOrgStore.getState().removeFriend(msg.data.user_id);
      }
    });

    // msg.data narrowed to FriendCodeClaimedPayload.
    // Known bug per ws-events.ts FriendCodeClaimedSchema comment: server
    // emits FLAT claimer fields but this handler currently only handles
    // the NESTED `friend`/`request` form. Schema accepts both shapes;
    // handler short-circuits silently on flat-form. Phase E follow-up tracks
    // wiring up flat-form admission.
    const unsubFriendCodeClaimed = wsService.on('friend_code_claimed', (msg) => {
      const data = msg.data;
      const store = useFriendStore.getState();

      if (data.status === 'accepted' && data.friend) {
        // Auto-accepted: add directly to friends list
        store.addFriend({
          id: data.friend.id,
          userId: data.friend.user_id,
          username: data.friend.username,
          displayName: data.friend.display_name ?? undefined,
          avatarUrl: data.friend.avatar_url ?? undefined,
          colorScheme: data.friend.color_scheme ?? undefined,
          serverTag: data.friend.server_tag ?? null,
          status: data.friend.status || 'offline',
        });
      } else if (data.status === 'pending' && data.request) {
        // Pending: add to incoming requests. to_* fields may be missing per
        // #981 — fall back to empty string.
        store.addRequest({
          id: data.request.id,
          fromUserId: data.request.from_user_id,
          fromUsername: data.request.from_username,
          fromDisplayName: data.request.from_display_name ?? undefined,
          fromAvatarUrl: data.request.from_avatar_url ?? undefined,
          fromServerTag: data.request.from_server_tag ?? null,
          toUserId: data.request.to_user_id ?? '',
          toUsername: data.request.to_username ?? '',
          toDisplayName: data.request.to_display_name ?? undefined,
          toAvatarUrl: data.request.to_avatar_url ?? undefined,
          toServerTag: data.request.to_server_tag ?? null,
          direction: 'received',
          createdAt: data.request.created_at,
        });
      }

      // Refresh friend code use counts
      store.refreshFriendCodeUseCounts();
    });

    // ── DM voice state update handler ────────────────────────────────────

    // msg.data narrowed to DMVoiceStateUpdatePayload — conversation_id + action
    // are schema-required (UUID + VoiceActionSchema enum).
    const unsubDMVoiceState = wsService.on('dm_voice_state_update', (msg) => {
      handleDMVoiceStateUpdate(msg, dmCallSoundState);
    });

    // Subscribed confirmation handler
    const unsubSubscribed = wsService.on('subscribed', (msg) => {
      // msg.data is narrowed to SubscribedPayload via generic on()
      console.debug('[WebSocket] Subscribed to channel:', msg.data.channel_id);
    });

    // Error handler — msg.data narrowed to ErrorPayload. All fields are
    // schema-optional; handler branches on the `epoch_revoked` code shape.
    const unsubError = wsService.on('error', (msg) => {
      const data = msg.data;
      if (data.code === 'epoch_revoked' && data.channel_id) {
        console.warn('[WebSocket] Epoch revoked for channel', data.channel_id, '→ re-fetching key');
        e2eeService.invalidateChannelKey(data.channel_id);
        globalThis.dispatchEvent(
          new CustomEvent('e2ee-key-rotation', {
            detail: {
              channelId: data.channel_id,
              newEpoch: data.current_epoch,
              reason: 'epoch_revoked',
            },
          })
        );
      } else if (!handleMessageStorageCapacityRefusal(data, updateMessage)) {
        console.error('WebSocket error:', summarizeWsServerError(data));
      }
    });

    // Session revoked handler — server forcefully terminated our session.
    // Routes through the recovery system instead of immediately resetting,
    // so the user sees diagnostic info and can restart cleanly.
    const unsubSessionRevoked = wsService.on('session_revoked', () => {
      console.warn('[WebSocket] Session revoked by server');
      wsService.disconnect();
      const store = useConnectionStore.getState();
      store.setDiagnostics({
        internet: 'ok',
        serverReachable: 'ok',
        tokenValid: 'failed',
        sessionRevoked: true,
        rendererStable: 'ok',
      });
      store.enterFatal();
    });

    // ── DM voice call ring handlers (#1209 plan task E3) ─────────────────
    // Each handler is implemented in services/voice/voiceService/callStateMachine.ts
    // (Task E2); this hook just wires the dispatch boundary. Payloads are
    // schema-validated upstream in websocketService.handleMessage per
    // internal-reference "WebSocket payload validation" — handlers
    // operate on already-narrowed types.
    const unsubDMVoiceCallInvited = wsService.on('dm_voice_call_invited', (msg) => {
      handleCallInvited(msg.data);
    });
    const unsubDMVoiceCallCanceled = wsService.on('dm_voice_call_canceled', (msg) => {
      handleCallCanceled(msg.data);
      if (msg.data.canceled_by !== 'someone_accepted') {
        useDMStore.getState().endCall(msg.data.conversation_id, msg.data.ring_id);
        refreshDMConversationPreviews();
      }
    });
    const unsubDMVoiceCallDeclined = wsService.on('dm_voice_call_declined', (msg) => {
      handleCallDeclined(msg.data);
    });
    const unsubDMVoiceCallTimedOut = wsService.on('dm_voice_call_timed_out', (msg) => {
      handleCallTimedOut(msg.data);
      useDMStore.getState().endCall(msg.data.conversation_id, msg.data.ring_id);
      refreshDMConversationPreviews();
    });

    // One timeline row per call (#98). A terminal event carries the stored row,
    // which takes the live row's place under the same ID.
    const unsubDMCallEvent = wsService.on('dm_call_event', (msg) => {
      const { conversation_id: conversationId, message_id, created_at } = msg.data;
      const row = { id: message_id, createdAt: created_at, payload: msg.data.call_event_payload };
      const dmStore = useDMStore.getState();
      if (!isLiveCallStatus(row.payload.status)) {
        const conversation = dmStore.conversations.find((c) => c.id === conversationId);
        addMessage(conversationId, callEventMessage(conversationId, row, conversation));
      }
      dmStore.applyCallEvent(conversationId, row);
    });

    // ── Rich presence — custom text status (#1233) ──────────────────────
    // Payloads are schema-validated upstream at the dispatch boundary, so
    // msg.data is already narrowed (no casts). The store keys other users'
    // custom text by user_id; the self slice is owned by the settings flow.
    const unsubRichPresenceUpdate = wsService.on('rich_presence_update', (msg) => {
      const selfId = richPresenceSelfId();
      if (msg.data.user_id === selfId) return;
      const { user_id: userId, ...entry } = msg.data;
      useRichPresenceStore.getState().setOtherPresence(userId, entry);
    });
    const unsubRichPresenceClear = wsService.on('rich_presence_clear', (msg) => {
      const selfId = richPresenceSelfId();
      if (msg.data.user_id === selfId) return;
      useRichPresenceStore.getState().clearOtherPresence(msg.data.user_id, msg.data.category);
    });

    // Cleanup handlers
    return () => {
      const callState = useVoiceStore.getState().callState;
      const backgroundRingtoneIsStillOwned =
        dmCallSoundState.backgroundRingtoneConversationId !== null &&
        (callState.kind === 'idle' ||
          ((callState.kind === 'outgoing-ringing' ||
            callState.kind === 'incoming-ringing' ||
            callState.kind === 'joining') &&
            callState.conversationId === dmCallSoundState.backgroundRingtoneConversationId));
      if (backgroundRingtoneIsStillOwned) {
        notificationSoundService.stopLoop('call-ringing');
      }
      unsubscribeDMCallSoundState();
      deactivateMessageContentOperationOwner(messageContentOperationOwner);
      for (const { channelId, messageId } of pendingMessagePlaceholders.values()) {
        const placeholder = useChatStore
          .getState()
          .messagesByChannel.get(channelId)
          ?.find((message) => message.id === messageId);
        if (
          placeholder?.content !== '' ||
          placeholder.decryptFailed !== false ||
          placeholder.pendingKeys !== false
        ) {
          continue;
        }
        deleteMessage(channelId, messageId);
        if (useChatStore.getState().messagesByChannel.get(channelId)?.length === 0) {
          useChatStore.getState().clearMessages(channelId);
        }
      }
      pendingMessagePlaceholders.clear();
      unsubMessage();
      unsubUpdate();
      unsubDelete();
      unsubChannelPurged();
      unsubDmPurged();
      unsubDMHidden();
      unsubDMCleared();
      unsubServerPurged();
      globalThis.removeEventListener('messages-purged', handleMessagesPurged);
      unsubReactionAdded();
      unsubReactionRemoved();
      unsubMessagePinned();
      unsubMessageUnpinned();
      unsubTyping();
      unsubAck();
      unsubMemberJoined();
      unsubProfileUpdated();
      unsubServerUpdated();
      unsubServerTierChanged();
      unsubAfterburnerPoolUpdated();
      unsubChannelUpdated();
      unsubChannelCreated();
      unsubChannelDeleted();
      unsubGroupCreated();
      unsubGroupUpdated();
      unsubGroupDeleted();
      unsubChannelsReordered();
      unsubRolesReordered();
      unsubRoleCreated();
      unsubRoleUpdated();
      unsubRoleDeleted();
      unsubRoleAssigned();
      unsubRoleUnassigned();
      unsubChannelPermissionsUpdated();
      unsubOwnershipTransferred();
      unsubOwnershipTransferReversed();
      unsubServerPermissionsChanged();
      unsubPermissionsChanged();
      permissionRefresh.dispose();
      unsubServerDeleted();
      unsubMemberRemoved();
      unsubMemberTimeout();
      unsubUnreadNotify();
      unsubKeyNeeded();
      unsubKeyRevocation();
      unsubKeyDelivered();
      unsubPreferencesUpdated();
      unsubSavedGifsUpdated();
      unsubFriendOrgUpdated();
      unsubLinkPreviewPolicyUpdated();
      unsubConnectionVaultUpdated();
      unsubPresenceOverridesUpdated();
      unsubEntitlements();
      unsubSeatInvite();
      unsubSeatUpdated();
      unsubBoostSlotUpdated();
      unsubGraceStarted();
      unsubEntitlementsResync();
      unsubPresenceSnapshot();
      unsubPresence();
      unsubServerOnlineCounts();
      unsubServerVoiceCounts();
      unsubVoiceRosterSnapshot();
      unsubVoiceState();
      unsubVoiceMove();
      unsubChannelAccessRevoked();
      unsubDMMessage();
      unsubDMAck();
      unsubDMUpdate();
      unsubDMDelete();
      unsubDMTyping();
      unsubDMUnread();
      unsubDMConvCreated();
      unsubDMParticipantAdded();
      unsubDMParticipantRemoved();
      unsubDMRoleChanged();
      unsubDMGroupDeleted();
      unsubDMConvUpdated();
      unsubDMSubscribed();
      unsubFriendRequestReceived();
      unsubFriendRequestAccepted();
      unsubFriendRemoved();
      unsubFriendCodeClaimed();
      unsubDMVoiceState();
      unsubDMVoiceCallInvited();
      unsubDMVoiceCallCanceled();
      unsubDMVoiceCallDeclined();
      unsubDMVoiceCallTimedOut();
      unsubDMCallEvent();
      unsubRichPresenceUpdate();
      unsubRichPresenceClear();
      unsubSubscribed();
      unsubError();
      unsubExpirationEvent();
      unsubDMExpirationEvent();
      unsubSessionRevoked();
    };
  }, [
    wsService,
    addMessage,
    updateMessage,
    updateMessageStatus,
    updateUserInMessages,
    deleteMessage,
    setTyping,
  ]);
}
