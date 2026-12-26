// Per-connection session factory (spec 2026-11-09-86-connection-context-isolation §3.3).
//
// Each service runs on one Electron `Session`: `saas` keeps `session.defaultSession`,
// and every self-hosted service gets its own `session.fromPath` cookie jar, cache,
// storage and permission store. This module is the only place that configures one,
// and the only place that decides where a connection's document may navigate. The
// handler bodies are the ones `main.ts` installs on `defaultSession` today
// (`protocol.handle` ×2, the permission/device handlers, `select-hid-device`, the
// KLIPY injector, the `web-contents-created` gate), parametrised by service; #86
// Task 4 deletes those copies and calls this factory instead.
//
// INVARIANTS, and what breaks each one:
//
// 1. CONFIGURED ONCE, SECURITY HANDLERS FIRST. A `WeakSet<Session>` makes every call
//    after the first a no-op. `session.fromPath` returns the SAME `Session` for the
//    same path, so a retried `registerService` reaches that early return even after a
//    first attempt threw part-way. The permission handlers are therefore registered
//    before anything that can throw (`protocol.handle`): a session that failed
//    part-way is missing a protocol (nothing loads — closed), never its permission
//    handlers (Electron's default with no handler grants every request — open).
//    Breaks if a step that can throw moves above the permission handlers.
//
// 2. AUTHORITY COMES FROM THE BINDING, RESOLVED AT EACH EVENT. Every permission
//    request, every document permission check and every navigation resolves
//    `bindingFor(wc)` → `recordFor(connectionId)` when it happens, never when the
//    handler is installed: a view is bound AFTER `web-contents-created` fires (§3.9
//    creation order). No binding, no live record, or no service → the arbiter is
//    asked with `ref === null` (the default denies) and the navigation gate refuses
//    without externalizing. Breaks if a binding is captured at install time, or if an
//    unresolved binding falls through to a permissive default.
//
// 3. A SERVICE'S CREDENTIAL REACHES ONLY ITS OWN ORIGIN. The KLIPY injector reads
//    THIS service's custody, synchronously per request, and adds `Authorization` only
//    when the request's `URL.origin` equals `service.origin` exactly. The webRequest
//    filter is a pre-filter, not the guard: a URL pattern that omits the port matches
//    every port. Another service's origin loaded inside this session gets no header.
//
// 4. THE REMOTE SPA AND ITS LKG CACHE ARE SAAS-ONLY (C7). `spa-cache://` is handled
//    only on the `saas` session, and the navigation gate admits the remote SPA origin
//    and `spa-cache://concord` only for a `saas`-bound document. A self-hosted document
//    may navigate to `app://concord` alone (any `localhost` in dev builds).
//
// 5. R1: NOTHING BUT `saas` RUNS ON `defaultSession`. `assertDefaultSessionIsSaas`
//    throws for any webContents on `defaultSession` whose binding does not resolve to
//    the `saas` service — unbound included. The official service's security-key window
//    (`webauthnCeremony.ts`) is unbound there by design and is never passed to it.
//
// 6. ONLY THE FOREGROUND PRIMARY REACHES THE OS BROWSER (C6b). The gate's `window.open`
//    and `will-navigate` externalization admits the sender `open-external` admits: the
//    foreground connection's bound primary, resolved at each event. A background
//    primary is denied without externalizing. Breaks if the check is the binding alone,
//    since both events can be raised by script with no click. The one `window.open` that
//    opens a window is the call pop-out (`callPopoutResponse`), from the same sender.
//
// Calls that carry NO webContents — a permission check made off-document (Electron
// documents `notifications` checks and service-worker checks as always `null`) and
// every device check — have no binding to resolve. They do not reach the arbiter with
// `null`, which would deny every desktop notification and every security key on every
// connection. The capture permissions (`media`, `display-capture`) are the exception
// (#87 RC-5): off-document they are denied outright, since no document means no
// capture lease to consult; the rest keep today's static policy. A check is a status
// query; the grant itself goes through the request handler, which always names a
// webContents and so always goes through the binding.

