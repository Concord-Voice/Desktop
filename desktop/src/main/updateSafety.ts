import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { UPDATER_CACHE_DIR_NAME } from '../shared/updaterCache';
import { maxUpdateVersion, parseUpdateVersion } from '../shared/updateVersion';
import { app } from 'electron';
import type { UpdateLogger } from './updateLogger';

// ─── Types ───────────────────────────────────────────────────────────────

export interface UpdateSentinel {
  fromVersion: string;
  toVersion: string;
  backupPath: string; // empty string if no backup (macOS/Windows)
  timestamp: number; // ms since epoch
  platform: string; // 'win32' | 'darwin' | 'linux'
  pid?: number;
}

export type SentinelResultType =
  'none' | 'success' | 'rollback' | 'stale' | 'unknown' | 'in-progress';

export interface SentinelResult {
  type: SentinelResultType;
  fromVersion?: string;
  toVersion?: string;
  backupPath?: string;
}

interface CleanupManifest {
  backupPath: string;
  cacheDirPath?: string; // Legacy metadata only; never a deletion target.
  logDir: string;
  timestamp: number;
}

// ─── Constants ───────────────────────────────────────────────────────────

const SENTINEL_FILENAME = 'update-sentinel.json';
const SENTINEL_LOCK_FILENAME = 'update-sentinel.lock';
const CLEANUP_FILENAME = 'update-cleanup.json';
const STABILITY_FILENAME = 'update-stability.json';
/** Sentinel older than 1 hour is considered stale (update likely crashed). */
const STALE_THRESHOLD_MS = 60 * 60 * 1000;
/** Lock file older than 30 seconds is considered stale even if PID reuse occurred. */
const SENTINEL_LOCK_STALE_MS = 30_000;
/** Grace window after the preparing process exits while the OS installer runs. */
export const INSTALL_HANDOFF_GRACE_MS = 20_000;
/** Post-update runtime stability window before deleting sentinel/backup (#45). */
export const STABILITY_WINDOW_MS = 60_000;
/** Early crashes within the stability window before tripping local blocklist (#45). */
export const CRASH_LOOP_THRESHOLD = 2;
/** Maximum number of locally blocked versions retained in update-stability.json. */
export const MAX_BLOCKED_VERSIONS = 10;

export interface PendingFinalization {
  fromVersion: string;
  toVersion: string;
  backupPath: string;
}

export interface UpdateStabilityState {
  pendingFinalization: PendingFinalization | null;
  earlyCrashes: number;
  bootInProgress: boolean;
  confirmed: boolean;
  blockedVersions: string[];
  highestInstalledVersion?: string;
}

export type StabilityWindowResult =
  | { status: 'idle' }
  | { status: 'monitoring'; pendingFinalization: PendingFinalization }
  | { status: 'crash-loop'; crashLoopResult: SentinelResult };

let stabilityTimer: ReturnType<typeof setTimeout> | null = null;
let stabilityMonitoringActive = false;
let cachedBlockedVersions: string[] | null = null;
let cachedBlockedDir: string | null = null;
let cachedHighestVersion: string | null = null;
let cachedHighestDir: string | null = null;

// ─── Helpers ─────────────────────────────────────────────────────────────

function sentinelPath(): string {
  return path.join(app.getPath('userData'), SENTINEL_FILENAME);
}

function sentinelLockPath(): string {
  return path.join(app.getPath('userData'), SENTINEL_LOCK_FILENAME);
}

function cleanupPath(): string {
  return path.join(app.getPath('userData'), CLEANUP_FILENAME);
}

