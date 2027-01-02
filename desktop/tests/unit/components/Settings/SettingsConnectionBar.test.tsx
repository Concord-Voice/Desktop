import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SERVICE_PREFERENCES_V1 } from '../../../../src/shared/settingsOwnershipRegistry';
import { SettingsConnectionBar } from '../../../../src/renderer/components/Settings/SettingsConnectionBar';
import { useDraftSettingsStore } from '../../../../src/renderer/stores/ui/draftSettingsStore';
import { useServicePreferencesStore } from '../../../../src/renderer/stores/ui/servicePreferencesStore';

const mockSwitchSettingsConnection = vi.fn(() => Promise.resolve(true));
const mockPreviewCopy = vi.fn();
const mockApplyCopy = vi.fn();
const mockList = vi.fn();

vi.mock('../../../../src/renderer/services/system/connectionScope', () => ({
  currentServiceId: () => 'saas',
  isSelfHostedConnection: () => false,
}));

describe('SettingsConnectionBar & CopySettingsModal (Self-Hosted#113)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useServicePreferencesStore.getState().reset();
    mockList.mockResolvedValue({
      status: 'ok',
      entries: [
        {
          serviceId: 'saas',
          kind: 'saas',
          origin: 'https://api.concordvoice.chat',
          displayName: 'Concord Voice',
          label: null,
          isLive: true,
          isForeground: true,
          hasActiveSession: true,
          pendingE2EEUnlock: false,
          authRequired: false,
          persistence: 'remembered',
          reachability: null,
        },
        {
          serviceId: 'selfhost-1111111111111111',
          kind: 'selfhost',
          origin: 'https://host-a.example.org',
          displayName: 'Host A',
          label: 'Home Server',
          isLive: true,
          isForeground: false,
          hasActiveSession: true,
          pendingE2EEUnlock: false,
          authRequired: false,
          persistence: 'remembered',
          reachability: null,
        },
      ],
    });
    mockPreviewCopy.mockResolvedValue({
      status: 'ok',
      preview: {
        direction: 'Home Server → Concord Voice',
        sourceSchemaVersion: 1,
        compatiblePatch: {},
        incompatibleFields: [
          {
            fieldPath: 'privacy.searchableByEmail',
            reason: 'Target disables email addresses.',
            sourceValue: true,
            targetDefault: false,
          },
        ],
        excludedCategories: ['Passwords, refresh tokens, session cookies, and live sessions'],
      },
    });
    mockApplyCopy.mockResolvedValue({
      status: 'ok',
      document: {
        schemaVersion: 1,
        serviceId: 'saas',
        accountKey: '0123456789abcdef',
        revision: 1,
        updatedAt: '2027-01-02T00:00:00.000Z',
        preferences: DEFAULT_SERVICE_PREFERENCES_V1,
      },
    });

    Object.assign(globalThis.electron ?? {}, {
      connection: {
        list: mockList,
        open: vi.fn(),
        checkReachability: vi.fn(),
        setLabel: vi.fn(),
        clearSignIn: vi.fn(),
        forget: vi.fn(),
        activate: vi.fn(),
      },
      preferences: {
        switchSettingsConnection: mockSwitchSettingsConnection,
        previewCopy: mockPreviewCopy,
        applyCopy: mockApplyCopy,
      },
    });
  });

  it('shows Connection dropdown on mixed sections, fences outgoing drafts on switch, and shows shared notice on global sections', async () => {
    const revertSpy = vi.spyOn(useDraftSettingsStore.getState(), 'revert');
    const { rerender } = render(<SettingsConnectionBar activeSection="privacy" />);

    const select = await screen.findByLabelText('Settings connection profile');
    const beforeGen = useServicePreferencesStore.getState().ownerGeneration;
    fireEvent.change(select, { target: { value: 'selfhost-1111111111111111' } });

    await waitFor(() => {
      expect(mockSwitchSettingsConnection).toHaveBeenCalledWith(
        'selfhost-1111111111111111',
        'privacy'
      );
      expect(useServicePreferencesStore.getState().ownerGeneration).toBe(beforeGen + 1);
      expect(revertSpy).toHaveBeenCalled();
    });

    // Rejected switch must preserve pending drafts and show an alert error.
    revertSpy.mockClear();
    mockSwitchSettingsConnection.mockResolvedValueOnce(false);
    const genBeforeReject = useServicePreferencesStore.getState().ownerGeneration;
    fireEvent.change(select, { target: { value: 'selfhost-1111111111111111' } });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /Could not switch to that connection/i
    );
    expect(useServicePreferencesStore.getState().ownerGeneration).toBe(genBeforeReject);
    expect(revertSpy).not.toHaveBeenCalled();

    rerender(<SettingsConnectionBar activeSection="voice" />);
    expect(await screen.findByTestId('settings-global-notice')).toHaveTextContent(
      /Shared across all connections on this device/i
    );
  });

  it('requires explicit resolution of incompatible fields before applying one-time copy', async () => {
    render(<SettingsConnectionBar activeSection="privacy" />);

    fireEvent.click(await screen.findByTestId('settings-copy-from-btn'));
    expect(await screen.findByTestId('copy-settings-direction')).toHaveTextContent(
      'Home Server → Concord Voice'
    );

    const applyBtn = screen.getByRole('button', { name: /Apply one-time copy/i });
    expect(applyBtn).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/Resolution for privacy\.searchableByEmail/i), {
      target: { value: 'use-default' },
    });
    expect(applyBtn).not.toBeDisabled();

    fireEvent.click(applyBtn);
    await waitFor(() =>
      expect(mockApplyCopy).toHaveBeenCalledWith(
        expect.objectContaining({
          sourceServiceId: 'selfhost-1111111111111111',
          resolutions: { 'privacy.searchableByEmail': 'use-default' },
        })
      )
    );
  });

  it('surfaces preview/apply errors and closes CopySettingsModal on Escape', async () => {
    mockPreviewCopy.mockResolvedValueOnce({ status: 'rejected' });
    render(<SettingsConnectionBar activeSection="privacy" />);
    fireEvent.click(await screen.findByTestId('settings-copy-from-btn'));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /Could not preview settings from that connection/i
    );
    fireEvent.keyDown(screen.getByRole('button', { name: 'Cancel' }), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('copy-settings-modal')).toBeNull());

    mockPreviewCopy.mockRejectedValueOnce(new Error('network fail'));
    fireEvent.click(await screen.findByTestId('settings-copy-from-btn'));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /Could not preview settings from that connection/i
    );
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    mockApplyCopy.mockResolvedValueOnce({ status: 'rejected', detail: 'Copy blocked by policy.' });
    fireEvent.click(await screen.findByTestId('settings-copy-from-btn'));
    await screen.findByTestId('copy-settings-direction');
    fireEvent.change(screen.getByLabelText(/Resolution for privacy\.searchableByEmail/i), {
      target: { value: 'skip' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Apply one-time copy/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Copy blocked by policy.');

    mockApplyCopy.mockRejectedValueOnce(new Error('ipc crash'));
    fireEvent.click(screen.getByRole('button', { name: /Apply one-time copy/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /Could not copy settings\. Neither profile was changed\./i
    );
  });
});
