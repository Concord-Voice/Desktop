import dns, { type LookupAddress } from 'node:dns';
import https from 'node:https';
import type http from 'node:http';
import net from 'node:net';
import {
  LINK_PREVIEW_LIMITS,
  evaluateLinkPreviewPolicy,
  isIpLiteralHost,
  normalizeDomainEntry,
  stripUrlTrackingParams,
  type LinkPreviewData,
  type LinkPreviewErrorReason,
  type LinkPreviewMediaAsset,
  type LinkPreviewPolicy,
  type LinkPreviewThumbnail,
  type LinkPreviewTrigger,
} from '../shared/linkPreview';
import { classifyAddress, isDialPermitted } from './egressPolicy';
import { extractHtmlMetadata, sniffImageMagicBytes } from './linkPreviewHtml';
import { classifyDirectMediaContentType, sniffMediaMagicBytes } from './linkPreviewMedia';
import {
  cleanInstagramMetadata,
  matchMediaProvider,
  parseItunesLookupPayload,
  parseOembedPayload,
  type MatchedMediaProvider,
  type ParsedProviderPayload,
} from './linkPreviewProviders';

const MAX_CONCURRENT_DNS_LOOKUPS = 2;
const SOCKET_TIMEOUT_MS = 5_000;
const OVERALL_TIMEOUT_MS = 10_000;
const HEAD_CLOSE_RE = /<\/head>/i;

const ALLOWED_IMAGE_CONTENT_TYPES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
]);

const ALLOWED_HTML_CONTENT_TYPES: ReadonlySet<string> = new Set([
  'text/html',
  'application/xhtml+xml',
]);

class FetchReasonError extends Error {
  readonly reason: LinkPreviewErrorReason;
  constructor(reason: LinkPreviewErrorReason) {
    super(reason);
    this.reason = reason;
  }
}

export interface DnsSemaphore {
  acquire(signal: AbortSignal): Promise<() => void>;
}

function createDnsSemaphore(maxConcurrent: number): DnsSemaphore {
  let active = 0;
  const waiters: Array<() => void> = [];

  return {
    acquire(signal: AbortSignal): Promise<() => void> {
      if (signal.aborted) {
        return Promise.reject(new FetchReasonError('timeout'));
      }
      if (active < maxConcurrent) {
        active += 1;
        let released = false;
        return Promise.resolve(() => {
          if (released) return;
          released = true;
          active -= 1;
          const next = waiters.shift();
          if (next) next();
        });
      }

      return new Promise<() => void>((resolve, reject) => {
        const onAbort = (): void => {
          const idx = waiters.indexOf(wake);
          if (idx !== -1) waiters.splice(idx, 1);
          reject(new FetchReasonError('timeout'));
        };

        const wake = (): void => {
          signal.removeEventListener('abort', onAbort);
          if (signal.aborted) {
            const next = waiters.shift();
            if (next) next();
            reject(new FetchReasonError('timeout'));
            return;
          }
          active += 1;
          let released = false;
          resolve(() => {
            if (released) return;
            released = true;
            active -= 1;
            const next = waiters.shift();
            if (next) next();
          });
        };

        signal.addEventListener('abort', onAbort, { once: true });
        waiters.push(wake);
      });
    },
  };
}

const defaultDnsSemaphore = createDnsSemaphore(MAX_CONCURRENT_DNS_LOOKUPS);

export interface LinkPreviewFetcherDeps {
  readonly resolver?: typeof dns.lookup;
  readonly dnsSemaphore?: DnsSemaphore;
  readonly signal?: AbortSignal;
  /** Test-only hooks for local https.createServer integration tests. Never exposed via IPC. */
  readonly allowTestPort?: boolean;
  readonly allowLoopbackForTestServer?: boolean;
  readonly testCa?: string | Buffer;
  readonly testRewriteSecondaryUrl?: (url: string) => string;
}

export interface LinkPreviewFetcherInput {
  readonly url: string;
  readonly trigger: LinkPreviewTrigger;
  readonly policy?: LinkPreviewPolicy;
  readonly stripTrackingParams?: boolean;
}

