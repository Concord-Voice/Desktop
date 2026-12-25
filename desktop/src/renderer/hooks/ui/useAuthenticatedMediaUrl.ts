import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { apiFetch } from '../../services/system/apiClient';
import {
  captureRuntimeServerSelection,
  getApiBase,
  onRuntimeServerSelectionChange,
} from '../../services/system/runtimeServerBase';
import {
  apiRequestContextIsCurrent,
  captureApiRequestContext,
  type ApiRequestContext,
} from '../../services/system/requestContext';
import { useAuthStore } from '../../stores/auth/authStore';
import { useUserStore } from '../../stores/auth/userStore';
import { useDMStore } from '../../stores/chat/dmStore';
import { resolveMediaUrl } from '../../utils/ui/resolveMediaUrl';
import { AttachmentTooLargeError } from '../../utils/runtime/boundedResponseBody';
import { IDENTITY_MEDIA_TIMEOUT_MS, readIdentityMedia } from '../../utils/ui/identityMedia';

const protectedMediaPath =
  /^\/api\/v1\/media\/(?:avatars|banners|server-icons|server-banners|dm-icons)\/[0-9a-fA-F-]{36}$/;
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

export const MAX_CACHED_ENTRIES = 256;
export const MAX_CACHED_BYTES = 64 * 1024 * 1024; // 64 MiB
export const MAX_CACHEABLE_ENTRY_BYTES = 8 * 1024 * 1024; // 8 MiB

const SERVER_MEDIA_TTL_MS = 15 * 60 * 1000;
const PROFILE_MEDIA_TTL_MS = 5 * 60 * 1000;
const DM_ICON_TTL_MS = 2 * 60 * 1000;

interface MediaCacheEntry {
  key: string;
  path: string;
  authGeneration: number;
  serverEpoch: number;
  userScope: string;
  sourceTag?: string;
  url: string | null;
  byteSize: number;
  etag?: string;
  fetchedAt: number;
  lastAccessedAt: number;
  stale: boolean;
  refs: number;
  inFlight: AbortController | null;
  queued: boolean;
  exhausted: boolean;
  retryTimer: ReturnType<typeof setTimeout> | null;
  allowRetry: boolean;
}

const MAX_CONCURRENT_MEDIA_FETCHES = 6;
const MAX_RETRY_AFTER_MS = 60_000;
const BASE_RETRY_DELAY_MS = 500;
const MAX_BACKOFF_DELAY_MS = 4_000;
let activeMediaFetchCount = 0;
const pendingMediaQueue: Array<{ entry: MediaCacheEntry; context: ApiRequestContext }> = [];

function removeFromMediaQueue(entry: MediaCacheEntry): void {
  if (!entry.queued) return;
  entry.queued = false;
  const idx = pendingMediaQueue.findIndex((item) => item.entry === entry);
  if (idx !== -1) pendingMediaQueue.splice(idx, 1);
}

function parseRetryAfterMs(response: Response): number | null {
  const raw = response.headers.get('Retry-After')?.trim();
  if (!raw) return null;
  if (/^\d+$/.test(raw)) {
    return Math.min(Number(raw) * 1000, MAX_RETRY_AFTER_MS);
  }
  const dateMs = Date.parse(raw);
  if (Number.isNaN(dateMs)) return null;
  return Math.max(0, Math.min(dateMs - Date.now(), MAX_RETRY_AFTER_MS));
}

const cacheEntries = new Map<string, MediaCacheEntry>();
// Notified when a cached Blob URL is created, swapped, or evicted; mounted
// hooks re-read through useSyncExternalStore.
const mediaListeners = new Set<() => void>();
const retryAttempts = new Map<string, number>();
let totalCachedBytes = 0;

const subscribeMedia = (listener: () => void) => {
  mediaListeners.add(listener);
  return () => mediaListeners.delete(listener);
};
const notifyMedia = () => mediaListeners.forEach((listener) => listener());

function ttlForPath(path: string): number {
  if (
    path.startsWith('/api/v1/media/server-icons/') ||
    path.startsWith('/api/v1/media/server-banners/')
  ) {
    return SERVER_MEDIA_TTL_MS;
  }
  if (path.startsWith('/api/v1/media/dm-icons/')) {
    return DM_ICON_TTL_MS;
  }
  return PROFILE_MEDIA_TTL_MS;
}

