import { createStore } from '../../utils/runtime/createStore';
import {
  useSettingsStore,
  syncColorSchemeToServer,
  type AppearanceSettings,
  type CustomColors,
} from './settingsStore';
import { runWithSyncSuppressed, setSyncSuppressed } from './colorSyncSuppression';
import {
  effectiveNoiseGateMode,
  useAudioSettingsStore,
  type AudioSettings,
} from '../audio/audioSettingsStore';
import { useVideoSettingsStore, type VideoSettings } from '../voice/videoSettingsStore';
import { useTTSSettingsStore, type TTSSettings } from '../audio/ttsSettingsStore';
import { AUDIO_QUALITY_TIERS, type AudioQualityTier } from '../voice/voiceStore';

// ---------------------------------------------------------------------------
// Draftable types — exclude UI-only toggles and system-detected fields
// ---------------------------------------------------------------------------

export type DraftableAudioSettings = Omit<AudioSettings, 'advancedMode'>;
export type DraftableVideoSettings = Omit<
  VideoSettings,
  | 'videoAdvancedMode'
  | 'codecCapabilities'
  | 'gpuInfo'
  | 'gpuInfoStatus'
  | 'systemHdr'
  | 'webrtcHwByMime'
>;
export type DraftableTTSSettings = TTSSettings;
export type DraftableAppearanceSettings = AppearanceSettings;

// ---------------------------------------------------------------------------
// Draftable key lists (used for snapshotting)
// ---------------------------------------------------------------------------

const AUDIO_DRAFTABLE_KEYS: (keyof DraftableAudioSettings)[] = [
  'noiseCancellation',
  'echoCancellation',
  'autoGainControl',
  'noiseGateMode',
  'noiseGateLevel',
  'musicMode',
  'frameSize',
  'silenceDetection',
  'stereoOverride',
  'inlineFec',
  'fecHeadroom',
  'opusNack',
  'adaptivePtime',
  'audioPriority',
  'inputVolume',
  'outputVolume',
  'quietBoost',
  'quietBoostThreshold',
  'networkType',
  'packetLossWarningThreshold',
];

const VIDEO_DRAFTABLE_KEYS: (keyof DraftableVideoSettings)[] = [
  'cameraPreset',
  'cameraBitrate',
  'preferredVideoCodec',
  'cameraPriority',
  'screenResolution',
  'screenFrameRate',
  'screenContentType',
  'screenSharePriority',
  'screenShareBitrate',
  'degradationPreference',
  'scalabilityMode',
  'hardwareAcceleration',
  'hdrEncoding',
  'prioritizeHdrCodecs',
  'supportSvc',
  'supportSimulcast',
  'autoTuneInScreenShares',
];

const TTS_DRAFTABLE_KEYS: (keyof DraftableTTSSettings)[] = [
  'ttsEnabled',
  'ttsSendEnabled',
  'ttsVoice',
  'ttsRate',
  'ttsVolume',
];

// Audio fields that differ between Basic and Advanced modes (tier-controlled in Basic).
// FEC headroom and DTX (silenceDetection) stay the user's Advanced preferences: Basic mode
// reads both from the tier directly, so writing them here would overwrite the Advanced choice.
const AUDIO_MODE_KEYS: (keyof DraftableAudioSettings)[] = [
  'inlineFec',
  'frameSize',
  'stereoOverride',
];

// ---------------------------------------------------------------------------
// Snapshot type
// ---------------------------------------------------------------------------