export type LinkPreviewInternalResult =
  | {
      readonly ok: true;
      readonly preview: LinkPreviewData;
      readonly hopDomains: readonly string[];
      readonly thumbnailDomains: readonly string[];
      readonly mediaDomains: readonly string[];
      readonly thumbnailSkippedByPolicy?: boolean;
      readonly mediaSkippedByPolicy?: boolean;
    }
  | {
      readonly ok: false;
      readonly reason: LinkPreviewErrorReason;
      readonly thumbnailSkippedByPolicy?: boolean;
      readonly mediaSkippedByPolicy?: boolean;
    };

function validateHttpsUrl(
  rawUrl: string,
  allowTestPort: boolean
): { readonly url: URL; readonly domain: string } {
  if (
    typeof rawUrl !== 'string' ||
    rawUrl.length === 0 ||
    rawUrl.length > LINK_PREVIEW_LIMITS.maxUrlLength
  ) {
    throw new FetchReasonError('invalid_url');
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new FetchReasonError('invalid_url');
  }

  if (parsed.protocol !== 'https:') {
    throw new FetchReasonError('unsupported_scheme');
  }
  if (parsed.username || parsed.password) {
    throw new FetchReasonError('invalid_url');
  }
  if (!allowTestPort && parsed.port !== '' && parsed.port !== '443') {
    throw new FetchReasonError('unsupported_scheme');
  }

  parsed.hash = '';

  const bare = parsed.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(bare) !== 0 || isIpLiteralHost(parsed.hostname)) {
    throw new FetchReasonError('blocked_address');
  }

  const literalDecision = classifyAddress(bare);
  if (literalDecision.tier !== 'invalid' && !isDialPermitted(literalDecision, false)) {
    throw new FetchReasonError('blocked_address');
  }

  const domain = normalizeDomainEntry(parsed.hostname);
  if (!domain) {
    throw new FetchReasonError('invalid_url');
  }

  return { url: parsed, domain };
}

type PinnedLookupFn = (
  hostname: string,
  options: dns.LookupOptions,
  callback: (
    err: NodeJS.ErrnoException | null,
    address: string | LookupAddress[],
    family?: number
  ) => void
) => void;

async function resolvePinnedAddresses(
  hostname: string,
  deps: LinkPreviewFetcherDeps,
  signal: AbortSignal
): Promise<PinnedLookupFn> {
  const semaphore = deps.dnsSemaphore ?? defaultDnsSemaphore;
  const resolver = deps.resolver ?? dns.lookup;
  const release = await semaphore.acquire(signal);

  let addresses: LookupAddress[];
  try {
    addresses = await new Promise<LookupAddress[]>((resolve, reject) => {
      if (signal.aborted) {
        release();
        reject(new FetchReasonError('timeout'));
        return;
      }

      let settled = false;
      const onAbort = (): void => {
        if (settled) return;
        settled = true;
        reject(new FetchReasonError('timeout'));
      };
      signal.addEventListener('abort', onAbort, { once: true });

      try {
        resolver(hostname, { all: true, verbatim: true }, (err, result) => {
          release();
          signal.removeEventListener('abort', onAbort);
          if (settled) return;
          settled = true;
          if (err) {
            reject(err);
            return;
          }
          if (Array.isArray(result) && result.length > 0) {
            resolve(result);
            return;
          }
          reject(new FetchReasonError('network_error'));
        });
      } catch (err) {
        release();
        signal.removeEventListener('abort', onAbort);
        if (!settled) {
          settled = true;
          reject(err);
        }
      }
    });
  } catch (err) {
    if (err instanceof FetchReasonError) throw err;
    throw new FetchReasonError('network_error');
  }

  if (addresses.length === 0) {
    throw new FetchReasonError('blocked_address');
  }

  for (const entry of addresses) {
    const decision = classifyAddress(entry.address);
    const permitted = isDialPermitted(
      decision,
      Boolean(
        deps.allowLoopbackForTestServer &&
        decision.tier === 'tier2' &&
        decision.reason === 'loopback'
      )
    );
    if (!permitted) {
      throw new FetchReasonError('blocked_address');
    }
  }

  const pinned = addresses.map((a) => ({ address: a.address, family: a.family }));
  return (_host, options, callback) => {
    if (options?.all) {
      callback(null, pinned);
      return;
    }
    callback(null, pinned[0].address, pinned[0].family);
  };
}

