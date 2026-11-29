import {
  useVideoSettingsStore,
  VIDEO_QUALITY_PRESETS,
  type GpuReadOutcome,
  type StartupProbe,
} from '@/renderer/stores/voice/videoSettingsStore';
import { resetAllStores } from '../../helpers/store-helpers';

beforeEach(() => {
  resetAllStores();
  localStorage.clear();
});

describe('videoSettingsStore', () => {
  it('has correct defaults', () => {
    const s = useVideoSettingsStore.getState();
    expect(s.videoAdvancedMode).toBe(false);
    expect(s.cameraPreset).toBe('system');
  });

  it('toggles advancedMode', () => {
    useVideoSettingsStore.getState().setVideoAdvancedMode(true);
    expect(useVideoSettingsStore.getState().videoAdvancedMode).toBe(true);
  });

  it('sets camera preset', () => {
    useVideoSettingsStore.getState().setCameraPreset('720p30');
    expect(useVideoSettingsStore.getState().cameraPreset).toBe('720p30');
  });

  it('has all expected quality presets', () => {
    expect(VIDEO_QUALITY_PRESETS).toHaveProperty('system');
    expect(VIDEO_QUALITY_PRESETS).toHaveProperty('360p30');
    expect(VIDEO_QUALITY_PRESETS).toHaveProperty('720p30');
    expect(VIDEO_QUALITY_PRESETS).toHaveProperty('720p60');
    expect(VIDEO_QUALITY_PRESETS).toHaveProperty('1080p30');
    expect(VIDEO_QUALITY_PRESETS).toHaveProperty('1080p60');
    expect(VIDEO_QUALITY_PRESETS).toHaveProperty('1440p30');
    expect(VIDEO_QUALITY_PRESETS).toHaveProperty('1440p60');
  });

  it('quality presets have valid configurations', () => {
    for (const [key, preset] of Object.entries(VIDEO_QUALITY_PRESETS)) {
      if (key === 'system') continue;
      expect(preset.width).toBeGreaterThan(0);
      expect(preset.height).toBeGreaterThan(0);
      expect(preset.frameRate).toBeGreaterThan(0);
      expect(preset.maxBitrate).toBeGreaterThan(0);
    }
  });

  it('sets codec capabilities', () => {
    const caps = [
      {
        mimeType: 'video/VP9',
        supported: true,
        profileId: '2',
        profileLabel: 'HDR',
        isHdr: true,
        swAvailable: true,
      },
    ];
    useVideoSettingsStore.getState().setCodecCapabilities(caps);
    expect(useVideoSettingsStore.getState().codecCapabilities).toEqual(caps);
  });

  it('learns and merges the runtime WebRTC hardware signal per codec (case-insensitive)', () => {
    const s = useVideoSettingsStore.getState();
    s.setWebrtcHwForMime('video/AV1', false);
    s.setWebrtcHwForMime('video/H264', true);
    expect(useVideoSettingsStore.getState().webrtcHwByMime).toEqual({
      'video/av1': false,
      'video/h264': true,
    });
    // Last-write-wins overwrite (a codec's B-verdict can change as the encoder settles).
    useVideoSettingsStore.getState().setWebrtcHwForMime('video/av1', true);
    expect(useVideoSettingsStore.getState().webrtcHwByMime['video/av1']).toBe(true);
  });
});

describe('videoSettingsStore casting toggles (#1921)', () => {
  beforeEach(() => {
    resetAllStores();
    localStorage.clear();
  });

  it('defaults supportSvc and supportSimulcast ON', () => {
    const s = useVideoSettingsStore.getState();
    expect(s.supportSvc).toBe(true);
    expect(s.supportSimulcast).toBe(true);
  });

  it('setters flip the values', () => {
    useVideoSettingsStore.getState().setSupportSvc(false);
    useVideoSettingsStore.getState().setSupportSimulcast(false);
    expect(useVideoSettingsStore.getState().supportSvc).toBe(false);
    expect(useVideoSettingsStore.getState().supportSimulcast).toBe(false);
  });
});

describe('autoTuneInScreenShares (#2088)', () => {
  it('defaults to false (off-by-default receive policy)', () => {
    expect(useVideoSettingsStore.getState().autoTuneInScreenShares).toBe(false);
  });

  it('setAutoTuneInScreenShares updates the value', () => {
    useVideoSettingsStore.getState().setAutoTuneInScreenShares(true);
    expect(useVideoSettingsStore.getState().autoTuneInScreenShares).toBe(true);
  });

  it('is included in the persisted partialize payload', () => {
    useVideoSettingsStore.getState().setAutoTuneInScreenShares(true);
    const raw = localStorage.getItem('concord:video-settings');
    expect(raw).not.toBeNull();
    expect(JSON.parse(raw as string).state.autoTuneInScreenShares).toBe(true);
  });
});

describe('screenStreamAudio (ADR-0043 / R5)', () => {
  it('defaults to ON — a share carries its audio unless the user opts out', () => {
    expect(useVideoSettingsStore.getState().screenStreamAudio).toBe(true);
  });

  it('setScreenStreamAudio updates the value', () => {
    useVideoSettingsStore.getState().setScreenStreamAudio(false);
    expect(useVideoSettingsStore.getState().screenStreamAudio).toBe(false);
  });

  it('persists, so the choice survives a restart', () => {
    useVideoSettingsStore.getState().setScreenStreamAudio(false);
    const raw = localStorage.getItem('concord:video-settings');
    expect(raw).not.toBeNull();
    expect(JSON.parse(raw as string).state.screenStreamAudio).toBe(false);
  });
});

