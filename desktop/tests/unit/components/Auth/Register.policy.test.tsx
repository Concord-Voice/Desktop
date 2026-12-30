import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, userEvent, waitFor } from '../../../test-utils';
import Register from '@/renderer/components/Auth/Register';
import { useClientConfigStore } from '@/renderer/stores/ui/clientConfigStore';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { useUserStore } from '@/renderer/stores/auth/userStore';
import { fetchCredentialSettings } from '@/renderer/services/auth/credentialSettings';
import { authOf, newKeyFields } from '../../../helpers/fakeAccountKey';
import { resetAllStores } from '../../../helpers/store-helpers';
import type * as SsoServiceModule from '@/renderer/services/system/ssoService';

vi.mock('@/renderer/services/auth/passwordProof', async (original) =>
  (await import('../../../helpers/fakeAccountKey')).fakePasswordProof(original)
);
vi.mock('@/renderer/services/auth/credentialSettings', async (original) =>
  (await import('../../../helpers/fakeAccountKey')).fakeCredentialSettings(original)
);
vi.mock('@/renderer/utils/crypto/splitCredential', async (original) =>
  (await import('../../../helpers/fakeAccountKey')).fakeSplitCredential(original)
);
vi.mock('@/renderer/services/system/signInVersionCheck', () => ({
  requireSupportedVersion: async () => {},
}));

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

vi.mock('@/renderer/services/e2ee/e2eeService', () => ({
  e2eeService: {
    initializeFromDerivedKeys: vi.fn().mockResolvedValue(undefined),
    getSessionKeys: vi.fn(() => ({
      wrappingKeyBase64: 'wk',
      preferencesKeyBase64: 'pk',
      wrappedPrivateKeyBase64: 'wpk', // pragma: allowlist secret
    })),
    clearKeys: vi.fn(),
  },
}));

vi.mock('@/renderer/services/system/ssoService', async (importOriginal) => {
  const actual = await importOriginal<typeof SsoServiceModule>();
  return { ...actual, abandonSSOReservation: vi.fn().mockResolvedValue(true) };
});

vi.mock('@/renderer/hooks/ui/useSSOFlow', () => ({
  useSSOFlow: () => ({ begin: vi.fn() }),
}));

vi.mock('@/renderer/services/system/ageClaim/jurisdictionPolicyService', () => ({
  ensureAgeJurisdictionPolicyLoaded: vi.fn().mockResolvedValue(undefined),
}));

describe('Register self-hosted policies', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAllStores();
  });

  function setSelfHostedDescriptor(overrides: {
    emailPolicy: 'required' | 'optional' | 'disabled';
    agePolicy: 'enabled' | 'disabled';
    serviceInviteRequired: boolean;
    termsUrl?: string | null;
    privacyPolicyUrl?: string | null;
  }) {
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
        mode: overrides.serviceInviteRequired ? 'invite_only' : 'open',
        emailVerificationRequired: overrides.emailPolicy === 'required',
        serviceInviteRequired: overrides.serviceInviteRequired,
        emailPolicy: overrides.emailPolicy,
        agePolicy: overrides.agePolicy,
        localRecoveryModes:
          overrides.emailPolicy === 'disabled'
            ? ['recovery_key', 'trusted_device', 'admin_token']
            : ['email', 'recovery_key', 'trusted_device', 'admin_token'],
        mfaRequiredAtSignup: false,
        termsUrl: overrides.termsUrl ?? null,
        privacyPolicyUrl: overrides.privacyPolicyUrl ?? null,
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

  it('hides email, age, and unconfigured legal fields in disabled mode and admits direct session', async () => {
    setSelfHostedDescriptor({
      emailPolicy: 'disabled',
      agePolicy: 'disabled',
      serviceInviteRequired: true,
    });
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        pending_verification: false,
        access_token: 'access-tok-1',
        refresh_token: 'refresh-tok-1',
        session_id: 'sess-1',
        mfa_setup_required: false,
        user: {
          id: '00000000-0000-0000-0000-000000000099',
          username: 'alice_local',
          has_email: false,
          email_verified: false,
          mfa_setup_required: false,
        },
      }),
    });

    const onSuccess = vi.fn();
    const onDirectSuccess = vi.fn();
    render(
      <Register
        onBack={vi.fn()}
        onSuccess={onSuccess}
        onDirectSuccess={onDirectSuccess}
        onSwitchToLogin={vi.fn()}
      />
    );

    expect(screen.queryByLabelText(/email/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/at least 16 years old/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Terms of Service/i)).not.toBeInTheDocument();

    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/service invite code/i), 'INV-123');
    await user.type(screen.getByLabelText(/username/i), 'alice_local');
    await user.type(screen.getByLabelText(/^password$/i), 'Str0ng!Passphrase#2026');
    await user.type(screen.getByLabelText(/confirm password/i), 'Str0ng!Passphrase#2026');
    await user.click(screen.getByRole('button', { name: /create account/i }));

    await waitFor(() => {
      expect(onDirectSuccess).toHaveBeenCalledWith({ mfaSetupRequired: false });
    });
    expect(onSuccess).not.toHaveBeenCalled();

    const [, init] = mockFetch.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body).not.toHaveProperty('email');
    expect(body).not.toHaveProperty('age_confirmation');
    expect(body).toMatchObject({
      ...newKeyFields,
      password: authOf('Str0ng!Passphrase#2026'),
      pending_auth: authOf('Str0ng!Passphrase#2026'),
    });
    expect(fetchCredentialSettings).toHaveBeenCalledWith(
      { identifier: 'alice_local' },
      expect.anything()
    );
    expect(body.service_invite_code).toBe('INV-123');
    expect(useAuthStore.getState().emailVerified).toBe(true);
    expect(useUserStore.getState().user?.username).toBe('alice_local');
  });

  it('requires service invite code when serviceInviteRequired is true', async () => {
    setSelfHostedDescriptor({
      emailPolicy: 'optional',
      agePolicy: 'disabled',
      serviceInviteRequired: true,
    });
    render(<Register onBack={vi.fn()} onSuccess={vi.fn()} onSwitchToLogin={vi.fn()} />);

    expect(screen.getByLabelText(/email \(optional\)/i)).toBeInTheDocument();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/username/i), 'bob_local');
    await user.type(screen.getByLabelText(/^password$/i), 'Str0ng!Passphrase#2026');
    await user.type(screen.getByLabelText(/confirm password/i), 'Str0ng!Passphrase#2026');
    await user.click(screen.getByRole('button', { name: /create account/i }));

    expect(await screen.findByText(/service invite code is required/i)).toBeInTheDocument();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('shows legal checkboxes on self-hosted when URLs are advertised', () => {
    setSelfHostedDescriptor({
      emailPolicy: 'optional',
      agePolicy: 'disabled',
      serviceInviteRequired: true,
      termsUrl: 'https://example.com/terms',
      privacyPolicyUrl: 'https://example.com/privacy',
    });
    render(<Register onBack={vi.fn()} onSuccess={vi.fn()} onSwitchToLogin={vi.fn()} />);
    expect(screen.getByRole('link', { name: /Terms of Service/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Privacy Policy/i })).toBeInTheDocument();
  });
});
