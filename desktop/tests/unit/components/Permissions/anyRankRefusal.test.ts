import { describe, expect, it } from 'vitest';
import {
  ANY_RANK_ADMIN_COPY,
  ANY_RANK_STEP_UP_INTRO,
  ESCALATION_ERROR,
  describeEscalation,
  describeAdminRefusal,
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

describe('ANY_RANK_ADMIN_COPY', () => {
  it('words each refusal exactly', () => {
    expect(ANY_RANK_ADMIN_COPY).toEqual({
      save: 'Only the Owner or an Administrator can change "any rank". Reload and try again.',
      delete: 'Only the Owner or an Administrator can remove an override that includes any rank.',
      sync: 'Turning on sync would change "any rank" on this channel. Only the Owner or an Administrator can do that.',
      move: 'Moving this channel there would change its "any rank" permissions. Only the Owner or an Administrator can do that.',
    });
  });
});

describe('describeAdminRefusal', () => {
  const ERROR_TEXT = 'Only the server owner or an Administrator can change "any rank" permissions';
  const body = (invalidBits: unknown, flag: unknown = true) => ({
    error: ERROR_TEXT,
    any_rank_requires_administrator: flag,
    invalid_bits: invalidBits,
  });

  it('parses the server example body', () => {
    const wire: unknown = JSON.parse(
      '{"error":"Only the server owner or an Administrator can change \\"any rank\\" permissions","any_rank_requires_administrator":true,"invalid_bits":"34359738368"}'
    );
    expect(describeAdminRefusal(wire, 'save')).toEqual({
      message: ANY_RANK_ADMIN_COPY.save,
      invalidBits: MOVE_MEMBERS_ANY_RANK,
    });
  });

  it.each(['save', 'delete', 'sync', 'move'] as const)('uses the %s copy', (op) => {
    expect(describeAdminRefusal(body('8589934592'), op)).toEqual({
      message: ANY_RANK_ADMIN_COPY[op],
      invalidBits: MUTE_MEMBERS_ANY_RANK,
    });
  });

  it('never uses the body error text', () => {
    const result = describeAdminRefusal(body('8589934592'), 'save');
    expect(result?.message).not.toContain('server owner');
    expect(result?.message).not.toBe(ERROR_TEXT);
  });

  it('marks the union of several bits', () => {
    expect(describeAdminRefusal(body('25769803776'), 'delete')?.invalidBits).toBe(
      MUTE_MEMBERS_ANY_RANK | DEAFEN_MEMBERS_ANY_RANK
    );
  });

  it('marks only the any-rank bits of a mixed invalid_bits', () => {
    const mixed = String(MOVE_MEMBERS_ANY_RANK | SEND_MESSAGES | MANAGE_CHANNEL_PERMISSIONS);
    expect(describeAdminRefusal(body(mixed), 'save')?.invalidBits).toBe(MOVE_MEMBERS_ANY_RANK);
  });

  it.each([
    ['a number', 8589934592],
    ['a non-decimal string', '12x'],
    ['a hex string', '0x10'],
    ['an empty string', ''],
    ['a signed string', '-1'],
    ['a padded string', ' 8589934592'],
    ['undefined', undefined],
    ['null', null],
    ['an object', {}],
    ['zero', '0'],
    ['a non-any-rank bit only', String(MOVE_MEMBERS)],
  ])('still refuses and marks nothing for invalid_bits as %s', (_name, raw) => {
    expect(describeAdminRefusal(body(raw), 'save')).toEqual({
      message: ANY_RANK_ADMIN_COPY.save,
      invalidBits: 0n,
    });
  });

  it('reads an absent invalid_bits as nothing marked', () => {
    expect(describeAdminRefusal({ any_rank_requires_administrator: true }, 'move')).toEqual({
      message: ANY_RANK_ADMIN_COPY.move,
      invalidBits: 0n,
    });
  });

  it.each([
    ['false', false],
    ['the string "true"', 'true'],
    ['1', 1],
    ['null', null],
    ['an object', {}],
  ])('returns null when the flag is %s', (_name, flag) => {
    expect(describeAdminRefusal(body('8589934592', flag), 'save')).toBeNull();
  });

  it('returns null when the flag is absent', () => {
    expect(describeAdminRefusal({ invalid_bits: '8589934592' }, 'save')).toBeNull();
  });

  it.each([
    ['null', null],
    ['a string', 'any_rank_requires_administrator'],
    ['a number', 403],
    ['undefined', undefined],
    ['an empty object', {}],
    ['an unrelated 403 body', { error: 'Cannot grant permissions you do not have' }],
  ])('returns null for a body that is %s', (_name, raw) => {
    expect(describeAdminRefusal(raw, 'save')).toBeNull();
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
