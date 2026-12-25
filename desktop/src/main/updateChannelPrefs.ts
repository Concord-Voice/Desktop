import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { isUpdateChannel, type UpdateChannel } from '../shared/updateChannel';

let latchedLaunchChannel: UpdateChannel | null = null;

/** Resolve lazily so pinUserDataPath and migrateUserData() complete first. */
export function getUpdatePrefsPath(): string {
  return path.join(app.getPath('userData'), 'update-prefs.json');
}

function logErrno(
  logError: ((msg: string) => void) | undefined,
  prefix: string,
  err: unknown
): void {
  const code = (err as NodeJS.ErrnoException | undefined)?.code ?? 'unknown';
  const msg = `${prefix} (${code})`;
  if (logError) logError(msg);
  // eslint-disable-next-line no-restricted-syntax -- fixed prefix + errno code only; no raw Error or path
  else console.error('[updater]', msg);
}

function logPrefWarning(logError: ((msg: string) => void) | undefined, msg: string): void {
  if (logError) logError(msg);
  else console.warn(`[updater] ${msg}`);
}

function parsePersistedChannel(raw: string, logError?: (msg: string) => void): UpdateChannel {
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    logPrefWarning(logError, 'Invalid update-prefs.json root shape; defaulting to stable.');
    return 'stable';
  }

  const record = parsed as Record<string, unknown>;
  if (!('channel' in record)) {
    // Legacy { allowPrerelease: boolean } or empty object -> migrate to 'stable'.
    return 'stable';
  }

  if (isUpdateChannel(record.channel)) {
    return record.channel;
  }

  logPrefWarning(logError, 'Unknown update channel in update-prefs.json; defaulting to stable.');
  return 'stable';
}

function handleReadChannelError(
  err: unknown,
  prefsPath: string,
  logError?: (msg: string) => void
): void {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  if (code === 'ENOENT') {
    return;
  }
  if (err instanceof SyntaxError) {
    const corruptPath = `${prefsPath}.corrupt.${Date.now()}`;
    try {
      fs.renameSync(prefsPath, corruptPath);
      const msg = 'Corrupt update-prefs.json; moved aside and reset to stable.';
      if (logError) logError(msg);
      // eslint-disable-next-line no-restricted-syntax -- fixed literal message only
      else console.error('[updater]', msg);
    } catch (renameErr) {
      logErrno(logError, 'Corrupt update-prefs.json; rename failed', renameErr);
    }
    return;
  }
  logErrno(logError, 'Failed to read update-prefs.json', err);
}

/**
 * Read the persisted update channel preference.
 * Migration matrix (#95):
 * - Missing file (ENOENT) -> 'stable'
 * - Legacy { allowPrerelease: true|false } without channel -> 'stable'
 * - Valid { channel: 'stable'|'prerelease'|'pilot' } -> that channel
 * - Valid JSON non-object or invalid channel value -> 'stable' (warn, do not rename)
 * - Corrupt JSON (SyntaxError) -> rename aside to .corrupt.<ts>, return 'stable'
 * - Other FS errors -> log errno code only, return 'stable'
 */
export function readUpdateChannelPref(logError?: (msg: string) => void): UpdateChannel {
  const prefsPath = getUpdatePrefsPath();
  try {
    const raw = fs.readFileSync(prefsPath, 'utf-8');
    return parsePersistedChannel(raw, logError);
  } catch (err) {
    handleReadChannelError(err, prefsPath, logError);
    return 'stable';
  }
}

export interface UpdatePrefsFile {
  channel: UpdateChannel;
  autoUpdate?: boolean;
}

function readExistingAutoUpdateSilent(prefsPath: string): boolean {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(prefsPath, 'utf-8'));
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>;
      if (typeof record.autoUpdate === 'boolean') return record.autoUpdate;
    }
  } catch {
    // Missing or unreadable — default to true.
  }
  return true;
}

function readExistingChannelSilent(prefsPath: string): UpdateChannel {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(prefsPath, 'utf-8'));
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>;
      if (isUpdateChannel(record.channel)) return record.channel;
    }
  } catch {
    // Missing or unreadable — default to stable.
  }
  return 'stable';
}

function writeUpdatePrefsAtomic(
  prefs: UpdatePrefsFile,
  logError?: (msg: string) => void
): boolean {
  const prefsPath = getUpdatePrefsPath();
  const tmpPath = `${prefsPath}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(prefsPath), { recursive: true });
    fs.writeFileSync(tmpPath, JSON.stringify(prefs), 'utf-8');
    fs.renameSync(tmpPath, prefsPath);
    return true;
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Best-effort cleanup of temp file.
    }
    logErrno(logError, 'Failed to write update-prefs.json', err);
    return false;
  }
}

/**
 * Read the persisted startup auto-update preference.
 * Defaults to `true` when missing, legacy, non-boolean, or corrupt.
 */
export function readAutoUpdatePref(logError?: (msg: string) => void): boolean {
  const prefsPath = getUpdatePrefsPath();
  try {
    const raw = fs.readFileSync(prefsPath, 'utf-8');
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return true;
    }
    const record = parsed as Record<string, unknown>;
    return typeof record.autoUpdate === 'boolean' ? record.autoUpdate : true;
  } catch (err) {
    handleReadChannelError(err, prefsPath, logError);
    return true;
  }
}

/** Atomically persist { channel, autoUpdate } preserving the existing channel. */
export function writeAutoUpdatePref(
  enabled: boolean,
  logError?: (msg: string) => void
): boolean {
  if (typeof enabled !== 'boolean') {
    return false;
  }
  const channel = readExistingChannelSilent(getUpdatePrefsPath());
  return writeUpdatePrefsAtomic({ channel, autoUpdate: enabled }, logError);
}

/** Atomically persist { channel, autoUpdate } to <userData>/update-prefs.json, preserving autoUpdate. */
export function writeUpdateChannelPref(
  channel: UpdateChannel,
  logError?: (msg: string) => void
): boolean {
  if (!isUpdateChannel(channel)) {
    return false;
  }
  const autoUpdate = readExistingAutoUpdateSilent(getUpdatePrefsPath());
  return writeUpdatePrefsAtomic({ channel, autoUpdate }, logError);
}

/**
 * Latch the immutable launch update channel once at startup.
 * Subsequent calls return the latched value without re-reading disk.
 */
export function initLaunchUpdateChannel(logError?: (msg: string) => void): UpdateChannel {
  latchedLaunchChannel ??= readUpdateChannelPref(logError);
  return latchedLaunchChannel;
}

/** Return the immutable launch update channel (lazily initializes once if needed). */
export function getLaunchUpdateChannel(logError?: (msg: string) => void): UpdateChannel {
  return initLaunchUpdateChannel(logError);
}

/** Test-only reset for the latched launch channel. */
export function _resetUpdateChannelPrefsForTesting(): void {
  latchedLaunchChannel = null;
}
