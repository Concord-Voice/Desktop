import React from 'react';
import { render, screen, fireEvent, act } from '../../../test-utils';
import { resetAllStores } from '../../../helpers/store-helpers';
import {
  useVoiceStore,
  type ActiveScreenShare,
  type VoiceConnectionState,
} from '@/renderer/stores/voice/voiceStore';
import { popoutWindows } from '@/renderer/services/voice/popoutWindows';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';

vi.mock('@/renderer/components/Voice/VoiceControls.css', () => ({}));

import VoiceControls from '@/renderer/components/Voice/VoiceControls';

const originalElectron = globalThis.electron;
const CONTEXTS = ['voiceView', 'persistent'] as const;

function installBridge() {
  globalThis.electron = {
    ...originalElectron,
    pip: {
      setAlwaysOnTop: vi.fn().mockResolvedValue(true),
      returnToCall: vi.fn().mockResolvedValue(true),
    },
  } as unknown as typeof globalThis.electron;
}

function fakeChild() {
  const events = new EventTarget();
  const win = {
    document: document.implementation.createHTMLDocument(),
    closed: false,
    close: vi.fn(() => {
      win.closed = true;
    }),
    addEventListener: events.addEventListener.bind(events),
    /** What the browser does when the user closes the window. */
    userCloses() {
      win.closed = true;
      events.dispatchEvent(new Event('pagehide'));
    },
  };
  return win;
}

function mockOpen(child = fakeChild()) {
  return vi.spyOn(globalThis, 'open').mockReturnValue(child as unknown as Window);
}

const share = (
  producerId: string,
  userId: string,
  displayName: string | undefined,
  isLocal = false
): ActiveScreenShare => ({
  producerId,
  userId,
  username: `${userId}-login`,
  displayName,
  isLocal,
});

function setShares(shares: ActiveScreenShare[], tunedIn: string[]) {
  useVoiceStore.setState({
    activeScreenShares: Object.fromEntries(shares.map((s) => [s.producerId, s])),
    tunedInScreenShares: Object.fromEntries(tunedIn.map((id) => [id, `consumer-${id}`])),
  });
}

const moreButton = () => screen.queryByTitle('More controls');
const menuItems = () =>
  screen.queryAllByRole('button', { name: /^Pop Out .*Screen$/ }).map((el) => el.textContent);

function openMenu() {
  fireEvent.click(screen.getByTitle('More controls'));
}