import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  app,
  net,
  session,
  shell,
  type Session,
  type WebContents,
  type WindowOpenHandlerResponse,
} from 'electron';
import {
  SAAS_SERVICE_ID,
  type ConnectionId,
  type ConnectionRef,
  type ServiceId,
  type ServiceKind,
} from '../shared/connectionIdentity';
import { isSupportedDesktopClientVersion } from '../shared/stableDesktopVersion';
import { resolveAppProtocolPath } from './appProtocol';
import { isBillingWebContents } from './billing/billingWindow';
import type {
  BindingRole,
  ConnectionRecord,
  SenderBinding,
  ServiceRecord,
} from './connectionRegistry';
import { isPermittedFrameUrlForKind } from './ipc/frameValidation';
import {
  isSelfHostedSessionOriginCurrent,
  isSelfHostedSessionRequestAllowed,
  selfHostedSessionRouteFor,
} from './selfHostedSessionRoute';
import { handleChannelCacheProtocolRequest } from './spaCache/cacheProtocol';
import { SPA_CACHE_HOST, SPA_CACHE_SCHEME } from './spaCache/manifestSchema';
import { activeCeremonyOriginForSession } from './webauthnCeremony';
import type { UpdateChannel } from '../shared/updateChannel';

/**
 * What `decideFor` knows about the asking frame beyond its connection (#87). `role` is
 * the requester's binding role (`null` when unbound); `isMainFrame` is `true` only when
 * Electron's details say exactly `true`.
 */
export interface ArbiterContext {
  phase: 'request' | 'check';
  role: BindingRole | null;
  isMainFrame: boolean;
}

/**
 * Decides every permission a connection's document asks for (#86 §3.3 item 2). #87
 * replaces the default through {@link setCaptureArbiter}. `ctx` is optional so #86's
 * two-argument callers and the default arbiter are unchanged; nothing here may check
 * `decide.length`.
 */
export interface CaptureArbiter {
  decide(
    ref: ConnectionRef | null,
    permission: string,
    details: unknown,
    ctx?: ArbiterContext
  ): boolean;
}

/** Explicit allowlist of non-capture, non-clipboard permissions used by the renderer. */
const ALLOWED_PRIMARY_PERMISSIONS: ReadonlySet<string> = new Set([
  'notifications',
  'fullscreen',
  'speaker-selection',
]);

/** Capture permissions delegated to captureLeaseArbiter once installed. */
const CAPTURE_DEFAULT_PERMISSIONS: ReadonlySet<string> = new Set(['media', 'display-capture']);

/** Off-document (`wc === null`) permission checks allowed (Chromium notifications check). */
const OFF_DOCUMENT_ALLOWED: ReadonlySet<string> = new Set(['notifications']);

/** FIDO2/CTAP2 HID usage page (WebAuthn security keys only). */
const FIDO_HID_USAGE_PAGE = 0xf1d0;

/** One path segment: `profiles/<dirKey>/session` must not climb out of `profiles/`. */
const SAFE_DIR_KEY = /^[0-9A-Za-z_-]+$/;

function isFidoHidDevice(
  device: { collections?: ReadonlyArray<{ usagePage?: number }> } | null | undefined
): boolean {
  return (
    Array.isArray(device?.collections) &&
    device.collections.some((c) => c?.usagePage === FIDO_HID_USAGE_PAGE)
  );
}

function originOfUrl(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null;
  try {
    return new URL(rawUrl).origin;
  } catch {
    return null;
  }
}

function staticPolicyAllows(permission: string, ctx?: ArbiterContext): boolean {
  if (CAPTURE_DEFAULT_PERMISSIONS.has(permission)) return true;
  if (!ALLOWED_PRIMARY_PERMISSIONS.has(permission)) return false;
  if (ctx !== undefined && (ctx.role !== 'primary' || ctx.isMainFrame !== true)) return false;
  return true;
}

/** An unbound requester (`ref === null`) is denied; otherwise explicit allowlist. */
export const defaultCaptureArbiter: CaptureArbiter = Object.freeze({
  decide(
    ref: ConnectionRef | null,
    permission: string,
    _details?: unknown,
    ctx?: ArbiterContext
  ): boolean {
    if (ref === null) return false;
    return staticPolicyAllows(permission, ctx);
  },
});

let currentArbiter: CaptureArbiter = defaultCaptureArbiter;

export function captureArbiter(): CaptureArbiter {
  return currentArbiter;
}

/**
 * Install `arbiter` (#87's hook). The returned function restores the default, and
 * only while `arbiter` is still the installed one, so a stale unsubscribe cannot
 * remove its successor.
 */
