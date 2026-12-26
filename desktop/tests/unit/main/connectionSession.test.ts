// @vitest-environment node
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  const mk = (name: string) => ({
    name,
    protocol: { handle: vi.fn() },
    setPermissionRequestHandler: vi.fn(),
    setPermissionCheckHandler: vi.fn(),
    setDevicePermissionHandler: vi.fn(),
    setDisplayMediaRequestHandler: vi.fn(),
    webRequest: { onBeforeRequest: vi.fn(), onBeforeSendHeaders: vi.fn() },
    setProxy: vi.fn().mockResolvedValue(undefined),
    forceReloadProxyConfig: vi.fn().mockResolvedValue(undefined),
    closeAllConnections: vi.fn().mockResolvedValue(undefined),
    on: vi.fn(),
    fetch: vi.fn(),
  });
  return {
    mk,
    defaultSession: mk('default'),
    fromPath: vi.fn(),
    netFetch: vi.fn(),
    openExternal: vi.fn(() => Promise.resolve()),
    billing: new Set<unknown>(),
    handleChannelCacheProtocolRequest: vi.fn(),
  };
});
h.fromPath.mockImplementation((p: string) => ({ ...h.mk(`fromPath:${p}`) }));

vi.mock('electron', () => ({
  app: { getVersion: () => '1.2.3', isPackaged: true },
  net: { fetch: h.netFetch },
  shell: { openExternal: h.openExternal },
  session: { defaultSession: h.defaultSession, fromPath: h.fromPath },
}));
vi.mock('../../../src/main/selfHostedConnectBroker', () => ({
  startSelfHostedConnectBroker: async () => ({
    proxyUrl: 'socks5://127.0.0.1:12345',
    retire: async () => {},
  }),
}));
vi.mock('../../../src/main/billing/billingWindow', () => ({
  isBillingWebContents: (wc: unknown) => h.billing.has(wc),
}));
vi.mock('../../../src/main/spaCache/cacheProtocol', () => ({
  handleChannelCacheProtocolRequest: h.handleChannelCacheProtocolRequest,
}));

import {
  _resetConnectionSessionForTesting,
  applySelfHostedDocumentPolicy,
  assertDefaultSessionIsSaas,
  captureArbiter,
  configureConnectionSession,
  defaultCaptureArbiter,
  installNavigationGate,
  sessionFetchFor,
  sessionForService,
  setCaptureArbiter,
  type ConnectionSessionDeps,
} from '../../../src/main/connectionSession';
import {
  prepareSelfHostedSessionRoute,
  retireSelfHostedSessionRoute,
} from '../../../src/main/selfHostedSessionRoute';

const SAAS_ORIGIN = 'https://api.concordvoice.chat';
const SELF_ORIGIN = new URL('https://a.example').origin;
const OTHER_ORIGIN = new URL('https://b.example:8443').origin;
const SPA_ORIGIN = 'https://spa.concordvoice.chat';

type Fake = ReturnType<typeof h.mk>;
const asSession = (s: Fake) => s as never;

function service(kind: 'saas' | 'selfhost', ses: Fake, token: string | null = 'tok') {
  return {
    serviceId: kind === 'saas' ? 'saas' : 'svc-a',
    kind,
    origin: kind === 'saas' ? SAAS_ORIGIN : SELF_ORIGIN,
    dirKey: kind === 'saas' ? '' : 'abc',
    session: asSession(ses),
    custody: { getCachedAccessToken: () => token },
  } as never;
}

const bindings = new Map<unknown, { connectionId: string; role: string; serviceId?: string }>();
function makeDeps(over: Partial<ConnectionSessionDeps> = {}): ConnectionSessionDeps {
  return {
    isPackaged: true,
    bundleRoot: '/bundle',
    getLiveDir: () => '/live',
    remoteSpaOrigin: () => SPA_ORIGIN,
    bindingFor: (wc) => bindings.get(wc) as never,
    recordFor: (id) => ({ connectionId: id, serviceId: 'saas', generation: 1 }) as never,
    getService: () => undefined,
    foreground: () => null,
    admitCallPopout: () => null,
    ...over,
  };
}
const wc = (extra: object = {}) => ({ id: 1, ...extra }) as never;

function permissionRequest(ses: Fake, contents: unknown, permission: string): boolean {
  const handler = ses.setPermissionRequestHandler.mock.calls[0][0];
  const cb = vi.fn();
  handler(contents, permission, cb, {});
  expect(cb).toHaveBeenCalledTimes(1);
  return cb.mock.calls[0][0];
}

beforeEach(() => {
  bindings.clear();
  h.billing.clear();
  _resetConnectionSessionForTesting();
  vi.clearAllMocks();
  for (const s of [h.defaultSession]) {
    s.protocol.handle.mockClear();
  }
  h.netFetch.mockReset();
});

