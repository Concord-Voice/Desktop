import { apiFetch, apiPath, safeJson } from '../../services/system/apiClient';

export const MEMBER_PRUNE_BASES = ['server_activity', 'visible_online'] as const;
export type MemberPruneBasis = (typeof MEMBER_PRUNE_BASES)[number];
export const MEMBER_PRUNE_PERIODS = ['7d', '15d', '30d', '60d', '90d', '6mo', '1y'] as const;
export type MemberPrunePeriod = (typeof MEMBER_PRUNE_PERIODS)[number];

export interface MemberActivityCoverage {
  observedSince: string | null;
  freshUntil: string | null;
  periods: MemberPrunePeriod[];
}
export interface ManagedMemberMetadata {
  userId: string;
  joinedAt: string;
  accountCreatedAt: string | null;
  lastVisibleOnlineAt: string | null;
  lastServerActivityAt: string | null;
}
export interface MemberManagementMetadata {
  serverTime: string;
  canViewActivity: boolean;
  pruneBases: MemberPruneBasis[];
  coverage: Partial<Record<MemberPruneBasis, MemberActivityCoverage>>;
  members: ManagedMemberMetadata[];
}
export interface MemberPruneCandidate {
  userId: string;
  joinedAt: string;
  username: string;
  displayName: string | null;
  observedAt: string;
}
export interface MemberPrunePreview {
  previewId: string;
  basis: MemberPruneBasis;
  period: MemberPrunePeriod;
  cutoff: string;
  expiresAt: string;
  eligibleTotal: number;
  excluded: { protected: number; unknown: number; recent: number };
  candidates: MemberPruneCandidate[];
}
export type MemberPruneOutcome =
  'removed' | 'delivery_pending' | 'skipped' | 'failed' | 'unconfirmed';
export interface MemberPruneReceipt {
  previewId: string;
  status: 'preview' | 'processing' | 'completed';
  results: Array<{ userId: string; outcome: MemberPruneOutcome }>;
  counts: Record<string, number>;
}

export class MemberManagementApiError extends Error {
  constructor(
    readonly status: number,
    message = 'Member management is unavailable right now.'
  ) {
    super(message);
    this.name = 'MemberManagementApiError';
  }
}

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
function string(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}
function instant(value: unknown): string | null {
  const candidate = string(value);
  return candidate !== null && Number.isFinite(Date.parse(candidate)) ? candidate : null;
}
function integer(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}
function basis(value: unknown): MemberPruneBasis | null {
  return typeof value === 'string' && MEMBER_PRUNE_BASES.includes(value as MemberPruneBasis)
    ? (value as MemberPruneBasis)
    : null;
}
function period(value: unknown): MemberPrunePeriod | null {
  return typeof value === 'string' && MEMBER_PRUNE_PERIODS.includes(value as MemberPrunePeriod)
    ? (value as MemberPrunePeriod)
    : null;
}
function invalid(): never {
  throw new MemberManagementApiError(502);
}
async function responseBody(response: Response): Promise<unknown> {
  if (!response.ok) throw new MemberManagementApiError(response.status);
  try {
    return await safeJson<unknown>(response);
  } catch {
    return invalid();
  }
}

