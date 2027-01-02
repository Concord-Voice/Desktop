// Pure, import-free bounded connection descriptor vault codec (Desktop#91).
// Stores ONLY non-secret self-hosted connection descriptors — never passwords,
// refresh tokens, cookies, access tokens, endpoint approvals, or machine identities.
import type { ConnectionCatalogEntry } from './connectionCatalog';

export const CONNECTION_VAULT_SCHEMA_VERSION = 1 as const;
export const CONNECTION_VAULT_MAX_ENTRIES = 64;
export const CONNECTION_VAULT_TOMBSTONE_RESERVE = 8;
export const CONNECTION_VAULT_BUCKETS = [4096, 16384, 65536, 131072] as const;
export const CONNECTION_VAULT_MAX_LABEL_LEN = 64;
export const CONNECTION_VAULT_MAX_DISPLAY_NAME_LEN = 128;
export const CONNECTION_VAULT_MAX_USERNAME_LEN = 128;

export type ConnectionVaultAuthMethod = 'password' | 'cvnet-oidc' | 'sso';

export interface ConnectionVaultAccountRef {
  readonly username?: string;
  readonly authMethod?: ConnectionVaultAuthMethod;
}

export interface ConnectionVaultDescriptor {
  readonly origin: string;
  readonly displayName: string | null;
  readonly label: string | null;
  readonly accountRef: ConnectionVaultAccountRef | null;
  readonly addedAt: string | null;
  readonly updatedAt: string;
  readonly deletedAt?: string;
}

export interface ConnectionVaultDocumentV1 {
  readonly schemaVersion: 1;
  readonly ownerUserId: string;
  readonly ownerServiceUuid: string;
  readonly revision: number;
  readonly updatedAt: string;
  readonly entries: readonly ConnectionVaultDescriptor[];
}

export class ConnectionVaultOversizeError extends Error {
  constructor(message = 'Connection vault exceeds maximum padded size (128 KiB)') {
    super(message);
    this.name = 'ConnectionVaultOversizeError';
  }
}

export class ConnectionVaultValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConnectionVaultValidationError';
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const CONTROL_OR_BIDI_RE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

const DOC_ALLOWED_KEYS = new Set([
  'schemaVersion',
  'ownerUserId',
  'ownerServiceUuid',
  'revision',
  'updatedAt',
  'entries',
]);
const ENTRY_ALLOWED_KEYS = new Set([
  'origin',
  'displayName',
  'label',
  'accountRef',
  'addedAt',
  'updatedAt',
  'deletedAt',
]);
const ACCOUNT_REF_ALLOWED_KEYS = new Set(['username', 'authMethod']);
const VALID_AUTH_METHODS = new Set<string>(['password', 'cvnet-oidc', 'sso']);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasOnlyAllowedKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  return Object.keys(obj).every((key) => allowed.has(key));
}

function isValidUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

function isValidIsoTimestamp(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && !Number.isNaN(Date.parse(value));
}

function isValidOptionalText(value: unknown, maxLen: number): value is string | null {
  if (value === null) return true;
  if (typeof value !== 'string') return false;
  if (value.length === 0 || value.length > maxLen) return false;
  return !CONTROL_OR_BIDI_RE.test(value);
}

export function normalizeVaultOrigin(raw: string): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 512) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.username !== '' || parsed.password !== '') return null;
  if (parsed.search !== '' || parsed.hash !== '') return null;
  if (parsed.pathname !== '/' && parsed.pathname !== '') return null;
  if (parsed.protocol === 'https:') return parsed.origin;
  if (parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname)) return parsed.origin;
  return null;
}

function parseAccountRef(value: unknown): ConnectionVaultAccountRef | null {
  if (value === null || value === undefined) return null;
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, ACCOUNT_REF_ALLOWED_KEYS)) {
    throw new ConnectionVaultValidationError('Invalid account reference');
  }
  const ref: { username?: string; authMethod?: ConnectionVaultAuthMethod } = {};
  if (value.username !== undefined) {
    if (
      typeof value.username !== 'string' ||
      value.username.length === 0 ||
      value.username.length > CONNECTION_VAULT_MAX_USERNAME_LEN ||
      CONTROL_OR_BIDI_RE.test(value.username)
    ) {
      throw new ConnectionVaultValidationError('Invalid account reference username');
    }
    ref.username = value.username;
  }
  if (value.authMethod !== undefined) {
    if (typeof value.authMethod !== 'string' || !VALID_AUTH_METHODS.has(value.authMethod)) {
      throw new ConnectionVaultValidationError('Invalid account reference auth method');
    }
    ref.authMethod = value.authMethod as ConnectionVaultAuthMethod;
  }
  return ref;
}

