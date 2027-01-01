// Age-claim orchestrator (#1624, upgraded to age-claim/v2 & POST /api/v1/age/resync in Desktop#598).
//
// submitSignedAgeClaim builds, validates, and signs canonical age-claim/v2 with
// the device key (RSA-PSS / SHA-256 / saltLength 32), falling back once to v1 on
// HTTP 400 `malformed` for older pre-#61 self-hosted servers. submitAgeResync
// targets POST /api/v1/age/resync for SSO assurance resyncs with 429 Retry-After
// parsing. Raw birthdate/age never leaves this module.
import { evaluateAge, type AgeSignal } from './evaluateAge';
import { buildCanonicalBytes, validateAgeClaim, type AgeClaim } from './canonicalAgeClaim';
import {
  AGE_CLAIM_CANONICAL_V2_VERSION,
  buildAgeClaimCanonicalV2,
  type AgeAssuranceProvider,
  type AgeClaimConfidence,
  type AgeClaimKind,
  type AgeClaimObligationSource,
  type AgeClaimV2,
} from '../../../../shared/age/ageClaimCanonicalV2';
import type { ObligationLevel } from '../../../../shared/age';
import type { AgeClaimAssuranceMetadata } from '../../../../shared/sso';
import { e2eeService } from '../../e2ee/e2eeService';
import { apiFetch } from '../apiClient';
import { useUserStore } from '../../../stores/auth/userStore';

export type AgeClaimSuccess = {
  ok: true;
  validAge: boolean;
  nsfwAuth: boolean;
  changed?: boolean;
  claimSource?: AgeClaimKind;
  assuranceProvider?: AgeAssuranceProvider;
  assuredDate?: string;
  lastChange?: string;
  conflictFlag?: boolean;
  jurisdictionObligation?: ObligationLevel;
};

export type AgeClaimFailure = {
  ok: false;
  code: string;
  retryAfterSeconds?: number;
};

export type AgeClaimResult = AgeClaimSuccess | AgeClaimFailure;

export interface SubmitAgeClaimInput {
  signal: AgeSignal;
  jurisdictionObligation?: ObligationLevel;
  obligationSources?: readonly AgeClaimObligationSource[];
  confidence?: AgeClaimConfidence;
  conflictFlag?: boolean;
  assurance?: AgeClaimAssuranceMetadata;
}

export interface SubmitAgeResyncInput {
  signal: AgeSignal;
  assurance: AgeClaimAssuranceMetadata;
  jurisdictionObligation?: ObligationLevel;
  obligationSources?: readonly AgeClaimObligationSource[];
  confidence?: AgeClaimConfidence;
  conflictFlag?: boolean;
}

interface ServerClaimResponse {
  valid_age?: unknown;
  nsfw_auth?: unknown;
  jurisdiction_obligation?: unknown;
  last_change?: unknown;
  claim_source?: unknown;
  assurance_provider?: unknown;
  conflict_flag?: unknown;
  changed?: unknown;
}

const CLIENT_VERSION_CHARSET = /[^0-9A-Za-z.+-]/g;

function getCurrentUserId(): string | null {
  return useUserStore.getState().user?.id ?? null;
}

async function getClientVersion(): Promise<string> {
  let raw = '';
  try {
    raw = await globalThis.electron.getVersion();
  } catch {
    raw = '';
  }
  const clean = raw.replace(CLIENT_VERSION_CHARSET, '').slice(0, 32);
  return clean.length > 0 ? clean : '0.0.0';
}

function generateNonceHex(): string {
  const nonceBytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(nonceBytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function toClaimUtcTimestamp(date: Date): string {
  return date.toISOString().replace(/\.\d+Z$/, 'Z');
}

function normalizeClaimTimestamp(raw: string): string {
  const trimmed = raw.trim();
  const msStripped = trimmed.replace(/\.\d+Z$/, 'Z');
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(msStripped)) {
    return msStripped;
  }
  const parsed = Date.parse(trimmed);
  if (!Number.isNaN(parsed)) {
    return toClaimUtcTimestamp(new Date(parsed));
  }
  return trimmed;
}

function normalizeSources(
  sources: readonly AgeClaimObligationSource[] | undefined,
  hasAssurance: boolean
): AgeClaimObligationSource[] {
  const fallback: AgeClaimObligationSource = hasAssurance ? 'sso' : 'client';
  if (!sources || sources.length === 0) {
    return [fallback];
  }
  const unique = Array.from(new Set(sources));
  unique.sort((a, b) => (a < b ? -1 : Number(a > b)));
  return unique;
}

async function fetchCurrentKeyVersion(userId: string): Promise<number> {
  const res = await apiFetch(`/api/v1/users/${userId}/public-key`);
  if (!res.ok) {
    throw new Error('age-claim: key-version fetch failed');
  }
  const data = (await res.json()) as { key_version?: number };
  if (typeof data.key_version !== 'number' || !Number.isInteger(data.key_version)) {
    throw new TypeError('age-claim: malformed key-version response');
  }
  return data.key_version;
}

async function extractErrorCode(res: Response): Promise<string> {
  try {
    const data = (await res.json()) as { error_code?: string };
    return typeof data.error_code === 'string' && data.error_code.length > 0
      ? data.error_code
      : 'unavailable';
  } catch {
    return 'unavailable';
  }
}

const MAX_RETRY_AFTER_SECONDS = 7 * 86_400;

function parseRetryAfterSeconds(header: string | null): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isFinite(seconds) && seconds >= 0
      ? Math.min(seconds, MAX_RETRY_AFTER_SECONDS)
      : undefined;
  }
  const targetMs = Date.parse(trimmed);
  if (Number.isNaN(targetMs)) return undefined;
  const delta = Math.ceil((targetMs - Date.now()) / 1000);
  return delta > 0 ? Math.min(delta, MAX_RETRY_AFTER_SECONDS) : 0;
}

