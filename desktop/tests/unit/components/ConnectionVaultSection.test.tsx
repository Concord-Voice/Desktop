import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConnectionVaultSection } from '../../../src/renderer/components/Connections/ConnectionVaultSection';
import { useConnectionVaultStore } from '../../../src/renderer/stores/ui/connectionVaultStore';

const mockResolveVaultContext = vi.fn();
const mockEnableBackup = vi.fn();
const mockSyncNow = vi.fn();
const mockDisableLocalSyncOnly = vi.fn();
const mockRemoveCloudBackup = vi.fn();
const mockResolveConflict = vi.fn();

vi.mock('../../../src/renderer/services/system/connectionVaultSync', () => ({
  resolveVaultContext: () => mockResolveVaultContext(),
  connectionVaultSyncService: {
    enableBackup: (...args: unknown[]) => mockEnableBackup(...args),
    syncNow: (...args: unknown[]) => mockSyncNow(...args),
    disableLocalSyncOnly: () => mockDisableLocalSyncOnly(),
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

  it('shows honest privacy disclosure and triggers opt-in enable', () => {
    render(<ConnectionVaultSection selfHostedEntries={[]} onRestoreConnect={vi.fn()} />);

    expect(screen.getByTestId('connection-vault-section')).toBeTruthy();
    expect(screen.getByText(/padded bucket size/i)).toBeTruthy();
    expect(screen.getByText(/does not conceal OIDC sign-in participation/i)).toBeTruthy();
    expect(screen.getByText(/independent operations/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Enable encrypted backup/i }));
    expect(mockEnableBackup).toHaveBeenCalledTimes(1);
  });

  it('shows conflict actions, remove confirmation, and Connect & Approve for restored entries', () => {
    const onRestoreConnect = vi.fn();
    useConnectionVaultStore.setState({
      optedIn: true,
      status: 'conflict',
      remoteVersion: 2,
      entries: [
        {
          origin: 'https://restored.example.org',
          displayName: 'Restored Server',
          label: 'Backup Label',
          accountRef: null,
          addedAt: '2027-01-01T12:00:00.000Z',
          updatedAt: '2027-01-01T12:00:00.000Z',
        },
      ],
      conflictRemoteEntries: [],
      conflictRemoteVersion: 3,
      errorMessage: 'Conflict detected.',
    });

    render(<ConnectionVaultSection selfHostedEntries={[]} onRestoreConnect={onRestoreConnect} />);

    fireEvent.click(screen.getByRole('button', { name: /Merge & retry/i }));
    expect(mockResolveConflict).toHaveBeenCalledWith('merge', expect.any(Array));

    fireEvent.click(screen.getByRole('button', { name: /Connect & Approve/i }));
    expect(onRestoreConnect).toHaveBeenCalledWith('https://restored.example.org');

    fireEvent.click(screen.getByRole('button', { name: /Remove cloud backup/i }));
    expect(screen.getByTestId('connection-vault-confirm-remove')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Confirm remove/i }));
    expect(mockRemoveCloudBackup).toHaveBeenCalledTimes(1);
  });
});
