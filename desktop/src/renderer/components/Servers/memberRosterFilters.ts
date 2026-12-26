import type { PresenceStatus, ServerMember } from '../../stores/chat/memberStore';
import type { Role } from '../../types/server';
import type {
  ManagedMemberMetadata,
  MemberManagementMetadata,
  MemberPruneBasis,
  MemberPrunePeriod,
} from './memberManagementApi';

export type RosterSortField =
  | 'member'
  | 'status'
  | 'roles'
  | 'joined'
  | 'account_created'
  | 'last_visible_online'
  | 'last_server_activity';

interface RosterQuery {
  members: ServerMember[];
  assignableRoles: Role[];
  getMemberStatus: (id: string) => PresenceStatus;
  metadataByMember: ReadonlyMap<string, ManagedMemberMetadata>;
  searchQuery: string;
  statusFilter: 'all' | PresenceStatus;
  roleFilter: string;
  activityFilter: 'all' | MemberPruneBasis;
  activityPeriod: MemberPrunePeriod;
  sortField: RosterSortField;
  sortDirection: 'ascending' | 'descending';
  serverTime?: string;
}

// Date.parse truncates sub-millisecond digits. PostgreSQL can distinguish
// memberships joined within the same millisecond, including after a rejoin.
function instant(value: string | undefined | null): bigint | null {
  if (!value) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  const fraction = /\.(\d+)(?:Z|[+-]\d\d:\d\d)$/i.exec(value)?.[1] ?? '';
  return BigInt(ms) * 1_000_000n + BigInt(fraction.padEnd(9, '0').slice(3, 9));
}

export function matchingMetadata(
  members: ServerMember[],
  metadata: MemberManagementMetadata | null | undefined,
  canViewActivity: boolean
) {
  const result = new Map<string, ManagedMemberMetadata>();
  if (!metadata) return result;
  const joined = new Map(members.map((m) => [m.user_id, instant(m.joined_at)]));
  for (const row of metadata.members) {
    const at = instant(row.joinedAt);
    if (at === null || joined.get(row.userId) !== at) continue;
    result.set(
      row.userId,
      canViewActivity && metadata.canViewActivity
        ? row
        : { ...row, lastVisibleOnlineAt: null, lastServerActivityAt: null }
    );
  }
  return result;
}

// An inactivity filter is a view of known dates. Only a server preview can
// establish removal eligibility, including current protection and coverage.
function beforePeriod(serverTime: string | undefined, period: MemberPrunePeriod) {
  const now = instant(serverTime);
  if (now === null || !serverTime) return null;
  const cutoff = new Date(serverTime);
  if (period === '6mo' || period === '1y') {
    const day = cutoff.getUTCDate();
    cutoff.setUTCDate(1);
    cutoff.setUTCMonth(cutoff.getUTCMonth() - (period === '6mo' ? 6 : 12));
    const lastDay = new Date(
      Date.UTC(cutoff.getUTCFullYear(), cutoff.getUTCMonth() + 1, 0)
    ).getUTCDate();
    cutoff.setUTCDate(Math.min(day, lastDay));
  } else {
    cutoff.setUTCDate(cutoff.getUTCDate() - Number.parseInt(period, 10));
  }
  return now + BigInt(cutoff.getTime() - Date.parse(serverTime)) * 1_000_000n;
}

const statusOrder: Record<PresenceStatus, number> = { online: 0, dnd: 1, invisible: 2, offline: 2 };
const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
const onlineNow = 1n << 100n;

export function filterRoster(query: RosterQuery): ServerMember[] {
  const needle = query.searchQuery.trim().replace(/^@/, '').toLocaleLowerCase();
  const roles = new Map(
    query.assignableRoles.filter((role) => !role.is_default).map((role) => [role.id, role.name])
  );
  const cutoff = beforePeriod(query.serverTime, query.activityPeriod);
  const direction = query.sortDirection === 'ascending' ? 1 : -1;
  const rows = [];
  for (const member of query.members) {
    const name = member.display_name || member.username;
    if (
      needle &&
      ![name, member.username, member.user_id].some((s) => s.toLocaleLowerCase().includes(needle))
    )
      continue;
    const status = query.getMemberStatus(member.user_id);
    if (query.statusFilter !== 'all' && status !== query.statusFilter) continue;
    const custom = member.roles.filter((r) => roles.has(r.role_id));
    if (query.roleFilter === 'none' && custom.length > 0) continue;
    if (
      query.roleFilter !== 'all' &&
      query.roleFilter !== 'none' &&
      !custom.some((r) => r.role_id === query.roleFilter)
    )
      continue;
    const data = query.metadataByMember.get(member.user_id);
    const activity = instant(data?.lastServerActivityAt);
    const online =
      status === 'online' || status === 'dnd' ? onlineNow : instant(data?.lastVisibleOnlineAt);
    if (query.activityFilter !== 'all') {
      const observed = query.activityFilter === 'server_activity' ? activity : online;
      if (cutoff === null || observed === null || observed >= cutoff) continue;
    }
    rows.push({
      member,
      memberName: name,
      status: statusOrder[status],
      roles: custom
        .map((r) => roles.get(r.role_id) ?? '')
        .sort(collator.compare)
        .join('\u0000'),
      joined: instant(member.joined_at),
      account_created: instant(data?.accountCreatedAt),
      last_visible_online: online,
      last_server_activity: activity,
    });
  }
  const field = query.sortField;
  return rows
    .sort((a, b) => {
      let order = 0;
      if (field === 'member')
        order =
          collator.compare(a.memberName, b.memberName) ||
          collator.compare(a.member.username, b.member.username);
      else if (field === 'roles') order = collator.compare(a.roles, b.roles);
      else if (field === 'status') order = a.status - b.status;
      else {
        const left = a[field],
          right = b[field];
        if (left === null && right !== null) return 1;
        if (right === null && left !== null) return -1;
        if (left !== null && right !== null && left !== right) order = left < right ? -1 : 1;
      }
      return order * direction || a.member.user_id.localeCompare(b.member.user_id);
    })
    .map((row) => row.member);
}
