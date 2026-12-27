import { create } from 'zustand';
import { devtools, persist } from 'zustand/middleware';
import { wrapStore } from '../../utils/runtime/createStore';
import { Channel, ChannelGroup } from '../../types/chat';
import { isValidUUID } from '../../utils/runtime/uuid';
import { apiFetch } from '../../services/system/apiClient';
import { apiPath } from '../../services/system/apiPath';
import {
  isInvalidCollectionPageError,
  readCollectionPage,
} from '../../services/system/collectionPages';
import {
  isCollectionPagesV1Enabled,
  useClientConfigStore,
} from '../../stores/ui/clientConfigStore';
import { captureApiRequestContext } from '../../services/system/requestContext';
import { e2eeService } from '../../services/e2ee/e2eeService';
import { removeScope } from '../../services/messaging/searchService';
import {
  hasMalformedExpirationPolicyListRow,
  mergeExpirationPolicy,
  parseExpirationPolicyFromListRow,
  type ExpirationPolicy,
  type ExpirationPolicyReadRequest,
  type ExpirationPolicyReadResult,
} from '../../services/messaging/expirationPolicyApi';
import { createQuotaSafeStorage } from '../../utils/runtime/quotaSafeStorage';
import { isSameAuthLifecycle } from '../../services/system/postLoginHydrationLifecycle';
import { useChatStore } from './chatStore';
import { useUnreadStore } from './unreadStore';
import { useVoiceStore } from '../voice/voiceStore';
import { getCanAccessNsfw } from '../../hooks/ui/useCanAccessNsfw';

function invalidateChannelAccessState(channelId: string): void {
  // Fence pending decrypts before purging searchable plaintext so a stale
  // generation cannot recreate the search scope after channel access is lost.
  e2eeService.revokeChannelAccess(channelId);
  removeScope(channelId);
}

function purgeChannelAccessState(channelId: string): void {
  invalidateChannelAccessState(channelId);
  useChatStore.getState().clearMessages(channelId);
  useUnreadStore.getState().clearUnread(channelId);
  useVoiceStore.getState().pruneChannelVoiceState(channelId);
}

interface ChannelFetchJournal {
  serverId: string;
  removedChannelIds: Set<string>;
  channelEvents: Map<string, Channel | null>;
  channelUpdates: Map<string, Partial<Channel>>;
  channelGroupEvents: Map<string, ChannelGroup | null>;
  discarded: boolean;
  viewDiscarded: boolean;
  controller: AbortController;
}

const channelFetchJournals = new Set<ChannelFetchJournal>();
const hasLiveChannelFetch = () =>
  Array.from(channelFetchJournals).some((journal) => !journal.discarded && !journal.viewDiscarded);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

type ChannelRow = Record<string, unknown> & { id: string };

function isChannelRow(value: unknown): value is ChannelRow {
  return isRecord(value) && typeof value.id === 'string' && value.id.length > 0;
}

function isChannelGroup(value: unknown): value is ChannelGroup {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    value.id.length > 0 &&
    typeof value.server_id === 'string' &&
    typeof value.name === 'string' &&
    typeof value.position === 'number' &&
    typeof value.created_at === 'string' &&
    typeof value.updated_at === 'string'
  );
}

function mapChannel(row: Record<string, unknown>): Channel {
  const {
    expiration_window_seconds: _expirationWindowSeconds,
    expiration_updated_at: _expirationUpdatedAt,
    expiration_revision: _expirationRevision,
    expiration_backfill_pending: _expirationBackfillPending,
    expiration_include_pinned: _expirationIncludePinned,
    ...channel
  } = row;
  const mapped = channel as unknown as Channel;
  return { ...mapped, expirationPolicy: parseExpirationPolicyFromListRow(row) };
}

const UNSAFE_GROUP_KEY_CHARS_RE = /[\\/?#%]/;

function sanitizePersistedUUID(value: unknown): string | null {
  return typeof value === 'string' && isValidUUID(value) ? value : null;
}

function sanitizeLastChannelByServer(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object') return {};
  const result: Record<string, string> = {};
  for (const [serverId, channelId] of Object.entries(value)) {
    if (isValidUUID(serverId) && typeof channelId === 'string' && isValidUUID(channelId)) {
      result[serverId] = channelId;
    }
  }
  return result;
}

function sanitizeCollapsedGroups(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (groupKey): groupKey is string =>
      typeof groupKey === 'string' &&
      groupKey.length > 0 &&
      groupKey !== '.' &&
      groupKey !== '..' &&
      !UNSAFE_GROUP_KEY_CHARS_RE.test(groupKey)
  );
}