function parseVaultEntry(value: unknown): ConnectionVaultDescriptor {
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, ENTRY_ALLOWED_KEYS)) {
    throw new ConnectionVaultValidationError('Invalid vault descriptor entry');
  }
  const origin = normalizeVaultOrigin(value.origin as string);
  if (!origin) {
    throw new ConnectionVaultValidationError('Invalid descriptor origin');
  }
  if (!isValidOptionalText(value.displayName ?? null, CONNECTION_VAULT_MAX_DISPLAY_NAME_LEN)) {
    throw new ConnectionVaultValidationError('Invalid descriptor display name');
  }
  if (!isValidOptionalText(value.label ?? null, CONNECTION_VAULT_MAX_LABEL_LEN)) {
    throw new ConnectionVaultValidationError('Invalid descriptor label');
  }
  const addedAt = value.addedAt ?? null;
  if (addedAt !== null && !isValidIsoTimestamp(addedAt)) {
    throw new ConnectionVaultValidationError('Invalid descriptor addedAt');
  }
  if (!isValidIsoTimestamp(value.updatedAt)) {
    throw new ConnectionVaultValidationError('Invalid descriptor updatedAt');
  }
  const entry: {
    origin: string;
    displayName: string | null;
    label: string | null;
    accountRef: ConnectionVaultAccountRef | null;
    addedAt: string | null;
    updatedAt: string;
    deletedAt?: string;
  } = {
    origin,
    displayName: (value.displayName ?? null) as string | null,
    label: (value.label ?? null) as string | null,
    accountRef: parseAccountRef(value.accountRef),
    addedAt: addedAt as string | null,
    updatedAt: value.updatedAt,
  };
  if (value.deletedAt !== undefined) {
    if (!isValidIsoTimestamp(value.deletedAt)) {
      throw new ConnectionVaultValidationError('Invalid descriptor deletedAt');
    }
    entry.deletedAt = value.deletedAt;
  }
  return entry;
}

function parseVaultEntries(rawEntries: unknown): ConnectionVaultDescriptor[] {
  if (!Array.isArray(rawEntries) || rawEntries.length > CONNECTION_VAULT_MAX_ENTRIES) {
    throw new ConnectionVaultValidationError('Invalid connection vault entries');
  }
  const seen = new Set<string>();
  return rawEntries.map((item) => {
    const parsed = parseVaultEntry(item);
    if (seen.has(parsed.origin)) {
      throw new ConnectionVaultValidationError('Duplicate origin in connection vault');
    }
    seen.add(parsed.origin);
    return parsed;
  });
}

function sanitizeOptionalText(value: string | null | undefined, maxLen: number): string | null {
  if (!value || value.length > maxLen || CONTROL_OR_BIDI_RE.test(value)) return null;
  return value;
}

export function validateVaultDocument(
  raw: unknown,
  expectedOwner?: { readonly userId: string; readonly serviceUuid: string }
): ConnectionVaultDocumentV1 {
  if (!isPlainRecord(raw) || !hasOnlyAllowedKeys(raw, DOC_ALLOWED_KEYS)) {
    throw new ConnectionVaultValidationError('Invalid connection vault document');
  }
  if (raw.schemaVersion !== CONNECTION_VAULT_SCHEMA_VERSION) {
    throw new ConnectionVaultValidationError('Unsupported connection vault schema version');
  }
  if (!isValidUuid(raw.ownerUserId) || !isValidUuid(raw.ownerServiceUuid)) {
    throw new ConnectionVaultValidationError('Invalid connection vault owner');
  }
  if (
    expectedOwner &&
    (raw.ownerUserId !== expectedOwner.userId || raw.ownerServiceUuid !== expectedOwner.serviceUuid)
  ) {
    throw new ConnectionVaultValidationError('Connection vault owner mismatch');
  }
  if (typeof raw.revision !== 'number' || !Number.isSafeInteger(raw.revision) || raw.revision < 0) {
    throw new ConnectionVaultValidationError('Invalid connection vault revision');
  }
  if (!isValidIsoTimestamp(raw.updatedAt)) {
    throw new ConnectionVaultValidationError('Invalid connection vault timestamp');
  }
  const entries = parseVaultEntries(raw.entries);
  return {
    schemaVersion: 1,
    ownerUserId: raw.ownerUserId,
    ownerServiceUuid: raw.ownerServiceUuid,
    revision: raw.revision,
    updatedAt: raw.updatedAt,
    entries,
  };
}

export function selectVaultBucketSize(totalBytes: number): number {
  for (const bucket of CONNECTION_VAULT_BUCKETS) {
    if (totalBytes <= bucket) return bucket;
  }
  throw new ConnectionVaultOversizeError();
}

