import { describe, expect, it } from 'vitest';
import {
  ANY_RANK_STEP_UP_INTRO,
  ESCALATION_ERROR,
  describeEscalation,
  describeWithoutParent,
  grantsAnyRankOnly,
} from '@/renderer/components/Permissions/anyRankRefusal';
import {
  ADMINISTRATOR,
  DEAFEN_MEMBERS_ANY_RANK,
  MANAGE_CHANNEL_PERMISSIONS,
  MANAGE_CRYPTO_ROTATION,
  MANAGE_DEV_RESOURCES,
  MOVE_MEMBERS,
  MOVE_MEMBERS_ANY_RANK,
  MUTE_MEMBERS,
  MUTE_MEMBERS_ANY_RANK,
  SEND_MESSAGES,
} from '@/renderer/utils/policy/permissions';

// The shared "any rank" refusal helpers (voice-any-rank spec §3.3, D6, D8). Bits travel as
// decimal strings: 8589934592 is bit 33, 34359738368 bit 35, 25769803776 bits 33+34.

describe('constants', () => {
  it('words the D6 intro and the escalation error exactly', () => {
    expect(ANY_RANK_STEP_UP_INTRO).toBe('Granting "any rank" needs your second factor.');
    expect(ESCALATION_ERROR).toBe('Cannot grant permissions you do not have');
  });
});

describe('describeWithoutParent', () => {
  it('explains one bit, in the same role', () => {
    expect(describeWithoutParent('8589934592', 'role')).toEqual({
      message:
        'Mute any rank needs Mute Members in the same role. Turn on Mute Members, then save again.',
      invalidBits: MUTE_MEMBERS_ANY_RANK,
    });
  });

  it('explains one bit, in the same override', () => {
    expect(describeWithoutParent('34359738368', 'override')).toEqual({
      message:
        'Move any rank needs Move Members in the same override. Turn on Move Members, then save again.',
      invalidBits: MOVE_MEMBERS_ANY_RANK,
    });
  });

  it('explains two bits with "and"', () => {
    expect(describeWithoutParent('25769803776', 'role')).toEqual({
      message:
        'Mute any rank and Deafen any rank need Mute Members and Deafen Members in the same role. Turn them on, then save again.',
      invalidBits: MUTE_MEMBERS_ANY_RANK | DEAFEN_MEMBERS_ANY_RANK,
    });
  });

  it('explains three bits with an Oxford comma, in the same override', () => {
    expect(describeWithoutParent('60129542144', 'override')).toEqual({
      message:
        'Mute any rank, Deafen any rank, and Move any rank need Mute Members, Deafen Members, and Move Members in the same override. Turn them on, then save again.',
      invalidBits: MUTE_MEMBERS_ANY_RANK | DEAFEN_MEMBERS_ANY_RANK | MOVE_MEMBERS_ANY_RANK,
    });
  });

  it('names the parent of the sub-permission', () => {
    expect(describeWithoutParent(String(DEAFEN_MEMBERS_ANY_RANK), 'role')?.message).toContain(
      'needs Deafen Members'
    );
  });

  it.each([
    ['a number', 8589934592],
    ['a non-decimal string', '12x'],
    ['a hex string', '0x10'],
    ['zero', '0'],
    ['a non-any-rank bit only', String(MOVE_MEMBERS)],
    ['undefined', undefined],
    ['null', null],
    ['an empty string', ''],
  ])('returns null for invalid_bits as %s', (_name, raw) => {
    expect(describeWithoutParent(raw, 'role')).toBeNull();
    expect(describeWithoutParent(raw, 'override')).toBeNull();
  });

  it('explains only the any-rank bits of a mixed set', () => {
    const mixed = String(MOVE_MEMBERS_ANY_RANK | SEND_MESSAGES | MANAGE_CHANNEL_PERMISSIONS);
    expect(describeWithoutParent(mixed, 'role')).toEqual({
      message:
        'Move any rank needs Move Members in the same role. Turn on Move Members, then save again.',
      invalidBits: MOVE_MEMBERS_ANY_RANK,
    });
  });
});

