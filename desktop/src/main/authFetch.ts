/**
 * Origin-pinned, redirect-refusing fetch wrapper for main-process authentication
 * requests.
 *
 * Keeps Electron's Chromium network stack (OS proxy/PAC, system TLS store, and
 * per-service `session.fetch` cookie jars) while enforcing three invariants:
 *   1. The request target URL resolves to the exact approved `apiBase` origin.
 *   2. Redirects are refused (`redirect: 'error'`) so no 3xx can trigger a second
 *      request carrying auth headers or cookies.
 *   3. Every response is checked post-hoc to reject `response.redirected`, any
 *      3xx status, or a non-empty `response.url` from a different origin.
 *
 * A wall-clock timeout signal is always applied (composed with any caller
 * `init.signal` via `AbortSignal.any`) so no auth request can hang indefinitely.
 */
import { net } from 'electron';
import { AUTH_REQUEST_TIMEOUT_MS } from './authResponse';

export type AuthFetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export type AuthFetchInit = Omit<RequestInit, 'redirect'>;

export interface AuthFetchOptions {
  /** Transport function; defaults to `net.fetch`. Pass `sessionFetchFor(service)` for cookie-jar isolation. */
  fetchFn?: AuthFetchFn;
  /** Wall-clock deadline in ms; defaults to `AUTH_REQUEST_TIMEOUT_MS`. */
  timeoutMs?: number;
}

function defaultNetFetch(url: string, init?: RequestInit): Promise<Response> {
  return net.fetch(url, init);
}

/** Validate `apiBase` and return its canonical HTTP(S) origin. */
function parseExpectedOrigin(apiBase: string): string {
  let parsed: URL;
  try {
    parsed = new URL(apiBase);
  } catch {
    throw new Error('authFetch: invalid apiBase URL');
  }
  if (
    (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
    parsed.origin === 'null' ||
    parsed.username !== '' ||
    parsed.password !== ''
  ) {
    throw new Error('authFetch: apiBase must be a credential-free HTTP(S) origin');
  }
  return parsed.origin;
}

/**
 * Fail closed if a response was redirected, carries a 3xx status, or reports a
 * non-empty `response.url` whose origin differs from `expectedOrigin`.
 *
 * Empty `response.url` is permitted so synthetic `new Response(...)` objects
 * in unit tests pass; real Electron/Fetch network responses populate `url`.
 */
export function assertResponseOrigin(response: Response, expectedOrigin: string): void {
  if (response.redirected === true || (response.status >= 300 && response.status < 400)) {
    throw new Error('authFetch: response redirected');
  }
  if (typeof response.url === 'string' && response.url.length > 0) {
    let responseOrigin: string;
    try {
      responseOrigin = new URL(response.url).origin;
    } catch {
      throw new Error('authFetch: invalid response URL');
    }
    if (responseOrigin !== expectedOrigin) {
      throw new Error('authFetch: response origin mismatch');
    }
  }
}

export async function authFetch(
  apiBase: string,
  pathOrUrl: string,
  init?: AuthFetchInit,
  opts?: AuthFetchOptions
): Promise<Response> {
  const expectedOrigin = parseExpectedOrigin(apiBase);
  let target: URL;
  try {
    target = new URL(pathOrUrl, expectedOrigin);
  } catch {
    throw new Error('authFetch: invalid request URL');
  }
  if (target.origin !== expectedOrigin) {
    throw new Error('authFetch: request origin mismatch');
  }

  const timeoutSignal = AbortSignal.timeout(opts?.timeoutMs ?? AUTH_REQUEST_TIMEOUT_MS);
  const signal = init?.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal;
  const fetchFn = opts?.fetchFn ?? defaultNetFetch;

  const response = await fetchFn(target.href, {
    ...init,
    redirect: 'error',
    signal,
  });
  assertResponseOrigin(response, expectedOrigin);
  return response;
}
