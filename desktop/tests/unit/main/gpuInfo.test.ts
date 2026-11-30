import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  extractEncodeProfiles,
  modelFromDeviceString,
  summarizeGpuInfo,
  VIDEO_CODEC_PROFILE_MIMES,
} from '../../../src/main/gpuInfo';

const APPLE = {
  active: true,
  vendorId: 0x106b,
  deviceId: 0,
  deviceString: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M5 Pro, Version 27.2.1 (Build 26B131))',
  driverVendor: 'Apple',
  driverVersion: '27.2.1',
  vendorString: 'Google Inc. (Apple)',
  gpuPreference: 0,
};

const INTEL_UHD = {
  vendorId: 0x8086,
  deviceId: 0x3e9b,
  deviceString:
    'ANGLE (Intel, Intel(R) UHD Graphics 630 (0x00003E9B) Direct3D11 vs_5_0 ps_5_0, D3D11)',
};
const NVIDIA_RTX = {
  active: true,
  vendorId: 0x10de,
  deviceId: 0x2206,
  deviceString:
    'ANGLE (NVIDIA, NVIDIA GeForce RTX 3080 (0x00002206) Direct3D11 vs_5_0 ps_5_0, D3D11)',
};
const BASIC_RENDER = {
  vendorId: 0x1414,
  deviceId: 0x8c,
  deviceString: 'Microsoft Basic Render Driver',
};

