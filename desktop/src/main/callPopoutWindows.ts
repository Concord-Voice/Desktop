// Call pop-out windows (spec 2026-12-23-pip-call-popout-design §3.2, §3.3, §3.4, §3.7).
//
// The renderer opens a pop-out with `window.open('', 'concord-pip:<id>')` and draws into it
// from its own document. The window displays a call and nothing else: it keeps its initial
// empty document, has no sender binding, and so no IPC, navigation or permission of its own.
// The page decides what is drawn. Main decides whether the window exists, where it is, how
// it is protected and when it goes.
//
// INVARIANTS, and what breaks each one:
//
// 1. A POP-OUT IS NEVER BOUND. The global `web-contents-created` gate refuses an unbound
//    webContents everything. Breaks if anything here calls `bindSender`.
// 2. THE PAGE CHOOSES NO WINDOW OPTION. Its `features` string fills the options Electron
//    passes to `createWindow`, so only the guest `webContents` and its `webPreferences` are
//    taken from them, and the security preferences are set again here. Breaks if they are
//    spread.
// 3. A POP-OUT BELONGS TO ONE CONNECTION. Entries are keyed `<connectionId>:<id>` and every
//    lookup uses the sender's own connection. Neither half can contain ':'.
// 4. MAIN ENDS A POP-OUT ITSELF. The engine keeps one open when its opener's document is
//    replaced. Teardown is `destroy()`, because a page can hold a `close()`; a close the
//    user asked for is finished the same way after `CLOSE_GRACE_MS`. It must not key on the
//    pop-out's own `did-start-navigation`: creating one emits the same event as reloading
//    one.
// 5. A POP-OUT NEVER COVERS A MODAL THAT HOLDS `modalMutex`. While the slot is held, every
//    pop-out is hidden and no new one is admitted. Breaks if anything here shows a window
//    without checking `modalInFlight()`, or if main raises a dialog without taking the slot.

import {
  app,
  BrowserWindow,
  screen,
  type BrowserWindowConstructorOptions,
  type Rectangle,
  type WebContents,
  type WindowOpenHandlerResponse,
} from 'electron';
import type { ConnectionRef, GenerationReason } from '../shared/connectionIdentity';
import {
  foreground,
  onGenerationAdvanced,
  refOf,
  type ConnectionRecord,
  type ServiceRecord,
} from './connectionRegistry';
import { modalInFlight, onModalChange } from './modalMutex';
import {
  consumePipOpenToken,
  isPipId,
  MAX_PIP_WINDOWS,
  MAX_PIP_WINDOWS_PER_CONNECTION,
  releasePipOpenBudget,
} from './pipOpenPolicy';
import { shellWindow } from './shellWindow';

export interface CallPopoutDeps {
  /** Apply the stored content-protection preference to a window that is not shown yet. */
  protectAtCreation(window: BrowserWindow): void;
  readDeveloperModePref(): boolean;
  isQuitting: () => boolean;
}

type PopoutKind = 'call' | 'screen';

interface Popout {
  readonly window: BrowserWindow;
  readonly ref: ConnectionRef;
  /** Where main would ask for this window now. Reported bounds can differ by a few pixels. */
  spot: Rectangle;
}

interface PopoutRequest {
  readonly opener: WebContents;
  readonly ref: ConnectionRef;
  readonly service: ServiceRecord;
  readonly key: string;
  readonly kind: PopoutKind;
}

const NAME_PREFIX = 'concord-pip:';
const CALL_ID = 'call';

/** Titles are fixed and name nobody: the OS shows them outside the app. */
const KINDS = {
  call: { title: 'Concord Voice call', width: 400, height: 300, minWidth: 240, minHeight: 180 },
  screen: {
    title: 'Concord Voice screen share',
    width: 480,
    height: 294,
    minWidth: 240,
    minHeight: 160,
  },
} as const;

const EDGE_MARGIN = 16;
const OVERLAP_STEP = 24;
/** How long the page gets to finish a close before main ends the window. */
const CLOSE_GRACE_MS = 1_000;

/** The opener's document is gone. A credential change keeps the document, and the call. */
const TEARDOWN_REASONS: ReadonlySet<GenerationReason> = new Set([
  'document',
  'renderer-gone',
  'disposed',
]);

const popouts = new Map<string, Popout>();
/** The bounds to ask for next, per kind, for this app session. Never a window's reported bounds. */
const lastBounds = new Map<PopoutKind, Rectangle>();
/** Hidden while main has a modal open, and shown again when it ends (invariant 5). */
const suspended = new Set<BrowserWindow>();
let deps: CallPopoutDeps | null = null;

