// @vitest-environment node
// Call pop-out windows (spec 2026-12-23-pip-call-popout-design §3.2, §3.3, §3.4, §3.7).
// The registry and the open policy are real; electron and the shell window are fakes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserWindowConstructorOptions, Rectangle } from 'electron';
import type * as PopoutModule from '@/main/callPopoutWindows';
import type * as MutexModule from '@/main/modalMutex';
import type * as RegistryModule from '@/main/connectionRegistry';
import type { ConnectionRecord, ServiceRecord } from '@/main/connectionRegistry';

const h = vi.hoisted(() => {
  class Emitter {
    handlers = new Map<string, Array<(...args: any[]) => void>>();
    on(event: string, listener: (...args: any[]) => void): this {
      this.handlers.set(event, [...(this.handlers.get(event) ?? []), listener]);
      return this;
    }
    emit(event: string, ...args: unknown[]): void {
      for (const listener of this.handlers.get(event) ?? []) listener(...args);
    }
  }

  const state = {
    packaged: true,
    /** The `--ozone-platform` switch: the display backend on Linux. */
    ozonePlatform: 'x11',
    windows: [] as any[],
    calls: [] as string[],
    maximizableFails: false,
    primaryArea: { x: 0, y: 0, width: 1920, height: 1040 },
    shellArea: { x: 0, y: 0, width: 1920, height: 1040 },
    matched: [] as unknown[],
    shell: null as any,
    activate: vi.fn(),
    /** What a new window says its bounds are, given what it was asked for. */
    reportBounds: (asked: Rectangle): Rectangle => asked,
  };

  class BrowserWindow extends Emitter {
    readonly options: Record<string, any>;
    readonly webContents: any;
    bounds: { x: number; y: number; width: number; height: number };
    destroyed = false;
    /** Set to hold back 'closed', as a window that is still closing does. */
    deferClosed = false;
    visible = false;
    show = vi.fn(() => {
      this.visible = true;
      state.calls.push('show');
    });
    showInactive = vi.fn(() => {
      this.visible = true;
      state.calls.push('showInactive');
    });
    hide = vi.fn(() => {
      this.visible = false;
    });
    close = vi.fn();
    destroy = vi.fn(() => {
      this.destroyed = true;
      if (!this.deferClosed) this.emit('closed');
    });
    removeMenu = vi.fn();
    setAlwaysOnTop = vi.fn();
    setMaximizable = vi.fn((flag: boolean) => {
      if (state.maximizableFails) throw new Error('maximizable refused');
      state.calls.push(`setMaximizable(${flag})`);
    });
    constructor(options: Record<string, any>) {
      super();
      this.options = options;
      this.webContents = options.webContents;
      this.bounds = state.reportBounds({
        x: options.x,
        y: options.y,
        width: options.width,
        height: options.height,
      });
      state.windows.push(this);
      state.calls.push('construct');
    }
    isVisible(): boolean {
      return this.visible;
    }
    isDestroyed(): boolean {
      return this.destroyed;
    }
    getBounds(): { x: number; y: number; width: number; height: number } {
      if (this.destroyed) throw new Error('Object has been destroyed');
      return { ...this.bounds };
    }
  }

  return { state, Emitter, BrowserWindow };
});

vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return h.state.packaged;
    },
    commandLine: {
      getSwitchValue: (name: string) => (name === 'ozone-platform' ? h.state.ozonePlatform : ''),
    },
  },
  BrowserWindow: h.BrowserWindow,
  screen: {
    getPrimaryDisplay: () => ({ workArea: { ...h.state.primaryArea } }),
    getDisplayMatching: (rect: unknown) => {
      h.state.matched.push(rect);
      return { workArea: { ...h.state.shellArea } };
    },
  },
}));

vi.mock('@/main/shellWindow', () => ({
  shellWindow: () => h.state.shell,
  activateConnection: (serviceId: unknown) => h.state.activate(serviceId),
}));

type FakeWindow = InstanceType<typeof h.BrowserWindow>;

interface Connection {
  readonly record: ConnectionRecord;
  readonly service: ServiceRecord;
  readonly opener: any;
}

let popouts: typeof PopoutModule;
let registry: typeof RegistryModule;
let mutex: typeof MutexModule;
let developerMode: boolean;
let quitting: boolean;
let protectAtCreation: ReturnType<typeof vi.fn>;
let nextFrameId: number;
const realPlatform = process.platform;

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
}

function connect(origin: string): Connection {
  const registered = registry.registerService(origin, {
    makeSession: () => ({ origin }) as never,
    makeCustody: () => ({}) as never,
    isValidatedSelfHostedApiBase: () => true,
  });
  if (!registered.ok) throw new Error(registered.reason);
  const frameTreeNodeId = nextFrameId++;
  const opener = { mainFrame: { frameTreeNodeId } };
  const opened = registry.openConnection(registered.service.serviceId, opener as never, null);
  if (!opened.ok) throw new Error(opened.reason);
  return { record: opened.record, service: registered.service, opener };
}

const connectA = (): Connection => connect('https://api.concordvoice.chat');
const connectB = (): Connection => connect('https://b.example.test');
const connectC = (): Connection => connect('https://c.example.test');

function admit(c: Connection, name: string) {
  return popouts.admitCallPopout(c.opener, c.record, c.service, name);
}

function makeGuest(c: Connection): any {
  const guest: any = new h.Emitter();
  guest.opener = { frameTreeNodeId: c.opener.mainFrame.frameTreeNodeId };
  guest.session = c.service.session;
  guest.closeDevTools = vi.fn();
  return guest;
}

/**
 * Build the admitted window with `front` in the foreground, as the window is built during the
 * open. The previous foreground is put back afterwards, so a test chooses who is in front later.
 */
function createFrom(
  front: Connection | null,
  response: ReturnType<typeof admit>,
  options: Record<string, unknown>
): unknown {
  if (!response || response.action !== 'allow' || !response.createWindow) {
    throw new Error('expected the open to be admitted');
  }
  const before = registry.foreground();
  registry.setForeground(front?.record.connectionId ?? null);
  try {
    return response.createWindow(options as BrowserWindowConstructorOptions);
  } finally {
    registry.setForeground(before?.connectionId ?? null);
  }
}

/** Admit and create one pop-out; returns its window. */
function open(c: Connection, id = 'call'): FakeWindow {
  createFrom(c, admit(c, `concord-pip:${id}`), { webContents: makeGuest(c) });
  return h.state.windows.at(-1) as FakeWindow;
}

const position = (w: FakeWindow) => ({ x: w.options.x, y: w.options.y });

beforeEach(async () => {
  vi.useFakeTimers({
    toFake: ['performance', 'setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate'],
  });
  vi.resetModules();
  Object.assign(h.state, {
    packaged: true,
    ozonePlatform: 'x11',
    windows: [],
    calls: [],
    maximizableFails: false,
    primaryArea: { x: 0, y: 0, width: 1920, height: 1040 },
    shellArea: { x: 0, y: 0, width: 1920, height: 1040 },
    matched: [],
    reportBounds: (asked: Rectangle) => asked,
  });
  h.state.shell = {
    getBounds: vi.fn(() => ({ x: 10, y: 10, width: 1280, height: 720 })),
    isFocused: vi.fn(() => true),
    isMinimized: vi.fn(() => false),
    restore: vi.fn(() => h.state.calls.push('restore')),
    show: vi.fn(() => h.state.calls.push('shell.show')),
    focus: vi.fn(() => h.state.calls.push('shell.focus')),
  };
  h.state.activate = vi.fn(() => {
    h.state.calls.push('activate');
    return true;
  });
  developerMode = false;
  quitting = false;
  nextFrameId = 1;
  protectAtCreation = vi.fn(() => h.state.calls.push('protect'));
  setPlatform('linux');
  registry = await import('@/main/connectionRegistry');
  popouts = await import('@/main/callPopoutWindows');
  // The same instance the pop-out module subscribed to: both come from this module registry.
  mutex = await import('@/main/modalMutex');
  popouts.initCallPopouts({
    protectAtCreation: protectAtCreation as never,
    readDeveloperModePref: () => developerMode,
    isQuitting: () => quitting,
  });
});