function stabilityPath(): string {
  return path.join(app.getPath('userData'), STABILITY_FILENAME);
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { encoding: 'utf-8', mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
}

function defaultStabilityState(): UpdateStabilityState {
  return {
    pendingFinalization: null,
    earlyCrashes: 0,
    bootInProgress: false,
    confirmed: false,
    blockedVersions: [],
  };
}

function readStabilityState(): UpdateStabilityState {
  const parsed = safeReadJson<Partial<UpdateStabilityState>>(stabilityPath());
  if (!parsed) return defaultStabilityState();
  const pf = parsed.pendingFinalization;
  const pendingFinalization =
    pf &&
    typeof pf.fromVersion === 'string' &&
    typeof pf.toVersion === 'string' &&
    typeof pf.backupPath === 'string'
      ? { fromVersion: pf.fromVersion, toVersion: pf.toVersion, backupPath: pf.backupPath }
      : null;
  const blockedVersions = Array.isArray(parsed.blockedVersions)
    ? parsed.blockedVersions
        .filter((v): v is string => typeof v === 'string' && v.length > 0)
        .slice(-MAX_BLOCKED_VERSIONS)
    : [];
  const highestInstalledVersion = parseUpdateVersion(parsed.highestInstalledVersion)?.raw;
  return {
    pendingFinalization,
    earlyCrashes:
      typeof parsed.earlyCrashes === 'number' &&
      Number.isInteger(parsed.earlyCrashes) &&
      parsed.earlyCrashes >= 0
        ? parsed.earlyCrashes
        : 0,
    bootInProgress: parsed.bootInProgress === true,
    confirmed: parsed.confirmed === true,
    blockedVersions,
    ...(highestInstalledVersion ? { highestInstalledVersion } : {}),
  };
}

function writeStabilityState(state: UpdateStabilityState): void {
  const bounded: UpdateStabilityState = {
    ...state,
    blockedVersions: state.blockedVersions.slice(-MAX_BLOCKED_VERSIONS),
  };
  writeJsonAtomic(stabilityPath(), bounded);
  const userDataDir = app.getPath('userData');
  cachedBlockedVersions = bounded.blockedVersions;
  cachedBlockedDir = userDataDir;
  cachedHighestVersion = bounded.highestInstalledVersion ?? null;
  cachedHighestDir = userDataDir;
}

function appendBlockedVersion(existing: string[], version: string): string[] {
  const deduped = existing.filter((v) => v !== version);
  deduped.push(version);
  return deduped.slice(-MAX_BLOCKED_VERSIONS);
}

function safeUnlink(filePath: string): boolean {
  try {
    fs.unlinkSync(filePath);
    return true;
  } catch {
    return false; // File may not exist or be locked
  }
}

function safeReadJson<T>(filePath: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf-8')) as T;
  } catch {
    return null;
  }
}

function isProcessAlive(pid: unknown): boolean {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function isSentinelLockStale(lockFile: string): boolean {
  const parsed = safeReadJson<{ pid?: unknown; timestamp?: unknown }>(lockFile);
  if (parsed) {
    if (!isProcessAlive(parsed.pid)) return true;
    if (
      typeof parsed.timestamp === 'number' &&
      Date.now() - parsed.timestamp > SENTINEL_LOCK_STALE_MS
    ) {
      return true;
    }
    return false;
  }
  try {
    return Date.now() - fs.statSync(lockFile).mtimeMs > SENTINEL_LOCK_STALE_MS;
  } catch {
    return true;
  }
}

function cleanupFailedLockFd(fd: number | null, lockFile: string): void {
  if (fd === null) return;
  try {
    fs.closeSync(fd);
  } catch {
    // Best effort
  }
  safeUnlink(lockFile);
}

function acquireSentinelLockFd(lockFile: string): { token: string } | 'busy' | Error {
  const flags = fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const token = randomUUID();
    let fd: number | null = null;
    try {
      fs.mkdirSync(path.dirname(lockFile), { recursive: true });
      fd = fs.openSync(lockFile, flags, 0o600);
      fs.writeFileSync(
        fd,
        JSON.stringify({ pid: process.pid, timestamp: Date.now(), token }),
        'utf-8'
      );
      fs.closeSync(fd);
      fd = null;
      return { token };
    } catch (err) {
      cleanupFailedLockFd(fd, lockFile);
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') return err as Error;
      if (attempt === 0 && isSentinelLockStale(lockFile)) {
        safeUnlink(lockFile);
        continue;
      }
      return 'busy';
    }
  }
  return 'busy';
}

function releaseSentinelLock(lockFile: string, token: string): void {
  const parsed = safeReadJson<{ token?: unknown }>(lockFile);
  if (parsed?.token === token) {
    safeUnlink(lockFile);
  }
}

function withSentinelLock<T>(
  fn: () => T
): { status: 'ok'; value: T } | { status: 'busy' } | { status: 'error'; error: Error } {
  const lockFile = sentinelLockPath();
  const acquired = acquireSentinelLockFd(lockFile);
  if (acquired === 'busy') return { status: 'busy' };
  if (acquired instanceof Error) return { status: 'error', error: acquired };
  try {
    return { status: 'ok', value: fn() };
  } finally {
    releaseSentinelLock(lockFile, acquired.token);
  }
}