interface ChannelState {
  channels: Channel[];
  channelGroups: ChannelGroup[];
  /** A complete negotiated group list's conditional-write baseline. */
  channelGroupsOrderRevision: string | null;
  /** False until every negotiated group page has been staged and committed. */
  channelGroupsOrderReady: boolean;
  /** Structural group events advance this so the list can coalesce a reread. */
  channelGroupRefreshEpoch: number;
  collapsedGroups: string[]; // group IDs that are collapsed (persisted)
  activeChannelId: string | null;
  currentServerId: string | null;
  lastChannelByServer: Record<string, string>;
  channelIdsByServer: Record<string, string[]>;
  isLoading: boolean;
  error: string | null;
  invalidExpirationPolicyIds: Record<string, true>;

  fetchChannels: (
    serverId: string,
    read?: ExpirationPolicyReadRequest
  ) => Promise<ExpirationPolicyReadResult | undefined>;
  applyExpirationPolicy: (targetId: string, policy: ExpirationPolicy) => void;
  addChannel: (channel: Channel) => void;
  updateChannel: (channelId: string, updates: Partial<Channel>) => void;
  removeChannel: (channelId: string) => void;
  removeServerChannels: (serverId: string) => void;
  setActiveChannel: (channelId: string | null) => void;
  clearChannelView: () => void;
  clearChannels: () => void;

  // Channel group actions
  addChannelGroup: (group: ChannelGroup) => void;
  applyChannelGroupEvent: (group: ChannelGroup) => void;
  updateChannelGroup: (groupId: string, updates: Partial<ChannelGroup>) => void;
  removeChannelGroup: (groupId: string) => void;
  applyChannelGroupMove: (group: ChannelGroup, orderRevision: string) => void;
  toggleGroupCollapsed: (groupId: string) => void;
  reorderChannels: (
    updates: { channel_id: string; group_id: string | null; position: number }[]
  ) => void;

  // Voice text chat helpers
  getLinkedTextChannel: (voiceChannelId: string) => Channel | undefined;
}

function purgeMissingChannelAccessState(knownChannelIds: string[], channels: Channel[]): void {
  const fetchedIds = new Set(channels.map((channel) => channel.id));
  for (const channelId of knownChannelIds) {
    if (!fetchedIds.has(channelId)) purgeChannelAccessState(channelId);
  }
}

function selectActiveChannelId(channels: Channel[], lastChannelId?: string): string | null {
  const canAccessNsfw = getCanAccessNsfw().canAccess;
  if (lastChannelId) {
    const lastChannel = channels.find((channel) => channel.id === lastChannelId);
    if (lastChannel && (!lastChannel.is_nsfw || canAccessNsfw)) {
      return lastChannelId;
    }
  }
  const textChannels = channels.filter((channel) => channel.type === 'text');
  if (!canAccessNsfw) {
    const safeText = textChannels.find((channel) => !channel.is_nsfw);
    if (safeText) return safeText.id;
  }
  return textChannels[0]?.id ?? null;
}

function buildFetchedChannelState(
  journal: ChannelFetchJournal,
  currentServerId: string | null,
  requestedServerId: string,
  channels: Channel[],
  channelGroups: ChannelGroup[],
  channelIdsByServer: Record<string, string[]>,
  activeChannelId: string | null
): Partial<ChannelState> {
  if (journal.viewDiscarded || currentServerId !== requestedServerId) return { channelIdsByServer };
  return { channels, channelGroups, channelIdsByServer, activeChannelId };
}

function canReportChannelFetchError(
  journal: ChannelFetchJournal,
  currentServerId: string | null,
  requestedServerId: string
): boolean {
  return !journal.discarded && !journal.viewDiscarded && currentServerId === requestedServerId;
}

function isChannelReadSuperseded(
  journal: ChannelFetchJournal,
  currentServerId: string | null,
  requestedServerId: string,
  read: ExpirationPolicyReadRequest | undefined
): boolean {
  return Boolean(
    read &&
    (journal.discarded ||
      journal.viewDiscarded ||
      currentServerId !== requestedServerId ||
      !isSameAuthLifecycle(read.lifecycle))
  );
}

