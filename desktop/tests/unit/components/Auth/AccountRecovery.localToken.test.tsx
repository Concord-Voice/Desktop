import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, userEvent, waitFor } from '../../../test-utils';
import AccountRecovery from '@/renderer/components/Auth/AccountRecovery';
import { useClientConfigStore } from '@/renderer/stores/ui/clientConfigStore';
import { resetAllStores } from '../../../helpers/store-helpers';

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

function setSelfHostedRecovery(
  emailPolicy: 'required' | 'optional' | 'disabled',
  localRecoveryModes: readonly ('email' | 'recovery_key' | 'trusted_device' | 'admin_token')[]
) {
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
      localRecoveryModes,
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

describe('AccountRecovery local operator token mode', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAllStores();
  });

  it('renders operator token flow without email input when emailPolicy is disabled', async () => {
    setSelfHostedRecovery('disabled', ['recovery_key', 'trusted_device', 'admin_token']);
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
    expect(
      screen.getByText(/enter your username and operator-issued recovery token/i)
    ).toBeInTheDocument();
    expect(screen.getByText(/issue-user-recovery/i)).toBeInTheDocument();

    const tokenInput = screen.getByLabelText(/operator recovery token/i);
    expect(tokenInput).toHaveAttribute('type', 'password');

    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/username/i), 'alice_local');
    await user.type(tokenInput, 'tok-abc-123');
    await user.click(screen.getByRole('button', { name: /verify recovery token/i }));

    await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1));
    const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/api/v1/auth/recovery/verify-local');
    expect(JSON.parse(String(init.body))).toEqual({
      username: 'alice_local',
      recovery_token: 'tok-abc-123',
    });
  });

  it('shows unavailable notice when neither email nor admin_token recovery is enabled', () => {
    setSelfHostedRecovery('disabled', []);
    render(<AccountRecovery onBack={vi.fn()} onComplete={vi.fn()} />);

    expect(screen.getByText(/account recovery is unavailable on this server/i)).toBeInTheDocument();
    expect(screen.getByText(/no recovery method is enabled on this server/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/operator recovery token/i)).not.toBeInTheDocument();
  });

  it('allows switching between email and operator token recovery in optional mode', async () => {
    setSelfHostedRecovery('optional', ['email', 'recovery_key', 'trusted_device', 'admin_token']);

    render(<AccountRecovery onBack={vi.fn()} onComplete={vi.fn()} />);
    expect(screen.getByLabelText(/email/i)).toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /use operator recovery token instead/i }));
    expect(screen.getByLabelText(/operator recovery token/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /use email recovery instead/i }));
    expect(screen.getByLabelText(/email/i)).toBeInTheDocument();
  });
});
