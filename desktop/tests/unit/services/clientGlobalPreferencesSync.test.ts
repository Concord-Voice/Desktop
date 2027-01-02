import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  _resetClientGlobalPreferencesSyncForTesting,
  applyClientGlobalSnapshot,
  getLastAcceptedGlobalRevision,
  startClientGlobalPreferencesListener,
} from '../../../src/renderer/services/system/clientGlobalPreferencesSync';
import { useAudioSettingsStore } from '../../../src/renderer/stores/audio/audioSettingsStore';
import { useSettingsNavStore } from '../../../src/renderer/stores/ui/settingsNavStore';
import { useSettingsOverlayStore } from '../../../src/renderer/stores/ui/settingsOverlayStore';
import { useSettingsStore } from '../../../src/renderer/stores/ui/settingsStore';

describe('clientGlobalPreferencesSync (Self-Hosted#113)', () => {
  beforeEach(() => {
    _resetClientGlobalPreferencesSyncForTesting();
    useSettingsStore.setState((s) => ({ appearance: { ...s.appearance, theme: 'dark' } }));
    useAudioSettingsStore.setState({ perParticipantVolume: { keep: 80 } });
  });

  it('applies snapshots strictly by monotonic trusted-client revision and ignores stale/older revisions', () => {
    expect(
      applyClientGlobalSnapshot({
        schemaVersion: 1,
        revision: 3,
        updatedAt: '2027-01-02T00:00:00.000Z',
        patch: {
          'settingsStore.appearance': { theme: 'light' },
          audioSettingsStore: { inputVolume: 130, perParticipantVolume: { evil: 0 } },
        },
      })
    ).toBe(true);
    expect(getLastAcceptedGlobalRevision()).toBe(3);
    expect(useSettingsStore.getState().appearance.theme).toBe('light');
    expect(useAudioSettingsStore.getState().inputVolume).toBe(130);
    // Composite-owner participant volumes must never be clobbered by global snapshots.
    expect(useAudioSettingsStore.getState().perParticipantVolume).toEqual({ keep: 80 });

    // Stale revision with hostile future timestamp is ignored.
    expect(
      applyClientGlobalSnapshot({
        schemaVersion: 1,
        revision: 2,
        updatedAt: '2099-12-31T23:59:59.000Z',
        patch: { 'settingsStore.appearance': { theme: 'dark' } },
      })
    ).toBe(false);
    expect(useSettingsStore.getState().appearance.theme).toBe('light');
  });

  it('opens the app Settings overlay for valid onOpenSection payloads and ignores unknown sections', () => {
    let openSectionCb: ((payload: { section: string; generation: number }) => void) | undefined;
    const unsub = vi.fn();
    Object.assign(globalThis.electron ?? {}, {
      preferences: {
        onOpenSection: (cb: (payload: { section: string; generation: number }) => void) => {
          openSectionCb = cb;
          return unsub;
        },
      },
    });
    useSettingsNavStore.getState().clearFocusRequest();
    useSettingsOverlayStore.getState().close();

    const stop = startClientGlobalPreferencesListener();
    expect(openSectionCb).toBeDefined();

    openSectionCb?.({ section: 'not-a-section', generation: 1 });
    expect(useSettingsNavStore.getState().focusRequest).toBeNull();
    expect(useSettingsOverlayStore.getState().open).toBeNull();

    openSectionCb?.({ section: 'privacy', generation: 1 });
    expect(useSettingsNavStore.getState().focusRequest).toEqual({
      section: 'privacy',
      controlId: '',
    });
    expect(useSettingsOverlayStore.getState().open).toBe('app');

    stop();
    expect(unsub).toHaveBeenCalledTimes(1);
  });
});
