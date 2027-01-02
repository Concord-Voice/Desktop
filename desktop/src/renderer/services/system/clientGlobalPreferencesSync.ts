// Device-global client preferences synchronization (Self-Hosted#113, DoR §14).
//
// Keeps shared client/device settings (Appearance, Audio processing/master volumes,
// Video, TTS, device-local Notifications) convergent across CVNet + all self-hosted
// connections via main's monotonic trusted-client `revision`.
//
// NEVER includes service-owned preferences, entity IDs, participant volumes,
// update/capture/security authority, connection lists, or vault mode.

import {
  validateClientGlobalPatch,
  type ClientGlobalPreferencesV1,
} from '../../../shared/settingsOwnershipRegistry';
import {
  extractGlobalAudioPatch,
  useAudioSettingsStore,
} from '../../stores/audio/audioSettingsStore';
import { useTTSSettingsStore } from '../../stores/audio/ttsSettingsStore';
import { useNotificationStore } from '../../stores/ui/notificationStore';
import { useSettingsNavStore, type SettingsSection } from '../../stores/ui/settingsNavStore';
import { useSettingsOverlayStore } from '../../stores/ui/settingsOverlayStore';
import { useSettingsStore } from '../../stores/ui/settingsStore';
import { useVideoSettingsStore } from '../../stores/voice/videoSettingsStore';
import {
  getLastAcceptedGlobalRevision,
  resetLastAcceptedGlobalRevision,
  setLastAcceptedGlobalRevision,
} from './clientGlobalRevision';

export { getLastAcceptedGlobalRevision };

const VALID_SETTINGS_SECTIONS = new Set<SettingsSection>([
  'appearance',
  'privacy',
  'account',
  'security',
  'connections',
  'notifications',
  'voice',
  'accessibility',
  'about',
]);

let applyingRemote = false;
let unsubscribeBroadcast: (() => void) | null = null;
let unsubscribeOpenSection: (() => void) | null = null;
let unsubscribeStores: (() => void)[] = [];

function isSnapshot(value: unknown): value is ClientGlobalPreferencesV1 {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return (
    v.schemaVersion === 1 &&
    typeof v.revision === 'number' &&
    Number.isInteger(v.revision) &&
    v.revision >= 0 &&
    typeof v.patch === 'object' &&
    v.patch !== null &&
    !Array.isArray(v.patch)
  );
}

/**
 * Applies a trusted device-global snapshot ONLY if its monotonic revision is newer
 * than the last accepted client-global revision.
 */
export function applyClientGlobalSnapshot(raw: unknown): boolean {
  if (!isSnapshot(raw)) return false;
  if (raw.revision <= getLastAcceptedGlobalRevision()) return false;
  const sanitizedInput: Record<string, Record<string, unknown>> = {};
  for (const [storeName, storeVal] of Object.entries(raw.patch)) {
    if (typeof storeVal !== 'object' || storeVal === null || Array.isArray(storeVal)) continue;
    sanitizedInput[storeName] =
      storeName === 'audioSettingsStore'
        ? extractGlobalAudioPatch(storeVal as Record<string, unknown>)
        : (storeVal as Record<string, unknown>);
  }
  const validatedPatch = validateClientGlobalPatch(sanitizedInput);
  if (!validatedPatch) return false;
  setLastAcceptedGlobalRevision(raw.revision);

  applyingRemote = true;
  try {
    const patch = validatedPatch;
    const appearancePatch = patch['settingsStore.appearance'];
    if (appearancePatch) {
      useSettingsStore.setState((state) => ({
        appearance: { ...state.appearance, ...appearancePatch },
      }));
    }
    const behaviorPatch = patch['settingsStore.clientBehavior'];
    if (behaviorPatch) {
      useSettingsStore.setState((state) => ({
        clientBehavior: { ...state.clientBehavior, ...behaviorPatch },
      }));
    }
    const audioPatch = patch.audioSettingsStore;
    if (audioPatch) {
      // Never accept composite-owner volume maps through the global channel.
      const safeAudio = extractGlobalAudioPatch(audioPatch);
      useAudioSettingsStore.setState(safeAudio);
    }
    const videoPatch = patch.videoSettingsStore;
    if (videoPatch) {
      useVideoSettingsStore.setState(videoPatch);
    }
    const ttsPatch = patch.ttsSettingsStore;
    if (ttsPatch) {
      useTTSSettingsStore.setState(ttsPatch);
    }
    const notifPatch = patch.notificationStore;
    if (notifPatch) {
      useNotificationStore.setState(notifPatch);
    }
    return true;
  } finally {
    applyingRemote = false;
  }
}

