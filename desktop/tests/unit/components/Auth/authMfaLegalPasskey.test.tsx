import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import fs from 'node:fs';
import path from 'node:path';
import {
  useClientConfigStore,
  ServerCapabilitiesSchema,
  DEFAULT_TERMS_URL,
  DEFAULT_PRIVACY_POLICY_URL,
  DEFAULT_MOBILE_POLICY_URL,
} from '@/renderer/stores/ui/clientConfigStore';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import Register from '@/renderer/components/Auth/Register';
import Login from '@/renderer/components/Auth/Login';
import { PhoneDisclosure } from '@/renderer/components/Auth/PhoneDelivery';
import SignupMFASetup from '@/renderer/components/Auth/SignupMFASetup';

const mockGetAssertion = vi.hoisted(() => vi.fn());

vi.mock('@/renderer/utils/webauthnOptions', async () => {
  const actual = (await vi.importActual('@/renderer/utils/webauthnOptions')) as Record<
    string,
    unknown
  >;
  return {
    ...actual,
    getAssertion: mockGetAssertion,
    parseWebAuthnOptions: (opts: unknown) => opts,
  };
});

vi.mock('@/renderer/components/Settings/MFASetup', () => ({
  default: ({
    method,
    credentialType,
    onComplete,
    onCancel,
  }: {
    method: string;
    credentialType?: string;
    onComplete: () => void;
    onCancel: () => void;
  }) => (
    <div data-testid={`wizard-${method}-${credentialType ?? 'none'}`}>
      <button type="button" onClick={onComplete}>
        Wizard Complete
      </button>
      <button type="button" onClick={onCancel}>
        Wizard Cancel
      </button>
    </div>
  ),
}));

vi.mock('@/renderer/components/Settings/EmailSmsSetup', () => ({
  default: ({ onComplete, onCancel }: { onComplete: () => void; onCancel: () => void }) => (
    <div data-testid="wizard-email">
      <button type="button" onClick={onComplete}>
        Email Complete
      </button>
      <button type="button" onClick={onCancel}>
        Email Cancel
      </button>
    </div>
  ),
}));

vi.mock('@/renderer/components/Settings/BackupEmailsSection', () => ({
  default: ({ onChanged }: { onChanged?: () => void }) => (
    <div data-testid="wizard-backup-emails">
      <button type="button" onClick={() => onChanged?.()}>
        Backup Changed
      </button>
    </div>
  ),
}));

vi.mock('@/renderer/components/Settings/PhoneMfaSetup', () => ({
  default: ({ onChanged }: { onChanged?: () => void }) => (
    <div data-testid="wizard-phone">
      <button type="button" onClick={() => onChanged?.()}>
        Phone Changed
      </button>
    </div>
  ),
}));

