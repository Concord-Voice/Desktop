// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ALLOWED_WINDOWS_PUBLISHERS } from '../../../src/shared/allowedWindowsPublishers';
import { PILOT_UPDATE_ENDPOINT_URL, UPDATE_ENDPOINT_URL } from '../../../src/shared/updateEndpoint';
import { UPDATE_CHANNEL_CHANGED } from '../../../src/shared/updateChannel';
import type * as VerifyWindowsSignature from '../../../src/main/verifyWindowsSignature';

// ── Hoisted mocks ────────────────────────────────────────────────────────

const mockOnBeforeRequest = vi.hoisted(() => vi.fn());
const mockOnBeforeSendHeaders = vi.hoisted(() => vi.fn());

const mockAutoUpdater = vi.hoisted(() => ({
  logger: null as unknown,
  autoDownload: true,
  autoInstallOnAppQuit: true,
  allowDowngrade: true,
  allowPrerelease: true,
  channel: null as unknown,
  disableDifferentialDownload: false,
  netSession: {
    webRequest: {
      onBeforeRequest: mockOnBeforeRequest,
      onBeforeSendHeaders: mockOnBeforeSendHeaders,
    },
  },
  isUpdateSupported: undefined as unknown,
  isUserWithinRollout: undefined as unknown,
  on: vi.fn(),
  setFeedURL: vi.fn(),
  checkForUpdates: vi.fn().mockResolvedValue(undefined),
  downloadUpdate: vi.fn().mockResolvedValue([]),
  quitAndInstall: vi.fn(),
  verifyUpdateCodeSignature: null as unknown,
}));

const mockLogger = vi.hoisted(() => ({
  info: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
  debug: vi.fn(),
  getLogPath: vi.fn().mockReturnValue('/tmp/test-update.log'),
}));

const mockVerifyLinuxArtifact = vi.hoisted(() => vi.fn());
const mockGetMonotonicVersionFloor = vi.hoisted(() => vi.fn(() => '1.0.0'));
const mockRecordInstalledVersion = vi.hoisted(() => vi.fn(() => '1.0.0'));
const mockDiscardPreparedUpdate = vi.hoisted(() => vi.fn());
const mockPrepareForUpdate = vi.hoisted(() => vi.fn().mockResolvedValue(true));
const mockIsVersionLocallyBlocked = vi.hoisted(() => vi.fn().mockReturnValue(false));
const mockNetFetch = vi.hoisted(() => vi.fn());
const mockNetRequest = vi.hoisted(() => vi.fn());
const mockAppGetVersion = vi.hoisted(() => vi.fn().mockReturnValue('1.0.0'));
const mockGetCachedAccessToken = vi.hoisted(() =>
  vi.fn<() => string | null>(() => 'saas-jwt-token')
);
const mockRestoreRefreshToken = vi.hoisted(() =>
  vi.fn(async (): Promise<{ status: 'no_session' | 'ok' | 'tampered' | 'unavailable' }> => ({
    status: 'no_session',
  }))
);
const mockRestoreE2EEKeys = vi.hoisted(() => vi.fn(async () => null));
const mockPerformRefresh = vi.hoisted(() => vi.fn(async () => ({ status: 'failed' as const })));
const mockGetApiBaseUrl = vi.hoisted(() => vi.fn(() => 'https://api.concordvoice.chat'));
const mockGetAttestationSession = vi.hoisted(() => vi.fn(() => null));
const mockGetMachineId = vi.hoisted(() => vi.fn<() => string | null>(() => null));
const PUBLIC_RECOVERY_FEED_URL =
  'https://github.com/Concord-Voice/Desktop/releases/latest/download';

vi.mock('electron-updater', () => ({
  autoUpdater: mockAutoUpdater,
}));

vi.mock('electron', () => ({
  app: {
    getVersion: mockAppGetVersion,
    getPath: vi.fn().mockReturnValue('/tmp/test-userdata'),
    isPackaged: true,
  },
  BrowserWindow: vi.fn(),
  net: { fetch: mockNetFetch, request: mockNetRequest },
}));

vi.mock('../../../src/main/tokenManager', () => ({
  custodyFor: vi.fn(() => ({
    getCachedAccessToken: mockGetCachedAccessToken,
    restoreRefreshToken: mockRestoreRefreshToken,
    restoreE2EEKeys: mockRestoreE2EEKeys,
    performRefresh: mockPerformRefresh,
  })),
}));

vi.mock('../../../src/main/apiBaseUrl', () => ({
  getApiBaseUrl: mockGetApiBaseUrl,
}));

vi.mock('../../../src/main/attestationService', () => ({
  getAttestationSession: mockGetAttestationSession,
}));

vi.mock('../../../src/main/machineId', () => ({
  getMachineId: mockGetMachineId,
}));

vi.mock('../../../src/main/verifyLinuxSignature', () => ({
  verifyLinuxArtifact: mockVerifyLinuxArtifact,
}));

import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';

const MOCK_DARWIN_BYTES = Buffer.from('mock-darwin-zip');
const MOCK_DARWIN_SHA512 = createHash('sha512').update(MOCK_DARWIN_BYTES).digest('base64');

vi.mock('node:fs', () => ({
  default: {
    readFileSync: vi.fn().mockImplementation(() => {
      throw new Error('ENOENT');
    }),
    createReadStream: vi.fn(() => Readable.from([MOCK_DARWIN_BYTES])),
    writeFileSync: vi.fn(),
    renameSync: vi.fn(),
    mkdirSync: vi.fn(),
    unlinkSync: vi.fn(),
  },
  readFileSync: vi.fn().mockImplementation(() => {
    throw new Error('ENOENT');
  }),
  createReadStream: vi.fn(() => Readable.from([MOCK_DARWIN_BYTES])),
  writeFileSync: vi.fn(),
  renameSync: vi.fn(),
  mkdirSync: vi.fn(),
  unlinkSync: vi.fn(),
}));

vi.mock('../../../src/main/updateLogger', () => ({
  createUpdateLogger: vi.fn().mockReturnValue(mockLogger),
}));

vi.mock('../../../src/main/updateSafety', () => ({
  prepareForUpdate: mockPrepareForUpdate,
  discardPreparedUpdate: mockDiscardPreparedUpdate,
  isVersionLocallyBlocked: mockIsVersionLocallyBlocked,
  getMonotonicVersionFloor: mockGetMonotonicVersionFloor,
  recordInstalledVersion: mockRecordInstalledVersion,
}));

vi.mock('../../../src/main/splashWindow', () => ({
  updateSplashStatus: vi.fn(),
  showSplashProgress: vi.fn(),
  updateSplashError: vi.fn(),
  showSplash: vi.fn(),
  closeSplash: vi.fn(),
}));

// ── Tests ────────────────────────────────────────────────────────────────

