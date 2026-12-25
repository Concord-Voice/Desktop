import { createHash, createPublicKey, timingSafeEqual, verify as cryptoVerify } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { LINUX_UPDATE_PUBLIC_KEY_PEM } from './linuxUpdatePublicKey';

/** Ed25519 / RFC 8032 detached signatures are exactly 64 bytes. */
const ED25519_SIGNATURE_BYTES = 64;
/** Maximum accepted size for a `.sig.json` manifest envelope. */
const MAX_MANIFEST_ENVELOPE_BYTES = 16_384;
const SUPPORTED_MANIFEST_SCHEMA_VERSION = 1;
const CANONICAL_BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

const ENVELOPE_KEYS = new Set(['schemaVersion', 'payload', 'signature']);
const PAYLOAD_KEYS = new Set(['name', 'version', 'type', 'arch', 'sha512']);

export type LinuxPackageType = 'appimage' | 'deb' | 'rpm';
export type LinuxPackageArch = 'x64' | 'arm64';

export interface LinuxArtifactExpectation {
  expectedName: string;
  expectedVersion: string;
  expectedType: LinuxPackageType;
  expectedArch?: LinuxPackageArch;
}

/**
 * Minimal structural shape of the Electron `net.fetch` response this module
 * consumes. Kept structural (no `electron` import) so the module is pure and
 * unit-testable; the production caller passes the real `net.fetch`.
 */
export interface SigFetchResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly headers?: { get(name: string): string | null };
  readonly body?: {
    getReader(): {
      read(): Promise<{ done: boolean; value?: Uint8Array }>;
      cancel(): Promise<void>;
      releaseLock(): void;
    };
  } | null;
  arrayBuffer(): Promise<ArrayBuffer>;
}
export type SigFetch = (url: string, options?: { cache?: 'no-store' }) => Promise<SigFetchResponse>;

/**
 * Result of a Linux update-artifact manifest verification.
 *
 * `verified: false` ALWAYS refuses the install (fail-closed). `kind`
 * distinguishes the failure for USER MESSAGING ONLY — it never affects the
 * install decision (the install boundary is identical for both kinds):
 *   - `tampered`    — signature verification failed, bound manifest metadata
 *                     mismatched, or the artifact digest mismatched.
 *   - `unavailable` — the manifest envelope could not be fetched, read, or
 *                     parsed (non-2xx / IO / network / schema error).
 */
export type LinuxVerifyResult =
  { verified: true } | { verified: false; reason: string; kind: 'tampered' | 'unavailable' };

interface ParsedEnvelope {
  payloadBytes: Buffer;
  sigBytes: Buffer;
}

interface SignedLinuxManifestPayload {
  name: string;
  version: string;
  type: string;
  arch: string;
  sha512: string;
}

function hasExactKeys(obj: Record<string, unknown>, expected: ReadonlySet<string>): boolean {
  const keys = Object.keys(obj);
  if (keys.length !== expected.size) return false;
  return keys.every((k) => expected.has(k));
}

function decodeCanonicalBase64(value: unknown): Buffer | null {
  if (typeof value !== 'string' || value.length === 0 || !CANONICAL_BASE64_RE.test(value)) {
    return null;
  }
  const buf = Buffer.from(value, 'base64');
  if (buf.toString('base64') !== value) return null;
  return buf;
}

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

function skipJsonString(text: string, quoteIdx: number): number {
  let i = quoteIdx + 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '"') return i;
    i += 1;
  }
  return text.length;
}

const TOP_LEVEL_KEY_RE = /"(?:\\.|[^"\\])*"\s*:/y;

function matchTopLevelKey(
  jsonText: string,
  index: number
): { key: string; nextIndex: number } | null {
  TOP_LEVEL_KEY_RE.lastIndex = index;
  const match = TOP_LEVEL_KEY_RE.exec(jsonText);
  if (!match) return null;
  const keyToken = match[0].slice(0, match[0].lastIndexOf('"') + 1);
  return { key: JSON.parse(keyToken) as string, nextIndex: TOP_LEVEL_KEY_RE.lastIndex };
}