describe('VoiceControls pop-out entry points', () => {
  beforeEach(() => {
    resetAllStores();
    vi.clearAllMocks();
    localStorage.clear();
    useVoiceStore.setState({
      activeChannelId: 'voice-1',
      connectionState: 'connected',
      isScreenSharing: false,
      activeScreenShares: {},
      tunedInScreenShares: {},
      participants: {},
      videoSlotError: null,
    });
    installBridge();
  });

  afterEach(() => {
    act(() => popoutWindows.closeAll());
    localStorage.clear();
    vi.restoreAllMocks();
    globalThis.electron = originalElectron;
  });

  describe('without the pop-out bridge', () => {
    it.each(CONTEXTS)('has no Pop Out button in the %s context', (context) => {
      globalThis.electron = originalElectron;

      render(<VoiceControls context={context} />);

      expect(screen.getByTitle('Leave Voice')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /pop.?out/i })).not.toBeInTheDocument();
      expect(screen.queryByText('Pop Out')).not.toBeInTheDocument();
    });

    it.each(CONTEXTS)('lists no share to pop out in the %s context', (context) => {
      globalThis.electron = originalElectron;
      useVoiceStore.setState({ isScreenSharing: true });
      setShares([share('p-bob', 'bob', 'Bob')], ['p-bob']);

      render(<VoiceControls context={context} />);
      openMenu();

      expect(screen.getByText(/Keep stream active when unfocused/)).toBeInTheDocument();
      expect(menuItems()).toEqual([]);
    });

    it('has no More trigger for a watched share alone', () => {
      globalThis.electron = originalElectron;
      setShares([share('p-bob', 'bob', 'Bob')], ['p-bob']);

      render(<VoiceControls />);

      expect(moreButton()).not.toBeInTheDocument();
    });
  });

  describe('by connection state', () => {
    const arrange = (connectionState: VoiceConnectionState) => {
      useVoiceStore.setState({ connectionState, isScreenSharing: true });
      setShares([share('p-bob', 'bob', 'Bob')], ['p-bob']);
    };

    it.each(
      CONTEXTS.flatMap((context) =>
        (['connected', 'reconnecting'] as const).map((state) => [state, context] as const)
      )
    )('offers both pop-out entries while %s (%s)', (state, context) => {
      arrange(state);
      render(<VoiceControls context={context} />);
      openMenu();

      expect(screen.getByRole('button', { name: 'Pop out call' })).toBeInTheDocument();
      expect(menuItems()).toEqual(["Pop Out Bob's Screen"]);
    });

    it.each(
      CONTEXTS.flatMap((context) =>
        (['connecting', 'error'] as const).map((state) => [state, context] as const)
      )
    )('offers no pop-out entry while %s (%s)', (state, context) => {
      arrange(state);
      render(<VoiceControls context={context} />);
      openMenu();

      expect(screen.getByText(/Keep stream active when unfocused/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Pop out call' })).not.toBeInTheDocument();
      expect(menuItems()).toEqual([]);
    });
  });

  describe('call pop-out button', () => {
    it.each(CONTEXTS)('opens the call pop-out from the %s context', (context) => {
      const open = mockOpen();
      render(<VoiceControls context={context} />);
      const button = screen.getByRole('button', { name: 'Pop out call' });
      expect(button).toHaveTextContent(/^Pop Out$/);
      expect(open).not.toHaveBeenCalled();

      fireEvent.click(button);

      expect(open).toHaveBeenCalledExactlyOnceWith('', 'concord-pip:call', 'popup');
      expect(useVoiceStore.getState().videoSlotError).toBeNull();
    });

    it.each(CONTEXTS)(
      'reads Show Pop-Out while open and reverts after the window closes (%s)',
      (context) => {
        const child = fakeChild();
        mockOpen(child);
        render(<VoiceControls context={context} />);

        fireEvent.click(screen.getByRole('button', { name: 'Pop out call' }));

        const shown = screen.getByRole('button', { name: 'Show pop-out' });
        expect(shown).toHaveTextContent(/^Show Pop-Out$/);
        expect(screen.queryByRole('button', { name: 'Pop out call' })).not.toBeInTheDocument();

        act(() => child.userCloses());

        expect(screen.getByRole('button', { name: 'Pop out call' })).toHaveTextContent(/^Pop Out$/);
        expect(screen.queryByRole('button', { name: 'Show pop-out' })).not.toBeInTheDocument();
      }
    );

    it('replaces the open window when the entry is clicked again', () => {
      const first = fakeChild();
      const second = fakeChild();
      const open = vi
        .spyOn(globalThis, 'open')
        .mockReturnValueOnce(first as unknown as Window)
        .mockReturnValueOnce(second as unknown as Window);
      render(<VoiceControls />);
      fireEvent.click(screen.getByRole('button', { name: 'Pop out call' }));

      fireEvent.click(screen.getByRole('button', { name: 'Show pop-out' }));

      expect(first.close).toHaveBeenCalledTimes(1);
      expect(second.close).not.toHaveBeenCalled();
      expect(open).toHaveBeenCalledTimes(2);
      expect(open).toHaveBeenLastCalledWith('', 'concord-pip:call', 'popup');
      expect(popoutWindows.getSnapshot().map((entry) => entry.win)).toEqual([second]);
      expect(screen.getByRole('button', { name: 'Show pop-out' })).toBeInTheDocument();
    });

    it('does not count an open screen pop-out as the call pop-out', () => {
      mockOpen();
      render(<VoiceControls />);

      act(() => popoutWindows.openScreen('bob', vi.fn()));

      expect(popoutWindows.getSnapshot()).toHaveLength(1);
      expect(screen.getByRole('button', { name: 'Pop out call' })).toBeInTheDocument();
    });

    it('shows the refusal and keeps the Pop Out label when the open is refused', () => {
      vi.spyOn(globalThis, 'open').mockReturnValue(null);
      render(<VoiceControls />);

      fireEvent.click(screen.getByRole('button', { name: 'Pop out call' }));

      expect(screen.getByRole('alert')).toHaveTextContent(
        "Couldn't open the pop-out. Close one or try again."
      );
      expect(screen.getByRole('button', { name: 'Pop out call' })).toBeInTheDocument();
    });
  });

  describe('More menu', () => {
    it('lists only remote shares you are tuned in to', () => {
      setShares(
        [
          share('p-me', 'me', 'Me', true),
          share('p-bob', 'bob', 'Bob'),
          share('p-cat', 'cat', 'Cat'),
          share('p-dan', 'dan', undefined),
        ],
        ['p-me', 'p-bob', 'p-dan']
      );
      useVoiceStore.setState({ isScreenSharing: true });
      render(<VoiceControls />);

      openMenu();

      expect(menuItems()).toEqual(["Pop Out Bob's Screen", "Pop Out dan-login's Screen"]);
    });

    it.each(CONTEXTS)('opens the sharer by user id and closes the menu (%s)', (context) => {
      const open = mockOpen();
      setShares([share('producer-99', 'bob', 'Bob')], ['producer-99']);
      render(<VoiceControls context={context} />);
      openMenu();

      fireEvent.click(screen.getByRole('button', { name: "Pop Out Bob's Screen" }));

      expect(open).toHaveBeenCalledExactlyOnceWith('', 'concord-pip:screen-bob', 'popup');
      expect(menuItems()).toEqual([]);
      expect(moreButton()).toHaveAttribute('aria-expanded', 'false');
    });

    it('closes the menu and shows the refusal when a screen open is refused', () => {
      vi.spyOn(globalThis, 'open').mockReturnValue(null);
      setShares([share('p-bob', 'bob', 'Bob')], ['p-bob']);
      render(<VoiceControls />);
      openMenu();

      fireEvent.click(screen.getByRole('button', { name: "Pop Out Bob's Screen" }));

      expect(menuItems()).toEqual([]);
      expect(screen.getByRole('alert')).toHaveTextContent("Couldn't open the pop-out.");
    });

    it.each([
      [
        'a watched share',
        () => setShares([share('p-bob', 'bob', 'Bob')], ['p-bob']),
        () => setShares([], []),
      ],
      [
        'your own share',
        () => useVoiceStore.setState({ isScreenSharing: true }),
        () => useVoiceStore.setState({ isScreenSharing: false }),
      ],
    ])('comes back closed after %s ends with the menu open', (_case, start, stop) => {
      start();
      render(<VoiceControls />);
      openMenu();
      expect(moreButton()).toHaveAttribute('aria-expanded', 'true');

      act(stop);
      expect(moreButton()).not.toBeInTheDocument();
      act(start);

      expect(moreButton()).toHaveAttribute('aria-expanded', 'false');
      expect(menuItems()).toEqual([]);
      expect(screen.queryByText(/Keep stream active when unfocused/)).not.toBeInTheDocument();
    });

    it('has a trigger only while there is something to list', () => {
      setShares([share('p-me', 'me', 'Me', true), share('p-bob', 'bob', 'Bob')], ['p-me']);
      render(<VoiceControls />);
      expect(moreButton()).not.toBeInTheDocument();

      act(() => useVoiceStore.setState({ tunedInScreenShares: { 'p-bob': 'consumer-b' } }));

      expect(moreButton()).toBeInTheDocument();
    });
  });

  it.each(CONTEXTS)('says pop-out and never PiP in the %s toolbar', (context) => {
    mockOpen();
    useVoiceStore.setState({ isScreenSharing: true });
    setShares([share('p-bob', 'bob', 'Bob')], ['p-bob']);
    render(<VoiceControls context={context} />);

    const wording = () =>
      [
        document.body.textContent,
        ...[...document.body.querySelectorAll('[aria-label], [title]')].flatMap((el) => [
          el.getAttribute('aria-label'),
          el.getAttribute('title'),
        ]),
      ].join(' | ');

    openMenu();
    expect(wording()).toContain('Pop out call');
    expect(wording()).toContain("Pop Out Bob's Screen");
    expect(wording()).not.toMatch(/\bpip\b|picture.in.picture/i);

    fireEvent.click(screen.getByRole('button', { name: 'Pop out call' }));
    expect(wording()).toContain('Show pop-out');
    expect(wording()).not.toMatch(/\bpip\b|picture.in.picture/i);
  });
});