export function padVaultPlaintext(doc: ConnectionVaultDocumentV1): Uint8Array {
  const validated = validateVaultDocument(doc);
  const payload = new TextEncoder().encode(JSON.stringify(validated));
  const totalBytes = 4 + payload.length;
  const bucketSize = selectVaultBucketSize(totalBytes);
  const out = new Uint8Array(bucketSize);
  const view = new DataView(out.buffer);
  view.setUint32(0, payload.length, false);
  out.set(payload, 4);
  return out;
}

export function unpadAndParseVaultPlaintext(
  bytes: Uint8Array,
  expectedOwner: { readonly userId: string; readonly serviceUuid: string }
): ConnectionVaultDocumentV1 {
  if (!(bytes instanceof Uint8Array)) {
    throw new ConnectionVaultValidationError('Invalid vault plaintext buffer');
  }
  if (!(CONNECTION_VAULT_BUCKETS as readonly number[]).includes(bytes.length)) {
    throw new ConnectionVaultValidationError('Invalid vault bucket size');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const payloadLen = view.getUint32(0, false);
  if (payloadLen === 0 || 4 + payloadLen > bytes.length) {
    throw new ConnectionVaultValidationError('Invalid vault payload length');
  }
  for (let i = 4 + payloadLen; i < bytes.length; i++) {
    if (bytes[i] !== 0) {
      throw new ConnectionVaultValidationError('Invalid vault padding bytes');
    }
  }
  let parsed: unknown;
  try {
    const json = new TextDecoder('utf-8', { fatal: true }).decode(
      bytes.subarray(4, 4 + payloadLen)
    );
    parsed = JSON.parse(json);
  } catch {
    throw new ConnectionVaultValidationError('Malformed vault JSON payload');
  }
  return validateVaultDocument(parsed, expectedOwner);
}

/**
 * Project ONLY non-secret self-hosted connection descriptors from the local
 * catalog. Never includes the SaaS entry, live session tokens, approvals, or
 * machine identities.
 */
export function buildVaultDescriptorsFromCatalog(
  entries: readonly ConnectionCatalogEntry[],
  fallbackIso: string
): ConnectionVaultDescriptor[] {
  const out: ConnectionVaultDescriptor[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (entry.kind !== 'selfhost') continue;
    const origin = normalizeVaultOrigin(entry.origin);
    if (!origin || seen.has(origin)) continue;
    seen.add(origin);
    const addedAt = entry.addedAt && isValidIsoTimestamp(entry.addedAt) ? entry.addedAt : null;
    out.push({
      origin,
      displayName: sanitizeOptionalText(entry.displayName, CONNECTION_VAULT_MAX_DISPLAY_NAME_LEN),
      label: sanitizeOptionalText(entry.label, CONNECTION_VAULT_MAX_LABEL_LEN),
      accountRef: null,
      addedAt,
      updatedAt: addedAt ?? fallbackIso,
    });
    if (out.length >= CONNECTION_VAULT_MAX_ENTRIES) break;
  }
  return out;
}

function entryTimestamp(entry: ConnectionVaultDescriptor): number {
  const deleted = entry.deletedAt ? Date.parse(entry.deletedAt) : -Infinity;
  const updated = Date.parse(entry.updatedAt);
  return Math.max(Number.isNaN(deleted) ? -Infinity : deleted, Number.isNaN(updated) ? 0 : updated);
}

/**
 * Deterministic conflict-safe snapshot merge keyed by normalized origin.
 * Newer `updatedAt`/`deletedAt` wins; ties prefer remote tombstones or remote metadata.
 */
export function mergeVaultSnapshots(
  localEntries: readonly ConnectionVaultDescriptor[],
  remoteEntries: readonly ConnectionVaultDescriptor[]
): ConnectionVaultDescriptor[] {
  const merged = new Map<string, ConnectionVaultDescriptor>();
  for (const entry of remoteEntries) {
    merged.set(entry.origin, entry);
  }
  for (const local of localEntries) {
    const existing = merged.get(local.origin);
    if (!existing) {
      merged.set(local.origin, local);
      continue;
    }
    if (entryTimestamp(local) > entryTimestamp(existing)) {
      merged.set(local.origin, local);
    }
  }
  const all = [...merged.values()].sort((a, b) => entryTimestamp(b) - entryTimestamp(a));
  const tombstones = all
    .filter((e) => Boolean(e.deletedAt))
    .slice(0, CONNECTION_VAULT_TOMBSTONE_RESERVE);
  const live = all
    .filter((e) => !e.deletedAt)
    .slice(0, CONNECTION_VAULT_MAX_ENTRIES - tombstones.length);
  return [...live, ...tombstones];
}