function parseContentType(header: string | undefined): {
  readonly mime: string;
  readonly charset: string;
} {
  if (!header) return { mime: '', charset: 'utf-8' };
  const parts = header.split(';');
  const mime = parts[0].trim().toLowerCase();
  let charset = 'utf-8';
  for (let i = 1; i < parts.length; i++) {
    const param = parts[i].trim();
    if (param.toLowerCase().startsWith('charset=')) {
      const raw = param
        .slice(8)
        .trim()
        .replace(/^["']|["']$/g, '')
        .toLowerCase();
      if (raw === 'utf-8' || raw === 'utf8' || raw === 'iso-8859-1' || raw === 'windows-1252') {
        charset = raw === 'utf8' ? 'utf-8' : raw;
      }
    }
  }
  return { mime, charset };
}

function createHopAgent(deps: LinkPreviewFetcherDeps): https.Agent {
  return new https.Agent({
    keepAlive: false,
    maxCachedSessions: 0,
    ...(deps.testCa ? { ca: deps.testCa } : {}),
  });
}

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

function resolveNextHop(
  location: string | undefined,
  current: URL,
  hop: number,
  maxRedirects: number,
  allowTestPort: boolean,
  policyGate: ((domain: string) => boolean) | null
): { readonly url: URL; readonly domain: string } {
  if (!location || hop >= maxRedirects) {
    throw new FetchReasonError('too_many_redirects');
  }
  let nextRaw: string;
  try {
    nextRaw = new URL(location, current).toString();
  } catch {
    throw new FetchReasonError('invalid_url');
  }
  const next = validateHttpsUrl(nextRaw, allowTestPort);
  if (policyGate && !policyGate(next.domain)) {
    throw new FetchReasonError('policy_denied');
  }
  return next;
}

async function dialSingleHop(
  target: URL,
  acceptHeader: string,
  lookup: PinnedLookupFn,
  agent: https.Agent,
  signal: AbortSignal
): Promise<http.IncomingMessage> {
  return new Promise<http.IncomingMessage>((resolve, reject) => {
    if (signal.aborted) {
      reject(new FetchReasonError('timeout'));
      return;
    }
    const req = https.request(
      target,
      {
        method: 'GET',
        headers: {
          Accept: acceptHeader,
          'Accept-Encoding': 'identity',
          'Accept-Language': 'en-US,en;q=0.5',
          'User-Agent': 'ConcordVoiceLinkPreview/1.0',
        },
        lookup: lookup as unknown as typeof dns.lookup,
        agent,
        signal,
      },
      resolve
    );
    req.setTimeout(SOCKET_TIMEOUT_MS, () => {
      req.destroy(new FetchReasonError('timeout'));
    });
    req.on('error', (err) => {
      if (err instanceof FetchReasonError) {
        reject(err);
      } else if (signal.aborted || (err as NodeJS.ErrnoException).name === 'AbortError') {
        reject(new FetchReasonError('timeout'));
      } else {
        reject(new FetchReasonError('network_error'));
      }
    });
    req.end();
  });
}

async function openHttpsWithRedirects(
  initialUrl: string,
  acceptHeader: string,
  maxRedirects: number,
  policyGate: ((domain: string) => boolean) | null,
  deps: LinkPreviewFetcherDeps,
  signal: AbortSignal
): Promise<{
  readonly response: http.IncomingMessage;
  readonly agent: https.Agent;
  readonly finalUrl: string;
  readonly finalDomain: string;
  readonly hopDomains: readonly string[];
}> {
  const allowTestPort = Boolean(deps.allowTestPort);
  let { url: current, domain: currentDomain } = validateHttpsUrl(initialUrl, allowTestPort);
  const hopDomains: string[] = [currentDomain];

  if (policyGate && !policyGate(currentDomain)) {
    throw new FetchReasonError('policy_denied');
  }

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const lookup = await resolvePinnedAddresses(current.hostname, deps, signal);
    const agent = createHopAgent(deps);

    let res: http.IncomingMessage;
    try {
      res = await dialSingleHop(current, acceptHeader, lookup, agent, signal);
    } catch (err) {
      agent.destroy();
      throw err;
    }

    const status = res.statusCode ?? 0;
    if (isRedirectStatus(status)) {
      const location = res.headers.location;
      res.resume();
      res.destroy();
      agent.destroy();
      const next = resolveNextHop(location, current, hop, maxRedirects, allowTestPort, policyGate);
      hopDomains.push(next.domain);
      current = next.url;
      currentDomain = next.domain;
      continue;
    }

    if (status < 200 || status >= 300) {
      res.resume();
      res.destroy();
      agent.destroy();
      throw new FetchReasonError('network_error');
    }

    return {
      response: res,
      agent,
      finalUrl: current.toString(),
      finalDomain: currentDomain,
      hopDomains,
    };
  }

  throw new FetchReasonError('too_many_redirects');
}

async function readBoundedHtml(
  res: http.IncomingMessage,
  charset: string,
  signal: AbortSignal
): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (err?: unknown): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      if (err) {
        reject(err instanceof Error ? err : new FetchReasonError('network_error'));
      } else {
        resolve();
      }
    };

    const onAbort = (): void => {
      res.destroy();
      finish(new FetchReasonError('timeout'));
    };
    signal.addEventListener('abort', onAbort, { once: true });

    res.on('data', (chunk: Buffer) => {
      if (settled) return;
      const remaining = LINK_PREVIEW_LIMITS.maxHtmlBytes - total;
      if (remaining <= 0) {
        res.destroy();
        finish();
        return;
      }
      const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
      chunks.push(slice);
      total += slice.length;

      // Early abort once </head> is present so we don't download megabytes of body HTML.
      const tailWindow = Buffer.concat(chunks.slice(-2)).toString('latin1');
      if (HEAD_CLOSE_RE.test(tailWindow) || total >= LINK_PREVIEW_LIMITS.maxHtmlBytes) {
        res.destroy();
        finish();
      }
    });

    res.on('end', () => finish());
    res.on('close', () => finish());
    res.on('error', (err) => {
      if (settled) return;
      if (signal.aborted) {
        finish(new FetchReasonError('timeout'));
      } else {
        finish(err);
      }
    });
  });

  const buffer = Buffer.concat(chunks);
  try {
    return new TextDecoder(charset).decode(buffer);
  } catch {
    return new TextDecoder('utf-8').decode(buffer);
  }
}

