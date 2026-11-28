/**
 * The "any rank" refusal copy and inferences the role editor and the override
 * editor share (voice-any-rank spec §3.3, D6, D8). Each editor keeps its own
 * fallback for a refusal these cannot explain.
 */
import {
  ADMINISTRATOR,
  ANY_RANK_PARENT,
  ANY_RANK_PERMISSIONS,
  MANAGE_CRYPTO_ROTATION,
  MANAGE_DEV_RESOURCES,
  parseExactPermissions,
  permissionNames,
} from '../../utils/policy/permissions';

export interface AnyRankRefusal {
  message: string;
  /** The bits to mark in the grid. */
  invalidBits: bigint;
}

/** The step-up intro for a save whose only gated grant is "any rank" (spec D6). */
export const ANY_RANK_STEP_UP_INTRO = 'Granting "any rank" needs your second factor.';

/** The control plane's `errMsgCannotGrantPerms`, sent on an escalation 403. */
export const ESCALATION_ERROR = 'Cannot grant permissions you do not have';

/** The grant gate's bits besides "any rank": the gate is these plus bits 33-35 (Security#71 D-P2). */
const OTHER_GRANT_GATED = MANAGE_CRYPTO_ROTATION | MANAGE_DEV_RESOURCES | ADMINISTRATOR;

/** Whether "any rank" is all the grant gate can be asking about, so the intro can say so (D6). */
export function grantsAnyRankOnly(newlyGranted: bigint): boolean {
  return (newlyGranted & ANY_RANK_PERMISSIONS) !== 0n && (newlyGranted & OTHER_GRANT_GATED) === 0n;
}

/** "A", "A and B", or "A, B, and C". */
function joinNames(names: readonly string[]): string {
  if (names.length <= 2) return names.join(' and ');
  return `${names.slice(0, -1).join(', ')}, and ${names.at(-1)}`;
}

/**
 * A 400 `sub_permission_without_parent`. `invalid_bits` is a decimal string;
 * only its any-rank bits are explained, and null means it named none.
 */
export function describeWithoutParent(
  raw: unknown,
  scope: 'role' | 'override'
): AnyRankRefusal | null {
  const named = typeof raw === 'string' ? (parseExactPermissions(raw) ?? 0n) : 0n;
  const bits = named & ANY_RANK_PERMISSIONS;
  if (bits === 0n) return null;
  let parents = 0n;
  for (const [sub, parent] of ANY_RANK_PARENT) {
    if ((bits & sub) !== 0n) parents |= parent;
  }
  const subs = permissionNames(bits);
  const needed = joinNames(permissionNames(parents));
  const message =
    subs.length === 1
      ? `${subs[0]} needs ${needed} in the same ${scope}. Turn on ${needed}, then save again.`
      : `${joinNames(subs)} need ${needed} in the same ${scope}. Turn them on, then save again.`;
  return { message, invalidBits: bits };
}

/**
 * An escalation 403 names no bits, so mark what the save newly grants that the
 * viewer does not hold (spec D8). An Administrator holds everything and an
 * unknown viewer infers nothing: null, so no wrong row is marked.
 */
export function describeEscalation(
  newlyGranted: bigint,
  viewer: bigint | undefined
): AnyRankRefusal | null {
  if (viewer === undefined || (viewer & ADMINISTRATOR) !== 0n) return null;
  const unheld = newlyGranted & ~viewer;
  if (unheld === 0n) return null;
  return {
    message: `You can only grant permissions you hold yourself. Remove ${joinNames(permissionNames(unheld))}, then save again.`,
    invalidBits: unheld,
  };
}
