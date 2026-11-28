import { describe, expect, it } from 'vitest';
import { describeRoleRefusal } from '@/renderer/components/Servers/roleRefusal';
import type { PermissionWriteFailure } from '@/renderer/stores/chat/permissionStore';
import { ESCALATION_ERROR } from '@/renderer/components/Permissions/anyRankRefusal';
import {
  MOVE_MEMBERS,
  MOVE_MEMBERS_ANY_RANK,
  MUTE_MEMBERS_ANY_RANK,
} from '@/renderer/utils/policy/permissions';

// Which refusals the role editor reads as "any rank" ones (voice-any-rank spec §3.3). The
// wording is pinned in anyRankRefusal.test.ts; this file pins the dispatch.

const refused = (status: number, body: unknown): PermissionWriteFailure => ({
  ok: false,
  kind: 'refused',
  status,
  body,
  context: { accountId: 'acct-1' } as never,
});

const WITHOUT_PARENT = {
  error: 'Mute any rank requires Mute Members',
  sub_permission_without_parent: true,
  invalid_bits: String(MUTE_MEMBERS_ANY_RANK),
};
const ESCALATION = { error: ESCALATION_ERROR };
const FACTS = {
  newlyGranted: MOVE_MEMBERS | MOVE_MEMBERS_ANY_RANK,
  viewerPermissions: MOVE_MEMBERS,
};

describe('describeRoleRefusal', () => {
  it('reads a 400 with the flag as a sub-permission without its parent, in the role', () => {
    expect(describeRoleRefusal(refused(400, WITHOUT_PARENT), FACTS)).toEqual({
      message:
        'Mute any rank needs Mute Members in the same role. Turn on Mute Members, then save again.',
      invalidBits: MUTE_MEMBERS_ANY_RANK,
    });
  });

  it('returns null for a flagged 400 whose bits are unreadable', () => {
    const body = { ...WITHOUT_PARENT, invalid_bits: '12x' };
    expect(describeRoleRefusal(refused(400, body), FACTS)).toBeNull();
  });

  it('infers an escalation 403 from the newly granted bits and the viewer', () => {
    expect(describeRoleRefusal(refused(403, ESCALATION), FACTS)).toEqual({
      message:
        'You can only grant permissions you hold yourself. Remove Move any rank, then save again.',
      invalidBits: MOVE_MEMBERS_ANY_RANK,
    });
  });

  it('returns null for an escalation 403 with an unknown viewer', () => {
    expect(
      describeRoleRefusal(refused(403, ESCALATION), { ...FACTS, viewerPermissions: undefined })
    ).toBeNull();
  });

  it('returns null for an escalation 403 when nothing is newly granted', () => {
    expect(
      describeRoleRefusal(refused(403, ESCALATION), { ...FACTS, newlyGranted: 0n })
    ).toBeNull();
  });

  it.each([
    ['400 without the flag', 400, { error: 'invalid role' }],
    ['400 with the flag false', 400, { ...WITHOUT_PARENT, sub_permission_without_parent: false }],
    [
      '400 with the flag as a string',
      400,
      { ...WITHOUT_PARENT, sub_permission_without_parent: 'true' },
    ],
    [
      '400 with only the error string and no boolean flag',
      400,
      { error: 'sub_permission_without_parent', invalid_bits: String(MUTE_MEMBERS_ANY_RANK) },
    ],
    ['403 with another error', 403, { error: 'Missing permission' }],
    ['403 with the without-parent body', 403, WITHOUT_PARENT],
    ['400 with the escalation error', 400, ESCALATION],
    ['409', 409, WITHOUT_PARENT],
    ['500', 500, ESCALATION],
    ['400 with no body', 400, undefined],
    ['400 with a null body', 400, null],
    ['403 with a string body', 403, ESCALATION.error],
  ])('returns null for a %s', (_name, status, body) => {
    expect(describeRoleRefusal(refused(status, body), FACTS)).toBeNull();
  });

  it.each<[string, PermissionWriteFailure]>([
    ['network', { ok: false, kind: 'network' }],
    ['aborted', { ok: false, kind: 'aborted' }],
  ])('returns null for a non-refused %s failure', (_name, failure) => {
    expect(describeRoleRefusal(failure, FACTS)).toBeNull();
  });
});
