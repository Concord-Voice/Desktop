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
import { ESCALATION_ERROR, describeAdminRefusal, describeEscalation } from './anyRankRefusal';

export interface OverrideRefusal {
  message: string;
  /** The bits a 400 or an any-rank 403 named, or an escalation 403 inferred, so the editor can mark their rows. */
  invalidBits?: bigint;
}

/**
 * What a save asked for, so a refusal that names no bits can still mark the
 * rows it was about (voice-any-rank spec D8). Deletes have none.
 */
export interface OverrideSaveContext {
  /** The bits this save newly grants: its allow minus the stored override's. */
  readonly newlyGranted: bigint;
  /**
   * The viewer's own permissions here: the channel's when cached, else the
   * server's. Undefined when neither is known, which infers nothing.
   */
  readonly viewerPermissions: bigint | undefined;
}

export const OVERRIDE_REFUSAL_COPY = {
  saveRetry: "Couldn't save this override. Your changes are still here. Try again.",
  deleteRetry: "Couldn't remove this override. Try again.",
  escalation: "You can't grant a permission you don't have.",
  subPermissionDeny: "Any rank can't be denied. Turn it off instead.",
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
  const bits = invalidBitsOf(raw);
  if (bits === null || bits === 0n) return { message: OVERRIDE_REFUSAL_COPY.invalidUnnamed };
  // The kept Administrator deny has no row, so it is not the user's to remove.
  const removable = bits & ~ADMINISTRATOR;
  if (removable === 0n) return { message: OVERRIDE_REFUSAL_COPY.administratorPending };
  return {
    message: `These permissions can't be set here: ${permissionNames(removable).join(', ')}. Remove them, then save again.`,
    invalidBits: removable,
  };
}

/** A wire `invalid_bits`: a decimal string only, never a number (#326 spec §7). */
function invalidBitsOf(raw: unknown): bigint | null {
  return typeof raw === 'string' ? parseExactPermissions(raw) : null;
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

/**
 * A verified re-send's refusal in this editor's words, or null when the step-up
 * dialog words it itself (a verification refusal, a network error). Without
 * this the dialog shows the server's own `error` text (Security#71).
 */
export function describeResendRefusal(
  failure: PermissionWriteFailure,
  save: OverrideSaveContext
): OverrideRefusal | null {
  if (failure.kind !== 'refused') return null;
  const isAdmin = describeAdminRefusal(failure.body, 'save') !== null;
  if (!isAdmin && adaptDangerousActionRefusal(failure.status, failure.body) !== null) return null;
  return describeOverrideRefusal(failure, 'save', save);
}

/**
 * `save` is what a refused save asked for, which lets an escalation 403 mark
 * rows. Without it (a delete) the escalation copy marks nothing.
 */
export function describeOverrideRefusal(
  failure: PermissionWriteFailure,
  op: 'save' | 'delete',
  save?: OverrideSaveContext
): OverrideRefusal {
  const retry = op === 'save' ? OVERRIDE_REFUSAL_COPY.saveRetry : OVERRIDE_REFUSAL_COPY.deleteRetry;
  if (failure.kind !== 'refused') return { message: retry };

  // Only the Owner or an Administrator may change "any rank" (Security#71).
  const admin = describeAdminRefusal(failure.body, op);
  if (admin !== null) return admin;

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
  // This client never denies an any-rank bit, so there is no row to point at.
  if (failure.status === 400 && body.sub_permission_deny === true) {
    return { message: OVERRIDE_REFUSAL_COPY.subPermissionDeny };
  }
  if (failure.status === 409 && body.permissions_synced === true) {
    return { message: OVERRIDE_REFUSAL_COPY.synced };
  }
  if (failure.status === 403) return describeForbidden(body, save);
  return { message: retry };
}

/** A 403 that is not an any-rank or verification refusal. */
function describeForbidden(
  body: Record<string, unknown>,
  save?: OverrideSaveContext
): OverrideRefusal {
  if (body.error !== ESCALATION_ERROR) return { message: OVERRIDE_REFUSAL_COPY.forbidden };
  const inferred = save && describeEscalation(save.newlyGranted, save.viewerPermissions);
  return inferred ?? { message: OVERRIDE_REFUSAL_COPY.escalation };
}
