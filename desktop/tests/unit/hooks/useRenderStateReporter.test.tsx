import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor, cleanup } from '@testing-library/react';

const setRemoteVideoRenderState = vi.fn();
const removeRemoteVideoTile = vi.fn();
vi.mock('../../../src/renderer/services/voice/voiceService', () => ({
  voiceService: { setRemoteVideoRenderState, removeRemoteVideoTile },
}));

// Capture the IntersectionObserver callback so the test can drive intersection.
let ioCallback: ((entries: Array<{ isIntersecting: boolean }>) => void) | null = null;
let ioBuilt = 0;
class CaptureIO {
  constructor(cb: (e: Array<{ isIntersecting: boolean }>) => void) {
    ioBuilt += 1;
    ioCallback = cb;
  }
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
}

// Capture the ResizeObserver callback so the test can drive size-only changes.
let roCallback: (() => void) | null = null;
const roDisconnect = vi.fn();
class CaptureRO {
  constructor(cb: () => void) {
    roCallback = cb;
  }
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = roDisconnect;
}

import { useRenderStateReporter } from '../../../src/renderer/hooks/voice/useRenderStateReporter';

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}

async function mountReporter(source: 'camera' | 'screen') {
  const el = document.createElement('div');
  const elementRef = { current: el as HTMLElement | null };
  renderHook(() =>
    useRenderStateReporter({
      userId: 'u',
      tileId: 't',
      source,
      elementRef,
      role: 'focus',
      enabled: true,
    })
  );
  // Drive intersection until the lazy voiceService import resolves and a report lands.
  await waitFor(() => {
    ioCallback?.([{ isIntersecting: true }]);
    expect(setRemoteVideoRenderState).toHaveBeenCalled();
  });
}

describe('useRenderStateReporter (#1924 window-hide demand)', () => {
  beforeEach(() => {
    setRemoteVideoRenderState.mockClear();
    removeRemoteVideoTile.mockClear();
    ioCallback = null;
    roCallback = null;
    roDisconnect.mockClear();
    (window as unknown as { IntersectionObserver: unknown }).IntersectionObserver = CaptureIO;
    (window as unknown as { ResizeObserver: unknown }).ResizeObserver = CaptureRO;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      width: 640,
      height: 360,
      top: 0,
      left: 0,
      right: 640,
      bottom: 360,
      toJSON: () => ({}),
    } as DOMRect);
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    setVisibility('visible');
  });

  it('screen tile reports visible:false when the window is hidden (no stale gate demand)', async () => {
    await mountReporter('screen');
    expect(setRemoteVideoRenderState).toHaveBeenLastCalledWith(
      'u',
      't',
      expect.objectContaining({ visible: true, focusedWindow: true }),
      'screen'
    );

    setRemoteVideoRenderState.mockClear();
    setVisibility('hidden');

    expect(setRemoteVideoRenderState).toHaveBeenLastCalledWith(
      'u',
      't',
      expect.objectContaining({ visible: false, focusedWindow: false }),
      'screen'
    );
  });

  it('camera tile stays visible:true when intersecting even if the window hides (unchanged)', async () => {
    await mountReporter('camera');
    setRemoteVideoRenderState.mockClear();
    setVisibility('hidden');

    expect(setRemoteVideoRenderState).toHaveBeenLastCalledWith(
      'u',
      't',
      expect.objectContaining({ visible: true, focusedWindow: false }),
      'camera'
    );
  });

  it('screen tile restores visible:true when the window is shown again', async () => {
    await mountReporter('screen');
    setVisibility('hidden');
    setRemoteVideoRenderState.mockClear();

    setVisibility('visible');

    expect(setRemoteVideoRenderState).toHaveBeenLastCalledWith(
      'u',
      't',
      expect.objectContaining({ visible: true, focusedWindow: true }),
      'screen'
    );
  });

  const mockRect = (width: number, height: number) =>
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      width,
      height,
      top: 0,
      left: 0,
      right: width,
      bottom: height,
      toJSON: () => ({}),
    } as DOMRect);

  it('re-reports demand on a ResizeObserver size-only change (splitter drag / window resize) (#1924 review)', async () => {
    await mountReporter('screen');
    expect(roCallback).toBeTypeOf('function');
    setRemoteVideoRenderState.mockClear();

    // Same visibility/intersection, new rendered box — only the ResizeObserver fires.
    mockRect(320, 180);
    roCallback?.();

    expect(setRemoteVideoRenderState).toHaveBeenLastCalledWith(
      'u',
      't',
      expect.objectContaining({ cssWidth: 320, cssHeight: 180 }),
      'screen'
    );
  });

  it('skips a ResizeObserver fire for a not-yet-laid-out (<1px) box', async () => {
    await mountReporter('screen');
    setRemoteVideoRenderState.mockClear();

    mockRect(0, 0);
    roCallback?.();

    expect(setRemoteVideoRenderState).not.toHaveBeenCalled();
  });

  it('disconnects the ResizeObserver on unmount', async () => {
    const el = document.createElement('div');
    const elementRef = { current: el as HTMLElement | null };
    const { unmount } = renderHook(() =>
      useRenderStateReporter({
        userId: 'u',
        tileId: 't',
        source: 'screen',
        elementRef,
        role: 'focus',
        enabled: true,
      })
    );
    await waitFor(() => {
      ioCallback?.([{ isIntersecting: true }]);
      expect(setRemoteVideoRenderState).toHaveBeenCalled();
    });
    roDisconnect.mockClear();

    unmount();

    expect(roDisconnect).toHaveBeenCalled();
  });
});

