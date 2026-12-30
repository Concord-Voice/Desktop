/**
 * The call pop-out window service: opening, replacing, closing, the pin memory and the style
 * mirror. Child windows are hand-built fakes with a real detached document.
 */
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { popoutWindows } from '@/renderer/services/voice/popoutWindows';

const PINNED_KEY = 'concord:popout-pinned';

function makeChild() {
  const events = new EventTarget();
  const doc = document.implementation.createHTMLDocument();
  const hasFocus = vi.fn(() => false);
  Object.defineProperty(doc, 'hasFocus', { value: hasFocus, configurable: true });
  const child = {
    document: doc,
    closed: false,
    hasFocus,
    close: vi.fn(() => {
      child.closed = true;
    }),
    focus: vi.fn(),
    addEventListener: vi.fn((type: string, listener: EventListener) => {
      events.addEventListener(type, listener);
    }),
    firePageHide: () => {
      events.dispatchEvent(new Event('pagehide'));
    },
  };
  return child;
}

type Child = ReturnType<typeof makeChild>;

const host = globalThis as unknown as { electron: unknown };
const originalElectron = host.electron;

let children: Child[] = [];
let openSpy: MockInstance<typeof globalThis.open>;
let setAlwaysOnTop: ReturnType<typeof vi.fn>;
let unsubscribers: Array<() => void> = [];
let added: Element[] = [];

function installBridge(pip: unknown): void {
  host.electron = { ...(originalElectron as object), pip };
}

function refuseNextOpen(): void {
  openSpy.mockReturnValueOnce(null);
}

function entry(id: string) {
  return popoutWindows.getSnapshot().find((candidate) => candidate.id === id);
}

function ids(): string[] {
  return popoutWindows.getSnapshot().map((candidate) => candidate.id);
}

function addToHead<K extends 'style' | 'link' | 'meta'>(tag: K, setup: Partial<Element> = {}) {
  const element = document.createElement(tag);
  Object.assign(element, setup);
  document.head.appendChild(element);
  added.push(element);
  return element;
}

/** MutationObserver callbacks and settled bridge promises both run before this resolves. */
async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function sheetsOf(doc: Document): string[] {
  return [...doc.head.querySelectorAll('style, link[rel="stylesheet"]')].map((node) =>
    node.tagName === 'LINK' ? (node.getAttribute('href') ?? '') : (node.textContent ?? '')
  );
}

let htmlAttributes: Array<[string, string]> = [];

beforeEach(() => {
  localStorage.clear();
  children = [];
  unsubscribers = [];
  added = [];
  htmlAttributes = [...document.documentElement.attributes].map((a) => [a.name, a.value]);
  setAlwaysOnTop = vi.fn().mockResolvedValue(true);
  installBridge({ setAlwaysOnTop, returnToCall: vi.fn().mockResolvedValue(true) });
  openSpy = vi.spyOn(globalThis, 'open').mockImplementation(() => {
    const child = makeChild();
    children.push(child);
    return child as unknown as Window;
  });
});

afterEach(() => {
  for (const unsubscribe of unsubscribers) unsubscribe();
  popoutWindows.closeAll();
  for (const element of added) element.remove();
  for (const name of document.documentElement.getAttributeNames()) {
    document.documentElement.removeAttribute(name);
  }
  for (const [name, value] of htmlAttributes) document.documentElement.setAttribute(name, value);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  host.electron = originalElectron;
  localStorage.clear();
});

describe('popoutWindows.isSupported', () => {
  it('is true when the bridge exposes setAlwaysOnTop as a function', () => {
    expect(popoutWindows.isSupported()).toBe(true);
  });

  it.each([
    ['no electron bridge', undefined],
    ['no pip bridge', {}],
    ['a pip bridge without the method', { pip: {} }],
    ['a non-function member', { pip: { setAlwaysOnTop: true } }],
  ])('is false with %s', (_label, bridge) => {
    host.electron = bridge;
    expect(popoutWindows.isSupported()).toBe(false);
  });
});

