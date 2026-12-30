import { app } from 'electron';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * A small trust file at the root of the user data folder (ADR-0020 pins that root), read
 * and written as a whole. The four read results matter to the callers: only `missing` may
 * count as "nothing known". `unreadable` may pass by itself, so the file must stay as it
 * is; `damaged` will not.
 */
export type StrictRead<T> =
  | { readonly status: 'ok'; readonly value: T }
  | { readonly status: 'missing' | 'unreadable' | 'damaged' };

const pathOf = (name: string): string => path.join(app.getPath('userData'), name);

export function readStrictJson<T>(name: string, valid: (v: unknown) => v is T): StrictRead<T> {
  let raw: string;
  try {
    raw = fs.readFileSync(pathOf(name), 'utf8');
  } catch (error) {
    return {
      status: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable',
    };
  }
  try {
    const value: unknown = JSON.parse(raw);
    return valid(value) ? { status: 'ok', value } : { status: 'damaged' };
  } catch {
    return { status: 'damaged' };
  }
}

/** Atomic, 0o600, flushed, and read back. False on any failure. */
export function writeStrictJson(name: string, value: unknown): boolean {
  const dest = pathOf(name);
  const tmp = `${dest}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  const text = JSON.stringify(value);
  try {
    fs.writeFileSync(tmp, text, { mode: 0o600, flag: 'wx', flush: true });
    fs.renameSync(tmp, dest);
    return fs.readFileSync(dest, 'utf8') === text;
  } catch {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* best effort */
    }
    return false;
  }
}

export function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** A canonical http(s) origin, no longer than any origin this app can mint. */
export function isWebOrigin(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > 320) return false;
  try {
    const url = new URL(v);
    return url.origin === v && (url.protocol === 'https:' || url.protocol === 'http:');
  } catch {
    return false;
  }
}
