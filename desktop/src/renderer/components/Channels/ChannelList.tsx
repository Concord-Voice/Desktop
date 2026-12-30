import React, { useEffect, useRef, useMemo, useState, useCallback } from 'react';
import { ChevronDown, ChevronRight, X } from 'lucide-react';
import { VoiceDisconnectAvatar } from '../Voice/VoiceDisconnectBadge';
import { useChannelStore } from '../../stores/chat/channelStore';
import { useClientConfigStore } from '../../stores/ui/clientConfigStore';
import { useCanAccessNsfw } from '../../hooks/ui/useCanAccessNsfw';
import { useServerStore } from '../../stores/chat/serverStore';
import { useUnreadStore } from '../../stores/chat/unreadStore';
import {
  useNotificationPrefsStore,
  isChannelMutedInMaps,
} from '../../stores/ui/notificationPrefsStore';
import {
  useVoiceStore,
  type ChannelVoiceMember,
  channelVoiceMemberFromApi,
} from '../../stores/voice/voiceStore';
import { usePermissionStore } from '../../stores/chat/permissionStore';
import { useDraftMessageStore } from '../../stores/chat/draftMessageStore';
import { Permissions, hasPermission, MOVE_MEMBERS } from '../../utils/policy/permissions';
import { apiFetch } from '../../services/system/apiClient';
import { apiPath } from '../../services/system/apiPath';
import {
  captureAuthLifecycle,
  isSameAuthLifecycle,
} from '../../services/system/postLoginHydrationLifecycle';
import { describeAdminRefusal, type AnyRankRefusal } from '../Permissions/anyRankRefusal';
import { focusTargetIn } from '../ui/focusTarget';
import { moveVoiceParticipant } from '../../services/voice/voiceParticipantApi';
import { Channel, ChannelGroup } from '../../types/chat';
import { useAuthStore } from '../../stores/auth/authStore';
import { useUserStore } from '../../stores/auth/userStore';
import ChannelItem, { type VoiceMemberInfo } from './ChannelItem';
import VoiceParticipantContextMenu, {
  type VoiceMenuParticipant,
} from '../Voice/VoiceParticipantContextMenu';
import MemberProfileCard, { type ProfileCardMember } from '../Members/MemberProfileCard';
import './ChannelList.css';

/** MIME type carrying a dragged sidebar voice participant (#487 Scope B DnD). */
const PARTICIPANT_DND_MIME = 'application/concord-voice-participant';

async function fetchLegacyVoiceChannelParticipants(
  channelId: string,
  signal: AbortSignal,
  captured: ReturnType<typeof captureAuthLifecycle>,
  isCancelled: () => boolean,
  setChannelVoiceMembers: (channelId: string, members: ChannelVoiceMember[]) => void
): Promise<void> {
  try {
    const res = await apiFetch(apiPath`/api/v1/channels/${channelId}/voice/participants`, {
      signal,
    });
    if (
      isCancelled() ||
      !res.ok ||
      !isSameAuthLifecycle(captured) ||
      useVoiceStore.getState().hasVoiceRosterSnapshot
    ) {
      return;
    }
    const data = await res.json();
    if (
      isCancelled() ||
      !isSameAuthLifecycle(captured) ||
      useVoiceStore.getState().hasVoiceRosterSnapshot
    ) {
      return;
    }
    const members: ChannelVoiceMember[] = (data.participants || []).map(channelVoiceMemberFromApi);
    if (members.length > 0) {
      setChannelVoiceMembers(channelId, members);
    }
  } catch {
    // Non-critical — voice participants just won't show
  }
}

interface DraggedParticipant {
  participantUserId: string;
  sourceChannelId: string;
  sourceServerId: string;
}

// ─── Drag-and-drop helper functions (extracted to reduce cognitive complexity) ──

type ChannelUpdate = { channel_id: string; group_id: string | null; position: number };

interface InsertPos {
  targetId: string;
  side: 'before' | 'after';
  targetType: 'channel' | 'category' | 'gap';
}

interface PreparedCategoryMove {
  ordered: ChannelGroup[];
  destinationRank: number;
}

function prepareCategoryMove(
  channelGroups: ChannelGroup[],
  sourceId: string,
  insertPos: InsertPos
): PreparedCategoryMove | null {
  const ordered = [...channelGroups].sort((a, b) => a.position - b.position);
  const sourceGroup = ordered.find((group) => group.id === sourceId);
  const withoutSource = ordered.filter((group) => group.id !== sourceId);
  const targetIndex = withoutSource.findIndex((group) => group.id === insertPos.targetId);
  if (!sourceGroup || targetIndex === -1) return null;

  const destinationRank = insertPos.side === 'after' ? targetIndex + 1 : targetIndex;
  if (ordered.findIndex((group) => group.id === sourceId) === destinationRank) return null;

  withoutSource.splice(destinationRank, 0, sourceGroup);
  return { ordered: withoutSource, destinationRank };
}

function hasVisibleChannelContent(channels: Channel[], channelGroups: ChannelGroup[]): boolean {
  return channels.length > 0 || channelGroups.length > 0;
}

interface NegotiatedCategoryMoveRequest {
  serverId: string;
  sourceId: string;
  destinationRank: number;
  orderRevision: string;
  onSuccess: (move: { group: ChannelGroup; orderRevision: string }) => void;
  onFailure: (message: string) => void;
}

