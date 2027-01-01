import React from 'react';
import { createPortal } from 'react-dom';
import { act, cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../src/renderer/components/Voice/voiceControlActions', () => ({
  toggleMute: vi.fn().mockResolvedValue(undefined),
  toggleDeafen: vi.fn().mockResolvedValue(undefined),
}));

import {
  PopoutButton,
  PopoutFrame,
  type PopoutLayout,
} from '../../../../src/renderer/components/Voice/PopoutFrame';
import {
  toggleDeafen,
  toggleMute,
} from '../../../../src/renderer/components/Voice/voiceControlActions';
import { keyboardShortcutService } from '../../../../src/renderer/services/system/keyboardShortcutService';
import { popoutWindows } from '../../../../src/renderer/services/voice/popoutWindows';
import { useKeyboardShortcutStore } from '../../../../src/renderer/stores/ui/keyboardShortcutStore';
import { deferred } from '../../../helpers/deferred';
import { resetAllStores } from '../../../helpers/store-helpers';

class ChildResizeObserver {
  static instances: ChildResizeObserver[] = [];
  observed: Element[] = [];
  disconnect = vi.fn();
  unobserve = vi.fn();
  constructor(readonly callback: () => void) {
    ChildResizeObserver.instances.push(this);
  }
  observe(el: Element): void {
    this.observed.push(el);
  }
}

type ChildWindow = Window & typeof globalThis;

let child: ChildWindow;
const originalElectron = globalThis.electron;
const setAlwaysOnTop = vi.fn();

function createChildWindow(): ChildWindow {
  const iframe = document.body.appendChild(document.createElement('iframe'));
  const win = iframe.contentWindow as ChildWindow;
  Object.defineProperty(win, 'ResizeObserver', { value: ChildResizeObserver, writable: true });
  Object.defineProperty(win, 'close', { value: vi.fn(), configurable: true });
  Object.defineProperty(win, 'focus', { value: vi.fn(), configurable: true });
  return win;
}

beforeEach(() => {
  resetAllStores();
  localStorage.clear();
  ChildResizeObserver.instances = [];
  setAlwaysOnTop.mockReset().mockResolvedValue(true);
  globalThis.electron = {
    ...originalElectron,
    pip: { setAlwaysOnTop, returnToCall: vi.fn().mockResolvedValue(true) },
  } as unknown as typeof globalThis.electron;
  vi.mocked(toggleMute).mockClear();
  vi.mocked(toggleDeafen).mockClear();
  child = createChildWindow();
});

afterEach(() => {
  cleanup();
  popoutWindows.closeAll();
  keyboardShortcutService.enable();
  globalThis.electron = originalElectron;
  localStorage.clear();
  document.querySelectorAll('iframe').forEach((frame) => frame.remove());
  vi.restoreAllMocks();
});

type FrameProps = Partial<React.ComponentProps<typeof PopoutFrame>>;

function renderFrame(props: FrameProps = {}) {
  const view = render(
    createPortal(
      <PopoutFrame id="call" kind="call" title="General" rootLabel="Call pop-out" {...props}>
        {props.children ?? (() => <p>stage content</p>)}
      </PopoutFrame>,
      child.document.body
    )
  );
  const screen = within(child.document.body);
  const root = child.document.querySelector('section') as HTMLElement;
  return { ...view, screen, root };
}

function setSize(el: Element, width: number, height: number): void {
  Object.defineProperty(el, 'clientWidth', { value: width, configurable: true });
  Object.defineProperty(el, 'clientHeight', { value: height, configurable: true });
}

function resize(): void {
  act(() => {
    for (const observer of ChildResizeObserver.instances) observer.callback();
  });
}

