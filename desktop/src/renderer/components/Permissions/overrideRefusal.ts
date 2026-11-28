/**
 * What the override editor says when a save or delete does not land (#326
 * spec §7). A permanent refusal explains itself and never says "try again";
 * only an outcome this view cannot know (network, 5xx) does.
 *
 * A refusal that asks for verification while its session is still current is
 * not described here: `stepUpSeedOf` hands it to the step-up dialog first.
 */
import type { PermissionWriteFailure } from '../../stores/chat/permissionStore';
import { FIRST_SEND_SESSION_CHANGED } from '../../services/system/dangerousActionRequest';
import { apiRequestContextIsCurrent } from '../../services/system/requestContext';
import { adaptDangerousActionRefusal } from '../../services/system/stepUpRouteAdapters';
import {
  ADMINISTRATOR,
  parseExactPermissions,
  permissionNames,
} from '../../utils/policy/permissions';

export interface OverrideRefusal {
  message: string;
  /** The bits a 400 named, so the editor can mark their rows. */
  invalidBits?: bigint;
}

/** The control plane's `errMsgCannotGrantPerms`, sent on an escalation 403. */
const ESCALATION_ERROR = 'Cannot grant permissions you do not have';

export const OVERRIDE_REFUSAL_COPY = {
  saveRetry: "Couldn't save this override. Your changes are still here. Try again.",
  deleteRetry: "Couldn't remove this override. Try again.",
  escalation: "You can't grant a permission you don't have.",
  forbidden: "You don't have permission to change this override.",
  synced:
    "This channel follows its category's permissions. A server manager must turn off sync before it can be changed here.",
  invalidUnnamed:
    "Some of these permissions can't be set here. Reopen the editor, then save again.",
  // A kept Administrator deny (spec D7) that a newer server refuses until its own
  // cleanup removes it, about 30 seconds after it starts.
  administratorPending:
    'The server is still removing an old Administrator setting from this override. Try again in a minute.',
  // Deletes have no step-up dialog, so a verification refusal on a current
  // session is not an expired session.
  deleteVerification:
    "This server asks for MFA to remove overrides, and that isn't available here yet.",
} as const;

/** A 400 that named the bits the server would not take (#326 spec §7). */
function describeInvalidBits(raw: unknown): OverrideRefusal {
  const bits = typeof raw === 'string' ? parseExactPermissions(raw) : null;
  if (bits === null || bits === 0n) return { message: OVERRIDE_REFUSAL_COPY.invalidUnnamed };
  // The kept Administrator deny has no row, so it is not the user's to remove.
  const removable = bits & ~ADMINISTRATOR;
  if (removable === 0n) return { message: OVERRIDE_REFUSAL_COPY.administratorPending };
  return {
    message: `These permissions can't be set here: ${permissionNames(removable).join(', ')}. Remove them, then save again.`,
    invalidBits: removable,
  };
}

/**
 * Reaching here with a verification refusal means the step-up dialog did not
 * take it: its session ended, or it was a delete, which has no dialog.
 */
function describeVerification(
  failure: Extract<PermissionWriteFailure, { kind: 'refused' }>,
  op: 'save' | 'delete'
): OverrideRefusal {
  const current = apiRequestContextIsCurrent(failure.context);
  return {
    message:
      op === 'delete' && current
        ? OVERRIDE_REFUSAL_COPY.deleteVerification
        : FIRST_SEND_SESSION_CHANGED,
  };
}

export function describeOverrideRefusal(
  failure: PermissionWriteFailure,
  op: 'save' | 'delete'
): OverrideRefusal {
  const retry = op === 'save' ? OVERRIDE_REFUSAL_COPY.saveRetry : OVERRIDE_REFUSAL_COPY.deleteRetry;
  if (failure.kind !== 'refused') return { message: retry };

  const verification = adaptDangerousActionRefusal(failure.status, failure.body)?.kind;
  if (verification === 'mfaRequired' || verification === 'enrollmentRequired') {
    return describeVerification(failure, op);
  }

  const body =
    typeof failure.body === 'object' && failure.body !== null
      ? (failure.body as Record<string, unknown>)
      : {};

  if (failure.status === 400 && body.invalid_override_bits === true) {
    return describeInvalidBits(body.invalid_bits);
  }
  if (failure.status === 409 && body.permissions_synced === true) {
    return { message: OVERRIDE_REFUSAL_COPY.synced };
  }
  if (failure.status === 403) {
    const escalation = body.error === ESCALATION_ERROR;
    return {
      message: escalation ? OVERRIDE_REFUSAL_COPY.escalation : OVERRIDE_REFUSAL_COPY.forbidden,
    };
  }
  return { message: retry };
}
