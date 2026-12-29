/**
 * PopoutHost renders each open pop-out's content into that window's own document. The
 * content components are stand-ins; the popoutWindows service is real and only
 * globalThis.open is faked.
 */
import { act, render, within } from '@testing-library/react';
import { StrictMode, useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PopoutHost from '@/renderer/components/Voice/PopoutHost';
import { popoutWindows } from '@/renderer/services/voice/popoutWindows';

const standIns = vi.hoisted(() => ({
  /** Ids whose content throws while rendering. */
  failing: new Set<string>(),
  onMount: vi.fn<(id: string) => void>(),
  onUnmount: vi.fn<(id: string) => void>(),
}));

function useLifecycle(id: string): void {
  useEffect(() => {
    standIns.onMount(id);
    return () => standIns.onUnmount(id);
  }, [id]);
}

vi.mock('@/renderer/components/Voice/CallPopout', () => ({
  CallPopout: ({ id }: { id: string }) => {
    useLifecycle(id);
    if (standIns.failing.has(id)) throw new Error(`render failed in ${id}`);
    return <div data-testid="call-standin" data-id={id} />;
  },
}));

vi.mock('@/renderer/components/Voice/StreamPopout', () => ({
  StreamPopout: ({ id, sharerUserId }: { id: string; sharerUserId: string }) => {
    useLifecycle(id);
    if (standIns.failing.has(id)) throw new Error(`render failed in ${id}`);
    return <div data-testid="stream-standin" data-id={id} data-sharer={sharerUserId} />;
  },
}));

interface FakeChild {
  win: Window;
  document: Document;
  closed: boolean;
  close: ReturnType<typeof vi.fn>;
}

let frames: HTMLIFrameElement[] = [];

/** A real jsdom window (an iframe's), with close() and closed under the test's control. */
function createChild(): FakeChild {
  const frame = document.createElement('iframe');
  document.body.appendChild(frame);
  frames.push(frame);
  const win = frame.contentWindow!;
  const child: FakeChild = {
    win,
    document: win.document,
    closed: false,
    close: vi.fn(() => {
      child.closed = true;
    }),
  };
  Object.defineProperty(win, 'closed', { configurable: true, get: () => child.closed });
  Object.defineProperty(win, 'close', { configurable: true, value: child.close });
  return child;
}

/** Every window handed out by globalThis.open, keyed by window name. */
let children: Map<string, FakeChild>;
const onRefused = vi.fn();

function childFor(id: string): FakeChild {
  const child = children.get(`concord-pip:${id}`);
  if (!child) throw new Error(`no window was opened for ${id}`);
  return child;
}

function inChild(id: string) {
  return within(childFor(id).document.body);
}

function openCall(): void {
  act(() => popoutWindows.openCall(onRefused));
}

function openScreen(userId: string): void {
  act(() => popoutWindows.openScreen(userId, onRefused));
}

const openIds = () => popoutWindows.getSnapshot().map((entry) => entry.id);

beforeEach(() => {
  localStorage.clear();
  children = new Map();
  standIns.failing.clear();
  vi.spyOn(globalThis, 'open').mockImplementation((_url, name) => {
    const child = createChild();
    children.set(String(name), child);
    return child.win;
  });
});

afterEach(() => {
  act(() => popoutWindows.closeAll());
  for (const frame of frames) frame.remove();
  frames = [];
  localStorage.clear();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('PopoutHost', () => {
  it('renders nothing into the main document while no pop-out is open', () => {
    const { container } = render(<PopoutHost />);

    expect(container).toBeEmptyDOMElement();
    expect(document.body.children).toHaveLength(1);
    expect(standIns.onMount).not.toHaveBeenCalled();
  });

  it("renders the call content in the child window's body, with the entry id", () => {
    const { container } = render(<PopoutHost />);

    openCall();

    expect(inChild('call').getByTestId('call-standin')).toHaveAttribute('data-id', 'call');
    expect(inChild('call').queryByTestId('stream-standin')).not.toBeInTheDocument();
    expect(within(document.body).queryByTestId('call-standin')).not.toBeInTheDocument();
    expect(container).toBeEmptyDOMElement();
  });

  it("renders a sharer's screen content in its own window, with the id and sharer", () => {
    render(<PopoutHost />);

    openScreen('u1');

    const stream = inChild('screen-u1').getByTestId('stream-standin');
    expect(stream).toHaveAttribute('data-id', 'screen-u1');
    expect(stream).toHaveAttribute('data-sharer', 'u1');
    expect(inChild('screen-u1').queryByTestId('call-standin')).not.toBeInTheDocument();
    expect(within(document.body).queryByTestId('stream-standin')).not.toBeInTheDocument();
  });

  it('renders two pop-outs into their two separate documents at once', () => {
    render(<PopoutHost />);

    openCall();
    openScreen('u1');

    expect(childFor('call').document).not.toBe(childFor('screen-u1').document);
    expect(inChild('call').getByTestId('call-standin')).toBeInTheDocument();
    expect(inChild('call').queryByTestId('stream-standin')).not.toBeInTheDocument();
    expect(inChild('screen-u1').getByTestId('stream-standin')).toBeInTheDocument();
    expect(inChild('screen-u1').queryByTestId('call-standin')).not.toBeInTheDocument();
  });

  it('shows a pop-out opened after mount without remounting what is already open', () => {
    render(<PopoutHost />);
    openCall();
    const callNode = inChild('call').getByTestId('call-standin');

    openScreen('u1');

    expect(inChild('screen-u1').getByTestId('stream-standin')).toBeInTheDocument();
    expect(inChild('call').getByTestId('call-standin')).toBe(callNode);
    expect(standIns.onMount.mock.calls).toEqual([['call'], ['screen-u1']]);
    expect(standIns.onUnmount).not.toHaveBeenCalled();
  });

  it('shows a pop-out that was already open when the host mounted', () => {
    popoutWindows.openCall(onRefused);

    render(<PopoutHost />);

    expect(inChild('call').getByTestId('call-standin')).toBeInTheDocument();
  });

  it('removes only the content of the pop-out that was closed', () => {
    render(<PopoutHost />);
    openCall();
    openScreen('u1');
    const streamNode = inChild('screen-u1').getByTestId('stream-standin');

    act(() => popoutWindows.close('call'));

    expect(inChild('call').queryByTestId('call-standin')).not.toBeInTheDocument();
    expect(inChild('screen-u1').getByTestId('stream-standin')).toBe(streamNode);
    expect(standIns.onUnmount.mock.calls).toEqual([['call']]);
  });

  it('stops rendering into a window that reports closed without a pagehide', () => {
    render(<PopoutHost />);
    openCall();
    expect(inChild('call').getByTestId('call-standin')).toBeInTheDocument();

    childFor('call').closed = true;
    // Any change to the list makes the host look at its windows again.
    openScreen('u1');

    expect(inChild('call').queryByTestId('call-standin')).not.toBeInTheDocument();
    expect(inChild('screen-u1').getByTestId('stream-standin')).toBeInTheDocument();
  });

  it.each([
    { broken: 'screen-u1', healthy: 'call', healthyTestId: 'call-standin' },
    { broken: 'call', healthy: 'screen-u1', healthyTestId: 'stream-standin' },
  ])(
    'closes only the $broken window when its content fails to render',
    ({ broken, healthy, healthyTestId }) => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const open = (id: string) => (id === 'call' ? openCall() : openScreen('u1'));
      render(<PopoutHost />);
      open(healthy);
      const healthyNode = inChild(healthy).getByTestId(healthyTestId);
      standIns.failing.add(broken);

      open(broken);

      expect(errorSpy).toHaveBeenCalledWith(
        'ErrorBoundary caught:',
        `render failed in ${broken}`,
        expect.any(String)
      );
      expect(openIds()).toEqual([healthy]);
      expect(childFor(broken).close).toHaveBeenCalledTimes(1);
      expect(childFor(broken).document.body).toBeEmptyDOMElement();
      expect(childFor(healthy).close).not.toHaveBeenCalled();
      expect(inChild(healthy).getByTestId(healthyTestId)).toBe(healthyNode);

      // The host still works, and opening the failed pop-out again starts clean.
      standIns.failing.clear();
      const failedWindow = childFor(broken);
      open(broken);

      expect(childFor(broken)).not.toBe(failedWindow);
      expect(openIds()).toEqual([healthy, broken]);
      expect(childFor(broken).document.body).not.toBeEmptyDOMElement();
    }
  );

  // The host is mounted for the whole call, so a pop-out is opened after the replay is set up.
  it('keeps one open pop-out, and opens no second one, under StrictMode', () => {
    render(
      <StrictMode>
        <PopoutHost />
      </StrictMode>
    );

    openCall();

    // Control: StrictMode really replayed effects here (mount, unmount, mount).
    expect(standIns.onMount.mock.calls).toEqual([['call'], ['call']]);
    expect(standIns.onUnmount.mock.calls).toEqual([['call']]);
    expect(globalThis.open).toHaveBeenCalledTimes(1);
    expect(openIds()).toEqual(['call']);
    expect(childFor('call').close).not.toHaveBeenCalled();
    expect(inChild('call').getAllByTestId('call-standin')).toHaveLength(1);
  });

  it('closes every pop-out when it unmounts', () => {
    const { unmount } = render(<PopoutHost />);
    openCall();
    openScreen('u1');
    openScreen('u2');
    expect(openIds()).toEqual(['call', 'screen-u1', 'screen-u2']);
    for (const child of children.values()) expect(child.close).not.toHaveBeenCalled();

    act(() => unmount());

    expect(openIds()).toEqual([]);
    expect(children.size).toBe(3);
    for (const child of children.values()) {
      expect(child.close).toHaveBeenCalledTimes(1);
      expect(child.document.body).toBeEmptyDOMElement();
    }
  });
});