function isChannelFetchSuperseded(
  journal: ChannelFetchJournal,
  currentServerId: string | null,
  requestedServerId: string,
  read: ExpirationPolicyReadRequest | undefined
): boolean {
  return (
    journal.discarded || isChannelReadSuperseded(journal, currentServerId, requestedServerId, read)
  );
}

function channelFetchResult(
  read: ExpirationPolicyReadRequest | undefined,
  kind: 'superseded' | 'unavailable'
): ExpirationPolicyReadResult | undefined {
  return read ? { kind } : undefined;
}

function prepareChannelFetch(
  requestedServerId: string,
  currentState: Pick<ChannelState, 'activeChannelId' | 'currentServerId' | 'lastChannelByServer'>
): { updatedLastChannel: Record<string, string>; state: Partial<ChannelState> } {
  const updatedLastChannel = { ...currentState.lastChannelByServer };
  if (currentState.currentServerId && currentState.activeChannelId) {
    updatedLastChannel[currentState.currentServerId] = currentState.activeChannelId;
  }
  if (requestedServerId === currentState.currentServerId) {
    return { updatedLastChannel, state: { isLoading: true, error: null } };
  }
  return {
    updatedLastChannel,
    state: {
      activeChannelId: null,
      currentServerId: requestedServerId,
      lastChannelByServer: updatedLastChannel,
      isLoading: true,
      error: null,
    },
  };
}

function reportChannelFetchError(
  journal: ChannelFetchJournal,
  currentServerId: string | null,
  requestedServerId: string,
  error: unknown,
  set: (state: Partial<ChannelState>) => void
): void {
  if (!canReportChannelFetchError(journal, currentServerId, requestedServerId)) return;
  set({ error: error instanceof Error ? error.message : 'Failed to load channels' });
}

type FetchedChannels = {
  channels: Channel[];
  channelGroups: ChannelGroup[];
  invalidExpirationPolicyIds: Set<string>;
  channelGroupsOrderRevision: string | null;
  channelGroupsOrderReady: boolean;
};

function parseFetchedChannels(
  data: unknown,
  journal: ChannelFetchJournal
): FetchedChannels | undefined {
  if (!isRecord(data) || !Array.isArray(data.channels)) return undefined;
  if (
    data.channels.some(
      (channel) => !isRecord(channel) || typeof channel.id !== 'string' || channel.id === ''
    )
  ) {
    return undefined;
  }
  const rows = data.channels.map((channel) => channel as Record<string, unknown>);
  return {
    channels: rows.map(mapChannel).filter((channel) => !journal.removedChannelIds.has(channel.id)),
    channelGroups: Array.isArray(data.channel_groups)
      ? (data.channel_groups as ChannelGroup[])
      : [],
    invalidExpirationPolicyIds: new Set(
      rows
        .filter((channel) => hasMalformedExpirationPolicyListRow(channel))
        .map((channel) => channel.id as string)
    ),
    channelGroupsOrderRevision: null,
    channelGroupsOrderReady: false,
  };
}

function metadataString(metadata: Record<string, unknown>, field: string): string | null {
  const value = metadata[field];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function metadataCursor(
  metadata: Record<string, unknown>,
  field: string
): string | null | undefined {
  const value = metadata[field];
  return value === null || (typeof value === 'string' && value.length > 0 && value.trim() === value)
    ? value
    : undefined;
}

function metadataGroups(metadata: Record<string, unknown>): ChannelGroup[] | null {
  const groups = metadata.channel_groups;
  return Array.isArray(groups) && groups.every(isChannelGroup) ? groups : null;
}

function appendUniqueRows<T extends { id: string }>(
  destination: T[],
  seen: Set<string>,
  rows: T[]
): void {
  for (const row of rows) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    destination.push(row);
  }
}

