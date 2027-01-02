import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';

// Retention: keep the 10 most recent daily log files, and none past 45 days.
const MAX_LOG_FILES = 10;
const MAX_LOG_AGE_DAYS = 45;
/** The name of a daily log. Pruning touches no other file in the directory. */
export const UPDATE_LOG_FILENAME_RE = /^update-\d{4}-\d{2}-\d{2}\.log$/;
const LOG_FILE_PREFIX = 'update-';
const LOG_FILE_EXT = '.log';
export const MAX_LOG_LINE_BYTES = 4096;
export const MAX_DAILY_LOG_BYTES = 4 * 1024 * 1024;
const TRUNCATION_SUFFIX = '... [truncated]';
const ANSI_ESCAPE_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const CONTROL_CHAR_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;

/**
 * Sanitize untrusted text for single-line structured log output:
 * strips ANSI escapes, escapes CR/LF/tabs and control characters, and
 * truncates to MAX_LOG_LINE_BYTES UTF-8 bytes.
 */
export function sanitizeLogText(input: unknown, maxBytes: number = MAX_LOG_LINE_BYTES): string {
  const raw = typeof input === 'string' ? input : String(input ?? '');
  const cleaned = raw
    .replace(ANSI_ESCAPE_RE, '')
    .replaceAll('\r', '\\r')
    .replaceAll('\n', '\\n')
    .replaceAll('\t', '\\t')
    .replace(CONTROL_CHAR_RE, ' ');
  if (Buffer.byteLength(cleaned, 'utf8') <= maxBytes) return cleaned;
  const suffixBytes = Buffer.byteLength(TRUNCATION_SUFFIX, 'utf8');
  const budget = Math.max(0, maxBytes - suffixBytes);
  let out = '';
  let used = 0;
  for (const ch of cleaned) {
    const chBytes = Buffer.byteLength(ch, 'utf8');
    if (used + chBytes > budget) break;
    out += ch;
    used += chBytes;
  }
  return `${out}${TRUNCATION_SUFFIX}`;
}

/**
 * Logger interface compatible with electron-updater's `autoUpdater.logger`.
 * Also used by updateSafety.ts for rollback/cleanup logging.
 */
export interface UpdateLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
  debug(message: string): void;
  /** Synchronous flush — no-op for sync writer, exists for interface completeness. */
  flush(): void;
  /** Returns the current daily log file path. */
  getLogPath(): string;
  /** Returns the log directory path. */
  getLogDir(): string;
}

/**
 * Resolve the platform-specific log directory per issue #383 spec:
 *   Windows: %LocalAppData%\ConcordVoice\logs\
 *   macOS:   ~/Library/Logs/ConcordVoice/
 *   Linux:   $XDG_DATA_HOME/ConcordVoice/logs/ (fallback ~/.local/share/ConcordVoice/logs/)
 */
export function resolveLogDir(platform: string = process.platform): string {
  switch (platform) {
    case 'win32': {
      const localAppData =
        process.env.LOCALAPPDATA || path.join(app.getPath('home'), 'AppData', 'Local');
      return path.join(localAppData, 'ConcordVoice', 'logs');
    }
    case 'darwin':
      return path.join(app.getPath('home'), 'Library', 'Logs', 'ConcordVoice');
    default: {
      // Linux and other Unix-like
      const xdgData =
        process.env.XDG_DATA_HOME || path.join(app.getPath('home'), '.local', 'share');
      return path.join(xdgData, 'ConcordVoice', 'logs');
    }
  }
}

/** Generate a day's log filename: update-YYYY-MM-DD.log */
function logFilename(day: Date = new Date()): string {
  const yyyy = day.getFullYear();
  const mm = String(day.getMonth() + 1).padStart(2, '0');
  const dd = String(day.getDate()).padStart(2, '0');
  return `${LOG_FILE_PREFIX}${yyyy}-${mm}-${dd}${LOG_FILE_EXT}`;
}

