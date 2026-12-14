import { performance } from 'node:perf_hooks';
import {
  evaluateLinkPreviewPolicy,
  sanitizeLinkPreviewPolicy,
  stripUrlTrackingParams,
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
  readonly stripTrackingParams: boolean;
} | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.url !== 'string' || obj.url.length === 0) return null;
  if (obj.trigger !== 'auto' && obj.trigger !== 'on-demand') return null;
  const stripTrackingParams = obj.stripTrackingParams !== false;
  if (obj.trigger === 'auto') {
    if (typeof obj.policy !== 'object' || obj.policy === null) return null;
    return {
      url: obj.url,
      trigger: 'auto',
      policy: sanitizeLinkPreviewPolicy(obj.policy),
      stripTrackingParams,
    };
  }
  return {
    url: obj.url,
    trigger: 'on-demand',
    stripTrackingParams,
    ...(obj.policy !== undefined ? { policy: sanitizeLinkPreviewPolicy(obj.policy) } : {}),
  };
}

function isSameGenerationAndForeground(ref: ConnectionRef): boolean {
  const rec = recordFor(ref.connectionId);
  if (rec?.generation !== ref.generation) return false;
  return foreground()?.connectionId === ref.connectionId;
}

function areAllDomainsAllowed(domains: readonly string[], policy: LinkPreviewPolicy): boolean {
  return (
    domains.length === 0 || domains.every((d) => evaluateLinkPreviewPolicy(d, policy) === 'allow')
  );
}

function applyAutoMediaPolicy(
  preview: LinkPreviewData,
  thumbnailDomains: readonly string[],
  mediaDomains: readonly string[],
  policy: LinkPreviewPolicy
): LinkPreviewData {
  const keepThumb = !preview.thumbnail || areAllDomainsAllowed(thumbnailDomains, policy);
  const keepMedia = !preview.media || areAllDomainsAllowed(mediaDomains, policy);
  if (keepThumb && keepMedia) return preview;
  return {
    ...preview,
    ...(keepThumb ? {} : { thumbnail: null }),
    ...(keepMedia ? {} : { media: null }),
  };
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
      preview: applyAutoMediaPolicy(
        entry.result.preview,
        entry.result.thumbnailDomains,
        entry.result.mediaDomains,
        policy
      ),
    };
  }
  return { ok: true, preview: entry.result.preview };
}

interface LinkPreviewIpcState {
  readonly fetcher: typeof fetchLinkPreview;
  readonly now: () => number;
  readonly caches: Map<ConnectionId, Map<string, CacheEntry>>;
  readonly connectionBytes: Map<ConnectionId, number>;
  totalCacheBytes: number;
  readonly buckets: Map<ConnectionId, ConnectionBuckets>;
  readonly inflightByConnection: Map<ConnectionId, Set<InFlightEntry>>;
  readonly singleFlight: Map<string, Promise<LinkPreviewInternalResult>>;
  globalInflight: number;
}

function getOrCreateBuckets(
  state: LinkPreviewIpcState,
  connectionId: ConnectionId
): ConnectionBuckets {
  let b = state.buckets.get(connectionId);
  if (!b) {
    b = {
      auto: createBurstTokenBucket(6, 2, state.now),
      onDemand: createBurstTokenBucket(4, 1, state.now),
    };
    state.buckets.set(connectionId, b);
  }
  return b;
}

function deleteCacheEntry(
  state: LinkPreviewIpcState,
  connCache: Map<string, CacheEntry>,
  entry: CacheEntry
): void {
  if (!connCache.delete(entry.key)) return;
  const prevConn = state.connectionBytes.get(entry.connectionId) ?? 0;
  const nextConn = Math.max(0, prevConn - entry.byteSize);
  if (nextConn === 0) state.connectionBytes.delete(entry.connectionId);
  else state.connectionBytes.set(entry.connectionId, nextConn);
  state.totalCacheBytes = Math.max(0, state.totalCacheBytes - entry.byteSize);
}

function evictConnectionCache(state: LinkPreviewIpcState, connectionId: ConnectionId): void {
  const connCache = state.caches.get(connectionId);
  if (connCache) {
    for (const entry of Array.from(connCache.values())) {
      deleteCacheEntry(state, connCache, entry);
    }
    state.caches.delete(connectionId);
  }
  state.connectionBytes.delete(connectionId);
}

function evictOldestGlobal(state: LinkPreviewIpcState): boolean {
  for (const [connId, connCache] of state.caches.entries()) {
    const oldest = connCache.values().next().value;
    if (oldest) {
      deleteCacheEntry(state, connCache, oldest);
      if (connCache.size === 0) state.caches.delete(connId);
      return true;
    }
  }
  return false;
}