/**
 * Determine if a log file is trivial (empty or contains only the routine
 * "Application quitting" message). All other content — including short
 * update audit logs like "Update available" or "Downloaded" — is preserved
 * for troubleshooting (#383).
 */
function isLogFileTrivial(filePath: string): boolean {
  try {
    const content = fs.readFileSync(filePath, 'utf-8').trim();
    if (content.length === 0) return true;

    // Only prune if every line is a known routine message
    const lines = content.split('\n');
    return lines.every((line) => line.includes('Application quitting'));
  } catch {
    return false; // Can't read → don't delete
  }
}

/** Match electron-updater 6.8.9's platform cache root, independent of userData. */
export function resolvePendingUpdateCacheDir(
  platform: NodeJS.Platform = process.platform,
  home: string = os.homedir(),
  env: NodeJS.ProcessEnv = process.env
): string {
  let root: string;
  if (platform === 'win32') root = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  else if (platform === 'darwin') root = path.join(home, 'Library', 'Caches');
  else root = env.XDG_CACHE_HOME || path.join(home, '.cache');
  return path.join(root, UPDATER_CACHE_DIR_NAME, 'pending');
}

/** lstat both app-specific boundaries so a redirected parent cannot widen deletion. */
function inspectPendingBoundaries(
  pending: string,
  logger: UpdateLogger
): 'safe' | 'absent' | 'failed' {
  try {
    for (const directory of [path.dirname(pending), pending]) {
      const stat = fs.lstatSync(directory);
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        logger.warn('Pending update cache cleanup failed: unsafe cache directory');
        return 'failed';
      }
    }
    return 'safe';
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      logger.info('Pending update cache absent; nothing to purge');
      return 'absent';
    }
    logger.warn('Pending update cache cleanup failed: directory inspection unavailable');
    return 'failed';
  }
}

/** Remove one pending entry without following symlinks. Returns false on failure. */
function removePendingEntry(child: string, logger: UpdateLogger): boolean {
  try {
    const stat = fs.lstatSync(child);
    if (stat.isDirectory() && !stat.isSymbolicLink()) {
      fs.rmSync(child, { recursive: true, force: true });
    } else {
      fs.unlinkSync(child);
    }
    return true;
  } catch {
    logger.warn('Pending update cache cleanup failed: could not remove an entry');
    return false;
  }
}

/** Only pending download bytes are disposable; cache siblings belong to the updater. */
export function purgePendingUpdateCache(logger: UpdateLogger): 'absent' | 'purged' | 'failed' {
  const pending = resolvePendingUpdateCacheDir();
  if (!path.isAbsolute(pending)) {
    logger.warn('Pending update cache cleanup failed: non-absolute cache root');
    return 'failed';
  }
  const boundaries = inspectPendingBoundaries(pending, logger);
  if (boundaries !== 'safe') return boundaries;

  let failed = false;
  try {
    for (const entry of fs.readdirSync(pending)) {
      if (!removePendingEntry(path.join(pending, entry), logger)) failed = true;
    }
  } catch {
    failed = true;
    logger.warn('Pending update cache cleanup failed: could not read entries');
  }
  if (failed) return 'failed';
  logger.info('Purged pending update cache');
  return 'purged';
}

/** A stale install continuation may remove its sentinel, but not its successor's bytes. */
export function discardPreparedUpdate(logger: UpdateLogger, purgePending = true): void {
  const sentinel = sentinelPath();
  if (!safeUnlink(sentinel) && fs.existsSync(sentinel)) {
    logger.warn('Could not remove aborted update sentinel');
  }
  if (purgePending) {
    purgePendingUpdateCache(logger);
    purgeUpdaterMetadata(logger);
  }
}

/** Remove stale electron-updater metadata files from userData. */
function purgeUpdaterMetadata(logger: UpdateLogger): void {
  const userData = app.getPath('userData');
  try {
    const entries = fs.readdirSync(userData);
    for (const entry of entries) {
      if (entry.startsWith('pending-update-') || entry === 'update-info.json') {
        const fullPath = path.join(userData, entry);
        if (safeUnlink(fullPath)) {
          logger.info(`Removed stale metadata: ${entry}`);
        }
      }
    }
  } catch {
    // Best effort
  }
}

// ─── Public API ──────────────────────────────────────────────────────────

