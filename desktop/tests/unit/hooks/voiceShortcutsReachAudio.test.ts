/**
 * Oracle: pressing the mute shortcut pauses the microphone producer, pressing the
 * deafen shortcut also pauses incoming audio, and neither lifts a moderator's lock.
 * Harness: real shortcut service, store and voiceService singleton + stub socket.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useKeyboardShortcuts, useVoiceShortcuts } from '@/renderer/hooks/ui/useKeyboardShortcuts';
import { voiceService } from '@/renderer/services/voice/voiceService';
import { useVoiceStore, type VoiceParticipant } from '@/renderer/stores/voice/voiceStore';
import { useUserStore } from '@/renderer/stores/auth/userStore';
import { resetAllStores } from '../../helpers/store-helpers';

const LOCAL = 'local-user';

const mediaStub = (id: string, paused = false) => {
  const stub = {
    id,
    kind: 'audio',
    closed: false,
    paused,
    close: vi.fn(),
    pause: vi.fn(() => void (stub.paused = true)),
    resume: vi.fn(() => void (stub.paused = false)),
    on: vi.fn(),
  };
  return stub;
};

const localParticipant = (over: Partial<VoiceParticipant> = {}): VoiceParticipant => ({
  userId: LOCAL,
  username: LOCAL,
  isMuted: false,
  isDeafened: false,
  serverMuted: false,
  serverDeafened: false,
  isVideoOn: false,
  isScreenSharing: false,
  isSpeaking: false,
  ...over,
});

const press = (key: string, repeat = false) =>
  document.dispatchEvent(
    new KeyboardEvent('keydown', { key, ctrlKey: true, shiftKey: true, repeat })
  );

describe('voice shortcuts change the call audio, not only the store', () => {
  /* eslint-disable @typescript-eslint/no-explicit-any -- private members under test. */
  let svc: any;
  let mic: ReturnType<typeof mediaStub>;
  let incoming: ReturnType<typeof mediaStub>;
  let toggleMute: ReturnType<typeof vi.spyOn>;
  let toggleDeafen: ReturnType<typeof vi.spyOn>;
  const emit = vi.fn();

  beforeEach(() => {
    resetAllStores();
    vi.clearAllMocks();
    useUserStore.setState({ user: { id: LOCAL } as any });
    useVoiceStore.setState({ activeChannelId: 'voice-1' });
    useVoiceStore.getState().setParticipants([localParticipant()]);
    svc = voiceService as any;
    toggleMute = vi.spyOn(voiceService, 'toggleMute');
    toggleDeafen = vi.spyOn(voiceService, 'toggleDeafen');
    mic = mediaStub('mic-1');
    incoming = mediaStub('peer-audio');
    svc.producers.clear();
    svc.producers.set('mic', mic);
    svc.consumers = new Map([[incoming.id, incoming]]);
    svc.consumerMeta = new Map();
    svc.testSuspensionDepth = 0;
    svc.micGraph = {
      failed: false,
      track: { readyState: 'live' },
      settings: { musicMode: false, autoGainControl: true },
    };
    svc.socket = { emit, on: vi.fn(), disconnect: vi.fn(), io: { on: vi.fn() } };
    renderHook(() => useVoiceShortcuts());
  });

  afterEach(() => {
    vi.restoreAllMocks();
    svc.producers.clear();
    svc.consumers = new Map();
    svc.micGraph = null;
    svc.socket = null;
  });

  it('CONTROL: the toolbar path pauses the microphone', async () => {
    await svc.toggleMute();
    expect(mic.paused).toBe(true);
    expect(emit).toHaveBeenCalledWith('pause-producer', { producerId: 'mic-1' });
  });

  it('mute shortcut pauses the microphone, then resumes it', async () => {
    press('m');
    await waitFor(() => expect(useVoiceStore.getState().isMuted).toBe(true));
    expect(mic.paused, 'the microphone must be paused while the UI shows muted').toBe(true);
    expect(emit).toHaveBeenCalledWith('pause-producer', { producerId: 'mic-1' });

    press('m');
    await waitFor(() => expect(useVoiceStore.getState().isMuted).toBe(false));
    expect(mic.paused, 'the microphone must run while the UI shows unmuted').toBe(false);
    expect(emit).toHaveBeenCalledWith('resume-producer', { producerId: 'mic-1' });
  });

  it('deafen shortcut pauses incoming audio and the microphone', async () => {
    press('d');
    await waitFor(() => expect(useVoiceStore.getState().isDeafened).toBe(true));
    expect(incoming.paused, 'incoming audio must be paused while deafened').toBe(true);
    await waitFor(() => expect(mic.paused, 'deafening must mute the microphone').toBe(true));
    expect(emit).toHaveBeenCalledWith('set-deafen', { isDeafened: true });
  });

  it('mute shortcut still works after MainView unmounts', async () => {
    renderHook(() => useKeyboardShortcuts()).unmount();
    press('m');
    await waitFor(() => expect(mic.paused).toBe(true));
  });

  it('mute shortcut cannot lift a server mute', async () => {
    mic.paused = true;
    useVoiceStore.getState().setMuted(true);
    useVoiceStore.getState().setParticipants([localParticipant({ serverMuted: true })]);
    press('m');
    await waitFor(() => expect(toggleMute).toHaveBeenCalledTimes(1));
    await toggleMute.mock.results[0].value;
    expect(useVoiceStore.getState().isMuted, 'a server-muted user must stay muted').toBe(true);
    expect(mic.resume).not.toHaveBeenCalled();
  });

  it('deafen shortcut cannot lift a server deafen', async () => {
    incoming.paused = true;
    useVoiceStore.getState().setDeafened(true);
    useVoiceStore.getState().setParticipants([localParticipant({ serverDeafened: true })]);
    press('d');
    await waitFor(() => expect(toggleDeafen).toHaveBeenCalledTimes(1));
    expect(useVoiceStore.getState().isDeafened, 'a server-deafened user must stay so').toBe(true);
    expect(incoming.resume).not.toHaveBeenCalled();
  });

  it('holding the mute shortcut toggles once', async () => {
    press('m');
    await waitFor(() => expect(useVoiceStore.getState().isMuted).toBe(true));
    press('m', true);
    // The deafen press is handled after the repeat, so it shows the repeat is done.
    press('d');
    await waitFor(() => expect(useVoiceStore.getState().isDeafened).toBe(true));
    expect(toggleMute, 'key repeat must not toggle again').toHaveBeenCalledTimes(1);
    expect(useVoiceStore.getState().isMuted, 'key repeat must not unmute').toBe(true);
    expect(mic.resume).not.toHaveBeenCalled();
  });

  it('does nothing outside a call', async () => {
    useVoiceStore.setState({ activeChannelId: null });
    press('m');
    press('d');
    await import('@/renderer/services/voice/voiceService');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(toggleMute).not.toHaveBeenCalled();
    expect(toggleDeafen).not.toHaveBeenCalled();
    const { isMuted, isDeafened } = useVoiceStore.getState();
    expect({ isMuted, isDeafened }).toEqual({ isMuted: false, isDeafened: false });
    expect(emit).not.toHaveBeenCalled();
  });
});