const NO_HARDWARE = {
  vendor: 'No hardware detected',
  device: '',
  encodeProfiles: [],
  gpus: [],
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('summarizeGpuInfo', () => {
  it('summarises the macOS arm64 fixture as Apple / M5 Pro in use', () => {
    const result = summarizeGpuInfo({ gpuDevice: [APPLE] }, 'darwin');
    expect(result).toEqual({
      vendor: 'Apple',
      device: 'M5 Pro',
      encodeProfiles: [],
      gpus: [{ vendorKey: 'apple', vendorLabel: 'Apple', model: 'M5 Pro', inUse: true }],
    });
  });

  it('keeps Windows adapter order, drops the basic render driver and marks NVIDIA in use', () => {
    const result = summarizeGpuInfo({ gpuDevice: [INTEL_UHD, NVIDIA_RTX, BASIC_RENDER] }, 'win32');
    expect(result!.gpus).toEqual([
      { vendorKey: 'intel', vendorLabel: 'Intel', model: 'UHD Graphics 630', inUse: false },
      { vendorKey: 'nvidia', vendorLabel: 'NVIDIA', model: 'GeForce RTX 3080', inUse: true },
    ]);
    expect(result!.vendor).toBe('NVIDIA');
    expect(result!.device).toBe('GeForce RTX 3080');
  });

  it('sorts Linux entries by vendor then model with other last', () => {
    const result = summarizeGpuInfo(
      {
        gpuDevice: [
          { vendorId: 0x9999, deviceString: 'Mystery' },
          {
            vendorId: 0x8086,
            deviceString: 'ANGLE (Intel, Mesa Intel(R) UHD Graphics 620 (KBL GT2), OpenGL 4.6)',
          },
          { vendorId: 0x1002, deviceString: 'AMD Radeon RX 6800 XT' },
        ],
      },
      'linux'
    );
    expect(result!.gpus.map((g) => [g.vendorKey, g.model])).toEqual([
      ['amd', 'Radeon RX 6800 XT'],
      ['intel', 'UHD Graphics 620 (KBL GT2)'],
      ['other', 'Mystery'],
    ]);
  });

  it('sorts same-vendor Linux entries by model', () => {
    const result = summarizeGpuInfo(
      {
        gpuDevice: [
          { vendorId: 0x10de, deviceString: 'NVIDIA B' },
          { vendorId: 0x10de, deviceString: 'NVIDIA A' },
        ],
      },
      'linux'
    );
    expect(result!.gpus.map((g) => g.model)).toEqual(['A', 'B']);
  });

  it.each([
    0x0000, 0xffff, 0x1414, 0x15ad, 0x1ae0, 0x1af4, 0x80ee, 0x1ab8, 0x1b36, 0x1234, 0x5853, 0x1022,
  ])('drops denylisted vendor id %i', (vendorId) => {
    expect(summarizeGpuInfo({ gpuDevice: [{ vendorId }] }, 'linux')).toEqual(NO_HARDWARE);
  });

  it('drops SwANGLE software rendering', () => {
    const result = summarizeGpuInfo(
      { gpuDevice: [{ vendorId: 0x8086, driverVendor: 'SwANGLE' }] },
      'linux'
    );
    expect(result).toEqual(NO_HARDWARE);
  });

  it('returns null for a non-object root', () => {
    expect(summarizeGpuInfo(null, 'darwin')).toBeNull();
    expect(summarizeGpuInfo('x', 'darwin')).toBeNull();
    expect(summarizeGpuInfo([], 'darwin')).toBeNull();
  });

  it('returns the no-hardware result when gpuDevice is not an array', () => {
    expect(summarizeGpuInfo({ gpuDevice: 'nope' }, 'darwin')).toEqual(NO_HARDWARE);
    expect(summarizeGpuInfo({}, 'darwin')).toEqual(NO_HARDWARE);
  });

  it.each([
    ['NaN', Number.NaN],
    ['unsafe', Number.MAX_SAFE_INTEGER + 2],
    ['negative', -1],
    ['too large', 0x100000000],
    ['fractional', 1.5],
    ['string', '0x8086'],
    ['null', null],
  ])('skips a %s vendorId', (_label, vendorId) => {
    const result = summarizeGpuInfo({ gpuDevice: [{ vendorId, deviceString: 'X' }] }, 'darwin');
    expect(result!.gpus).toEqual([]);
  });

  it('skips non-object entries', () => {
    const result = summarizeGpuInfo({ gpuDevice: [null, 3, 'x', APPLE] }, 'darwin');
    expect(result!.gpus).toHaveLength(1);
    expect(result!.gpus[0].inUse).toBe(true);
  });

  it('only counts active === true', () => {
    const result = summarizeGpuInfo(
      {
        gpuDevice: [
          { ...INTEL_UHD, active: 'true' },
          { ...NVIDIA_RTX, active: 1 },
        ],
      },
      'win32'
    );
    expect(result!.gpus.every((g) => !g.inUse)).toBe(true);
    expect(result!.vendor).toBe('Intel');
  });

  it('marks nothing in use when the active entry was denylisted', () => {
    const result = summarizeGpuInfo(
      { gpuDevice: [{ ...BASIC_RENDER, active: true }, INTEL_UHD] },
      'win32'
    );
    expect(result!.gpus).toHaveLength(1);
    expect(result!.gpus[0].inUse).toBe(false);
  });

  it('only the first active entry is in use', () => {
    const result = summarizeGpuInfo(
      { gpuDevice: [{ ...INTEL_UHD, active: true }, NVIDIA_RTX] },
      'win32'
    );
    expect(result!.gpus.filter((g) => g.inUse)).toHaveLength(1);
    expect(result!.gpus[0].inUse).toBe(true);
  });

  it('caps at 8 entries while keeping the in-use entry', () => {
    const gpuDevice = Array.from({ length: 12 }, (_, i) => ({
      vendorId: 0x10de,
      deviceString: `NVIDIA Card ${String(i).padStart(2, '0')}`,
      active: i === 10,
    }));
    const result = summarizeGpuInfo({ gpuDevice }, 'win32');
    expect(result!.gpus).toHaveLength(8);
    expect(result!.gpus.filter((g) => g.inUse)).toHaveLength(1);
    expect(result!.gpus[7].model).toBe('Card 10');
    expect(result!.device).toBe('Card 10');
  });

  it('caps at 8 entries without replacing when the in-use entry is already shown', () => {
    const gpuDevice = Array.from({ length: 12 }, (_, i) => ({
      vendorId: 0x10de,
      deviceString: `NVIDIA Card ${String(i).padStart(2, '0')}`,
      active: i === 1,
    }));
    const result = summarizeGpuInfo({ gpuDevice }, 'win32');
    expect(result!.gpus.map((g) => g.model)).toEqual(
      Array.from({ length: 8 }, (_, i) => `Card ${String(i).padStart(2, '0')}`)
    );
    expect(result!.gpus[1].inUse).toBe(true);
  });

  it('reads only the first 32 raw entries', () => {
    const denied = Array.from({ length: 32 }, () => ({ vendorId: 0xffff }));
    expect(summarizeGpuInfo({ gpuDevice: [...denied, APPLE] }, 'darwin')).toEqual(NO_HARDWARE);
  });

  it('maps an unknown vendor id to other / GPU', () => {
    const result = summarizeGpuInfo(
      { gpuDevice: [{ vendorId: 0x9999, deviceString: 'Weird Thing 9' }] },
      'linux'
    );
    expect(result!.gpus[0]).toEqual({
      vendorKey: 'other',
      vendorLabel: 'GPU',
      model: 'Weird Thing 9',
      inUse: false,
    });
    expect(result!.vendor).toBe('GPU');
  });

  it('maps Qualcomm, Arm and AMD ids', () => {
    const r = summarizeGpuInfo(
      {
        gpuDevice: [
          { vendorId: 0x4d4f4351, deviceString: 'Qualcomm(R) Adreno(TM) X1-85 GPU' },
          { vendorId: 0x5143, deviceString: 'Qualcomm Adreno' },
          { vendorId: 0x13b5, deviceString: 'ARM Mali-G78' },
          { vendorId: 0x1002, deviceString: 'ATI Radeon HD' },
        ],
      },
      'win32'
    );
    expect(r!.gpus.map((g) => [g.vendorKey, g.model])).toEqual([
      ['qualcomm', 'Adreno(TM) X1-85 GPU'],
      ['qualcomm', 'Adreno'],
      ['arm', 'Mali-G78'],
      ['amd', 'Radeon HD'],
    ]);
  });

  it('treats an ATI ANGLE vendor as AMD', () => {
    const r = summarizeGpuInfo(
      {
        gpuDevice: [
          {
            vendorId: 0x1002,
            deviceString:
              'ANGLE (ATI, AMD Radeon RX 580 Series (0x000067DF) Direct3D11 vs_5_0 ps_5_0, D3D11)',
          },
        ],
      },
      'win32'
    );
    expect(r!.gpus[0]).toMatchObject({ vendorKey: 'amd', model: 'Radeon RX 580 Series' });
  });

  it('returns an empty model on an ANGLE vendor mismatch', () => {
    const r = summarizeGpuInfo(
      {
        gpuDevice: [
          { vendorId: 0x10de, deviceString: 'ANGLE (Intel, Intel(R) UHD Graphics 630, D3D11)' },
        ],
      },
      'win32'
    );
    expect(r!.gpus[0]).toMatchObject({ vendorKey: 'nvidia', model: '' });
  });

  it('never produces a Device 0x label or leaks ids, versions or raw strings', () => {
    const result = summarizeGpuInfo(
      { gpuDevice: [APPLE, INTEL_UHD, NVIDIA_RTX, { vendorId: 0x9999, deviceId: 0xbeef }] },
      'darwin'
    );
    const json = JSON.stringify(result);
    expect(json).not.toContain('Device 0x');
    expect(json).not.toContain('0x');
    expect(json).not.toContain('27.2.1');
    expect(json).not.toContain('ANGLE');
    expect(json).not.toContain('Direct3D');
    expect(json).not.toContain('driverVersion');
    expect(json).not.toContain('Google Inc.');
    expect(Object.keys(result!.gpus[0]).sort()).toEqual([
      'inUse',
      'model',
      'vendorKey',
      'vendorLabel',
    ]);
  });

  it('includes encodeProfiles from the same info', () => {
    const result = summarizeGpuInfo(
      {
        gpuDevice: [APPLE],
        videoEncodeAcceleratorSupportedProfiles: [{ profile: 1 }, { profile: 12 }],
      },
      'darwin'
    );
    expect(result!.encodeProfiles.sort()).toEqual(['video/H264', 'video/VP9']);
  });
});

describe('modelFromDeviceString', () => {
  it('returns empty for non-strings', () => {
    expect(modelFromDeviceString(undefined, 'intel')).toBe('');
    expect(modelFromDeviceString(42, 'intel')).toBe('');
  });

  it('returns empty for an ANGLE string without a comma', () => {
    expect(modelFromDeviceString('ANGLE (Intel)', 'intel')).toBe('');
  });

  it('handles an ANGLE string with only vendor and renderer', () => {
    expect(modelFromDeviceString('ANGLE (NVIDIA, NVIDIA GeForce GTX 960)', 'nvidia')).toBe(
      'GeForce GTX 960'
    );
  });

  it('strips control and bidi characters', () => {
    const dirty = 'NVIDIA Ge\u0000Fo\u202Ee\u2066rce\u200F\u061C RTX\u007f 4090\u0085';
    const out = modelFromDeviceString(dirty, 'nvidia');
    expect(out).not.toMatch(
      /[\u0000-\u001f\u007f-\u009f\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/
    );
    expect(out).toBe('Ge Fo e rce RTX 4090');
  });

  it('caps at 96 code points measured with Array.from', () => {
    const emoji = '\u{1F600}'.repeat(200);
    const out = modelFromDeviceString(emoji, 'other');
    expect(Array.from(out)).toHaveLength(96);
    expect(out).toHaveLength(192);
  });

  it('strips the vendor word with trademark marks and collapses spaces', () => {
    expect(modelFromDeviceString('Intel(R)   Iris(R)  Xe Graphics', 'intel')).toBe(
      'Iris(R) Xe Graphics'
    );
    expect(modelFromDeviceString('NVIDIA® GeForce', 'nvidia')).toBe('GeForce');
  });

  it('strips a Mesa prefix and a trailing PCI id on non-ANGLE strings', () => {
    expect(modelFromDeviceString('Mesa AMD Radeon (0x73bf)', 'amd')).toBe('Radeon');
  });

  it('keeps an ANGLE renderer for an unrecognised vendor name', () => {
    expect(modelFromDeviceString('ANGLE (Acme, Acme Chip 1, OpenGL)', 'other')).toBe('Acme Chip 1');
  });
});

describe('extractEncodeProfiles', () => {
  it('returns [] for non-objects and a missing key', () => {
    expect(extractEncodeProfiles(null)).toEqual([]);
    expect(extractEncodeProfiles({})).toEqual([]);
  });

  it('warns and returns [] when the key is not an array', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(extractEncodeProfiles({ videoEncodeAcceleratorSupportedProfiles: 'x' })).toEqual([]);
    expect(warn).toHaveBeenCalled();
  });

  it('maps interleaved Chromium encode profiles by exact value', () => {
    const result = extractEncodeProfiles({
      videoEncodeAcceleratorSupportedProfiles: [
        { profile: 24 }, // AV1, not HEVC
        { profile: 16 }, // HEVC
        { profile: 23 }, // Theora, ignored
        { profile: 27 }, // Dolby Vision, ignored
        { profile: 35 }, // HEVC extension profile
        { profile: 11 }, // VP8
      ],
    });
    expect(result.sort()).toEqual(['video/AV1', 'video/HEVC', 'video/VP8']);
  });

  it('accepts bare numbers, dedupes and ignores non-numeric or unknown profiles', () => {
    const result = extractEncodeProfiles({
      videoEncodeAcceleratorSupportedProfiles: [
        1,
        2,
        { profile: 3 },
        { profile: '1' },
        'x',
        null,
        99,
        -1,
      ],
    });
    expect(result).toEqual(['video/H264']);
  });

  it('maps every allowlisted range and ignores Dolby Vision and Theora', () => {
    expect(VIDEO_CODEC_PROFILE_MIMES.get(0)).toBe('video/H264');
    expect(VIDEO_CODEC_PROFILE_MIMES.get(10)).toBe('video/H264');
    expect(VIDEO_CODEC_PROFILE_MIMES.get(12)).toBe('video/VP9');
    expect(VIDEO_CODEC_PROFILE_MIMES.get(15)).toBe('video/VP9');
    expect(VIDEO_CODEC_PROFILE_MIMES.get(18)).toBe('video/HEVC');
    expect(VIDEO_CODEC_PROFILE_MIMES.get(29)).toBe('video/HEVC');
    expect(VIDEO_CODEC_PROFILE_MIMES.get(36)).toBe('video/HEVC');
    expect(VIDEO_CODEC_PROFILE_MIMES.get(26)).toBe('video/AV1');
    for (const ignored of [19, 20, 21, 22, 23, 27, 28, 37, 38]) {
      expect(VIDEO_CODEC_PROFILE_MIMES.has(ignored)).toBe(false);
    }
  });
});

const INVISIBLE_CHARS: Array<[string, string]> = [
  ['U+200B', '\u200B'],
  ['U+200C', '\u200C'],
  ['U+200D', '\u200D'],
  ['U+2060', '\u2060'],
  ['U+2064', '\u2064'],
  ['U+206E', '\u206E'],
  ['U+00AD', '\u00AD'],
  ['U+FE0F', '\uFE0F'],
  ['U+E0041', '\u{E0041}'],
  ['U+180E', '\u180E'],
  ['U+3164', '\u3164'],
  ['U+FFF9', '\uFFF9'],
];

function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i++;
        continue;
      }
      return true;
    }
    if (c >= 0xdc00 && c <= 0xdfff) return true;
  }
  return false;
}

