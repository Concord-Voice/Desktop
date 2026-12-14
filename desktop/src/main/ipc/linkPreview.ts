import { performance } from 'node:perf_hooks';
import {
  evaluateLinkPreviewPolicy,
  sanitizeLinkPreviewPolicy,
  type LinkPreviewData,
  type LinkPreviewErrorReason,
  type LinkPreviewFetchResult,
  type LinkPreviewPolicy,
  type LinkPreviewTrigger,
} from '../../shared/linkPreview';
import type {
  ConnectionId,
  ConnectionRef,
  GenerationReason,
} from '../../shared/connectionIdentity';
import {
  foreground,
  onForegroundChanged,
  onGenerationAdvanced,
  recordFor,
} from '../connectionRegistry';
import { registerIpc } from './registry';
import { fetchLinkPreview, type LinkPreviewInternalResult } from '../linkPreviewFetcher';

const MAX_INFLIGHT_GLOBAL = 4;
const MAX_INFLIGHT_PER_CONNECTION = 3;
const MAX_CACHE_ENTRIES_PER_CONNECTION = 64;
const MAX_CACHE_BYTES_PER_CONNECTION = 16 * 1024 * 1024;
const MAX_CACHE_BYTES_GLOBAL = 32 * 1024 * 1024;
const POSITIVE_TTL_MS = 15 * 60 * 1000;
const NEGATIVE_TTL_MS = 60 * 1000;

const NEVER_CACHE_REASONS: ReadonlySet<LinkPreviewErrorReason> = new Set([
  'not_foreground',
  'untrusted_sender',
  'rate_limited',
  'busy',
  'policy_denied',
]);

const CLEAR_ON_GENERATION_REASONS: ReadonlySet<GenerationReason> = new Set([
  'credential-start',
  'credential-end',
  'disposed',
  'renderer-gone',
]);

interface TokenBucket {
  consume(): boolean;
}

function createBurstTokenBucket(
  capacity: number,
  refillPerSec: number,
  now: () => number
): TokenBucket {
  let tokens = capacity;
  let last = now();
  return {
    consume(): boolean {
      const t = now();
      const elapsed = Math.max(0, t - last);
      last = Math.max(last, t);
      tokens = Math.min(capacity, tokens + (elapsed * refillPerSec) / 1000);
      if (tokens < 1) return false;
      tokens -= 1;
      return true;
    },
  };
}

interface CacheEntry {
  readonly key: string;
  readonly connectionId: ConnectionId;
  readonly expiresAt: number;
  readonly byteSize: number;
  readonly result: LinkPreviewInternalResult;
  readonly policyFingerprint?: string;
}

interface ConnectionBuckets {
  readonly auto: TokenBucket;
  readonly onDemand: TokenBucket;
}

interface InFlightEntry {
  readonly controller: AbortController;
  readonly trigger: LinkPreviewTrigger;
}

export interface LinkPreviewIpcDeps {
  readonly fetcher?: typeof fetchLinkPreview;
  readonly now?: () => number;
}

function canonicalizeRequestUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return null;
  }
}

function policyFingerprint(policy: LinkPreviewPolicy | undefined): string {
  if (!policy) return 'none';
  return `${policy.mode}|${policy.allowDomains.join(',')}|${policy.denyDomains.join(',')}`;
}

function parseFetchRequest(raw: unknown): {
  readonly url: string;
  readonly trigger: LinkPreviewTrigger;
  readonly policy?: LinkPreviewPolicy;
} | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.url !== 'string' || obj.url.length === 0) return null;
  if (obj.trigger !== 'auto' && obj.trigger !== 'on-demand') return null;
  if (obj.trigger === 'auto') {
    if (typeof obj.policy !== 'object' || obj.policy === null) return null;
    return {
      url: obj.url,
      trigger: 'auto',
      policy: sanitizeLinkPreviewPolicy(obj.policy),
    };
  }
  return {
    url: obj.url,
    trigger: 'on-demand',
    ...(obj.policy !== undefined ? { policy: sanitizeLinkPreviewPolicy(obj.policy) } : {}),
  };
}

