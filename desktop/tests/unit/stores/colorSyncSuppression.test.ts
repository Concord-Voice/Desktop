import { describe, it, expect, beforeEach } from 'vitest';
import {
  isSyncSuppressed,
  runWithSyncSuppressed,
  setSyncSuppressed,
} from '@/renderer/stores/ui/colorSyncSuppression';

describe('colorSyncSuppression', () => {
  beforeEach(() => {
    setSyncSuppressed(false);
  });

  it('suppresses sync only inside runWithSyncSuppressed without altering draftSuppressed', () => {
    expect(isSyncSuppressed()).toBe(false);

    const value = runWithSyncSuppressed(() => {
      expect(isSyncSuppressed()).toBe(true);
      return 'ok';
    });

    expect(value).toBe('ok');
    expect(isSyncSuppressed()).toBe(false);
  });

  it('keeps draftSuppressed active after remote adoption finishes', () => {
    setSyncSuppressed(true);
    runWithSyncSuppressed(() => {
      expect(isSyncSuppressed()).toBe(true);
    });
    expect(isSyncSuppressed()).toBe(true);
  });

  it('supports nested calls and resets depth if callback throws', () => {
    expect(() =>
      runWithSyncSuppressed(() => {
        runWithSyncSuppressed(() => {
          expect(isSyncSuppressed()).toBe(true);
          throw new Error('boom');
        });
      })
    ).toThrow('boom');
    expect(isSyncSuppressed()).toBe(false);
  });
});
