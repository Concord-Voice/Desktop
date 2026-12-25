// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  compareUpdateVersions,
  extractWindowsInstallerVersion,
  isStrictlyNewerVersion,
  isVersionAtOrAbove,
  matchesPeFileVersion,
  matchesPeProductVersion,
  maxUpdateVersion,
  parseUpdateVersion,
} from '../../../src/shared/updateVersion';

describe('updateVersion', () => {
  it('parses valid SemVer 2.0 release and prerelease versions', () => {
    expect(parseUpdateVersion('0.6.2')).toEqual({
      major: 0,
      minor: 6,
      patch: 2,
      prerelease: [],
      raw: '0.6.2',
    });
    expect(parseUpdateVersion('0.7.0-pilot.1')).toEqual({
      major: 0,
      minor: 7,
      patch: 0,
      prerelease: ['pilot', 1],
      raw: '0.7.0-pilot.1',
    });
  });

  it.each([
    '',
    'v0.6.2',
    '0.6.2+build.1',
    '01.2.3',
    '0.02.3',
    '0.2.03',
    '0.6.2 ',
    '0.6',
    null,
    undefined,
    123,
  ])('rejects invalid version %j', (raw) => {
    expect(parseUpdateVersion(raw)).toBeNull();
  });

  it('orders prerelease and release versions per SemVer 2.0 precedence', () => {
    const ordered = [
      '0.6.1',
      '0.6.2',
      '0.7.0-pilot.1',
      '0.7.0-pilot.2',
      '0.7.0-pilot.10',
      '0.7.0-rc.1',
      '0.7.0',
      '1.0.0',
    ];
    for (let i = 0; i < ordered.length; i += 1) {
      expect(compareUpdateVersions(ordered[i], ordered[i])).toBe(0);
      for (let j = i + 1; j < ordered.length; j += 1) {
        expect(compareUpdateVersions(ordered[i], ordered[j])).toBe(-1);
        expect(compareUpdateVersions(ordered[j], ordered[i])).toBe(1);
        expect(isStrictlyNewerVersion(ordered[j], ordered[i])).toBe(true);
        expect(isStrictlyNewerVersion(ordered[i], ordered[j])).toBe(false);
        expect(isVersionAtOrAbove(ordered[j], ordered[i])).toBe(true);
        expect(isVersionAtOrAbove(ordered[i], ordered[j])).toBe(false);
      }
    }
    expect(compareUpdateVersions('0.6.2', 'v0.6.3')).toBeNull();
    expect(isStrictlyNewerVersion('v0.6.3', '0.6.2')).toBe(false);
  });

  it('computes maxUpdateVersion safely', () => {
    expect(maxUpdateVersion('0.6.2', '0.7.0-pilot.1')).toBe('0.7.0-pilot.1');
    expect(maxUpdateVersion('0.7.0', '0.6.2')).toBe('0.7.0');
    expect(maxUpdateVersion(null, '0.6.2')).toBe('0.6.2');
    expect(maxUpdateVersion('0.6.2', 'invalid')).toBe('0.6.2');
    expect(maxUpdateVersion('bad', 'also-bad')).toBeNull();
  });

  it('matches PE ProductVersion and FileVersion strictly', () => {
    expect(matchesPeProductVersion('0.6.2', '0.6.2')).toBe(true);
    expect(matchesPeProductVersion(' 0.6.2 ', '0.6.2')).toBe(true);
    expect(matchesPeProductVersion('0.7.0-pilot.1', '0.7.0-pilot.1')).toBe(true);
    expect(matchesPeProductVersion('0.6.1', '0.6.2')).toBe(false);
    expect(matchesPeProductVersion('0.6.2.0', '0.6.2')).toBe(false);

    expect(matchesPeFileVersion('0.6.2', '0.6.2')).toBe(true);
    expect(matchesPeFileVersion('0.6.2.0', '0.6.2')).toBe(true);
    expect(matchesPeFileVersion('0.7.0.0', '0.7.0-pilot.1')).toBe(true);
    expect(matchesPeFileVersion('0.7.0-pilot.1', '0.7.0-pilot.1')).toBe(true);
    expect(matchesPeFileVersion('0.6.1.0', '0.6.2')).toBe(false);
    expect(matchesPeFileVersion('0.6.2.01', '0.6.2')).toBe(false);
    expect(matchesPeFileVersion('', '0.6.2')).toBe(false);
  });

  it('extracts versions from canonical Windows installer filenames', () => {
    expect(extractWindowsInstallerVersion('ConcordVoice-0.6.2-windows-x64-Setup.exe')).toBe(
      '0.6.2'
    );
    expect(
      extractWindowsInstallerVersion('ConcordVoice-0.7.0-pilot.2-windows-arm64-Setup.exe')
    ).toBe('0.7.0-pilot.2');
    expect(extractWindowsInstallerVersion('OtherInstaller.exe')).toBeNull();
    expect(extractWindowsInstallerVersion('ConcordVoice-v0.6.2-windows-x64-Setup.exe')).toBeNull();
  });
});
