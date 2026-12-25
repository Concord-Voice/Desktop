import {
  adoptSyncedAppearance,
  useDraftSettingsStore,
} from '@/renderer/stores/ui/draftSettingsStore';
import { useVideoSettingsStore } from '@/renderer/stores/voice/videoSettingsStore';
import { useSettingsStore } from '@/renderer/stores/ui/settingsStore';
import { useAudioSettingsStore } from '@/renderer/stores/audio/audioSettingsStore';
import { useTTSSettingsStore } from '@/renderer/stores/audio/ttsSettingsStore';
import { resetAllStores } from '../../helpers/store-helpers';

import type * as SettingsStoreModule from '@/renderer/stores/ui/settingsStore';
import type * as ColorSyncSuppressionModule from '@/renderer/stores/ui/colorSyncSuppression';
// Mock settingsStore's syncColorSchemeToServer (called via the draft apply flow).
vi.mock('@/renderer/stores/ui/settingsStore', async (importOriginal) => {
  const actual = await importOriginal<typeof SettingsStoreModule>();
  return {
    ...actual,
    syncColorSchemeToServer: vi.fn(),
  };
});

// Spy on setSyncSuppressed — it now lives in the colorSyncSuppression leaf
// module (extracted from settingsStore to avoid the teardown-racing dynamic
// import); the draft apply/teardown flow calls it from there.
const setSyncSuppressedSpy = vi.fn();
vi.mock('@/renderer/stores/ui/colorSyncSuppression', async (importOriginal) => {
  const actual = await importOriginal<typeof ColorSyncSuppressionModule>();
  return {
    ...actual,
    setSyncSuppressed: (...args: Parameters<typeof actual.setSyncSuppressed>) => {
      setSyncSuppressedSpy(...args);
      return actual.setSyncSuppressed(...args);
    },
  };
});

beforeEach(() => {
  resetAllStores();
  // Ensure the draftSettingsStore is torn down cleanly before each test
  useDraftSettingsStore.getState().teardown();

  // Reset settings stores that don't have clear methods in resetAllStores
  // (prevents apply() side effects from leaking between tests)
  useTTSSettingsStore.setState({
    ttsEnabled: false,
    ttsSendEnabled: false,
    ttsVoice: null,
    ttsRate: 1,
    ttsVolume: 1,
  });
  useAudioSettingsStore.setState({
    inputVolume: 100,
    outputVolume: 100,
    noiseCancellation: true,
    echoCancellation: true,
    autoGainControl: true,
  });
});

