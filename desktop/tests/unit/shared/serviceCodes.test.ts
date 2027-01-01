import { describe, expect, it } from 'vitest';
import {
  formatCommunityInviteCode,
  formatFriendCode,
  inspectServiceCodeKind,
  isStructuredServiceCode,
  isValidCommunitySecret,
  isValidEightCharCode,
  isValidVanitySlug,
  MAX_SERVICE_CODE_LENGTH,
  parseServiceCode,
  PREFIX_COMMUNITY_INVITE,
  PREFIX_FRIEND_CODE,
  PREFIX_SERVICE_INVITE,
  serviceCodeKindLabel,
} from '../../../src/shared/serviceCodes';

const UUID_A = '11111111-2222-4333-8444-555555555555';
const UUID_UPPER = 'ABCDEF12-2222-4333-8444-555555555555';
const NIL_UUID = '00000000-0000-0000-0000-000000000000';
const SECRET_8 = 'AbCd2345';
const VANITY = 'my-guild';
const SERVICE_INVITE = `${PREFIX_SERVICE_INVITE}.m.${UUID_A}.AAAAAAAAAAAAAAAAAAAAAAAAAAAA`;

describe('serviceCodes envelope parity (Self-Hosted#114)', () => {
  it('validates 8-char base58-like codes and vanity slugs', () => {
    expect(isValidEightCharCode(SECRET_8)).toBe(true);
    expect(isValidEightCharCode('0OIl1234')).toBe(false);
    expect(isValidEightCharCode('abc')).toBe(false);

    expect(isValidVanitySlug(VANITY)).toBe(true);
    expect(isValidVanitySlug('ab')).toBe(false);
    expect(isValidVanitySlug('-abc')).toBe(false);
    expect(isValidVanitySlug('abc-')).toBe(false);
    expect(isValidVanitySlug('ab--cd')).toBe(false);
    expect(isValidCommunitySecret(SECRET_8)).toBe(true);
    expect(isValidCommunitySecret(VANITY)).toBe(true);
  });

  it('formats structured community invites and friend codes', () => {
    expect(formatCommunityInviteCode(UUID_A, SECRET_8)).toBe(
      `${PREFIX_COMMUNITY_INVITE}.${UUID_A}.${SECRET_8}`
    );
    expect(formatCommunityInviteCode(UUID_A, VANITY)).toBe(
      `${PREFIX_COMMUNITY_INVITE}.${UUID_A}.${VANITY}`
    );
    expect(formatCommunityInviteCode(NIL_UUID, SECRET_8)).toBeNull();
    expect(formatCommunityInviteCode(UUID_UPPER, SECRET_8)).toBeNull();
    expect(formatCommunityInviteCode(UUID_A, 'ab')).toBeNull();

    expect(formatFriendCode(UUID_A, SECRET_8)).toBe(`${PREFIX_FRIEND_CODE}.${UUID_A}.${SECRET_8}`);
    expect(formatFriendCode(UUID_A, VANITY)).toBeNull();
    expect(formatFriendCode(NIL_UUID, SECRET_8)).toBeNull();
    expect(formatFriendCode(UUID_UPPER, SECRET_8)).toBeNull();
  });

  it('inspects structured prefixes accurately', () => {
    expect(inspectServiceCodeKind(SERVICE_INVITE)).toEqual({
      kind: 'service_invite',
      structured: true,
    });
    expect(inspectServiceCodeKind(`${PREFIX_COMMUNITY_INVITE}.${UUID_A}.${SECRET_8}`)).toEqual({
      kind: 'community_invite',
      structured: true,
    });
    expect(inspectServiceCodeKind(`${PREFIX_FRIEND_CODE}.${UUID_A}.${SECRET_8}`)).toEqual({
      kind: 'friend_code',
      structured: true,
    });
    expect(inspectServiceCodeKind(SECRET_8)).toEqual({ structured: false });
    expect(isStructuredServiceCode(SERVICE_INVITE)).toBe(true);
    expect(isStructuredServiceCode(VANITY)).toBe(false);
  });

  it('parses structured and legacy community invites strictly', () => {
    const structured = `${PREFIX_COMMUNITY_INVITE}.${UUID_A}.${VANITY}`;
    expect(parseServiceCode(`  ${structured}  `, 'community_invite')).toEqual({
      status: 'structured',
      kind: 'community_invite',
      serviceUuid: UUID_A,
      secret: VANITY,
      raw: structured,
    });

    expect(parseServiceCode(SECRET_8, 'community_invite')).toEqual({
      status: 'legacy',
      secret: SECRET_8,
      raw: SECRET_8,
    });

    expect(
      parseServiceCode(`${PREFIX_FRIEND_CODE}.${UUID_A}.${SECRET_8}`, 'community_invite')
    ).toEqual({ status: 'kind-mismatch', actualKind: 'friend_code' });

    expect(parseServiceCode(SERVICE_INVITE, 'community_invite')).toEqual({
      status: 'kind-mismatch',
      actualKind: 'service_invite',
    });

    expect(
      parseServiceCode(`${PREFIX_COMMUNITY_INVITE}.${UUID_UPPER}.${SECRET_8}`, 'community_invite')
    ).toEqual({ status: 'malformed' });
    expect(
      parseServiceCode(`${PREFIX_COMMUNITY_INVITE}.${NIL_UUID}.${SECRET_8}`, 'community_invite')
    ).toEqual({ status: 'malformed' });
    expect(parseServiceCode(`cvxx1.${UUID_A}.${SECRET_8}`, 'community_invite')).toEqual({
      status: 'malformed',
    });
    expect(parseServiceCode('a'.repeat(MAX_SERVICE_CODE_LENGTH + 1), 'community_invite')).toEqual({
      status: 'malformed',
    });
    expect(parseServiceCode('', 'community_invite')).toEqual({ status: 'malformed' });
  });

  it('parses structured and legacy friend codes strictly', () => {
    const structured = `${PREFIX_FRIEND_CODE}.${UUID_A}.${SECRET_8}`;
    expect(parseServiceCode(structured, 'friend_code')).toEqual({
      status: 'structured',
      kind: 'friend_code',
      serviceUuid: UUID_A,
      secret: SECRET_8,
      raw: structured,
    });

    expect(parseServiceCode(SECRET_8, 'friend_code')).toEqual({
      status: 'legacy',
      secret: SECRET_8,
      raw: SECRET_8,
    });

    // Vanity slugs are never valid friend codes.
    expect(parseServiceCode(VANITY, 'friend_code')).toEqual({ status: 'malformed' });
    expect(parseServiceCode(`${PREFIX_FRIEND_CODE}.${UUID_A}.${VANITY}`, 'friend_code')).toEqual({
      status: 'malformed',
    });

    expect(
      parseServiceCode(`${PREFIX_COMMUNITY_INVITE}.${UUID_A}.${SECRET_8}`, 'friend_code')
    ).toEqual({ status: 'kind-mismatch', actualKind: 'community_invite' });
    expect(parseServiceCode(SERVICE_INVITE, 'friend_code')).toEqual({
      status: 'kind-mismatch',
      actualKind: 'service_invite',
    });
  });

  it('returns user-facing labels for every service code kind', () => {
    expect(serviceCodeKindLabel('service_invite')).toBe('service admission invite');
    expect(serviceCodeKindLabel('community_invite')).toBe('server invite');
    expect(serviceCodeKindLabel('friend_code')).toBe('friend code');
  });
});
