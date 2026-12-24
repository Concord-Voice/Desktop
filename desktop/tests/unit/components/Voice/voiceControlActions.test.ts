import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { resetAllStores } from '../../../helpers/store-helpers';
import { useVoiceStore } from '@/renderer/stores/voice/voiceStore';
import { popoutWindows } from '@/renderer/services/voice/popoutWindows';

const mockToggleMute = vi.fn();
const mockToggleDeafen = vi.fn();
const mockToggleVideo = vi.fn();
const mockLeaveChannel = vi.fn();
const mockEmergencyCleanup = vi.fn();

vi.mock('@/renderer/services/voice/voiceService', () => ({
  voiceService: {
    toggleMute: mockToggleMute,
    toggleDeafen: mockToggleDeafen,
    toggleVideo: mockToggleVideo,
    leaveChannel: mockLeaveChannel,
    emergencyCleanup: mockEmergencyCleanup,
  },
}));

import {
  MIC_PAUSED_TITLE,
  checkPermissionOrWarn,
  deafenTitle,
  leaveVoice,
  muteTitle,
  openCallPopout,
  openScreenPopout,
  toggleCamera,
  toggleDeafen,
  toggleMute,
} from '@/renderer/components/Voice/voiceControlActions';

const REFUSAL = "Couldn't open the pop-out. Close one or try again.";
const CAMERA_DENIED =
  'Camera access denied. Grant permission in System Settings > Privacy & Security.';

const originalElectron = globalThis.electron;
const mockCheckPermission = vi.fn();
const mockOpenPermissionSettings = vi.fn();

function fakeChild(): Window {
  const events = new EventTarget();
  const win = {
    document: document.implementation.createHTMLDocument(),
    closed: false,
    close: vi.fn(() => {
      win.closed = true;
    }),
    addEventListener: events.addEventListener.bind(events),
  };
  return win as unknown as Window;
}

const slotError = () => useVoiceStore.getState().videoSlotError;