describe('PopoutButton', () => {
  const icon = <span>icon</span>;

  it('takes its accessible name and title from the label', () => {
    const { getByRole } = render(<PopoutButton label="Mute" icon={icon} onClick={vi.fn()} />);
    const button = getByRole('button', { name: 'Mute' });

    expect(button).toHaveAttribute('title', 'Mute');
    expect(button).toHaveAttribute('type', 'button');
  });

  it('keeps the label as the name when a separate title is given', () => {
    const { getByRole } = render(
      <PopoutButton label="Mute" title="Mute your microphone" icon={icon} onClick={vi.fn()} />
    );

    expect(getByRole('button', { name: 'Mute' })).toHaveAttribute('title', 'Mute your microphone');
  });

  it('calls onClick and carries no busy, disabled or pressed state by default', () => {
    const onClick = vi.fn();
    const { getByRole } = render(<PopoutButton label="Mute" icon={icon} onClick={onClick} />);
    const button = getByRole('button');

    fireEvent.click(button);
    fireEvent.click(button);

    expect(onClick).toHaveBeenCalledTimes(2);
    expect(button).not.toHaveAttribute('disabled');
    expect(button).not.toHaveAttribute('aria-disabled');
    expect(button).not.toHaveAttribute('aria-busy');
    expect(button).not.toHaveAttribute('aria-pressed');
  });

  it('marks a locked button with aria-disabled, never disabled, and blocks the click', () => {
    const onClick = vi.fn();
    const { getByRole } = render(
      <PopoutButton label="Mute" icon={icon} onClick={onClick} locked />
    );
    const button = getByRole('button');

    fireEvent.click(button);

    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toHaveAttribute('disabled');
    expect(button.querySelector('.popout-btn__lock')).not.toBeNull();
    expect(onClick).not.toHaveBeenCalled();
  });

  it.each([true, false])('maps pressed=%s to aria-pressed', (pressed) => {
    const { getByRole } = render(
      <PopoutButton label="Keep" icon={icon} onClick={vi.fn()} pressed={pressed} />
    );

    expect(getByRole('button')).toHaveAttribute('aria-pressed', String(pressed));
  });

  it('adds the on and danger styles only when asked', () => {
    const { getByRole } = render(
      <>
        <PopoutButton label="Styled" icon={icon} onClick={vi.fn()} on danger />
        <PopoutButton label="Plain" icon={icon} onClick={vi.fn()} />
      </>
    );

    expect(getByRole('button', { name: 'Styled' })).toHaveClass(
      'popout-btn',
      'popout-btn--on',
      'popout-btn--danger'
    );
    expect(getByRole('button', { name: 'Plain' }).className).toBe('popout-btn');
  });

  it('is busy and blocks clicks until the promise of the action settles', async () => {
    const work = deferred();
    const onClick = vi.fn(() => work.promise);
    const { getByRole } = render(<PopoutButton label="Return" icon={icon} onClick={onClick} />);
    const button = getByRole('button');

    fireEvent.click(button);
    fireEvent.click(button);

    expect(onClick).toHaveBeenCalledTimes(1);
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toHaveAttribute('disabled');

    await act(async () => work.resolve());

    expect(button).not.toHaveAttribute('aria-busy');
    expect(button).not.toHaveAttribute('aria-disabled');
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(2);
    await act(async () => {});
  });

  it.each([
    ['an Error', new Error('bridge down'), 'bridge down'],
    ['a non-Error value', 'nope', 'unknown_error'],
  ])('releases the button and logs when the action rejects with %s', async (_, reason, logged) => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const work = deferred();
    const onClick = vi.fn(() => work.promise);
    const { getByRole } = render(<PopoutButton label="Return" icon={icon} onClick={onClick} />);
    const button = getByRole('button');

    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-busy', 'true');

    await act(async () => work.reject(reason));

    expect(consoleError).toHaveBeenCalledWith('Pop-out control failed:', logged);
    expect(button).not.toHaveAttribute('aria-busy');
    expect(button).not.toHaveAttribute('aria-disabled');
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(2);
    await act(async () => {});
  });
});