function evaluateSentinel(logger: UpdateLogger): SentinelResult {
  const sPath = sentinelPath();

  const sentinel = safeReadJson<UpdateSentinel>(sPath);
  if (!sentinel) {
    // No sentinel or corrupted JSON
    if (fs.existsSync(sPath)) {
      // File exists but couldn't parse → corrupted
      logger.error('Corrupted update sentinel file, removing');
      safeUnlink(sPath);
    }
    return { type: 'none' };
  }

  const currentVersion = app.getVersion();

  // Stale sentinel (>1h old) → cleanup regardless
  if (Date.now() - sentinel.timestamp > STALE_THRESHOLD_MS) {
    logger.warn(
      `Stale update sentinel found (>1h old): v${sentinel.fromVersion} → v${sentinel.toVersion}`
    );
    safeUnlink(sPath);
    return {
      type: 'stale',
      fromVersion: sentinel.fromVersion,
      toVersion: sentinel.toVersion,
      backupPath: sentinel.backupPath,
    };
  }

  if (currentVersion === sentinel.toVersion) {
    // New version launched successfully
    return {
      type: 'success',
      fromVersion: sentinel.fromVersion,
      toVersion: sentinel.toVersion,
      backupPath: sentinel.backupPath,
    };
  }

  if (currentVersion === sentinel.fromVersion) {
    if (typeof sentinel.pid === 'number') {
      const ownerAlive = isProcessAlive(sentinel.pid);
      const ageMs = Date.now() - sentinel.timestamp;
      const withinGrace = ageMs >= 0 && ageMs < INSTALL_HANDOFF_GRACE_MS;
      if (ownerAlive || withinGrace) {
        logger.info(
          `Update install still in progress: v${sentinel.fromVersion} → v${sentinel.toVersion}`
        );
        return {
          type: 'in-progress',
          fromVersion: sentinel.fromVersion,
          toVersion: sentinel.toVersion,
          backupPath: sentinel.backupPath,
        };
      }
    }
    // Old version is still running past handoff grace → update failed
    return {
      type: 'rollback',
      fromVersion: sentinel.fromVersion,
      toVersion: sentinel.toVersion,
      backupPath: sentinel.backupPath,
    };
  }

  // Unexpected version
  logger.warn(
    `Unexpected version v${currentVersion} with sentinel v${sentinel.fromVersion} → v${sentinel.toVersion}`
  );
  safeUnlink(sPath);
  return {
    type: 'unknown',
    fromVersion: sentinel.fromVersion,
    toVersion: sentinel.toVersion,
  };
}

/**
 * Check for an update sentinel file on startup.
 * Serialized by an atomic lock file so concurrent launches do not misclassify
 * an active installer handoff as a failed rollback.
 */
export function checkUpdateSentinel(logger: UpdateLogger): SentinelResult {
  const locked = withSentinelLock(() => evaluateSentinel(logger));
  if (locked.status === 'busy') {
    logger.info('Update sentinel lock is held by another process; treating update as in-progress');
    return { type: 'in-progress' };
  }
  if (locked.status === 'error') {
    logger.warn(`Failed to acquire update sentinel lock: ${locked.error.message}`);
    return { type: 'none' };
  }
  return locked.value;
}

/**
 * Prepare for an update: create platform-specific backup and write sentinel.
 * Returns true if preparation succeeded and it's safe to call quitAndInstall().
 */
export async function prepareForUpdate(
  fromVersion: string,
  toVersion: string,
  logger: UpdateLogger
): Promise<boolean> {
  let backupPath = '';

  // Linux AppImage: back up the current binary
  if (process.platform === 'linux' && process.env.APPIMAGE) {
    const appImagePath = process.env.APPIMAGE;
    backupPath = `${appImagePath}.backup`;

    logger.info(`Backing up AppImage: ${appImagePath} → ${backupPath}`);
    try {
      fs.copyFileSync(appImagePath, backupPath);
    } catch (err) {
      logger.error(`Failed to back up AppImage: ${(err as Error).message}`);
      return false;
    }
  }

  // Write sentinel file atomically under the cross-process lock
  const sentinel: UpdateSentinel = {
    fromVersion,
    toVersion,
    backupPath,
    timestamp: Date.now(),
    platform: process.platform,
    pid: process.pid,
  };

  try {
    const locked = withSentinelLock(() => {
      writeJsonAtomic(sentinelPath(), sentinel);
    });
    if (locked.status === 'busy') {
      logger.error(
        'Failed to write update sentinel: update sentinel lock is held by another process'
      );
      if (backupPath) safeUnlink(backupPath);
      return false;
    }
    if (locked.status === 'error') {
      throw locked.error;
    }
    logger.info(
      `Update sentinel written: v${fromVersion} → v${toVersion} (backup: ${backupPath || 'none'})`
    );
    return true;
  } catch (err) {
    logger.error(`Failed to write update sentinel: ${(err as Error).message}`);
    // Clean up backup if sentinel write failed
    if (backupPath) safeUnlink(backupPath);
    return false;
  }
}

