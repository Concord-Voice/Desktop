import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConnectionVaultSection } from '../../../src/renderer/components/Connections/ConnectionVaultSection';
import { useConnectionVaultStore } from '../../../src/renderer/stores/ui/connectionVaultStore';

const mockResolveVaultContext = vi.fn();
const mockChooseRestore = vi.fn();
const mockChooseStartFresh = vi.fn();
const mockCancelTransition = vi.fn();
const mockSyncNow = vi.fn();
const mockRefreshFromCloud = vi.fn();
const mockRemoveCloudBackup = vi.fn();
const mockResolveConflict = vi.fn();

vi.mock('../../../src/renderer/services/system/connectionVaultSync', () => ({
  resolveVaultContext: () => mockResolveVaultContext(),
  connectionVaultSyncService: {
    chooseRestoreExistingConnections: (...args: unknown[]) => mockChooseRestore(...args),
    chooseStartFresh: () => mockChooseStartFresh(),
    cancelPendingModeTransition: () => mockCancelTransition(),
    syncNow: (...args: unknown[]) => mockSyncNow(...args),
    refreshFromCloud: () => mockRefreshFromCloud(),
    removeCloudBackup: () => mockRemoveCloudBackup(),
    resolveConflict: (...args: unknown[]) => mockResolveConflict(...args),
  },
}));

describe('ConnectionVaultSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useConnectionVaultStore.getState().reset();
    mockResolveVaultContext.mockReturnValue({
      userId: '22222222-2222-4222-8222-222222222222',
      serviceUuid: '11111111-1111-4111-8111-111111111111',
    });
  });

  it('renders nothing when vault context is ineligible (self-hosted or capability off)', () => {
    mockResolveVaultContext.mockReturnValue(null);
    const { container } = render(
      <ConnectionVaultSection selfHostedEntries={[]} onRestoreConnect={vi.fn()} />
    );
    expect(container.firstChild).toBeNull();
  });

  it('shows awaiting-choice controls with honest privacy copy and zero delete/sync controls', () => {
    render(<ConnectionVaultSection selfHostedEntries={[]} onRestoreConnect={vi.fn()} />);

    expect(screen.getByTestId('connection-vault-section')).toBeTruthy();
    expect(screen.getByTestId('vault-awaiting-choice')).toBeTruthy();
    expect(screen.getByText(/No backup data has been read, uploaded, or deleted/i)).toBeTruthy();
    expect(screen.getByText(/padded bucket size/i)).toBeTruthy();
    expect(screen.getByText(/does not conceal OIDC sign-in participation/i)).toBeTruthy();
    expect(screen.getByText(/independent operations/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Remove cloud backup/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Back up now/i })).toBeNull();

    fireEvent.click(screen.getByTestId('vault-choose-restore'));
    expect(mockChooseRestore).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('vault-choose-start-fresh'));
    expect(mockChooseStartFresh).toHaveBeenCalledTimes(1);
  });

  it('shows Start Fresh local-only mode with explicit switch action and no delete/sync controls', () => {
    useConnectionVaultStore.getState().enterStartFresh();

    render(<ConnectionVaultSection selfHostedEntries={[]} onRestoreConnect={vi.fn()} />);

    expect(screen.getByTestId('vault-start-fresh')).toBeTruthy();
    expect(screen.getByTestId('connection-vault-status')).toHaveTextContent(/Start Fresh/i);
    expect(screen.queryByRole('button', { name: /Remove cloud backup/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Back up now/i })).toBeNull();

    fireEvent.click(screen.getByTestId('vault-switch-to-restore'));
    expect(mockChooseRestore).toHaveBeenCalledTimes(1);
  });

  it('shows conflict actions, transition cancel, remove confirmation with Escape, and SSO restore hints', () => {
    const onRestoreConnect = vi.fn();
    useConnectionVaultStore.setState({
      deviceMode: 'restore_sync',
      optedIn: true,
      status: 'conflict',
      remoteVersion: 2,
      entries: [
        {
          origin: 'https://restored.example.org',
          displayName: 'Restored Server',
          label: 'Backup Label',
          accountRef: { username: 'alice', authMethod: 'cvnet-oidc' },
          addedAt: '2027-01-01T12:00:00.000Z',
          updatedAt: '2027-01-01T12:00:00.000Z',
        },
      ],
      conflictRemoteEntries: [],
      conflictRemoteVersion: 3,
      pendingTransitionFrom: 'start_fresh',
      errorMessage: 'Conflict detected.',
      infoMessage: null,
    });

    const parentKeyDown = vi.fn();
    const { rerender } = render(
      <div onKeyDown={parentKeyDown}>
        <ConnectionVaultSection selfHostedEntries={[]} onRestoreConnect={onRestoreConnect} />
      </div>
    );

    const overwriteBtn = screen.getByRole('button', { name: /Overwrite cloud/i });
    expect(overwriteBtn).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: /Merge local & cloud/i }));
    expect(mockResolveConflict).toHaveBeenCalledWith('merge', expect.any(Array));

    fireEvent.click(screen.getByTestId('vault-cancel-transition'));
    expect(mockCancelTransition).toHaveBeenCalledTimes(1);

    expect(
      screen.getByText(/signs in to your existing server account with a fresh device session/i)
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Connect & Approve/i }));
    expect(onRestoreConnect).toHaveBeenCalledWith('https://restored.example.org');

    // Switch out of conflict to exercise Restore & Sync controls and Escape-accessible remove confirmation.
    useConnectionVaultStore.setState({
      deviceMode: 'restore_sync',
      optedIn: true,
      status: 'synced',
      pendingTransitionFrom: null,
      errorMessage: null,
    });
    rerender(
      <div onKeyDown={parentKeyDown}>
        <ConnectionVaultSection selfHostedEntries={[]} onRestoreConnect={onRestoreConnect} />
      </div>
    );

    fireEvent.click(screen.getByRole('button', { name: /Refresh from cloud/i }));
    expect(mockRefreshFromCloud).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /Remove cloud backup/i }));
    const confirmGroup = screen.getByTestId('connection-vault-confirm-remove');
    expect(confirmGroup.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Escape' });
    expect(parentKeyDown).not.toHaveBeenCalled();
    expect(screen.queryByTestId('connection-vault-confirm-remove')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Remove cloud backup/i }));
    fireEvent.click(screen.getByRole('button', { name: /Confirm remove/i }));
    expect(mockRemoveCloudBackup).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('vault-switch-to-start-fresh'));
    expect(mockChooseStartFresh).toHaveBeenCalledTimes(1);
  });

  it('renders info messages and non-SSO account restore hints', () => {
    useConnectionVaultStore.setState({
      deviceMode: 'restore_sync',
      optedIn: true,
      status: 'synced',
      remoteVersion: 1,
      infoMessage: 'No cloud connection backup exists yet.',
      entries: [
        {
          origin: 'https://pw.example.org',
          displayName: 'Password Server',
          label: null,
          accountRef: { username: 'bob', authMethod: 'password' },
          addedAt: '2027-01-01T12:00:00.000Z',
          updatedAt: '2027-01-01T12:00:00.000Z',
        },
      ],
      errorMessage: null,
    });

    render(<ConnectionVaultSection selfHostedEntries={[]} onRestoreConnect={vi.fn()} />);

    expect(screen.getByRole('status')).toHaveTextContent(/No cloud connection backup exists yet/i);
    expect(screen.getByText(/Account: bob — sign in fresh on this device/i)).toBeTruthy();
  });
});