async function fetchThumbnailBestEffort(
  imageUrl: string,
  policyGate: ((domain: string) => boolean) | null,
  deps: LinkPreviewFetcherDeps,
  signal: AbortSignal
): Promise<{
  readonly thumbnail: LinkPreviewThumbnail | null;
  readonly thumbnailDomains: readonly string[];
  readonly skippedByPolicy?: boolean;
}> {
  try {
    const { response, agent, hopDomains } = await openHttpsWithRedirects(
      imageUrl,
      'image/png,image/jpeg,image/webp,image/gif;q=0.9',
      LINK_PREVIEW_LIMITS.maxThumbnailRedirects,
      policyGate,
      deps,
      signal
    );

    try {
      const contentLengthHeader = response.headers['content-length'];
      if (contentLengthHeader) {
        const declared = Number.parseInt(contentLengthHeader, 10);
        if (Number.isFinite(declared) && declared > LINK_PREVIEW_LIMITS.maxThumbnailBytes) {
          response.resume();
          response.destroy();
          return { thumbnail: null, thumbnailDomains: hopDomains };
        }
      }

      const { mime } = parseContentType(response.headers['content-type']);
      if (!ALLOWED_IMAGE_CONTENT_TYPES.has(mime)) {
        response.resume();
        response.destroy();
        return { thumbnail: null, thumbnailDomains: hopDomains };
      }

      const { bytes } = await readBoundedBytes(
        response,
        LINK_PREVIEW_LIMITS.maxThumbnailBytes,
        signal
      );
      if (!bytes) {
        return { thumbnail: null, thumbnailDomains: hopDomains };
      }

      const sniffedMime = sniffImageMagicBytes(bytes);
      if (!sniffedMime) {
        return { thumbnail: null, thumbnailDomains: hopDomains };
      }

      return {
        thumbnail: { bytes, mimeType: sniffedMime },
        thumbnailDomains: hopDomains,
      };
    } finally {
      agent.destroy();
    }
  } catch (err) {
    if (err instanceof FetchReasonError && err.reason === 'policy_denied') {
      return { thumbnail: null, thumbnailDomains: [], skippedByPolicy: true };
    }
    return { thumbnail: null, thumbnailDomains: [] };
  }
}