function recordOrSkipString(
  jsonText: string,
  index: number,
  depth: number,
  seen: Set<string>
): number | 'duplicate' {
  if (depth === 1) {
    const matched = matchTopLevelKey(jsonText, index);
    if (matched) {
      if (seen.has(matched.key)) return 'duplicate';
      seen.add(matched.key);
      return matched.nextIndex;
    }
  }
  return skipJsonString(jsonText, index) + 1;
}

function hasTopLevelDuplicateKeys(jsonText: string): boolean {
  const seen = new Set<string>();
  let depth = 0;
  let i = 0;
  while (i < jsonText.length) {
    const ch = jsonText[i];
    if (ch === '"') {
      const next = recordOrSkipString(jsonText, i, depth, seen);
      if (next === 'duplicate') return true;
      i = next;
      continue;
    }
    if (ch === '{' || ch === '[') depth += 1;
    else if (ch === '}' || ch === ']') depth -= 1;
    i += 1;
  }
  return false;
}

function parseEnvelope(rawBytes: Buffer): ParsedEnvelope | string {
  let text: string;
  let parsed: unknown;
  try {
    text = UTF8_DECODER.decode(rawBytes);
    if (hasTopLevelDuplicateKeys(text)) {
      return 'manifest envelope has duplicate JSON keys';
    }
    parsed = JSON.parse(text);
  } catch {
    return 'manifest envelope is not valid JSON';
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return 'manifest envelope must be a JSON object';
  }
  const record = parsed as Record<string, unknown>;
  if (!hasExactKeys(record, ENVELOPE_KEYS)) {
    return 'manifest envelope has unexpected keys';
  }
  if (
    typeof record.schemaVersion !== 'number' ||
    !Number.isInteger(record.schemaVersion) ||
    record.schemaVersion !== SUPPORTED_MANIFEST_SCHEMA_VERSION
  ) {
    return 'manifest envelope has unsupported schemaVersion';
  }
  const payloadBytes = decodeCanonicalBase64(record.payload);
  if (!payloadBytes || payloadBytes.length === 0) {
    return 'manifest envelope payload is not canonical base64';
  }
  const sigBytes = decodeCanonicalBase64(record.signature);
  if (!sigBytes || sigBytes.length !== ED25519_SIGNATURE_BYTES) {
    return `signature wrong length: ${sigBytes?.length ?? -1} (expected ${ED25519_SIGNATURE_BYTES})`;
  }
  return { payloadBytes, sigBytes };
}

function parseVerifiedPayload(payloadBytes: Buffer): SignedLinuxManifestPayload | string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payloadBytes.toString('utf-8'));
  } catch {
    return 'manifest payload is not valid JSON';
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return 'manifest payload must be a JSON object';
  }
  const record = parsed as Record<string, unknown>;
  if (!hasExactKeys(record, PAYLOAD_KEYS)) {
    return 'manifest payload has unexpected keys';
  }
  const { name, version, type, arch, sha512 } = record;
  if (
    typeof name !== 'string' ||
    !name ||
    typeof version !== 'string' ||
    !version ||
    typeof type !== 'string' ||
    !type ||
    typeof arch !== 'string' ||
    !arch ||
    typeof sha512 !== 'string' ||
    !sha512
  ) {
    return 'manifest payload fields must be non-empty strings';
  }
  return { name, version, type, arch, sha512 };
}

function verifyExpectations(
  payload: SignedLinuxManifestPayload,
  expected: LinuxArtifactExpectation
): string | null {
  if (payload.name !== expected.expectedName) return 'manifest filename mismatch';
  if (payload.version !== expected.expectedVersion) return 'manifest version mismatch';
  if (payload.type !== expected.expectedType) return 'manifest package type mismatch';
  if (expected.expectedArch && payload.arch !== expected.expectedArch) {
    return 'manifest architecture mismatch';
  }
  return null;
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf-8');
  const bufB = Buffer.from(b, 'utf-8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function hashFileSha512Base64(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha512');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('base64')));
  });
}

