// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

// ── Hoisted mocks ────────────────────────────────────────────────────────

const mockGetPath = vi.hoisted(() => vi.fn());
const mockGetVersion = vi.hoisted(() => vi.fn());

vi.mock('electron', () => ({
  app: {
    getPath: mockGetPath,
    getVersion: mockGetVersion,
  },
}));

// ── Helpers ──────────────────────────────────────────────────────────────

function makeTmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'updateSafety-test-'));
}

function createMockLogger() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    flush: vi.fn(),
    getLogPath: vi.fn(() => path.join(os.homedir(), 'logs', 'update-2026-03-25.log')),
    getLogDir: vi.fn(() => path.join(os.homedir(), 'logs')),
  };
}

// ── Tests ────────────────────────────────────────────────────────────────

describe('updateSafety', () => {
  let tmpDir: string;
  let userDataDir: string;
  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');

  beforeEach(() => {
    tmpDir = makeTmpDir();
    vi.spyOn(os, 'homedir').mockReturnValue(tmpDir);
    vi.stubEnv('LOCALAPPDATA', path.join(tmpDir, 'local'));
    vi.stubEnv('XDG_CACHE_HOME', path.join(tmpDir, 'cache'));
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
    userDataDir = path.join(tmpDir, 'userData');
    fs.mkdirSync(userDataDir, { recursive: true });
    mockGetPath.mockImplementation((key: string) => {
      if (key === 'userData') return userDataDir;
      if (key === 'home') return tmpDir;
      return tmpDir;
    });
    mockGetVersion.mockReturnValue('1.0.0');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    if (originalPlatform) Object.defineProperty(process, 'platform', originalPlatform);
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // best effort
    }
  });

  async function loadModule() {
    vi.resetModules();
    return import('../../../src/main/updateSafety');
  }

  function createPendingCache(): string {
    const root = path.join(tmpDir, 'cache', 'ConcordVoice');
    const pending = path.join(root, 'pending');
    fs.mkdirSync(pending, { recursive: true });
    fs.mkdirSync(path.join(root, 'app-old'));
    fs.writeFileSync(path.join(root, 'current.blockmap'), 'differential base');
    fs.writeFileSync(path.join(root, 'Update.exe'), 'installed updater');
    fs.writeFileSync(path.join(root, 'app-old', 'keep'), 'installed application');
    return pending;
  }

  function expectCacheRootPreserved(pending: string): void {
    const root = path.dirname(pending);
    expect(fs.readFileSync(path.join(root, 'current.blockmap'), 'utf8')).toBe('differential base');
    expect(fs.readFileSync(path.join(root, 'Update.exe'), 'utf8')).toBe('installed updater');
    expect(fs.readFileSync(path.join(root, 'app-old', 'keep'), 'utf8')).toBe(
      'installed application'
    );
  }

  describe('canonical pending cache boundary (#2455)', () => {
    it.each([
      ['win32', { LOCALAPPDATA: 'local-override' }, ['local-override']],
      ['win32', {}, ['home', 'AppData', 'Local']],
      ['darwin', {}, ['home', 'Library', 'Caches']],
      ['linux', { XDG_CACHE_HOME: 'cache-override' }, ['cache-override']],
      ['linux', {}, ['home', '.cache']],
    ] as const)('resolves the %s platform cache with %j', async (platform, overrides, suffix) => {
      const { resolvePendingUpdateCacheDir } = await loadModule();
      const env: NodeJS.ProcessEnv = {};
      for (const [key, value] of Object.entries(overrides)) env[key] = path.join(tmpDir, value);
      expect(resolvePendingUpdateCacheDir(platform, path.join(tmpDir, 'home'), env)).toBe(
        path.join(tmpDir, ...suffix, 'ConcordVoice', 'pending')
      );
    });

    it('logs an absent cache without creating it', async () => {
      const { purgePendingUpdateCache } = await loadModule();
      const logger = createMockLogger();
      expect(purgePendingUpdateCache(logger)).toBe('absent');
      expect(logger.info).toHaveBeenCalledWith(expect.stringMatching(/absent/i));
      expect(fs.existsSync(path.join(tmpDir, 'cache', 'ConcordVoice'))).toBe(false);
    });

    it('reports an absent pending directory while preserving its existing root', async () => {
      const root = path.join(tmpDir, 'cache', 'ConcordVoice');
      fs.mkdirSync(root, { recursive: true });
      fs.writeFileSync(path.join(root, 'current.blockmap'), 'base');
      const { purgePendingUpdateCache } = await loadModule();
      const logger = createMockLogger();

      expect(purgePendingUpdateCache(logger)).toBe('absent');
      expect(logger.info).toHaveBeenCalledWith(expect.stringMatching(/absent/i));
      expect(fs.readFileSync(path.join(root, 'current.blockmap'), 'utf8')).toBe('base');
      expect(fs.existsSync(path.join(root, 'pending'))).toBe(false);
    });

    it('refuses a relative environment cache target before deleting anything', async () => {
      vi.stubEnv('XDG_CACHE_HOME', 'relative-cache');
      const unlink = vi.spyOn(fs, 'unlinkSync');
      const remove = vi.spyOn(fs, 'rmSync');
      const { purgePendingUpdateCache } = await loadModule();

      expect(purgePendingUpdateCache(createMockLogger())).toBe('failed');
      expect(unlink).not.toHaveBeenCalled();
      expect(remove).not.toHaveBeenCalled();
    });

    it.each(['parent', 'pending'])('refuses a non-directory %s boundary', async (boundary) => {
      const root = path.join(tmpDir, 'cache', 'ConcordVoice');
      fs.mkdirSync(boundary === 'parent' ? path.dirname(root) : root, { recursive: true });
      const file = boundary === 'parent' ? root : path.join(root, 'pending');
      fs.writeFileSync(file, 'not a directory');
      const { purgePendingUpdateCache } = await loadModule();

      expect(purgePendingUpdateCache(createMockLogger())).toBe('failed');
      expect(fs.readFileSync(file, 'utf8')).toBe('not a directory');
    });

    it.each(['parent', 'pending'])(
      'refuses a symbolic-link %s without touching its target',
      async (boundary) => {
        const root = path.join(tmpDir, 'cache', 'ConcordVoice');
        const target = path.join(tmpDir, 'outside');
        const targetPending = boundary === 'parent' ? path.join(target, 'pending') : target;
        fs.mkdirSync(targetPending, { recursive: true });
        fs.writeFileSync(path.join(targetPending, 'keep'), 'outside data');
        fs.mkdirSync(boundary === 'parent' ? path.dirname(root) : root, { recursive: true });
        fs.symlinkSync(target, boundary === 'parent' ? root : path.join(root, 'pending'), 'dir');
        const { purgePendingUpdateCache } = await loadModule();
        const logger = createMockLogger();

        expect(purgePendingUpdateCache(logger)).toBe('failed');
        expect(fs.readFileSync(path.join(targetPending, 'keep'), 'utf8')).toBe('outside data');
        expect(logger.warn).toHaveBeenCalled();
      }
    );

    it('unlinks a pending child symlink without traversing its target', async () => {
      const pending = createPendingCache();
      const target = path.join(tmpDir, 'outside');
      fs.mkdirSync(target);
      fs.writeFileSync(path.join(target, 'keep'), 'outside data');
      fs.symlinkSync(target, path.join(pending, 'linked-directory'), 'dir');
      fs.mkdirSync(path.join(pending, 'real-directory'));
      fs.writeFileSync(path.join(pending, 'real-directory', 'installer'), 'stale');
      const { purgePendingUpdateCache } = await loadModule();

      expect(purgePendingUpdateCache(createMockLogger())).toBe('purged');
      expect(fs.readdirSync(pending)).toEqual([]);
      expect(fs.readFileSync(path.join(target, 'keep'), 'utf8')).toBe('outside data');
      expectCacheRootPreserved(pending);
    });

    it('reports partial deletion failure while removing other pending entries', async () => {
      const pending = createPendingCache();
      const blocked = path.join(pending, 'blocked.exe');
      fs.writeFileSync(blocked, 'locked');
      fs.writeFileSync(path.join(pending, 'other.exe'), 'stale');
      const unlink = fs.unlinkSync.bind(fs);
      vi.spyOn(fs, 'unlinkSync').mockImplementation((file) => {
        if (file === blocked) throw Object.assign(new Error('locked'), { code: 'EACCES' });
        return unlink(file);
      });
      const { purgePendingUpdateCache } = await loadModule();
      const logger = createMockLogger();

      expect(purgePendingUpdateCache(logger)).toBe('failed');
      expect(fs.readdirSync(pending)).toEqual(['blocked.exe']);
      expect(logger.warn).toHaveBeenCalled();
      expect(logger.info).not.toHaveBeenCalledWith(
        expect.stringMatching(/purged.*pending|pending.*purged/i)
      );
      expectCacheRootPreserved(pending);
    });

    it('preserves a deferred retry marker when canonical pending cleanup fails', async () => {
      const pending = createPendingCache();
      const blocked = path.join(pending, 'locked.exe');
      fs.writeFileSync(blocked, 'locked');
      const marker = path.join(userDataDir, 'update-cleanup.json');
      fs.writeFileSync(
        marker,
        JSON.stringify({
          backupPath: '',
          cacheDirPath: pending,
          logDir: '',
          timestamp: Date.now() - 2 * 60 * 60 * 1000,
        })
      );
      const unlink = fs.unlinkSync.bind(fs);
      vi.spyOn(fs, 'unlinkSync').mockImplementation((file) => {
        if (file === blocked) throw Object.assign(new Error('locked'), { code: 'EACCES' });
        return unlink(file);
      });
      const { runDeferredCleanup } = await loadModule();
      const logger = createMockLogger();
      await runDeferredCleanup(logger);

      expect(fs.existsSync(marker), 'failed pending purge must retain retry intent').toBe(true);
      expect(fs.readFileSync(blocked, 'utf8')).toBe('locked');
      expect(logger.info).not.toHaveBeenCalledWith('Deferred cleanup complete');
    });

    it('discarding only an obsolete sentinel preserves a successor pending artifact', async () => {
      const pending = createPendingCache();
      const successor = path.join(pending, 'successor.exe');
      fs.writeFileSync(successor, 'new selection');
      const sentinel = path.join(userDataDir, 'update-sentinel.json');
      fs.writeFileSync(sentinel, '{}');
      const { discardPreparedUpdate } = await loadModule();

      discardPreparedUpdate(createMockLogger(), false);

      expect(fs.existsSync(sentinel)).toBe(false);
      expect(fs.readFileSync(successor, 'utf8')).toBe('new selection');
      expectCacheRootPreserved(pending);
    });

    it('discarding a rejected preparation removes its sentinel, pending bytes and obsolete metadata', async () => {
      const pending = createPendingCache();
      fs.writeFileSync(path.join(pending, 'rejected.exe'), 'rejected');
      const sentinel = path.join(userDataDir, 'update-sentinel.json');
      const metadata = path.join(userDataDir, 'pending-update-v2.json');
      fs.writeFileSync(sentinel, '{}');
      fs.writeFileSync(metadata, '{}');
      const backup = path.join(tmpDir, 'backup.AppImage');
      fs.writeFileSync(backup, 'recovery backup');
      const { discardPreparedUpdate } = await loadModule();

      discardPreparedUpdate(createMockLogger());

      expect(fs.existsSync(sentinel)).toBe(false);
      expect(fs.existsSync(metadata)).toBe(false);
      expect(fs.readdirSync(pending)).toEqual([]);
      expect(fs.readFileSync(backup, 'utf8')).toBe('recovery backup');
      expectCacheRootPreserved(pending);
    });

    it('reports a sentinel that could not be discarded without deleting a successor cache', async () => {
      const pending = createPendingCache();
      fs.writeFileSync(path.join(pending, 'successor.exe'), 'successor');
      const sentinel = path.join(userDataDir, 'update-sentinel.json');
      fs.writeFileSync(sentinel, '{}');
      const unlink = fs.unlinkSync.bind(fs);
      vi.spyOn(fs, 'unlinkSync').mockImplementation((file) => {
        if (file === sentinel) throw Object.assign(new Error('locked'), { code: 'EACCES' });
        return unlink(file);
      });
      const { discardPreparedUpdate } = await loadModule();
      const logger = createMockLogger();

      discardPreparedUpdate(logger, false);

      expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/sentinel/i));
      expect(fs.existsSync(sentinel)).toBe(true);
      expect(fs.readFileSync(path.join(pending, 'successor.exe'), 'utf8')).toBe('successor');
    });
  });

  // ────────────────────────────────────────────────────────────────────
  // checkUpdateSentinel
  // ────────────────────────────────────────────────────────────────────

  describe('checkUpdateSentinel', () => {
    it('returns { type: "none" } when no sentinel file exists', async () => {
      const { checkUpdateSentinel } = await loadModule();
      const logger = createMockLogger();
      const result = checkUpdateSentinel(logger);
      expect(result.type).toBe('none');
    });

    it('returns "success" when current version matches toVersion', async () => {
      mockGetVersion.mockReturnValue('2.0.0');
      const sentinel = {
        fromVersion: '1.0.0',
        toVersion: '2.0.0',
        backupPath: '',
        timestamp: Date.now(),
        platform: 'darwin',
      };
      fs.writeFileSync(path.join(userDataDir, 'update-sentinel.json'), JSON.stringify(sentinel));

      const { checkUpdateSentinel } = await loadModule();
      const logger = createMockLogger();
      const result = checkUpdateSentinel(logger);
      expect(result.type).toBe('success');
      expect(result.fromVersion).toBe('1.0.0');
      expect(result.toVersion).toBe('2.0.0');
    });

    it('returns "rollback" when current version matches fromVersion', async () => {
      mockGetVersion.mockReturnValue('1.0.0');
      const sentinel = {
        fromVersion: '1.0.0',
        toVersion: '2.0.0',
        backupPath: '/tmp/backup.AppImage',
        timestamp: Date.now(),
        platform: 'linux',
      };
      fs.writeFileSync(path.join(userDataDir, 'update-sentinel.json'), JSON.stringify(sentinel));

      const { checkUpdateSentinel } = await loadModule();
      const logger = createMockLogger();
      const result = checkUpdateSentinel(logger);
      expect(result.type).toBe('rollback');
      expect(result.fromVersion).toBe('1.0.0');
      expect(result.toVersion).toBe('2.0.0');
      expect(result.backupPath).toBe('/tmp/backup.AppImage');
    });

    it('returns "unknown" and deletes sentinel when version matches neither', async () => {
      mockGetVersion.mockReturnValue('3.0.0');
      const sentinel = {
        fromVersion: '1.0.0',
        toVersion: '2.0.0',
        backupPath: '',
        timestamp: Date.now(),
        platform: 'darwin',
      };
      const sentinelFile = path.join(userDataDir, 'update-sentinel.json');
      fs.writeFileSync(sentinelFile, JSON.stringify(sentinel));

      const { checkUpdateSentinel } = await loadModule();
      const logger = createMockLogger();
      const result = checkUpdateSentinel(logger);
      expect(result.type).toBe('unknown');
      expect(fs.existsSync(sentinelFile)).toBe(false);
      expect(logger.warn).toHaveBeenCalled();
    });

    it('returns "stale" and deletes sentinel when timestamp > 1h old', async () => {
      mockGetVersion.mockReturnValue('2.0.0');
      const sentinel = {
        fromVersion: '1.0.0',
        toVersion: '2.0.0',
        backupPath: '',
        timestamp: Date.now() - 2 * 60 * 60 * 1000, // 2 hours ago
        platform: 'darwin',
      };
      const sentinelFile = path.join(userDataDir, 'update-sentinel.json');
      fs.writeFileSync(sentinelFile, JSON.stringify(sentinel));

      const { checkUpdateSentinel } = await loadModule();
      const logger = createMockLogger();
      const result = checkUpdateSentinel(logger);
      expect(result.type).toBe('stale');
      expect(fs.existsSync(sentinelFile)).toBe(false);
      expect(logger.warn).toHaveBeenCalled();
    });

    it('returns "none" and deletes corrupted sentinel JSON', async () => {
      const sentinelFile = path.join(userDataDir, 'update-sentinel.json');
      fs.writeFileSync(sentinelFile, '{invalid json!!!');

      const { checkUpdateSentinel } = await loadModule();
      const logger = createMockLogger();
      const result = checkUpdateSentinel(logger);
      expect(result.type).toBe('none');
      expect(fs.existsSync(sentinelFile)).toBe(false);
      expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('Corrupted'));
    });
  });

  // ────────────────────────────────────────────────────────────────────
  // prepareForUpdate
  // ────────────────────────────────────────────────────────────────────

  describe('prepareForUpdate', () => {
    it('writes sentinel on macOS (no backup)', async () => {
      const origPlatform = process.platform;
      Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
      try {
        const { prepareForUpdate } = await loadModule();
        const logger = createMockLogger();
        const result = await prepareForUpdate('1.0.0', '2.0.0', logger);
        expect(result).toBe(true);

        const sentinel = JSON.parse(
          fs.readFileSync(path.join(userDataDir, 'update-sentinel.json'), 'utf-8')
        );
        expect(sentinel.fromVersion).toBe('1.0.0');
        expect(sentinel.toVersion).toBe('2.0.0');
        expect(sentinel.backupPath).toBe('');
        expect(sentinel.platform).toBe('darwin');
      } finally {
        Object.defineProperty(process, 'platform', { value: origPlatform, configurable: true });
      }
    });

    it('writes sentinel on Windows (no backup)', async () => {
      const origPlatform = process.platform;
      Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
      try {
        const { prepareForUpdate } = await loadModule();
        const logger = createMockLogger();
        const result = await prepareForUpdate('1.0.0', '2.0.0', logger);
        expect(result).toBe(true);

        const sentinel = JSON.parse(
          fs.readFileSync(path.join(userDataDir, 'update-sentinel.json'), 'utf-8')
        );
        expect(sentinel.platform).toBe('win32');
        expect(sentinel.backupPath).toBe('');
      } finally {
        Object.defineProperty(process, 'platform', { value: origPlatform, configurable: true });
      }
    });

    it('backs up AppImage on Linux when APPIMAGE env is set', async () => {
      const origPlatform = process.platform;
      const origAppImage = process.env.APPIMAGE;
      Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });

      const fakeAppImage = path.join(tmpDir, 'ConcordVoice.AppImage');
      fs.writeFileSync(fakeAppImage, 'fake-appimage-binary');
      process.env.APPIMAGE = fakeAppImage;

      try {
        const { prepareForUpdate } = await loadModule();
        const logger = createMockLogger();
        const result = await prepareForUpdate('1.0.0', '2.0.0', logger);
        expect(result).toBe(true);

        // Backup should exist
        expect(fs.existsSync(`${fakeAppImage}.backup`)).toBe(true);
        expect(fs.readFileSync(`${fakeAppImage}.backup`, 'utf-8')).toBe('fake-appimage-binary');

        // Sentinel should reference the backup
        const sentinel = JSON.parse(
          fs.readFileSync(path.join(userDataDir, 'update-sentinel.json'), 'utf-8')
        );
        expect(sentinel.backupPath).toBe(`${fakeAppImage}.backup`);
      } finally {
        Object.defineProperty(process, 'platform', { value: origPlatform, configurable: true });
        if (origAppImage === undefined) delete process.env.APPIMAGE;
        else process.env.APPIMAGE = origAppImage;
      }
    });

    it('returns false when AppImage backup fails (e.g. ENOSPC)', async () => {
      const origPlatform = process.platform;
      const origAppImage = process.env.APPIMAGE;
      Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
      // Point to a non-existent file to make copyFileSync fail
      process.env.APPIMAGE = path.join(tmpDir, 'nonexistent.AppImage');

      try {
        const { prepareForUpdate } = await loadModule();
        const logger = createMockLogger();
        const result = await prepareForUpdate('1.0.0', '2.0.0', logger);
        expect(result).toBe(false);
        expect(logger.error).toHaveBeenCalledWith(
          expect.stringContaining('Failed to back up AppImage')
        );

        // No sentinel should have been written
        expect(fs.existsSync(path.join(userDataDir, 'update-sentinel.json'))).toBe(false);
      } finally {
        Object.defineProperty(process, 'platform', { value: origPlatform, configurable: true });
        if (origAppImage === undefined) delete process.env.APPIMAGE;
        else process.env.APPIMAGE = origAppImage;
      }
    });

    it('writes sentinel on Linux without APPIMAGE env (non-AppImage format)', async () => {
      const origPlatform = process.platform;
      const origAppImage = process.env.APPIMAGE;
      Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
      delete process.env.APPIMAGE;

      try {
        const { prepareForUpdate } = await loadModule();
        const logger = createMockLogger();
        const result = await prepareForUpdate('1.0.0', '2.0.0', logger);
        expect(result).toBe(true);

        const sentinel = JSON.parse(
          fs.readFileSync(path.join(userDataDir, 'update-sentinel.json'), 'utf-8')
        );
        expect(sentinel.backupPath).toBe('');
      } finally {
        Object.defineProperty(process, 'platform', { value: origPlatform, configurable: true });
        if (origAppImage !== undefined) process.env.APPIMAGE = origAppImage;
      }
    });

    it('returns false when sentinel write fails', async () => {
      // Make userData a file to cause writeFileSync failure
      fs.rmSync(userDataDir, { recursive: true, force: true });
      fs.writeFileSync(userDataDir, 'block');

      const { prepareForUpdate } = await loadModule();
      const logger = createMockLogger();
      const result = await prepareForUpdate('1.0.0', '2.0.0', logger);
      expect(result).toBe(false);
      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining('Failed to write update sentinel')
      );

      // Restore for cleanup
      fs.unlinkSync(userDataDir);
      fs.mkdirSync(userDataDir, { recursive: true });
    });
  });

  // ────────────────────────────────────────────────────────────────────
  // finalizeUpdate
  // ────────────────────────────────────────────────────────────────────

  describe('finalizeUpdate', () => {
    it('deletes sentinel file', async () => {
      const sentinelFile = path.join(userDataDir, 'update-sentinel.json');
      fs.writeFileSync(sentinelFile, '{}');

      const { finalizeUpdate } = await loadModule();
      const logger = createMockLogger();
      logger.getLogDir.mockReturnValue(path.join(tmpDir, 'logs'));

      await finalizeUpdate(logger, {
        type: 'success',
        fromVersion: '1.0.0',
        toVersion: '2.0.0',
      });

      expect(fs.existsSync(sentinelFile)).toBe(false);
    });

    it('deletes backup file (Linux)', async () => {
      const origPlatform = process.platform;
      const origAppImage = process.env.APPIMAGE;
      const appImageFile = path.join(tmpDir, 'app.AppImage');
      const backupFile = `${appImageFile}.backup`;
      fs.writeFileSync(appImageFile, 'appimage');
      fs.writeFileSync(backupFile, 'backup');
      Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
      process.env.APPIMAGE = appImageFile;
      const sentinelFile = path.join(userDataDir, 'update-sentinel.json');
      fs.writeFileSync(sentinelFile, '{}');

      try {
        const { finalizeUpdate } = await loadModule();
        const logger = createMockLogger();
        logger.getLogDir.mockReturnValue(path.join(tmpDir, 'logs'));

        await finalizeUpdate(logger, {
          type: 'success',
          fromVersion: '1.0.0',
          toVersion: '2.0.0',
          backupPath: backupFile,
        });

        expect(fs.existsSync(backupFile)).toBe(false);
      } finally {
        Object.defineProperty(process, 'platform', { value: origPlatform, configurable: true });
        if (origAppImage === undefined) delete process.env.APPIMAGE;
        else process.env.APPIMAGE = origAppImage;
      }
    });

    it('refuses to delete an arbitrary or symlinked backupPath', async () => {
      const origPlatform = process.platform;
      const origAppImage = process.env.APPIMAGE;
      const appImageFile = path.join(tmpDir, 'real.AppImage');
      const victimFile = path.join(tmpDir, 'victim.txt');
      fs.writeFileSync(appImageFile, 'appimage');
      fs.writeFileSync(victimFile, 'keep me');
      Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
      process.env.APPIMAGE = appImageFile;

      try {
        const { finalizeUpdate } = await loadModule();
        const logger = createMockLogger();
        logger.getLogDir.mockReturnValue(path.join(tmpDir, 'logs'));

        await finalizeUpdate(logger, {
          type: 'success',
          fromVersion: '1.0.0',
          toVersion: '2.0.0',
          backupPath: victimFile,
        });
        expect(fs.existsSync(victimFile)).toBe(true);
        expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('unsafe backup path'));
      } finally {
        Object.defineProperty(process, 'platform', { value: origPlatform, configurable: true });
        if (origAppImage === undefined) delete process.env.APPIMAGE;
        else process.env.APPIMAGE = origAppImage;
      }
    });

    it('handles already-cleaned backup gracefully', async () => {
      const { finalizeUpdate } = await loadModule();
      const logger = createMockLogger();
      logger.getLogDir.mockReturnValue(path.join(tmpDir, 'logs'));

      // Should not throw when backup doesn't exist
      await expect(
        finalizeUpdate(logger, {
          type: 'success',
          fromVersion: '1.0.0',
          toVersion: '2.0.0',
          backupPath: '/tmp/nonexistent.backup',
        })
      ).resolves.not.toThrow();
    });

    it('purges canonical pending downloads and preserves root siblings after success (#2455)', async () => {
      const cacheDir = createPendingCache();
      fs.writeFileSync(path.join(cacheDir, 'downloaded-update.exe'), 'binary');
      fs.writeFileSync(path.join(cacheDir, 'manifest.yml'), 'yaml');

      const { finalizeUpdate } = await loadModule();
      const logger = createMockLogger();
      logger.getLogDir.mockReturnValue(path.join(tmpDir, 'logs'));

      await finalizeUpdate(logger, {
        type: 'success',
        fromVersion: '1.0.0',
        toVersion: '2.0.0',
      });

      // Cache dir should be empty (directory itself may still exist)
      const remaining = fs.readdirSync(cacheDir);
      expect(remaining.length, 'successful update must purge the canonical pending cache').toBe(0);
      expectCacheRootPreserved(cacheDir);
    });

    it('prunes empty log files', async () => {
      const logDir = path.join(tmpDir, 'logs');
      fs.mkdirSync(logDir, { recursive: true });
      fs.writeFileSync(path.join(logDir, 'update-2026-03-20.log'), ''); // empty
      fs.writeFileSync(
        path.join(logDir, 'update-2026-03-21.log'),
        '[2026-03-21T10:00:00.000Z] [ERROR] Something broke\n'
      ); // substantive

      const { finalizeUpdate } = await loadModule();
      const logger = createMockLogger();
      logger.getLogDir.mockReturnValue(logDir);

      await finalizeUpdate(logger, {
        type: 'success',
        fromVersion: '1.0.0',
        toVersion: '2.0.0',
      });

      // Empty file pruned, error file preserved
      expect(fs.existsSync(path.join(logDir, 'update-2026-03-20.log'))).toBe(false);
      expect(fs.existsSync(path.join(logDir, 'update-2026-03-21.log'))).toBe(true);
    });

    it('prunes trivial log files (routine quit only)', async () => {
      const logDir = path.join(tmpDir, 'logs');
      fs.mkdirSync(logDir, { recursive: true });
      fs.writeFileSync(
        path.join(logDir, 'update-2026-03-20.log'),
        '[2026-03-20T10:00:00.000Z] [INFO] Application quitting\n'
      );

      const { finalizeUpdate } = await loadModule();
      const logger = createMockLogger();
      logger.getLogDir.mockReturnValue(logDir);

      await finalizeUpdate(logger, {
        type: 'success',
        fromVersion: '1.0.0',
        toVersion: '2.0.0',
      });

      expect(fs.existsSync(path.join(logDir, 'update-2026-03-20.log'))).toBe(false);
    });

    it('preserves log files with warnings', async () => {
      const logDir = path.join(tmpDir, 'logs');
      fs.mkdirSync(logDir, { recursive: true });
      fs.writeFileSync(
        path.join(logDir, 'update-2026-03-20.log'),
        '[2026-03-20T10:00:00.000Z] [WARN] Something suspicious\n'
      );

      const { finalizeUpdate } = await loadModule();
      const logger = createMockLogger();
      logger.getLogDir.mockReturnValue(logDir);

      await finalizeUpdate(logger, {
        type: 'success',
        fromVersion: '1.0.0',
        toVersion: '2.0.0',
      });

      expect(fs.existsSync(path.join(logDir, 'update-2026-03-20.log'))).toBe(true);
    });

    it('preserves short update audit logs (not just quit messages)', async () => {
      const logDir = path.join(tmpDir, 'logs');
      fs.mkdirSync(logDir, { recursive: true });
      fs.writeFileSync(
        path.join(logDir, 'update-2026-03-20.log'),
        '[2026-03-20T10:00:00.000Z] [INFO] Update available: v1.0.0 → v2.0.0\n'
      );

      const { finalizeUpdate } = await loadModule();
      const logger = createMockLogger();
      logger.getLogDir.mockReturnValue(logDir);

      await finalizeUpdate(logger, {
        type: 'success',
        fromVersion: '1.0.0',
        toVersion: '2.0.0',
      });

      // Short but substantive — must be preserved for troubleshooting
      expect(fs.existsSync(path.join(logDir, 'update-2026-03-20.log'))).toBe(true);
    });

    it('preserves log files with many lines', async () => {
      const logDir = path.join(tmpDir, 'logs');
      fs.mkdirSync(logDir, { recursive: true });
      const lines = Array.from(
        { length: 5 },
        (_, i) => `[2026-03-20T10:0${i}:00.000Z] [INFO] Step ${i + 1}\n`
      ).join('');
      fs.writeFileSync(path.join(logDir, 'update-2026-03-20.log'), lines);

      const { finalizeUpdate } = await loadModule();
      const logger = createMockLogger();
      logger.getLogDir.mockReturnValue(logDir);

      await finalizeUpdate(logger, {
        type: 'success',
        fromVersion: '1.0.0',
        toVersion: '2.0.0',
      });

      expect(fs.existsSync(path.join(logDir, 'update-2026-03-20.log'))).toBe(true);
    });

    it('removes cleanup manifest when done', async () => {
      const cleanupFile = path.join(userDataDir, 'update-cleanup.json');
      fs.writeFileSync(cleanupFile, '{}');

      const { finalizeUpdate } = await loadModule();
      const logger = createMockLogger();
      logger.getLogDir.mockReturnValue(path.join(tmpDir, 'logs'));

      await finalizeUpdate(logger, {
        type: 'success',
        fromVersion: '1.0.0',
        toVersion: '2.0.0',
      });

      expect(fs.existsSync(cleanupFile)).toBe(false);
    });

    it('removes stale electron-updater metadata files', async () => {
      fs.writeFileSync(path.join(userDataDir, 'pending-update-v2.json'), '{}');
      fs.writeFileSync(path.join(userDataDir, 'update-info.json'), '{}');

      const { finalizeUpdate } = await loadModule();
      const logger = createMockLogger();
      logger.getLogDir.mockReturnValue(path.join(tmpDir, 'logs'));

      await finalizeUpdate(logger, {
        type: 'success',
        fromVersion: '1.0.0',
        toVersion: '2.0.0',
      });

      expect(fs.existsSync(path.join(userDataDir, 'pending-update-v2.json'))).toBe(false);
      expect(fs.existsSync(path.join(userDataDir, 'update-info.json'))).toBe(false);
    });
  });

  // ────────────────────────────────────────────────────────────────────
  // finalizeRollback
  // ────────────────────────────────────────────────────────────────────

  describe('finalizeRollback', () => {
    it('deletes sentinel file', async () => {
      const sentinelFile = path.join(userDataDir, 'update-sentinel.json');
      fs.writeFileSync(sentinelFile, '{}');

      const { finalizeRollback } = await loadModule();
      const logger = createMockLogger();

      await finalizeRollback(logger, {
        type: 'rollback',
        fromVersion: '1.0.0',
        toVersion: '2.0.0',
      });

      expect(fs.existsSync(sentinelFile)).toBe(false);
    });

    it('purges canonical pending downloads and preserves root siblings after rollback (#2455)', async () => {
      const cacheDir = createPendingCache();
      fs.writeFileSync(path.join(cacheDir, 'bad-update.exe'), 'bad');

      const { finalizeRollback } = await loadModule();
      const logger = createMockLogger();

      await finalizeRollback(logger, {
        type: 'rollback',
        fromVersion: '1.0.0',
        toVersion: '2.0.0',
      });

      expect(
        fs.readdirSync(cacheDir).length,
        'rollback must purge the canonical pending cache'
      ).toBe(0);
      expectCacheRootPreserved(cacheDir);
    });

    it('does NOT delete any log files', async () => {
      const logDir = path.join(tmpDir, 'logs');
      fs.mkdirSync(logDir, { recursive: true });
      fs.writeFileSync(path.join(logDir, 'update-2026-03-20.log'), ''); // empty
      fs.writeFileSync(
        path.join(logDir, 'update-2026-03-21.log'),
        '[2026-03-21T10:00:00.000Z] [INFO] Some log\n'
      );

      const { finalizeRollback } = await loadModule();
      const logger = createMockLogger();

      await finalizeRollback(logger, {
        type: 'rollback',
        fromVersion: '1.0.0',
        toVersion: '2.0.0',
      });

      // Both files should still exist
      expect(fs.existsSync(path.join(logDir, 'update-2026-03-20.log'))).toBe(true);
      expect(fs.existsSync(path.join(logDir, 'update-2026-03-21.log'))).toBe(true);
    });

    it('does NOT delete backup file', async () => {
      const backupFile = path.join(tmpDir, 'app.AppImage.backup');
      fs.writeFileSync(backupFile, 'backup');

      const { finalizeRollback } = await loadModule();
      const logger = createMockLogger();

      await finalizeRollback(logger, {
        type: 'rollback',
        fromVersion: '1.0.0',
        toVersion: '2.0.0',
        backupPath: backupFile,
      });

      expect(fs.existsSync(backupFile)).toBe(true);
    });
  });

  // ────────────────────────────────────────────────────────────────────
  // runDeferredCleanup
  // ────────────────────────────────────────────────────────────────────

  describe('runDeferredCleanup', () => {
    it('ignores a stale persisted deletion target and purges only canonical pending (#2455)', async () => {
      const pending = createPendingCache();
      fs.writeFileSync(path.join(pending, 'stale.exe'), 'stale installer');
      const unrelated = path.join(tmpDir, 'unrelated');
      fs.mkdirSync(unrelated);
      fs.writeFileSync(path.join(unrelated, 'keep'), 'not updater data');
      fs.writeFileSync(
        path.join(userDataDir, 'update-cleanup.json'),
        JSON.stringify({
          backupPath: '',
          cacheDirPath: unrelated,
          logDir: '',
          timestamp: Date.now() - 2 * 60 * 60 * 1000,
        })
      );
      const { runDeferredCleanup } = await loadModule();

      await runDeferredCleanup(createMockLogger());

      expect(
        fs.existsSync(path.join(unrelated, 'keep')),
        'a persisted cacheDirPath must not authorize deletion outside canonical pending'
      ).toBe(true);
      expect(fs.readFileSync(path.join(unrelated, 'keep'), 'utf8')).toBe('not updater data');
      expect(fs.readdirSync(pending)).toEqual([]);
      expectCacheRootPreserved(pending);
    });

    it('does nothing when no cleanup file exists', async () => {
      const { runDeferredCleanup } = await loadModule();
      const logger = createMockLogger();
      await expect(runDeferredCleanup(logger)).resolves.not.toThrow();
      expect(logger.info).not.toHaveBeenCalled();
    });

    it('performs cleanup when cleanup file is stale (>1h) and ignores manifest.logDir', async () => {
      const origPlatform = process.platform;
      const origAppImage = process.env.APPIMAGE;
      const appImageFile = path.join(tmpDir, 'old.AppImage');
      const backupFile = `${appImageFile}.backup`;
      fs.writeFileSync(appImageFile, 'old-appimage');
      fs.writeFileSync(backupFile, 'old-backup');
      Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
      process.env.APPIMAGE = appImageFile;

      const attackerLogDir = path.join(tmpDir, 'attacker-logs');
      fs.mkdirSync(attackerLogDir, { recursive: true });
      const attackerLogFile = path.join(attackerLogDir, 'update-2026-01-01.log');
      fs.writeFileSync(attackerLogFile, '');

      const cacheDir = createPendingCache();
      fs.writeFileSync(path.join(cacheDir, 'stale.exe'), 'stale');

      const manifest = {
        backupPath: backupFile,
        cacheDirPath: cacheDir,
        logDir: attackerLogDir,
        timestamp: Date.now() - 2 * 60 * 60 * 1000, // 2 hours ago
      };
      fs.writeFileSync(path.join(userDataDir, 'update-cleanup.json'), JSON.stringify(manifest));

      try {
        const { runDeferredCleanup } = await loadModule();
        const logger = createMockLogger();
        logger.getLogDir.mockReturnValue(path.join(tmpDir, 'logs'));
        await runDeferredCleanup(logger);

        expect(fs.existsSync(backupFile)).toBe(false);
        expect(fs.existsSync(attackerLogFile)).toBe(true);
        expect(fs.readdirSync(cacheDir)).toHaveLength(0);
        expectCacheRootPreserved(cacheDir);
        expect(fs.existsSync(path.join(userDataDir, 'update-cleanup.json'))).toBe(false);
        expect(logger.info).toHaveBeenCalledWith(
          expect.stringContaining('Deferred cleanup complete')
        );
      } finally {
        Object.defineProperty(process, 'platform', { value: origPlatform, configurable: true });
        if (origAppImage === undefined) delete process.env.APPIMAGE;
        else process.env.APPIMAGE = origAppImage;
      }
    });

    it('leaves fresh cleanup file alone (<1h)', async () => {
      const manifest = {
        backupPath: '',
        cacheDirPath: '',
        logDir: '',
        timestamp: Date.now() - 5 * 60 * 1000, // 5 minutes ago
      };
      const cleanupFile = path.join(userDataDir, 'update-cleanup.json');
      fs.writeFileSync(cleanupFile, JSON.stringify(manifest));

      const { runDeferredCleanup } = await loadModule();
      const logger = createMockLogger();
      await runDeferredCleanup(logger);

      // File should still exist — not acted on
      expect(fs.existsSync(cleanupFile)).toBe(true);
      expect(logger.info).not.toHaveBeenCalled();
    });

    it('treats corrupted cleanup file as no-op', async () => {
      const cleanupFile = path.join(userDataDir, 'update-cleanup.json');
      fs.writeFileSync(cleanupFile, '{broken json!!!');

      const { runDeferredCleanup } = await loadModule();
      const logger = createMockLogger();
      await runDeferredCleanup(logger);

      // safeReadJson returns null for corrupted JSON → no-op (no crash)
      expect(logger.info).not.toHaveBeenCalled();
    });
  });

  // ────────────────────────────────────────────────────────────────────
  // Post-Update Stability Window & Crash-Loop Guard (#45)
  // ────────────────────────────────────────────────────────────────────

  describe('post-update stability window & crash-loop guard (#45)', () => {
    it('consumes update-sentinel.json on success and preserves AppImage .backup until confirmUpdateStability() runs', async () => {
      mockGetVersion.mockReturnValue('2.0.0');
      const origPlatform = process.platform;
      const origAppImage = process.env.APPIMAGE;
      const sentinelFile = path.join(userDataDir, 'update-sentinel.json');
      const appImageFile = path.join(tmpDir, 'ConcordVoice.AppImage');
      const backupFile = `${appImageFile}.backup`;
      const logDir = path.join(tmpDir, 'logs');
      fs.mkdirSync(logDir, { recursive: true });
      fs.writeFileSync(appImageFile, 'appimage');
      Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
      process.env.APPIMAGE = appImageFile;
      fs.writeFileSync(
        sentinelFile,
        JSON.stringify({
          fromVersion: '1.0.0',
          toVersion: '2.0.0',
          backupPath: backupFile,
          timestamp: Date.now(),
          platform: 'linux',
        })
      );
      fs.writeFileSync(backupFile, 'appimage-backup');

      const {
        checkUpdateSentinel,
        beginUpdateStabilityWindow,
        confirmUpdateStability,
        _resetStabilityStateForTesting,
      } = await loadModule();
      const logger = createMockLogger();
      logger.getLogDir.mockReturnValue(logDir);

      try {
        const sentinel = checkUpdateSentinel(logger);
        expect(sentinel.type).toBe('success');

        const result = beginUpdateStabilityWindow(sentinel, '2.0.0', logger);
        expect(result).toEqual({
          status: 'monitoring',
          pendingFinalization: {
            fromVersion: '1.0.0',
            toVersion: '2.0.0',
            backupPath: backupFile,
          },
        });

        // Sentinel is consumed once, while backup remains until the 60s stability confirmation
        expect(fs.existsSync(sentinelFile)).toBe(false);
        expect(fs.existsSync(backupFile)).toBe(true);

        await confirmUpdateStability(logger);

        expect(fs.existsSync(backupFile)).toBe(false);
        const stability = JSON.parse(
          fs.readFileSync(path.join(userDataDir, 'update-stability.json'), 'utf-8')
        );
        expect(stability.confirmed).toBe(true);
        expect(stability.pendingFinalization).toBeNull();
        expect(stability.bootInProgress).toBe(false);
      } finally {
        Object.defineProperty(process, 'platform', { value: origPlatform, configurable: true });
        if (origAppImage === undefined) delete process.env.APPIMAGE;
        else process.env.APPIMAGE = origAppImage;
        _resetStabilityStateForTesting();
      }
    });

    it('markStabilityGracefulQuit() clears timer and bootInProgress so quitting before 60s does not increment earlyCrashes on next boot', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      mockGetVersion.mockReturnValue('2.0.0');
      const backupFile = path.join(tmpDir, 'ConcordVoice.AppImage.backup');
      const logDir = path.join(tmpDir, 'logs');
      fs.mkdirSync(logDir, { recursive: true });
      fs.writeFileSync(backupFile, 'appimage-backup');

      let resetFn: (() => void) | undefined;
      try {
        const mod1 = await loadModule();
        resetFn = mod1._resetStabilityStateForTesting;
        const logger1 = createMockLogger();
        logger1.getLogDir.mockReturnValue(logDir);

        const first = mod1.beginUpdateStabilityWindow(
          { type: 'success', fromVersion: '1.0.0', toVersion: '2.0.0', backupPath: backupFile },
          '2.0.0',
          logger1
        );
        expect(first.status).toBe('monitoring');

        mod1.scheduleUpdateStabilityConfirmation(logger1);
        mod1.markStabilityGracefulQuit();

        // Timer was cleared — advancing past STABILITY_WINDOW_MS must NOT finalize or delete backup
        await vi.advanceTimersByTimeAsync(mod1.STABILITY_WINDOW_MS + 1_000);
        expect(fs.existsSync(backupFile)).toBe(true);

        // Next boot with sentinel 'none' sees bootInProgress=false and does not increment earlyCrashes
        const mod2 = await loadModule();
        resetFn = mod2._resetStabilityStateForTesting;
        const logger2 = createMockLogger();
        logger2.getLogDir.mockReturnValue(logDir);

        const second = mod2.beginUpdateStabilityWindow({ type: 'none' }, '2.0.0', logger2);
        expect(second.status).toBe('monitoring');

        const stability = JSON.parse(
          fs.readFileSync(path.join(userDataDir, 'update-stability.json'), 'utf-8')
        );
        expect(stability.earlyCrashes).toBe(0);
        expect(stability.bootInProgress).toBe(true);
        expect(mod2.isVersionLocallyBlocked('2.0.0')).toBe(false);
      } finally {
        resetFn?.();
        vi.useRealTimers();
      }
    });

    it('recordEarlyCrash("uncaught-exception") increments earlyCrashes and clears bootInProgress to prevent double-counting', async () => {
      mockGetVersion.mockReturnValue('2.0.0');
      const backupFile = path.join(tmpDir, 'ConcordVoice.AppImage.backup');
      fs.writeFileSync(backupFile, 'appimage-backup');

      const mod1 = await loadModule();
      const logger = createMockLogger();

      try {
        expect(
          mod1.beginUpdateStabilityWindow(
            { type: 'success', fromVersion: '1.0.0', toVersion: '2.0.0', backupPath: backupFile },
            '2.0.0',
            logger
          ).status
        ).toBe('monitoring');

        mod1.recordEarlyCrash('uncaught-exception', logger);

        const afterFirstCrash = JSON.parse(
          fs.readFileSync(path.join(userDataDir, 'update-stability.json'), 'utf-8')
        );
        expect(afterFirstCrash.earlyCrashes).toBe(1);
        expect(afterFirstCrash.bootInProgress).toBe(false);

        // Next boot must NOT double-count the same crash: remains at 1 (< CRASH_LOOP_THRESHOLD=2)
        const mod2 = await loadModule();
        const secondBoot = mod2.beginUpdateStabilityWindow({ type: 'none' }, '2.0.0', logger);
        expect(secondBoot.status).toBe('monitoring');
        const afterSecondBoot = JSON.parse(
          fs.readFileSync(path.join(userDataDir, 'update-stability.json'), 'utf-8')
        );
        expect(afterSecondBoot.earlyCrashes).toBe(1);
        expect(mod2.isVersionLocallyBlocked('2.0.0')).toBe(false);

        // A second uncaught-exception brings earlyCrashes to 2 and trips crash-loop on next boot
        mod2.recordEarlyCrash('uncaught-exception', logger);
        const mod3 = await loadModule();
        const thirdBoot = mod3.beginUpdateStabilityWindow({ type: 'none' }, '2.0.0', logger);
        expect(thirdBoot).toEqual({
          status: 'crash-loop',
          crashLoopResult: {
            type: 'rollback',
            fromVersion: '1.0.0',
            toVersion: '2.0.0',
            backupPath: backupFile,
          },
        });
        expect(mod3.isVersionLocallyBlocked('2.0.0')).toBe(true);
      } finally {
        mod1._resetStabilityStateForTesting();
      }
    });

    it('recordEarlyCrash("renderer-gone") trips crash-loop at CRASH_LOOP_THRESHOLD, blocks version, and preserves backup & logs', async () => {
      mockGetVersion.mockReturnValue('2.0.0');
      const backupFile = path.join(tmpDir, 'ConcordVoice.AppImage.backup');
      const logDir = path.join(tmpDir, 'logs');
      fs.mkdirSync(logDir, { recursive: true });
      const logFile = path.join(logDir, 'update-2026-04-01.log');
      fs.writeFileSync(backupFile, 'appimage-backup');
      fs.writeFileSync(logFile, '[2026-04-01T10:00:00.000Z] [ERROR] Renderer crashed\n');

      const mod1 = await loadModule();
      const logger = createMockLogger();
      logger.getLogDir.mockReturnValue(logDir);

      try {
        expect(
          mod1.beginUpdateStabilityWindow(
            { type: 'success', fromVersion: '1.0.0', toVersion: '2.0.0', backupPath: backupFile },
            '2.0.0',
            logger
          ).status
        ).toBe('monitoring');

        mod1.recordEarlyCrash('renderer-gone', logger);
        mod1.recordEarlyCrash('renderer-gone', logger);

        const mod2 = await loadModule();
        const result = mod2.beginUpdateStabilityWindow({ type: 'none' }, '2.0.0', logger);
        expect(result.status).toBe('crash-loop');
        if (result.status !== 'crash-loop') throw new Error('expected crash-loop');
        expect(result.crashLoopResult).toEqual({
          type: 'rollback',
          fromVersion: '1.0.0',
          toVersion: '2.0.0',
          backupPath: backupFile,
        });
        expect(mod2.isVersionLocallyBlocked('2.0.0')).toBe(true);

        await mod2.finalizeRollback(logger, result.crashLoopResult);
        expect(fs.existsSync(backupFile)).toBe(true);
        expect(fs.existsSync(logFile)).toBe(true);
      } finally {
        mod1._resetStabilityStateForTesting();
      }
    });

    it('detects hard native crashes (bootInProgress === true across boots), caps blockedVersions at MAX_BLOCKED_VERSIONS (10, FIFO), and preserves backup & logs', async () => {
      mockGetVersion.mockReturnValue('2.0.0');
      const backupFile = path.join(tmpDir, 'ConcordVoice.AppImage.backup');
      const logDir = path.join(tmpDir, 'logs');
      fs.mkdirSync(logDir, { recursive: true });
      const logFile = path.join(logDir, 'update-2026-04-02.log');
      fs.writeFileSync(backupFile, 'appimage-backup');
      fs.writeFileSync(logFile, '[2026-04-02T10:00:00.000Z] [INFO] Installing v2.0.0\n');

      // Seed 10 existing blocked versions (FIFO cap = 10)
      const existingBlocked = Array.from({ length: 10 }, (_, i) => `1.0.${i}`);
      fs.writeFileSync(
        path.join(userDataDir, 'update-stability.json'),
        JSON.stringify({
          pendingFinalization: null,
          earlyCrashes: 0,
          bootInProgress: false,
          confirmed: false,
          blockedVersions: existingBlocked,
        })
      );

      const logger = createMockLogger();
      logger.getLogDir.mockReturnValue(logDir);

      // Boot 1: sentinel success enters monitoring (bootInProgress = true, earlyCrashes = 0)
      const mod1 = await loadModule();
      expect(mod1.CRASH_LOOP_THRESHOLD).toBe(2);
      expect(mod1.MAX_BLOCKED_VERSIONS).toBe(10);
      expect(
        mod1.beginUpdateStabilityWindow(
          { type: 'success', fromVersion: '1.0.9', toVersion: '2.0.0', backupPath: backupFile },
          '2.0.0',
          logger
        ).status
      ).toBe('monitoring');

      // Boot 2: hard crash (bootInProgress was true) -> earlyCrashes = 1, still monitoring
      const mod2 = await loadModule();
      expect(mod2.beginUpdateStabilityWindow({ type: 'none' }, '2.0.0', logger).status).toBe(
        'monitoring'
      );

      // Boot 3: second hard crash -> earlyCrashes = 2 >= CRASH_LOOP_THRESHOLD -> crash-loop
      const mod3 = await loadModule();
      const result = mod3.beginUpdateStabilityWindow({ type: 'none' }, '2.0.0', logger);
      expect(result).toEqual({
        status: 'crash-loop',
        crashLoopResult: {
          type: 'rollback',
          fromVersion: '1.0.9',
          toVersion: '2.0.0',
          backupPath: backupFile,
        },
      });

      expect(mod3.isVersionLocallyBlocked('2.0.0')).toBe(true);
      // Oldest entry (1.0.0) was evicted FIFO; newer entries and 2.0.0 remain (length 10)
      expect(mod3.isVersionLocallyBlocked('1.0.0')).toBe(false);
      expect(mod3.isVersionLocallyBlocked('1.0.1')).toBe(true);

      const stability = JSON.parse(
        fs.readFileSync(path.join(userDataDir, 'update-stability.json'), 'utf-8')
      );
      expect(stability.blockedVersions).toHaveLength(10);
      expect(stability.blockedVersions).toEqual([...existingBlocked.slice(1), '2.0.0']);
      expect(fs.existsSync(backupFile)).toBe(true);
      expect(fs.existsSync(logFile)).toBe(true);

      mod3._resetStabilityStateForTesting();
    });

    it('does NOT add rollback sentinel to blockedVersions on beginUpdateStabilityWindow (e.g. cancelled Windows UAC)', async () => {
      mockGetVersion.mockReturnValue('1.0.0');
      const {
        beginUpdateStabilityWindow,
        isVersionLocallyBlocked,
        _resetStabilityStateForTesting,
      } = await loadModule();
      const logger = createMockLogger();

      try {
        const result = beginUpdateStabilityWindow(
          { type: 'rollback', fromVersion: '1.0.0', toVersion: '2.0.0', backupPath: '' },
          '1.0.0',
          logger
        );
        expect(result).toEqual({ status: 'idle' });
        expect(isVersionLocallyBlocked('2.0.0')).toBe(false);
        expect(isVersionLocallyBlocked('1.0.0')).toBe(false);
      } finally {
        _resetStabilityStateForTesting();
      }
    });

    it('confirmUpdateStability() trips crash-loop blocklist and preserves backup, pending cache, and newer sentinel when earlyCrashes >= CRASH_LOOP_THRESHOLD', async () => {
      mockGetVersion.mockReturnValue('2.0.0');
      const homedirSpy = vi.spyOn(os, 'homedir').mockReturnValue(tmpDir);
      const backupFile = path.join(tmpDir, 'ConcordVoice.AppImage.backup');
      const logDir = path.join(tmpDir, 'logs');
      const newerSentinel = path.join(userDataDir, 'update-sentinel.json');

      const mod = await loadModule();
      const pendingDir = mod.resolvePendingUpdateCacheDir();
      const newerInstaller = path.join(pendingDir, 'ConcordVoice-2.1.0.exe');
      fs.mkdirSync(logDir, { recursive: true });
      fs.mkdirSync(pendingDir, { recursive: true });
      fs.writeFileSync(backupFile, 'appimage-backup');
      fs.writeFileSync(newerInstaller, 'newer-fixed-installer');

      const logger = createMockLogger();
      logger.getLogDir.mockReturnValue(logDir);

      try {
        expect(
          mod.beginUpdateStabilityWindow(
            { type: 'success', fromVersion: '1.0.0', toVersion: '2.0.0', backupPath: backupFile },
            '2.0.0',
            logger
          ).status
        ).toBe('monitoring');

        mod.recordEarlyCrash('renderer-gone', logger);
        mod.recordEarlyCrash('renderer-gone', logger);

        // Newer fixed release prepared during the 60s window
        fs.writeFileSync(
          newerSentinel,
          JSON.stringify({
            fromVersion: '2.0.0',
            toVersion: '2.1.0',
            backupPath: '',
            timestamp: Date.now(),
            platform: 'win32',
          })
        );

        await mod.confirmUpdateStability(logger);

        expect(mod.isVersionLocallyBlocked('2.0.0')).toBe(true);
        expect(fs.existsSync(backupFile)).toBe(true);
        expect(fs.existsSync(newerInstaller)).toBe(true);
        expect(fs.existsSync(newerSentinel)).toBe(true);
        const stability = JSON.parse(
          fs.readFileSync(path.join(userDataDir, 'update-stability.json'), 'utf-8')
        );
        expect(stability.confirmed).toBe(false);
        expect(stability.pendingFinalization).toBeNull();
      } finally {
        homedirSpy.mockRestore();
        mod._resetStabilityStateForTesting();
      }
    });

    it('confirmUpdateStability() preserves pending download cache and a newer update-sentinel.json', async () => {
      mockGetVersion.mockReturnValue('2.0.0');
      const homedirSpy = vi.spyOn(os, 'homedir').mockReturnValue(tmpDir);
      const backupFile = path.join(tmpDir, 'ConcordVoice.AppImage.backup');
      const logDir = path.join(tmpDir, 'logs');
      const newerSentinel = path.join(userDataDir, 'update-sentinel.json');

      const mod = await loadModule();
      const pendingDir = mod.resolvePendingUpdateCacheDir();
      const newerInstaller = path.join(pendingDir, 'ConcordVoice-2.1.0.exe');
      fs.mkdirSync(logDir, { recursive: true });
      fs.mkdirSync(pendingDir, { recursive: true });
      fs.writeFileSync(backupFile, 'appimage-backup');
      fs.writeFileSync(newerInstaller, 'newer-installer-bytes');

      const logger = createMockLogger();
      logger.getLogDir.mockReturnValue(logDir);

      try {
        expect(
          mod.beginUpdateStabilityWindow(
            { type: 'success', fromVersion: '1.0.0', toVersion: '2.0.0', backupPath: backupFile },
            '2.0.0',
            logger
          ).status
        ).toBe('monitoring');

        // Simulate a newer update downloaded and prepared during the 60s window
        fs.writeFileSync(
          newerSentinel,
          JSON.stringify({
            fromVersion: '2.0.0',
            toVersion: '2.1.0',
            backupPath: '',
            timestamp: Date.now(),
            platform: 'win32',
          })
        );

        await mod.confirmUpdateStability(logger);

        expect(fs.existsSync(backupFile)).toBe(true);
        expect(fs.existsSync(newerInstaller)).toBe(true);
        expect(fs.existsSync(newerSentinel)).toBe(true);
      } finally {
        homedirSpy.mockRestore();
        mod._resetStabilityStateForTesting();
      }
    });

    it('markStabilityGracefulQuit() is a no-op when stability monitoring is not active in-process (secondary instance)', async () => {
      mockGetVersion.mockReturnValue('2.0.0');
      const stateFile = path.join(userDataDir, 'update-stability.json');
      fs.writeFileSync(
        stateFile,
        JSON.stringify({
          pendingFinalization: { fromVersion: '1.0.0', toVersion: '2.0.0', backupPath: '' },
          earlyCrashes: 0,
          bootInProgress: true,
          confirmed: false,
          blockedVersions: [],
        })
      );

      const mod = await loadModule();
      try {
        // Without beginUpdateStabilityWindow() in this process, bootInProgress must stay true
        mod.markStabilityGracefulQuit();
        const after = JSON.parse(fs.readFileSync(stateFile, 'utf-8'));
        expect(after.bootInProgress).toBe(true);
      } finally {
        mod._resetStabilityStateForTesting();
      }
    });
  });

  describe('monotonic version floor', () => {
    it('advances highestInstalledVersion monotonically and never lowers it', async () => {
      const mod = await loadModule();
      try {
        expect(mod.recordInstalledVersion('0.6.2')).toBe('0.6.2');
        expect(mod.recordInstalledVersion('0.7.0-pilot.1')).toBe('0.7.0-pilot.1');
        expect(mod.recordInstalledVersion('0.6.1')).toBe('0.7.0-pilot.1');
        expect(mod.getHighestInstalledVersion()).toBe('0.7.0-pilot.1');
        expect(mod.getMonotonicVersionFloor('0.6.2')).toBe('0.7.0-pilot.1');
        expect(mod.getMonotonicVersionFloor('0.7.0')).toBe('0.7.0');
      } finally {
        mod._resetStabilityStateForTesting();
      }
    });
  });

  describe('sentinel serialization and handoff grace window', () => {
    it('records pid atomically in prepareForUpdate', async () => {
      const { prepareForUpdate } = await loadModule();
      const logger = createMockLogger();
      expect(await prepareForUpdate('1.0.0', '2.0.0', logger)).toBe(true);
      const sentinel = JSON.parse(
        fs.readFileSync(path.join(userDataDir, 'update-sentinel.json'), 'utf-8')
      );
      expect(sentinel.pid).toBe(process.pid);
    });

    it('returns in-progress and refuses concurrent prepare while lock is held by a live pid', async () => {
      const lockFile = path.join(userDataDir, 'update-sentinel.lock');
      fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, timestamp: Date.now() }));
      const sentinelFile = path.join(userDataDir, 'update-sentinel.json');
      fs.writeFileSync(
        sentinelFile,
        JSON.stringify({
          fromVersion: '1.0.0',
          toVersion: '2.0.0',
          backupPath: '',
          timestamp: Date.now(),
          platform: 'darwin',
          pid: process.pid,
        })
      );
      mockGetVersion.mockReturnValue('1.0.0');

      const { checkUpdateSentinel, prepareForUpdate } = await loadModule();
      const logger = createMockLogger();
      expect(checkUpdateSentinel(logger).type).toBe('in-progress');
      expect(fs.existsSync(sentinelFile)).toBe(true);
      expect(await prepareForUpdate('1.0.0', '2.0.0', logger)).toBe(false);
    });

    it('returns in-progress when sentinel owner is alive or within the 20s handoff grace window', async () => {
      mockGetVersion.mockReturnValue('1.0.0');
      const sentinelFile = path.join(userDataDir, 'update-sentinel.json');
      const { checkUpdateSentinel, INSTALL_HANDOFF_GRACE_MS } = await loadModule();
      const logger = createMockLogger();

      fs.writeFileSync(
        sentinelFile,
        JSON.stringify({
          fromVersion: '1.0.0',
          toVersion: '2.0.0',
          backupPath: '',
          timestamp: Date.now() - INSTALL_HANDOFF_GRACE_MS - 5_000,
          platform: 'darwin',
          pid: process.pid,
        })
      );
      expect(checkUpdateSentinel(logger).type).toBe('in-progress');

      fs.writeFileSync(
        sentinelFile,
        JSON.stringify({
          fromVersion: '1.0.0',
          toVersion: '2.0.0',
          backupPath: '',
          timestamp: Date.now() - 1_000,
          platform: 'darwin',
          pid: 999_999,
        })
      );
      expect(checkUpdateSentinel(logger).type).toBe('in-progress');

      fs.writeFileSync(
        sentinelFile,
        JSON.stringify({
          fromVersion: '1.0.0',
          toVersion: '2.0.0',
          backupPath: '',
          timestamp: Date.now() - INSTALL_HANDOFF_GRACE_MS - 5_000,
          platform: 'darwin',
          pid: 999_999,
        })
      );
      expect(checkUpdateSentinel(logger).type).toBe('rollback');
    });

    it('reclaims a stale lock owned by a dead process', async () => {
      const lockFile = path.join(userDataDir, 'update-sentinel.lock');
      fs.writeFileSync(lockFile, JSON.stringify({ pid: 999_999, timestamp: Date.now() - 60_000 }));
      const { prepareForUpdate } = await loadModule();
      const logger = createMockLogger();
      expect(await prepareForUpdate('1.0.0', '2.0.0', logger)).toBe(true);
      expect(fs.existsSync(lockFile)).toBe(false);
    });
  });

  describe('symlink containment on backup and log cleanup', () => {
    it('refuses a symlinked backupPath and skips symlinked log entries', async () => {
      const origPlatform = process.platform;
      const origAppImage = process.env.APPIMAGE;
      const appImageFile = path.join(tmpDir, 'sym.AppImage');
      const targetFile = path.join(tmpDir, 'target.txt');
      const backupLink = `${appImageFile}.backup`;
      const logDir = path.join(tmpDir, 'sym-logs');
      const logTarget = path.join(tmpDir, 'outside.log');
      const logLink = path.join(logDir, 'update-2026-01-01.log');

      fs.writeFileSync(appImageFile, 'appimage');
      fs.writeFileSync(targetFile, 'must survive');
      fs.symlinkSync(targetFile, backupLink);
      fs.mkdirSync(logDir, { recursive: true });
      fs.writeFileSync(logTarget, '');
      fs.symlinkSync(logTarget, logLink);

      Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
      process.env.APPIMAGE = appImageFile;

      try {
        const { finalizeUpdate } = await loadModule();
        const logger = createMockLogger();
        logger.getLogDir.mockReturnValue(logDir);
        await finalizeUpdate(logger, {
          type: 'success',
          fromVersion: '1.0.0',
          toVersion: '2.0.0',
          backupPath: backupLink,
        });
        expect(fs.existsSync(targetFile)).toBe(true);
        expect(fs.existsSync(logTarget)).toBe(true);
        expect(fs.lstatSync(logLink).isSymbolicLink()).toBe(true);
      } finally {
        Object.defineProperty(process, 'platform', { value: origPlatform, configurable: true });
        if (origAppImage === undefined) delete process.env.APPIMAGE;
        else process.env.APPIMAGE = origAppImage;
      }
    });
  });
});
