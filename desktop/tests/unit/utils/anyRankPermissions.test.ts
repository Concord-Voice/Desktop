// @vitest-environment node
// Voice any-rank (Security#71, spec §2): bits 33-35, their parent map, where
// they may be overridden, their rows and names, and the all-of permission test.
import { describe, expect, it } from 'vitest';
import {
  ADMINISTRATOR,
  ADMIN_PERMISSIONS,
  ANY_RANK_PARENT,
  ANY_RANK_PERMISSIONS,
  BASE_PERMISSIONS,
  CATEGORY_OVERRIDABLE,
  DEAFEN_MEMBERS,
  DEAFEN_MEMBERS_ANY_RANK,
  MODERATOR_PERMISSIONS,
  MOVE_MEMBERS,
  MOVE_MEMBERS_ANY_RANK,
  MUTE_MEMBERS,
  MUTE_MEMBERS_ANY_RANK,
  PERMISSION_CATEGORIES,
  TEXT_CHANNEL_OVERRIDABLE,
  VOICE_CHANNEL_OVERRIDABLE,
  categoryCatalog,
  channelCatalog,
  hasAllPermissions,
  permissionNames,
  type PermissionCategory,
} from '@/renderer/utils/policy/permissions';

const rowsOf = (groups: PermissionCategory[]) => groups.flatMap((g) => g.permissions);
const withAnyRank = (groups: PermissionCategory[]) =>
  rowsOf(groups)
    .filter((p) => p.anyRank)
    .map((p) => [p.bit, p.anyRank!.bit, p.anyRank!.label]);

const EXPECTED_ROWS = [
  [MUTE_MEMBERS, MUTE_MEMBERS_ANY_RANK, 'Mute any rank'],
  [DEAFEN_MEMBERS, DEAFEN_MEMBERS_ANY_RANK, 'Deafen any rank'],
  [MOVE_MEMBERS, MOVE_MEMBERS_ANY_RANK, 'Move any rank'],
];

describe('any-rank constants', () => {
  it('sits at bits 33, 34 and 35', () => {
    expect(MUTE_MEMBERS_ANY_RANK).toBe(8589934592n);
    expect(DEAFEN_MEMBERS_ANY_RANK).toBe(17179869184n);
    expect(MOVE_MEMBERS_ANY_RANK).toBe(34359738368n);
    expect(MUTE_MEMBERS_ANY_RANK).toBe(1n << 33n);
    expect(DEAFEN_MEMBERS_ANY_RANK).toBe(1n << 34n);
    expect(MOVE_MEMBERS_ANY_RANK).toBe(1n << 35n);
  });

  it('unions the three bits', () => {
    expect(ANY_RANK_PERMISSIONS).toBe(60129542144n);
    expect(ANY_RANK_PERMISSIONS).toBe(
      MUTE_MEMBERS_ANY_RANK | DEAFEN_MEMBERS_ANY_RANK | MOVE_MEMBERS_ANY_RANK
    );
  });

  it('maps exactly 33 to 18, 34 to 19 and 35 to 20', () => {
    expect([...ANY_RANK_PARENT.entries()]).toEqual([
      [1n << 33n, 1n << 18n],
      [1n << 34n, 1n << 19n],
      [1n << 35n, 1n << 20n],
    ]);
    expect(ANY_RANK_PARENT.size).toBe(3);
  });
});

describe('any-rank bits and the override sets', () => {
  it('sit inside the voice and category sets', () => {
    expect(VOICE_CHANNEL_OVERRIDABLE & ANY_RANK_PERMISSIONS).toBe(ANY_RANK_PERMISSIONS);
    expect(CATEGORY_OVERRIDABLE & ANY_RANK_PERMISSIONS).toBe(ANY_RANK_PERMISSIONS);
  });

  it('stay outside the text set', () => {
    expect(TEXT_CHANNEL_OVERRIDABLE & ANY_RANK_PERMISSIONS).toBe(0n);
  });

  it.each([
    ['BASE_PERMISSIONS', BASE_PERMISSIONS],
    ['MODERATOR_PERMISSIONS', MODERATOR_PERMISSIONS],
    ['ADMIN_PERMISSIONS', ADMIN_PERMISSIONS],
  ])('are not in %s', (_name, preset) => {
    expect(preset & ANY_RANK_PERMISSIONS).toBe(0n);
  });
});

describe('any-rank rows', () => {
  it('only the Mute, Deafen and Move role rows carry anyRank', () => {
    expect(withAnyRank(PERMISSION_CATEGORIES)).toEqual(EXPECTED_ROWS);
  });

  it('only those rows carry it in the voice channel catalog', () => {
    expect(withAnyRank(channelCatalog('voice', VOICE_CHANNEL_OVERRIDABLE))).toEqual(EXPECTED_ROWS);
  });

  it('only those rows carry it in the category catalog', () => {
    expect(withAnyRank(categoryCatalog(CATEGORY_OVERRIDABLE))).toEqual(EXPECTED_ROWS);
  });

  it('has no anyRank row in the text channel catalog', () => {
    expect(withAnyRank(channelCatalog('text', TEXT_CHANNEL_OVERRIDABLE))).toEqual([]);
  });

  it('gives each any-rank sub-row a helper line', () => {
    for (const p of rowsOf(PERMISSION_CATEGORIES).filter((r) => r.anyRank)) {
      expect(p.anyRank!.helper.length).toBeGreaterThan(0);
    }
  });
});

describe('permissionNames for the any-rank bits', () => {
  it('names bits 33-35 by their labels', () => {
    expect(permissionNames(MUTE_MEMBERS_ANY_RANK)).toEqual(['Mute any rank']);
    expect(permissionNames(DEAFEN_MEMBERS_ANY_RANK)).toEqual(['Deafen any rank']);
    expect(permissionNames(MOVE_MEMBERS_ANY_RANK)).toEqual(['Move any rank']);
    expect(permissionNames(ANY_RANK_PERMISSIONS)).toEqual([
      'Mute any rank',
      'Deafen any rank',
      'Move any rank',
    ]);
  });

  it('still names an unknown bit 40 as unknown', () => {
    expect(permissionNames(1n << 40n)).toEqual(['Unknown permission (bit 40)']);
  });
});

describe('hasAllPermissions', () => {
  const need = MUTE_MEMBERS | MUTE_MEMBERS_ANY_RANK;

  it('passes when both the parent and the sub-bit are held', () => {
    expect(hasAllPermissions(need, need)).toBe(true);
    expect(hasAllPermissions(need | MOVE_MEMBERS, need)).toBe(true);
  });

  it('fails on the parent alone', () => {
    expect(hasAllPermissions(MUTE_MEMBERS, need)).toBe(false);
  });

  it('fails on the sub-bit alone', () => {
    expect(hasAllPermissions(MUTE_MEMBERS_ANY_RANK, need)).toBe(false);
  });

  it('fails on a different pair', () => {
    expect(hasAllPermissions(MOVE_MEMBERS | MOVE_MEMBERS_ANY_RANK, need)).toBe(false);
  });

  it('fails on nothing', () => {
    expect(hasAllPermissions(0n, need)).toBe(false);
  });

  it('passes any need for Administrator', () => {
    expect(hasAllPermissions(ADMINISTRATOR, need)).toBe(true);
    expect(hasAllPermissions(ADMINISTRATOR, ANY_RANK_PERMISSIONS | MUTE_MEMBERS)).toBe(true);
    expect(hasAllPermissions(ADMINISTRATOR | MOVE_MEMBERS, need)).toBe(true);
  });
});
