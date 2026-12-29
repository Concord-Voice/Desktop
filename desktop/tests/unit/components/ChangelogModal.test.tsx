import { describe, it, expect, beforeEach, vi } from 'vitest';
// test-utils wraps ModalProvider: the modal registers in the ModalContext stack.
import { render, screen, fireEvent, waitFor } from '../../test-utils';
import ChangelogModalHost, {
  ChangelogModal,
} from '../../../src/renderer/components/ChangelogModal/ChangelogModal';
import { useChangelogStore } from '../../../src/renderer/stores/ui/changelogStore';
import { useAuthStore } from '../../../src/renderer/stores/auth/authStore';
import { useAttestationFailureStore } from '../../../src/renderer/stores/auth/attestationFailureStore';
import { useClientConfigStore } from '../../../src/renderer/stores/ui/clientConfigStore';
import { resetAllStores } from '../../helpers/store-helpers';
import type { ChangelogSection } from '../../../src/renderer/services/system/changelog';

vi.mock('virtual:concord-changelog', () => ({
  default: `# Changelog

This introduction must never appear in an update prompt.

## [Unreleased]

Pending work must never appear in an update prompt.

## [0.7.0] - 2026-12-24

Current release preamble.

### Added

- Current feature.

### Fixed

- Current fix.

## [0.6.2] - 2026-12-23

Intermediate release preamble.

### Changed

- Intermediate change.

## [0.6.1] - 2026-12-22

Older release preamble.

### Security

- Older security update.

## [0.6.0] - 2026-12-21

Excluded old release preamble.

### Fixed

- Excluded old fix.

## [0.7.1] - 2026-12-25

Excluded newer release preamble.

### Added

- Excluded newer feature.
`,
}));

// tests/setup.ts polyfills showModal(), and :modal matches only a dialog it
// opened, so the dialog's modality is observable without a local stub.
beforeEach(() => {
  resetAllStores();
  vi.restoreAllMocks();
});

const section = (version: string, body: string, preamble = ''): ChangelogSection => ({
  version,
  label: version,
  date: '2026-07-01',
  body,
  preamble,
});

