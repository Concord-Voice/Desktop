import { describe, it, expect } from 'vitest';
import {
  CODEC_FAMILY_GUIDE,
  CODEC_METADATA,
  CODEC_PROFILE_GUIDE,
  PROFILE_LEVEL_ID_LABELS,
  canonicalRouterCodecKey,
  codecChipLabel,
  codecFamilyLabel,
  codecProfileMenuLabel,
  isRouterSupportedCodecProfile,
  getCodecMetadata,
} from '@/renderer/components/Settings/codecMetadata';

describe('codecChipLabel H.264 profile-level-id labels', () => {
  it.each([
    ['42e01f', 'H.264 Constrained Baseline 3.1'],
    ['42001f', 'H.264 Baseline 3.1'],
    ['4d0032', 'H.264 Main 5.0'],
    ['640034', 'H.264 High 5.2'],
    ['4d401f', 'H.264 Main 3.1'],
    ['4d400a', 'H.264 Main 1.0'],
    ['F4000A', 'H.264 Predictive High 4:4:4 1.0'],
  ])('maps %s to a human label', (profileId, label) => {
    expect(codecChipLabel('video/H264', profileId)).toBe(label);
  });

  it('never returns raw hex for an unknown profile id', () => {
    expect(codecChipLabel('video/H264', 'aabbcc')).not.toMatch(/aabbcc/i);
  });

  it('falls back to the family label without a profile', () => {
    expect(codecChipLabel('video/H264', null)).toBe('H.264');
    expect(codecChipLabel('video/H264', undefined)).toBe('H.264');
  });

  it('labels VP9 and AV1 targets', () => {
    expect(codecChipLabel('video/VP9', '2')).toBe('VP9 Profile 2');
    expect(codecChipLabel('video/av1', 'hdr')).toBe('AV1 10-bit');
    expect(codecChipLabel('video/av1', 'sdr')).toBe('AV1 8-bit');
    expect(codecChipLabel('video/av1', null)).toBe('AV1');
  });

  it('exposes the canonical map for 10 known entries', () => {
    expect(Object.keys(PROFILE_LEVEL_ID_LABELS)).toHaveLength(10);
  });
});

describe('codec profile policy', () => {
  it('canonicalizes compatible client profile levels to router codec keys', () => {
    expect(canonicalRouterCodecKey('video/H264', '64001f')).toBe('video/h264:640034');
    expect(canonicalRouterCodecKey('video/H264', '4d401f')).toBe('video/h264:4d0032');
    expect(canonicalRouterCodecKey('video/H264', '42e034')).toBe('video/h264:42e01f');

    for (const profileId of ['42001f', '640c1f', 'f4000a']) {
      expect(canonicalRouterCodecKey('video/H264', profileId)).toBeNull();
    }
  });

  it('accepts client H.264 levels in the same profile classes advertised by the router', () => {
    for (const profileId of ['42e01f', '4d0032', '640034']) {
      expect(isRouterSupportedCodecProfile('video/H264', profileId)).toBe(true);
    }
    expect(isRouterSupportedCodecProfile('video/H264', '4d401f')).toBe(true);
    expect(isRouterSupportedCodecProfile('video/H264', '64001f')).toBe(true);

    for (const profileId of ['42001f', '640c1f', 'f4000a', null]) {
      expect(isRouterSupportedCodecProfile('video/H264', profileId)).toBe(false);
    }
    expect(isRouterSupportedCodecProfile('video/AV1', null)).toBe(true);
    expect(isRouterSupportedCodecProfile('video/VP9', '0')).toBe(true);
    expect(isRouterSupportedCodecProfile('video/VP9', '2')).toBe(true);
    expect(isRouterSupportedCodecProfile('video/VP9', '1')).toBe(false);
    expect(isRouterSupportedCodecProfile('video/VP9', '3')).toBe(false);
    expect(isRouterSupportedCodecProfile('video/VP8', null)).toBe(true);
    expect(isRouterSupportedCodecProfile('video/HEVC', null)).toBe(false);
  });

  it('uses the canonical router label for compatible client H.264 levels', () => {
    expect(codecProfileMenuLabel('video/H264', '64001f')).toBe('H.264 High 5.2');
    expect(codecProfileMenuLabel('video/H264', '4d401f')).toBe('H.264 Main 5.0');
  });

  it('keeps AV1 application targets distinct while mapping both to RTP AV1', () => {
    expect(canonicalRouterCodecKey('video/AV1', 'hdr')).toBe('video/av1');
    expect(canonicalRouterCodecKey('video/AV1', 'sdr')).toBe('video/av1');
    expect(codecProfileMenuLabel('video/AV1', 'hdr')).toBe('AV1 10-bit');
    expect(codecProfileMenuLabel('video/AV1', 'sdr')).toBe('AV1 8-bit');
  });
});

