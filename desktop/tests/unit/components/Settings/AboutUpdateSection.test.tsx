import { render, screen, fireEvent, userEvent, within, act } from '../../../test-utils';
import { vi } from 'vitest';
import { resetAllStores } from '../../../helpers/store-helpers';
import { _resetBootConnectionForTesting } from '@/renderer/services/system/bootConnection';
import { SAAS_SERVICE_ID } from '@/shared/connectionIdentity';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { FREE_ENTITLEMENT, useSubscriptionStore } from '@/renderer/stores/auth/subscriptionStore';
import { useUpdateStatusStore } from '@/renderer/stores/ui/updateStatusStore';

// Partial mock: `resetAllStores` (store-helpers) imports every store, and the apiClient
// chain reads API_BASE/WS_BASE from this module at import time.
vi.mock('@/renderer/config', async (importOriginal) => ({
  ...(await importOriginal<typeof ConfigModule>()),
  SPA_VERSION: 'a'.repeat(40),
}));

const eventCallbacks: Record<string, (...args: unknown[]) => void> = {};

const mockCheckForUpdates = vi.fn().mockResolvedValue(undefined);
const mockDownloadUpdate = vi.fn().mockResolvedValue(undefined);
const mockInstallUpdate = vi.fn();
const mockGetAutoUpdate = vi.fn().mockResolvedValue({
  enabled: true,
  effective: true,
  lockedByChannel: false,
  channel: 'stable',
});
const mockSetAutoUpdate = vi.fn().mockResolvedValue({
  ok: true,
  state: { enabled: false, effective: false, lockedByChannel: false, channel: 'stable' },
});
const mockGetUpdateChannel = vi
  .fn()
  .mockResolvedValue({ channel: 'prerelease', launchChannel: 'prerelease' });
const mockSetUpdateChannel = vi.fn().mockResolvedValue({
  ok: true,
  channel: 'stable',
  launchChannel: 'prerelease',
  restartRequired: true,
});
const mockRelaunchApp = vi.fn().mockResolvedValue(undefined);
const mockGetDeveloperMode = vi.fn().mockResolvedValue(false);
const mockSetDeveloperMode = vi.fn().mockResolvedValue(undefined);

const mockWriteClipboard = vi.fn().mockResolvedValue(undefined);
const mockGetUpdateLogPath = vi
  .fn()
  .mockResolvedValue('/Users/test/Library/Logs/ConcordVoice/update-2026-03-25.log');

// SPA (UI) update axis mocks — default: on remote, up to date.
const mockSpaCheckForUpdate = vi.fn().mockResolvedValue({
  currentMode: 'remote',
  remoteAvailable: true,
  newerBytesAvailable: false,
  reason: 'remote SPA compatible',
});
const mockSpaReloadLatest = vi.fn().mockResolvedValue({ mode: 'remote', changed: true });

beforeEach(() => {
  resetAllStores();
  _resetBootConnectionForTesting();
  mockGetAutoUpdate.mockResolvedValue({
    enabled: true,
    effective: true,
    lockedByChannel: false,
    channel: 'stable',
  });
  mockSetAutoUpdate.mockResolvedValue({
    ok: true,
    state: { enabled: false, effective: false, lockedByChannel: false, channel: 'stable' },
  });
  mockGetUpdateChannel.mockResolvedValue({ channel: 'prerelease', launchChannel: 'prerelease' });
  mockSetUpdateChannel.mockResolvedValue({
    ok: true,
    channel: 'stable',
    launchChannel: 'prerelease',
    restartRequired: true,
  });
  // window.electron is already defined as writable in setup.ts — just assign
  (window as any).electron = {
    ...window.electron,
    connection: undefined,
    getVersion: vi.fn().mockResolvedValue('0.2.0-beta.1'),
    getPlatform: vi.fn().mockResolvedValue('darwin'),
    getSystemInfo: vi.fn().mockResolvedValue({
      platform: 'darwin',
      arch: 'arm64',
      electronVersion: '33.0.0',
      chromiumVersion: '128.0.0',
      nodeVersion: '20.0.0',
    }),
    getAutoUpdate: mockGetAutoUpdate,
    setAutoUpdate: mockSetAutoUpdate,
    onUpdateAutoUpdateChanged: vi.fn((cb: (...args: unknown[]) => void) => {
      eventCallbacks.updateAutoUpdateChanged = cb;
      return vi.fn();
    }),
    getUpdateChannel: mockGetUpdateChannel,
    setUpdateChannel: mockSetUpdateChannel,
    onUpdateChannelChanged: vi.fn((cb) => {
      eventCallbacks.updateChannelChanged = cb;
      return vi.fn();
    }),
    relaunchApp: mockRelaunchApp,
    checkForUpdates: mockCheckForUpdates,
    downloadUpdate: mockDownloadUpdate,
    installUpdate: mockInstallUpdate,
    getDeveloperMode: mockGetDeveloperMode,
    setDeveloperMode: mockSetDeveloperMode,
    writeClipboard: mockWriteClipboard,
    getUpdateLogPath: mockGetUpdateLogPath,
    spaUpdate: {
      checkForUpdate: mockSpaCheckForUpdate,
      reloadLatest: mockSpaReloadLatest,
    },
    onUpdateAvailable: vi.fn((cb) => {
      eventCallbacks.updateAvailable = cb;
      return vi.fn();
    }),
    onUpdateNotAvailable: vi.fn((cb) => {
      eventCallbacks.updateNotAvailable = cb;
      return vi.fn();
    }),
    onUpdateDownloadProgress: vi.fn((cb) => {
      eventCallbacks.downloadProgress = cb;
      return vi.fn();
    }),
    onUpdateDownloaded: vi.fn((cb) => {
      eventCallbacks.updateDownloaded = cb;
      return vi.fn();
    }),
    onUpdateError: vi.fn((cb) => {
      eventCallbacks.updateError = cb;
      return vi.fn();
    }),
  };
});

