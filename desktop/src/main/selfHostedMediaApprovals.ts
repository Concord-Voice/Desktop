import { app } from 'electron';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export type ApprovedAddressTier = 'tier2' | 'public';

export interface MediaApprovalRecord {
  apiOrigin: string;
  mediaOrigin: string;
  approvedAt: string;
  tierAtApproval: ApprovedAddressTier;
}

interface MediaApprovalsFile {
  version: 1;
  approvals: MediaApprovalRecord[];
}

type ReadState = 'unread' | 'missing' | 'readable' | 'invalid' | 'unavailable';

const MAX_ORIGIN_LENGTH = 320;
const MAX_RECORDS = 256;
const MAX_TIMESTAMP_LENGTH = 64;

let cache: MediaApprovalRecord[] | null = null;
let readState: ReadState = 'unread';

function approvalsPath(): string {
  return path.join(app.getPath('userData'), 'self-hosted-media-approvals.json');
}

function isCanonicalHttpOrigin(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_ORIGIN_LENGTH) {
    return false;
  }
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === value;
  } catch {
    return false;
  }
}

function isCanonicalTimestamp(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_TIMESTAMP_LENGTH) {
    return false;
  }
  const parsed = new Date(value);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString() === value;
}

function isValidRecord(value: unknown): value is MediaApprovalRecord {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    isCanonicalHttpOrigin(record.apiOrigin) &&
    isCanonicalHttpOrigin(record.mediaOrigin) &&
    record.apiOrigin !== record.mediaOrigin &&
    isCanonicalTimestamp(record.approvedAt) &&
    (record.tierAtApproval === 'tier2' || record.tierAtApproval === 'public')
  );
}

function readMediaApprovalsFile(): MediaApprovalRecord[] {
  if (cache) return cache;

  let filePath: string;
  try {
    filePath = approvalsPath();
  } catch {
    readState = 'unavailable';
    cache = [];
    return cache;
  }

  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      readState = 'missing';
    } else {
      readState = 'unavailable';
    }
    cache = [];
    return cache;
  }
  // Windows userData privacy is provided by the inherited ACL. Node's mode bits there are
  // synthetic and cannot represent that ACL, so applying a POSIX group/world-bit policy would
  // reject grants the application itself just wrote. Keep the regular-file/symlink fence on all
  // platforms and enforce the mode policy only where it has the stated meaning.
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    (process.platform !== 'win32' && (stat.mode & 0o077) !== 0)
  ) {
    readState = 'invalid';
    cache = [];
    return cache;
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as MediaApprovalsFile;
    if (parsed?.version !== 1 || !Array.isArray(parsed.approvals)) throw new Error('shape');
    if (parsed.approvals.length > MAX_RECORDS || !parsed.approvals.every(isValidRecord)) {
      throw new Error('record');
    }
    readState = 'readable';
    cache = parsed.approvals;
  } catch {
    readState = 'invalid';
    cache = [];
  }
  return cache;
}

/**
 * Records a consented, distinct media endpoint for exactly one already-approved API origin.
 * This file is deliberately not consulted by API credential admission; callers must enforce
 * the native API-approval ceremony independently before recording a media pair.
 */
export function recordSelfHostedMediaApproval(
  apiOrigin: string,
  mediaOrigin: string,
  tierAtApproval: ApprovedAddressTier
): boolean {
  const record: MediaApprovalRecord = {
    apiOrigin,
    mediaOrigin,
    approvedAt: new Date().toISOString(),
    tierAtApproval,
  };
  if (!isValidRecord(record)) return false;

  const existing = readMediaApprovalsFile();
  // A missing file is normal before the first consent. Every other read defect must prevent
  // minting a new grant; replacing a corrupt file would turn an unsafe state into authority.
  if (readState !== 'missing' && readState !== 'readable') return false;
  if (existing.length >= MAX_RECORDS) return false;

  let destination: string;
  try {
    destination = approvalsPath();
  } catch {
    return false;
  }
  const temporary = `${destination}.${process.pid}.${randomUUID()}.tmp`;
  const next: MediaApprovalsFile = { version: 1, approvals: [...existing, record] };
  let temporaryCreated = false;
  try {
    fs.writeFileSync(temporary, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
    temporaryCreated = true;
    fs.renameSync(temporary, destination);
    cache = null;
    readState = 'unread';
    return findSelfHostedMediaApproval(apiOrigin, mediaOrigin)?.approvedAt === record.approvedAt;
  } catch {
    if (temporaryCreated) {
      try {
        fs.rmSync(temporary, { force: true });
      } catch {
        // Best-effort cleanup leaves no authority in memory.
      }
    }
    return false;
  }
}

/** The most recent consent for this exact API/media pair, or no grant. */
export function findSelfHostedMediaApproval(
  apiOrigin: string,
  mediaOrigin: string
): MediaApprovalRecord | undefined {
  if (!isCanonicalHttpOrigin(apiOrigin) || !isCanonicalHttpOrigin(mediaOrigin)) return undefined;
  const approvals = readMediaApprovalsFile();
  for (let index = approvals.length - 1; index >= 0; index -= 1) {
    const record = approvals[index];
    if (record.apiOrigin === apiOrigin && record.mediaOrigin === mediaOrigin) return record;
  }
  return undefined;
}

export function _resetMediaApprovalsCacheForTesting(): void {
  cache = null;
  readState = 'unread';
}