export async function hydrateClientGlobalPreferences(): Promise<boolean> {
  const getGlobal = globalThis.electron?.preferences?.getGlobal;
  if (typeof getGlobal !== 'function') return false;
  try {
    const snapshot = await getGlobal();
    return applyClientGlobalSnapshot(snapshot);
  } catch {
    return false;
  }
}

export async function pushClientGlobalPatch(
  patch: Record<string, Record<string, unknown>>
): Promise<boolean> {
  if (applyingRemote) return false;
  const updateGlobal = globalThis.electron?.preferences?.updateGlobal;
  if (typeof updateGlobal !== 'function') return false;
  try {
    const result = (await updateGlobal(patch)) as {
      status?: string;
      snapshot?: ClientGlobalPreferencesV1;
    };
    if (result?.status === 'ok' && result.snapshot) {
      applyClientGlobalSnapshot(result.snapshot);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function startClientGlobalPreferencesListener(): () => void {
  stopClientGlobalPreferencesListener();
  const onGlobalUpdated = globalThis.electron?.preferences?.onGlobalUpdated;
  if (typeof onGlobalUpdated === 'function') {
    unsubscribeBroadcast = onGlobalUpdated((snapshot) => {
      applyClientGlobalSnapshot(snapshot);
    });
  }
  const onOpenSection = globalThis.electron?.preferences?.onOpenSection;
  if (typeof onOpenSection === 'function') {
    unsubscribeOpenSection = onOpenSection((payload) => {
      if (!Number.isSafeInteger(payload?.generation) || payload.generation < 1) return;
      const section = payload?.section as SettingsSection;
      if (!VALID_SETTINGS_SECTIONS.has(section)) return;
      useSettingsNavStore.getState().requestFocus(section, '');
      useSettingsOverlayStore.getState().openSettings('app');
    });
  }
  const unsubSettings = useSettingsStore.subscribe((state, prev) => {
    if (applyingRemote) return;
    const patch: Record<string, Record<string, unknown>> = {};
    if (state.appearance !== prev.appearance) {
      patch['settingsStore.appearance'] = { ...state.appearance };
    }
    if (state.clientBehavior !== prev.clientBehavior) {
      patch['settingsStore.clientBehavior'] = { ...state.clientBehavior };
    }
    if (Object.keys(patch).length > 0 && validateClientGlobalPatch(patch)) {
      void pushClientGlobalPatch(patch);
    }
  });
  unsubscribeStores.push(unsubSettings);
  return () => stopClientGlobalPreferencesListener();
}

export function stopClientGlobalPreferencesListener(): void {
  if (unsubscribeBroadcast) {
    unsubscribeBroadcast();
    unsubscribeBroadcast = null;
  }
  if (unsubscribeOpenSection) {
    unsubscribeOpenSection();
    unsubscribeOpenSection = null;
  }
  for (const unsub of unsubscribeStores) {
    unsub();
  }
  unsubscribeStores = [];
}

export function _resetClientGlobalPreferencesSyncForTesting(): void {
  stopClientGlobalPreferencesListener();
  resetLastAcceptedGlobalRevision();
  applyingRemote = false;
}
