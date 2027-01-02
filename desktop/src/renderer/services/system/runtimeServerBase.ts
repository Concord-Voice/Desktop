import { API_BASE, WS_BASE } from '../../config';
import { SPA_CHUNK_URL_PATTERN } from '../../../shared/spaUrlPattern';
import { bootConnection, type BootConnection } from './bootConnection';

// #86 §3.10: the base this document boots with. A connection document is pinned to
// its identity's apiOrigin; an unavailable one gets an address that can never resolve
// (RFC 6761 `.invalid`), because it must never fall back to the build-time API_BASE.
// Only a legacy (pre-v35 shell) document starts from API_BASE and may change it.
const boot = bootConnection();
const UNAVAILABLE_API_BASE = 'https://connection-unavailable.invalid';
function bootApiBaseFor(connection: BootConnection): string {
  if (connection.mode === 'connection') return connection.identity.apiOrigin;
  if (connection.mode === 'unavailable') return UNAVAILABLE_API_BASE;
  return API_BASE;
}
const bootApiBase = bootApiBaseFor(boot);

let runtimeApiBase = bootApiBase;
let runtimeWsBase = boot.mode === 'legacy' ? WS_BASE : deriveWsBase(bootApiBase);
let runtimeServerSelectionEpoch = 0;
const runtimeServerSelectionListeners = new Set<() => void>();

export interface RuntimeServerSelection {
  readonly apiBase: string;
  readonly epoch: number;
}

export function onRuntimeServerSelectionChange(listener: () => void): () => void {
  runtimeServerSelectionListeners.add(listener);
  return () => runtimeServerSelectionListeners.delete(listener);
}

function notifyRuntimeServerSelectionChange(): void {
  for (const listener of runtimeServerSelectionListeners) listener();
}

function normalizeHttpBase(base: string): string {
  const parsed = new URL(base);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Runtime server base must use HTTP or HTTPS.');
  }
  return parsed.origin;
}

function deriveWsBase(apiBase: string): string {
  const parsed = new URL(apiBase);
  parsed.protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
  return parsed.origin;
}

export function getApiBase(): string {
  return runtimeApiBase;
}

export function getWsBase(): string {
  return runtimeWsBase;
}

export function captureRuntimeServerSelection(): RuntimeServerSelection {
  return { apiBase: runtimeApiBase, epoch: runtimeServerSelectionEpoch };
}

export function runtimeServerSelectionIsCurrent(selection: RuntimeServerSelection): boolean {
  return selection.apiBase === runtimeApiBase && selection.epoch === runtimeServerSelectionEpoch;
}

export function apiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${runtimeApiBase}${normalizedPath}`;
}

const RELATIVE_MEDIA_PREFIX = '/api/v1/media/';
const ENCODED_UNSAFE_MEDIA_RE = /%(?:25)?(?:2e|2f|5c|00|0a|0d)|%(?:0[0-9a-f]|1[0-9a-f]|7f)/i;

/**
 * Validate a host-relative media path: must stay strictly under `/api/v1/media/`
 * with no query, fragment, backslash, empty/dot segments, control chars, or
 * encoded traversal sequences.
 */
export function isSafeRelativeMediaPath(path: string): boolean {
  if (!path.startsWith(RELATIVE_MEDIA_PREFIX) || path.length <= RELATIVE_MEDIA_PREFIX.length) {
    return false;
  }
  if (
    path.includes('?') ||
    path.includes('#') ||
    path.includes('\\') ||
    path.includes('//') ||
    path.includes('..') ||
    path.includes('/./') ||
    path.endsWith('/.') ||
    ENCODED_UNSAFE_MEDIA_RE.test(path)
  ) {
    return false;
  }
  for (let i = 0; i < path.length; i++) {
    const code = path.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return false;
  }
  return true;
}

function isSpaChunkAssetUrl(resolvedUrl: string): boolean {
  try {
    const parsed = new URL(resolvedUrl);
    return SPA_CHUNK_URL_PATTERN.test(`${parsed.protocol}//${parsed.host}${parsed.pathname}`);
  } catch {
    return SPA_CHUNK_URL_PATTERN.test(resolvedUrl);
  }
}

export function mediaUrl(url?: string | null): string | undefined {
  if (!url) return undefined;
  if (url.startsWith('/')) {
    return isSafeRelativeMediaPath(url) ? apiUrl(url) : undefined;
  }
  if (url.startsWith('data:image/') || url.startsWith('blob:')) {
    return url;
  }
  if (/^https?:\/\//i.test(url)) {
    return isSpaChunkAssetUrl(url) ? undefined : url;
  }
  return undefined;
}

function assertRuntimeServerBaseMutable(): void {
  if (boot.mode !== 'legacy') {
    throw new Error(`runtimeServerBase is boot-immutable in ${boot.mode} mode`);
  }
}

export function setRuntimeServerBase(base: string): void {
  assertRuntimeServerBaseMutable();
  const apiBase = normalizeHttpBase(base);
  const wsBase = deriveWsBase(apiBase);
  runtimeApiBase = apiBase;
  runtimeWsBase = wsBase;
  runtimeServerSelectionEpoch += 1;
  notifyRuntimeServerSelectionChange();
}

export function resetRuntimeServerBase(): void {
  assertRuntimeServerBaseMutable();
  runtimeApiBase = API_BASE;
  runtimeWsBase = WS_BASE;
  runtimeServerSelectionEpoch += 1;
  notifyRuntimeServerSelectionChange();
}