describe('ChangelogModal (presentational)', () => {
  it('renders a modal dialog with labelled title, describedby summary, and initial focus on the close button', () => {
    render(
      <ChangelogModal
        currentVersion="0.2.21"
        sections={[section('0.2.21', 'body text')]}
        onDismiss={() => {}}
      />
    );
    const dialog = screen.getByRole('dialog');
    expect(dialog.matches(':modal'), 'opened with showModal()').toBe(true);
    expect(dialog).toHaveAttribute('aria-labelledby', 'changelog-modal-title');
    expect(dialog).toHaveAttribute('aria-describedby', 'changelog-modal-summary');
    expect(screen.getByText(/What's new in v0\.2\.21/)).toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /got it/i }));
  });

  it('shows one current summary and aggregate counts above a collapsed details disclosure', () => {
    render(
      <ChangelogModal
        currentVersion="0.7.0"
        sections={[
          section(
            '0.7.0',
            'Current release preamble.\n\n### Added\n- Current feature.\n\n### Fixed\n- Current fix.',
            'Current release preamble.'
          ),
          section(
            '0.6.2',
            'Intermediate release preamble.\n\n### Changed\n- Intermediate change.',
            'Intermediate release preamble.'
          ),
        ]}
        onDismiss={() => {}}
      />
    );
    expect(screen.getAllByText('Current release preamble.')).toHaveLength(1);
    expect(screen.getByText('1 new feature')).toBeInTheDocument();
    expect(screen.getByText('1 change')).toBeInTheDocument();
    expect(screen.getByText('1 bug fix')).toBeInTheDocument();
    const details = screen
      .getByText('View update details')
      .closest('details') as HTMLDetailsElement;
    expect(details).not.toBeNull();
    expect(details.open).toBe(false);
    expect(screen.queryByRole('region', { name: /release notes/i })).not.toBeInTheDocument();
  });

  it('expands a single disclosure with selected versions and release details', async () => {
    render(
      <ChangelogModal
        currentVersion="0.7.0"
        sections={[
          section(
            '0.7.0',
            'Current release preamble.\n\n### Added\n- Current feature.\n\n### Fixed\n- Current fix.',
            'Current release preamble.'
          ),
          section(
            '0.6.2',
            'Intermediate release preamble.\n\n### Changed\n- Intermediate change.',
            'Intermediate release preamble.'
          ),
          section(
            '0.6.1',
            'Older release preamble.\n\n### Security\n- Older security update.',
            'Older release preamble.'
          ),
        ]}
        onDismiss={() => {}}
      />
    );
    fireEvent.click(screen.getByText('View update details'));
    const region = await screen.findByRole('region', { name: /release notes/i });
    expect(
      screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)
    ).toEqual([
      expect.stringContaining('v0.7.0'),
      expect.stringContaining('v0.6.2'),
      expect.stringContaining('v0.6.1'),
    ]);
    expect(
      screen.getAllByRole('heading', { level: 4 }).map((heading) => heading.textContent)
    ).toEqual(['Added', 'Fixed', 'Changed', 'Security']);
    expect(region).toHaveTextContent('Current feature.');
    expect(region).toHaveTextContent('Intermediate release preamble.');
    expect(region).toHaveTextContent('Intermediate change.');
    expect(region).toHaveTextContent('Older release preamble.');
    expect(region).toHaveTextContent('Older security update.');
    expect(screen.getAllByText('Current release preamble.')).toHaveLength(1);
  });

  it('includes every release even when the upgrade spans more than twelve versions', async () => {
    const versions = Array.from({ length: 14 }, (_, i) => `0.7.${14 - i}`);
    const sections = versions.map((version) => section(version, `Changes for ${version}`));
    render(<ChangelogModal currentVersion="0.7.14" sections={sections} onDismiss={() => {}} />);
    fireEvent.click(screen.getByText('View update details'));
    const region = await screen.findByRole('region', { name: /release notes/i });
    for (const version of versions) {
      expect(region).toContainElement(screen.getByText(`Changes for ${version}`));
    }
  });

  it('shows compact fallback copy when sections are empty', () => {
    render(<ChangelogModal currentVersion="0.2.21" sections={[]} onDismiss={() => {}} />);
    expect(screen.getByText(/updated to v0\.2\.21/i)).toBeInTheDocument();
    expect(document.querySelector('details')).toBeNull();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it('does NOT render a MentionChip for mention-looking changelog text', async () => {
    render(
      <ChangelogModal
        currentVersion="0.2.21"
        sections={[
          section('0.2.21', '@mention notification routing improvements\n\n### Fixed\n- Detail.'),
        ]}
        onDismiss={() => {}}
      />
    );
    fireEvent.click(screen.getByText('View update details'));
    await screen.findByRole('region', { name: /release notes/i });
    expect(document.querySelector('.mention-chip')).toBeNull();
    expect(screen.getByText(/@mention notification routing/)).toBeInTheDocument();
  });

  it('renders legacy bodies and safe links only after details are opened', async () => {
    render(
      <ChangelogModal
        currentVersion="0.2.21"
        sections={[
          section('0.2.21', 'See [#2000](https://github.com/Concord-Voice/Desktop/pull/2000).'),
        ]}
        onDismiss={() => {}}
      />
    );
    expect(screen.queryByText(/#2000/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('View update details'));
    const region = await screen.findByRole('region', { name: /release notes/i });
    expect(region.querySelector('a')).not.toBeNull();
    expect(screen.getByText(/#2000/)).toBeInTheDocument();
  });

  it('keeps expanded notes reachable from the dialog keyboard path', async () => {
    render(
      <ChangelogModal
        currentVersion="0.2.40"
        sections={[
          section(
            '0.2.40',
            'Summary with no links.\n\n### Fixed\n- Detail.',
            'Summary with no links.'
          ),
        ]}
        onDismiss={() => {}}
      />
    );
    fireEvent.click(screen.getByText('View update details'));
    const notes = await screen.findByRole('region', { name: /release notes/i });
    expect(notes).not.toHaveAttribute('tabindex');
    expect(screen.getByRole('dialog')).toContainElement(
      screen.getByRole('button', { name: /got it/i })
    );
  });

  it('calls onDismiss when the close button is clicked', () => {
    const onDismiss = vi.fn();
    render(<ChangelogModal currentVersion="0.2.21" sections={[]} onDismiss={onDismiss} />);
    fireEvent.click(screen.getByRole('button', { name: /got it/i }));
    expect(onDismiss).toHaveBeenCalled();
  });

  it('bridges native dialog close (Escape) to onDismiss', () => {
    const onDismiss = vi.fn();
    render(<ChangelogModal currentVersion="0.2.21" sections={[]} onDismiss={onDismiss} />);
    fireEvent(screen.getByRole('dialog'), new Event('close'));
    expect(onDismiss).toHaveBeenCalled();
  });

  it('links externally to the full changelog', () => {
    render(<ChangelogModal currentVersion="0.6.2" sections={[]} onDismiss={() => {}} />);
    expect(screen.getByRole('link', { name: /view full changelog/i })).toHaveAttribute(
      'href',
      'https://github.com/Concord-Voice/Desktop/blob/main/CHANGELOG.md'
    );
  });
});

describe('ChangelogModalHost (decision table + suppression)', () => {
  const authenticate = () => {
    useAuthStore.getState().setAccessToken('mock-token');
    useAuthStore.setState({ emailVerified: true });
  };
  const stubVersion = (v: string) => {
    (globalThis as { electron?: Record<string, unknown> }).electron = {
      ...(globalThis as { electron?: Record<string, unknown> }).electron,
      getVersion: vi.fn().mockResolvedValue(v),
    };
  };

  it('fresh install (null lastSeen): records silently, shows nothing', async () => {
    authenticate();
    stubVersion('0.2.21');
    render(<ChangelogModalHost />);
    await waitFor(() => expect(useChangelogStore.getState().lastSeenVersion).toBe('0.2.21'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByTestId('changelog-host-idle')).toBeInTheDocument();
  });

  it('upgrade: shows the modal and dismissal persists the seen version', async () => {
    authenticate();
    stubVersion('0.2.21');
    useChangelogStore.getState().markSeen('0.2.20');
    render(<ChangelogModalHost />);
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /got it/i }));
    expect(useChangelogStore.getState().lastSeenVersion).toBe('0.2.21');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('selects only intermediate and current released notes for a skipped upgrade', async () => {
    authenticate();
    stubVersion('0.7.0');
    useChangelogStore.getState().markSeen('0.6.0');
    render(<ChangelogModalHost />);
    await screen.findByRole('dialog');
    fireEvent.click(screen.getByText('View update details'));
    const region = await screen.findByRole('region', { name: /release notes/i });
    expect(region).toHaveTextContent('v0.7.0');
    expect(region).toHaveTextContent('v0.6.2');
    expect(region).toHaveTextContent('v0.6.1');
    expect(region).not.toHaveTextContent('Current release preamble.');
    expect(region).toHaveTextContent('Current feature.');
    expect(region).not.toHaveTextContent('This introduction');
    expect(region).not.toHaveTextContent('Pending work');
    expect(region).not.toHaveTextContent('Excluded old release preamble.');
    expect(region).not.toHaveTextContent('Excluded newer release preamble.');
  });

  it('equal versions: renders idle and leaves the store untouched', async () => {
    authenticate();
    stubVersion('0.2.21');
    useChangelogStore.getState().markSeen('0.2.21');
    render(<ChangelogModalHost />);
    await waitFor(() => expect(screen.getByTestId('changelog-host-idle')).toBeInTheDocument());
    expect(useChangelogStore.getState().lastSeenVersion).toBe('0.2.21');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('downgrade: records silently, shows nothing', async () => {
    authenticate();
    stubVersion('0.2.20');
    useChangelogStore.getState().markSeen('0.2.21');
    render(<ChangelogModalHost />);
    await waitFor(() => expect(useChangelogStore.getState().lastSeenVersion).toBe('0.2.20'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('suppressed pre-auth (login screen): renders nothing, records nothing', async () => {
    stubVersion('0.2.21');
    useChangelogStore.getState().markSeen('0.2.20');
    const { container } = render(<ChangelogModalHost />);
    await waitFor(() => expect(container).toBeEmptyDOMElement());
    expect(useChangelogStore.getState().lastSeenVersion).toBe('0.2.20');
  });

  it('suppressed while attestation failure is visible', async () => {
    authenticate();
    stubVersion('0.2.21');
    useChangelogStore.getState().markSeen('0.2.20');
    useAttestationFailureStore.setState({ visible: true, code: 'ATTESTATION_REVOKED' });
    const { container } = render(<ChangelogModalHost />);
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it('suppressed while force-update is required (current < minVersion)', async () => {
    authenticate();
    stubVersion('0.2.21');
    useChangelogStore.getState().markSeen('0.2.20');
    useClientConfigStore.setState({ minVersion: '0.3.0', lastFetchedAt: Date.now() });
    const { container } = render(<ChangelogModalHost />);
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });
});