export function setCaptureArbiter(arbiter: CaptureArbiter): () => void {
  if (typeof arbiter?.decide !== 'function') {
    throw new TypeError('setCaptureArbiter: arbiter.decide must be a function');
  }
  currentArbiter = arbiter;
  return () => {
    if (currentArbiter === arbiter) currentArbiter = defaultCaptureArbiter;
  };
}

export interface ConnectionSessionDeps {
  isPackaged: boolean;
  /** The asar renderer root `app://concord` serves from. */
  bundleRoot: string;
  /** Immutable channel captured at startup; governs spa-cache:// and remote SPA navigation. */
  launchChannel?: UpdateChannel;
  /** The verified LKG cache directory; `null` serves nothing. */
  getLiveDir(): string | null;
  /** The active remote SPA's canonical origin, or `null`. */
  remoteSpaOrigin(): string | null;
  bindingFor(wc: WebContents): SenderBinding | undefined;
  recordFor(id: ConnectionId): ConnectionRecord | undefined;
  getService(id: ServiceId): ServiceRecord | undefined;
  /** The foreground connection, or null (connectionRegistry `foreground`). */
  foreground(): ConnectionRecord | null;
  /**
   * The allow response for a call pop-out, or null to refuse it (callPopoutWindows.ts).
   * Asked only once every check on the opener has passed.
   */
  admitCallPopout(
    opener: WebContents,
    record: ConnectionRecord,
    service: ServiceRecord,
    frameName: string
  ): WindowOpenHandlerResponse | null;
}

/** `saas` → `defaultSession`; a self-hosted service → its own `fromPath` session. */
export function sessionForService(
  kind: ServiceKind,
  dirKey: string,
  userDataRoot: string
): Session {
  if (kind === 'saas') return session.defaultSession;
  if (kind === 'selfhost' && SAFE_DIR_KEY.test(dirKey)) {
    return session.fromPath(path.join(userDataRoot, 'profiles', dirKey, 'session'));
  }
  throw new Error('sessionForService: no session for this service kind or directory key');
}

let configuredSessions = new WeakSet<Session>();

/** The live record `wc` is bound to, or null (invariant 2). */
function boundRecord(wc: WebContents, deps: ConnectionSessionDeps): ConnectionRecord | null {
  const binding = deps.bindingFor(wc);
  if (!binding) return null;
  const record = deps.recordFor(binding.connectionId);
  if (!record || record.state === 'disposed') return null;
  return record;
}

/** Web clipboard permissions: never decided by the capture arbiter (#199). */
const CLIPBOARD_PERMISSIONS: ReadonlySet<string> = new Set([
  'clipboard-sanitized-write',
  'clipboard-read',
]);

/**
 * #199 re-expressed for #86: "the live main window's main frame" is the FOREGROUND
 * connection's bound primary, asking from its main frame at a URL permitted for its
 * service kind. A background view, a subframe and an unbound webContents are
 * denied. What breaks it: routing clipboard through the arbiter, which #87 replaces.
 */
function clipboardAllowed(wc: WebContents, details: unknown, deps: ConnectionSessionDeps): boolean {
  const binding = deps.bindingFor(wc);
  if (binding?.role !== 'primary') return false;
  const record = deps.recordFor(binding.connectionId);
  if (!record || record.state === 'disposed' || record.webContents !== wc) return false;
  if (deps.foreground() !== record) return false;
  const d = details as { isMainFrame?: unknown; requestingUrl?: unknown } | null | undefined;
  if (d?.isMainFrame !== true || typeof d.requestingUrl !== 'string') return false;
  const service = deps.getService(record.serviceId);
  if (!service) return false;
  return isPermittedFrameUrlForKind(d.requestingUrl, service.kind, deps.remoteSpaOrigin());
}

/** Ask the installed arbiter. A throw, or anything but `true`, denies. */
function decideFor(
  wc: WebContents,
  permission: string,
  details: unknown,
  deps: ConnectionSessionDeps,
  phase: ArbiterContext['phase']
): boolean {
  try {
    if (CLIPBOARD_PERMISSIONS.has(permission)) return clipboardAllowed(wc, details, deps);
    const record = boundRecord(wc, deps);
    const ref: ConnectionRef | null = record
      ? Object.freeze({ connectionId: record.connectionId, generation: record.generation })
      : null;
    const d = details as { isMainFrame?: unknown } | null | undefined;
    const ctx: ArbiterContext = Object.freeze({
      phase,
      role: deps.bindingFor(wc)?.role ?? null,
      isMainFrame: d?.isMainFrame === true,
    });
    return currentArbiter.decide(ref, permission, details, ctx) === true;
  } catch {
    return false;
  }
}