describe('opening a pop-out', () => {
  it('opens the call window with an empty URL, its own name and the popup feature', () => {
    const onRefused = vi.fn();
    popoutWindows.openCall(onRefused);

    expect(openSpy.mock.calls).toEqual([['', 'concord-pip:call', 'popup']]);
    expect(popoutWindows.getSnapshot()).toEqual([
      { id: 'call', kind: 'call', userId: undefined, win: children[0], pinned: true, canPin: true },
    ]);
    expect(onRefused).not.toHaveBeenCalled();
  });

  it('opens a screen window named after the sharer and records the user', () => {
    const onRefused = vi.fn();
    popoutWindows.openScreen('user-7', onRefused);

    expect(openSpy.mock.calls).toEqual([['', 'concord-pip:screen-user-7', 'popup']]);
    expect(popoutWindows.getSnapshot()).toEqual([
      {
        id: 'screen-user-7',
        kind: 'screen',
        userId: 'user-7',
        win: children[0],
        pinned: true,
        canPin: true,
      },
    ]);
    expect(onRefused).not.toHaveBeenCalled();
  });

  it('gives each kind a fixed window title with no user identifier in it', () => {
    popoutWindows.openCall(vi.fn());
    popoutWindows.openScreen('alice', vi.fn());

    expect(children[0].document.title).toBe('Concord Voice call');
    expect(children[1].document.title).toBe('Concord Voice screen share');
  });

  it('keeps one window per sharer alongside the call window', () => {
    popoutWindows.openCall(vi.fn());
    popoutWindows.openScreen('a', vi.fn());
    popoutWindows.openScreen('b', vi.fn());

    expect(ids()).toEqual(['call', 'screen-a', 'screen-b']);
  });

  it.each([
    ['call', (onRefused: () => void) => popoutWindows.openCall(onRefused)],
    ['screen', (onRefused: () => void) => popoutWindows.openScreen('u', onRefused)],
  ])('reports a refused %s open once and adds no entry', (_kind, openIt) => {
    const onRefused = vi.fn();
    const listener = vi.fn();
    unsubscribers.push(popoutWindows.subscribe(listener));
    const before = popoutWindows.getSnapshot();
    refuseNextOpen();

    openIt(onRefused);

    expect(onRefused).toHaveBeenCalledTimes(1);
    expect(popoutWindows.getSnapshot()).toBe(before);
    expect(popoutWindows.getSnapshot()).toHaveLength(0);
    expect(listener).not.toHaveBeenCalled();
  });
});

describe('pagehide', () => {
  it('attaches exactly one pagehide listener before the open call returns', () => {
    popoutWindows.openCall(vi.fn());

    expect(children[0].addEventListener.mock.calls).toEqual([['pagehide', expect.any(Function)]]);
  });

  it('removes the entry and closes the window', () => {
    popoutWindows.openCall(vi.fn());

    children[0].firePageHide();

    expect(entry('call')).toBeUndefined();
    expect(children[0].close).toHaveBeenCalledTimes(1);
  });

  it('ignores a late pagehide from a window that was replaced', () => {
    popoutWindows.openCall(vi.fn());
    children[0].closed = true;
    popoutWindows.openCall(vi.fn());

    children[0].firePageHide();

    expect(entry('call')?.win).toBe(children[1]);
    expect(children[1].close).not.toHaveBeenCalled();

    // Positive control: the current window's own pagehide does remove it.
    children[1].firePageHide();
    expect(entry('call')).toBeUndefined();
  });
});

