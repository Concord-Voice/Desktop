import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  _resetClientGlobalPreferencesSyncForTesting,
  applyClientGlobalSnapshot,
  getLastAcceptedGlobalRevision,
  hydrateClientGlobalPreferences,
  pushClientGlobalPatch,
  startClientGlobalPreferencesListener,
} from '../../../src/renderer/services/system/clientGlobalPreferencesSync';
import {
  currentServiceId,
  isSelfHostedConnection,
} from '../../../src/renderer/services/system/connectionScope';
import { DEFAULT_SERVICE_PREFERENCES_V1 } from '../../../src/shared/servicePreferencesTypes';
import { useAudioSettingsStore } from '../../../src/renderer/stores/audio/audioSettingsStore';
import { useTTSSettingsStore } from '../../../src/renderer/stores/audio/ttsSettingsStore';
import { useNotificationStore } from '../../../src/renderer/stores/ui/notificationStore';
import { useServicePreferencesStore } from '../../../src/renderer/stores/ui/servicePreferencesStore';
import { useSettingsNavStore } from '../../../src/renderer/stores/ui/settingsNavStore';
import { useSettingsOverlayStore } from '../../../src/renderer/stores/ui/settingsOverlayStore';
import { useSettingsStore } from '../../../src/renderer/stores/ui/settingsStore';
import { useVideoSettingsStore } from '../../../src/renderer/stores/voice/videoSettingsStore';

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

  it('applies snapshots across all 6 global stores and rejects invalid snapshots/patches', () => {
    expect(applyClientGlobalSnapshot(null)).toBe(false);
    expect(applyClientGlobalSnapshot({ schemaVersion: 2, revision: 1, patch: {} })).toBe(false);
    expect(
      applyClientGlobalSnapshot({
        schemaVersion: 1,
        revision: 1,
        updatedAt: null,
        patch: { 'settingsStore.appearance': { theme: Number.NaN } },
      })
    ).toBe(false);

    expect(
      applyClientGlobalSnapshot({
        schemaVersion: 1,
        revision: 5,
        updatedAt: '2027-01-02T00:00:00.000Z',
        patch: {
          'settingsStore.appearance': { compactMode: true },
          'settingsStore.clientBehavior': { toTray: true },
          audioSettingsStore: { noiseCancellation: false },
          videoSettingsStore: { screenFrameRate: 60 },
          ttsSettingsStore: { ttsEnabled: true },
          notificationStore: { enabled: false },
        },
      })
    ).toBe(true);

    expect(useSettingsStore.getState().appearance.compactMode).toBe(true);
    expect(useSettingsStore.getState().clientBehavior.toTray).toBe(true);
    expect(useAudioSettingsStore.getState().noiseCancellation).toBe(false);
    expect(useVideoSettingsStore.getState().screenFrameRate).toBe(60);
    expect(useTTSSettingsStore.getState().ttsEnabled).toBe(true);
    expect(useNotificationStore.getState().enabled).toBe(false);
  });

  it('hydrates, pushes, and listens for global preferences with failure guards', async () => {
    const prefs = (globalThis.electron ?? {}) as { preferences?: unknown };
    prefs.preferences = undefined;
    expect(await hydrateClientGlobalPreferences()).toBe(false);
    expect(await pushClientGlobalPatch({ 'settingsStore.appearance': { theme: 'light' } })).toBe(
      false
    );

    const unsubGlobal = vi.fn();
    let globalCb: ((snapshot: unknown) => void) | undefined;
    const getGlobal = vi.fn().mockResolvedValueOnce({
      schemaVersion: 1,
      revision: 1,
      updatedAt: null,
      patch: { 'settingsStore.appearance': { theme: 'light' } },
    });
    const updateGlobal = vi
      .fn()
      .mockResolvedValueOnce({
        status: 'ok',
        snapshot: {
          schemaVersion: 1,
          revision: 2,
          updatedAt: null,
          patch: { 'settingsStore.appearance': { theme: 'dark' } },
        },
      })
      .mockResolvedValueOnce({ status: 'rejected' })
      .mockRejectedValueOnce(new Error('ipc down'));

    Object.assign(globalThis.electron ?? {}, {
      preferences: {
        getGlobal,
        updateGlobal,
        onGlobalUpdated: (cb: (snapshot: unknown) => void) => {
          globalCb = cb;
          return unsubGlobal;
        },
      },
    });

    expect(await hydrateClientGlobalPreferences()).toBe(true);
    expect(getLastAcceptedGlobalRevision()).toBe(1);

    expect(await pushClientGlobalPatch({ 'settingsStore.appearance': { theme: 'dark' } })).toBe(
      true
    );
    expect(getLastAcceptedGlobalRevision()).toBe(2);
    expect(await pushClientGlobalPatch({ 'settingsStore.appearance': { theme: 'light' } })).toBe(
      false
    );
    expect(await pushClientGlobalPatch({ 'settingsStore.appearance': { theme: 'light' } })).toBe(
      false
    );

    getGlobal.mockRejectedValueOnce(new Error('boom'));
    expect(await hydrateClientGlobalPreferences()).toBe(false);

    const stop = startClientGlobalPreferencesListener();
    globalCb?.({
      schemaVersion: 1,
      revision: 3,
      updatedAt: null,
      patch: { 'settingsStore.appearance': { theme: 'light' } },
    });
    expect(useSettingsStore.getState().appearance.theme).toBe('light');
    // Remote snapshot apply must not echo back via updateGlobal.
    updateGlobal.mockClear();
    useSettingsStore.setState((s) => ({ appearance: { ...s.appearance, compactMode: false } }));
    expect(updateGlobal).toHaveBeenCalledWith(
      expect.objectContaining({
        'settingsStore.appearance': expect.objectContaining({ compactMode: false }),
      })
    );
    stop();
    expect(unsubGlobal).toHaveBeenCalledTimes(1);
  });

  it('covers servicePreferencesStore generation/revision fencing and connectionScope helpers', () => {
    const store = useServicePreferencesStore.getState();
    store.reset();
    const gen = store.beginOwnerSwitch();
    store.setLoading(true, gen);
    expect(useServicePreferencesStore.getState().loading).toBe(true);
    store.setLoading(false, gen - 1);
    expect(useServicePreferencesStore.getState().loading).toBe(true);
    store.setError('err', gen);
    expect(useServicePreferencesStore.getState().error).toBe('err');
    store.setError('stale', gen - 1);
    expect(useServicePreferencesStore.getState().error).toBe('err');

    const doc = {
      schemaVersion: 1 as const,
      serviceId: 'saas',
      accountKey: '0123456789abcdef',
      revision: 2,
      updatedAt: '2027-01-02T00:00:00.000Z',
      preferences: DEFAULT_SERVICE_PREFERENCES_V1,
    };
    expect(store.applyDocument(doc, gen - 1)).toBe(false);
    expect(store.applyDocument(doc, gen)).toBe(true);
    expect(store.applyDocument({ ...doc, revision: 1 }, gen)).toBe(false);

    expect(typeof currentServiceId()).toBe('string');
    expect(typeof isSelfHostedConnection()).toBe('boolean');
  });
});
