// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const { mockGetPath, mockGetVersion } = vi.hoisted(() => ({
  mockGetPath: vi.fn(),
  mockGetVersion: vi.fn(),
}));

vi.mock('electron', () => ({
  app: {
    getPath: mockGetPath,
    getVersion: mockGetVersion,
  },
}));

import {
  SPA_CRASH_GUARD_FILENAME,
  SPA_CRASH_WINDOW_MS,
  SPA_CRASH_FALLBACK_TTL_MS,
  isRemoteSpaLatched,
  recordRemoteSpaCrash,
  clearRemoteSpaLatch,
  _resetSpaCrashGuardForTesting,
} from '../../../src/main/spaCrashGuard';

describe('spaCrashGuard', () => {
  let tmpDir: string;
  let userDataDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spaCrashGuard-test-'));
    userDataDir = path.join(tmpDir, 'userData');
    fs.mkdirSync(userDataDir, { recursive: true });
    mockGetPath.mockImplementation((key: string) => (key === 'userData' ? userDataDir : tmpDir));
    mockGetVersion.mockReturnValue('1.0.0');
  });

  afterEach(() => {
    _resetSpaCrashGuardForTesting(userDataDir);
    vi.restoreAllMocks();
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // best effort
    }
  });

  it('does NOT latch after a single crash within 60s', () => {
    const t0 = 1_700_000_000_000;
    const result = recordRemoteSpaCrash('1.0.0', t0);

    expect(result).toEqual({ tripped: false, count: 1 });
    expect(isRemoteSpaLatched('1.0.0', t0 + 1_000)).toBe(false);
  });

  it('latches for SPA_CRASH_FALLBACK_TTL_MS (30 min) on 2 crashes within 60s', () => {
    const t0 = 1_700_000_000_000;
    expect(recordRemoteSpaCrash('1.0.0', t0)).toEqual({ tripped: false, count: 1 });

    const t1 = t0 + 30_000;
    expect(recordRemoteSpaCrash('1.0.0', t1)).toEqual({ tripped: true, count: 2 });

    expect(isRemoteSpaLatched('1.0.0', t1)).toBe(true);
    expect(isRemoteSpaLatched('1.0.0', t1 + SPA_CRASH_FALLBACK_TTL_MS - 1)).toBe(true);
  });

  it('prunes the older crash when 2 crashes are >60s apart and does NOT latch', () => {
    const t0 = 1_700_000_000_000;
    expect(recordRemoteSpaCrash('1.0.0', t0)).toEqual({ tripped: false, count: 1 });

    const t1 = t0 + SPA_CRASH_WINDOW_MS + 1;
    expect(recordRemoteSpaCrash('1.0.0', t1)).toEqual({ tripped: false, count: 1 });
    expect(isRemoteSpaLatched('1.0.0', t1)).toBe(false);
  });

  it('returns false after the 30-minute TTL expires and clears the persisted latch', () => {
    const t0 = 1_700_000_000_000;
    recordRemoteSpaCrash('1.0.0', t0);
    const t1 = t0 + 5_000;
    recordRemoteSpaCrash('1.0.0', t1);

    expect(isRemoteSpaLatched('1.0.0', t1 + SPA_CRASH_FALLBACK_TTL_MS - 1)).toBe(true);
    expect(isRemoteSpaLatched('1.0.0', t1 + SPA_CRASH_FALLBACK_TTL_MS)).toBe(false);

    // Cleared latch stays false even if checked again
    const persisted = JSON.parse(
      fs.readFileSync(path.join(userDataDir, SPA_CRASH_GUARD_FILENAME), 'utf-8')
    );
    expect(persisted.fallbackUntil).toBeNull();
    expect(persisted.crashes).toEqual([]);
  });

  it('resets the latch when appVersion changes', () => {
    const t0 = 1_700_000_000_000;
    recordRemoteSpaCrash('1.0.0', t0);
    recordRemoteSpaCrash('1.0.0', t0 + 1_000);
    expect(isRemoteSpaLatched('1.0.0', t0 + 2_000)).toBe(true);

    // New app version ignores prior version's latch and starts with a clean window
    expect(isRemoteSpaLatched('1.0.1', t0 + 2_000)).toBe(false);
    expect(recordRemoteSpaCrash('1.0.1', t0 + 2_000)).toEqual({ tripped: false, count: 1 });
    expect(isRemoteSpaLatched('1.0.1', t0 + 3_000)).toBe(false);
  });

  it('clears the latch on clearRemoteSpaLatch()', () => {
    const t0 = 1_700_000_000_000;
    recordRemoteSpaCrash('1.0.0', t0);
    recordRemoteSpaCrash('1.0.0', t0 + 1_000);
    expect(isRemoteSpaLatched('1.0.0', t0 + 2_000)).toBe(true);

    clearRemoteSpaLatch();
    expect(isRemoteSpaLatched('1.0.0', t0 + 2_000)).toBe(false);
    expect(fs.existsSync(path.join(userDataDir, SPA_CRASH_GUARD_FILENAME))).toBe(false);

    // Idempotent when already absent
    expect(() => clearRemoteSpaLatch()).not.toThrow();
  });

  it('recovers cleanly from corrupt or malformed spa-crash-guard.json', () => {
    const guardFile = path.join(userDataDir, SPA_CRASH_GUARD_FILENAME);
    fs.writeFileSync(guardFile, '{not valid json!!!', 'utf-8');

    expect(isRemoteSpaLatched('1.0.0', 1_700_000_000_000)).toBe(false);
    expect(recordRemoteSpaCrash('1.0.0', 1_700_000_000_000)).toEqual({
      tripped: false,
      count: 1,
    });

    // Malformed field types also reset cleanly
    fs.writeFileSync(
      guardFile,
      JSON.stringify({ appVersion: '1.0.0', crashes: ['bad'], fallbackUntil: 'soon' }),
      'utf-8'
    );
    expect(isRemoteSpaLatched('1.0.0', 1_700_000_001_000)).toBe(false);
    expect(recordRemoteSpaCrash('1.0.0', 1_700_000_001_000)).toEqual({
      tripped: false,
      count: 1,
    });
  });
});