describe('opening an id that already has a window', () => {
  it('closes the live window, then opens a new one of the same name with no timer', () => {
    vi.useFakeTimers();
    popoutWindows.openCall(vi.fn());

    popoutWindows.openCall(vi.fn());

    expect(children[0].close).toHaveBeenCalledTimes(1);
    expect(openSpy.mock.calls).toEqual([
      ['', 'concord-pip:call', 'popup'],
      ['', 'concord-pip:call', 'popup'],
    ]);
    expect(children[0].close.mock.invocationCallOrder[0]).toBeLessThan(
      openSpy.mock.invocationCallOrder[1]
    );
    expect(vi.getTimerCount()).toBe(0);
  });

  it('holds one entry for the new window and notifies subscribers', () => {
    popoutWindows.openCall(vi.fn());
    const before = popoutWindows.getSnapshot();
    const listener = vi.fn();
    unsubscribers.push(popoutWindows.subscribe(listener));

    popoutWindows.openCall(vi.fn());

    expect(listener).toHaveBeenCalled();
    expect(popoutWindows.getSnapshot()).not.toBe(before);
    expect(ids()).toEqual(['call']);
    expect(entry('call')?.win).toBe(children[1]);
    expect(children[1].close).not.toHaveBeenCalled();
  });

  it('replaces a live screen pop-out and leaves the call window alone', () => {
    const onRefused = vi.fn();
    popoutWindows.openCall(vi.fn());
    popoutWindows.openScreen('u1', vi.fn());

    popoutWindows.openScreen('u1', onRefused);

    expect(children[1].close).toHaveBeenCalledTimes(1);
    expect(children[0].close).not.toHaveBeenCalled();
    expect(openSpy).toHaveBeenLastCalledWith('', 'concord-pip:screen-u1', 'popup');
    expect(ids()).toEqual(['call', 'screen-u1']);
    expect(entry('screen-u1')).toMatchObject({ userId: 'u1', kind: 'screen', win: children[2] });
    expect(onRefused).not.toHaveBeenCalled();
  });

  it('does not try to focus the old window or ask whether it has focus', () => {
    vi.useFakeTimers();
    popoutWindows.openCall(vi.fn());

    popoutWindows.openCall(vi.fn());
    vi.runAllTimers();

    expect(children[0].focus).not.toHaveBeenCalled();
    expect(children[0].hasFocus).not.toHaveBeenCalled();
  });

  it('stops mirroring into the live window it replaced', async () => {
    popoutWindows.openCall(vi.fn());
    popoutWindows.openCall(vi.fn());

    document.documentElement.setAttribute('data-theme', 'late');
    await flush();

    expect(children[1].document.documentElement.getAttribute('data-theme')).toBe('late');
    expect(children[0].document.documentElement.getAttribute('data-theme')).not.toBe('late');
  });

  it('keeps the new entry when the replaced window fires pagehide late', () => {
    popoutWindows.openCall(vi.fn());
    popoutWindows.openCall(vi.fn());

    children[0].firePageHide();

    expect(entry('call')?.win).toBe(children[1]);
    expect(children[1].close).not.toHaveBeenCalled();
  });

  it('reports a refused reopen to the latest caller and leaves no entry', () => {
    const first = vi.fn();
    const second = vi.fn();
    popoutWindows.openCall(first);
    refuseNextOpen();

    popoutWindows.openCall(second);

    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
    expect(children[0].close).toHaveBeenCalledTimes(1);
    expect(popoutWindows.getSnapshot()).toHaveLength(0);
  });

  it('replaces the window exactly once on each further open', () => {
    vi.useFakeTimers();
    popoutWindows.openCall(vi.fn());
    popoutWindows.openCall(vi.fn());
    popoutWindows.openCall(vi.fn());

    vi.runAllTimers();

    expect(openSpy).toHaveBeenCalledTimes(3);
    expect(children.map((child) => child.close.mock.calls.length)).toEqual([1, 1, 0]);
    expect(ids()).toEqual(['call']);
    expect(entry('call')?.win).toBe(children[2]);
  });

  it('drops a window that reports closed and opens a new one', () => {
    popoutWindows.openCall(vi.fn());
    children[0].closed = true;

    popoutWindows.openCall(vi.fn());

    expect(openSpy).toHaveBeenCalledTimes(2);
    expect(popoutWindows.getSnapshot()).toHaveLength(1);
    expect(entry('call')?.win).toBe(children[1]);
  });

  it('drops the stale entry when the replacement for a closed window is refused', () => {
    popoutWindows.openCall(vi.fn());
    children[0].closed = true;
    refuseNextOpen();
    const onRefused = vi.fn();

    popoutWindows.openCall(onRefused);

    expect(onRefused).toHaveBeenCalledTimes(1);
    expect(popoutWindows.getSnapshot()).toHaveLength(0);
  });
});