describe('configureConnectionSession', () => {
  it('registers handlers once when called twice on the same session', () => {
    const ses = h.mk('s1');
    const svc = service('selfhost', ses);
    configureConnectionSession(asSession(ses), svc, makeDeps());
    configureConnectionSession(asSession(ses), svc, makeDeps());
    expect(ses.protocol.handle).toHaveBeenCalledTimes(1);
    expect(ses.setPermissionRequestHandler).toHaveBeenCalledTimes(1);
    expect(ses.webRequest.onBeforeSendHeaders).toHaveBeenCalledTimes(1);
    expect(ses.webRequest.onBeforeRequest).toHaveBeenCalledTimes(1);
  });

  it('handles app:// on every session and spa-cache:// only for saas', () => {
    const saas = h.mk('saas');
    const self = h.mk('self');
    configureConnectionSession(asSession(saas), service('saas', saas), makeDeps());
    configureConnectionSession(asSession(self), service('selfhost', self), makeDeps());
    const schemes = (s: Fake) => s.protocol.handle.mock.calls.map((c: unknown[]) => c[0]);
    expect(schemes(saas)).toContain('app');
    expect(schemes(saas)).toHaveLength(2);
    expect(schemes(self)).toEqual(['app']);
    expect(saas.webRequest.onBeforeRequest).not.toHaveBeenCalled();
  });

  it('serveSpaCache dispatches to handleChannelCacheProtocolRequest(request, "prerelease") only when launchChannel === "prerelease"', async () => {
    const prereleaseSession = h.mk('saas-prerelease');
    const cachedResponse = new Response('<html>cached</html>', { status: 200 });
    h.handleChannelCacheProtocolRequest.mockResolvedValueOnce(cachedResponse);

    configureConnectionSession(
      asSession(prereleaseSession),
      service('saas', prereleaseSession),
      makeDeps({ launchChannel: 'prerelease' })
    );
    const prereleaseHandler = prereleaseSession.protocol.handle.mock.calls.find(
      (c: unknown[]) => c[0] === 'spa-cache'
    )?.[1] as ((req: Request) => Promise<Response>) | undefined;
    expect(prereleaseHandler).toBeDefined();

    const req = new Request('spa-cache://concord/index.html');
    const res = await prereleaseHandler!(req);
    expect(res).toBe(cachedResponse);
    expect(h.handleChannelCacheProtocolRequest).toHaveBeenCalledExactlyOnceWith(req, 'prerelease');
  });

  it.each(['stable', 'pilot', undefined] as const)(
    'serveSpaCache returns 404 without calling handleChannelCacheProtocolRequest when launchChannel is %s',
    async (launchChannel) => {
      const saas = h.mk(`saas-${String(launchChannel)}`);
      configureConnectionSession(
        asSession(saas),
        service('saas', saas),
        makeDeps({ launchChannel })
      );
      const handler = saas.protocol.handle.mock.calls.find(
        (c: unknown[]) => c[0] === 'spa-cache'
      )?.[1] as ((req: Request) => Promise<Response>) | undefined;
      expect(handler).toBeDefined();

      const res = await handler!(new Request('spa-cache://concord/index.html'));
      expect(res.status).toBe(404);
      expect(h.handleChannelCacheProtocolRequest).not.toHaveBeenCalled();
    }
  );

  it('gives each packaged self-hosted index only its installed API and approved media origins', async () => {
    const index = readFileSync(new URL('../../../index.html', import.meta.url), 'utf8');
    h.netFetch.mockImplementation(
      async () => new Response(index, { headers: { 'content-type': 'text/html' } })
    );
    const first = h.mk('first');
    const second = h.mk('second');
    const firstOrigin = 'https://first.example';
    const secondOrigin = 'https://second.example:8443';
    await prepareSelfHostedSessionRoute(asSession(first), firstOrigin, {
      selectedMediaOrigin: 'https://media.first.example',
      isAuthorityCurrent: () => true,
    });
    await prepareSelfHostedSessionRoute(asSession(second), secondOrigin, {
      selectedMediaOrigin: null,
      isAuthorityCurrent: () => true,
    });
    configureConnectionSession(
      asSession(first),
      { ...service('selfhost', first), origin: firstOrigin } as never,
      makeDeps()
    );
    configureConnectionSession(
      asSession(second),
      { ...service('selfhost', second), origin: secondOrigin } as never,
      makeDeps()
    );
    const handler = (ses: Fake) => ses.protocol.handle.mock.calls[0][1];
    const firstResponse = await handler(first)({ url: 'app://concord/index.html' });
    const secondResponse = await handler(second)({ url: 'app://concord/index.html' });
    const rootResponse = await handler(first)({ url: 'app://concord/' });
    expect(firstResponse.headers.get('cache-control')).toBe('no-store');
    const firstHtml = await firstResponse.text();
    const secondHtml = await secondResponse.text();

    expect(firstHtml).toContain(
      "connect-src 'self' https://first.example wss://first.example https://media.first.example wss://media.first.example;"
    );
    expect(firstHtml).toContain('connect-src already covers');
    expect(firstHtml).toContain("img-src 'self' data: blob: https://cdn.jsdelivr.net");
    expect(firstHtml).toContain("media-src 'self' blob: http://localhost:*");
    expect(secondHtml).toContain(
      "connect-src 'self' https://second.example:8443 wss://second.example:8443;"
    );
    const sourcesFor = (html: string, name: 'img-src' | 'media-src') =>
      new RegExp(`\\b${name}\\s+([^;]+);`).exec(html)?.[1].trim().split(/\s+/);
    for (const name of ['img-src', 'media-src'] as const) {
      expect(sourcesFor(firstHtml, name)).toContain(firstOrigin);
      expect(sourcesFor(firstHtml, name)).not.toContain('https://media.first.example');
      expect(sourcesFor(secondHtml, name)).toContain(secondOrigin);
      expect(sourcesFor(secondHtml, name)).not.toContain('https://second.example');
    }
    expect(secondHtml).not.toContain('first.example');
    expect(await rootResponse.text()).toContain(
      "connect-src 'self' https://first.example wss://first.example"
    );
  });

  it('fails closed when the bundled CSP tag or its target directives are missing or ambiguous', () => {
    const apiOrigin = 'https://api.example';
    const source = "'self' https://api.example wss://api.example";
    const tag = (policy: string) =>
      `<meta http-equiv="Content-Security-Policy" content="${policy}" />`;
    const complete = "connect-src 'self'; img-src 'self'; media-src 'self';";
    const invalidHtml = [
      '',
      tag(complete) + tag(complete),
      tag("img-src 'self'; media-src 'self';"),
      tag("connect-src 'self'; media-src 'self';"),
      tag("connect-src 'self'; img-src 'self';"),
      tag(`${complete} connect-src https://old.example;`),
      tag(`${complete} IMG-SRC https://old.example;`),
      tag(`${complete} media-src https://old.example;`),
    ];
    for (const html of invalidHtml) {
      expect(applySelfHostedDocumentPolicy(html, source, apiOrigin)).toBeNull();
    }
  });

  it('keeps the API usable without media consent and rejects a retired snapshot', async () => {
    const index = `<meta http-equiv="Content-Security-Policy" content="connect-src 'self'; img-src 'self'; media-src 'self';" />`;
    h.netFetch.mockResolvedValue(new Response(index));
    const ses = h.mk('policy');
    configureConnectionSession(asSession(ses), service('selfhost', ses), makeDeps());
    const handler = ses.protocol.handle.mock.calls[0][1];
    const request = { url: 'app://concord/index.html' };
    const unprepared = await handler(request);
    expect(unprepared.status).toBe(403);
    await prepareSelfHostedSessionRoute(asSession(ses), SELF_ORIGIN, {
      selectedMediaOrigin: null,
      isAuthorityCurrent: () => true,
    });
    const available = await handler(request);
    expect(await available.text()).toContain(
      "connect-src 'self' https://a.example wss://a.example;"
    );

    h.netFetch.mockResolvedValue({
      text: async () => {
        await retireSelfHostedSessionRoute(asSession(ses));
        return index;
      },
    });
    const retiredWhileReading = await handler(request);
    expect(retiredWhileReading.status).toBe(403);
  });

  it('uses the same route for every HTTP and websocket request in the packaged session', async () => {
    const ses = h.mk('policy');
    const media = 'http://media.example:8080';
    let mediaApproved = true;
    await prepareSelfHostedSessionRoute(asSession(ses), SELF_ORIGIN, {
      selectedMediaOrigin: media,
      isAuthorityCurrent: (origin) => origin !== media || mediaApproved,
    });
    configureConnectionSession(asSession(ses), service('selfhost', ses), makeDeps());
    const [handler] = ses.webRequest.onBeforeRequest.mock.calls[0];
    const allows = (url: string) => {
      const callback = vi.fn();
      handler({ url }, callback);
      return callback.mock.calls[0][0].cancel === false;
    };
    expect(allows('app://concord/assets/index.js')).toBe(true);
    expect(allows('blob:app://concord/local-media')).toBe(true);
    expect(allows('file:///bundle/index.html')).toBe(true);
    expect(allows('data:text/plain,local')).toBe(true);
    expect(allows('https://a.example/path')).toBe(true);
    expect(allows('wss://a.example/socket')).toBe(true);
    expect(allows('ws://media.example:8080/socket')).toBe(true);
    expect(allows('ws://a.example/socket')).toBe(false);
    expect(allows('wss://media.example:8080/socket')).toBe(false);
    expect(allows('https://a.example:8443/path')).toBe(false);
    expect(allows('https://other.example/location')).toBe(false);
    mediaApproved = false;
    expect(allows('ws://media.example:8080/socket')).toBe(false);
    expect(allows('https://a.example/path')).toBe(true);
  });

  it('keeps the SaaS packaged index as the unmodified bundled asset', async () => {
    const ses = h.mk('saas-index');
    const response = new Response('<html>hosted</html>');
    h.netFetch.mockResolvedValue(response);
    configureConnectionSession(asSession(ses), service('saas', ses), makeDeps());
    const served = await ses.protocol.handle.mock.calls[0][1]({ url: 'app://concord/index.html' });
    expect(served).toBe(response);
  });

  it('attaches select-hid-device once per session and denies outside an active ceremony', () => {
    const ses = h.mk('hid');
    configureConnectionSession(asSession(ses), service('selfhost', ses), makeDeps());
    const hid = ses.on.mock.calls.filter((c: unknown[]) => c[0] === 'select-hid-device');
    expect(hid).toHaveLength(1);
    const event = { preventDefault: vi.fn() };
    const cb = vi.fn();
    hid[0][1](event, { deviceList: [{ deviceId: 'd1' }] }, cb);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(cb).toHaveBeenCalledWith('');
  });

  it('attaches will-download once per session', () => {
    const ses = h.mk('download-once');
    const svc = service('selfhost', ses);
    configureConnectionSession(asSession(ses), svc, makeDeps());
    configureConnectionSession(asSession(ses), svc, makeDeps());
    expect(ses.on.mock.calls.filter((c: unknown[]) => c[0] === 'will-download')).toHaveLength(1);
  });

  it.each([
    ['allows a download from a bound view', 'bound', 0],
    ['prevents a download from an unbound view', 'unbound', 1],
    ['allows a download with no webContents', 'none', 0],
  ] as const)('%s', (_case, source, prevented) => {
    const ses = h.mk('download');
    configureConnectionSession(asSession(ses), service('selfhost', ses), makeDeps());
    const [, listener] = ses.on.mock.calls.find((c: unknown[]) => c[0] === 'will-download')!;
    const contents = source === 'none' ? undefined : wc();
    // Bound after the handler is installed: the binding is read at the event.
    if (source === 'bound') bindings.set(contents, { connectionId: 'c1', role: 'primary' });
    const event = { preventDefault: vi.fn() };

    listener(event, {}, contents);

    expect(event.preventDefault).toHaveBeenCalledTimes(prevented);
  });
});