interface SettingsSnapshot {
  appearance: AppearanceSettings;
  audio: DraftableAudioSettings;
  video: DraftableVideoSettings;
  tts: DraftableTTSSettings;
  contentProtection: boolean;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function pickKeys<T extends object>(source: T, keys: (keyof T)[]): Partial<T> {
  const result: Partial<T> = {};
  for (const k of keys) {
    result[k] = source[k];
  }
  return result;
}

/**
 * Merge stashed values back into drafts for mode-dependent keys.
 * If a stashed value matches the snapshot, remove the draft (no change needed).
 * Otherwise, set the draft to the stashed value.
 */
function restoreStashIntoDrafts(
  newDrafts: Partial<DraftableAudioSettings>,
  stash: Partial<DraftableAudioSettings>,
  snapshot: DraftableAudioSettings
): void {
  for (const k of AUDIO_MODE_KEYS) {
    if (!(k in stash)) continue;
    if (deepEqual(stash[k], snapshot[k])) {
      delete newDrafts[k];
    } else {
      (newDrafts as Record<string, unknown>)[k] = stash[k];
    }
  }
}

/**
 * Apply tier defaults into drafts when no basic stash exists.
 */
function applyTierDefaultsToDrafts(
  newDrafts: Partial<DraftableAudioSettings>,
  qualityTier: AudioQualityTier,
  snapshot: DraftableAudioSettings
): void {
  const tc = AUDIO_QUALITY_TIERS[qualityTier];
  const tierDefaults: Partial<DraftableAudioSettings> = {
    inlineFec: tc.opusFec,
    frameSize: 0,
    stereoOverride: null,
  };
  for (const [k, v] of Object.entries(tierDefaults)) {
    const key = k as keyof DraftableAudioSettings;
    if (deepEqual(v, snapshot[key])) {
      delete newDrafts[key];
    } else {
      (newDrafts as Record<string, unknown>)[k] = v;
    }
  }
}

/** Restore appearance settings from a snapshot back to the real store.
 *
 * Writes the values directly instead of replaying the `set<Key>` setters. A setter
 * can carry a side effect that belongs to a user's edit, not to an undo:
 * `setCustomColors` also selects the 'custom' scheme, so replaying a saved palette
 * switched every Revert to it. A key added later is restored without extra work.
 *
 * Only previewed keys are restored: preferences sync can deliver the others from another
 * device while Settings is open, and undoing them would push the loss to the server. */
function restoreAppearanceFromSnapshot(snapshot: SettingsSnapshot, drafts: DraftOverlays): void {
  const keys = previewedKeys(drafts);
  if (keys.length === 0) return;
  const saved = pickKeys(structuredClone(snapshot.appearance), keys);
  useSettingsStore.setState((state) => ({ appearance: { ...state.appearance, ...saved } }));
}

/** Keys an open preview has written to the live store. Previewing a palette also selects
 * the 'custom' scheme, so it covers both. */
function previewedKeys(drafts: DraftOverlays): (keyof AppearanceSettings)[] {
  const keys = new Set(Object.keys(drafts.appearance) as (keyof AppearanceSettings)[]);
  if (keys.has('customColors')) keys.add('colorScheme');
  return [...keys];
}

/** The appearance the user has saved: the live store without an open preview. */
export function savedAppearance(): AppearanceSettings {
  const { appearance } = useSettingsStore.getState();
  const { snapshot, drafts } = useDraftSettingsStore.getState();
  if (!snapshot) return appearance;
  return { ...appearance, ...pickKeys(snapshot.appearance, previewedKeys(drafts)) };
}

/** Take settings another device saved. An open preview stays on screen, and Revert
 * returns to the new values. */
export function adoptSyncedAppearance(patch: Partial<AppearanceSettings>): void {
  const { appearance } = useSettingsStore.getState();
  const { snapshot, drafts } = useDraftSettingsStore.getState();
  if (!snapshot) {
    runWithSyncSuppressed(() => {
      useSettingsStore.setState({ appearance: { ...appearance, ...patch } });
    });
    return;
  }
  const preview = pickKeys(appearance, previewedKeys(drafts));
  const saved = { ...snapshot.appearance, ...patch };
  // Settings renders snapshot + drafts, so the scheme a palette preview selected must be a
  // draft too, or the controls would show the synced scheme over the preview. A draft the
  // other device has saved as well is no longer a change.
  const changed = (Object.keys(preview) as (keyof AppearanceSettings)[]).filter(
    (key) => !deepEqual(preview[key], saved[key])
  );
  useDraftSettingsStore.setState({
    snapshot: { ...snapshot, appearance: saved },
    drafts: { ...drafts, appearance: pickKeys(preview, changed) },
  });
  runWithSyncSuppressed(() => {
    useSettingsStore.setState({ appearance: { ...appearance, ...patch, ...preview } });
  });
}

/** Preferences sync waits 3 s before it uploads, and longer after a failed upload. The waiting
 * changes are only in memory, so a relaunch would drop them: the next start would then
 * restore the old server copy over what was just applied. The time limit keeps an offline client able to relaunch. */
async function uploadBeforeRelaunch(): Promise<void> {
  const upload = import('../../services/system/preferencesSync').then((m) =>
    m.preferencesSyncService.flushPendingPush()
  );
  const limit = new Promise<void>((resolve) => setTimeout(resolve, 2000));
  await Promise.race([upload, limit]).catch(() => undefined);
}

/** Push draft entries to a real store via setter functions. */
function pushDraftsToStore(store: Record<string, unknown>, drafts: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(drafts)) {
    callSetter(store, key, value);
  }
}

