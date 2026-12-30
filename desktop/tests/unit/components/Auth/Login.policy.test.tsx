import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, userEvent, waitFor } from '../../../test-utils';
import Login from '@/renderer/components/Auth/Login';
import { useClientConfigStore } from '@/renderer/stores/ui/clientConfigStore';
import { resetAllStores } from '../../../helpers/store-helpers';

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

vi.mock('@/renderer/hooks/ui/useSSOFlow', () => ({
  useSSOFlow: () => ({ begin: vi.fn() }),
}));

function setEmailPolicy(emailPolicy: 'required' | 'optional' | 'disabled') {
  useClientConfigStore.getState().setServerCapabilities({
    auth: {
      oauthProviders: [],
      emailPolicy,
      emailVerificationRequired: emailPolicy === 'required',
    },
    features: {},
  });
}

describe('Login email policy modes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAllStores();
  });

  it('uses username input and rejects @ when emailPolicy is disabled', async () => {
    setEmailPolicy('disabled');
    render(
      <Login
        onBack={vi.fn()}
        onSuccess={vi.fn()}
        onSwitchToRegister={vi.fn()}
        onForgotPassword={vi.fn()}
      />
    );

    const input = screen.getByLabelText(/username/i);
    expect(input).toHaveAttribute('type', 'text');

    const user = userEvent.setup();
    await user.type(input, 'alice@example.com');
    await user.type(screen.getByLabelText(/^password$/i), 'Str0ng!Passphrase#2026');
    await user.click(screen.getByRole('button', { name: /^sign in$/i }));

    expect(
      await screen.findByText(/email sign-in is disabled on this server/i)
    ).toBeInTheDocument();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('sends only identifier (no email) in disabled mode', async () => {
    setEmailPolicy('disabled');
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 401,
      headers: new Headers(),
      json: async () => ({ error: 'Invalid credentials' }),
    });
    render(
      <Login
        onBack={vi.fn()}
        onSuccess={vi.fn()}
        onSwitchToRegister={vi.fn()}
        onForgotPassword={vi.fn()}
      />
    );

    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/username/i), 'alice_local');
    await user.type(screen.getByLabelText(/^password$/i), 'Str0ng!Passphrase#2026');
    await user.click(screen.getByRole('button', { name: /^sign in$/i }));

    await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1));
    const [, init] = mockFetch.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body.identifier).toBe('alice_local');
    expect(body).not.toHaveProperty('email');
  });

  it('accepts email or username in optional mode', async () => {
    setEmailPolicy('optional');
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 401,
      headers: new Headers(),
      json: async () => ({ error: 'Invalid credentials' }),
    });
    render(
      <Login
        onBack={vi.fn()}
        onSuccess={vi.fn()}
        onSwitchToRegister={vi.fn()}
        onForgotPassword={vi.fn()}
      />
    );

    const input = screen.getByLabelText(/email or username/i);
    expect(input).toHaveAttribute('type', 'text');

    const user = userEvent.setup();
    await user.type(input, 'bob_local');
    await user.type(screen.getByLabelText(/^password$/i), 'Str0ng!Passphrase#2026');
    await user.click(screen.getByRole('button', { name: /^sign in$/i }));

    await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1));
    const [, init] = mockFetch.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body.identifier).toBe('bob_local');
    expect(body).not.toHaveProperty('email');
  });
});
