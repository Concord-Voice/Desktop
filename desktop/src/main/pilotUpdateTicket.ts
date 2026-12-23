import {
  PILOT_TICKET_ENDPOINT_URL,
  PILOT_TICKET_HEADER,
  PILOT_UPDATE_ENDPOINT_URL,
} from '../shared/updateEndpoint';
import type { SigFetchResponse } from './verifyLinuxSignature';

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
    redirect?: 'manual' | 'error';
    signal?: AbortSignal;
  }
) => Promise<PilotFetchResponse>;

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
    throw new Error('Pilot update requires an active SaaS session');
  }

  const res = await fetchFn(PILOT_TICKET_ENDPOINT_URL, {
    method: 'POST',
    headers: {
      ...(getExtraHeaders?.() ?? {}),
      Authorization: `Bearer ${token}`,
    },
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(PILOT_FETCH_TIMEOUT_MS),
  });

  if (!res.ok) {
    throw new Error(`Pilot update ticket request failed: HTTP ${res.status}`);
  }

  const body = (await res.json()) as { ticket?: unknown };
  if (typeof body?.ticket !== 'string' || body.ticket.length === 0) {
    throw new Error('Pilot update ticket response missing ticket');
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

function isPilotAssetUrl(rawUrl: string): boolean {
  if (rawUrl === PILOT_TICKET_ENDPOINT_URL) return false;
  return rawUrl.startsWith(`${PILOT_UPDATE_ENDPOINT_URL}/`);
}

export function installPilotTicketInterceptor(
  netSession: PilotNetSession | undefined,
  getActiveChannel: () => 'stable' | 'pilot',
  mintTicket: () => Promise<string>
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
      .catch(() => {
        callback({ cancel: true });
      });
  });
}

export async function fetchPilotSig(
  sigUrl: string,
  fetchFn: PilotFetch,
  mintTicket: () => Promise<string>
): Promise<SigFetchResponse> {
  const ticket = await mintTicket();
  const hop1 = await fetchFn(sigUrl, {
    method: 'GET',
    headers: { [PILOT_TICKET_HEADER]: ticket },
    cache: 'no-store',
    redirect: 'manual',
    signal: AbortSignal.timeout(PILOT_FETCH_TIMEOUT_MS),
  });

  if (hop1.status !== 302) {
    return {
      ok: false,
      status: hop1.status || 403,
      arrayBuffer: async () => new ArrayBuffer(0),
    };
  }

  const location = hop1.headers.get('location');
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
    redirect: 'error',
    signal: AbortSignal.timeout(PILOT_FETCH_TIMEOUT_MS),
  });
}