describe('modelFromDeviceString: versions and PCI ids never leak', () => {
  it('drops the Mesa radeonsi driver tuple from an AMD string', () => {
    expect(
      modelFromDeviceString(
        'Radeon RX 7900 XTX (radeonsi, navi31, LLVM 17.0.6, DRM 3.57, 6.8.0-49-generic)',
        'amd'
      )
    ).toBe('Radeon RX 7900 XTX');
  });

  it('drops a PCI id that is not at the end of the string', () => {
    expect(
      modelFromDeviceString(
        'AMD Radeon RX 580 (0x000067DF) (radeonsi, polaris10, LLVM 15.0.7, DRM 3.42)',
        'amd'
      )
    ).toBe('Radeon RX 580');
  });

  it('unwraps the ANGLE Vulkan wrapper and drops the PCI id', () => {
    expect(
      modelFromDeviceString('Vulkan 1.3.274 (Intel(R) Graphics (RPL-P) (0x0000A7A0))', 'intel')
    ).toBe('Graphics (RPL-P)');
  });

  it('drops a mid-string PCI id and the Direct3D9Ex suffix', () => {
    expect(
      modelFromDeviceString('HD Graphics 4600 (0x00000412) Direct3D9Ex vs_3_0 ps_3_0', 'intel')
    ).toBe('HD Graphics 4600');
  });

  it('leaks no id or Direct3D text through an ANGLE D3D9Ex wrapper', () => {
    const out = modelFromDeviceString(
      'ANGLE (Intel, Intel(R) HD Graphics 4600 (0x00000412) Direct3D9Ex vs_3_0 ps_3_0, D3D9Ex)',
      'intel'
    );
    expect(out).toBe('HD Graphics 4600');
    expect(out).not.toContain('0x');
    expect(out).not.toContain('Direct3D');
  });

  it('drops the Mesa ACO compiler tag', () => {
    expect(modelFromDeviceString('Radeon RX 6800 (radeonsi, navi21, ACO)', 'amd')).toBe(
      'Radeon RX 6800'
    );
  });

  it.each([
    ['zink Vulkan 1.3(NVIDIA GeForce RTX 3080 (NVIDIA_PROPRIETARY))', 'nvidia', 'GeForce RTX 3080'],
    [
      'zink Vulkan 1.3(AMD Radeon RX 6800 (RADV NAVI21) (MESA_RADV))',
      'amd',
      'Radeon RX 6800 (RADV NAVI21)',
    ],
    [
      'ANGLE (Intel, Vulkan 1.3.274 (Intel(R) Graphics (RPL-P) (0x0000A7A0)), Intel open-source Mesa driver-24.0.9)',
      'intel',
      'Graphics (RPL-P)',
    ],
    [
      'ANGLE (NVIDIA Corporation, Vulkan 1.3.277 (NVIDIA GeForce RTX 4070 (0x00002786)), NVIDIA-550.120.0.0)',
      'nvidia',
      'GeForce RTX 4070',
    ],
  ] as const)('strips Zink and Vulkan driver ids from %j', (input, vendor, expected) => {
    expect(modelFromDeviceString(input, vendor)).toBe(expected);
  });

  it.each(['Some GPU rev 0x1f', 'Some GPU 2.1'])('fails closed on %j', (input) => {
    expect(modelFromDeviceString(input, 'other')).toBe('');
  });

  it.each([
    ['Device 2684', 'nvidia'],
    ['NVIDIA Device 2684', 'nvidia'],
    ['device 26ab', 'nvidia'],
    ['Radeon RX 580 (rev c8)', 'amd'],
    ['AD102 (REV C8)', 'nvidia'],
    ['AMD Device 73bf', 'amd'],
  ] as const)('blanks the libpci placeholder or revision form %j', (input, vendor) => {
    expect(modelFromDeviceString(input, vendor)).toBe('');
  });

  it.each([
    ['NVIDIA GeForce RTX 4090', 'nvidia', 'GeForce RTX 4090'],
    ['Intel(R) Arc(TM) A770 Graphics', 'intel', 'Arc(TM) A770 Graphics'],
    ['Radeon RX 7900 XTX', 'amd', 'Radeon RX 7900 XTX'],
    ['Apple M5 Pro', 'apple', 'M5 Pro'],
    // The word "Device" without exactly four hex digits is a real model name.
    ['Radeon Device Pro W6800', 'amd', 'Radeon Device Pro W6800'],
    ['Mali Device 12', 'arm', 'Mali Device 12'],
    ['Device 26845', 'other', 'Device 26845'],
    // Four hex digits without the word "Device" are kept too.
    ['Radeon RX 6800 XT 16GB 2684', 'amd', 'Radeon RX 6800 XT 16GB 2684'],
    ['Quadro P4000 c8', 'nvidia', 'Quadro P4000 c8'],
  ] as const)('keeps the realistic model %j', (input, vendor, expected) => {
    expect(modelFromDeviceString(input, vendor)).toBe(expected);
  });

  it('carries no version from the Linux fixture through summarizeGpuInfo', () => {
    const result = summarizeGpuInfo(
      {
        gpuDevice: [
          {
            active: true,
            vendorId: 0x1002,
            deviceString:
              'Radeon RX 7900 XTX (radeonsi, navi31, LLVM 17.0.6, DRM 3.57, 6.8.0-49-generic)',
          },
        ],
      },
      'linux'
    );
    expect(result!.gpus[0].model).toBe('Radeon RX 7900 XTX');
    expect(result!.device).toBe('Radeon RX 7900 XTX');
    expect(result!.gpus[0].model).not.toMatch(/\d+\.\d+/);
    expect(result!.device).not.toMatch(/\d+\.\d+/);
  });
});

