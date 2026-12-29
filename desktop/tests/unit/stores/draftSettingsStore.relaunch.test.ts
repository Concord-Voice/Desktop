import { useDraftSettingsStore } from '@/renderer/stores/ui/draftSettingsStore';
import { resetAllStores } from '../../helpers/store-helpers';

// Separate file: the main draftSettingsStore suite's `typeof import()` mock
// generics are a Semgrep partial-parse error, which fails the community scan
// for any PR that touches that file.
describe('draftSettingsStore apply: hardware acceleration', () => {
  beforeEach(() => {
    resetAllStores();
    useDraftSettingsStore.getState().teardown();
    vi.useFakeTimers();
  });

  const { setHardwareAcceleration: origSetHw, relaunchApp: origRelaunch } = globalThis.electron;

  afterEach(() => {
    useDraftSettingsStore.getState().teardown();
    vi.useRealTimers();
    Object.assign(globalThis.electron, {
      setHardwareAcceleration: origSetHw,
      relaunchApp: origRelaunch,
    });
  });

  it('saves the hardware acceleration draft, then relaunches', async () => {
    const setHardwareAcceleration = vi.fn().mockResolvedValue(undefined);
    const relaunchApp = vi.fn().mockResolvedValue(undefined);
    Object.assign(globalThis.electron, { setHardwareAcceleration, relaunchApp });

    useDraftSettingsStore.getState().initialize();
    const next = !useDraftSettingsStore.getState().snapshot!.video.hardwareAcceleration;
    useDraftSettingsStore.getState().setVideoDraft('hardwareAcceleration', next);
    await useDraftSettingsStore.getState().apply();
    expect(relaunchApp).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(150);
    await vi.dynamicImportSettled();
    expect(setHardwareAcceleration).toHaveBeenCalledWith(next);
    expect(relaunchApp).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['waits for the settings upload', true],
    ['relaunches after 2 seconds when the upload hangs', false],
  ])('%s', async (_name, completes) => {
    const relaunchApp = vi.fn().mockResolvedValue(undefined);
    Object.assign(globalThis.electron, { setHardwareAcceleration: vi.fn(), relaunchApp });
    const { preferencesSyncService } = await import('@/renderer/services/system/preferencesSync');
    let finishUpload = (): void => undefined;
    const flush = vi
      .spyOn(preferencesSyncService, 'flushPendingPush')
      .mockReturnValue(new Promise<void>((resolve) => (finishUpload = resolve)));

    useDraftSettingsStore.getState().initialize();
    const next = !useDraftSettingsStore.getState().snapshot!.video.hardwareAcceleration;
    useDraftSettingsStore.getState().setAppearanceDraft('theme', 'light');
    useDraftSettingsStore.getState().setVideoDraft('hardwareAcceleration', next);
    await useDraftSettingsStore.getState().apply();
    await vi.advanceTimersByTimeAsync(150);
    await vi.dynamicImportSettled();
    expect(flush).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1900);
    expect(relaunchApp).not.toHaveBeenCalled();

    if (completes) finishUpload();
    await vi.advanceTimersByTimeAsync(completes ? 0 : 200);
    expect(relaunchApp).toHaveBeenCalledTimes(1);
    flush.mockRestore();
  });
});
