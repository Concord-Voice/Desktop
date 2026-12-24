import { createPortal } from 'react-dom';
import { act, cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAllStores } from '../../../helpers/store-helpers';
import { useUserStore } from '@/renderer/stores/auth/userStore';
import { useNotificationNavigationStore } from '@/renderer/stores/ui/notificationNavigationStore';
import {
  useVoiceStore,
  type ActiveScreenShare,
  type VoiceParticipant,
} from '@/renderer/stores/voice/voiceStore';
import { popoutWindows } from '@/renderer/services/voice/popoutWindows';

const mocks = vi.hoisted(() => ({
  toggleMute: vi.fn(),
  toggleDeafen: vi.fn(),
  toggleCamera: vi.fn(),
  leaveVoice: vi.fn(),
  toggleScreenShare: vi.fn(),
  getVoiceService: vi.fn(),
}));

vi.mock('@/renderer/components/Voice/voiceControlActions', async (importActual) => {
  type Actions = typeof import('@/renderer/components/Voice/voiceControlActions');
  const actual = (await importActual()) as Actions;
  return {
    ...actual,
    toggleMute: mocks.toggleMute,
    toggleDeafen: mocks.toggleDeafen,
    toggleCamera: mocks.toggleCamera,
    leaveVoice: mocks.leaveVoice,
    getVoiceService: mocks.getVoiceService,
  };
});

vi.mock('@/renderer/components/Voice/PopoutParticipantCard', () => ({
  PopoutParticipantCard: (props: {
    participant: VoiceParticipant;
    isLocal: boolean;
    isSharing: boolean;
    size: string;
  }) => (
    <li
      data-testid="card"
      data-user={props.participant.userId}
      data-video={String(!!props.participant.videoStream)}
      data-local={String(props.isLocal)}
      data-sharing={String(props.isSharing)}
      data-size={props.size}
    >
      {props.participant.videoStream && <video />}
    </li>
  ),
}));

vi.mock('@/renderer/components/Voice/PopoutScreen', () => ({
  PopoutScreen: (props: {
    sharerUserId: string;
    sharerName: string;
    stream: MediaStream | undefined;
    remotePaused: boolean;
  }) => (
    <div
      data-testid="screen"
      data-user={props.sharerUserId}
      data-name={props.sharerName}
      data-stream={props.stream?.id ?? ''}
      data-paused={String(props.remotePaused)}
    />
  ),
}));

import { CallPopout } from '@/renderer/components/Voice/CallPopout';
import { checkPermissionOrWarn } from '@/renderer/components/Voice/voiceControlActions';

const MIC_PAUSED = 'Microphone paused — leave and rejoin to use it';
const CAMERA_PAUSED = 'Your camera was paused. Turn it off and on to try again.';
const SCREEN_PAUSED =
  'Your screen share was paused. Stop it, then share again from the main window.';
const SOUND_STOPPED = 'Shared sound stopped. Check the main window.';
const SHARING = "You're sharing your screen";
const RETURN_FAILED = "Couldn't switch to the call. Open Concord Voice and select it there.";

// ── Child window ─────────────────────────────────────────────────────────────

interface Size {
  root: [number, number];
  stage: [number, number];
}

let frame: HTMLIFrameElement;
let size: Size | null = null;
let resizeCallbacks: Array<() => void> = [];

