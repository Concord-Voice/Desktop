/**
 * The end of a session closes the pop-outs: the real gracefulReset() clears the real voice
 * store, PopoutHost unmounts, and popoutWindows closes its windows. Only globalThis.open is
 * faked.
 */
import { act, cleanup, render, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAllStores } from '../../../helpers/store-helpers';
import PopoutHost from '@/renderer/components/Voice/PopoutHost';
import { popoutWindows } from '@/renderer/services/voice/popoutWindows';
import { gracefulReset } from '@/renderer/services/system/resetService';
import { useVoiceStore } from '@/renderer/stores/voice/voiceStore';

/** App's in-voice condition around PopoutHost. App.test.tsx pins the condition in App itself. */
function HostWhileInVoice() {
  const channelId = useVoiceStore((s) => s.activeChannelId);
  const state = useVoiceStore((s) => s.connectionState);
  const isInVoice = Boolean(channelId) && (state === 'connected' || state === 'reconnecting');
  return isInVoice ? <PopoutHost /> : null;
}

let frame: HTMLIFrameElement;

/** A real jsdom window (an iframe's), with close() and closed under the test's control. */
function createChild() {
  frame = document.createElement('iframe');
  document.body.appendChild(frame);
  const win = frame.contentWindow!;
  let closed = false;
  const close = vi.fn(() => {
    closed = true;
  });
  Object.defineProperty(win, 'closed', { configurable: true, get: () => closed });
  Object.defineProperty(win, 'close', { configurable: true, value: close });
  // jsdom has no ResizeObserver, and the pop-out frame takes it from its own window.
  Object.defineProperty(win, 'ResizeObserver', {
    configurable: true,
    value: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  });
  return { win, document: win.document, close };
}

describe('pop-outs at the end of a session', () => {
  beforeEach(() => {
    resetAllStores();
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    popoutWindows.closeAll();
    frame?.remove();
    vi.restoreAllMocks();
  });

  it('closes the open call pop-out when gracefulReset() ends the call', () => {
    const voice = useVoiceStore.getState();
    voice.setActiveChannel('voice-1', 'Lounge', 'srv-1');
    voice.setConnectionState('connected');
    const child = createChild();
    vi.spyOn(globalThis, 'open').mockReturnValue(child.win);
    const onRefused = vi.fn();
    render(<HostWhileInVoice />);
    act(() => popoutWindows.openCall(onRefused));

    expect(onRefused).not.toHaveBeenCalled();
    expect(popoutWindows.getSnapshot()).toHaveLength(1);
    expect(
      within(child.document.body).getByRole('region', { name: 'Call pop-out, Lounge' })
    ).toBeInTheDocument();
    expect(child.close).not.toHaveBeenCalled();

    act(() => gracefulReset());

    expect(child.close).toHaveBeenCalledTimes(1);
    expect(popoutWindows.getSnapshot()).toEqual([]);
  });
});
