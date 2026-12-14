import dns, { type LookupAddress } from 'node:dns';
import https from 'node:https';
import type http from 'node:http';
import net from 'node:net';
import {
  LINK_PREVIEW_LIMITS,
  evaluateLinkPreviewPolicy,
  isIpLiteralHost,
  normalizeDomainEntry,
  type LinkPreviewData,
  type LinkPreviewErrorReason,
  type LinkPreviewPolicy,
  type LinkPreviewThumbnail,
  type LinkPreviewTrigger,
} from '../shared/linkPreview';
import { classifyAddress, isDialPermitted } from './egressPolicy';
import { extractHtmlMetadata, sniffImageMagicBytes } from './linkPreviewHtml';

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
}

export interface LinkPreviewFetcherInput {
  readonly url: string;
  readonly trigger: LinkPreviewTrigger;
  readonly policy?: LinkPreviewPolicy;
}

export type LinkPreviewInternalResult =
  | {
      readonly ok: true;
      readonly preview: LinkPreviewData;
      readonly hopDomains: readonly string[];
      readonly thumbnailDomains: readonly string[];
      readonly thumbnailSkippedByPolicy?: boolean;
    }
  | {
      readonly ok: false;
      readonly reason: LinkPreviewErrorReason;
      readonly thumbnailSkippedByPolicy?: boolean;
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
          if (total > LINK_PREVIEW_LIMITS.maxThumbnailBytes) {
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

      if (exceeded) {
        return { thumbnail: null, thumbnailDomains: hopDomains };
      }

      const bytes = new Uint8Array(Buffer.concat(chunks));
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

async function readHtmlFromHop(
  htmlHop: Awaited<ReturnType<typeof openHttpsWithRedirects>>,
  deadline: AbortSignal
): Promise<string | null> {
  try {
    const { mime, charset } = parseContentType(htmlHop.response.headers['content-type']);
    if (!ALLOWED_HTML_CONTENT_TYPES.has(mime)) {
      htmlHop.response.resume();
      htmlHop.response.destroy();
      return null;
    }
    return await readBoundedHtml(htmlHop.response, charset, deadline);
  } finally {
    htmlHop.agent.destroy();
  }
}

function buildLinkPreviewResult(
  requestedUrl: string,
  htmlHop: Awaited<ReturnType<typeof openHttpsWithRedirects>>,
  meta: ReturnType<typeof extractHtmlMetadata>,
  thumbRes: Awaited<ReturnType<typeof fetchThumbnailBestEffort>>
): LinkPreviewInternalResult {
  const { thumbnail, thumbnailDomains, skippedByPolicy } = thumbRes;
  if (!meta.title && !meta.description && !thumbnail) {
    return {
      ok: false,
      reason: 'no_metadata',
      ...(skippedByPolicy ? { thumbnailSkippedByPolicy: true } : {}),
    };
  }
  return {
    ok: true,
    preview: {
      requestedUrl,
      finalUrl: htmlHop.finalUrl,
      finalDomain: htmlHop.finalDomain,
      title: meta.title,
      description: meta.description,
      siteName: meta.siteName,
      thumbnail,
    },
    hopDomains: htmlHop.hopDomains,
    thumbnailDomains,
    ...(skippedByPolicy ? { thumbnailSkippedByPolicy: true } : {}),
  };
}

export async function fetchLinkPreview(
  input: LinkPreviewFetcherInput,
  deps: LinkPreviewFetcherDeps = {}
): Promise<LinkPreviewInternalResult> {
  const overall = AbortSignal.timeout(OVERALL_TIMEOUT_MS);
  const deadline = deps.signal ? AbortSignal.any([deps.signal, overall]) : overall;

  const autoPolicy = input.trigger === 'auto' ? input.policy : undefined;
  const autoPolicyGate = autoPolicy
    ? (domain: string): boolean => evaluateLinkPreviewPolicy(domain, autoPolicy) === 'allow'
    : null;

  try {
    const htmlHop = await openHttpsWithRedirects(
      input.url,
      'text/html,application/xhtml+xml;q=0.9',
      LINK_PREVIEW_LIMITS.maxHtmlRedirects,
      autoPolicyGate,
      deps,
      deadline
    );

    const html = await readHtmlFromHop(htmlHop, deadline);
    if (html === null) {
      return { ok: false, reason: 'unsupported_content' };
    }
    const meta = extractHtmlMetadata(html, htmlHop.finalUrl);

    const thumbRes =
      meta.imageUrl && !deadline.aborted
        ? await fetchThumbnailBestEffort(
            meta.imageUrl,
            createThumbPolicyGate(autoPolicy),
            deps,
            deadline
          )
        : { thumbnail: null, thumbnailDomains: [] };

    return buildLinkPreviewResult(input.url, htmlHop, meta, thumbRes);
  } catch (err) {
    if (err instanceof FetchReasonError) {
      return { ok: false, reason: err.reason };
    }
    if (deadline.aborted) {
      return { ok: false, reason: 'timeout' };
    }
    return { ok: false, reason: 'network_error' };
  }
}