describe('voiceControlActions', () => {
  beforeEach(() => {
    resetAllStores();
    vi.clearAllMocks();
    localStorage.clear();
    mockToggleMute.mockReset().mockResolvedValue(undefined);
    mockToggleDeafen.mockReset();
    mockToggleVideo.mockReset().mockResolvedValue(undefined);
    mockLeaveChannel.mockReset().mockResolvedValue(undefined);
    mockCheckPermission.mockReset().mockResolvedValue('granted');
    mockOpenPermissionSettings.mockReset().mockResolvedValue(undefined);
    globalThis.electron = {
      ...originalElectron,
      checkPermission: mockCheckPermission,
      openPermissionSettings: mockOpenPermissionSettings,
    } as unknown as typeof globalThis.electron;
    useVoiceStore.setState({ videoSlotError: null, isVideoOn: false });
  });

  afterEach(() => {
    popoutWindows.closeAll();
    localStorage.clear();
    vi.restoreAllMocks();
    globalThis.electron = originalElectron;
  });

  describe('openCallPopout', () => {
    it('opens the call pop-out through the service and reports no error', () => {
      const openCall = vi.spyOn(popoutWindows, 'openCall');
      const open = vi.spyOn(globalThis, 'open').mockReturnValue(fakeChild());

      openCallPopout();

      expect(openCall).toHaveBeenCalledTimes(1);
      expect(open).toHaveBeenCalledExactlyOnceWith('', 'concord-pip:call', 'popup');
      expect(slotError()).toBeNull();
    });

    it('sets the refusal text when the window is refused', () => {
      vi.spyOn(globalThis, 'open').mockReturnValue(null);

      openCallPopout();

      expect(slotError()).toBe(REFUSAL);
    });
  });

  describe('openScreenPopout', () => {
    it('opens the screen pop-out of that user and reports no error', () => {
      const openScreen = vi.spyOn(popoutWindows, 'openScreen');
      const open = vi.spyOn(globalThis, 'open').mockReturnValue(fakeChild());

      openScreenPopout('user-7');

      expect(openScreen).toHaveBeenCalledExactlyOnceWith('user-7', expect.any(Function));
      expect(open).toHaveBeenCalledExactlyOnceWith('', 'concord-pip:screen-user-7', 'popup');
      expect(slotError()).toBeNull();
    });

    it('sets the refusal text when the window is refused', () => {
      vi.spyOn(globalThis, 'open').mockReturnValue(null);

      openScreenPopout('user-7');

      expect(slotError()).toBe(REFUSAL);
    });
  });

  describe('muteTitle', () => {
    it.each([
      [false, false, false, 'Mute'],
      [false, false, true, 'Unmute'],
      [false, true, false, 'Server-muted by a moderator'],
      [false, true, true, 'Server-muted by a moderator'],
      [true, false, false, MIC_PAUSED_TITLE],
      [true, false, true, MIC_PAUSED_TITLE],
      [true, true, false, MIC_PAUSED_TITLE],
      [true, true, true, MIC_PAUSED_TITLE],
    ])('policed=%s serverMuted=%s selfMuted=%s gives "%s"', (policed, server, self, title) => {
      expect(muteTitle(policed, server, self)).toBe(title);
    });

    it('explains the media-policy pause in its title', () => {
      expect(MIC_PAUSED_TITLE).toBe('Microphone paused — leave and rejoin to use it');
    });
  });

  describe('deafenTitle', () => {
    it.each([
      [false, false, 'Deafen'],
      [false, true, 'Undeafen'],
      [true, false, 'Server-deafened by a moderator'],
      [true, true, 'Server-deafened by a moderator'],
    ])('serverDeafened=%s selfDeafened=%s gives "%s"', (server, self, title) => {
      expect(deafenTitle(server, self)).toBe(title);
    });
  });

  describe('checkPermissionOrWarn', () => {
    it.each([
      ['camera', 'denied'],
      ['camera', 'restricted'],
      ['screen', 'denied'],
      ['screen', 'restricted'],
    ] as const)('warns and opens settings when %s is %s', async (type, status) => {
      mockCheckPermission.mockResolvedValue(status);

      await expect(checkPermissionOrWarn(type, 'No access')).resolves.toBe(true);

      expect(mockCheckPermission).toHaveBeenCalledExactlyOnceWith(type);
      expect(slotError()).toBe('No access');
      expect(mockOpenPermissionSettings).toHaveBeenCalledExactlyOnceWith(type);
    });

    it('writes null, then the message, for each of two refusals in a row', async () => {
      mockCheckPermission.mockResolvedValue('denied');
      useVoiceStore.setState({ videoSlotError: 'Stale' });
      const writes: Array<string | null> = [];
      const unsubscribe = useVoiceStore.subscribe((state, previous) => {
        if (state.videoSlotError !== previous.videoSlotError) writes.push(state.videoSlotError);
      });

      await checkPermissionOrWarn('camera', 'No access');
      await checkPermissionOrWarn('camera', 'No access');
      unsubscribe();

      expect(writes).toEqual([null, 'No access', null, 'No access']);
    });

    it('clears a stale message before it waits for the permission answer', async () => {
      useVoiceStore.setState({ videoSlotError: 'Stale' });
      let answer: (status: string) => void = () => {};
      mockCheckPermission.mockReturnValue(new Promise((resolve) => (answer = resolve)));

      const pending = checkPermissionOrWarn('camera', 'No access');

      expect(slotError()).toBeNull();
      answer('denied');
      await pending;
      expect(slotError()).toBe('No access');
    });

    it('leaves no error behind when granted after a stale one', async () => {
      useVoiceStore.setState({ videoSlotError: 'Stale' });

      await expect(checkPermissionOrWarn('camera', 'No access')).resolves.toBe(false);

      expect(slotError()).toBeNull();
    });

    it('lets the action proceed when granted', async () => {
      await expect(checkPermissionOrWarn('camera', 'No access')).resolves.toBe(false);

      expect(mockCheckPermission).toHaveBeenCalledExactlyOnceWith('camera');
      expect(slotError()).toBeNull();
      expect(mockOpenPermissionSettings).not.toHaveBeenCalled();
    });
  });

  describe.each([
    ['toggleMute', toggleMute, mockToggleMute, 'Toggling mute failed'],
    ['toggleDeafen', toggleDeafen, mockToggleDeafen, 'Toggling deafen failed'],
    ['toggleCamera', toggleCamera, mockToggleVideo, 'Toggling video failed'],
  ])('%s', (_name, action, serviceCall, message) => {
    it('calls the voice service once and logs nothing', async () => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});

      await action();

      expect(serviceCall).toHaveBeenCalledTimes(1);
      expect(log).not.toHaveBeenCalled();
    });

    it('resolves and logs a fixed message when the service fails', async () => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      serviceCall.mockImplementation(() => {
        throw new Error('secret detail');
      });

      await expect(action()).resolves.toBeUndefined();

      expect(log).toHaveBeenCalledExactlyOnceWith(message);
    });
  });

  it.each([
    ['toggleMute', toggleMute, mockToggleMute, 'Toggling mute failed'],
    ['toggleCamera', toggleCamera, mockToggleVideo, 'Toggling video failed'],
  ])('%s catches an asynchronous rejection', async (_name, action, serviceCall, message) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    serviceCall.mockRejectedValue(new Error('boom'));

    await expect(action()).resolves.toBeUndefined();

    expect(log).toHaveBeenCalledExactlyOnceWith(message);
  });

  describe('toggleCamera permission gate', () => {
    it('does not start the camera when access is denied', async () => {
      mockCheckPermission.mockResolvedValue('denied');

      await toggleCamera();

      expect(mockToggleVideo).not.toHaveBeenCalled();
      expect(slotError()).toBe(CAMERA_DENIED);
      expect(mockOpenPermissionSettings).toHaveBeenCalledExactlyOnceWith('camera');
    });

    it('stops a running camera without asking for permission', async () => {
      useVoiceStore.setState({ isVideoOn: true });
      mockCheckPermission.mockResolvedValue('denied');

      await toggleCamera();

      expect(mockCheckPermission).not.toHaveBeenCalled();
      expect(mockToggleVideo).toHaveBeenCalledTimes(1);
      expect(slotError()).toBeNull();
    });
  });

  describe('leaveVoice', () => {
    it('leaves the channel once, with no arguments', async () => {
      await leaveVoice();

      expect(mockLeaveChannel.mock.calls).toEqual([[]]);
    });

    it('does not resolve until the channel has been left', async () => {
      let finish: () => void = () => {};
      mockLeaveChannel.mockReturnValue(
        new Promise<void>((resolve) => {
          finish = resolve;
        })
      );
      const done = vi.fn();

      const pending = leaveVoice().then(done);
      await vi.waitFor(() => expect(mockLeaveChannel).toHaveBeenCalledTimes(1));
      expect(done).not.toHaveBeenCalled();

      finish();
      await pending;
      expect(done).toHaveBeenCalledTimes(1);
    });

    it('does not run the emergency cleanup when the channel is left', async () => {
      await expect(leaveVoice()).resolves.toBeUndefined();

      expect(mockEmergencyCleanup).not.toHaveBeenCalled();
    });

    it('rejects with the same error and leaves the cleanup to the service', async () => {
      const failure = new Error('transport gone');
      mockLeaveChannel.mockRejectedValue(failure);

      await expect(leaveVoice()).rejects.toBe(failure);

      expect(mockEmergencyCleanup).not.toHaveBeenCalled();
    });
  });
});
