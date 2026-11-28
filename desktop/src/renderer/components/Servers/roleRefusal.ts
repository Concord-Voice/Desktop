/**
 * What the role editor says when a save is refused for an "any rank" reason
 * (voice-any-rank spec §3.3). Every other refusal keeps `failureTextOf`.
 *
 * A refusal that asks for verification while its session is still current is
 * not described here: `stepUpSeedOf` hands it to the step-up dialog first.
 */
import type { PermissionWriteFailure } from '../../stores/chat/permissionStore';
import {
  ESCALATION_ERROR,
  describeEscalation,
  describeWithoutParent,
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
  const body =
    typeof failure.body === 'object' && failure.body !== null
      ? (failure.body as Record<string, unknown>)
      : {};
  if (failure.status === 400 && body.sub_permission_without_parent === true) {
    return describeWithoutParent(body.invalid_bits, 'role');
  }
  if (failure.status === 403 && body.error === ESCALATION_ERROR) {
    return describeEscalation(facts.newlyGranted, facts.viewerPermissions);
  }
  return null;
}