/** An off-document check (`wc === null`): explicit allowlist (`notifications` only). */
function offDocumentCheckAllows(permission: string): boolean {
  return OFF_DOCUMENT_ALLOWED.has(permission);
}

function isRequestingOriginPermitted(
  wc: WebContents,
  requestingOrigin: string,
  deps: ConnectionSessionDeps
): boolean {
  if (!requestingOrigin) return true;
  const record = boundRecord(wc, deps);
  if (!record) return false;
  const service = deps.getService(record.serviceId);
  if (!service) return false;
  const candidate = requestingOrigin.endsWith('/') ? requestingOrigin : `${requestingOrigin}/`;
  return isPermittedFrameUrlForKind(candidate, service.kind, deps.remoteSpaOrigin());
}

/**
 * KLIPY media proxy auth injection (#626): `<img>`/`<video>` src attributes send
 * plain GETs without Authorization headers, so this adds the cached JWT for the
 * authenticated media proxy. Origin-restricted to THIS service (invariant 3).
 */
function injectKlipyHeaders(
  details: Electron.OnBeforeSendHeadersListenerDetails,
  service: ServiceRecord
): void {
  try {
    if (new URL(details.url).origin !== service.origin) return;
    const token = service.custody.getCachedAccessToken();
    if (typeof token !== 'string' || token === '') return;
    details.requestHeaders['Authorization'] = `Bearer ${token}`;
    const clientVersion = app.getVersion();
    if (isSupportedDesktopClientVersion(clientVersion)) {
      details.requestHeaders['X-Concord-Client-Version'] = clientVersion;
    }
  } catch {
    // Malformed URL or a custody read that threw — skip injection, never block the request.
  }
}

function registerPermissionHandlers(ses: Session, deps: ConnectionSessionDeps): void {
  // Requests always name a webContents, so every grant goes through the binding.
  // Notifications are allowed (JIT-managed by permissionManager #197).
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    callback(decideFor(wc, permission, details, deps, 'request'));
  });

  // Chromium queries this synchronously to verify grants; a document check resolves
  // its binding like a request. `null` is an off-document check (module header).
  ses.setPermissionCheckHandler((wc, permission, requestingOrigin, details) => {
    if (wc === null) return offDocumentCheckAllows(permission);
    if (!isRequestingOriginPermitted(wc, requestingOrigin, deps)) return false;
    return decideFor(wc, permission, details, deps, 'check');
  });

  // Device checks carry an origin and no webContents: grant HID only while a WebAuthn
  // ceremony is active on this session, for that exact origin and a FIDO2 device.
  ses.setDevicePermissionHandler((details) => {
    if (details.deviceType !== 'hid') return false;
    const ceremonyOrigin = activeCeremonyOriginForSession(ses);
    if (!ceremonyOrigin || details.origin !== ceremonyOrigin) return false;
    return isFidoHidDevice(
      details.device as { collections?: ReadonlyArray<{ usagePage?: number }> } | null | undefined
    );
  });

  // HID device selection: permit only FIDO2 security keys for the active WebAuthn
  // ceremony's session and origin; never auto-select arbitrary HID devices.
  ses.on('select-hid-device', (event, details, callback) => {
    event.preventDefault();
    const ceremonyOrigin = activeCeremonyOriginForSession(ses);
    if (!ceremonyOrigin) {
      callback('');
      return;
    }
    const frameUrl = details.frame?.url;
    if (!frameUrl || originOfUrl(frameUrl) !== ceremonyOrigin) {
      callback('');
      return;
    }
    const match = details.deviceList?.find((d) => isFidoHidDevice(d));
    callback(match ? match.deviceId : '');
  });

  // A download opens the system Save dialog over the window that started it. A call pop-out is
  // unbound and its page can start one with no click, so only a bound view may download.
  ses.on('will-download', (event, _item, wc) => {
    if (wc && deps.bindingFor(wc) === undefined) event.preventDefault();
  });
}

/** `spa-cache://` (#1870, #95) — Model A single-channel (`prerelease`) LKG SPA cache. */
function serveSpaCache(request: Request, deps: ConnectionSessionDeps): Promise<Response> {
  if (deps.launchChannel !== 'prerelease') {
    return Promise.resolve(new Response(null, { status: 404 }));
  }
  return handleChannelCacheProtocolRequest(request, 'prerelease');
}

