import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, userEvent, waitFor } from '../../../test-utils';
import AccountRecovery from '@/renderer/components/Auth/AccountRecovery';
import { useClientConfigStore } from '@/renderer/stores/ui/clientConfigStore';
import { resetAllStores } from '../../../helpers/store-helpers';

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

describe('AccountRecovery local operator token mode', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAllStores();
  });

  it('renders operator token flow without email input when emailPolicy is disabled', async () => {
    useClientConfigStore.getState().setServerCapabilities({
      auth: {
        oauthProviders: [],
        emailPolicy: 'disabled',
        localRecoveryModes: ['recovery_key', 'trusted_device', 'admin_token'],
      },
      features: {},
    });
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        recovery_token: 'rec-v3-tok',
        has_recovery_key: false,
        has_trusted_devices: false,
        has_recovery_circle: false,
      }),
    });

    render(<AccountRecovery onBack={vi.fn()} onComplete={vi.fn()} />);

    expect(screen.queryByLabelText(/^email$/i)).not.toBeInTheDocument();
    expect(screen.getByText(/issue-user-recovery/i)).toBeInTheDocument();

    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/username/i), 'alice_local');
    await user.type(screen.getByLabelText(/operator recovery token/i), 'tok-abc-123');
    await user.click(screen.getByRole('button', { name: /verify recovery token/i }));

    await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1));
    const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/api/v1/auth/recovery/verify-local');
    expect(JSON.parse(String(init.body))).toEqual({
      username: 'alice_local',
      recovery_token: 'tok-abc-123',
    });
  });

  it('allows switching between email and operator token recovery in optional mode', async () => {
    useClientConfigStore.getState().setServerCapabilities({
      auth: {
        oauthProviders: [],
        emailPolicy: 'optional',
        localRecoveryModes: ['email', 'recovery_key', 'trusted_device', 'admin_token'],
      },
      features: {},
    });

    render(<AccountRecovery onBack={vi.fn()} onComplete={vi.fn()} />);
    expect(screen.getByLabelText(/email/i)).toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /use operator recovery token instead/i }));
    expect(screen.getByLabelText(/operator recovery token/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /use email recovery instead/i }));
    expect(screen.getByLabelText(/email/i)).toBeInTheDocument();
  });
});