describe('useRenderStateReporter on an element in another document (pop-out)', () => {
  /** One window's observer constructors, recording every instance they build. */
  function makeObservers() {
    const io: Array<{
      emit: (isIntersecting: boolean) => void;
      observe: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
    }> = [];
    const ro: Array<{
      emit: () => void;
      observe: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
    }> = [];
    class IO {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
      constructor(cb: (e: Array<{ isIntersecting: boolean }>) => void) {
        io.push({
          emit: (isIntersecting) => cb([{ isIntersecting }]),
          observe: this.observe,
          disconnect: this.disconnect,
        });
      }
    }
    class RO {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
      constructor(cb: () => void) {
        ro.push({ emit: cb, observe: this.observe, disconnect: this.disconnect });
      }
    }
    return { IO, RO, io, ro };
  }

  type Observers = ReturnType<typeof makeObservers>;

  let main: Observers;
  let popout: Observers;
  let iframe: HTMLIFrameElement;
  let frameDoc: Document;
  let mainState: DocumentVisibilityState;
  let frameState: DocumentVisibilityState;

  function install(target: Window, observers: Observers) {
    Object.assign(target, {
      IntersectionObserver: observers.IO,
      ResizeObserver: observers.RO,
    });
  }

  function setState(doc: Document, state: DocumentVisibilityState) {
    if (doc === document) mainState = state;
    else frameState = state;
    doc.dispatchEvent(new Event('visibilitychange'));
  }

  beforeEach(() => {
    setRemoteVideoRenderState.mockClear();
    removeRemoteVideoTile.mockClear();
    main = makeObservers();
    popout = makeObservers();
    iframe = document.createElement('iframe');
    document.body.appendChild(iframe);
    frameDoc = iframe.contentDocument!;
    mainState = 'visible';
    frameState = 'visible';
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => mainState,
    });
    Object.defineProperty(frameDoc, 'visibilityState', {
      configurable: true,
      get: () => frameState,
    });
    install(window, main);
    install(iframe.contentWindow!, popout);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    iframe.remove();
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  });

  async function mountIn(doc: Document, source: 'camera' | 'screen', observers: Observers) {
    const el = doc.createElement('div');
    doc.body.appendChild(el);
    el.getBoundingClientRect = () => ({ width: 320, height: 180 }) as DOMRect;
    const elementRef = { current: el as HTMLElement | null };
    const view = renderHook(() =>
      useRenderStateReporter({
        userId: 'user-a',
        tileId: 'tile-a',
        source,
        elementRef,
        role: 'focus',
        enabled: true,
      })
    );
    // Observation starts once the lazy voiceService import resolves.
    await waitFor(() => expect(observers.io[0]?.observe).toHaveBeenCalledWith(el));
    observers.io[0].emit(true);
    return { el, ...view };
  }

  const lastReport = () => setRemoteVideoRenderState.mock.lastCall?.[2];

  it('takes both observers from the element window, not the main one', async () => {
    const { el } = await mountIn(frameDoc, 'camera', popout);

    expect(popout.io).toHaveLength(1);
    expect(popout.ro).toHaveLength(1);
    expect(popout.ro[0].observe).toHaveBeenCalledWith(el);
    expect(main.io).toHaveLength(0);
    expect(main.ro).toHaveLength(0);

    setRemoteVideoRenderState.mockClear();
    popout.ro[0].emit();
    expect(setRemoteVideoRenderState).toHaveBeenCalledTimes(1);
  });

  it('uses the main window observers for an element in the main document', async () => {
    const { el } = await mountIn(document, 'camera', main);

    expect(main.io).toHaveLength(1);
    expect(main.ro).toHaveLength(1);
    expect(main.ro[0].observe).toHaveBeenCalledWith(el);
    expect(popout.io).toHaveLength(0);
    expect(popout.ro).toHaveLength(0);
  });

  it('falls back to the global observers when the element window has none', async () => {
    Object.assign(iframe.contentWindow!, {
      IntersectionObserver: undefined,
      ResizeObserver: undefined,
    });

    const { el } = await mountIn(frameDoc, 'camera', main);

    expect(main.ro[0].observe).toHaveBeenCalledWith(el);
  });

  it.each<['camera' | 'screen']>([['camera'], ['screen']])(
    '%s: reads the element document as visible while the main document is hidden',
    async (source) => {
      mainState = 'hidden';

      await mountIn(frameDoc, source, popout);

      expect(lastReport()).toMatchObject({ visible: true, focusedWindow: true });
    }
  );

  it.each<['camera' | 'screen', boolean]>([
    ['camera', true],
    ['screen', false],
  ])(
    '%s: reads a hidden element document while the main one is visible (visible %s)',
    async (source, visible) => {
      frameState = 'hidden';

      await mountIn(frameDoc, source, popout);

      expect(lastReport()).toMatchObject({ visible, focusedWindow: false });
    }
  );

  it('reports again when the element document hides and shows', async () => {
    await mountIn(frameDoc, 'screen', popout);
    setRemoteVideoRenderState.mockClear();

    setState(frameDoc, 'hidden');
    expect(setRemoteVideoRenderState).toHaveBeenCalledTimes(1);
    expect(lastReport()).toMatchObject({ visible: false, focusedWindow: false });

    setState(frameDoc, 'visible');
    expect(setRemoteVideoRenderState).toHaveBeenCalledTimes(2);
    expect(lastReport()).toMatchObject({ visible: true, focusedWindow: true });
  });

  it('ignores visibilitychange on the main document', async () => {
    await mountIn(frameDoc, 'screen', popout);
    setRemoteVideoRenderState.mockClear();

    setState(document, 'hidden');
    setState(document, 'visible');

    expect(setRemoteVideoRenderState).not.toHaveBeenCalled();
  });

  it('removes its listener and observers from the element window on unmount', async () => {
    const added = vi.spyOn(frameDoc, 'addEventListener');
    const removed = vi.spyOn(frameDoc, 'removeEventListener');
    const { unmount } = await mountIn(frameDoc, 'camera', popout);
    const listener = added.mock.calls.find(([type]) => type === 'visibilitychange')?.[1];
    expect(listener).toBeTypeOf('function');
    expect(popout.io[0].disconnect).not.toHaveBeenCalled();
    expect(popout.ro[0].disconnect).not.toHaveBeenCalled();

    unmount();

    expect(removed).toHaveBeenCalledWith('visibilitychange', listener);
    expect(popout.io[0].disconnect).toHaveBeenCalled();
    expect(popout.ro[0].disconnect).toHaveBeenCalled();
    expect(removeRemoteVideoTile).toHaveBeenCalledWith('user-a', 'tile-a', 'camera');
  });
});

