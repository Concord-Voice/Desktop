// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const MAIN_TS = fs.readFileSync(
  path.resolve(__dirname, '../../../src/main/main.ts'),
  'utf-8'
);

describe('single-instance lock ordering in main.ts', () => {
  it('acquires requestSingleInstanceLock before registering app.whenReady', () => {
    const lockIdx = MAIN_TS.indexOf('const gotTheLock = app.requestSingleInstanceLock();');
    const readyIdx = MAIN_TS.indexOf('app.whenReady().then(');
    expect(lockIdx).toBeGreaterThan(-1);
    expect(readyIdx).toBeGreaterThan(-1);
    expect(lockIdx).toBeLessThan(readyIdx);
  });

  it('guards the app.whenReady handler against a losing instance', () => {
    const readyIdx = MAIN_TS.indexOf('app.whenReady().then(async () => {');
    expect(readyIdx).toBeGreaterThan(-1);
    const snippet = MAIN_TS.slice(readyIdx, readyIdx + 120);
    expect(snippet).toContain('if (!gotTheLock) return;');
  });

  it('handles in-progress sentinel without calling finalizeRollback', () => {
    const fnStart = MAIN_TS.indexOf('function initStartupUpdateSafety(');
    const fnEnd = MAIN_TS.indexOf('const gotTheLock = app.requestSingleInstanceLock();');
    expect(fnStart).toBeGreaterThan(-1);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const body = MAIN_TS.slice(fnStart, fnEnd);
    const inProgressIdx = body.indexOf("sentinelResult.type === 'in-progress'");
    const rollbackIdx = body.indexOf("sentinelResult.type === 'rollback'");
    expect(inProgressIdx).toBeGreaterThan(-1);
    expect(rollbackIdx).toBeGreaterThan(inProgressIdx);
    expect(body.slice(inProgressIdx, rollbackIdx)).not.toContain('finalizeRollback');
  });
});