async function fetchPagedChannels(
  serverId: string,
  journal: ChannelFetchJournal
): Promise<FetchedChannels> {
  const path = apiPath`/api/v1/servers/${serverId}/channels`;
  const groupPath = apiPath`/api/v1/servers/${serverId}/channel-groups`;
  const context = captureApiRequestContext();
  let restarted = false;

  while (true) {
    const channels: Channel[] = [];
    const channelIds = new Set<string>();
    const channelRows: ChannelRow[] = [];
    const channelCursors = new Set<string>();
    const groupCursors = new Set<string>();
    const channelRowIds = new Set<string>();
    try {
      let page = await readCollectionPage<ChannelRow>({
        path,
        field: 'channels',
        context,
        signal: journal.controller.signal,
        query: { page: 'v1' },
        validateItem: isChannelRow,
      });
      appendUniqueRows(channelRows, channelRowIds, page.items);
      const firstGroups = metadataGroups(page.metadata);
      const groupCursor = metadataCursor(page.metadata, 'channel_groups_next_cursor');
      const orderRevision = metadataString(page.metadata, 'channel_groups_order_revision');
      if (firstGroups === null || groupCursor === undefined || orderRevision === null) {
        throw new Error('Failed to load channel groups');
      }
      appendUniqueRows(channels, channelIds, page.items.map(mapChannel));

      while (page.nextCursor !== null) {
        if (channelCursors.has(page.nextCursor)) throw new Error('Repeated channel cursor');
        channelCursors.add(page.nextCursor);
        page = await readCollectionPage<ChannelRow>({
          path,
          field: 'channels',
          context,
          signal: journal.controller.signal,
          query: { page: 'v1', cursor: page.nextCursor },
          validateItem: isChannelRow,
        });
        appendUniqueRows(channelRows, channelRowIds, page.items);
        appendUniqueRows(channels, channelIds, page.items.map(mapChannel));
      }

      const groups = [...firstGroups];
      const groupIds = new Set(groups.map((group) => group.id));
      let nextGroupCursor = groupCursor;
      while (nextGroupCursor !== null) {
        if (groupCursors.has(nextGroupCursor)) throw new Error('Repeated channel group cursor');
        groupCursors.add(nextGroupCursor);
        const groupPage = await readCollectionPage<ChannelGroup>({
          path: groupPath,
          field: 'channel_groups',
          context,
          signal: journal.controller.signal,
          query: { page: 'v1', cursor: nextGroupCursor },
          validateItem: isChannelGroup,
        });
        if (metadataString(groupPage.metadata, 'order_revision') !== orderRevision) {
          throw new Error('Channel group order changed while loading');
        }
        appendUniqueRows(groups, groupIds, groupPage.items);
        nextGroupCursor = groupPage.nextCursor;
      }

      return {
        channels: channels.filter((channel) => !journal.removedChannelIds.has(channel.id)),
        channelGroups: groups,
        invalidExpirationPolicyIds: new Set(
          channelRows
            .filter((channel) => hasMalformedExpirationPolicyListRow(channel))
            .map((channel) => channel.id as string)
        ),
        channelGroupsOrderRevision: orderRevision,
        channelGroupsOrderReady: true,
      };
    } catch (error) {
      if (
        (channelCursors.size > 0 || groupCursors.size > 0) &&
        isInvalidCollectionPageError(error) &&
        !restarted
      ) {
        restarted = true;
        continue;
      }
      throw error;
    }
  }
}

function reconcileChannelGroupEvents(
  channelGroups: ChannelGroup[],
  journal: ChannelFetchJournal
): ChannelGroup[] {
  if (journal.channelGroupEvents.size === 0) return channelGroups;
  const byId = new Map(channelGroups.map((group) => [group.id, group]));
  for (const [id, group] of journal.channelGroupEvents) {
    if (group === null) byId.delete(id);
    else byId.set(id, group);
  }
  return Array.from(byId.values()).sort((a, b) => a.position - b.position);
}

function reconcileChannelEvents(channels: Channel[], journal: ChannelFetchJournal): Channel[] {
  const byId = new Map(channels.map((channel) => [channel.id, channel]));
  for (const [id, channel] of journal.channelEvents) {
    if (channel === null) byId.delete(id);
    else byId.set(id, channel);
  }
  for (const [id, updates] of journal.channelUpdates) {
    const channel = byId.get(id);
    if (channel) byId.set(id, { ...channel, ...updates });
  }
  return Array.from(byId.values()).filter((channel) => !journal.removedChannelIds.has(channel.id));
}

