import { act, render, screen, userEvent, waitFor } from '../../../test-utils';
import Register from '@/renderer/components/Auth/Register';
import {
  resetRuntimeServerBase,
  setRuntimeServerBase,
} from '@/renderer/services/system/runtimeServerBase';
import { vi } from 'vitest';
import { usePendingRegistrationStore } from '@/renderer/stores/auth/pendingRegistrationStore';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { useClientConfigStore } from '@/renderer/stores/ui/clientConfigStore';
import { e2eeService } from '@/renderer/services/e2ee/e2eeService';
import { newAccountKey, type NewAccountKey } from '@/renderer/services/auth/passwordProof';
import { abandonSSOReservation } from '@/renderer/services/system/ssoService';
import { authOf, newKey, newKeyFields } from '../../../helpers/fakeAccountKey';
import { resetAllStores } from '../../../helpers/store-helpers';

import type * as SsoServiceModule from '@/renderer/services/system/ssoService';
import type * as SharedAgeModule from '@/shared/age';

const requireSupportedVersion = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/renderer/services/auth/passwordProof', async (original) =>
  (await import('../../../helpers/fakeAccountKey')).fakePasswordProof(original)
);
vi.mock('@/renderer/services/auth/credentialSettings', async (original) =>
  (await import('../../../helpers/fakeAccountKey')).fakeCredentialSettings(original)
);
vi.mock('@/renderer/utils/crypto/splitCredential', async (original) =>
  (await import('../../../helpers/fakeAccountKey')).fakeSplitCredential(original)
);
vi.mock('@/renderer/services/system/signInVersionCheck', () => ({ requireSupportedVersion }));

const mockEstimateJurisdiction = vi.hoisted(() =>
  vi.fn(() => ({
    obligationLevel: 0 as const,
    confidence: 'high' as const,
    obligationSources: ['client' as const],
    conflictFlag: false,
    vpnFlagged: false,
    requiresNegativeCertification: false,
    gateAction: 'checkbox' as const,
    policyVersion: '2026-12-28.1',
  }))
);

vi.mock('@/renderer/services/system/ageClaim/jurisdictionPolicyService', () => ({
  ensureAgeJurisdictionPolicyLoaded: vi.fn().mockResolvedValue({
    policy_version: '2026-12-28.1',
    obligation_schema_version: 'v1',
    jurisdictions: [],
    vpn_policy: {
      requires_negative_certification: true,
      forces_level_2: false,
      confidence_cap: 'medium',
    },
    level_2_policy: { action: 'block' },
  }),
  resetAgeJurisdictionPolicyCache: vi.fn(),
}));

vi.mock('@/shared/age', async (importOriginal) => {
  const actual = await importOriginal<typeof SharedAgeModule>();
  return {
    ...actual,
    estimateJurisdictionObligation: mockEstimateJurisdiction,
  };
});
// Mock global fetch
const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

// Mock e2eeService — Register must initialize it with the generated keys on a
// successful registration so a new user has E2EE ready at /app without a
// separate login (otherwise channel creation hits "Setting up secure messaging"
// until logout→login). See #1274.
//
// Stateful (per #1278 review): initialize() flips `initialized` on, clearKeys()
// off, and getSessionKeys() returns keys ONLY while initialized — mirroring the
// real service so the failure-path tests can't false-pass on a post-clearKeys
// persist (getSessionKeys → null after clearKeys, so the persist block no-ops).
// `e2eeState` is reset per test in beforeEach.
const e2eeState = vi.hoisted(() => ({ initialized: false }));
vi.mock('@/renderer/services/e2ee/e2eeService', () => ({
  e2eeService: {
    initializeFromDerivedKeys: vi.fn(async () => {
      e2eeState.initialized = true;
    }),
    getSessionKeys: vi.fn(() =>
      e2eeState.initialized
        ? {
            wrappingKeyBase64: 'wk',
            preferencesKeyBase64: 'pk',
            wrappedPrivateKeyBase64: 'wpk', // pragma: allowlist secret
          }
        : null
    ),
    clearKeys: vi.fn(() => {
      e2eeState.initialized = false;
    }),
  },
}));

// #2394: partial-mock ssoService so the pre-submit reservation release can be
// observed. Only abandonSSOReservation is replaced — the rest of the module is
// real, so nothing else in this suite changes behavior.
vi.mock('@/renderer/services/system/ssoService', async (importOriginal) => {
  const actual = await importOriginal<typeof SsoServiceModule>();
  return { ...actual, abandonSSOReservation: vi.fn().mockResolvedValue(true) };
});