function createThumbPolicyGate(
  autoPolicy: LinkPreviewPolicy | undefined
): ((domain: string) => boolean) | null {
  if (!autoPolicy) return null;
  return (domain: string): boolean => {
    if (autoPolicy.mode === 'allow_exceptions' || autoPolicy.mode === 'deny_exceptions') {
      return evaluateLinkPreviewPolicy(domain, autoPolicy) === 'allow';
    }
    return true;
  };
}

async function readBoundedBytes(
  response: http.IncomingMessage,
  maxBytes: number,
  signal: AbortSignal
): Promise<{ readonly bytes: Uint8Array | null; readonly exceeded: boolean }> {
  const chunks: Buffer[] = [];
  let total = 0;
  const exceeded = await new Promise<boolean>((resolve, reject) => {
    let settled = false;
    const finish = (err?: unknown, tooBig = false): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      if (err) reject(err instanceof Error ? err : new FetchReasonError('network_error'));
      else resolve(tooBig);
    };
    const onAbort = (): void => {
      response.destroy();
      finish(new FetchReasonError('timeout'));
    };
    signal.addEventListener('abort', onAbort, { once: true });

    response.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        response.destroy();
        finish(undefined, true);
        return;
      }
      chunks.push(chunk);
    });
    response.on('end', () => finish(undefined, false));
    response.on('close', () => finish(undefined, true));
    response.on('error', (err) => finish(err));
  });

  if (exceeded) return { bytes: null, exceeded: true };
  return { bytes: new Uint8Array(Buffer.concat(chunks)), exceeded: false };
}

async function fetchJsonBestEffort(
  rawUrl: string,
  policyGate: ((domain: string) => boolean) | null,
  deps: LinkPreviewFetcherDeps,
  signal: AbortSignal
): Promise<{
  readonly json: unknown;
  readonly hopDomains: readonly string[];
  readonly skippedByPolicy?: boolean;
}> {
  const targetUrl = deps.testRewriteSecondaryUrl ? deps.testRewriteSecondaryUrl(rawUrl) : rawUrl;
  try {
    const { response, agent, hopDomains } = await openHttpsWithRedirects(
      targetUrl,
      'application/json',
      LINK_PREVIEW_LIMITS.maxThumbnailRedirects,
      policyGate,
      deps,
      signal
    );
    try {
      const { mime, charset } = parseContentType(response.headers['content-type']);
      if (mime !== 'application/json' && mime !== 'text/javascript' && mime !== 'text/plain') {
        response.resume();
        response.destroy();
        return { json: null, hopDomains };
      }
      const { bytes } = await readBoundedBytes(
        response,
        LINK_PREVIEW_LIMITS.maxOembedJsonBytes,
        signal
      );
      if (!bytes) return { json: null, hopDomains };
      const text = new TextDecoder(charset).decode(bytes);
      return { json: JSON.parse(text) as unknown, hopDomains };
    } finally {
      agent.destroy();
    }
  } catch (err) {
    if (err instanceof FetchReasonError && err.reason === 'policy_denied') {
      return { json: null, hopDomains: [], skippedByPolicy: true };
    }
    return { json: null, hopDomains: [] };
  }
}