describe('getCodecMetadata', () => {
  it('returns AV1 metadata by base name', () => {
    const meta = getCodecMetadata('av1');
    expect(meta).not.toBeNull();
    expect(meta?.quality).toBe('Ultra');
    expect(meta?.hdrCapable).toBe(true);
  });

  it('accepts mimeType form', () => {
    const meta = getCodecMetadata('video/VP9');
    expect(meta?.quality).toBe('High');
    expect(meta?.hdrCapable).toBe(false);
  });

  it('marks only VP9 profile 2 as HDR-capable', () => {
    expect(getCodecMetadata('video/VP9:0')?.hdrCapable).toBe(false);
    expect(getCodecMetadata('video/VP9:2')?.hdrCapable).toBe(true);
  });

  it('accepts composite key form with profile suffix', () => {
    const meta = getCodecMetadata('video/H264:42001f');
    expect(meta?.quality).toBe('Mid');
  });

  it('keeps every surfaced H.264 profile SDR-only', () => {
    for (const profileId of ['42e01f', '42001f', '4d0032', '640034', 'f4000a']) {
      expect(getCodecMetadata(`video/H264:${profileId}`)?.hdrCapable).toBe(false);
    }
  });

  it('returns null for unknown codec', () => {
    expect(getCodecMetadata('theora')).toBeNull();
  });

  it('returns metadata for each canonical base codec', () => {
    for (const base of ['av1', 'vp9', 'vp8', 'h264', 'h265', 'hevc']) {
      expect(getCodecMetadata(base)).not.toBeNull();
    }
  });
});

describe('codecChipLabel', () => {
  it('labels every CODEC_PROFILE_GUIDE key with its guide label', () => {
    const expected: Record<string, string> = {
      'video/av1:hdr': 'AV1 10-bit',
      'video/av1:sdr': 'AV1 8-bit',
      'video/av1': 'AV1',
      'video/vp9:2': 'VP9 Profile 2',
      'video/vp9:0': 'VP9 Profile 0',
      'video/h264:640034': 'H.264 High 5.2',
      'video/h264:4d0032': 'H.264 Main 5.0',
      'video/h264:42e01f': 'H.264 Constrained Baseline 3.1',
      'video/vp8': 'VP8',
    };
    expect(CODEC_PROFILE_GUIDE.map((row) => row.key)).toEqual(Object.keys(expected));
    CODEC_PROFILE_GUIDE.forEach((row) => expect(row.label).toBe(expected[row.key]));
    const [mime, profile] = ['video/h264', '640034'];
    expect(codecChipLabel(mime, profile)).toBe('H.264 High 5.2');
  });

  it('composes H.264 levels from the label map', () => {
    expect(codecChipLabel('video/H264', '64001f')).toBe('H.264 High 3.1');
    expect(codecChipLabel('video/H264', '4d401f')).toBe('H.264 Main 3.1');
    expect(codecChipLabel('video/H264', '4D401F')).toBe('H.264 Main 3.1');
  });

  it('falls back to the profile class for an H.264 id missing from the label map', () => {
    expect(PROFILE_LEVEL_ID_LABELS['640028']).toBeUndefined();
    expect(codecChipLabel('video/H264', '640028')).toBe('H.264 High');
    expect(PROFILE_LEVEL_ID_LABELS['4d0028']).toBeUndefined();
    expect(codecChipLabel('video/H264', '4d0028')).toBe('H.264 Main');
  });

  it('returns the bare family for a missing or unrecognised H.264 profile', () => {
    expect(codecChipLabel('video/H264', null)).toBe('H.264');
    expect(codecChipLabel('video/H264', undefined)).toBe('H.264');
    expect(codecChipLabel('video/H264', 'zzzzzz')).toBe('H.264');
  });

  it('labels VP9 profiles and defaults null to Profile 0', () => {
    expect(codecChipLabel('video/VP9', '2')).toBe('VP9 Profile 2');
    expect(codecChipLabel('video/VP9', null)).toBe('VP9 Profile 0');
    expect(codecChipLabel('video/VP9', 'abc')).toBe('VP9');
  });

  it('labels AV1 application targets and leaves bare AV1 alone', () => {
    expect(codecChipLabel('video/AV1', 'hdr')).toBe('AV1 10-bit');
    expect(codecChipLabel('video/AV1', 'sdr')).toBe('AV1 8-bit');
    expect(codecChipLabel('video/AV1', null)).toBe('AV1');
  });

  it('labels VP8 and passes unknown mime types through without the video/ prefix', () => {
    expect(codecChipLabel('video/VP8', null)).toBe('VP8');
    expect(codecChipLabel('video/theora', null)).toBe('theora');
    expect(codecChipLabel('thing', null)).toBe('thing');
  });
});

