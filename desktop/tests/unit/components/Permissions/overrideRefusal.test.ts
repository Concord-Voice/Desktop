// #326 spec section 7: what the override editor says when a write does not land.
import { describe, expect, it } from 'vitest';
import {
  OVERRIDE_REFUSAL_COPY,
  describeOverrideRefusal,
} from '@/renderer/components/Permissions/overrideRefusal';
import type { PermissionWriteFailure } from '@/renderer/stores/chat/permissionStore';
import { FIRST_SEND_SESSION_CHANGED } from '@/renderer/services/system/dangerousActionRequest';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { ADMINISTRATOR } from '@/renderer/utils/policy/permissions';
import { captureApiRequestContext } from '@/renderer/services/system/requestContext';

const refused = (status: number, body: unknown): PermissionWriteFailure => ({
  ok: false,
  kind: 'refused',
  status,
  body,
  context: captureApiRequestContext(),
});

describe('describeOverrideRefusal', () => {
  describe('outcomes this view cannot know', () => {
    it.each(['network', 'aborted'] as const)('says try again for a %s failure on save', (kind) => {
      expect(describeOverrideRefusal({ ok: false, kind }, 'save')).toEqual({
        message: "Couldn't save this override. Your changes are still here. Try again.",
      });
    });

    it('says try again for a failed delete', () => {
      expect(describeOverrideRefusal({ ok: false, kind: 'network' }, 'delete').message).toBe(
        "Couldn't remove this override. Try again."
      );
    });

    it.each([500, 502, 503, 429, 404])('retries a %s refusal without a typed body', (status) => {
      expect(describeOverrideRefusal(refused(status, {}), 'save').message).toBe(
        OVERRIDE_REFUSAL_COPY.saveRetry
      );
      expect(describeOverrideRefusal(refused(status, null), 'delete').message).toBe(
        OVERRIDE_REFUSAL_COPY.deleteRetry
      );
    });

    it('retries a non-object body', () => {
      expect(describeOverrideRefusal(refused(500, 'oops'), 'save').message).toBe(
        OVERRIDE_REFUSAL_COPY.saveRetry
      );
    });
  });

  describe('400 invalid_override_bits', () => {
    it('names the bits and returns them for row marking', () => {
      const bits = (1n << 3n) | (1n << 40n);
      const result = describeOverrideRefusal(
        refused(400, { invalid_override_bits: true, invalid_bits: bits.toString() }),
        'save'
      );
      expect(result.message).toBe(
        "These permissions can't be set here: Manage Channels, Unknown permission (bit 40). Remove them, then save again."
      );
      expect(result.invalidBits).toBe(bits);
    });

    it.each([
      ['a missing invalid_bits', {}],
      ['an undecodable invalid_bits', { invalid_bits: 'not-a-number' }],
      ['a numeric invalid_bits', { invalid_bits: 8 }],
      ['a zero invalid_bits', { invalid_bits: '0' }],
    ])('does not name bits for %s', (_label, extra) => {
      const result = describeOverrideRefusal(
        refused(400, { invalid_override_bits: true, ...extra }),
        'save'
      );
      expect(result.message).toBe(OVERRIDE_REFUSAL_COPY.invalidUnnamed);
      expect(result.invalidBits).toBeUndefined();
    });

    it('is not an invalid-bits refusal without the flag', () => {
      const result = describeOverrideRefusal(refused(400, { invalid_bits: '8' }), 'save');
      expect(result.message).toBe(OVERRIDE_REFUSAL_COPY.saveRetry);
      expect(result.invalidBits).toBeUndefined();
    });
  });

  describe('409 permissions_synced', () => {
    it('explains that the channel follows its category, and never says try again', () => {
      for (const op of ['save', 'delete'] as const) {
        const { message } = describeOverrideRefusal(refused(409, { permissions_synced: true }), op);
        expect(message).toBe(
          "This channel follows its category's permissions. A server manager must turn off sync before it can be changed here."
        );
        expect(message).not.toMatch(/try again/i);
      }
    });

    it('treats a 409 without the flag as a retryable failure', () => {
      expect(describeOverrideRefusal(refused(409, {}), 'save').message).toBe(
        OVERRIDE_REFUSAL_COPY.saveRetry
      );
    });
  });

  describe('403', () => {
    it('says an escalation cannot be granted', () => {
      const { message } = describeOverrideRefusal(
        refused(403, { error: 'Cannot grant permissions you do not have' }),
        'save'
      );
      expect(message).toBe("You can't grant a permission you don't have.");
    });

    it.each([
      ['the delegated refusal', { error: 'Insufficient permissions' }],
      ['an empty body', {}],
      ['no body', null],
    ])('says the viewer may not change it for %s', (_label, body) => {
      for (const op of ['save', 'delete'] as const) {
        const { message } = describeOverrideRefusal(refused(403, body), op);
        expect(message).toBe("You don't have permission to change this override.");
        expect(message).not.toMatch(/try again/i);
      }
    });
  });

  describe('verification refusals whose session already ended', () => {
    it.each([
      ['mfa_required', { mfa_required: true, methods: ['totp'] }],
      ['mfa_enrollment_required', { mfa_enrollment_required: true }],
    ])('answers %s with the session-changed copy', (_label, body) => {
      expect(describeOverrideRefusal(refused(403, body), 'save').message).toBe(
        FIRST_SEND_SESSION_CHANGED
      );
    });
  });

  describe('Administrator bit (SH#452 D-P1, spec D7)', () => {
    const invalid = (bits: bigint) =>
      refused(400, { invalid_override_bits: true, invalid_bits: bits.toString() });

    it('explains a refusal that names only Administrator as pending server cleanup', () => {
      const result = describeOverrideRefusal(invalid(ADMINISTRATOR), 'save');
      expect(result.message).toBe(OVERRIDE_REFUSAL_COPY.administratorPending);
      expect(result.invalidBits).toBeUndefined();
    });

    it('drops Administrator from the names and the marked bits when others are named', () => {
      const result = describeOverrideRefusal(invalid(ADMINISTRATOR | (1n << 30n)), 'save');
      expect(result.message).toBe(
        "These permissions can't be set here: Manage Permissions. Remove them, then save again."
      );
      expect(result.invalidBits).toBe(1n << 30n);
    });
  });

  describe('verification refusal on a delete', () => {
    const verification = { mfa_required: true, methods: ['totp'] };

    it('says MFA is unavailable for deletes while the session is still current', () => {
      expect(describeOverrideRefusal(refused(403, verification), 'delete').message).toBe(
        OVERRIDE_REFUSAL_COPY.deleteVerification
      );
      expect(
        describeOverrideRefusal(refused(403, { mfa_enrollment_required: true }), 'delete').message
      ).toBe(OVERRIDE_REFUSAL_COPY.deleteVerification);
    });

    it('says the session ended when the request context is no longer current', () => {
      const failure = refused(403, verification);
      useAuthStore.getState().beginAuthLifecycle('another-token', 'another-session');
      expect(describeOverrideRefusal(failure, 'delete').message).toBe(FIRST_SEND_SESSION_CHANGED);
    });

    it('still says the session ended for a save with a current context', () => {
      expect(describeOverrideRefusal(refused(403, verification), 'save').message).toBe(
        FIRST_SEND_SESSION_CHANGED
      );
    });
  });
});
