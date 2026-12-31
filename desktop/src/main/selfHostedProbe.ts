import { app } from 'electron';
import { classifyAddress } from './egressPolicy';
import {
  EgressDeniedError,
  PROBE_LOOKUP_BUSY,
  guardedRequest,
  probeResolver,
  type GuardedResponse,
} from './guardedRequest';
import {
  IPC_CONTRACT_VERSION,
  type SelfHostedProbeInput,
  type SelfHostedProbeResult,
} from './ipcContract';
import { isTier2DialApproved } from './selfHostedProfile';
import { parseSelfHostedRelayHost } from './selfHostedConnectBroker';
import {
  normalizeSelfHostedEndpoint,
  type NormalizedSelfHostedEndpoint,
} from '../shared/selfHostedEndpoint';
import {
  parseServiceDescriptor,
  synthesizeLegacyServiceDescriptor,
  type ServiceDescriptorSnapshot,
} from '../shared/serviceDescriptor';
import { evaluateServiceCompatibility } from '../shared/serviceCompatibility';

// `headers` only. The pre-#2354 shape also declared `credentials: 'omit'` and
// `redirect: 'manual'`, which the guarded fetcher never consumed: guardedRequest has no
// cookie jar at all, and it FOLLOWS up to 3 redirects, re-running full egress admission
// on each hop and refusing any cross-origin one, rather than surfacing the 3xx. A
// self-hosted server that 301s /api/v1/client/config therefore probes successfully —
// defensible, but `redirect: 'manual'` said the opposite, so the inert options are gone.
type ProbeFetch = (url: string, init: { headers: { Accept: string } }) => Promise<GuardedResponse>;

type NormalizedSelfHostedUrl = NormalizedSelfHostedEndpoint;

class HttpStatusError extends Error {
  constructor(public readonly status: number) {
    super(`HTTP ${status}`);
  }
}

const LEGACY_FALLBACK_STATUSES = new Set([404, 405, 501]);

const REQUEST_INIT = {
  headers: { Accept: 'application/json' },
};

function error(code: string, message: string): SelfHostedProbeResult {
  return { status: 'error', code, message };
}

// Recognises `localhost` (name) OR any loopback IP literal (127.0.0.0/8, ::1) so http
// is permitted for the whole loopback class — not just the exact strings the old
// isLocalhost matched. classifyAddress runs only for IP literals; hostnames fall through.
function isHttpAllowedHost(hostname: string): boolean {
  if (hostname.toLowerCase() === 'localhost') return true;
  const decision = classifyAddress(hostname.replace(/^\[|\]$/g, ''));
  return decision.tier === 'tier2' && decision.reason === 'loopback';
}

// Both discovery endpoints must answer with a bounded JSON object. This is a
// PASS-THROUGH parser, not a projection: the probe forwards the server's own
// payload to the renderer, so narrowing it here would silently drop fields.
const MAX_JSON_KEYS = 200;

// JSON.parse creates a literal `__proto__` as an OWN property and structured clone
// preserves it across the IPC hop, so a server-chosen `__proto__` would ride the
// pass-through into the renderer. Inert while the renderer reads only `apiBase`, but the
// pass-through exists to be extended, and the first `Object.assign({}, clientConfig)`
// downstream is CWE-1321. Strip at the boundary that owns the bound.
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function boundedObject(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (keys.length > MAX_JSON_KEYS) return null;
  const safe: Record<string, unknown> = {};
  for (const key of keys) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    safe[key] = obj[key];
  }
  return safe;
}

export function parseClientConfig(value: unknown): Record<string, unknown> | null {
  return boundedObject(value);
}

export function parseCapabilities(value: unknown): Record<string, unknown> | null {
  return boundedObject(value);
}

/**
 * The media-plane URL is supplied by the already origin-pinned client-config response.
 * Keep its parsing stricter than user-entered server input: configuration must name an
 * absolute HTTP(S) origin and cannot silently acquire a default scheme.
 */
export function parseAdvertisedMediaOrigin(clientConfig: unknown): string | null {
  return parseSelfHostedMediaEndpoint(parseClientConfig(clientConfig)?.mediaPlaneUrl);
}

