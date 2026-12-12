import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { NATIVE_ADDON_ENV, resolveNativeAddonPath } from '../../../src/main/nativeAddonPath';

const DEV_PATH = path.join(
  '/repo',
  'native',
  'concord-audiocap',
  'build',
  'Release',
  'concord_audiocap.node'
);

describe('resolveNativeAddonPath (#3194)', () => {
  it('resolves into Resources when packaged', () => {
    expect(resolveNativeAddonPath('darwin', true, '/App/Contents/Resources', '/repo')).toBe(
      path.join('/App/Contents/Resources', 'concord_audiocap.node')
    );
  });

  it('resolves into the repo build dir when not packaged', () => {
    expect(resolveNativeAddonPath('darwin', false, undefined, '/repo')).toBe(DEV_PATH);
  });

  // Electron types resourcesPath as always-present; at runtime it is undefined in
  // dev and under vitest. resolveTrayIconPath guards it for the same reason
  // (src/main/tray.ts:83). Without the guard this becomes path.join(undefined, …),
  // which throws only under packaging — the worst place to find out.
  it('falls back to the dev path when packaged but resourcesPath is undefined', () => {
    expect(resolveNativeAddonPath('win32', true, undefined, '/repo')).toBe(DEV_PATH);
  });

  it('resolves for win32 when packaged', () => {
    expect(resolveNativeAddonPath('win32', true, 'C:\\App\\Resources', '/repo')).toBe(
      path.join('C:\\App\\Resources', 'concord_audiocap.node')
    );
  });

  it('resolves for linux x64 when packaged', () => {
    expect(resolveNativeAddonPath('linux', true, '/opt/Concord/resources', '/repo', 'x64')).toBe(
      path.join('/opt/Concord/resources', 'concord_audiocap.node')
    );
  });

  it('returns null on linux arm64 (video-only per ADR-0043 Linux amendment #202)', () => {
    expect(
      resolveNativeAddonPath('linux', true, '/opt/Concord/resources', '/repo', 'arm64')
    ).toBeNull();
  });

  it.each(['freebsd', 'aix'] as const)(
    'returns null on unsupported platform %s',
    (platform) => {
      expect(resolveNativeAddonPath(platform, true, '/App/Contents/Resources', '/repo')).toBeNull();
    }
  );

  it('exports the env var name the loader and the fork agree on', () => {
    expect(NATIVE_ADDON_ENV).toBe('CONCORD_AUDIOCAP_PATH');
  });
});
