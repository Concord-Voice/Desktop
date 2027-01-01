import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, userEvent, waitFor } from '../../../test-utils';
import Register from '@/renderer/components/Auth/Register';
import { useClientConfigStore } from '@/renderer/stores/ui/clientConfigStore';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { useSSOStore } from '@/renderer/stores/auth/ssoStore';
import { useUserStore } from '@/renderer/stores/auth/userStore';
import { fetchCredentialSettings } from '@/renderer/services/auth/credentialSettings';
import { authOf, newKeyFields } from '../../../helpers/fakeAccountKey';
import { useJurisdictionGateStore } from '@/renderer/stores/auth/jurisdictionGateStore';
import { resetAllStores } from '../../../helpers/store-helpers';
import { DEFAULT_AGE_JURISDICTION_POLICY } from '@/shared/age';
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
    initializeFromDerivedKeys: vi.fn().mockResolvedValue({
      sessionKeys: {
        wrappingKeyBase64: 'own-wk',
        preferencesKeyBase64: 'own-pk',
        wrappedPrivateKeyBase64: 'own-wpk', // pragma: allowlist secret
      },
    }),
    // Another flow can replace the service's current keys, so a signup must save its own.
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

const mockBegin = vi.hoisted(() => vi.fn());
vi.mock('@/renderer/hooks/ui/useSSOFlow', () => ({
  useSSOFlow: () => ({ begin: mockBegin }),
}));

vi.mock('@/renderer/services/system/ageClaim/jurisdictionPolicyService', () => ({
  ensureAgeJurisdictionPolicyLoaded: vi.fn().mockResolvedValue(undefined),
}));