function coverage(value: unknown): MemberActivityCoverage | null {
  const source = object(value);
  if (!source || !Array.isArray(source.periods)) return null;
  const periods = source.periods.map(period);
  if (periods.some((item) => item === null)) return null;
  return {
    observedSince: instant(source.observed_since),
    freshUntil: instant(source.fresh_until),
    periods: periods as MemberPrunePeriod[],
  };
}
function managedMember(value: unknown): ManagedMemberMetadata | null {
  const source = object(value);
  if (!source) return null;
  const userId = string(source.user_id);
  const joinedAt = instant(source.joined_at);
  if (!userId || !joinedAt) return null;
  return {
    userId,
    joinedAt,
    accountCreatedAt: instant(source.account_created_at),
    lastVisibleOnlineAt: instant(source.last_visible_online_at),
    lastServerActivityAt: instant(source.last_server_activity_at),
  };
}
function management(value: unknown): MemberManagementMetadata {
  const source = object(value);
  const serverTime = source ? instant(source.server_time) : null;
  if (
    !source ||
    !serverTime ||
    typeof source.can_view_activity !== 'boolean' ||
    !Array.isArray(source.members)
  )
    return invalid();
  const rawBases = Array.isArray(source.prune_bases) ? source.prune_bases.map(basis) : [];
  if (rawBases.some((item) => item === null)) return invalid();
  const rawCoverage = object(source.coverage) ?? {};
  const parsedCoverage: Partial<Record<MemberPruneBasis, MemberActivityCoverage>> = {};
  for (const key of MEMBER_PRUNE_BASES) {
    const parsed = coverage(rawCoverage[key]);
    if (parsed) parsedCoverage[key] = parsed;
  }
  const members = source.members.map(managedMember);
  if (members.some((item) => item === null)) return invalid();
  return {
    serverTime,
    canViewActivity: source.can_view_activity,
    pruneBases: rawBases as MemberPruneBasis[],
    coverage: parsedCoverage,
    members: members as ManagedMemberMetadata[],
  };
}
function preview(value: unknown): MemberPrunePreview {
  const source = object(value);
  const excluded = source ? object(source.excluded) : null;
  const previewId = source ? string(source.preview_id) : null;
  const parsedBasis = source ? basis(source.basis) : null;
  const parsedPeriod = source ? period(source.period) : null;
  const cutoff = source ? instant(source.cutoff) : null;
  const expiresAt = source ? instant(source.expires_at) : null;
  const eligibleTotal = source ? integer(source.eligible_total) : null;
  const protectedCount = excluded ? integer(excluded.protected) : null;
  const unknown = excluded ? integer(excluded.unknown) : null;
  const recent = excluded ? integer(excluded.recent) : null;
  if (
    !source ||
    !previewId ||
    !parsedBasis ||
    !parsedPeriod ||
    !cutoff ||
    !expiresAt ||
    eligibleTotal === null ||
    protectedCount === null ||
    unknown === null ||
    recent === null ||
    !Array.isArray(source.candidates) ||
    source.candidates.length > Math.min(25, eligibleTotal)
  )
    return invalid();
  const candidates: MemberPruneCandidate[] = [];
  for (const raw of source.candidates) {
    const candidate = object(raw);
    const userId = candidate ? string(candidate.user_id) : null;
    const joinedAt = candidate ? instant(candidate.joined_at) : null;
    const username = candidate ? string(candidate.username) : null;
    const observedAt = candidate ? instant(candidate.observed_at) : null;
    const displayName = string(candidate?.display_name);
    if (
      !userId ||
      !joinedAt ||
      !username ||
      !observedAt ||
      (candidate?.display_name != null && !displayName)
    )
      return invalid();
    if (candidates.some((item) => item.userId === userId)) return invalid();
    candidates.push({ userId, joinedAt, username, displayName, observedAt });
  }
  return {
    previewId,
    basis: parsedBasis,
    period: parsedPeriod,
    cutoff,
    expiresAt,
    eligibleTotal,
    excluded: { protected: protectedCount, unknown, recent },
    candidates,
  };
}
function receipt(value: unknown): MemberPruneReceipt {
  const source = object(value);
  const counts = source ? object(source.counts) : null;
  const previewId = source ? string(source.preview_id) : null;
  const status = source?.status;
  if (
    !source ||
    !counts ||
    !previewId ||
    !Array.isArray(source.results) ||
    source.results.length > 25 ||
    (status === 'preview') !== (source.results.length === 0) ||
    (status !== 'preview' && status !== 'processing' && status !== 'completed')
  )
    return invalid();
  const results: MemberPruneReceipt['results'] = [];
  for (const raw of source.results) {
    const result = object(raw);
    const userId = result ? string(result.user_id) : null;
    const outcome = result?.outcome;
    if (
      !userId ||
      (outcome !== 'removed' &&
        outcome !== 'delivery_pending' &&
        outcome !== 'skipped' &&
        outcome !== 'failed' &&
        outcome !== 'unconfirmed')
    )
      return invalid();
    if (results.some((item) => item.userId === userId)) return invalid();
    results.push({ userId, outcome });
  }
  if ((status === 'processing') !== results.some((item) => item.outcome === 'unconfirmed'))
    return invalid();
  const normalizedCounts: Record<string, number> = {};
  for (const { outcome } of results) {
    normalizedCounts[outcome] = (normalizedCounts[outcome] ?? 0) + 1;
  }
  if (Object.keys(counts).length !== Object.keys(normalizedCounts).length) return invalid();
  for (const [key, value] of Object.entries(counts)) {
    const parsed = integer(value);
    if (parsed === null || normalizedCounts[key] !== parsed) return invalid();
  }
  return { previewId, status, results, counts: normalizedCounts };
}

export async function fetchMemberManagement(serverId: string, signal?: AbortSignal) {
  const response = await apiFetch(apiPath`/api/v1/servers/${serverId}/member-management`, {
    signal,
  });
  return management(await responseBody(response));
}
export async function previewMemberPrune(
  serverId: string,
  basisValue: MemberPruneBasis,
  periodValue: MemberPrunePeriod,
  signal?: AbortSignal
) {
  const response = await apiFetch(apiPath`/api/v1/servers/${serverId}/member-prune/preview`, {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ basis: basisValue, period: periodValue }),
  });
  return preview(await responseBody(response));
}
export async function confirmMemberPrune(
  serverId: string,
  previewId: string,
  userIds: string[],
  signal?: AbortSignal
) {
  const response = await apiFetch(apiPath`/api/v1/servers/${serverId}/member-prune/confirm`, {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ preview_id: previewId, user_ids: userIds }),
  });
  return receipt(await responseBody(response));
}
export async function getMemberPruneStatus(
  serverId: string,
  previewId: string,
  signal?: AbortSignal
) {
  const response = await apiFetch(apiPath`/api/v1/servers/${serverId}/member-prune/${previewId}`, {
    signal,
  });
  return receipt(await responseBody(response));
}