describe('draftSettingsStore', () => {
  describe('content protection draft lifecycle (#2468)', () => {
    const getContentProtection = vi.fn<[], Promise<boolean>>();
    const setContentProtection = vi.fn<[boolean], Promise<boolean>>();

    beforeEach(() => {
      getContentProtection.mockResolvedValue(false);
      setContentProtection.mockResolvedValue(true);
      Object.assign(globalThis.electron, { getContentProtection, setContentProtection });
    });

    it('hydrates the durable value and keeps toggling draft-only', async () => {
      getContentProtection.mockResolvedValue(true);
      useDraftSettingsStore.getState().initialize();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(useDraftSettingsStore.getState().snapshot?.contentProtection).toBe(true);
      useDraftSettingsStore.getState().setContentProtectionDraft(false);
      expect(setContentProtection).not.toHaveBeenCalled();
    });

    it('merges pending hydration into the current snapshot after apply', async () => {
      let resolveGetter: ((value: boolean) => void) | undefined;
      const pendingGetter = new Promise<boolean>((resolve) => {
        resolveGetter = resolve;
      });
      getContentProtection.mockReturnValueOnce(pendingGetter);

      useDraftSettingsStore.getState().initialize();
      useDraftSettingsStore.getState().setAudioDraft('inputVolume', 42);
      await useDraftSettingsStore.getState().apply();

      resolveGetter?.(true);
      await pendingGetter;
      await Promise.resolve();

      const { snapshot, contentProtectionLoaded } = useDraftSettingsStore.getState();
      expect(contentProtectionLoaded).toBe(true);
      expect(snapshot?.audio.inputVolume).toBe(42);
      expect(snapshot?.contentProtection).toBe(true);
    });

    it('keeps the control unavailable when an older shell lacks the bridge', () => {
      Object.assign(globalThis.electron, {
        getContentProtection: undefined,
        setContentProtection: undefined,
      });
      useDraftSettingsStore.getState().initialize();
      expect(useDraftSettingsStore.getState().contentProtectionLoaded).toBe(false);
    });

    it('reverts without IPC and retains a failed Apply draft', async () => {
      useDraftSettingsStore.getState().initialize();
      await new Promise((resolve) => setTimeout(resolve, 0));
      useDraftSettingsStore.getState().setContentProtectionDraft(true);
      setContentProtection.mockResolvedValue(false);
      await useDraftSettingsStore.getState().apply();
      expect(useDraftSettingsStore.getState().drafts.contentProtection).toBe(true);
      expect(useDraftSettingsStore.getState().contentProtectionApplyFailed).toBe(true);
      useDraftSettingsStore.getState().revert();
      expect(setContentProtection).toHaveBeenCalledTimes(1);
    });

    it('clears the draft after successful Apply', async () => {
      useDraftSettingsStore.getState().initialize();
      await new Promise((resolve) => setTimeout(resolve, 0));
      useDraftSettingsStore.getState().setContentProtectionDraft(true);
      await useDraftSettingsStore.getState().apply();
      expect(setContentProtection).toHaveBeenCalledWith(true);
      expect(useDraftSettingsStore.getState().drafts.contentProtection).toBeUndefined();
    });

    it('allows only one content protection apply at a time', async () => {
      setContentProtection.mockClear();
      let resolveSetter: ((value: boolean) => void) | undefined;
      const pendingSetter = new Promise<boolean>((resolve) => {
        resolveSetter = resolve;
      });
      setContentProtection.mockReturnValueOnce(pendingSetter);

      useDraftSettingsStore.getState().initialize();
      await new Promise((resolve) => setTimeout(resolve, 0));
      useDraftSettingsStore.getState().setContentProtectionDraft(true);

      const firstApply = useDraftSettingsStore.getState().apply();
      const secondApply = useDraftSettingsStore.getState().apply();
      expect(setContentProtection).toHaveBeenCalledTimes(1);

      resolveSetter?.(true);
      await Promise.all([firstApply, secondApply]);
      expect(useDraftSettingsStore.getState().contentProtectionApplying).toBe(false);
    });

    it('clears applying when hydration replaces the snapshot during Apply', async () => {
      let resolveGetter: ((value: boolean) => void) | undefined;
      let resolveSetter: ((value: boolean) => void) | undefined;
      const pendingGetter = new Promise<boolean>((resolve) => {
        resolveGetter = resolve;
      });
      const pendingSetter = new Promise<boolean>((resolve) => {
        resolveSetter = resolve;
      });
      getContentProtection.mockReturnValueOnce(pendingGetter);
      setContentProtection.mockReturnValueOnce(pendingSetter);

      useDraftSettingsStore.getState().initialize();
      useDraftSettingsStore.getState().setContentProtectionDraft(true);
      const applyPromise = useDraftSettingsStore.getState().apply();
      expect(useDraftSettingsStore.getState().contentProtectionApplying).toBe(true);

      resolveGetter?.(false);
      await pendingGetter;
      await Promise.resolve();
      expect(useDraftSettingsStore.getState().contentProtectionLoaded).toBe(true);
      expect(useDraftSettingsStore.getState().contentProtectionApplying).toBe(true);

      resolveSetter?.(true);
      await applyPromise;
      expect(useDraftSettingsStore.getState().contentProtectionApplying).toBe(false);
      expect(useDraftSettingsStore.getState().drafts.contentProtection).toBeUndefined();
      expect(useDraftSettingsStore.getState().snapshot?.contentProtection).toBe(true);
    });

    it('fails closed when getter hydration rejects', async () => {
      getContentProtection.mockRejectedValue(new Error('bridge unavailable'));
      useDraftSettingsStore.getState().initialize();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(useDraftSettingsStore.getState().contentProtectionLoaded).toBe(true);
      expect(useDraftSettingsStore.getState().snapshot?.contentProtection).toBe(false);
    });

    it('retains the draft and clears applying when setter rejects', async () => {
      useDraftSettingsStore.getState().initialize();
      await new Promise((resolve) => setTimeout(resolve, 0));
      useDraftSettingsStore.getState().setContentProtectionDraft(true);
      setContentProtection.mockRejectedValue(new Error('bridge unavailable'));
      await useDraftSettingsStore.getState().apply();
      expect(useDraftSettingsStore.getState().contentProtectionApplying).toBe(false);
      expect(useDraftSettingsStore.getState().drafts.contentProtection).toBe(true);
      expect(useDraftSettingsStore.getState().contentProtectionApplyFailed).toBe(true);
    });
  });
  // ── Initial state ─────────────────────────────────────────────────────

  describe('initial state', () => {
    it('starts with null snapshot', () => {
      expect(useDraftSettingsStore.getState().snapshot).toBeNull();
    });

    it('starts with empty drafts', () => {
      const { drafts } = useDraftSettingsStore.getState();
      expect(Object.keys(drafts.appearance)).toHaveLength(0);
      expect(Object.keys(drafts.audio)).toHaveLength(0);
      expect(Object.keys(drafts.video)).toHaveLength(0);
      expect(Object.keys(drafts.tts)).toHaveLength(0);
    });

    it('starts with null mode stashes', () => {
      expect(useDraftSettingsStore.getState().audioBasicStash).toBeNull();
      expect(useDraftSettingsStore.getState().audioAdvancedStash).toBeNull();
    });
  });

  // ── Lifecycle ─────────────────────────────────────────────────────────

  describe('initialize', () => {
    it('captures a snapshot and resets drafts', () => {
      useDraftSettingsStore.getState().initialize();
      const state = useDraftSettingsStore.getState();
      expect(state.snapshot).not.toBeNull();
      expect(state.snapshot?.appearance).toBeDefined();
      expect(state.snapshot?.audio).toBeDefined();
      expect(state.snapshot?.video).toBeDefined();
      expect(state.snapshot?.tts).toBeDefined();
    });

    it('keeps runtime-only GPU fields out of the video snapshot', () => {
      useDraftSettingsStore.getState().initialize();
      const video = useDraftSettingsStore.getState().snapshot!.video;
      expect(video).not.toHaveProperty('gpuInfo');
      expect(video).not.toHaveProperty('gpuInfoStatus');
    });

    it('resets drafts on initialize', () => {
      // Set some fake draft data first
      useDraftSettingsStore.setState({
        drafts: {
          appearance: { theme: 'light' },
          audio: { inputVolume: 50 },
          video: {},
          tts: {},
        },
      });
      useDraftSettingsStore.getState().initialize();
      const { drafts } = useDraftSettingsStore.getState();
      expect(Object.keys(drafts.appearance)).toHaveLength(0);
      expect(Object.keys(drafts.audio)).toHaveLength(0);
    });

    it('resets mode stashes on initialize', () => {
      useDraftSettingsStore.setState({
        audioBasicStash: { inputVolume: 80 },
        audioAdvancedStash: { inputVolume: 90 },
      });
      useDraftSettingsStore.getState().initialize();
      expect(useDraftSettingsStore.getState().audioBasicStash).toBeNull();
      expect(useDraftSettingsStore.getState().audioAdvancedStash).toBeNull();
    });

    it('captures current appearance settings in snapshot', () => {
      useSettingsStore.getState().setTheme('light');
      useDraftSettingsStore.getState().initialize();
      expect(useDraftSettingsStore.getState().snapshot?.appearance.theme).toBe('light');
    });

    it('captures current audio settings in snapshot', () => {
      useAudioSettingsStore.getState().setInputVolume(75);
      useDraftSettingsStore.getState().initialize();
      expect(useDraftSettingsStore.getState().snapshot?.audio.inputVolume).toBe(75);
    });

    it('captures current TTS settings in snapshot', () => {
      useTTSSettingsStore.getState().setTtsEnabled(true);
      useDraftSettingsStore.getState().initialize();
      expect(useDraftSettingsStore.getState().snapshot?.tts.ttsEnabled).toBe(true);
    });
  });

  describe('teardown', () => {
    it('clears snapshot', () => {
      useDraftSettingsStore.getState().initialize();
      expect(useDraftSettingsStore.getState().snapshot).not.toBeNull();
      useDraftSettingsStore.getState().teardown();
      expect(useDraftSettingsStore.getState().snapshot).toBeNull();
    });

    it('clears drafts', () => {
      useDraftSettingsStore.getState().initialize();
      useDraftSettingsStore.getState().setAudioDraft('inputVolume', 50);
      useDraftSettingsStore.getState().teardown();
      expect(Object.keys(useDraftSettingsStore.getState().drafts.audio)).toHaveLength(0);
    });

    it('clears mode stashes', () => {
      useDraftSettingsStore.getState().initialize();
      useDraftSettingsStore.setState({ audioBasicStash: { inputVolume: 50 } });
      useDraftSettingsStore.getState().teardown();
      expect(useDraftSettingsStore.getState().audioBasicStash).toBeNull();
      expect(useDraftSettingsStore.getState().audioAdvancedStash).toBeNull();
    });

    it('restores appearance from snapshot if pending appearance drafts exist', () => {
      useSettingsStore.getState().setTheme('dark');
      useDraftSettingsStore.getState().initialize();

      // Make an appearance draft change (this writes through to real store)
      useDraftSettingsStore.getState().setAppearanceDraft('theme', 'light');
      expect(useSettingsStore.getState().appearance.theme).toBe('light');

      // Teardown should restore to snapshot value
      useDraftSettingsStore.getState().teardown();
      expect(useSettingsStore.getState().appearance.theme).toBe('dark');
    });

    it('does not restore appearance if no appearance drafts exist', () => {
      useSettingsStore.getState().setTheme('light');
      useDraftSettingsStore.getState().initialize();

      // Change theme directly (not via draft)
      useSettingsStore.getState().setTheme('dark');

      // Teardown should NOT restore since no appearance drafts
      useDraftSettingsStore.getState().teardown();
      expect(useSettingsStore.getState().appearance.theme).toBe('dark');
    });
  });

  // ── Draft setters ─────────────────────────────────────────────────────

  describe('setAppearanceDraft', () => {
    it('records a draft when value differs from snapshot', () => {
      useSettingsStore.getState().setTheme('dark');
      useDraftSettingsStore.getState().initialize();

      useDraftSettingsStore.getState().setAppearanceDraft('theme', 'light');
      expect(useDraftSettingsStore.getState().drafts.appearance.theme).toBe('light');
    });

    it('removes draft entry when value matches snapshot', () => {
      useSettingsStore.getState().setTheme('dark');
      useDraftSettingsStore.getState().initialize();

      // Set to different value, then back to original
      useDraftSettingsStore.getState().setAppearanceDraft('theme', 'light');
      expect(useDraftSettingsStore.getState().drafts.appearance.theme).toBe('light');

      useDraftSettingsStore.getState().setAppearanceDraft('theme', 'dark');
      expect(useDraftSettingsStore.getState().drafts.appearance.theme).toBeUndefined();
    });

    it('writes through to the real settings store for live preview', () => {
      useDraftSettingsStore.getState().initialize();

      useDraftSettingsStore.getState().setAppearanceDraft('compactMode', true);
      expect(useSettingsStore.getState().appearance.compactMode).toBe(true);
    });

    it('does nothing if no snapshot exists', () => {
      // Do not initialize
      useDraftSettingsStore.getState().setAppearanceDraft('theme', 'light');
      expect(useDraftSettingsStore.getState().drafts.appearance.theme).toBeUndefined();
    });
  });

  describe('setAudioDraft', () => {
    it('records an audio draft when value differs from snapshot', () => {
      useDraftSettingsStore.getState().initialize();
      const snapshotVol = useDraftSettingsStore.getState().snapshot!.audio.inputVolume;

      useDraftSettingsStore.getState().setAudioDraft('inputVolume', snapshotVol + 10);
      expect(useDraftSettingsStore.getState().drafts.audio.inputVolume).toBe(snapshotVol + 10);
    });

    it('removes draft when value reverts to snapshot value', () => {
      useDraftSettingsStore.getState().initialize();
      const snapshotVol = useDraftSettingsStore.getState().snapshot!.audio.inputVolume;

      useDraftSettingsStore.getState().setAudioDraft('inputVolume', snapshotVol + 10);
      useDraftSettingsStore.getState().setAudioDraft('inputVolume', snapshotVol);
      expect(useDraftSettingsStore.getState().drafts.audio.inputVolume).toBeUndefined();
    });

    it('does nothing if no snapshot exists', () => {
      useDraftSettingsStore.getState().setAudioDraft('inputVolume', 50);
      expect(useDraftSettingsStore.getState().drafts.audio.inputVolume).toBeUndefined();
    });

    it('shows Dynamic when AGC is enabled from a Manual Calibrate draft and retains the threshold', () => {
      useAudioSettingsStore.setState({
        autoGainControl: false,
        musicMode: false,
        noiseGateMode: 'manualCalibrate',
        noiseGateLevel: -43,
      });
      useDraftSettingsStore.getState().initialize();

      useDraftSettingsStore.getState().setAudioDraft('autoGainControl', true);

      expect(useDraftSettingsStore.getState().drafts.audio.noiseGateMode).toBe('dynamic');
      expect(useAudioSettingsStore.getState().noiseGateLevel).toBe(-43);
    });

    it('keeps explicit Off when effective AGC turns on', () => {
      useAudioSettingsStore.setState({
        autoGainControl: false,
        musicMode: false,
        noiseGateMode: 'off',
      });
      useDraftSettingsStore.getState().initialize();
      useDraftSettingsStore.getState().setAudioDraft('autoGainControl', true);
      expect(useDraftSettingsStore.getState().drafts.audio.noiseGateMode).toBeUndefined();
      expect(useDraftSettingsStore.getState().drafts.audio.autoGainControl).toBe(true);
    });

    it('switches Manual Calibrate to Dynamic when Music Mode turns off with saved AGC on', () => {
      useAudioSettingsStore.setState({
        autoGainControl: true,
        musicMode: true,
        noiseGateMode: 'manualCalibrate',
        noiseGateLevel: -47,
      });
      useDraftSettingsStore.getState().initialize();
      useDraftSettingsStore.getState().setAudioDraft('musicMode', false);
      expect(useDraftSettingsStore.getState().drafts.audio.noiseGateMode).toBe('dynamic');
      expect(useAudioSettingsStore.getState().noiseGateLevel).toBe(-47);
    });

    it.each([
      [false, 'autoCalibrate'],
      [true, 'dynamic'],
    ] as const)(
      'normalizes Auto Calibrate with effective AGC=%s to %s',
      (autoGainControl, expected) => {
        useAudioSettingsStore.setState({
          autoGainControl,
          musicMode: false,
          noiseGateMode: 'off',
        });
        useDraftSettingsStore.getState().initialize();
        useDraftSettingsStore.getState().setAudioDraft('noiseGateMode', 'autoCalibrate');
        expect(useDraftSettingsStore.getState().drafts.audio.noiseGateMode).toBe(expected);
        expect(useAudioSettingsStore.getState().noiseGateMode).toBe('off');
      }
    );
  });

  describe('setVideoDraft', () => {
    it('records a video draft when value differs from snapshot', () => {
      useDraftSettingsStore.getState().initialize();

      useDraftSettingsStore.getState().setVideoDraft('cameraPreset', '720p30');
      expect(useDraftSettingsStore.getState().drafts.video.cameraPreset).toBe('720p30');
    });

    it('removes draft when value reverts to snapshot', () => {
      useDraftSettingsStore.getState().initialize();
      const snapshotPreset = useDraftSettingsStore.getState().snapshot!.video.cameraPreset;

      useDraftSettingsStore.getState().setVideoDraft('cameraPreset', '720p30');
      useDraftSettingsStore.getState().setVideoDraft('cameraPreset', snapshotPreset);
      expect(useDraftSettingsStore.getState().drafts.video.cameraPreset).toBeUndefined();
    });

    it('does nothing if no snapshot exists', () => {
      useDraftSettingsStore.getState().setVideoDraft('cameraPreset', '720p30');
      expect(useDraftSettingsStore.getState().drafts.video.cameraPreset).toBeUndefined();
    });
  });

  describe('setTtsDraft', () => {
    it('records a TTS draft when value differs from snapshot', () => {
      useDraftSettingsStore.getState().initialize();

      useDraftSettingsStore.getState().setTtsDraft('ttsEnabled', true);
      expect(useDraftSettingsStore.getState().drafts.tts.ttsEnabled).toBe(true);
    });

    it('removes draft when value reverts to snapshot', () => {
      useDraftSettingsStore.getState().initialize();
      const snapshotEnabled = useDraftSettingsStore.getState().snapshot!.tts.ttsEnabled;

      useDraftSettingsStore.getState().setTtsDraft('ttsEnabled', !snapshotEnabled);
      useDraftSettingsStore.getState().setTtsDraft('ttsEnabled', snapshotEnabled);
      expect(useDraftSettingsStore.getState().drafts.tts.ttsEnabled).toBeUndefined();
    });

    it('does nothing if no snapshot exists', () => {
      useDraftSettingsStore.getState().setTtsDraft('ttsEnabled', true);
      expect(useDraftSettingsStore.getState().drafts.tts.ttsEnabled).toBeUndefined();
    });
  });

  // ── batchSetAudioDrafts ───────────────────────────────────────────────

  describe('batchSetAudioDrafts', () => {
    it('sets multiple audio drafts at once', () => {
      useDraftSettingsStore.getState().initialize();

      useDraftSettingsStore.getState().batchSetAudioDrafts({
        inputVolume: 50,
        outputVolume: 75,
        noiseCancellation: false,
      });

      const drafts = useDraftSettingsStore.getState().drafts.audio;
      expect(drafts.inputVolume).toBe(50);
      expect(drafts.outputVolume).toBe(75);
    });

    it('only records entries that differ from snapshot', () => {
      useDraftSettingsStore.getState().initialize();
      const snapshot = useDraftSettingsStore.getState().snapshot!.audio;

      useDraftSettingsStore.getState().batchSetAudioDrafts({
        inputVolume: snapshot.inputVolume, // same as snapshot - should not be drafted
        outputVolume: snapshot.outputVolume + 10, // different - should be drafted
      });

      const drafts = useDraftSettingsStore.getState().drafts.audio;
      expect(drafts.inputVolume).toBeUndefined();
      expect(drafts.outputVolume).toBe(snapshot.outputVolume + 10);
    });

    it('removes existing drafts when batch values match snapshot', () => {
      useDraftSettingsStore.getState().initialize();
      const snapshot = useDraftSettingsStore.getState().snapshot!.audio;

      // First set a draft
      useDraftSettingsStore.getState().setAudioDraft('inputVolume', 50);
      expect(useDraftSettingsStore.getState().drafts.audio.inputVolume).toBe(50);

      // Then batch set with snapshot value
      useDraftSettingsStore.getState().batchSetAudioDrafts({
        inputVolume: snapshot.inputVolume,
      });
      expect(useDraftSettingsStore.getState().drafts.audio.inputVolume).toBeUndefined();
    });

    it('does nothing if no snapshot exists', () => {
      useDraftSettingsStore.getState().batchSetAudioDrafts({ inputVolume: 50 });
      expect(useDraftSettingsStore.getState().drafts.audio.inputVolume).toBeUndefined();
    });
  });

  // ── stashAndSwapAudioMode ─────────────────────────────────────────────

  describe('stashAndSwapAudioMode', () => {
    it.each([false, true])(
      'keeps an Advanced FEC headroom choice of %s after applying a Basic tier',
      async (savedHeadroom) => {
        useAudioSettingsStore.setState({
          advancedMode: true,
          autoGainControl: false,
          adaptivePtime: true,
          fecHeadroom: savedHeadroom,
        });
        useDraftSettingsStore.getState().initialize();
        useDraftSettingsStore.getState().stashAndSwapAudioMode(false, 'standard');
        useAudioSettingsStore.getState().setAdvancedMode(false);
        await useDraftSettingsStore.getState().apply();

        expect(useAudioSettingsStore.getState()).toMatchObject({
          autoGainControl: false,
          adaptivePtime: true,
          fecHeadroom: savedHeadroom,
        });
        // Reopening Advanced after saving Basic must not inherit tier FEC.
        useDraftSettingsStore.getState().teardown();
        useAudioSettingsStore.getState().setAdvancedMode(true);
        useDraftSettingsStore.getState().initialize();
        expect(useDraftSettingsStore.getState().snapshot?.audio.fecHeadroom).toBe(savedHeadroom);
      }
    );

    // Advanced DTX (silenceDetection) is the user's Advanced preference. Basic mode
    // resolves DTX from the tier at runtime (voiceService), so a Basic tier change
    // must not also write it into the drafts. 'standard' has opusDtx: true.
    it('drafts no silenceDetection when a Basic tier is applied', () => {
      useAudioSettingsStore.setState({ advancedMode: true, silenceDetection: false });
      useDraftSettingsStore.getState().initialize();

      useDraftSettingsStore.getState().stashAndSwapAudioMode(false, 'standard');

      expect(useDraftSettingsStore.getState().drafts.audio).not.toHaveProperty('silenceDetection');
    });

    it('keeps an Advanced DTX choice of off after a Basic tier with DTX is applied and saved', async () => {
      useAudioSettingsStore.setState({ advancedMode: true, silenceDetection: false });
      useDraftSettingsStore.getState().initialize();
      useDraftSettingsStore.getState().stashAndSwapAudioMode(false, 'standard');
      useAudioSettingsStore.getState().setAdvancedMode(false);
      await useDraftSettingsStore.getState().apply();
      expect(useAudioSettingsStore.getState().silenceDetection).toBe(false);

      // A new settings session, then back to Advanced: the saved choice survives.
      useDraftSettingsStore.getState().teardown();
      useAudioSettingsStore.getState().setAdvancedMode(true);
      useDraftSettingsStore.getState().initialize();
      expect(useDraftSettingsStore.getState().snapshot?.audio.silenceDetection).toBe(false);
      expect(useAudioSettingsStore.getState().silenceDetection).toBe(false);
    });

    it('stashes basic values when switching to advanced', () => {
      useDraftSettingsStore.getState().initialize();

      useDraftSettingsStore.getState().stashAndSwapAudioMode(true, 'standard');

      // Basic stash should now have values
      expect(useDraftSettingsStore.getState().audioBasicStash).not.toBeNull();
    });

    it('stashes advanced values when switching to basic', () => {
      useDraftSettingsStore.getState().initialize();

      useDraftSettingsStore.getState().stashAndSwapAudioMode(false, 'standard');

      expect(useDraftSettingsStore.getState().audioAdvancedStash).not.toBeNull();
    });

    it('restores advanced stash when switching to advanced mode', () => {
      useDraftSettingsStore.getState().initialize();
      const snapshot = useDraftSettingsStore.getState().snapshot!.audio;

      // First switch to basic (stashes current as advanced)
      useDraftSettingsStore
        .getState()
        .setAudioDraft('silenceDetection', !snapshot.silenceDetection);
      useDraftSettingsStore.getState().stashAndSwapAudioMode(false, 'standard');

      // Then switch back to advanced (should restore the advanced stash)
      useDraftSettingsStore.getState().stashAndSwapAudioMode(true, 'standard');

      // The advanced stash had silenceDetection toggled, should be restored
      expect(useDraftSettingsStore.getState().audioBasicStash).not.toBeNull();
    });

    it('applies tier defaults when switching to basic with no basic stash', () => {
      useDraftSettingsStore.getState().initialize();

      // Switch to basic without any prior basic stash
      useDraftSettingsStore.getState().stashAndSwapAudioMode(false, 'standard');

      // Advanced stash should be saved
      expect(useDraftSettingsStore.getState().audioAdvancedStash).not.toBeNull();
    });

    it('restores basic stash when switching to basic and stash exists', () => {
      useDraftSettingsStore.getState().initialize();

      // Switch to advanced (stashes basic)
      useDraftSettingsStore.getState().stashAndSwapAudioMode(true, 'standard');
      expect(useDraftSettingsStore.getState().audioBasicStash).not.toBeNull();

      // Switch back to basic (should restore basic stash)
      useDraftSettingsStore.getState().stashAndSwapAudioMode(false, 'standard');
      expect(useDraftSettingsStore.getState().audioAdvancedStash).not.toBeNull();
    });

    it('does nothing if no snapshot exists', () => {
      useDraftSettingsStore.getState().stashAndSwapAudioMode(true, 'standard');
      expect(useDraftSettingsStore.getState().audioBasicStash).toBeNull();
    });
  });

  // ── apply ─────────────────────────────────────────────────────────────

  describe('apply', () => {
    it('does nothing if no snapshot', () => {
      // Apply with no snapshot is a no-op and must not throw
      expect(() => useDraftSettingsStore.getState().apply()).not.toThrow();
      // And no stash should have been written
      expect(useDraftSettingsStore.getState().audioBasicStash).toBeNull();
    });

    it('pushes audio drafts to the real audio store', () => {
      useDraftSettingsStore.getState().initialize();
      useDraftSettingsStore.getState().setAudioDraft('inputVolume', 42);
      useDraftSettingsStore.getState().apply();

      expect(useAudioSettingsStore.getState().inputVolume).toBe(42);
    });

    it('applies gate settings with one atomic audio-store notification', () => {
      useAudioSettingsStore.setState({
        autoGainControl: false,
        musicMode: false,
        noiseGateMode: 'manualCalibrate',
        noiseGateLevel: -50,
      });
      useDraftSettingsStore.getState().initialize();
      useDraftSettingsStore.getState().setAudioDraft('autoGainControl', true);
      useDraftSettingsStore.getState().setAudioDraft('noiseGateLevel', -46);
      const listener = vi.fn();
      const unsubscribe = useAudioSettingsStore.subscribe(listener);

      useDraftSettingsStore.getState().apply();
      unsubscribe();

      expect(listener).toHaveBeenCalledTimes(1);
      expect(useAudioSettingsStore.getState()).toMatchObject({
        autoGainControl: true,
        noiseGateMode: 'dynamic',
        noiseGateLevel: -46,
      });
    });

    it('pushes TTS drafts to the real TTS store', () => {
      useDraftSettingsStore.getState().initialize();
      useDraftSettingsStore.getState().setTtsDraft('ttsEnabled', true);
      useDraftSettingsStore.getState().setTtsDraft('ttsRate', 1.5);
      useDraftSettingsStore.getState().apply();

      expect(useTTSSettingsStore.getState().ttsEnabled).toBe(true);
      expect(useTTSSettingsStore.getState().ttsRate).toBe(1.5);
    });

    it('clears drafts after apply', () => {
      useDraftSettingsStore.getState().initialize();
      useDraftSettingsStore.getState().setAudioDraft('inputVolume', 42);
      useDraftSettingsStore.getState().apply();

      const { drafts } = useDraftSettingsStore.getState();
      expect(Object.keys(drafts.audio)).toHaveLength(0);
    });

    it('re-captures a fresh snapshot after apply', () => {
      useDraftSettingsStore.getState().initialize();

      useDraftSettingsStore.getState().setAudioDraft('inputVolume', 42);
      useDraftSettingsStore.getState().apply();

      const newSnapshot = useDraftSettingsStore.getState().snapshot;
      expect(newSnapshot).not.toBeNull();
      // The new snapshot should reflect the applied changes
      expect(newSnapshot?.audio.inputVolume).toBe(42);
    });

    it('keeps mode stashes across apply', () => {
      useDraftSettingsStore.getState().initialize();
      useDraftSettingsStore.getState().stashAndSwapAudioMode(true, 'standard');

      const basicStash = useDraftSettingsStore.getState().audioBasicStash;
      useDraftSettingsStore.getState().apply();

      // Mode stashes should survive apply
      expect(useDraftSettingsStore.getState().audioBasicStash).toEqual(basicStash);
    });
  });

  // ── revert ────────────────────────────────────────────────────────────

  describe('apply after a sync from another device', () => {
    it('drops a draft that the other device saved too, and keeps the audio baseline', () => {
      useDraftSettingsStore.getState().initialize();
      const audio = useDraftSettingsStore.getState().snapshot?.audio;
      useDraftSettingsStore.getState().setAppearanceDraft('theme', 'light');
      adoptSyncedAppearance({ theme: 'light' });

      expect(useDraftSettingsStore.getState().drafts.appearance).toEqual({});
      // Noise gate calibration compares this reference and stops when it changes.
      expect(useDraftSettingsStore.getState().snapshot?.audio).toBe(audio);
    });

    it('keeps the palette the user applied, and shows Custom as selected', async () => {
      const saved = { background: '#101010', accentPrimary: '#202020', accentSecondary: '#303030' };
      const edited = { ...saved, accentPrimary: '#ff0000' };
      useSettingsStore.getState().setCustomColors(saved);
      useDraftSettingsStore.getState().initialize();
      // The colour inputs draft only the palette, never the scheme.
      useDraftSettingsStore.getState().setAppearanceDraft('customColors', edited);
      adoptSyncedAppearance({ colorScheme: 'hacker', theme: 'light' });
      expect(useDraftSettingsStore.getState().drafts.appearance.colorScheme).toBe('custom');

      await useDraftSettingsStore.getState().apply();

      expect(useSettingsStore.getState().appearance).toMatchObject({
        colorScheme: 'custom',
        customColors: edited,
        theme: 'light',
      });
    });
  });

  describe('revert', () => {
    it('clears all drafts', () => {
      useDraftSettingsStore.getState().initialize();
      useDraftSettingsStore.getState().setAudioDraft('inputVolume', 42);
      useDraftSettingsStore.getState().setTtsDraft('ttsEnabled', true);

      useDraftSettingsStore.getState().revert();

      const { drafts } = useDraftSettingsStore.getState();
      expect(Object.keys(drafts.audio)).toHaveLength(0);
      expect(Object.keys(drafts.tts)).toHaveLength(0);
    });

    it('clears mode stashes', () => {
      useDraftSettingsStore.getState().initialize();
      useDraftSettingsStore.getState().stashAndSwapAudioMode(true, 'standard');

      useDraftSettingsStore.getState().revert();

      expect(useDraftSettingsStore.getState().audioBasicStash).toBeNull();
      expect(useDraftSettingsStore.getState().audioAdvancedStash).toBeNull();
    });

    it('restores appearance from snapshot', () => {
      useSettingsStore.getState().setTheme('dark');
      useDraftSettingsStore.getState().initialize();

      // Change theme via draft (writes through to real store)
      useDraftSettingsStore.getState().setAppearanceDraft('theme', 'light');
      expect(useSettingsStore.getState().appearance.theme).toBe('light');

      useDraftSettingsStore.getState().revert();
      expect(useSettingsStore.getState().appearance.theme).toBe('dark');
    });

    // Regression (reported 2026-12-23): the restore replayed setCustomColors, which also
    // selects the 'custom' scheme, so a saved palette hijacked every Revert.
    describe.each(['revert', 'teardown'] as const)('%s with a custom palette', (action) => {
      const saved = { background: '#101010', accentPrimary: '#202020', accentSecondary: '#303030' };
      const edited = { ...saved, accentPrimary: '#ff0000' };
      const discard = () => useDraftSettingsStore.getState()[action]();

      it('keeps the preset scheme and the saved palette', () => {
        useSettingsStore.getState().setCustomColors(saved);
        useSettingsStore.getState().setColorScheme('concord');
        useDraftSettingsStore.getState().initialize();

        useDraftSettingsStore.getState().setAppearanceDraft('compactMode', true);
        discard();

        expect(useSettingsStore.getState().appearance).toMatchObject({
          colorScheme: 'concord',
          customColors: saved,
          compactMode: false,
        });
      });

      it('restores the custom scheme and palette when custom was applied', () => {
        useSettingsStore.getState().setCustomColors(saved);
        useDraftSettingsStore.getState().initialize();

        useDraftSettingsStore.getState().setAppearanceDraft('customColors', edited);
        useDraftSettingsStore.getState().setAppearanceDraft('colorScheme', 'concord');
        discard();

        expect(useSettingsStore.getState().appearance).toMatchObject({
          colorScheme: 'custom',
          customColors: saved,
        });
      });

      it('keeps a palette another device synced while Settings was open', () => {
        useDraftSettingsStore.getState().initialize();
        useDraftSettingsStore.getState().setAppearanceDraft('compactMode', true);
        adoptSyncedAppearance({ customColors: saved });
        discard();

        expect(useSettingsStore.getState().appearance).toMatchObject({
          colorScheme: 'concord',
          customColors: saved,
          compactMode: false,
        });
      });

      it('returns to a synced palette when it was edited afterwards', () => {
        useDraftSettingsStore.getState().initialize();
        adoptSyncedAppearance({ customColors: saved });
        useDraftSettingsStore.getState().setAppearanceDraft('customColors', edited);
        useDraftSettingsStore.getState().setAppearanceDraft('colorScheme', 'custom');
        discard();

        expect(useSettingsStore.getState().appearance).toMatchObject({
          colorScheme: 'concord',
          customColors: saved,
        });
      });

      it('keeps a theme, scheme and font size another device chose', () => {
        useDraftSettingsStore.getState().initialize();
        useDraftSettingsStore.getState().setAppearanceDraft('compactMode', true);
        const synced = { theme: 'light', colorScheme: 'hacker', fontSize: 'large' } as const;
        adoptSyncedAppearance(synced);
        discard();

        expect(useSettingsStore.getState().appearance).toMatchObject({
          ...synced,
          compactMode: false,
        });
      });

      it.each(['before', 'after'] as const)(
        'returns to a theme and palette synced %s the user previewed them',
        (when) => {
          const preview = () => {
            useDraftSettingsStore.getState().setAppearanceDraft('theme', 'system');
            useDraftSettingsStore.getState().setAppearanceDraft('customColors', edited);
          };
          const synced = { theme: 'light', colorScheme: 'hacker', customColors: saved } as const;
          useDraftSettingsStore.getState().initialize();
          if (when === 'after') preview();
          adoptSyncedAppearance(synced);
          if (when === 'before') preview();
          expect(useSettingsStore.getState().appearance).toMatchObject({
            theme: 'system',
            colorScheme: 'custom',
            customColors: edited,
          });
          discard();

          expect(useSettingsStore.getState().appearance).toMatchObject(synced);
        }
      );

      it('drops a first palette that was never applied', () => {
        useDraftSettingsStore.getState().initialize();

        useDraftSettingsStore.getState().setAppearanceDraft('customColors', edited);
        useDraftSettingsStore.getState().setAppearanceDraft('colorScheme', 'custom');
        discard();

        expect(useSettingsStore.getState().appearance).toMatchObject({
          colorScheme: 'concord',
          customColors: null,
        });
      });
    });

    it('preserves snapshot after revert (page still open)', () => {
      useDraftSettingsStore.getState().initialize();
      useDraftSettingsStore.getState().revert();
      expect(useDraftSettingsStore.getState().snapshot).not.toBeNull();
    });

    it('restores Manual Calibrate draft after the AGC transition is reverted', () => {
      useAudioSettingsStore.setState({
        autoGainControl: false,
        musicMode: false,
        noiseGateMode: 'manualCalibrate',
        noiseGateLevel: -44,
      });
      useDraftSettingsStore.getState().initialize();
      useDraftSettingsStore.getState().setAudioDraft('autoGainControl', true);
      expect(useDraftSettingsStore.getState().drafts.audio.noiseGateMode).toBe('dynamic');

      useDraftSettingsStore.getState().revert();

      expect(useAudioSettingsStore.getState()).toMatchObject({
        autoGainControl: false,
        musicMode: false,
        noiseGateMode: 'manualCalibrate',
        noiseGateLevel: -44,
      });
    });

    // Regression: every settable appearance key must be restored to its
    // snapshot value on revert — not just the originally-listed ones.
    // The first version of restoreAppearanceFromSnapshot hand-listed the 5
    // setters it knew about and silently missed `highContrast` + `uiScale`
    // when those were added in #489, so toggling either then clicking Revert
    // would reset the slider/toggle UI position but leave the DOM in the
    // modified state (because the draft preview's write-through to the real
    // store was never undone). Revert now restores every previewed key from
    // the snapshot, so future additions can't regress this.
    it('restores highContrast and uiScale on revert (regression)', () => {
      useSettingsStore.getState().setHighContrast(false);
      useSettingsStore.getState().setUiScale(1);
      useDraftSettingsStore.getState().initialize();

      // Live-preview modifications via draft writes — these write through to
      // the real store immediately (the draft store's intended behavior).
      useDraftSettingsStore.getState().setAppearanceDraft('highContrast', true);
      useDraftSettingsStore.getState().setAppearanceDraft('uiScale', 1.25);
      expect(useSettingsStore.getState().appearance.highContrast).toBe(true);
      expect(useSettingsStore.getState().appearance.uiScale).toBe(1.25);

      useDraftSettingsStore.getState().revert();

      // Real store must reflect the snapshot, not the modified live values.
      expect(useSettingsStore.getState().appearance.highContrast).toBe(false);
      expect(useSettingsStore.getState().appearance.uiScale).toBe(1);
    });
  });

  // ── Edge cases ────────────────────────────────────────────────────────

  describe('edge cases', () => {
    it('multiple initialize calls reset cleanly', () => {
      useDraftSettingsStore.getState().initialize();
      useDraftSettingsStore.getState().setAudioDraft('inputVolume', 42);

      // Re-initialize should reset everything
      useDraftSettingsStore.getState().initialize();
      expect(Object.keys(useDraftSettingsStore.getState().drafts.audio)).toHaveLength(0);
    });

    it('apply then set new draft works', () => {
      useDraftSettingsStore.getState().initialize();
      useDraftSettingsStore.getState().setAudioDraft('inputVolume', 42);
      useDraftSettingsStore.getState().apply();

      // Now input volume in snapshot is 42
      useDraftSettingsStore.getState().setAudioDraft('inputVolume', 60);
      expect(useDraftSettingsStore.getState().drafts.audio.inputVolume).toBe(60);

      // Setting back to 42 (now the snapshot value) should remove the draft
      useDraftSettingsStore.getState().setAudioDraft('inputVolume', 42);
      expect(useDraftSettingsStore.getState().drafts.audio.inputVolume).toBeUndefined();
    });

    it('setting the same draft multiple times only keeps latest', () => {
      useDraftSettingsStore.getState().initialize();
      useDraftSettingsStore.getState().setAudioDraft('inputVolume', 10);
      useDraftSettingsStore.getState().setAudioDraft('inputVolume', 20);
      useDraftSettingsStore.getState().setAudioDraft('inputVolume', 30);
      expect(useDraftSettingsStore.getState().drafts.audio.inputVolume).toBe(30);
    });
  });

  // ── setSyncSuppressed integration ─────────────────────────────────────

  describe('setSyncSuppressed integration', () => {
    beforeEach(() => {
      setSyncSuppressedSpy.mockClear();
    });

    it('initialize calls setSyncSuppressed(true)', () => {
      useDraftSettingsStore.getState().initialize();
      expect(setSyncSuppressedSpy).toHaveBeenCalledWith(true);
    });

    it('teardown calls setSyncSuppressed(false)', () => {
      useDraftSettingsStore.getState().initialize();
      setSyncSuppressedSpy.mockClear();

      useDraftSettingsStore.getState().teardown();
      expect(setSyncSuppressedSpy).toHaveBeenCalledWith(false);
    });

    it('apply temporarily lifts suppression then re-enables it', () => {
      useDraftSettingsStore.getState().initialize();
      setSyncSuppressedSpy.mockClear();

      useDraftSettingsStore.getState().setAudioDraft('inputVolume', 42);
      useDraftSettingsStore.getState().apply();

      // apply calls setSyncSuppressed(false) then setSyncSuppressed(true)
      const calls = setSyncSuppressedSpy.mock.calls.map((c: [boolean]) => c[0]);
      expect(calls).toContain(false);
      expect(calls).toContain(true);
      // The last call should re-enable suppression
      expect(calls[calls.length - 1]).toBe(true);
    });
  });
});