function evictForCapacity(
  state: LinkPreviewIpcState,
  connectionId: ConnectionId,
  connCache: Map<string, CacheEntry>,
  byteSize: number
): void {
  while (
    connCache.size >= MAX_CACHE_ENTRIES_PER_CONNECTION ||
    (state.connectionBytes.get(connectionId) ?? 0) + byteSize > MAX_CACHE_BYTES_PER_CONNECTION
  ) {
    const oldest = connCache.values().next().value;
    if (!oldest) break;
    deleteCacheEntry(state, connCache, oldest);
  }

  while (state.totalCacheBytes + byteSize > MAX_CACHE_BYTES_GLOBAL) {
    if (!evictOldestGlobal(state)) break;
  }

  if (!state.caches.has(connectionId)) {
    state.caches.set(connectionId, connCache);
  }
}

function setCacheEntry(
  state: LinkPreviewIpcState,
  connectionId: ConnectionId,
  key: string,
  result: LinkPreviewInternalResult,
  policyFp?: string
): void {
  if (!result.ok && NEVER_CACHE_REASONS.has(result.reason)) return;

  const thumbBytes =
    result.ok && result.preview.thumbnail ? result.preview.thumbnail.bytes.byteLength : 0;
  const mediaBytes = result.ok && result.preview.media ? result.preview.media.bytes.byteLength : 0;
  const byteSize = thumbBytes + mediaBytes;
  if (byteSize > MAX_CACHE_BYTES_PER_CONNECTION) return;

  let connCache = state.caches.get(connectionId);
  if (!connCache) {
    connCache = new Map();
    state.caches.set(connectionId, connCache);
  }

  const existing = connCache.get(key);
  if (existing) deleteCacheEntry(state, connCache, existing);

  evictForCapacity(state, connectionId, connCache, byteSize);

  const ttl = result.ok ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS;
  const entry: CacheEntry = {
    key,
    connectionId,
    expiresAt: state.now() + ttl,
    byteSize,
    result,
    ...(policyFp !== undefined ? { policyFingerprint: policyFp } : {}),
  };
  connCache.set(key, entry);
  state.connectionBytes.set(
    connectionId,
    (state.connectionBytes.get(connectionId) ?? 0) + byteSize
  );
  state.totalCacheBytes += byteSize;
}

function abortConnectionFetches(
  state: LinkPreviewIpcState,
  connectionId: ConnectionId,
  triggerFilter?: LinkPreviewTrigger
): void {
  const set = state.inflightByConnection.get(connectionId);
  if (!set) return;
  for (const item of set) {
    if (!triggerFilter || item.trigger === triggerFilter) {
      item.controller.abort();
    }
  }
}

function validateAutoEntryPolicy(
  canonical: string,
  trigger: LinkPreviewTrigger,
  policy: LinkPreviewPolicy | undefined
): LinkPreviewErrorReason | null {
  if (trigger !== 'auto' || !policy) return null;
  try {
    const host = new URL(canonical).hostname;
    return evaluateLinkPreviewPolicy(host, policy) === 'allow' ? null : 'policy_denied';
  } catch {
    return 'invalid_url';
  }
}

function tryReadCache(
  state: LinkPreviewIpcState,
  connectionId: ConnectionId,
  canonical: string,
  trigger: LinkPreviewTrigger,
  policy: LinkPreviewPolicy | undefined
): LinkPreviewFetchResult | null {
  const connCache = state.caches.get(connectionId);
  const cached = connCache?.get(canonical);
  if (!connCache || !cached) return null;
  if (cached.expiresAt <= state.now()) {
    deleteCacheEntry(state, connCache, cached);
    return null;
  }
  const bypassForSkippedAsset =
    (cached.result.thumbnailSkippedByPolicy === true ||
      cached.result.mediaSkippedByPolicy === true) &&
    (trigger === 'on-demand' ||
      (policy !== undefined && policyFingerprint(policy) !== cached.policyFingerprint));
  if (bypassForSkippedAsset) return null;
  connCache.delete(canonical);
  connCache.set(canonical, cached);
  return applyAutoPolicyToCachedResult(cached, trigger, policy);
}

interface ParsedFetchParams {
  readonly canonical: string;
  readonly trigger: LinkPreviewTrigger;
  readonly policy?: LinkPreviewPolicy;
  readonly stripTrackingParams: boolean;
}

async function executeTrackedFetch(
  state: LinkPreviewIpcState,
  ref: ConnectionRef,
  params: ParsedFetchParams,
  sfKey: string
): Promise<LinkPreviewInternalResult> {
  const connInflightSet = state.inflightByConnection.get(ref.connectionId);
  const controller = new AbortController();
  const flightEntry: InFlightEntry = { controller, trigger: params.trigger };
  const set = connInflightSet ?? new Set<InFlightEntry>();
  if (!connInflightSet) state.inflightByConnection.set(ref.connectionId, set);
  set.add(flightEntry);
  state.globalInflight += 1;

  const flightPromise = (async (): Promise<LinkPreviewInternalResult> => {
    try {
      const result = await state.fetcher(
        {
          url: params.canonical,
          trigger: params.trigger,
          policy: params.policy,
          stripTrackingParams: params.stripTrackingParams,
        },
        { signal: controller.signal }
      );
      if (!isSameGenerationAndForeground(ref)) return { ok: false, reason: 'not_foreground' };
      if (controller.signal.aborted) return result;
      setCacheEntry(
        state,
        ref.connectionId,
        params.canonical,
        result,
        policyFingerprint(params.policy)
      );
      return result;
    } finally {
      set.delete(flightEntry);
      if (set.size === 0) state.inflightByConnection.delete(ref.connectionId);
      state.globalInflight = Math.max(0, state.globalInflight - 1);
      state.singleFlight.delete(sfKey);
    }
  })();

  state.singleFlight.set(sfKey, flightPromise);
  return flightPromise;
}