afterEach(() => {
  setPlatform(realPlatform);
  vi.useRealTimers();
});

describe('admission', () => {
  it('refuses every open before initCallPopouts', async () => {
    const a = connectA();
    expect(admit(a, 'concord-pip:call')).toMatchObject({ action: 'allow' });
    popouts._resetCallPopoutsForTesting();
    expect(admit(a, 'concord-pip:call')).toBeNull();

    vi.resetModules();
    registry = await import('@/main/connectionRegistry');
    popouts = await import('@/main/callPopoutWindows');
    expect(admit(connectA(), 'concord-pip:call')).toBeNull();
  });

  it.each([
    'concord-pip:call',
    'concord-pip:screen-user-a',
    'concord-pip:screen-x',
    `concord-pip:screen-${'x'.repeat(121)}`,
  ])('admits the window name %s', (name) => {
    expect(admit(connectA(), name)).toMatchObject({ action: 'allow' });
  });

  it.each([
    '',
    'call',
    'other-pip:call',
    // Wrong prefixes of the same length as the right one, so the rest is a valid id.
    'another-pip:call',
    'another-pip:screen-user-a',
    'concord-pip:myscreen-a',
    'concord-pip:',
    'concord-pip:screen-',
    'concord-pip:screen',
    'concord-pip:other',
    'concord-pip:calls',
    'concord-pip:screen-user:a',
    'concord-pip:screen-user a',
    `concord-pip:screen-${'x'.repeat(122)}`,
  ])('refuses the window name "%s"', (name) => {
    const a = connectA();
    expect(admit(a, 'concord-pip:call')).not.toBeNull();
    expect(admit(a, name)).toBeNull();
  });
});

describe('quitting', () => {
  it('refuses admission while quitting without spending an open-rate token', () => {
    const a = connectA();
    quitting = true;
    for (let i = 0; i < 9; i++) expect(admit(a, 'concord-pip:call')).toBeNull();

    quitting = false;

    // All eight tokens are still there.
    for (let i = 0; i < 8; i++) expect(admit(a, 'concord-pip:call')).not.toBeNull();
    expect(admit(a, 'concord-pip:call')).toBeNull();
  });
});

describe('caps', () => {
  const fill = (c: Connection, count: number): FakeWindow[] =>
    Array.from({ length: count }, (_, i) => open(c, `screen-${i}`));

  it('allows 6 live pop-outs per connection and refuses the 7th', () => {
    const a = connectA();
    fill(a, 6);
    expect(popouts.callPopoutWindows()).toHaveLength(6);
    expect(admit(a, 'concord-pip:call')).toBeNull();
  });

  it('does not count a reopen under a live key', () => {
    const a = connectA();
    fill(a, 6);
    expect(admit(a, 'concord-pip:screen-0')).not.toBeNull();
  });

  it('frees a place when a pop-out closes', () => {
    const a = connectA();
    const [first] = fill(a, 6);
    first.destroy();
    expect(admit(a, 'concord-pip:call')).not.toBeNull();
  });

  it('allows 12 per process across connections and refuses the 13th', () => {
    const [a, b, c] = [connectA(), connectB(), connectC()];
    fill(a, 6);
    fill(b, 5);
    // Control: one connection with room of its own still gets the 12th.
    open(b, 'call');
    expect(popouts.callPopoutWindows()).toHaveLength(12);
    expect(admit(c, 'concord-pip:call')).toBeNull();
    // A live key is still replaceable at the ceiling.
    expect(admit(b, 'concord-pip:call')).not.toBeNull();
  });

  it('spends no open-rate token on a refusal by the cap', () => {
    const a = connectA();
    const [first] = fill(a, 6);
    for (let i = 0; i < 5; i++) expect(admit(a, 'concord-pip:call')).toBeNull();
    first.destroy();
    // Two of the eight tokens are left.
    expect(admit(a, 'concord-pip:call')).not.toBeNull();
    expect(admit(a, 'concord-pip:call')).not.toBeNull();
    expect(admit(a, 'concord-pip:call')).toBeNull();
  });
});

describe('open rate', () => {
  const exhaust = (c: Connection): void => {
    for (let i = 0; i < 8; i++) expect(admit(c, 'concord-pip:call')).not.toBeNull();
  };

  it('refuses the 9th open in 3 seconds and allows it after the window passes', () => {
    const [a, b] = [connectA(), connectB()];
    exhaust(a);
    expect(admit(a, 'concord-pip:call')).toBeNull();
    expect(admit(b, 'concord-pip:call')).not.toBeNull();
    vi.advanceTimersByTime(2_999);
    expect(admit(a, 'concord-pip:call')).toBeNull();
    vi.advanceTimersByTime(1);
    expect(admit(a, 'concord-pip:call')).not.toBeNull();
  });

  it.each([
    ['disposed', true],
    ['document', false],
    ['credential-start', false],
  ] as const)('after a %s advance, a spent budget is released: %s', (reason, released) => {
    const a = connectA();
    exhaust(a);
    expect(admit(a, 'concord-pip:call')).toBeNull();
    registry.advanceGeneration(a.record.connectionId, reason);
    expect(admit(a, 'concord-pip:call') !== null).toBe(released);
  });
});

