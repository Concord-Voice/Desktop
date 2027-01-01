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
    expect(screen.getByRole('heading', { level: 3, name: 'Added' })).toBeInTheDocument();
    const link = screen.getByRole('link', { name: /view full changelog/i });
    expect(link.getAttribute('href')).toBe(
      'https://github.com/Concord-Voice/Desktop/blob/main/CHANGELOG.md'
    );
  });

  it.each(['2026-12-24T02:30:16.000Z', '2028-02-29T23:45:16-04:00'])(
    'formats %s with the renderer locale short date and time',
    (timestamp) => {
      const expected = new Intl.DateTimeFormat(undefined, {
        dateStyle: 'short',
        timeStyle: 'short',
      }).format(new Date(timestamp));
      useUpdateStatusStore.getState().setAvailable({ version: '1.2.3', releaseDate: timestamp });
      useUpdateStatusStore.getState().setUpdateModalOpen(true);

      render(<UpdateModal />);
      expect(screen.getByText(`Released ${expected}`)).toBeInTheDocument();
    }
  );

  it('preserves a date-only release date as a local calendar day', () => {
    const expected = new Intl.DateTimeFormat(undefined, { dateStyle: 'short' }).format(
      new Date(2026, 11, 24)
    );
    useUpdateStatusStore.getState().setAvailable({ version: '1.2.3', releaseDate: '2026-12-24' });
    useUpdateStatusStore.getState().setUpdateModalOpen(true);

    render(<UpdateModal />);
    expect(screen.getByText(`Released ${expected}`)).toBeInTheDocument();
  });

  it.each(['not-a-date', '2026-02-31', '2026-02-29T12:00:00.000Z', '2026-04-31T23:15:00+03:00'])(
    'hides the invalid release date %s',
    (releaseDate) => {
      useUpdateStatusStore.getState().setAvailable({ version: '1.2.3', releaseDate });
      useUpdateStatusStore.getState().setUpdateModalOpen(true);

      render(<UpdateModal />);
      expect(screen.queryByText(/^Released /)).not.toBeInTheDocument();
    }
  );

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

  it('does not duplicate summary when body starts with summary and retries after unavailable', async () => {
    mockGetReleaseNotes
      .mockResolvedValueOnce({
        version: '2.0.0',
        summary: '',
        body: '',
        source: 'unavailable',
      })
      .mockResolvedValueOnce({
        version: '2.0.0',
        summary: 'Single preamble.',
        body: 'Single preamble.\n\n### Added\n- Feature X',
        source: 'remote',
      });

    useUpdateStatusStore.getState().setAvailable({ version: '2.0.0' });
    useUpdateStatusStore.getState().setUpdateModalOpen(true);
    const { rerender } = render(<UpdateModal />);
    await waitFor(() => {
      expect(mockGetReleaseNotes).toHaveBeenCalledTimes(1);
    });
    expect(await screen.findByText(/Release notes are unavailable right now/)).toBeTruthy();

    useUpdateStatusStore.getState().setUpdateModalOpen(false);
    rerender(<UpdateModal />);
    useUpdateStatusStore.getState().setUpdateModalOpen(true);
    rerender(<UpdateModal />);
    await waitFor(() => {
      expect(mockGetReleaseNotes).toHaveBeenCalledTimes(2);
    });
    expect(await screen.findAllByText('Single preamble.')).toHaveLength(1);
  });

  it('renders clean checking and up-to-date states', () => {
    useUpdateStatusStore.getState().setChecking();
    useUpdateStatusStore.getState().setUpdateModalOpen(true);
    const { rerender } = render(<UpdateModal />);
    expect(screen.getByText('Checking for Updates')).toBeTruthy();

    useUpdateStatusStore.getState().setUpToDate();
    rerender(<UpdateModal />);
    expect(screen.getByText("You're Up to Date")).toBeTruthy();
  });
});