type EnvelopeReader = {
  read(): Promise<{ done: boolean; value?: Uint8Array }>;
  cancel(): Promise<void>;
  releaseLock(): void;
};

async function readStreamWithLimit(
  reader: EnvelopeReader,
  maxBytes: number
): Promise<Buffer | null> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return total === 0 ? null : Buffer.concat(chunks.map((c) => Buffer.from(c)));
}

async function readBoundedEnvelope(res: SigFetchResponse): Promise<Buffer | null> {
  const contentLength = res.headers?.get?.('content-length');
  if (contentLength) {
    const parsedLen = Number(contentLength);
    if (Number.isFinite(parsedLen) && parsedLen > MAX_MANIFEST_ENVELOPE_BYTES) {
      return null;
    }
  }
  if (!res.body || typeof res.body.getReader !== 'function') {
    const raw = Buffer.from(await res.arrayBuffer());
    return raw.length > 0 && raw.length <= MAX_MANIFEST_ENVELOPE_BYTES ? raw : null;
  }
  return readStreamWithLimit(res.body.getReader(), MAX_MANIFEST_ENVELOPE_BYTES);
}

async function fetchEnvelopeBytes(
  sigUrl: string,
  fetchFn: SigFetch
): Promise<Buffer | LinuxVerifyResult> {
  try {
    const res = await fetchFn(sigUrl, { cache: 'no-store' });
    if (!res.ok) {
      return {
        verified: false,
        reason: `signature fetch failed: HTTP ${res.status}`,
        kind: 'unavailable',
      };
    }
    const raw = await readBoundedEnvelope(res);
    if (!raw) {
      return {
        verified: false,
        reason: 'manifest envelope size out of bounds',
        kind: 'unavailable',
      };
    }
    return raw;
  } catch (err) {
    return {
      verified: false,
      reason: `signature fetch error: ${(err as Error).message}`,
      kind: 'unavailable',
    };
  }
}

/**
 * Verify a downloaded Linux update artifact against its signed `.sig.json`
 * manifest envelope, anchored to the bundled Ed25519 public key.
 *
 * FAIL-CLOSED: verifies the Ed25519 signature over the exact raw decoded
 * payload bytes BEFORE parsing the payload JSON, and refuses raw legacy `.sig`
 * responses with no fallback.
 */
export async function verifyLinuxArtifact(
  filePath: string,
  sigUrl: string,
  fetchFn: SigFetch,
  expected: LinuxArtifactExpectation
): Promise<LinuxVerifyResult> {
  const rawOrError = await fetchEnvelopeBytes(sigUrl, fetchFn);
  if (!Buffer.isBuffer(rawOrError)) return rawOrError;

  const envelope = parseEnvelope(rawOrError);
  if (typeof envelope === 'string') {
    return { verified: false, reason: envelope, kind: 'unavailable' };
  }

  try {
    const key = createPublicKey(LINUX_UPDATE_PUBLIC_KEY_PEM);
    if (!cryptoVerify(null, envelope.payloadBytes, key, envelope.sigBytes)) {
      return { verified: false, reason: 'manifest signature does not verify', kind: 'tampered' };
    }
  } catch (err) {
    return {
      verified: false,
      reason: `signature verification error: ${(err as Error).message}`,
      kind: 'unavailable',
    };
  }

  const payload = parseVerifiedPayload(envelope.payloadBytes);
  if (typeof payload === 'string') {
    return { verified: false, reason: payload, kind: 'tampered' };
  }

  const mismatch = verifyExpectations(payload, expected);
  if (mismatch !== null) {
    return { verified: false, reason: mismatch, kind: 'tampered' };
  }

  let actualSha512: string;
  try {
    actualSha512 = await hashFileSha512Base64(filePath);
  } catch (err) {
    return {
      verified: false,
      reason: `artifact read error: ${(err as Error).message}`,
      kind: 'unavailable',
    };
  }

  if (!timingSafeStringEqual(actualSha512, payload.sha512)) {
    return { verified: false, reason: 'artifact digest mismatch', kind: 'tampered' };
  }
  return { verified: true };
}