/**
 * Finalize a successful update: thorough cleanup of all update artifacts.
 * Called when the new version launches and the sentinel confirms success.
 */
export async function finalizeUpdate(
  logger: UpdateLogger,
  sentinel: SentinelResult,
  options?: { purgePendingCache?: boolean; removeSentinel?: boolean; removeBackup?: boolean }
): Promise<void> {
  const purgePendingCache = options?.purgePendingCache ?? true;
  const removeSentinel = options?.removeSentinel ?? true;
  const removeBackup = options?.removeBackup ?? true;
  logger.info(`Finalizing successful update: v${sentinel.fromVersion} → v${sentinel.toVersion}`);

  // Write deferred cleanup manifest as safety net (in case we crash mid-cleanup)
  const logDir = logger.getLogDir();
  const manifest: CleanupManifest = {
    backupPath: removeBackup ? sentinel.backupPath || '' : '',
    logDir,
    timestamp: Date.now(),
  };
  try {
    fs.writeFileSync(cleanupPath(), JSON.stringify(manifest), 'utf-8');
  } catch {
    // Non-fatal — cleanup will still proceed
  }

  // 1. Delete sentinel file (skipped when deferred past startup update checks)
  if (removeSentinel && safeUnlink(sentinelPath())) {
    logger.info('Removed update sentinel');
  }

  // 2. Delete backup (Linux AppImage only, verified non-symlink and realpath-contained)
  if (removeBackup && sentinel.backupPath) {
    if (!isSafeAppImageBackupPath(sentinel.backupPath)) {
      logger.warn('Skipping unsafe backup path during update finalization');
    } else if (safeUnlink(sentinel.backupPath)) {
      logger.info(`Removed backup: ${sentinel.backupPath}`);
    }
  }

  // 3. Purge electron-updater download cache (skipped on deferred confirmation so
  //    newer updates downloaded during the 60s window are never deleted)
  const cacheOutcome = purgePendingCache ? purgePendingUpdateCache(logger) : 'skipped';

  // 4. Purge empty/trivial log files
  pruneTrivialLogs(logDir, logger);

  // 5. Remove stale electron-updater metadata from userData
  if (purgePendingCache) {
    purgeUpdaterMetadata(logger);
  }

  // 6. Remove cleanup manifest (cleanup completed successfully)
  if (cacheOutcome === 'failed') {
    logger.warn('Post-update cleanup incomplete; pending cache cleanup will retry');
  } else {
    safeUnlink(cleanupPath());
    logger.info('Post-update cleanup complete');
  }
}

/**
 * Finalize a failed update (rollback path): partial cleanup, preserve all logs.
 */
export async function finalizeRollback(
  logger: UpdateLogger,
  sentinel: SentinelResult,
  options?: { purgePendingCache?: boolean; removeSentinel?: boolean }
): Promise<void> {
  const purgePendingCache = options?.purgePendingCache ?? true;
  const removeSentinel = options?.removeSentinel ?? true;
  logger.warn(
    `Update to v${sentinel.toVersion} failed, cleaning up (preserving logs for forensics)`
  );

  // 1. Delete sentinel file (skipped when deferred past startup update checks)
  if (removeSentinel) {
    safeUnlink(sentinelPath());
  }

  // 2. Purge download cache (the downloaded update was bad; skipped during deferred
  //    stability check so a newer fixed update in pending/ is preserved)
  const cacheOutcome = purgePendingCache ? purgePendingUpdateCache(logger) : 'skipped';

  // 3. Remove stale electron-updater metadata
  if (purgePendingCache) {
    purgeUpdaterMetadata(logger);
  }

  // Do NOT delete logs — they're the forensic trail
  // Do NOT delete backup — may still be needed for manual recovery

  if (cacheOutcome === 'failed') logger.warn('Rollback cleanup incomplete (logs preserved)');
  else logger.info('Rollback cleanup complete (logs preserved)');
}

/**
 * Safety net: run deferred cleanup from a previous incomplete finalization.
 * Called on every startup; only acts if a cleanup manifest exists and is stale (>1h).
 */
