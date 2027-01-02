import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '../../test-utils';
import App from '@/renderer/App';
import AccountSection from '@/renderer/components/Settings/AccountSection';
import BackupEmailsSection from '@/renderer/components/Settings/BackupEmailsSection';
import PasswordChangeForm from '@/renderer/components/Profile/PasswordChangeForm';
import { apiFetch } from '@/renderer/services/system/apiClient';
import { WebSocketService } from '@/renderer/services/messaging/websocketService';
import * as resetService from '@/renderer/services/system/resetService';
import { useAccountRecoveryStore } from '@/renderer/stores/auth/accountRecoveryStore';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { useUserStore } from '@/renderer/stores/auth/userStore';
import { useSettingsNavStore } from '@/renderer/stores/ui/settingsNavStore';
import { getApiBase } from '@/renderer/services/system/runtimeServerBase';
import { captureApiRequestContext } from '@/renderer/services/system/requestContext';
import { resetAllStores } from '../../helpers/store-helpers';
import type * as MfaStepUpModule from '@/renderer/components/Settings/mfaStepUp';

const mockSubmitMfaStepUp = vi.hoisted(() => vi.fn());
const mockKeepSession = vi.hoisted(() => vi.fn());

// Mock heavy App children so we can assert zero chat/guild/DM UI is mounted in recovery mode.
vi.mock('@/renderer/components/Auth/AuthFlow', () => ({
  default: () => <div data-testid="auth-flow">AuthFlow</div>,
}));
vi.mock('@/renderer/components/MainView/MainView', () => ({
  default: () => <div data-testid="main-view">MainView</div>,
}));
vi.mock('@/renderer/components/DirectMessages/DirectMessagesView', () => ({
  default: () => <div data-testid="dm-view">DirectMessagesView</div>,
}));
vi.mock('@/renderer/components/Airspace/AirspacePage', () => ({
  default: () => <div data-testid="airspace-page">AirspacePage</div>,
}));
vi.mock('@/renderer/components/Settings/SettingsPage', () => ({
  default: () => <div data-testid="settings-page">SettingsPage</div>,
}));
vi.mock('@/renderer/components/Servers/ServerSettingsPage', () => ({
  default: () => <div data-testid="server-settings-page">ServerSettingsPage</div>,
}));
vi.mock('@/renderer/components/Voice/ParticipantGrid', () => ({
  AudioOutputs: () => <div data-testid="audio-outputs" />,
}));
vi.mock('@/renderer/components/Voice/PopoutHost', () => ({
  default: () => <div data-testid="popout-host" />,
}));
vi.mock('@/renderer/hooks/messaging/useWebSocket', () => ({
  useWebSocket: vi.fn(),
}));
vi.mock('@/renderer/components/Settings/AgeVerificationStatusCard', () => ({
  default: () => <div data-testid="age-card" />,
}));
vi.mock('@/renderer/components/Settings/NsfwContentGate', () => ({
  default: () => <div data-testid="nsfw-gate" />,
}));
vi.mock('@/renderer/components/Profile/ProfileInfoForm', () => ({
  default: () => <div data-testid="profile-info-form" />,
}));
vi.mock('@/renderer/components/Settings/subscription/SubscriptionSection', () => ({
  default: () => <div data-testid="subscription-section" />,
}));
vi.mock('@/renderer/components/Settings/AccountErasureSection', () => ({
  default: () => <div data-testid="account-erasure-section" />,
}));

vi.mock('@/renderer/utils/auth/adoptContinuation', () => ({
  keepSessionAfterEmailChange: mockKeepSession,
}));

vi.mock('@/renderer/hooks/auth/useStepUpFactor', () => ({
  useStepUpFactor: () => ({ state: { kind: 'ready' } }),
}));

vi.mock('@/renderer/components/Auth/StepUpCredentials', () => ({
  default: ({
    password,
    onPasswordChange,
  }: {
    password: string;
    onPasswordChange: (v: string) => void;
  }) => (
    <input
      aria-label="Step-up password"
      type="password"
      value={password}
      onChange={(e) => onPasswordChange(e.target.value)}
    />
  ),
  stepUpActivation: (
    _factor: unknown,
    password: string,
    submit: (
      mfa: string | undefined,
      ctx: ReturnType<typeof captureApiRequestContext>
    ) => Promise<unknown>
  ) => ({
    ariaDisabled: !password,
    activate: () => {
      void submit(undefined, captureApiRequestContext());
    },
  }),
}));