describe('codecFamilyLabel', () => {
  it('maps every family in mixed case', () => {
    expect(codecFamilyLabel('video/H264')).toBe('H.264');
    expect(codecFamilyLabel('video/h264')).toBe('H.264');
    expect(codecFamilyLabel('video/H265')).toBe('H.265 (HEVC)');
    expect(codecFamilyLabel('video/HEVC')).toBe('H.265 (HEVC)');
    expect(codecFamilyLabel('VIDEO/hevc')).toBe('H.265 (HEVC)');
    expect(codecFamilyLabel('video/Vp8')).toBe('VP8');
    expect(codecFamilyLabel('video/vp9')).toBe('VP9');
    expect(codecFamilyLabel('video/Av1')).toBe('AV1');
  });
});

describe('CODEC_FAMILY_GUIDE', () => {
  it('has the five format rows with their standards text', () => {
    expect(CODEC_FAMILY_GUIDE).toHaveLength(5);
    expect(
      CODEC_FAMILY_GUIDE.map((row) => [row.key, row.label, row.standard, row.software])
    ).toEqual([
      [
        'video/h264',
        'H.264',
        'ITU-T H.264 | ISO/IEC 14496-10 (Advanced Video Coding)',
        'OpenH264 (encoding), FFmpeg (decoding)',
      ],
      [
        'video/h265',
        'H.265 (HEVC)',
        'ITU-T H.265 | ISO/IEC 23008-2 (High Efficiency Video Coding)',
        'None — hardware only',
      ],
      ['video/vp8', 'VP8', 'IETF RFC 6386 (VP8 Data Format and Decoding Guide)', 'libvpx'],
      [
        'video/vp9',
        'VP9',
        'VP9 Bitstream & Decoding Process Specification (WebM Project)',
        'libvpx',
      ],
      [
        'video/av1',
        'AV1',
        'AV1 Bitstream & Decoding Process Specification (Alliance for Open Media)',
        'libaom (encoding), dav1d (decoding)',
      ],
    ]);
  });

  it('avoids AVC, patent, royalty and "yet" wording in user-facing copy', () => {
    const copy = [
      ...CODEC_FAMILY_GUIDE.map((row) => [row.label, row.note ?? '']),
      ...CODEC_PROFILE_GUIDE.map((row) => [row.label, row.standard, row.meaning]),
      ...Object.values(CODEC_METADATA).map((meta) => [meta.description, meta.compression]),
    ].flat();
    // The family standard names the formal "Advanced Video Coding" title; the bare
    // 'AVC' acronym must not appear in labels, notes, meanings or descriptions.
    copy.forEach((text) => {
      expect(text).not.toMatch(/AVC/);
      expect(text).not.toMatch(/patent/i);
      expect(text).not.toMatch(/royalt/i);
      expect(text).not.toMatch(/ yet\b/i);
    });
    CODEC_FAMILY_GUIDE.forEach((row) => expect(row.standard).not.toMatch(/AVC/));
  });
});