describe('describeEscalation', () => {
  const NEWLY = MOVE_MEMBERS | MOVE_MEMBERS_ANY_RANK | MANAGE_CRYPTO_ROTATION;

  it('marks exactly the bits the viewer lacks and names them', () => {
    // The viewer holds Move Members, so only the other two are unheld.
    expect(describeEscalation(NEWLY, MOVE_MEMBERS | SEND_MESSAGES)).toEqual({
      message:
        'You can only grant permissions you hold yourself. Remove Manage E2EE Keys and Move any rank, then save again.',
      invalidBits: MOVE_MEMBERS_ANY_RANK | MANAGE_CRYPTO_ROTATION,
    });
  });

  it('names three unheld bits with an Oxford comma', () => {
    expect(describeEscalation(NEWLY, 0n)).toEqual({
      message:
        'You can only grant permissions you hold yourself. Remove Manage E2EE Keys, Move Members, and Move any rank, then save again.',
      invalidBits: NEWLY,
    });
  });

  it('marks a single unheld bit', () => {
    expect(describeEscalation(MOVE_MEMBERS_ANY_RANK, MOVE_MEMBERS)).toEqual({
      message:
        'You can only grant permissions you hold yourself. Remove Move any rank, then save again.',
      invalidBits: MOVE_MEMBERS_ANY_RANK,
    });
  });

  it('returns null for an Administrator viewer', () => {
    expect(describeEscalation(NEWLY, ADMINISTRATOR)).toBeNull();
  });

  it('returns null for an unknown viewer', () => {
    expect(describeEscalation(NEWLY, undefined)).toBeNull();
  });

  it('returns null for a viewer who holds everything granted', () => {
    expect(describeEscalation(NEWLY, NEWLY | SEND_MESSAGES)).toBeNull();
  });

  it('returns null when nothing is newly granted', () => {
    expect(describeEscalation(0n, 0n)).toBeNull();
  });
});

describe('grantsAnyRankOnly', () => {
  it.each([
    ['bit 33', MUTE_MEMBERS_ANY_RANK],
    ['bit 34', DEAFEN_MEMBERS_ANY_RANK],
    ['bit 35', MOVE_MEMBERS_ANY_RANK],
    ['bits 33-35', MUTE_MEMBERS_ANY_RANK | DEAFEN_MEMBERS_ANY_RANK | MOVE_MEMBERS_ANY_RANK],
    ['an any-rank bit with its parent', MUTE_MEMBERS | MUTE_MEMBERS_ANY_RANK],
    ['an any-rank bit with bit 30', MOVE_MEMBERS_ANY_RANK | MANAGE_CHANNEL_PERMISSIONS],
    ['an any-rank bit with bit 18', MOVE_MEMBERS_ANY_RANK | (1n << 18n)],
  ])('is true for %s', (_name, bits) => {
    expect(grantsAnyRankOnly(bits)).toBe(true);
  });

  it.each([
    ['bit 4', MANAGE_CRYPTO_ROTATION],
    ['bit 25', MANAGE_DEV_RESOURCES],
    ['bit 62', ADMINISTRATOR],
  ])('is false with %s alongside', (_name, other) => {
    expect(grantsAnyRankOnly(MOVE_MEMBERS_ANY_RANK | other)).toBe(false);
    expect(grantsAnyRankOnly(MUTE_MEMBERS_ANY_RANK | DEAFEN_MEMBERS_ANY_RANK | other)).toBe(false);
  });

  it('is false with no any-rank bit', () => {
    expect(grantsAnyRankOnly(0n)).toBe(false);
    expect(grantsAnyRankOnly(MOVE_MEMBERS | SEND_MESSAGES)).toBe(false);
    expect(grantsAnyRankOnly(MANAGE_CRYPTO_ROTATION)).toBe(false);
  });
});
