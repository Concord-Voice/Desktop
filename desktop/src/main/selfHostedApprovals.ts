import { app } from 'electron';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface ApprovalRecord {
  origin: string;
  approvedAt: string;
  lastSeenAddress: string;
  tierAtApproval: 'tier2' | 'public';
  /** Canonical public service.id observed from /api/v1/service/descriptor, or null for legacy servers. */
  advertisedServiceId?: string | null;
  /** Last validated display name (untrusted display text only, never trust). */
  displayName?: string | null;
}

interface ApprovalsFile {
  version: 1 | 2;
  approvals: ApprovalRecord[];
}

// Root-level, NOT inside profiles/<sha256>/ — this file is the index of which profiles
// may exist. Path via the pinned userData root (ADR-0020); do not perturb the pin.
function approvalsPath(): string {
  return path.join(app.getPath('userData'), 'self-hosted-approvals.json');
}

let cache: ApprovalRecord[] | null = null;
/** The file is there, but the last read could not use it. */
let unusable = false;

/**
 * `scheme://host:port` for the longest host normalizeSelfHostedUrl will accept (RFC 1035
 * §2.3.4's 253) plus generous room for scheme and port. A record wider than any origin
 * this app can ever mint is corrupt or hand-written.
 */
const MAX_ORIGIN_LENGTH = 320;
/** One record per approval ceremony, and the ceremony is budget-rationed. */
const MAX_RECORDS = 256;
/** ISO-8601 and an IPv6 address are both far under this; it only bounds a hostile file. */
const MAX_FIELD_LENGTH = 128;
const MAX_DISPLAY_NAME_LENGTH = 64;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CONTROL_OR_BIDI_RE =
  /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;

function isBounded(v: unknown, max: number): v is string {
  return typeof v === 'string' && v.length <= max;
}

function isValidRecord(v: unknown): v is ApprovalRecord {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  if (!isBounded(r.origin, MAX_ORIGIN_LENGTH)) return false;
  try {
    // A malformed origin, or one that is not already canonical, invalidates the WHOLE file.
    const url = new URL(r.origin);
    if (url.origin !== r.origin) return false;
    // `new URL().origin` round-trips any SPECIAL scheme, so `ftp://x.example` survives the
    // canonicality check above. Only the two schemes normalizeSelfHostedUrl admits may
    // appear in a trust record.
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
  } catch {
    return false;
  }
  if (
    r.advertisedServiceId !== undefined &&
    r.advertisedServiceId !== null &&
    (typeof r.advertisedServiceId !== 'string' || !UUID_RE.test(r.advertisedServiceId))
  ) {
    return false;
  }
  if (
    r.displayName !== undefined &&
    r.displayName !== null &&
    (typeof r.displayName !== 'string' ||
      r.displayName.length === 0 ||
      r.displayName.length > MAX_DISPLAY_NAME_LENGTH ||
      CONTROL_OR_BIDI_RE.test(r.displayName))
  ) {
    return false;
  }
  return (
    isBounded(r.approvedAt, MAX_FIELD_LENGTH) &&
    isBounded(r.lastSeenAddress, MAX_FIELD_LENGTH) &&
    (r.tierAtApproval === 'tier2' || r.tierAtApproval === 'public')
  );
}

/** Parse once, cache. ANY failure yields the empty set — never a partial one. */
export function readApprovalsFile(): ApprovalRecord[] {
  if (cache) return cache;
  let raw: string;
  try {
    raw = fs.readFileSync(approvalsPath(), 'utf8'); // missing file is normal (first run)
  } catch (error) {
    unusable = (error as NodeJS.ErrnoException).code !== 'ENOENT';
    cache = [];
    return cache;
  }
  try {
    const parsed = JSON.parse(raw) as ApprovalsFile;
    if ((parsed?.version !== 1 && parsed?.version !== 2) || !Array.isArray(parsed.approvals)) {
      throw new Error('shape');
    }
    if (parsed.approvals.length > MAX_RECORDS) throw new Error('too many records');
    if (!parsed.approvals.every(isValidRecord)) throw new Error('record');
    cache = parsed.approvals;
    unusable = false;
  } catch {
    unusable = true;
    cache = []; // do not salvage valid-looking entries: partial recovery of a trust file is a trust bug
  }
  return cache;
}

/** Whether the empty set of `readApprovalsFile` means "cannot tell" instead of "none". */
export function areApprovalsUnusable(): boolean {
  readApprovalsFile();
  return unusable;
}

/** Atomic 0o600 write + re-read-verify. Returns false on any failure; leaves cache unchanged. */
export function appendApprovalRecord(record: ApprovalRecord): boolean {
  let approvals = readApprovalsFile();
  if (approvals.length >= MAX_RECORDS) {
    // Compact superseded entries per origin (keep latest in order) before refusing.
    const latestIndexByOrigin = new Map<string, number>();
    for (let i = 0; i < approvals.length; i++) {
      latestIndexByOrigin.set(approvals[i].origin, i);
    }
    approvals = approvals.filter((entry, idx) => latestIndexByOrigin.get(entry.origin) === idx);
    if (approvals.length >= MAX_RECORDS) {
      return false;
    }
  }
  const next: ApprovalsFile = { version: 2, approvals: [...approvals, record] };
  const dest = approvalsPath();
  const tmp = `${dest}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, dest); // same-directory atomic
    cache = null;
    const latest = findApprovalRecord(record.origin);
    return (
      latest?.approvedAt === record.approvedAt &&
      latest.tierAtApproval === record.tierAtApproval &&
      (latest.advertisedServiceId ?? null) === (record.advertisedServiceId ?? null)
    );
  } catch {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* best effort */
    }
    return false;
  }
}

/**
 * The MOST RECENT record for an origin, or undefined when it was never approved.
 * The file is append-only, so a re-approval taken at a stronger tier must win over
 * the earlier weaker one — searching from the front would pin the origin to its
 * first-ever consent forever.
 */
export function findApprovalRecord(origin: string): ApprovalRecord | undefined {
  const all = readApprovalsFile();
  for (let i = all.length - 1; i >= 0; i--) {
    if (all[i].origin === origin) return all[i];
  }
  return undefined;
}

/**
 * Atomically remove all approval records for `origin` (mode 0o600 temp+rename).
 * Clears the cache and re-reads to verify none remain.
 */
export function removeApprovalRecords(origin: string): boolean {
  const existing = readApprovalsFile();
  const remaining = existing.filter((record) => record.origin !== origin);
  if (remaining.length === existing.length) return true;
  const next: ApprovalsFile = { version: 2, approvals: remaining };
  const dest = approvalsPath();
  const tmp = `${dest}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, dest);
    cache = null;
    return findApprovalRecord(origin) === undefined;
  } catch {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* best effort */
    }
    return false;
  }
}

export function _resetApprovalsCacheForTesting(): void {
  cache = null;
}