describe('useRenderStateReporter option changes', () => {
  const initialProps = {
    userId: 'u',
    tileId: 't',
    source: 'camera' as 'camera' | 'screen',
    role: 'grid' as 'grid' | 'thumbnail' | 'focus',
    enabled: true,
  };

  beforeEach(() => {
    setRemoteVideoRenderState.mockClear();
    removeRemoteVideoTile.mockClear();
    ioCallback = null;
    ioBuilt = 0;
    Object.assign(window, { IntersectionObserver: CaptureIO, ResizeObserver: CaptureRO });
  });

  afterEach(() => {
    cleanup();
  });

  async function mount() {
    const elementRef = { current: document.createElement('div') as HTMLElement | null };
    const view = renderHook((props) => useRenderStateReporter({ ...props, elementRef }), {
      initialProps,
    });
    await waitFor(() => {
      ioCallback?.([{ isIntersecting: true }]);
      expect(setRemoteVideoRenderState).toHaveBeenCalled();
    });
    setRemoteVideoRenderState.mockClear();
    return view;
  }

  it('reports a new role in place, without deregistering or observing again', async () => {
    const { rerender } = await mount();

    rerender({ ...initialProps, role: 'thumbnail' });

    expect(setRemoteVideoRenderState).toHaveBeenCalledExactlyOnceWith(
      'u',
      't',
      expect.objectContaining({ visible: true, role: 'thumbnail' }),
      'camera'
    );
    expect(removeRemoteVideoTile).not.toHaveBeenCalled();
    expect(ioBuilt).toBe(1);
  });

  it('reports no role change before the observer answers, then reports the observed value', async () => {
    const observe = vi.fn();
    const answers: Array<(entries: Array<{ isIntersecting: boolean }>) => void> = [];
    Object.assign(window, {
      IntersectionObserver: class {
        observe = observe;
        unobserve = vi.fn();
        disconnect = vi.fn();
        constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) {
          answers.push(cb);
        }
      },
    });
    const elementRef = { current: document.createElement('div') as HTMLElement | null };
    const { rerender } = renderHook((props) => useRenderStateReporter({ ...props, elementRef }), {
      initialProps,
    });
    // Observing starts once the service import settled, so only the answer is missing.
    await waitFor(() => expect(observe).toHaveBeenCalledTimes(1));

    rerender({ ...initialProps, role: 'thumbnail' });
    expect(setRemoteVideoRenderState).not.toHaveBeenCalled();

    // The first answer still reports, with the role taken meanwhile.
    answers[0]([{ isIntersecting: true }]);
    expect(setRemoteVideoRenderState).toHaveBeenCalledExactlyOnceWith(
      'u',
      't',
      expect.objectContaining({ visible: true, role: 'thumbnail' }),
      'camera'
    );

    // Control: an answered observer lets a role change report, with the observed value.
    setRemoteVideoRenderState.mockClear();
    rerender({ ...initialProps, role: 'focus' });
    expect(setRemoteVideoRenderState).toHaveBeenCalledExactlyOnceWith(
      'u',
      't',
      expect.objectContaining({ visible: true, role: 'focus' }),
      'camera'
    );
  });

  it.each<[string, Partial<typeof initialProps>]>([
    ['userId', { userId: 'u2' }],
    ['tileId', { tileId: 't2' }],
    ['source', { source: 'screen' }],
    ['enabled', { enabled: false }],
  ])('deregisters the old tile when %s changes', async (_name, patch) => {
    const { rerender } = await mount();

    rerender({ ...initialProps, ...patch });

    expect(removeRemoteVideoTile).toHaveBeenCalledExactlyOnceWith('u', 't', 'camera');
  });

  it('reports nothing for a role change after the tile was disposed', async () => {
    const { rerender } = await mount();
    rerender({ ...initialProps, enabled: false });

    rerender({ ...initialProps, enabled: false, role: 'thumbnail' });

    expect(setRemoteVideoRenderState).not.toHaveBeenCalled();
  });

  // React runs no effect after unmount, so the disposed case above is the role-triggered one.
  it('reports nothing for late observer or visibility callbacks after unmount', async () => {
    const { unmount } = await mount();
    unmount();

    ioCallback?.([{ isIntersecting: true }]);
    roCallback?.();
    document.dispatchEvent(new Event('visibilitychange'));

    expect(setRemoteVideoRenderState).not.toHaveBeenCalled();
  });
});

