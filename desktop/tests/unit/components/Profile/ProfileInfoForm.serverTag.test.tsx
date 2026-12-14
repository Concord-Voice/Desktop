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

import { render, screen, fireEvent, waitFor, act } from '../../../test-utils';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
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
  const fetchUserMock = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    updateProfileMock.mockReset().mockResolvedValue(undefined);
    fetchUserMock.mockReset().mockResolvedValue(undefined);
    useAuthStore.setState({ accessToken: 'test-token' });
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
      fetchUser: fetchUserMock,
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

  it('reconciles authoritative /users/me once on mount when authenticated and server tags are supported', () => {
    render(<ProfileInfoForm />);
    expect(fetchUserMock).toHaveBeenCalledTimes(1);

    // Token rotation must not trigger redundant fetches while the form stays mounted
    act(() => {
      useAuthStore.setState({ accessToken: 'rotated-token' });
    });
    expect(fetchUserMock).toHaveBeenCalledTimes(1);
  });

  it('skips mount refresh when server does not advertise serverTagsSupported or unauthenticated', () => {
    useClientConfigStore.setState({
      serverCapabilities: {
        auth: { oauthProviders: [] },
        features: {},
      },
    });
    const { unmount } = render(<ProfileInfoForm />);
    expect(fetchUserMock).not.toHaveBeenCalled();
    unmount();

    useClientConfigStore.setState({
      serverCapabilities: {
        auth: { oauthProviders: [] },
        features: { serverTagsSupported: true },
      },
    });
    useAuthStore.setState({ accessToken: null });
    render(<ProfileInfoForm />);
    expect(fetchUserMock).not.toHaveBeenCalled();
  });

  it('tracks live /users/me badge refreshes while pristine so unrelated saves do not revert remote selections', async () => {
    render(<ProfileInfoForm />);

    // Initially None (no badge)
    expect(screen.getByLabelText(/None \(no badge\)/i)).toBeChecked();

    // Another signed-in client selects SERVER_ID_1 and /users/me refreshes userStore
    act(() => {
      useUserStore.setState({
        user: {
          ...mockUser,
          badge_server_id: SERVER_ID_1,
          server_tag: { text: 'PILOT', icon: 'rocket', color: 'sky' },
        },
        updateProfile: updateProfileMock,
      });
    });

    // Untouched picker follows authoritative store value and form stays pristine
    expect(screen.getByLabelText(/Mach 2 Pilots/i)).toBeChecked();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();

    // Editing bio and saving must NOT send a stale badge_server_id
    fireEvent.change(screen.getByLabelText('About'), { target: { value: 'Updated bio' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Changes/i }));

    await waitFor(() => {
      expect(updateProfileMock).toHaveBeenCalledTimes(1);
      const payload = updateProfileMock.mock.calls[0][0] as Record<string, unknown>;
      expect(payload).toEqual({ bio: 'Updated bio' });
      expect('badge_server_id' in payload).toBe(false);
    });
  });
});