/** One absolute HTTP(S) endpoint syntax for discovery and the eventual Socket.IO join. */
export function parseSelfHostedMediaEndpoint(value: unknown): string | null {
  if (
    typeof value !== 'string' ||
    value.length > 2048 ||
    !/^https?:\/\/[^/?#]/i.test(value) ||
    /[\s\\]/u.test(value)
  ) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (
    parsed.username ||
    parsed.password ||
    parsed.hash ||
    (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
    parsed.origin === 'null'
  ) {
    return null;
  }
  const normalized = normalizeSelfHostedUrl(parsed.origin);
  return normalized.ok ? normalized.apiBase : null;
}

export interface SelfHostedMediaProposal {
  readonly mediaOrigin: string | null;
  readonly relayHost: string | null;
}

/** A proposal only. The caller checks paired consent and the broker checks each numeric peer. */
export async function discoverSelfHostedMedia(
  apiBase: string,
  fetcher?: ProbeFetch
): Promise<SelfHostedMediaProposal> {
  const result = await probeSelfHostedServer(apiBase, fetcher);
  if (result.status !== 'ok') return { mediaOrigin: null, relayHost: null };
  return {
    mediaOrigin: parseAdvertisedMediaOrigin(result.clientConfig),
    relayHost: parseSelfHostedRelayHost(result.descriptor?.media.turn.host),
  };
}

export function normalizeSelfHostedUrl(
  value: string | SelfHostedProbeInput
): NormalizedSelfHostedUrl {
  const input = typeof value === 'string' ? value : { url: value.url, port: value.port };
  const result = normalizeSelfHostedEndpoint(input);
  if (!result.ok) return result;
  const parsed = new URL(result.apiBase);
  if (parsed.protocol === 'http:' && !isHttpAllowedHost(parsed.hostname)) {
    return {
      ok: false,
      code: 'https_required',
      message: 'Self-hosted servers must use HTTPS unless the host is localhost.',
    };
  }
  return result;
}

async function fetchJson(apiBase: string, endpoint: string, fetcher: ProbeFetch): Promise<unknown> {
  const response = await fetcher(`${apiBase}${endpoint}`, REQUEST_INIT);
  if (!response.ok) {
    throw new HttpStatusError(response.status);
  }
  // Mandatory origin pin (#2354): an absent response.url is a failure. The pre-#2354
  // guard was `if (response.url && …)`, so a transport that reported no URL skipped
  // the check entirely.
  if (!response.url || new URL(response.url).origin !== apiBase) {
    throw new Error('Probe response origin changed');
  }
  return response.json();
}

// PII-safe (`internal-reference`): the probe target is renderer-supplied
// and may be a hostname or address, so only the fixed outcome code is logged — never
// the URL, the resolved address, or the raw error object.
function logProbeFailure(code: string): void {
  console.warn('Self-hosted probe request failed:', { code });
}

// The two egress tiers carry different verdicts and must not share one wire code.
// `address_not_allowed` is the renderer's TERMINAL "Concord can never connect"
// copy, which is only true of tier 1. A tier-2 denial means the exact origin is
// not on the durable approved list — the approvable self-hosting case, recoverable
// by re-running the approval ceremony — so it reports `origin_not_approved` with an
// empty message. Two consequences, both load-bearing: a self-hoster is never told
// their own server is permanently unreachable, and a tier-2 reason token
// (`loopback`/`private`/`ula`/`cgnat` — all forbidden renderer vocabulary) can no
// longer ride the tier-1 code into a renderer-visible string.
function egressDenialResult(err: EgressDeniedError): SelfHostedProbeResult {
  if (err.tier === 'tier1') {
    logProbeFailure('address_not_allowed');
    return error('address_not_allowed', err.reason ?? 'reserved');
  }
  logProbeFailure('origin_not_approved');
  return error('origin_not_approved', '');
}

function currentClientDesktopVersion(): string {
  try {
    return app?.getVersion?.() ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

export interface ProbeSelfHostedOptions {
  pinnedAddresses?: readonly string[];
  fetcher?: ProbeFetch;
  desktopVersion?: string;
  ipcContractVersion?: number;
}

function mapProbeFetchError(
  err: unknown,
  fallbackCode: Extract<SelfHostedProbeResult, { status: 'error' }>['code'],
  fallbackMessage: string
): SelfHostedProbeResult {
  if (err instanceof EgressDeniedError) {
    return egressDenialResult(err);
  }
  if ((err as NodeJS.ErrnoException)?.code === PROBE_LOOKUP_BUSY) {
    logProbeFailure('busy');
    return error('busy', '');
  }
  logProbeFailure(fallbackCode);
  return error(fallbackCode, fallbackMessage);
}

async function fetchDescriptorEndpoint(
  apiBase: string,
  fetcher: ProbeFetch
): Promise<
  | { kind: 'ok'; descriptor: ServiceDescriptorSnapshot }
  | { kind: 'fallback' }
  | { kind: 'error'; result: SelfHostedProbeResult }
> {
  try {
    const rawDescriptor = await fetchJson(apiBase, '/api/v1/service/descriptor', fetcher);
    const parsedDescriptor = parseServiceDescriptor(rawDescriptor);
    if (!parsedDescriptor.ok) {
      logProbeFailure(parsedDescriptor.reason);
      return { kind: 'error', result: error(parsedDescriptor.reason, '') };
    }
    return { kind: 'ok', descriptor: parsedDescriptor.descriptor };
  } catch (err) {
    if (err instanceof HttpStatusError && LEGACY_FALLBACK_STATUSES.has(err.status)) {
      return { kind: 'fallback' };
    }
    return {
      kind: 'error',
      result: mapProbeFetchError(
        err,
        'descriptor_failed',
        'Could not load /api/v1/service/descriptor from the self-hosted server.'
      ),
    };
  }
}

async function fetchLegacyDiscoveryEndpoints(
  apiBase: string,
  fetcher: ProbeFetch
): Promise<
  | {
      kind: 'ok';
      descriptor: ServiceDescriptorSnapshot;
      clientConfig: Record<string, unknown>;
      capabilities: Record<string, unknown>;
    }
  | { kind: 'error'; result: SelfHostedProbeResult }
> {
  let clientConfig: Record<string, unknown> | null;
  try {
    clientConfig = parseClientConfig(await fetchJson(apiBase, '/api/v1/client/config', fetcher));
  } catch (err) {
    return {
      kind: 'error',
      result: mapProbeFetchError(
        err,
        'client_config_failed',
        'Could not load /api/v1/client/config from the self-hosted server.'
      ),
    };
  }
  if (!clientConfig) {
    logProbeFailure('client_config_failed');
    return {
      kind: 'error',
      result: error('client_config_failed', 'The server did not respond like a Concord server.'),
    };
  }

  let capabilities: Record<string, unknown> | null;
  try {
    capabilities = parseCapabilities(
      await fetchJson(apiBase, '/api/v1/server/capabilities', fetcher)
    );
  } catch (err) {
    return {
      kind: 'error',
      result: mapProbeFetchError(
        err,
        'capabilities_failed',
        'Could not load /api/v1/server/capabilities from the self-hosted server.'
      ),
    };
  }
  if (!capabilities) {
    logProbeFailure('capabilities_failed');
    return {
      kind: 'error',
      result: error('capabilities_failed', 'The server did not respond like a Concord server.'),
    };
  }

  return {
    kind: 'ok',
    clientConfig,
    capabilities,
    descriptor: synthesizeLegacyServiceDescriptor(
      clientConfig,
      capabilities,
      parseAdvertisedMediaOrigin(clientConfig) !== null
    ),
  };
}

export async function probeSelfHostedServer(
  value: string | SelfHostedProbeInput,
  fetcherOrOpts?: ProbeFetch | ProbeSelfHostedOptions,
  desktopVersionArg?: string,
  ipcContractVersionArg?: number
): Promise<SelfHostedProbeResult> {
  const opts: ProbeSelfHostedOptions =
    typeof fetcherOrOpts === 'function' ? { fetcher: fetcherOrOpts } : (fetcherOrOpts ?? {});
  const desktopVersion = desktopVersionArg ?? opts.desktopVersion ?? currentClientDesktopVersion();
  const ipcContractVersion =
    ipcContractVersionArg ?? opts.ipcContractVersion ?? IPC_CONTRACT_VERSION;
  const fetcher: ProbeFetch =
    opts.fetcher ??
    ((url, init) =>
      guardedRequest(url, {
        method: 'GET',
        headers: init.headers,
        resolver: probeResolver,
        pinnedAddresses: opts.pinnedAddresses,
        // Dialling a tier-2 address needs an approval TAKEN AT tier 2, not merely
        // origin trust minted by a ceremony that resolved to a public address.
        isOriginApproved: (origin) => isTier2DialApproved(origin),
      }));
  const normalized = normalizeSelfHostedUrl(value);
  if (!normalized.ok) {
    return error(normalized.code, normalized.message);
  }

  let descriptor: ServiceDescriptorSnapshot;
  let clientConfig: Record<string, unknown> | null = null;
  let capabilities: Record<string, unknown> | null = null;

  // Option A (Self-Hosted#112): try the dedicated versioned service descriptor first.
  // Fall back to the legacy endpoints ONLY on explicit 404/405/501.
  const primary = await fetchDescriptorEndpoint(normalized.apiBase, fetcher);
  if (primary.kind === 'error') {
    return primary.result;
  }
  if (primary.kind === 'ok') {
    descriptor = primary.descriptor;
  } else {
    const legacy = await fetchLegacyDiscoveryEndpoints(normalized.apiBase, fetcher);
    if (legacy.kind === 'error') {
      return legacy.result;
    }
    descriptor = legacy.descriptor;
    clientConfig = legacy.clientConfig;
    capabilities = legacy.capabilities;
  }

  const compatibility = evaluateServiceCompatibility(descriptor, {
    desktopVersion,
    ipcContractVersion,
  });
  if (!compatibility.compatible) {
    logProbeFailure('incompatible');
    return {
      status: 'incompatible',
      apiBase: normalized.apiBase,
      reasons: [...compatibility.reasons],
      required: compatibility.required,
      descriptor,
    };
  }

  // #2354: a successful probe does NOT mint trust. Minting is the native approval
  // ceremony's sole job (main.ts → commitSelfHostedApproval).
  return {
    status: 'ok',
    apiBase: normalized.apiBase,
    clientConfig: clientConfig ?? {
      minVersion: descriptor.compatibility.minDesktopVersion ?? '',
      mediaPlaneUrl: descriptor.media.signalingUrl ?? '',
    },
    capabilities: capabilities ?? descriptor.capabilities,
    descriptor,
  };
}