// Last in the file: these replace the voice service module.
describe('useRenderStateReporter when the voice service cannot be imported', () => {
  const servicePath = '../../../src/renderer/services/voice/voiceService';
  const warning = 'Voice render-state reporter unavailable:';

  beforeEach(() => {
    vi.resetModules();
    Object.assign(window, { IntersectionObserver: CaptureIO, ResizeObserver: CaptureRO });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.doMock(servicePath, () => ({
      voiceService: { setRemoteVideoRenderState, removeRemoteVideoTile },
    }));
    vi.resetModules();
  });

  async function mountWithFailingImport(gate: Promise<void>) {
    vi.doMock(servicePath, async () => {
      await gate;
      throw new Error('chunk load failed');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const elementRef = { current: document.createElement('div') as HTMLElement | null };
    const view = renderHook(() =>
      useRenderStateReporter({
        userId: 'u',
        tileId: 't',
        source: 'camera',
        elementRef,
        role: 'grid',
        enabled: true,
      })
    );
    return { warn, ...view };
  }

  it('warns once while the tile is mounted', async () => {
    const { warn } = await mountWithFailingImport(Promise.resolve());

    await waitFor(() => expect(warn).toHaveBeenCalled());
    await vi.dynamicImportSettled();

    // The test runner wraps the factory's error, so only the message type is fixed.
    expect(warn).toHaveBeenCalledExactlyOnceWith(warning, expect.any(String));
  });

  it('logs nothing when the tile unmounted before the import settled', async () => {
    let release!: () => void;
    const gate = new Promise<void>((done) => {
      release = done;
    });
    const { warn, unmount } = await mountWithFailingImport(gate);
    unmount();

    release();
    // Queued after the hook's own import, so the hook's handler has run by the time this rejects.
    await expect(import('../../../src/renderer/services/voice/voiceService')).rejects.toThrow();
    await vi.dynamicImportSettled();

    expect(warn).not.toHaveBeenCalled();
  });
});