function sourcePair(origin: string): readonly [string, string] {
  const url = new URL(origin);
  return url.protocol === 'https:'
    ? [url.origin, `wss://${url.host}`]
    : [url.origin, `ws://${url.host}`];
}

/** The installed API and optional approved media endpoint, including their WS peers. */
export function selfHostedConnectSrc(apiOrigin: string, mediaOrigin: string | null): string {
  const origins = [apiOrigin, ...(mediaOrigin && mediaOrigin !== apiOrigin ? [mediaOrigin] : [])];
  const connect = origins.flatMap((origin) => sourcePair(origin));
  return `'self' ${connect.join(' ')}`;
}

/**
 * Rewrite the one authoritative bundled CSP tag, never a matching word in a comment.
 * Template drift (missing or duplicate CSP tags or target directives) fails closed.
 */
export function applySelfHostedDocumentPolicy(
  html: string,
  connectSrc: string,
  apiOrigin: string
): string | null {
  const cspMetaTags: Array<{ start: number; tag: string }> = [];
  const metaTag = /<meta\b[^>]*>/gi;
  for (let match = metaTag.exec(html); match; match = metaTag.exec(html)) {
    const tag = match[0];
    if (!/\bhttp-equiv\s*=\s*(["'])content-security-policy\1/i.test(tag)) continue;
    cspMetaTags.push({ start: match.index, tag });
  }
  if (cspMetaTags.length !== 1) return null;

  const [{ start, tag }] = cspMetaTags;
  // The bundled template's content value is double-quoted; accepting a different
  // shape here risks treating the policy's own single quotes as an attribute boundary.
  const content = /\bcontent\s*=\s*"([^"]*)"/i.exec(tag);
  if (content?.index === undefined) return null;

  const directives = content[1].split(';');
  const directiveNames = directives.map((directive) =>
    directive.trimStart().split(/\s/, 1)[0].toLowerCase()
  );
  for (const name of ['connect-src', 'img-src', 'media-src']) {
    const index = directiveNames.indexOf(name);
    if (index === -1 || index !== directiveNames.lastIndexOf(name)) return null;
    const directive = directives[index];
    if (name === 'connect-src') {
      const whitespace = /^\s*/.exec(directive)?.[0] ?? '';
      directives[index] = `${whitespace}connect-src ${connectSrc}`;
    } else if (!directive.trim().split(/\s+/).includes(apiOrigin)) {
      // KLIPY previews are direct image and video requests to the selected API.
      directives[index] = `${directive.trimEnd()} ${apiOrigin}`;
    }
  }

  const contentStart = content.index + content[0].indexOf('"') + 1;
  const contentEnd = contentStart + content[1].length;
  const rewrittenTag = `${tag.slice(0, contentStart)}${directives.join(';')}${tag.slice(contentEnd)}`;
  return `${html.slice(0, start)}${rewrittenTag}${html.slice(start + tag.length)}`;
}

function isBundledIndexRequest(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === 'app:' &&
      parsed.host === 'concord' &&
      (parsed.pathname === '' || parsed.pathname === '/' || parsed.pathname === '/index.html')
    );
  } catch {
    return false;
  }
}

