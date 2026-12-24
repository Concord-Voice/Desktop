import React from 'react';
import { createPortal } from 'react-dom';
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { render, act, cleanup, within, fireEvent } from '@testing-library/react';
import { StreamPopout } from '../../../../src/renderer/components/Voice/StreamPopout';
import { popoutWindows } from '../../../../src/renderer/services/voice/popoutWindows';
import {
  useVoiceStore,
  type ActiveScreenShare,
  type VoiceParticipant,
} from '../../../../src/renderer/stores/voice/voiceStore';
import { resetAllStores } from '../../../helpers/store-helpers';

// Demand reporting has its own suite; here it would only load the voice service.
vi.mock('../../../../src/renderer/hooks/voice/useRenderStateReporter', () => ({
  useRenderStateReporter: vi.fn(),
}));

const ID = 'screen-peer';
const PAUSED = 'Screen share paused';
const stream = { id: 'peer-screen' } as unknown as MediaStream;
const otherStream = { id: 'other-screen' } as unknown as MediaStream;

function participant(over: Partial<VoiceParticipant> = {}): VoiceParticipant {
  return {
    userId: 'peer',
    username: 'robin_u',
    displayName: 'Robin',
    isMuted: false,
    isDeafened: false,
    serverMuted: false,
    serverDeafened: false,
    isVideoOn: false,
    isScreenSharing: true,
    isSpeaking: false,
    screenStream: stream,
    ...over,
  };
}

function share(over: Partial<ActiveScreenShare> = {}): Record<string, ActiveScreenShare> {
  return {
    'scr-1': { producerId: 'scr-1', userId: 'peer', username: 'robin_u', isLocal: false, ...over },
  };
}

type VoiceState = Partial<ReturnType<typeof useVoiceStore.getState>>;

function setVoice(state: VoiceState) {
  act(() => useVoiceStore.setState(state));
}

/** A live share from `peer` that you are tuned in to. */
function watching(over: VoiceState = {}) {
  setVoice({
    connectionState: 'connected',
    participants: {
      other: participant({ userId: 'other', displayName: 'Sam', screenStream: otherStream }),
      peer: participant(),
    },
    activeScreenShares: share(),
    tunedInScreenShares: { 'scr-1': 'consumer-1' },
    ...over,
  });
}

/** A second window whose timers run only when the test advances them. */
function makeChild() {
  const frame = document.createElement('iframe');
  document.body.appendChild(frame);
  const win = frame.contentWindow as Window & typeof globalThis;

  let now = 0;
  let nextId = 1;
  const pending = new Map<number, { due: number; run: () => void }>();
  const setTimer = vi.fn((run: () => void, ms = 0) => {
    const id = nextId++;
    pending.set(id, { due: now + ms, run });
    return id;
  });
  const clearTimer = vi.fn((id: number) => {
    pending.delete(id);
  });
  class ChildResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  Object.defineProperties(win, {
    setTimeout: { configurable: true, value: setTimer },
    clearTimeout: { configurable: true, value: clearTimer },
    ResizeObserver: { configurable: true, value: ChildResizeObserver },
    focus: { configurable: true, value: vi.fn() },
  });
  vi.spyOn(win.HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);

  const advance = (ms: number) => {
    now += ms;
    act(() => {
      for (const [id, timer] of pending) {
        if (timer.due > now) continue;
        pending.delete(id);
        timer.run();
      }
    });
  };

  return { frame, win, doc: win.document, setTimer, clearTimer, advance };
}