describe('permission request handler', () => {
  function setup() {
    const ses = h.mk('perm');
    configureConnectionSession(asSession(ses), service('selfhost', ses), makeDeps());
    return ses;
  }

  it('denies a request from an unbound webContents', () => {
    expect(permissionRequest(setup(), wc(), 'media')).toBe(false);
  });

  it('denies geolocation for a bound webContents', () => {
    const ses = setup();
    const c = wc();
    bindings.set(c, { connectionId: 'c1', role: 'primary' });
    expect(permissionRequest(ses, c, 'geolocation')).toBe(false);
  });

  it('allows media for a bound webContents', () => {
    const ses = setup();
    const c = wc();
    bindings.set(c, { connectionId: 'c1', role: 'primary' });
    expect(permissionRequest(ses, c, 'media')).toBe(true);
  });

  it('defaultCaptureArbiter: null ref and geolocation deny, others allow', () => {
    expect(defaultCaptureArbiter.decide(null, 'media', {})).toBe(false);
    expect(captureArbiter()).toBe(defaultCaptureArbiter);
    const ref = { connectionId: 'c1', generation: 1 } as never;
    expect(defaultCaptureArbiter.decide(ref, 'geolocation', {})).toBe(false);
    expect(defaultCaptureArbiter.decide(ref, 'media', {})).toBe(true);
  });

  it('check handler: a document check resolves its binding', () => {
    const ses = setup();
    const check = ses.setPermissionCheckHandler.mock.calls[0][0];
    const c = wc();
    expect(check(c, 'media', '', { isMainFrame: true })).toBe(false);
    bindings.set(c, { connectionId: 'c1', role: 'primary' });
    expect(check(c, 'media', '', { isMainFrame: true })).toBe(true);
    expect(check(c, 'geolocation', '', { isMainFrame: true })).toBe(false);
  });

  // #87 RC-5: rewritten on purpose. #86 pinned the off-document branch to the static
  // policy, which answered `true` for `media` / `display-capture` with no binding and
  // no arbiter. Capture is now denied there; the rest keep the static policy.
  it('check handler: an off-document check denies capture without the arbiter and keeps the static policy for the rest', () => {
    const ses = setup();
    const check = ses.setPermissionCheckHandler.mock.calls[0][0];
    const decide = vi.fn(() => true);
    setCaptureArbiter({ decide });
    // Electron passes null for notification and service-worker checks.
    expect(check(null, 'media', '', { isMainFrame: false })).toBe(false);
    expect(check(null, 'display-capture', '', { isMainFrame: false })).toBe(false);
    expect(check(null, 'notifications', '', { isMainFrame: false })).toBe(true);
    expect(check(null, 'geolocation', '', { isMainFrame: false })).toBe(false);
    expect(decide).not.toHaveBeenCalled();
  });

  it('passes an ArbiterContext: phase, the binding role and isMainFrame', () => {
    const ses = setup();
    const check = ses.setPermissionCheckHandler.mock.calls[0][0];
    const request = ses.setPermissionRequestHandler.mock.calls[0][0];
    const decide = vi.fn(() => true);
    setCaptureArbiter({ decide });
    const c = wc();
    bindings.set(c, { connectionId: 'c1', role: 'primary' });
    const checkDetails = { isMainFrame: true };
    check(c, 'media', '', checkDetails);
    expect(decide).toHaveBeenLastCalledWith(
      expect.objectContaining({ connectionId: 'c1', generation: 1 }),
      'media',
      checkDetails,
      { phase: 'check', role: 'primary', isMainFrame: true }
    );
    const second = wc({ id: 2 });
    bindings.set(second, { connectionId: 'c1', role: 'primary' });
    request(second, 'display-capture', vi.fn(), { isMainFrame: 'yes' });
    expect(decide).toHaveBeenLastCalledWith(
      expect.objectContaining({ connectionId: 'c1' }),
      'display-capture',
      { isMainFrame: 'yes' },
      { phase: 'request', role: 'primary', isMainFrame: false }
    );
    const unbound = wc({ id: 3 });
    request(unbound, 'media', vi.fn(), undefined);
    expect(decide).toHaveBeenLastCalledWith(null, 'media', undefined, {
      phase: 'request',
      role: null,
      isMainFrame: false,
    });
  });

  it('never installs a display-media request handler', () => {
    const ses = setup();
    expect(ses.setDisplayMediaRequestHandler).not.toHaveBeenCalled();
    expect(h.defaultSession.setDisplayMediaRequestHandler).not.toHaveBeenCalled();
  });

  it('setCaptureArbiter overrides the decision and its unsubscribe restores the default', () => {
    const ses = setup();
    const c = wc();
    bindings.set(c, { connectionId: 'c1', role: 'primary' });
    const restore = setCaptureArbiter({ decide: () => false });
    expect(permissionRequest(ses, c, 'media')).toBe(false);
    restore();
    expect(captureArbiter()).toBe(defaultCaptureArbiter);
    ses.setPermissionRequestHandler.mock.calls[0][0](c, 'media', (v: boolean) => {
      expect(v).toBe(true);
    });
  });
});