export async function runDeferredCleanup(logger: UpdateLogger): Promise<void> {
  const manifest = safeReadJson<CleanupManifest>(cleanupPath());
  if (!manifest) return;

  // Don't act on fresh manifests — the current finalization may still be running
  if (Date.now() - manifest.timestamp < STALE_THRESHOLD_MS) return;

  logger.info('Running deferred post-update cleanup from previous session');

  if (manifest.backupPath) {
    if (!isSafeAppImageBackupPath(manifest.backupPath)) {
      logger.warn('Skipping unsafe backup path during deferred cleanup');
    } else {
      safeUnlink(manifest.backupPath);
    }
  }
  const cacheOutcome = purgePendingUpdateCache(logger);
  // Always use the logger's owned log directory — never trust manifest.logDir.
  pruneTrivialLogs(logger.getLogDir(), logger);
  purgeUpdaterMetadata(logger);

  if (cacheOutcome === 'failed') {
    logger.warn('Deferred cleanup incomplete; pending cache cleanup will retry');
  } else {
    safeUnlink(cleanupPath());
    logger.info('Deferred cleanup complete');
  }
}

// ─── Internal helpers ────────────────────────────────────────────────────

const UPDATE_LOG_FILENAME_RE = /^update-\d{4}-\d{2}-\d{2}\.log$/;

/**
 * Validate a Linux AppImage backup path before deletion:
 * requires Linux, absolute `.AppImage.backup` path, non-symlink regular file,
 * and exact realpath match with `${process.env.APPIMAGE}.backup`.
 */
export function isSafeAppImageBackupPath(candidate: string): boolean {
  if (
    process.platform !== 'linux' ||
    typeof candidate !== 'string' ||
    !path.isAbsolute(candidate) ||
    !candidate.endsWith('.AppImage.backup') ||
    !process.env.APPIMAGE ||
    !path.isAbsolute(process.env.APPIMAGE)
  ) {
    return false;
  }
  try {
    const stat = fs.lstatSync(candidate);
    if (!stat.isFile() || stat.isSymbolicLink()) return false;
    const realParent = fs.realpathSync(path.dirname(candidate));
    const realAppImage = fs.realpathSync(process.env.APPIMAGE);
    return path.join(realParent, path.basename(candidate)) === `${realAppImage}.backup`;
  } catch {
    return false;
  }
}

function pruneSingleLogIfTrivial(realLogDir: string, entry: string, logger: UpdateLogger): void {
  if (!UPDATE_LOG_FILENAME_RE.test(entry)) return;
  const fullPath = path.join(realLogDir, entry);
  try {
    const entryStat = fs.lstatSync(fullPath);
    if (!entryStat.isFile() || entryStat.isSymbolicLink()) return;
    if (path.dirname(fs.realpathSync(fullPath)) !== realLogDir) return;
    if (isLogFileTrivial(fullPath) && safeUnlink(fullPath)) {
      logger.info(`Pruned trivial log: ${entry}`);
    }
  } catch {
    // Best effort per entry
  }
}

/** Remove empty or trivial log files strictly contained within the real log directory. */
function pruneTrivialLogs(logDir: string, logger: UpdateLogger): void {
  try {
    const dirStat = fs.lstatSync(logDir);
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) return;
    const realLogDir = fs.realpathSync(logDir);
    for (const entry of fs.readdirSync(realLogDir)) {
      pruneSingleLogIfTrivial(realLogDir, entry, logger);
    }
  } catch {
    // Best effort — log directory may not exist
  }
}

// ─── Post-Update Stability Window & Crash-Loop Guard (#45) ───────────────

/** Returns the highest version ever observed on this installation, or null. */
export function getHighestInstalledVersion(): string | null {
  const userDataDir = app.getPath('userData');
  if (cachedHighestDir === userDataDir) {
    return cachedHighestVersion;
  }
  const state = readStabilityState();
  cachedBlockedVersions = state.blockedVersions;
  cachedBlockedDir = userDataDir;
  cachedHighestVersion = state.highestInstalledVersion ?? null;
  cachedHighestDir = userDataDir;
  return cachedHighestVersion;
}

/**
 * Advance the persisted monotonic version floor when `currentVersion` is newer.
 * Never lowers the floor.
 */
