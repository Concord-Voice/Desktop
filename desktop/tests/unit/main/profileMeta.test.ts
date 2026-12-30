// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

const files = new Map<string, string>();
const modes = new Map<string, number>();

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/profile-meta-test' },
}));
vi.mock('node:fs', () => ({
  default: {
    readFileSync: (p: string) => {
      const value = files.get(p);
      if (value === undefined) throw new Error('ENOENT');
      return value;
    },
    writeFileSync: (p: string, data: string, opts?: { mode?: number }) => {
      files.set(p, data);
      if (opts?.mode !== undefined) modes.set(p, opts.mode);
    },
    renameSync: (from: string, to: string) => {
      const data = files.get(from);
      if (data === undefined) throw new Error('ENOENT');
      files.set(to, data);
      modes.set(to, modes.get(from) ?? 0);
      files.delete(from);
    },
    mkdirSync: () => undefined,
    rmSync: (p: string) => files.delete(p),
  },
}));

import {
  MAX_PROFILE_LABEL_LENGTH,
  _resetProfileMetaCacheForTesting,
  clearProfileMetaCacheFor,
  readProfileLabel,
  sanitizeProfileLabel,
  writeProfileLabel,
} from '@/main/profileMeta';

const SELF_HOST_ORIGIN = 'https://voice.example.com';
const SAAS_ORIGIN = 'https://api.concordvoice.chat';

describe('profileMeta (Desktop#88)', () => {
  beforeEach(() => {
    files.clear();
    modes.clear();
    _resetProfileMetaCacheForTesting();
  });

  it('sanitizes control/bidi chars, trims, caps length, and rejects non-strings', () => {
    expect(sanitizeProfileLabel(42)).toBeUndefined();
    expect(sanitizeProfileLabel(null)).toBeUndefined();
    expect(sanitizeProfileLabel('   \u202e\u0007   ')).toBeNull();
    expect(sanitizeProfileLabel('  Home\u202e \u0000Server  ')).toBe('Home Server');
    expect(sanitizeProfileLabel('x'.repeat(100))?.length).toBe(MAX_PROFILE_LABEL_LENGTH);
  });

  it('writes atomically with mode 0o600 and reads back cleanly', () => {
    expect(writeProfileLabel(SELF_HOST_ORIGIN, '  Home Lab  ')).toBe(true);
    const dest = [...files.keys()].find((k) => k.endsWith('profile-meta.json'));
    expect(dest).toBeDefined();
    expect(modes.get(dest!)).toBe(0o600);
    expect(JSON.parse(files.get(dest!)!)).toEqual({ version: 1, label: 'Home Lab' });

    clearProfileMetaCacheFor(SELF_HOST_ORIGIN);
    expect(readProfileLabel(SELF_HOST_ORIGIN)).toBe('Home Lab');

    expect(writeProfileLabel(SELF_HOST_ORIGIN, null)).toBe(true);
    expect(readProfileLabel(SELF_HOST_ORIGIN)).toBeNull();
  });

  it('refuses SaaS origin and fails closed on corrupt JSON or wrong schema', () => {
    expect(writeProfileLabel(SAAS_ORIGIN, 'Nope')).toBe(false);
    expect(readProfileLabel(SAAS_ORIGIN)).toBeNull();

    writeProfileLabel(SELF_HOST_ORIGIN, 'Seed');
    const dest = [...files.keys()].find((k) => k.endsWith('profile-meta.json'))!;
    files.set(dest, '{"version":2,"label":"Future"}');
    clearProfileMetaCacheFor(SELF_HOST_ORIGIN);
    expect(readProfileLabel(SELF_HOST_ORIGIN)).toBeNull();

    files.set(dest, '{"version":1,"label":"Extra","extra":true}');
    clearProfileMetaCacheFor(SELF_HOST_ORIGIN);
    expect(readProfileLabel(SELF_HOST_ORIGIN)).toBeNull();

    files.set(dest, '{not-json');
    clearProfileMetaCacheFor(SELF_HOST_ORIGIN);
    expect(readProfileLabel(SELF_HOST_ORIGIN)).toBeNull();
  });
});