import AboutUpdateSection, {
  resolveSpaSignal,
} from '@/renderer/components/Settings/AboutUpdateSection';

import type * as ConfigModule from '@/renderer/config';
describe('resolveSpaSignal (pure Interface-signal derivation)', () => {
  it('surfaces an available UI update at rest on prerelease (no check needed)', () => {
    expect(resolveSpaSignal('newer-available', false, 'prerelease')).toEqual({
      variant: 'available',
      text: 'Interface update available',
      showLoad: true,
    });
  });

  it('stays clean at rest for every non-available state on prerelease (returns null before a check)', () => {
    for (const s of ['on-latest', 'on-bundled', 'error', 'idle', 'checking'] as const) {
      expect(resolveSpaSignal(s, false, 'prerelease')).toBeNull();
    }
  });

  it('confirms up-to-date only after a check on prerelease', () => {
    expect(resolveSpaSignal('on-latest', true, 'prerelease')).toEqual({
      variant: 'up-to-date',
      text: 'Interface is up to date',
      showLoad: false,
    });
  });

  it('maps offline/error/idle to actionable rows after a check on prerelease', () => {
    expect(resolveSpaSignal('on-bundled', true, 'prerelease')).toEqual({
      variant: 'available',
      text: 'Offline fallback UI',
      showLoad: true,
    });
    expect(resolveSpaSignal('error', true, 'prerelease')).toMatchObject({
      variant: 'error',
      showLoad: true,
    });
    expect(resolveSpaSignal('idle', true, 'prerelease')).toMatchObject({
      variant: 'available',
      showLoad: true,
    });
  });

  it('never shows a row while a check is in flight on prerelease', () => {
    expect(resolveSpaSignal('checking', true, 'prerelease')).toBeNull();
  });

  it.each(['stable', 'pilot'] as const)(
    'stays null at rest and returns clean built-in up-to-date after check on %s (never Offline fallback UI)',
    (channel) => {
      for (const s of [
        'newer-available',
        'on-latest',
        'on-bundled',
        'error',
        'idle',
        'checking',
      ] as const) {
        expect(resolveSpaSignal(s, false, channel)).toBeNull();
        expect(resolveSpaSignal(s, true, channel)).toEqual({
          variant: 'up-to-date',
          text: 'Built-in interface is up to date',
          showLoad: false,
        });
      }
    }
  );
});