// Mock useSSOFlow so we can assert the SSOButton wiring without exercising
// the full loopback flow. The actual flow is covered in ssoService.test.ts.
const beginSSOMock = vi.fn();
vi.mock('@/renderer/hooks/ui/useSSOFlow', () => ({
  useSSOFlow: () => ({ begin: beginSSOMock }),
}));

describe('Register', () => {
  const onBack = vi.fn();
  const onSuccess = vi.fn();
  const onSwitchToLogin = vi.fn();

  const defaultStageRegistrationE2EEKeys = window.electron.stageRegistrationE2EEKeys;

  beforeEach(() => {
    vi.clearAllMocks();
    e2eeState.initialized = false;
    resetAllStores();
    resetRuntimeServerBase();
    useClientConfigStore.getState().setServerCapabilities({
      auth: { oauthProviders: ['google', 'apple'] },
      features: {},
    });
    usePendingRegistrationStore.getState().clearPending();
  });

  afterEach(() => {
    // Tests that exercise E2EE staging override window.electron.stageRegistrationE2EEKeys
    // on the shared preload mock (tests/setup.ts). Restore the default so it
    // can't leak into later tests and make them order-dependent. (#1278 review.)
    (
      window.electron as unknown as {
        stageRegistrationE2EEKeys: typeof defaultStageRegistrationE2EEKeys;
      }
    ).stageRegistrationE2EEKeys = defaultStageRegistrationE2EEKeys;
  });

  it('renders registration form', () => {
    render(<Register onBack={onBack} onSuccess={onSuccess} onSwitchToLogin={onSwitchToLogin} />);
    expect(screen.getByText('Create Your Account')).toBeInTheDocument();
    expect(screen.getByText(/Join the Concord Voice network/)).toBeInTheDocument();
  });

  it('renders all form fields', () => {
    render(<Register onBack={onBack} onSuccess={onSuccess} onSwitchToLogin={onSwitchToLogin} />);
    expect(screen.getByPlaceholderText('you@example.com')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('your_username')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Create a strong password')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Confirm your password')).toBeInTheDocument();
  });

  it('renders age confirmation checkbox', () => {
    render(<Register onBack={onBack} onSuccess={onSuccess} onSwitchToLogin={onSwitchToLogin} />);
    expect(screen.getByText(/at least 16 years old/)).toBeInTheDocument();
  });

  it('renders E2EE info banner', () => {
    render(<Register onBack={onBack} onSuccess={onSuccess} onSwitchToLogin={onSwitchToLogin} />);
    expect(screen.getByText('End-to-End Encryption Enabled')).toBeInTheDocument();
  });

  it('shows email validation error', async () => {
    const user = userEvent.setup();
    render(<Register onBack={onBack} onSuccess={onSuccess} onSwitchToLogin={onSwitchToLogin} />);
    await user.click(screen.getByText('Create Account'));
    expect(screen.getByText('Email is required')).toBeInTheDocument();
  });

  it('shows username validation error', async () => {
    const user = userEvent.setup();
    render(<Register onBack={onBack} onSuccess={onSuccess} onSwitchToLogin={onSwitchToLogin} />);
    await user.type(screen.getByPlaceholderText('you@example.com'), 'test@example.com');
    await user.click(screen.getByText('Create Account'));
    expect(screen.getByText('Username is required')).toBeInTheDocument();
  });

  it('shows password validation error for short password', async () => {
    const user = userEvent.setup();
    render(<Register onBack={onBack} onSuccess={onSuccess} onSwitchToLogin={onSwitchToLogin} />);
    await user.type(screen.getByPlaceholderText('you@example.com'), 'test@example.com');
    await user.type(screen.getByPlaceholderText('your_username'), 'testuser');
    await user.type(screen.getByPlaceholderText('Create a strong password'), 'short');
    await user.type(screen.getByPlaceholderText('Confirm your password'), 'short');
    await user.click(screen.getByText('Create Account'));
    expect(screen.getByText('Must be at least 12 characters')).toBeInTheDocument();
  });

  it('shows password mismatch error', async () => {
    const user = userEvent.setup();
    render(<Register onBack={onBack} onSuccess={onSuccess} onSwitchToLogin={onSwitchToLogin} />);
    await user.type(screen.getByPlaceholderText('you@example.com'), 'test@example.com');
    await user.type(screen.getByPlaceholderText('your_username'), 'testuser');
    await user.type(
      screen.getByPlaceholderText('Create a strong password'),
      'MySecurePassword123!'
    );
    await user.type(screen.getByPlaceholderText('Confirm your password'), 'DifferentPassword456!');
    await user.click(screen.getByText('Create Account'));
    expect(screen.getByText('Passwords do not match')).toBeInTheDocument();
  });

  it('shows age confirmation error', async () => {
    const user = userEvent.setup();
    render(<Register onBack={onBack} onSuccess={onSuccess} onSwitchToLogin={onSwitchToLogin} />);
    await user.type(screen.getByPlaceholderText('you@example.com'), 'test@example.com');
    await user.type(screen.getByPlaceholderText('your_username'), 'testuser');
    await user.type(
      screen.getByPlaceholderText('Create a strong password'),
      'MySecurePassword123!'
    );
    await user.type(screen.getByPlaceholderText('Confirm your password'), 'MySecurePassword123!');
    await user.click(screen.getByText('Create Account'));
    expect(screen.getByText(/must confirm you are at least 16/)).toBeInTheDocument();
  });

  it('shows the password match while typing, so pressing the button moves nothing', async () => {
    const user = userEvent.setup();
    render(<Register onBack={onBack} onSuccess={onSuccess} onSwitchToLogin={onSwitchToLogin} />);
    await user.type(
      screen.getByPlaceholderText('Create a strong password'),
      'MySecurePassword123!'
    );
    const confirm = screen.getByPlaceholderText('Confirm your password');
    await user.type(confirm, 'MySecurePassword123!');
    expect(confirm).toHaveFocus();
    expect(screen.getByText('✓ Passwords match')).toBeInTheDocument();
  });

  it('drops the mismatch error while the first password is corrected', async () => {
    const user = userEvent.setup();
    render(<Register onBack={onBack} onSuccess={onSuccess} onSwitchToLogin={onSwitchToLogin} />);
    const password = screen.getByPlaceholderText('Create a strong password');
    await user.type(password, 'MySecurePassword123');
    await user.type(screen.getByPlaceholderText('Confirm your password'), 'MySecurePassword123!');
    await user.click(password);
    expect(screen.getByText('Passwords do not match')).toBeInTheDocument();
    await user.type(password, '!');
    expect(password).toHaveFocus();
    expect(screen.queryByText('Passwords do not match')).not.toBeInTheDocument();
    expect(screen.getByText('✓ Passwords match')).toBeInTheDocument();
  });

  it('shows username hint with identity', async () => {
    const user = userEvent.setup();
    render(<Register onBack={onBack} onSuccess={onSuccess} onSwitchToLogin={onSwitchToLogin} />);
    await user.type(screen.getByPlaceholderText('your_username'), 'myname');
    expect(screen.getByText(/identity: @myname/)).toBeInTheDocument();
  });

  it('calls onBack when back button is clicked', async () => {
    const user = userEvent.setup();
    render(<Register onBack={onBack} onSuccess={onSuccess} onSwitchToLogin={onSwitchToLogin} />);
    await user.click(screen.getByText(/Back to Connection Options/));
    expect(onBack).toHaveBeenCalled();
  });

  it('calls onSwitchToLogin when sign in is clicked', async () => {
    const user = userEvent.setup();
    render(<Register onBack={onBack} onSuccess={onSuccess} onSwitchToLogin={onSwitchToLogin} />);
    await user.click(screen.getByText('Sign in'));
    expect(onSwitchToLogin).toHaveBeenCalled();
  });

  it('renders terms text', () => {
    render(<Register onBack={onBack} onSuccess={onSuccess} onSwitchToLogin={onSwitchToLogin} />);
    expect(screen.getByText(/Terms of Service and Privacy Policy/)).toBeInTheDocument();
  });

  it('on 201 response, writes pending registration to store', async () => {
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

    const user = userEvent.setup();
    render(<Register onBack={onBack} onSuccess={onSuccess} onSwitchToLogin={onSwitchToLogin} />);
    await user.type(screen.getByPlaceholderText('you@example.com'), 'test@example.com');
    await user.type(screen.getByPlaceholderText('your_username'), 'testuser');
    await user.type(
      screen.getByPlaceholderText('Create a strong password'),
      'MySecurePassword123!'
    );
    await user.type(screen.getByPlaceholderText('Confirm your password'), 'MySecurePassword123!');
    await user.click(screen.getByText(/at least 16 years old/));
    await user.click(screen.getByRole('checkbox', { name: /Terms of Service/i }));
    await user.click(screen.getByRole('checkbox', { name: /Privacy Policy/i }));
    await user.click(screen.getByText('Create Account'));

    await vi.waitFor(() => {
      expect(usePendingRegistrationStore.getState().pendingId).toBe('mock-pending-id');
    });
    expect(useAuthStore.getState().accessToken).toBeNull();
    expect(onSuccess).toHaveBeenCalledWith({
      pendingId: 'mock-pending-id',
      email: 'test@example.com',
    });
  });

  it('initializes e2eeService with the generated keys on successful registration', async () => {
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

    // stageRegistrationE2EEKeys persists the staged keys bound to a main-issued
    // nonce so EmailVerification can adopt them only after matching registration.
    const stageKeysMock = vi
      .fn()
      .mockResolvedValue({ ok: true, registrationNonce: '12345678-1234-4123-8123-1234567890ab' });
    (
      window.electron as unknown as { stageRegistrationE2EEKeys: typeof stageKeysMock }
    ).stageRegistrationE2EEKeys = stageKeysMock;

    const user = userEvent.setup();
    render(<Register onBack={onBack} onSuccess={onSuccess} onSwitchToLogin={onSwitchToLogin} />);
    await user.type(screen.getByPlaceholderText('you@example.com'), 'test@example.com');
    await user.type(screen.getByPlaceholderText('your_username'), 'testuser');
    await user.type(
      screen.getByPlaceholderText('Create a strong password'),
      'MySecurePassword123!'
    );
    await user.type(screen.getByPlaceholderText('Confirm your password'), 'MySecurePassword123!');
    await user.click(screen.getByText(/at least 16 years old/));
    await user.click(screen.getByRole('checkbox', { name: /Terms of Service/i }));
    await user.click(screen.getByRole('checkbox', { name: /Privacy Policy/i }));
    await user.click(screen.getByText('Create Account'));

    // Mocked crypto returns wrappedPrivateKey/salt='mock', alg='argon2id'; the
    // password typed is 'MySecurePassword123!'. Initializing here is what lets a
    // freshly-registered user create channels / message without a re-login.
    await vi.waitFor(() => {
      expect(e2eeService.initializeFromDerivedKeys).toHaveBeenCalledWith(
        { ...newKey('MySecurePassword123!').credential, descriptor: 'new-descriptor' },
        newKeyFields.wrapped_private_key
      );
    });

    // Session keys must be staged with the main process (mirrors Login.tsx
    // persistence) so E2EE survives an app restart once registration completes.
    expect(stageKeysMock).toHaveBeenCalledWith({
      wrappingKeyBase64: 'wk',
      preferencesKeyBase64: 'pk',
      wrappedPrivateKeyBase64: 'wpk', // pragma: allowlist secret
    });

    // Registration still completes, and init must precede navigation (onSuccess)
    // so E2EE is ready by the time the user reaches /app.
    expect(onSuccess).toHaveBeenCalledWith({
      pendingId: 'mock-pending-id',
      email: 'test@example.com',
    });
    const initOrder = vi.mocked(e2eeService.initializeFromDerivedKeys).mock.invocationCallOrder[0];
    const onSuccessOrder = onSuccess.mock.invocationCallOrder[0];
    expect(initOrder).toBeLessThan(onSuccessOrder);
  });

  it('completes registration even if e2eeService init fails (non-fatal)', async () => {
    vi.mocked(e2eeService.initializeFromDerivedKeys).mockRejectedValueOnce(new Error('init boom'));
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

    const user = userEvent.setup();
    render(<Register onBack={onBack} onSuccess={onSuccess} onSwitchToLogin={onSwitchToLogin} />);
    await user.type(screen.getByPlaceholderText('you@example.com'), 'test@example.com');
    await user.type(screen.getByPlaceholderText('your_username'), 'testuser');
    await user.type(
      screen.getByPlaceholderText('Create a strong password'),
      'MySecurePassword123!'
    );
    await user.type(screen.getByPlaceholderText('Confirm your password'), 'MySecurePassword123!');
    await user.click(screen.getByText(/at least 16 years old/));
    await user.click(screen.getByRole('checkbox', { name: /Terms of Service/i }));
    await user.click(screen.getByRole('checkbox', { name: /Privacy Policy/i }));
    await user.click(screen.getByText('Create Account'));

    // A failed E2EE pre-init must NOT break an otherwise-successful registration
    // — the user falls back to the prior behavior (secure messaging needs a
    // manual logout→login). The catch must also clearKeys() to roll back any
    // partial init so isInitialized is honestly false (not a half-init singleton).
    await vi.waitFor(() => {
      expect(onSuccess).toHaveBeenCalledWith({
        pendingId: 'mock-pending-id',
        email: 'test@example.com',
      });
    });
    expect(usePendingRegistrationStore.getState().pendingId).toBe('mock-pending-id');
    expect(e2eeService.clearKeys).toHaveBeenCalled();
  });

  it('keeps the in-memory E2EE session when only keychain persistence fails', async () => {
    // initialize() succeeds but stageRegistrationE2EEKeys() throws (e.g. keychain locked).
    // clearKeys() must NOT be called — destroying the valid in-memory session
    // over a persistence failure would lose E2EE for the current session, not
    // just on restart (#1278 review, Gitar finding).
    const stageKeysMock = vi.fn().mockRejectedValue(new Error('keychain locked'));
    (
      window.electron as unknown as { stageRegistrationE2EEKeys: typeof stageKeysMock }
    ).stageRegistrationE2EEKeys = stageKeysMock;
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

    const user = userEvent.setup();
    render(<Register onBack={onBack} onSuccess={onSuccess} onSwitchToLogin={onSwitchToLogin} />);
    await user.type(screen.getByPlaceholderText('you@example.com'), 'test@example.com');
    await user.type(screen.getByPlaceholderText('your_username'), 'testuser');
    await user.type(
      screen.getByPlaceholderText('Create a strong password'),
      'MySecurePassword123!'
    );
    await user.type(screen.getByPlaceholderText('Confirm your password'), 'MySecurePassword123!');
    await user.click(screen.getByText(/at least 16 years old/));
    await user.click(screen.getByRole('checkbox', { name: /Terms of Service/i }));
    await user.click(screen.getByRole('checkbox', { name: /Privacy Policy/i }));
    await user.click(screen.getByText('Create Account'));

    await vi.waitFor(() => {
      expect(stageKeysMock).toHaveBeenCalled();
    });
    expect(onSuccess).toHaveBeenCalledWith({
      pendingId: 'mock-pending-id',
      email: 'test@example.com',
    });
    // The persistence failure must leave the in-memory session intact.
    expect(e2eeService.clearKeys).not.toHaveBeenCalled();
  });

  it('sends no password when the server needs a newer app', async () => {
    requireSupportedVersion.mockRejectedValueOnce(new Error('Update the app'));

    const user = userEvent.setup();
    render(<Register onBack={onBack} onSuccess={onSuccess} onSwitchToLogin={onSwitchToLogin} />);
    await user.type(screen.getByPlaceholderText('you@example.com'), 'test@example.com');
    await user.type(screen.getByPlaceholderText('your_username'), 'testuser');
    await user.type(
      screen.getByPlaceholderText('Create a strong password'),
      'MySecurePassword123!'
    );
    await user.type(screen.getByPlaceholderText('Confirm your password'), 'MySecurePassword123!');
    await user.click(screen.getByText(/at least 16 years old/));
    await user.click(screen.getByRole('checkbox', { name: /Terms of Service/i }));
    await user.click(screen.getByRole('checkbox', { name: /Privacy Policy/i }));
    await user.click(screen.getByText('Create Account'));

    expect(await screen.findByText('Update the app')).toBeInTheDocument();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('sends no password after the server selection changed', async () => {
    requireSupportedVersion.mockImplementationOnce(async () => {
      setRuntimeServerBase('https://server-b.example');
    });

    const user = userEvent.setup();
    render(<Register onBack={onBack} onSuccess={onSuccess} onSwitchToLogin={onSwitchToLogin} />);
    await user.type(screen.getByPlaceholderText('you@example.com'), 'test@example.com');
    await user.type(screen.getByPlaceholderText('your_username'), 'testuser');
    await user.type(
      screen.getByPlaceholderText('Create a strong password'),
      'MySecurePassword123!'
    );
    await user.type(screen.getByPlaceholderText('Confirm your password'), 'MySecurePassword123!');
    await user.click(screen.getByText(/at least 16 years old/));
    await user.click(screen.getByRole('checkbox', { name: /Terms of Service/i }));
    await user.click(screen.getByRole('checkbox', { name: /Privacy Policy/i }));
    await user.click(screen.getByText('Create Account'));

    expect(await screen.findByText(/the server changed/)).toBeInTheDocument();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('shows error on registration failure', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      json: async () => ({ error: 'Email already registered' }),
    });

    const user = userEvent.setup();
    render(<Register onBack={onBack} onSuccess={onSuccess} onSwitchToLogin={onSwitchToLogin} />);
    await user.type(screen.getByPlaceholderText('you@example.com'), 'test@example.com');
    await user.type(screen.getByPlaceholderText('your_username'), 'testuser');
    await user.type(
      screen.getByPlaceholderText('Create a strong password'),
      'MySecurePassword123!'
    );
    await user.type(screen.getByPlaceholderText('Confirm your password'), 'MySecurePassword123!');
    await user.click(screen.getByText(/at least 16 years old/));
    await user.click(screen.getByRole('checkbox', { name: /Terms of Service/i }));
    await user.click(screen.getByRole('checkbox', { name: /Privacy Policy/i }));
    await user.click(screen.getByText('Create Account'));

    await vi.waitFor(() => {
      expect(screen.getByText('Email already registered')).toBeInTheDocument();
    });
  });

  it('clears field error when user starts typing', async () => {
    const user = userEvent.setup();
    render(<Register onBack={onBack} onSuccess={onSuccess} onSwitchToLogin={onSwitchToLogin} />);
    await user.click(screen.getByText('Create Account'));
    expect(screen.getByText('Email is required')).toBeInTheDocument();
    await user.type(screen.getByPlaceholderText('you@example.com'), 't');
    expect(screen.queryByText('Email is required')).not.toBeInTheDocument();
  });

  // ── SSO entry point (#270) ────────────────────────────────────────────
  // The Register form mounts an SSOButton above the email/password form.
  // Clicking it must invoke useSSOFlow().begin('google') so the loopback
  // OAuth flow starts. We mock useSSOFlow at the module level (above) to
  // assert the wiring without exercising the loopback round-trip itself
  // (covered in ssoService.test.ts).

  it('calls useSSOFlow().begin("google") when the Sign in with Google button is clicked', async () => {
    beginSSOMock.mockClear();
    const user = userEvent.setup();
    render(<Register onBack={onBack} onSuccess={onSuccess} onSwitchToLogin={onSwitchToLogin} />);

    await user.click(screen.getByRole('button', { name: /sign in with google/i }));
    expect(beginSSOMock).toHaveBeenCalledWith('google', undefined);
  });

  // ── Apple SSO entry point (#271) ──────────────────────────────────────

  it('renders the Sign in with Apple button alongside Google on the registration form', () => {
    // App Store policy parity: when Google sign-in is offered, Apple must
    // also be offered. Both buttons live in the same .register-sso-row above
    // the email/password form. SSOButton's `provider="apple"` variant
    // renders the Apple logo + "Sign in with Apple" label per Apple HIG
    // (forward-shaped in PR #808).
    render(<Register onBack={onBack} onSuccess={onSuccess} onSwitchToLogin={onSwitchToLogin} />);
    expect(screen.getByRole('button', { name: /sign in with apple/i })).toBeInTheDocument();
    // Google still rendered — Apple is additive, not a replacement.
    expect(screen.getByRole('button', { name: /sign in with google/i })).toBeInTheDocument();
  });

  it('hides SSO buttons and divider when server capabilities are unavailable', () => {
    useClientConfigStore.getState().setServerCapabilities(null);

    render(<Register onBack={onBack} onSuccess={onSuccess} onSwitchToLogin={onSwitchToLogin} />);

    expect(screen.queryByRole('button', { name: /sign in with google/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /sign in with apple/i })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('separator', { name: /or sign up with email/i })
    ).not.toBeInTheDocument();
  });

  it('keeps native registration and hides SSO buttons and divider for an empty provider array', () => {
    useClientConfigStore.getState().setServerCapabilities({
      auth: { oauthProviders: [] },
      features: {},
    });

    render(<Register onBack={onBack} onSuccess={onSuccess} onSwitchToLogin={onSwitchToLogin} />);

    expect(screen.getByPlaceholderText('you@example.com')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('your_username')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Create a strong password')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Confirm your password')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /sign in with google/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /sign in with apple/i })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('separator', { name: /or sign up with email/i })
    ).not.toBeInTheDocument();
  });

  it('renders only SSO providers advertised by server capabilities', () => {
    useClientConfigStore.getState().setServerCapabilities({
      auth: { oauthProviders: ['apple'] },
      features: {},
    });

    render(<Register onBack={onBack} onSuccess={onSuccess} onSwitchToLogin={onSwitchToLogin} />);

    expect(screen.queryByRole('button', { name: /sign in with google/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /sign in with apple/i })).toBeInTheDocument();
    expect(screen.getByRole('separator', { name: /or sign up with email/i })).toBeInTheDocument();
  });

  it('calls useSSOFlow().begin("apple") when the Sign in with Apple button is clicked', async () => {
    // Mirror of the Google-button test above. The Apple click handler is
    // the same inline arrow shape — `() => beginSSO('apple')` — so we
    // assert the begin mock is called with the correct provider literal.
    beginSSOMock.mockClear();
    const user = userEvent.setup();
    render(<Register onBack={onBack} onSuccess={onSuccess} onSwitchToLogin={onSwitchToLogin} />);

    await user.click(screen.getByRole('button', { name: /sign in with apple/i }));
    expect(beginSSOMock).toHaveBeenCalledWith('apple', undefined);
  });

  // ── Orphaned SSO reservation release (#2394) ──────────────────────────
  // An SSO attempt the user abandoned leaves a credential reservation resident
  // in the main process, and the generic E2EE staging writer refuses while any
  // reservation exists. Register.handleSubmit therefore awaits
  // abandonSSOReservation() as the FIRST statement inside its try — before the
  // key generation and, transitively, before the persist call at the bottom of
  // the same function.

  describe('SSO reservation release (#2394)', () => {
    /** Resolve the register POST as a 201 with a well-formed pending body. */
    function mockRegistrationSuccess() {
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
    }

    /** Fill every field the validator requires so handleSubmit reaches its try. */
    async function fillValidForm(
      user: ReturnType<typeof userEvent.setup>,
      email = 'test@example.com',
      password = 'MySecurePassword123!' // pragma: allowlist secret
    ) {
      await user.type(screen.getByPlaceholderText('you@example.com'), email);
      await user.type(screen.getByPlaceholderText('your_username'), 'testuser');
      await user.type(screen.getByPlaceholderText('Create a strong password'), password);
      await user.type(screen.getByPlaceholderText('Confirm your password'), password);
      await user.click(screen.getByText(/at least 16 years old/));
      await user.click(screen.getByRole('checkbox', { name: /Terms of Service/i }));
      await user.click(screen.getByRole('checkbox', { name: /Privacy Policy/i }));
    }

    const submitButton = () => screen.getByRole('button', { name: 'Create Account' });

    // The first row keeps its username, so the server compares with the first secret.
    it('proves a corrected address with the secret of the first attempt', async () => {
      const sent = () =>
        mockFetch.mock.calls.map(
          ([, init]) => JSON.parse(String((init as RequestInit).body)) as Record<string, string>
        );
      const attempt = async (email: string, password: string) => {
        mockRegistrationSuccess();
        const user = userEvent.setup();
        const { unmount } = render(
          <Register onBack={onBack} onSuccess={onSuccess} onSwitchToLogin={onSwitchToLogin} />
        );
        await fillValidForm(user, email, password);
        // Another name than the other tests: the form remembers a waiting sign-up.
        await user.type(screen.getByPlaceholderText('your_username'), '2');
        const before = mockFetch.mock.calls.length;
        await user.click(submitButton());
        await waitFor(() => expect(mockFetch.mock.calls).toHaveLength(before + 1));
        await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(before + 1));
        unmount();
      };
      await attempt('typo@example.com', 'FirstPassword123!');
      await attempt('right@example.com', 'SecondPassword123!');
      // The same address again: a repeated sign-up, checked with its own descriptor.
      await attempt('right@example.com', 'ThirdPassword123!');
      // Signing in ends the wait, so the kept secret is gone.
      act(() => useAuthStore.setState({ accessToken: 'signed-in' }));
      act(() => useAuthStore.setState({ accessToken: null }));
      await attempt('other@example.com', 'FourthPassword123!');

      expect(sent().map((body) => [body.password, body.pending_auth])).toEqual([
        [authOf('FirstPassword123!'), authOf('FirstPassword123!')],
        [authOf('SecondPassword123!'), authOf('FirstPassword123!')],
        [authOf('ThirdPassword123!'), authOf('ThirdPassword123!')],
        [authOf('FourthPassword123!'), authOf('FourthPassword123!')],
      ]);
      expect(JSON.stringify(sent())).not.toMatch(/"(First|Second|Third|Fourth)Password123!"/);
    }, 30_000);

    it('abandons an orphaned SSO reservation BEFORE generating registration keys', async () => {
      // The load-bearing assertion of #2394 is ORDER, not merely that the call
      // happened: a release that lands after key generation still races the
      // staging write it exists to unblock. Both mocks append to one shared
      // array so the sequence itself is asserted.
      // The push happens AFTER a microtask turn, deliberately. If it pushed
      // synchronously at call time the order would hold even without the
      // `await` in Register.handleSubmit — both calls are made in sequence
      // either way. Yielding first means only a genuinely awaited release
      // records before key generation, so dropping the `await` fails this.
      const order: string[] = [];
      vi.mocked(abandonSSOReservation).mockImplementationOnce(async () => {
        await Promise.resolve();
        order.push('abandon');
        return true;
      });
      vi.mocked(newAccountKey).mockImplementationOnce(async (password) => {
        order.push('generate');
        return newKey(password) as unknown as NewAccountKey;
      });
      mockRegistrationSuccess();

      const user = userEvent.setup();
      render(<Register onBack={onBack} onSuccess={onSuccess} onSwitchToLogin={onSwitchToLogin} />);
      await fillValidForm(user);
      await user.click(submitButton());

      await waitFor(() => expect(order).toEqual(['abandon', 'generate']));
    });

    it('does not abandon when form validation fails', async () => {
      // The release sits after validateForm()'s early return, so a submit that
      // was never going to register must not retire a reservation the user may
      // still want.
      const user = userEvent.setup();
      render(<Register onBack={onBack} onSuccess={onSuccess} onSwitchToLogin={onSwitchToLogin} />);
      await user.click(submitButton());

      expect(await screen.findByText('Email is required')).toBeInTheDocument();
      expect(abandonSSOReservation).not.toHaveBeenCalled();
    });

    it('does not abandon when the secureStorage gate denies', async () => {
      // Same reasoning as validation: the fail-closed #197 gate returns before
      // the try block, so no reservation is released.
      vi.mocked(window.electron.checkPermission).mockResolvedValueOnce('denied');

      const user = userEvent.setup();
      render(<Register onBack={onBack} onSuccess={onSuccess} onSwitchToLogin={onSwitchToLogin} />);
      await fillValidForm(user);
      await user.click(submitButton());

      expect(await screen.findByText(/secure storage is unavailable/i)).toBeInTheDocument();
      expect(abandonSSOReservation).not.toHaveBeenCalled();
    });

    it('registers normally when the abandon bridge is absent (older shell)', async () => {
      // A shell below IPC contract v21 has no sso:abandonReservation channel,
      // so the helper resolves false. That degrades to the pre-#2394 behavior
      // (keys session-only) and must never block registration.
      vi.mocked(abandonSSOReservation).mockResolvedValueOnce(false);
      mockRegistrationSuccess();

      const user = userEvent.setup();
      render(<Register onBack={onBack} onSuccess={onSuccess} onSwitchToLogin={onSwitchToLogin} />);
      await fillValidForm(user);
      await user.click(submitButton());

      await waitFor(() =>
        expect(onSuccess).toHaveBeenCalledWith({
          pendingId: 'mock-pending-id',
          email: 'test@example.com',
        })
      );
      expect(abandonSSOReservation).toHaveBeenCalledTimes(1);
    });

    it('warns but does not block registration when key persistence returns false', async () => {
      // #1278/#1288: registration already succeeded server-side, so a
      // recoverable persistence miss warns and nothing more. Turning it into a
      // general form error would be the regression.
      const stageKeysMock = vi.fn().mockResolvedValue({ ok: false });
      (
        window.electron as unknown as { stageRegistrationE2EEKeys: typeof stageKeysMock }
      ).stageRegistrationE2EEKeys = stageKeysMock;
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      mockRegistrationSuccess();

      const user = userEvent.setup();
      const { container } = render(
        <Register onBack={onBack} onSuccess={onSuccess} onSwitchToLogin={onSwitchToLogin} />
      );
      await fillValidForm(user);
      await user.click(submitButton());

      await waitFor(() =>
        expect(onSuccess).toHaveBeenCalledWith({
          pendingId: 'mock-pending-id',
          email: 'test@example.com',
        })
      );
      expect(stageKeysMock).toHaveBeenCalled();
      // The warn comes from persistE2EESessionKeys, not from Register — the
      // helper owns the warn policy (electron.md), and duplicating it at the
      // call site logged the same failure twice with different wording.
      const emitted = warn.mock.calls.flat().join(' ');
      expect(emitted).toContain('this session only');
      // No general error banner is rendered for a persistence miss.
      expect(container.querySelector('.form-error-banner')).toBeNull();
      warn.mockRestore();
    });
  });
});