async function fetchAudioBestEffort(
  rawAudioUrl: string,
  policyGate: ((domain: string) => boolean) | null,
  deps: LinkPreviewFetcherDeps,
  signal: AbortSignal
): Promise<{
  readonly media: LinkPreviewMediaAsset | null;
  readonly mediaDomains: readonly string[];
  readonly skippedByPolicy?: boolean;
}> {
  const targetUrl = deps.testRewriteSecondaryUrl
    ? deps.testRewriteSecondaryUrl(rawAudioUrl)
    : rawAudioUrl;
  try {
    const { response, agent, hopDomains } = await openHttpsWithRedirects(
      targetUrl,
      'audio/mp4,audio/mpeg,audio/ogg,audio/webm;q=0.9',
      LINK_PREVIEW_LIMITS.maxThumbnailRedirects,
      policyGate,
      deps,
      signal
    );
    try {
      const { mime } = parseContentType(response.headers['content-type']);
      const cls = classifyDirectMediaContentType(mime);
      if (cls?.kind !== 'audio') {
        response.resume();
        response.destroy();
        return { media: null, mediaDomains: hopDomains };
      }
      const declared = Number.parseInt(response.headers['content-length'] ?? '', 10);
      if (Number.isFinite(declared) && declared > cls.maxBytes) {
        response.resume();
        response.destroy();
        return { media: null, mediaDomains: hopDomains };
      }
      const { bytes } = await readBoundedBytes(response, cls.maxBytes, signal);
      if (!bytes) return { media: null, mediaDomains: hopDomains };
      const sniffed = sniffMediaMagicBytes(bytes, 'audio');
      if (!sniffed) return { media: null, mediaDomains: hopDomains };
      return {
        media: { bytes, mimeType: sniffed, kind: 'audio' },
        mediaDomains: hopDomains,
      };
    } finally {
      agent.destroy();
    }
  } catch (err) {
    if (err instanceof FetchReasonError && err.reason === 'policy_denied') {
      return { media: null, mediaDomains: [], skippedByPolicy: true };
    }
    return { media: null, mediaDomains: [] };
  }
}

async function fetchDirectMediaFromHop(
  requestedUrl: string,
  htmlHop: Awaited<ReturnType<typeof openHttpsWithRedirects>>,
  kind: 'image' | 'audio' | 'video',
  maxBytes: number,
  deadline: AbortSignal
): Promise<LinkPreviewInternalResult> {
  try {
    const declared = Number.parseInt(htmlHop.response.headers['content-length'] ?? '', 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      htmlHop.response.resume();
      htmlHop.response.destroy();
      return { ok: false, reason: 'unsupported_content' };
    }
    const { bytes } = await readBoundedBytes(htmlHop.response, maxBytes, deadline);
    if (!bytes) return { ok: false, reason: 'unsupported_content' };
    const sniffed = sniffMediaMagicBytes(bytes, kind);
    if (!sniffed) return { ok: false, reason: 'unsupported_content' };
    const rawSegment = new URL(htmlHop.finalUrl).pathname.split('/').at(-1) ?? '';
    const fileLabel =
      rawSegment
        .replace(/[\u0000-\u001f\u007f]+/g, '')
        .slice(0, LINK_PREVIEW_LIMITS.maxTitleChars) || htmlHop.finalDomain;
    return {
      ok: true,
      preview: {
        requestedUrl,
        finalUrl: htmlHop.finalUrl,
        finalDomain: htmlHop.finalDomain,
        title: fileLabel,
        description: null,
        siteName: htmlHop.finalDomain,
        thumbnail: null,
        kind,
        media: { bytes, mimeType: sniffed, kind },
      },
      hopDomains: htmlHop.hopDomains,
      thumbnailDomains: [],
      mediaDomains: htmlHop.hopDomains,
    };
  } finally {
    htmlHop.agent.destroy();
  }
}