vi.mock('@/renderer/components/Settings/mfaStepUp', async () => {
  const actual = await vi.importActual<typeof MfaStepUpModule>(
    '@/renderer/components/Settings/mfaStepUp'
  );
  return {
    ...actual,
    submitMfaStepUp: mockSubmitMfaStepUp,
  };
});

describe('Account Recovery Integration (#606)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAllStores();
    useAccountRecoveryStore.getState().clearRecoveryState();
    useUserStore.setState({
      user: {
        id: 'user-1',
        username: 'alice',
        display_name: 'Alice',
        email: 'alice@example.com',
        password_login_disabled: false,
      } as never,
      changePassword: vi.fn(),
      fetchUser: vi.fn().mockResolvedValue(undefined),
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe('apiClient 403 account_in_recovery', () => {
    it('triggers enterAccountRecoveryLockdown and sets accountRecoveryStore.inRecovery = true', async () => {
      const apiBase = getApiBase();
      useAuthStore.getState().beginAuthLifecycle('tok-active', 'sess-1', apiBase);

      const lockdownSpy = vi.spyOn(resetService, 'enterAccountRecoveryLockdown');
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              error: 'Account is in recovery mode',
              error_code: 'account_in_recovery',
            }),
            { status: 403, headers: { 'Content-Type': 'application/json' } }
          )
        )
      );

      const res = await apiFetch('/api/v1/users/me');
      expect(res.status).toBe(403);

      await waitFor(() => {
        expect(lockdownSpy).toHaveBeenCalledWith(apiBase);
        expect(useAccountRecoveryStore.getState().inRecovery).toBe(true);
        expect(useAuthStore.getState().accessToken).toBeNull();
      });
    });

    it('ignores stale 403 account_in_recovery responses after authGeneration changes', async () => {
      const apiBase = getApiBase();
      useAuthStore.getState().beginAuthLifecycle('tok-old', 'sess-old', apiBase);

      const lockdownSpy = vi.spyOn(resetService, 'enterAccountRecoveryLockdown');
      vi.stubGlobal(
        'fetch',
        vi.fn().mockImplementationOnce(async () => {
          // Advance authGeneration while the request is in flight before returning the stale 403.
          useAuthStore.getState().beginAuthLifecycle('tok-new', 'sess-new', apiBase);
          return new Response(
            JSON.stringify({
              error: 'Account is in recovery mode',
              error_code: 'account_in_recovery',
            }),
            { status: 403, headers: { 'Content-Type': 'application/json' } }
          );
        })
      );

      await apiFetch('/api/v1/users/me');
      await Promise.resolve();

      expect(lockdownSpy).not.toHaveBeenCalled();
      expect(useAccountRecoveryStore.getState().inRecovery).toBe(false);
      expect(useAuthStore.getState().accessToken).toBe('tok-new');
    });
  });

  describe('websocketService 403 account_in_recovery on ws-ticket', () => {
    it('stops reconnects and triggers enterAccountRecoveryLockdown', async () => {
      const apiBase = getApiBase();
      useAuthStore.getState().beginAuthLifecycle('tok-ws', 'sess-ws', apiBase);

      const ws = new WebSocketService();
      const disconnectSpy = vi.spyOn(ws, 'disconnect');
      const lockdownSpy = vi.spyOn(resetService, 'enterAccountRecoveryLockdown');

      const ticketRes = new Response(
        JSON.stringify({
          error: 'Account is in recovery mode',
          error_code: 'account_in_recovery',
        }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      );

      const handleTicketHttpFailure = (
        ws as unknown as {
          handleTicketHttpFailure: (
            res: Response,
            token: string,
            origin: string,
            isCurrent: () => boolean
          ) => Promise<never>;
        }
      ).handleTicketHttpFailure.bind(ws);

      await expect(
        handleTicketHttpFailure(ticketRes, 'tok-ws', apiBase, () => true)
      ).rejects.toThrow(/recovery/i);

      expect(disconnectSpy).toHaveBeenCalledTimes(1);
      await waitFor(() => {
        expect(lockdownSpy).toHaveBeenCalledWith(apiBase);
        expect(useAccountRecoveryStore.getState().inRecovery).toBe(true);
      });
    });
  });

  describe('App.tsx recovery mode gate', () => {
    it('renders AccountRecoveryModeView with zero chat/guild/DM UI mounted when inRecovery is true', async () => {
      const apiBase = getApiBase();
      useAuthStore.getState().beginAuthLifecycle('tok-1', 'sess-1', apiBase);
      useAccountRecoveryStore.getState().markInRecovery('https://voice.example.com');

      render(<App />);

      expect(
        await screen.findByRole('heading', { name: /Account in Recovery Mode/i })
      ).toBeInTheDocument();
      expect(screen.queryByTestId('main-view')).not.toBeInTheDocument();
      expect(screen.queryByTestId('dm-view')).not.toBeInTheDocument();
      expect(screen.queryByTestId('airspace-page')).not.toBeInTheDocument();
      expect(screen.queryByTestId('auth-flow')).not.toBeInTheDocument();
    });
  });

  describe('BackupEmailsSection recovery & secondary MFA flows', () => {
    it('renders SecondaryMfaStep on secondary_mfa_required', async () => {
      mockSubmitMfaStepUp.mockResolvedValueOnce({
        kind: 'refused',
        status: 403,
        rawBody: {
          error: 'Secondary MFA required',
          code: 'secondary_mfa_required',
          secondary_challenge_id: 'sec-email-1',
          secondary_methods: ['totp'],
          webauthn_purpose: 'mfa_settings.backup_email_set',
          backup_emails: [],
        },
      });

      render(<BackupEmailsSection autoLoad={false} />);

      fireEvent.click(screen.getByRole('button', { name: 'Change Primary Email' }));
      fireEvent.change(screen.getByLabelText('New primary email'), {
        target: { value: 'new@example.com' },
      });
      fireEvent.change(screen.getByLabelText('Step-up password'), {
        target: { value: 'MyPassword123!' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Send Verification Code' }));

      await waitFor(() => {
        expect(
          screen.getByText(/Confirm this sensitive change using a second verification method/i)
        ).toBeInTheDocument();
      });
    });

    it('renders PostRecoveryCooldownBanner on post_recovery_cooldown', async () => {
      const cooldownUntil = '2027-01-10T10:00:00Z';
      mockSubmitMfaStepUp.mockResolvedValueOnce({
        kind: 'refused',
        status: 403,
        rawBody: {
          error: 'Cooldown active',
          code: 'post_recovery_cooldown',
          cooldown_until: cooldownUntil,
        },
      });

      render(<BackupEmailsSection autoLoad={false} />);

      fireEvent.click(screen.getByRole('button', { name: 'Change Primary Email' }));
      fireEvent.change(screen.getByLabelText('New primary email'), {
        target: { value: 'new@example.com' },
      });
      fireEvent.change(screen.getByLabelText('Step-up password'), {
        target: { value: 'MyPassword123!' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Send Verification Code' }));

      await waitFor(() => {
        expect(screen.getByRole('status')).toHaveTextContent(/temporarily locked until/i);
      });
      expect(useAccountRecoveryStore.getState().cooldownUntil).toBe(cooldownUntil);
    });

    it('shows SSO re-auth required message on sso_reauth_required', async () => {
      mockSubmitMfaStepUp.mockResolvedValueOnce({
        kind: 'refused',
        status: 403,
        rawBody: {
          error: 'Fresh SSO re-auth required',
          code: 'sso_reauth_required',
        },
      });

      render(<BackupEmailsSection autoLoad={false} />);

      fireEvent.click(screen.getByRole('button', { name: 'Change Primary Email' }));
      fireEvent.change(screen.getByLabelText('New primary email'), {
        target: { value: 'new@example.com' },
      });
      fireEvent.change(screen.getByLabelText('Step-up password'), {
        target: { value: 'MyPassword123!' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Send Verification Code' }));

      await waitFor(() => {
        expect(
          screen.getByText(
            /require fresh provider re-authentication before changing your primary email/i
          )
        ).toBeInTheDocument();
      });
    });

    it('shows old email stays active copy after begin and 24h recovery notification copy after confirm', async () => {
      mockSubmitMfaStepUp.mockResolvedValueOnce({
        kind: 'accepted',
        data: { change_id: 'chg-1' },
      });
      mockKeepSession.mockResolvedValueOnce(true);
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              access_token: 'next-tok',
              refresh_token: 'next-ref',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        )
      );

      render(<BackupEmailsSection autoLoad={false} />);

      fireEvent.click(screen.getByRole('button', { name: 'Change Primary Email' }));
      fireEvent.change(screen.getByLabelText('New primary email'), {
        target: { value: 'new@example.com' },
      });
      fireEvent.change(screen.getByLabelText('Step-up password'), {
        target: { value: 'MyPassword123!' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Send Verification Code' }));

      await waitFor(() => {
        expect(
          screen.getByText(/remains active until the verification code is confirmed/i)
        ).toBeInTheDocument();
      });

      fireEvent.change(screen.getByLabelText('6-digit verification code'), {
        target: { value: '123456' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Confirm Primary Email' }));

      await waitFor(() => {
        expect(
          screen.getByText(/A 24-hour recovery notification has been sent/i)
        ).toBeInTheDocument();
      });
    });
  });

  describe('AccountSection compact primary email row', () => {
    it('displays primary email and Update Email button focuses security/section-mfa', () => {
      const requestFocusSpy = vi.spyOn(useSettingsNavStore.getState(), 'requestFocus');

      render(<AccountSection />);

      expect(screen.getByText('alice@example.com')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Update Email' }));
      expect(requestFocusSpy).toHaveBeenCalledWith('security', 'section-mfa');
    });
  });

  describe('PasswordChangeForm recovery & SSO states', () => {
    it('disables form and shows PostRecoveryCooldownBanner when post_recovery_cooldown is active', () => {
      useAccountRecoveryStore.getState().setPostRecoveryCooldown('2027-01-12T12:00:00Z');

      const { container } = render(<PasswordChangeForm />);

      const banner = container.querySelector('.post-recovery-cooldown-banner');
      expect(banner).toHaveAttribute('role', 'status');
      expect(banner).toHaveTextContent(/temporarily locked until/i);
      expect(screen.getByLabelText('Current Password')).toBeDisabled();
      expect(screen.getByLabelText('New Password')).toBeDisabled();
      expect(screen.getByLabelText('Confirm New Password')).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Change Password' })).toBeDisabled();
    });

    it('renders SecondaryMfaStep when changePassword returns secondaryMfaRequired', async () => {
      const changePassword = vi.fn().mockResolvedValueOnce({
        success: false,
        code: 'secondary_mfa_required',
        secondaryMfaRequired: {
          error: 'Secondary MFA required',
          code: 'secondary_mfa_required' as const,
          secondary_challenge_id: 'sec-pw-1',
          secondary_methods: ['totp' as const],
          webauthn_purpose: 'account.password_change_secondary',
          backup_emails: [],
        },
      });
      useUserStore.setState({ changePassword });

      render(<PasswordChangeForm />);

      fireEvent.change(screen.getByLabelText('Current Password'), {
        target: { value: 'Old-Password-123!' },
      });
      fireEvent.change(screen.getByLabelText('New Password'), {
        target: { value: 'Correct-Horse-Battery-Staple-99!' },
      });
      fireEvent.change(screen.getByLabelText('Confirm New Password'), {
        target: { value: 'Correct-Horse-Battery-Staple-99!' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Change Password' }));

      await waitFor(() => {
        expect(
          screen.getByText(/Confirm this sensitive change using a second verification method/i)
        ).toBeInTheDocument();
      });
    });

    it('opens ForgotPasswordInSessionFlow from forgot-password toggle', () => {
      render(<PasswordChangeForm />);

      fireEvent.click(screen.getByRole('button', { name: 'Forgot your current password?' }));
      expect(
        screen.getByText(
          /Reset your password using a verification code sent to your primary email/i
        )
      ).toBeInTheDocument();
    });

    it('renders informational view when password_login_disabled is true', () => {
      useUserStore.setState({
        user: {
          id: 'user-sso',
          username: 'sso-user',
          display_name: 'SSO User',
          email: 'sso@example.com',
          password_login_disabled: true,
        } as never,
      });

      render(<PasswordChangeForm />);

      expect(screen.getByRole('status')).toHaveTextContent(
        /Password sign-in is disabled for this account/i
      );
      expect(screen.queryByLabelText('Current Password')).not.toBeInTheDocument();
    });

    it('shows PostRecoveryCooldownBanner when changePassword returns postRecoveryCooldownUntil', async () => {
      const changePassword = vi.fn().mockResolvedValueOnce({
        success: false,
        code: 'post_recovery_cooldown',
        postRecoveryCooldownUntil: '2027-01-14T12:00:00Z',
        error: 'Locked during post-recovery cooldown',
      });
      useUserStore.setState({ changePassword });

      const { container } = render(<PasswordChangeForm />);

      fireEvent.change(screen.getByLabelText('Current Password'), {
        target: { value: 'Old-Password-123!' },
      });
      fireEvent.change(screen.getByLabelText('New Password'), {
        target: { value: 'Correct-Horse-Battery-Staple-99!' },
      });
      fireEvent.change(screen.getByLabelText('Confirm New Password'), {
        target: { value: 'Correct-Horse-Battery-Staple-99!' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Change Password' }));

      await waitFor(() => {
        const banner = container.querySelector('.post-recovery-cooldown-banner');
        expect(banner).toHaveAttribute('role', 'status');
        expect(banner).toHaveTextContent(/temporarily locked until/i);
      });
    });

    it('cancels SecondaryMfaStep back to password form', async () => {
      const changePassword = vi.fn().mockResolvedValueOnce({
        success: false,
        code: 'secondary_mfa_required',
        secondaryMfaRequired: {
          error: 'Secondary MFA required',
          code: 'secondary_mfa_required' as const,
          secondary_challenge_id: 'sec-pw-cancel',
          secondary_methods: ['totp' as const],
          webauthn_purpose: 'account.password_change_secondary',
          backup_emails: [],
        },
      });
      useUserStore.setState({ changePassword });

      render(<PasswordChangeForm />);

      fireEvent.change(screen.getByLabelText('Current Password'), {
        target: { value: 'Old-Password-123!' },
      });
      fireEvent.change(screen.getByLabelText('New Password'), {
        target: { value: 'Correct-Horse-Battery-Staple-99!' },
      });
      fireEvent.change(screen.getByLabelText('Confirm New Password'), {
        target: { value: 'Correct-Horse-Battery-Staple-99!' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Change Password' }));

      await waitFor(() => {
        expect(
          screen.getByText(/Confirm this sensitive change using a second verification method/i)
        ).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(screen.getByLabelText('Current Password')).toBeInTheDocument();
    });

    it('submits SecondaryMfaStep on PasswordChangeForm and settles on success', async () => {
      const changePassword = vi
        .fn()
        .mockResolvedValueOnce({
          success: false,
          code: 'secondary_mfa_required',
          secondaryMfaRequired: {
            error: 'Secondary MFA required',
            code: 'secondary_mfa_required' as const,
            secondary_challenge_id: 'sec-pw-ok',
            secondary_methods: ['totp' as const],
            webauthn_purpose: 'account.password_change_secondary',
            backup_emails: [],
          },
        })
        .mockResolvedValueOnce({ success: true });
      useUserStore.setState({ changePassword });

      render(<PasswordChangeForm />);

      fireEvent.change(screen.getByLabelText('Current Password'), {
        target: { value: 'Old-Password-123!' },
      });
      fireEvent.change(screen.getByLabelText('New Password'), {
        target: { value: 'Correct-Horse-Battery-Staple-99!' },
      });
      fireEvent.change(screen.getByLabelText('Confirm New Password'), {
        target: { value: 'Correct-Horse-Battery-Staple-99!' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Change Password' }));

      await waitFor(() => {
        expect(
          screen.getByText(/Confirm this sensitive change using a second verification method/i)
        ).toBeInTheDocument();
      });

      fireEvent.change(screen.getByLabelText(/Verification code/i), {
        target: { value: '123456' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Verify & continue' }));

      await waitFor(() => {
        expect(changePassword).toHaveBeenCalledTimes(2);
      });
    });

    it('handles SecondaryMfaStep returning post_recovery_cooldown on PasswordChangeForm', async () => {
      const changePassword = vi
        .fn()
        .mockResolvedValueOnce({
          success: false,
          code: 'secondary_mfa_required',
          secondaryMfaRequired: {
            error: 'Secondary MFA required',
            code: 'secondary_mfa_required' as const,
            secondary_challenge_id: 'sec-pw-cd',
            secondary_methods: ['totp' as const],
            webauthn_purpose: 'account.password_change_secondary',
            backup_emails: [],
          },
        })
        .mockResolvedValueOnce({
          success: false,
          code: 'post_recovery_cooldown',
          postRecoveryCooldownUntil: '2027-01-19T00:00:00Z',
          error: 'Cooldown active',
        });
      useUserStore.setState({ changePassword });

      const { container } = render(<PasswordChangeForm />);

      fireEvent.change(screen.getByLabelText('Current Password'), {
        target: { value: 'Old-Password-123!' },
      });
      fireEvent.change(screen.getByLabelText('New Password'), {
        target: { value: 'Correct-Horse-Battery-Staple-99!' },
      });
      fireEvent.change(screen.getByLabelText('Confirm New Password'), {
        target: { value: 'Correct-Horse-Battery-Staple-99!' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Change Password' }));

      await waitFor(() => {
        expect(
          screen.getByText(/Confirm this sensitive change using a second verification method/i)
        ).toBeInTheDocument();
      });

      fireEvent.change(screen.getByLabelText(/Verification code/i), {
        target: { value: '654321' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Verify & continue' }));

      await waitFor(() => {
        expect(container.querySelector('.post-recovery-cooldown-banner')).toBeInTheDocument();
      });
    });
  });

  describe('BackupEmailsSection primary email refusal flows', () => {
    it('shows PostRecoveryCooldownBanner when primary email change returns post_recovery_cooldown', async () => {
      const futureCooldown = new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString();
      mockSubmitMfaStepUp.mockResolvedValueOnce({
        kind: 'refused',
        status: 403,
        message: 'Cooldown active',
        rawBody: {
          error: 'Cooldown active',
          code: 'post_recovery_cooldown',
          cooldown_until: futureCooldown,
        },
      });

      render(<BackupEmailsSection autoLoad={false} />);

      fireEvent.click(screen.getByRole('button', { name: 'Change Primary Email' }));
      fireEvent.change(screen.getByLabelText('New primary email'), {
        target: { value: 'next@example.com' },
      });
      fireEvent.change(screen.getByLabelText('Step-up password'), {
        target: { value: 'MyPassword123!' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Send Verification Code' }));

      await waitFor(() => {
        expect(screen.getByRole('status')).toHaveTextContent(/temporarily locked until/i);
      });
      expect(useAccountRecoveryStore.getState().cooldownUntil).toBe(futureCooldown);
    });

    it('renders actionable sso_reauth_required copy on primary email change refusal', async () => {
      mockSubmitMfaStepUp.mockResolvedValueOnce({
        kind: 'refused',
        status: 403,
        message: 'SSO re-auth required',
        rawBody: {
          code: 'sso_reauth_required',
        },
      });

      render(<BackupEmailsSection autoLoad={false} />);

      fireEvent.click(screen.getByRole('button', { name: 'Change Primary Email' }));
      fireEvent.change(screen.getByLabelText('New primary email'), {
        target: { value: 'sso-next@example.com' },
      });
      fireEvent.change(screen.getByLabelText('Step-up password'), {
        target: { value: 'MyPassword123!' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Send Verification Code' }));

      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent(
          /require fresh provider re-authentication/i
        );
      });
    });

    it('renders SecondaryMfaStep on secondary_mfa_required and advances on verify', async () => {
      mockSubmitMfaStepUp
        .mockResolvedValueOnce({
          kind: 'refused',
          status: 403,
          message: 'Secondary MFA required',
          rawBody: {
            error: 'Secondary MFA required',
            code: 'secondary_mfa_required',
            secondary_challenge_id: 'sec-email-1',
            secondary_methods: ['totp'],
            webauthn_purpose: 'account.email_change_secondary',
            backup_emails: [],
          },
        })
        .mockResolvedValueOnce({
          kind: 'accepted',
          data: { change_id: 'chg-sec-1' },
        });

      render(<BackupEmailsSection autoLoad={false} />);

      fireEvent.click(screen.getByRole('button', { name: 'Change Primary Email' }));
      fireEvent.change(screen.getByLabelText('New primary email'), {
        target: { value: 'verified@example.com' },
      });
      fireEvent.change(screen.getByLabelText('Step-up password'), {
        target: { value: 'MyPassword123!' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Send Verification Code' }));

      await waitFor(() => {
        expect(
          screen.getByText(/Confirm this sensitive change using a second verification method/i)
        ).toBeInTheDocument();
      });

      fireEvent.change(screen.getByLabelText(/Verification code/i), {
        target: { value: '123456' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Verify & continue' }));

      await waitFor(() => {
        expect(
          screen.getByText(/remains active until the verification code is confirmed/i)
        ).toBeInTheDocument();
      });
    });

    it('handles secondary_mfa_invalid and secondary_mfa_not_ready inside SecondaryMfaStep', async () => {
      mockSubmitMfaStepUp
        .mockResolvedValueOnce({
          kind: 'refused',
          status: 403,
          message: 'Secondary MFA required',
          rawBody: {
            error: 'Secondary MFA required',
            code: 'secondary_mfa_required',
            secondary_challenge_id: 'sec-email-err',
            secondary_methods: ['totp'],
            webauthn_purpose: 'account.email_change_secondary',
            backup_emails: [],
          },
        })
        .mockResolvedValueOnce({
          kind: 'refused',
          status: 403,
          message: 'Invalid code',
          rawBody: { error: 'Invalid', code: 'secondary_mfa_invalid' },
        })
        .mockResolvedValueOnce({
          kind: 'refused',
          status: 403,
          message: 'Not ready',
          rawBody: { error: 'Not ready', code: 'secondary_mfa_not_ready' },
        });

      render(<BackupEmailsSection autoLoad={false} />);

      fireEvent.click(screen.getByRole('button', { name: 'Change Primary Email' }));
      fireEvent.change(screen.getByLabelText('New primary email'), {
        target: { value: 'err@example.com' },
      });
      fireEvent.change(screen.getByLabelText('Step-up password'), {
        target: { value: 'MyPassword123!' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Send Verification Code' }));

      await waitFor(() => {
        expect(screen.getByLabelText(/Verification code/i)).toBeInTheDocument();
      });

      fireEvent.change(screen.getByLabelText(/Verification code/i), {
        target: { value: '111111' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Verify & continue' }));
      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent(/not valid/i);
      });

      fireEvent.click(screen.getByRole('button', { name: 'Verify & continue' }));
      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent(/72/i);
      });
    });

    it('shows 72-hour maturity copy on direct secondary_mfa_not_ready refusal', async () => {
      mockSubmitMfaStepUp.mockResolvedValueOnce({
        kind: 'refused',
        status: 403,
        message: 'Not ready',
        rawBody: { error: 'Not ready', code: 'secondary_mfa_not_ready' },
      });

      render(<BackupEmailsSection autoLoad={false} />);

      fireEvent.click(screen.getByRole('button', { name: 'Change Primary Email' }));
      fireEvent.change(screen.getByLabelText('New primary email'), {
        target: { value: 'notready@example.com' },
      });
      fireEvent.change(screen.getByLabelText('Step-up password'), {
        target: { value: 'MyPassword123!' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Send Verification Code' }));

      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent(/72/i);
      });
    });

    it('shows invalid code message on direct secondary_mfa_invalid refusal', async () => {
      mockSubmitMfaStepUp.mockResolvedValueOnce({
        kind: 'refused',
        status: 403,
        message: 'Invalid',
        rawBody: { error: 'Invalid', code: 'secondary_mfa_invalid' },
      });

      render(<BackupEmailsSection autoLoad={false} />);

      fireEvent.click(screen.getByRole('button', { name: 'Change Primary Email' }));
      fireEvent.change(screen.getByLabelText('New primary email'), {
        target: { value: 'inv@example.com' },
      });
      fireEvent.change(screen.getByLabelText('Step-up password'), {
        target: { value: 'MyPassword123!' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Send Verification Code' }));

      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent(/not valid/i);
      });
    });
  });
});
