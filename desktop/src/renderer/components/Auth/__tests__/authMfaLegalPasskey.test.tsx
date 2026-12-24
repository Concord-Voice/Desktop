import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import fs from 'node:fs';
import path from 'node:path';
import {
  useClientConfigStore,
  ServerCapabilitiesSchema,
  DEFAULT_TERMS_URL,
  DEFAULT_PRIVACY_POLICY_URL,
  DEFAULT_MOBILE_POLICY_URL,
} from '../../../stores/ui/clientConfigStore';
import { useAuthStore } from '../../../stores/auth/authStore';
import Register from '../Register';
import { PhoneDisclosure } from '../PhoneDelivery';
import SignupMFASetup from '../SignupMFASetup';

describe('Auth, Legal Policy, Mobile Policy, Passkey & Signup MFA UI', () => {
  beforeEach(() => {
    useClientConfigStore.getState().resetForRuntimeServer();
    useAuthStore.getState().clearAccessToken();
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

  it('AC11 vocabulary guard: no internal accountguard jargon in user-facing copy', () => {
    const filesToCheck = [
      path.resolve(__dirname, '../SignupMFASetup.tsx'),
      path.resolve(__dirname, '../../Settings/BackupEmailsSection.tsx'),
      path.resolve(__dirname, '../Register.tsx'),
      path.resolve(__dirname, '../SSOPassphraseSetup.tsx'),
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
