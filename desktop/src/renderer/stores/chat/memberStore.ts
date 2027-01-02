import { create } from 'zustand';
import { devtools } from 'zustand/middleware';
import { wrapStore } from '../../utils/runtime/createStore';
import { apiFetch } from '../../services/system/apiClient';
import type { MemberRoleInfo, ServerTag } from '../../types/server';
import { ServerRoleSchema } from '../../types/ws-events';

export type PresenceStatus = 'online' | 'offline' | 'dnd' | 'invisible';
export type MemberListScope = 'channel' | 'all';

export interface ServerMember {
  user_id: string;
  username: string;
  display_name?: string;
  bio?: string;
  avatar_url?: string;
  header_image_url?: string;
  color_scheme?: string;
  server_tag?: ServerTag | null;
  role: 'owner' | 'admin' | 'member';
  joined_at: string;
  last_seen?: number;
  roles: MemberRoleInfo[];
  server_muted?: boolean;
  server_deafened?: boolean;
  timed_out_until?: string | null;
}

interface MemberState {
  members: ServerMember[];
  /** The server `members` was loaded for; null until a load lands. */
  membersServerId: string | null;
  /** The server whose `fetchMembers` request is currently in flight; null when idle. */
  membersLoadingServerId: string | null;
  /** Whether MemberList shows only viewers of the active channel or the whole server. */
  memberListScope: MemberListScope;
  /** Cached channel viewer lists keyed by channel ID. */
  channelMembersByChannel: Record<string, ServerMember[]>;
  /** Owning server ID for each cached channel viewer list. */
  channelMembersServerByChannel: Record<string, string>;
  channelMembersLoading: boolean;
  channelMembersError: string | null;
  onlineUserIds: Set<string>;
  userStatuses: Map<string, PresenceStatus>;
  lastSeenByUser: Map<string, number>;
  selfStatus: PresenceStatus;
  isLoading: boolean;
  error: string | null;

  fetchMembers: (serverId: string) => Promise<void>;
  fetchChannelMembers: (channelId: string, serverId?: string) => Promise<void>;
  setMemberListScope: (scope: MemberListScope) => void;
  invalidateChannelMembers: (channelIds?: readonly string[]) => void;
  invalidateChannelMembersForServer: (
    serverId: string,
    extraChannelIds?: readonly string[]
  ) => void;
  addMember: (member: ServerMember) => void;
  removeMember: (userId: string, serverId?: string) => void;
  updateMemberProfile: (
    userId: string,
    updates: Partial<
      Pick<
        ServerMember,
        | 'username'
        | 'display_name'
        | 'avatar_url'
        | 'header_image_url'
        | 'color_scheme'
        | 'server_tag'
      >
    >
  ) => void;
  setMemberTimeout: (userId: string, timedOutUntil: string | null, serverId?: string) => void;
  setOnlineUsers: (userIds: string[]) => void;
  setUserOnline: (userId: string) => void;
  setUserOffline: (userId: string) => void;
  setUserStatus: (userId: string, status: PresenceStatus) => void;
  setUserLastSeen: (userId: string, timestamp: number) => void;
  setPresenceSnapshot: (users: Array<{ user_id: string; status: PresenceStatus }>) => void;
  setSelfStatus: (status: PresenceStatus) => void;
  clearMembers: () => void;
}

// The latest fetchMembers call, or a clear, owns the list: an older response
// that lands later (another server, or before a clear) writes nothing.
let membersRequestSeq = 0;
let channelMembersRequestSeq = 0;
const channelMembersSeqByChannel: Record<string, number> = {};
const inFlightChannelMembers = new Set<string>();

function updateMemberInChannelCaches(
  cache: Record<string, ServerMember[]>,
  updater: (list: ServerMember[]) => ServerMember[] | null,
  filter?: (channelId: string) => boolean
): Record<string, ServerMember[]> {
  let changed = false;
  const next: Record<string, ServerMember[]> = {};
  for (const [channelId, list] of Object.entries(cache)) {
    if (filter && !filter(channelId)) {
      next[channelId] = list;
      continue;
    }
    const updated = updater(list);
    if (updated !== null) {
      changed = true;
      next[channelId] = updated;
    } else {
      next[channelId] = list;
    }
  }
  return changed ? next : cache;
}

