import { describe, expect, it } from 'vitest';
import {
  ROLE_CATALOG_WITHOUT_CHANNEL_SCOPE,
  roleCatalog,
  roleHiddenBits,
  roleRequestBits,
} from '@/renderer/utils/policy/channelManagement';
import {
  MANAGE_CHANNEL_PERMISSIONS,
  MOVE_MEMBERS,
  PERMISSION_CATEGORIES,
  SEND_MESSAGES,
} from '@/renderer/utils/policy/permissions';

const rowsOf = (cats: typeof PERMISSION_CATEGORIES) => cats.flatMap((c) => c.permissions);

describe('roleHiddenBits', () => {
  // Mutant: the polarity is inverted.
  it('hides Manage Permissions without the capability', () => {
    expect(roleHiddenBits(false)).toBe(MANAGE_CHANNEL_PERMISSIONS);
  });

  // Mutant: the bit is hidden even when the capability is present.
  it('hides nothing with the capability', () => {
    expect(roleHiddenBits(true)).toBe(0n);
  });
});

describe('ROLE_CATALOG_WITHOUT_CHANNEL_SCOPE', () => {
  // Mutant: the filter leaves the row in, or matches by the wrong key.
  it('has no row for MANAGE_CHANNEL_PERMISSIONS', () => {
    const rows = rowsOf(ROLE_CATALOG_WITHOUT_CHANNEL_SCOPE);
    expect(rows.some((r) => r.bit === MANAGE_CHANNEL_PERMISSIONS)).toBe(false);
    expect(rows.some((r) => r.key === 'MANAGE_CHANNEL_PERMISSIONS')).toBe(false);
  });

  // Mutant: the filter drops other rows, reorders them, or drops whole categories.
  it('keeps every other category and row in order', () => {
    expect(ROLE_CATALOG_WITHOUT_CHANNEL_SCOPE.map((c) => c.name)).toEqual(
      PERMISSION_CATEGORIES.map((c) => c.name)
    );
    const expected = rowsOf(PERMISSION_CATEGORIES).filter(
      (r) => r.bit !== MANAGE_CHANNEL_PERMISSIONS
    );
    expect(rowsOf(ROLE_CATALOG_WITHOUT_CHANNEL_SCOPE)).toEqual(expected);
    expect(rowsOf(PERMISSION_CATEGORIES).length - expected.length).toBe(1);
  });

  // Mutant: the filter splices the shared catalog in place.
  it('does not mutate PERMISSION_CATEGORIES', () => {
    expect(rowsOf(PERMISSION_CATEGORIES).some((r) => r.bit === MANAGE_CHANNEL_PERMISSIONS)).toBe(
      true
    );
  });
});

describe('roleRequestBits', () => {
  // Mutant: the hidden mask is ignored, so the stored value leaks into the draft.
  it('returns the draft when nothing is hidden', () => {
    expect(roleRequestBits(SEND_MESSAGES, MOVE_MEMBERS, 0n)).toBe(SEND_MESSAGES);
  });

  // Mutant: a hidden bit is taken from the draft instead of the stored value.
  it('takes hidden bits from the stored value and the rest from the draft', () => {
    expect(
      roleRequestBits(SEND_MESSAGES, MANAGE_CHANNEL_PERMISSIONS, MANAGE_CHANNEL_PERMISSIONS)
    ).toBe(SEND_MESSAGES | MANAGE_CHANNEL_PERMISSIONS);
  });

  // Mutant: a draft-set hidden bit leaks through when the stored value lacks it.
  it('clears a hidden bit the stored value lacks', () => {
    expect(
      roleRequestBits(SEND_MESSAGES | MANAGE_CHANNEL_PERMISSIONS, 0n, MANAGE_CHANNEL_PERMISSIONS)
    ).toBe(SEND_MESSAGES);
  });
});

describe('roleCatalog', () => {
  // Mutant: the polarity is inverted, or the capability is ignored.
  it('keeps the full catalog with the capability and drops the row without it', () => {
    expect(roleCatalog(true)).toBeUndefined();
    expect(roleCatalog(false)).toBe(ROLE_CATALOG_WITHOUT_CHANNEL_SCOPE);
  });
});
