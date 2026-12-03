import { describe, expect, it } from 'vitest';
import {
  ASSIGN_RANK_ERROR,
  ASSIGN_REFUSAL_COPY,
  UNASSIGN_RANK_ERROR,
  describeAssignRefusal,
  describeRoleRefusal,
} from '@/renderer/components/Servers/roleRefusal';
import type { PermissionWriteFailure } from '@/renderer/stores/chat/permissionStore';
import {
  ANY_RANK_ADMIN_COPY,
  ESCALATION_ERROR,
} from '@/renderer/components/Permissions/anyRankRefusal';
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
const ADMIN_ONLY = {
  error: 'Only the server owner or an Administrator can change "any rank" permissions',
  any_rank_requires_administrator: true,
  invalid_bits: String(MUTE_MEMBERS_ANY_RANK),
};
const ESCALATION = { error: ESCALATION_ERROR };
const FACTS = {
  newlyGranted: MOVE_MEMBERS | MOVE_MEMBERS_ANY_RANK,
  viewerPermissions: MOVE_MEMBERS,
};

describe('describeRoleRefusal', () => {
  it('reads a 403 with the admin flag as our copy and marks the named any-rank rows', () => {
    expect(describeRoleRefusal(refused(403, ADMIN_ONLY), FACTS)).toEqual({
      message: ANY_RANK_ADMIN_COPY.save,
      invalidBits: MUTE_MEMBERS_ANY_RANK,
    });
  });

  it('marks nothing for an admin 403 whose bits are unreadable, but still words it', () => {
    const body = { ...ADMIN_ONLY, invalid_bits: '12x' };
    expect(describeRoleRefusal(refused(403, body), FACTS)).toEqual({
      message: ANY_RANK_ADMIN_COPY.save,
      invalidBits: 0n,
    });
  });

  it('prefers the admin refusal over the escalation error', () => {
    const body = { ...ADMIN_ONLY, error: ESCALATION_ERROR };
    expect(describeRoleRefusal(refused(403, body), FACTS)?.message).toBe(ANY_RANK_ADMIN_COPY.save);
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
    ['400 with the removed without-parent body', 400, WITHOUT_PARENT],
    [
      '403 with the admin flag false',
      403,
      { ...ADMIN_ONLY, any_rank_requires_administrator: false },
    ],
    [
      '403 with the admin flag as a string',
      403,
      { ...ADMIN_ONLY, any_rank_requires_administrator: 'true' },
    ],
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

// What a member's role toggle says when the server does not apply it (Security#71).
describe('describeAssignRefusal', () => {
  const ESCALATION_COPY =
    'You can only give someone a role whose permissions you hold yourself, including its "any rank" settings.';
  const ADD_COPY = "Couldn't add the role. Try again.";
  const REMOVE_COPY = "Couldn't remove the role. Try again.";
  const ASSIGN_RANK_COPY = 'You can only give someone a role ranked below your own highest role.';
  const UNASSIGN_RANK_COPY = 'You can only remove a role ranked below your own highest role.';
  const SERVER_TEXT = 'Server-side secret wording';
  // The control plane's exact texts (rbac/handlers.go), pinned here so a drift in either is caught.
  const ASSIGN_RANK = { error: 'Cannot assign a role with equal or higher position than your own' };
  const UNASSIGN_RANK = {
    error: 'Cannot unassign a role with equal or higher position than your own',
  };

  it('pins the copy and the server rank texts', () => {
    expect(ASSIGN_REFUSAL_COPY).toEqual({
      escalation: ESCALATION_COPY,
      assignRank: ASSIGN_RANK_COPY,
      unassignRank: UNASSIGN_RANK_COPY,
      assign: ADD_COPY,
      unassign: REMOVE_COPY,
    });
    expect(ASSIGN_RANK_ERROR).toBe(ASSIGN_RANK.error);
    expect(UNASSIGN_RANK_ERROR).toBe(UNASSIGN_RANK.error);
  });

  // Mutant: a rank branch removed, its op check dropped, or the two texts swapped.
  it.each<[string, PermissionWriteFailure, 'assign' | 'unassign', string]>([
    ['the assign rank refusal on assign', refused(403, ASSIGN_RANK), 'assign', ASSIGN_RANK_COPY],
    [
      'the unassign rank refusal on unassign',
      refused(403, UNASSIGN_RANK),
      'unassign',
      UNASSIGN_RANK_COPY,
    ],
    ['the assign rank text on unassign', refused(403, ASSIGN_RANK), 'unassign', REMOVE_COPY],
    ['the unassign rank text on assign', refused(403, UNASSIGN_RANK), 'assign', ADD_COPY],
    ['the assign rank text on a 404', refused(404, ASSIGN_RANK), 'assign', ADD_COPY],
    [
      'a near miss of the rank text',
      refused(403, { error: `${ASSIGN_RANK.error}.` }),
      'assign',
      ADD_COPY,
    ],
  ])('words %s', (_name, failure, op, expected) => {
    expect(describeAssignRefusal(failure, op)).toBe(expected);
  });

  // Mutant: the escalation branch removed, or the op check dropped.
  it.each<[string, PermissionWriteFailure, 'assign' | 'unassign', string]>([
    ['the escalation on assign', refused(403, ESCALATION), 'assign', ESCALATION_COPY],
    ['the escalation on unassign', refused(403, ESCALATION), 'unassign', REMOVE_COPY],
    ['a 403 with another error on assign', refused(403, { error: 'Missing' }), 'assign', ADD_COPY],
    [
      'a 403 with another error on unassign',
      refused(403, { error: 'Missing' }),
      'unassign',
      REMOVE_COPY,
    ],
    ['a 404 on assign', refused(404, { error: 'Not found' }), 'assign', ADD_COPY],
    ['a 404 on unassign', refused(404, { error: 'Not found' }), 'unassign', REMOVE_COPY],
    ['the escalation error on a 400', refused(400, ESCALATION), 'assign', ADD_COPY],
    ['the escalation error on a 500', refused(500, ESCALATION), 'assign', ADD_COPY],
    ['a network failure on assign', { ok: false, kind: 'network' }, 'assign', ADD_COPY],
    ['a network failure on unassign', { ok: false, kind: 'network' }, 'unassign', REMOVE_COPY],
    ['an aborted write on assign', { ok: false, kind: 'aborted' }, 'assign', ADD_COPY],
    [
      'a string body holding the escalation text',
      refused(403, ESCALATION.error),
      'assign',
      ADD_COPY,
    ],
    ['a null body', refused(403, null), 'assign', ADD_COPY],
    ['no body', refused(403, undefined), 'assign', ADD_COPY],
    [
      'an error that is only a near miss',
      refused(403, { error: `${ESCALATION.error}.` }),
      'assign',
      ADD_COPY,
    ],
    [
      'an error in another case',
      refused(403, { error: ESCALATION.error.toUpperCase() }),
      'assign',
      ADD_COPY,
    ],
    [
      'a flag-like boolean instead of the error text',
      refused(403, { escalation: true }),
      'assign',
      ADD_COPY,
    ],
    [
      'the error text under another key',
      refused(403, { message: ESCALATION.error }),
      'assign',
      ADD_COPY,
    ],
    ['a non-string error', refused(403, { error: { text: ESCALATION.error } }), 'assign', ADD_COPY],
  ])('words %s', (_name, failure, op, expected) => {
    expect(describeAssignRefusal(failure, op)).toBe(expected);
  });

  it('never shows the server error text', () => {
    for (const op of ['assign', 'unassign'] as const) {
      for (const status of [400, 403, 404, 500]) {
        const text = describeAssignRefusal(refused(status, { error: SERVER_TEXT }), op);
        expect(text).not.toContain(SERVER_TEXT);
      }
    }
    expect(describeAssignRefusal(refused(403, ESCALATION), 'assign')).not.toContain(
      ESCALATION.error
    );
  });
});