function makeChild(): Document {
  frame = document.createElement('iframe');
  document.body.appendChild(frame);
  const view = frame.contentWindow as Window & typeof globalThis;
  Object.defineProperty(view, 'focus', { configurable: true, value: vi.fn() });
  Object.defineProperty(view, 'ResizeObserver', {
    configurable: true,
    value: class {
      constructor(callback: () => void) {
        resizeCallbacks.push(callback);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  });
  // jsdom does no layout: the root and the stage report whatever `size` says.
  for (const [prop, axis] of [
    ['clientWidth', 0],
    ['clientHeight', 1],
  ] as const) {
    Object.defineProperty(view.HTMLElement.prototype, prop, {
      configurable: true,
      get(this: HTMLElement) {
        if (!size) return 0;
        if (this.classList.contains('popout')) return size.root[axis];
        if (this.classList.contains('popout__area')) return size.stage[axis];
        return 0;
      },
    });
  }
  return view.document;
}

function renderPopout(id = 'call') {
  const doc = makeChild();
  render(createPortal(<CallPopout id={id} />, doc.body));
  const ui = within(doc.body);
  return {
    doc,
    ui,
    status: () => ui.getByRole('status'),
    button: (name: string) => ui.getByRole('button', { name }),
    cards: () => ui.queryAllByTestId('card'),
    shown: () => ui.queryAllByTestId('card').map((card) => card.dataset.user),
    root: () => doc.querySelector('section.popout') as HTMLElement,
    more: () => doc.querySelector('.call-popout__more'),
  };
}

// ── State helpers ────────────────────────────────────────────────────────────

const stream = (id: string) => ({ id }) as unknown as MediaStream;

function person(userId: string, extra: Partial<VoiceParticipant> = {}): VoiceParticipant {
  return {
    userId,
    username: userId,
    isMuted: false,
    isDeafened: false,
    serverMuted: false,
    serverDeafened: false,
    isVideoOn: false,
    isScreenSharing: false,
    isSpeaking: false,
    ...extra,
  };
}

function setPeople(...people: VoiceParticipant[]): void {
  useVoiceStore.setState({
    participants: Object.fromEntries(people.map((p) => [p.userId, p])),
  });
}

const many = (count: number) =>
  Array.from({ length: count }, (_, i) => person(`p${i + 1}`, { displayName: `Person ${i + 1}` }));

function share(
  producerId: string,
  userId: string,
  extra: Partial<ActiveScreenShare> = {}
): ActiveScreenShare {
  return { producerId, userId, username: userId, isLocal: false, ...extra };
}

function setShares(shares: ActiveScreenShare[], watched = shares.map((s) => s.producerId)): void {
  useVoiceStore.setState({
    activeScreenShares: Object.fromEntries(shares.map((s) => [s.producerId, s])),
    tunedInScreenShares: Object.fromEntries(watched.map((id) => [id, `consumer-${id}`])),
  });
}

type VoicePatch = Partial<ReturnType<typeof useVoiceStore.getState>>;
const set = (patch: VoicePatch) => act(() => useVoiceStore.setState(patch));

// ── Setup ────────────────────────────────────────────────────────────────────

// resetAllStores() keeps replaced actions, so the spied one is put back by hand.
const originalSetError = useVoiceStore.getState().setVideoSlotError;
let originalElectron: typeof globalThis.electron;
let returnBridge: ReturnType<typeof vi.fn>;

beforeEach(() => {
  resetAllStores();
  localStorage.clear();
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.getVoiceService.mockResolvedValue({ toggleScreenShare: mocks.toggleScreenShare });
  useUserStore.setState({ user: { id: 'me', username: 'me' } as never });
  originalElectron = globalThis.electron;
  returnBridge = vi.fn().mockResolvedValue(true);
  globalThis.electron = {
    ...originalElectron,
    pip: { setAlwaysOnTop: vi.fn().mockResolvedValue(true), returnToCall: returnBridge },
  } as unknown as typeof globalThis.electron;
  size = null;
  resizeCallbacks = [];
});

afterEach(() => {
  cleanup();
  frame?.remove();
  popoutWindows.closeAll();
  localStorage.clear();
  globalThis.electron = originalElectron;
  useVoiceStore.setState({ setVideoSlotError: originalSetError });
  vi.restoreAllMocks();
});

// ── Status line ──────────────────────────────────────────────────────────────

describe('CallPopout status line', () => {
  const conditions = {
    reconnecting: { connectionState: 'reconnecting' },
    mic: { mic: 'producer-mic' },
    error: { videoSlotError: 'Something went wrong' },
    camera: { camera: 'producer-camera' },
    screen: { screen: 'producer-screen' },
    sound: { screenAudio: { mode: 'interrupted' } },
    soundPolicy: { 'screen-audio': 'producer-audio' },
    sharing: { isScreenSharing: true },
  } as const;
  type Condition = keyof typeof conditions;
  const text: Record<Condition, string> = {
    reconnecting: 'Reconnecting…',
    mic: MIC_PAUSED,
    error: 'Something went wrong',
    camera: CAMERA_PAUSED,
    screen: SCREEN_PAUSED,
    sound: SOUND_STOPPED,
    soundPolicy: SOUND_STOPPED,
    sharing: SHARING,
  };
  const policyKeys: Partial<Record<Condition, true>> = {
    mic: true,
    camera: true,
    screen: true,
    soundPolicy: true,
  };

  function apply(...names: Condition[]): void {
    const patch: Record<string, unknown> = {};
    const paused: Record<string, string> = {};
    for (const name of names) {
      Object.assign(policyKeys[name] ? paused : patch, conditions[name]);
    }
    useVoiceStore.setState({ ...patch, mediaPolicyPaused: paused } as VoicePatch);
  }

  it.each(Object.keys(conditions) as Condition[])('shows the %s line on its own', (name) => {
    apply(name);
    const { status } = renderPopout();
    expect(status().textContent).toBe(text[name]);
    expect(status()).toHaveAttribute('title', text[name]);
  });

  it('is empty and has no title when there is nothing to say', () => {
    const { status } = renderPopout();
    expect(status().textContent).toBe('');
    expect(status()).not.toHaveAttribute('title');
  });

  it.each<[Condition, Condition]>([
    ['error', 'reconnecting'],
    ['reconnecting', 'mic'],
    ['error', 'mic'],
    ['mic', 'camera'],
    ['camera', 'screen'],
    ['screen', 'sound'],
    ['screen', 'soundPolicy'],
    ['sound', 'sharing'],
    ['soundPolicy', 'sharing'],
  ])('ranks %s above %s', (higher, lower) => {
    apply(higher, lower);
    const { status } = renderPopout();
    expect(status().textContent).toBe(text[higher]);
  });

  it('follows the store while open', () => {
    const { status } = renderPopout();
    set({ isScreenSharing: true });
    expect(status().textContent).toBe(SHARING);
    set({ isScreenSharing: false });
    expect(status().textContent).toBe('');
  });
});

// ── Slot error ───────────────────────────────────────────────────────────────

describe('CallPopout slot error', () => {
  /** A clock that only the pop-out window's own timer functions feed. */
  function childClock(view: Window) {
    let now = 0;
    let nextId = 0;
    const timers = new Map<number, { run: () => void; due: number }>();
    const setTimeoutSpy = vi.spyOn(view, 'setTimeout').mockImplementation(((
      run: () => void,
      ms = 0
    ) => {
      timers.set(++nextId, { run, due: now + ms });
      return nextId;
    }) as never);
    vi.spyOn(view, 'clearTimeout').mockImplementation(((id: number) => {
      timers.delete(id);
    }) as never);
    const advance = (ms: number) => {
      now += ms;
      act(() => {
        for (const [id, timer] of [...timers]) {
          if (timer.due > now) continue;
          timers.delete(id);
          timer.run();
        }
      });
    };
    return { advance, setTimeoutSpy };
  }

  function openWithClock() {
    const setError = vi.fn(originalSetError);
    useVoiceStore.setState({ setVideoSlotError: setError });
    const view = renderPopout();
    const clock = childClock(view.doc.defaultView as Window);
    return { ...view, ...clock, setError };
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it('clears the error after 5 s on the pop-out window timer, not the opener timer', () => {
    vi.useFakeTimers();
    const view = openWithClock();
    set({ videoSlotError: 'No camera slot' });
    expect(view.setTimeoutSpy).toHaveBeenCalledWith(expect.any(Function), 5000);

    // The opener's clock running past the delay changes nothing.
    act(() => vi.advanceTimersByTime(60_000));
    expect(view.setError).not.toHaveBeenCalled();

    view.advance(4999);
    expect(view.setError).not.toHaveBeenCalled();
    expect(view.status().textContent).toBe('No camera slot');
    view.advance(1);
    expect(view.setError).toHaveBeenCalledExactlyOnceWith(null);
    expect(view.status().textContent).toBe('');
  });

  it('cancels the pending clear when the pop-out unmounts', () => {
    const view = openWithClock();
    set({ videoSlotError: 'No camera slot' });
    view.advance(4999);
    cleanup();
    view.advance(1);
    expect(view.setError).not.toHaveBeenCalled();
  });

  it('cancels the pending clear when the error is removed', () => {
    const view = openWithClock();
    set({ videoSlotError: 'No camera slot' });
    view.advance(4999);
    set({ videoSlotError: null });
    view.advance(1);
    expect(view.setError).not.toHaveBeenCalled();
  });

  it('gives a replacing error its own 5 s', () => {
    const view = openWithClock();
    set({ videoSlotError: 'First error' });
    view.advance(3000);
    set({ videoSlotError: 'Second error' });
    view.advance(4999);
    expect(view.setError).not.toHaveBeenCalled();
    expect(view.status().textContent).toBe('Second error');
    view.advance(1);
    expect(view.setError).toHaveBeenCalledExactlyOnceWith(null);
  });

  it('restarts the 5 s when a refused permission sets the same error again', async () => {
    globalThis.electron = {
      ...globalThis.electron,
      checkPermission: vi.fn().mockResolvedValue('denied'),
      openPermissionSettings: vi.fn().mockResolvedValue(undefined),
    } as unknown as typeof globalThis.electron;
    const view = openWithClock();
    const refuse = async () => {
      let pending: Promise<boolean> | undefined;
      // Its own act: the clear renders before the permission answer arrives.
      act(() => {
        pending = checkPermissionOrWarn('camera', 'No camera access');
      });
      await act(async () => {
        await pending;
      });
    };

    await refuse();
    view.advance(3000);
    await refuse();
    view.advance(4999);

    expect(view.status().textContent).toBe('No camera access');
    view.advance(1);
    expect(view.status().textContent).toBe('');
  });

  it('still shows an error raised while reconnecting just under 5 s later', () => {
    useVoiceStore.setState({ connectionState: 'reconnecting' });
    const view = openWithClock();
    set({ videoSlotError: 'No camera slot' });
    expect(view.status().textContent).toBe('No camera slot');

    view.advance(4999);

    expect(view.setError).not.toHaveBeenCalled();
    expect(view.status().textContent).toBe('No camera slot');
  });

  it('clears an error raised while reconnecting after 5 s and says "Reconnecting…" again', () => {
    useVoiceStore.setState({ connectionState: 'reconnecting' });
    const view = openWithClock();
    set({ videoSlotError: 'No camera slot' });
    expect(view.status().textContent).toBe('No camera slot');

    view.advance(5000);

    expect(view.setError).toHaveBeenCalledExactlyOnceWith(null);
    expect(useVoiceStore.getState().videoSlotError).toBeNull();
    expect(useVoiceStore.getState().connectionState).toBe('reconnecting');
    expect(view.status().textContent).toBe('Reconnecting…');
  });

  it('shows a second refused Return to call again and runs the 5 s from it', async () => {
    returnBridge.mockResolvedValue(false);
    const view = openWithClock();
    const press = () => act(async () => fireEvent.click(view.button('Return to call')));

    await press();
    expect(view.status().textContent).toBe(RETURN_FAILED);
    view.advance(3000);
    view.setError.mockClear();

    await press();
    expect(view.setError.mock.calls).toEqual([[null], [RETURN_FAILED]]);
    expect(view.status().textContent).toBe(RETURN_FAILED);
    view.advance(4999);
    expect(view.status().textContent).toBe(RETURN_FAILED);
    view.advance(1);
    expect(view.status().textContent).toBe('');
  });
});

// ── Title ────────────────────────────────────────────────────────────────────

describe('CallPopout header title', () => {
  it.each<[string, VoicePatch, string]>([
    ['the server voice channel name, trimmed', { activeChannelName: '  Lounge  ' }, 'Lounge'],
    ['the channel name even in a direct call', { activeChannelName: 'Ana', isDMCall: true }, 'Ana'],
    ['a direct call', { isDMCall: true, isGroupDM: false }, 'Direct message call'],
    ['a group call', { isDMCall: true, isGroupDM: true }, 'Group voice call'],
    [
      'a blank direct-call name',
      { activeChannelName: '   ', isDMCall: true },
      'Direct message call',
    ],
    ['the fallback', { activeChannelName: null, isDMCall: false }, 'Voice call'],
  ])('names %s', (_case, patch, expected) => {
    useVoiceStore.setState(patch as never);
    const { ui, doc } = renderPopout();
    expect(doc.querySelector('.popout__title')?.textContent).toBe(expected);
    expect(ui.getByRole('region', { name: `Call pop-out, ${expected}` })).toBeInTheDocument();
  });
});

// ── Controls ─────────────────────────────────────────────────────────────────

describe('CallPopout controls', () => {
  it.each([
    ['Mute', mocks.toggleMute],
    ['Deafen', mocks.toggleDeafen],
    ['Start Video', mocks.toggleCamera],
    ['Leave Voice', mocks.leaveVoice],
  ])('%s calls its action once and no other', (label, action) => {
    const { button } = renderPopout();
    fireEvent.click(button(label));
    expect(action).toHaveBeenCalledTimes(1);
    const all = [mocks.toggleMute, mocks.toggleDeafen, mocks.toggleCamera, mocks.leaveVoice];
    for (const other of all.filter((mock) => mock !== action)) expect(other).not.toHaveBeenCalled();
    expect(mocks.toggleScreenShare).not.toHaveBeenCalled();
  });

  it('offers Stop Sharing only while you share', () => {
    const { ui } = renderPopout();
    expect(ui.queryByRole('button', { name: 'Stop Sharing' })).not.toBeInTheDocument();
    set({ isScreenSharing: true });
    expect(ui.getByRole('button', { name: 'Stop Sharing' })).toBeInTheDocument();
    set({ isScreenSharing: false });
    expect(ui.queryByRole('button', { name: 'Stop Sharing' })).not.toBeInTheDocument();
  });

  it('Stop Sharing stops the share once', async () => {
    useVoiceStore.setState({ isScreenSharing: true });
    const { button } = renderPopout();
    await act(async () => fireEvent.click(button('Stop Sharing')));
    expect(mocks.toggleScreenShare).toHaveBeenCalledTimes(1);
  });

  it('Stop Sharing does not start a share when the share ended while loading', async () => {
    let resolve: (service: unknown) => void = () => {};
    mocks.getVoiceService.mockReturnValue(new Promise((r) => (resolve = r)));
    useVoiceStore.setState({ isScreenSharing: true });
    const { button } = renderPopout();
    fireEvent.click(button('Stop Sharing'));
    set({ isScreenSharing: false });
    await act(async () => resolve({ toggleScreenShare: mocks.toggleScreenShare }));
    expect(mocks.getVoiceService).toHaveBeenCalledTimes(1);
    expect(mocks.toggleScreenShare).not.toHaveBeenCalled();
  });

  /** The pop-out, with every focus() of its controls group recorded from before the mount. */
  function renderWatchingGroupFocus() {
    const doc = makeChild();
    const view = doc.defaultView as Window & typeof globalThis;
    const groupFocus = vi.spyOn(view.HTMLFieldSetElement.prototype, 'focus');
    render(createPortal(<CallPopout id="call" />, doc.body));
    return { doc, ui: within(doc.body), groupFocus };
  }

  it('does not focus the controls group on mount without a share', () => {
    const { groupFocus } = renderWatchingGroupFocus();

    // The frame focuses its root afterwards, so only the call itself shows a stray focus.
    expect(groupFocus).not.toHaveBeenCalled();
  });

  it('focuses the controls group when a share ends with focus on the body', () => {
    const { doc, ui, groupFocus } = renderWatchingGroupFocus();
    set({ isScreenSharing: true });
    (doc.activeElement as HTMLElement).blur();
    expect(doc.activeElement).toBe(doc.body);

    set({ isScreenSharing: false });

    expect(groupFocus).toHaveBeenCalledTimes(1);
    expect(doc.activeElement).toBe(ui.getByRole('group', { name: 'Call controls' }));
  });

  it('keeps focus in the controls when the focused Stop Sharing button goes away', () => {
    useVoiceStore.setState({ isScreenSharing: true });
    const { doc, ui, button } = renderPopout();
    button('Stop Sharing').focus();
    expect(doc.activeElement).toBe(button('Stop Sharing'));
    set({ isScreenSharing: false });
    expect(doc.activeElement).toBe(ui.getByRole('group', { name: 'Call controls' }));
  });

  it('leaves focus alone when the share ends and another control has it', () => {
    useVoiceStore.setState({ isScreenSharing: true });
    const { doc, button } = renderPopout();
    button('Deafen').focus();
    set({ isScreenSharing: false });
    expect(doc.activeElement).toBe(button('Deafen'));
  });

  it.each<[string, VoicePatch, Partial<VoiceParticipant>, string]>([
    ['idle', {}, {}, 'Mute'],
    ['self muted', { isMuted: true }, {}, 'Unmute'],
    ['server muted', { isMuted: true }, { serverMuted: true }, 'Server-muted by a moderator'],
    [
      'policy paused',
      { mediaPolicyPaused: { mic: 'producer-mic' } },
      { serverMuted: true },
      MIC_PAUSED,
    ],
  ])('labels and titles the microphone button when %s', (_case, patch, me, label) => {
    setPeople(person('me', me));
    useVoiceStore.setState(patch as never);
    const { button } = renderPopout();
    expect(button(label)).toHaveAttribute('title', label);
    expect(button(label).classList.contains('popout-btn--on')).toBe(label !== 'Mute');
  });

  it.each<[string, boolean, boolean, string]>([
    ['idle', false, false, 'Deafen'],
    ['self deafened', true, false, 'Undeafen'],
    ['server deafened', false, true, 'Server-deafened by a moderator'],
  ])('labels and titles the deafen button when %s', (_case, isDeafened, serverDeafened, label) => {
    setPeople(person('me', { serverDeafened }));
    useVoiceStore.setState({ isDeafened });
    const { button } = renderPopout();
    expect(button(label)).toHaveAttribute('title', label);
    expect(button(label).classList.contains('popout-btn--on')).toBe(label !== 'Deafen');
  });

  it('ignores moderator states that belong to someone else', () => {
    setPeople(person('other', { serverMuted: true, serverDeafened: true }));
    const { button } = renderPopout();
    expect(button('Mute')).not.toHaveAttribute('aria-disabled');
    expect(button('Deafen')).not.toHaveAttribute('aria-disabled');
  });

  it('locks a server-muted microphone and a server-deafened headset', () => {
    setPeople(person('me', { serverMuted: true, serverDeafened: true }));
    const { button } = renderPopout();
    for (const label of ['Server-muted by a moderator', 'Server-deafened by a moderator']) {
      expect(button(label)).toHaveAttribute('aria-disabled', 'true');
      expect(button(label)).not.toHaveAttribute('disabled');
      fireEvent.click(button(label));
    }
    expect(mocks.toggleMute).not.toHaveBeenCalled();
    expect(mocks.toggleDeafen).not.toHaveBeenCalled();
  });

  it('does not unmute a policy-paused microphone, and does once the latch clears', () => {
    useVoiceStore.setState({ isMuted: true, mediaPolicyPaused: { mic: 'producer-mic' } });
    const { button } = renderPopout();
    const mic = button(MIC_PAUSED);
    expect(mic).toHaveAttribute('aria-disabled', 'true');
    expect(mic).not.toHaveAttribute('disabled');
    fireEvent.click(mic);
    expect(mocks.toggleMute).not.toHaveBeenCalled();

    set({ mediaPolicyPaused: {} });
    expect(button('Unmute')).not.toHaveAttribute('aria-disabled');
    fireEvent.click(button('Unmute'));
    expect(mocks.toggleMute).toHaveBeenCalledTimes(1);
  });

  it('flips the camera label with the video state', () => {
    const { button } = renderPopout();
    expect(button('Start Video')).toHaveAttribute('title', 'Start Video');
    set({ isVideoOn: true });
    expect(button('Stop Video')).toHaveAttribute('title', 'Stop Video');
  });

  it('locks the camera button while reconnecting and releases it afterwards', () => {
    useVoiceStore.setState({ connectionState: 'reconnecting' });
    const { button } = renderPopout();
    const camera = button('Start Video');
    expect(camera).toHaveAttribute('title', 'Reconnecting…');
    expect(camera).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(camera);
    expect(mocks.toggleCamera).not.toHaveBeenCalled();

    set({ connectionState: 'connected' });
    fireEvent.click(button('Start Video'));
    expect(mocks.toggleCamera).toHaveBeenCalledTimes(1);
  });
});

// ── Reconnecting ─────────────────────────────────────────────────────────────

describe('CallPopout while reconnecting', () => {
  it('hides the share and every camera, then restores them without a remount', () => {
    setPeople(
      person('ana', { isVideoOn: true, videoStream: stream('v-ana') }),
      person('me', { isVideoOn: true, videoStream: stream('v-me') })
    );
    setShares([share('s1', 'ana')]);
    const view = renderPopout();
    const videos = () => view.cards().map((card) => card.dataset.video);
    const root = view.root();
    expect(view.ui.getByTestId('screen')).toBeInTheDocument();
    expect(videos()).toEqual(['true', 'true']);

    set({ connectionState: 'reconnecting' });
    expect(view.status().textContent).toBe('Reconnecting…');
    expect(view.ui.queryByTestId('screen')).not.toBeInTheDocument();
    expect(videos()).toEqual(['false', 'false']);

    set({ connectionState: 'connected' });
    expect(view.status().textContent).toBe('');
    expect(view.ui.getByTestId('screen')).toBeInTheDocument();
    expect(videos()).toEqual(['true', 'true']);
    expect(view.root()).toBe(root);
  });
});

// ── Return to call ───────────────────────────────────────────────────────────

describe('CallPopout Return to call', () => {
  const pending = () => useNotificationNavigationStore.getState().pendingNavigation;

  async function clickReturn(patch: VoicePatch = {}, id = 'call') {
    useVoiceStore.setState(patch as never);
    const view = renderPopout(id);
    await act(async () => fireEvent.click(view.button('Return to call')));
    return view;
  }

  it.each<[string, VoicePatch, unknown]>([
    [
      'the direct conversation',
      { isDMCall: true, dmConversationId: 'dm-1', activeChannelId: 'c', activeServerId: 's' },
      { type: 'dm', targetId: 'dm-1' },
    ],
    [
      'the server voice channel',
      { activeChannelId: 'chan-1', activeServerId: 'srv-1' },
      { type: 'channel', targetId: 'chan-1', serverId: 'srv-1' },
    ],
    [
      'the channel for a direct call with no conversation id',
      { isDMCall: true, activeChannelId: 'chan-1', activeServerId: 'srv-1' },
      { type: 'channel', targetId: 'chan-1', serverId: 'srv-1' },
    ],
    ['nothing without a server', { activeChannelId: 'chan-1' }, null],
    ['nothing without a channel', { activeServerId: 'srv-1' }, null],
  ])('sets the pending navigation to %s before asking the shell', async (_case, patch, target) => {
    let atCall: unknown = 'not called';
    returnBridge.mockImplementation(async () => {
      atCall = pending();
      return true;
    });
    await clickReturn(patch);
    expect(atCall).toEqual(target);
    expect(pending()).toEqual(target);
  });

  /** Press Return with a spied setter, noting what was set before the shell answered. */
  async function refusedReturn(patch: VoicePatch = {}) {
    const setError = vi.fn(originalSetError);
    const answer = returnBridge.getMockImplementation() as () => Promise<unknown>;
    let setBeforeAnswer: unknown[][] = [];
    returnBridge.mockImplementation(() => {
      setBeforeAnswer = [...setError.mock.calls];
      return answer();
    });
    const view = await clickReturn({ ...patch, setVideoSlotError: setError });
    return { view, setError, setBeforeAnswer };
  }

  it('closes this pop-out when the shell shows the call', async () => {
    const close = vi.spyOn(popoutWindows, 'close');
    const setError = vi.fn(originalSetError);
    await clickReturn({ setVideoSlotError: setError }, 'call');
    expect(setError).not.toHaveBeenCalled();
    expect(returnBridge).toHaveBeenCalledTimes(1);
    expect(returnBridge).toHaveBeenCalledWith('call');
    expect(close).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledWith('call');
    expect(useVoiceStore.getState().videoSlotError).toBeNull();
  });

  it('leaves a different error for the main window when the shell shows the call', async () => {
    const close = vi.spyOn(popoutWindows, 'close');
    const setError = vi.fn(originalSetError);
    await clickReturn({ videoSlotError: 'No camera slot', setVideoSlotError: setError });
    expect(close).toHaveBeenCalledExactlyOnceWith('call');
    expect(setError).not.toHaveBeenCalled();
    expect(useVoiceStore.getState().videoSlotError).toBe('No camera slot');
  });

  it.each([
    ['answers false', () => returnBridge.mockResolvedValue(false)],
    ['rejects', () => returnBridge.mockRejectedValue(new Error('ipc'))],
  ])('replaces a different error in one write when the shell %s', async (_case, arrange) => {
    arrange();
    const close = vi.spyOn(popoutWindows, 'close');
    const { view, setError, setBeforeAnswer } = await refusedReturn({
      videoSlotError: 'No camera slot',
    });
    expect(close).not.toHaveBeenCalled();
    expect(setBeforeAnswer).toEqual([]);
    expect(setError.mock.calls).toEqual([[RETURN_FAILED]]);
    expect(view.status().textContent).toBe(RETURN_FAILED);
  });

  it.each([
    ['answers false', () => returnBridge.mockResolvedValue(false)],
    ['rejects', () => returnBridge.mockRejectedValue(new Error('ipc'))],
  ])('stays open and reports it when the shell %s', async (_case, arrange) => {
    arrange();
    const close = vi.spyOn(popoutWindows, 'close');
    const { view, setError, setBeforeAnswer } = await refusedReturn();
    expect(returnBridge).toHaveBeenCalledWith('call');
    expect(close).not.toHaveBeenCalled();
    expect(setBeforeAnswer).toEqual([]);
    expect(setError.mock.calls).toEqual([[RETURN_FAILED]]);
    expect(view.status().textContent).toBe(RETURN_FAILED);
  });

  // Only a literal `true` means the shell showed the call.
  it.each<[string, unknown]>([
    ['undefined', undefined],
    ['null', null],
    ['the number 1', 1],
    ["the string 'ok'", 'ok'],
    ['an empty object', {}],
  ])('stays open and reports it when the shell answers %s', async (_case, answer) => {
    returnBridge.mockResolvedValue(answer);
    const close = vi.spyOn(popoutWindows, 'close');
    const { view, setError, setBeforeAnswer } = await refusedReturn();
    expect(returnBridge).toHaveBeenCalledWith('call');
    expect(close).not.toHaveBeenCalled();
    expect(setBeforeAnswer).toEqual([]);
    expect(setError.mock.calls).toEqual([[RETURN_FAILED]]);
    expect(view.status().textContent).toBe(RETURN_FAILED);
  });
});

// ── Stage ────────────────────────────────────────────────────────────────────

describe('CallPopout stage without a watched share', () => {
  it('shows a grid of cards: camera on first, then by name, you last', () => {
    setPeople(
      person('me', { displayName: 'Aaron', isVideoOn: true }),
      person('zed', { displayName: 'Zed' }),
      person('bea', { displayName: 'Bea' }),
      person('cam', { displayName: 'Yan', isVideoOn: true })
    );
    const { ui, cards, shown } = renderPopout();
    expect(ui.getByRole('list', { name: 'People in this call' })).toHaveClass('call-popout__grid');
    expect(shown()).toEqual(['cam', 'bea', 'zed', 'me']);
    expect(cards().map((c) => c.dataset.local)).toEqual(['false', 'false', 'false', 'true']);
    expect(cards().map((c) => c.dataset.size)).toEqual(['cell', 'cell', 'cell', 'cell']);
    expect(ui.queryByTestId('screen')).not.toBeInTheDocument();
  });

  it('features a lone person', () => {
    setPeople(person('me'));
    const { cards } = renderPopout();
    expect(cards().map((c) => c.dataset.size)).toEqual(['featured']);
  });

  it('never features your own share, but marks you as sharing', () => {
    setPeople(person('ana'), person('me'));
    setShares([share('mine', 'me', { isLocal: true })]);
    const { ui, cards } = renderPopout();
    expect(ui.queryByTestId('screen')).not.toBeInTheDocument();
    expect(cards().map((c) => c.dataset.sharing)).toEqual(['false', 'true']);
  });

  it('does not feature a share you are not watching', () => {
    setPeople(person('ana'), person('me'));
    setShares([share('s1', 'ana')], []);
    const { ui, cards } = renderPopout();
    expect(ui.queryByTestId('screen')).not.toBeInTheDocument();
    expect(cards()[0].dataset.sharing).toBe('true');
  });
});

describe('CallPopout stage with a watched share', () => {
  it('features the remote share with a strip of cards', () => {
    setPeople(person('ana', { screenStream: stream('screen-ana') }), person('me'));
    setShares([share('s1', 'ana', { displayName: 'Ana' })]);
    const { ui, doc, cards } = renderPopout();
    const screen = ui.getByTestId('screen');
    expect(screen.dataset).toMatchObject({
      user: 'ana',
      name: 'Ana',
      stream: 'screen-ana',
      paused: 'false',
    });
    expect(doc.querySelector('.popout__chip-text')?.textContent).toBe("Ana's screen");
    expect(ui.getByRole('list', { name: 'People in this call' })).toHaveClass('call-popout__strip');
    expect(cards().map((c) => c.dataset.size)).toEqual(['strip', 'strip']);
  });

  it('passes a paused share through and falls back to the username', () => {
    setPeople(person('ana'), person('me'));
    setShares([share('s1', 'ana', { paused: true })]);
    const { ui } = renderPopout();
    expect(ui.getByTestId('screen').dataset).toMatchObject({ name: 'ana', paused: 'true' });
  });

  it('features the dominant share, not your own dominant one', () => {
    setPeople(person('ana'), person('bo'), person('me'));
    setShares([share('s1', 'ana'), share('s2', 'bo'), share('mine', 'me', { isLocal: true })]);
    useVoiceStore.setState({ dominantScreenShareId: 's2' });
    const { ui } = renderPopout();
    expect(ui.getByTestId('screen').dataset.user).toBe('bo');
    set({ dominantScreenShareId: 'mine' });
    expect(ui.getByTestId('screen').dataset.user).toBe('ana');
  });

  it('names no speaker chip outside the mini size', () => {
    setPeople(person('ana'), person('me'));
    setShares([share('s1', 'ana')]);
    useVoiceStore.setState({ activeSpeakerId: 'ana' });
    const { ui } = renderPopout();
    expect(ui.queryByText(', speaking')).not.toBeInTheDocument();
  });
});

describe('CallPopout cards across a watched share', () => {
  it('keeps each card and its video when a share starts and ends', () => {
    size = { root: [800, 600], stage: [760, 400] };
    setPeople(
      person('ana', { isVideoOn: true, videoStream: stream('v-ana') }),
      person('bo', { isVideoOn: true, videoStream: stream('v-bo') })
    );
    const { ui, doc } = renderPopout();
    const nodes = () =>
      ['ana', 'bo'].flatMap((userId) => {
        const card = doc.querySelector(`li[data-user="${userId}"]`);
        return [card, card?.querySelector('video')];
      });
    const list = () => ui.getByRole('list', { name: 'People in this call' });
    const before = nodes();
    for (const node of before) expect(node).toBeTruthy();
    expect(list()).toHaveClass('call-popout__grid');

    const expectSameNodes = () => {
      nodes().forEach((node, i) => {
        expect(node).toBe(before[i]);
        expect(node?.isConnected).toBe(true);
      });
    };

    act(() => setShares([share('s1', 'ana')]));
    expect(ui.getByTestId('screen')).toBeInTheDocument();
    expect(list()).toHaveClass('call-popout__strip');
    expect(list()).not.toHaveClass('call-popout__grid');
    expectSameNodes();

    act(() => setShares([]));
    expect(ui.queryByTestId('screen')).not.toBeInTheDocument();
    expect(list()).toHaveClass('call-popout__grid');
    expect(list()).not.toHaveClass('call-popout__strip');
    expectSameNodes();
  });
});

// ── Overflow ─────────────────────────────────────────────────────────────────

describe('CallPopout overflow cell', () => {
  it('has none while everybody fits', () => {
    size = { root: [400, 300], stage: [200, 150] };
    setPeople(...many(4));
    const view = renderPopout();
    expect(view.cards()).toHaveLength(4);
    expect(view.more()).toBeNull();
  });

  it('turns the last grid cell into +N with the hidden names', () => {
    size = { root: [400, 300], stage: [200, 150] };
    setPeople(...many(7));
    const view = renderPopout();
    expect(view.shown()).toEqual(['p1', 'p2', 'p3']);
    const list = view.ui.getByRole('list', { name: 'People in this call' });
    expect(list.lastElementChild).toBe(view.more());
    expect(view.more()).toHaveClass('popout-card--cell');
    expect(view.ui.getByText('+4')).toHaveAttribute('aria-hidden', 'true');
    expect(view.ui.getByText('4 more people: Person 4, Person 5, Person 6, Person 7')).toHaveClass(
      'popout__sr-only'
    );
    expect(list.style.gridTemplateColumns).toBe('repeat(2, minmax(0px, 1fr))');
  });

  it('says "person" for one hidden person and uses the username without a display name', () => {
    size = { root: [400, 300], stage: [90, 70] };
    setPeople(person('ana'), person('bo'));
    const view = renderPopout();
    expect(view.ui.getByText('1 more person: bo')).toBeInTheDocument();
  });

  it.each([
    ['standard', { root: [400, 300], stage: [360, 200] } as Size, 2, '+4'],
    ['large', { root: [600, 500], stage: [560, 400] } as Size, 3, '+3'],
  ])('limits the %s strip to its width', (_tier, layout, visible, label) => {
    size = layout;
    setPeople(...many(6));
    setShares([share('s1', 'p1')]);
    const view = renderPopout();
    expect(view.cards()).toHaveLength(visible);
    expect(view.ui.getByText(label)).toBeInTheDocument();
    expect(view.more()).toHaveClass('popout-card--strip');
  });

  it('recounts when the window is resized', () => {
    size = { root: [400, 300], stage: [200, 150] };
    setPeople(...many(7));
    const view = renderPopout();
    expect(view.cards()).toHaveLength(3);
    size = { root: [700, 600], stage: [600, 500] };
    act(() => resizeCallbacks.forEach((callback) => callback()));
    expect(view.cards()).toHaveLength(7);
    expect(view.more()).toBeNull();
  });
});

// ── Mini size ────────────────────────────────────────────────────────────────

describe('CallPopout mini size', () => {
  beforeEach(() => {
    size = { root: [300, 200], stage: [280, 120] };
  });

  it('shows one featured card and no +N cell', () => {
    setPeople(...many(3));
    useVoiceStore.setState({ activeSpeakerId: 'p3' });
    const view = renderPopout();
    expect(view.shown()).toEqual(['p3']);
    expect(view.cards()[0].dataset.size).toBe('featured');
    expect(view.more()).toBeNull();
    act(() => useVoiceStore.setState({ activeSpeakerId: 'p2' }));
    expect(view.shown()).toEqual(['p2']);
  });

  it('shows both people of a two-person call side by side', () => {
    setPeople(...many(2));
    const view = renderPopout();
    expect(view.shown()).toEqual(['p1', 'p2']);
    expect(view.ui.getByRole('list').style.gridTemplateColumns).toBe('repeat(2, minmax(0px, 1fr))');
  });

  it('drops the strip under a share and names the speaker in a chip', () => {
    setPeople(person('ana'), person('bo', { displayName: 'Bo' }), person('me'));
    setShares([share('s1', 'ana')]);
    const view = renderPopout();
    expect(view.ui.getByTestId('screen')).toBeInTheDocument();
    expect(view.ui.queryByRole('list')).not.toBeInTheDocument();
    expect(view.ui.queryByText(', speaking')).not.toBeInTheDocument();

    set({ activeSpeakerId: 'bo' });
    expect(view.ui.getByTitle('Bo').textContent).toBe('Bo, speaking');
    set({ activeSpeakerId: 'ana' });
    expect(view.ui.getByTitle('ana').textContent).toBe('ana, speaking');
  });
});

// ── Active speaker ───────────────────────────────────────────────────────────

describe('CallPopout active speaker', () => {
  it('swaps a hidden speaker into the last place and holds it for three seconds', () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(10_000);
    size = { root: [400, 300], stage: [200, 150] };
    setPeople(...many(7));
    const view = renderPopout();
    const speak = (userId: string | null, at: number) => {
      clock.mockReturnValue(at);
      set({ activeSpeakerId: userId });
    };

    speak('p6', 10_000);
    expect(view.shown()).toEqual(['p1', 'p2', 'p6']);
    expect(view.ui.getByText(/more people/).textContent).toBe(
      '4 more people: Person 3, Person 4, Person 5, Person 7'
    );
    speak('p7', 12_999);
    expect(view.shown()).toEqual(['p1', 'p2', 'p6']);
    speak(null, 12_999);
    expect(view.shown()).toEqual(['p1', 'p2', 'p6']);
    speak('p7', 13_000);
    expect(view.shown()).toEqual(['p1', 'p2', 'p7']);
  });

  it('does not move anyone for a speaker who is already shown', () => {
    size = { root: [400, 300], stage: [200, 150] };
    setPeople(...many(7));
    useVoiceStore.setState({ activeSpeakerId: 'p2' });
    const view = renderPopout();
    expect(view.shown()).toEqual(['p1', 'p2', 'p3']);
  });
});