describe('Auth, Legal Policy, Mobile Policy, Passkey & Signup MFA UI', () => {
  beforeEach(() => {
    useClientConfigStore.getState().resetForRuntimeServer();
    useAuthStore.getState().clearAccessToken();
    mockGetAssertion.mockReset();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          mfa_enabled: false,
          methods: [],
          totp_enabled: false,
          totp_confirmed: false,
          webauthn_credentials: 0,
          email_mfa_enabled: false,
          sms_mfa_enabled: false,
        }),
        { status: 200 }
      )
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('parses new auth capabilities (mfaRequiredAtSignup, passkeysSupported, legal & mobile policy URLs)', () => {
    const parsed = ServerCapabilitiesSchema.parse({
      auth: {
        oauthProviders: ['google'],
        mfaRequiredAtSignup: true,
        passkeysSupported: true,
        termsUrl: 'https://concordvoice.com/terms',
        privacyPolicyUrl: 'https://concordvoice.com/privacy-policy',
        phoneMfa: {
          enabled: true,
          routes: ['text', 'whatsapp'],
          consentVersion: '1',
          consentRetentionDays: 30,
          termsUrl: 'https://concordvoice.com/terms',
          privacyUrl: 'https://concordvoice.com/privacy-policy',
          mobilePolicyUrl: 'https://concordvoice.com/mobile-terms',
          recoverySupported: true,
        },
      },
      features: {},
    });
    expect(parsed.auth.mfaRequiredAtSignup).toBe(true);
    expect(parsed.auth.passkeysSupported).toBe(true);
    expect(parsed.auth.termsUrl).toBe(DEFAULT_TERMS_URL);
    expect(parsed.auth.privacyPolicyUrl).toBe(DEFAULT_PRIVACY_POLICY_URL);
    expect(parsed.auth.phoneMfa?.mobilePolicyUrl).toBe(DEFAULT_MOBILE_POLICY_URL);
  });

  it('requires explicit Terms of Service, Privacy Policy, and 16+ age checkboxes in Register', () => {
    render(
      <MemoryRouter>
        <Register onBack={vi.fn()} onSuccess={vi.fn()} onSwitchToLogin={vi.fn()} />
      </MemoryRouter>
    );

    expect(screen.getByRole('link', { name: /Terms of Service/i })).toHaveAttribute(
      'href',
      DEFAULT_TERMS_URL
    );
    expect(screen.getByRole('link', { name: /Privacy Policy/i })).toHaveAttribute(
      'href',
      DEFAULT_PRIVACY_POLICY_URL
    );

    fireEvent.click(screen.getByRole('button', { name: /Create Account/i }));
    expect(screen.getByText(/You must confirm you are at least 16 years old/i)).toBeInTheDocument();
    expect(screen.getByText(/You must accept the Terms of Service/i)).toBeInTheDocument();
    expect(screen.getByText(/You must accept the Privacy Policy/i)).toBeInTheDocument();
  });

  it('renders Mobile Verification Policy link in PhoneDisclosure', () => {
    render(
      <PhoneDisclosure
        capability={{
          enabled: true,
          routes: ['text'],
          consentVersion: '1',
          consentRetentionDays: 30,
          termsUrl: DEFAULT_TERMS_URL,
          privacyUrl: DEFAULT_PRIVACY_POLICY_URL,
          mobilePolicyUrl: DEFAULT_MOBILE_POLICY_URL,
          recoverySupported: true,
          enrollmentPolicyVersion: 1,
        }}
      />
    );

    expect(screen.getByRole('link', { name: /Mobile Verification Policy/i })).toHaveAttribute(
      'href',
      DEFAULT_MOBILE_POLICY_URL
    );
  });

  it('hides Skip for now and locks Continue when mfaRequiredAtSignup is true', async () => {
    useClientConfigStore.getState().setServerCapabilities({
      auth: {
        oauthProviders: [],
        mfaRequiredAtSignup: true,
        passkeysSupported: true,
      },
      features: {},
    });

    render(<SignupMFASetup onComplete={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /Skip for now/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Continue to Concord/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /^Passkey$/i })).toBeInTheDocument();
  });

  it('shows Skip for now when mfaRequiredAtSignup is false', () => {
    useClientConfigStore.getState().setServerCapabilities({
      auth: {
        oauthProviders: [],
        mfaRequiredAtSignup: false,
        passkeysSupported: true,
      },
      features: {},
    });

    const onComplete = vi.fn();
    render(<SignupMFASetup onComplete={onComplete} />);
    const skipBtn = screen.getByRole('button', { name: /Skip for now/i });
    expect(skipBtn).toBeInTheDocument();
    fireEvent.click(skipBtn);
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it('opens and completes/cancels every SignupMFASetup wizard and handles active factor + status errors', async () => {
    useClientConfigStore.getState().setServerCapabilities({
      auth: {
        oauthProviders: [],
        mfaRequiredAtSignup: true,
        passkeysSupported: true,
        phoneMfa: {
          enabled: true,
          routes: ['text'],
          consentVersion: '1',
          consentRetentionDays: 30,
          termsUrl: DEFAULT_TERMS_URL,
          privacyUrl: DEFAULT_PRIVACY_POLICY_URL,
          mobilePolicyUrl: DEFAULT_MOBILE_POLICY_URL,
          recoverySupported: true,
        },
      },
      features: {},
    });

    const onComplete = vi.fn();
    render(<SignupMFASetup onComplete={onComplete} />);

    // TOTP wizard: open & cancel
    fireEvent.click(screen.getByRole('button', { name: /Authenticator App/i }));
    expect(screen.getByTestId('wizard-totp-none')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Wizard Cancel' }));

    // Passkey wizard: open & complete
    fireEvent.click(screen.getByRole('button', { name: /^Passkey$/i }));
    expect(screen.getByTestId('wizard-webauthn-passkey')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Wizard Complete' }));

    // Security Key wizard: open & cancel
    fireEvent.click(await screen.findByRole('button', { name: /Security Key/i }));
    expect(screen.getByTestId('wizard-webauthn-hardware')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Wizard Cancel' }));

    // Email & Backup Emails wizard: open, trigger backup change, & cancel
    fireEvent.click(screen.getByRole('button', { name: /Email & Backup Emails/i }));
    expect(screen.getByTestId('wizard-email')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Backup Changed' }));
    fireEvent.click(screen.getByRole('button', { name: 'Email Cancel' }));

    // Phone wizard: open, trigger changed, then open again & click Back
    fireEvent.click(screen.getByRole('button', { name: /Phone Verification/i }));
    expect(screen.getByTestId('wizard-phone')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Phone Changed' }));
    fireEvent.click(await screen.findByRole('button', { name: /Phone Verification/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));

    // Return active TOTP factor on next status fetch
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          mfa_enabled: true,
          methods: ['totp'],
          totp_enabled: true,
          totp_confirmed: true,
        }),
        { status: 200 }
      )
    );
    fireEvent.click(screen.getByRole('button', { name: /Authenticator App/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Wizard Complete' }));

    expect(
      await screen.findByText(/Two-factor authentication is active on your account/i)
    ).toBeInTheDocument();
    const continueBtn = screen.getByRole('button', { name: /Continue to Concord/i });
    expect(continueBtn).toBeEnabled();
    fireEvent.click(continueBtn);
    expect(onComplete).toHaveBeenCalledTimes(1);

    // Status error (non-ok response)
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('{}', { status: 500 }));
    render(<SignupMFASetup onComplete={vi.fn()} />);
    expect(
      await screen.findByText(/Could not check your current security status/i)
    ).toBeInTheDocument();
  });

  it('handles Login passkey sign-in happy path and error branches', async () => {
    useClientConfigStore.getState().setServerCapabilities({
      auth: {
        oauthProviders: [],
        passkeysSupported: true,
      },
      features: {},
    });

    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    // 1. Begin error (400)
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Passkeys unavailable' }), { status: 400 })
    );
    render(
      <MemoryRouter>
        <Login
          onBack={vi.fn()}
          onSuccess={vi.fn()}
          onSwitchToRegister={vi.fn()}
          onForgotPassword={vi.fn()}
        />
      </MemoryRouter>
    );

    fireEvent.click(screen.getByRole('button', { name: /Sign in with a passkey/i }));
    expect(await screen.findByText(/Passkeys unavailable/i)).toBeInTheDocument();

    // 2. Cancelled assertion (null)
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ challenge_id: 'ch-1', options: {} }), { status: 200 })
    );
    mockGetAssertion.mockResolvedValueOnce(null);
    fireEvent.click(screen.getByRole('button', { name: /Sign in with a passkey/i }));
    expect(await screen.findByText(/Passkey sign-in was cancelled/i)).toBeInTheDocument();

    // 3. Finish error (401)
    const mockCred = {
      id: 'cred-1',
      rawId: new Uint8Array([1, 2]).buffer,
      type: 'public-key',
      response: {
        authenticatorData: new Uint8Array([3, 4]).buffer,
        clientDataJSON: new Uint8Array([5, 6]).buffer,
        signature: new Uint8Array([7, 8]).buffer,
        userHandle: new Uint8Array([9, 10]).buffer,
      },
    };
    fetchSpy
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ challenge_id: 'ch-2', options: {} }), { status: 200 })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'Invalid assertion' }), { status: 401 })
      );
    mockGetAssertion.mockResolvedValueOnce(mockCred);
    fireEvent.click(screen.getByRole('button', { name: /Sign in with a passkey/i }));
    expect(await screen.findByText(/Invalid assertion/i)).toBeInTheDocument();

    // 4. Happy path
    fetchSpy
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ challenge_id: 'ch-3', options: {} }), { status: 200 })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ passkey_token: 'pk-tok', email: 'alice@example.com' }), {
          status: 200,
        })
      );
    mockGetAssertion.mockResolvedValueOnce(mockCred);
    fireEvent.click(screen.getByRole('button', { name: /Sign in with a passkey/i }));
    await waitFor(() => {
      expect(screen.getByText(/Passkey verified/i)).toBeInTheDocument();
    });
    // The server's name for the account is not suggested: the typed name finds the split mark.
    expect(screen.queryByText(/alice@example\.com/)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/^Email$/i)).toHaveValue('');
  });

  it('AC11 vocabulary guard: no internal accountguard jargon in user-facing copy', () => {
    const filesToCheck = [
      path.resolve(__dirname, '../../../../src/renderer/components/Auth/SignupMFASetup.tsx'),
      path.resolve(
        __dirname,
        '../../../../src/renderer/components/Settings/BackupEmailsSection.tsx'
      ),
      path.resolve(__dirname, '../../../../src/renderer/components/Auth/Register.tsx'),
      path.resolve(__dirname, '../../../../src/renderer/components/Auth/SSOPassphraseSetup.tsx'),
    ];
    const forbidden = /\b(keeper|anchor|maturity|matures_at)\b|Δ/i;
    for (const filePath of filesToCheck) {
      const content = fs.readFileSync(filePath, 'utf8');
      const visibleLines = content
        .split('\n')
        .filter((line) => !line.trim().startsWith('import ') && !line.includes('matures_at?:'))
        .join('\n');
      expect(visibleLines).not.toMatch(forbidden);
    }
  });
});