describe('AboutUpdateSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const key of Object.keys(eventCallbacks)) delete eventCallbacks[key];
  });

  it('renders Client Info section title', () => {
    render(<AboutUpdateSection />);
    expect(screen.getByText('Client Info')).toBeInTheDocument();
  });
  it('renders App Version label', () => {
    render(<AboutUpdateSection />);
    expect(screen.getByText('App Version')).toBeInTheDocument();
  });
  it('renders legal document entries for all canonical source documents', () => {
    render(<AboutUpdateSection />);
    expect(screen.getByText('License', { selector: 'summary' })).toBeInTheDocument();
    expect(screen.getByText('Privacy Policy', { selector: 'summary' })).toBeInTheDocument();
    expect(screen.getByText('Terms of Service', { selector: 'summary' })).toBeInTheDocument();
    expect(
      screen.getByText('Third-Party Attribution and Disclosure', { selector: 'summary' })
    ).toBeInTheDocument();
  });

  it('lists the developer agreements in the Developer section and opens their text', async () => {
    render(<AboutUpdateSection />);
    const developer = document.getElementById('section-developer') as HTMLElement;
    expect(developer).not.toBeNull();
    for (const [label, heading] of [
      ['Contributor License Agreement', 'Concord Voice Contributor License Agreement'],
      ['Add-on and Integration Permission', 'Concord Voice Add-on and Integration Permission'],
    ]) {
      const summary = within(developer).getByText(label, { selector: 'summary' });
      fireEvent.click(summary);
      const details = summary.closest('details') as HTMLDetailsElement;
      await vi.waitFor(() =>
        expect(details.querySelector('.about-legal-content')?.textContent).toContain(heading)
      );
    }
  });

  it('shows the formatted Third-Party Services section in the bundled NOTICE', async () => {
    render(<AboutUpdateSection />);
    const summary = screen.getByText('Third-Party Attribution and Disclosure', {
      selector: 'summary',
    });
    fireEvent.click(summary);
    const details = summary.closest('details') as HTMLDetailsElement;
    await vi.waitFor(() => {
      const content = within(details);
      expect(content.getByRole('heading', { name: 'Third-Party Services' })).toBeInTheDocument();
      expect(content.getByRole('heading', { name: 'Powered by KLIPY' })).toBeInTheDocument();
      expect(
        content.getByRole('heading', { name: 'Trademarks and Video Codecs' })
      ).toBeInTheDocument();
      expect(content.getByRole('heading', { name: 'Trademarks' })).toBeInTheDocument();
      expect(content.getByRole('heading', { name: 'Software Video Codecs' })).toBeInTheDocument();

      const text = (details.querySelector('.about-legal-content')?.textContent ?? '').replace(
        /\s+/g,
        ' '
      );
      expect(text).toContain('GIF search and delivery in Concord Voice is powered by KLIPY');
      expect(text).toContain(
        'Concord Voice is independently developed and is not affiliated with or endorsed by KLIPY.'
      );
      expect(text).toContain(
        'Concord Voice uses the names below only to identify graphics hardware and'
      );
      expect(text).toContain('included with Electron');

      expect(content.getByRole('link', { name: 'KLIPY Privacy Policy' })).toHaveAttribute(
        'href',
        'https://klipy.com/support/privacy-policy'
      );

      const tables = content.getAllByRole('table');
      const hasHeaders = (table: HTMLElement, expected: string[]) => {
        const headers = within(table)
          .getAllByRole('columnheader')
          .map((th) => th.textContent?.trim());
        return expected.every((label) => headers.includes(label));
      };

      const trademarksTable = tables.find((table) => hasHeaders(table, ['Name', 'Owner']));
      expect(trademarksTable).toBeDefined();
      const trademarksTableText = trademarksTable!.textContent ?? '';
      for (const term of ['Apple', 'Intel', 'NVIDIA', 'AMD', 'Qualcomm', 'Arm', 'AV1', 'VP8']) {
        expect(trademarksTableText).toContain(term);
      }

      const codecsTable = tables.find((table) => hasHeaders(table, ['Codec / Library', 'Role']));
      expect(codecsTable).toBeDefined();
      const codecsTableText = codecsTable!.textContent ?? '';
      for (const codec of ['OpenH264', 'FFmpeg', 'libvpx', 'libaom', 'dav1d']) {
        expect(codecsTableText).toContain(codec);
      }
    });
  });

  it('opens Privacy Policy content with its effective date', async () => {
    render(<AboutUpdateSection />);
    const summary = screen.getByText('Privacy Policy', { selector: 'summary' });
    const details = summary.closest('details') as HTMLDetailsElement;
    fireEvent.click(summary);
    expect(details.open).toBe(true);
    await vi.waitFor(() =>
      expect(details.querySelector('.about-legal-content')?.textContent).toContain(
        'Effective Date: November 30, 2026'
      )
    );
  });

  it('opens Terms of Service content with its effective date', async () => {
    render(<AboutUpdateSection />);
    const summary = screen.getByText('Terms of Service', { selector: 'summary' });
    const details = summary.closest('details') as HTMLDetailsElement;
    fireEvent.click(summary);
    expect(details.open).toBe(true);
    await vi.waitFor(() =>
      expect(details.querySelector('.about-legal-content')?.textContent).toContain(
        'Effective Date: November 30, 2026'
      )
    );
  });

  it('does not render a standalone inline Third-Party Services section in Client Info', async () => {
    render(<AboutUpdateSection />);
    await userEvent.setup().click(screen.getByText('Client Info'));
    expect(screen.getByText(/Legal (?:and|&) Attribution/i)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /Third-Party Services/i })).toBeNull();
    expect(screen.queryByText(/Powered by KLIPY/i)).toBeNull();
    expect(screen.queryByText(/Trademarks and video codecs/i)).toBeNull();
    expect(screen.queryByRole('link', { name: /KLIPY.*privacy|privacy.*KLIPY/i })).toBeNull();
  });

  it('shows owning-source privacy Markdown as headings rather than raw preformatted text', async () => {
    render(<AboutUpdateSection />);
    const user = userEvent.setup();
    await user.click(screen.getByText('Client Info'));
    await user.click(screen.getByText('Privacy Policy', { selector: 'summary' }));
    const details = screen
      .getByText('Privacy Policy', { selector: 'summary' })
      .closest('details') as HTMLDetailsElement;
    expect(within(details).getAllByRole('heading').length).toBeGreaterThan(0);
    expect(details.querySelector('pre.about-legal-content')).toBeNull();
  });

  it('includes System Permissions as an About subsection', () => {
    render(<AboutUpdateSection />);
    expect(document.getElementById('section-system-permissions')).toBeInstanceOf(
      HTMLDetailsElement
    );
    expect(screen.getByText('System Permissions')).toBeInTheDocument();
  });

  it('shortens full SPA build hashes in Client Info', () => {
    render(<AboutUpdateSection />);
    expect(screen.getByText('aaaaaaa')).toBeInTheDocument();
    expect(screen.queryByText('a'.repeat(40))).toBeNull();
  });

  it('renders app version after loading', async () => {
    render(<AboutUpdateSection />);
    await vi.waitFor(() => {
      expect(screen.getByText('v0.2.0-beta.1')).toBeInTheDocument();
    });
  });

  it('renders system info after loading', async () => {
    render(<AboutUpdateSection />);
    await vi.waitFor(() => {
      expect(screen.getByText('Platform')).toBeInTheDocument();
      expect(screen.getByText('macOS (ARM64)')).toBeInTheDocument();
    });
  });

  it('renders Electron version', async () => {
    render(<AboutUpdateSection />);
    await vi.waitFor(() => {
      expect(screen.getByText('v33.0.0')).toBeInTheDocument();
    });
  });

  it('renders Chromium version', async () => {
    render(<AboutUpdateSection />);
    await vi.waitFor(() => {
      expect(screen.getByText('v128.0.0')).toBeInTheDocument();
    });
  });

  it('renders Node.js version', async () => {
    render(<AboutUpdateSection />);
    await vi.waitFor(() => {
      expect(screen.getByText('v20.0.0')).toBeInTheDocument();
    });
  });

  it('formats win32 platform as Windows', async () => {
    (window as any).electron.getSystemInfo = vi.fn().mockResolvedValue({
      platform: 'win32',
      arch: 'x64',
      electronVersion: '33.0.0',
      chromiumVersion: '128.0.0',
      nodeVersion: '20.0.0',
    });
    render(<AboutUpdateSection />);
    await vi.waitFor(() => {
      expect(screen.getByText('Windows (x86_64)')).toBeInTheDocument();
    });
  });

  it('formats linux platform as Linux', async () => {
    (window as any).electron.getSystemInfo = vi.fn().mockResolvedValue({
      platform: 'linux',
      arch: 'x64',
      electronVersion: '33.0.0',
      chromiumVersion: '128.0.0',
      nodeVersion: '20.0.0',
    });
    render(<AboutUpdateSection />);
    await vi.waitFor(() => {
      expect(screen.getByText('Linux (x86_64)')).toBeInTheDocument();
    });
  });

  it('renders Update Settings section title', () => {
    render(<AboutUpdateSection />);
    expect(screen.getByText('Update Settings')).toBeInTheDocument();
  });
  it('Update Settings section is collapsed by default (#4)', () => {
    render(<AboutUpdateSection />);
    const details = screen.getByText('Update Settings').closest('details');
    expect(details?.hasAttribute('open')).toBe(false);
  });
  it('renders Update Channel picker instead of legacy pre-release toggle', async () => {
    const user = userEvent.setup();
    render(<AboutUpdateSection />);
    await user.click(screen.getByText('Update Settings'));
    expect(screen.getByRole('radiogroup', { name: 'Update Channel' })).toBeInTheDocument();
    expect(screen.queryByText('Allow Pre-release Updates')).toBeNull();
  });
  it('renders Check for Updates button', () => {
    render(<AboutUpdateSection />);
    expect(screen.getByText('Check for Updates')).toBeInTheDocument();
  });

  it('stays clean at rest — no up-to-date status rows before an explicit check', async () => {
    render(<AboutUpdateSection />);
    // Let the mount-time SPA refresh settle (it populates the Client Info chip,
    // not a status row).
    await vi.waitFor(() => {
      expect(screen.getByText('App Version')).toBeInTheDocument();
    });
    expect(screen.queryByText('Interface is up to date')).toBeNull();
    expect(screen.queryByText(/Client is up to date/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Load latest UI/ })).toBeNull();
    const clientInfo = screen.getByText('Client Info').closest('details') as HTMLElement;
    expect(within(clientInfo).queryByText('Interface')).toBeNull();
  });

  it('shows two clean signals (Interface + Client) after an explicit check', async () => {
    const user = userEvent.setup();
    render(<AboutUpdateSection />);
    await user.click(screen.getByText('Check for Updates'));
    // Interface confirmation appears once the SPA check resolves.
    await vi.waitFor(() => {
      expect(screen.getByText('Interface is up to date')).toBeInTheDocument();
    });
    // Client confirmation arrives via the centralized updateStatusStore.
    act(() => {
      useUpdateStatusStore.getState().setUpToDate();
    });
    await vi.waitFor(() => {
      expect(screen.getByText(/Client is up to date/)).toBeInTheDocument();
    });
  });

  it('calls checkForUpdates when button is clicked', async () => {
    const user = userEvent.setup();
    render(<AboutUpdateSection />);
    await user.click(screen.getByText('Check for Updates'));
    expect(mockCheckForUpdates).toHaveBeenCalled();
    expect(useUpdateStatusStore.getState().manualCheckPending).toBe(true);
  });

  it('checks desktop and interface updates from the unified button', async () => {
    const user = userEvent.setup();
    render(<AboutUpdateSection />);
    await user.click(screen.getByText('Check for Updates'));
    expect(mockCheckForUpdates).toHaveBeenCalledTimes(1);
    expect(mockSpaCheckForUpdate).toHaveBeenCalledTimes(2);
  });

  it('shows Checking text while checking for updates', async () => {
    const user = userEvent.setup();
    render(<AboutUpdateSection />);
    await user.click(screen.getByText('Check for Updates'));
    expect(screen.getByText('Checking...')).toBeInTheDocument();
  });

  it('disables button while checking', async () => {
    const user = userEvent.setup();
    render(<AboutUpdateSection />);
    await user.click(screen.getByText('Check for Updates'));
    expect(screen.getByText('Checking...')).toBeDisabled();
  });

  it('shows update available message from store', async () => {
    render(<AboutUpdateSection />);
    act(() => {
      useUpdateStatusStore.getState().setAvailable({ version: '0.3.0-beta.1' });
    });
    await vi.waitFor(() => {
      expect(screen.getByText('Update available: v0.3.0-beta.1')).toBeInTheDocument();
    });
  });

  it('shows Download button when update is available', async () => {
    render(<AboutUpdateSection />);
    act(() => {
      useUpdateStatusStore.getState().setAvailable({ version: '0.3.0-beta.1' });
    });
    await vi.waitFor(() => {
      expect(screen.getByText('Download')).toBeInTheDocument();
    });
  });

  it('calls downloadUpdate when Download is clicked', async () => {
    const user = userEvent.setup();
    render(<AboutUpdateSection />);
    act(() => {
      useUpdateStatusStore.getState().setAvailable({ version: '0.3.0-beta.1' });
    });
    await vi.waitFor(() => {
      expect(screen.getByText('Download')).toBeInTheDocument();
    });
    await user.click(screen.getByText('Download'));
    expect(mockDownloadUpdate).toHaveBeenCalled();
  });

  it('shows up-to-date message from store', async () => {
    render(<AboutUpdateSection />);
    act(() => {
      useUpdateStatusStore.getState().setUpToDate();
    });
    await vi.waitFor(() => {
      expect(screen.getByText(/up to date/)).toBeInTheDocument();
    });
  });

  it('shows install prompt when update is downloaded', async () => {
    render(<AboutUpdateSection />);
    act(() => {
      useUpdateStatusStore.getState().setDownloaded('0.3.0');
    });
    await vi.waitFor(() => {
      expect(screen.getByText('v0.3.0 ready to install')).toBeInTheDocument();
      expect(screen.getByText('Restart Now')).toBeInTheDocument();
    });
  });

  it('opens Update Settings from the App Version update indicator', async () => {
    const user = userEvent.setup();
    render(<AboutUpdateSection />);
    act(() => {
      useUpdateStatusStore.getState().setDownloaded('0.3.0');
    });
    const updateSettings = screen
      .getByText('Update Settings')
      .closest('details') as HTMLDetailsElement;

    expect(updateSettings.open).toBe(false);
    await user.click(await screen.findByRole('button', { name: /App update ready/i }));

    expect(updateSettings.open).toBe(true);
    expect(screen.getByText('Restart Now')).toBeInTheDocument();
  });

  it('calls installUpdate when Restart Now is clicked', async () => {
    const user = userEvent.setup();
    render(<AboutUpdateSection />);
    act(() => {
      useUpdateStatusStore.getState().setDownloaded('0.3.0');
    });
    await vi.waitFor(() => {
      expect(screen.getByText('Restart Now')).toBeInTheDocument();
    });
    await user.click(screen.getByText('Restart Now'));
    expect(mockInstallUpdate).toHaveBeenCalled();
  });

  it('shows error message from update error state', async () => {
    render(<AboutUpdateSection />);
    act(() => {
      useUpdateStatusStore.getState().setError('Network connection failed');
    });
    await vi.waitFor(() => {
      expect(screen.getByText('Update error: Network connection failed')).toBeInTheDocument();
    });
  });

  it('shows error when checkForUpdates throws', async () => {
    mockCheckForUpdates.mockRejectedValueOnce(new Error('Check failed'));
    const user = userEvent.setup();
    render(<AboutUpdateSection />);
    await user.click(screen.getByText('Check for Updates'));
    await vi.waitFor(() => {
      expect(screen.getByText('Update error: Failed to check for updates.')).toBeInTheDocument();
    });
  });

  it('shows last checked timestamp after receiving update event', async () => {
    render(<AboutUpdateSection />);
    act(() => {
      useUpdateStatusStore.getState().setUpToDate();
    });
    await vi.waitFor(() => {
      expect(screen.getByText(/Last checked:/)).toBeInTheDocument();
    });
  });

  // ─── Update Log path (#383) ──────────────────────────────────────

  it('renders Update Log label after loading', async () => {
    render(<AboutUpdateSection />);
    await vi.waitFor(() => {
      expect(screen.getByText('Update Log')).toBeInTheDocument();
    });
  });

  it('renders full log path', async () => {
    render(<AboutUpdateSection />);
    await vi.waitFor(() => {
      expect(
        screen.getByText('/Users/test/Library/Logs/ConcordVoice/update-2026-03-25.log')
      ).toBeInTheDocument();
    });
  });

  it('renders Copy Path button', async () => {
    render(<AboutUpdateSection />);
    await vi.waitFor(() => {
      expect(screen.getByText('Copy Path')).toBeInTheDocument();
    });
  });

  it('copies log path to clipboard and shows Copied', async () => {
    const user = userEvent.setup();
    render(<AboutUpdateSection />);
    await vi.waitFor(() => {
      expect(screen.getByText('Copy Path')).toBeInTheDocument();
    });
    await user.click(screen.getByText('Copy Path'));
    expect(mockWriteClipboard).toHaveBeenCalledWith(
      '/Users/test/Library/Logs/ConcordVoice/update-2026-03-25.log'
    );
    expect(screen.getByText('Copied')).toBeInTheDocument();
  });

  // --- Developer Mode (TEMPORARY — remove before BETA) ---
  it('renders Developer Mode toggle and reflects current pref', async () => {
    mockGetDeveloperMode.mockResolvedValueOnce(true);
    render(<AboutUpdateSection />);
    await vi.waitFor(() => {
      const toggle = screen.getByRole('checkbox', { name: /Developer Mode/i });
      expect((toggle as HTMLInputElement).checked).toBe(true);
    });
  });

  it('toggles Developer Mode and calls setDeveloperMode', async () => {
    const user = userEvent.setup();
    render(<AboutUpdateSection />);
    const toggle = await screen.findByRole('checkbox', { name: /Developer Mode/i });
    await user.click(toggle);
    expect(mockSetDeveloperMode).toHaveBeenCalledWith(true);
  });

  it('does not render log path row when getUpdateLogPath returns null', async () => {
    mockGetUpdateLogPath.mockResolvedValueOnce(null);
    render(<AboutUpdateSection />);
    // Wait for other content to load, then check log path is absent
    await vi.waitFor(() => {
      expect(screen.getByText('App Version')).toBeInTheDocument();
    });
    expect(screen.queryByText('Update Log')).toBeNull();
  });

  // ── SPA (UI) update axis ────────────────────────────────────────────────
  it('shows "Interface is up to date" for a remote SPA with no newer bytes (after check)', async () => {
    const user = userEvent.setup();
    render(<AboutUpdateSection />);
    await user.click(screen.getByText('Check for Updates'));
    await vi.waitFor(() => {
      expect(screen.getByText('Interface is up to date')).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: /Load latest UI/ })).toBeNull();
  });

  it('shows the offline-fallback notice + a Load latest UI button when on bundled (after check)', async () => {
    const bundled = {
      currentMode: 'bundled',
      remoteAvailable: true,
      newerBytesAvailable: null,
      reason: 'config fetch failed: timeout after 5000ms',
    };
    // Two resolutions: the mount refresh (hidden — no check yet) + the click.
    mockSpaCheckForUpdate.mockResolvedValueOnce(bundled).mockResolvedValueOnce(bundled);
    const user = userEvent.setup();
    render(<AboutUpdateSection />);
    await user.click(screen.getByText('Check for Updates'));
    await vi.waitFor(() => {
      expect(screen.getByText('Offline fallback UI')).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /Load latest UI/ })).toBeInTheDocument();
  });

  it('opens Update Settings from the SPA Build update indicator', async () => {
    const user = userEvent.setup();
    mockSpaCheckForUpdate.mockResolvedValueOnce({
      currentMode: 'remote',
      remoteAvailable: true,
      newerBytesAvailable: true,
      reason: 'remote SPA compatible',
    });
    render(<AboutUpdateSection />);
    const updateSettings = screen
      .getByText('Update Settings')
      .closest('details') as HTMLDetailsElement;

    expect(updateSettings.open).toBe(false);
    await user.click(await screen.findByRole('button', { name: /Interface update available/i }));

    expect(updateSettings.open).toBe(true);
    expect(screen.getByRole('button', { name: /Load latest UI/ })).toBeInTheDocument();
  });

  it('clicking "Load latest UI" calls spaUpdate.reloadLatest', async () => {
    // newer-available surfaces at rest, so the Load button is present without a check.
    mockSpaCheckForUpdate.mockResolvedValueOnce({
      currentMode: 'remote',
      remoteAvailable: true,
      newerBytesAvailable: true,
      reason: 'remote SPA compatible',
    });
    render(<AboutUpdateSection />);
    const btn = await screen.findByRole('button', { name: /Load latest UI/ });
    fireEvent.click(btn);
    await vi.waitFor(() => {
      expect(mockSpaReloadLatest).toHaveBeenCalledTimes(1);
    });
  });

  it('surfaces an available UI update at rest (no check needed) + a Load button', async () => {
    mockSpaCheckForUpdate.mockResolvedValueOnce({
      currentMode: 'remote',
      remoteAvailable: true,
      newerBytesAvailable: true,
      reason: 'remote SPA compatible',
    });
    render(<AboutUpdateSection />);
    await vi.waitFor(() => {
      expect(screen.getByText('Interface update available')).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /Load latest UI/ })).toBeInTheDocument();
  });

  it('degrades to an actionable error state when the SPA check fails (after check)', async () => {
    // Reject the mount refresh (hidden — no check yet) + the click's refresh.
    mockSpaCheckForUpdate
      .mockRejectedValueOnce(new Error('ipc failed'))
      .mockRejectedValueOnce(new Error('ipc failed'));
    const user = userEvent.setup();
    render(<AboutUpdateSection />);
    await user.click(screen.getByText('Check for Updates'));
    await vi.waitFor(() => {
      expect(screen.getByText("Couldn't check the interface")).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /Load latest UI/ })).toBeInTheDocument();
  });

  it('renders every section collapsed on first visit (#2365)', () => {
    render(<AboutUpdateSection />);
    const id = 'section-client-info';
    expect(document.getElementById(id), `${id} should be rendered`).not.toBeNull();
    const open = Array.from(document.querySelectorAll('details.settings-collapsible[open]')).map(
      (el) => el.id || '(no id)'
    );
    expect(
      open,
      `expected no Settings section to be open on first visit, but these are open: ${open.join(', ')}`
    ).toEqual([]);
  });

  // ── Non-prerelease bundled UI signal + channel picker integration (#95) ─
  it.each(['stable', 'pilot'] as const)(
    'shows "Built-in interface is up to date" without Load button on %s even when spaUpdate reports bundled',
    async (channel) => {
      mockGetUpdateChannel.mockResolvedValue({ channel, launchChannel: channel });
      const bundled = {
        currentMode: 'bundled',
        remoteAvailable: true,
        newerBytesAvailable: true,
        reason: 'bundled fallback',
      };
      mockSpaCheckForUpdate.mockResolvedValue(bundled);

      const user = userEvent.setup();
      render(<AboutUpdateSection />);

      // Wait for getUpdateChannel mount effect so launchChannel settles before check.
      await vi.waitFor(() => {
        expect(mockGetUpdateChannel).toHaveBeenCalled();
      });
      expect(screen.queryByRole('button', { name: /Interface update available/i })).toBeNull();

      await user.click(screen.getByText('Check for Updates'));
      await vi.waitFor(() => {
        expect(screen.getByText('Built-in interface is up to date')).toBeInTheDocument();
      });
      expect(screen.queryByText('Offline fallback UI')).toBeNull();
      expect(screen.queryByRole('button', { name: /Load latest UI/ })).toBeNull();
    }
  );

  it('switches channel via UpdateChannelPicker, shows restart banner across prerelease boundary, and relaunches', async () => {
    useAuthStore.getState().setAccessToken('tok-123');
    useSubscriptionStore.getState().setEntitlement({ ...FREE_ENTITLEMENT, tier: 'premium' });
    (window as any).electron.connection = {
      whoAmI: () => ({
        connectionId: 'AAAAAAAAAAAAAAAAAAAAAA',
        generation: 1,
        serviceId: SAAS_SERVICE_ID,
        kind: 'saas',
        apiOrigin: 'https://concordvoice.com',
      }),
    };
    mockGetUpdateChannel.mockResolvedValue({ channel: 'stable', launchChannel: 'stable' });
    mockSetUpdateChannel.mockResolvedValueOnce({
      ok: true,
      channel: 'prerelease',
      launchChannel: 'stable',
      restartRequired: true,
    });

    const user = userEvent.setup();
    render(<AboutUpdateSection />);
    await user.click(screen.getByText('Update Settings'));

    await vi.waitFor(() => {
      expect(screen.getByRole('radio', { name: 'Stable' })).toBeChecked();
    });

    await user.click(screen.getByRole('radio', { name: 'Pre-Release' }));
    expect(mockSetUpdateChannel).toHaveBeenCalledWith('prerelease');

    await vi.waitFor(() => {
      expect(
        screen.getByText('Restart Concord Voice to switch the interface channel.')
      ).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: 'Restart Now' }));
    expect(mockRelaunchApp).toHaveBeenCalledTimes(1);
  });

  it('handles onUpdateChannelChanged pilot-ineligible push and shows fallback banner', async () => {
    mockGetUpdateChannel.mockResolvedValue({ channel: 'pilot', launchChannel: 'pilot' });
    (window as any).electron.getVersion = vi.fn().mockResolvedValue('0.7.0-pilot.2');

    const user = userEvent.setup();
    render(<AboutUpdateSection />);
    await user.click(screen.getByText('Update Settings'));

    await vi.waitFor(() => {
      expect(screen.getByRole('radio', { name: 'Pilot' })).toBeChecked();
    });

    eventCallbacks.updateChannelChanged({
      channel: 'stable',
      launchChannel: 'pilot',
      reason: 'pilot-ineligible',
    });

    await vi.waitFor(() => {
      expect(screen.getByRole('radio', { name: 'Stable' })).toBeChecked();
      expect(
        screen.getByText(/Pilot access is no longer active for this account\. Switched to Stable/)
      ).toBeInTheDocument();
    });
  });

  it.each([
    ['busy', 'Cannot switch channels while an update is downloading or installing.'],
    ['not-saas', 'Pilot is only available on Concord Voice (SaaS).'],
    ['persist-failed', 'Could not save your update channel preference. Please try again.'],
  ] as const)('surfaces setUpdateChannel %s failure feedback', async (reason, expectedMessage) => {
    mockGetUpdateChannel.mockResolvedValue({ channel: 'stable', launchChannel: 'stable' });
    mockSetUpdateChannel.mockResolvedValueOnce({ ok: false, reason });

    const user = userEvent.setup();
    render(<AboutUpdateSection />);
    await user.click(screen.getByText('Update Settings'));

    await vi.waitFor(() => {
      expect(screen.getByRole('radio', { name: 'Stable' })).toBeChecked();
    });

    await user.click(screen.getByRole('radio', { name: 'Pre-Release' }));
    await vi.waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(expectedMessage);
    });
  });

  it('surfaces error feedback when setUpdateChannel rejects', async () => {
    mockGetUpdateChannel.mockResolvedValue({ channel: 'stable', launchChannel: 'stable' });
    mockSetUpdateChannel.mockRejectedValueOnce(new Error('IPC error'));

    const user = userEvent.setup();
    render(<AboutUpdateSection />);
    await user.click(screen.getByText('Update Settings'));

    await vi.waitFor(() => {
      expect(screen.getByRole('radio', { name: 'Stable' })).toBeChecked();
    });

    await user.click(screen.getByRole('radio', { name: 'Pre-Release' }));
    await vi.waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Could not update your channel preference. Please try again.'
      );
    });
  });

  it('omits UpdateChannelPicker gracefully on a pre-45 shell without getUpdateChannel', async () => {
    (window as any).electron.getUpdateChannel = undefined;

    const user = userEvent.setup();
    render(<AboutUpdateSection />);
    await user.click(screen.getByText('Update Settings'));

    expect(screen.queryByRole('radiogroup', { name: 'Update Channel' })).toBeNull();
    await user.click(screen.getByText('Check for Updates'));
    await vi.waitFor(() => {
      expect(screen.getByText('Built-in interface is up to date')).toBeInTheDocument();
    });
  });

  it('allows toggling auto-update off on stable and displays Hosted vs self-hosted warning', async () => {
    const user = userEvent.setup();
    render(<AboutUpdateSection />);
    await user.click(screen.getByText('Update Settings'));

    const toggle = await screen.findByRole('switch', { name: 'Automatic Updates on Startup' });
    expect(toggle).toBeChecked();
    expect(toggle).not.toBeDisabled();

    await user.click(toggle);
    await vi.waitFor(() => {
      expect(mockSetAutoUpdate).toHaveBeenCalledWith(false);
    });
    const note = await screen.findByRole('note');
    expect(note).toHaveTextContent('Hosted Concord Voice Network');
    expect(note).toHaveTextContent('Self-hosted servers');
  });

  it('locks auto-update toggle checked and disabled on prerelease and pilot channels', async () => {
    mockGetAutoUpdate.mockResolvedValue({
      enabled: false,
      effective: true,
      lockedByChannel: true,
      channel: 'pilot',
    });
    const user = userEvent.setup();
    render(<AboutUpdateSection />);
    await user.click(screen.getByText('Update Settings'));

    const toggle = await screen.findByRole('switch', { name: 'Automatic Updates on Startup' });
    expect(toggle).toBeChecked();
    expect(toggle).toBeDisabled();
    expect(
      screen.getByText(/Automatic updates are required on Pre-Release and Pilot channels/i)
    ).toBeInTheDocument();
  });
});
