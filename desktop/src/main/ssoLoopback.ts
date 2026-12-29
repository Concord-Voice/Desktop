/**
 * Loopback HTTP server for SSO OAuth callback capture.
 *
 * The Electron main process opens a short-lived HTTP listener bound to
 * 127.0.0.1 on an OS-assigned ephemeral port. The user's OS browser is
 * redirected to `http://127.0.0.1:<port>/oauth/callback?code=...&state=...`
 * by the OAuth provider after consent. This server captures the
 * `{code, state}` pair, returns a friendly success page to the browser
 * tab, and shuts down.
 *
 * Security posture:
 *   - 127.0.0.1 binding (not 0.0.0.0) — no external reachability.
 *   - Ephemeral port (`listen(0, ...)`) — no fixed-port collision surface.
 *   - 60s default timeout — abandoned flows do not leak listeners.
 *   - Path is exact-match `/oauth/callback`; everything else returns 404.
 *   - On any terminal outcome (success, provider error, timeout, manual
 *     cancel) the timer AND server are closed; no double-resolution.
 *
 * Provider transport (#270 + #271):
 *   - Google's `response_mode=query` sends GET `?code=...&state=...`.
 *   - Apple's `response_mode=form_post` (mandatory when `scope=name email`)
 *     sends POST `application/x-www-form-urlencoded` with `code`, `state`,
 *     and — on first auth only — a `user` field carrying first/last-name
 *     JSON. Both transports resolve through the same `handleParams` path.
 *
 * POST-specific defenses (Apple flow):
 *   - 64 KiB body cap with `res.writeHead(413)` + `req.destroy()` so a
 *     hostile localhost peer cannot keep streaming an oversize body.
 *     Legitimate Apple POSTs are < 2 KiB.
 *   - Strict Content-Type substring match on `application/x-www-form-urlencoded`
 *     (tolerates the `;charset=utf-8` suffix Apple actually sends).
 *     Anything else returns 405 — defense against POST-body smuggling.
 *
 * The renderer never talks to this server directly — it talks to the
 * IPC bridge in `ipc/sso.ts`, which forwards `code+state` after the
 * server has captured them.
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { URL, URLSearchParams } from 'node:url';
import { constantTimeEquals } from './oauth/ssoFlowShared';

export interface LoopbackResult {
  code: string;
  state: string;
  /**
   * Raw Apple `user` form field, present only on Apple's FIRST authentication
   * for a given Services ID. Subsequent auths and Google's GET path leave it
   * undefined.
   * Post-#974 the MAIN-process appleFlow consumes this directly and forwards
   * it to POST /auth/sso/apple/session as `apple_user_data`, where the server
   * parses the embedded name JSON. (The legacy /callback route is 410-gated
   * for apple.) Treated as opaque on this side either way.
   */
  appleUserData?: string;
}

/** 64 KiB cap on POST body length in raw bytes. Legitimate Apple bodies are ~1 KiB. */
const MAX_POST_BODY_BYTES = 64 * 1024;
const MAX_HEADER_BYTES = 8 * 1024;
const MAX_REQUEST_URL_LENGTH = 4096;
const MAX_REQUESTS_PER_FLOW = 32;
const MAX_CONNECTIONS = 8;
const HEADERS_TIMEOUT_MS = 5_000;
const REQUEST_TIMEOUT_MS = 10_000;
const KEEP_ALIVE_TIMEOUT_MS = 1_000;
const FORM_URLENCODED_CT = 'application/x-www-form-urlencoded';

export interface LoopbackHandle {
  port: number;
  redirectURI: string;
  bindAddress: string;
  promise: Promise<LoopbackResult>;
  close: () => void;
}

export interface LoopbackOptions {
  timeoutMs?: number;
  /** Required callback supplying the expected OAuth `state` nonce for CSRF verification. */
  expectedState: () => string | undefined;
}

const DEFAULT_TIMEOUT_MS = 60_000;
const BIND_ADDRESS = '127.0.0.1';
const CALLBACK_PATH = '/oauth/callback';

const SUCCESS_HTML =
  '<!doctype html><html><body><h1>Signed in</h1>' +
  '<p>You can close this tab and return to Concord.</p></body></html>';
const ERROR_HTML =
  '<!doctype html><html><body><h1>Sign-in failed</h1>' +
  '<p>Please return to Concord and try again.</p></body></html>';

