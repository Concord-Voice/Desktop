// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mockGetPath = vi.hoisted(() => vi.fn());

vi.mock('electron', () => ({
  app: {
    getPath: mockGetPath,
  },
}));

import {
  _resetUpdateChannelPrefsForTesting,
  getLaunchUpdateChannel,
  getUpdatePrefsPath,
  initLaunchUpdateChannel,
  readAutoUpdatePref,
  readUpdateChannelPref,
  writeAutoUpdatePref,
  writeUpdateChannelPref,
} from '../../../src/main/updateChannelPrefs';
import type { UpdateChannel } from '../../../src/shared/updateChannel';

describe('updateChannelPrefs', () => {
  let tmpDir: string;
  let userDataDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'updateChannelPrefs-test-'));
    userDataDir = path.join(tmpDir, 'userData');
    fs.mkdirSync(userDataDir, { recursive: true });
    mockGetPath.mockReset().mockReturnValue(userDataDir);
    _resetUpdateChannelPrefsForTesting();
  });

  afterEach(() => {
    _resetUpdateChannelPrefsForTesting();
    vi.restoreAllMocks();
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // best effort
    }
  });

  function prefsFilePath(): string {
    return path.join(userDataDir, 'update-prefs.json');
  }

  describe('readUpdateChannelPref', () => {
    it('returns "stable" on ENOENT without logging', () => {
      const logError = vi.fn();
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      expect(readUpdateChannelPref(logError)).toBe('stable');
      expect(logError).not.toHaveBeenCalled();
      expect(warnSpy).not.toHaveBeenCalled();
      expect(errSpy).not.toHaveBeenCalled();
    });

    it.each([
      ['legacy allowPrerelease: true', { allowPrerelease: true }],
      ['legacy allowPrerelease: false', { allowPrerelease: false }],
      ['empty object', {}],
    ])('migrates %s to "stable" without warning or renaming', (_label, payload) => {
      fs.writeFileSync(prefsFilePath(), JSON.stringify(payload), 'utf-8');
      const logError = vi.fn();
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      expect(readUpdateChannelPref(logError)).toBe('stable');
      expect(logError).not.toHaveBeenCalled();
      expect(warnSpy).not.toHaveBeenCalled();
      expect(fs.existsSync(prefsFilePath())).toBe(true);
      expect(fs.readdirSync(userDataDir)).toEqual(['update-prefs.json']);
    });

    it.each(['stable', 'prerelease', 'pilot'] as const)(
      'reads valid { channel: %j }',
      (channel) => {
        fs.writeFileSync(prefsFilePath(), JSON.stringify({ channel }), 'utf-8');
        const logError = vi.fn();

        expect(readUpdateChannelPref(logError)).toBe(channel);
        expect(logError).not.toHaveBeenCalled();
      }
    );

    it.each([
      ['JSON array', '[]'],
      ['JSON null', 'null'],
      ['JSON string', '"pilot"'],
      ['JSON number', '42'],
      ['JSON boolean', 'true'],
      ['unknown channel string', JSON.stringify({ channel: 'beta' })],
      ['non-string channel', JSON.stringify({ channel: 123 })],
      ['null channel', JSON.stringify({ channel: null })],
    ])(
      'warns, does NOT rename, and returns "stable" for valid JSON with invalid shape/channel (%s)',
      (_label, raw) => {
        fs.writeFileSync(prefsFilePath(), raw, 'utf-8');
        const logError = vi.fn();

        expect(readUpdateChannelPref(logError)).toBe('stable');
        expect(logError).toHaveBeenCalledOnce();
        expect(logError.mock.calls[0]?.[0]).toMatch(
          /Invalid update-prefs\.json|Unknown update channel/
        );
        expect(fs.existsSync(prefsFilePath())).toBe(true);
        expect(fs.readdirSync(userDataDir)).toEqual(['update-prefs.json']);
      }
    );

    it('falls back to console.warn when valid JSON has invalid shape and no logError callback is given', () => {
      fs.writeFileSync(prefsFilePath(), JSON.stringify({ channel: 'invalid' }), 'utf-8');
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      expect(readUpdateChannelPref()).toBe('stable');
      expect(warnSpy).toHaveBeenCalledWith(
        '[updater] Unknown update channel in update-prefs.json; defaulting to stable.'
      );
    });

    it('renames corrupt JSON (SyntaxError) to .corrupt.<ts>, logs fixed message without path leak, and returns "stable"', () => {
      fs.writeFileSync(prefsFilePath(), 'not-json{{{', 'utf-8');
      const logError = vi.fn();

      expect(readUpdateChannelPref(logError)).toBe('stable');

      expect(logError).toHaveBeenCalledWith(
        'Corrupt update-prefs.json; moved aside and reset to stable.'
      );
      expect(JSON.stringify(logError.mock.calls)).not.toContain(tmpDir);
      expect(fs.existsSync(prefsFilePath())).toBe(false);
      const files = fs.readdirSync(userDataDir);
      expect(files).toHaveLength(1);
      expect(files[0]).toMatch(/^update-prefs\.json\.corrupt\.\d+$/);
      expect(fs.readFileSync(path.join(userDataDir, files[0]!), 'utf-8')).toBe('not-json{{{');
    });

    it('logs errno code only (no path leak) when EACCES occurs on read', () => {
      const target = prefsFilePath();
      fs.writeFileSync(target, JSON.stringify({ channel: 'pilot' }), 'utf-8');
      vi.spyOn(fs, 'readFileSync').mockImplementationOnce(() => {
        throw Object.assign(new Error(`EACCES: permission denied, open '${target}'`), {
          code: 'EACCES',
        });
      });
      const logError = vi.fn();

      expect(readUpdateChannelPref(logError)).toBe('stable');

      expect(logError).toHaveBeenCalledWith('Failed to read update-prefs.json (EACCES)');
      const logged = JSON.stringify(logError.mock.calls);
      expect(logged).not.toContain(tmpDir);
      expect(logged).not.toContain(userDataDir);
      expect(logged).not.toContain('permission denied');
    });

    it('logs errno code only via console.error when EACCES occurs without logError callback', () => {
      const target = prefsFilePath();
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.spyOn(fs, 'readFileSync').mockImplementationOnce(() => {
        throw Object.assign(new Error(`EACCES: permission denied, open '${target}'`), {
          code: 'EACCES',
        });
      });

      expect(readUpdateChannelPref()).toBe('stable');

      expect(errSpy).toHaveBeenCalledWith('[updater]', 'Failed to read update-prefs.json (EACCES)');
      const logged = JSON.stringify(errSpy.mock.calls);
      expect(logged).not.toContain(tmpDir);
    });
  });

  describe('writeUpdateChannelPref', () => {
    it.each(['stable', 'prerelease', 'pilot'] as const)(
      'atomically writes { channel: %j } and round-trips through readUpdateChannelPref',
      (channel) => {
        const logError = vi.fn();
        expect(writeUpdateChannelPref(channel, logError)).toBe(true);
        expect(logError).not.toHaveBeenCalled();

        const raw = fs.readFileSync(getUpdatePrefsPath(), 'utf-8');
        expect(JSON.parse(raw)).toEqual({ channel, autoUpdate: true });
        expect(readUpdateChannelPref(logError)).toBe(channel);
        expect(fs.readdirSync(userDataDir)).toEqual(['update-prefs.json']);
      }
    );

    it('cleans up .tmp file on rename failure, logs errno code only, and returns false', () => {
      const logError = vi.fn();
      vi.spyOn(fs, 'renameSync').mockImplementationOnce((from, to) => {
        throw Object.assign(
          new Error(`EXDEV: cross-device link '${String(from)}' -> '${String(to)}'`),
          {
            code: 'EXDEV',
          }
        );
      });

      expect(writeUpdateChannelPref('prerelease', logError)).toBe(false);

      expect(logError).toHaveBeenCalledWith('Failed to write update-prefs.json (EXDEV)');
      expect(JSON.stringify(logError.mock.calls)).not.toContain(tmpDir);
      expect(fs.readdirSync(userDataDir)).toEqual([]);
    });

    it('rejects invalid channels without touching disk', () => {
      const logError = vi.fn();
      expect(writeUpdateChannelPref('nightly' as UpdateChannel, logError)).toBe(false);
      expect(logError).not.toHaveBeenCalled();
      expect(fs.readdirSync(userDataDir)).toEqual([]);
    });
  });

  describe('initLaunchUpdateChannel & _resetUpdateChannelPrefsForTesting', () => {
    it('latches the initial launch channel immutably across subsequent writes and resets only via _resetUpdateChannelPrefsForTesting', () => {
      fs.writeFileSync(prefsFilePath(), JSON.stringify({ channel: 'stable' }), 'utf-8');

      expect(initLaunchUpdateChannel()).toBe('stable');
      expect(getLaunchUpdateChannel()).toBe('stable');

      // Writing a new channel updates disk, but launchChannel stays latched.
      expect(writeUpdateChannelPref('prerelease')).toBe(true);
      expect(readUpdateChannelPref()).toBe('prerelease');
      expect(initLaunchUpdateChannel()).toBe('stable');
      expect(getLaunchUpdateChannel()).toBe('stable');

      // Reset clears the latch so the next init reads the newly persisted channel.
      _resetUpdateChannelPrefsForTesting();
      expect(initLaunchUpdateChannel()).toBe('prerelease');
      expect(getLaunchUpdateChannel()).toBe('prerelease');
    });
  });

  describe('readAutoUpdatePref & writeAutoUpdatePref', () => {
    it('defaults autoUpdate to true when missing, legacy, non-boolean, or corrupt', () => {
      expect(readAutoUpdatePref()).toBe(true);
      fs.writeFileSync(prefsFilePath(), JSON.stringify({ allowPrerelease: false }), 'utf-8');
      expect(readAutoUpdatePref()).toBe(true);
      fs.writeFileSync(
        prefsFilePath(),
        JSON.stringify({ channel: 'stable', autoUpdate: 'no' }),
        'utf-8'
      );
      expect(readAutoUpdatePref()).toBe(true);
      fs.writeFileSync(prefsFilePath(), '[]', 'utf-8');
      expect(readAutoUpdatePref()).toBe(true);
      fs.writeFileSync(prefsFilePath(), '{bad json', 'utf-8');
      expect(readAutoUpdatePref()).toBe(true);
    });

    it('preserves autoUpdate when switching channels and preserves channel when toggling autoUpdate', () => {
      expect(writeUpdateChannelPref('stable')).toBe(true);
      expect(writeAutoUpdatePref(false)).toBe(true);
      expect(readAutoUpdatePref()).toBe(false);

      expect(writeUpdateChannelPref('prerelease')).toBe(true);
      expect(readUpdateChannelPref()).toBe('prerelease');
      expect(readAutoUpdatePref()).toBe(false);

      expect(writeUpdateChannelPref('pilot')).toBe(true);
      expect(readUpdateChannelPref()).toBe('pilot');
      expect(readAutoUpdatePref()).toBe(false);

      expect(writeUpdateChannelPref('stable')).toBe(true);
      expect(readUpdateChannelPref()).toBe('stable');
      expect(readAutoUpdatePref()).toBe(false);

      expect(writeAutoUpdatePref(true)).toBe(true);
      expect(readUpdateChannelPref()).toBe('stable');
      expect(readAutoUpdatePref()).toBe(true);
    });

    it('rejects non-boolean writeAutoUpdatePref without touching disk', () => {
      expect(writeAutoUpdatePref('false' as unknown as boolean)).toBe(false);
      expect(fs.readdirSync(userDataDir)).toEqual([]);
    });
  });
});
