import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Titlebar } from '@/renderer/components/Titlebar/Titlebar';
import { useUpdateStatusStore } from '@/renderer/stores/ui/updateStatusStore';

describe('Titlebar discreet update button', () => {
  beforeEach(() => {
    localStorage.clear();
    useUpdateStatusStore.getState().reset();
    vi.restoreAllMocks();
  });

  it('hides the update button when idle or up-to-date', () => {
    const { rerender } = render(<Titlebar />);
    expect(screen.queryByRole('button', { name: /update|restart|downloading/i })).toBeNull();

    useUpdateStatusStore.getState().setUpToDate();
    rerender(<Titlebar />);
    expect(screen.queryByRole('button', { name: /update|restart|downloading/i })).toBeNull();
  });

  it('hides the update button when the available version is dismissed', () => {
    useUpdateStatusStore.getState().setAvailable({ version: '1.2.3' });
    useUpdateStatusStore.getState().dismissAvailableVersion('1.2.3');
    render(<Titlebar />);
    expect(screen.queryByRole('button', { name: 'Update' })).toBeNull();
  });

  it('shows Update button when available and opens UpdateModal on click', () => {
    useUpdateStatusStore.getState().setAvailable({ version: '1.2.3' });
    render(<Titlebar />);
    const btn = screen.getByRole('button', { name: 'Update' });
    fireEvent.click(btn);
    expect(useUpdateStatusStore.getState().updateModalOpen).toBe(true);
  });

  it('shows Downloading percentage, Restart, and Update issue labels by phase', () => {
    useUpdateStatusStore.getState().setDownloadProgress({
      percent: 42.4,
      transferred: 42,
      total: 100,
      bytesPerSecond: 10,
    });
    const { rerender } = render(<Titlebar />);
    expect(screen.getByRole('button', { name: 'Downloading 42%' })).toBeTruthy();

    useUpdateStatusStore.getState().setDownloaded('1.2.3');
    rerender(<Titlebar />);
    expect(screen.getByRole('button', { name: 'Restart' })).toBeTruthy();

    useUpdateStatusStore.getState().setRollback('Rollback happened');
    rerender(<Titlebar />);
    expect(screen.getByRole('button', { name: 'Update issue' })).toBeTruthy();
  });
});
