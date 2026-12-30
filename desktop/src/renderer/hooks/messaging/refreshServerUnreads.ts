import { apiFetch } from '../../services/system/apiClient';
import { apiPath } from '../../services/system/apiPath';
import { useChannelStore } from '../../stores/chat/channelStore';
import { useServerStore } from '../../stores/chat/serverStore';
import { mergeLocalUnread, nextUnreadRequest, useUnreadStore } from '../../stores/chat/unreadStore';
import { hasUnmutedChannel } from '../../stores/ui/notificationPrefsStore';

type UnreadSnapshot = ReturnType<typeof useUnreadStore.getState>;

/**
 * Validate the response rows. All or nothing, like the bulk seed: this response
 * replaces the server's rows, so skipping a bad one would erase that count.
 */
function parseUnreads(unreads: unknown): Map<string, number> {
  const counts = new Map<string, number>();
  // An absent or null list is a server with nothing unread.
  for (const entry of (unreads ?? []) as Iterable<unknown>) {
    const row = entry as { channel_id?: unknown; unread_count?: unknown } | null;
    if (typeof row?.channel_id !== 'string' || !Number.isSafeInteger(row.unread_count)) {
      throw new TypeError('malformed unread row');
    }
    if ((row.unread_count as number) > 0) counts.set(row.channel_id, row.unread_count as number);
  }
  return counts;
}

/** The server's unread channels: the response, plus what changed locally since. */
function mergeResponse(
  response: Map<string, number>,
  serverId: string,
  start: UnreadSnapshot,
  now: UnreadSnapshot,
  isSuperseded: boolean
): Map<string, number> {
  const counts = new Map<string, number>();
  const channelIds = new Set([...response.keys(), ...now.allUnreadCounts.keys()]);
  for (const channelId of channelIds) {
    const local = now.allUnreadCounts.get(channelId);
    if (local && local.serverId !== serverId) continue;
    const count = isSuperseded
      ? (local?.count ?? 0)
      : mergeLocalUnread(channelId, response.get(channelId) ?? 0, start, now);
    if (count > 0) counts.set(channelId, count);
  }
  return counts;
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
  const order = nextUnreadRequest();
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
  const data = (await res.json()) as { unreads?: unknown } | null;
  if (!isCurrent()) return;

  // `null` is an empty list; a body without the key is not an answer.
  if (data?.unreads === undefined) throw new TypeError('malformed unread response');
  const response = parseUnreads(data.unreads);
  const store = useUnreadStore.getState();
  // A later request already described this server, so its rows are newer.
  const detailOrder = store.serverDetailRequests.get(serverId) ?? 0;
  const counts = mergeResponse(response, serverId, start, store, detailOrder > order);
  // The user is viewing the active channel, so it is not unread.
  const activeChannelId = useChannelStore.getState().activeChannelId;
  if (activeChannelId) counts.delete(activeChannelId);

  store.setInitialUnreads(counts, serverId, Math.max(order, detailOrder));
  // A muted channel must not light the server dot (#84 acceptance criterion;
  // epic #1029 close audit). Counts stay seeded, so un-muting reveals the badge
  // without a refetch.
  if (hasUnmutedChannel(counts.keys(), serverId)) store.markServerUnread(serverId, true);
  else store.clearServerUnread(serverId);
}
