/**
 * Local Remote-SPA Crash-Loop Guard (#45)
 *
 * Tracks non-clean `render-process-gone` crashes on the live hosted remote-SPA
 * view. Two crashes within 60 seconds latch a 30-minute bundled-renderer
 * fallback in `userData/spa-crash-guard.json` (keyed to `app.getVersion()`).
 *
 * Strictly local — zero automatic client telemetry.
 */

import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

export const SPA_CRASH_GUARD_FILENAME = 'spa-crash-guard.json';
export const SPA_CRASH_LOOP_REASON = 'remote SPA crash-loop guard active';
export const SPA_CRASH_WINDOW_MS = 60_000;
export const SPA_CRASH_THRESHOLD = 2;
export const SPA_CRASH_FALLBACK_TTL_MS = 30 * 60 * 1000;
const MAX_STORED_CRASHES = 10;

interface SpaCrashGuardState {
  appVersion: string;
  crashes: number[];
  fallbackUntil: number | null;
}

function guardPath(userDataDir: string = app.getPath('userData')): string {
  return path.join(userDataDir, SPA_CRASH_GUARD_FILENAME);
}

function writeGuardAtomic(filePath: string, state: SpaCrashGuardState): void {
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(tmpPath, JSON.stringify(state), { encoding: 'utf-8', mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
}

function readGuardState(
  appVersion: string,
  userDataDir: string = app.getPath('userData')
): SpaCrashGuardState {
  const filePath = guardPath(userDataDir);
  try {
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<SpaCrashGuardState>;
    if (
      parsed.appVersion === appVersion &&
      Array.isArray(parsed.crashes) &&
      parsed.crashes.every((t) => typeof t === 'number' && Number.isFinite(t)) &&
      (parsed.fallbackUntil === null ||
        (typeof parsed.fallbackUntil === 'number' && Number.isFinite(parsed.fallbackUntil)))
    ) {
      return {
        appVersion: parsed.appVersion,
        crashes: parsed.crashes.slice(-MAX_STORED_CRASHES),
        fallbackUntil: parsed.fallbackUntil ?? null,
      };
    }
  } catch {
    // Missing or corrupt — start clean
  }
  return { appVersion, crashes: [], fallbackUntil: null };
}

/**
 * Returns true if the remote-SPA crash-loop fallback latch is currently active
 * for `appVersion`. Automatically expires after `SPA_CRASH_FALLBACK_TTL_MS` or
 * when `appVersion` changes.
 */
export function isRemoteSpaLatched(
  appVersion: string = app.getVersion(),
  now: number = Date.now(),
  userDataDir: string = app.getPath('userData')
): boolean {
  const state = readGuardState(appVersion, userDataDir);
  if (state.fallbackUntil === null) return false;
  if (now < state.fallbackUntil) return true;

  // TTL expired — clear latch cleanly
  try {
    writeGuardAtomic(guardPath(userDataDir), {
      appVersion,
      crashes: [],
      fallbackUntil: null,
    });
  } catch {
    // Best effort
  }
  return false;
}

/**
 * Record a non-clean remote-SPA renderer crash. When `SPA_CRASH_THRESHOLD`
 * crashes occur within `SPA_CRASH_WINDOW_MS`, latches bundled fallback for
 * `SPA_CRASH_FALLBACK_TTL_MS`.
 */
export function recordRemoteSpaCrash(
  appVersion: string = app.getVersion(),
  now: number = Date.now(),
  userDataDir: string = app.getPath('userData')
): { tripped: boolean; count: number } {
  const state = readGuardState(appVersion, userDataDir);
  const cutoff = now - SPA_CRASH_WINDOW_MS;
  const recent = state.crashes.filter((ts) => ts >= cutoff && ts <= now);
  recent.push(now);
  const bounded = recent.slice(-MAX_STORED_CRASHES);
  const tripped = bounded.length >= SPA_CRASH_THRESHOLD;
  const fallbackUntil = tripped ? now + SPA_CRASH_FALLBACK_TTL_MS : state.fallbackUntil;

  try {
    writeGuardAtomic(guardPath(userDataDir), {
      appVersion,
      crashes: bounded,
      fallbackUntil,
    });
  } catch {
    // Best effort — crash guard must never throw in render-process-gone
  }

  return { tripped, count: bounded.length };
}

/** Clear the remote-SPA crash-loop latch (e.g., on explicit `spa:reloadLatest`). */
export function clearRemoteSpaLatch(userDataDir: string = app.getPath('userData')): void {
  try {
    fs.unlinkSync(guardPath(userDataDir));
  } catch {
    // ENOENT or locked — ignore
  }
}

export function _resetSpaCrashGuardForTesting(userDataDir?: string): void {
  if (userDataDir) clearRemoteSpaLatch(userDataDir);
}
