// @vitest-environment node
import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const windows: FakeWindow[] = [];
const views: FakeView[] = [];
let page: () => Promise<unknown> = () => new Promise(() => undefined);
let failView = false;

class FakeContents extends EventEmitter {
  loadURL = vi.fn(async (_url: string, _opts: unknown) => undefined);
  executeJavaScript = vi.fn((_code: string, _gesture: boolean) => page());
  focus = vi.fn();
  close = vi.fn();
}
class FakeView {
  webContents = new FakeContents();
  setBounds = vi.fn();
  constructor(public opts: { webPreferences: Record<string, unknown> }) {
    if (failView) throw new Error('no view');
    views.push(this);
  }
}
class FakeWindow extends EventEmitter {
  contentView = { addChildView: vi.fn() };
  destroyed = false;
  constructor(public opts: Record<string, unknown>) {
    super();
    windows.push(this);
  }
  close() {
    this.emit('close');
    setTimeout(() => this.destroy(), 0);
  }
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit('closed');
  }
  isDestroyed() {
    return this.destroyed;
  }
  getContentBounds() {
    return { x: 0, y: 0, width: 420, height: 280 };
  }
}
vi.mock('electron', () => ({
  app: { isPackaged: true },
  BaseWindow: FakeWindow,
  WebContentsView: FakeView,
}));

const { cancelCeremony, ceremonyTargetFor, parseCeremonyRequest, runCeremony } =
  await import('@/main/webauthnCeremony');

const GET = { kind: 'get', options: { challenge: 'AQID', rpId: 'voice.example' } } as const;
const CREATE = {
  kind: 'create',
  options: {
    challenge: 'AQID',
    rp: { id: 'voice.example', name: 'Concord' },
    user: { id: 'BAU', name: 'ada', displayName: 'Ada' },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
  },
} as const;
const TARGET = { origin: 'https://voice.example', rpId: 'voice.example' };
const SESSION = { id: 'service-session' } as never;
const run = (parent: unknown = null) => runCeremony(parent as never, SESSION, TARGET, GET);

beforeEach(() => {
  windows.length = 0;
  views.length = 0;
  failView = false;
  page = () => new Promise(() => undefined);
});

describe('ceremonyTargetFor', () => {
  it('maps the official service to its SPA origin and parent relying party', () => {
    expect(ceremonyTargetFor('https://api.concordvoice.chat')).toEqual({
      origin: 'https://spa.concordvoice.chat',
      rpId: 'concordvoice.chat',
    });
  });

  it('makes any other https server its own relying party, port kept in the origin only', () => {
    expect(ceremonyTargetFor('https://voice.example:8443')).toEqual({
      origin: 'https://voice.example:8443',
      rpId: 'voice.example',
    });
    expect(ceremonyTargetFor('https://api.concordvoice.chat.evil.example')?.rpId).toBe(
      'api.concordvoice.chat.evil.example'
    );
  });

  it('offers nothing to a plain-http server', () => {
    expect(ceremonyTargetFor('http://voice.example')).toBeNull();
  });
});

describe('parseCeremonyRequest', () => {
  it('strips unknown keys, so no extension reaches the ceremony', () => {
    expect(
      parseCeremonyRequest({
        ...GET,
        options: { ...GET.options, extensions: { appid: 'https://x' }, hints: ['hybrid'] },
      })
    ).toEqual(GET);
    expect(parseCeremonyRequest({ ...CREATE, extra: 1 })).toEqual(CREATE);
  });

  it.each([
    null,
    'get',
    { kind: 'store', options: GET.options },
    { kind: 'get', options: { rpId: 'voice.example' } },
    { kind: 'get', options: { ...GET.options, challenge: "'});alert(1)//" } },
    { kind: 'get', options: { ...GET.options, allowCredentials: [{ type: 'public-key', id: 1 }] } },
    { kind: 'create', options: { ...CREATE.options, rp: { name: 'no id' } } },
  ])('refuses %j', (input) => {
    expect(parseCeremonyRequest(input)).toBeNull();
  });
});

describe('runCeremony', () => {
  it("loads the static page on the target origin, in the service's own session", async () => {
    const credential = { id: 'cred' };
    page = async () => ({ ok: true, credential });
    await expect(run()).resolves.toEqual({ status: 'ok', credential });

    // Touch ID credentials belong to the session that made them.
    expect(views[0].opts.webPreferences).toEqual({
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      session: SESSION,
    });
    const [url, opts] = views[0].webContents.loadURL.mock.calls[0];
    expect(opts).toEqual({ baseURLForDataURL: 'https://voice.example/' });
    const html = decodeURIComponent(url);
    expect(html).toContain("default-src 'none'");
    expect(html).not.toContain('<script');
    expect(windows[0].opts.modal).toBe(true);
    expect(windows[0].destroyed).toBe(true);
    expect(views[0].webContents.close).toHaveBeenCalled();
  });

  it('reports a refusal with the time the authenticator took', async () => {
    page = async () => ({
      ok: false,
      cancelled: false,
      name: 'NotAllowedError',
      message: 'denied',
      elapsedMs: 13,
    });
    await expect(run()).resolves.toEqual({
      status: 'error',
      name: 'NotAllowedError',
      message: 'denied',
      elapsedMs: 13,
    });
  });

  const CANCELLED = { status: 'error', name: 'NotAllowedError', elapsedMs: null };
  it.each([
    ['the Cancel button', () => undefined, true],
    ['the window being closed', () => windows[0].destroy(), false],
    ['cancelCeremony', () => cancelCeremony(), false],
  ])('is cancelled by %s', async (_label, act, fromPage) => {
    if (fromPage) {
      page = async () => ({ ok: false, cancelled: true, name: 'AbortError', elapsedMs: 5 });
    }
    const done = run();
    act();
    await expect(done).resolves.toMatchObject(CANCELLED);
  });

  it('stays cancelled when teardown then rejects the page call', async () => {
    let reject: (e: Error) => void = () => undefined;
    page = () => new Promise((_, r) => (reject = r));
    const done = run();
    await vi.waitFor(() => expect(views[0].webContents.executeJavaScript).toHaveBeenCalled());
    cancelCeremony();
    reject(new Error('gone'));
    await expect(done).resolves.toMatchObject(CANCELLED);
  });

  it('settles when the page contents are already gone', async () => {
    const done = run();
    Object.assign(views[0], { webContents: undefined });
    windows[0].close();
    await expect(done).resolves.toMatchObject(CANCELLED);
  });

  it('closes with its parent and lets go of it', async () => {
    const parent = new EventEmitter();
    const done = run(parent);
    parent.emit('closed');
    await expect(done).resolves.toMatchObject(CANCELLED);
    expect(parent.listenerCount('closed')).toBe(0);
  });

  it.each([
    ['the page fails to load', () => (page = () => Promise.reject(new Error('load'))), false],
    ['its renderer dies', () => undefined, true],
    ['the view cannot be built', () => (failView = true), false],
  ])('settles as failed when %s, and can run again', async (_label, arrange, crash) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    arrange();
    const done = run();
    if (crash) views[0].webContents.emit('render-process-gone', {}, { reason: 'crashed' });
    await expect(done).resolves.toMatchObject({ status: 'error', name: 'UnknownError' });
    expect(windows[0].destroyed).toBe(true);

    failView = false;
    page = async () => ({ ok: true, credential: {} });
    await expect(run()).resolves.toMatchObject({ status: 'ok' });
  });
});
