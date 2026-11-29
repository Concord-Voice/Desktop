/**
 * What the role editor says when a save is refused for an "any rank" reason
 * (voice-any-rank spec §3.3). Every other refusal keeps `failureTextOf`.
 * Also what a member's role toggle says when an assignment or a removal fails.
 *
 * A refusal that asks for verification while its session is still current is
 * not described here: `stepUpSeedOf` hands it to the step-up dialog first.
 */
import type { PermissionWriteFailure } from '../../stores/chat/permissionStore';
import {
  ESCALATION_ERROR,
  describeAdminRefusal,
  describeEscalation,
  type AnyRankRefusal,
} from '../Permissions/anyRankRefusal';

/** What a refused save knew when it was sent. */
export interface RoleSaveFacts {
  /** Bits the frozen request grants that the stored role does not (all of a create's). */
  newlyGranted: bigint;
  /** The viewer's server permissions (`serverPermissions[serverId]`), when known. */
  viewerPermissions: bigint | undefined;
}

/**
 * The typed reading of a refused role save, or null when `failureTextOf` words
 * it: another refusal, unreadable bits, or an escalation with nothing inferred.
 */
export function describeRoleRefusal(
  failure: PermissionWriteFailure,
  facts: RoleSaveFacts
): AnyRankRefusal | null {
  if (failure.kind !== 'refused') return null;
  // Only the Owner or an Administrator may change "any rank" (Security#71).
  const admin = describeAdminRefusal(failure.body, 'save');
  if (admin !== null) return admin;
  if (isEscalation(failure)) {
    return describeEscalation(facts.newlyGranted, facts.viewerPermissions);
  }
  return null;
}

/** Whether the server refused with this exact 403 `error` text. */
function refusedWith(failure: PermissionWriteFailure, text: string): boolean {
  if (failure.kind !== 'refused' || failure.status !== 403) return false;
  const body = failure.body;
  return typeof body === 'object' && body !== null && 'error' in body && body.error === text;
}

/** The server's escalation 403: the write grants a bit the sender does not hold. */
function isEscalation(failure: PermissionWriteFailure): boolean {
  return refusedWith(failure, ESCALATION_ERROR);
}

/** The control plane's role-hierarchy 403s on assign and unassign (`rbac/handlers.go`). */
export const ASSIGN_RANK_ERROR = 'Cannot assign a role with equal or higher position than your own';
export const UNASSIGN_RANK_ERROR =
  'Cannot unassign a role with equal or higher position than your own';

/** What a member's role toggle says when the server does not apply it. */
export const ASSIGN_REFUSAL_COPY = {
  escalation:
    'You can only give someone a role whose permissions you hold yourself, including its "any rank" settings.',
  assignRank: 'You can only give someone a role ranked below your own highest role.',
  unassignRank: 'You can only remove a role ranked below your own highest role.',
  assign: "Couldn't add the role. Try again.",
  unassign: "Couldn't remove the role. Try again.",
} as const;

/**
 * The line for a failed role assignment or removal. The server counts a role's
 * "any rank" flags, on the role and on its override rows, when it is assigned,
 * so an assigner without them draws the escalation 403 (Security#71). The
 * server's `error` text is never shown.
 */
export function describeAssignRefusal(
  failure: PermissionWriteFailure,
  op: 'assign' | 'unassign'
): string {
  if (op === 'assign' && isEscalation(failure)) return ASSIGN_REFUSAL_COPY.escalation;
  if (op === 'assign' && refusedWith(failure, ASSIGN_RANK_ERROR)) {
    return ASSIGN_REFUSAL_COPY.assignRank;
  }
  if (op === 'unassign' && refusedWith(failure, UNASSIGN_RANK_ERROR)) {
    return ASSIGN_REFUSAL_COPY.unassignRank;
  }
  return ASSIGN_REFUSAL_COPY[op];
}