describe('pin memory', () => {
  it('opens pinned with nothing stored, asks main to confirm it, and stores nothing', async () => {
    popoutWindows.openCall(vi.fn());
    await flush();

    expect(entry('call')).toMatchObject({ pinned: true, canPin: true });
    expect(setAlwaysOnTop.mock.calls).toEqual([['call', true]]);
    expect(localStorage.getItem(PINNED_KEY)).toBeNull();
  });

  it('opens unpinned and unpinnable when main refuses the pin, and keeps the stored choice', async () => {
    const stored = JSON.stringify({ call: true, screen: false });
    localStorage.setItem(PINNED_KEY, stored);
    setAlwaysOnTop.mockResolvedValue(false);

    popoutWindows.openCall(vi.fn());
    await flush();

    expect(entry('call')).toMatchObject({ pinned: false, canPin: false });
    expect(localStorage.getItem(PINNED_KEY)).toBe(stored);
  });

  it.each([
    ['rejects', () => setAlwaysOnTop.mockRejectedValue(new Error('no'))],
    ['resolves a non-boolean', () => setAlwaysOnTop.mockResolvedValue(undefined)],
  ])('stays pinned and pinnable on open when the bridge %s', async (_label, arrange) => {
    arrange();

    popoutWindows.openCall(vi.fn());
    await flush();

    expect(entry('call')).toMatchObject({ pinned: true, canPin: true });
  });

  it('does not mark a window that replaced the one main refused to pin', async () => {
    let settle: (applied: boolean) => void = () => {};
    setAlwaysOnTop.mockImplementationOnce(
      () => new Promise<boolean>((resolve) => (settle = resolve))
    );
    popoutWindows.openCall(vi.fn());
    popoutWindows.openCall(vi.fn());

    settle(false);
    await flush();

    expect(entry('call')?.win).toBe(children[1]);
    expect(entry('call')).toMatchObject({ pinned: true, canPin: true });
  });

  it('unpins on open when the kind was stored as unpinned', async () => {
    localStorage.setItem(PINNED_KEY, JSON.stringify({ call: false, screen: true }));

    popoutWindows.openCall(vi.fn());
    await flush();

    expect(setAlwaysOnTop.mock.calls).toEqual([['call', false]]);
    expect(entry('call')?.pinned).toBe(false);
  });

  it('stays pinned on open when main does not apply the stored choice', async () => {
    localStorage.setItem(PINNED_KEY, JSON.stringify({ call: false, screen: true }));
    setAlwaysOnTop.mockResolvedValue(false);

    popoutWindows.openCall(vi.fn());
    await flush();

    expect(setAlwaysOnTop).toHaveBeenCalledWith('call', false);
    expect(entry('call')?.pinned).toBe(true);
  });

  it.each([
    ['call', { call: false, screen: true }, 'call'],
    ['screen', { call: true, screen: false }, 'screen-u'],
  ])('applies a stored choice to the %s kind only', async (_kind, stored, unpinned) => {
    localStorage.setItem(PINNED_KEY, JSON.stringify(stored));

    popoutWindows.openCall(vi.fn());
    popoutWindows.openScreen('u', vi.fn());
    await flush();

    expect(setAlwaysOnTop.mock.calls).toEqual([
      ['call', unpinned !== 'call'],
      ['screen-u', unpinned !== 'screen-u'],
    ]);
    expect(entry(unpinned)?.pinned).toBe(false);
    expect(popoutWindows.getSnapshot().filter((e) => e.pinned)).toHaveLength(1);
  });

  it.each([
    ['text that is not JSON', '{call:'],
    ['JSON null', 'null'],
    ['a bare value', '7'],
    ['only the call kind', '{"call":false}'],
    ['only the screen kind', '{"screen":false}'],
    ['a non-boolean member', '{"call":false,"screen":"false"}'],
  ])('treats %s in storage as pinned', async (_label, raw) => {
    localStorage.setItem(PINNED_KEY, raw);

    popoutWindows.openCall(vi.fn());
    popoutWindows.openScreen('u', vi.fn());
    await flush();

    expect(setAlwaysOnTop).not.toHaveBeenCalledWith(expect.anything(), false);
    expect(popoutWindows.getSnapshot().map((e) => e.pinned)).toEqual([true, true]);
  });

  it('opens pinned when storage cannot be read', async () => {
    const getItem = vi.fn(() => {
      throw new Error('denied');
    });
    vi.stubGlobal('localStorage', { getItem, setItem: vi.fn(), clear: vi.fn() });

    popoutWindows.openCall(vi.fn());
    await flush();

    expect(getItem).toHaveBeenCalledWith(PINNED_KEY);
    expect(entry('call')?.pinned).toBe(true);
    expect(setAlwaysOnTop.mock.calls).toEqual([['call', true]]);
  });

  it('remembers an unpin for the next window of the same kind', async () => {
    popoutWindows.openScreen('a', vi.fn());
    await popoutWindows.setPinned('screen-a', false);
    popoutWindows.close('screen-a');
    setAlwaysOnTop.mockClear();

    popoutWindows.openScreen('b', vi.fn());
    await flush();

    expect(setAlwaysOnTop.mock.calls).toEqual([['screen-b', false]]);
    expect(entry('screen-b')?.pinned).toBe(false);
  });
});

