import {
  PILOT_TICKET_ENDPOINT_URL,
  PILOT_TICKET_HEADER,
  PILOT_UPDATE_ENDPOINT_URL,
} from '../shared/updateEndpoint';
import type { UpdateChannel } from '../shared/updateChannel';
import type { SigFetchResponse } from './verifyLinuxSignature';

export type PilotTicketErrorKind = 'ineligible' | 'unauthenticated' | 'transient';

export class PilotTicketError extends Error {
  readonly kind: PilotTicketErrorKind;
  readonly status?: number;
  readonly code?: string;

  constructor(kind: PilotTicketErrorKind, message: string, status?: number, code?: string) {
    super(message);
    this.name = 'PilotTicketError';
    this.kind = kind;
    this.status = status;
    this.code = code;
  }
}

function extractErrorCode(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const record = body as Record<string, unknown>;
  if (typeof record.code === 'string') return record.code;
  if (typeof record.error === 'object' && record.error !== null) {
    const nested = (record.error as Record<string, unknown>).code;
    if (typeof nested === 'string') return nested;
  }
  if (typeof record.error === 'string') return record.error;
  return undefined;
}

const PILOT_FETCH_TIMEOUT_MS = 10_000;
const R2_HOST_SUFFIX = '.r2.cloudflarestorage.com';

export interface PilotFetchResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  json(): Promise<unknown>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export type PilotFetch = (
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    cache?: 'no-store';
    credentials?: 'omit';
    redirect?: 'manual' | 'error';
    signal?: AbortSignal;
  }
) => Promise<PilotFetchResponse>;

export interface PilotRedirectRequest {
  setHeader(name: string, value: string): void;
  on(
    event: 'redirect',
    listener: (statusCode: number, method: string, redirectUrl: string) => void
  ): this;
  on(event: 'response', listener: (response: { statusCode: number }) => void): this;
  on(event: 'error', listener: (err: Error) => void): this;
  abort(): void;
  end(): void;
}

export type PilotRequestFactory = (options: {
  url: string;
  method: string;
  redirect: 'manual';
}) => PilotRedirectRequest;

export interface PilotNetSession {
  readonly webRequest?: {
    onBeforeSendHeaders(
      filter: { urls: string[] },
      listener: (
        details: { url: string; requestHeaders: Record<string, string> },
        callback: (response: { cancel?: boolean; requestHeaders?: Record<string, string> }) => void
      ) => void
    ): void;
  };
}

export function isAllowedR2PresignedUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username !== '' || parsed.password !== '' || parsed.port !== '') return false;
    const host = parsed.hostname.toLowerCase();
    return host.endsWith(R2_HOST_SUFFIX) && host.length > R2_HOST_SUFFIX.length;
  } catch {
    return false;
  }
}

export async function mintPilotUpdateTicket(
  fetchFn: PilotFetch,
  getAccessToken: () => string | null,
  getExtraHeaders?: () => Record<string, string>
): Promise<string> {
  const token = getAccessToken();
  if (!token) {
    throw new PilotTicketError('unauthenticated', 'Pilot update requires an active SaaS session');
  }

  let res: PilotFetchResponse;
  try {
    res = await fetchFn(PILOT_TICKET_ENDPOINT_URL, {
      method: 'POST',
      headers: {
        ...(getExtraHeaders?.() ?? {}),
        Authorization: `Bearer ${token}`,
      },
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(PILOT_FETCH_TIMEOUT_MS),
    });
  } catch {
    throw new PilotTicketError('transient', 'Pilot update ticket request failed');
  }

  if (res.status === 401) {
    throw new PilotTicketError('unauthenticated', 'Pilot update session expired', 401);
  }

  if (res.status === 403) {
    let code: string | undefined;
    try {
      code = extractErrorCode(await res.json());
    } catch {
      code = undefined;
    }
    if (code === 'PILOT_ACCESS_DENIED') {
      throw new PilotTicketError(
        'ineligible',
        'Pilot updates are not available for this account',
        403,
        'PILOT_ACCESS_DENIED'
      );
    }
    throw new PilotTicketError('transient', 'Pilot update ticket request rejected', 403, code);
  }

  if (!res.ok) {
    throw new PilotTicketError(
      'transient',
      `Pilot update ticket request failed: HTTP ${res.status}`,
      res.status
    );
  }

  let body: { ticket?: unknown };
  try {
    body = (await res.json()) as { ticket?: unknown };
  } catch {
    throw new PilotTicketError('transient', 'Pilot update ticket response invalid');
  }
  if (typeof body?.ticket !== 'string' || body.ticket.length === 0) {
    throw new PilotTicketError('transient', 'Pilot update ticket response missing ticket');
  }
  return body.ticket;
}

