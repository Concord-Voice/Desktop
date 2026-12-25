// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  installUpdateDownloadGuard,
  isAllowedChannelManifestFilename,
  isAllowedPlatformArtifactFilename,
  isAllowedUpdateRequestUrl,
  isAllowedWindowsInstallerFilename,
  validateUpdateManifestFiles,
  type UpdaterNetSession,
} from '../../../src/main/updateDownloadGuard';
import type { UpdateChannel } from '../../../src/shared/updateChannel';

describe('updateDownloadGuard', () => {
  describe('isAllowedWindowsInstallerFilename', () => {
    it.each([
      'ConcordVoice-0.6.2-windows-x64-Setup.exe',
      'ConcordVoiceSetup.exe',
      'update.exe',
      'Concord Voice Setup.exe',
      'A.exe',
    ])('accepts valid Windows installer filename %s', (name) => {
      expect(isAllowedWindowsInstallerFilename(name)).toBe(true);
    });

    it.each([
      ['empty string', ''],
      ['U+2018 quote', 'Concord\u2018Setup.exe'],
      ['U+2019 quote', 'Concord\u2019$(calc)\u2019.exe'],
      ['U+201A quote', 'Concord\u201ASetup.exe'],
      ['U+201B quote', 'Concord\u201BSetup.exe'],
      ['ASCII single quote', "Concord'Setup.exe"],
      ['double quote', 'Concord"Setup.exe'],
      ['semicolon', 'Concord;Setup.exe'],
      ['subexpression', 'Concord$(calc).exe'],
      ['backtick', 'Concord`nSetup.exe'],
      ['newline', 'Concord\nSetup.exe'],
      ['carriage return', 'Concord\rSetup.exe'],
      ['NUL byte', 'Concord\0Setup.exe'],
      ['traversal', '../evil.exe'],
      ['double dot', 'Concord..Setup.exe'],
      ['forward slash', 'dir/Setup.exe'],
      ['backslash', 'dir\\Setup.exe'],
      ['URL scheme', 'https://evil.example/Setup.exe'],
      ['percent encoding', 'Concord%20Setup.exe'],
      ['leading dot', '.Setup.exe'],
      ['leading space', ' Setup.exe'],
      ['trailing space before ext', 'Setup .exe'],
      ['windows blockmap disallowed', 'ConcordVoice-0.6.2-windows-x64-Setup.exe.blockmap'],
      ['wrong extension msi', 'ConcordVoice-0.6.2.msi'],
      ['wrong extension ps1', 'ConcordVoice.ps1'],
      ['too long', `${'a'.repeat(252)}.exe`],
    ])('rejects %s', (_label, name) => {
      expect(isAllowedWindowsInstallerFilename(name)).toBe(false);
    });
  });

  describe('isAllowedPlatformArtifactFilename', () => {
    it('accepts expected platform extensions and blockmaps where supported', () => {
      expect(
        isAllowedPlatformArtifactFilename('ConcordVoice-0.6.2-windows-x64-Setup.exe', 'win32')
      ).toBe(true);
      expect(
        isAllowedPlatformArtifactFilename(
          'ConcordVoice-0.6.2-windows-x64-Setup.exe.blockmap',
          'win32'
        )
      ).toBe(false);
      expect(
        isAllowedPlatformArtifactFilename('ConcordVoice-0.6.2-macos-arm64.zip', 'darwin')
      ).toBe(true);
      expect(
        isAllowedPlatformArtifactFilename('ConcordVoice-0.6.2-macos-arm64.zip.blockmap', 'darwin')
      ).toBe(true);
      expect(
        isAllowedPlatformArtifactFilename('ConcordVoice-0.6.2-linux-x86_64.AppImage', 'linux')
      ).toBe(true);
      expect(isAllowedPlatformArtifactFilename('ConcordVoice-0.6.2-linux-amd64.deb', 'linux')).toBe(
        true
      );
      expect(
        isAllowedPlatformArtifactFilename('ConcordVoice-0.6.2-linux-x86_64.rpm.blockmap', 'linux')
      ).toBe(true);
      expect(isAllowedPlatformArtifactFilename('ConcordVoice-0.6.2.exe', 'freebsd')).toBe(false);
    });
  });

  describe('isAllowedChannelManifestFilename', () => {
    it('matches manifests for each channel and platform', () => {
      expect(isAllowedChannelManifestFilename('latest.yml', 'stable', 'win32')).toBe(true);
      expect(isAllowedChannelManifestFilename('latest.yml', 'prerelease', 'win32')).toBe(true);
      expect(isAllowedChannelManifestFilename('pilot.yml', 'pilot', 'win32')).toBe(true);
      expect(isAllowedChannelManifestFilename('pilot.yml', 'stable', 'win32')).toBe(false);
      expect(isAllowedChannelManifestFilename('latest-mac.yml', 'stable', 'darwin')).toBe(true);
      expect(isAllowedChannelManifestFilename('pilot-mac.yml', 'pilot', 'darwin')).toBe(true);
      expect(isAllowedChannelManifestFilename('latest-linux.yml', 'stable', 'linux')).toBe(true);
      expect(isAllowedChannelManifestFilename('latest-linux-arm64.yml', 'stable', 'linux')).toBe(
        true
      );
      expect(isAllowedChannelManifestFilename('pilot-linux-x64.yml', 'pilot', 'linux')).toBe(true);
      expect(isAllowedChannelManifestFilename('latest.yml', 'stable', 'freebsd')).toBe(false);
    });
  });

  describe('validateUpdateManifestFiles', () => {
    it('accepts valid file arrays and optional path', () => {
      expect(
        validateUpdateManifestFiles(
          {
            files: [{ url: 'ConcordVoice-0.6.2-windows-x64-Setup.exe' }],
            path: 'ConcordVoice-0.6.2-windows-x64-Setup.exe',
          },
          'win32'
        )
      ).toBe(true);
    });

    it.each([
      ['null info', null],
      ['missing files', {}],
      ['empty files', { files: [] }],
      ['non-object entry', { files: ['ConcordVoice.exe'] }],
      ['absolute URL entry', { files: [{ url: 'https://evil.example/ConcordVoice.exe' }] }],
      ['curly quote entry', { files: [{ url: 'Concord\u2019$(calc)\u2019.exe' }] }],
      ['bad legacy path', { files: [{ url: 'ConcordVoice.exe' }], path: '../evil.exe' }],
    ])('rejects %s', (_label, info) => {
      expect(validateUpdateManifestFiles(info, 'win32')).toBe(false);
    });
  });

  describe('isAllowedUpdateRequestUrl', () => {
    it.each<[string, UpdateChannel, NodeJS.Platform]>([
      [
        'https://github.com/Concord-Voice/Desktop/releases/latest/download/latest.yml?noCache=abc',
        'stable',
        'win32',
      ],
      [
        'https://github.com/Concord-Voice/Desktop/releases/latest/download/ConcordVoice-0.6.2-windows-x64-Setup.exe',
        'stable',
        'win32',
      ],
      [
        'https://github.com/Concord-Voice/Desktop/releases/download/v0.6.2/ConcordVoice-0.6.2-windows-x64-Setup.exe',
        'prerelease',
        'win32',
      ],
      [
        'https://release-assets.githubusercontent.com/github-production-release-asset/12345/opaque-uuid?sp=r&sig=abc',
        'stable',
        'win32',
      ],
      [
        'https://objects.githubusercontent.com/github-production-release-asset-2e65be/12345/opaque-uuid?sig=abc',
        'prerelease',
        'win32',
      ],
      ['https://api.concordvoice.chat/api/v1/updates/pilot/pilot.yml', 'pilot', 'win32'],
      [
        'https://api.concordvoice.chat/api/v1/updates/pilot/ConcordVoice-0.6.2-windows-x64-Setup.exe',
        'pilot',
        'win32',
      ],
      [
        'https://0123456789abcdef.r2.cloudflarestorage.com/bucket/prefix/object?X-Amz-Signature=1',
        'pilot',
        'win32',
      ],
      [
        'https://github.com/Concord-Voice/Desktop/releases/latest/download/ConcordVoice-0.6.2-macos-arm64.zip.blockmap',
        'stable',
        'darwin',
      ],
    ])('allows %s (%s, %s)', (url, channel, platform) => {
      expect(isAllowedUpdateRequestUrl(url, channel, platform)).toBe(true);
    });

    it.each<[string, string, UpdateChannel, NodeJS.Platform]>([
      ['invalid URL', 'not-a-url', 'stable', 'win32'],
      [
        'non-https scheme',
        'http://github.com/Concord-Voice/Desktop/releases/latest/download/latest.yml',
        'stable',
        'win32',
      ],
      [
        'userinfo in URL',
        'https://user:pass@github.com/Concord-Voice/Desktop/releases/latest/download/latest.yml',
        'stable',
        'win32',
      ],
      [
        'non-default port',
        'https://github.com:8443/Concord-Voice/Desktop/releases/latest/download/latest.yml',
        'stable',
        'win32',
      ],
      [
        'other GitHub repo',
        'https://github.com/OtherOrg/OtherRepo/releases/latest/download/ConcordVoice.exe',
        'stable',
        'win32',
      ],
      [
        'raw.githubusercontent.com disallowed',
        'https://raw.githubusercontent.com/Concord-Voice/Desktop/main/latest.yml',
        'stable',
        'win32',
      ],
      [
        'codeload.github.com disallowed',
        'https://codeload.github.com/Concord-Voice/Desktop/zip/main',
        'stable',
        'win32',
      ],
      [
        'encoded slash in asset segment',
        'https://github.com/Concord-Voice/Desktop/releases/latest/download/a%2fSetup.exe',
        'stable',
        'win32',
      ],
      [
        'curly quote asset on GitHub',
        'https://github.com/Concord-Voice/Desktop/releases/latest/download/Concord%E2%80%99$(calc)%E2%80%99.exe',
        'stable',
        'win32',
      ],
      [
        'windows blockmap on GitHub',
        'https://github.com/Concord-Voice/Desktop/releases/latest/download/ConcordVoice-0.6.2-windows-x64-Setup.exe.blockmap',
        'stable',
        'win32',
      ],
      [
        'pilot endpoint on stable channel',
        'https://api.concordvoice.chat/api/v1/updates/pilot/pilot.yml',
        'stable',
        'win32',
      ],
      [
        'R2 host on stable channel',
        'https://acct.r2.cloudflarestorage.com/bucket/asset',
        'stable',
        'win32',
      ],
      [
        'GitHub host on pilot channel',
        'https://github.com/Concord-Voice/Desktop/releases/latest/download/latest.yml',
        'pilot',
        'win32',
      ],
      [
        'GitHub CDN on pilot channel',
        'https://release-assets.githubusercontent.com/github-production-release-asset/1/uuid',
        'pilot',
        'win32',
      ],
      [
        'pilot ticket endpoint blocked',
        'https://api.concordvoice.chat/api/v1/updates/pilot/ticket',
        'pilot',
        'win32',
      ],
      [
        'pilot disallowed filename',
        'https://api.concordvoice.chat/api/v1/updates/pilot/Concord%E2%80%99Setup.exe',
        'pilot',
        'win32',
      ],
      [
        'traversal segment',
        'https://github.com/Concord-Voice/Desktop/releases/download/../latest/download/latest.yml',
        'stable',
        'win32',
      ],
    ])('blocks %s', (_label, url, channel, platform) => {
      expect(isAllowedUpdateRequestUrl(url, channel, platform)).toBe(false);
    });
  });

  describe('installUpdateDownloadGuard', () => {
    it('returns false when netSession.webRequest.onBeforeRequest is unavailable', () => {
      expect(installUpdateDownloadGuard(undefined, () => 'stable', 'win32')).toBe(false);
      expect(installUpdateDownloadGuard({}, () => 'stable', 'win32')).toBe(false);
      expect(installUpdateDownloadGuard({ webRequest: {} }, () => 'stable', 'win32')).toBe(false);
    });

    it('cancels disallowed requests and notifies onBlocked without echoing the URL', () => {
      let registeredListener:
        ((details: { url: string }, cb: (res: { cancel?: boolean }) => void) => void) | undefined;
      const netSession: UpdaterNetSession = {
        webRequest: {
          onBeforeRequest(filter, listener) {
            expect(filter).toEqual({ urls: ['*://*/*'] });
            registeredListener = listener;
          },
        },
      };
      const onBlocked = vi.fn();

      expect(installUpdateDownloadGuard(netSession, () => 'stable', 'win32', onBlocked)).toBe(true);
      expect(registeredListener).toBeTypeOf('function');

      const allowCb = vi.fn();
      registeredListener!(
        {
          url: 'https://github.com/Concord-Voice/Desktop/releases/latest/download/latest.yml?noCache=1',
        },
        allowCb
      );
      expect(allowCb).toHaveBeenCalledWith({});
      expect(onBlocked).not.toHaveBeenCalled();

      const blockCb = vi.fn();
      registeredListener!({ url: 'https://evil.example/secret?token=abc' }, blockCb);
      expect(blockCb).toHaveBeenCalledWith({ cancel: true });
      expect(onBlocked).toHaveBeenCalledWith('disallowed update request URL');
    });
  });
});
