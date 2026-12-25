import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '../../../test-utils';
import UpdateModal from '@/renderer/components/Updates/UpdateModal';
import { useUpdateStatusStore } from '@/renderer/stores/ui/updateStatusStore';

describe('UpdateModal', () => {
  const mockGetReleaseNotes = vi.fn();
  const mockDownloadUpdate = vi.fn();
  const mockInstallUpdate = vi.fn();
  const mockCheckForUpdates = vi.fn();

  beforeEach(() => {
    localStorage.clear();
    useUpdateStatusStore.getState().reset();
    vi.clearAllMocks();

    mockGetReleaseNotes.mockResolvedValue({
      version: '1.2.3',
      summary: 'Faster startup updates.',
      body: '### Added\n- Splash auto-update',
      source: 'remote',
    });
    mockDownloadUpdate.mockResolvedValue(undefined);
    mockInstallUpdate.mockResolvedValue(undefined);
    mockCheckForUpdates.mockResolvedValue(undefined);

    (window as unknown as { electron: Record<string, unknown> }).electron = {
      ...(window as unknown as { electron?: Record<string, unknown> }).electron,
      getReleaseNotes: mockGetReleaseNotes,
      downloadUpdate: mockDownloadUpdate,
      installUpdate: mockInstallUpdate,
      checkForUpdates: mockCheckForUpdates,
    };
  });

  it('fetches and renders remote release notes when opened', async () => {
    useUpdateStatusStore.getState().setAvailable({ version: '1.2.3', releaseDate: '2026-12-24' });
    useUpdateStatusStore.getState().setUpdateModalOpen(true);

    render(<UpdateModal />);
    await waitFor(() => {
      expect(mockGetReleaseNotes).toHaveBeenCalledWith('1.2.3');
    });
    expect(await screen.findByText('Faster startup updates.')).toBeTruthy();
    expect(screen.getByText('Splash auto-update')).toBeTruthy();
    const link = screen.getByRole('link', { name: /view full changelog/i });
    expect(link.getAttribute('href')).toBe(
      'https://github.com/Concord-Voice/Desktop/blob/main/CHANGELOG.md'
    );
  });

  it('triggers downloadUpdate when Download Update is clicked', async () => {
    useUpdateStatusStore.getState().setAvailable({ version: '1.2.3' });
    useUpdateStatusStore.getState().setUpdateModalOpen(true);

    render(<UpdateModal />);
    fireEvent.click(screen.getByRole('button', { name: 'Download Update' }));
    await waitFor(() => {
      expect(mockDownloadUpdate).toHaveBeenCalledTimes(1);
    });
  });

  it('shows progress bar while downloading', () => {
    useUpdateStatusStore.getState().setAvailable({ version: '1.2.3' });
    useUpdateStatusStore.getState().setDownloadProgress({
      percent: 67,
      transferred: 67,
      total: 100,
      bytesPerSecond: 10,
    });
    useUpdateStatusStore.getState().setUpdateModalOpen(true);

    render(<UpdateModal />);
    expect(screen.getByText('67%')).toBeTruthy();
    expect(screen.getByRole('progressbar', { name: 'Update download progress' })).toBeTruthy();
  });

  it('triggers installUpdate when Restart to Update is clicked', () => {
    useUpdateStatusStore.getState().setDownloaded('1.2.3');
    useUpdateStatusStore.getState().setUpdateModalOpen(true);

    render(<UpdateModal />);
    fireEvent.click(screen.getByRole('button', { name: 'Restart to Update' }));
    expect(mockInstallUpdate).toHaveBeenCalledTimes(1);
  });

  it('shows Retry button on rollback and calls checkForUpdates', async () => {
    useUpdateStatusStore.getState().setRollback('Reverted after crash loop');
    useUpdateStatusStore.getState().setUpdateModalOpen(true);

    render(<UpdateModal />);
    expect(screen.getByText('Reverted after crash loop')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => {
      expect(mockCheckForUpdates).toHaveBeenCalledTimes(1);
    });
  });

  it('persists valid semver dismiss with timestamp and rejects invalid versions', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    useUpdateStatusStore.getState().setAvailable({ version: '1.2.3' });
    useUpdateStatusStore.getState().setUpdateModalOpen(true);

    render(<UpdateModal />);
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    const saved = JSON.parse(localStorage.getItem('concord:update-banner-dismissed') ?? '{}');
    expect(saved.version).toBe('1.2.3');
    expect(typeof saved.at).toBe('number');
    expect(useUpdateStatusStore.getState().updateModalOpen).toBe(false);

    localStorage.removeItem('concord:update-banner-dismissed');
    useUpdateStatusStore.getState().dismissAvailableVersion('../evil');
    expect(localStorage.getItem('concord:update-banner-dismissed')).toBeNull();
    warnSpy.mockRestore();
  });
});