describe('KLIPY header injection', () => {
  function run(svcOrigin: 'saas' | 'selfhost', token: string | null, url: string) {
    const ses = h.mk('klipy');
    const svc = service(svcOrigin, ses, token);
    configureConnectionSession(asSession(ses), svc, makeDeps());
    const [filter, listener] = ses.webRequest.onBeforeSendHeaders.mock.calls[0];
    const cb = vi.fn();
    listener({ url, requestHeaders: {} as Record<string, string> }, cb);
    return { filter, headers: cb.mock.calls[0][0].requestHeaders as Record<string, string>, svc };
  }

  it('filters on the service origin klipy media path', () => {
    const { filter, svc } = run('selfhost', 'tok', `${SELF_ORIGIN}/api/v1/klipy/media/x`);
    expect(filter).toEqual({ urls: [`${(svc as { origin: string }).origin}/api/v1/klipy/media*`] });
  });

  it('adds Authorization when token present and origin matches', () => {
    const { headers } = run('selfhost', 'tok', `${SELF_ORIGIN}/api/v1/klipy/media/x`);
    expect(headers['Authorization']).toBe('Bearer tok');
  });

  it('adds no header when the token is null', () => {
    const { headers } = run('selfhost', null, `${SELF_ORIGIN}/api/v1/klipy/media/x`);
    expect(headers['Authorization']).toBeUndefined();
  });

  it("adds no header for another service's origin inside this session", () => {
    const { headers } = run('selfhost', 'tok', `${OTHER_ORIGIN}/api/v1/klipy/media/x`);
    expect(headers['Authorization']).toBeUndefined();
  });
});