async function readClaimJson(res: Response): Promise<ServerClaimResponse | null> {
  let text = '';
  try {
    text = await res.text();
  } catch {
    return null;
  }
  if (text.trim().length === 0) return null;
  try {
    return JSON.parse(text) as ServerClaimResponse;
  } catch {
    return null;
  }
}

function normalizeClaimSource(value: unknown): AgeClaimKind | undefined {
  return value === 'assurance' || value === 'attestation' ? value : undefined;
}

function normalizeAssuranceProvider(value: unknown): AgeAssuranceProvider | undefined {
  return value === 'apple' || value === 'google' ? value : undefined;
}

function normalizeObligationLevel(value: unknown): ObligationLevel | undefined {
  return value === 0 || value === 1 || value === 2 ? value : undefined;
}

async function parseClaimSuccess(
  res: Response,
  fallbackValidAge: boolean,
  fallbackNsfwAuth: boolean,
  fallbackAssuredDate?: string
): Promise<AgeClaimSuccess> {
  const base: AgeClaimSuccess = {
    ok: true,
    validAge: fallbackValidAge,
    nsfwAuth: fallbackNsfwAuth,
    ...(fallbackAssuredDate ? { assuredDate: fallbackAssuredDate } : {}),
  };
  const data = await readClaimJson(res);
  if (!data) return base;

  const claimSource = normalizeClaimSource(data.claim_source);
  const assuranceProvider = normalizeAssuranceProvider(data.assurance_provider);
  const jurisdictionObligation = normalizeObligationLevel(data.jurisdiction_obligation);

  const result: AgeClaimSuccess = {
    ok: true,
    validAge: typeof data.valid_age === 'boolean' ? data.valid_age : fallbackValidAge,
    nsfwAuth: typeof data.nsfw_auth === 'boolean' ? data.nsfw_auth : fallbackNsfwAuth,
  };
  if (typeof data.changed === 'boolean') result.changed = data.changed;
  if (claimSource !== undefined) result.claimSource = claimSource;
  if (assuranceProvider !== undefined) result.assuranceProvider = assuranceProvider;
  if (fallbackAssuredDate) result.assuredDate = fallbackAssuredDate;
  if (typeof data.last_change === 'string') result.lastChange = data.last_change;
  if (typeof data.conflict_flag === 'boolean') result.conflictFlag = data.conflict_flag;
  if (jurisdictionObligation !== undefined) result.jurisdictionObligation = jurisdictionObligation;
  return result;
}

function buildV2Claim(
  input: SubmitAgeClaimInput,
  userId: string,
  validAge: boolean,
  nsfwAuth: boolean,
  keyVersion: number,
  clientVersion: string,
  now: Date
): AgeClaimV2 {
  const hasAssurance = input.assurance !== undefined;
  return {
    canonicalVersion: AGE_CLAIM_CANONICAL_V2_VERSION,
    userId: userId.toLowerCase(),
    validAge,
    nsfwAuth,
    jurisdictionObligation: input.jurisdictionObligation ?? 0,
    obligationSources: normalizeSources(input.obligationSources, hasAssurance),
    confidence: input.confidence ?? 'medium',
    conflictFlag: input.conflictFlag ?? false,
    claimKind: hasAssurance ? 'assurance' : 'attestation',
    assuranceProvider: input.assurance ? input.assurance.provider : '',
    assuredDate: input.assurance ? normalizeClaimTimestamp(input.assurance.assuredDate) : '',
    assuranceSubHash: input.assurance ? input.assurance.subHash : '',
    attestationDate: hasAssurance ? '' : toClaimUtcTimestamp(now),
    nonce: generateNonceHex(),
    timestamp: Math.floor(now.getTime() / 1000),
    keyVersion,
    clientVersion,
  };
}