/** Call once at startup. Until then every pop-out is refused. */
export function initCallPopouts(callPopoutDeps: CallPopoutDeps): void {
  deps = callPopoutDeps;
  onGenerationAdvanced((id, _from, _to, reason) => {
    if (reason === 'disposed') releasePipOpenBudget(id);
    if (!TEARDOWN_REASONS.has(reason)) return;
    for (const popout of popouts.values()) {
      if (popout.ref.connectionId === id) destroyWindow(popout.window);
    }
  });
  onModalChange((inFlight) => {
    if (!inFlight) return resumePopouts();
    // A caller that takes the slot and frees it in the same task (its budget was spent) raised
    // no dialog, so nothing is hidden for it. A dialog raised in this task cannot take input
    // before the microtask runs.
    queueMicrotask(() => {
      if (modalInFlight() !== null) suspendPopouts();
    });
  });
}

function suspendPopouts(): void {
  for (const { window } of popouts.values()) {
    // No visibility test: `isVisible()` can be false for a live window (an app hidden on macOS).
    if (window.isDestroyed()) continue;
    suspended.add(window);
    window.hide();
  }
}

/** `showInactive()`, never `show()`: the end of a modal must not give a pop-out the keyboard. */
function resumePopouts(): void {
  for (const window of suspended) {
    if (!window.isDestroyed()) window.showInactive();
  }
  suspended.clear();
}

function destroyWindow(window: BrowserWindow): void {
  if (!window.isDestroyed()) window.destroy();
}

/** Both quit hooks: a pop-out's `beforeunload` must not hold the quit. */
export function destroyAllCallPopouts(): void {
  for (const { window } of popouts.values()) destroyWindow(window);
  suspended.clear();
}

/** Every recorded pop-out, for the content-protection Apply path. */
export function callPopoutWindows(): BrowserWindow[] {
  return [...popouts.values()].map(({ window }) => window);
}

function parsePopoutName(frameName: string): { id: string; kind: PopoutKind } | null {
  if (!frameName.startsWith(NAME_PREFIX)) return null;
  const id = frameName.slice(NAME_PREFIX.length);
  if (!isPipId(id)) return null;
  if (id === CALL_ID) return { id, kind: 'call' };
  return /^screen-./.test(id) ? { id, kind: 'screen' } : null;
}

/** A pop-out under the same key is replaced, not added, so it does not count. */
function withinCaps(key: string, ref: ConnectionRef): boolean {
  let total = 0;
  let own = 0;
  for (const [liveKey, popout] of popouts) {
    if (liveKey === key) continue;
    total += 1;
    if (popout.ref.connectionId === ref.connectionId) own += 1;
  }
  return total < MAX_PIP_WINDOWS && own < MAX_PIP_WINDOWS_PER_CONNECTION;
}

/**
 * The allow response for `frameName`, or null to refuse it. The caller has already proved
 * the opener: about:blank, the foreground connection's live primary, a permitted document.
 * Which frame asked is unknown until the window is built, so `createPopout` checks that.
 */
export function admitCallPopout(
  opener: WebContents,
  record: ConnectionRecord,
  service: ServiceRecord,
  frameName: string
): WindowOpenHandlerResponse | null {
  const d = deps;
  const name = parsePopoutName(frameName);
  // The quit hooks destroyed every pop-out already, and a new one could hold the quit.
  if (!d || !name || d.isQuitting() || modalInFlight() !== null) return null;
  const ref = refOf(record);
  const key = `${ref.connectionId}:${name.id}`;
  if (!withinCaps(key, ref) || !consumePipOpenToken(ref.connectionId)) return null;
  const request: PopoutRequest = { opener, ref, service, key, kind: name.kind };
  return { action: 'allow', createWindow: (options) => createPopout(request, options, d) };
}

/**
 * Refuses a subframe and a `noopener` call, which reach the handler like any other open, and
 * a connection that left the front or was disposed after the handler answered.
 */
function isOpenedByMainFrame(child: WebContents, { opener, ref, service }: PopoutRequest): boolean {
  try {
    return (
      foreground()?.connectionId === ref.connectionId &&
      child.opener !== null &&
      child.opener.frameTreeNodeId === opener.mainFrame.frameTreeNodeId &&
      child.session === service.session
    );
  } catch {
    // A disposed frame throws on access.
    return false;
  }
}