describe('Register self-hosted policies', () => {
  const originalElectron = globalThis.electron;
  let timeZoneSpy: { mockRestore: () => void } | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    resetAllStores();
  });

  afterEach(() => {
    timeZoneSpy?.mockRestore();
    globalThis.electron = originalElectron;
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

  it.each([
    ['saves the encryption keys under the credential it just stored', 7],
    ['names no owner for the encryption keys when no credential was stored', undefined],
  ])('%s', async (_name, owner) => {
    const electron = globalThis.electron!;
    globalThis.electron = {
      ...electron,
      storeRefreshToken: owner && vi.fn().mockResolvedValue(owner),
    } as unknown as typeof globalThis.electron;
    setSelfHostedDescriptor({
      emailPolicy: 'disabled',
      agePolicy: 'disabled',
      serviceInviteRequired: false,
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
    const onDirectSuccess = vi.fn();
    render(
      <Register
        onBack={vi.fn()}
        onSuccess={vi.fn()}
        onDirectSuccess={onDirectSuccess}
        onSwitchToLogin={vi.fn()}
      />
    );
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/username/i), 'alice_local');
    await user.type(screen.getByLabelText(/^password$/i), 'Str0ng!Passphrase#2026');
    await user.type(screen.getByLabelText(/confirm password/i), 'Str0ng!Passphrase#2026');
    await user.click(screen.getByRole('button', { name: /create account/i }));

    await waitFor(() => expect(onDirectSuccess).toHaveBeenCalled());
    // The main process refuses keys that name no owner, so the restart would ask for a new sign-in.
    const ownKeys = expect.objectContaining({ wrappingKeyBase64: 'own-wk' });
    if (owner) {
      expect(electron.storeE2EEKeysIfOwner).toHaveBeenCalledWith(ownKeys, owner);
    } else {
      expect(electron.storeE2EEKeysIfOwner).not.toHaveBeenCalled();
      expect(electron.storeE2EEKeys).toHaveBeenCalledWith(ownKeys);
    }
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

  function setTimeZone(timeZone: string) {
    const { resolvedOptions } = Intl.DateTimeFormat.prototype;
    timeZoneSpy = vi
      .spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions')
      .mockImplementation(function (this: Intl.DateTimeFormat) {
        return { ...resolvedOptions.call(this), timeZone };
      });
  }

  async function submitPendingSignupFromSydney(agePolicy: 'enabled' | 'disabled') {
    setTimeZone('Australia/Sydney');
    setSelfHostedDescriptor({ emailPolicy: 'required', agePolicy, serviceInviteRequired: false });
    if (agePolicy === 'enabled') {
      // The default policy rates AU as Level 2, which blocks signup, so serve AU at Level 1.
      useJurisdictionGateStore.getState().setPolicy(
        {
          ...DEFAULT_AGE_JURISDICTION_POLICY,
          jurisdictions: [
            { code: 'AU', label: 'Australia', level: 1, effective_date: '2025-12-10' },
          ],
        },
        null
      );
    } else {
      // A gate left by an abandoned attempt, which this signup must clear.
      useJurisdictionGateStore.getState().recordSignupObligation(1, true);
    }
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 201,
      json: async () => ({
        pending_id: 'mock-pending-id',
        email: 'test@example.com',
        expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
        code_expires_at: new Date(Date.now() + 2 * 60_000).toISOString(),
      }),
    });

    const onSuccess = vi.fn();
    render(<Register onBack={vi.fn()} onSuccess={onSuccess} onSwitchToLogin={vi.fn()} />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/email/i), 'test@example.com');
    await user.type(screen.getByLabelText(/username/i), 'carol_local');
    await user.type(screen.getByLabelText(/^password$/i), 'Str0ng!Passphrase#2026');
    await user.type(screen.getByLabelText(/confirm password/i), 'Str0ng!Passphrase#2026');
    if (agePolicy === 'enabled') {
      await user.click(screen.getByRole('checkbox', { name: /at least 16 years old/i }));
    }
    await user.click(screen.getByRole('button', { name: /create account/i }));
    await waitFor(() => {
      expect(onSuccess).toHaveBeenCalledWith({
        pendingId: 'mock-pending-id',
        email: 'test@example.com',
      });
    });
  }

  it('does not set a Level 1 gate after a pending signup when agePolicy is disabled', async () => {
    await submitPendingSignupFromSydney('disabled');

    const { pendingLevel1Gate, obligationLevel } = useJurisdictionGateStore.getState();
    expect(
      { pendingLevel1Gate, obligationLevel },
      'after a pending signup on an age-disabled server, no Level 1 gate is pending and obligation is 0'
    ).toEqual({ pendingLevel1Gate: false, obligationLevel: 0 });
  });

  it('sets a Level 1 gate after a pending signup from Australia when agePolicy is enabled', async () => {
    await submitPendingSignupFromSydney('enabled');

    const { pendingLevel1Gate, obligationLevel } = useJurisdictionGateStore.getState();
    expect({ pendingLevel1Gate, obligationLevel }).toEqual({
      pendingLevel1Gate: true,
      obligationLevel: 1,
    });
  });

  // Sydney resolves to a blocked region, and Chicago to one that needs a residency answer.
  it.each(['Australia/Sydney', 'America/Chicago'])(
    'starts CVNet sign-up from %s without an age gate when agePolicy is disabled and suppresses Google',
    async (timeZone) => {
      setTimeZone(timeZone);
      setSelfHostedDescriptor({
        emailPolicy: 'required',
        agePolicy: 'disabled',
        serviceInviteRequired: false,
      });
      useClientConfigStore.setState({
        serverCapabilities: { auth: { oauthProviders: ['google', 'cvnet'] }, features: {} },
      });
      (globalThis.electron as unknown as Record<string, unknown>).sso = { cvnetSignIn: vi.fn() };
      render(<Register onBack={vi.fn()} onSuccess={vi.fn()} onSwitchToLogin={vi.fn()} />);

      expect(screen.queryByRole('button', { name: /google/i })).not.toBeInTheDocument();
      await userEvent
        .setup()
        .click(screen.getByRole('button', { name: /create account with concord voice/i }));

      expect(useSSOStore.getState().state).toEqual({
        phase: 'cvnet_consent',
        intent: 'create',
      });
      const { pendingLevel1Gate, obligationLevel } = useJurisdictionGateStore.getState();
      expect({ pendingLevel1Gate, obligationLevel }).toEqual({
        pendingLevel1Gate: false,
        obligationLevel: 0,
      });
    }
  );

  it('asks for residency before CVNet sign-up when agePolicy is enabled', async () => {
    setTimeZone('America/Chicago');
    setSelfHostedDescriptor({
      emailPolicy: 'required',
      agePolicy: 'enabled',
      serviceInviteRequired: false,
    });
    useClientConfigStore.setState({
      serverCapabilities: { auth: { oauthProviders: ['google', 'cvnet'] }, features: {} },
    });
    (globalThis.electron as unknown as Record<string, unknown>).sso = { cvnetSignIn: vi.fn() };
    render(<Register onBack={vi.fn()} onSuccess={vi.fn()} onSwitchToLogin={vi.fn()} />);

    expect(screen.queryByRole('button', { name: /google/i })).not.toBeInTheDocument();
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: /create account with concord voice/i }));

    expect(await screen.findByText(/confirm your residency status/i)).toBeInTheDocument();
    expect(useSSOStore.getState().state).toEqual({ phase: 'idle' });
    expect(mockBegin).not.toHaveBeenCalled();
  });

  it('sends the service invite code into cvnet_consent, and asks for it when missing', async () => {
    setSelfHostedDescriptor({
      emailPolicy: 'required',
      agePolicy: 'disabled',
      serviceInviteRequired: true,
    });
    useClientConfigStore.setState({
      serverCapabilities: { auth: { oauthProviders: ['google', 'cvnet'] }, features: {} },
    });
    (globalThis.electron as unknown as Record<string, unknown>).sso = { cvnetSignIn: vi.fn() };
    render(<Register onBack={vi.fn()} onSuccess={vi.fn()} onSwitchToLogin={vi.fn()} />);
    const user = userEvent.setup();
    expect(screen.queryByRole('button', { name: /google/i })).not.toBeInTheDocument();
    const cvnet = screen.getByRole('button', { name: /create account with concord voice/i });

    await user.click(cvnet);
    expect(await screen.findByText(/service invite code is required/i)).toBeInTheDocument();
    const field = screen.getByLabelText(/service invite code/i);
    expect(field).toHaveFocus();
    expect(field).toHaveAccessibleDescription(/service invite code is required/i);
    expect(useSSOStore.getState().state).toEqual({ phase: 'idle' });

    await user.type(field, '  cvsi1.code ');
    await user.click(cvnet);
    expect(useSSOStore.getState().state).toEqual({
      phase: 'cvnet_consent',
      intent: 'create',
      serviceInviteCode: 'cvsi1.code',
    });
  });
});
