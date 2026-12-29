import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useUpdateLifecycleListener } from '@/renderer/hooks/ui/useUpdateLifecycleListener';
import { useUpdateStatusStore } from '@/renderer/stores/ui/updateStatusStore';

describe('useUpdateLifecycleListener', () => {
  const callbacks: Record<string, ((...args: unknown[]) => void) | undefined> = {};
  const unsubs = Array.from({ length: 6 }, () => vi.fn());

  beforeEach(() => {
    vi.clearAllMocks();
    for (const k of Object.keys(callbacks)) delete callbacks[k];
    useUpdateStatusStore.getState().reset();
    (window as unknown as { electron: Record<string, unknown> }).electron = {
      ...(window as unknown as { electron?: Record<string, unknown> }).electron,
      onUpdateAvailable: vi.fn((cb: (...args: unknown[]) => void) => {
        callbacks.available = cb;
        return unsubs[0];
      }),
      onUpdateNotAvailable: vi.fn((cb: (...args: unknown[]) => void) => {
        callbacks.notAvailable = cb;
        return unsubs[1];
      }),
      onUpdateDownloadProgress: vi.fn((cb: (...args: unknown[]) => void) => {
        callbacks.progress = cb;
        return unsubs[2];
      }),
      onUpdateDownloaded: vi.fn((cb: (...args: unknown[]) => void) => {
        callbacks.downloaded = cb;
        return unsubs[3];
      }),
      onUpdateError: vi.fn((cb: (...args: unknown[]) => void) => {
        callbacks.error = cb;
        return unsubs[4];
      }),
      onUpdateRollback: vi.fn((cb: (...args: unknown[]) => void) => {
        callbacks.rollback = cb;
        return unsubs[5];
      }),
    };
  });

  it('wires all lifecycle events into updateStatusStore and unsubscribes on unmount', () => {
    const { unmount } = renderHook(() => useUpdateLifecycleListener());

    act(() => {
      useUpdateStatusStore.getState().setManualCheckPending(true);
      callbacks.available?.({
        version: '1.2.3',
        releaseDate: '2026-12-24',
        releaseNotes: 'Notes',
      });
    });
    expect(useUpdateStatusStore.getState()).toMatchObject({
      phase: 'available',
      availableVersion: '1.2.3',
      releaseDate: '2026-12-24',
      feedReleaseNotes: 'Notes',
      updateModalOpen: true,
      manualCheckPending: false,
    });

    act(() => {
      callbacks.progress?.({ percent: 55, transferred: 55, total: 100, bytesPerSecond: 10 });
    });
    expect(useUpdateStatusStore.getState().phase).toBe('downloading');
    expect(useUpdateStatusStore.getState().progress?.percent).toBe(55);

    act(() => {
      callbacks.downloaded?.({ version: '1.2.3' });
    });
    expect(useUpdateStatusStore.getState().phase).toBe('downloaded');

    act(() => {
      callbacks.error?.({ message: 'Disk full' });
    });
    expect(useUpdateStatusStore.getState().phase).toBe('available');
    expect(useUpdateStatusStore.getState().errorMessage).toBe('Disk full');

    act(() => {
      callbacks.error?.('non-object');
    });
    expect(useUpdateStatusStore.getState().errorMessage).toBe('Update error');

    act(() => {
      callbacks.rollback?.({ message: 'Rolled back' });
    });
    expect(useUpdateStatusStore.getState().phase).toBe('rollback');
    expect(useUpdateStatusStore.getState().rollbackMessage).toBe('Rolled back');

    act(() => {
      callbacks.notAvailable?.();
    });
    expect(useUpdateStatusStore.getState().phase).toBe('up-to-date');

    unmount();
    for (const u of unsubs) {
      expect(u).toHaveBeenCalledTimes(1);
    }
  });
});
