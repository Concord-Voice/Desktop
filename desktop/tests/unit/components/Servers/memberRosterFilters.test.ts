import { describe, expect, it } from 'vitest';
import type { ServerMember } from '@/renderer/stores/chat/memberStore';
import type { Role } from '@/renderer/types/server';
import type {
  ManagedMemberMetadata,
  MemberManagementMetadata,
} from '@/renderer/components/Servers/memberManagementApi';
import { filterRoster, matchingMetadata } from '@/renderer/components/Servers/memberRosterFilters';

const roles: Role[] = [
  {
    id: 'role-mod',
    server_id: 'server',
    name: 'Moderator',
    color: null,
    position: 1,
    permissions: '0',
    is_default: false,
    is_managed: false,
    display_separately: false,
    mentionable: false,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  },
];

function member(
  id: string,
  username = id,
  joinedAt = '2026-01-01T00:00:00.000000000Z'
): ServerMember {
  return { user_id: id, username, role: 'member', joined_at: joinedAt, roles: [] };
}

function query(overrides: Record<string, unknown> = {}) {
  return {
    members: [member('alpha', 'Alpha'), member('beta', 'Beta'), member('gamma', 'Gamma')],
    assignableRoles: roles,
    getMemberStatus: () => 'offline' as const,
    metadataByMember: new Map<string, ManagedMemberMetadata>(),
    searchQuery: '',
    statusFilter: 'all' as const,
    roleFilter: 'all',
    activityFilter: 'all' as const,
    activityPeriod: '30d' as const,
    sortField: 'member' as const,
    sortDirection: 'ascending' as const,
    serverTime: '2026-07-31T12:00:00.000000000Z',
    ...overrides,
  };
}

describe('memberRosterFilters', () => {
  it('matches case-insensitive display names, handles with @, and user IDs from the first character', () => {
    const members = [
      { ...member('f3c0a2', 'wizard'), display_name: 'FistWizard' },
      member('other', 'Momo'),
    ];
    expect(filterRoster(query({ members, searchQuery: '@WIZ' })).map((row) => row.user_id)).toEqual(
      ['f3c0a2']
    );
    expect(filterRoster(query({ members, searchQuery: '3c0' })).map((row) => row.user_id)).toEqual([
      'f3c0a2',
    ]);
  });

  it('keeps unknown activity dates last in both date directions with a stable user-ID tie break', () => {
    const members = [member('z'), member('a'), member('known')];
    const metadataByMember = new Map<string, ManagedMemberMetadata>([
      [
        'known',
        {
          userId: 'known',
          joinedAt: members[2].joined_at,
          accountCreatedAt: '2020-01-01T00:00:00Z',
          lastVisibleOnlineAt: null,
          lastServerActivityAt: '2026-01-01T00:00:00Z',
        },
      ],
    ]);
    const ascending = filterRoster(
      query({ members, metadataByMember, sortField: 'last_server_activity' })
    );
    const descending = filterRoster(
      query({
        members,
        metadataByMember,
        sortField: 'last_server_activity',
        sortDirection: 'descending',
      })
    );
    expect(ascending.map((row) => row.user_id)).toEqual(['known', 'a', 'z']);
    expect(descending.map((row) => row.user_id)).toEqual(['known', 'a', 'z']);
  });

  it('treats Online and DND as visible now, so neither passes a stale visible-online filter', () => {
    const members = [member('online'), member('dnd'), member('offline')];
    const metadataByMember = new Map<string, ManagedMemberMetadata>([
      [
        'online',
        {
          userId: 'online',
          joinedAt: members[0].joined_at,
          accountCreatedAt: '2020-01-01T00:00:00Z',
          lastVisibleOnlineAt: '2020-01-01T00:00:00Z',
          lastServerActivityAt: null,
        },
      ],
      [
        'dnd',
        {
          userId: 'dnd',
          joinedAt: members[1].joined_at,
          accountCreatedAt: '2020-01-01T00:00:00Z',
          lastVisibleOnlineAt: '2020-01-01T00:00:00Z',
          lastServerActivityAt: null,
        },
      ],
      [
        'offline',
        {
          userId: 'offline',
          joinedAt: members[2].joined_at,
          accountCreatedAt: '2020-01-01T00:00:00Z',
          lastVisibleOnlineAt: '2020-01-01T00:00:00Z',
          lastServerActivityAt: null,
        },
      ],
    ]);
    const rows = filterRoster(
      query({
        members,
        metadataByMember,
        activityFilter: 'visible_online',
        activityPeriod: '7d',
        serverTime: '2026-01-10T00:00:00Z',
        getMemberStatus: (id: string) =>
          id === 'online' ? 'online' : id === 'dnd' ? 'dnd' : 'offline',
      })
    );
    expect(rows.map((row) => row.user_id)).toEqual(['offline']);
  });

  it('uses calendar-clamped six-month boundaries and excludes observations exactly at cutoff', () => {
    const members = [member('at'), member('before')];
    const metadataByMember = new Map<string, ManagedMemberMetadata>([
      [
        'at',
        {
          userId: 'at',
          joinedAt: members[0].joined_at,
          accountCreatedAt: '2020-01-01T00:00:00Z',
          lastVisibleOnlineAt: null,
          lastServerActivityAt: '2025-02-28T12:00:00Z',
        },
      ],
      [
        'before',
        {
          userId: 'before',
          joinedAt: members[1].joined_at,
          accountCreatedAt: '2020-01-01T00:00:00Z',
          lastVisibleOnlineAt: null,
          lastServerActivityAt: '2025-02-28T11:59:59.999999999Z',
        },
      ],
    ]);
    const rows = filterRoster(
      query({
        members,
        metadataByMember,
        activityFilter: 'server_activity',
        activityPeriod: '6mo',
        serverTime: '2025-08-31T12:00:00Z',
      })
    );
    expect(rows.map((row) => row.user_id)).toEqual(['before']);
  });

  it('keeps metadata only for the exact membership incarnation, including nanosecond rejoin values', () => {
    const members = [member('rejoined', 'rejoined', '2026-01-01T00:00:00.000000002Z')];
    const metadata = {
      canViewActivity: true,
      members: [
        {
          userId: 'rejoined',
          joinedAt: '2026-01-01T00:00:00.000000001Z',
          accountCreatedAt: '2020-01-01T00:00:00Z',
          lastVisibleOnlineAt: '2026-01-01T00:00:00Z',
          lastServerActivityAt: '2026-01-01T00:00:00Z',
        },
      ],
    } as MemberManagementMetadata;
    expect(matchingMetadata(members, metadata, true).size).toBe(0);
  });
});