describe('popoutWindows.setPinned', () => {
  const NOT_APPLIED = 'Pop-out pin change was not applied';
  let consoleWarn: MockInstance<typeof console.warn>;

  beforeEach(() => {
    consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('updates the entry and storage when the bridge resolves true, both ways', async () => {
    popoutWindows.openCall(vi.fn());

    await expect(popoutWindows.setPinned('call', false)).resolves.toBe(true);
    expect(setAlwaysOnTop).toHaveBeenLastCalledWith('call', false);
    expect(entry('call')?.pinned).toBe(false);
    expect(JSON.parse(localStorage.getItem(PINNED_KEY)!)).toEqual({ call: false, screen: true });

    await expect(popoutWindows.setPinned('call', true)).resolves.toBe(true);
    expect(setAlwaysOnTop).toHaveBeenLastCalledWith('call', true);
    expect(entry('call')?.pinned).toBe(true);
    expect(JSON.parse(localStorage.getItem(PINNED_KEY)!)).toEqual({ call: true, screen: true });
    expect(consoleWarn).not.toHaveBeenCalled();
  });

  it('keeps the other kind when storing a choice', async () => {
    localStorage.setItem(PINNED_KEY, JSON.stringify({ call: false, screen: true }));
    popoutWindows.openScreen('u', vi.fn());

    await popoutWindows.setPinned('screen-u', false);

    expect(JSON.parse(localStorage.getItem(PINNED_KEY)!)).toEqual({ call: false, screen: false });
  });

  it.each([
    ['the bridge resolves false', () => setAlwaysOnTop.mockResolvedValue(false)],
    ['the bridge resolves a truthy non-boolean', () => setAlwaysOnTop.mockResolvedValue('yes')],
    ['the bridge rejects', () => setAlwaysOnTop.mockRejectedValue(new Error('no'))],
    ['the pip bridge is missing', () => installBridge(undefined)],
    ['the electron bridge is missing', () => (host.electron = undefined)],
  ])('resolves false and changes nothing when %s', async (_label, arrange) => {
    popoutWindows.openCall(vi.fn());
    arrange();
    const listener = vi.fn();
    unsubscribers.push(popoutWindows.subscribe(listener));
    const before = popoutWindows.getSnapshot();

    await expect(popoutWindows.setPinned('call', false)).resolves.toBe(false);

    expect(popoutWindows.getSnapshot()).toBe(before);
    expect(entry('call')?.pinned).toBe(true);
    expect(localStorage.getItem(PINNED_KEY)).toBeNull();
    expect(listener).not.toHaveBeenCalled();
    expect(consoleWarn.mock.calls).toEqual([[NOT_APPLIED]]);
  });

  it('marks the window unpinnable when main refuses a pin', async () => {
    localStorage.setItem(PINNED_KEY, JSON.stringify({ call: false, screen: true }));
    popoutWindows.openCall(vi.fn());
    await flush();
    setAlwaysOnTop.mockResolvedValue(false);

    await expect(popoutWindows.setPinned('call', true)).resolves.toBe(false);

    expect(entry('call')).toMatchObject({ pinned: false, canPin: false });
    expect(consoleWarn.mock.calls).toEqual([[NOT_APPLIED]]);
  });

  it('resolves false for an unknown id without calling the bridge', async () => {
    await expect(popoutWindows.setPinned('call', false)).resolves.toBe(false);

    expect(setAlwaysOnTop).not.toHaveBeenCalled();
    expect(localStorage.getItem(PINNED_KEY)).toBeNull();
    expect(consoleWarn).not.toHaveBeenCalled();
  });

  it('resolves false for a closed window without calling the bridge', async () => {
    popoutWindows.openCall(vi.fn());
    children[0].closed = true;
    setAlwaysOnTop.mockClear();

    await expect(popoutWindows.setPinned('call', false)).resolves.toBe(false);

    expect(setAlwaysOnTop).not.toHaveBeenCalled();
    expect(entry('call')?.pinned).toBe(true);
    expect(localStorage.getItem(PINNED_KEY)).toBeNull();
    expect(consoleWarn).not.toHaveBeenCalled();
  });

  it('still applies the choice to the open window when storage cannot be written', async () => {
    popoutWindows.openCall(vi.fn());
    const setItem = vi.fn(() => {
      throw new Error('full');
    });
    vi.stubGlobal('localStorage', { getItem: () => null, setItem, clear: vi.fn() });

    await expect(popoutWindows.setPinned('call', false)).resolves.toBe(true);

    expect(setItem).toHaveBeenCalled();
    expect(entry('call')?.pinned).toBe(false);
  });

  it('does not mark a window that replaced the one being unpinned', async () => {
    popoutWindows.openCall(vi.fn());
    let settle: (applied: boolean) => void = () => {};
    setAlwaysOnTop.mockImplementationOnce(
      () => new Promise<boolean>((resolve) => (settle = resolve))
    );
    const pending = popoutWindows.setPinned('call', false);
    popoutWindows.close('call');
    popoutWindows.openCall(vi.fn());

    settle(true);
    await pending;

    expect(entry('call')?.win).toBe(children[1]);
    expect(entry('call')?.pinned).toBe(true);
  });
});

describe('style mirror', () => {
  function openChild(): Document {
    popoutWindows.openCall(vi.fn());
    return children[children.length - 1].document;
  }

  it('copies every <html> attribute and removes ones the main document lacks', () => {
    document.documentElement.setAttribute('data-theme', 'dark');
    document.documentElement.setAttribute('style', '--accent: red;');
    openSpy.mockImplementationOnce(() => {
      const child = makeChild();
      child.document.documentElement.setAttribute('data-stale', '1');
      children.push(child);
      return child as unknown as Window;
    });

    const doc = openChild();

    const attributes = (element: Element) =>
      Object.fromEntries([...element.attributes].map((a) => [a.name, a.value]));
    expect(attributes(doc.documentElement)).toEqual(attributes(document.documentElement));
    expect(doc.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(doc.documentElement.hasAttribute('data-stale')).toBe(false);
  });

  it('copies style and stylesheet link elements in order, with absolute link URLs', () => {
    addToHead('style', { textContent: '.a{}' });
    addToHead('link', { rel: 'stylesheet', href: 'assets/chunk.css' } as Partial<Element>);
    addToHead('style', { textContent: '.b{}' });
    addToHead('link', { rel: 'icon', href: 'icon.png' } as Partial<Element>);
    addToHead('meta', { id: 'not-a-sheet' });

    const doc = openChild();

    const absolute = new URL('assets/chunk.css', document.baseURI).href;
    expect(sheetsOf(doc).slice(-3)).toEqual(['.a{}', absolute, '.b{}']);
    expect(sheetsOf(doc)).toHaveLength(sheetsOf(document).length);
    expect(doc.head.querySelector('link[rel="icon"]')).toBeNull();
    expect(doc.head.querySelector('meta#not-a-sheet')).toBeNull();
  });

  it('follows later <html> attribute changes', async () => {
    document.documentElement.setAttribute('data-theme', 'dark');
    const doc = openChild();

    document.documentElement.setAttribute('data-theme', 'light');
    await flush();
    expect(doc.documentElement.getAttribute('data-theme')).toBe('light');

    document.documentElement.removeAttribute('data-theme');
    await flush();
    expect(doc.documentElement.hasAttribute('data-theme')).toBe(false);
  });

  it('inserts a later stylesheet where its source is and keeps existing copies', async () => {
    addToHead('style', { textContent: '.a{}' });
    const last = addToHead('style', { textContent: '.c{}' });
    const doc = openChild();
    const copies = [...doc.head.querySelectorAll('style')];

    const middle = document.createElement('style');
    middle.textContent = '.b{}';
    document.head.insertBefore(middle, last);
    added.push(middle);
    addToHead('style', { textContent: '.d{}' });
    await flush();

    expect(sheetsOf(doc).slice(-4)).toEqual(['.a{}', '.b{}', '.c{}', '.d{}']);
    for (const copy of copies) expect(copy.parentNode).toBe(doc.head);
  });

  it('removes the copy of a removed stylesheet only', async () => {
    const gone = addToHead('style', { textContent: '.gone{}' });
    addToHead('style', { textContent: '.kept{}' });
    const doc = openChild();
    expect(sheetsOf(doc)).toContain('.gone{}');

    gone.remove();
    await flush();

    expect(sheetsOf(doc)).not.toContain('.gone{}');
    expect(sheetsOf(doc)).toContain('.kept{}');
  });

  it('follows <style> text that is replaced or edited in place', async () => {
    const style = addToHead('style', { textContent: '.one{}' });
    const doc = openChild();

    style.textContent = '.two{}';
    await flush();
    expect(sheetsOf(doc)).toContain('.two{}');
    expect(sheetsOf(doc)).not.toContain('.one{}');

    (style.firstChild as Text).data = '.three{}';
    await flush();
    expect(sheetsOf(doc)).toContain('.three{}');
    expect(sheetsOf(doc)).not.toContain('.two{}');
  });

  it('stops mirroring into a closed window while another open one still follows', async () => {
    const closedDoc = openChild();
    popoutWindows.openScreen('u', vi.fn());
    const openDoc = children[1].document;

    popoutWindows.close('call');
    document.documentElement.setAttribute('data-theme', 'late');
    addToHead('style', { textContent: '.late{}' });
    await flush();

    expect(openDoc.documentElement.getAttribute('data-theme')).toBe('late');
    expect(sheetsOf(openDoc)).toContain('.late{}');
    expect(closedDoc.documentElement.getAttribute('data-theme')).not.toBe('late');
    expect(sheetsOf(closedDoc)).not.toContain('.late{}');
  });

  it('stops mirroring into a window that was replaced because it reported closed', async () => {
    const staleDoc = openChild();
    children[0].closed = true;
    const freshDoc = openChild();

    document.documentElement.setAttribute('data-theme', 'late');
    await flush();

    expect(freshDoc.documentElement.getAttribute('data-theme')).toBe('late');
    expect(staleDoc.documentElement.getAttribute('data-theme')).not.toBe('late');
  });
});

describe('closing', () => {
  it('removes the entry and closes its window only', () => {
    popoutWindows.openCall(vi.fn());
    popoutWindows.openScreen('u', vi.fn());

    popoutWindows.close('call');

    expect(children[0].close).toHaveBeenCalledTimes(1);
    expect(children[1].close).not.toHaveBeenCalled();
    expect(ids()).toEqual(['screen-u']);
  });

  it('does nothing for an unknown id', () => {
    popoutWindows.openCall(vi.fn());
    const listener = vi.fn();
    unsubscribers.push(popoutWindows.subscribe(listener));
    const before = popoutWindows.getSnapshot();

    popoutWindows.close('screen-nobody');

    expect(popoutWindows.getSnapshot()).toBe(before);
    expect(listener).not.toHaveBeenCalled();
    expect(children[0].close).not.toHaveBeenCalled();
  });

  it('closes every window with closeAll', () => {
    popoutWindows.openCall(vi.fn());
    popoutWindows.openScreen('a', vi.fn());
    popoutWindows.openScreen('b', vi.fn());

    popoutWindows.closeAll();

    expect(children.map((child) => child.close.mock.calls.length)).toEqual([1, 1, 1]);
    expect(popoutWindows.getSnapshot()).toHaveLength(0);
  });
});

describe('subscribe and getSnapshot', () => {
  it('notifies on open, pin change and close with a new array each time', async () => {
    const seen: unknown[] = [popoutWindows.getSnapshot()];
    const listener = vi.fn(() => seen.push(popoutWindows.getSnapshot()));
    unsubscribers.push(popoutWindows.subscribe(listener));

    popoutWindows.openCall(vi.fn());
    expect(listener).toHaveBeenCalledTimes(1);
    await popoutWindows.setPinned('call', false);
    expect(listener).toHaveBeenCalledTimes(2);
    popoutWindows.close('call');
    expect(listener).toHaveBeenCalledTimes(3);

    expect(new Set(seen).size).toBe(4);
    expect(popoutWindows.getSnapshot()).toBe(popoutWindows.getSnapshot());
  });

  it('stops notifying an unsubscribed listener and keeps the others', () => {
    const removed = vi.fn();
    const kept = vi.fn();
    const unsubscribe = popoutWindows.subscribe(removed);
    unsubscribers.push(unsubscribe, popoutWindows.subscribe(kept));

    unsubscribe();
    popoutWindows.openCall(vi.fn());

    expect(removed).not.toHaveBeenCalled();
    expect(kept).toHaveBeenCalledTimes(1);
  });
});
