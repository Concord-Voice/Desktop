// Voice "any rank" refusals in the override editor (voice-any-rank spec §3.3, D8).
import { describe, expect, it } from 'vitest';
import { ANY_RANK_ADMIN_COPY } from '@/renderer/components/Permissions/anyRankRefusal';
import {
  OVERRIDE_REFUSAL_COPY,
  describeOverrideRefusal,
  describeResendRefusal,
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

describe('describeOverrideRefusal: any_rank_requires_administrator', () => {
  const adminOnly = (bits: unknown, status = 403) =>
    refused(status, {
      error: 'Only the server owner or an Administrator can change "any rank" permissions',
      any_rank_requires_administrator: true,
      invalid_bits: bits,
    });

  it('shows the save copy and marks the named any-rank bit', () => {
    expect(describeOverrideRefusal(adminOnly(MUTE_MEMBERS_ANY_RANK.toString()), 'save')).toEqual({
      message: ANY_RANK_ADMIN_COPY.save,
      invalidBits: MUTE_MEMBERS_ANY_RANK,
    });
  });

  it('shows the delete copy and marks the union of the rows', () => {
    const bits = MUTE_MEMBERS_ANY_RANK | DEAFEN_MEMBERS_ANY_RANK;
    expect(describeOverrideRefusal(adminOnly(bits.toString()), 'delete')).toEqual({
      message: ANY_RANK_ADMIN_COPY.delete,
      invalidBits: bits,
    });
  });

  it('never shows the body error text', () => {
    const result = describeOverrideRefusal(adminOnly('34359738368'), 'save');
    expect(result.message).not.toContain('server owner');
  });

  it('marks only the any-rank bits of a mixed invalid_bits', () => {
    const result = describeOverrideRefusal(
      adminOnly((MUTE_MEMBERS_ANY_RANK | SEND_MESSAGES).toString()),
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
  ])('still shows the copy and marks nothing for %s invalid_bits', (_l, bits) => {
    expect(describeOverrideRefusal(adminOnly(bits), 'save')).toEqual({
      message: ANY_RANK_ADMIN_COPY.save,
      invalidBits: 0n,
    });
  });

  it('is checked before the escalation, forbidden and invalid-bits branches', () => {
    const both = refused(400, {
      any_rank_requires_administrator: true,
      invalid_override_bits: true,
      invalid_bits: SEND_MESSAGES.toString(),
    });
    expect(describeOverrideRefusal(both, 'save').message).toBe(ANY_RANK_ADMIN_COPY.save);
  });

  it('needs the flag to be exactly true', () => {
    const result = describeOverrideRefusal(
      refused(403, { any_rank_requires_administrator: 'true', error: 'nope' }),
      'save'
    );
    expect(result).toEqual({ message: OVERRIDE_REFUSAL_COPY.forbidden });
  });

  it('no longer explains a sub_permission_without_parent 400', () => {
    const result = describeOverrideRefusal(
      refused(400, {
        error: 'sub-permission needs its parent',
        sub_permission_without_parent: true,
        invalid_bits: MUTE_MEMBERS_ANY_RANK.toString(),
      }),
      'save'
    );
    expect(result).toEqual({ message: OVERRIDE_REFUSAL_COPY.saveRetry });
  });

  it('keeps the retry copy for a transport failure', () => {
    expect(describeOverrideRefusal({ ok: false, kind: 'network' }, 'delete')).toEqual({
      message: OVERRIDE_REFUSAL_COPY.deleteRetry,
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

describe('describeResendRefusal: a verified re-send (Security#71)', () => {
  const ADMIN_ONLY = {
    error: 'Only the server owner or an Administrator can change "any rank" permissions',
    any_rank_requires_administrator: true,
    invalid_bits: MUTE_MEMBERS_ANY_RANK.toString(),
  };

  it('words an admin-only 403 and keeps its bits, never the server text', () => {
    // Mutation: the re-send falls through to the dialog's server-text copy.
    expect(describeResendRefusal(refused(403, ADMIN_ONLY), save(0n, 0n))).toEqual({
      message: ANY_RANK_ADMIN_COPY.save,
      invalidBits: MUTE_MEMBERS_ANY_RANK,
    });
  });

  it('marks what the re-send newly grants on an escalation 403', () => {
    // Mutation: the frozen save context is not passed, so nothing is marked.
    const refusal = describeResendRefusal(
      refused(403, ESCALATION),
      save(MUTE_MEMBERS | MUTE_MEMBERS_ANY_RANK, MUTE_MEMBERS)
    );
    expect(refusal?.invalidBits).toBe(MUTE_MEMBERS_ANY_RANK);
  });

  it('leaves a verification refusal and a network error to the dialog', () => {
    // Mutation: the verification check is dropped, so a wrong code gets the editor's copy.
    const mfa = refused(403, { error: 'MFA verification required', mfa_required: true });
    expect(describeResendRefusal(mfa, save(0n, 0n))).toBeNull();
    const network: PermissionWriteFailure = { ok: false, kind: 'network' };
    expect(describeResendRefusal(network, save(0n, 0n))).toBeNull();
  });
});