function isSameGenerationAndForeground(ref: ConnectionRef): boolean {
  const rec = recordFor(ref.connectionId);
  if (rec?.generation !== ref.generation) return false;
  return foreground()?.connectionId === ref.connectionId;
}

function applyAutoThumbnailPolicy(
  preview: LinkPreviewData,
  thumbnailDomains: readonly string[],
  policy: LinkPreviewPolicy
): LinkPreviewData {
  if (!preview.thumbnail || thumbnailDomains.length === 0) {
    return preview;
  }
  const thumbAllowed = thumbnailDomains.every(
    (d) => evaluateLinkPreviewPolicy(d, policy) === 'allow'
  );
  return thumbAllowed ? preview : { ...preview, thumbnail: null };
}

function applyAutoPolicyToCachedResult(
  entry: CacheEntry,
  trigger: LinkPreviewTrigger,
  policy: LinkPreviewPolicy | undefined
): LinkPreviewFetchResult {
  if (!entry.result.ok) {
    return { ok: false, reason: entry.result.reason };
  }
  if (trigger === 'auto' && policy) {
    const allHopsAllowed = entry.result.hopDomains.every(
      (hopDomain) => evaluateLinkPreviewPolicy(hopDomain, policy) === 'allow'
    );
    if (!allHopsAllowed) {
      return { ok: false, reason: 'policy_denied' };
    }
    return {
      ok: true,
      preview: applyAutoThumbnailPolicy(
        entry.result.preview,
        entry.result.thumbnailDomains,
        policy
      ),
    };
  }
  return { ok: true, preview: entry.result.preview };
}