describe('StreamPopout', () => {
  let child: ReturnType<typeof makeChild>;
  let close: MockInstance<(id: string) => void>;
  let mainSetTimeout: MockInstance;

  beforeEach(() => {
    resetAllStores();
    child = makeChild();
    close = vi.spyOn(popoutWindows, 'close').mockImplementation(() => {});
    mainSetTimeout = vi.spyOn(globalThis, 'setTimeout');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanup(); // unmount the portal before its window goes away
    child.frame.remove();
  });

  function open() {
    const result = render(
      <>{createPortal(<StreamPopout id={ID} sharerUserId="peer" />, child.doc.body)}</>
    );
    return { ...result, view: within(child.doc.body) };
  }

  const childVideo = () => child.doc.querySelector('video');

  /** The 5000 ms timers started on each window. */
  const mainCloseTimers = () => mainSetTimeout.mock.calls.filter((call) => call[1] === 5000);
  const childCloseTimers = () => child.setTimer.mock.calls.filter((call) => call[1] === 5000);

  describe('a live watched share', () => {
    it("renders the sharer's screen stream in the pop-out document", () => {
      watching();
      const { view } = open();

      const video = view.getByLabelText<HTMLVideoElement>("Robin's screen", { selector: 'video' });
      expect(video.srcObject).toBe(stream);
      expect(video.muted).toBe(true);
      expect(document.querySelector('video')).toBeNull(); // nothing in the main document
      expect(view.queryByText(PAUSED)).toBeNull();
      expect(view.queryByText("Waiting for Robin's screen")).toBeNull();
      expect(childCloseTimers()).toHaveLength(0);
      expect(close).not.toHaveBeenCalled();
    });

    it('follows the paused flag of the share and re-attaches on resume', () => {
      watching({ activeScreenShares: share({ paused: true }) });
      const { view } = open();
      expect(view.getByText(PAUSED)).toBeInTheDocument();
      expect(childVideo()).toBeNull();

      setVoice({ activeScreenShares: share({ paused: false }) });

      expect(view.queryByText(PAUSED)).toBeNull();
      expect(childVideo()?.srcObject).toBe(stream);
    });

    it('labels the title and the root with the display name', () => {
      watching();
      const { view } = open();

      expect(view.getByRole('region', { name: "Screen pop-out, Robin's screen" })).toHaveClass(
        'popout--screen'
      );
      expect(view.getByTitle("Robin's screen")).toHaveTextContent("Robin's screen");
    });

    it.each([
      ['the username when there is no display name', { displayName: undefined }, 'robin_u'],
      ["'Unknown' when there is neither", { displayName: undefined, username: '' }, 'Unknown'],
    ])('falls back to %s', (_case, over, name) => {
      watching({ participants: { peer: participant(over) } });
      const { view } = open();

      expect(
        view.getByRole('region', { name: `Screen pop-out, ${name}'s screen` })
      ).toBeInTheDocument();
      expect(view.getByTitle(`${name}'s screen`)).toBeInTheDocument();
      expect(view.getByLabelText(`${name}'s screen`, { selector: 'video' })).toBeInTheDocument();
    });

    it('closes itself from the header button', () => {
      watching();
      const { view } = open();

      fireEvent.click(view.getByRole('button', { name: 'Close pop-out' }));

      expect(close).toHaveBeenCalledExactlyOnceWith(ID);
    });
  });

  describe('the sharer leaving the call', () => {
    it('closes the pop-out at once', () => {
      watching();
      open();
      expect(close).not.toHaveBeenCalled();

      setVoice({ participants: {} });

      expect(close).toHaveBeenCalledExactlyOnceWith(ID);
    });

    it("names an absent sharer 'Unknown'", () => {
      watching({ participants: {} });
      const { view } = open();

      expect(view.getByTitle("Unknown's screen")).toBeInTheDocument();
      expect(close).toHaveBeenCalledWith(ID);
    });
  });

  describe('waiting for a missing share', () => {
    it("closes after 5000 ms on the pop-out window's timer, not before", () => {
      watching();
      const { view } = open();

      setVoice({ activeScreenShares: {} });

      expect(view.getByText("Waiting for Robin's screen")).toBeInTheDocument();
      expect(childVideo()).toBeNull();
      expect(childCloseTimers()).toHaveLength(1);
      expect(mainCloseTimers()).toHaveLength(0);
      child.advance(4999);
      expect(close).not.toHaveBeenCalled();
      child.advance(1);
      expect(close).toHaveBeenCalledExactlyOnceWith(ID);
    });

    it('clears the timer and stays open when the share returns in time', () => {
      watching({ activeScreenShares: {} });
      const { view } = open();
      expect(childCloseTimers()).toHaveLength(1);
      const timer = child.setTimer.mock.results[0].value as number;
      child.advance(3000);

      setVoice({ activeScreenShares: share() });

      expect(child.clearTimer).toHaveBeenCalledWith(timer);
      expect(view.queryByText("Waiting for Robin's screen")).toBeNull();
      expect(childVideo()?.srcObject).toBe(stream);
      child.advance(10_000);
      expect(close).not.toHaveBeenCalled();
    });

    it('clears the timer when the pop-out unmounts', () => {
      watching({ activeScreenShares: {} });
      const { unmount } = open();
      const timer = child.setTimer.mock.results[0].value as number;

      unmount();

      expect(child.clearTimer).toHaveBeenCalledWith(timer);
      child.advance(10_000);
      expect(close).not.toHaveBeenCalled();
    });

    it.each([
      ['a share you are not tuned in to', { tunedInScreenShares: {} }],
      ['your own share', { activeScreenShares: share({ isLocal: true }) }],
      ["another person's share", { activeScreenShares: share({ userId: 'other' }) }],
    ])('does not count %s as watched', (_case, over) => {
      watching(over);
      const { view } = open();

      expect(view.getByText("Waiting for Robin's screen")).toBeInTheDocument();
      expect(childVideo()).toBeNull();
      child.advance(5000);
      expect(close).toHaveBeenCalledExactlyOnceWith(ID);
    });
  });

  describe('while reconnecting', () => {
    it('shows the reconnecting text instead of the screen', () => {
      watching({ connectionState: 'reconnecting' });
      const { view } = open();

      expect(view.getByText('Reconnecting…')).toBeInTheDocument();
      expect(childVideo()).toBeNull();
    });

    it('neither closes nor starts a close timer when the call is empty', () => {
      watching({
        connectionState: 'reconnecting',
        participants: {},
        activeScreenShares: {},
        tunedInScreenShares: {},
      });
      const { view } = open();

      expect(view.getByText('Reconnecting…')).toBeInTheDocument();
      expect(childCloseTimers()).toHaveLength(0);
      expect(mainCloseTimers()).toHaveLength(0);
      child.advance(60_000);
      expect(close).not.toHaveBeenCalled();

      // Control: the same empty call does close once the connection is back.
      setVoice({ connectionState: 'connected' });
      expect(close).toHaveBeenCalledWith(ID);
      expect(childCloseTimers()).toHaveLength(1);
    });

    it('cancels a running close timer when the connection drops', () => {
      watching({ activeScreenShares: {} });
      open();
      expect(childCloseTimers()).toHaveLength(1);

      setVoice({ connectionState: 'reconnecting' });

      child.advance(10_000);
      expect(close).not.toHaveBeenCalled();
    });
  });

  describe('header glyphs', () => {
    it.each([
      [false, false],
      [true, false],
      [false, true],
      [true, true],
    ])('with muted=%s and deafened=%s shows only the matching glyphs', (isMuted, isDeafened) => {
      watching({ isMuted, isDeafened });
      const { view } = open();

      expect(view.queryAllByRole('img', { name: "You're muted" })).toHaveLength(isMuted ? 1 : 0);
      expect(view.queryAllByRole('img', { name: "You're deafened" })).toHaveLength(
        isDeafened ? 1 : 0
      );
    });

    it('updates when you mute while the pop-out is open', () => {
      watching();
      const { view } = open();
      expect(view.queryByRole('img', { name: "You're muted" })).toBeNull();

      setVoice({ isMuted: true });

      expect(view.getByRole('img', { name: "You're muted" })).toBeInTheDocument();
    });
  });
});