describe('gpuInfoStatus', () => {
  it('defaults to pending', () => {
    expect(useVideoSettingsStore.getState().gpuInfoStatus).toBe('pending');
  });

  const gpuReply = { vendor: 'NVIDIA', device: 'RTX 4090', encodeProfiles: ['video/H264'] };
  const probe = (over: Partial<StartupProbe> = {}): StartupProbe => ({
    codecCapabilities: [],
    gpu: { kind: 'missing' },
    hardwareAcceleration: null,
    displays: null,
    ...over,
  });
  const apply = (over: Partial<StartupProbe> = {}) =>
    useVideoSettingsStore.getState().applyStartupProbe(probe(over));

  it('applyStartupProbe: a missing bridge is unsupported', () => {
    apply({ gpu: { kind: 'missing' } });
    expect(useVideoSettingsStore.getState().gpuInfoStatus).toBe('unsupported');
    expect(useVideoSettingsStore.getState().gpuInfo).toBeNull();
  });

  it('applyStartupProbe: a resolved object is ready and stored', () => {
    apply({ gpu: { kind: 'resolved', value: gpuReply } });
    expect(useVideoSettingsStore.getState().gpuInfoStatus).toBe('ready');
    expect(useVideoSettingsStore.getState().gpuInfo).toEqual(gpuReply);
  });

  it.each([
    ['rejected', { kind: 'rejected' }],
    ['resolved null', { kind: 'resolved', value: null }],
    ['resolved non-object', { kind: 'resolved', value: 'nope' }],
  ])('applyStartupProbe: %s is unavailable and clears stale info', (_label, gpu) => {
    useVideoSettingsStore.setState({ gpuInfo: gpuReply, gpuInfoStatus: 'ready' });
    apply({ gpu: gpu as GpuReadOutcome });
    expect(useVideoSettingsStore.getState().gpuInfoStatus).toBe('unavailable');
    expect(useVideoSettingsStore.getState().gpuInfo).toBeNull();
  });

  it('applyStartupProbe: stores the codec capabilities exactly', () => {
    const caps = [{ mimeType: 'video/VP8' }] as never;
    apply({ codecCapabilities: caps });
    expect(useVideoSettingsStore.getState().codecCapabilities).toEqual(caps);
  });

  it.each([
    ['a deep display', [{ colorDepth: 30, colorSpace: 'srgb' }], true],
    ['a wide-gamut display', [{ colorDepth: 24, colorSpace: 'display-p3' }], true],
    ['a plain sRGB display', [{ colorDepth: 24, colorSpace: 'srgb' }], false],
    ['a display with no color fields', [{}], false],
    ['an empty color space', [{ colorDepth: 24, colorSpace: '' }], false],
    ['no displays', [], false],
    ['an unreadable display list', null, false],
  ])('applyStartupProbe: systemHdr for %s', (_label, displays, expected) => {
    useVideoSettingsStore.setState({ systemHdr: !expected });
    apply({ displays });
    expect(useVideoSettingsStore.getState().systemHdr).toBe(expected);
  });

  it('applyStartupProbe: writes a boolean hardwareAcceleration and leaves it alone on null', () => {
    apply({ hardwareAcceleration: false });
    expect(useVideoSettingsStore.getState().hardwareAcceleration).toBe(false);
    apply({ hardwareAcceleration: null });
    expect(useVideoSettingsStore.getState().hardwareAcceleration).toBe(false);
    apply({ hardwareAcceleration: true });
    expect(useVideoSettingsStore.getState().hardwareAcceleration).toBe(true);
    apply({ hardwareAcceleration: null });
    expect(useVideoSettingsStore.getState().hardwareAcceleration).toBe(true);
  });

  it('applyStartupProbe never persists the probed fields', () => {
    apply({ gpu: { kind: 'resolved', value: gpuReply }, displays: [{ colorDepth: 30 }] });
    useVideoSettingsStore.getState().setAutoTuneInScreenShares(true);
    const state = JSON.parse(localStorage.getItem('concord:video-settings') as string).state;
    for (const key of ['gpuInfo', 'gpuInfoStatus', 'systemHdr', 'codecCapabilities']) {
      expect(state).not.toHaveProperty(key);
    }
  });

  it('never persists gpuInfo or gpuInfoStatus', () => {
    useVideoSettingsStore.setState({
      gpuInfo: { vendor: 'Intel', device: 'x', encodeProfiles: [] },
      gpuInfoStatus: 'ready',
    });
    useVideoSettingsStore.getState().setAutoTuneInScreenShares(true);
    const state = JSON.parse(localStorage.getItem('concord:video-settings') as string).state;
    expect(state).not.toHaveProperty('gpuInfo');
    expect(state).not.toHaveProperty('gpuInfoStatus');
    expect(state.autoTuneInScreenShares).toBe(true);
  });

  it('migrate strips gpuInfo and gpuInfoStatus from a persisted blob', async () => {
    localStorage.setItem(
      'concord:video-settings',
      JSON.stringify({
        state: {
          gpuInfo: { vendor: 'Intel', device: 'x', encodeProfiles: [] },
          gpuInfoStatus: 'ready',
          autoTuneInScreenShares: true,
        },
        version: 1,
      })
    );
    await useVideoSettingsStore.persist.rehydrate();
    const state = useVideoSettingsStore.getState();
    expect(state.gpuInfo).toBeNull();
    expect(state.gpuInfoStatus).toBe('pending');
    expect(state.autoTuneInScreenShares).toBe(true);
  });
});