function createPopout(
  request: PopoutRequest,
  guestOptions: BrowserWindowConstructorOptions,
  d: CallPopoutDeps
): WebContents {
  const { key, kind, ref } = request;
  const { title, minWidth, minHeight } = KINDS[kind];
  // Electron passes the guest as `webContents`, which its typings leave out.
  const { webContents, webPreferences } = guestOptions as BrowserWindowConstructorOptions & {
    webContents?: WebContents;
  };
  const asked = placeBounds(key, kind);
  const windowOptions: BrowserWindowConstructorOptions & { webContents?: WebContents } = {
    webContents,
    // Electron copies the first four from the opener. Set here so that it need not.
    webPreferences: {
      ...webPreferences,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      // The page can call alert() and confirm() on its pop-out. Those open a native dialog that
      // this window owns, and closing one gives the keyboard to the pop-out.
      disableDialogs: true,
    },
    ...asked,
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
    // A minimized window with no taskbar entry cannot be found again.
    minimizable: false,
    backgroundColor: '#000',
    show: false,
  };
  const window = new BrowserWindow(windowOptions);
  const contents = window.webContents;
  let prepared = false;
  try {
    // macOS leaves a window built with `maximizable: false` maximizable; this call takes effect.
    window.setMaximizable(false);
    d.protectAtCreation(window);
    prepared = true;
  } catch (err) {
    console.error('[CallPopout] Failed to prepare the window:', (err as Error).message);
  }

  if (!prepared || !isOpenedByMainFrame(contents, request)) {
    // Electron requires the guest back from this call, so it is destroyed after it.
    setImmediate(() => destroyWindow(window));
    return contents;
  }

  // The page may not move, size or rename its window.
  contents.on('content-bounds-updated', (event) => event.preventDefault());
  window.on('page-title-updated', (event) => event.preventDefault());

  const popout: Popout = { window, ref, spot: asked };
  // DevTools here is a console in the app's own process.
  contents.on('devtools-opened', () => {
    if (app.isPackaged && !d.readDeveloperModePref()) contents.closeDevTools();
  });
  if (app.isPackaged && process.platform !== 'darwin') replaceMenu(window);

  // At fractional display scaling a frameless window reports itself a few pixels larger than it
  // was asked for, larger again when asked for what it reported, and a pixel larger or smaller
  // after a move (measured on Windows and Linux). So remember what was asked plus what changed
  // since the window was built, never the reported bounds themselves, and do not count a change
  // of one pixel in size. The subtraction can go below the minimum, so the minimum is applied.
  const built = window.getBounds();
  const resizedBy = (now: number, was: number): number => (Math.abs(now - was) > 1 ? now - was : 0);
  // `moved` and `resized` do not exist on Linux.
  const rememberBounds = (): void => {
    const now = window.getBounds();
    popout.spot = {
      x: asked.x + now.x - built.x,
      y: asked.y + now.y - built.y,
      width: Math.max(minWidth, asked.width + resizedBy(now.width, built.width)),
      height: Math.max(minHeight, asked.height + resizedBy(now.height, built.height)),
    };
    lastBounds.set(kind, popout.spot);
  };
  window.on('move', rememberBounds);
  window.on('resize', rememberBounds);

  // Ctrl+W, the menu and the OS ask the page, which can hold the close with `beforeunload`
  // or be too busy to answer. The user asked, so the window goes either way.
  window.on('close', () => {
    setTimeout(() => destroyWindow(window), CLOSE_GRACE_MS);
  });

  // The page reopened a name whose window is still closing.
  const replaced = popouts.get(key);
  popouts.set(key, popout);
  window.on('closed', () => {
    suspended.delete(window);
    if (popouts.get(key) === popout) popouts.delete(key);
  });
  if (replaced) destroyWindow(replaced.window);

  // Opened from the shell, the pop-out takes the keyboard like any new window. Opened while the
  // shell is hidden to the tray or behind another app, it must not take the keyboard from there.
  // A modal that started after admission keeps it hidden until that modal ends.
  if (modalInFlight() !== null) suspended.add(window);
  else if (shellWindow()?.isFocused()) window.show();
  else window.showInactive();
  return contents;
}

/** Without the default menu there is no Reload or DevTools key, and no Ctrl+W either. */
function replaceMenu(window: BrowserWindow): void {
  window.removeMenu();
  window.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !input.control || input.key.toLowerCase() !== 'w') return;
    event.preventDefault();
    window.close();
  });
}

