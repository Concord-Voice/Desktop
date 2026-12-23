import React from 'react';
import { render, screen, fireEvent, act } from '../../../test-utils';
import { resetAllStores } from '../../../helpers/store-helpers';
import { useVoiceStore } from '@/renderer/stores/voice/voiceStore';
import { popoutWindows } from '@/renderer/services/voice/popoutWindows';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';

vi.mock('@/renderer/components/Voice/VoiceStage.css', () => ({}));

import VoiceStage from '@/renderer/components/Voice/VoiceStage';

const originalElectron = globalThis.electron;
const ANY_POPOUT = { name: /^Pop out .* screen only$/ };

function fakeChild(): Window {
  const events = new EventTarget();
  const win = {
    document: document.implementation.createHTMLDocument(),
    closed: false,
    close: vi.fn(() => {
      win.closed = true;
    }),
    focus: vi.fn(),
    addEventListener: events.addEventListener.bind(events),
  };
  return win as unknown as Window;
}

/** Two tuned-in shares: Bob's (remote) and your own. */
function setStage(dominant: 'p-bob' | 'p-me', stageLayout: 'focus' | 'equal' = 'focus') {
  useVoiceStore.setState({
    stageLayout,
    localStreamPaused: false,
    participants: {},
    dominantScreenShareId: dominant,
    tunedInScreenShares: { 'p-bob': 'c-bob', 'p-me': 'c-me' },
    activeScreenShares: {
      'p-bob': {
        producerId: 'p-bob',
        userId: 'user-bob',
        username: 'bob',
        displayName: 'Bob',
        isLocal: false,
      },
      'p-me': {
        producerId: 'p-me',
        userId: 'user-me',
        username: 'me',
        displayName: 'Me',
        isLocal: true,
      },
    },
    videoSlotError: null,
  });
}

describe('VoiceStage pop-out button', () => {
  beforeEach(() => {
    resetAllStores();
    vi.clearAllMocks();
    localStorage.clear();
    globalThis.electron = {
      ...originalElectron,
      pip: {
        setAlwaysOnTop: vi.fn().mockResolvedValue(true),
        returnToCall: vi.fn().mockResolvedValue(true),
      },
    } as unknown as typeof globalThis.electron;
  });

  afterEach(() => {
    popoutWindows.closeAll();
    localStorage.clear();
    vi.restoreAllMocks();
    globalThis.electron = originalElectron;
  });

  it("names the remote dominant sharer in the button's accessible name", () => {
    setStage('p-bob');

    render(<VoiceStage />);

    expect(screen.getByRole('button', { name: "Pop out Bob's screen only" })).toBeInTheDocument();
  });

  it('follows the dominant share: none for your own, present for a remote one', () => {
    setStage('p-me');
    render(<VoiceStage />);
    expect(screen.getByText("Me's screen")).toBeInTheDocument();
    expect(screen.queryByRole('button', ANY_POPOUT)).not.toBeInTheDocument();

    act(() => useVoiceStore.setState({ dominantScreenShareId: 'p-bob' }));
    expect(screen.getByRole('button', ANY_POPOUT)).toBeInTheDocument();

    act(() => useVoiceStore.setState({ dominantScreenShareId: 'p-me' }));
    expect(screen.queryByRole('button', ANY_POPOUT)).not.toBeInTheDocument();
  });

  it('is absent without the pop-out bridge', () => {
    globalThis.electron = originalElectron;
    setStage('p-bob');

    render(<VoiceStage />);

    expect(screen.getByText("Bob's screen")).toBeInTheDocument();
    expect(screen.queryByRole('button', ANY_POPOUT)).not.toBeInTheDocument();
  });

  it('is not offered in the equal layout, which has no dominant share', () => {
    setStage('p-bob', 'equal');
    render(<VoiceStage />);
    expect(screen.queryByRole('button', ANY_POPOUT)).not.toBeInTheDocument();

    act(() => useVoiceStore.setState({ stageLayout: 'focus' }));
    expect(screen.getByRole('button', ANY_POPOUT)).toBeInTheDocument();
  });

  it("opens the sharer's screen window by user id", () => {
    const open = vi.spyOn(globalThis, 'open').mockReturnValue(fakeChild());
    setStage('p-bob');
    render(<VoiceStage />);
    expect(open).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', ANY_POPOUT));

    expect(open).toHaveBeenCalledExactlyOnceWith('', 'concord-pip:screen-user-bob', 'popup');
    expect(useVoiceStore.getState().videoSlotError).toBeNull();
  });

  it('sets the refusal text when the open is refused', () => {
    vi.spyOn(globalThis, 'open').mockReturnValue(null);
    setStage('p-bob');
    render(<VoiceStage />);

    fireEvent.click(screen.getByRole('button', ANY_POPOUT));

    expect(useVoiceStore.getState().videoSlotError).toBe(
      "Couldn't open the pop-out. Close one or try again."
    );
  });
});