describe('sessionForService', () => {
  it('returns defaultSession for saas', () => {
    expect(sessionForService('saas', '', '/root')).toBe(h.defaultSession);
  });

  it('uses session.fromPath(<root>/profiles/<dirKey>/session) for selfhost', () => {
    sessionForService('selfhost', 'abc', '/root');
    expect(h.fromPath).toHaveBeenCalledWith('/root/profiles/abc/session');
  });
});

describe('sessionFetchFor', () => {
  it('delegates to the service session fetch', async () => {
    const ses = h.mk('f');
    ses.fetch.mockResolvedValue('resp');
    const f = sessionFetchFor(service('selfhost', ses));
    await expect(f('https://x/y', { method: 'GET' })).resolves.toBe('resp');
    expect(ses.fetch).toHaveBeenCalledWith('https://x/y', { method: 'GET' });
  });
});

describe('installNavigationGate', () => {
  // `place` is where the bound document sits (#86 C6b): the foreground connection's
  // primary (the default), a background connection's primary, or an unbound child of the
  // foreground connection (the call pop-out).
  function gate(
    serviceId: string | null,
    opts: Partial<ConnectionSessionDeps> = {},
    place: 'foreground' | 'background' | 'popout' = 'foreground'
  ) {
    const handlers: Record<string, (...a: never[]) => unknown> = {};
    let openHandler: ((d: { url: string }) => { action: string }) | null = null;
    const contents = {
      on: vi.fn((ev: string, fn: never) => {
        handlers[ev] = fn;
      }),
      setWindowOpenHandler: vi.fn((fn: never) => {
        openHandler = fn;
      }),
    };
    if (serviceId && place !== 'popout') {
      bindings.set(contents, { connectionId: 'c1', role: 'primary', serviceId });
    }
    // A pop-out is not bound; the record's webContents is the primary that opened it.
    const record = {
      connectionId: 'c1',
      serviceId,
      state: 'live',
      webContents: place === 'popout' ? {} : contents,
    };
    const other = { connectionId: 'c2', serviceId: 'svc-b', state: 'live', webContents: {} };
    const deps = makeDeps({
      bindingFor: (w) => {
        const b = bindings.get(w);
        return b && ({ connectionId: b.connectionId, role: b.role } as never);
      },
      recordFor: () => record as never,
      foreground: () => (place === 'background' ? other : record) as never,
      getService: (id) =>
        id === 'saas'
          ? (service('saas', h.defaultSession) as never)
          : (service('selfhost', h.mk('x')) as never),
      ...opts,
    });
    installNavigationGate(contents as never, deps);
    const nav = (url: string) => {
      const event = { preventDefault: vi.fn() };
      (handlers['will-navigate'] as (e: unknown, u: string) => void)(event, url);
      return event.preventDefault.mock.calls.length > 0;
    };
    return { nav, open: (url: string) => openHandler!({ url }), contents };
  }

  it('prevents navigation for an unbound webContents and denies window open', () => {
    const g = gate(null);
    expect(g.nav('app://concord/index.html')).toBe(true);
    expect(g.open('https://example.com/').action).toBe('deny');
    expect(h.openExternal).not.toHaveBeenCalled();
  });

  it('saas-bound: permits app://concord, spa-cache and the remote SPA origin when launchChannel === "prerelease"', () => {
    const g = gate('saas', { launchChannel: 'prerelease' });
    expect(g.nav('app://concord/index.html')).toBe(false);
    expect(g.nav('spa-cache://concord/index.html')).toBe(false);
    expect(g.nav(`${SPA_ORIGIN}/channels`)).toBe(false);
  });

  it.each(['stable', 'pilot', undefined] as const)(
    'saas-bound: blocks spa-cache://concord and remote SPA origin when launchChannel is %s',
    (launchChannel) => {
      const g = gate('saas', { launchChannel });
      expect(g.nav('app://concord/index.html')).toBe(false);
      expect(g.nav('spa-cache://concord/index.html')).toBe(true);
      expect(h.openExternal).not.toHaveBeenCalled();
      expect(g.nav(`${SPA_ORIGIN}/channels`)).toBe(true);
      expect(h.openExternal).toHaveBeenCalledWith(`${SPA_ORIGIN}/channels`);
    }
  );

  it('selfhost-bound: permits only app://concord (and dev localhost)', () => {
    const g = gate('svc-a');
    expect(g.nav('app://concord/index.html')).toBe(false);
    expect(g.nav(`${SPA_ORIGIN}/channels`)).toBe(true);
    expect(g.nav('spa-cache://concord/index.html')).toBe(true);
  });

  it('selfhost-bound dev mode permits http://localhost on any port', () => {
    const g = gate('svc-a', { isPackaged: false });
    expect(g.nav('http://localhost:5173/')).toBe(false);
    expect(g.nav('https://evil.example/')).toBe(true);
  });

  it('externalizes external https navigation instead of navigating', () => {
    const g = gate('svc-a');
    expect(g.nav('https://evil.example/path')).toBe(true);
    expect(h.openExternal).toHaveBeenCalledWith('https://evil.example/path');
    h.openExternal.mockClear();
    expect(g.nav('javascript:alert(1)')).toBe(true);
    expect(h.openExternal).not.toHaveBeenCalled();
    expect(g.open('https://example.com/').action).toBe('deny');
    expect(h.openExternal).toHaveBeenCalledWith('https://example.com/');
  });

  it('prevents navigation on a malformed URL', () => {
    expect(gate('svc-a').nav('not a url')).toBe(true);
  });

  it.each(['saas', 'svc-a'])('%s packaged mode refuses localhost', (serviceId) => {
    expect(gate(serviceId).nav('http://localhost:5173/')).toBe(true);
  });

  it.each(['saas', 'svc-a'])('%s packaged mode permits only the exact app host', (serviceId) => {
    const g = gate(serviceId);
    expect(g.nav('app://concord/index.html')).toBe(false);
    expect(g.nav('app://evil/index.html')).toBe(true);
    expect(g.nav('app://concord.evil/index.html')).toBe(true);
  });

  it.each<[string, Partial<ConnectionSessionDeps>]>([
    [
      'a disposed record',
      {
        recordFor: () => ({ connectionId: 'c1', serviceId: 'saas', state: 'disposed' }) as never,
      },
    ],
    ['a missing record', { recordFor: () => undefined }],
    ['an unregistered service', { getService: () => undefined }],
  ])('prevents in-app navigation for %s', (_name, opts) => {
    expect(gate('saas').nav('app://concord/index.html')).toBe(false);
    expect(gate('saas', opts).nav('app://concord/index.html')).toBe(true);
  });

  it('does not hand an http or data navigation to the OS browser', () => {
    const g = gate('svc-a');
    expect(g.nav('http://evil.example/')).toBe(true);
    expect(g.nav('data:text/html,x')).toBe(true);
    expect(h.openExternal).not.toHaveBeenCalled();
  });

  // #86 C6b: window.open and will-navigate need no click, so a hidden connection could
  // open the OS browser over the visible one. Only the foreground primary externalizes,
  // the sender `open-external` admits (app-global-mutate).
  it('a background primary neither navigates nor opens the OS browser', () => {
    for (const serviceId of ['svc-a', 'saas']) {
      const g = gate(serviceId, {}, 'background');
      expect(g.nav('https://evil.example/path')).toBe(true);
      expect(g.open('https://evil.example/popup').action).toBe('deny');
    }
    expect(h.openExternal).not.toHaveBeenCalled();
  });

  it('a call pop-out neither navigates away nor opens the OS browser', () => {
    const g = gate('saas', {}, 'popout');
    expect(g.nav('https://evil.example/path')).toBe(true);
    expect(g.open('https://evil.example/popup').action).toBe('deny');
    expect(h.openExternal).not.toHaveBeenCalled();
  });

  it('a background primary keeps its in-app navigation allowlist', () => {
    const g = gate('saas', { launchChannel: 'prerelease' }, 'background');
    expect(g.nav('app://concord/index.html')).toBe(false);
    expect(g.nav(`${SPA_ORIGIN}/channels`)).toBe(false);
  });

  it('the foreground primary still opens https in the OS browser while another is hidden', () => {
    const g = gate('svc-a', {}, 'foreground');
    expect(g.open('https://example.com/').action).toBe('deny');
    expect(g.nav('https://example.com/next')).toBe(true);
    expect(h.openExternal.mock.calls).toEqual([
      ['https://example.com/'],
      ['https://example.com/next'],
    ]);
  });

  it('leaves the billing view to its own Stripe gate', () => {
    const g = gate(null);
    h.billing.add(g.contents);
    expect(g.nav('https://pay.concordvoice.com/c/pay')).toBe(false);
    expect(h.openExternal).not.toHaveBeenCalled();
  });
});