async function serveBundledIndex(
  absolutePath: string,
  ses: Session,
  apiOrigin: string
): Promise<Response> {
  const route = selfHostedSessionRouteFor(ses);
  if (route?.apiOrigin !== apiOrigin) return new Response(null, { status: 403 });

  const response = await net.fetch(pathToFileURL(absolutePath).href);
  let html: string;
  try {
    html = await response.text();
  } catch {
    return new Response(null, { status: 500 });
  }
  // A retired or replaced route cannot grant a document policy when a read resumes.
  if (selfHostedSessionRouteFor(ses) !== route) return new Response(null, { status: 403 });
  const mediaOrigin = route.selectedMediaOrigin;
  const transformed = applySelfHostedDocumentPolicy(
    html,
    selfHostedConnectSrc(
      apiOrigin,
      mediaOrigin !== null && isSelfHostedSessionOriginCurrent(ses, mediaOrigin)
        ? mediaOrigin
        : null
    ),
    apiOrigin
  );
  if (transformed === null) return new Response(null, { status: 500 });

  const headers = new Headers(response.headers);
  headers.delete('content-length');
  headers.set('cache-control', 'no-store');
  return new Response(transformed, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function registerProtocols(
  ses: Session,
  service: ServiceRecord,
  deps: ConnectionSessionDeps
): void {
  if (!deps.isPackaged) return;
  const { bundleRoot } = deps;
  // app:// (#830) — serves the bundled SPA from the asar bundle root. The pure
  // resolver validates the URL and rejects path traversal; net.fetch reads asar
  // paths transparently. pathToFileURL, not string concat, for Windows drive paths.
  ses.protocol.handle('app', async (request) => {
    const result = resolveAppProtocolPath(request.url, bundleRoot);
    if (!result.ok || !result.absolutePath) {
      return new Response(null, { status: result.status });
    }
    if (service.kind === 'selfhost' && isBundledIndexRequest(request.url)) {
      return serveBundledIndex(result.absolutePath, ses, service.origin);
    }
    return net.fetch(pathToFileURL(result.absolutePath).href);
  });
  // A self-hosted view never loads the remote SPA or its cache (invariant 4).
  if (service.kind === 'saas') {
    ses.protocol.handle(SPA_CACHE_SCHEME, (request) => serveSpaCache(request, deps));
  }
}

/** Configure `ses` for `service`, exactly once per Session (invariant 1). */
export function configureConnectionSession(
  ses: Session,
  service: ServiceRecord,
  deps: ConnectionSessionDeps
): void {
  if (configuredSessions.has(ses)) return;
  configuredSessions.add(ses);
  registerPermissionHandlers(ses, deps);
  if (service.kind === 'selfhost' && deps.isPackaged) {
    // The broker checks TCP authorities. This earlier gate also distinguishes the
    // HTTP and WebSocket schemes and blocks cross-origin redirects at every hop.
    ses.webRequest.onBeforeRequest((details, callback) => {
      const networkRequest = /^(?:https?|wss?):/i.test(details.url);
      callback({ cancel: networkRequest && !isSelfHostedSessionRequestAllowed(ses, details.url) });
    });
  }
  ses.webRequest.onBeforeSendHeaders(
    { urls: [`${service.origin}/api/v1/klipy/media*`] },
    (details, callback) => {
      injectKlipyHeaders(details, service);
      callback({ requestHeaders: details.requestHeaders });
    }
  );
  registerProtocols(ses, service, deps);
}

/** The kind of the service `wc` is bound to, or null when it is not bound. */
function boundKind(wc: WebContents, deps: ConnectionSessionDeps): ServiceKind | null {
  const record = boundRecord(wc, deps);
  if (!record) return null;
  return deps.getService(record.serviceId)?.kind ?? null;
}

/**
 * Packaged in-window navigation allowlist for a connection of `kind`. `app://concord`
 * for every kind; the remote SPA origin and `spa-cache://concord` for `saas` only.
 * The two non-special schemes compare protocol + host (`URL.origin` is the literal
 * "null" for them); the remote SPA compares canonical origins.
 */
function isPermittedPackagedNavTarget(
  parsedUrl: URL,
  kind: ServiceKind,
  spaOrigin: string | null,
  launchChannel: UpdateChannel | undefined
): boolean {
  if (parsedUrl.protocol === 'app:' && parsedUrl.host === 'concord') return true;
  if (kind !== 'saas' || launchChannel !== 'prerelease') return false;
  if (spaOrigin && parsedUrl.origin === spaOrigin) return true;
  return parsedUrl.protocol === `${SPA_CACHE_SCHEME}:` && parsedUrl.host === SPA_CACHE_HOST;
}

/**
 * #86 C6b: may `wc` hand a URL to the OS browser? Only the FOREGROUND connection's bound
 * primary, the sender `open-external` admits (`app-global-mutate`). `window.open` and
 * `will-navigate` need no click, so without this a hidden connection's script could open
 * the OS browser over the visible one. A call pop-out is unbound and is refused, as
 * `open-external` refuses it. Breaks if this reads the binding alone, or reads it at install.
 */
function mayExternalize(wc: WebContents, deps: ConnectionSessionDeps): boolean {
  const binding = deps.bindingFor(wc);
  if (binding?.role !== 'primary') return false;
  const record = deps.recordFor(binding.connectionId);
  if (!record || record.state === 'disposed' || record.webContents !== wc) return false;
  return deps.foreground()?.connectionId === record.connectionId;
}

/** Fire-and-forget; https only, symmetric with the open-external IPC handler (#754). */
function externalizeHttps(url: string): void {
  try {
    if (new URL(url).protocol !== 'https:') return;
  } catch {
    return;
  }
  shell.openExternal(url).catch(() => {});
}

function gateNavigation(
  event: { preventDefault(): void },
  navigationUrl: string,
  contents: WebContents,
  deps: ConnectionSessionDeps
): void {
  const kind = boundKind(contents, deps);
  // Unbound fails closed: no navigation and no externalization (invariant 2).
  if (kind === null) {
    event.preventDefault();
    return;
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(navigationUrl);
  } catch {
    // Malformed URL — fail closed. Do not navigate, do not externalize.
    event.preventDefault();
    return;
  }
  if (deps.isPackaged) {
    if (isPermittedPackagedNavTarget(parsedUrl, kind, deps.remoteSpaOrigin(), deps.launchChannel)) {
      return;
    }
  } else if (parsedUrl.hostname === 'localhost') {
    // Dev mode: allow any localhost port (HMR), block everything else.
    return;
  }
  event.preventDefault();
  // Drift safety net: an https: navigation goes to the OS browser so a bare <a> link
  // or SPA-driven redirect does not silently fail. javascript:, data:, file:, http:
  // and the rest are dropped after preventDefault. Foreground primary only (C6b).
  if (mayExternalize(contents, deps)) externalizeHttps(navigationUrl);
}

/**
 * The allow response for a call pop-out, or null when this open is not one (spec
 * 2026-12-23-pip-call-popout-design §3.2). The page can call `window.open` with no click, so
 * the opener must be the document `registerIpc` would admit as `app-global-mutate`: the
 * foreground connection's live primary, at a URL permitted for its kind. Must stay
 * synchronous: an `await` between a check and the answer would answer for another document.
 */
function callPopoutResponse(
  contents: WebContents,
  url: string,
  frameName: string,
  deps: ConnectionSessionDeps
): WindowOpenHandlerResponse | null {
  if (url !== 'about:blank' || !mayExternalize(contents, deps)) return null;
  const record = boundRecord(contents, deps);
  const service = record ? deps.getService(record.serviceId) : undefined;
  if (!record || !service) return null;
  const openerUrl = contents.mainFrame.url;
  if (!isPermittedFrameUrlForKind(openerUrl, service.kind, deps.remoteSpaOrigin())) return null;
  return deps.admitCallPopout(contents, record, service, frameName);
}

/**
 * The navigation gate for one webContents (`web-contents-created`). Every in-app
 * `window.open` is denied except a call pop-out; the foreground primary's https: target
 * goes to the OS browser (C6b), and any other document's is dropped. `will-navigate`
 * admits only the targets of the connection's kind.
 */
export function installNavigationGate(contents: WebContents, deps: ConnectionSessionDeps): void {
  contents.setWindowOpenHandler(({ url, frameName }) => {
    const popout = callPopoutResponse(contents, url, frameName, deps);
    if (popout) return popout;
    if (mayExternalize(contents, deps)) externalizeHttps(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event, navigationUrl) => {
    // The billing view runs its own Stripe-only gate (billing/billingWindow.ts), and
    // this check must stay first: the view joins that set before its loadURL.
    if (isBillingWebContents(contents)) return;
    gateNavigation(event, navigationUrl, contents, deps);
  });
}

/** Main-process requests that must carry this service's cookies use its own session. */
export function sessionFetchFor(
  service: ServiceRecord
): (url: string, init?: RequestInit) => Promise<Response> {
  return (url, init) => service.session.fetch(url, init);
}

/** Throws on the R1 breach (invariant 5). Pass every live webContents. */
export function assertDefaultSessionIsSaas(
  live: Iterable<WebContents>,
  bindingFor: (wc: WebContents) => SenderBinding | undefined,
  recordFor: (id: ConnectionId) => ConnectionRecord | undefined
): void {
  for (const wc of live) {
    if (wc.session !== session.defaultSession) continue;
    const binding = bindingFor(wc);
    const serviceId = binding ? recordFor(binding.connectionId)?.serviceId : undefined;
    if (serviceId !== SAAS_SERVICE_ID) {
      throw new Error('R1: a webContents that is not the saas connection runs on defaultSession');
    }
  }
}

export function _resetConnectionSessionForTesting(): void {
  currentArbiter = defaultCaptureArbiter;
  configuredSessions = new WeakSet<Session>();
}
