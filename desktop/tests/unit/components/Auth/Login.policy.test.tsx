import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, userEvent, waitFor } from '../../../test-utils';
import Login from '@/renderer/components/Auth/Login';
import { useClientConfigStore } from '@/renderer/stores/ui/clientConfigStore';
import { resetAllStores } from '../../../helpers/store-helpers';

vi.mock('@/renderer/services/auth/credentialSession', async () =>
  (await import('../../../helpers/signInAttempt')).mockCredentialSession()
);
vi.mock('@/renderer/services/system/signInVersionCheck', () => ({
  requireSupportedVersion: async () => {},
}));

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

vi.mock('@/renderer/hooks/ui/useSSOFlow', () => ({
  useSSOFlow: () => ({ begin: vi.fn() }),
}));

function setSelfHostedEmailPolicy(emailPolicy: 'required' | 'optional' | 'disabled') {
  useClientConfigStore.getState().setServiceDescriptor({
    source: 'descriptor',
    schemaVersion: 1,
    protocolVersion: 1,
    service: {
      id: '00000000-0000-0000-0000-000000000001',
      displayName: 'Local Test',
      version: '1.0.0',
      instanceType: 'self-hosted',
    },
    compatibility: {
      protocolVersion: 1,
      supportedProtocolVersions: [1],
      minDesktopVersion: null,
      minIpcContract: null,
      minSpaVersion: null,
    },
    registration: {
      mode: 'invite_only',
      emailVerificationRequired: emailPolicy === 'required',
      serviceInviteRequired: true,
      emailPolicy,
      agePolicy: 'disabled',
      localRecoveryModes:
        emailPolicy === 'disabled'
          ? ['recovery_key', 'trusted_device', 'admin_token']
          : ['email', 'recovery_key', 'trusted_device', 'admin_token'],
      mfaRequiredAtSignup: false,
      termsUrl: null,
      privacyPolicyUrl: null,
    },
    auth: { oauthProviders: [] },
    capabilities: {
      media: true,
      gifsEnabled: false,
      e2eeEnforcedEverywhere: true,
      voiceTiersSupported: false,
      entitlementMode: 'self-hosted-unlocked',
      chunkedAttachmentUpload: false,
      mfaEnforcedDangerousActions: false,
      purgeKeepsPinned: true,
      expirationPinnedPolicySupported: true,
      serverTagsSupported: false,
      vanityInvitesSupported: false,
      airspaceSupported: false,
      linkPreviewPolicySync: false,
    },
    media: { signalingUrl: null, turn: { host: '', realm: '' } },
  });
}

describe('Login email policy modes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAllStores();
  });

  it('uses username input and rejects @ when emailPolicy is disabled', async () => {
    setSelfHostedEmailPolicy('disabled');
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
    setSelfHostedEmailPolicy('disabled');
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

  it('accepts username or valid email in optional mode', async () => {
    setSelfHostedEmailPolicy('optional');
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

    // Now submit an email address in optional mode.
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 401,
      headers: new Headers(),
      json: async () => ({ error: 'Invalid credentials' }),
    });
    await user.clear(input);
    await user.type(input, 'bob@example.com');
    await user.click(screen.getByRole('button', { name: /^sign in$/i }));
    await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(2));
    const [, init2] = mockFetch.mock.calls[1] as [string, RequestInit];
    const body2 = JSON.parse(String(init2.body)) as Record<string, unknown>;
    expect(body2.identifier).toBe('bob@example.com');
    expect(body2).not.toHaveProperty('email');
  });
});