export const useMemberStore = wrapStore(
  create<MemberState>()(
    devtools(
      (set, get) => ({
        members: [],
        membersServerId: null,
        membersLoadingServerId: null,
        memberListScope: 'channel' as MemberListScope,
        channelMembersByChannel: {},
        channelMembersServerByChannel: {},
        channelMembersLoading: false,
        channelMembersError: null,
        onlineUserIds: new Set<string>(),
        userStatuses: new Map<string, PresenceStatus>(),
        lastSeenByUser: new Map<string, number>(),
        selfStatus: 'online' as PresenceStatus,
        isLoading: false,
        error: null,

        fetchMembers: async (serverId: string) => {
          const prevServerId = get().membersServerId ?? get().membersLoadingServerId;
          if (prevServerId !== null && prevServerId !== serverId) {
            get().invalidateChannelMembersForServer(prevServerId);
          }
          const seq = ++membersRequestSeq;
          set({ isLoading: true, membersLoadingServerId: serverId, error: null });

          try {
            const response = await apiFetch(`/api/v1/servers/${serverId}/members`);

            if (!response.ok) {
              const data = await response.json();
              throw new Error(data.error || 'Failed to load members');
            }

            const data = await response.json();
            if (seq !== membersRequestSeq) return;
            // Components use the role as a CSS class, so only a known value may pass.
            const members = ((data.members || []) as ServerMember[]).map((m) => ({
              ...m,
              role: ServerRoleSchema.parse(m.role),
            }));

            // Populate lastSeenByUser from API response
            const lastSeenMap = new Map<string, number>();
            for (const m of members) {
              if (m.last_seen) {
                lastSeenMap.set(m.user_id, m.last_seen);
              }
            }

            set({
              members,
              membersServerId: serverId,
              membersLoadingServerId: null,
              isLoading: false,
              lastSeenByUser: lastSeenMap,
            });
          } catch (error) {
            if (seq !== membersRequestSeq) return;
            set({
              error: error instanceof Error ? error.message : 'Failed to load members',
              isLoading: false,
              membersLoadingServerId: null,
            });
          }
        },

        fetchChannelMembers: async (channelId: string, serverId?: string) => {
          const seq = ++channelMembersRequestSeq;
          channelMembersSeqByChannel[channelId] = seq;
          inFlightChannelMembers.add(channelId);
          const resolvedServerId =
            serverId ?? get().membersServerId ?? get().membersLoadingServerId;
          set({ channelMembersLoading: true, channelMembersError: null });

          try {
            const response = await apiFetch(`/api/v1/channels/${channelId}/members`);
            if (!response.ok) {
              const data = await response.json().catch(() => ({}));
              throw new Error(data.error || 'Failed to load channel members');
            }

            const data = await response.json();
            if (channelMembersSeqByChannel[channelId] !== seq) return;
            inFlightChannelMembers.delete(channelId);
            const channelMembers = (data.members || []) as ServerMember[];

            set((state) => {
              const nextLastSeen = new Map(state.lastSeenByUser);
              for (const m of channelMembers) {
                if (m.last_seen) nextLastSeen.set(m.user_id, m.last_seen);
              }
              return {
                channelMembersByChannel: {
                  ...state.channelMembersByChannel,
                  [channelId]: channelMembers,
                },
                ...(resolvedServerId !== null
                  ? {
                      channelMembersServerByChannel: {
                        ...state.channelMembersServerByChannel,
                        [channelId]: resolvedServerId,
                      },
                    }
                  : {}),
                channelMembersLoading: inFlightChannelMembers.size > 0,
                lastSeenByUser: nextLastSeen,
              };
            });
          } catch (error) {
            if (channelMembersSeqByChannel[channelId] !== seq) return;
            inFlightChannelMembers.delete(channelId);
            set({
              channelMembersError:
                error instanceof Error ? error.message : 'Failed to load channel members',
              channelMembersLoading: inFlightChannelMembers.size > 0,
            });
          }
        },

        setMemberListScope: (scope: MemberListScope) => {
          set({ memberListScope: scope });
        },

        invalidateChannelMembers: (channelIds?: readonly string[]) => {
          if (!channelIds) {
            channelMembersRequestSeq += 1;
            for (const id of Object.keys(channelMembersSeqByChannel)) {
              delete channelMembersSeqByChannel[id];
            }
            inFlightChannelMembers.clear();
            set({
              channelMembersByChannel: {},
              channelMembersServerByChannel: {},
              channelMembersLoading: false,
              channelMembersError: null,
            });
            return;
          }
          if (channelIds.length === 0) return;
          let droppedInFlight = false;
          for (const id of channelIds) {
            // Bump sequence even if the channel is not yet cached so any in-flight
            // request started before this invalidation cannot commit stale data.
            channelMembersSeqByChannel[id] = ++channelMembersRequestSeq;
            if (inFlightChannelMembers.delete(id)) {
              droppedInFlight = true;
            }
          }
          set((state) => {
            const present = channelIds.filter(
              (id) =>
                id in state.channelMembersByChannel || id in state.channelMembersServerByChannel
            );
            if (present.length === 0 && !droppedInFlight) return state;
            const next = { ...state.channelMembersByChannel };
            const nextServers = { ...state.channelMembersServerByChannel };
            for (const id of present) {
              delete next[id];
              delete nextServers[id];
            }
            return {
              channelMembersByChannel: next,
              channelMembersServerByChannel: nextServers,
              ...(droppedInFlight
                ? { channelMembersLoading: inFlightChannelMembers.size > 0 }
                : {}),
            };
          });
        },

        invalidateChannelMembersForServer: (
          serverId: string,
          extraChannelIds?: readonly string[]
        ) => {
          const ids = new Set<string>(extraChannelIds ?? []);
          for (const [channelId, ownerServerId] of Object.entries(
            get().channelMembersServerByChannel
          )) {
            if (ownerServerId === serverId) ids.add(channelId);
          }
          if (ids.size > 0) {
            get().invalidateChannelMembers(Array.from(ids));
          }
        },

        addMember: (member: ServerMember) => {
          set((state) => {
            // Avoid duplicates
            if (state.members.some((m) => m.user_id === member.user_id)) {
              return state;
            }
            return { members: [...state.members, member] };
          });
        },

        removeMember: (userId: string, serverId?: string) => {
          set((state) => {
            const targetServerId = serverId ?? state.membersServerId;
            return {
              members: state.members.filter((m) => m.user_id !== userId),
              channelMembersByChannel: updateMemberInChannelCaches(
                state.channelMembersByChannel,
                (list) => {
                  const filtered = list.filter((m) => m.user_id !== userId);
                  return filtered.length === list.length ? null : filtered;
                },
                (channelId) => {
                  const cachedServer = state.channelMembersServerByChannel[channelId];
                  return !targetServerId || !cachedServer || cachedServer === targetServerId;
                }
              ),
            };
          });
        },

        updateMemberProfile: (userId: string, updates) => {
          set((state) => {
            const idx = state.members.findIndex((m) => m.user_id === userId);
            const updatedMembers = idx >= 0 ? [...state.members] : state.members;
            if (idx >= 0) {
              updatedMembers[idx] = { ...updatedMembers[idx], ...updates };
            }
            const nextCache = updateMemberInChannelCaches(state.channelMembersByChannel, (list) => {
              const memberIdx = list.findIndex((m) => m.user_id === userId);
              if (memberIdx < 0) return null;
              const copy = [...list];
              copy[memberIdx] = { ...copy[memberIdx], ...updates };
              return copy;
            });
            if (idx < 0 && nextCache === state.channelMembersByChannel) return state;
            return { members: updatedMembers, channelMembersByChannel: nextCache };
          });
        },

        setMemberTimeout: (userId: string, timedOutUntil: string | null, serverId?: string) => {
          set((state) => {
            const targetServerId = serverId ?? state.membersServerId;
            const idx = state.members.findIndex((m) => m.user_id === userId);
            const updatedMembers = idx >= 0 ? [...state.members] : state.members;
            if (idx >= 0) {
              updatedMembers[idx] = { ...updatedMembers[idx], timed_out_until: timedOutUntil };
            }
            const nextCache = updateMemberInChannelCaches(
              state.channelMembersByChannel,
              (list) => {
                const memberIdx = list.findIndex((m) => m.user_id === userId);
                if (memberIdx < 0) return null;
                const copy = [...list];
                copy[memberIdx] = { ...copy[memberIdx], timed_out_until: timedOutUntil };
                return copy;
              },
              (channelId) => {
                const cachedServer = state.channelMembersServerByChannel[channelId];
                return !targetServerId || !cachedServer || cachedServer === targetServerId;
              }
            );
            if (idx < 0 && nextCache === state.channelMembersByChannel) return state;
            return { members: updatedMembers, channelMembersByChannel: nextCache };
          });
        },

        setOnlineUsers: (userIds: string[]) => {
          const onlineSet = new Set(userIds);
          const existing = get().userStatuses;
          const statusMap = new Map<string, PresenceStatus>();
          for (const id of userIds) {
            // Preserve existing non-offline status (e.g. dnd, invisible)
            const current = existing.get(id);
            statusMap.set(id, current && current !== 'offline' ? current : 'online');
          }
          set({ onlineUserIds: onlineSet, userStatuses: statusMap });
        },

        setUserOnline: (userId: string) => {
          set((state) => {
            const nextOnline = new Set(state.onlineUserIds);
            nextOnline.add(userId);
            const nextStatuses = new Map(state.userStatuses);
            nextStatuses.set(userId, 'online');
            return { onlineUserIds: nextOnline, userStatuses: nextStatuses };
          });
        },

        setUserOffline: (userId: string) => {
          set((state) => {
            const nextOnline = new Set(state.onlineUserIds);
            nextOnline.delete(userId);
            const nextStatuses = new Map(state.userStatuses);
            nextStatuses.set(userId, 'offline');
            return { onlineUserIds: nextOnline, userStatuses: nextStatuses };
          });
        },

        setUserStatus: (userId: string, status: PresenceStatus) => {
          set((state) => {
            const nextStatuses = new Map(state.userStatuses);
            nextStatuses.set(userId, status);
            const nextOnline = new Set(state.onlineUserIds);
            if (status === 'online' || status === 'dnd') {
              nextOnline.add(userId);
            } else {
              nextOnline.delete(userId);
            }
            return { userStatuses: nextStatuses, onlineUserIds: nextOnline };
          });
        },

        setUserLastSeen: (userId: string, timestamp: number) => {
          set((state) => {
            const nextLastSeen = new Map(state.lastSeenByUser);
            nextLastSeen.set(userId, timestamp);
            return { lastSeenByUser: nextLastSeen };
          });
        },

        setPresenceSnapshot: (users: Array<{ user_id: string; status: PresenceStatus }>) => {
          const onlineSet = new Set<string>();
          const statusMap = new Map<string, PresenceStatus>();
          for (const u of users) {
            const status = u.status;
            statusMap.set(u.user_id, status);
            if (status === 'online' || status === 'dnd') {
              onlineSet.add(u.user_id);
            }
          }
          set({ onlineUserIds: onlineSet, userStatuses: statusMap });
        },

        setSelfStatus: (status: PresenceStatus) => {
          set({ selfStatus: status });
        },

        clearMembers: () => {
          // Preserve presence state — it's global, not tied to a specific server's member list
          membersRequestSeq += 1;
          channelMembersRequestSeq += 1;
          for (const id of Object.keys(channelMembersSeqByChannel)) {
            delete channelMembersSeqByChannel[id];
          }
          inFlightChannelMembers.clear();
          set({
            members: [],
            membersServerId: null,
            membersLoadingServerId: null,
            channelMembersByChannel: {},
            channelMembersServerByChannel: {},
            channelMembersLoading: false,
            channelMembersError: null,
            isLoading: false,
            error: null,
          });
        },
      }),
      { name: 'MemberStore' }
    )
  )
);