async function tryFetchProviderPreview(
  requestedUrl: string,
  matched: MatchedMediaProvider,
  autoPolicyGate: ((domain: string) => boolean) | null,
  thumbPolicyGate: ((domain: string) => boolean) | null,
  deps: LinkPreviewFetcherDeps,
  deadline: AbortSignal
): Promise<LinkPreviewInternalResult | null> {
  const endpointUrl = matched.oembedUrl ?? matched.itunesLookupUrl;
  if (!endpointUrl) return null;

  const endpointHost = new URL(endpointUrl).hostname;
  if (autoPolicyGate && !autoPolicyGate(endpointHost)) {
    return null;
  }

  const jsonRes = await fetchJsonBestEffort(endpointUrl, autoPolicyGate, deps, deadline);
  if (!jsonRes.json) return null;

  const parsed: ParsedProviderPayload | null = matched.itunesLookupUrl
    ? parseItunesLookupPayload(jsonRes.json, matched.itunesTargetId)
    : parseOembedPayload(jsonRes.json, matched.siteName);
  if (!parsed) return null;

  let thumbnail: LinkPreviewThumbnail | null = null;
  let thumbnailDomains: readonly string[] = [];
  let thumbnailSkippedByPolicy = false;
  if (parsed.thumbnailUrl && !deadline.aborted) {
    const thumbTarget = deps.testRewriteSecondaryUrl
      ? deps.testRewriteSecondaryUrl(parsed.thumbnailUrl)
      : parsed.thumbnailUrl;
    const thumbRes = await fetchThumbnailBestEffort(thumbTarget, thumbPolicyGate, deps, deadline);
    thumbnail = thumbRes.thumbnail;
    thumbnailDomains = thumbRes.thumbnailDomains;
    thumbnailSkippedByPolicy = Boolean(thumbRes.skippedByPolicy);
  }

  let media: LinkPreviewMediaAsset | null = null;
  let mediaDomains: readonly string[] = [];
  let mediaSkippedByPolicy = false;
  if (parsed.audioPreviewUrl && !deadline.aborted) {
    const audioRes = await fetchAudioBestEffort(
      parsed.audioPreviewUrl,
      thumbPolicyGate,
      deps,
      deadline
    );
    media = audioRes.media;
    mediaDomains = audioRes.mediaDomains;
    mediaSkippedByPolicy = Boolean(audioRes.skippedByPolicy);
  }

  const parsedHost = new URL(requestedUrl).hostname;
  return {
    ok: true,
    preview: {
      requestedUrl,
      finalUrl: requestedUrl,
      finalDomain: parsedHost,
      title: parsed.title,
      description: null,
      siteName: parsed.siteName ?? matched.siteName,
      thumbnail,
      kind: 'rich_media',
      mediaMeta: {
        provider: matched.provider,
        mediaType: matched.mediaType,
        authorName: parsed.authorName,
        collectionName: parsed.collectionName,
        durationSeconds: parsed.durationSeconds,
        aspectRatio: matched.aspectRatio,
      },
      ...(media ? { media } : {}),
    },
    hopDomains: [parsedHost],
    thumbnailDomains,
    mediaDomains: [...jsonRes.hopDomains, ...mediaDomains],
    ...(thumbnailSkippedByPolicy ? { thumbnailSkippedByPolicy: true } : {}),
    ...(mediaSkippedByPolicy ? { mediaSkippedByPolicy: true } : {}),
  };
}

function buildLinkPreviewResult(
  requestedUrl: string,
  htmlHop: Awaited<ReturnType<typeof openHttpsWithRedirects>>,
  meta: ReturnType<typeof extractHtmlMetadata>,
  thumbRes: Awaited<ReturnType<typeof fetchThumbnailBestEffort>>,
  audioRes: Awaited<ReturnType<typeof fetchAudioBestEffort>>,
  matched: MatchedMediaProvider | null
): LinkPreviewInternalResult {
  const { thumbnail, thumbnailDomains, skippedByPolicy: thumbSkipped } = thumbRes;
  const { media, mediaDomains, skippedByPolicy: mediaSkipped } = audioRes;
  const igCleaned =
    matched?.provider === 'instagram' ? cleanInstagramMetadata(meta, matched.mediaType) : null;
  const title = igCleaned ? igCleaned.title : meta.title;
  const description = igCleaned ? igCleaned.description : meta.description;

  if (!title && !description && !thumbnail && !media) {
    return {
      ok: false,
      reason: 'no_metadata',
      ...(thumbSkipped ? { thumbnailSkippedByPolicy: true } : {}),
      ...(mediaSkipped ? { mediaSkippedByPolicy: true } : {}),
    };
  }
  return {
    ok: true,
    preview: {
      requestedUrl,
      finalUrl: htmlHop.finalUrl,
      finalDomain: htmlHop.finalDomain,
      title,
      description,
      siteName: matched?.siteName ?? meta.siteName,
      thumbnail,
      ...(matched
        ? {
            kind: 'rich_media',
            mediaMeta: {
              provider: matched.provider,
              mediaType: matched.mediaType,
              authorName: igCleaned?.authorName ?? null,
              durationSeconds: meta.durationSeconds,
              aspectRatio: matched.aspectRatio,
            },
          }
        : { kind: 'link' }),
      ...(media ? { media } : {}),
    },
    hopDomains: htmlHop.hopDomains,
    thumbnailDomains,
    mediaDomains,
    ...(thumbSkipped ? { thumbnailSkippedByPolicy: true } : {}),
    ...(mediaSkipped ? { mediaSkippedByPolicy: true } : {}),
  };
}