async function submitV1Fallback(
  input: SubmitAgeClaimInput,
  userId: string,
  validAge: boolean,
  nsfwAuth: boolean,
  keyVersion: number,
  clientVersion: string,
  now: Date
): Promise<AgeClaimResult> {
  const claim: AgeClaim = {
    canonicalVersion: 1,
    userId: userId.toLowerCase(),
    validAge,
    nsfwAuth,
    jurisdictionObligation: input.jurisdictionObligation ?? 0,
    nonce: generateNonceHex(),
    timestamp: Math.floor(now.getTime() / 1000),
    keyVersion,
    clientVersion,
  };
  try {
    validateAgeClaim(claim);
  } catch {
    return { ok: false, code: 'malformed' };
  }
  let signatureB64: string;
  try {
    signatureB64 = await e2eeService.signAgeClaim(buildCanonicalBytes(claim));
  } catch {
    return { ok: false, code: 'unavailable' };
  }

  const body: Record<string, unknown> = {
    canonical_version: claim.canonicalVersion,
    valid_age: claim.validAge,
    nsfw_auth: claim.nsfwAuth,
    jurisdiction_obligation: claim.jurisdictionObligation,
    nonce: claim.nonce,
    timestamp: claim.timestamp,
    key_version: claim.keyVersion,
    client_version: claim.clientVersion,
    signature: signatureB64,
  };
  if (input.assurance) {
    body.assurance = {
      provider: input.assurance.provider,
      assured_date: input.assurance.assuredDate,
      sub_hash: input.assurance.subHash,
      ...(input.assurance.parentalSupervision !== undefined
        ? { parental_supervision: input.assurance.parentalSupervision }
        : {}),
    };
  }

  let res: Response;
  try {
    res = await apiFetch('/api/v1/age/claim', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    return { ok: false, code: 'unavailable' };
  }
  if (res.ok) {
    return parseClaimSuccess(res, validAge, nsfwAuth, input.assurance?.assuredDate);
  }
  const code = await extractErrorCode(res);
  if (res.status === 429) {
    return {
      ok: false,
      code,
      retryAfterSeconds: parseRetryAfterSeconds(res.headers.get('Retry-After')),
    };
  }
  return { ok: false, code };
}

async function sendSignedV2Claim(
  endpoint: '/api/v1/age/claim' | '/api/v1/age/resync',
  method: 'PUT' | 'POST',
  input: SubmitAgeClaimInput,
  allowV1Fallback: boolean
): Promise<AgeClaimResult> {
  const userId = getCurrentUserId();
  if (!userId || !e2eeService.isInitialized) {
    return { ok: false, code: 'unavailable' };
  }

  const now = new Date();
  const { validAge, nsfwAuth } = evaluateAge(input.signal, now);

  let keyVersion: number;
  try {
    keyVersion = await fetchCurrentKeyVersion(userId);
  } catch {
    return { ok: false, code: 'unavailable' };
  }

  const clientVersion = await getClientVersion();
  const claim = buildV2Claim(input, userId, validAge, nsfwAuth, keyVersion, clientVersion, now);

  let canonical: string;
  try {
    canonical = buildAgeClaimCanonicalV2(claim);
  } catch {
    return { ok: false, code: 'malformed' };
  }

  let signatureB64: string;
  try {
    signatureB64 = await e2eeService.signAgeClaim(new TextEncoder().encode(canonical));
  } catch {
    return { ok: false, code: 'unavailable' };
  }

  const body: Record<string, unknown> = {
    canonical_version: claim.canonicalVersion,
    valid_age: claim.validAge,
    nsfw_auth: claim.nsfwAuth,
    jurisdiction_obligation: claim.jurisdictionObligation,
    obligation_sources: claim.obligationSources,
    confidence: claim.confidence,
    conflict_flag: claim.conflictFlag,
    claim_kind: claim.claimKind,
    assurance_provider: claim.assuranceProvider,
    assured_date: claim.assuredDate,
    assurance_sub_hash: claim.assuranceSubHash,
    attestation_date: claim.attestationDate,
    nonce: claim.nonce,
    timestamp: claim.timestamp,
    key_version: claim.keyVersion,
    client_version: claim.clientVersion,
    signature: signatureB64,
  };

  let res: Response;
  try {
    res = await apiFetch(endpoint, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    return { ok: false, code: 'unavailable' };
  }

  if (res.ok) {
    return parseClaimSuccess(res, validAge, nsfwAuth, claim.assuredDate || undefined);
  }

  if (res.status === 429) {
    const retryAfterSeconds = parseRetryAfterSeconds(res.headers.get('Retry-After'));
    return {
      ok: false,
      code: 'rate_limited',
      ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
    };
  }

  const code = await extractErrorCode(res);
  if (allowV1Fallback && res.status === 400 && code === 'malformed') {
    return submitV1Fallback(input, userId, validAge, nsfwAuth, keyVersion, clientVersion, now);
  }
  return { ok: false, code };
}

export async function submitSignedAgeClaim(input: SubmitAgeClaimInput): Promise<AgeClaimResult> {
  return sendSignedV2Claim('/api/v1/age/claim', 'PUT', input, true);
}

export async function submitAgeResync(input: SubmitAgeResyncInput): Promise<AgeClaimResult> {
  return sendSignedV2Claim('/api/v1/age/resync', 'POST', input, false);
}