function buildFetchedChannelCommit(
  journal: ChannelFetchJournal,
  requestedServerId: string,
  updatedLastChannel: Record<string, string>,
  fetched: FetchedChannels,
  currentState: Pick<
    ChannelState,
    | 'channels'
    | 'currentServerId'
    | 'activeChannelId'
    | 'channelIdsByServer'
    | 'invalidExpirationPolicyIds'
    | 'channelGroupRefreshEpoch'
  >
): Partial<ChannelState> {
  const fetchedChannels = reconcileChannelEvents(fetched.channels, journal);
  purgeMissingChannelAccessState(
    currentState.channelIdsByServer[requestedServerId] ?? [],
    fetchedChannels
  );
  const currentById = new Map(currentState.channels.map((channel) => [channel.id, channel]));
  const channels = fetchedChannels.map((channel) => {
    if (fetched.invalidExpirationPolicyIds.has(channel.id)) return channel;
    const expirationPolicy = mergeExpirationPolicy(
      currentById.get(channel.id)?.expirationPolicy,
      channel.expirationPolicy
    );
    return expirationPolicy ? { ...channel, expirationPolicy } : channel;
  });
  const liveSelection =
    currentState.currentServerId === requestedServerId ? currentState.activeChannelId : null;
  const activeChannelId = selectActiveChannelId(
    channels,
    liveSelection ?? updatedLastChannel[requestedServerId]
  );
  const channelIdsByServer = {
    ...currentState.channelIdsByServer,
    [requestedServerId]: channels.map((channel) => channel.id),
  };
  const invalidExpirationPolicyIds = { ...currentState.invalidExpirationPolicyIds };
  for (const channel of channels) {
    if (fetched.invalidExpirationPolicyIds.has(channel.id))
      invalidExpirationPolicyIds[channel.id] = true;
    else delete invalidExpirationPolicyIds[channel.id];
  }
  return {
    ...buildFetchedChannelState(
      journal,
      currentState.currentServerId,
      requestedServerId,
      channels,
      reconcileChannelGroupEvents(fetched.channelGroups, journal),
      channelIdsByServer,
      activeChannelId
    ),
    invalidExpirationPolicyIds,
    channelGroupsOrderRevision:
      journal.channelGroupEvents.size === 0 ? fetched.channelGroupsOrderRevision : null,
    channelGroupsOrderReady:
      journal.channelGroupEvents.size === 0 && fetched.channelGroupsOrderReady,
    channelGroupRefreshEpoch:
      currentState.channelGroupRefreshEpoch + (journal.channelGroupEvents.size > 0 ? 1 : 0),
  };
}

function channelReadResult(
  read: ExpirationPolicyReadRequest,
  channels: Channel[],
  committedChannels: Channel[]
): ExpirationPolicyReadResult {
  const target = channels.find((channel) => channel.id === read.targetId);
  if (!target) return { kind: 'missing' };
  if (!target.expirationPolicy) return { kind: 'unavailable' };
  const policy = committedChannels.find(
    (channel) => channel.id === read.targetId
  )?.expirationPolicy;
  return policy ? { kind: 'fresh', policy } : { kind: 'superseded' };
}

function removeChannelFromServerIndex(
  channelIdsByServer: Record<string, string[]>,
  channelId: string
): Record<string, string[]> {
  return Object.fromEntries(
    Object.entries(channelIdsByServer).map(([serverId, channelIds]) => [
      serverId,
      channelIds.filter((id) => id !== channelId),
    ])
  );
}

