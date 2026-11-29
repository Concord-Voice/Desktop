/**
 * The "any rank" refusal copy and inferences the role editor, the override
 * editor and the channel moves share (voice-any-rank spec §3.3, D6, D8, and the
 * Security#71 admin-only 403). Each caller keeps its own fallback for a refusal
 * these cannot explain.
 */
import {
  ADMINISTRATOR,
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

/** What was refused, which picks the admin refusal's copy. */
export type AnyRankAdminOp = 'save' | 'delete' | 'sync' | 'move';

/** The copy for a 403 `any_rank_requires_administrator`, by what it refused (Security#71). */
export const ANY_RANK_ADMIN_COPY: Readonly<Record<AnyRankAdminOp, string>> = {
  save: 'Only the Owner or an Administrator can change "any rank". Reload and try again.',
  delete: 'Only the Owner or an Administrator can remove an override that includes any rank.',
  sync: 'Turning on sync would change "any rank" on this channel. Only the Owner or an Administrator can do that.',
  move: 'Moving this channel there would change its "any rank" permissions. Only the Owner or an Administrator can do that.',
};

/**
 * A 403 `any_rank_requires_administrator`: only the Owner or an Administrator
 * may change bits 33-35 (Security#71). `invalid_bits` is a decimal string, the
 * union over the affected rows on a delete or a cascade; unreadable, it marks
 * nothing. The server's `error` text is never shown. Null for any other body.
 */
export function describeAdminRefusal(body: unknown, op: AnyRankAdminOp): AnyRankRefusal | null {
  if (typeof body !== 'object' || body === null) return null;
  const fields = body as Record<string, unknown>;
  if (fields.any_rank_requires_administrator !== true) return null;
  const raw = fields.invalid_bits;
  const named = typeof raw === 'string' ? (parseExactPermissions(raw) ?? 0n) : 0n;
  return { message: ANY_RANK_ADMIN_COPY[op], invalidBits: named & ANY_RANK_PERMISSIONS };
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
