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

function coverage(value: unknown, serverTime: string): MemberActivityCoverage | null {
  const source = object(value);
  if (!source || !Array.isArray(source.periods)) return null;
  const periods = source.periods.map(period);
  if (periods.includes(null)) return null;
  const observedSince = instant(source.observed_since);
  const freshUntil = instant(source.fresh_until);
  const now = Date.parse(serverTime);
  if (
    !observedSince ||
    !freshUntil ||
    Date.parse(observedSince) > now ||
    Date.parse(freshUntil) <= now
  )
    return null;
  return {
    observedSince,
    freshUntil,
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
  const serverTime = instant(source?.server_time);
  if (
    !source ||
    !serverTime ||
    typeof source.can_view_activity !== 'boolean' ||
    !Array.isArray(source.members)
  )
    return invalid();
  const rawBases = Array.isArray(source.prune_bases) ? source.prune_bases.map(basis) : [];
  if (rawBases.includes(null)) return invalid();
  const rawCoverage = object(source.coverage) ?? {};
  const parsedCoverage: Partial<Record<MemberPruneBasis, MemberActivityCoverage>> = {};
  for (const key of MEMBER_PRUNE_BASES) {
    const parsed = coverage(rawCoverage[key], serverTime);
    if (parsed) parsedCoverage[key] = parsed;
  }
  const members = source.members.map(managedMember);
  if (members.includes(null)) return invalid();
  return {
    serverTime,
    canViewActivity: source.can_view_activity,
    pruneBases: MEMBER_PRUNE_BASES.filter(
      (key) => rawBases.includes(key) && parsedCoverage[key] !== undefined
    ),
    coverage: parsedCoverage,
    members: members as ManagedMemberMetadata[],
  };
}
function parseCandidates(values: unknown[]): MemberPruneCandidate[] {
  const candidates: MemberPruneCandidate[] = [];
  for (const raw of values) {
    const candidate = object(raw);
    const userId = string(candidate?.user_id);
    const joinedAt = instant(candidate?.joined_at);
    const username = string(candidate?.username);
    const observedAt = instant(candidate?.observed_at);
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
  return candidates;
}
function preview(value: unknown): MemberPrunePreview {
  const source = object(value);
  const excluded = object(source?.excluded);
  const previewId = string(source?.preview_id);
  const parsedBasis = basis(source?.basis);
  const parsedPeriod = period(source?.period);
  const cutoff = instant(source?.cutoff);
  const expiresAt = instant(source?.expires_at);
  const eligibleTotal = integer(source?.eligible_total);
  const protectedCount = integer(excluded?.protected);
  const unknown = integer(excluded?.unknown);
  const recent = integer(excluded?.recent);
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
  return {
    previewId,
    basis: parsedBasis,
    period: parsedPeriod,
    cutoff,
    expiresAt,
    eligibleTotal,
    excluded: { protected: protectedCount, unknown, recent },
    candidates: parseCandidates(source.candidates),
  };
}
function parseResults(values: unknown[]): MemberPruneReceipt['results'] {
  const results: MemberPruneReceipt['results'] = [];
  for (const raw of values) {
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
  return results;
}
function receipt(value: unknown): MemberPruneReceipt {
  const source = object(value);
  const counts = object(source?.counts);
  const previewId = string(source?.preview_id);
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
  const results = parseResults(source.results);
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