describe('autoTuneInScreenShares draft flow (#2088)', () => {
  it('drafts and applies to videoSettingsStore', () => {
    useDraftSettingsStore.getState().initialize();
    useDraftSettingsStore.getState().setVideoDraft('autoTuneInScreenShares', true);
    expect(useDraftSettingsStore.getState().drafts.video.autoTuneInScreenShares).toBe(true);

    useDraftSettingsStore.getState().apply();
    expect(useVideoSettingsStore.getState().autoTuneInScreenShares).toBe(true);
  });

  it('revert discards an un-applied draft', () => {
    useVideoSettingsStore.getState().setAutoTuneInScreenShares(false);
    useDraftSettingsStore.getState().initialize();
    useDraftSettingsStore.getState().setVideoDraft('autoTuneInScreenShares', true);
    useDraftSettingsStore.getState().revert();
    expect(useVideoSettingsStore.getState().autoTuneInScreenShares).toBe(false);
    expect(useDraftSettingsStore.getState().drafts.video.autoTuneInScreenShares).toBeUndefined();
  });
});

describe('Auto calibration draft policy', () => {
  beforeEach(() => {
    useAudioSettingsStore.setState({
      musicMode: false,
      autoGainControl: false,
      noiseGateMode: 'manualCalibrate',
      noiseGateLevel: -50,
      inputVolume: 135,
    });
    useDraftSettingsStore.getState().initialize();
  });

  it.each(['single', 'batch'] as const)(
    'retains Auto and proposed threshold through %s drafting and Apply',
    async (method) => {
      if (method === 'single') {
        useDraftSettingsStore.getState().setAudioDraft('noiseGateMode', 'autoCalibrate');
        useDraftSettingsStore.getState().setAudioDraft('noiseGateLevel', -47);
      } else {
        useDraftSettingsStore
          .getState()
          .batchSetAudioDrafts({ noiseGateMode: 'autoCalibrate', noiseGateLevel: -47 });
      }
      expect(useDraftSettingsStore.getState().drafts.audio).toMatchObject({
        noiseGateMode: 'autoCalibrate',
        noiseGateLevel: -47,
      });
      expect(useAudioSettingsStore.getState()).toMatchObject({
        noiseGateMode: 'manualCalibrate',
        noiseGateLevel: -50,
      });
      await useDraftSettingsStore.getState().apply();
      expect(useAudioSettingsStore.getState()).toMatchObject({
        noiseGateMode: 'autoCalibrate',
        noiseGateLevel: -47,
        inputVolume: 135,
      });
    }
  );

  it.each(['single', 'batch'] as const)(
    'normalizes a %s Auto draft atomically when AGC is enabled',
    (method) => {
      useDraftSettingsStore.getState().setAudioDraft('noiseGateMode', 'autoCalibrate');
      expect(useDraftSettingsStore.getState().drafts.audio.noiseGateMode).toBe('autoCalibrate');
      const listener = vi.fn();
      const unsubscribe = useDraftSettingsStore.subscribe(listener);
      if (method === 'single')
        useDraftSettingsStore.getState().setAudioDraft('autoGainControl', true);
      else
        useDraftSettingsStore
          .getState()
          .batchSetAudioDrafts({ autoGainControl: true, noiseGateMode: 'autoCalibrate' });
      unsubscribe();
      expect(listener).toHaveBeenCalledTimes(1);
      expect(listener.mock.calls[0][0].drafts.audio).toMatchObject({
        autoGainControl: true,
        noiseGateMode: 'dynamic',
      });
      expect(useAudioSettingsStore.getState().autoGainControl).toBe(false);
    }
  );

  it('permits Auto with stored AGC on in a Music Mode batch', () => {
    useDraftSettingsStore.getState().batchSetAudioDrafts({
      musicMode: true,
      autoGainControl: true,
      noiseGateMode: 'autoCalibrate',
    });
    expect(useDraftSettingsStore.getState().drafts.audio).toMatchObject({
      musicMode: true,
      autoGainControl: true,
      noiseGateMode: 'autoCalibrate',
    });
  });

  it.each(['revert', 'teardown'] as const)(
    '%s discards the proposed threshold and Auto selection without persisting them',
    (action) => {
      useDraftSettingsStore
        .getState()
        .batchSetAudioDrafts({ noiseGateMode: 'autoCalibrate', noiseGateLevel: -47 });
      expect(useDraftSettingsStore.getState().drafts.audio.noiseGateMode).toBe('autoCalibrate');
      useDraftSettingsStore.getState()[action]();
      expect(useDraftSettingsStore.getState().drafts.audio).toEqual({});
      expect(useAudioSettingsStore.getState()).toMatchObject({
        noiseGateMode: 'manualCalibrate',
        noiseGateLevel: -50,
        inputVolume: 135,
      });
    }
  );
});
