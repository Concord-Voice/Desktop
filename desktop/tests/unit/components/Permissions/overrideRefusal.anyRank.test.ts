// Voice "any rank" refusals in the override editor (voice-any-rank spec §3.3, D8).
import { describe, expect, it } from 'vitest';
import {
  OVERRIDE_REFUSAL_COPY,
  describeOverrideRefusal,
  type OverrideSaveContext,
} from '@/renderer/components/Permissions/overrideRefusal';
import type { PermissionWriteFailure } from '@/renderer/stores/chat/permissionStore';
import { captureApiRequestContext } from '@/renderer/services/system/requestContext';
import {
  ADMINISTRATOR,
  DEAFEN_MEMBERS,
  DEAFEN_MEMBERS_ANY_RANK,
  MUTE_MEMBERS,
  MUTE_MEMBERS_ANY_RANK,
  SEND_MESSAGES,
} from '@/renderer/utils/policy/permissions';

const refused = (status: number, body: unknown): PermissionWriteFailure => ({
  ok: false,
  kind: 'refused',
  status,
  body,
  context: captureApiRequestContext(),
});

const ESCALATION = { error: 'Cannot grant permissions you do not have' };
const save = (
  newlyGranted: bigint,
  viewerPermissions: bigint | undefined
): OverrideSaveContext => ({ newlyGranted, viewerPermissions });

describe('describeOverrideRefusal: sub_permission_without_parent', () => {
  const withoutParent = (bits: unknown) =>
    refused(400, {
      error: 'sub-permission needs its parent',
      sub_permission_without_parent: true,
      invalid_bits: bits,
    });

  it('explains the missing parent and marks the any-rank bit', () => {
    const result = describeOverrideRefusal(withoutParent(MUTE_MEMBERS_ANY_RANK.toString()), 'save');
    expect(result.message).toBe(
      'Mute any rank needs Mute Members in the same override. Turn on Mute Members, then save again.'
    );
    expect(result.invalidBits).toBe(MUTE_MEMBERS_ANY_RANK);
  });

  it('names several bits together', () => {
    const bits = MUTE_MEMBERS_ANY_RANK | DEAFEN_MEMBERS_ANY_RANK;
    const result = describeOverrideRefusal(withoutParent(bits.toString()), 'save');
    expect(result.message).toBe(
      'Mute any rank and Deafen any rank need Mute Members and Deafen Members in the same override. Turn them on, then save again.'
    );
    expect(result.invalidBits).toBe(bits);
  });

  it('marks only the any-rank bits of a mixed invalid_bits', () => {
    const result = describeOverrideRefusal(
      withoutParent((MUTE_MEMBERS_ANY_RANK | SEND_MESSAGES).toString()),
      'save'
    );
    expect(result.invalidBits).toBe(MUTE_MEMBERS_ANY_RANK);
  });

  it.each([
    ['missing', undefined],
    ['non-decimal', 'not-a-number'],
    ['numeric', 8589934592],
    ['zero', '0'],
    ['no any-rank bit', SEND_MESSAGES.toString()],
  ])('falls back to the unnamed copy and marks nothing for %s invalid_bits', (_l, bits) => {
    expect(describeOverrideRefusal(withoutParent(bits), 'save')).toEqual({
      message: OVERRIDE_REFUSAL_COPY.invalidUnnamed,
    });
  });
});

describe('describeOverrideRefusal: sub_permission_deny', () => {
  it("says any rank can't be denied and marks nothing", () => {
    const result = describeOverrideRefusal(
      refused(400, { error: 'x', sub_permission_deny: true }),
      'save'
    );
    expect(result).toEqual({ message: "Any rank can't be denied. Turn it off instead." });
    expect(result.invalidBits).toBeUndefined();
  });
});

describe('describeOverrideRefusal: escalation 403', () => {
  const grant = MUTE_MEMBERS | MUTE_MEMBERS_ANY_RANK;

  it('marks the newly granted bits the viewer does not hold', () => {
    const result = describeOverrideRefusal(
      refused(403, ESCALATION),
      'save',
      save(grant, MUTE_MEMBERS)
    );
    expect(result.message).toBe(
      'You can only grant permissions you hold yourself. Remove Mute any rank, then save again.'
    );
    expect(result.invalidBits).toBe(MUTE_MEMBERS_ANY_RANK);
  });

  it('marks every unheld bit', () => {
    const result = describeOverrideRefusal(
      refused(403, ESCALATION),
      'save',
      save(grant | DEAFEN_MEMBERS, 0n)
    );
    expect(result.invalidBits).toBe(grant | DEAFEN_MEMBERS);
  });

  it.each([
    ['no save context (a delete)', undefined],
    ['an Administrator viewer', save(grant, ADMINISTRATOR)],
    ['an unknown viewer', save(grant, undefined)],
    ['a viewer who holds everything granted', save(grant, grant)],
  ])('keeps the existing copy and marks nothing for %s', (_l, ctx) => {
    const result = describeOverrideRefusal(refused(403, ESCALATION), ctx ? 'save' : 'delete', ctx);
    expect(result).toEqual({ message: OVERRIDE_REFUSAL_COPY.escalation });
  });

  it('treats any other 403 as forbidden even with a save context', () => {
    expect(
      describeOverrideRefusal(refused(403, { error: 'nope' }), 'save', save(grant, 0n))
    ).toEqual({ message: OVERRIDE_REFUSAL_COPY.forbidden });
  });
});

describe('describeOverrideRefusal: existing refusals are unchanged with a save context', () => {
  const ctx = save(MUTE_MEMBERS_ANY_RANK, 0n);

  it('names invalid_override_bits and marks them', () => {
    const result = describeOverrideRefusal(
      refused(400, { invalid_override_bits: true, invalid_bits: SEND_MESSAGES.toString() }),
      'save',
      ctx
    );
    expect(result.message).toBe(
      "These permissions can't be set here: Send Messages. Remove them, then save again."
    );
    expect(result.invalidBits).toBe(SEND_MESSAGES);
  });

  it('reports a synced 409', () => {
    expect(
      describeOverrideRefusal(refused(409, { permissions_synced: true }), 'save', ctx)
    ).toEqual({ message: OVERRIDE_REFUSAL_COPY.synced });
  });

  it('retries a 500', () => {
    expect(describeOverrideRefusal(refused(500, {}), 'save', ctx).message).toBe(
      OVERRIDE_REFUSAL_COPY.saveRetry
    );
  });
});