function clampTo(area: Rectangle, bounds: Rectangle): Rectangle {
  const width = Math.min(bounds.width, area.width);
  const height = Math.min(bounds.height, area.height);
  return {
    width,
    height,
    x: Math.min(Math.max(bounds.x, area.x), area.x + area.width - width),
    y: Math.min(Math.max(bounds.y, area.y), area.y + area.height - height),
  };
}

function overlaps(a: Rectangle, b: Rectangle): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/**
 * The remembered bounds, else the bottom right of the shell's display; always on a display,
 * and not exactly over another pop-out. A default spot that would cover another pop-out moves
 * to its left. One under the same key is being replaced, so the new window may take its place.
 */
function placeBounds(key: string, kind: PopoutKind): Rectangle {
  const remembered = lastBounds.get(kind);
  const near = remembered ?? shellWindow()?.getBounds();
  const area = (near ? screen.getDisplayMatching(near) : screen.getPrimaryDisplay()).workArea;
  const { width, height } = KINDS[kind];
  const taken = [...popouts]
    .filter(([liveKey, { window }]) => liveKey !== key && !window.isDestroyed())
    // Compared with what main asks for, so both sides are in the same terms.
    .map(([, { spot }]) => spot);
  let bounds = clampTo(
    area,
    remembered ?? {
      width,
      height,
      x: area.x + area.width - width - EDGE_MARGIN,
      y: area.y + area.height - height - EDGE_MARGIN,
    }
  );
  // The user chose a remembered spot, so only a default one gives way.
  const covered = remembered ? undefined : taken.find((other) => overlaps(other, bounds));
  if (covered) {
    bounds = clampTo(area, { ...bounds, x: covered.x - bounds.width - EDGE_MARGIN });
  }
  // Step away from the nearer edge, so the clamp cannot undo a step.
  const stepX = bounds.x > area.x + (area.width - bounds.width) / 2 ? -OVERLAP_STEP : OVERLAP_STEP;
  const stepY =
    bounds.y > area.y + (area.height - bounds.height) / 2 ? -OVERLAP_STEP : OVERLAP_STEP;
  const isTaken = (): boolean => taken.some((t) => t.x === bounds.x && t.y === bounds.y);
  for (let tries = taken.length; tries > 0 && isTaken(); tries -= 1) {
    bounds = clampTo(area, { ...bounds, x: bounds.x + stepX, y: bounds.y + stepY });
  }
  return bounds;
}

function hasExactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  return (
    Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key))
  );
}

/** Another connection's pop-out is the same as an absent one (invariant 3). */
function ownPopout(record: ConnectionRecord, id: string): Popout | null {
  const popout = popouts.get(`${record.connectionId}:${id}`);
  return popout && !popout.window.isDestroyed() ? popout : null;
}

/**
 * Electron cannot keep a window on top in a native Wayland session, and does not report it.
 * `--ozone-platform` picks the display backend; without it Electron follows the session type.
 */
function isNativeWayland(): boolean {
  if (process.platform !== 'linux') return false;
  const backend = app.commandLine.getSwitchValue('ozone-platform');
  if (backend === '' || backend === 'auto') return process.env.XDG_SESSION_TYPE === 'wayland';
  return backend === 'wayland';
}

/** `pip:setAlwaysOnTop`. True when applied, so a pin on native Wayland is refused. */
export function setCallPopoutAlwaysOnTop(sender: ConnectionRecord, payload: unknown): boolean {
  if (!hasExactKeys(payload, ['id', 'flag'])) return false;
  const { id, flag } = payload;
  if (!isPipId(id) || typeof flag !== 'boolean') return false;
  const popout = ownPopout(sender, id);
  if (!popout || (flag && isNativeWayland())) return false;
  popout.window.setAlwaysOnTop(flag);
  return true;
}

/**
 * `pip:return`. Show the shell on the sender's call. The channel is `app-global-mutate`, so
 * the registry admits only the connection in front: this never switches connections. Being
 * in front grants the app-global-mutate channels, and main cannot tell a click on Return from
 * any other input to a window whose content the page draws, so a background connection is
 * refused and the user selects it in the shell.
 */
export function returnToCall(sender: ConnectionRecord, payload: unknown): boolean {
  if (!hasExactKeys(payload, ['id']) || payload.id !== CALL_ID) return false;
  const shell = shellWindow();
  if (!ownPopout(sender, CALL_ID) || !shell) return false;
  if (shell.isMinimized()) shell.restore();
  shell.show();
  shell.focus();
  return true;
}

export function _resetCallPopoutsForTesting(): void {
  popouts.clear();
  suspended.clear();
  lastBounds.clear();
  deps = null;
}