/**
 * Start a loopback HTTP server and return a handle once it has bound a port.
 *
 * Async because `server.address()` only returns the OS-assigned ephemeral
 * port after the `'listening'` event fires (Node returns null synchronously
 * after `listen(0, host)`). Awaiting bind in here keeps every field on the
 * returned handle (`port`, `redirectURI`) safely non-null at the boundary.
 */
export function startLoopback(opts: LoopbackOptions): Promise<LoopbackHandle> {
  if (typeof opts?.expectedState !== 'function') {
    throw new TypeError('startLoopback requires an expectedState callback');
  }
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let requestCount = 0;

  let resolveResult!: (r: LoopbackResult) => void;
  let rejectResult!: (e: Error) => void;
  const promise = new Promise<LoopbackResult>((res, rej) => {
    resolveResult = res;
    rejectResult = rej;
  });

  // Track whether the promise has been settled to make cleanup idempotent —
  // a manual close() after success/error must not reject the already-resolved
  // promise, and the timeout firing concurrently with a callback hit must not
  // double-resolve. The HTTP request handler and the timeout each guard their
  // resolve/reject calls behind this flag.
  let settled = false;

  /**
   * handleParams — shared param-extraction and settle path for GET (Google,
   * `response_mode=query`) and POST (Apple, `response_mode=form_post`).
   *
   * The semantics are identical between transports: an `error` param rejects
   * the promise with `oauth_provider_error:<code>`; a present `code+state`
   * resolves with optional `appleUserData` (passed through from Apple's
   * `user` form field — undefined for Google); anything else returns 400 to
   * the peer without settling the promise so a probe request does not stall
   * a still-pending flow.
   */
  function handleParams(params: URLSearchParams, res: ServerResponse) {
    const code = params.get('code');
    const state = params.get('state');
    const error = params.get('error');
    const expected = opts.expectedState();
    if (
      !expected ||
      !state ||
      params.getAll('state').length !== 1 ||
      !constantTimeEquals(state, expected)
    ) {
      res.writeHead(400).end();
      return;
    }
    // Apple-only: the 'user' field is populated on first auth only. Coerce
    // null → undefined so the resolved LoopbackResult matches the optional
    // appleUserData field shape (undefined === absent, not "").
    const userField = params.get('user');
    const appleUserData = userField === null ? undefined : userField;

    if (error) {
      res.writeHead(200, { 'content-type': 'text/html' }).end(ERROR_HTML);
      if (!settled) {
        settled = true;
        cleanup();
        rejectResult(new Error(`oauth_provider_error:${error}`));
      }
      return;
    }
    if (!code || !state) {
      // Malformed callback — respond 400 but DO NOT settle the promise.
      // Lets the timeout fire if no further valid hit arrives, instead of
      // letting a probe request to /oauth/callback (no params) stall the flow.
      res.writeHead(400).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' }).end(SUCCESS_HTML);
    if (!settled) {
      settled = true;
      cleanup();
      resolveResult({ code, state, appleUserData });
    }
  }

  /**
   * handlePost — Apple's `response_mode=form_post` callback. Streams the body
   * with a 64 KiB cap. On overrun we return 413 AND `req.destroy()` to tear
   * down the connection so the peer cannot keep streaming after the
   * rejection. The `oversized` flag prevents subsequent `data` chunks from
   * accumulating after the destroy, and the `end` listener early-returns so
   * we never feed an incomplete oversize body to URLSearchParams.
   */
  function handlePost(req: IncomingMessage, res: ServerResponse) {
    // Accumulate raw Buffers so MAX_POST_BODY_BYTES enforces an exact wire byte
    // limit (even for multi-byte UTF-8 names), then decode once on 'end' so
    // split multi-byte sequences never mojibake.
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let oversized = false;
    req.on('data', (chunk: Buffer | string) => {
      if (oversized) return;
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      totalBytes += buf.byteLength;
      if (totalBytes > MAX_POST_BODY_BYTES) {
        oversized = true;
        res.writeHead(413).end();
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (oversized) return;
      const body = Buffer.concat(chunks, totalBytes).toString('utf8');
      handleParams(new URLSearchParams(body), res);
    });
    // Defensive: a localhost peer that aborts mid-stream emits 'error' on the
    // request. Without a listener, Node 16+ surfaces it as uncaughtException
    // and Node 14 throws synchronously. Swallow — the outer settle/timeout
    // path will reject the loopback promise anyway.
    req.on('error', () => {
      /* peer abort; outer timeout will settle the promise */
    });
  }

  const server = createServer(
    { maxHeaderSize: MAX_HEADER_BYTES },
    (req: IncomingMessage, res: ServerResponse) => {
      // Wrap the entire handler in a try/catch to defend against an
      // uncaughtException tearing down the main process. URL parsing on
      // hostile input can throw; downstream res.writeHead can throw if the
      // socket has already closed. A guarded flow stays available after a
      // malformed request.
      try {
        requestCount += 1;
        if (requestCount > MAX_REQUESTS_PER_FLOW) {
          res.writeHead(429).end();
          req.destroy();
          return;
        }
        const rawUrl = req.url ?? '/';
        if (rawUrl.length > MAX_REQUEST_URL_LENGTH) {
          res.writeHead(414).end();
          req.destroy();
          return;
        }
        const url = new URL(rawUrl, `http://${BIND_ADDRESS}`);
        if (url.pathname !== CALLBACK_PATH) {
          res.writeHead(404).end();
          return;
        }
        if (req.method === 'GET') {
          handleParams(url.searchParams, res);
          return;
        }
        // .includes() (not strict equality) tolerates the ';charset=utf-8'
        // suffix Apple sends. The substring test is for the Content-Type
        // value itself; a hostile `application/x-www-form-urlencoded;evil=true`
        // would also match, but URLSearchParams parsing of the suffix is
        // benign — the smuggling defense is the negative branch (405 below).
        const ct = req.headers['content-type'] ?? '';
        if (req.method === 'POST' && ct.includes(FORM_URLENCODED_CT)) {
          handlePost(req, res);
          return;
        }
        res.writeHead(405).end();
      } catch {
        // Best-effort 500. The socket may already be closed; ignore secondary
        // failures during error reporting.
        try {
          res.writeHead(500).end();
        } catch {
          /* ignore — connection already torn down */
        }
      }
    }
  );
  server.maxConnections = MAX_CONNECTIONS;
  server.headersTimeout = HEADERS_TIMEOUT_MS;
  server.requestTimeout = REQUEST_TIMEOUT_MS;
  server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;

  // Catch post-bind socket errors (the original `once('error', ...)` only
  // fires before listen succeeds; once the server is up, an error event on
  // the listening socket would otherwise crash the main process).
  server.on('error', (err) => {
    if (!settled) {
      settled = true;
      cleanup();
      rejectResult(err);
    }
  });

  // Suppress unhandled-rejection noise when callers do not await the
  // returned promise before the timer fires (legitimate in tests that
  // assert rejection synchronously via `await expect(...).rejects`).
  promise.catch(() => undefined);

  let timer: NodeJS.Timeout | null = null;

  function cleanup() {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    server.close();
    server.closeAllConnections?.();
  }

  /**
   * close — caller-driven cancel path. Without rejecting a still-pending
   * `promise`, a renderer that calls `cancelLoopback` (e.g. user backed out
   * of SSO) would leave any awaiter hanging forever. Settle with a stable
   * `oauth_cancelled` code so the renderer's catch maps to "user cancelled
   * sign-in" rather than the generic `sso_failed`.
   */
  function close() {
    if (!settled) {
      settled = true;
      cleanup();
      rejectResult(new Error('oauth_cancelled'));
      return;
    }
    cleanup();
  }

  return new Promise<LoopbackHandle>((resolve, reject) => {
    server.once('error', (err) => {
      cleanup();
      reject(err);
    });
    server.listen(0, BIND_ADDRESS, () => {
      // server.address() returns AddressInfo | string | null. We bind on
      // 127.0.0.1:0 (TCP), so the string variant (named pipe / Unix socket)
      // cannot occur; the typeof guard narrows to AddressInfo without
      // requiring a type assertion.
      const addr = server.address();
      if (addr === null || typeof addr === 'string') {
        cleanup();
        reject(new Error('loopback_bind_failed'));
        return;
      }
      const port = addr.port;
      timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        rejectResult(new Error('oauth_timeout'));
      }, timeoutMs);
      resolve({
        port,
        redirectURI: `http://${BIND_ADDRESS}:${port}${CALLBACK_PATH}`,
        bindAddress: BIND_ADDRESS,
        promise,
        // close routes through the settling helper so renderer-driven cancel
        // doesn't leave the awaiter hanging.
        close,
      });
    });
  });
}
