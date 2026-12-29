import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { dirKeyForApiBase, profilePathsForApiBase } from './selfHostedProfile';

/**
 * Per-profile local metadata (`profiles/<dirKey>/profile-meta.json`, mode 0o600).
 *
 * Stored separately from `connections.json` v1 (exact-keys codec, ADR-0051 downgrade
 * safety) and `self-hosted-approvals.json` v2 (fail-closed origin-trust ledger).
 * Local sensitive metadata only — never sent as telemetry.
 */
export const PROFILE_META_VERSION = 1;
export const MAX_PROFILE_LABEL_LENGTH = 64;

const CONTROL_OR_BIDI_RE =
  /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

interface ProfileMetaFile {
  version: 1;
  label: string | null;
}

const cache = new Map<string, string | null>();

function profileMetaPath(origin: string): string | null {
  if (dirKeyForApiBase(origin) === '') return null;
  return path.join(path.dirname(profilePathsForApiBase(origin).metaFile), 'profile-meta.json');
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasExactKeys(record: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(record);
  return own.length === keys.length && keys.every((key) => Object.hasOwn(record, key));
}

/**
 * Sanitize an optional user-chosen local connection label.
 * Returns `undefined` for non-strings, `null` when blank after sanitization,
 * or the trimmed label capped at {@link MAX_PROFILE_LABEL_LENGTH} chars.
 */
export function sanitizeProfileLabel(raw: unknown): string | null | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw.replaceAll(CONTROL_OR_BIDI_RE, '').trim();
  if (cleaned.length === 0) return null;
  return cleaned.slice(0, MAX_PROFILE_LABEL_LENGTH);
}

/** Read a self-hosted profile's optional local label, returning null on missing/corrupt files. */
export function readProfileLabel(origin: string): string | null {
  if (cache.has(origin)) return cache.get(origin) ?? null;
  const dest = profileMetaPath(origin);
  if (dest === null) return null;
  try {
    const raw = fs.readFileSync(dest, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainRecord(parsed) || !hasExactKeys(parsed, ['version', 'label'])) {
      cache.set(origin, null);
      return null;
    }
    if (parsed.version !== PROFILE_META_VERSION) {
      cache.set(origin, null);
      return null;
    }
    const label = parsed.label === null ? null : (sanitizeProfileLabel(parsed.label) ?? null);
    cache.set(origin, label);
    return label;
  } catch {
    cache.set(origin, null);
    return null;
  }
}

/** Atomically persist a self-hosted profile's optional local label (mode 0o600). */
export function writeProfileLabel(origin: string, label: string | null): boolean {
  const dest = profileMetaPath(origin);
  if (dest === null) return false;
  const sanitized = label === null ? null : sanitizeProfileLabel(label);
  if (sanitized === undefined) return false;

  const payload: ProfileMetaFile = {
    version: PROFILE_META_VERSION,
    label: sanitized,
  };
  const tmp = `${dest}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(payload), { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, dest);
    cache.set(origin, sanitized);
    return true;
  } catch {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* best effort */
    }
    return false;
  }
}

export function clearProfileMetaCacheFor(origin: string): void {
  cache.delete(origin);
}

export function _resetProfileMetaCacheForTesting(): void {
  cache.clear();
}
