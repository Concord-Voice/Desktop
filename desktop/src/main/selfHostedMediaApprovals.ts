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
const MAX_FILE_BYTES = 256 * 1024;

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

function emptyApprovals(state: Exclude<ReadState, 'unread' | 'readable'>): MediaApprovalRecord[] {
  readState = state;
  cache = [];
  return cache;
}

function openFlags(): number {
  let flags = fs.constants.O_RDONLY;
  if (process.platform !== 'win32') {
    // O_NOFOLLOW rejects a symlink at open time; O_NONBLOCK makes an accidental FIFO harmless.
    if (typeof fs.constants.O_NOFOLLOW === 'number') flags |= fs.constants.O_NOFOLLOW;
    if (typeof fs.constants.O_NONBLOCK === 'number') flags |= fs.constants.O_NONBLOCK;
  }
  return flags;
}

/** Validates the opened descriptor, plus the Windows path→descriptor identity fence. */
function hasSafeApprovalDescriptor(filePath: string, descriptor: number): boolean {
  const descriptorStat = fs.fstatSync(descriptor);
  if (
    !descriptorStat.isFile() ||
    descriptorStat.isSymbolicLink() ||
    descriptorStat.size > MAX_FILE_BYTES ||
    (process.platform !== 'win32' && (descriptorStat.mode & 0o077) !== 0)
  ) {
    return false;
  }
  if (process.platform !== 'win32') return true;

  // Windows cannot enforce POSIX modes. The path must still name the descriptor we opened, so a
  // symlink/replacement cannot turn the path check into authority for another file.
  const pathStat = fs.lstatSync(filePath);
  return (
    pathStat.isFile() &&
    !pathStat.isSymbolicLink() &&
    pathStat.dev === descriptorStat.dev &&
    pathStat.ino === descriptorStat.ino
  );
}

function readMediaApprovalsFile(): MediaApprovalRecord[] {
  if (cache) return cache;

  let filePath: string;
  try {
    filePath = approvalsPath();
  } catch {
    return emptyApprovals('unavailable');
  }

  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(filePath, openFlags());
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return emptyApprovals('missing');
    }
    // POSIX O_NOFOLLOW reports a symlink as ELOOP. Other open failures are availability errors.
    return emptyApprovals(
      (error as NodeJS.ErrnoException).code === 'ELOOP' ? 'invalid' : 'unavailable'
    );
  }

  try {
    if (!hasSafeApprovalDescriptor(filePath, descriptor)) return emptyApprovals('invalid');

    const parsed = JSON.parse(fs.readFileSync(descriptor, 'utf8')) as MediaApprovalsFile;
    if (parsed?.version !== 1 || !Array.isArray(parsed.approvals)) throw new Error('shape');
    if (parsed.approvals.length > MAX_RECORDS || !parsed.approvals.every(isValidRecord)) {
      throw new Error('record');
    }
    readState = 'readable';
    cache = parsed.approvals;
  } catch {
    return emptyApprovals('invalid');
  } finally {
    try {
      fs.closeSync(descriptor);
    } catch {
      // The descriptor has already been read; a close failure cannot mint an in-memory grant.
    }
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