export function recordInstalledVersion(
  currentVersion: string,
  logger?: UpdateLogger | null
): string | null {
  const state = readStabilityState();
  const previous = state.highestInstalledVersion ?? null;
  const nextFloor = maxUpdateVersion(previous, currentVersion);
  if (nextFloor !== null && nextFloor !== previous) {
    state.highestInstalledVersion = nextFloor;
    try {
      writeStabilityState(state);
    } catch (err) {
      logger?.warn(`Failed to persist monotonic version floor: ${(err as Error).message}`);
    }
  } else {
    const userDataDir = app.getPath('userData');
    cachedHighestVersion = nextFloor;
    cachedHighestDir = userDataDir;
  }
  return nextFloor;
}

/** Return the effective monotonic version floor: max(currentVersion, persisted floor). */
export function getMonotonicVersionFloor(currentVersion: string = app.getVersion()): string | null {
  return maxUpdateVersion(currentVersion, getHighestInstalledVersion());
}

/** Returns true if `version` previously crash-looped on this installation. */
export function isVersionLocallyBlocked(version: string): boolean {
  if (!version) return false;
  const userDataDir = app.getPath('userData');
  if (cachedBlockedVersions !== null && cachedBlockedDir === userDataDir) {
    return cachedBlockedVersions.includes(version);
  }
  const state = readStabilityState();
  cachedBlockedVersions = state.blockedVersions;
  cachedBlockedDir = userDataDir;
  return state.blockedVersions.includes(version);
}

function updateStabilityFromSentinel(
  state: UpdateStabilityState,
  sentinel: SentinelResult,
  currentVersion: string
): boolean {
  if (sentinel.type === 'success') {
    safeUnlink(sentinelPath());
    const toVersion = sentinel.toVersion ?? currentVersion;
    const fromVersion = sentinel.fromVersion ?? '';
    const backupPath = sentinel.backupPath ?? '';

    if (state.pendingFinalization?.toVersion === toVersion && !state.confirmed) {
      if (state.bootInProgress) state.earlyCrashes += 1;
    } else {
      state.pendingFinalization = { fromVersion, toVersion, backupPath };
      state.earlyCrashes = 0;
      state.confirmed = false;
    }
    state.bootInProgress = true;
    return true;
  }

  const resumingPending =
    (sentinel.type === 'none' || sentinel.type === 'stale') &&
    state.pendingFinalization?.toVersion === currentVersion &&
    !state.confirmed;
  if (!resumingPending) return false;

  if (state.bootInProgress) state.earlyCrashes += 1;
  state.bootInProgress = true;
  return true;
}

/**
 * Begin or resume the post-update startup stability window.
 * Consumes `update-sentinel.json` once on `sentinel.type === 'success'` and
 * defers `finalizeUpdate()` until `confirmUpdateStability()` runs after 60s.
 */
export function beginUpdateStabilityWindow(
  sentinel: SentinelResult,
  currentVersion: string,
  logger: UpdateLogger
): StabilityWindowResult {
  const state = readStabilityState();
  if (!updateStabilityFromSentinel(state, sentinel, currentVersion) || !state.pendingFinalization) {
    stabilityMonitoringActive = false;
    return { status: 'idle' };
  }

  const pending = state.pendingFinalization;
  if (state.earlyCrashes >= CRASH_LOOP_THRESHOLD) {
    stabilityMonitoringActive = false;
    logger.error(
      `Post-update crash loop detected for v${pending.toVersion} (${state.earlyCrashes} early crashes); blocking version locally`
    );
    const crashLoopResult: SentinelResult = {
      type: 'rollback',
      fromVersion: pending.fromVersion,
      toVersion: pending.toVersion,
      backupPath: pending.backupPath,
    };
    state.blockedVersions = appendBlockedVersion(state.blockedVersions, pending.toVersion);
    state.pendingFinalization = null;
    state.bootInProgress = false;
    state.confirmed = false;
    try {
      writeStabilityState(state);
    } catch (err) {
      logger.warn(`Failed to persist crash-loop blocklist: ${(err as Error).message}`);
    }
    return { status: 'crash-loop', crashLoopResult };
  }

  stabilityMonitoringActive = true;
  try {
    writeStabilityState(state);
  } catch (err) {
    logger.warn(`Failed to persist update stability state: ${(err as Error).message}`);
  }
  return { status: 'monitoring', pendingFinalization: pending };
}

/**
 * Confirm post-update stability after the runtime window elapses and run
 * deferred `finalizeUpdate()` cleanup.
 */
