import { apiFetch } from '../../services/system/apiClient';
import { apiPath } from '../../services/system/apiPath';
import { useChannelStore } from '../../stores/chat/channelStore';
import { useServerStore } from '../../stores/chat/serverStore';
import { useUnreadStore } from '../../stores/chat/unreadStore';
import { hasUnmutedChannel } from '../../stores/ui/notificationPrefsStore';

type UnreadSnapshot = ReturnType<typeof useUnreadStore.getState>;

/** Overlay on a response's counts what changed locally between `start` and `now`. */
function keepNewerLocalCounts(
  counts: Map<string, number>,
  serverId: string,
  start: UnreadSnapshot,
  now: UnreadSnapshot
): void {
  // A channel read, or a message received, since the request began is newer
  // than this response: the local value wins, and no local row means "read".
  for (const [channelId, revision] of now.channelUnreadRevisions) {
    if (start.channelUnreadRevisions.get(channelId) === revision) continue;
    const local = now.allUnreadCounts.get(channelId);
    if (local?.serverId === serverId) counts.set(channelId, local.count);
    else counts.delete(channelId);
  }
  // A row the bulk seed delivered while this request was in flight can be newer
  // too. Only rows known before the request began are dropped by omission.
  for (const [channelId, local] of now.allUnreadCounts) {
    if (local.serverId !== serverId || counts.has(channelId)) continue;
    if (local !== start.allUnreadCounts.get(channelId)) counts.set(channelId, local.count);
  }
}

/**
 * Fetch the active server's per-channel unread counts and reconcile its dot.
 *
 * Shared by the server-switch fetch and the DND-off refresh, so both carry the
 * same authority checks. Fetch and parse errors reject for the caller to log.
 */
export async function refreshServerUnreads(
  serverId: string,
  isAborted: () => boolean
): Promise<void> {
  // A whole-server read retires requests begun before it even after the bulk
  // seed consumes its row fence. Capture this server's read authority and the
  // global reset identity independently of unrelated bulk windows/retries.
  const start = useUnreadStore.getState();
  const isCurrent = () => {
    const state = useUnreadStore.getState();
    return (
      !isAborted() &&
      useServerStore.getState().activeServerId === serverId &&
      state.unreadResetId === start.unreadResetId &&
      state.serverReadVersions.get(serverId) === start.serverReadVersions.get(serverId)
    );
  };

  const res = await apiFetch(apiPath`/api/v1/servers/${serverId}/unread`);
  if (!res.ok || !isCurrent()) return;
  const data = (await res.json()) as {
    unreads?: Array<{ channel_id: string; unread_count: number }>;
  };
  if (!isCurrent()) return;

  const counts = new Map<string, number>();
  for (const entry of data.unreads ?? []) {
    if (entry.unread_count > 0) counts.set(entry.channel_id, entry.unread_count);
  }

  const store = useUnreadStore.getState();
  keepNewerLocalCounts(counts, serverId, start, store);
  // The user is viewing the active channel, so it is not unread.
  const activeChannelId = useChannelStore.getState().activeChannelId;
  if (activeChannelId) counts.delete(activeChannelId);

  store.setInitialUnreads(counts, serverId);
  // A muted channel must not light the server dot (#84 acceptance criterion;
  // epic #1029 close audit). Counts stay seeded, so un-muting reveals the badge
  // without a refetch.
  if (hasUnmutedChannel(counts.keys(), serverId)) store.markServerUnread(serverId, true);
  else store.clearServerUnread(serverId);
}