describe('modelFromDeviceString: invisible characters and surrogates', () => {
  it('does not leave a lone surrogate when the 512 slice splits an emoji', () => {
    const out = modelFromDeviceString(' '.repeat(511) + '\u{1F600}', 'other');
    expect(hasLoneSurrogate(out)).toBe(false);
    for (let i = 0; i < out.length; i++) {
      const c = out.charCodeAt(i);
      expect(c >= 0xd800 && c <= 0xdfff).toBe(false);
    }
  });

  it.each(INVISIBLE_CHARS)('removes %s from a model', (_name, ch) => {
    const out = modelFromDeviceString(`M5${ch}Pro`, 'other');
    expect(out).not.toContain(ch);
    expect(out.replace(/\s/g, '')).toBe('M5Pro');
  });
});

describe('summarizeGpuInfo / extractEncodeProfiles hardening', () => {
  it('reads gpuDevice exactly once', () => {
    let reads = 0;
    const info = {
      get gpuDevice() {
        reads++;
        return [APPLE];
      },
    };
    summarizeGpuInfo(info, 'darwin');
    expect(reads).toBe(1);
  });

  it('reads an encode profile at index 255 (positive control for the cap)', () => {
    const profiles = Array.from({ length: 300 }, (_, i) => ({
      profile: i === 255 ? 24 : 999,
    }));
    expect(extractEncodeProfiles({ videoEncodeAcceleratorSupportedProfiles: profiles })).toContain(
      'video/AV1'
    );
  });

  it('caps encode profiles so entries past index 255 are ignored', () => {
    const profiles = Array.from({ length: 300 }, (_, i) => ({
      profile: i >= 256 ? 24 : 999,
    }));
    expect(
      extractEncodeProfiles({ videoEncodeAcceleratorSupportedProfiles: profiles })
    ).not.toContain('video/AV1');
  });
});