export function registerLinkPreviewIpc(deps: LinkPreviewIpcDeps = {}): () => void {
  const fetcher = deps.fetcher ?? fetchLinkPreview;
  const now = deps.now ?? (() => performance.now());

  const caches = new Map<ConnectionId, Map<string, CacheEntry>>();
  const connectionBytes = new Map<ConnectionId, number>();
  let totalCacheBytes = 0;

  const buckets = new Map<ConnectionId, ConnectionBuckets>();
  const inflightByConnection = new Map<ConnectionId, Set<InFlightEntry>>();
  const singleFlight = new Map<string, Promise<LinkPreviewInternalResult>>();
  let globalInflight = 0;

  const getOrCreateBuckets = (connectionId: ConnectionId): ConnectionBuckets => {
    let b = buckets.get(connectionId);
    if (!b) {
      b = {
        auto: createBurstTokenBucket(6, 2, now),
        onDemand: createBurstTokenBucket(4, 1, now),
      };
      buckets.set(connectionId, b);
    }
    return b;
  };

  const deleteCacheEntry = (connCache: Map<string, CacheEntry>, entry: CacheEntry): void => {
    if (!connCache.delete(entry.key)) return;
    const prevConn = connectionBytes.get(entry.connectionId) ?? 0;
    const nextConn = Math.max(0, prevConn - entry.byteSize);
    if (nextConn === 0) connectionBytes.delete(entry.connectionId);
    else connectionBytes.set(entry.connectionId, nextConn);
    totalCacheBytes = Math.max(0, totalCacheBytes - entry.byteSize);
  };

  const evictConnectionCache = (connectionId: ConnectionId): void => {
    const connCache = caches.get(connectionId);
    if (connCache) {
      for (const entry of Array.from(connCache.values())) {
        deleteCacheEntry(connCache, entry);
      }
      caches.delete(connectionId);
    }
    connectionBytes.delete(connectionId);
  };

  const evictOldestGlobal = (): boolean => {
    for (const [connId, connCache] of caches.entries()) {
      const oldest = connCache.values().next().value;
      if (oldest) {
        deleteCacheEntry(connCache, oldest);
        if (connCache.size === 0) caches.delete(connId);
        return true;
      }
    }
    return false;
  };

  const evictForCapacity = (
    connectionId: ConnectionId,
    connCache: Map<string, CacheEntry>,
    byteSize: number
  ): void => {
    while (
      connCache.size >= MAX_CACHE_ENTRIES_PER_CONNECTION ||
      (connectionBytes.get(connectionId) ?? 0) + byteSize > MAX_CACHE_BYTES_PER_CONNECTION
    ) {
      const oldest = connCache.values().next().value;
      if (!oldest) break;
      deleteCacheEntry(connCache, oldest);
    }

    while (totalCacheBytes + byteSize > MAX_CACHE_BYTES_GLOBAL) {
      if (!evictOldestGlobal()) break;
    }

    if (!caches.has(connectionId)) {
      caches.set(connectionId, connCache);
    }
  };

  const setCacheEntry = (
    connectionId: ConnectionId,
    key: string,
    result: LinkPreviewInternalResult,
    policyFp?: string
  ): void => {
    if (!result.ok && NEVER_CACHE_REASONS.has(result.reason)) return;

    const byteSize =
      result.ok && result.preview.thumbnail ? result.preview.thumbnail.bytes.byteLength : 0;
    if (byteSize > MAX_CACHE_BYTES_PER_CONNECTION) return;

    let connCache = caches.get(connectionId);
    if (!connCache) {
      connCache = new Map();
      caches.set(connectionId, connCache);
    }

    const existing = connCache.get(key);
    if (existing) deleteCacheEntry(connCache, existing);

    evictForCapacity(connectionId, connCache, byteSize);

    const ttl = result.ok ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS;
    const entry: CacheEntry = {
      key,
      connectionId,
      expiresAt: now() + ttl,
      byteSize,
      result,
      ...(policyFp !== undefined ? { policyFingerprint: policyFp } : {}),
    };
    connCache.set(key, entry);
    connectionBytes.set(connectionId, (connectionBytes.get(connectionId) ?? 0) + byteSize);
    totalCacheBytes += byteSize;
  };

  const abortConnectionFetches = (
    connectionId: ConnectionId,
    triggerFilter?: LinkPreviewTrigger
  ): void => {
    const set = inflightByConnection.get(connectionId);
    if (!set) return;
    for (const item of set) {
      if (!triggerFilter || item.trigger === triggerFilter) {
        item.controller.abort();
      }
    }
  };

  const unsubGen = onGenerationAdvanced((connectionId, _fromGen, _toGen, reason) => {
    if (CLEAR_ON_GENERATION_REASONS.has(reason)) {
      abortConnectionFetches(connectionId);
      evictConnectionCache(connectionId);
      buckets.delete(connectionId);
    }
  });

  const unsubFg = onForegroundChanged((_prev, next) => {
    const nextId = next?.connectionId ?? null;
    for (const connId of inflightByConnection.keys()) {
      if (connId !== nextId) {
        abortConnectionFetches(connId, 'auto');
      }
    }
  });

  const validateAutoEntryPolicy = (
    canonical: string,
    trigger: LinkPreviewTrigger,
    policy: LinkPreviewPolicy | undefined
  ): LinkPreviewErrorReason | null => {
    if (trigger !== 'auto' || !policy) return null;
    try {
      const host = new URL(canonical).hostname;
      return evaluateLinkPreviewPolicy(host, policy) === 'allow' ? null : 'policy_denied';
    } catch {
      return 'invalid_url';
    }
  };

  const tryReadCache = (
    connectionId: ConnectionId,
    canonical: string,
    trigger: LinkPreviewTrigger,
    policy: LinkPreviewPolicy | undefined
  ): LinkPreviewFetchResult | null => {
    const connCache = caches.get(connectionId);
    const cached = connCache?.get(canonical);
    if (!connCache || !cached) return null;
    if (cached.expiresAt <= now()) {
      deleteCacheEntry(connCache, cached);
      return null;
    }
    const bypassForSkippedThumb =
      cached.result.thumbnailSkippedByPolicy === true &&
      (trigger === 'on-demand' ||
        (policy !== undefined && policyFingerprint(policy) !== cached.policyFingerprint));
    if (bypassForSkippedThumb) return null;
    connCache.delete(canonical);
    connCache.set(canonical, cached);
    return applyAutoPolicyToCachedResult(cached, trigger, policy);
  };

  const handleFetch = async (
    ref: ConnectionRef,
    rawRequest: unknown
  ): Promise<LinkPreviewFetchResult> => {
    const parsed = parseFetchRequest(rawRequest);
    const canonical = parsed ? canonicalizeRequestUrl(parsed.url) : null;
    if (!parsed || !canonical) return { ok: false, reason: 'invalid_url' };

    const policyError = validateAutoEntryPolicy(canonical, parsed.trigger, parsed.policy);
    if (policyError) return { ok: false, reason: policyError };

    const cachedResult = tryReadCache(ref.connectionId, canonical, parsed.trigger, parsed.policy);
    if (cachedResult) return cachedResult;

    const connBuckets = getOrCreateBuckets(ref.connectionId);
    const allowedByRate =
      parsed.trigger === 'auto' ? connBuckets.auto.consume() : connBuckets.onDemand.consume();
    if (!allowedByRate) return { ok: false, reason: 'rate_limited' };

    const sfKey = `${ref.connectionId}\0${canonical}\0${parsed.trigger}\0${policyFingerprint(parsed.policy)}`;
    const existingFlight = singleFlight.get(sfKey);
    if (existingFlight) {
      const res = await existingFlight;
      if (!isSameGenerationAndForeground(ref)) return { ok: false, reason: 'not_foreground' };
      return res.ok ? { ok: true, preview: res.preview } : { ok: false, reason: res.reason };
    }

    const connInflightSet = inflightByConnection.get(ref.connectionId);
    if (
      globalInflight >= MAX_INFLIGHT_GLOBAL ||
      (connInflightSet?.size ?? 0) >= MAX_INFLIGHT_PER_CONNECTION
    ) {
      return { ok: false, reason: 'busy' };
    }

    const controller = new AbortController();
    const flightEntry: InFlightEntry = { controller, trigger: parsed.trigger };
    const set = connInflightSet ?? new Set<InFlightEntry>();
    if (!connInflightSet) inflightByConnection.set(ref.connectionId, set);
    set.add(flightEntry);
    globalInflight += 1;

    const flightPromise = (async (): Promise<LinkPreviewInternalResult> => {
      try {
        const result = await fetcher(
          { url: canonical, trigger: parsed.trigger, policy: parsed.policy },
          { signal: controller.signal }
        );
        if (!isSameGenerationAndForeground(ref)) return { ok: false, reason: 'not_foreground' };
        if (controller.signal.aborted) return result;
        setCacheEntry(ref.connectionId, canonical, result, policyFingerprint(parsed.policy));
        return result;
      } finally {
        set.delete(flightEntry);
        if (set.size === 0) inflightByConnection.delete(ref.connectionId);
        globalInflight = Math.max(0, globalInflight - 1);
        singleFlight.delete(sfKey);
      }
    })();

    singleFlight.set(sfKey, flightPromise);
    const result = await flightPromise;
    return result.ok ? { ok: true, preview: result.preview } : { ok: false, reason: result.reason };
  };

  registerIpc(
    'linkPreview:fetch',
    'app-global-mutate',
    async (sender, _event, rawRequest: unknown): Promise<LinkPreviewFetchResult> =>
      handleFetch(sender.ref, rawRequest),
    {
      refusal: async (reason): Promise<LinkPreviewFetchResult> => ({
        ok: false,
        reason: reason === 'not-foreground' ? 'not_foreground' : 'untrusted_sender',
      }),
    }
  );

  registerIpc(
    'linkPreview:clearCache',
    'connection-bound',
    (sender): void => {
      abortConnectionFetches(sender.ref.connectionId);
      evictConnectionCache(sender.ref.connectionId);
    },
    { refusal: () => undefined }
  );

  return () => {
    unsubGen();
    unsubFg();
    for (const connId of Array.from(inflightByConnection.keys())) {
      abortConnectionFetches(connId);
    }
    caches.clear();
    connectionBytes.clear();
    buckets.clear();
    singleFlight.clear();
  };
}