describe('PopoutFrame', () => {
  describe('shell', () => {
    it('renders a labelled, programmatically focusable section and focuses it on mount', () => {
      const { screen, root } = renderFrame();

      expect(screen.getByRole('region', { name: 'Call pop-out' })).toBe(root);
      expect(root.tagName).toBe('SECTION');
      expect(root).toHaveAttribute('tabindex', '-1');
      expect(child.focus).toHaveBeenCalled();
      expect(child.document.activeElement).toBe(root);
    });

    it('shows the title, the header status, the stage content and the footer', () => {
      const { screen } = renderFrame({
        headerStatus: <span>encrypted</span>,
        footer: <footer>controls</footer>,
      });
      const header = within(child.document.querySelector('header') as HTMLElement);

      expect(header.getByText('General')).toHaveAttribute('title', 'General');
      expect(header.getByText('encrypted')).toBeInTheDocument();
      expect(screen.getByText('stage content')).toBeInTheDocument();
      expect(screen.getByText('controls')).toBeInTheDocument();
    });
  });

  describe('measured size', () => {
    it('observes the root and stage with the child window observer, not the main one', () => {
      // setup.ts defines it writable but not configurable, so assign rather than stubGlobal.
      const originalObserver = window.ResizeObserver;
      const mainObserver = vi.fn();
      window.ResizeObserver = mainObserver as unknown as typeof ResizeObserver;

      const { root } = renderFrame();
      window.ResizeObserver = originalObserver;

      expect(ChildResizeObserver.instances).toHaveLength(1);
      expect(ChildResizeObserver.instances[0].observed).toEqual([
        root,
        child.document.querySelector('.popout__area'),
      ]);
      expect(mainObserver).not.toHaveBeenCalled();
    });

    it.each([
      [319, 400, 'mini'],
      [500, 239, 'mini'],
      [320, 240, 'standard'],
      [559, 500, 'standard'],
      [700, 399, 'standard'],
      [560, 400, 'large'],
    ])('sets data-tier for a %i x %i window to %s', (width, height, tier) => {
      const layouts: PopoutLayout[] = [];
      const { root } = renderFrame({
        children: (layout) => {
          layouts.push(layout);
          return null;
        },
      });
      const stage = child.document.querySelector('.popout__area') as HTMLElement;
      setSize(root, width, height);
      setSize(stage, width - 10, height - 40);

      resize();

      expect(root).toHaveAttribute('data-tier', tier);
      expect(layouts.at(-1)).toEqual({ tier, width: width - 10, height: height - 40 });
    });

    it('measures on mount when the window is already laid out', () => {
      const proto = child.HTMLElement.prototype;
      Object.defineProperty(proto, 'clientWidth', { get: () => 300, configurable: true });
      Object.defineProperty(proto, 'clientHeight', { get: () => 200, configurable: true });

      const { root } = renderFrame();

      expect(root).toHaveAttribute('data-tier', 'mini');
    });

    it('keeps the last layout while the window reports no width', () => {
      const children = vi.fn((_layout: PopoutLayout) => null);
      const { root } = renderFrame({ children });

      expect(root).toHaveAttribute('data-tier', 'standard');
      expect(children).toHaveBeenLastCalledWith({ tier: 'standard', width: 0, height: 0 });

      setSize(root, 700, 500);
      resize();
      expect(root).toHaveAttribute('data-tier', 'large');

      setSize(root, 0, 0);
      resize();
      expect(root).toHaveAttribute('data-tier', 'large');
    });

    it('passes a new layout when only the stage size changes', () => {
      const children = vi.fn((_layout: PopoutLayout) => null);
      const { root } = renderFrame({ children });
      const stage = child.document.querySelector('.popout__area') as HTMLElement;
      setSize(root, 400, 300);
      setSize(stage, 390, 200);
      resize();

      setSize(stage, 390, 210);
      resize();
      expect(children).toHaveBeenLastCalledWith({ tier: 'standard', width: 390, height: 210 });

      setSize(stage, 380, 210);
      resize();
      expect(children).toHaveBeenLastCalledWith({ tier: 'standard', width: 380, height: 210 });
    });

    it('disconnects the observer on unmount', () => {
      const { unmount } = renderFrame();
      const [observer] = ChildResizeObserver.instances;
      expect(observer.disconnect).not.toHaveBeenCalled();

      unmount();

      expect(observer.disconnect).toHaveBeenCalledTimes(1);
    });
  });

  describe('header buttons', () => {
    function openEntry(): void {
      vi.spyOn(globalThis, 'open').mockReturnValue(child);
      popoutWindows.openCall(vi.fn());
    }

    it('follows the pinned state of the entry and toggles it in both directions', async () => {
      openEntry();
      const setPinned = vi.spyOn(popoutWindows, 'setPinned');
      const { screen } = renderFrame();
      const keep = screen.getByRole('button', { name: 'Keep on top' });
      expect(keep).toHaveAttribute('aria-pressed', 'true');

      await act(async () => {
        fireEvent.click(keep);
      });
      expect(setPinned).toHaveBeenLastCalledWith('call', false);
      expect(setAlwaysOnTop).toHaveBeenLastCalledWith('call', false);
      expect(keep).toHaveAttribute('aria-pressed', 'false');

      await act(async () => {
        fireEvent.click(keep);
      });
      expect(setPinned).toHaveBeenLastCalledWith('call', true);
      expect(keep).toHaveAttribute('aria-pressed', 'true');
    });

    it('stays pressed when the shell refuses to unpin', async () => {
      openEntry();
      setAlwaysOnTop.mockResolvedValue(false);
      const { screen } = renderFrame();
      const keep = screen.getByRole('button', { name: 'Keep on top' });

      await act(async () => {
        fireEvent.click(keep);
      });

      expect(setAlwaysOnTop).toHaveBeenCalledWith('call', false);
      expect(keep).toHaveAttribute('aria-pressed', 'true');
    });

    it('shows as off and locked, and says why, when main refuses the pin on open', async () => {
      setAlwaysOnTop.mockResolvedValue(false);
      openEntry();
      const { screen } = renderFrame();
      await act(async () => {});
      const keep = screen.getByRole('button', { name: 'Keep on top' });

      expect(keep).toHaveAttribute('aria-pressed', 'false');
      expect(keep).toHaveAttribute('aria-disabled', 'true');
      expect(keep).toHaveAttribute('title', "This desktop doesn't let apps keep a window on top.");

      setAlwaysOnTop.mockClear();
      fireEvent.click(keep);
      expect(setAlwaysOnTop).not.toHaveBeenCalled();
    });

    it('shows as pinned when there is no entry for the id', () => {
      const { screen } = renderFrame({ id: 'screen-nobody', kind: 'screen' });

      expect(screen.getByRole('button', { name: 'Keep on top' })).toHaveAttribute(
        'aria-pressed',
        'true'
      );
    });

    it('closes its own pop-out', () => {
      openEntry();
      const close = vi.spyOn(popoutWindows, 'close');
      const { screen } = renderFrame();

      fireEvent.click(screen.getByRole('button', { name: 'Close pop-out' }));

      expect(close).toHaveBeenCalledWith('call');
      expect(popoutWindows.getSnapshot()).toEqual([]);
      expect(child.close).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['call', 'Close pop-out. You stay in the call.'],
      ['screen', 'Close pop-out'],
    ] as const)('titles the close button of a %s pop-out', (kind, title) => {
      const { screen } = renderFrame({ kind });

      expect(screen.getByRole('button', { name: 'Close pop-out' })).toHaveAttribute('title', title);
    });

    it('offers Return to call when a handler is given and calls it', async () => {
      const onReturn = vi.fn().mockResolvedValue(undefined);
      const { screen } = renderFrame({ onReturn });

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Return to call' }));
      });

      expect(onReturn).toHaveBeenCalledTimes(1);
    });

    it('has no Return to call without a handler', () => {
      const { screen } = renderFrame({ kind: 'screen' });

      expect(screen.getByRole('button', { name: 'Close pop-out' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Return to call' })).toBeNull();
    });
  });

  describe('shortcuts', () => {
    const MUTE = { key: 'M', ctrlKey: true, shiftKey: true };
    const DEAFEN = { key: 'D', ctrlKey: true, shiftKey: true };

    /** False when the handler called preventDefault. */
    function press(target: Document | Element, init: KeyboardEventInit): boolean {
      return fireEvent.keyDown(target, init);
    }

    it.each([
      ['mute', MUTE, toggleMute, toggleDeafen],
      ['deafen', DEAFEN, toggleDeafen, toggleMute],
    ])('runs the %s action once for its combo', (_, init, expected, other) => {
      const { root } = renderFrame();

      const notPrevented = press(root, init);

      expect(expected).toHaveBeenCalledTimes(1);
      expect(other).not.toHaveBeenCalled();
      expect(notPrevented).toBe(false);
    });

    it('uses the configured combo, not the default one', () => {
      useKeyboardShortcutStore.setState((state) => ({
        shortcuts: state.shortcuts.map((s) =>
          s.id === 'toggle-mute' ? { ...s, combo: { key: 'u', alt: true } } : s
        ),
      }));
      renderFrame();

      press(child.document, MUTE);
      expect(toggleMute).not.toHaveBeenCalled();

      press(child.document, { key: 'u', altKey: true });
      expect(toggleMute).toHaveBeenCalledTimes(1);
    });

    it('ignores the combo of another registered shortcut', () => {
      const switcher = vi.fn();
      keyboardShortcutService.registerHandler('channel-switcher', switcher);
      renderFrame();

      const notPrevented = press(child.document, { key: 'k', ctrlKey: true });

      expect(notPrevented).toBe(true);
      expect(switcher).not.toHaveBeenCalled();
      expect(toggleMute).not.toHaveBeenCalled();
      expect(toggleDeafen).not.toHaveBeenCalled();
      press(child.document, MUTE);
      expect(toggleMute).toHaveBeenCalledTimes(1);
      keyboardShortcutService.unregisterHandler('channel-switcher');
    });

    it('ignores auto-repeat', () => {
      renderFrame();

      press(child.document, { ...MUTE, repeat: true });
      expect(toggleMute).not.toHaveBeenCalled();

      press(child.document, MUTE);
      expect(toggleMute).toHaveBeenCalledTimes(1);
    });

    it('does nothing while shortcuts are disabled', () => {
      renderFrame();
      keyboardShortcutService.disable();

      press(child.document, MUTE);
      expect(toggleMute).not.toHaveBeenCalled();

      keyboardShortcutService.enable();
      press(child.document, MUTE);
      expect(toggleMute).toHaveBeenCalledTimes(1);
    });

    it('does not listen on the main document', () => {
      renderFrame();

      press(document, MUTE);
      press(document.body, DEAFEN);
      expect(toggleMute).not.toHaveBeenCalled();
      expect(toggleDeafen).not.toHaveBeenCalled();

      press(child.document, MUTE);
      expect(toggleMute).toHaveBeenCalledTimes(1);
    });

    it('stops listening on unmount', () => {
      const { unmount } = renderFrame();
      press(child.document, MUTE);
      expect(toggleMute).toHaveBeenCalledTimes(1);

      unmount();
      press(child.document, MUTE);
      press(child.document, DEAFEN);

      expect(toggleMute).toHaveBeenCalledTimes(1);
      expect(toggleDeafen).not.toHaveBeenCalled();
    });
  });
});