async function saveNegotiatedCategoryMove({
  serverId,
  sourceId,
  destinationRank,
  orderRevision,
  onSuccess,
  onFailure,
}: NegotiatedCategoryMoveRequest): Promise<void> {
  const fallback = 'Could not confirm the channel group move. Reloading the current order.';
  try {
    const response = await apiFetch(
      apiPath`/api/v1/servers/${serverId}/channel-groups/${sourceId}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ destination_rank: destinationRank, order_revision: orderRevision }),
      }
    );
    const data: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      onFailure(
        isOrderChanged(data)
          ? 'Channel group order changed. Reloading the current order.'
          : responseError(data, 'Could not move channel group. Reloading the current order.')
      );
      return;
    }
    const move = parseChannelGroupMove(data);
    if (move) onSuccess(move);
    else onFailure(fallback);
  } catch {
    onFailure(fallback);
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function responseError(data: unknown, fallback: string): string {
  const record = asRecord(data);
  return typeof record?.error === 'string' && record.error.length > 0 ? record.error : fallback;
}

function isOrderChanged(data: unknown): boolean {
  const record = asRecord(data);
  return record?.error === 'order_changed' || record?.code === 'order_changed';
}

function parseChannelGroupMove(
  data: unknown
): { group: ChannelGroup; orderRevision: string } | null {
  const record = asRecord(data);
  const group = asRecord(record?.channel_group);
  const orderRevision = record?.order_revision;
  if (
    !group ||
    typeof group.id !== 'string' ||
    typeof group.server_id !== 'string' ||
    typeof group.name !== 'string' ||
    typeof group.position !== 'number' ||
    typeof group.created_at !== 'string' ||
    typeof group.updated_at !== 'string' ||
    typeof orderRevision !== 'string' ||
    orderRevision.length === 0
  ) {
    return null;
  }
  return { group: group as unknown as ChannelGroup, orderRevision };
}

/** Parse the gap ID to determine a slot index within the sorted category list. */
export function parseGapSlot(gapId: string, sortedGroups: ChannelGroup[]): number {
  if (gapId === '__gap-bottom' || gapId === '__gap-uncategorized') {
    return sortedGroups.length;
  }
  if (gapId.startsWith('__gap-before-')) {
    const catId = gapId.replace('__gap-before-', '');
    const catIdx = sortedGroups.findIndex((g) => g.id === catId);
    return Math.max(0, catIdx);
  }
  return 0;
}

/** Build position updates when a channel is dropped onto a gap zone (uncategorized). */
export function buildGapDropUpdates(
  sourceChannel: Channel,
  gapSlot: number,
  nonLinked: Channel[],
  sourceId: string
): ChannelUpdate[] {
  const updates: ChannelUpdate[] = [];
  const slotBase = (gapSlot + 1) * 1000;
  const slotEnd = slotBase + 1000;
  const sameSlot = nonLinked
    .filter(
      (c) => !c.group_id && c.id !== sourceId && c.position >= slotBase && c.position < slotEnd
    )
    .sort((a, b) => a.position - b.position);
  sameSlot.push(sourceChannel);
  sameSlot.forEach((c, i) => {
    updates.push({ channel_id: c.id, group_id: null, position: slotBase + i });
  });
  return updates;
}

/** Build position updates when a channel is dropped into a category or reordered within a group. */
export function buildNormalDropUpdates(
  sourceChannel: Channel,
  targetGroupId: string | null,
  targetGroup: ChannelGroup | null | undefined,
  insertPos: InsertPos,
  nonLinked: Channel[],
  sortedGroups: ChannelGroup[],
  sourceId: string
): ChannelUpdate[] {
  const updates: ChannelUpdate[] = [];
  const groupChans = nonLinked
    .filter((c) => (targetGroupId ? c.group_id === targetGroupId : !c.group_id))
    .filter((c) => c.id !== sourceId)
    .sort((a, b) => a.position - b.position);

  let insertIdx: number;
  if (targetGroup) {
    insertIdx = groupChans.length;
  } else {
    const targetIdx = groupChans.findIndex((c) => c.id === insertPos.targetId);
    insertIdx = insertPos.side === 'after' ? targetIdx + 1 : targetIdx;
    if (insertIdx < 0) insertIdx = groupChans.length;
  }
  groupChans.splice(insertIdx, 0, sourceChannel);

  if (targetGroupId) {
    groupChans.forEach((c, i) => {
      updates.push({ channel_id: c.id, group_id: targetGroupId, position: i });
    });
  } else {
    const targetChannel = nonLinked.find((c) => c.id === insertPos.targetId);
    let slot = sortedGroups.length;
    const targetPos = targetChannel?.position ?? 0;
    if (targetPos >= 1000) {
      slot = Math.floor(targetPos / 1000) - 1;
      slot = Math.max(0, Math.min(slot, sortedGroups.length));
    }
    const slotBase = (slot + 1) * 1000;
    groupChans.forEach((c, i) => {
      updates.push({ channel_id: c.id, group_id: null, position: slotBase + i });
    });
  }
  return updates;
}

/** Resolve the target group ID from the drop position. Returns `undefined` if unresolvable. */
export function resolveTargetGroupId(
  insertPos: InsertPos,
  nonLinked: Channel[],
  channelGroups: ChannelGroup[]
): string | null | undefined {
  if (insertPos.targetType === 'gap') return null;
  if (insertPos.targetType === 'category') {
    const g = channelGroups.find((g) => g.id === insertPos.targetId);
    return g ? g.id : undefined;
  }
  const targetChannel = nonLinked.find((c) => c.id === insertPos.targetId);
  return targetChannel ? targetChannel.group_id || null : undefined;
}

/** Build position updates for the old group after a channel moves out of it. */
export function buildOldGroupUpdates(
  oldGroupId: string | null,
  nonLinked: Channel[],
  sourceId: string,
  sortedGroups: ChannelGroup[]
): ChannelUpdate[] {
  const updates: ChannelUpdate[] = [];
  const oldGroupChans = nonLinked
    .filter((c) => (oldGroupId ? c.group_id === oldGroupId : !c.group_id))
    .filter((c) => c.id !== sourceId)
    .sort((a, b) => a.position - b.position);

  if (oldGroupId) {
    oldGroupChans.forEach((c, i) => {
      updates.push({ channel_id: c.id, group_id: oldGroupId, position: i });
    });
  } else {
    const slotMap = new Map<number, Channel[]>();
    for (const c of oldGroupChans) {
      const s = c.position >= 1000 ? Math.floor(c.position / 1000) - 1 : sortedGroups.length;
      if (!slotMap.has(s)) slotMap.set(s, []);
      slotMap.get(s)?.push(c);
    }
    for (const [s, chans] of slotMap) {
      const base = (s + 1) * 1000;
      [...chans]
        .sort((a, b) => a.position - b.position)
        .forEach((c, i) => {
          updates.push({ channel_id: c.id, group_id: null, position: base + i });
        });
    }
  }
  return updates;
}

// ─── Category Group Header sub-component ────────────────────────────────

interface CategoryGroupHeaderProps {
  group: ChannelGroup;
  isCollapsed: boolean;
  groupUnreadCount: number;
  groupVoiceUsers: VoiceMemberInfo[];
  isCategoryDragging: boolean;
  isCategoryDragOver: boolean;
  canReorder: boolean;
  draggingType: 'channel' | 'category' | null;
  onToggleCollapsed: (id: string) => void;
  onContextMenu: (group: ChannelGroup, position: { x: number; y: number }) => void;
  onDragStart: (e: React.DragEvent, id: string, type: 'channel' | 'category') => void;
  onDragOver: (e: React.DragEvent, targetId: string, targetType: 'channel' | 'category') => void;
  onDrop: (e: React.DragEvent) => void;
  onDragEnd: () => void;
  onCategoryDragOver: (e: React.DragEvent, groupId: string) => void;
  itemRef: (id: string, el: HTMLElement | null) => void;
}

const CategoryGroupHeader: React.FC<CategoryGroupHeaderProps> = React.memo(
  ({
    group,
    isCollapsed,
    groupUnreadCount,
    groupVoiceUsers,
    isCategoryDragging,
    isCategoryDragOver,
    canReorder,
    draggingType,
    onToggleCollapsed,
    onContextMenu,
    onDragStart,
    onDragOver,
    onDrop,
    onDragEnd,
    onCategoryDragOver,
    itemRef,
  }) => (
    <section
      ref={(el) => itemRef(group.id, el)}
      className={`channel-group-header channel-group-header--collapsible ${isCategoryDragging ? 'dragging' : ''} ${isCategoryDragOver ? 'drag-over' : ''}`}
      aria-label={`${group.name} channel group`}
      tabIndex={-1}
      draggable={canReorder}
      onDragStart={(e) => onDragStart(e, group.id, 'category')}
      onDragOver={(e) => {
        if (draggingType === 'channel') {
          onCategoryDragOver(e, group.id);
        } else {
          onDragOver(e, group.id, 'category');
        }
      }}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onContextMenu(group, { x: e.clientX, y: e.clientY });
      }}
    >
      <button
        type="button"
        className="channel-group-header__toggle"
        onClick={() => onToggleCollapsed(group.id)}
        aria-expanded={!isCollapsed}
        title={group.name}
        {...(group.name ? { 'aria-label': group.name } : {})}
      >
        <span className="channel-group-header__chevron">
          {isCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
        </span>
        <span className="channel-group-header__name">{(group.name ?? '').toUpperCase()}</span>
        {isCollapsed && groupVoiceUsers.length > 0 && (
          <CollapsedVoiceAvatars voiceUsers={groupVoiceUsers} />
        )}
        {isCollapsed && groupUnreadCount > 0 && (
          <span className="channel-group-header__count">
            {groupUnreadCount > 99 ? '99+' : groupUnreadCount}
          </span>
        )}
      </button>
    </section>
  )
);

CategoryGroupHeader.displayName = 'CategoryGroupHeader';

/** Collapsed voice user avatars shown on the category header. */
const CollapsedVoiceAvatars: React.FC<{ voiceUsers: VoiceMemberInfo[] }> = React.memo(
  ({ voiceUsers }) => (
    <div className="channel-group-header__voice-users">
      {voiceUsers.slice(0, 3).map((user) => {
        const displayName = user.displayName || user.username;
        const isDisconnected =
          user.connectionState === 'soft_disconnected' || Boolean(user.disconnectedAt);
        return (
          <VoiceDisconnectAvatar
            key={user.userId}
            size={16}
            avatarUrl={user.avatarUrl}
            displayName={displayName}
            disconnected={isDisconnected}
            className="channel-group-header__avatar"
            title={isDisconnected ? `${displayName} — Disconnected` : displayName}
          />
        );
      })}
      {voiceUsers.length > 3 && (
        <span className="channel-group-header__avatar-overflow">+{voiceUsers.length - 3}</span>
      )}
    </div>
  )
);

CollapsedVoiceAvatars.displayName = 'CollapsedVoiceAvatars';

function ChannelLoadState({
  isLoading,
  error,
  noChannels,
  noGroups,
  onRetry,
}: Readonly<{
  isLoading: boolean;
  error: string | null;
  noChannels: boolean;
  noGroups: boolean;
  onRetry: () => void;
}>) {
  return (
    <>
      {/* Loading State */}
      {isLoading && noChannels && (
        <div className="channel-list-skeletons">
          <div className="channel-skeleton" />
          <div className="channel-skeleton" />
          <div className="channel-skeleton" />
        </div>
      )}

      {/* Error State */}
      {error && !isLoading && (
        <div className="channel-list-error">
          <p>{error}</p>
          <button onClick={onRetry} className="retry-btn">
            Retry
          </button>
        </div>
      )}

      {/* Empty State — only when no channels AND no categories */}
      {!isLoading && !error && noChannels && noGroups && (
        <div className="channel-list-empty">
          <p>No channels yet</p>
          <p className="channel-list-empty-hint">Use &quot;+ Add&quot; above to create one</p>
        </div>
      )}
    </>
  );
}

function canMoveCategory(
  ready: boolean,
  revision: string | null,
  pending: boolean
): revision is string {
  return ready && revision !== null && revision !== 'over-limit' && !pending;
}

interface ChannelListProps {
  compact?: boolean;
  onContextMenu: (channel: Channel, position: { x: number; y: number }) => void;
  onEmptyContextMenu: (position: { x: number; y: number }) => void;
  onCategoryContextMenu: (group: ChannelGroup, position: { x: number; y: number }) => void;
}

function channelListLayout(compact: boolean) {
  return compact
    ? ({
        listClassName: 'channel-list channel-list--compact',
        role: undefined,
        tabIndex: -1,
      } as const)
    : ({ listClassName: 'channel-list', role: 'tree', tabIndex: 0 } as const);
}

const ChannelList: React.FC<ChannelListProps> = ({
  compact = false,
  onContextMenu,
  onEmptyContextMenu,
  onCategoryContextMenu,
}) => {
  const activeServerId = useServerStore((state) => state.activeServerId);
  const channels = useChannelStore((state) => state.channels);
  const channelGroups = useChannelStore((state) => state.channelGroups);
  const channelGroupsOrderRevision = useChannelStore((state) => state.channelGroupsOrderRevision);
  const channelGroupsOrderReady = useChannelStore((state) => state.channelGroupsOrderReady);
  const channelGroupRefreshEpoch = useChannelStore((state) => state.channelGroupRefreshEpoch);
  const collapsedGroups = useChannelStore((state) => state.collapsedGroups);
  const toggleGroupCollapsed = useChannelStore((state) => state.toggleGroupCollapsed);
  const activeChannelId = useChannelStore((state) => state.activeChannelId);
  const isLoading = useChannelStore((state) => state.isLoading);
  const error = useChannelStore((state) => state.error);
  const fetchChannels = useChannelStore((state) => state.fetchChannels);
  const setActiveChannel = useChannelStore((state) => state.setActiveChannel);
  const clearChannelView = useChannelStore((state) => state.clearChannelView);
  const reorderChannels = useChannelStore((state) => state.reorderChannels);
  const updateChannelGroup = useChannelStore((state) => state.updateChannelGroup);
  const applyChannelGroupMove = useChannelStore((state) => state.applyChannelGroupMove);
  const unreadCounts = useUnreadStore((state) => state.unreadCounts);
  const clearUnread = useUnreadStore((state) => state.clearUnread);
  // Per-target mutes (#84) govern unread badges at RENDER time so the
  // underlying counts stay intact — un-muting reveals the badge instantly
  // (epic #1029 close audit). Reactive subscriptions re-render on any mute
  // change; isChannelMutedInMaps applies the channel-wins / server-fallback
  // resolution order.
  const mutedChannels = useNotificationPrefsStore((s) => s.mutedChannels);
  const mutedServers = useNotificationPrefsStore((s) => s.mutedServers);
  const drafts = useDraftMessageStore((s) => s.drafts);
  const voiceChannelId = useVoiceStore((s) => s.activeChannelId);
  const voiceParticipants = useVoiceStore((s) => s.participants);
  const voiceConnectionState = useVoiceStore((s) => s.connectionState);
  const channelVoiceMembers = useVoiceStore((s) => s.channelVoiceMembers);
  const setChannelVoiceMembers = useVoiceStore((s) => s.setChannelVoiceMembers);
  const showVoiceTextChat = useVoiceStore((s) => s.showVoiceTextChat);
  const setShowVoiceTextChat = useVoiceStore((s) => s.setShowVoiceTextChat);
  const fetchedServerRef = useRef<string | null>(null);
  const groupRefreshEpochRef = useRef(0);
  const collectionPagesEnabledRef = useRef(false);
  const collectionPagesV1Enabled = useClientConfigStore(
    (state) => state.serverCapabilities?.features.collectionPagesV1 === true
  );

  // DnD state
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [draggingType, setDraggingType] = useState<'channel' | 'category' | null>(null);
  const [dragInsertPos, setDragInsertPos] = useState<{
    targetId: string;
    side: 'before' | 'after';
    targetType: 'channel' | 'category' | 'gap';
  } | null>(null);
  const lastInsertRef = useRef<typeof dragInsertPos>(null);
  const authGeneration = useAuthStore((state) => state.authGeneration);
  const [pendingMove, setPendingMove] = useState<{
    serverId: string;
    authGeneration: number;
  } | null>(null);
  const movingGroup =
    pendingMove !== null &&
    pendingMove.serverId === activeServerId &&
    pendingMove.authGeneration === authGeneration;
  // A drop the server refused because it would change "any rank" (Security#71),
  // for the server it was made on.
  const [moveRefusal, setMoveRefusal] = useState<{ serverId: string; message: string } | null>(
    null
  );
  // Switching server drops the notice, so it does not return with the server.
  // Reset during render, keyed on the server the refusal carries, not in an effect.
  if (moveRefusal !== null && moveRefusal.serverId !== activeServerId) setMoveRefusal(null);
  // Overlapping drops: only the latest save may show the notice or re-read. A
  // superseded save that failed leaves its re-read to the latest one. The
  // bookkeeping is kept per account and server, because MainView keeps this
  // component mounted across both: a save left over from another server or
  // account must not hold back or claim this one's re-read.
  // ponytail: one small entry per server visited; never pruned.
  const reorderSavesRef = useRef(
    new Map<string, { seq: number; inFlight: number; rereadPending: boolean }>()
  );
  const listRef = useRef<HTMLElement | null>(null);
  // eslint-disable-next-line @eslint-react/naming-convention-ref-name -- stable ref; rename to the *Ref-suffix convention deferred to avoid churning untested handler lines in this low-coverage component (new-code coverage gate). Cosmetic rule suppressed per internal-reference conventions.
  const itemRefs = useRef<Map<string, HTMLElement>>(new Map());

  const activeServerPerms = usePermissionStore(
    (s) => (activeServerId ? s.serverPermissions[activeServerId] : undefined) ?? 0n
  );
  const canReorder = hasPermission(activeServerPerms, Permissions.MANAGE_CHANNELS);
  const canReorderCategories =
    canReorder &&
    (collectionPagesV1Enabled
      ? canMoveCategory(channelGroupsOrderReady, channelGroupsOrderRevision, movingGroup)
      : !movingGroup);
  const currentUserId = useUserStore((s) => s.user?.id);

  // ── Voice-participant interactivity (#487 Scope A/B) ──
  const [participantMenu, setParticipantMenu] = useState<{
    participant: VoiceMenuParticipant;
    channelId: string;
    position: { x: number; y: number };
  } | null>(null);
  const [participantCard, setParticipantCard] = useState<{
    member: ProfileCardMember;
    position: { x: number; y: number };
  } | null>(null);
  const [draggedParticipant, setDraggedParticipant] = useState<DraggedParticipant | null>(null);
  const [participantDropTargetId, setParticipantDropTargetId] = useState<string | null>(null);

  const toMenuParticipant = useCallback(
    (p: VoiceMemberInfo): VoiceMenuParticipant => ({
      userId: p.userId,
      username: p.username,
      displayName: p.displayName,
      isMuted: p.isMuted,
      serverMuted: p.serverMuted ?? false,
      serverDeafened: p.serverDeafened ?? false,
    }),
    []
  );

  const handleParticipantClick = useCallback(
    (e: React.MouseEvent, _channelId: string, p: VoiceMemberInfo) => {
      e.preventDefault();
      e.stopPropagation();
      setParticipantMenu(null);
      setParticipantCard({
        member: {
          user_id: p.userId,
          username: p.username,
          display_name: p.displayName,
        },
        position: { x: e.clientX, y: e.clientY },
      });
    },
    []
  );

  const handleParticipantContextMenu = useCallback(
    (e: React.MouseEvent, channelId: string, p: VoiceMemberInfo) => {
      e.preventDefault();
      e.stopPropagation();
      setParticipantCard(null);
      setParticipantMenu({
        participant: toMenuParticipant(p),
        channelId,
        position: { x: e.clientX, y: e.clientY },
      });
    },
    [toMenuParticipant]
  );

  // Whether the local user may drag-move OTHERS (UX gate only — server is
  // authoritative). Self-drag is always permitted.
  const canMoveOthers = hasPermission(activeServerPerms, MOVE_MEMBERS);

  const handleParticipantDragStart = useCallback(
    (e: React.DragEvent, channelId: string, p: VoiceMemberInfo) => {
      if (p.connectionState === 'soft_disconnected' || Boolean(p.disconnectedAt)) {
        e.preventDefault();
        return;
      }
      const isSelf = p.userId === currentUserId;
      if (!isSelf && !canMoveOthers) {
        e.preventDefault();
        return;
      }
      if (!activeServerId) {
        e.preventDefault();
        return;
      }
      const payload: DraggedParticipant = {
        participantUserId: p.userId,
        sourceChannelId: channelId,
        sourceServerId: activeServerId,
      };
      e.dataTransfer.setData(PARTICIPANT_DND_MIME, JSON.stringify(payload));
      e.dataTransfer.effectAllowed = 'move';
      e.stopPropagation();
      setDraggedParticipant(payload);
    },
    [activeServerId, canMoveOthers, currentUserId]
  );

  const handleParticipantDragEnd = useCallback(() => {
    setDraggedParticipant(null);
    setParticipantDropTargetId(null);
  }, []);

  /** A drop is valid only onto a different voice channel in the same server. */
  const isValidParticipantDrop = useCallback(
    (target: Channel, dragged: DraggedParticipant | null): boolean =>
      !!dragged &&
      target.type === 'voice' &&
      target.server_id === dragged.sourceServerId &&
      target.server_id === activeServerId &&
      target.id !== dragged.sourceChannelId,
    [activeServerId]
  );

  const handleParticipantDragOver = useCallback(
    (e: React.DragEvent, channel: Channel) => {
      if (!isValidParticipantDrop(channel, draggedParticipant)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'move';
      if (participantDropTargetId !== channel.id) setParticipantDropTargetId(channel.id);
    },
    [draggedParticipant, isValidParticipantDrop, participantDropTargetId]
  );

  const handleParticipantDrop = useCallback(
    (e: React.DragEvent, channel: Channel) => {
      e.preventDefault();
      e.stopPropagation();
      const inWindowDrag = draggedParticipant;
      setDraggedParticipant(null);
      setParticipantDropTargetId(null);
      if (!inWindowDrag) return;

      const raw = e.dataTransfer.getData(PARTICIPANT_DND_MIME);
      if (raw) {
        let transferred: Partial<DraggedParticipant> | null = null;
        try {
          transferred = JSON.parse(raw) as Partial<DraggedParticipant>;
        } catch {
          return;
        }
        if (
          !transferred ||
          transferred.participantUserId !== inWindowDrag.participantUserId ||
          transferred.sourceChannelId !== inWindowDrag.sourceChannelId ||
          transferred.sourceServerId !== inWindowDrag.sourceServerId
        ) {
          return;
        }
      }

      const isSelf = inWindowDrag.participantUserId === currentUserId;
      const livePerms =
        usePermissionStore.getState().serverPermissions[inWindowDrag.sourceServerId];
      if (!isSelf && !hasPermission(livePerms, MOVE_MEMBERS)) return;
      if (!isValidParticipantDrop(channel, inWindowDrag)) return;
      void moveVoiceParticipant(
        inWindowDrag.sourceServerId,
        inWindowDrag.participantUserId,
        channel.id
      ).catch(() => {
        // Server is authoritative; failures surface via voice_state_update / errors.
      });
    },
    [currentUserId, draggedParticipant, isValidParticipantDrop]
  );

  // Fetch channels when active server changes.
  // Guard prevents StrictMode double-mount from firing duplicate HTTP requests.
  const channelFetchRef = useRef<string | null>(null);

  useEffect(() => {
    if (activeServerId) {
      if (channelFetchRef.current !== activeServerId) {
        channelFetchRef.current = activeServerId;
        collectionPagesEnabledRef.current = collectionPagesV1Enabled;
        groupRefreshEpochRef.current = channelGroupRefreshEpoch;
        fetchChannels(activeServerId);
      }
    } else {
      channelFetchRef.current = null;
      clearChannelView();
    }
    return () => {
      // Allow refetch if effect re-runs with a different serverId
      // (but NOT on StrictMode unmount — ref persists across remounts)
    };
  }, [
    activeServerId,
    fetchChannels,
    clearChannelView,
    collectionPagesV1Enabled,
    channelGroupRefreshEpoch,
  ]);

  // A capability discovered after the legacy startup read must replace that
  // snapshot with a complete negotiated one. Structural events advance the
  // epoch, so many events during one traversal coalesce into one reread after
  // the current request settles.
  useEffect(() => {
    if (!activeServerId || !collectionPagesV1Enabled) {
      collectionPagesEnabledRef.current = false;
      groupRefreshEpochRef.current = channelGroupRefreshEpoch;
      return;
    }
    // Do not acknowledge discovery while a legacy request is still in flight.
    if (isLoading) return;
    const needsRefresh =
      !collectionPagesEnabledRef.current ||
      groupRefreshEpochRef.current !== channelGroupRefreshEpoch;
    collectionPagesEnabledRef.current = true;
    groupRefreshEpochRef.current = channelGroupRefreshEpoch;
    if (!channelGroupsOrderReady && needsRefresh) fetchChannels(activeServerId);
  }, [
    activeServerId,
    channelGroupRefreshEpoch,
    channelGroupsOrderReady,
    collectionPagesV1Enabled,
    fetchChannels,
    isLoading,
  ]);

  // Fetch voice participants for all voice channels when channel list loads
  // (legacy fallback only when the backend has not sent a global voice_roster_snapshot).
  useEffect(() => {
    if (useVoiceStore.getState().hasVoiceRosterSnapshot) return;
    const voiceChans = channels.filter((c) => c.type === 'voice');
    if (voiceChans.length === 0 || !activeServerId) return;
    // Only fetch once per server switch
    if (fetchedServerRef.current === activeServerId) return;
    fetchedServerRef.current = activeServerId;

    const captured = captureAuthLifecycle();
    const controller = new AbortController();
    let cancelled = false;
    let pendingCount = voiceChans.length;

    // Fetch per-channel voice members for sidebar display.
    // Server-wide voice counts are now provided by the backend via
    // the server_voice_counts WebSocket broadcast.
    for (const channel of voiceChans) {
      void fetchLegacyVoiceChannelParticipants(
        channel.id,
        controller.signal,
        captured,
        () => cancelled,
        setChannelVoiceMembers
      ).finally(() => {
        pendingCount -= 1;
      });
    }

    return () => {
      cancelled = true;
      controller.abort();
      if (pendingCount > 0 && fetchedServerRef.current === activeServerId) {
        fetchedServerRef.current = null;
      }
    };
  }, [channels, activeServerId, setChannelVoiceMembers]);

  // Reset legacy REST fetch guard when server changes while preserving global
  // channelVoiceMembers populated by voice_roster_snapshot.
  useEffect(() => {
    return () => {
      fetchedServerRef.current = null;
    };
  }, [activeServerId]);

  // Clear unread + mark as read whenever the active channel changes
  // (handles both manual clicks AND auto-focus from server switch)
  const { canAccess: canAccessNsfw } = useCanAccessNsfw();
  const activeChannelObj = channels.find((c) => c.id === activeChannelId);
  const activeChannelLoaded = Boolean(activeChannelObj);
  const activeChannelIsNsfw = activeChannelObj?.is_nsfw === true;
  useEffect(() => {
    if (!activeChannelId || !activeChannelLoaded) return;
    if (activeChannelIsNsfw && !canAccessNsfw) return;
    clearUnread(activeChannelId);
    apiFetch(apiPath`/api/v1/channels/${activeChannelId}/read`, { method: 'POST' }).catch(() => {});

    // clearUnread reconciles the owning server from complete owned data and
    // newer cross-server counts; the retained generic map can belong elsewhere.
  }, [
    activeChannelId,
    activeServerId,
    activeChannelLoaded,
    activeChannelIsNsfw,
    canAccessNsfw,
    clearUnread,
  ]);

  const handleContextMenu = useCallback(
    (e: React.MouseEvent, channel: Channel) => {
      e.preventDefault();
      e.stopPropagation();
      onContextMenu(channel, { x: e.clientX, y: e.clientY });
    },
    [onContextMenu]
  );

  const handleEmptyContextMenu = (e: React.MouseEvent) => {
    // Only fire if clicking empty space (not a channel item or group header)
    if ((e.target as HTMLElement).closest('.channel-item, .channel-group-header')) return;
    e.preventDefault();
    e.stopPropagation();
    onEmptyContextMenu({ x: e.clientX, y: e.clientY });
  };

  const handleChannelClick = useCallback(
    (channel: Channel) => {
      setActiveChannel(channel.id);
      // clearUnread + read mark handled by useEffect([activeChannelId]) above
    },
    [setActiveChannel]
  );

  const handleLinkedTextClick = useCallback(
    (voiceChannel: Channel, linkedText: Channel) => {
      setActiveChannel(voiceChannel.id);
      const opening = !showVoiceTextChat;
      setShowVoiceTextChat(opening);
      if (opening && linkedText) {
        clearUnread(linkedText.id);
        apiFetch(apiPath`/api/v1/channels/${linkedText.id}/read`, { method: 'POST' }).catch(
          () => {}
        );
      }
    },
    [setActiveChannel, showVoiceTextChat, setShowVoiceTextChat, clearUnread]
  );

  const handleItemRef = useCallback((id: string, el: HTMLElement | null) => {
    if (el) itemRefs.current.set(id, el);
    else itemRefs.current.delete(id);
  }, []);

  // ── Drag-and-drop handlers ──

  const handleDragStart = useCallback(
    (e: React.DragEvent, id: string, type: 'channel' | 'category') => {
      if (!canReorder || (type === 'category' && !canReorderCategories)) return;
      e.dataTransfer.setData('application/concord-channel', JSON.stringify({ id, type }));
      e.dataTransfer.effectAllowed = 'move';
      setDraggingId(id);
      setDraggingType(type);

      // Create semi-transparent drag image
      const el = itemRefs.current.get(id);
      if (el) {
        const clone = el.cloneNode(true) as HTMLElement;
        const rect = el.getBoundingClientRect();
        Object.assign(clone.style, {
          position: 'fixed',
          top: '-9999px',
          left: '-9999px',
          width: `${rect.width}px`,
          opacity: '0.7',
          pointerEvents: 'none',
        });
        document.body.appendChild(clone);
        e.dataTransfer.setDragImage(clone, rect.width / 2, rect.height / 2);
        requestAnimationFrame(() => clone.remove());
      }
    },
    [canReorder, canReorderCategories]
  );

  const handleDragOver = useCallback(
    (e: React.DragEvent, targetId: string, targetType: 'channel' | 'category') => {
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'move';

      // Categories can only reorder among other categories, not drop onto channels
      if (draggingType === 'category' && targetType === 'channel') return;

      const el = itemRefs.current.get(targetId);
      if (!el) return;

      const rect = el.getBoundingClientRect();
      const midY = rect.top + rect.height / 2;
      const deadZone = rect.height * 0.25;

      let side: 'before' | 'after';
      if (e.clientY < midY - deadZone) {
        side = 'before';
      } else if (e.clientY > midY + deadZone) {
        side = 'after';
      } else {
        // In dead zone — keep last position or default to 'after'
        if (lastInsertRef.current?.targetId === targetId) return;
        side = 'after';
      }

      const newPos = { targetId, side, targetType };
      if (lastInsertRef.current?.targetId === targetId && lastInsertRef.current?.side === side)
        return;

      lastInsertRef.current = newPos;
      setDragInsertPos(newPos);
    },
    [draggingType]
  );

  const handleDragEnd = useCallback(() => {
    setDraggingId(null);
    setDraggingType(null);
    setDragInsertPos(null);
    lastInsertRef.current = null;
  }, []);

  // Gap zones between categories — dropping here makes a channel uncategorized
  const handleGapDragOver = useCallback((e: React.DragEvent, gapId: string) => {
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    const newPos = { targetId: gapId, side: 'after' as const, targetType: 'gap' as const };
    lastInsertRef.current = newPos;
    setDragInsertPos(newPos);
  }, []);

  // Dragging a channel over a category header — treat as "move into category"
  const handleCategoryChannelDragOver = useCallback((e: React.DragEvent, groupId: string) => {
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    const newPos = {
      targetId: groupId,
      side: 'after' as const,
      targetType: 'category' as const,
    };
    lastInsertRef.current = newPos;
    setDragInsertPos(newPos);
  }, []);

  /**
   * Saves a drop's order. A refusal re-reads the list, which undoes the
   * optimistic order; an "any rank" 403 also says why (Security#71). Only the
   * latest drop's save acts: a superseded one that failed marks a re-read, which
   * the latest does once when it settles. Nothing lands once the account changed
   * or another server is in view.
   */
  const saveChannelOrder = useCallback(
    async (serverId: string, updates: ChannelUpdate[]) => {
      const lifecycle = captureAuthLifecycle();
      const key = `${lifecycle.authGeneration}:${serverId}`;
      let saves = reorderSavesRef.current.get(key);
      if (!saves) {
        saves = { seq: 0, inFlight: 0, rereadPending: false };
        reorderSavesRef.current.set(key, saves);
      }
      const seq = ++saves.seq;
      saves.inFlight += 1;
      const stillHere = () =>
        isSameAuthLifecycle(lifecycle) && useServerStore.getState().activeServerId === serverId;
      let failed = false;
      let refusal: AnyRankRefusal | null = null;
      try {
        const res = await apiFetch(apiPath`/api/v1/servers/${serverId}/channels/reorder`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ channels: updates }),
        });
        if (!res.ok) {
          failed = true;
          const body: unknown = await res.json().catch(() => null);
          refusal = describeAdminRefusal(body, 'move');
        }
      } catch {
        failed = true;
      }
      saves.inFlight -= 1;
      if (failed) saves.rereadPending = true;
      if (!stillHere()) return;
      // Only the latest drop explains itself; an older refusal must not undo its notice.
      if (refusal !== null && seq === saves.seq) {
        setMoveRefusal({ serverId, message: refusal.message });
      }
      // Whichever save settles last re-reads once, so no failure waits for the next drop.
      if (saves.inFlight > 0 || !saves.rereadPending) return;
      saves.rereadPending = false;
      fetchChannels(serverId);
    },
    [fetchChannels]
  );

  // Focus goes to the list, never <body>, when the notice's button leaves: its
  // first focusable item, else the list itself (focusable in both modes).
  const dismissMoveRefusal = useCallback(() => {
    setMoveRefusal(null);
    (focusTargetIn(listRef.current) ?? listRef.current)?.focus();
  }, []);

  /** Handle a channel being dropped — resolves target group and builds position updates. */
  const handleChannelDrop = useCallback(
    (sourceId: string, insertPos: InsertPos) => {
      const nonLinked = channels.filter((c) => !c.linked_voice_channel_id);
      const sortedGroups = [...channelGroups].sort((a, b) => a.position - b.position);
      const sourceChannel = nonLinked.find((c) => c.id === sourceId);
      if (!sourceChannel || !activeServerId) return;

      const targetGroupId = resolveTargetGroupId(insertPos, nonLinked, channelGroups);
      if (targetGroupId === undefined) return;

      const gapSlot =
        insertPos.targetType === 'gap' ? parseGapSlot(insertPos.targetId, sortedGroups) : null;

      let updates: ChannelUpdate[];
      if (insertPos.targetType === 'gap' && gapSlot !== null) {
        updates = buildGapDropUpdates(sourceChannel, gapSlot, nonLinked, sourceId);
      } else {
        const targetGroup =
          insertPos.targetType === 'category'
            ? channelGroups.find((g) => g.id === insertPos.targetId)
            : null;
        updates = buildNormalDropUpdates(
          sourceChannel,
          targetGroupId,
          targetGroup,
          insertPos,
          nonLinked,
          sortedGroups,
          sourceId
        );
      }

      const oldGroupId = sourceChannel.group_id || null;
      if (oldGroupId !== targetGroupId) {
        updates = updates.concat(
          buildOldGroupUpdates(oldGroupId, nonLinked, sourceId, sortedGroups)
        );
      }

      reorderChannels(updates);
      setMoveRefusal(null);
      void saveChannelOrder(activeServerId, updates);
    },
    [activeServerId, channels, channelGroups, reorderChannels, saveChannelOrder]
  );

  /** Handle a category being reordered via drop. */
  const handleCategoryDrop = useCallback(
    async (sourceId: string, insertPos: InsertPos) => {
      if (!activeServerId) return;
      const prepared = prepareCategoryMove(channelGroups, sourceId, insertPos);
      if (!prepared) return;

      const saveNegotiatedMove = async (orderRevision: string) => {
        const moveScope = { serverId: activeServerId, ...captureAuthLifecycle() };
        const stillHere = () =>
          isSameAuthLifecycle(moveScope) &&
          useServerStore.getState().activeServerId === activeServerId;
        setPendingMove(moveScope);
        await saveNegotiatedCategoryMove({
          serverId: activeServerId,
          sourceId,
          destinationRank: prepared.destinationRank,
          orderRevision,
          onSuccess: (move) => {
            // A live refresh may already have replaced the order used for this move.
            if (
              !stillHere() ||
              useChannelStore.getState().channelGroupsOrderRevision !== orderRevision
            )
              return;
            applyChannelGroupMove(move.group, move.orderRevision);
            itemRefs.current.get(sourceId)?.focus();
          },
          onFailure: (message) => {
            if (!stillHere()) return;
            setMoveRefusal({ serverId: activeServerId, message });
            void fetchChannels(activeServerId);
          },
        });
        setPendingMove((pending) => (pending === moveScope ? null : pending));
      };

      if (collectionPagesV1Enabled) {
        const orderRevision = channelGroupsOrderRevision;
        if (!canMoveCategory(channelGroupsOrderReady, orderRevision, movingGroup)) return;
        await saveNegotiatedMove(orderRevision);
        return;
      }

      prepared.ordered.forEach((group, position) => {
        updateChannelGroup(group.id, { position });
      });

      Promise.all(
        prepared.ordered.map((group, position) =>
          apiFetch(apiPath`/api/v1/servers/${activeServerId}/channel-groups/${group.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ position }),
          })
        )
      ).catch(() => {
        fetchChannels(activeServerId);
      });
    },
    [
      activeServerId,
      applyChannelGroupMove,
      channelGroups,
      channelGroupsOrderReady,
      channelGroupsOrderRevision,
      collectionPagesV1Enabled,
      fetchChannels,
      movingGroup,
      updateChannelGroup,
    ]
  );

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      const insertPos = lastInsertRef.current;
      lastInsertRef.current = null;
      requestAnimationFrame(() => handleDragEnd());

      if (!insertPos || !activeServerId) return;

      let parsed: { id: string; type: string };
      try {
        parsed = JSON.parse(e.dataTransfer.getData('application/concord-channel'));
      } catch {
        return;
      }

      const { id: sourceId, type: sourceType } = parsed;
      if (sourceId === insertPos.targetId) return;

      if (sourceType === 'channel') {
        handleChannelDrop(sourceId, insertPos);
      } else if (sourceType === 'category') {
        handleCategoryDrop(sourceId, insertPos);
      }
    },
    [activeServerId, handleChannelDrop, handleCategoryDrop, handleDragEnd]
  );

  // Build interleaved channel structure: categories sorted by position, with
  // uncategorized channels able to appear between/above/below categories.
  //
  // Uncategorized channels use a slot-encoded position: (slot+1)*1000 + orderInSlot
  //   slot 0 → before first category, slot 1 → after first category, etc.
  // Legacy channels (position < 1000) render at the bottom for backward compat.
  // Filter out linked text channels — they render inline below their parent voice channel.
  const groupedChannels = useMemo(() => {
    const nonLinked = channels.filter((c) => !c.linked_voice_channel_id);
    const sortedGroups = [...channelGroups].sort((a, b) => a.position - b.position);
    const numSlots = sortedGroups.length + 1; // slots 0..N (before first, between each, after last)

    // Separate uncategorized channels into slots
    const uncategorized = nonLinked.filter((c) => !c.group_id);
    const slotBuckets: Channel[][] = Array.from({ length: numSlots }, () => []);
    const legacyBucket: Channel[] = [];

    for (const ch of uncategorized) {
      if (ch.position >= 1000) {
        const slot = Math.floor(ch.position / 1000) - 1;
        const clampedSlot = Math.max(0, Math.min(slot, numSlots - 1));
        slotBuckets[clampedSlot].push(ch);
      } else {
        legacyBucket.push(ch);
      }
    }
    // Sort within each bucket by position
    for (const bucket of slotBuckets) bucket.sort((a, b) => a.position - b.position);
    legacyBucket.sort((a, b) => a.position - b.position);

    // Interleave: slot0, category0, slot1, category1, ..., slotN, legacy
    const result: { group: ChannelGroup | null; channels: Channel[]; slotIndex?: number }[] = [];

    for (let i = 0; i <= sortedGroups.length; i++) {
      if (slotBuckets[i].length > 0) {
        result.push({ group: null, channels: slotBuckets[i], slotIndex: i });
      }
      if (i < sortedGroups.length) {
        const g = sortedGroups[i];
        result.push({
          group: g,
          channels: nonLinked
            .filter((c) => c.group_id === g.id)
            .sort((a, b) => a.position - b.position),
        });
      }
    }

    // Legacy uncategorized at the bottom
    if (legacyBucket.length > 0) {
      result.push({ group: null, channels: legacyBucket });
    }

    return result;
  }, [channels, channelGroups]);

  // Map voice channel ID → linked text channel (for inline rendering)
  const linkedTextByVoice = useMemo(() => {
    const map = new Map<string, Channel>();
    for (const c of channels) {
      if (c.linked_voice_channel_id) {
        map.set(c.linked_voice_channel_id, c);
      }
    }
    return map;
  }, [channels]);

  // Clear unread for linked text channel while voice text chat is open
  // (handles new messages arriving while the panel is visible)
  useEffect(() => {
    if (!showVoiceTextChat || !voiceChannelId) return;
    const linked = linkedTextByVoice.get(voiceChannelId);
    if (!linked) return;
    const count = unreadCounts.get(linked.id);
    if (count && count > 0) {
      clearUnread(linked.id);
      apiFetch(apiPath`/api/v1/channels/${linked.id}/read`, { method: 'POST' }).catch(() => {});
    }
  }, [showVoiceTextChat, voiceChannelId, linkedTextByVoice, unreadCounts, clearUnread]);

  /** Compute voice member list for a channel */
  const getVoiceMembers = useCallback(
    (channel: Channel): VoiceMemberInfo[] => {
      if (channel.type !== 'voice') return [];
      const isConnected = channel.id === voiceChannelId && voiceConnectionState === 'connected';
      if (isConnected) {
        return Object.values(voiceParticipants).map((p) => {
          const isDisconnected =
            p.connectionState === 'soft_disconnected' || Boolean(p.disconnectedAt);
          return {
            userId: p.userId,
            displayName: p.displayName,
            username: p.username,
            avatarUrl: p.avatarUrl,
            isMuted: p.isMuted,
            isSpeaking: isDisconnected ? false : p.isSpeaking,
            serverMuted: p.serverMuted || false,
            serverDeafened: p.serverDeafened || false,
            isDeafened: p.isDeafened || false,
            connectionState: p.connectionState,
            disconnectedAt: p.disconnectedAt,
            disconnectExpiresAt: p.disconnectExpiresAt,
          };
        });
      }
      return (channelVoiceMembers[channel.id] || []).map((m) => ({
        userId: m.userId,
        displayName: m.displayName,
        username: m.username,
        avatarUrl: m.avatarUrl,
        isMuted: m.isMuted,
        isSpeaking: false,
        serverMuted: m.serverMuted || false,
        serverDeafened: m.serverDeafened || false,
        isDeafened: m.isDeafened,
        connectionState: m.connectionState,
        disconnectedAt: m.disconnectedAt,
        disconnectExpiresAt: m.disconnectExpiresAt,
      }));
    },
    [voiceChannelId, voiceConnectionState, voiceParticipants, channelVoiceMembers]
  );

  const renderChannelItem = useCallback(
    (channel: Channel, index: number, arr: Channel[], isGrouped: boolean) => {
      const isActive = channel.id === activeChannelId;
      const channelMuted = isChannelMutedInMaps(
        channel.id,
        channel.server_id,
        mutedChannels,
        mutedServers
      );
      const unread = channelMuted ? 0 : unreadCounts.get(channel.id) || 0;
      const isLastInGroup = isGrouped && index === arr.length - 1;
      const voiceMembers = getVoiceMembers(channel);
      const linkedText =
        channel.type === 'voice' ? (linkedTextByVoice.get(channel.id) ?? null) : null;
      const showLinkedText = !!(linkedText && voiceChannelId === channel.id);
      const linkedTextUnread =
        linkedText &&
        !isChannelMutedInMaps(linkedText.id, linkedText.server_id, mutedChannels, mutedServers)
          ? unreadCounts.get(linkedText.id) || 0
          : 0;
      const isLinkedTextActive = !!(showLinkedText && showVoiceTextChat);

      return (
        <ChannelItem
          key={channel.id}
          channel={channel}
          isActive={isActive}
          // Outside the voice channel its text chat has no row, so its count goes here.
          unread={showLinkedText ? unread : unread + linkedTextUnread}
          compact={compact}
          isMuted={channelMuted}
          isGrouped={isGrouped}
          isLastInGroup={isLastInGroup}
          voiceMembers={voiceMembers}
          linkedText={linkedText}
          showLinkedText={showLinkedText}
          isLinkedTextActive={isLinkedTextActive}
          linkedTextUnread={linkedTextUnread}
          hasDraft={!!(drafts[channel.id]?.text.trim() || drafts[channel.id]?.replyToId)}
          canReorder={canReorder}
          isDragging={draggingId === channel.id}
          showGhostBefore={
            dragInsertPos?.targetId === channel.id && dragInsertPos?.side === 'before'
          }
          showGhostAfter={dragInsertPos?.targetId === channel.id && dragInsertPos?.side === 'after'}
          onChannelClick={handleChannelClick}
          onContextMenu={handleContextMenu}
          onDragStart={handleDragStart}
          onDragOver={handleDragOver}
          onDrop={handleDrop}
          onDragEnd={handleDragEnd}
          onLinkedTextClick={handleLinkedTextClick}
          itemRef={handleItemRef}
          onParticipantClick={handleParticipantClick}
          onParticipantContextMenu={handleParticipantContextMenu}
          onParticipantDragStart={handleParticipantDragStart}
          onParticipantDragEnd={handleParticipantDragEnd}
          onParticipantDragOver={handleParticipantDragOver}
          onParticipantDrop={handleParticipantDrop}
          isParticipantDropTarget={participantDropTargetId === channel.id}
          draggingParticipantUserId={draggedParticipant?.participantUserId ?? null}
        />
      );
    },
    [
      activeChannelId,
      compact,
      unreadCounts,
      mutedChannels,
      mutedServers,
      drafts,
      voiceChannelId,
      showVoiceTextChat,
      linkedTextByVoice,
      getVoiceMembers,
      canReorder,
      draggingId,
      dragInsertPos,
      handleChannelClick,
      handleContextMenu,
      handleDragStart,
      handleDragOver,
      handleDrop,
      handleDragEnd,
      handleLinkedTextClick,
      handleItemRef,
      handleParticipantClick,
      handleParticipantContextMenu,
      handleParticipantDragStart,
      handleParticipantDragEnd,
      handleParticipantDragOver,
      handleParticipantDrop,
      participantDropTargetId,
      draggedParticipant,
    ]
  );

  const ChannelListContainer: 'nav' | 'div' = compact ? 'nav' : 'div';
  const { listClassName, role, tabIndex } = channelListLayout(compact);

  // No server selected
  if (!activeServerId) {
    return (
      <div className={listClassName}>
        <div className="channel-list-empty">
          <p>Select a server to view channels</p>
        </div>
      </div>
    );
  }

  return (
    <>
      {/* Above the list, outside its tree, so it does not scroll away. */}
      {moveRefusal !== null && moveRefusal.serverId === activeServerId && (
        <div className="channel-list-notice" role="alert">
          <span>{moveRefusal.message}</span>
          <button
            type="button"
            className="channel-list-notice-dismiss"
            onClick={dismissMoveRefusal}
            aria-label="Dismiss"
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      )}
      <ChannelListContainer
        ref={(el: HTMLElement | null) => {
          listRef.current = el;
        }}
        className={listClassName}
        role={role}
        aria-label="Server channels"
        tabIndex={tabIndex}
        onContextMenu={handleEmptyContextMenu}
        onDragOver={canReorder ? (e) => e.preventDefault() : undefined}
        onDrop={canReorder ? handleDrop : undefined}
      >
        <ChannelLoadState
          isLoading={isLoading}
          error={error}
          noChannels={channels.length === 0}
          noGroups={channelGroups.length === 0}
          onRetry={() => void fetchChannels(activeServerId)}
        />

        {/* Dynamic Channel Groups */}
        {hasVisibleChannelContent(channels, channelGroups) && (
          <>
            {groupedChannels.map(({ group, channels: groupChannels, slotIndex }, _groupIdx) => {
              const groupId = group?.id ?? `__uncategorized-${slotIndex ?? 'legacy'}`;
              const isCollapsed = group ? collapsedGroups.includes(group.id) : false;

              // Uncategorized channels render at root level with no header
              if (!group) {
                if (groupChannels.length === 0) return null;
                return (
                  <div key={groupId} className="channel-group channel-group--uncategorized">
                    {groupChannels.map((ch, i, arr) => renderChannelItem(ch, i, arr, false))}
                  </div>
                );
              }

              // Count unreads in collapsed group (text channels only, exclude
              // voice-linked text). Muted channels contribute 0 so a collapsed
              // group of muted channels shows no aggregate badge (#84 / epic
              // #1029 close audit).
              const groupUnreadCount = isCollapsed
                ? groupChannels
                    .filter((c) => c.type !== 'voice' && !c.linked_voice_channel_id)
                    .reduce(
                      (sum, c) =>
                        sum +
                        (isChannelMutedInMaps(c.id, c.server_id, mutedChannels, mutedServers)
                          ? 0
                          : unreadCounts.get(c.id) || 0),
                      0
                    )
                : 0;

              // Stacked voice user avatars when collapsed
              const groupVoiceUsers = isCollapsed
                ? groupChannels.filter((c) => c.type === 'voice').flatMap((c) => getVoiceMembers(c))
                : [];

              const isCategoryDragging = draggingId === group.id;
              const showCategoryGhostBefore =
                dragInsertPos?.targetId === group.id && dragInsertPos?.side === 'before';
              const showCategoryGhostAfter =
                dragInsertPos?.targetId === group.id &&
                dragInsertPos?.side === 'after' &&
                isCollapsed;
              const isCategoryDragOver =
                draggingType === 'channel' &&
                dragInsertPos?.targetId === group.id &&
                dragInsertPos?.targetType === 'category';

              // Gap zone IDs for before this category
              const gapId = `__gap-before-${group.id}`;
              const isGapActive = dragInsertPos?.targetId === gapId;

              return (
                <React.Fragment key={groupId}>
                  {/* Gap zone before category — drop here to ungroup a channel */}
                  <div
                    className={`channel-drag-gap ${draggingType === 'channel' ? 'channel-drag-gap--visible' : ''} ${isGapActive ? 'channel-drag-gap--active' : ''}`}
                    aria-hidden="true"
                    onDragOver={(e) => handleGapDragOver(e, gapId)}
                    onDrop={handleDrop}
                  />
                  <div className="channel-group">
                    {showCategoryGhostBefore && <div className="channel-drag-ghost" />}
                    <CategoryGroupHeader
                      group={group}
                      isCollapsed={isCollapsed}
                      groupUnreadCount={groupUnreadCount}
                      groupVoiceUsers={groupVoiceUsers}
                      isCategoryDragging={isCategoryDragging}
                      isCategoryDragOver={isCategoryDragOver}
                      canReorder={canReorderCategories}
                      draggingType={draggingType}
                      onToggleCollapsed={toggleGroupCollapsed}
                      onContextMenu={onCategoryContextMenu}
                      onDragStart={handleDragStart}
                      onDragOver={handleDragOver}
                      onDrop={handleDrop}
                      onDragEnd={handleDragEnd}
                      onCategoryDragOver={handleCategoryChannelDragOver}
                      itemRef={handleItemRef}
                    />
                    {!isCollapsed &&
                      groupChannels.map((ch, i, arr) => renderChannelItem(ch, i, arr, true))}
                    {showCategoryGhostAfter && <div className="channel-drag-ghost" />}
                  </div>
                </React.Fragment>
              );
            })}
            {/* Gap zone after all groups — drop here to ungroup at the bottom */}
            {channelGroups.length > 0 && (
              <div
                className={`channel-drag-gap ${draggingType === 'channel' ? 'channel-drag-gap--visible' : ''} ${dragInsertPos?.targetId === '__gap-bottom' ? 'channel-drag-gap--active' : ''}`}
                aria-hidden="true"
                onDragOver={(e) => handleGapDragOver(e, '__gap-bottom')}
                onDrop={handleDrop}
              />
            )}
          </>
        )}

        {/* Voice-participant profile card (name click) */}
        {participantCard && (
          <MemberProfileCard
            member={participantCard.member}
            position={participantCard.position}
            onClose={() => setParticipantCard(null)}
          />
        )}

        {/* Voice-participant context menu (right-click) */}
        {participantMenu && activeServerId && (
          <VoiceParticipantContextMenu
            participant={participantMenu.participant}
            serverId={activeServerId}
            channelId={participantMenu.channelId}
            position={participantMenu.position}
            onClose={() => setParticipantMenu(null)}
            onViewProfile={() => {
              setParticipantCard({
                member: {
                  user_id: participantMenu.participant.userId,
                  username: participantMenu.participant.username,
                  display_name: participantMenu.participant.displayName,
                },
                position: participantMenu.position,
              });
              setParticipantMenu(null);
            }}
          />
        )}
      </ChannelListContainer>
    </>
  );
};

export default ChannelList;