function buildEntryKey(
  authGeneration: number,
  serverEpoch: number,
  userScope: string,
  path: string
): string {
  return `${authGeneration}:${serverEpoch}:${userScope}:${path}`;
}

function authenticatedPath(source: string | null | undefined): string | undefined {
  if (!source) return undefined;
  if (protectedMediaPath.test(source)) return source;
  if (!/^https?:\/\//i.test(source)) return undefined;
  try {
    const url = new URL(source);
    if (
      url.origin === getApiBase() &&
      !url.search &&
      !url.hash &&
      protectedMediaPath.test(url.pathname)
    ) {
      return url.pathname;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function normalizeEvictionPath(sourceOrPath: string): string | undefined {
  const strict = authenticatedPath(sourceOrPath);
  if (strict) return strict;
  if (sourceOrPath.startsWith('/api/v1/media/')) return sourceOrPath;
  if (!/^https?:\/\//i.test(sourceOrPath)) return undefined;
  try {
    const url = new URL(sourceOrPath);
    if (url.origin === getApiBase() && url.pathname.startsWith('/api/v1/media/')) {
      return url.pathname;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

const readServerEpoch = () => captureRuntimeServerSelection().epoch;

function abortEntryFetch(entry: MediaCacheEntry): void {
  if (entry.inFlight) {
    entry.inFlight.abort();
    entry.inFlight = null;
  }
  if (entry.retryTimer !== null) {
    clearTimeout(entry.retryTimer);
    entry.retryTimer = null;
  }
}

function revokeEntryUrl(entry: MediaCacheEntry): void {
  if (entry.url !== null) {
    const oldUrl = entry.url;
    entry.url = null;
    totalCachedBytes = Math.max(0, totalCachedBytes - entry.byteSize);
    entry.byteSize = 0;
    URL.revokeObjectURL(oldUrl);
  }
}

function deleteEntry(entry: MediaCacheEntry): void {
  removeFromMediaQueue(entry);
  abortEntryFetch(entry);
  revokeEntryUrl(entry);
  if (cacheEntries.get(entry.key) === entry) {
    retryAttempts.delete(entry.key);
    cacheEntries.delete(entry.key);
  }
}

function enforceCacheBudget(): void {
  if (cacheEntries.size <= MAX_CACHED_ENTRIES && totalCachedBytes <= MAX_CACHED_BYTES) return;
  const evictable = Array.from(cacheEntries.values())
    .filter((entry) => entry.refs === 0)
    .sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);

  for (const candidate of evictable) {
    if (cacheEntries.size <= MAX_CACHED_ENTRIES && totalCachedBytes <= MAX_CACHED_BYTES) break;
    deleteEntry(candidate);
  }
}

function isEntryContextCurrent(entry: MediaCacheEntry, context: ApiRequestContext): boolean {
  if (!apiRequestContextIsCurrent(context)) return false;
  if (entry.userScope !== '' && (useUserStore.getState().user?.id ?? '') !== entry.userScope) {
    return false;
  }
  return true;
}

function isEntryFresh(entry: MediaCacheEntry, now = Date.now()): boolean {
  if (!entry.url || entry.stale) return false;
  return now - entry.fetchedAt < ttlForPath(entry.path);
}

// Keep cross-account, cross-server, and cross-user isolation synchronous at the
// store boundary so no Blob URL can survive logout, account switch, or server change.
let subscriptionsInitialized = false;
function ensureBoundarySubscriptions(): void {
  if (subscriptionsInitialized) return;
  subscriptionsInitialized = true;

  useAuthStore.subscribe((state) => {
    if (!state.accessToken) {
      if (cacheEntries.size > 0 || retryAttempts.size > 0) {
        clearAuthenticatedMediaCache();
      }
      return;
    }
    let changed = false;
    for (const entry of cacheEntries.values()) {
      if (entry.authGeneration !== state.authGeneration) {
        deleteEntry(entry);
        changed = true;
      }
    }
    if (changed) notifyMedia();
  });

  onRuntimeServerSelectionChange(() => {
    const currentEpoch = captureRuntimeServerSelection().epoch;
    let changed = false;
    for (const entry of cacheEntries.values()) {
      if (entry.serverEpoch !== currentEpoch) {
        deleteEntry(entry);
        changed = true;
      }
    }
    if (changed) notifyMedia();
  });

  useUserStore.subscribe((state) => {
    const uid = state.user?.id ?? '';
    let changed = false;
    for (const entry of cacheEntries.values()) {
      if (entry.userScope !== '' && entry.userScope !== uid) {
        deleteEntry(entry);
        changed = true;
      }
    }
    if (changed) notifyMedia();
  });
}

ensureBoundarySubscriptions();

function scheduleEntryRetry(
  entry: MediaCacheEntry,
  context: ApiRequestContext,
  retryAfterMs?: number | null
): void {
  if (entry.exhausted || !entry.allowRetry || !isEntryContextCurrent(entry, context)) return;
  const attempts = retryAttempts.get(entry.key) ?? 0;
  if (attempts >= 2) {
    retryAttempts.delete(entry.key);
    entry.exhausted = true;
    return;
  }
  if (entry.retryTimer !== null) {
    clearTimeout(entry.retryTimer);
    entry.retryTimer = null;
  }
  retryAttempts.set(entry.key, attempts + 1);
  const backoff = Math.min(BASE_RETRY_DELAY_MS * 2 ** attempts, MAX_BACKOFF_DELAY_MS);
  const jitter = Math.floor(Math.random() * 250);
  const delayMs = retryAfterMs != null ? Math.max(retryAfterMs, backoff) : backoff + jitter;
  entry.retryTimer = setTimeout(() => {
    entry.retryTimer = null;
    if (
      entry.refs > 0 &&
      cacheEntries.get(entry.key) === entry &&
      isEntryContextCurrent(entry, context)
    ) {
      entry.stale = true;
      startEntryFetch(entry, context);
    }
  }, delayMs);
}

function commitFetchedBlob(
  entry: MediaCacheEntry,
  blob: Blob,
  etag: string | undefined,
  context: ApiRequestContext,
  controller: AbortController
): void {
  if (
    controller.signal.aborted ||
    !isEntryContextCurrent(entry, context) ||
    cacheEntries.get(entry.key) !== entry ||
    blob.size === 0 ||
    !imageTypes.has(blob.type.toLowerCase())
  ) {
    return;
  }
  const newUrl = URL.createObjectURL(blob);
  if (
    controller.signal.aborted ||
    !isEntryContextCurrent(entry, context) ||
    cacheEntries.get(entry.key) !== entry
  ) {
    URL.revokeObjectURL(newUrl);
    return;
  }
  const previousUrl = entry.url;
  const previousBytes = entry.byteSize;
  const now = Date.now();
  entry.url = newUrl;
  entry.byteSize = blob.size;
  entry.etag = etag;
  entry.fetchedAt = now;
  entry.lastAccessedAt = now;
  entry.stale = false;
  entry.exhausted = false;
  totalCachedBytes = Math.max(0, totalCachedBytes - previousBytes) + blob.size;
  retryAttempts.delete(entry.key);
  notifyMedia();
  if (previousUrl !== null) {
    URL.revokeObjectURL(previousUrl);
  }
  enforceCacheBudget();
}

function disposeNonRetryingEntry(entry: MediaCacheEntry, controller: AbortController): void {
  if (!entry.allowRetry && cacheEntries.get(entry.key) === entry) {
    const hadUrl = entry.url !== null;
    controller.abort();
    deleteEntry(entry);
    if (hadUrl) notifyMedia();
  }
}

function handleNotModifiedResponse(
  entry: MediaCacheEntry,
  response: Response,
  context: ApiRequestContext,
  controller: AbortController
): void {
  void response.body?.cancel().catch(() => undefined);
  if (
    controller.signal.aborted ||
    !isEntryContextCurrent(entry, context) ||
    cacheEntries.get(entry.key) !== entry ||
    entry.url === null
  ) {
    return;
  }
  const now = Date.now();
  entry.fetchedAt = now;
  entry.lastAccessedAt = now;
  entry.stale = false;
  entry.exhausted = false;
  retryAttempts.delete(entry.key);
  notifyMedia();
}

function handleErrorStatusResponse(
  entry: MediaCacheEntry,
  response: Response,
  context: ApiRequestContext,
  controller: AbortController
): void {
  void response.body?.cancel().catch(() => undefined);
  if (response.status === 404 || response.status === 403) {
    if (cacheEntries.get(entry.key) === entry) {
      controller.abort();
      deleteEntry(entry);
      notifyMedia();
    }
    return;
  }
  const retryableStatus = response.status === 429 || response.status >= 500;
  if (
    retryableStatus &&
    entry.allowRetry &&
    !controller.signal.aborted &&
    isEntryContextCurrent(entry, context) &&
    cacheEntries.get(entry.key) === entry
  ) {
    const retryAfterMs =
      response.status === 429 || response.status === 503 ? parseRetryAfterMs(response) : null;
    scheduleEntryRetry(entry, context, retryAfterMs);
    return;
  }
  disposeNonRetryingEntry(entry, controller);
}

async function handleEntryResponse(
  entry: MediaCacheEntry,
  response: Response,
  context: ApiRequestContext,
  controller: AbortController
): Promise<void> {
  if (response.status === 304) {
    handleNotModifiedResponse(entry, response, context, controller);
    return;
  }
  if (!response.ok) {
    handleErrorStatusResponse(entry, response, context, controller);
    return;
  }
  if (controller.signal.aborted || !isEntryContextCurrent(entry, context)) {
    controller.abort();
    return;
  }
  const contentType = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
  if (!contentType || !imageTypes.has(contentType)) {
    void response.body?.cancel().catch(() => undefined);
    disposeNonRetryingEntry(entry, controller);
    return;
  }
  const blob = await readIdentityMedia(response, contentType);
  const etag = response.headers.get('ETag') ?? undefined;
  const invalidBlob = blob.size === 0 || !imageTypes.has(blob.type.toLowerCase());
  if (invalidBlob && !controller.signal.aborted && isEntryContextCurrent(entry, context)) {
    disposeNonRetryingEntry(entry, controller);
    return;
  }
  commitFetchedBlob(entry, blob, etag, context, controller);
}

function handleEntryFetchError(
  entry: MediaCacheEntry,
  error: unknown,
  context: ApiRequestContext,
  controller: AbortController
): void {
  if (controller.signal.aborted || cacheEntries.get(entry.key) !== entry) return;
  if (error instanceof AttachmentTooLargeError) {
    entry.exhausted = true;
    controller.abort();
    return;
  }
  if (entry.allowRetry) {
    scheduleEntryRetry(entry, context);
    return;
  }
  const hadUrl = entry.url !== null;
  controller.abort();
  deleteEntry(entry);
  if (hadUrl) notifyMedia();
}

function drainMediaFetchQueue(): void {
  while (activeMediaFetchCount < MAX_CONCURRENT_MEDIA_FETCHES && pendingMediaQueue.length > 0) {
    const next = pendingMediaQueue.shift();
    if (!next) break;
    const { entry, context } = next;
    entry.queued = false;
    if (
      entry.refs > 0 &&
      cacheEntries.get(entry.key) === entry &&
      isEntryContextCurrent(entry, context) &&
      !entry.inFlight
    ) {
      executeEntryFetch(entry, context);
    }
  }
}

function executeEntryFetch(entry: MediaCacheEntry, context: ApiRequestContext): void {
  if (entry.inFlight) return;
  const controller = new AbortController();
  entry.inFlight = controller;
  activeMediaFetchCount += 1;

  const init: RequestInit = {
    signal: controller.signal,
    cache: 'no-store',
  };
  if (entry.url !== null && entry.etag) {
    init.headers = { 'If-None-Match': entry.etag };
  }

  const fetchOptions = entry.userScope ? { context } : { context, authoritative: false };

  void (async () => {
    let released = false;
    const releaseSlot = () => {
      if (released) return;
      released = true;
      activeMediaFetchCount = Math.max(0, activeMediaFetchCount - 1);
      drainMediaFetchQueue();
    };

    const timeout = setTimeout(() => {
      if (entry.inFlight === controller) {
        entry.inFlight = null;
        if (entry.allowRetry) scheduleEntryRetry(entry, context);
      }
      controller.abort();
    }, IDENTITY_MEDIA_TIMEOUT_MS);

    try {
      const response = await apiFetch(entry.path, init, fetchOptions);
      await handleEntryResponse(entry, response, context, controller);
    } catch (error) {
      handleEntryFetchError(entry, error, context, controller);
    } finally {
      if (entry.inFlight === controller) entry.inFlight = null;
      clearTimeout(timeout);
      releaseSlot();
    }
  })();
}

function startEntryFetch(entry: MediaCacheEntry, context: ApiRequestContext): void {
  if (entry.inFlight || entry.queued) return;
  if (entry.retryTimer !== null) {
    clearTimeout(entry.retryTimer);
    entry.retryTimer = null;
  }
  if (activeMediaFetchCount < MAX_CONCURRENT_MEDIA_FETCHES) {
    executeEntryFetch(entry, context);
    return;
  }
  entry.queued = true;
  pendingMediaQueue.push({ entry, context });
}

function getOrCreateEntry(
  key: string,
  path: string,
  authGeneration: number,
  serverEpoch: number,
  userScope: string,
  allowRetry: boolean,
  sourceTag?: string
): MediaCacheEntry {
  let entry = cacheEntries.get(key);
  if (!entry) {
    entry = {
      key,
      path,
      authGeneration,
      serverEpoch,
      userScope,
      sourceTag,
      url: null,
      byteSize: 0,
      fetchedAt: 0,
      lastAccessedAt: Date.now(),
      stale: false,
      refs: 0,
      inFlight: null,
      queued: false,
      exhausted: false,
      retryTimer: null,
      allowRetry,
    };
    cacheEntries.set(key, entry);
  }
  return entry;
}

function releaseEntryRef(entry: MediaCacheEntry): void {
  entry.refs = Math.max(0, entry.refs - 1);
  if (entry.refs > 0) return;

  if (entry.url === null || entry.byteSize > MAX_CACHEABLE_ENTRY_BYTES) {
    deleteEntry(entry);
    return;
  }

  // Keep the Blob URL warm in memory, but cancel any background SWR or retry
  // that was still in flight when the last subscriber unmounted.
  removeFromMediaQueue(entry);
  if (entry.inFlight) {
    entry.inFlight.abort();
    entry.inFlight = null;
    entry.stale = true;
  }
  if (entry.retryTimer !== null) {
    clearTimeout(entry.retryTimer);
    entry.retryTimer = null;
  }
  retryAttempts.delete(entry.key);
  enforceCacheBudget();
}

export function invalidateAuthenticatedMediaUrl(source: string): void {
  const path = normalizeEvictionPath(source);
  if (!path) return;
  const context = captureApiRequestContext();
  for (const entry of cacheEntries.values()) {
    if (entry.path !== path) continue;
    entry.stale = true;
    if (entry.refs > 0 && isEntryContextCurrent(entry, context)) {
      startEntryFetch(entry, context);
    }
  }
  notifyMedia();
}

export function evictAuthenticatedMediaUrl(sourceOrPath: string): void {
  const path = normalizeEvictionPath(sourceOrPath);
  if (!path) return;
  let changed = false;
  for (const entry of cacheEntries.values()) {
    if (entry.path === path) {
      deleteEntry(entry);
      changed = true;
    }
  }
  if (changed) notifyMedia();
}

export function markAllAuthenticatedMediaStale(): void {
  const context = captureApiRequestContext();
  for (const entry of cacheEntries.values()) {
    entry.stale = true;
    if (entry.refs > 0 && isEntryContextCurrent(entry, context)) {
      startEntryFetch(entry, context);
    }
  }
}

export function clearAuthenticatedMediaCache(): void {
  pendingMediaQueue.length = 0;
  for (const entry of Array.from(cacheEntries.values())) {
    deleteEntry(entry);
  }
  retryAttempts.clear();
  totalCachedBytes = 0;
  notifyMedia();
}

/** Fetch identity media with the account session; only the resulting Blob URL reaches img.src. */
export function useAuthenticatedMediaUrl(source?: string | null): string | undefined {
  const authGeneration = useAuthStore((state) => state.authGeneration);
  const hasSession = useAuthStore((state) => Boolean(state.accessToken));
  const serverEpoch = useSyncExternalStore(onRuntimeServerSelectionChange, readServerEpoch);
  const path = authenticatedPath(source);
  const key = path ? buildEntryKey(authGeneration, serverEpoch, '', path) : undefined;
  const loadedUrl = useSyncExternalStore(subscribeMedia, () =>
    key ? (cacheEntries.get(key)?.url ?? undefined) : undefined
  );

  useEffect(() => {
    if (!path || !key || !hasSession) return;
    const entry = getOrCreateEntry(key, path, authGeneration, serverEpoch, '', true);
    entry.refs++;
    entry.lastAccessedAt = Date.now();
    if (entry.exhausted) {
      entry.exhausted = false;
      retryAttempts.delete(entry.key);
    }
    if (!isEntryFresh(entry)) {
      const context = captureApiRequestContext();
      if (isEntryContextCurrent(entry, context)) {
        startEntryFetch(entry, context);
      }
    }
    return () => {
      releaseEntryRef(entry);
    };
  }, [authGeneration, hasSession, key, path, serverEpoch]);

  if (path) return hasSession ? loadedUrl : undefined;
  if (
    source?.startsWith('data:image/') ||
    source?.startsWith('blob:') ||
    (source?.startsWith('/') && !source.startsWith('/api/v1/media/'))
  ) {
    return resolveMediaUrl(source);
  }
  return undefined;
}

export interface GroupDmIconResult {
  url: string | undefined;
  reportDecodeError: () => void;
}

/**
 * Fetch and cache a group DM icon under strict membership, user-scope, and
 * source-identity invariants. Always requests the canonical conversation route.
 */
export function useAuthenticatedGroupDmIconUrl(
  conversationId: string,
  iconSource: string | undefined,
  isGroup: boolean,
  currentUserId: string
): GroupDmIconResult {
  const authGeneration = useAuthStore((state) => state.authGeneration);
  const hasSession = useAuthStore((state) => Boolean(state.accessToken));
  const accountUserId = useUserStore((state) => state.user?.id ?? '');
  const serverEpoch = useSyncExternalStore(onRuntimeServerSelectionChange, readServerEpoch);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [sourceRevision, setSourceRevision] = useState(0);

  const eligible =
    isGroup &&
    Boolean(conversationId) &&
    conversationId !== '.' &&
    conversationId !== '..' &&
    Boolean(iconSource) &&
    Boolean(currentUserId) &&
    currentUserId === accountUserId &&
    hasSession;
  const path = eligible
    ? `/api/v1/media/dm-icons/${encodeURIComponent(conversationId)}`
    : undefined;
  const key = path ? buildEntryKey(authGeneration, serverEpoch, currentUserId, path) : undefined;
  const loadedUrl = useSyncExternalStore(subscribeMedia, () =>
    key ? (cacheEntries.get(key)?.url ?? undefined) : undefined
  );

  useEffect(() => {
    if (!eligible || !path || !key) return;
    const entry = getOrCreateEntry(
      key,
      path,
      authGeneration,
      serverEpoch,
      currentUserId,
      false,
      iconSource
    );
    if (entry.sourceTag !== iconSource) {
      abortEntryFetch(entry);
      revokeEntryUrl(entry);
      entry.sourceTag = iconSource;
      entry.stale = false;
      notifyMedia();
    }
    entry.refs++;
    entry.lastAccessedAt = Date.now();

    const context = captureApiRequestContext();
    if (!isEntryFresh(entry) && isEntryContextCurrent(entry, context)) {
      startEntryFetch(entry, context);
    }

    let retired = false;
    const unsubscribeDM = useDMStore.subscribe((state) => {
      if (retired) return;
      const row = state.conversations.find((c) => c.id === conversationId);
      if (!row?.isGroup || !row.iconUrl) {
        retired = true;
        evictAuthenticatedMediaUrl(path);
        setSourceRevision((rev) => rev + 1);
        return;
      }
      if (row.iconUrl !== iconSource) {
        retired = true;
        evictAuthenticatedMediaUrl(path);
        setSourceRevision((rev) => rev + 1);
      }
    });

    return () => {
      unsubscribeDM();
      releaseEntryRef(entry);
    };
  }, [
    authGeneration,
    conversationId,
    currentUserId,
    eligible,
    iconSource,
    key,
    path,
    serverEpoch,
    sourceRevision,
  ]);

  const effectiveUrl = eligible && loadedUrl && loadedUrl !== failedUrl ? loadedUrl : undefined;

  const reportDecodeError = useCallback(() => {
    if (!key || !effectiveUrl) return;
    const entry = cacheEntries.get(key);
    // Only evict if this failure belongs to the currently loaded Blob URL,
    // never letting a predecessor error revoke a newer successor.
    if (entry && entry.url === effectiveUrl) {
      deleteEntry(entry);
      notifyMedia();
    }
    setFailedUrl(effectiveUrl);
  }, [effectiveUrl, key]);

  return { url: effectiveUrl, reportDecodeError };
}