function stripTicketHeaders(headers: Record<string, string>): Record<string, string> {
  const cleaned: Record<string, string> = {};
  const target = PILOT_TICKET_HEADER.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() !== target) {
      cleaned[k] = v;
    }
  }
  return cleaned;
}

const PILOT_UPDATE_ENDPOINT_ORIGIN = new URL(PILOT_UPDATE_ENDPOINT_URL).origin;
const PILOT_UPDATE_PREFIX = '/api/v1/updates/pilot/';
const PILOT_TICKET_PATH = '/api/v1/updates/pilot/ticket';

export function isPilotAssetUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.origin !== PILOT_UPDATE_ENDPOINT_ORIGIN) return false;
    if (!parsed.pathname.startsWith(PILOT_UPDATE_PREFIX)) return false;
    if (parsed.pathname === PILOT_TICKET_PATH) return false;
    const rest = parsed.pathname.slice(PILOT_UPDATE_PREFIX.length);
    return rest.length > 0 && !rest.includes('/');
  } catch {
    return false;
  }
}

export function installPilotTicketInterceptor(
  netSession: PilotNetSession | undefined,
  getActiveChannel: () => UpdateChannel,
  mintTicket: () => Promise<string>,
  onMintError?: (err: PilotTicketError) => void
): void {
  if (!netSession?.webRequest) return;

  netSession.webRequest.onBeforeSendHeaders({ urls: ['*://*/*'] }, (details, callback) => {
    const cleanedHeaders = stripTicketHeaders(details.requestHeaders);
    if (getActiveChannel() !== 'pilot' || !isPilotAssetUrl(details.url)) {
      callback({ requestHeaders: cleanedHeaders });
      return;
    }

    mintTicket()
      .then((ticket) => {
        cleanedHeaders[PILOT_TICKET_HEADER] = ticket;
        callback({ requestHeaders: cleanedHeaders });
      })
      .catch((err) => {
        onMintError?.(
          err instanceof PilotTicketError
            ? err
            : new PilotTicketError('transient', 'Pilot update ticket minting failed')
        );
        callback({ cancel: true });
      });
  });
}

export function resolvePilotSigRedirect(
  sigUrl: string,
  ticket: string,
  requestFn: PilotRequestFactory
): Promise<{ status: number; location: string | null }> {
  return new Promise((resolve) => {
    let settled = false;
    const req = requestFn({ url: sigUrl, method: 'GET', redirect: 'manual' });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      req.abort();
      resolve({ status: 504, location: null });
    }, PILOT_FETCH_TIMEOUT_MS);

    const finish = (result: { status: number; location: string | null }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    req.setHeader(PILOT_TICKET_HEADER, ticket);
    req.setHeader('Cache-Control', 'no-store');
    req.on('redirect', (statusCode, _method, redirectUrl) => {
      req.abort();
      finish({ status: statusCode, location: redirectUrl });
    });
    req.on('response', (res) => {
      finish({ status: res.statusCode || 403, location: null });
    });
    req.on('error', () => {
      finish({ status: 503, location: null });
    });
    req.end();
  });
}

export async function fetchPilotSig(
  sigUrl: string,
  fetchFn: PilotFetch,
  mintTicket: () => Promise<string>,
  requestFn: PilotRequestFactory
): Promise<SigFetchResponse> {
  const ticket = await mintTicket();
  const hop1 = await resolvePilotSigRedirect(sigUrl, ticket, requestFn);

  if (hop1.status !== 302) {
    return {
      ok: false,
      status: hop1.status || 403,
      arrayBuffer: async () => new ArrayBuffer(0),
    };
  }

  const location = hop1.location;
  if (!location || !isAllowedR2PresignedUrl(location)) {
    return {
      ok: false,
      status: 403,
      arrayBuffer: async () => new ArrayBuffer(0),
    };
  }

  return fetchFn(location, {
    method: 'GET',
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(PILOT_FETCH_TIMEOUT_MS),
  });
}