describe('window creation', () => {
  it.each([
    ['call', 'call', 'Concord Voice call', 400, 300, 240, 180],
    ['screen', 'screen-user-a', 'Concord Voice screen share', 480, 294, 240, 160],
  ])(
    "builds the %s window from main's own options only",
    (_kind, id, title, width, height, minWidth, minHeight) => {
      const a = connectA();
      const guest = makeGuest(a);
      const webPreferences = { sandbox: true };
      const pinned = {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
        disableDialogs: true,
      };
      const returned = createFrom(a, admit(a, `concord-pip:${id}`), {
        webContents: guest,
        webPreferences,
        alwaysOnTop: false,
        fullscreen: true,
        frame: true,
        show: true,
        width: 5000,
        height: 5000,
        x: -4000,
        y: -4000,
        title: 'hostile title',
        skipTaskbar: false,
        minimizable: true,
        parent: {},
      });

      expect(returned).toBe(guest);
      const [window] = h.state.windows as FakeWindow[];
      expect(window.options.webContents).toBe(guest);
      expect(window.options).toStrictEqual({
        webContents: guest,
        webPreferences: pinned,
        x: 1920 - width - 16,
        y: 1040 - height - 16,
        width,
        height,
        minWidth,
        minHeight,
        title,
        frame: false,
        hasShadow: false,
        alwaysOnTop: true,
        skipTaskbar: true,
        resizable: true,
        fullscreenable: false,
        maximizable: false,
        minimizable: false,
        backgroundColor: '#000',
        show: false,
      });
    }
  );

  it.each([
    [
      'hostile values',
      {
        webPreferences: {
          sandbox: false,
          contextIsolation: false,
          nodeIntegration: true,
          webviewTag: true,
          disableDialogs: false,
          zoomFactor: 2,
        },
      },
      { zoomFactor: 2 },
    ],
    ['no webPreferences at all', {}, {}],
  ])('pins the security preferences over a guest with %s', (_case, guestOptions, kept) => {
    const a = connectA();
    createFrom(a, admit(a, 'concord-pip:call'), { webContents: makeGuest(a), ...guestOptions });
    const window = h.state.windows[0] as FakeWindow;
    expect(window.options.webPreferences).toStrictEqual({
      ...kept,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      disableDialogs: true,
    });
  });

  it.each([
    ['focused', true, 'show'],
    ['not focused', false, 'showInactive'],
  ])(
    'protects the window before showing it, and records it, with the shell %s',
    (_case, focused, shownBy) => {
      h.state.shell.isFocused.mockReturnValue(focused);
      const window = open(connectA());
      expect(protectAtCreation).toHaveBeenCalledWith(window);
      expect(h.state.calls.filter((c) => ['protect', 'show', 'showInactive'].includes(c))).toEqual([
        'protect',
        shownBy,
      ]);
      expect(popouts.callPopoutWindows()).toEqual([window]);
    }
  );

  it.each([
    ['the shell is focused', () => {}, { show: 1, showInactive: 0 }],
    [
      'the shell is not focused',
      () => {
        h.state.shell.isFocused.mockReturnValue(false);
      },
      { show: 0, showInactive: 1 },
    ],
    [
      'there is no shell window',
      () => {
        h.state.shell = null;
      },
      { show: 0, showInactive: 1 },
    ],
  ])('takes the keyboard only from a focused shell: %s', (_case, arrange, shown) => {
    arrange();
    const window = open(connectA());
    expect(window.show).toHaveBeenCalledTimes(shown.show);
    expect(window.showInactive).toHaveBeenCalledTimes(shown.showInactive);
  });

  it.each([
    ['focus lost after admission', true, false, { show: 0, showInactive: 1 }],
    ['focus gained after admission', false, true, { show: 1, showInactive: 0 }],
  ])(
    "reads the shell's focus when the window is built: %s",
    (_case, atAdmission, atCreation, shown) => {
      const a = connectA();
      h.state.shell.isFocused.mockReturnValue(atAdmission);
      const response = admit(a, 'concord-pip:call');
      h.state.shell.isFocused.mockReturnValue(atCreation);

      createFrom(a, response, { webContents: makeGuest(a) });

      const window = h.state.windows[0] as FakeWindow;
      expect(window.show).toHaveBeenCalledTimes(shown.show);
      expect(window.showInactive).toHaveBeenCalledTimes(shown.showInactive);
    }
  );

  it.each(['call', 'screen-user-a'])(
    'turns maximizing off once for the %s window, after building it and before showing it',
    (id) => {
      const window = open(connectA(), id);

      expect(window.setMaximizable).toHaveBeenCalledExactlyOnceWith(false);
      const { calls } = h.state;
      expect(calls.indexOf('construct')).toBeLessThan(calls.indexOf('setMaximizable(false)'));
      expect(calls.indexOf('setMaximizable(false)')).toBeLessThan(calls.indexOf('show'));
    }
  );

  it('never binds the pop-out as a sender', () => {
    const window = open(connectA());
    expect(registry.bindingFor(window.webContents)).toBeUndefined();
    expect(registry.boundRecordFor(window.webContents)).toBeUndefined();
  });

  it.each([
    ['its opener is null', (guest: any) => (guest.opener = null)],
    ['its opener is another frame', (guest: any) => (guest.opener = { frameTreeNodeId: 999 })],
    ['its session is not the service session', (guest: any) => (guest.session = {})],
    [
      'reading its opener throws',
      (guest: any) =>
        Object.defineProperty(guest, 'opener', {
          get: () => {
            throw new Error('Render frame was disposed');
          },
        }),
    ],
  ])('refuses a child when %s, leaving the live pop-out alone', (_case, spoil) => {
    const a = connectA();
    const live = open(a);
    const guest = makeGuest(a);
    spoil(guest);

    const returned = createFrom(a, admit(a, 'concord-pip:call'), { webContents: guest });

    const refused = h.state.windows.at(-1) as FakeWindow;
    expect(returned).toBe(guest);
    expect(refused).not.toBe(live);
    expect(refused.show).not.toHaveBeenCalled();
    expect(refused.showInactive).not.toHaveBeenCalled();
    expect(popouts.callPopoutWindows()).toEqual([live]);
    // Electron needs the guest back first.
    expect(refused.destroy).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(refused.destroy).toHaveBeenCalledTimes(1);
    expect(live.destroy).not.toHaveBeenCalled();
    expect(popouts.callPopoutWindows()).toEqual([live]);
  });

  it.each([
    ['another connection is in front', (other: Connection) => other],
    ['no connection is in front', () => null],
  ])(
    'refuses a child when %s as the window is built, leaving the live pop-out alone',
    (_case, pickFront) => {
      const [a, b] = [connectA(), connectB()];
      const live = open(a);
      registry.setForeground(a.record.connectionId);
      const response = admit(a, 'concord-pip:call');
      const guest = makeGuest(a);

      const returned = createFrom(pickFront(b), response, { webContents: guest });

      const refused = h.state.windows.at(-1) as FakeWindow;
      expect(returned).toBe(guest);
      expect(refused).not.toBe(live);
      expect(refused.show).not.toHaveBeenCalled();
      expect(refused.showInactive).not.toHaveBeenCalled();
      expect(popouts.callPopoutWindows()).toEqual([live]);
      expect(refused.destroy).not.toHaveBeenCalled();
      vi.runAllTimers();
      expect(refused.destroy).toHaveBeenCalledTimes(1);
      expect(live.destroy).not.toHaveBeenCalled();
      expect(popouts.callPopoutWindows()).toEqual([live]);
    }
  );

  it.each([
    [
      'setMaximizable',
      'maximizable refused',
      () => {
        h.state.maximizableFails = true;
      },
    ],
    [
      'protectAtCreation',
      'protection refused',
      () => {
        protectAtCreation.mockImplementationOnce(() => {
          throw new Error('protection refused');
        });
      },
    ],
  ])('destroys a window that cannot be prepared: %s throws', (_case, message, breakIt) => {
    const a = connectA();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const guest = makeGuest(a);
    breakIt();

    const returned = createFrom(a, admit(a, 'concord-pip:call'), { webContents: guest });
    h.state.maximizableFails = false;

    const [failed] = h.state.windows as FakeWindow[];
    expect(returned).toBe(guest);
    expect(log).toHaveBeenCalledExactlyOnceWith(
      '[CallPopout] Failed to prepare the window:',
      message
    );
    expect(failed.show).not.toHaveBeenCalled();
    expect(failed.showInactive).not.toHaveBeenCalled();
    expect(popouts.callPopoutWindows()).toEqual([]);
    expect(popouts.setCallPopoutAlwaysOnTop(a.record, { id: 'call', flag: false })).toBe(false);
    expect(popouts.returnToCall(a.record, { id: 'call' })).toBe(false);
    expect(failed.setAlwaysOnTop).not.toHaveBeenCalled();
    expect(failed.destroy).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(failed.destroy).toHaveBeenCalledTimes(1);

    // The failed window holds none of the connection's six places.
    for (let i = 0; i < 6; i++) open(a, `screen-${i}`);
    expect(popouts.callPopoutWindows()).toHaveLength(6);
    log.mockRestore();
  });

  it('records and shows a window that was prepared, and logs nothing', () => {
    const a = connectA();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});

    const window = open(a);
    vi.runAllTimers();

    expect(window.show).toHaveBeenCalledTimes(1);
    expect(window.destroy).not.toHaveBeenCalled();
    expect(popouts.setCallPopoutAlwaysOnTop(a.record, { id: 'call', flag: false })).toBe(true);
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it('does not destroy a refused child twice', () => {
    const a = connectA();
    const guest = makeGuest(a);
    guest.opener = null;
    createFrom(a, admit(a, 'concord-pip:call'), { webContents: guest });
    const refused = h.state.windows[0] as FakeWindow;
    refused.destroy();
    vi.runAllTimers();
    expect(refused.destroy).toHaveBeenCalledTimes(1);
  });

  it('keeps the page from moving, sizing or renaming its window', () => {
    const window = open(connectA());
    const boundsEvent = { preventDefault: vi.fn() };
    const titleEvent = { preventDefault: vi.fn() };
    window.webContents.emit('content-bounds-updated', boundsEvent, {});
    window.emit('page-title-updated', titleEvent, 'hostile title');
    expect(boundsEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(titleEvent.preventDefault).toHaveBeenCalledTimes(1);
  });
});

describe('a close the page holds', () => {
  // The fake's close() does nothing and emitting 'close' leaves the window live: a held close.
  it('destroys the window 1000 ms after close, and not before', () => {
    const window = open(connectA());

    window.emit('close', { preventDefault: vi.fn() });

    expect(window.destroy).not.toHaveBeenCalled();
    vi.advanceTimersByTime(999);
    expect(window.destroy).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(window.destroy).toHaveBeenCalledTimes(1);
    expect(popouts.callPopoutWindows()).toEqual([]);
  });

  it('does not destroy a window again that went before the grace ran out', () => {
    const window = open(connectA());
    window.emit('close', { preventDefault: vi.fn() });
    window.destroy();

    vi.advanceTimersByTime(1_000);

    expect(window.destroy).toHaveBeenCalledTimes(1);
  });

  it('never destroys a pop-out that was not asked to close', () => {
    const a = connectA();
    const closing = open(a, 'call');
    const staying = open(a, 'screen-user-a');
    closing.emit('close', { preventDefault: vi.fn() });

    vi.advanceTimersByTime(60_000);

    expect(closing.destroy).toHaveBeenCalledTimes(1);
    expect(staying.destroy).not.toHaveBeenCalled();
    expect(popouts.callPopoutWindows()).toEqual([staying]);
  });
});

describe('DevTools and menu', () => {
  it.each([
    ['packaged, developer mode off', true, false, 1],
    ['packaged, developer mode on', true, true, 0],
    ['unpackaged', false, false, 0],
  ])('%s', (_case, packaged, devMode, closes) => {
    h.state.packaged = packaged;
    developerMode = devMode;
    const window = open(connectA());
    window.webContents.emit('devtools-opened');
    expect(window.webContents.closeDevTools).toHaveBeenCalledTimes(closes);
  });

  const press = (window: FakeWindow, input: Record<string, unknown>) => {
    const event = { preventDefault: vi.fn() };
    window.webContents.emit('before-input-event', event, input);
    return event;
  };

  it.each(['win32', 'linux'] as const)('packaged %s removes the menu and keeps Ctrl+W', (os) => {
    setPlatform(os);
    const window = open(connectA());
    expect(window.removeMenu).toHaveBeenCalledTimes(1);

    for (const key of ['w', 'W']) {
      window.close.mockClear();
      const event = press(window, { type: 'keyDown', control: true, key });
      expect(window.close).toHaveBeenCalledTimes(1);
      expect(event.preventDefault).toHaveBeenCalledTimes(1);
    }
  });

  it.each([
    ['keyUp', { type: 'keyUp', control: true, key: 'w' }],
    ['no Control', { type: 'keyDown', control: false, key: 'w' }],
    ['another key', { type: 'keyDown', control: true, key: 'r' }],
  ])('leaves the window open on %s', (_case, input) => {
    const window = open(connectA());
    const event = press(window, input);
    expect(window.close).not.toHaveBeenCalled();
    expect(event.preventDefault).not.toHaveBeenCalled();
  });

  it.each([
    ['packaged darwin', 'darwin', true],
    ['unpackaged win32', 'win32', false],
    ['unpackaged linux', 'linux', false],
    ['unpackaged darwin', 'darwin', false],
  ] as const)('%s keeps the menu and adds no key handler', (_case, os, packaged) => {
    setPlatform(os);
    h.state.packaged = packaged;
    const window = open(connectA());
    expect(window.removeMenu).not.toHaveBeenCalled();
    expect(window.webContents.handlers.has('before-input-event')).toBe(false);
  });
});

describe('bounds', () => {
  const AREA: Rectangle = { x: 100, y: 50, width: 1600, height: 900 };

  beforeEach(() => {
    h.state.shellArea = { ...AREA };
    h.state.primaryArea = { x: 0, y: 0, width: 1000, height: 800 };
  });

  const moveTo = (window: FakeWindow, bounds: Rectangle, event: 'move' | 'resize' = 'move') => {
    window.bounds = { ...bounds };
    window.emit(event);
  };

  it("opens at the bottom right of the shell's display with a 16 px margin", () => {
    const window = open(connectA());
    expect(h.state.matched).toEqual([{ x: 10, y: 10, width: 1280, height: 720 }]);
    expect(position(window)).toEqual({ x: 1284, y: 634 });
  });

  it('uses the primary display when there is no shell window', () => {
    h.state.shell = null;
    const window = open(connectA());
    expect(h.state.matched).toEqual([]);
    expect(position(window)).toEqual({ x: 1000 - 400 - 16, y: 800 - 300 - 16 });
  });

  it.each(['move', 'resize'] as const)('reuses the bounds remembered on %s', (event) => {
    const a = connectA();
    const first = open(a);
    const bounds = { x: 300, y: 200, width: 500, height: 350 };
    moveTo(first, bounds, event);
    first.destroy();

    const second = open(a);
    expect(second.options).toMatchObject(bounds);
    expect(h.state.matched.at(-1)).toEqual(bounds);
  });

  it.each([
    ['ignores one pixel wider and shorter', 401, 299, { width: 400, height: 300 }],
    ['ignores one pixel narrower and taller', 399, 301, { width: 400, height: 300 }],
    ['remembers two pixels wider and shorter', 402, 298, { width: 402, height: 298 }],
    ['remembers two pixels narrower and taller', 398, 302, { width: 398, height: 302 }],
  ])('at ordinary scaling %s', (_case, width, height, expected) => {
    const a = connectA();
    const first = open(a);
    moveTo(first, { x: 1284, y: 634, width, height }, 'resize');
    first.destroy();

    expect(open(a).options).toMatchObject(expected);
  });

  it.each([
    [
      'larger than the area and off it',
      { x: 5000, y: -900, width: 3000, height: 2000 },
      { x: 100, y: 50, width: 1600, height: 900 },
    ],
    [
      'over the bottom right edge',
      { x: 1650, y: 900, width: 500, height: 300 },
      { x: 1200, y: 650, width: 500, height: 300 },
    ],
    [
      'over the top left edge',
      { x: -50, y: -50, width: 500, height: 300 },
      { x: 100, y: 50, width: 500, height: 300 },
    ],
  ])('clamps remembered bounds that are %s', (_case, remembered, expected) => {
    const a = connectA();
    const first = open(a);
    moveTo(first, remembered);
    first.destroy();
    expect(open(a).options).toMatchObject(expected);
  });

  it('remembers call and screen bounds separately', () => {
    const a = connectA();
    const call = open(a, 'call');
    moveTo(call, { x: 300, y: 200, width: 500, height: 350 });
    call.destroy();

    const screenShare = open(a, 'screen-user-a');
    expect(screenShare.options).toMatchObject({ x: 1204, y: 640, width: 480, height: 294 });
    moveTo(screenShare, { x: 700, y: 400, width: 600, height: 400 });
    screenShare.destroy();

    expect(open(a, 'call').options).toMatchObject({ x: 300, y: 200, width: 500, height: 350 });
    expect(open(a, 'screen-user-a').options).toMatchObject({ x: 700, y: 400, width: 600 });
  });

  // Windows at 150% scaling reports a frameless window larger than it was asked for.
  describe('when the window reports itself larger than asked', () => {
    const CALL_SPOT = { x: 1284, y: 634, width: 400, height: 300 };
    const SCREEN_SPOT = { x: 1204, y: 640, width: 480, height: 294 };

    beforeEach(() => {
      h.state.reportBounds = (asked) => ({
        ...asked,
        width: asked.width + 2,
        height: asked.height + 3,
      });
    });

    /** Fire `event` after the reported bounds changed by `delta`, then close. */
    const changeAndClose = (
      window: FakeWindow,
      delta: Partial<Rectangle> = {},
      event: 'move' | 'resize' = 'move'
    ): void => {
      const { x, y, width, height } = window.getBounds();
      moveTo(
        window,
        {
          x: x + (delta.x ?? 0),
          y: y + (delta.y ?? 0),
          width: width + (delta.width ?? 0),
          height: height + (delta.height ?? 0),
        },
        event
      );
      window.destroy();
    };

    // The guest differs on every open; every other option must not.
    const chosenByMain = ({ options }: FakeWindow) => {
      const { webContents: _guest, ...rest } = options;
      return rest;
    };

    it.each(['move', 'resize'] as const)(
      'does not grow over repeated reopens when %s reports no change',
      (event) => {
        const a = connectA();
        const generations: FakeWindow[] = [];
        for (let i = 0; i < 5; i += 1) {
          const window = open(a);
          generations.push(window);
          changeAndClose(window, {}, event);
        }

        const [first, ...later] = generations.map(chosenByMain);
        expect(first).toMatchObject(CALL_SPOT);
        expect(later).toEqual([first, first, first, first]);
      }
    );

    it('remembers a user move as the asked position plus the distance moved', () => {
      const a = connectA();
      changeAndClose(open(a), { x: -200, y: -100 });

      expect(open(a).options).toMatchObject({ x: 1084, y: 534, width: 400, height: 300 });
    });

    it.each([
      ['shrink', { width: -60, height: -40 }, { x: 1284, y: 634, width: 340, height: 260 }],
      [
        'grow from the top left',
        { x: -100, y: -50, width: 100, height: 50 },
        { x: 1184, y: 584, width: 500, height: 350 },
      ],
    ])('remembers a user %s as the asked size plus the change', (_case, delta, expected) => {
      const a = connectA();
      changeAndClose(open(a), delta, 'resize');

      expect(open(a).options).toMatchObject(expected);
    });

    // A baseline read in the first event handler would swallow this change.
    it('measures from the bounds reported at build, not at the first event', () => {
      const a = connectA();
      const first = open(a);
      first.bounds = { x: 1274, y: 629, width: 406, height: 310 };
      first.emit('move');
      first.destroy();

      expect(open(a).options).toMatchObject({ x: 1274, y: 629, width: 404, height: 307 });
    });

    it.each([
      ['wider', 'move', { width: 1 }],
      ['wider', 'resize', { width: 1 }],
      ['narrower', 'move', { width: -1 }],
      ['narrower', 'resize', { width: -1 }],
      ['taller', 'move', { height: 1 }],
      ['taller', 'resize', { height: 1 }],
      ['shorter', 'move', { height: -1 }],
      ['shorter', 'resize', { height: -1 }],
    ] as const)('does not count one pixel %s on %s as a resize', (_case, event, size) => {
      const a = connectA();
      changeAndClose(open(a), { x: -30, y: -20, ...size }, event);

      expect(open(a).options).toMatchObject({ x: 1254, y: 614, width: 400, height: 300 });
    });

    it('does not grow over five reopens when every move jitters the size by one pixel', () => {
      const a = connectA();
      const generations: FakeWindow[] = [];
      for (let i = 0; i < 5; i += 1) {
        const window = open(a);
        generations.push(window);
        const jitter = i % 2 === 0 ? 1 : -1;
        changeAndClose(window, { x: -10, y: -5, width: jitter, height: jitter });
      }
      generations.push(open(a));

      const chosen = generations.map(chosenByMain);
      expect(chosen[0]).toMatchObject(CALL_SPOT);
      expect(chosen).toEqual(
        chosen.map((_, i) => ({ ...chosen[0], x: CALL_SPOT.x - 10 * i, y: CALL_SPOT.y - 5 * i }))
      );
    });

    it.each([
      ['height but not width', { width: 1, height: -40 }, { width: 400, height: 260 }],
      ['width but not height', { width: -60, height: 1 }, { width: 340, height: 300 }],
    ])('judges each dimension separately: counts the %s', (_case, delta, expected) => {
      const a = connectA();
      changeAndClose(open(a), delta, 'resize');

      expect(open(a).options).toMatchObject(expected);
    });

    it.each([
      ['more', { width: 2, height: 2 }, { width: 402, height: 302 }],
      ['less', { width: -2, height: -2 }, { width: 398, height: 298 }],
    ])('counts a change of exactly two pixels %s', (_case, delta, expected) => {
      const a = connectA();
      changeAndClose(open(a), delta, 'resize');

      expect(open(a).options).toMatchObject(expected);
    });

    it('keeps call and screen memories apart', () => {
      const a = connectA();
      changeAndClose(open(a, 'call'));
      changeAndClose(open(a, 'screen-user-a'));

      expect(open(a, 'call').options).toMatchObject(CALL_SPOT);
      expect(open(a, 'screen-user-a').options).toMatchObject(SCREEN_SPOT);
    });

    it.each([
      ['call', 'call', { width: 240, height: 180 }],
      ['screen', 'screen-user-a', { width: 240, height: 160 }],
    ])(
      'asks for the minimum size after the user shrinks the %s window to it',
      (_kind, id, minimum) => {
        const a = connectA();
        const first = open(a, id);
        const { x, y } = first.getBounds();
        moveTo(first, { x, y, ...minimum }, 'resize');
        first.destroy();

        expect(open(a, id).options).toMatchObject(minimum);
      }
    );

    describe('and shifted from where it was asked', () => {
      beforeEach(() => {
        h.state.reportBounds = (asked) => ({
          x: asked.x + 7,
          y: asked.y - 5,
          width: asked.width + 2,
          height: asked.height + 3,
        });
      });

      it('reopens at the asked spot over repeated moves that report no change', () => {
        const a = connectA();
        const generations: FakeWindow[] = [];
        for (let i = 0; i < 5; i += 1) {
          const window = open(a);
          generations.push(window);
          changeAndClose(window);
        }

        const [first, ...later] = generations.map(chosenByMain);
        expect(first).toMatchObject(CALL_SPOT);
        expect(later).toEqual([first, first, first, first]);
      });

      it.each([
        ['right and down', 1],
        ['left and up', -1],
      ])('remembers a move of exactly one pixel %s', (_case, step) => {
        const a = connectA();
        changeAndClose(open(a), { x: step, y: step });

        expect(open(a).options).toMatchObject({
          ...CALL_SPOT,
          x: CALL_SPOT.x + step,
          y: CALL_SPOT.y + step,
        });
      });

      it("steps a second screen pop-out off a moved one's asked spot", () => {
        const a = connectA();
        const first = open(a, 'screen-a');
        const { x, y, width, height } = first.getBounds();
        moveTo(first, { x: x - 100, y: y - 50, width, height });

        expect(position(open(a, 'screen-b'))).toEqual({
          x: SCREEN_SPOT.x - 100 - 24,
          y: SCREEN_SPOT.y - 50 - 24,
        });
      });
    });
  });

  const overlaps = (a: FakeWindow, b: FakeWindow): boolean =>
    a.bounds.x < b.bounds.x + b.bounds.width &&
    b.bounds.x < a.bounds.x + a.bounds.width &&
    a.bounds.y < b.bounds.y + b.bounds.height &&
    b.bounds.y < a.bounds.y + a.bounds.height;

  // Default spots in AREA: call 1284,634 (400x300), screen 1204,640 (480x294).
  it.each([
    ['a screen pop-out', 'call', 'screen-user-a', { x: 1284 - 480 - 16, y: 640 }],
    ['a call pop-out', 'screen-user-a', 'call', { x: 1204 - 400 - 16, y: 634 }],
  ])(
    'opens %s to the left of a live one at the default corner',
    (_case, liveId, openedId, expected) => {
      const a = connectA();
      const live = open(a, liveId);
      const opened = open(a, openedId);

      expect(position(opened)).toEqual(expected);
      expect(overlaps(opened, live)).toBe(false);
    }
  );

  it("moves a default spot left of another connection's pop-out too", () => {
    const [a, b] = [connectA(), connectB()];
    const live = open(a, 'screen-user-a');
    const opened = open(b, 'screen-user-a');

    expect(position(opened)).toEqual({ x: 1204 - 480 - 16, y: 640 });
    expect(overlaps(opened, live)).toBe(false);
  });

  it.each([
    ['left', { x: 1204 - 400, y: 640, width: 400, height: 300 }],
    ['top', { x: 1204, y: 640 - 300, width: 400, height: 300 }],
  ])('keeps the default spot when a pop-out only touches its %s edge', (_edge, bounds) => {
    const a = connectA();
    moveTo(open(a, 'call'), bounds);

    expect(position(open(a, 'screen-user-a'))).toEqual({ x: 1204, y: 640 });
  });

  it('leaves a remembered spot where it was, though it overlaps another pop-out', () => {
    const a = connectA();
    const earlier = open(a, 'screen-user-a');
    moveTo(earlier, { x: 1200, y: 600, width: 480, height: 294 });
    earlier.destroy();
    const call = open(a, 'call');

    const opened = open(a, 'screen-user-a');

    expect(position(opened)).toEqual({ x: 1200, y: 600 });
    expect(overlaps(opened, call)).toBe(true);
  });

  it("steps a remembered spot off another pop-out's identical top left", () => {
    const a = connectA();
    const earlier = open(a, 'screen-user-a');
    moveTo(earlier, { x: 600, y: 300, width: 480, height: 294 });
    earlier.destroy();
    const call = open(a, 'call');
    moveTo(call, { x: 600, y: 300, width: 400, height: 300 });

    expect(position(open(a, 'screen-user-a'))).toEqual({ x: 624, y: 324 });
  });

  it('clamps inside the work area when there is no room on the left', () => {
    h.state.shellArea = { x: 100, y: 50, width: 800, height: 900 };
    const a = connectA();
    const call = open(a, 'call');
    expect(position(call)).toEqual({ x: 484, y: 634 });

    const opened = open(a, 'screen-user-a');

    // 484 - 480 - 16 is left of the area, which starts at 100.
    expect(opened.options).toMatchObject({ x: 100, y: 640, width: 480, height: 294 });
  });

  it.each([
    ['a call and a screen', 'call', { x: 788, y: 640 }, { x: 764, y: 616 }],
    ['two screens', 'screen-user-c', { x: 708, y: 640 }, { x: 684, y: 616 }],
  ])(
    'steps a third default pop-out 24 px off the second, with %s already open',
    (_case, firstId, secondSpot, thirdSpot) => {
      const a = connectA();
      open(a, firstId);
      const second = open(a, 'screen-user-a');
      const third = open(a, 'screen-user-b');

      expect(position(second)).toEqual(secondSpot);
      expect(position(third)).toEqual(thirdSpot);
    }
  );

  it('does not let a window being replaced push its own replacement away', () => {
    const a = connectA();
    open(a, 'call');
    const first = open(a, 'screen-user-a');

    const second = open(a, 'screen-user-a');

    expect(position(second)).toEqual(position(first));
    expect(first.destroy).toHaveBeenCalledTimes(1);
  });

  it('steps down and right from a remembered top left position', () => {
    const a = connectA();
    const first = open(a, 'screen-user-a');
    moveTo(first, { x: 100, y: 50, width: 480, height: 294 });
    expect(position(open(a, 'screen-user-b'))).toEqual({ x: 124, y: 74 });
  });

  it('lets a replacement take the place of the window it replaces', () => {
    const a = connectA();
    const first = open(a);
    expect(position(open(a))).toEqual(position(first));
  });

  it('returns when every step is clamped back onto a live pop-out', { timeout: 2_000 }, () => {
    const a = connectA();
    const first = open(a, 'screen-user-a');
    moveTo(first, AREA);

    // A test timeout cannot stop a synchronous loop, so an endless one is made to throw.
    const min = Math.min;
    let calls = 0;
    const guard = vi.spyOn(Math, 'min').mockImplementation((...values) => {
      if (++calls > 100) throw new Error('placeBounds did not stop stepping');
      return min(...values);
    });
    try {
      expect(open(a, 'screen-user-b').options).toMatchObject(AREA);
    } finally {
      guard.mockRestore();
    }
  });

  it('ignores a destroyed window that has not reported closed yet', () => {
    const a = connectA();
    const first = open(a, 'screen-user-a');
    first.deferClosed = true;
    first.destroy();
    expect(position(open(a, 'screen-user-b'))).toEqual(position(first));
  });
});

describe('replacement', () => {
  it('destroys the live window and records the new one', () => {
    const a = connectA();
    const first = open(a);
    const second = open(a);
    expect(first.destroy).toHaveBeenCalledTimes(1);
    expect(first.close).not.toHaveBeenCalled();
    expect(popouts.callPopoutWindows()).toEqual([second]);
  });

  it("keeps the new entry when the old window's 'closed' arrives late", () => {
    const a = connectA();
    const first = open(a);
    first.deferClosed = true;
    const second = open(a);
    first.emit('closed');
    expect(popouts.callPopoutWindows()).toEqual([second]);
    expect(popouts.setCallPopoutAlwaysOnTop(a.record, { id: 'call', flag: true })).toBe(true);
    expect(second.setAlwaysOnTop).toHaveBeenCalledWith(true);
  });
});

describe('teardown', () => {
  const setUp = () => {
    const [a, b] = [connectA(), connectB()];
    const own = [open(a, 'call'), open(a, 'screen-user-a')];
    const other = open(b, 'call');
    return { a, own, other };
  };

  it.each(['document', 'renderer-gone', 'disposed'] as const)(
    "destroys that connection's pop-outs on a %s advance",
    (reason) => {
      const { a, own, other } = setUp();
      registry.advanceGeneration(a.record.connectionId, reason);
      for (const window of own) {
        expect(window.destroy).toHaveBeenCalledTimes(1);
        expect(window.close).not.toHaveBeenCalled();
      }
      expect(other.destroy).not.toHaveBeenCalled();
      expect(popouts.callPopoutWindows()).toEqual([other]);
    }
  );

  it.each(['credential-start', 'credential-end'] as const)(
    'keeps the pop-outs on a %s advance',
    (reason) => {
      const { a, own, other } = setUp();
      registry.advanceGeneration(a.record.connectionId, reason);
      for (const window of [...own, other]) expect(window.destroy).not.toHaveBeenCalled();
      expect(popouts.callPopoutWindows()).toEqual([...own, other]);
    }
  );

  it('destroys every pop-out with destroy() for quit, skipping one already destroyed', () => {
    const { own, other } = setUp();
    own[0].deferClosed = true;
    own[0].destroy();
    popouts.destroyAllCallPopouts();
    for (const window of [...own, other]) {
      expect(window.destroy).toHaveBeenCalledTimes(1);
      expect(window.close).not.toHaveBeenCalled();
    }
  });
});

describe('setCallPopoutAlwaysOnTop', () => {
  it.each([true, false])("applies flag %s to the sender's own pop-out", (flag) => {
    const a = connectA();
    const window = open(a);
    expect(popouts.setCallPopoutAlwaysOnTop(a.record, { id: 'call', flag })).toBe(true);
    expect(window.setAlwaysOnTop).toHaveBeenCalledExactlyOnceWith(flag);
  });

  it.each([
    ['an extra key', { id: 'call', flag: true, extra: 1 }],
    ['a missing flag', { id: 'call' }],
    ['a missing id', { flag: true }],
    ['a different second key', { id: 'call', other: true }],
    ['an array', Object.assign(['call', true], { id: 'call', flag: true })],
    ['an empty array with the named keys', Object.assign([], { id: 'call', flag: true })],
    ['undefined', undefined],
    ['an inherited flag', Object.assign(Object.create({ flag: true }), { id: 'call', other: 1 })],
    ['an array id', { id: ['call'], flag: true }],
    ['null', null],
    ['a string', 'call'],
    ['a non-boolean flag', { id: 'call', flag: 'true' }],
    ['an invalid id', { id: 'a:b', flag: true }],
    ['a non-string id', { id: 7, flag: true }],
    ['an id the sender does not hold', { id: 'screen-user-a', flag: true }],
  ])('refuses %s', (_case, payload) => {
    const a = connectA();
    const window = open(a);
    expect(popouts.setCallPopoutAlwaysOnTop(a.record, { id: 'call', flag: true })).toBe(true);
    window.setAlwaysOnTop.mockClear();
    expect(popouts.setCallPopoutAlwaysOnTop(a.record, payload)).toBe(false);
    expect(window.setAlwaysOnTop).not.toHaveBeenCalled();
  });

  it("refuses another connection's pop-out with the same id", () => {
    const [a, b] = [connectA(), connectB()];
    const window = open(a);
    const payload = { id: 'call', flag: false };
    expect(popouts.setCallPopoutAlwaysOnTop(b.record, payload)).toBe(false);
    expect(window.setAlwaysOnTop).not.toHaveBeenCalled();
    expect(popouts.setCallPopoutAlwaysOnTop(a.record, payload)).toBe(true);
  });

  it('refuses a destroyed window', () => {
    const a = connectA();
    const window = open(a);
    window.deferClosed = true;
    window.destroy();
    expect(popouts.setCallPopoutAlwaysOnTop(a.record, { id: 'call', flag: true })).toBe(false);
    expect(window.setAlwaysOnTop).not.toHaveBeenCalled();
  });

  describe('where Electron cannot keep a window on top (native Wayland)', () => {
    afterEach(() => vi.unstubAllEnvs());

    it.each([
      ['linux', 'wayland', 'x11', false],
      ['linux', '', 'wayland', false],
      ['linux', 'auto', 'wayland', false],
      ['linux', '', 'x11', true],
      ['linux', 'x11', 'wayland', true],
      ['win32', '', 'wayland', true],
      ['darwin', '', 'wayland', true],
    ] as const)(
      'on %s with backend "%s" and session "%s", a pin is applied: %s',
      (platform, backend, session, applied) => {
        const a = connectA();
        const window = open(a);
        setPlatform(platform);
        h.state.ozonePlatform = backend;
        vi.stubEnv('XDG_SESSION_TYPE', session);

        expect(popouts.setCallPopoutAlwaysOnTop(a.record, { id: 'call', flag: true })).toBe(
          applied
        );
        expect(window.setAlwaysOnTop).toHaveBeenCalledTimes(applied ? 1 : 0);
      }
    );

    it('still applies an unpin', () => {
      const a = connectA();
      const window = open(a);
      setPlatform('linux');
      h.state.ozonePlatform = 'wayland';

      expect(popouts.setCallPopoutAlwaysOnTop(a.record, { id: 'call', flag: false })).toBe(true);
      expect(window.setAlwaysOnTop).toHaveBeenCalledExactlyOnceWith(false);
    });
  });
});

describe('returnToCall', () => {
  const CALL = { id: 'call' };

  const expectShellUntouched = (): void => {
    expect(h.state.shell.show).not.toHaveBeenCalled();
    expect(h.state.shell.focus).not.toHaveBeenCalled();
    expect(h.state.shell.restore).not.toHaveBeenCalled();
  };

  /** A holds a call pop-out. */
  const setUp = () => {
    const a = connectA();
    const window = open(a);
    h.state.calls.length = 0;
    return { a, window };
  };

  it('shows and focuses the shell', () => {
    const { a } = setUp();
    expect(popouts.returnToCall(a.record, CALL)).toBe(true);
    expect(h.state.calls).toEqual(['shell.show', 'shell.focus']);
  });

  it('restores a minimized shell first', () => {
    const { a } = setUp();
    h.state.shell.isMinimized.mockReturnValue(true);
    expect(popouts.returnToCall(a.record, CALL)).toBe(true);
    expect(h.state.calls).toEqual(['restore', 'shell.show', 'shell.focus']);
  });

  it.each([
    ['a screen id', { id: 'screen-x' }],
    ['an extra key', { id: 'call', extra: true }],
    ['a missing id', {}],
    ['another key', { name: 'call' }],
    ['null', null],
    ['an array', Object.assign(['call'], { id: 'call' })],
    ['an empty array with the named key', Object.assign([], { id: 'call' })],
    ['undefined', undefined],
    ['an inherited id', Object.assign(Object.create({ id: 'call' }), { other: 1 })],
    ['a bare string', 'call'],
  ])('refuses %s', (_case, payload) => {
    const { a } = setUp();
    open(a, 'screen-x');
    h.state.calls.length = 0;
    expect(popouts.returnToCall(a.record, payload)).toBe(false);
    expectShellUntouched();
    expect(popouts.returnToCall(a.record, CALL)).toBe(true);
  });

  it('is false with no call pop-out', () => {
    const { a, window } = setUp();
    open(a, 'screen-user-a');
    window.destroy();
    expect(popouts.returnToCall(a.record, CALL)).toBe(false);
    expectShellUntouched();
  });

  it('is false for a destroyed call pop-out', () => {
    const { a, window } = setUp();
    window.deferClosed = true;
    window.destroy();
    expect(popouts.returnToCall(a.record, CALL)).toBe(false);
    expectShellUntouched();
  });

  it('is false with no shell window', () => {
    const { a } = setUp();
    h.state.shell = null;
    expect(popouts.returnToCall(a.record, CALL)).toBe(false);
  });

  // Admission is the registry's job (main.test.ts). Here: whoever asks, nothing switches.
  it('never switches connections, even for a connection that is not in front', () => {
    const [a, b] = [connectA(), connectB()];
    open(a);
    registry.setForeground(b.record.connectionId);

    popouts.returnToCall(a.record, CALL);

    expect(registry.foreground()?.connectionId).toBe(b.record.connectionId);
    expect(h.state.activate).not.toHaveBeenCalled();
  });

  it('a created pop-out has no listener for its input events', () => {
    const { window } = setUp();

    // Control: the listeners main does add are visible here.
    expect(window.webContents.handlers.has('content-bounds-updated')).toBe(true);
    expect(window.webContents.handlers.has('input-event')).toBe(false);
  });
});

describe('while main has a modal open', () => {
  const startModal = (kind: MutexModule.ModalKind = 'billing'): (() => void) => {
    const release = mutex.tryAcquireModal(kind);
    if (!release) throw new Error('expected the modal slot to be free');
    return release;
  };

  /** The hide runs one microtask after the slot is taken. */
  const openModal = async (kind?: MutexModule.ModalKind): Promise<() => void> => {
    const release = startModal(kind);
    await Promise.resolve();
    return release;
  };

  it.each(['billing', 'capture', 'save-dialog', 'security-key', 'self-hosted-approval'] as const)(
    'hides a visible pop-out for a %s modal and shows it again without the keyboard',
    async (kind) => {
      const window = open(connectA());
      expect(window.show).toHaveBeenCalledTimes(1);

      const release = await openModal(kind);
      expect(window.hide).toHaveBeenCalledTimes(1);
      expect(window.isVisible()).toBe(false);
      expect(window.showInactive).not.toHaveBeenCalled();

      release();
      expect(window.showInactive).toHaveBeenCalledTimes(1);
      expect(window.show).toHaveBeenCalledTimes(1);
      expect(window.isVisible()).toBe(true);
    }
  );

  it('hides and shows again the pop-outs of every connection', async () => {
    const [a, b] = [connectA(), connectB()];
    const windows = [open(a, 'call'), open(a, 'screen-user-a'), open(b, 'call')];

    const release = await openModal();
    for (const window of windows) expect(window.isVisible()).toBe(false);
    release();

    for (const window of windows) {
      expect(window.hide).toHaveBeenCalledTimes(1);
      expect(window.showInactive).toHaveBeenCalledTimes(1);
    }
  });

  it('hides a live pop-out that reports itself not visible, and shows it afterwards', async () => {
    const window = open(connectA());
    // As for every window of an app that is hidden on macOS.
    window.visible = false;
    window.show.mockClear();

    const release = await openModal();
    expect(window.hide).toHaveBeenCalledTimes(1);
    expect(window.showInactive).not.toHaveBeenCalled();

    release();
    expect(window.showInactive).toHaveBeenCalledTimes(1);
    expect(window.show).not.toHaveBeenCalled();
  });

  it('hides one microtask after the slot is taken, and shows again as it is freed', async () => {
    const window = open(connectA());

    const release = startModal();
    expect(window.hide).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(window.hide).toHaveBeenCalledTimes(1);

    release();
    expect(window.showInactive).toHaveBeenCalledTimes(1);
  });

  it('hides and shows nothing for a slot taken and freed in the same task', async () => {
    const window = open(connectA());
    window.show.mockClear();

    startModal()();
    await Promise.resolve();

    expect(window.hide).not.toHaveBeenCalled();
    expect(window.showInactive).not.toHaveBeenCalled();
    expect(window.show).not.toHaveBeenCalled();
  });

  it('ends hidden when the slot is taken, freed and taken again in one task', async () => {
    const window = open(connectA());

    startModal('capture')();
    const release = startModal('billing');
    await Promise.resolve();

    expect(window.hide).toHaveBeenCalled();
    expect(window.isVisible()).toBe(false);
    expect(window.showInactive).not.toHaveBeenCalled();

    release();
    expect(window.showInactive).toHaveBeenCalledTimes(1);
    expect(window.isVisible()).toBe(true);
  });

  it('forgets what it hid once the modal has ended', async () => {
    const window = open(connectA());
    (await openModal())();
    window.showInactive.mockClear();

    // This one hides nothing, so only a kept record could show the window.
    startModal()();
    await Promise.resolve();

    expect(window.showInactive).not.toHaveBeenCalled();
  });

  it('keeps the pop-out hidden when a second modal is refused', async () => {
    const window = open(connectA());
    const release = await openModal('capture');

    expect(mutex.tryAcquireModal('billing')).toBeNull();
    await Promise.resolve();

    expect(window.hide).toHaveBeenCalledTimes(1);
    expect(window.showInactive).not.toHaveBeenCalled();
    release();
    expect(window.showInactive).toHaveBeenCalledTimes(1);
  });

  it('refuses a new pop-out as soon as the slot is taken, and admits it once it is freed', () => {
    const a = connectA();
    const live = open(a);
    // No microtask has run: the refusal does not wait for the hide.
    const release = startModal();

    expect(admit(a, 'concord-pip:call')).toBeNull();
    expect(admit(a, 'concord-pip:screen-user-a')).toBeNull();
    expect(live.destroy).not.toHaveBeenCalled();
    expect(popouts.callPopoutWindows()).toEqual([live]);

    release();
    expect(admit(a, 'concord-pip:screen-user-a')).toMatchObject({ action: 'allow' });
  });

  it('spends no open-rate token on a refusal', () => {
    const a = connectA();
    const release = startModal();
    for (let i = 0; i < 9; i++) expect(admit(a, 'concord-pip:call')).toBeNull();
    release();

    for (let i = 0; i < 8; i++) expect(admit(a, 'concord-pip:call')).not.toBeNull();
  });

  it.each([
    ['focused', true],
    ['not focused', false],
  ])(
    'does not show a pop-out built during the modal until it ends, with the shell %s',
    async (_case, focused) => {
      h.state.shell.isFocused.mockReturnValue(focused);
      const a = connectA();
      const response = admit(a, 'concord-pip:call');
      // The hide has run already, so only the creation path can hold this window back.
      const release = await openModal();

      createFrom(a, response, { webContents: makeGuest(a) });

      const window = h.state.windows[0] as FakeWindow;
      expect(window.show).not.toHaveBeenCalled();
      expect(window.showInactive).not.toHaveBeenCalled();
      expect(popouts.callPopoutWindows()).toEqual([window]);

      release();
      expect(window.showInactive).toHaveBeenCalledTimes(1);
      expect(window.show).not.toHaveBeenCalled();
    }
  );

  it('does not show a pop-out built in the same task as the slot was taken', async () => {
    const a = connectA();
    const response = admit(a, 'concord-pip:call');
    const release = startModal();

    createFrom(a, response, { webContents: makeGuest(a) });
    const window = h.state.windows[0] as FakeWindow;
    expect(window.show).not.toHaveBeenCalled();
    expect(window.showInactive).not.toHaveBeenCalled();

    await Promise.resolve();
    expect(window.isVisible()).toBe(false);
    release();
    expect(window.showInactive).toHaveBeenCalledTimes(1);
    expect(window.show).not.toHaveBeenCalled();
  });

  it.each([
    [
      'closed',
      (window: FakeWindow) => {
        window.emit('closed');
      },
    ],
    [
      'destroyed',
      (window: FakeWindow) => {
        window.destroy();
      },
    ],
    [
      'destroyed with closed still to come',
      (window: FakeWindow) => {
        window.deferClosed = true;
        window.destroy();
      },
    ],
  ])('does not show a hidden pop-out that was %s before the modal ended', async (_case, end) => {
    const a = connectA();
    const gone = open(a, 'call');
    const staying = open(a, 'screen-user-a');
    const release = await openModal();

    end(gone);
    release();

    expect(gone.showInactive).not.toHaveBeenCalled();
    expect(staying.showInactive).toHaveBeenCalledTimes(1);
  });

  it('does not hide a destroyed window that has not reported closed', async () => {
    const window = open(connectA());
    window.deferClosed = true;
    window.destroy();

    (await openModal())();

    expect(window.hide).not.toHaveBeenCalled();
    expect(window.showInactive).not.toHaveBeenCalled();
  });

  it.each([
    ['destroyAllCallPopouts', () => popouts.destroyAllCallPopouts()],
    ['_resetCallPopoutsForTesting', () => popouts._resetCallPopoutsForTesting()],
  ])('has nothing left to show after %s', async (_case, clear) => {
    const window = open(connectA());
    const release = await openModal();
    expect(window.hide).toHaveBeenCalledTimes(1);
    // A destroy that does not take, so that only the cleared record can keep the window hidden.
    window.destroy.mockImplementation(() => {});

    clear();
    release();

    expect(window.showInactive).not.toHaveBeenCalled();
  });

  it.each([true, false])('leaves always-on-top as the page set it: %s', async (flag) => {
    const a = connectA();
    const window = open(a);
    popouts.setCallPopoutAlwaysOnTop(a.record, { id: 'call', flag });

    (await openModal())();

    expect(window.showInactive).toHaveBeenCalledTimes(1);
    expect(window.setAlwaysOnTop).toHaveBeenCalledExactlyOnceWith(flag);
  });

  it('does not show a hidden pop-out when the page changes always-on-top', async () => {
    const a = connectA();
    const window = open(a);
    await openModal();

    expect(popouts.setCallPopoutAlwaysOnTop(a.record, { id: 'call', flag: true })).toBe(true);

    expect(window.isVisible()).toBe(false);
    expect(window.showInactive).not.toHaveBeenCalled();
  });
});