/** Prune log files at MAX_LOG_AGE_DAYS and all but today's and the most recent others. */
function pruneOldLogs(logDir: string): void {
  try {
    // Today's file may not exist yet, so its place is always kept free.
    const today = logFilename();
    const entries = fs
      .readdirSync(logDir)
      .filter((f) => UPDATE_LOG_FILENAME_RE.test(f) && f !== today)
      .sort(); // Lexicographic sort on YYYY-MM-DD = chronological order

    const limit = new Date();
    limit.setDate(limit.getDate() - MAX_LOG_AGE_DAYS);
    const oldest = logFilename(limit);
    const toDelete = entries.filter(
      (file, i) => file <= oldest || i < entries.length - (MAX_LOG_FILES - 1)
    );
    for (const file of toDelete) {
      try {
        fs.unlinkSync(path.join(logDir, file));
      } catch {
        // Best-effort deletion — don't crash if a file is locked
      }
    }
  } catch {
    // Directory may not exist yet (first run) — pruning is a no-op
  }
}

/** Format a sanitized single-line log entry: [ISO-8601] [LEVEL] message */
function formatLine(level: string, message: string): string {
  return `[${new Date().toISOString()}] [${level}] ${sanitizeLogText(message)}\n`;
}

function readExistingSize(filePath: string): number {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return 0;
  }
}

/**
 * Create a structured file logger for the update lifecycle.
 *
 * - Writes synchronously (appendFileSync) for crash safety
 * - Also writes to console for DevTools/stdout visibility
 * - One file per day, 10-file rotation, 45-day limit
 */
export function createUpdateLogger(): UpdateLogger {
  const logDir = resolveLogDir();

  // Ensure log directory exists
  try {
    fs.mkdirSync(logDir, { recursive: true });
  } catch {
    // If we can't create the directory, we'll still work (console-only)
    // eslint-disable-next-line no-restricted-syntax -- logDir is a resolved filesystem path string, not an Error; no err.cause chain to propagate
    console.error('[updateLogger] Failed to create log directory:', logDir);
  }

  // Prune old log files on init
  pruneOldLogs(logDir);

  let trackedFilename = '';
  let trackedBytes = 0;
  let capNoticeWritten = false;

  function ensureDailyState(filename: string, filePath: string): void {
    if (trackedFilename === filename) return;
    // An app that stays open for weeks prunes at its first line of each day.
    if (trackedFilename) pruneOldLogs(logDir);
    trackedFilename = filename;
    trackedBytes = readExistingSize(filePath);
    capNoticeWritten = trackedBytes >= MAX_DAILY_LOG_BYTES;
  }

  function writeLog(level: string, message: string): void {
    const sanitized = sanitizeLogText(message);
    const line = `[${new Date().toISOString()}] [${level}] ${sanitized}\n`;
    const lineBytes = Buffer.byteLength(line, 'utf8');

    // Always write to console
    switch (level) {
      case 'ERROR':
        console.error(`[updater] ${sanitized}`);
        break;
      case 'WARN':
        console.warn(`[updater] ${sanitized}`);
        break;
      default:
        // eslint-disable-next-line no-console -- updateLogger is the logger module itself; this console.log is the intentional INFO/DEBUG emitter that the module's API is built around (mirrors console.error/.warn branches above)
        console.log(`[updater] ${sanitized}`);
        break;
    }

    // Write to file (sync for crash safety, bounded per day)
    try {
      const filename = logFilename();
      const filePath = path.join(logDir, filename);
      ensureDailyState(filename, filePath);
      if (trackedBytes + lineBytes > MAX_DAILY_LOG_BYTES) {
        if (!capNoticeWritten) {
          const notice = formatLine(
            'WARN',
            `Daily update log reached ${MAX_DAILY_LOG_BYTES} byte limit; further file entries suppressed until tomorrow.`
          );
          fs.appendFileSync(filePath, notice);
          trackedBytes += Buffer.byteLength(notice, 'utf8');
          capNoticeWritten = true;
        }
        return;
      }
      fs.appendFileSync(filePath, line);
      trackedBytes += lineBytes;
    } catch {
      // File write failed — console output is the fallback
      console.error('[updateLogger] Failed to write to log file');
    }
  }

  return {
    info: (message: string) => writeLog('INFO', message),
    warn: (message: string) => writeLog('WARN', message),
    error: (message: string) => writeLog('ERROR', message),
    debug: (message: string) => writeLog('DEBUG', message),
    flush: () => {
      // No-op: appendFileSync is already synchronous, nothing to flush
    },
    getLogPath: () => path.join(logDir, logFilename()),
    getLogDir: () => logDir,
  };
}