// Spec 2026-12-23-pip-call-popout-design §3.2. Every refused case changes one input of
// the control's setup.
describe('installNavigationGate: the call pop-out open', () => {
  const ALLOW = Object.freeze({ action: 'allow' as const, createWindow: vi.fn() });
  const APP_URL = 'app://concord/index.html';
  const NAME = 'concord-pip:call';

  interface Setup {
    kind?: 'saas' | 'selfhost';
    openerUrl?: string;
    spaOrigin?: string | null;
    bound?: boolean;
    background?: boolean;
    stale?: boolean;
    state?: 'live' | 'disposed';
    recordMissing?: boolean;
    serviceMissing?: boolean;
    admitted?: typeof ALLOW | null;
  }

  function popoutGate(s: Setup = {}) {
    const kind = s.kind ?? 'saas';
    let handler!: (d: { url: string; frameName: string }) => unknown;
    const contents = {
      on: vi.fn(),
      setWindowOpenHandler: vi.fn((fn: typeof handler) => {
        handler = fn;
      }),
      mainFrame: { url: s.openerUrl ?? APP_URL, frameTreeNodeId: 1 },
    };
    const svc = service(kind, kind === 'saas' ? h.defaultSession : h.mk('self'));
    const record = {
      connectionId: 'c1',
      serviceId: kind === 'saas' ? 'saas' : 'svc-a',
      state: s.state ?? 'live',
      generation: 1,
      webContents: s.stale ? {} : contents,
    };
    const other = { ...record, connectionId: 'c2', webContents: {} };
    if (s.bound !== false) bindings.set(contents, { connectionId: 'c1', role: 'primary' });
    const admit = vi.fn(() => (s.admitted === undefined ? ALLOW : s.admitted));
    installNavigationGate(
      contents as never,
      makeDeps({
        remoteSpaOrigin: () => (s.spaOrigin === undefined ? SPA_ORIGIN : s.spaOrigin),
        recordFor: () => (s.recordMissing ? undefined : (record as never)),
        foreground: () => (s.background ? other : record) as never,
        getService: () => (s.serviceMissing ? undefined : svc),
        admitCallPopout: admit,
      })
    );
    const open = (url = 'about:blank', frameName = NAME) => handler({ url, frameName });
    return { open, admit, contents, record, svc };
  }

  it.each<[string, Setup]>([
    ['a saas primary on the packaged document', {}],
    ['a saas primary on the remote SPA origin', { openerUrl: `${SPA_ORIGIN}/channels` }],
    ['a self-hosted primary on the packaged document', { kind: 'selfhost' }],
  ])('control: %s gets exactly the admitted response', (_name, setup) => {
    const g = popoutGate(setup);
    expect(g.open()).toBe(ALLOW);
    expect(g.admit.mock.calls).toEqual([[g.contents, g.record, g.svc, NAME]]);
    const [opener, record, svc] = g.admit.mock.calls[0] as unknown as unknown[];
    expect(opener).toBe(g.contents);
    expect(record).toBe(g.record);
    expect(svc).toBe(g.svc);
    expect(h.openExternal).not.toHaveBeenCalled();
  });

  it('judges the opener at each open, not when the handler is installed', () => {
    const setup: Setup = { openerUrl: `${SPA_ORIGIN}/channels` };
    const g = popoutGate(setup);
    const changes: Array<[change: () => void, restore: () => void]> = [
      [() => (setup.background = true), () => (setup.background = false)],
      [
        () => (g.contents.mainFrame.url = 'https://evil.example/'),
        () => (g.contents.mainFrame.url = `${SPA_ORIGIN}/channels`),
      ],
      [() => (g.record.state = 'disposed'), () => (g.record.state = 'live')],
      [() => (setup.spaOrigin = null), () => (setup.spaOrigin = SPA_ORIGIN)],
    ];
    expect(g.open()).toBe(ALLOW);
    for (const [change, restore] of changes) {
      g.admit.mockClear();
      change();
      expect(g.open()).toEqual({ action: 'deny' });
      expect(g.admit).not.toHaveBeenCalled();
      restore();
      expect(g.open()).toBe(ALLOW);
    }
  });

  it('refuses a binding whose role is not primary', () => {
    const g = popoutGate();
    bindings.set(g.contents, { connectionId: 'c1', role: 'secondary' });
    expect(g.open()).toEqual({ action: 'deny' });
    expect(g.open('https://example.com/')).toEqual({ action: 'deny' });
    expect(g.admit).not.toHaveBeenCalled();
    expect(h.openExternal).not.toHaveBeenCalled();
  });

  it('passes the page-chosen frame name through for admitCallPopout to judge', () => {
    const g = popoutGate();
    g.open('about:blank', 'concord-pip:screen-user-a');
    expect(g.admit).toHaveBeenCalledWith(g.contents, g.record, g.svc, 'concord-pip:screen-user-a');
  });

  it.each(['about:blank#x', 'about:srcdoc', ''])(
    'denies the url %j without asking admitCallPopout or the OS browser',
    (url) => {
      const g = popoutGate();
      expect(g.open(url)).toEqual({ action: 'deny' });
      expect(g.admit).not.toHaveBeenCalled();
      expect(h.openExternal).not.toHaveBeenCalled();
    }
  );

  it('sends an https url to the OS browser and denies it, pop-out frame name or not', () => {
    const g = popoutGate();
    expect(g.open('https://example.com/')).toEqual({ action: 'deny' });
    expect(g.admit).not.toHaveBeenCalled();
    expect(h.openExternal.mock.calls).toEqual([['https://example.com/']]);
  });

  it.each<[string, Setup]>([
    ["a background connection's primary", { background: true }],
    ['an unbound webContents', { bound: false }],
    ['a stale primary (the record holds another webContents)', { stale: true }],
    ['a disposed primary', { state: 'disposed' }],
    ['a primary whose record is gone', { recordMissing: true }],
  ])('refuses %s and externalizes nothing', (_name, setup) => {
    const g = popoutGate(setup);
    expect(g.open()).toEqual({ action: 'deny' });
    expect(g.open('https://example.com/')).toEqual({ action: 'deny' });
    expect(g.admit).not.toHaveBeenCalled();
    expect(h.openExternal).not.toHaveBeenCalled();
  });

  it('refuses a primary whose service is not registered', () => {
    const g = popoutGate({ serviceMissing: true });
    expect(g.open()).toEqual({ action: 'deny' });
    expect(g.admit).not.toHaveBeenCalled();
  });

  it.each<[string, Setup]>([
    [
      'a self-hosted connection on the remote SPA origin',
      { kind: 'selfhost', openerUrl: `${SPA_ORIGIN}/channels` },
    ],
    ['a saas connection on a foreign https origin', { openerUrl: 'https://evil.example/' }],
    [
      'a saas connection on the remote SPA origin once it is turned off',
      { openerUrl: `${SPA_ORIGIN}/channels`, spaOrigin: null },
    ],
  ])('refuses %s although it may externalize', (_name, setup) => {
    const g = popoutGate(setup);
    expect(g.open()).toEqual({ action: 'deny' });
    expect(g.admit).not.toHaveBeenCalled();
    expect(h.openExternal).not.toHaveBeenCalled();
    // The opener check is what refused it: the same document still reaches the browser.
    g.open('https://example.com/');
    expect(h.openExternal.mock.calls).toEqual([['https://example.com/']]);
  });

  it('denies when admitCallPopout returns null and sends about:blank nowhere', () => {
    const g = popoutGate({ admitted: null });
    expect(g.open()).toEqual({ action: 'deny' });
    expect(g.admit).toHaveBeenCalledTimes(1);
    expect(h.openExternal).not.toHaveBeenCalled();
  });

  it('answers synchronously: the return value is the decision, not a promise', () => {
    const allowed = popoutGate().open();
    const denied = popoutGate({ background: true }).open();
    expect(allowed).not.toBeInstanceOf(Promise);
    expect(allowed).toHaveProperty('action', 'allow');
    expect(denied).not.toBeInstanceOf(Promise);
    expect(denied).toHaveProperty('action', 'deny');
  });
});

