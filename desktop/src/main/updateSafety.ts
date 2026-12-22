import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { UPDATER_CACHE_DIR_NAME } from '../shared/updaterCache';
import { app } from 'electron';
import type { UpdateLogger } from './updateLogger';

// ─── Types ───────────────────────────────────────────────────────────────

export interface UpdateSentinel {
  fromVersion: string;
  toVersion: string;
  backupPath: string; // empty string if no backup (macOS/Windows)
  timestamp: number; // ms since epoch
  platform: string; // 'win32' | 'darwin' | 'linux'
}

export type SentinelResultType = 'none' | 'success' | 'rollback' | 'stale' | 'unknown';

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
const CLEANUP_FILENAME = 'update-cleanup.json';
const STABILITY_FILENAME = 'update-stability.json';
/** Sentinel older than 1 hour is considered stale (update likely crashed). */
const STALE_THRESHOLD_MS = 60 * 60 * 1000;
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
}

export type StabilityWindowResult =
  | { status: 'idle' }
  | { status: 'monitoring'; pendingFinalization: PendingFinalization }
  | { status: 'crash-loop'; crashLoopResult: SentinelResult };

let stabilityTimer: ReturnType<typeof setTimeout> | null = null;
let stabilityMonitoringActive = false;
let cachedBlockedVersions: string[] | null = null;
let cachedBlockedDir: string | null = null;

// ─── Helpers ─────────────────────────────────────────────────────────────

function sentinelPath(): string {
  return path.join(app.getPath('userData'), SENTINEL_FILENAME);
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
  };
}

function writeStabilityState(state: UpdateStabilityState): void {
  const bounded: UpdateStabilityState = {
    ...state,
    blockedVersions: state.blockedVersions.slice(-MAX_BLOCKED_VERSIONS),
  };
  writeJsonAtomic(stabilityPath(), bounded);
  cachedBlockedVersions = bounded.blockedVersions;
  cachedBlockedDir = app.getPath('userData');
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

/**
 * Check for an update sentinel file on startup.
 * Determines if the last update succeeded, failed, or is stale.
 */
export function checkUpdateSentinel(logger: UpdateLogger): SentinelResult {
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
    // Old version is still running → update failed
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

  // Write sentinel file
  const sentinel: UpdateSentinel = {
    fromVersion,
    toVersion,
    backupPath,
    timestamp: Date.now(),
    platform: process.platform,
  };

  try {
    fs.writeFileSync(sentinelPath(), JSON.stringify(sentinel, null, 2), 'utf-8');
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

  // 2. Delete backup (Linux AppImage; skipped if a newer install is preparing)
  if (removeBackup && sentinel.backupPath) {
    if (safeUnlink(sentinel.backupPath)) {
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

  if (manifest.backupPath) safeUnlink(manifest.backupPath);
  const cacheOutcome = purgePendingUpdateCache(logger);
  if (manifest.logDir) {
    pruneTrivialLogs(manifest.logDir, logger);
  }
  purgeUpdaterMetadata(logger);

  if (cacheOutcome === 'failed') {
    logger.warn('Deferred cleanup incomplete; pending cache cleanup will retry');
  } else {
    safeUnlink(cleanupPath());
    logger.info('Deferred cleanup complete');
  }
}

// ─── Internal helpers ────────────────────────────────────────────────────

/** Remove empty or trivial log files from the log directory. */
function pruneTrivialLogs(logDir: string, logger: UpdateLogger): void {
  try {
    const entries = fs.readdirSync(logDir);
    for (const entry of entries) {
      if (!entry.startsWith('update-') || !entry.endsWith('.log')) continue;
      const fullPath = path.join(logDir, entry);
      if (isLogFileTrivial(fullPath)) {
        if (safeUnlink(fullPath)) {
          logger.info(`Pruned trivial log: ${entry}`);
        }
      }
    }
  } catch {
    // Best effort — log directory may not exist
  }
}

// ─── Post-Update Stability Window & Crash-Loop Guard (#45) ───────────────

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
}
