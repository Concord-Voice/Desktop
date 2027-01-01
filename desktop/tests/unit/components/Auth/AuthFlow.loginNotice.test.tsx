import { act, render, screen } from '../../../test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { _resetBootConnectionForTesting } from '@/renderer/services/system/bootConnection';
import { resetRuntimeServerBase } from '@/renderer/services/system/runtimeServerBase';
import { AGE_REQUIREMENT_DISABLED_NOTICE } from '@/renderer/services/system/ageClaim/ssoAgeAssuranceService';
import { SAAS_SERVICE_ID } from '@/shared/connectionIdentity';
import { resetAllStores } from '../../../helpers/store-helpers';

vi.mock('@/renderer/services/system/clientConfigService', () => ({
  clientConfigService: {
    resetAndRefreshRuntimeServer: vi.fn(() => Promise.resolve()),
  },
}));

vi.mock('@/renderer/components/Auth/ConnectionSelector', () => ({
  default: () => <div data-testid="connection-selector">Connection Selector</div>,
}));

vi.mock('@/renderer/components/Auth/ServerInput', () => ({
  default: () => <div data-testid="server-input">Server Input</div>,
}));

vi.mock('@/renderer/components/Auth/Register', () => ({
  default: () => <div data-testid="register">Register</div>,
}));

vi.mock('@/renderer/components/Auth/AccountRecovery', () => ({
  default: () => <div data-testid="account-recovery">Account Recovery</div>,
}));

vi.mock('@/renderer/components/Auth/EmailVerification', () => ({
  default: () => <div data-testid="email-verification">Email Verification</div>,
}));

vi.mock('@/renderer/components/Auth/SignupMFASetup', () => ({
  default: () => <div data-testid="signup-mfa-setup">MFA Setup</div>,
}));

vi.mock('@/renderer/components/Auth/ChangeEmail', () => ({
  ChangeEmail: () => <div data-testid="change-email">Change Email</div>,
}));

vi.mock('@/renderer/components/Auth/SSOPassphraseSetup', () => ({
  default: () => <div data-testid="sso-passphrase-setup">SSO Passphrase Setup</div>,
}));

vi.mock('@/renderer/components/Auth/SSOAccountLinkConfirm', () => ({
  default: () => <div data-testid="sso-link-confirm">SSO Link Confirm</div>,
}));

import AuthFlow from '@/renderer/components/Auth/AuthFlow';

describe('AuthFlow loginNotice routing (Desktop#50)', () => {
  const originalElectron = globalThis.electron;

  function installSaasConnection() {
    (globalThis as unknown as { electron?: unknown }).electron = {
      ...originalElectron,
      connection: {
        whoAmI: () => ({
          connectionId: 'abcdefghijklmnopqrstuv',
          generation: 1,
          serviceId: SAAS_SERVICE_ID,
          kind: 'saas',
          apiOrigin: 'https://api.concordvoice.chat',
        }),
      },
    };
    _resetBootConnectionForTesting();
  }

  beforeEach(() => {
    vi.clearAllMocks();
    resetAllStores();
    resetRuntimeServerBase();
    _resetBootConnectionForTesting();
  });

  afterEach(() => {
    resetRuntimeServerBase();
    _resetBootConnectionForTesting();
    (globalThis as unknown as { electron?: unknown }).electron = originalElectron;
  });

  it('routes directly to hosted-login and renders loginNotice when set before mount on SaaS', () => {
    installSaasConnection();
    useAuthStore.getState().setLoginNotice(AGE_REQUIREMENT_DISABLED_NOTICE);

    render(<AuthFlow />);

    expect(screen.queryByTestId('connection-selector')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Welcome Back' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(AGE_REQUIREMENT_DISABLED_NOTICE);
    expect(useAuthStore.getState().loginNotice).toBeNull();
  });

  it('transitions from SaaS connection-select to hosted-login and displays loginNotice when set after mount', () => {
    installSaasConnection();

    render(<AuthFlow />);
    expect(screen.getByTestId('connection-selector')).toBeInTheDocument();

    act(() => {
      useAuthStore.getState().setLoginNotice(AGE_REQUIREMENT_DISABLED_NOTICE);
    });

    expect(screen.queryByTestId('connection-selector')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Welcome Back' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(AGE_REQUIREMENT_DISABLED_NOTICE);
    expect(useAuthStore.getState().loginNotice).toBeNull();
  });

  it('leaves the MFA setup step for login when a reset ends its session', async () => {
    useAuthStore.setState({ accessToken: 'at', emailVerified: true, mfaSetupRequired: true });
    render(<AuthFlow />);
    expect(await screen.findByTestId('signup-mfa-setup')).toBeInTheDocument();

    act(() => {
      useAuthStore.setState({ accessToken: null });
      useAuthStore.getState().setLoginNotice(AGE_REQUIREMENT_DISABLED_NOTICE);
    });

    expect(screen.queryByTestId('signup-mfa-setup')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(AGE_REQUIREMENT_DISABLED_NOTICE);
  });

  it('routes legacy SaaS home step to hosted-login when loginNotice is set', () => {
    // Legacy mode (no electron.connection) also defaults to connection-select.
    render(<AuthFlow />);
    expect(screen.getByTestId('connection-selector')).toBeInTheDocument();

    act(() => {
      useAuthStore.getState().setLoginNotice(AGE_REQUIREMENT_DISABLED_NOTICE);
    });

    expect(screen.queryByTestId('connection-selector')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(AGE_REQUIREMENT_DISABLED_NOTICE);
  });
});