export const useChannelStore = wrapStore(
  create<ChannelState>()(
    devtools(
      persist(
        (set, get) => ({
          channels: [],
          channelGroups: [],
          channelGroupsOrderRevision: null,
          channelGroupsOrderReady: false,
          channelGroupRefreshEpoch: 0,
          collapsedGroups: [],
          activeChannelId: null,
          currentServerId: null,
          lastChannelByServer: {},
          channelIdsByServer: {},
          isLoading: false,
          error: null,
          invalidExpirationPolicyIds: {},

          fetchChannels: async (serverId: string, read?: ExpirationPolicyReadRequest) => {
            if (read && !isSameAuthLifecycle(read.lifecycle)) return { kind: 'superseded' };
            const journal: ChannelFetchJournal = {
              serverId,
              removedChannelIds: new Set(),
              channelEvents: new Map(),
              channelUpdates: new Map(),
              channelGroupEvents: new Map(),
              discarded: false,
              viewDiscarded: false,
              controller: new AbortController(),
            };
            channelFetchJournals.add(journal);
            const prepared = prepareChannelFetch(serverId, get());
            set(prepared.state);

            try {
              const negotiatedPages = isCollectionPagesV1Enabled(
                useClientConfigStore.getState().serverCapabilities
              );
              let fetched: FetchedChannels | undefined;
              if (negotiatedPages) {
                fetched = await fetchPagedChannels(serverId, journal);
              } else {
                const response = await apiFetch(apiPath`/api/v1/servers/${serverId}/channels`, {
                  signal: journal.controller.signal,
                });
                if (isChannelFetchSuperseded(journal, get().currentServerId, serverId, read)) {
                  return channelFetchResult(read, 'superseded');
                }

                if (!response.ok) {
                  const data = await response.json();
                  if (isChannelFetchSuperseded(journal, get().currentServerId, serverId, read)) {
                    return channelFetchResult(read, 'superseded');
                  }
                  throw new Error(data.error || 'Failed to load channels');
                }

                const data: unknown = await response.json();
                if (isChannelFetchSuperseded(journal, get().currentServerId, serverId, read)) {
                  return channelFetchResult(read, 'superseded');
                }
                fetched = parseFetchedChannels(data, journal);
              }
              if (isChannelFetchSuperseded(journal, get().currentServerId, serverId, read)) {
                return channelFetchResult(read, 'superseded');
              }
              if (!fetched) throw new Error('Failed to load channels');
              const committedState = get();
              set(
                buildFetchedChannelCommit(
                  journal,
                  serverId,
                  prepared.updatedLastChannel,
                  fetched,
                  committedState
                )
              );
              if (!read) return undefined;
              if (isChannelFetchSuperseded(journal, get().currentServerId, serverId, read)) {
                return { kind: 'superseded' };
              }
              return channelReadResult(read, fetched.channels, get().channels);
            } catch (error) {
              if (isChannelFetchSuperseded(journal, get().currentServerId, serverId, read)) {
                return channelFetchResult(read, 'superseded');
              }
              reportChannelFetchError(journal, get().currentServerId, serverId, error, set);
              return channelFetchResult(read, 'unavailable');
            } finally {
              channelFetchJournals.delete(journal);
              set({ isLoading: hasLiveChannelFetch() });
            }
          },

          applyExpirationPolicy: (targetId: string, policy: ExpirationPolicy) => {
            set((state) => {
              const channels = state.channels.map((channel) => {
                if (channel.id !== targetId) return channel;
                const expirationPolicy = mergeExpirationPolicy(channel.expirationPolicy, policy);
                return expirationPolicy ? { ...channel, expirationPolicy } : channel;
              });
              // Clearing the invalid marker is part of accepting the policy, not a separate
              // concern. A list response that failed to parse a scope's policy sets the marker,
              // and useExpirationPolicy reports `unavailable` while it is set — so without this
              // a validated event would update the policy and the composer would still say
              // nothing about retention until the next successful refetch.
              if (!state.invalidExpirationPolicyIds[targetId]) return { channels };
              const invalidExpirationPolicyIds = { ...state.invalidExpirationPolicyIds };
              delete invalidExpirationPolicyIds[targetId];
              return { channels, invalidExpirationPolicyIds };
            });
          },

          addChannel: (channel: Channel) => {
            for (const journal of channelFetchJournals) {
              if (journal.serverId === channel.server_id)
                journal.channelEvents.set(channel.id, channel);
            }
            set((state) => {
              // Deduplicate: API response + WS broadcast can both call addChannel
              if (state.channels.some((c) => c.id === channel.id)) return state;
              const serverChannelIds = state.channelIdsByServer[channel.server_id] ?? [];
              return {
                channels: [...state.channels, channel],
                channelIdsByServer: {
                  ...state.channelIdsByServer,
                  [channel.server_id]: [...serverChannelIds, channel.id],
                },
              };
            });
          },

          updateChannel: (channelId: string, updates: Partial<Channel>) => {
            const channel = get().channels.find((item) => item.id === channelId);
            if (channel) {
              for (const journal of channelFetchJournals) {
                if (journal.serverId === channel.server_id) {
                  journal.channelUpdates.set(channelId, {
                    ...journal.channelUpdates.get(channelId),
                    ...updates,
                  });
                }
              }
            }
            set((state) => ({
              channels: state.channels.map((c) => (c.id === channelId ? { ...c, ...updates } : c)),
            }));
          },

          removeChannel: (channelId: string) => {
            for (const journal of channelFetchJournals) {
              journal.removedChannelIds.add(channelId);
              journal.channelEvents.set(channelId, null);
            }
            const { activeChannelId, lastChannelByServer } = get();

            purgeChannelAccessState(channelId);

            // Clean up lastChannelByServer references to this channel
            const updatedLastChannel = { ...lastChannelByServer };
            for (const [serverId, chId] of Object.entries(updatedLastChannel)) {
              if (chId === channelId) delete updatedLastChannel[serverId];
            }

            set((state) => ({
              channels: state.channels.filter((c) => c.id !== channelId),
              channelIdsByServer: removeChannelFromServerIndex(state.channelIdsByServer, channelId),
              activeChannelId: activeChannelId === channelId ? null : activeChannelId,
              lastChannelByServer: updatedLastChannel,
              isLoading: hasLiveChannelFetch(),
            }));
          },

          removeServerChannels: (serverId: string) => {
            for (const journal of channelFetchJournals) {
              if (journal.serverId === serverId) {
                journal.discarded = true;
                journal.controller.abort();
              }
            }
            const state = get();
            const channelIds = new Set(state.channelIdsByServer[serverId] ?? []);
            for (const channel of state.channels) {
              if (channel.server_id === serverId) channelIds.add(channel.id);
            }
            for (const channelId of channelIds) purgeChannelAccessState(channelId);
            useVoiceStore.getState().pruneServerVoiceState(serverId, Array.from(channelIds));

            const channelIdsByServer = { ...state.channelIdsByServer };
            delete channelIdsByServer[serverId];
            const lastChannelByServer = { ...state.lastChannelByServer };
            delete lastChannelByServer[serverId];

            set({
              ...(state.currentServerId === serverId
                ? {
                    channels: [],
                    channelGroups: [],
                    channelGroupsOrderRevision: null,
                    channelGroupsOrderReady: false,
                    channelGroupRefreshEpoch: 0,
                    activeChannelId: null,
                    currentServerId: null,
                    isLoading: false,
                    error: null,
                  }
                : {}),
              channelIdsByServer,
              lastChannelByServer,
              isLoading: hasLiveChannelFetch(),
            });
          },

          setActiveChannel: (channelId: string | null) => {
            const { currentServerId, lastChannelByServer } = get();
            const updates: Partial<ChannelState> = { activeChannelId: channelId };

            // Track last-viewed channel per server
            if (currentServerId && channelId) {
              updates.lastChannelByServer = {
                ...lastChannelByServer,
                [currentServerId]: channelId,
              };
            }

            set(updates);
          },

          clearChannelView: () => {
            // No server is selected, but access to other known servers has not
            // been revoked. Clear only the rendered server view and preserve
            // per-server key/search/message/unread state.
            for (const journal of channelFetchJournals) journal.viewDiscarded = true;
            set({
              channels: [],
              channelGroups: [],
              channelGroupsOrderRevision: null,
              channelGroupsOrderReady: false,
              channelGroupRefreshEpoch: 0,
              activeChannelId: null,
              currentServerId: null,
              isLoading: false,
              error: null,
              invalidExpirationPolicyIds: {},
            });
          },

          clearChannels: () => {
            for (const journal of channelFetchJournals) {
              journal.discarded = true;
              journal.controller.abort();
            }
            const state = get();
            const channelIds = new Set([
              ...state.channels.map((channel) => channel.id),
              ...Object.values(state.channelIdsByServer).flat(),
            ]);
            for (const channelId of channelIds) purgeChannelAccessState(channelId);

            set({
              channels: [],
              channelGroups: [],
              channelGroupsOrderRevision: null,
              channelGroupsOrderReady: false,
              channelGroupRefreshEpoch: 0,
              channelIdsByServer: {},
              activeChannelId: null,
              currentServerId: null,
              isLoading: false,
              error: null,
              invalidExpirationPolicyIds: {},
            });
          },

          // Channel group actions
          addChannelGroup: (group: ChannelGroup) => {
            set((state) => {
              // Deduplicate: API response + WS broadcast can both call addChannelGroup
              if (state.channelGroups.some((g) => g.id === group.id)) return state;
              return {
                channelGroups: [...state.channelGroups, group].sort(
                  (a, b) => a.position - b.position
                ),
                channelGroupsOrderRevision: null,
                channelGroupsOrderReady: false,
                channelGroupRefreshEpoch: state.channelGroupRefreshEpoch + 1,
              };
            });
          },

          applyChannelGroupEvent: (group: ChannelGroup) => {
            for (const journal of channelFetchJournals) {
              if (journal.serverId === group.server_id)
                journal.channelGroupEvents.set(group.id, group);
            }
            set((state) => {
              const exists = state.channelGroups.some((item) => item.id === group.id);
              return {
                channelGroups: (exists
                  ? state.channelGroups.map((item) => (item.id === group.id ? group : item))
                  : [...state.channelGroups, group]
                ).sort((a, b) => a.position - b.position),
                channelGroupsOrderRevision: null,
                channelGroupsOrderReady: false,
                channelGroupRefreshEpoch: state.channelGroupRefreshEpoch + 1,
              };
            });
          },

          updateChannelGroup: (groupId: string, updates: Partial<ChannelGroup>) => {
            set((state) => ({
              channelGroups: state.channelGroups
                .map((g) => (g.id === groupId ? { ...g, ...updates } : g))
                .sort((a, b) => a.position - b.position),
              channelGroupsOrderRevision: null,
              channelGroupsOrderReady: false,
              channelGroupRefreshEpoch: state.channelGroupRefreshEpoch + 1,
            }));
          },

          removeChannelGroup: (groupId: string) => {
            for (const journal of channelFetchJournals) {
              journal.channelGroupEvents.set(groupId, null);
            }
            set((state) => ({
              channelGroups: state.channelGroups.filter((g) => g.id !== groupId),
              // Channels in this group become uncategorized (group_id = null)
              channels: state.channels.map((c) =>
                c.group_id === groupId ? { ...c, group_id: null } : c
              ),
              collapsedGroups: state.collapsedGroups.filter((id) => id !== groupId),
              channelGroupsOrderRevision: null,
              channelGroupsOrderReady: false,
              channelGroupRefreshEpoch: state.channelGroupRefreshEpoch + 1,
            }));
          },

          applyChannelGroupMove: (group: ChannelGroup, orderRevision: string) => {
            set((state) => {
              const current = state.channelGroups.find((item) => item.id === group.id);
              if (!current) return state;
              const ordered = state.channelGroups
                .filter((item) => item.id !== group.id)
                .sort((a, b) => a.position - b.position);
              const destination = Math.max(0, Math.min(group.position, ordered.length));
              ordered.splice(destination, 0, { ...current, ...group, position: destination });
              return {
                channelGroups: ordered.map((item, position) => ({ ...item, position })),
                channelGroupsOrderRevision: orderRevision,
                channelGroupsOrderReady: true,
              };
            });
          },

          toggleGroupCollapsed: (groupId: string) => {
            set((state) => ({
              collapsedGroups: state.collapsedGroups.includes(groupId)
                ? state.collapsedGroups.filter((id) => id !== groupId)
                : [...state.collapsedGroups, groupId],
            }));
          },

          reorderChannels: (updates) => {
            const currentChannels = get().channels;
            for (const update of updates) {
              const channel = currentChannels.find((item) => item.id === update.channel_id);
              if (!channel) continue;
              for (const journal of channelFetchJournals) {
                if (journal.serverId !== channel.server_id) continue;
                journal.channelUpdates.set(update.channel_id, {
                  ...journal.channelUpdates.get(update.channel_id),
                  group_id: update.group_id,
                  position: update.position,
                });
              }
            }
            set((state) => {
              const channelMap = new Map(state.channels.map((c) => [c.id, c]));
              for (const u of updates) {
                const ch = channelMap.get(u.channel_id);
                if (ch) {
                  channelMap.set(u.channel_id, {
                    ...ch,
                    group_id: u.group_id,
                    position: u.position,
                  });
                }
              }
              return { channels: Array.from(channelMap.values()) };
            });
          },

          // Voice text chat helpers
          getLinkedTextChannel: (voiceChannelId: string) => {
            return get().channels.find((c) => c.linked_voice_channel_id === voiceChannelId);
          },
        }),
        {
          name: 'concord-channels',
          partialize: (state) => ({
            activeChannelId: state.activeChannelId,
            currentServerId: state.currentServerId,
            lastChannelByServer: state.lastChannelByServer,
            collapsedGroups: state.collapsedGroups,
          }),
          storage: createQuotaSafeStorage<Partial<ChannelState>>(),
          merge: (persistedState, currentState) => {
            const persisted = (persistedState ?? {}) as Partial<ChannelState>;
            return {
              ...currentState,
              activeChannelId: sanitizePersistedUUID(persisted.activeChannelId),
              currentServerId: sanitizePersistedUUID(persisted.currentServerId),
              lastChannelByServer: sanitizeLastChannelByServer(persisted.lastChannelByServer),
              collapsedGroups: sanitizeCollapsedGroups(persisted.collapsedGroups),
            };
          },
        }
      ),
      { name: 'ChannelStore' }
    )
  )
);
