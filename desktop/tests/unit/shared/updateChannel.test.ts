import { describe, expect, it } from 'vitest';
import {
  isAutoUpdateLockedByChannel,
  isAutoUpdateState,
  isReleaseNotesResult,
  resolveAutoUpdateState,
} from '@/shared/updateChannel';

describe('auto-update channel helpers', () => {
  it('locks auto-update on prerelease and pilot only', () => {
    expect(isAutoUpdateLockedByChannel('stable')).toBe(false);
    expect(isAutoUpdateLockedByChannel('prerelease')).toBe(true);
    expect(isAutoUpdateLockedByChannel('pilot')).toBe(true);
  });

  it('preserves stored preference while enforcing effective=true on locked channels', () => {
    expect(resolveAutoUpdateState('stable', false)).toEqual({
      enabled: false,
      effective: false,
      lockedByChannel: false,
      channel: 'stable',
    });
    expect(resolveAutoUpdateState('prerelease', false)).toEqual({
      enabled: false,
      effective: true,
      lockedByChannel: true,
      channel: 'prerelease',
    });
    expect(resolveAutoUpdateState('pilot', false)).toEqual({
      enabled: false,
      effective: true,
      lockedByChannel: true,
      channel: 'pilot',
    });
  });

  it('validates AutoUpdateState and ReleaseNotesResult payloads strictly', () => {
    expect(
      isAutoUpdateState({
        enabled: true,
        effective: true,
        lockedByChannel: false,
        channel: 'stable',
      })
    ).toBe(true);
    expect(
      isAutoUpdateState({
        enabled: 'yes',
        effective: true,
        lockedByChannel: false,
        channel: 'stable',
      })
    ).toBe(false);
    expect(isAutoUpdateState(null)).toBe(false);
    expect(
      isReleaseNotesResult({
        version: '1.2.3',
        summary: 'Summary',
        body: 'Body',
        source: 'remote',
      })
    ).toBe(true);
    expect(
      isReleaseNotesResult({
        version: '1.2.3',
        summary: 'Summary',
        body: 'Body',
        source: 'bogus',
      })
    ).toBe(false);
    expect(isReleaseNotesResult(undefined)).toBe(false);
  });
});