export async function confirmUpdateStability(logger: UpdateLogger): Promise<void> {
  if (stabilityTimer) {
    clearTimeout(stabilityTimer);
    stabilityTimer = null;
  }
  stabilityMonitoringActive = false;
  const state = readStabilityState();
  const pending = state.pendingFinalization;
  if (pending && state.earlyCrashes >= CRASH_LOOP_THRESHOLD) {
    logger.error(
      `Post-update crash loop detected at stability check for v${pending.toVersion} (${state.earlyCrashes} early crashes); blocking version locally`
    );
    state.blockedVersions = appendBlockedVersion(state.blockedVersions, pending.toVersion);
    state.pendingFinalization = null;
    state.bootInProgress = false;
    state.confirmed = false;
    try {
      writeStabilityState(state);
    } catch (err) {
      logger.warn(`Failed to persist crash-loop blocklist: ${(err as Error).message}`);
    }
    await finalizeRollback(
      logger,
      {
        type: 'rollback',
        fromVersion: pending.fromVersion,
        toVersion: pending.toVersion,
        backupPath: pending.backupPath,
      },
      { purgePendingCache: false, removeSentinel: false }
    );
    return;
  }
  state.confirmed = true;
  state.pendingFinalization = null;
  state.bootInProgress = false;
  try {
    writeStabilityState(state);
  } catch (err) {
    logger.warn(`Failed to persist stability confirmation: ${(err as Error).message}`);
  }
  if (pending) {
    const newerInstallInProgress = fs.existsSync(sentinelPath());
    await finalizeUpdate(
      logger,
      {
        type: 'success',
        fromVersion: pending.fromVersion,
        toVersion: pending.toVersion,
        backupPath: pending.backupPath,
      },
      { purgePendingCache: false, removeSentinel: false, removeBackup: !newerInstallInProgress }
    );
  }
}

/** Schedule `confirmUpdateStability` after `delayMs` (unref'd timer). */
export function scheduleUpdateStabilityConfirmation(
  logger: UpdateLogger,
  delayMs: number = STABILITY_WINDOW_MS
): void {
  if (stabilityTimer) {
    clearTimeout(stabilityTimer);
    stabilityTimer = null;
  }
  stabilityTimer = setTimeout(() => {
    stabilityTimer = null;
    confirmUpdateStability(logger).catch((err) => {
      logger.error(`Deferred update finalization failed: ${(err as Error).message}`);
    });
  }, delayMs);
  stabilityTimer.unref?.();
}

/**
 * Synchronously record an early crash during the post-update stability window.
 * Must remain synchronous (safe for `uncaughtException` and `render-process-gone`).
 */
export function recordEarlyCrash(
  reason: 'uncaught-exception' | 'renderer-gone',
  logger: UpdateLogger | null
): void {
  try {
    const currentVersion = app.getVersion();
    const state = readStabilityState();
    if (
      !state.pendingFinalization ||
      state.pendingFinalization.toVersion !== currentVersion ||
      state.confirmed
    ) {
      return;
    }
    state.earlyCrashes += 1;
    // Prevent next boot from double-counting an uncaughtException as an unclean native crash.
    if (reason === 'uncaught-exception') {
      state.bootInProgress = false;
    }
    writeStabilityState(state);
    logger?.warn(
      `Recorded early crash (${reason}) for v${currentVersion} (${state.earlyCrashes}/${CRASH_LOOP_THRESHOLD})`
    );
  } catch {
    // Never throw from crash hooks
  }
}

/**
 * Synchronously mark a graceful quit so exiting before the stability window
 * expires is not counted as an unclean crash on next launch. Zero awaits.
 */
export function markStabilityGracefulQuit(): void {
  if (stabilityTimer) {
    clearTimeout(stabilityTimer);
    stabilityTimer = null;
  }
  if (!stabilityMonitoringActive) {
    return;
  }
  stabilityMonitoringActive = false;
  try {
    const currentVersion = app.getVersion();
    const state = readStabilityState();
    if (
      !state.pendingFinalization ||
      state.pendingFinalization.toVersion !== currentVersion ||
      state.confirmed
    ) {
      return;
    }
    state.bootInProgress = false;
    writeStabilityState(state);
  } catch {
    // Never throw or block quit hooks
  }
}

export function _resetStabilityStateForTesting(): void {
  if (stabilityTimer) {
    clearTimeout(stabilityTimer);
    stabilityTimer = null;
  }
  stabilityMonitoringActive = false;
  cachedBlockedVersions = null;
  cachedBlockedDir = null;
  cachedHighestVersion = null;
  cachedHighestDir = null;
}