describe('updater', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    mockAppGetVersion.mockReset().mockReturnValue('1.0.0');
    mockIsVersionLocallyBlocked.mockReset().mockReturnValue(false);
    mockGetMonotonicVersionFloor.mockReset().mockReturnValue('1.0.0');
    mockRecordInstalledVersion.mockReset().mockReturnValue('1.0.0');
    mockNetFetch.mockReset();
    mockNetRequest.mockReset();
    mockGetCachedAccessToken.mockReset().mockReturnValue('saas-jwt-token');
    mockGetApiBaseUrl.mockReset().mockReturnValue('https://api.concordvoice.chat');
    mockGetAttestationSession.mockReset().mockReturnValue(null);
    mockGetMachineId.mockReset().mockReturnValue(null);
    Object.defineProperty(mockAutoUpdater, 'channel', {
      configurable: true,
      writable: true,
      enumerable: true,
      value: null,
    });
    mockAutoUpdater.allowDowngrade = true;
    mockAutoUpdater.allowPrerelease = true;
    mockAutoUpdater.disableDifferentialDownload = false;
    mockAutoUpdater.isUpdateSupported = undefined;
    mockAutoUpdater.isUserWithinRollout = undefined;
    const { _resetUpdateChannelPrefsForTesting } =
      await import('../../../src/main/updateChannelPrefs');
    _resetUpdateChannelPrefsForTesting();
  });

  afterEach(async () => {
    vi.useRealTimers();
    const fs = await import('node:fs');
    vi.mocked(fs.default.readFileSync)
      .mockReset()
      .mockImplementation(() => {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      });
    const { _resetUpdateChannelPrefsForTesting } =
      await import('../../../src/main/updateChannelPrefs');
    _resetUpdateChannelPrefsForTesting();
    vi.resetModules();
  });

  async function loadModule() {
    vi.resetModules();
    const { _resetUpdateChannelPrefsForTesting } =
      await import('../../../src/main/updateChannelPrefs');
    _resetUpdateChannelPrefsForTesting();
    const updater = await import('../../../src/main/updater');
    const splash = await import('../../../src/main/splashWindow');
    return { updater, splash };
  }

  /** Return the handler registered for a given autoUpdater event. */
  function getEventHandler(event: string): (...args: unknown[]) => void {
    const call = mockAutoUpdater.on.mock.calls.find((c: unknown[]) => c[0] === event);
    if (!call) throw new Error(`No handler registered for '${event}'`);
    return call[1] as (...args: unknown[]) => void;
  }

  describe('splash integration via updater events', () => {
    it('checking-for-update calls updateSplashStatus with airwaves copy', async () => {
      const { updater, splash } = await loadModule();
      updater.initAutoUpdater(() => null);

      getEventHandler('checking-for-update')();

      expect(splash.updateSplashStatus).toHaveBeenCalledWith('Checking the airwaves...');
    });

    it('update-available calls updateSplashStatus with version string', async () => {
      const { updater, splash } = await loadModule();
      updater.initAutoUpdater(() => null);

      getEventHandler('update-available')({
        version: '2.0.0',
        releaseDate: '2026-01-01',
        releaseNotes: '',
      });

      expect(splash.updateSplashStatus).toHaveBeenCalledWith('New flight plan detected: v2.0.0');
    });

    it('update-not-available calls updateSplashStatus with go copy', async () => {
      const { updater, splash } = await loadModule();
      updater.initAutoUpdater(() => null);

      getEventHandler('update-not-available')({ version: '1.0.0' });

      expect(splash.updateSplashStatus).toHaveBeenCalledWith('All systems go');
    });

    it('download-progress calls showSplashProgress with percent and updateSplashStatus with fuel copy', async () => {
      const { updater, splash } = await loadModule();
      updater.initAutoUpdater(() => null);

      getEventHandler('download-progress')({
        percent: 42.7,
        transferred: 1024,
        total: 2048,
        bytesPerSecond: 512,
      });

      expect(splash.showSplashProgress).toHaveBeenCalledWith(42.7);
      expect(splash.updateSplashStatus).toHaveBeenCalledWith('Fueling up... 43%');
    });

    it('update-downloaded calls showSplashProgress(100) and updateSplashStatus with liftoff copy', async () => {
      const { updater, splash } = await loadModule();
      updater.initAutoUpdater(() => null);

      getEventHandler('update-downloaded')({ version: '2.0.0' });

      expect(splash.showSplashProgress).toHaveBeenCalledWith(100);
      expect(splash.updateSplashStatus).toHaveBeenCalledWith('Ready for liftoff');
    });

    it('error calls updateSplashError', async () => {
      const { updater, splash } = await loadModule();
      updater.initAutoUpdater(() => null);

      getEventHandler('error')(new Error('Network failure'));

      expect(splash.updateSplashError).toHaveBeenCalledWith('Houston, we have a problem');
    });

    it('classifies cert-pin errors (ERR_CERT_*) with cert-pin splash + SECURITY log (#658)', async () => {
      const { updater, splash } = await loadModule();
      updater.initAutoUpdater(() => null);

      getEventHandler('error')(new Error('net::ERR_CERT_AUTHORITY_INVALID'));

      expect(splash.updateSplashError).toHaveBeenCalledWith(
        'Update blocked: cert verification failed'
      );
      expect(mockLogger.error).toHaveBeenCalledWith(
        expect.stringMatching(/SECURITY.*cert-pin verification failed/)
      );
    });

    it('classifies "certificate verify failed" as cert-pin failure (#658)', async () => {
      const { updater, splash } = await loadModule();
      updater.initAutoUpdater(() => null);

      getEventHandler('error')(new Error('certificate verify failed'));

      expect(splash.updateSplashError).toHaveBeenCalledWith(
        'Update blocked: cert verification failed'
      );
    });

    it('preserves publisher-failure classification after cert-pin extension (#658)', async () => {
      const { updater, splash } = await loadModule();
      updater.initAutoUpdater(() => null);

      getEventHandler('error')(new Error('publisher verification failed'));

      expect(splash.updateSplashError).toHaveBeenCalledWith(
        'Update blocked: signature verification failed'
      );
      expect(mockLogger.error).toHaveBeenCalledWith(
        expect.stringMatching(/SECURITY.*signer verification failed/)
      );
    });
  });

  describe('readUpdatePrefs error handling', () => {
    it('returns default "stable" on ENOENT without logging and keeps allowPrerelease = false', async () => {
      vi.resetModules();
      const { _resetUpdateChannelPrefsForTesting } =
        await import('../../../src/main/updateChannelPrefs');
      _resetUpdateChannelPrefsForTesting();
      const fs = await import('node:fs');
      const err = Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' });
      // updater.ts uses `import fs from 'node:fs'` (default import), so mock the default export
      vi.mocked(fs.default.readFileSync).mockImplementationOnce(() => {
        throw err;
      });

      const { initAutoUpdater, getUpdateChannel } = await import('../../../src/main/updater');
      initAutoUpdater(() => null);

      // ENOENT should NOT surface to logger.error or console.error
      expect(mockLogger.error).not.toHaveBeenCalled();
      expect(getUpdateChannel()).toBe('stable');
      expect(mockAutoUpdater.allowPrerelease).toBe(false);
    });

    it('logs and renames the file on SyntaxError, resetting to "stable"', async () => {
      vi.resetModules();
      const { _resetUpdateChannelPrefsForTesting } =
        await import('../../../src/main/updateChannelPrefs');
      _resetUpdateChannelPrefsForTesting();
      const fs = await import('node:fs');
      // updater.ts uses `import fs from 'node:fs'` (default import), so mock the default export
      vi.mocked(fs.default.readFileSync).mockImplementationOnce(() => 'not-json{{{');
      const renameSpy = vi.mocked(fs.default.renameSync);

      const { initAutoUpdater, getUpdateChannel } = await import('../../../src/main/updater');
      initAutoUpdater(() => null);

      expect(mockLogger.error).toHaveBeenCalledWith(
        expect.stringMatching(/corrupt.*update-prefs/i)
      );
      expect(renameSpy).toHaveBeenCalledWith(
        expect.stringMatching(/update-prefs\.json$/),
        expect.stringMatching(/update-prefs\.json\.corrupt\.\d+$/)
      );
      expect(getUpdateChannel()).toBe('stable');
      expect(mockAutoUpdater.allowPrerelease).toBe(false);
    });

    it('logs errno code and returns "stable" on EACCES', async () => {
      vi.resetModules();
      const { _resetUpdateChannelPrefsForTesting } =
        await import('../../../src/main/updateChannelPrefs');
      _resetUpdateChannelPrefsForTesting();
      const fs = await import('node:fs');
      const err = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
      // updater.ts uses `import fs from 'node:fs'` (default import), so mock the default export
      vi.mocked(fs.default.readFileSync).mockImplementationOnce(() => {
        throw err;
      });

      const { initAutoUpdater, getUpdateChannel } = await import('../../../src/main/updater');
      initAutoUpdater(() => null);

      expect(mockLogger.error).toHaveBeenCalledWith(expect.stringContaining('(EACCES)'));
      expect(getUpdateChannel()).toBe('stable');
      expect(mockAutoUpdater.allowPrerelease).toBe(false);
    });
  });

  describe('verifyUpdateCodeSignature hook (Windows)', () => {
    let originalPlatform: PropertyDescriptor | undefined;

    beforeEach(() => {
      vi.clearAllMocks();
      vi.resetModules();
      originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
      Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    });

    afterEach(() => {
      if (originalPlatform) Object.defineProperty(process, 'platform', originalPlatform);
    });

    it('returns a non-null rejection string when extractWindowsSignatureInspection throws (fail-closed)', async () => {
      vi.doMock('../../../src/main/verifyWindowsSignature', () => ({
        extractWindowsSignatureInspection: vi.fn().mockRejectedValue(new Error('PS failed')),
        verifyWindowsSignatureInspection: vi.fn(),
      }));
      const { initAutoUpdater } = await import('../../../src/main/updater');
      initAutoUpdater(() => null);
      const hook = (
        mockAutoUpdater as unknown as {
          verifyUpdateCodeSignature: (p: string[], f: string) => Promise<string | null>;
        }
      ).verifyUpdateCodeSignature;
      expect(hook).toBeTypeOf('function');
      const result = await hook(
        ['Concord Voice LLC'],
        'C:\\fake\\ConcordVoice-2.0.0-windows-x64-Setup.exe'
      );
      expect(result).toMatch(/signature verification failed/i);
      expect(result).not.toContain('PS failed');
      expect(JSON.stringify(mockLogger.error.mock.calls)).not.toContain('PS failed');
    });

    it('returns null (pass) when verifyWindowsSignatureInspection returns null', async () => {
      vi.doMock('../../../src/main/verifyWindowsSignature', () => ({
        extractWindowsSignatureInspection: vi.fn().mockResolvedValue({
          chainBuildOk: true,
          hasTimestamp: true,
          chain: [],
          versionInfo: { productVersion: '2.0.0', fileVersion: '2.0.0.0' },
        }),
        verifyWindowsSignatureInspection: vi.fn().mockReturnValue(null),
      }));
      const { initAutoUpdater } = await import('../../../src/main/updater');
      initAutoUpdater(() => null);
      const hook = (
        mockAutoUpdater as unknown as {
          verifyUpdateCodeSignature: (p: string[], f: string) => Promise<string | null>;
        }
      ).verifyUpdateCodeSignature;
      const result = await hook(
        ['Concord Voice LLC'],
        'C:\\fake\\ConcordVoice-2.0.0-windows-x64-Setup.exe'
      );
      expect(result).toBeNull();
    });

    it('returns a rejection string and logs SECURITY when verifyWindowsSignatureInspection rejects', async () => {
      vi.doMock('../../../src/main/verifyWindowsSignature', () => ({
        extractWindowsSignatureInspection: vi.fn().mockResolvedValue({
          chainBuildOk: true,
          hasTimestamp: true,
          chain: [],
          versionInfo: { productVersion: '2.0.0', fileVersion: '2.0.0.0' },
        }),
        verifyWindowsSignatureInspection: vi
          .fn()
          .mockReturnValue('unauthorized publisher: Evil Co'),
      }));
      const { initAutoUpdater } = await import('../../../src/main/updater');
      initAutoUpdater(() => null);
      const hook = (
        mockAutoUpdater as unknown as {
          verifyUpdateCodeSignature: (p: string[], f: string) => Promise<string | null>;
        }
      ).verifyUpdateCodeSignature;
      const result = await hook(
        ['Concord Voice LLC'],
        'C:\\fake\\ConcordVoice-2.0.0-windows-x64-Setup.exe'
      );
      expect(result).toMatch(/signature verification failed/i);
      expect(result).not.toContain('Evil Co');
      expect(mockLogger.error).toHaveBeenCalledWith(expect.stringMatching(/SECURITY/));
      expect(JSON.stringify(mockLogger.error.mock.calls)).not.toContain('Evil Co');
    });
  });

  describe('forceCheckForUpdates', () => {
    it('triggers autoUpdater.checkForUpdates for attestation_required', async () => {
      const { updater } = await loadModule();
      updater.initAutoUpdater(() => null);

      await updater.forceCheckForUpdates('attestation_required');

      expect(mockAutoUpdater.checkForUpdates).toHaveBeenCalledOnce();
      expect(mockLogger.info).toHaveBeenCalledWith('forceCheckForUpdates: attestation_required');
    });

    it('triggers autoUpdater.checkForUpdates for user_triggered', async () => {
      const { updater } = await loadModule();
      updater.initAutoUpdater(() => null);

      await updater.forceCheckForUpdates('user_triggered');

      expect(mockAutoUpdater.checkForUpdates).toHaveBeenCalledOnce();
      expect(mockLogger.info).toHaveBeenCalledWith('forceCheckForUpdates: user_triggered');
    });

    it('propagates a fixed error message when the underlying check fails', async () => {
      const { updater } = await loadModule();
      updater.initAutoUpdater(() => null);
      mockAutoUpdater.checkForUpdates.mockRejectedValueOnce(new Error('feed unreachable'));

      await expect(updater.forceCheckForUpdates('attestation_required')).rejects.toThrow(
        'Update check failed. Please try again later.'
      );
    });
  });

  describe('public recovery feed (#1981)', () => {
    it('configures and schedules the public recovery feed when no API base is persisted', async () => {
      vi.useFakeTimers();
      const { updater } = await loadModule();

      updater.initAutoUpdater(() => null);
      await vi.advanceTimersByTimeAsync(10_000);

      expect(mockAutoUpdater.setFeedURL).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'generic',
          url: PUBLIC_RECOVERY_FEED_URL,
        })
      );
      expect(mockAutoUpdater.checkForUpdates).toHaveBeenCalledOnce();
    });

    it('does not replace the public recovery feed with the API feed after login', async () => {
      const { updater } = await loadModule();

      updater.setUpdateFeedUrl('https://api.concordvoice.chat');

      expect(mockAutoUpdater.setFeedURL).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'generic',
          url: PUBLIC_RECOVERY_FEED_URL,
        })
      );
      expect(mockAutoUpdater.setFeedURL).not.toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'https://api.concordvoice.chat/api/v1/updates',
        })
      );
    });
  });

  describe('Linux signature gate (#653)', () => {
    let originalPlatform: PropertyDescriptor | undefined;
    const mockSend = vi.fn();
    const mockWindow = {
      isDestroyed: () => false,
      webContents: { send: mockSend },
    } as unknown as import('electron').BrowserWindow;

    beforeEach(async () => {
      vi.clearAllMocks();
      vi.resetModules();
      mockSend.mockClear();
      originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
    });

    afterEach(() => {
      if (originalPlatform) Object.defineProperty(process, 'platform', originalPlatform);
    });

    function setPlatform(p: NodeJS.Platform): void {
      Object.defineProperty(process, 'platform', { value: p, configurable: true });
    }

    /** Arm a downloaded update (sets pendingUpdateVersion + pendingDownloadedFile). */
    function armDownloaded(
      downloadedFile: string | undefined,
      sha512: string | undefined = MOCK_DARWIN_SHA512
    ): void {
      const call = mockAutoUpdater.on.mock.calls.find(
        (c: unknown[]) => c[0] === 'update-downloaded'
      );
      if (!call) throw new Error("no 'update-downloaded' handler registered");
      (call[1] as (e: unknown) => void)({ version: '2.0.0', downloadedFile, sha512 });
    }

    it('refuses install + shows the security banner on a TAMPERED signature (linux)', async () => {
      setPlatform('linux');
      mockVerifyLinuxArtifact.mockResolvedValue({
        verified: false,
        reason: 'signature does not verify',
        kind: 'tampered',
      });
      const updater = await import('../../../src/main/updater');
      updater.initAutoUpdater(() => mockWindow);
      armDownloaded('/tmp/cache/ConcordVoice-2.0.0-linux-x64.AppImage');

      await updater.safeQuitAndInstall();

      expect(mockVerifyLinuxArtifact).toHaveBeenCalledOnce();
      expect(mockAutoUpdater.quitAndInstall).not.toHaveBeenCalled();
      expect(mockSend).toHaveBeenCalledWith(
        'update:error',
        expect.objectContaining({ securityEvent: true, subtype: 'signature-failure' })
      );
    });

    it('refuses install with a retryable, NON-security message when UNAVAILABLE (linux)', async () => {
      setPlatform('linux');
      mockVerifyLinuxArtifact.mockResolvedValue({
        verified: false,
        reason: 'signature fetch failed: HTTP 503',
        kind: 'unavailable',
      });
      const updater = await import('../../../src/main/updater');
      updater.initAutoUpdater(() => mockWindow);
      armDownloaded('/tmp/cache/ConcordVoice-2.0.0-linux-x64.AppImage');

      await updater.safeQuitAndInstall();

      expect(mockAutoUpdater.quitAndInstall).not.toHaveBeenCalled();
      // update:error IS dispatched, but NOT as a security event — a transient
      // blip must not raise the tamper banner (#653 / Gitar review).
      const errorCalls = mockSend.mock.calls.filter((c) => c[0] === 'update:error');
      expect(errorCalls.length).toBeGreaterThan(0);
      for (const [, payload] of errorCalls) {
        expect((payload as { securityEvent?: boolean }).securityEvent).not.toBe(true);
        expect((payload as { subtype?: string }).subtype).not.toBe('signature-failure');
      }
    });

    it('derives the .sig.json URL from the downloaded artifact basename (linux)', async () => {
      setPlatform('linux');
      mockVerifyLinuxArtifact.mockResolvedValue({ verified: true });
      const updater = await import('../../../src/main/updater');
      updater.initAutoUpdater(() => mockWindow);
      armDownloaded('/tmp/cache/ConcordVoice-2.0.0-linux-x64.AppImage');

      await updater.safeQuitAndInstall();

      expect(mockVerifyLinuxArtifact).toHaveBeenCalledWith(
        '/tmp/cache/ConcordVoice-2.0.0-linux-x64.AppImage',
        'https://github.com/Concord-Voice/Desktop/releases/latest/download/ConcordVoice-2.0.0-linux-x64.AppImage.sig.json',
        expect.any(Function),
        expect.objectContaining({
          expectedName: 'ConcordVoice-2.0.0-linux-x64.AppImage',
          expectedVersion: '2.0.0',
          expectedType: 'appimage',
        })
      );
      expect(mockAutoUpdater.quitAndInstall).toHaveBeenCalledOnce();
    });

    it('fail-closed (refuse) when no downloaded path was captured — unavailable, not tamper (linux)', async () => {
      setPlatform('linux');
      const updater = await import('../../../src/main/updater');
      updater.initAutoUpdater(() => mockWindow);
      armDownloaded(undefined);

      await updater.safeQuitAndInstall();

      // A missing path is a config/availability state, not evidence of
      // tampering: refuse without calling the verifier and without the banner.
      expect(mockVerifyLinuxArtifact).not.toHaveBeenCalled();
      expect(mockAutoUpdater.quitAndInstall).not.toHaveBeenCalled();
      const errorCalls = mockSend.mock.calls.filter((c) => c[0] === 'update:error');
      expect(errorCalls.length).toBeGreaterThan(0);
      for (const [, payload] of errorCalls) {
        expect((payload as { securityEvent?: boolean }).securityEvent).not.toBe(true);
      }
    });

    it('does NOT run the Linux verifier on darwin, but verifies sha512', async () => {
      setPlatform('darwin');
      const updater = await import('../../../src/main/updater');
      updater.initAutoUpdater(() => mockWindow);
      armDownloaded('/tmp/cache/ConcordVoice-2.0.0-macos.zip', MOCK_DARWIN_SHA512);

      await updater.safeQuitAndInstall();

      expect(mockVerifyLinuxArtifact).not.toHaveBeenCalled();
      expect(mockAutoUpdater.quitAndInstall).toHaveBeenCalledOnce();
    });

    it('blocks darwin install when sha512 is missing or mismatches', async () => {
      setPlatform('darwin');
      const updater = await import('../../../src/main/updater');
      updater.initAutoUpdater(() => mockWindow);
      armDownloaded('/tmp/cache/ConcordVoice-2.0.0-macos.zip', 'AAAA');

      const handedOff = await updater.safeQuitAndInstall();
      expect(handedOff).toBe(false);
      expect(mockAutoUpdater.quitAndInstall).not.toHaveBeenCalled();
      expect(mockSend).toHaveBeenCalledWith(
        'update:error',
        expect.objectContaining({
          securityEvent: true,
          subtype: 'signature-failure',
        })
      );
    });

    it('releases the close-to-tray quit veto before quitAndInstall', async () => {
      setPlatform('darwin');
      const releaseQuitVeto = vi.fn();
      const updater = await import('../../../src/main/updater');
      updater.initAutoUpdater(() => mockWindow, releaseQuitVeto);
      armDownloaded('/tmp/cache/ConcordVoice-2.0.0-macos.zip');

      await updater.safeQuitAndInstall();

      const releaseOrder = releaseQuitVeto.mock.invocationCallOrder[0];
      const quitOrder = mockAutoUpdater.quitAndInstall.mock.invocationCallOrder[0];
      expect(releaseQuitVeto).toHaveBeenCalledOnce();
      expect(releaseOrder).toBeDefined();
      expect(quitOrder).toBeDefined();
      expect(releaseOrder!).toBeLessThan(quitOrder!);
    });

    it('does not run the Linux verifier on win32', async () => {
      setPlatform('win32');
      const extractWindowsInspection = vi.fn().mockResolvedValue({
        chainBuildOk: true,
        hasTimestamp: true,
        chain: [],
        versionInfo: { productVersion: '2.0.0', fileVersion: '2.0.0.0' },
      });
      vi.doMock('../../../src/main/verifyWindowsSignature', () => ({
        extractWindowsSignatureInspection: extractWindowsInspection,
        verifyWindowsSignatureInspection: vi.fn().mockReturnValue(null),
      }));
      const updater = await import('../../../src/main/updater');
      updater.initAutoUpdater(() => mockWindow);
      armDownloaded('C:/cache/ConcordVoice-2.0.0-windows-x64-Setup.exe');

      await updater.safeQuitAndInstall();

      expect(mockVerifyLinuxArtifact).not.toHaveBeenCalled();
      expect(extractWindowsInspection).toHaveBeenCalledWith(
        'C:/cache/ConcordVoice-2.0.0-windows-x64-Setup.exe'
      );
      expect(mockAutoUpdater.quitAndInstall).toHaveBeenCalledOnce();
    });
  });

  describe('cached Windows install verification (#2455)', () => {
    let originalPlatform: PropertyDescriptor | undefined;
    const extractChain = vi.fn();
    const verifyInspection = vi.fn();
    const releaseQuitVeto = vi.fn();
    const send = vi.fn();
    const window = {
      isDestroyed: () => false,
      webContents: { send },
    } as unknown as import('electron').BrowserWindow;
    const installer = 'C:/owned-cache/ConcordVoice/pending/update.exe';
    const validChain = {
      chainBuildOk: true,
      hasTimestamp: true,
      chain: [
        {
          subjectCN: ALLOWED_WINDOWS_PUBLISHERS[0],
          issuerCN: 'Microsoft ID Verified CS EOC CA 01',
          rawDerBase64: '',
        },
        {
          subjectCN: 'Microsoft ID Verified CS EOC CA 01',
          issuerCN: 'Microsoft Identity Verification Root CA 2020',
          rawDerBase64: '',
        },
      ],
      versionInfo: { productVersion: '2.0.0', fileVersion: '2.0.0.0' },
    };

    beforeEach(() => {
      originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
      Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
      extractChain.mockReset().mockResolvedValue(validChain);
      verifyInspection.mockReset().mockReturnValue(null);
      releaseQuitVeto.mockReset();
      send.mockReset();
      mockDiscardPreparedUpdate.mockReset();
      mockPrepareForUpdate.mockReset().mockResolvedValue(true);
      mockAutoUpdater.downloadUpdate.mockReset().mockResolvedValue([]);
      vi.doMock('../../../src/main/verifyWindowsSignature', async (importOriginal) => {
        const actual = await importOriginal<typeof VerifyWindowsSignature>();
        return {
          ...actual,
          extractWindowsSignatureInspection: extractChain,
          verifyWindowsSignatureInspection: verifyInspection,
        };
      });
    });

    afterEach(() => {
      if (originalPlatform) Object.defineProperty(process, 'platform', originalPlatform);
      vi.doUnmock('../../../src/main/verifyWindowsSignature');
    });

    async function armCachedUpdate(downloadedFile: string | undefined = installer) {
      const { updater } = await loadModule();
      updater.initAutoUpdater(() => window, releaseQuitVeto);
      // A cache hit emits this event without invoking the download-time hook.
      getEventHandler('update-downloaded')({ version: '2.0.0', downloadedFile });
      expect(extractChain).not.toHaveBeenCalled();
      expect(mockAutoUpdater.downloadUpdate).not.toHaveBeenCalled();
      return updater;
    }

    function deferred<T>() {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((done) => {
        resolve = done;
      });
      return { promise, resolve };
    }

    it('accepts the valid fixture through the real pinned-chain download hook (positive control)', async () => {
      await armCachedUpdate();
      getEventHandler('update-available')({ version: '2.0.0' });
      const hook = mockAutoUpdater.verifyUpdateCodeSignature as (
        publishers: string[],
        file: string
      ) => Promise<string | null>;

      await expect(hook([...ALLOWED_WINDOWS_PUBLISHERS], installer)).resolves.toBeNull();
      expect(extractChain).toHaveBeenCalledWith(installer);
      expect(verifyInspection).toHaveBeenCalledWith(validChain, {
        allowedPublishers: [...ALLOWED_WINDOWS_PUBLISHERS],
        expectedVersion: '2.0.0',
      });
      expect(mockAutoUpdater.quitAndInstall).not.toHaveBeenCalled();
    });

    it('a refused cached installer sends the tray back to "Download update"', async () => {
      extractChain.mockRejectedValue(new Error('private PowerShell diagnostic'));
      const { updater } = await loadModule();
      const onTray = vi.fn();
      updater.initAutoUpdater(() => window, releaseQuitVeto, onTray);
      getEventHandler('update-downloaded')({ version: '2.0.0', downloadedFile: installer });
      expect(onTray).toHaveBeenLastCalledWith('ready');
      await updater.safeQuitAndInstall();
      expect(mockAutoUpdater.quitAndInstall).not.toHaveBeenCalled();
      expect(onTray).toHaveBeenLastCalledWith('available');
    });

    it('verifies the cached artifact before releasing the quit veto and installing', async () => {
      const updater = await armCachedUpdate();
      await updater.safeQuitAndInstall();

      expect(
        extractChain,
        'cached Windows installs must run Authenticode extraction'
      ).toHaveBeenCalledWith(installer);
      expect(mockAutoUpdater.quitAndInstall).toHaveBeenCalledOnce();
      expect(releaseQuitVeto).toHaveBeenCalledOnce();
      expect(extractChain.mock.invocationCallOrder[0]).toBeLessThan(
        releaseQuitVeto.mock.invocationCallOrder[0]
      );
      expect(releaseQuitVeto.mock.invocationCallOrder[0]).toBeLessThan(
        mockAutoUpdater.quitAndInstall.mock.invocationCallOrder[0]
      );
    });

    it.each(['wrong publisher', 'wrong intermediate', 'extraction unavailable'])(
      'refuses a cached artifact when %s and discards the rejected selection',
      async (failure) => {
        if (failure === 'wrong publisher') {
          verifyInspection.mockReturnValue('unauthorized publisher: Untrusted Publisher');
        } else if (failure === 'wrong intermediate') {
          verifyInspection.mockReturnValue('leaf not issued by pinned intermediate');
        } else {
          extractChain.mockRejectedValue(new Error('private PowerShell diagnostic'));
        }
        const updater = await armCachedUpdate();
        await updater.safeQuitAndInstall();

        expect(
          mockAutoUpdater.quitAndInstall,
          'cached artifacts must not install without a valid pinned Authenticode chain'
        ).not.toHaveBeenCalled();
        expect(releaseQuitVeto).not.toHaveBeenCalled();
        expect(mockDiscardPreparedUpdate).toHaveBeenCalled();
        expect(send).toHaveBeenCalledWith(
          'update:error',
          expect.objectContaining({ message: expect.any(String) })
        );
        expect(JSON.stringify(send.mock.calls)).not.toContain('private PowerShell diagnostic');
      }
    );

    it('refuses a cached Windows event with no artifact path', async () => {
      const updater = await armCachedUpdate('');
      await updater.safeQuitAndInstall();

      expect(
        mockAutoUpdater.quitAndInstall,
        'a missing Windows artifact cannot be verified or installed'
      ).not.toHaveBeenCalled();
      expect(releaseQuitVeto).not.toHaveBeenCalled();
      expect(extractChain).not.toHaveBeenCalled();
    });

    it('blocks installation while an admitted download is changing the upstream selection', async () => {
      const updater = await armCachedUpdate();
      const download = deferred<string[]>();
      mockAutoUpdater.downloadUpdate.mockReturnValue(download.promise);
      const downloading = updater.downloadUpdate();
      await updater.safeQuitAndInstall();

      expect(mockPrepareForUpdate).not.toHaveBeenCalled();
      expect(extractChain).not.toHaveBeenCalled();
      expect(mockAutoUpdater.quitAndInstall).not.toHaveBeenCalled();
      download.resolve([installer]);
      await downloading;
      await updater.safeQuitAndInstall();
      expect(extractChain).toHaveBeenCalledWith(installer);
      expect(mockAutoUpdater.quitAndInstall).toHaveBeenCalledOnce();
    });

    it('blocks a download and duplicate install while verification owns the updater', async () => {
      const updater = await armCachedUpdate();
      const verification = deferred<typeof validChain>();
      const started = deferred<void>();
      extractChain.mockImplementation(() => {
        started.resolve();
        return verification.promise;
      });
      const installing = updater.safeQuitAndInstall();
      await started.promise;

      await expect(updater.downloadUpdate()).rejects.toThrow(/install|progress/i);
      await updater.safeQuitAndInstall();
      expect(mockAutoUpdater.downloadUpdate).not.toHaveBeenCalled();
      expect(mockPrepareForUpdate).toHaveBeenCalledOnce();
      expect(extractChain).toHaveBeenCalledOnce();
      expect(mockAutoUpdater.quitAndInstall).not.toHaveBeenCalled();
      verification.resolve(validChain);
      await installing;
      expect(mockAutoUpdater.quitAndInstall).toHaveBeenCalledOnce();
    });

    it('a failed admitted download does not leave installation permanently blocked', async () => {
      const updater = await armCachedUpdate();
      mockAutoUpdater.downloadUpdate.mockRejectedValueOnce(new Error('download unavailable'));

      await expect(updater.downloadUpdate()).rejects.toThrow('download unavailable');
      await updater.safeQuitAndInstall();

      expect(extractChain).toHaveBeenCalledWith(installer);
      expect(mockAutoUpdater.quitAndInstall).toHaveBeenCalledOnce();
    });

    it('rejects a same-path same-version replacement event during verification without purging its bytes', async () => {
      const updater = await armCachedUpdate();
      const verification = deferred<typeof validChain>();
      const started = deferred<void>();
      extractChain.mockImplementationOnce(() => {
        started.resolve();
        return verification.promise;
      });
      const installing = updater.safeQuitAndInstall();
      await started.promise;
      getEventHandler('update-downloaded')({ version: '2.0.0', downloadedFile: installer });
      verification.resolve(validChain);
      await installing;

      expect(mockAutoUpdater.quitAndInstall).not.toHaveBeenCalled();
      expect(releaseQuitVeto).not.toHaveBeenCalled();
      expect(mockDiscardPreparedUpdate).toHaveBeenCalledExactlyOnceWith(mockLogger, false);
      await updater.safeQuitAndInstall();
      expect(extractChain).toHaveBeenCalledTimes(2);
      expect(mockAutoUpdater.quitAndInstall).toHaveBeenCalledOnce();
    });

    it('detects replacement during preparation before verifying or deleting the successor', async () => {
      const updater = await armCachedUpdate();
      const preparation = deferred<boolean>();
      mockPrepareForUpdate.mockReturnValueOnce(preparation.promise);
      const installing = updater.safeQuitAndInstall();
      getEventHandler('update-downloaded')({
        version: '3.0.0',
        downloadedFile: 'C:/owned-cache/new.exe',
      });
      preparation.resolve(true);
      await installing;

      expect(extractChain).not.toHaveBeenCalled();
      expect(mockAutoUpdater.quitAndInstall).not.toHaveBeenCalled();
      expect(mockDiscardPreparedUpdate).toHaveBeenCalledExactlyOnceWith(mockLogger, false);
    });

    it('a rejected selection cannot be retried and a later download can establish a valid new selection', async () => {
      const updater = await armCachedUpdate();
      extractChain.mockRejectedValueOnce(new Error('unavailable'));
      await updater.safeQuitAndInstall();
      await updater.safeQuitAndInstall();
      expect(extractChain).toHaveBeenCalledOnce();
      expect(mockAutoUpdater.quitAndInstall).not.toHaveBeenCalled();

      await updater.downloadUpdate();
      getEventHandler('update-downloaded')({ version: '2.0.0', downloadedFile: installer });
      await updater.safeQuitAndInstall();
      expect(extractChain).toHaveBeenCalledTimes(2);
      expect(mockAutoUpdater.quitAndInstall).toHaveBeenCalledOnce();
    });

    it('still refuses installation when rejected-artifact cleanup throws', async () => {
      const updater = await armCachedUpdate();
      extractChain.mockRejectedValue(new Error('unavailable'));
      mockDiscardPreparedUpdate.mockImplementationOnce(() => {
        throw new Error('cleanup failed');
      });
      // Whether the cleanup failure is reported or propagated, it cannot release
      // the quit veto or hand the rejected installer to the OS.
      await updater.safeQuitAndInstall().catch(() => undefined);

      expect(mockDiscardPreparedUpdate).toHaveBeenCalled();
      expect(releaseQuitVeto).not.toHaveBeenCalled();
      expect(mockAutoUpdater.quitAndInstall).not.toHaveBeenCalled();
      await updater.downloadUpdate();
      expect(mockAutoUpdater.downloadUpdate).toHaveBeenCalledOnce();
    });
  });
  // Status-aware tray (tray-status spec §4): main-owned update phase reaches the tray
  // through a callback injected at init, never through the renderer.
  describe('tray update state callback', () => {
    it('reports available → downloading(percent) → ready', async () => {
      const { updater } = await loadModule();
      const onTray = vi.fn();
      updater.initAutoUpdater(() => null, undefined, onTray);

      getEventHandler('update-available')({ version: '2.0.0', releaseNotes: '', releaseDate: '' });
      expect(onTray).toHaveBeenLastCalledWith('available');
      getEventHandler('download-progress')({
        percent: 42.5,
        transferred: 1,
        total: 2,
        bytesPerSecond: 1,
      });
      expect(onTray).toHaveBeenLastCalledWith('downloading', 42.5);
      getEventHandler('update-downloaded')({ version: '2.0.0', downloadedFile: '/tmp/u' });
      expect(onTray).toHaveBeenLastCalledWith('ready');
    });

    it('an error keeps a downloaded update ready, an announced one available, else none', async () => {
      const { updater } = await loadModule();
      const onTray = vi.fn();
      updater.initAutoUpdater(() => null, undefined, onTray);
      const fail = () => getEventHandler('error')(new Error('net down'));

      fail();
      expect(onTray).toHaveBeenLastCalledWith('none');
      getEventHandler('update-available')({ version: '2.0.0', releaseNotes: '', releaseDate: '' });
      fail();
      expect(onTray).toHaveBeenLastCalledWith('available');
      getEventHandler('update-downloaded')({ version: '2.0.0', downloadedFile: '/tmp/u' });
      fail();
      expect(onTray).toHaveBeenLastCalledWith('ready');
    });

    it('update-not-available clears an announced update but never a downloaded one', async () => {
      const { updater } = await loadModule();
      const onTray = vi.fn();
      updater.initAutoUpdater(() => null, undefined, onTray);
      getEventHandler('update-available')({ version: '2.0.0', releaseNotes: '', releaseDate: '' });
      getEventHandler('update-not-available')({ version: '1.0.0' });
      expect(onTray).toHaveBeenLastCalledWith('none');
      getEventHandler('update-downloaded')({ version: '2.0.0', downloadedFile: '/tmp/u' });
      onTray.mockClear();
      getEventHandler('update-not-available')({ version: '1.0.0' });
      expect(onTray).not.toHaveBeenCalled();
    });

    it('a throwing tray callback never breaks the updater event', async () => {
      const { updater, splash } = await loadModule();
      updater.initAutoUpdater(
        () => null,
        undefined,
        vi.fn(() => {
          throw new Error('tray gone');
        })
      );
      expect(() =>
        getEventHandler('update-downloaded')({ version: '2.0.0', downloadedFile: '/tmp/u' })
      ).not.toThrow();
      expect(splash.updateSplashStatus).toHaveBeenCalledWith('Ready for liftoff');
    });

    it('works without a callback (older call sites)', async () => {
      const { updater } = await loadModule();
      updater.initAutoUpdater(() => null);
      expect(() =>
        getEventHandler('update-available')({ version: '2.0.0', releaseNotes: '', releaseDate: '' })
      ).not.toThrow();
    });

    it('explicitly pins autoUpdater.allowDowngrade to false (Self-Hosted#112)', async () => {
      const { updater } = await loadModule();
      updater.initAutoUpdater(() => null);
      expect((mockAutoUpdater as unknown as { allowDowngrade?: boolean }).allowDowngrade).toBe(
        false
      );
    });
  });

  describe('staged rollout & crash-loop defenses (#45)', () => {
    const mockSend = vi.fn();
    const mockWindow = {
      isDestroyed: () => false,
      webContents: { send: mockSend },
    } as unknown as import('electron').BrowserWindow;

    function mockPolicyResponse(status: number, body?: unknown) {
      const buf = body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body), 'utf-8');
      mockNetFetch.mockResolvedValue({
        status,
        ok: status >= 200 && status < 300,
        headers: new Headers(),
        arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
      } as unknown as Response);
    }

    async function findDeterministicSalt(
      version: string,
      predicate: (bucket: number) => boolean
    ): Promise<string> {
      const { createHash } = await import('node:crypto');
      const { computeCohortBucket } = await import('../../../src/main/stagedRollout');
      for (let i = 0; i < 10_000; i += 1) {
        const salt = createHash('sha256').update(`updater-rollout-salt-${i}`).digest('hex');
        if (predicate(computeCohortBucket(salt, version))) return salt;
      }
      throw new Error(`No salt found for v${version}`);
    }

    beforeEach(() => {
      mockSend.mockReset();
      mockPrepareForUpdate.mockReset().mockResolvedValue(true);
      mockDiscardPreparedUpdate.mockReset();
      mockIsVersionLocallyBlocked.mockReset().mockReturnValue(false);
    });

    afterEach(async () => {
      const fs = await import('node:fs');
      vi.mocked(fs.default.readFileSync)
        .mockReset()
        .mockImplementation(() => {
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        });
    });

    it('sets autoUpdater.allowDowngrade = false after initAutoUpdater', async () => {
      const { updater } = await loadModule();
      updater.initAutoUpdater(() => mockWindow);

      expect(mockAutoUpdater.allowDowngrade).toBe(false);
    });

    it('registers autoUpdater.isUserWithinRollout and delegates to stagedRollout (halted, out-of-cohort, admitted)', async () => {
      const fs = await import('node:fs');
      const inCohortSalt = await findDeterministicSalt('2.0.0', (b) => b < 25);
      const outOfCohortSalt = await findDeterministicSalt('2.0.0', (b) => b >= 25);

      let activeSalt = inCohortSalt;
      vi.mocked(fs.default.readFileSync).mockImplementation((filePath) => {
        if (String(filePath).endsWith('rollout-cohort.json')) {
          return JSON.stringify({ salt: activeSalt });
        }
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      });

      const { updater } = await loadModule();
      updater.initAutoUpdater(() => mockWindow);
      const hook = mockAutoUpdater.isUserWithinRollout as (info: unknown) => Promise<boolean>;
      expect(hook).toBeTypeOf('function');

      // 1. Halted via rollout-policy.json → false
      mockPolicyResponse(200, {
        schemaVersion: 1,
        version: '2.0.0',
        stagingPercentage: 100,
        halted: true,
        updatedAt: '2026-12-20T00:00:00.000Z',
      });
      await expect(hook({ version: '2.0.0' })).resolves.toBe(false);

      // 2. Out-of-cohort → false
      const { _resetRolloutCohortForTesting } = await import('../../../src/main/stagedRollout');
      _resetRolloutCohortForTesting();
      activeSalt = outOfCohortSalt;
      mockPolicyResponse(200, {
        schemaVersion: 1,
        version: '2.0.0',
        stagingPercentage: 25,
        halted: false,
        updatedAt: '2026-12-20T00:00:00.000Z',
      });
      await expect(hook({ version: '2.0.0' })).resolves.toBe(false);

      // 3. Admitted → true
      _resetRolloutCohortForTesting();
      activeSalt = inCohortSalt;
      await expect(hook({ version: '2.0.0' })).resolves.toBe(true);
    });

    it('clears pending state and calls discardPreparedUpdate when isUserWithinRollout denies with halted for pendingUpdateVersion', async () => {
      const { updater } = await loadModule();
      const onTray = vi.fn();
      updater.initAutoUpdater(() => mockWindow, undefined, onTray);

      getEventHandler('update-downloaded')({
        version: '2.0.0',
        downloadedFile: '/tmp/u.exe',
      });
      expect(onTray).toHaveBeenLastCalledWith('ready');

      mockPolicyResponse(200, {
        schemaVersion: 1,
        version: '2.0.0',
        stagingPercentage: 100,
        halted: true,
        updatedAt: '2026-12-20T00:00:00.000Z',
      });
      const hook = mockAutoUpdater.isUserWithinRollout as (info: unknown) => Promise<boolean>;
      await expect(hook({ version: '2.0.0' })).resolves.toBe(false);

      expect(mockDiscardPreparedUpdate).toHaveBeenCalledWith(mockLogger, true);
      expect(onTray).toHaveBeenLastCalledWith('none');

      // Pending update state was cleared, so safeQuitAndInstall sees no downloaded update.
      await updater.safeQuitAndInstall();
      expect(mockPrepareForUpdate).not.toHaveBeenCalled();
      expect(mockAutoUpdater.quitAndInstall).not.toHaveBeenCalled();
      expect(mockSend).toHaveBeenCalledWith('update:error', {
        message: 'No update downloaded.',
      });
    });

    it('clears pending state and calls discardPreparedUpdate when isUserWithinRollout denies with local-blocklist for pendingUpdateVersion', async () => {
      const { updater } = await loadModule();
      updater.initAutoUpdater(() => mockWindow);

      getEventHandler('update-downloaded')({
        version: '2.0.0',
        downloadedFile: '/tmp/u.exe',
      });

      mockIsVersionLocallyBlocked.mockImplementation((v: string) => v === '2.0.0');
      mockPolicyResponse(404);
      const hook = mockAutoUpdater.isUserWithinRollout as (info: unknown) => Promise<boolean>;
      await expect(hook({ version: '2.0.0' })).resolves.toBe(false);

      expect(mockDiscardPreparedUpdate).toHaveBeenCalledWith(mockLogger, true);

      mockIsVersionLocallyBlocked.mockReturnValue(false);
      await updater.safeQuitAndInstall();
      expect(mockPrepareForUpdate).not.toHaveBeenCalled();
      expect(mockAutoUpdater.quitAndInstall).not.toHaveBeenCalled();
      expect(mockSend).toHaveBeenCalledWith('update:error', {
        message: 'No update downloaded.',
      });
    });

    it('suppresses update-available and emits update:not-available when isVersionLocallyBlocked(info.version) is true', async () => {
      const { updater, splash } = await loadModule();
      updater.initAutoUpdater(() => mockWindow);
      mockIsVersionLocallyBlocked.mockImplementation((v: string) => v === '2.0.0');

      getEventHandler('update-available')({
        version: '2.0.0',
        releaseDate: '2026-12-20',
        releaseNotes: '',
      });

      expect(splash.updateSplashStatus).toHaveBeenCalledWith('All systems go');
      expect(mockSend).toHaveBeenCalledWith('update:not-available', { version: '1.0.0' });
      expect(mockSend).not.toHaveBeenCalledWith('update:available', expect.anything());
    });

    it('suppresses update-available and emits update:not-available when info.stagingPercentage === 0', async () => {
      const { updater, splash } = await loadModule();
      updater.initAutoUpdater(() => mockWindow);

      getEventHandler('update-available')({
        version: '2.0.0',
        stagingPercentage: 0,
        releaseDate: '2026-12-20',
        releaseNotes: '',
      });

      expect(splash.updateSplashStatus).toHaveBeenCalledWith('All systems go');
      expect(mockSend).toHaveBeenCalledWith('update:not-available', { version: '1.0.0' });
      expect(mockSend).not.toHaveBeenCalledWith('update:available', expect.anything());
    });

    it('safeQuitAndInstall refuses a locally blocked targetVersion before prepareForUpdate or quitAndInstall', async () => {
      const { updater } = await loadModule();
      updater.initAutoUpdater(() => mockWindow);

      getEventHandler('update-downloaded')({
        version: '2.0.0',
        downloadedFile: '/tmp/u.exe',
      });
      mockIsVersionLocallyBlocked.mockImplementation((v: string) => v === '2.0.0');

      await updater.safeQuitAndInstall();

      expect(mockPrepareForUpdate).not.toHaveBeenCalled();
      expect(mockAutoUpdater.quitAndInstall).not.toHaveBeenCalled();
      expect(mockDiscardPreparedUpdate).toHaveBeenCalledWith(mockLogger, true);
      expect(mockSend).toHaveBeenCalledWith(
        'update:error',
        expect.objectContaining({
          message: expect.stringMatching(/previously crashed on startup.*blocked/i),
        })
      );
    });

    it('admits update-available when manifest stagingPercentage === 0 but rollout-policy.json admits the cohort', async () => {
      const { updater } = await loadModule();
      updater.initAutoUpdater(() => mockWindow);

      mockPolicyResponse(200, {
        schemaVersion: 1,
        version: '2.0.0',
        stagingPercentage: 100,
        halted: false,
        updatedAt: '2026-12-20T00:00:00.000Z',
      });
      const hook = mockAutoUpdater.isUserWithinRollout as (info: unknown) => Promise<boolean>;
      await expect(hook({ version: '2.0.0', stagingPercentage: 0 })).resolves.toBe(true);

      getEventHandler('update-available')({
        version: '2.0.0',
        stagingPercentage: 0,
        releaseDate: '2026-12-20',
        releaseNotes: '',
      });

      expect(mockSend).toHaveBeenCalledWith(
        'update:available',
        expect.objectContaining({ version: '2.0.0' })
      );
    });

    it('discards an in-flight download when update-downloaded fires after isUserWithinRollout recorded a halt', async () => {
      const { updater } = await loadModule();
      const onTray = vi.fn();
      updater.initAutoUpdater(() => mockWindow, undefined, onTray);

      let resolveDownload!: (files: string[]) => void;
      mockAutoUpdater.downloadUpdate.mockImplementationOnce(
        () =>
          new Promise<string[]>((resolve) => {
            resolveDownload = resolve;
          })
      );
      const dlPromise = updater.downloadUpdate();

      mockPolicyResponse(200, {
        schemaVersion: 1,
        version: '2.0.0',
        stagingPercentage: 100,
        halted: true,
        updatedAt: '2026-12-20T00:00:00.000Z',
      });
      const hook = mockAutoUpdater.isUserWithinRollout as (info: unknown) => Promise<boolean>;
      await expect(hook({ version: '2.0.0' })).resolves.toBe(false);

      // Download completes after halt was observed: update-downloaded must discard, not arm.
      getEventHandler('update-downloaded')({
        version: '2.0.0',
        downloadedFile: '/tmp/u.exe',
      });
      expect(mockDiscardPreparedUpdate).toHaveBeenCalledWith(mockLogger, true);
      expect(mockSend).not.toHaveBeenCalledWith('update:downloaded', expect.anything());
      expect(onTray).toHaveBeenLastCalledWith('none');

      resolveDownload(['/tmp/u.exe']);
      await dlPromise;

      await updater.safeQuitAndInstall();
      expect(mockAutoUpdater.quitAndInstall).not.toHaveBeenCalled();
    });

    it('refuses downloadUpdate after isUserWithinRollout denies admission with halted', async () => {
      const { updater } = await loadModule();
      updater.initAutoUpdater(() => mockWindow);

      mockPolicyResponse(200, {
        schemaVersion: 1,
        version: '2.0.0',
        stagingPercentage: 100,
        halted: true,
        updatedAt: '2026-12-20T00:00:00.000Z',
      });
      const hook = mockAutoUpdater.isUserWithinRollout as (info: unknown) => Promise<boolean>;
      await expect(hook({ version: '2.0.0' })).resolves.toBe(false);

      await expect(updater.downloadUpdate()).rejects.toThrow(/no longer eligible/i);
      expect(mockAutoUpdater.downloadUpdate).not.toHaveBeenCalled();
    });

    it('aborts safeQuitAndInstall when a halt is observed while prepareForUpdate is awaiting', async () => {
      const { updater } = await loadModule();
      updater.initAutoUpdater(() => mockWindow);

      getEventHandler('update-downloaded')({
        version: '2.0.0',
        downloadedFile: '/tmp/u.exe',
      });

      let resolvePrepare!: (ok: boolean) => void;
      mockPrepareForUpdate.mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            resolvePrepare = resolve;
          })
      );

      const installPromise = updater.safeQuitAndInstall();
      await Promise.resolve();

      mockPolicyResponse(200, {
        schemaVersion: 1,
        version: '2.0.0',
        stagingPercentage: 100,
        halted: true,
        updatedAt: '2026-12-20T00:00:00.000Z',
      });
      const hook = mockAutoUpdater.isUserWithinRollout as (info: unknown) => Promise<boolean>;
      await expect(hook({ version: '2.0.0' })).resolves.toBe(false);

      resolvePrepare(true);
      await installPromise;

      expect(mockAutoUpdater.quitAndInstall).not.toHaveBeenCalled();
      expect(mockDiscardPreparedUpdate).toHaveBeenCalledWith(mockLogger, true);
      expect(mockSend).toHaveBeenCalledWith(
        'update:error',
        expect.objectContaining({
          message: expect.stringMatching(/paused/i),
        })
      );
    });
  });

  describe('Pilot update channel (#17)', () => {
    const mockSend = vi.fn();
    const mockWindow = {
      isDestroyed: () => false,
      webContents: { send: mockSend },
    } as unknown as import('electron').BrowserWindow;

    beforeEach(() => {
      mockSend.mockReset();
    });

    it('configures pilot feed, re-asserts allowDowngrade = false, disables differential download, and switches back to latest', async () => {
      const { updater } = await loadModule();
      updater.initAutoUpdater(() => mockWindow);

      // Simulate electron-updater@6.8.11 channel setter: throws ERR_UPDATER_INVALID_CHANNEL
      // on non-string values once _channel is non-null, and flips allowDowngrade = true.
      let currentChannel: string | null = null;
      Object.defineProperty(mockAutoUpdater, 'channel', {
        configurable: true,
        get: () => currentChannel,
        set: (value: unknown) => {
          if (currentChannel !== null && typeof value !== 'string') {
            const err = new Error('Channel must be a string') as Error & { code?: string };
            err.code = 'ERR_UPDATER_INVALID_CHANNEL';
            throw err;
          }
          currentChannel = typeof value === 'string' ? value : null;
          mockAutoUpdater.allowDowngrade = true;
        },
      });

      updater.configureUpdateChannel('pilot');
      expect(updater.getUpdateChannel()).toBe('pilot');
      expect(currentChannel).toBe('pilot');
      expect(mockAutoUpdater.allowDowngrade).toBe(false);
      expect(
        (mockAutoUpdater as unknown as { disableDifferentialDownload?: boolean })
          .disableDifferentialDownload
      ).toBe(true);
      expect(mockAutoUpdater.setFeedURL).toHaveBeenLastCalledWith({
        provider: 'generic',
        url: 'https://api.concordvoice.chat/api/v1/updates/pilot',
        channel: 'pilot',
        publisherName: [...ALLOWED_WINDOWS_PUBLISHERS],
      });

      updater.configureUpdateChannel('stable');
      expect(updater.getUpdateChannel()).toBe('stable');
      expect(currentChannel).toBe('latest');
      expect(mockAutoUpdater.allowDowngrade).toBe(false);
      expect(
        (mockAutoUpdater as unknown as { disableDifferentialDownload?: boolean })
          .disableDifferentialDownload
      ).toBe(false);
      expect(mockAutoUpdater.setFeedURL).toHaveBeenLastCalledWith({
        provider: 'generic',
        url: PUBLIC_RECOVERY_FEED_URL,
        publisherName: [...ALLOWED_WINDOWS_PUBLISHERS],
      });
    });

    it('preserves the channel active at download start if channel switches before update-downloaded', async () => {
      const originalPlatform = process.platform;
      Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
      try {
        mockVerifyLinuxArtifact.mockResolvedValue({ verified: true });
        const { updater } = await loadModule();
        const win = { isDestroyed: () => false, webContents: { send: vi.fn() } };
        updater.initAutoUpdater(() => win);

        let resolveDownload!: (files: string[]) => void;
        mockAutoUpdater.downloadUpdate.mockImplementationOnce(
          () =>
            new Promise<string[]>((resolve) => {
              resolveDownload = resolve;
            })
        );

        const dlPromise = updater.downloadUpdate();
        updater.configureUpdateChannel('pilot');
        getEventHandler('update-downloaded')({
          version: '2.0.0',
          downloadedFile: '/tmp/ConcordVoice-2.0.0-linux-x64.AppImage',
        });
        resolveDownload(['/tmp/ConcordVoice-2.0.0-linux-x64.AppImage']);
        await dlPromise;

        await updater.safeQuitAndInstall();
        expect(mockVerifyLinuxArtifact).toHaveBeenCalledWith(
          '/tmp/ConcordVoice-2.0.0-linux-x64.AppImage',
          `${PUBLIC_RECOVERY_FEED_URL}/ConcordVoice-2.0.0-linux-x64.AppImage.sig.json`,
          mockNetFetch,
          expect.objectContaining({
            expectedName: 'ConcordVoice-2.0.0-linux-x64.AppImage',
            expectedVersion: '2.0.0',
            expectedType: 'appimage',
          })
        );
      } finally {
        Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
      }
    });

    it('skips rollout-policy.json fetch on pilot channel while honoring local blocklist', async () => {
      const { updater } = await loadModule();
      updater.initAutoUpdater(() => mockWindow);
      updater.configureUpdateChannel('pilot');

      const hook = mockAutoUpdater.isUserWithinRollout as (info: unknown) => Promise<boolean>;
      await expect(hook({ version: '0.7.0-pilot.1' })).resolves.toBe(true);
      expect(mockNetFetch).not.toHaveBeenCalled();

      mockIsVersionLocallyBlocked.mockReturnValueOnce(true);
      await expect(hook({ version: '0.7.0-pilot.1' })).resolves.toBe(false);
    });

    it('stays on "stable" at startup when app.getVersion() is "0.7.0-pilot.1" and persisted channel is "stable"', async () => {
      const { app } = await import('electron');
      const fs = await import('node:fs');
      (app.getVersion as ReturnType<typeof vi.fn>).mockReturnValue('0.7.0-pilot.1');
      vi.mocked(fs.default.readFileSync).mockImplementation((filePath) => {
        if (String(filePath).endsWith('update-prefs.json')) {
          return JSON.stringify({ channel: 'stable' });
        }
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      });

      const { updater } = await loadModule();
      updater.initAutoUpdater(() => null);

      expect(updater.getUpdateChannel()).toBe('stable');
      expect(updater.getUpdateChannelState()).toEqual({
        channel: 'stable',
        launchChannel: 'stable',
      });
      expect(mockAutoUpdater.allowDowngrade).toBe(false);
      expect(mockAutoUpdater.allowPrerelease).toBe(false);
      expect(mockAutoUpdater.setFeedURL).toHaveBeenLastCalledWith({
        provider: 'generic',
        url: UPDATE_ENDPOINT_URL,
        publisherName: [...ALLOWED_WINDOWS_PUBLISHERS],
      });
    });

    it.each(['stable', 'prerelease', 'pilot'] as const)(
      'applyFeedConfig sets allowDowngrade = false and allowPrerelease = false after autoUpdater.channel setter for %s',
      async (channel) => {
        const { updater } = await loadModule();
        updater.initAutoUpdater(() => mockWindow);

        let currentChannel: string | null = null;
        Object.defineProperty(mockAutoUpdater, 'channel', {
          configurable: true,
          get: () => currentChannel,
          set: (value: unknown) => {
            currentChannel = typeof value === 'string' ? value : null;
            // Simulate electron-updater mutating both flags when channel is assigned.
            mockAutoUpdater.allowDowngrade = true;
            mockAutoUpdater.allowPrerelease = true;
          },
        });

        updater.configureUpdateChannel(channel);

        expect(currentChannel).toBe(channel === 'pilot' ? 'pilot' : 'latest');
        expect(mockAutoUpdater.allowDowngrade).toBe(false);
        expect(mockAutoUpdater.allowPrerelease).toBe(false);
      }
    );

    describe('setUpdateChannel (#95)', () => {
      function deferred<T>() {
        let resolve!: (value: T) => void;
        let reject!: (reason?: unknown) => void;
        const promise = new Promise<T>((res, rej) => {
          resolve = res;
          reject = rej;
        });
        return { promise, resolve, reject };
      }

      it('refuses with reason "busy" when downloadsInFlight > 0 or installInFlight is true', async () => {
        const { updater } = await loadModule();
        updater.initAutoUpdater(() => mockWindow);

        const dl = deferred<string[]>();
        mockAutoUpdater.downloadUpdate.mockReturnValueOnce(dl.promise);
        const downloading = updater.downloadUpdate();

        expect(updater.setUpdateChannel('pilot')).toEqual({ ok: false, reason: 'busy' });
        expect(updater.getUpdateChannel()).toBe('stable');

        dl.resolve(['/tmp/u.zip']);
        await downloading;

        getEventHandler('update-downloaded')({
          version: '2.0.0',
          downloadedFile: '/tmp/u.zip',
          sha512: MOCK_DARWIN_SHA512,
        });
        const prep = deferred<boolean>();
        mockPrepareForUpdate.mockReturnValueOnce(prep.promise);
        const installing = updater.safeQuitAndInstall();
        await Promise.resolve();

        expect(updater.setUpdateChannel('pilot')).toEqual({ ok: false, reason: 'busy' });

        prep.resolve(false);
        await installing;
      });

      it('refuses with reason "persist-failed" when writing update-prefs.json fails', async () => {
        const fs = await import('node:fs');
        const { updater } = await loadModule();
        updater.initAutoUpdater(() => mockWindow);

        vi.mocked(fs.default.renameSync).mockImplementationOnce(() => {
          throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
        });
        mockSend.mockClear();

        expect(updater.setUpdateChannel('prerelease')).toEqual({
          ok: false,
          reason: 'persist-failed',
        });
        expect(updater.getUpdateChannel()).toBe('stable');
        expect(mockSend).not.toHaveBeenCalledWith(UPDATE_CHANNEL_CHANGED, expect.anything());
      });

      it('stable <-> prerelease keeps downloaded update, computes restartRequired, and blocks stale downloadUpdate', async () => {
        const { updater } = await loadModule();
        updater.initAutoUpdater(() => mockWindow);

        getEventHandler('update-available')({
          version: '2.0.0',
          releaseDate: '2026-12-20',
          releaseNotes: '',
        });
        getEventHandler('update-downloaded')({
          version: '2.0.0',
          downloadedFile: '/tmp/u.zip',
          sha512: MOCK_DARWIN_SHA512,
        });
        mockDiscardPreparedUpdate.mockClear();
        mockSend.mockClear();

        // Switch stable -> prerelease: restartRequired = true, downloaded update preserved
        const toPrerelease = updater.setUpdateChannel('prerelease');
        expect(toPrerelease).toEqual({
          ok: true,
          channel: 'prerelease',
          launchChannel: 'stable',
          restartRequired: true,
        });
        expect(mockDiscardPreparedUpdate).not.toHaveBeenCalled();
        expect(mockSend).toHaveBeenCalledWith(UPDATE_CHANNEL_CHANGED, {
          channel: 'prerelease',
          launchChannel: 'stable',
          reason: 'user',
        });

        // Stable and Pre-Release share the 'latest' feed, so a valid announcement
        // remains downloadable without forcing a re-check.
        await expect(updater.downloadUpdate()).resolves.toBeDefined();
        expect(mockAutoUpdater.downloadUpdate).toHaveBeenCalledTimes(1);

        // Switch back prerelease -> stable: restartRequired = false
        expect(updater.setUpdateChannel('stable')).toEqual({
          ok: true,
          channel: 'stable',
          launchChannel: 'stable',
          restartRequired: false,
        });

        // Pending downloaded update remained installable across stable <-> prerelease.
        const origPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
        Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
        try {
          await updater.safeQuitAndInstall();
          expect(mockAutoUpdater.quitAndInstall).toHaveBeenCalledOnce();
        } finally {
          if (origPlatform) Object.defineProperty(process, 'platform', origPlatform);
        }
      });

      it('stable/prerelease <-> pilot clears announced/pending updates, calls discardPreparedUpdate, emits update:not-available, and blocks stale downloadUpdate', async () => {
        const { updater } = await loadModule();
        const onTray = vi.fn();
        updater.initAutoUpdater(() => mockWindow, undefined, onTray);

        getEventHandler('update-available')({
          version: '2.0.0',
          releaseDate: '2026-12-20',
          releaseNotes: '',
        });
        getEventHandler('update-downloaded')({
          version: '2.0.0',
          downloadedFile: '/tmp/u.zip',
          sha512: MOCK_DARWIN_SHA512,
        });
        mockDiscardPreparedUpdate.mockClear();
        mockSend.mockClear();

        expect(updater.setUpdateChannel('pilot')).toEqual({
          ok: true,
          channel: 'pilot',
          launchChannel: 'stable',
          restartRequired: false,
        });

        expect(mockDiscardPreparedUpdate).toHaveBeenCalledWith(mockLogger, true);
        expect(mockSend).toHaveBeenCalledWith('update:not-available', { version: '1.0.0' });
        expect(mockSend).toHaveBeenCalledWith(UPDATE_CHANNEL_CHANGED, {
          channel: 'pilot',
          launchChannel: 'stable',
          reason: 'user',
        });
        expect(onTray).toHaveBeenLastCalledWith('none');

        // Pending update was cleared.
        await updater.safeQuitAndInstall();
        expect(mockAutoUpdater.quitAndInstall).not.toHaveBeenCalled();
        expect(mockSend).toHaveBeenCalledWith('update:error', {
          message: 'No update downloaded.',
        });

        // Switch pilot -> prerelease without stale state does not emit spurious update:not-available.
        mockSend.mockClear();
        expect(updater.setUpdateChannel('prerelease')).toEqual({
          ok: true,
          channel: 'prerelease',
          launchChannel: 'stable',
          restartRequired: true,
        });
        expect(mockSend).not.toHaveBeenCalledWith('update:not-available', expect.anything());

        // Switching channel via configureUpdateChannel while an update was announced blocks stale downloadUpdate().
        getEventHandler('update-available')({
          version: '2.1.0',
          releaseDate: '2026-12-21',
          releaseNotes: '',
        });
        updater.configureUpdateChannel('pilot');
        await expect(updater.downloadUpdate()).rejects.toThrow(/channel changed/i);
        expect(mockAutoUpdater.downloadUpdate).not.toHaveBeenCalled();
      });
    });

    describe('Pilot ticket error handling in updater (#95)', () => {
      function getRegisteredInterceptor() {
        const call = mockOnBeforeSendHeaders.mock.calls.at(-1);
        if (!call) throw new Error('Pilot ticket interceptor was not registered');
        return call[1] as (
          details: { url: string; requestHeaders: Record<string, string> },
          cb: (res: { cancel?: boolean; requestHeaders?: Record<string, string> }) => void
        ) => void;
      }

      async function driveInterceptorRequest(): Promise<{
        cancel?: boolean;
        requestHeaders?: Record<string, string>;
      }> {
        const listener = getRegisteredInterceptor();
        return new Promise((resolve) => {
          listener(
            {
              url: `${PILOT_UPDATE_ENDPOINT_URL}/pilot-mac.yml`,
              requestHeaders: {},
            },
            resolve
          );
        });
      }

      function mockTicketHttpResponse(status: number, body: unknown = {}) {
        mockNetFetch.mockResolvedValueOnce({
          ok: status >= 200 && status < 300,
          status,
          headers: { get: () => null },
          json: async () => body,
          arrayBuffer: async () => new ArrayBuffer(0),
        } as unknown as Response);
      }

      it('reverts pilot to stable on 403 PILOT_ACCESS_DENIED, suppresses generic update:error, broadcasts channelChanged, and runs one follow-up Stable check', async () => {
        const fs = await import('node:fs');
        vi.mocked(fs.default.readFileSync).mockImplementation((filePath) => {
          if (String(filePath).endsWith('update-prefs.json')) {
            return JSON.stringify({ channel: 'pilot' });
          }
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        });

        const { updater } = await loadModule();
        updater.initAutoUpdater(() => mockWindow);
        mockSend.mockClear();
        vi.mocked(fs.default.writeFileSync).mockClear();

        mockTicketHttpResponse(403, { code: 'PILOT_ACCESS_DENIED' });
        // First check (on pilot) fails after interceptor cancels; second check (follow-up on stable)
        // also rejects to verify no infinite recursion occurs.
        mockAutoUpdater.checkForUpdates
          .mockImplementationOnce(async () => {
            const intercepted = await driveInterceptorRequest();
            expect(intercepted.cancel).toBe(true);
            const err = new Error('net::ERR_FAILED');
            getEventHandler('error')(err);
            throw err;
          })
          .mockResolvedValueOnce(undefined);

        await expect(updater.checkForUpdates()).resolves.toBeUndefined();

        expect(updater.getUpdateChannel()).toBe('stable');
        expect(mockAutoUpdater.allowDowngrade).toBe(false);
        expect(mockAutoUpdater.setFeedURL).toHaveBeenLastCalledWith({
          provider: 'generic',
          url: UPDATE_ENDPOINT_URL,
          publisherName: [...ALLOWED_WINDOWS_PUBLISHERS],
        });
        expect(vi.mocked(fs.default.writeFileSync)).toHaveBeenCalledWith(
          expect.stringMatching(/update-prefs\.json\.\d+\.tmp$/),
          JSON.stringify({ channel: 'stable', autoUpdate: true }),
          'utf-8'
        );
        expect(mockSend).toHaveBeenCalledWith(UPDATE_CHANNEL_CHANGED, {
          channel: 'stable',
          launchChannel: 'pilot',
          reason: 'pilot-ineligible',
        });
        expect(mockSend).not.toHaveBeenCalledWith('update:error', expect.anything());
        expect(mockAutoUpdater.checkForUpdates).toHaveBeenCalledTimes(2);
      });

      it('does not recurse if the Pilot -> Stable follow-up check itself fails with an error', async () => {
        const fs = await import('node:fs');
        vi.mocked(fs.default.readFileSync).mockImplementation((filePath) => {
          if (String(filePath).endsWith('update-prefs.json')) {
            return JSON.stringify({ channel: 'pilot' });
          }
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        });

        const { updater } = await loadModule();
        updater.initAutoUpdater(() => mockWindow);

        mockTicketHttpResponse(403, { code: 'PILOT_ACCESS_DENIED' });
        mockAutoUpdater.checkForUpdates
          .mockImplementationOnce(async () => {
            await driveInterceptorRequest();
            const err = new Error('net::ERR_FAILED');
            getEventHandler('error')(err);
            throw err;
          })
          .mockRejectedValueOnce(new Error('stable feed down'));

        await expect(updater.checkForUpdates()).rejects.toThrow('stable feed down');
        expect(mockAutoUpdater.checkForUpdates).toHaveBeenCalledTimes(2);
      });

      it('reverts pilot to stable when downloadUpdate encounters 403 PILOT_ACCESS_DENIED', async () => {
        const fs = await import('node:fs');
        vi.mocked(fs.default.readFileSync).mockImplementation((filePath) => {
          if (String(filePath).endsWith('update-prefs.json')) {
            return JSON.stringify({ channel: 'pilot' });
          }
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        });

        const { updater } = await loadModule();
        updater.initAutoUpdater(() => mockWindow);
        mockSend.mockClear();

        mockTicketHttpResponse(403, { error: { code: 'PILOT_ACCESS_DENIED' } });
        mockAutoUpdater.downloadUpdate.mockImplementationOnce(async () => {
          const intercepted = await driveInterceptorRequest();
          expect(intercepted.cancel).toBe(true);
          const err = new Error('net::ERR_FAILED');
          getEventHandler('error')(err);
          throw err;
        });

        await expect(updater.downloadUpdate()).rejects.toThrow(
          /Switched back to the Stable channel/
        );
        expect(updater.getUpdateChannel()).toBe('stable');
        expect(mockSend).toHaveBeenCalledWith(UPDATE_CHANNEL_CHANGED, {
          channel: 'stable',
          launchChannel: 'pilot',
          reason: 'pilot-ineligible',
        });
        expect(mockSend).not.toHaveBeenCalledWith('update:error', expect.anything());
      });

      it('skips scheduled Pilot check silently without reverting when access token is null, and emits clean error on manual check', async () => {
        vi.useFakeTimers();
        const fs = await import('node:fs');
        vi.mocked(fs.default.readFileSync).mockImplementation((filePath) => {
          if (String(filePath).endsWith('update-prefs.json')) {
            return JSON.stringify({ channel: 'pilot' });
          }
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        });
        mockGetCachedAccessToken.mockReturnValue(null);

        const { updater } = await loadModule();
        updater.initAutoUpdater(() => mockWindow);
        mockSend.mockClear();

        // Scheduled check skips silently
        await vi.advanceTimersByTimeAsync(10_000);
        expect(mockAutoUpdater.checkForUpdates).not.toHaveBeenCalled();
        expect(mockSend).not.toHaveBeenCalled();
        expect(updater.getUpdateChannel()).toBe('pilot');

        // Manual check emits clean auth message without reverting
        await expect(updater.checkForUpdates()).rejects.toThrow(
          /Sign in to Concord Voice to check for Pilot updates/
        );
        expect(mockSend).toHaveBeenCalledWith('update:error', {
          message: 'Sign in to Concord Voice to check for Pilot updates.',
        });
        expect(mockSend).not.toHaveBeenCalledWith(UPDATE_CHANNEL_CHANGED, expect.anything());
        expect(updater.getUpdateChannel()).toBe('pilot');
      });

      it('handles 401 from ticket endpoint without reverting: silent on scheduled check, clean error on manual check', async () => {
        vi.useFakeTimers();
        const fs = await import('node:fs');
        vi.mocked(fs.default.readFileSync).mockImplementation((filePath) => {
          if (String(filePath).endsWith('update-prefs.json')) {
            return JSON.stringify({ channel: 'pilot' });
          }
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        });

        const { updater } = await loadModule();
        updater.initAutoUpdater(() => mockWindow);
        mockSend.mockClear();

        // Scheduled check -> 401 -> silent, no revert
        mockTicketHttpResponse(401, { error: 'expired' });
        mockAutoUpdater.checkForUpdates.mockImplementationOnce(async () => {
          await driveInterceptorRequest();
          const err = new Error('net::ERR_FAILED');
          getEventHandler('error')(err);
          throw err;
        });
        await vi.advanceTimersByTimeAsync(10_000);
        expect(mockSend).not.toHaveBeenCalled();
        expect(updater.getUpdateChannel()).toBe('pilot');

        // Manual check -> 401 -> clean error, no revert
        mockTicketHttpResponse(401, { error: 'expired' });
        mockAutoUpdater.checkForUpdates.mockImplementationOnce(async () => {
          await driveInterceptorRequest();
          const err = new Error('net::ERR_FAILED');
          getEventHandler('error')(err);
          throw err;
        });
        await expect(updater.checkForUpdates()).rejects.toThrow(
          'Update check failed. Please try again later.'
        );
        expect(mockSend).toHaveBeenCalledWith('update:error', {
          message: 'Sign in to Concord Voice to check for Pilot updates.',
        });
        expect(mockSend).not.toHaveBeenCalledWith(UPDATE_CHANNEL_CHANGED, expect.anything());
        expect(updater.getUpdateChannel()).toBe('pilot');
      });

      it.each([
        [503, {}],
        [403, { code: 'RATE_LIMITED' }],
      ])(
        'never reverts channel on transient %i ticket failure and emits clean error',
        async (status, body) => {
          const fs = await import('node:fs');
          vi.mocked(fs.default.readFileSync).mockImplementation((filePath) => {
            if (String(filePath).endsWith('update-prefs.json')) {
              return JSON.stringify({ channel: 'pilot' });
            }
            throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
          });

          mockGetMonotonicVersionFloor.mockReturnValue('0.6.2');
          mockAppGetVersion.mockReturnValue('0.6.2');
          const { updater } = await loadModule();
          updater.initAutoUpdater(() => mockWindow);
          mockSend.mockClear();

          mockTicketHttpResponse(status, body);
          mockAutoUpdater.checkForUpdates.mockImplementationOnce(async () => {
            await driveInterceptorRequest();
            const err = new Error('net::ERR_FAILED');
            getEventHandler('error')(err);
            throw err;
          });

          await expect(updater.checkForUpdates()).rejects.toThrow(
            'Update check failed. Please try again later.'
          );
          expect(mockSend).toHaveBeenCalledWith('update:error', {
            message: 'Could not reach the Pilot update service. Please try again later.',
          });
          expect(mockSend).not.toHaveBeenCalledWith(UPDATE_CHANNEL_CHANGED, expect.anything());
          expect(updater.getUpdateChannel()).toBe('pilot');
        }
      );

      it('Linux verifyLinuxUpdateBeforeInstall returning "ineligible" reports unavailable (not tampered) and reverts to stable after installInFlight clears', async () => {
        const origPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
        Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
        try {
          const fs = await import('node:fs');
          vi.mocked(fs.default.readFileSync).mockImplementation((filePath) => {
            if (String(filePath).endsWith('update-prefs.json')) {
              return JSON.stringify({ channel: 'pilot' });
            }
            throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
          });

          mockGetMonotonicVersionFloor.mockReturnValue('0.6.2');
          mockAppGetVersion.mockReturnValue('0.6.2');
          const { updater } = await loadModule();
          updater.initAutoUpdater(() => mockWindow);
          getEventHandler('update-downloaded')({
            version: '0.7.0-pilot.2',
            downloadedFile: '/tmp/ConcordVoice-0.7.0-pilot.2-linux-x64.AppImage',
          });
          mockSend.mockClear();
          mockDiscardPreparedUpdate.mockClear();

          mockTicketHttpResponse(403, { code: 'PILOT_ACCESS_DENIED' });
          mockVerifyLinuxArtifact.mockImplementationOnce(
            async (_file: string, _sigUrl: string, fetchSig: (u: string) => Promise<unknown>) => {
              try {
                await fetchSig(
                  `${PILOT_UPDATE_ENDPOINT_URL}/ConcordVoice-0.7.0-pilot.2-linux-x64.AppImage.sig.json`
                );
                return { verified: true };
              } catch (err) {
                return {
                  verified: false,
                  reason: err instanceof Error ? err.message : 'fetch failed',
                  kind: 'unavailable',
                };
              }
            }
          );

          await updater.safeQuitAndInstall();

          expect(mockAutoUpdater.quitAndInstall).not.toHaveBeenCalled();
          const errorCalls = mockSend.mock.calls.filter((c) => c[0] === 'update:error');
          expect(errorCalls).toHaveLength(1);
          expect((errorCalls[0]?.[1] as { securityEvent?: boolean }).securityEvent).not.toBe(true);
          expect((errorCalls[0]?.[1] as { subtype?: string }).subtype).not.toBe(
            'signature-failure'
          );

          // Revert happened in finally after installInFlight cleared.
          expect(updater.getUpdateChannel()).toBe('stable');
          expect(mockDiscardPreparedUpdate).toHaveBeenCalledWith(mockLogger, true);
          expect(mockSend).toHaveBeenCalledWith(UPDATE_CHANNEL_CHANGED, {
            channel: 'stable',
            launchChannel: 'pilot',
            reason: 'pilot-ineligible',
          });
          // installInFlight cleared, so channel switching is no longer busy.
          expect(updater.setUpdateChannel('prerelease')).toMatchObject({ ok: true });
        } finally {
          if (origPlatform) Object.defineProperty(process, 'platform', origPlatform);
        }
      });
    });
  });

  describe('silent NSIS, auto-update lock, startup splash update, and remote release notes', () => {
    const localMockSend = vi.fn();
    const localMockWindow = {
      isDestroyed: () => false,
      webContents: { send: localMockSend },
    };

    beforeEach(async () => {
      localMockSend.mockClear();
      const fs = await import('node:fs');
      vi.mocked(fs.readFileSync).mockImplementation(() => {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      });
      vi.mocked(fs.default.readFileSync).mockImplementation(() => {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      });
      mockGetCachedAccessToken.mockReturnValue('saas-jwt-token');
    });

    it('safeQuitAndInstall calls quitAndInstall(true, true) and returns true on handoff', async () => {
      const { updater } = await loadModule();
      updater.initAutoUpdater(() => localMockWindow, undefined, undefined, {
        deferScheduledChecks: true,
      });
      getEventHandler('update-downloaded')({
        version: '2.0.0',
        downloadedFile: '/tmp/ConcordVoice-2.0.0.zip',
        sha512: MOCK_DARWIN_SHA512,
      });

      const handedOff = await updater.safeQuitAndInstall();
      expect(handedOff).toBe(true);
      expect(mockAutoUpdater.quitAndInstall).toHaveBeenCalledWith(true, true);
    });

    it('locks auto-update on prerelease/pilot while preserving stored false for stable', async () => {
      const fs = await import('node:fs');
      let persisted = JSON.stringify({ channel: 'stable', autoUpdate: true });
      vi.mocked(fs.default.readFileSync).mockImplementation(() => persisted);
      vi.mocked(fs.default.writeFileSync).mockImplementation((_p, content) => {
        persisted = String(content);
      });
      const { updater } = await loadModule();
      updater.initAutoUpdater(() => localMockWindow, undefined, undefined, {
        deferScheduledChecks: true,
      });

      expect(updater.setAutoUpdateEnabled(false)).toEqual({
        ok: true,
        state: { enabled: false, effective: false, lockedByChannel: false, channel: 'stable' },
      });

      updater.setUpdateChannel('prerelease');
      expect(updater.getAutoUpdateState()).toEqual({
        enabled: false,
        effective: true,
        lockedByChannel: true,
        channel: 'prerelease',
      });
      expect(updater.setAutoUpdateEnabled(false)).toEqual({
        ok: false,
        reason: 'locked-by-channel',
      });
      expect(updater.setAutoUpdateEnabled('no')).toEqual({
        ok: false,
        reason: 'invalid-value',
      });
    });

    it('runStartupSplashAutoUpdate skips when rollback/crash-loop is active', async () => {
      const { updater } = await loadModule();
      updater.initAutoUpdater(() => localMockWindow, undefined, undefined, {
        deferScheduledChecks: true,
      });
      const outcome = await updater.runStartupSplashAutoUpdate({
        skipDueToRollbackOrCrashLoop: true,
      });
      expect(outcome).toBe('skipped');
      expect(mockAutoUpdater.checkForUpdates).not.toHaveBeenCalled();
    });

    it('runStartupSplashAutoUpdate skips when disabled on stable', async () => {
      const fs = await import('node:fs');
      vi.mocked(fs.default.readFileSync).mockReturnValue(
        JSON.stringify({ channel: 'stable', autoUpdate: false })
      );
      const { updater } = await loadModule();
      updater.initAutoUpdater(() => localMockWindow, undefined, undefined, {
        deferScheduledChecks: true,
      });
      const outcome = await updater.runStartupSplashAutoUpdate({
        skipDueToRollbackOrCrashLoop: false,
      });
      expect(outcome).toBe('skipped');
      expect(mockAutoUpdater.checkForUpdates).not.toHaveBeenCalled();
    });

    it('runStartupSplashAutoUpdate downloads and hands off silently when update is available', async () => {
      const { updater } = await loadModule();
      updater.initAutoUpdater(() => localMockWindow, undefined, undefined, {
        deferScheduledChecks: true,
      });
      mockAutoUpdater.checkForUpdates.mockImplementationOnce(async () => {
        getEventHandler('update-available')({ version: '2.1.0', releaseDate: '2026-12-24' });
      });
      mockAutoUpdater.downloadUpdate.mockImplementationOnce(async () => {
        getEventHandler('update-downloaded')({
          version: '2.1.0',
          downloadedFile: '/tmp/ConcordVoice-2.1.0.zip',
          sha512: MOCK_DARWIN_SHA512,
        });
        return ['/tmp/ConcordVoice-2.1.0.zip'];
      });

      const outcome = await updater.runStartupSplashAutoUpdate({
        skipDueToRollbackOrCrashLoop: false,
      });
      expect(outcome).toBe('installing');
      expect(mockAutoUpdater.downloadUpdate).toHaveBeenCalledTimes(1);
      expect(mockAutoUpdater.quitAndInstall).toHaveBeenCalledWith(true, true);
    });

    it('runStartupSplashAutoUpdate fails open at STARTUP_UPDATE_CHECK_TIMEOUT_MS', async () => {
      vi.useFakeTimers();
      try {
        const { updater } = await loadModule();
        updater.initAutoUpdater(() => localMockWindow, undefined, undefined, {
          deferScheduledChecks: true,
        });
        mockAutoUpdater.checkForUpdates.mockImplementationOnce(() => new Promise(() => {}));

        const promise = updater.runStartupSplashAutoUpdate({
          skipDueToRollbackOrCrashLoop: false,
        });
        await vi.advanceTimersByTimeAsync(updater.STARTUP_UPDATE_CHECK_TIMEOUT_MS + 10);
        const outcome = await promise;
        expect(outcome).toBe('checked');
      } finally {
        vi.useRealTimers();
      }
    });

    it('runStartupSplashAutoUpdate fails open at STARTUP_UPDATE_DOWNLOAD_TIMEOUT_MS', async () => {
      vi.useFakeTimers();
      try {
        const { updater, listeners } = await loadModule();
        updater.initAutoUpdater(() => localMockWindow, undefined, undefined, {
          deferScheduledChecks: true,
        });
        mockAutoUpdater.checkForUpdates.mockImplementationOnce(async () => {
          listeners['update-available']?.({ version: '2.0.0' });
        });
        mockAutoUpdater.downloadUpdate.mockImplementationOnce(() => new Promise(() => {}));

        const promise = updater.runStartupSplashAutoUpdate({
          skipDueToRollbackOrCrashLoop: false,
        });
        await vi.advanceTimersByTimeAsync(updater.STARTUP_UPDATE_DOWNLOAD_TIMEOUT_MS + 10);
        const outcome = await promise;
        expect(outcome).toBe('checked');
      } finally {
        vi.useRealTimers();
      }
    });

    it('runStartupSplashAutoUpdate skips Pilot silently when unauthenticated', async () => {
      const fs = await import('node:fs');
      vi.mocked(fs.default.readFileSync).mockReturnValue(
        JSON.stringify({ channel: 'pilot', autoUpdate: true })
      );
      mockGetCachedAccessToken.mockReturnValue(null);
      mockRestoreRefreshToken.mockResolvedValueOnce({ status: 'no_session' });
      const { updater } = await loadModule();
      updater.initAutoUpdater(() => localMockWindow, undefined, undefined, {
        deferScheduledChecks: true,
      });

      const outcome = await updater.runStartupSplashAutoUpdate({
        skipDueToRollbackOrCrashLoop: false,
      });
      expect(outcome).toBe('skipped');
      expect(mockAutoUpdater.checkForUpdates).not.toHaveBeenCalled();
    });

    it('runStartupSplashAutoUpdate restores and refreshes Pilot auth before checking', async () => {
      const fs = await import('node:fs');
      vi.mocked(fs.default.readFileSync).mockReturnValue(
        JSON.stringify({ channel: 'pilot', autoUpdate: true })
      );
      let cachedToken: string | null = null;
      mockGetCachedAccessToken.mockImplementation(() => cachedToken);
      mockRestoreRefreshToken.mockResolvedValueOnce({ status: 'ok' });
      mockPerformRefresh.mockImplementationOnce(async () => {
        cachedToken = 'refreshed-pilot-token';
        return { status: 'ok' as const };
      });
      mockAutoUpdater.checkForUpdates.mockResolvedValueOnce(null);
      const { updater } = await loadModule();
      updater.initAutoUpdater(() => localMockWindow, undefined, undefined, {
        deferScheduledChecks: true,
      });

      const outcome = await updater.runStartupSplashAutoUpdate({
        skipDueToRollbackOrCrashLoop: false,
      });
      expect(mockRestoreRefreshToken).toHaveBeenCalledTimes(1);
      expect(mockPerformRefresh).toHaveBeenCalledTimes(1);
      // The saved public key is stored before the first request.
      expect(mockRestoreE2EEKeys.mock.invocationCallOrder[0]).toBeLessThan(
        mockPerformRefresh.mock.invocationCallOrder[0]
      );
      expect(outcome).toBe('checked');
      expect(mockAutoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
    });

    it('fetchRemoteReleaseNotes rejects invalid semver without calling net.fetch', async () => {
      const { updater } = await loadModule();
      updater.initAutoUpdater(() => localMockWindow, undefined, undefined, {
        deferScheduledChecks: true,
      });
      mockNetFetch.mockClear();

      expect((await updater.fetchRemoteReleaseNotes('../main')).source).toBe('unavailable');
      expect((await updater.fetchRemoteReleaseNotes('0.7.0-pilot.1')).source).toBe('unavailable');
      expect(mockNetFetch).not.toHaveBeenCalled();
    });

    it('fetchRemoteReleaseNotes fetches strict GitHub raw tag CHANGELOG and enforces 256 KiB cap', async () => {
      const { updater } = await loadModule();
      updater.initAutoUpdater(() => localMockWindow, undefined, undefined, {
        deferScheduledChecks: true,
      });
      const md = [
        '## [Prerelease]',
        'Hidden.',
        '## [0.8.0] - 2026-12-24',
        'Big splash update.',
        '### Added',
        '- **Updates:** Splash auto-update.',
      ].join('\n');
      mockNetFetch.mockResolvedValueOnce({
        ok: true,
        headers: new Headers({ 'content-length': String(md.length) }),
        text: async () => md,
      });

      const notes = await updater.fetchRemoteReleaseNotes('0.8.0');
      expect(mockNetFetch).toHaveBeenCalledWith(
        'https://raw.githubusercontent.com/Concord-Voice/Desktop/v0.8.0/CHANGELOG.md',
        expect.objectContaining({ cache: 'no-store', redirect: 'error' })
      );
      expect(notes).toMatchObject({
        version: '0.8.0',
        summary: 'Big splash update.',
        source: 'remote',
      });
      expect(notes.body).toContain('Splash auto-update.');

      mockNetFetch.mockResolvedValueOnce({
        ok: true,
        headers: new Headers({ 'content-length': String(300_000) }),
        text: async () => 'x'.repeat(300_000),
      });
      const oversized = await updater.fetchRemoteReleaseNotes('0.8.1');
      expect(oversized.source).toBe('unavailable');
    });
  });

  describe('update download guard and manifest filename validation', () => {
    let originalPlatform: PropertyDescriptor | undefined;

    beforeEach(() => {
      originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
      Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    });

    afterEach(() => {
      if (originalPlatform) Object.defineProperty(process, 'platform', originalPlatform);
    });

    it('registers both onBeforeRequest and onBeforeSendHeaders without overwriting either slot', async () => {
      const { updater } = await loadModule();
      updater.initAutoUpdater(() => null, undefined, undefined, { deferScheduledChecks: true });

      expect(mockOnBeforeRequest).toHaveBeenCalledOnce();
      expect(mockOnBeforeSendHeaders).toHaveBeenCalledOnce();
    });

    it('rejects unsafe manifests in isUpdateSupported and chains to any prior hook', async () => {
      const priorHook = vi.fn().mockResolvedValue(true);
      mockAutoUpdater.isUpdateSupported = priorHook;

      const { updater } = await loadModule();
      updater.initAutoUpdater(() => null, undefined, undefined, { deferScheduledChecks: true });
      const hook = mockAutoUpdater.isUpdateSupported as (info: unknown) => Promise<boolean>;

      await expect(
        hook({ version: '2.0.0', files: [{ url: 'Concord\u2019$(calc)\u2019.exe' }] })
      ).resolves.toBe(false);
      await expect(
        hook({ version: '2.0.0', files: [{ url: 'https://evil.example/ConcordVoice.exe' }] })
      ).resolves.toBe(false);
      expect(priorHook).not.toHaveBeenCalled();

      await expect(
        hook({ version: '2.0.0', files: [{ url: 'ConcordVoice-2.0.0-windows-x64-Setup.exe' }] })
      ).resolves.toBe(true);
      expect(priorHook).toHaveBeenCalledOnce();
    });

    it('suppresses update-available when files contain an unsafe filename', async () => {
      const send = vi.fn();
      const win = {
        isDestroyed: () => false,
        webContents: { send },
      } as unknown as import('electron').BrowserWindow;
      const { updater } = await loadModule();
      updater.initAutoUpdater(() => win, undefined, undefined, { deferScheduledChecks: true });

      getEventHandler('update-available')({
        version: '2.0.0',
        files: [{ url: 'Concord\u2019Setup.exe' }],
      });

      expect(send).toHaveBeenCalledWith('update:not-available', { version: '1.0.0' });
      expect(mockLogger.error).toHaveBeenCalledWith(expect.stringMatching(/SECURITY/));
    });

    it('fails closed in downloadUpdate when onBeforeRequest is unavailable on netSession', async () => {
      const originalOnBeforeRequest = mockAutoUpdater.netSession.webRequest.onBeforeRequest;
      (mockAutoUpdater.netSession.webRequest as { onBeforeRequest?: unknown }).onBeforeRequest =
        undefined;
      try {
        const { updater } = await loadModule();
        updater.initAutoUpdater(() => null, undefined, undefined, { deferScheduledChecks: true });

        await expect(updater.downloadUpdate()).rejects.toThrow(/request guard unavailable/i);
        expect(mockAutoUpdater.downloadUpdate).not.toHaveBeenCalled();
      } finally {
        mockAutoUpdater.netSession.webRequest.onBeforeRequest = originalOnBeforeRequest;
      }
    });
  });

  describe('monotonic version floor enforcement', () => {
    it('rejects feed versions at or below the persisted floor across isUpdateSupported, update-available, update-downloaded, and safeQuitAndInstall', async () => {
      const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
      Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
      try {
        mockGetMonotonicVersionFloor.mockReturnValue('2.0.0');
        const send = vi.fn();
        const mockWindow = {
          isDestroyed: () => false,
          webContents: { send },
        } as unknown as import('electron').BrowserWindow;
        const { updater } = await loadModule();
        updater.initAutoUpdater(() => mockWindow, undefined, undefined, {
          deferScheduledChecks: true,
        });

        const isSupported = mockAutoUpdater.isUpdateSupported as (
          info: unknown
        ) => Promise<boolean>;
        await expect(
          isSupported({
            version: '1.9.9',
            files: [{ url: 'ConcordVoice-1.9.9-linux-x64.AppImage' }],
          })
        ).resolves.toBe(false);
        await expect(
          isSupported({
            version: '2.0.0',
            files: [{ url: 'ConcordVoice-2.0.0-linux-x64.AppImage' }],
          })
        ).resolves.toBe(false);
        await expect(
          isSupported({
            version: '2.0.1',
            files: [{ url: 'ConcordVoice-2.0.1-linux-x64.AppImage' }],
          })
        ).resolves.toBe(true);

        send.mockClear();
        getEventHandler('update-available')({ version: '1.9.9' });
        expect(send).toHaveBeenCalledWith('update:not-available', { version: '1.0.0' });

        send.mockClear();
        mockDiscardPreparedUpdate.mockClear();
        getEventHandler('update-downloaded')({
          version: '1.9.9',
          downloadedFile: '/tmp/ConcordVoice-1.9.9-linux-x64.AppImage',
        });
        expect(mockDiscardPreparedUpdate).toHaveBeenCalled();
        expect(send).toHaveBeenCalledWith('update:not-available', { version: '1.0.0' });

        // Floor advances after download -> safeQuitAndInstall refuses install
        mockGetMonotonicVersionFloor.mockReturnValue('2.0.0');
        getEventHandler('update-downloaded')({
          version: '2.1.0',
          downloadedFile: '/tmp/ConcordVoice-2.1.0-linux-x64.AppImage',
        });
        mockGetMonotonicVersionFloor.mockReturnValue('2.1.0');
        send.mockClear();
        await expect(updater.safeQuitAndInstall()).resolves.toBe(false);
        expect(mockAutoUpdater.quitAndInstall).not.toHaveBeenCalled();
        expect(send).toHaveBeenCalledWith(
          'update:error',
          expect.objectContaining({ securityEvent: true })
        );
      } finally {
        if (originalPlatform) Object.defineProperty(process, 'platform', originalPlatform);
      }
    });

    it('derives Linux expectedType from runtime markers rather than the downloaded filename', async () => {
      const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
      const originalAppImage = process.env.APPIMAGE;
      Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
      const fs = await import('node:fs');
      try {
        mockGetMonotonicVersionFloor.mockReturnValue('1.0.0');
        mockVerifyLinuxArtifact.mockResolvedValue({ verified: true });

        // APPIMAGE set -> even a .deb filename must expect 'appimage'
        process.env.APPIMAGE = '/opt/ConcordVoice.AppImage';
        const { updater } = await loadModule();
        updater.initAutoUpdater(() => null, undefined, undefined, { deferScheduledChecks: true });
        getEventHandler('update-downloaded')({
          version: '2.0.0',
          downloadedFile: '/tmp/concord-voice_2.0.0_linux-x64.deb',
        });
        await updater.safeQuitAndInstall();
        expect(mockVerifyLinuxArtifact).toHaveBeenLastCalledWith(
          '/tmp/concord-voice_2.0.0_linux-x64.deb',
          expect.any(String),
          expect.any(Function),
          expect.objectContaining({ expectedType: 'appimage' })
        );

        // APPIMAGE unset + package-type='deb' -> expects 'deb'
        delete process.env.APPIMAGE;
        const originalResourcesPath = Object.getOwnPropertyDescriptor(process, 'resourcesPath');
        Object.defineProperty(process, 'resourcesPath', {
          value: '/fake/resources',
          configurable: true,
        });
        try {
          vi.mocked(fs.default.readFileSync).mockImplementation((p) => {
            if (String(p).endsWith('package-type')) return 'deb\n';
            throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
          });
          getEventHandler('update-downloaded')({
            version: '2.0.1',
            downloadedFile: '/tmp/concord-voice_2.0.1_linux-x64.deb',
          });
          await updater.safeQuitAndInstall();
          expect(mockVerifyLinuxArtifact).toHaveBeenLastCalledWith(
            '/tmp/concord-voice_2.0.1_linux-x64.deb',
            expect.any(String),
            expect.any(Function),
            expect.objectContaining({ expectedType: 'deb' })
          );
        } finally {
          if (originalResourcesPath) {
            Object.defineProperty(process, 'resourcesPath', originalResourcesPath);
          } else {
            delete (process as { resourcesPath?: string }).resourcesPath;
          }
        }
      } finally {
        if (originalAppImage === undefined) delete process.env.APPIMAGE;
        else process.env.APPIMAGE = originalAppImage;
        if (originalPlatform) Object.defineProperty(process, 'platform', originalPlatform);
      }
    });
  });

  describe('safe UI error copy and progress log throttling', () => {
    const mockSend = vi.fn();
    const win = {
      isDestroyed: () => false,
      webContents: { send: mockSend, isDestroyed: () => false },
    } as never;

    it('maps autoUpdater error events to fixed copy without leaking raw error text', async () => {
      const { updater } = await loadModule();
      updater.initAutoUpdater(() => win);
      const onError = getEventHandler('error');

      mockSend.mockClear();
      onError(new Error('raw secret host internal-error.example/token'));
      expect(mockSend).toHaveBeenLastCalledWith('update:error', {
        message: 'Update failed. Check the update log for details and try again later.',
        securityEvent: false,
        subtype: undefined,
      });

      onError(new Error('ERR_CERT_AUTHORITY_INVALID from bad.example'));
      expect(mockSend).toHaveBeenLastCalledWith('update:error', {
        message: 'Update blocked: server certificate verification failed.',
        securityEvent: true,
        subtype: 'cert-pin-failure',
      });

      onError(new Error('publisher mismatch for foo.exe'));
      expect(mockSend).toHaveBeenLastCalledWith('update:error', {
        message: 'Update blocked: installer signature verification failed.',
        securityEvent: true,
        subtype: 'publisher-failure',
      });
    });

    it('throttles rapid download-progress log writes until 10% step or 100%', async () => {
      const { updater } = await loadModule();
      updater.initAutoUpdater(() => win);
      const onProgress = getEventHandler('download-progress');
      mockLogger.info.mockClear();

      for (const pct of [1, 2, 3, 4, 12, 100]) {
        onProgress({ percent: pct, transferred: pct * 100, total: 10000, bytesPerSecond: 1000 });
      }
      const downloadLogs = mockLogger.info.mock.calls.filter(
        (c) => typeof c[0] === 'string' && c[0].startsWith('Download:')
      );
      expect(downloadLogs).toHaveLength(3);
    });
  });
});