async function handleLinkPreviewFetch(
  state: LinkPreviewIpcState,
  ref: ConnectionRef,
  rawRequest: unknown
): Promise<LinkPreviewFetchResult> {
  const parsed = parseFetchRequest(rawRequest);
  const rawCanonical = parsed ? canonicalizeRequestUrl(parsed.url) : null;
  if (!parsed || !rawCanonical) return { ok: false, reason: 'invalid_url' };
  const canonical = parsed.stripTrackingParams
    ? stripUrlTrackingParams(rawCanonical)
    : rawCanonical;

  const policyError = validateAutoEntryPolicy(canonical, parsed.trigger, parsed.policy);
  if (policyError) return { ok: false, reason: policyError };

  const cachedResult = tryReadCache(
    state,
    ref.connectionId,
    canonical,
    parsed.trigger,
    parsed.policy
  );
  if (cachedResult) return cachedResult;

  const connBuckets = getOrCreateBuckets(state, ref.connectionId);
  const allowedByRate =
    parsed.trigger === 'auto' ? connBuckets.auto.consume() : connBuckets.onDemand.consume();
  if (!allowedByRate) return { ok: false, reason: 'rate_limited' };

  const sfKey = `${ref.connectionId}\0${canonical}\0${parsed.trigger}\0${policyFingerprint(parsed.policy)}`;
  const existingFlight = state.singleFlight.get(sfKey);
  if (existingFlight) {
    const res = await existingFlight;
    if (!isSameGenerationAndForeground(ref)) return { ok: false, reason: 'not_foreground' };
    return res.ok ? { ok: true, preview: res.preview } : { ok: false, reason: res.reason };
  }

  const connInflightSet = state.inflightByConnection.get(ref.connectionId);
  if (
    state.globalInflight >= MAX_INFLIGHT_GLOBAL ||
    (connInflightSet?.size ?? 0) >= MAX_INFLIGHT_PER_CONNECTION
  ) {
    return { ok: false, reason: 'busy' };
  }

  const result = await executeTrackedFetch(
    state,
    ref,
    {
      canonical,
      trigger: parsed.trigger,
      policy: parsed.policy,
      stripTrackingParams: parsed.stripTrackingParams,
    },
    sfKey
  );
  return result.ok ? { ok: true, preview: result.preview } : { ok: false, reason: result.reason };
}

export function registerLinkPreviewIpc(deps: LinkPreviewIpcDeps = {}): () => void {
  const state: LinkPreviewIpcState = {
    fetcher: deps.fetcher ?? fetchLinkPreview,
    now: deps.now ?? (() => performance.now()),
    caches: new Map<ConnectionId, Map<string, CacheEntry>>(),
    connectionBytes: new Map<ConnectionId, number>(),
    totalCacheBytes: 0,
    buckets: new Map<ConnectionId, ConnectionBuckets>(),
    inflightByConnection: new Map<ConnectionId, Set<InFlightEntry>>(),
    singleFlight: new Map<string, Promise<LinkPreviewInternalResult>>(),
    globalInflight: 0,
  };

  const unsubGen = onGenerationAdvanced((connectionId, _fromGen, _toGen, reason) => {
    if (CLEAR_ON_GENERATION_REASONS.has(reason)) {
      abortConnectionFetches(state, connectionId);
      evictConnectionCache(state, connectionId);
      state.buckets.delete(connectionId);
    }
  });

  const unsubFg = onForegroundChanged((_prev, next) => {
    const nextId = next?.connectionId ?? null;
    for (const connId of state.inflightByConnection.keys()) {
      if (connId !== nextId) {
        abortConnectionFetches(state, connId, 'auto');
      }
    }
  });

  registerIpc(
    'linkPreview:fetch',
    'app-global-mutate',
    async (sender, _event, rawRequest: unknown): Promise<LinkPreviewFetchResult> =>
      handleLinkPreviewFetch(state, sender.ref, rawRequest),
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
      abortConnectionFetches(state, sender.ref.connectionId);
      evictConnectionCache(state, sender.ref.connectionId);
    },
    { refusal: () => undefined }
  );

  return () => {
    unsubGen();
    unsubFg();
    for (const connId of Array.from(state.inflightByConnection.keys())) {
      abortConnectionFetches(state, connId);
    }
    state.caches.clear();
    state.connectionBytes.clear();
    state.totalCacheBytes = 0;
    state.buckets.clear();
    state.singleFlight.clear();
    state.globalInflight = 0;
  };
}
