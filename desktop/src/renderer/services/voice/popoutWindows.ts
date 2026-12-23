/**
 * The call pop-out windows: small child windows of this document that main allows and
 * builds. This service opens, finds and closes them and keeps their styling the same as
 * ours. `PopoutHost` renders into them. A pop-out only displays the call, so nothing here
 * touches a consumer, a key or audio.
 */

export type PopoutKind = 'call' | 'screen';

export interface PopoutEntry {
  readonly id: string;
  readonly kind: PopoutKind;
  /** The sharer of a screen pop-out. */
  readonly userId?: string;
  readonly win: Window;
  readonly pinned: boolean;
}

/** Fixed, because the OS shows window titles outside the app. Never put a name here. */
const TITLES: Readonly<Record<PopoutKind, string>> = {
  call: 'Concord Voice call',
  screen: 'Concord Voice screen share',
};

const PINNED_KEY = 'concord:popout-pinned';
/** How long a pop-out gets to take focus before it is replaced. */
const RAISE_WAIT_MS = 250;

let entries: readonly PopoutEntry[] = [];
const listeners = new Set<() => void>();
const stopMirroring = new Map<string, () => void>();

function update(next: readonly PopoutEntry[]): void {
  entries = next;
  for (const listener of listeners) listener();
}

function find(id: string): PopoutEntry | undefined {
  return entries.find((entry) => entry.id === id);
}

/** The stored pin choice per kind. Every window opens pinned, so bad data means pinned. */
function readPinned(): Record<PopoutKind, boolean> {
  try {
    const stored = JSON.parse(localStorage.getItem(PINNED_KEY) ?? 'null') as Partial<
      Record<PopoutKind, unknown>
    > | null;
    if (typeof stored?.call === 'boolean' && typeof stored.screen === 'boolean') {
      return { call: stored.call, screen: stored.screen };
    }
  } catch {
    /* unreadable: use the default */
  }
  return { call: true, screen: true };
}

function writePinned(kind: PopoutKind, pinned: boolean): void {
  try {
    localStorage.setItem(PINNED_KEY, JSON.stringify({ ...readPinned(), [kind]: pinned }));
  } catch {
    /* storage unavailable: the choice lasts as long as the window */
  }
}

/**
 * Copy our <html> attributes (theme, font, contrast, motion, inline tokens) and stylesheets
 * into the child, and keep both current: settings change while a pop-out is open, and lazy
 * chunks add stylesheets late.
 */
function mirrorStyles(child: Document): () => void {
  const copies = new Map<HTMLElement, HTMLElement>();

  const sync = () => {
    const from = document.documentElement;
    const to = child.documentElement;
    for (const name of to.getAttributeNames()) {
      if (!from.hasAttribute(name)) to.removeAttribute(name);
    }
    for (const name of from.getAttributeNames())
      to.setAttribute(name, from.getAttribute(name) ?? '');

    const sources = [
      ...document.head.querySelectorAll<HTMLElement>('style, link[rel="stylesheet"]'),
    ];
    for (const [source, copy] of copies) {
      if (sources.includes(source)) continue;
      copy.remove();
      copies.delete(source);
    }
    // Existing copies stay in place, because moving a <link> loads it again. A new one goes
    // where its source is, because order decides ties in the cascade.
    let previous: HTMLElement | null = null;
    for (const source of sources) {
      let copy = copies.get(source);
      if (!copy) {
        copy = child.importNode(source, true);
        if (source instanceof HTMLLinkElement) copy.setAttribute('href', source.href);
        child.head.insertBefore(copy, previous ? previous.nextSibling : child.head.firstChild);
        copies.set(source, copy);
      } else if (copy.textContent !== source.textContent) {
        copy.textContent = source.textContent;
      }
      previous = copy;
    }
  };

  sync();
  const observer = new MutationObserver(sync);
  observer.observe(document.documentElement, { attributes: true });
  observer.observe(document.head, { childList: true, subtree: true, characterData: true });
  return () => observer.disconnect();
}

function close(id: string): void {
  const entry = find(id);
  if (!entry) return;
  stopMirroring.get(id)?.();
  stopMirroring.delete(id);
  update(entries.filter((other) => other !== entry));
  entry.win.close();
}

function open(id: string, kind: PopoutKind, onRefused: () => void, userId?: string): void {
  const current = find(id);
  if (current && !current.win.closed) {
    const { win } = current;
    win.focus();
    // Focus arrives later, if the OS grants it at all. A window that did not take it is
    // replaced: a new window always comes up in front, and main reopens it where the old
    // one was. Our timer, not the child's: a covered window's timers run late.
    setTimeout(() => {
      if (find(id)?.win !== win || win.closed || win.document.hasFocus()) return;
      close(id);
      open(id, kind, onRefused, userId);
    }, RAISE_WAIT_MS);
    return;
  }
  // Main may have ended the window before its pagehide reached us.
  close(id);

  // The empty URL is required: 'about:blank' would erase a live window of this name.
  const win = globalThis.open('', `concord-pip:${id}`, 'popup');
  if (!win) {
    onRefused();
    return;
  }

  // Fires when the user closes the window, when it reloads, and when main destroys it. Ours
  // is the only listener, so a late event from a window we already replaced is ignored.
  win.addEventListener('pagehide', () => {
    if (find(id)?.win === win) close(id);
  });
  win.document.title = TITLES[kind];
  stopMirroring.set(id, mirrorStyles(win.document));
  update([...entries, { id, kind, userId, win, pinned: true }]);
  if (!readPinned()[kind]) void setPinned(id, false);
}

async function setPinned(id: string, flag: boolean): Promise<boolean> {
  const entry = find(id);
  if (!entry || entry.win.closed) return false;
  let applied = false;
  try {
    applied = (await globalThis.electron?.pip?.setAlwaysOnTop(id, flag)) === true;
  } catch {
    /* main refused: keep the old state */
  }
  if (!applied) return false;
  writePinned(entry.kind, flag);
  // By window, not by id: the pop-out may have been reopened during the await.
  update(entries.map((other) => (other.win === entry.win ? { ...other, pinned: flag } : other)));
  return true;
}

export const popoutWindows = {
  /** False on a shell without the pop-out bridge, which also refuses the open. */
  isSupported(): boolean {
    return typeof globalThis.electron?.pip?.setAlwaysOnTop === 'function';
  },
  /** Open the call pop-out, or bring it forward. Call from a click. */
  openCall(onRefused: () => void): void {
    open('call', 'call', onRefused);
  },
  /** Open one sharer's screen, or bring it forward. `onRefused` runs when main refuses. */
  openScreen(userId: string, onRefused: () => void): void {
    open(`screen-${userId}`, 'screen', onRefused, userId);
  },
  close,
  closeAll(): void {
    for (const { id } of entries) close(id);
  },
  /** False when main refuses; the window then keeps its old state. */
  setPinned,
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  getSnapshot(): readonly PopoutEntry[] {
    return entries;
  },
};
