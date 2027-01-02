import { apiFetch, safeJson } from '../system/apiClient';

/**
 * Checks that the recipient of a pending key request belongs to the
 * conversation before its key is wrapped for them.
 *
 * The stores say only which server or DM the conversation belongs to. The
 * member list is always fetched, once per sweep: the loaded lists can be stale
 * after a reconnect or a server switch, and a stale entry would pass a user who
 * has left.
 */

export type PendingKeyMembership = 'member' | 'not-member' | 'unavailable' | 'rate-limited';

type Lookup = { body: unknown } | Exclude<PendingKeyMembership, 'member'>;

/** One sweep's lookups by path, so each list is fetched at most once. */
export type PendingKeyLookups = Map<string, Promise<Lookup>>;

/** The server that owns the channel, when the client knows it, or a known DM. */
async function readLocal(conversationId: string): Promise<{ serverId?: string; isDM: boolean }> {
  // Loaded here because the channel and DM stores import the E2EE service.
  const [{ useChannelStore }, { useDMStore }] = await Promise.all([
    import('../../stores/chat/channelStore'),
    import('../../stores/chat/dmStore'),
  ]);

  const { channels, channelIdsByServer } = useChannelStore.getState();
  const serverId =
    channels.find((channel) => channel.id === conversationId)?.server_id ??
    Object.keys(channelIdsByServer).find((id) => channelIdsByServer[id].includes(conversationId));
  return {
    serverId,
    isDM: useDMStore.getState().conversations.some((conv) => conv.id === conversationId),
  };
}

async function fetchLookup(path: string): Promise<Lookup> {
  try {
    const res = await apiFetch(path);
    if (res.status === 429) return 'rate-limited';
    // The server answers these when this account cannot see the conversation.
    if (res.status === 403 || res.status === 404) return 'not-member';
    if (!res.ok) return 'unavailable';
    return { body: await safeJson<unknown>(res) };
  } catch (err) {
    console.warn('[E2EE] pending key membership lookup failed', { error: (err as Error).message });
    return 'unavailable';
  }
}

function lookup(path: string, lookups: PendingKeyLookups): Promise<Lookup> {
  let pending = lookups.get(path);
  if (pending === undefined) {
    pending = fetchLookup(path);
    lookups.set(path, pending);
  }
  return pending;
}

function field(value: unknown, key: string): unknown {
  return value !== null && typeof value === 'object'
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

function listIncludes(list: unknown, userId: string): PendingKeyMembership {
  if (!Array.isArray(list)) return 'unavailable';
  return list.some((entry) => field(entry, 'user_id') === userId) ? 'member' : 'not-member';
}

export async function checkPendingKeyMembership(
  conversationId: string,
  userId: string,
  lookups: PendingKeyLookups,
  isCurrent: () => boolean
): Promise<PendingKeyMembership> {
  const local = await readLocal(conversationId);
  if (!isCurrent()) return 'unavailable';

  const id = encodeURIComponent(conversationId);
  let { serverId } = local;
  if (serverId === undefined && !local.isDM) {
    const channel = await lookup(`/api/v1/channels/${id}`, lookups);
    if (!isCurrent()) return 'unavailable';
    if (typeof channel !== 'string') {
      const ownerId = field(field(channel.body, 'channel'), 'server_id');
      if (typeof ownerId !== 'string' || ownerId === '') return 'unavailable';
      serverId = ownerId;
    } else if (channel !== 'not-member') {
      return channel;
    }
    // Not a channel this account can see, so it can only be a DM.
  }

  if (serverId !== undefined) {
    const path = `/api/v1/servers/${encodeURIComponent(serverId)}/members`;
    const members = await lookup(path, lookups);
    return typeof members === 'string'
      ? members
      : listIncludes(field(members.body, 'members'), userId);
  }

  const dm = await lookup(`/api/v1/dm/conversations/${id}`, lookups);
  return typeof dm === 'string'
    ? dm
    : listIncludes(field(field(dm.body, 'conversation'), 'participants'), userId);
}