describe('assertDefaultSessionIsSaas', () => {
  const onDefault = (extra = {}) => ({ session: h.defaultSession, ...extra }) as never;
  const onOther = () => ({ session: h.mk('other') }) as never;
  // A real SenderBinding carries no serviceId; the service is the record's.
  const bf = (map: Map<unknown, string>) => (w: never) =>
    map.has(w) ? ({ connectionId: `c-${map.get(w)}`, role: 'primary' } as never) : undefined;
  const rf = (id: never) => ({ connectionId: id, serviceId: String(id).slice(2) }) as never;

  it('does not throw for the saas primary', () => {
    const p = onDefault();
    const m = new Map<unknown, string>([[p, 'saas']]);
    expect(() => assertDefaultSessionIsSaas([p], bf(m), rf)).not.toThrow();
  });

  it('does not throw for a selfhost contents on its own session', () => {
    const o = onOther();
    const m = new Map<unknown, string>([[o, 'svc-a']]);
    expect(() => assertDefaultSessionIsSaas([o], bf(m), rf)).not.toThrow();
  });

  it('throws when a non-saas connection sits on defaultSession', () => {
    const bad = onDefault();
    const m = new Map<unknown, string>([[bad, 'svc-a']]);
    expect(() => assertDefaultSessionIsSaas([bad], bf(m), rf)).toThrow(/R1/);
  });

  it('throws when an unbound contents sits on defaultSession', () => {
    expect(() => assertDefaultSessionIsSaas([onDefault()], bf(new Map()), rf)).toThrow(/R1/);
  });
});
