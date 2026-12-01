// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let dir: string;
vi.mock('electron', () => ({ app: { getPath: () => dir } }));

import {
  _resetMediaApprovalsCacheForTesting,
  findSelfHostedMediaApproval,
  recordSelfHostedMediaApproval,
} from '@/main/selfHostedMediaApprovals';

const apiOrigin = 'https://api.homelab.example:8443';
const mediaOrigin = 'https://media.homelab.example:4443';
const approvalsFile = () => path.join(dir, 'self-hosted-media-approvals.json');

describe('selfHostedMediaApprovals', () => {
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'media-approvals-'));
    _resetMediaApprovalsCacheForTesting();
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('gives no media grant when the separate media-pair file is absent', () => {
    expect(findSelfHostedMediaApproval(apiOrigin, mediaOrigin)).toBeUndefined();
  });

  it('atomically persists and restores one exact canonical API/media pair', () => {
    expect(recordSelfHostedMediaApproval(apiOrigin, mediaOrigin, 'tier2')).toBe(true);
    if (process.platform !== 'win32') {
      expect(fs.statSync(approvalsFile()).mode & 0o777).toBe(0o600);
    }

    _resetMediaApprovalsCacheForTesting();
    expect(findSelfHostedMediaApproval(apiOrigin, mediaOrigin)).toMatchObject({
      apiOrigin,
      mediaOrigin,
      tierAtApproval: 'tier2',
    });
    expect(
      findSelfHostedMediaApproval(apiOrigin, 'https://other.homelab.example:4443')
    ).toBeUndefined();
  });

  it('accepts its private Windows-ACL file despite synthetic permissive mode bits', () => {
    expect(recordSelfHostedMediaApproval(apiOrigin, mediaOrigin, 'tier2')).toBe(true);
    _resetMediaApprovalsCacheForTesting();

    const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
    const realLstatSync = fs.lstatSync;
    const lstatSpy = vi.spyOn(fs, 'lstatSync').mockImplementation((filePath, options) => {
      const stat = realLstatSync(filePath, options);
      if (filePath !== approvalsFile()) return stat;
      const syntheticWindowsStat = Object.create(stat) as fs.Stats;
      Object.defineProperty(syntheticWindowsStat, 'mode', { value: stat.mode | 0o044 });
      return syntheticWindowsStat;
    });
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });

    try {
      expect(findSelfHostedMediaApproval(apiOrigin, mediaOrigin)).toMatchObject({
        apiOrigin,
        mediaOrigin,
        tierAtApproval: 'tier2',
      });
    } finally {
      if (originalPlatform) Object.defineProperty(process, 'platform', originalPlatform);
      lstatSpy.mockRestore();
    }
  });

  it.each([
    ['a non-canonical API origin', 'https://api.homelab.example:8443/path', mediaOrigin],
    ['an identical API and media origin', apiOrigin, apiOrigin],
  ])('refuses %s', (_label, proposedApiOrigin, proposedMediaOrigin) => {
    expect(recordSelfHostedMediaApproval(proposedApiOrigin, proposedMediaOrigin, 'public')).toBe(
      false
    );
    expect(fs.existsSync(approvalsFile())).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('rejects a symlinked approval file', () => {
    const target = path.join(dir, 'approval-target.json');
    fs.writeFileSync(target, JSON.stringify({ version: 1, approvals: [] }), { mode: 0o600 });
    fs.symlinkSync(target, approvalsFile());

    expect(findSelfHostedMediaApproval(apiOrigin, mediaOrigin)).toBeUndefined();
    expect(recordSelfHostedMediaApproval(apiOrigin, mediaOrigin, 'public')).toBe(false);
    expect(fs.readlinkSync(approvalsFile())).toBe(target);
  });

  it('fails closed for corrupt or unsafe existing data instead of replacing it', () => {
    fs.writeFileSync(approvalsFile(), '{ not-json', { mode: 0o600 });
    expect(recordSelfHostedMediaApproval(apiOrigin, mediaOrigin, 'public')).toBe(false);
    expect(fs.readFileSync(approvalsFile(), 'utf8')).toBe('{ not-json');

    if (process.platform !== 'win32') {
      fs.writeFileSync(approvalsFile(), JSON.stringify({ version: 1, approvals: [] }));
      fs.chmodSync(approvalsFile(), 0o644);
      _resetMediaApprovalsCacheForTesting();
      expect(recordSelfHostedMediaApproval(apiOrigin, mediaOrigin, 'public')).toBe(false);
      expect(findSelfHostedMediaApproval(apiOrigin, mediaOrigin)).toBeUndefined();
    }
  });
});