function takeSnapshot(contentProtection = false): SettingsSnapshot {
  const appearance = structuredClone(useSettingsStore.getState().appearance);
  const audioState = useAudioSettingsStore.getState();
  const videoState = useVideoSettingsStore.getState();
  const ttsState = useTTSSettingsStore.getState();

  return {
    appearance,
    audio: pickKeys(audioState, AUDIO_DRAFTABLE_KEYS) as DraftableAudioSettings,
    video: pickKeys(videoState, VIDEO_DRAFTABLE_KEYS) as DraftableVideoSettings,
    tts: pickKeys(ttsState, TTS_DRAFTABLE_KEYS) as DraftableTTSSettings,
    contentProtection,
  };
}

/** Derive a setter name from a field name: 'inputVolume' → 'setInputVolume' */
function setterName(field: string): string {
  return `set${field.charAt(0).toUpperCase()}${field.slice(1)}`;
}

/** Call a store's setter by field name */
function callSetter(store: Record<string, unknown>, field: string, value: unknown) {
  const name = setterName(field);
  if (typeof store[name] === 'function') {
    (store[name] as (v: unknown) => void)(value);
  }
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

export interface DraftOverlays {
  appearance: Partial<DraftableAppearanceSettings>;
  audio: Partial<DraftableAudioSettings>;
  video: Partial<DraftableVideoSettings>;
  tts: Partial<DraftableTTSSettings>;
  contentProtection?: boolean;
}

/**
 * Whether Settings holds a change the user has not applied. Leaving Settings
 * tears the draft layer down, and the change with it, so every way out asks
 * this first: the "Back to app" button and the verification-setup return.
 */
export function hasPendingDrafts(drafts: DraftOverlays): boolean {
  return (
    Object.keys(drafts.appearance).length > 0 ||
    Object.keys(drafts.audio).length > 0 ||
    Object.keys(drafts.video).length > 0 ||
    Object.keys(drafts.tts).length > 0 ||
    drafts.contentProtection !== undefined
  );
}

const emptyDrafts = (): DraftOverlays => ({
  appearance: {},
  audio: {},
  video: {},
  tts: {},
  contentProtection: undefined,
});

interface DraftSettingsState {
  snapshot: SettingsSnapshot | null;
  drafts: DraftOverlays;

  // Mode stashes — saved draft values for the inactive audio mode
  audioBasicStash: Partial<DraftableAudioSettings> | null;
  audioAdvancedStash: Partial<DraftableAudioSettings> | null;
  contentProtectionLoaded: boolean;
  contentProtectionApplyFailed: boolean;
  contentProtectionApplying: boolean;

  // Lifecycle
  initialize: () => void;
  teardown: () => void;

  // Draft setters
  setAppearanceDraft: <K extends keyof DraftableAppearanceSettings>(
    key: K,
    value: DraftableAppearanceSettings[K]
  ) => void;
  setAudioDraft: <K extends keyof DraftableAudioSettings>(
    key: K,
    value: DraftableAudioSettings[K]
  ) => void;
  setVideoDraft: <K extends keyof DraftableVideoSettings>(
    key: K,
    value: DraftableVideoSettings[K]
  ) => void;
  setTtsDraft: <K extends keyof DraftableTTSSettings>(
    key: K,
    value: DraftableTTSSettings[K]
  ) => void;
  setContentProtectionDraft: (enabled: boolean) => void;

  // Batch setter (for tier slider which sets 5 fields at once)
  batchSetAudioDrafts: (updates: Partial<DraftableAudioSettings>) => void;

  // Mode switch
  stashAndSwapAudioMode: (toAdvanced: boolean, qualityTier: AudioQualityTier) => void;

  // Actions
  apply: () => Promise<void>;
  revert: () => void;
}

let lifecycleGeneration = 0;

export const useDraftSettingsStore = createStore<DraftSettingsState>()((set, get) => ({
  snapshot: null,
  drafts: emptyDrafts(),
  audioBasicStash: null,
  audioAdvancedStash: null,
  contentProtectionLoaded: false,
  contentProtectionApplyFailed: false,
  contentProtectionApplying: false,

  // ── Lifecycle ────────────────────────────────────────────────────────────

  initialize: () => {
    const generation = ++lifecycleGeneration;
    setSyncSuppressed(true);
    const snapshot = takeSnapshot();
    set({
      snapshot,
      drafts: emptyDrafts(),
      audioBasicStash: null,
      audioAdvancedStash: null,
      contentProtectionLoaded: false,
      contentProtectionApplyFailed: false,
      contentProtectionApplying: false,
    });

    const getContentProtection = globalThis.electron?.getContentProtection;
    if (!getContentProtection) return;

    void getContentProtection()
      .then((contentProtection) => {
        set((state) => {
          if (generation !== lifecycleGeneration || !state.snapshot) return state;
          const drafts = { ...state.drafts };
          const enabled = contentProtection === true;
          if (drafts.contentProtection === enabled) {
            delete drafts.contentProtection;
          }
          return {
            snapshot: { ...state.snapshot, contentProtection: enabled },
            drafts,
            contentProtectionLoaded: true,
          };
        });
      })
      .catch(() => {
        set((state) => {
          if (generation !== lifecycleGeneration || !state.snapshot) return state;
          return {
            snapshot: { ...state.snapshot, contentProtection: false },
            contentProtectionLoaded: true,
          };
        });
      });
  },

  teardown: () => {
    lifecycleGeneration += 1;
    // Restore appearance from snapshot if there are pending appearance drafts
    const { snapshot, drafts } = get();
    if (snapshot && Object.keys(drafts.appearance).length > 0) {
      restoreAppearanceFromSnapshot(snapshot, drafts);
    }
    setSyncSuppressed(false);
    set({
      snapshot: null,
      drafts: emptyDrafts(),
      audioBasicStash: null,
      audioAdvancedStash: null,
      contentProtectionLoaded: false,
      contentProtectionApplyFailed: false,
      contentProtectionApplying: false,
    });
  },

  // ── Draft setters ────────────────────────────────────────────────────────

  setAppearanceDraft: (key, value) => {
    // 1. Update draft store (smart change detection)
    set((state) => {
      if (!state.snapshot) return state;
      const snapshotValue = state.snapshot.appearance[key];
      const newDrafts = { ...state.drafts.appearance };

      if (deepEqual(value, snapshotValue)) {
        delete newDrafts[key];
      } else {
        (newDrafts as Record<string, unknown>)[key as string] = value;
      }

      return { drafts: { ...state.drafts, appearance: newDrafts } };
    });

    // 2. Write through to real store for live DOM preview
    // Special case: customColors setter also forces colorScheme:'custom'
    if (key === 'customColors') {
      useSettingsStore.getState().setCustomColors(value as CustomColors);
    } else {
      callSetter(
        useSettingsStore.getState() as unknown as Record<string, unknown>,
        key as string,
        value
      );
    }
  },

  setAudioDraft: (key, value) =>
    set((state) => {
      if (!state.snapshot) return state;
      const snapshotValue = state.snapshot.audio[key];
      const newDrafts = { ...state.drafts.audio };

      if (deepEqual(value, snapshotValue)) {
        delete newDrafts[key];
      } else {
        (newDrafts as Record<string, unknown>)[key as string] = value;
      }

      const candidate = { ...state.snapshot.audio, ...newDrafts };
      const nextMode = effectiveNoiseGateMode(candidate);
      if (nextMode === state.snapshot.audio.noiseGateMode) {
        delete newDrafts.noiseGateMode;
      } else {
        newDrafts.noiseGateMode = nextMode;
      }

      return { drafts: { ...state.drafts, audio: newDrafts } };
    }),

  setVideoDraft: (key, value) =>
    set((state) => {
      if (!state.snapshot) return state;
      const snapshotValue = state.snapshot.video[key];
      const newDrafts = { ...state.drafts.video };

      if (deepEqual(value, snapshotValue)) {
        delete newDrafts[key];
      } else {
        (newDrafts as Record<string, unknown>)[key as string] = value;
      }

      return { drafts: { ...state.drafts, video: newDrafts } };
    }),

  setTtsDraft: (key, value) =>
    set((state) => {
      if (!state.snapshot) return state;
      const snapshotValue = state.snapshot.tts[key];
      const newDrafts = { ...state.drafts.tts };

      if (deepEqual(value, snapshotValue)) {
        delete newDrafts[key];
      } else {
        (newDrafts as Record<string, unknown>)[key as string] = value;
      }

      return { drafts: { ...state.drafts, tts: newDrafts } };
    }),

  setContentProtectionDraft: (enabled) =>
    set((state) => {
      if (!state.snapshot) return state;
      const drafts = { ...state.drafts };
      if (enabled === state.snapshot.contentProtection) {
        delete drafts.contentProtection;
      } else {
        drafts.contentProtection = enabled;
      }
      return { drafts, contentProtectionApplyFailed: false };
    }),

  batchSetAudioDrafts: (updates) =>
    set((state) => {
      if (!state.snapshot) return state;
      const newDrafts = { ...state.drafts.audio };

      for (const [key, value] of Object.entries(updates)) {
        const k = key as keyof DraftableAudioSettings;
        if (deepEqual(value, state.snapshot.audio[k])) {
          delete newDrafts[k];
        } else {
          (newDrafts as Record<string, unknown>)[key] = value;
        }
      }

      const nextMode = effectiveNoiseGateMode({ ...state.snapshot.audio, ...newDrafts });
      if (nextMode === state.snapshot.audio.noiseGateMode) {
        delete newDrafts.noiseGateMode;
      } else {
        newDrafts.noiseGateMode = nextMode;
      }

      return { drafts: { ...state.drafts, audio: newDrafts } };
    }),

  // ── Mode stashing ───────────────────────────────────────────────────────

  stashAndSwapAudioMode: (toAdvanced, qualityTier) =>
    set((state) => {
      if (!state.snapshot) return state;

      const currentDrafts = state.drafts.audio;
      const snapshot = state.snapshot.audio;

      // Pick current effective values for mode-dependent keys
      const currentModeValues: Partial<DraftableAudioSettings> = {};
      for (const k of AUDIO_MODE_KEYS) {
        currentModeValues[k] = (k in currentDrafts ? currentDrafts[k] : snapshot[k]) as never;
      }

      const newDrafts = { ...currentDrafts };

      if (toAdvanced) {
        // Basic → Advanced: stash basic, restore advanced
        if (state.audioAdvancedStash) {
          restoreStashIntoDrafts(newDrafts, state.audioAdvancedStash, snapshot);
        }
        return {
          audioBasicStash: currentModeValues,
          drafts: { ...state.drafts, audio: newDrafts },
        };
      }

      // Advanced → Basic: stash advanced, restore basic
      if (state.audioBasicStash) {
        restoreStashIntoDrafts(newDrafts, state.audioBasicStash, snapshot);
      } else {
        applyTierDefaultsToDrafts(newDrafts, qualityTier, snapshot);
      }

      return {
        audioAdvancedStash: currentModeValues,
        drafts: { ...state.drafts, audio: newDrafts },
      };
    }),

  // ── Apply ────────────────────────────────────────────────────────────────

  apply: async () => {
    if (get().contentProtectionApplying) return;
    const generation = lifecycleGeneration;
    let { snapshot, drafts } = get();
    if (!snapshot) return;

    if (drafts.contentProtection !== undefined) {
      const contentProtection = drafts.contentProtection;
      set({ contentProtectionApplying: true, contentProtectionApplyFailed: false });
      let applied = false;
      try {
        applied = (await globalThis.electron?.setContentProtection?.(contentProtection)) === true;
      } catch {
        applied = false;
      }
      if (generation !== lifecycleGeneration || !get().snapshot) return;
      set({ contentProtectionApplying: false });
      if (!applied) {
        set({ contentProtectionApplyFailed: true });
        return;
      }

      set((state) => {
        if (!state.snapshot) return state;
        const nextDrafts = { ...state.drafts };
        delete nextDrafts.contentProtection;
        return {
          snapshot: { ...state.snapshot, contentProtection },
          drafts: nextDrafts,
          contentProtectionApplyFailed: false,
        };
      });
      ({ snapshot, drafts } = get());
      if (!snapshot) return;
    }

    const willRestart = 'hardwareAcceleration' in drafts.video;

    // Appearance — already written through to real store during draft preview.
    // Sync color scheme to server + memberStore now (subscriber was suppressed).
    if (
      'colorScheme' in drafts.appearance ||
      'customColors' in drafts.appearance ||
      'theme' in drafts.appearance
    ) {
      syncColorSchemeToServer();
    }

    // Publish the capture policy in one store update so a live graph never sees
    // a temporary AGC/gate combination while Apply walks the other audio keys.
    const { autoGainControl, musicMode, noiseGateMode, noiseGateLevel, ...otherAudioDrafts } =
      drafts.audio;
    if (
      'autoGainControl' in drafts.audio ||
      'musicMode' in drafts.audio ||
      'noiseGateMode' in drafts.audio ||
      'noiseGateLevel' in drafts.audio
    ) {
      useAudioSettingsStore.getState().setCaptureGateSettings({
        autoGainControl,
        musicMode,
        noiseGateMode,
        noiseGateLevel,
      });
    }
    pushDraftsToStore(
      useAudioSettingsStore.getState() as unknown as Record<string, unknown>,
      otherAudioDrafts as Record<string, unknown>
    );

    // Video setters only assign their fields. Apply every drafted video value in one
    // Zustand update so a live call sees one codec-plan transition and re-produces
    // camera and screen at most once when several controls changed together.
    // Hardware acceleration still uses the relaunch IPC below.
    const videoDrafts = { ...drafts.video };
    delete videoDrafts.hardwareAcceleration;
    if (Object.keys(videoDrafts).length > 0) useVideoSettingsStore.setState(videoDrafts);

    // TTS — push to real store
    pushDraftsToStore(
      useTTSSettingsStore.getState() as unknown as Record<string, unknown>,
      drafts.tts as Record<string, unknown>
    );

    // Re-snapshot and clear drafts
    // Temporarily allow server sync to fire for appearance changes
    setSyncSuppressed(false);

    set({
      snapshot: takeSnapshot(snapshot.contentProtection),
      drafts: emptyDrafts(),
      // Keep mode stashes for future toggles
    });

    // Re-enable draft mode (settings page is still open)
    setSyncSuppressed(true);

    // Hardware acceleration restart — must happen AFTER all stores are saved
    if (willRestart) {
      setTimeout(() => {
        const hwValue = drafts.video.hardwareAcceleration;
        if (hwValue !== undefined) void globalThis.electron?.setHardwareAcceleration?.(hwValue);
        void uploadBeforeRelaunch().finally(() => globalThis.electron?.relaunchApp?.());
      }, 150);
    }
  },

  // ── Revert ──────────────────────────────────────────────────────────────

  revert: () => {
    const { snapshot, drafts } = get();

    // Restore appearance from snapshot (undo live preview)
    if (snapshot) {
      restoreAppearanceFromSnapshot(snapshot, drafts);
    }

    // Clear all drafts and stashes
    set({
      drafts: emptyDrafts(),
      audioBasicStash: null,
      audioAdvancedStash: null,
      contentProtectionApplyFailed: false,
    });
  },
}));
