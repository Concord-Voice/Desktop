import { vi, describe, it, expect, beforeEach } from 'vitest';
import React from 'react';

vi.mock('@/renderer/components/Auth/LoadingSpinner', () => ({ default: () => null }));
vi.mock('@/renderer/components/ui/ImageCropEditor', () => ({ default: () => null }));
vi.mock('@/renderer/components/ui/Modal', () => ({ default: () => null }));

const stableReset = vi.fn();
function makeImageUploadStub() {
  return {
    preview: null,
    imageUrl: null,
    removed: false,
    pendingFile: null,
    showCrop: false,
    fileInputRef: { current: null },
    handleClick: vi.fn(),
    handleKeyDown: vi.fn(),
    handleChange: vi.fn(),
    handleCropConfirm: vi.fn(),
    handleCropCancel: vi.fn(),
    handleRemove: vi.fn(),
    reset: stableReset,
  };
}

vi.mock('@/renderer/hooks/messaging/useImageUpload', () => ({
  useImageUpload: vi.fn(() => makeImageUploadStub()),
}));

import { render, screen, fireEvent, waitFor } from '../../../test-utils';
import { useUserStore } from '@/renderer/stores/auth/userStore';
import { useServerStore } from '@/renderer/stores/chat/serverStore';
import { useClientConfigStore } from '@/renderer/stores/ui/clientConfigStore';
import { FREE_ENTITLEMENT, useSubscriptionStore } from '@/renderer/stores/auth/subscriptionStore';
import { mockServer, mockUser } from '../../../mocks/fixtures';
import ProfileInfoForm from '@/renderer/components/Profile/ProfileInfoForm';

const SERVER_ID_1 = '11111111-1111-4111-8111-111111111111';
const SERVER_ID_PAUSED = '22222222-2222-4222-8222-222222222222';

describe('ProfileInfoForm — server tag badge selection (#2477)', () => {
  const updateProfileMock = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    updateProfileMock.mockReset().mockResolvedValue(undefined);
    useSubscriptionStore.setState({ entitlement: FREE_ENTITLEMENT, hydrated: true });
    useClientConfigStore.setState({
      serverCapabilities: {
        auth: { oauthProviders: [] },
        features: { serverTagsSupported: true },
      },
    });
    useServerStore.setState({
      servers: [
        {
          ...mockServer,
          id: SERVER_ID_1,
          name: 'Mach 2 Pilots',
          server_tag: { text: 'PILOT', icon: 'rocket', color: 'sky' },
        },
        {
          ...mockServer,
          id: SERVER_ID_PAUSED,
          name: 'Paused Hangar',
          server_tag: null,
        },
      ],
    });
    useUserStore.setState({
      user: { ...mockUser, badge_server_id: null, server_tag: null },
      isLoading: false,
      updateProfile: updateProfileMock,
    });
  });

  it('marks form dirty when choosing a server badge and submits badge_server_id', async () => {
    render(<ProfileInfoForm />);

    const cancelBtn = screen.getByRole('button', { name: 'Cancel' });
    const saveBtn = screen.getByRole('button', { name: /Save Changes/i });
    expect(cancelBtn).toBeDisabled();

    fireEvent.click(screen.getByText('Mach 2 Pilots'));
    expect(cancelBtn).not.toBeDisabled();

    fireEvent.click(saveBtn);
    await waitFor(() => {
      expect(updateProfileMock).toHaveBeenCalledWith(
        expect.objectContaining({ badge_server_id: SERVER_ID_1 })
      );
    });
  });

  it('allows clearing a paused badge on a downgraded server by sending badge_server_id: null', async () => {
    useUserStore.setState({
      user: { ...mockUser, badge_server_id: SERVER_ID_PAUSED, server_tag: null },
      isLoading: false,
      updateProfile: updateProfileMock,
    });

    render(<ProfileInfoForm />);

    expect(screen.getByRole('status')).toHaveTextContent(/Paused.*Paused Hangar.*below Mach 2/i);
    fireEvent.click(screen.getByRole('button', { name: 'Clear badge' }));

    const saveBtn = screen.getByRole('button', { name: /Save Changes/i });
    expect(saveBtn).not.toBeDisabled();
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(updateProfileMock).toHaveBeenCalledWith(
        expect.objectContaining({ badge_server_id: null })
      );
    });
  });

  it('hides the Server Tag Badge picker when the server does not advertise serverTagsSupported', () => {
    useClientConfigStore.setState({
      serverCapabilities: {
        auth: { oauthProviders: [] },
        features: {},
      },
    });

    render(<ProfileInfoForm />);
    expect(screen.queryByText('Server Tag Badge')).not.toBeInTheDocument();
  });
});