interface HtmlFetchContext {
  readonly mime: string;
  readonly charset: string;
  readonly matched: MatchedMediaProvider | null;
  readonly thumbPolicyGate: ((domain: string) => boolean) | null;
  readonly deps: LinkPreviewFetcherDeps;
  readonly deadline: AbortSignal;
}

async function fetchHtmlLinkPreview(
  effectiveUrl: string,
  htmlHop: Awaited<ReturnType<typeof openHttpsWithRedirects>>,
  ctx: HtmlFetchContext
): Promise<LinkPreviewInternalResult> {
  let html: string;
  try {
    if (!ALLOWED_HTML_CONTENT_TYPES.has(ctx.mime)) {
      htmlHop.response.resume();
      htmlHop.response.destroy();
      return { ok: false, reason: 'unsupported_content' };
    }
    html = await readBoundedHtml(htmlHop.response, ctx.charset, ctx.deadline);
  } finally {
    htmlHop.agent.destroy();
  }

  const meta = extractHtmlMetadata(html, htmlHop.finalUrl);
  const thumbRes =
    meta.imageUrl && !ctx.deadline.aborted
      ? await fetchThumbnailBestEffort(meta.imageUrl, ctx.thumbPolicyGate, ctx.deps, ctx.deadline)
      : { thumbnail: null, thumbnailDomains: [] };
  const audioRes =
    ctx.matched?.prefersHtmlAudio && meta.audioUrl && !ctx.deadline.aborted
      ? await fetchAudioBestEffort(meta.audioUrl, ctx.thumbPolicyGate, ctx.deps, ctx.deadline)
      : { media: null, mediaDomains: [] };

  return buildLinkPreviewResult(effectiveUrl, htmlHop, meta, thumbRes, audioRes, ctx.matched);
}

function mapFetchError(err: unknown, deadline: AbortSignal): LinkPreviewInternalResult {
  if (err instanceof FetchReasonError) {
    return { ok: false, reason: err.reason };
  }
  if (deadline.aborted) {
    return { ok: false, reason: 'timeout' };
  }
  return { ok: false, reason: 'network_error' };
}

export async function fetchLinkPreview(
  input: LinkPreviewFetcherInput,
  deps: LinkPreviewFetcherDeps = {}
): Promise<LinkPreviewInternalResult> {
  const overall = AbortSignal.timeout(OVERALL_TIMEOUT_MS);
  const deadline = deps.signal ? AbortSignal.any([deps.signal, overall]) : overall;
  const effectiveUrl =
    input.stripTrackingParams === false ? input.url : stripUrlTrackingParams(input.url);

  const autoPolicy = input.trigger === 'auto' ? input.policy : undefined;
  const autoPolicyGate = autoPolicy
    ? (domain: string): boolean => evaluateLinkPreviewPolicy(domain, autoPolicy) === 'allow'
    : null;
  const thumbPolicyGate = createThumbPolicyGate(autoPolicy);

  try {
    const validated = validateHttpsUrl(effectiveUrl, Boolean(deps.allowTestPort));
    const matched = matchMediaProvider(validated.url);
    if (matched) {
      const providerResult = await tryFetchProviderPreview(
        validated.url.toString(),
        matched,
        autoPolicyGate,
        thumbPolicyGate,
        deps,
        deadline
      );
      if (providerResult) return providerResult;
    }

    const htmlHop = await openHttpsWithRedirects(
      validated.url.toString(),
      'text/html,application/xhtml+xml,image/*,audio/*,video/*;q=0.9',
      LINK_PREVIEW_LIMITS.maxHtmlRedirects,
      autoPolicyGate,
      deps,
      deadline
    );

    const { mime, charset } = parseContentType(htmlHop.response.headers['content-type']);
    const directClass = classifyDirectMediaContentType(mime);
    if (directClass) {
      return await fetchDirectMediaFromHop(
        effectiveUrl,
        htmlHop,
        directClass.kind,
        directClass.maxBytes,
        deadline
      );
    }

    return await fetchHtmlLinkPreview(effectiveUrl, htmlHop, {
      mime,
      charset,
      matched,
      thumbPolicyGate,
      deps,
      deadline,
    });
  } catch (err) {
    return mapFetchError(err, deadline);
  }
}
