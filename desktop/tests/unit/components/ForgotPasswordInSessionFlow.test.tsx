import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import ForgotPasswordInSessionFlow from '@/renderer/components/Settings/ForgotPasswordInSessionFlow';
import { useAccountRecoveryStore } from '@/renderer/stores/auth/accountRecoveryStore';
import { useUserStore } from '@/renderer/stores/auth/userStore';
import type * as AccountRecoveryApiModule from '@/renderer/services/auth/accountRecoveryApi';

const mockSendForgotCode = vi.hoisted(() => vi.fn());
const mockSendSecondaryCode = vi.hoisted(() => vi.fn());
const mockBeginWebAuthn = vi.hoisted(() => vi.fn());
const mockPerformWebAuthn = vi.hoisted(() => vi.fn());
const mockFinishWebAuthn = vi.hoisted(() => vi.fn());

vi.mock('@/renderer/services/system/webauthnInlineStepUp', () => ({
  beginWebAuthnInlineVerification: mockBeginWebAuthn,
  performWebAuthnAssertion: mockPerformWebAuthn,
  finishWebAuthnVerification: mockFinishWebAuthn,
  WebAuthnInlineError: class WebAuthnInlineError extends Error {
    constructor(message: string) {
      super(message);
      this.name = 'WebAuthnInlineError';
    }
  },
}));

vi.mock('@/renderer/services/auth/accountRecoveryApi', async (importOriginal) => {
  const actual = await importOriginal<typeof AccountRecoveryApiModule>();
  return {
    ...actual,
    sendForgotPasswordEmailCode: mockSendForgotCode,
    sendSecondaryMfaCode: mockSendSecondaryCode,
  };
});

vi.mock('@/renderer/services/system/requestContext', () => ({
  captureApiRequestContext: () => ({ id: 1, serverSelection: { apiBase: 'https://voice.test' } }),
  isAbortError: (err: unknown) => err instanceof Error && err.name === 'AbortError',
}));

const STRONG_PASSWORD = 'Correct-Horse-Battery-Staple-99!';

describe('ForgotPasswordInSessionFlow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAccountRecoveryStore.getState().clearRecoveryState();
    useUserStore.setState({ changePassword: vi.fn() });
  });

  it('sends email code, displays masked_email, and gates submit behind unchecked destructive-reset checkbox', async () => {
    mockSendForgotCode.mockResolvedValueOnce({
      challenge_id: 'fp-ch-1',
      masked_email: 'm***@example.com',
      expires_at: '2027-01-01T18:30:00Z',
    });

    render(<ForgotPasswordInSessionFlow onCancel={vi.fn()} onSuccess={vi.fn()} />);

    fireEvent.click(
      screen.getByRole('button', { name: /Send verification code to primary email/i })
    );
    await waitFor(() => {
      expect(screen.getByText('m***@example.com')).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText('6-digit Verification Code'), {
      target: { value: '123456' },
    });
    fireEvent.change(screen.getByLabelText('New Password'), {
      target: { value: STRONG_PASSWORD },
    });
    fireEvent.change(screen.getByLabelText('Confirm New Password'), {
      target: { value: STRONG_PASSWORD },
    });

    const checkbox = screen.getByRole('checkbox');
    const submitBtn = screen.getByRole('button', { name: 'Reset Password' });
    expect(checkbox).not.toBeChecked();
    expect(submitBtn).toBeDisabled();

    fireEvent.click(checkbox);
    expect(submitBtn).toBeEnabled();
  });

  it('transitions to SecondaryMfaStep when changePassword returns secondaryMfaRequired', async () => {
    mockSendForgotCode.mockResolvedValueOnce({
      challenge_id: 'fp-ch-2',
      masked_email: 'u***@example.com',
      expires_at: '2027-01-01T18:30:00Z',
    });
    const changePassword = vi.fn().mockResolvedValueOnce({
      success: false,
      code: 'secondary_mfa_required',
      secondaryMfaRequired: {
        error: 'Secondary MFA required',
        code: 'secondary_mfa_required' as const,
        secondary_challenge_id: 'sec-2',
        secondary_methods: ['totp' as const],
        webauthn_purpose: 'account.password_change_secondary',
        backup_emails: [],
      },
    });
    useUserStore.setState({ changePassword });

    render(<ForgotPasswordInSessionFlow onCancel={vi.fn()} onSuccess={vi.fn()} />);

    fireEvent.click(
      screen.getByRole('button', { name: /Send verification code to primary email/i })
    );
    await waitFor(() => {
      expect(screen.getByText('u***@example.com')).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText('6-digit Verification Code'), {
      target: { value: '112233' },
    });
    fireEvent.change(screen.getByLabelText('New Password'), {
      target: { value: STRONG_PASSWORD },
    });
    fireEvent.change(screen.getByLabelText('Confirm New Password'), {
      target: { value: STRONG_PASSWORD },
    });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Reset Password' }));

    await waitFor(() => {
      expect(
        screen.getByText(/Confirm this sensitive change using a second verification method/i)
      ).toBeInTheDocument();
    });
  });

  it('displays PostRecoveryCooldownBanner when changePassword returns postRecoveryCooldownUntil', async () => {
    const cooldownUntil = '2027-01-05T12:00:00Z';
    mockSendForgotCode.mockResolvedValueOnce({
      challenge_id: 'fp-ch-3',
      masked_email: 'c***@example.com',
      expires_at: '2027-01-01T18:30:00Z',
    });
    const changePassword = vi.fn().mockResolvedValueOnce({
      success: false,
      code: 'post_recovery_cooldown',
      postRecoveryCooldownUntil: cooldownUntil,
    });
    useUserStore.setState({ changePassword });

    render(<ForgotPasswordInSessionFlow onCancel={vi.fn()} onSuccess={vi.fn()} />);

    fireEvent.click(
      screen.getByRole('button', { name: /Send verification code to primary email/i })
    );
    await waitFor(() => {
      expect(screen.getByText('c***@example.com')).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText('6-digit Verification Code'), {
      target: { value: '445566' },
    });
    fireEvent.change(screen.getByLabelText('New Password'), {
      target: { value: STRONG_PASSWORD },
    });
    fireEvent.change(screen.getByLabelText('Confirm New Password'), {
      target: { value: STRONG_PASSWORD },
    });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Reset Password' }));

    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent(/temporarily locked until/i);
    });
    expect(useAccountRecoveryStore.getState().cooldownUntil).toBe(cooldownUntil);
  });

  it('clears sensitive inputs on cancel and on unmount', () => {
    const onCancel = vi.fn();
    const { unmount } = render(
      <ForgotPasswordInSessionFlow onCancel={onCancel} onSuccess={vi.fn()} />
    );

    const codeInput = screen.getByLabelText('6-digit Verification Code') as HTMLInputElement;
    const newPasswordInput = screen.getByLabelText('New Password') as HTMLInputElement;
    const confirmInput = screen.getByLabelText('Confirm New Password') as HTMLInputElement;

    fireEvent.change(codeInput, { target: { value: '123456' } });
    fireEvent.change(newPasswordInput, { target: { value: STRONG_PASSWORD } });
    fireEvent.change(confirmInput, { target: { value: STRONG_PASSWORD } });

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(codeInput.value).toBe('');
    expect(newPasswordInput.value).toBe('');
    expect(confirmInput.value).toBe('');

    // Fill again and unmount
    fireEvent.change(codeInput, { target: { value: '654321' } });
    fireEvent.change(newPasswordInput, { target: { value: STRONG_PASSWORD } });
    fireEvent.change(confirmInput, { target: { value: STRONG_PASSWORD } });
    unmount();
    expect(codeInput.value).toBe('');
    expect(newPasswordInput.value).toBe('');
    expect(confirmInput.value).toBe('');
  });

  it('handles send email code errors and shows inline error', async () => {
    mockSendForgotCode.mockRejectedValueOnce(new Error('Rate limit exceeded'));

    render(<ForgotPasswordInSessionFlow onCancel={vi.fn()} onSuccess={vi.fn()} />);

    fireEvent.click(
      screen.getByRole('button', { name: /Send verification code to primary email/i })
    );
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/Rate limit exceeded/i);
    });
  });

  it('rejects mismatched passwords without calling changePassword', async () => {
    const changePassword = vi.fn();
    useUserStore.setState({ changePassword });

    render(<ForgotPasswordInSessionFlow onCancel={vi.fn()} onSuccess={vi.fn()} />);

    fireEvent.change(screen.getByLabelText('Verification Method'), {
      target: { value: 'totp' },
    });
    fireEvent.change(screen.getByLabelText('6-digit Verification Code'), {
      target: { value: '123456' },
    });
    fireEvent.change(screen.getByLabelText('New Password'), {
      target: { value: STRONG_PASSWORD },
    });
    fireEvent.change(screen.getByLabelText('Confirm New Password'), {
      target: { value: 'Different-Password-99!' },
    });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Reset Password' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/match/i);
    });
    expect(changePassword).not.toHaveBeenCalled();
  });

  it('submits TOTP forgot-password reset and calls onSuccess', async () => {
    const onSuccess = vi.fn();
    const changePassword = vi.fn().mockResolvedValueOnce({ success: true });
    useUserStore.setState({ changePassword });

    render(<ForgotPasswordInSessionFlow onCancel={vi.fn()} onSuccess={onSuccess} />);

    fireEvent.change(screen.getByLabelText('Verification Method'), {
      target: { value: 'totp' },
    });
    fireEvent.change(screen.getByLabelText('6-digit Verification Code'), {
      target: { value: '654321' },
    });
    fireEvent.change(screen.getByLabelText('New Password'), {
      target: { value: STRONG_PASSWORD },
    });
    fireEvent.change(screen.getByLabelText('Confirm New Password'), {
      target: { value: STRONG_PASSWORD },
    });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Reset Password' }));

    await waitFor(() => {
      expect(onSuccess).toHaveBeenCalledWith({ success: true });
    });
    expect(changePassword).toHaveBeenCalledWith(
      '',
      STRONG_PASSWORD,
      undefined,
      expect.objectContaining({
        forgotPassword: true,
        e2eeReset: true,
        acknowledgeDataLoss: true,
        supplementalMfa: { method: 'totp', code: '654321' },
      })
    );
  });

  it('switches to webauthn method and renders Verify & Reset Password label', () => {
    render(<ForgotPasswordInSessionFlow onCancel={vi.fn()} onSuccess={vi.fn()} />);

    fireEvent.change(screen.getByLabelText('Verification Method'), {
      target: { value: 'webauthn' },
    });
    expect(screen.queryByLabelText('6-digit Verification Code')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Verify & Reset Password' })).toBeInTheDocument();
  });

  it('completes secondary MFA step on forgot-password reset and clears cooldown view on cancel', async () => {
    const onSuccess = vi.fn();
    const changePassword = vi
      .fn()
      .mockResolvedValueOnce({
        success: false,
        code: 'secondary_mfa_required',
        secondaryMfaRequired: {
          error: 'Secondary MFA required',
          code: 'secondary_mfa_required' as const,
          secondary_challenge_id: 'sec-fp-ok',
          secondary_methods: ['totp' as const],
          webauthn_purpose: 'account.password_change_secondary',
          backup_emails: [],
        },
      })
      .mockResolvedValueOnce({ success: true });
    useUserStore.setState({ changePassword });

    render(<ForgotPasswordInSessionFlow onCancel={vi.fn()} onSuccess={onSuccess} />);

    fireEvent.change(screen.getByLabelText('Verification Method'), {
      target: { value: 'totp' },
    });
    fireEvent.change(screen.getByLabelText('6-digit Verification Code'), {
      target: { value: '111222' },
    });
    fireEvent.change(screen.getByLabelText('New Password'), {
      target: { value: STRONG_PASSWORD },
    });
    fireEvent.change(screen.getByLabelText('Confirm New Password'), {
      target: { value: STRONG_PASSWORD },
    });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Reset Password' }));

    await waitFor(() => {
      expect(
        screen.getByText(/Confirm this sensitive change using a second verification method/i)
      ).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText(/Verification code/i), {
      target: { value: '999888' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Verify & continue' }));

    await waitFor(() => {
      expect(onSuccess).toHaveBeenCalledWith({ success: true });
    });
  });

  it('surfaces non-recovery error returned from changePassword', async () => {
    const changePassword = vi.fn().mockResolvedValueOnce({
      success: false,
      error: 'Verification code invalid',
    });
    useUserStore.setState({ changePassword });

    render(<ForgotPasswordInSessionFlow onCancel={vi.fn()} onSuccess={vi.fn()} />);

    fireEvent.change(screen.getByLabelText('Verification Method'), {
      target: { value: 'totp' },
    });
    fireEvent.change(screen.getByLabelText('6-digit Verification Code'), {
      target: { value: '000000' },
    });
    fireEvent.change(screen.getByLabelText('New Password'), {
      target: { value: STRONG_PASSWORD },
    });
    fireEvent.change(screen.getByLabelText('Confirm New Password'), {
      target: { value: STRONG_PASSWORD },
    });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Reset Password' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Verification code invalid');
    });
  });

  it('submits email_code forgot-password reset with challenge_id and calls onSuccess', async () => {
    const onSuccess = vi.fn();
    mockSendForgotCode.mockResolvedValueOnce({
      challenge_id: 'fp-email-ok',
      masked_email: 'e***@example.com',
      expires_at: '2027-01-01T18:30:00Z',
    });
    const changePassword = vi.fn().mockResolvedValueOnce({ success: true });
    useUserStore.setState({ changePassword });

    render(<ForgotPasswordInSessionFlow onCancel={vi.fn()} onSuccess={onSuccess} />);

    fireEvent.click(
      screen.getByRole('button', { name: /Send verification code to primary email/i })
    );
    await waitFor(() => {
      expect(screen.getByText('e***@example.com')).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText('6-digit Verification Code'), {
      target: { value: '123456' },
    });
    fireEvent.change(screen.getByLabelText('New Password'), {
      target: { value: STRONG_PASSWORD },
    });
    fireEvent.change(screen.getByLabelText('Confirm New Password'), {
      target: { value: STRONG_PASSWORD },
    });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Reset Password' }));

    await waitFor(() => {
      expect(onSuccess).toHaveBeenCalledWith({ success: true });
    });
    expect(changePassword).toHaveBeenCalledWith(
      '',
      STRONG_PASSWORD,
      undefined,
      expect.objectContaining({
        forgotPassword: true,
        supplementalMfa: {
          method: 'email_code',
          challenge_id: 'fp-email-ok',
          code: '123456',
        },
      })
    );
  });

  it('cancels SecondaryMfaStep and handles Back to Password Change on cooldown banner', async () => {
    const onCancel = vi.fn();
    const changePassword = vi
      .fn()
      .mockResolvedValueOnce({
        success: false,
        code: 'secondary_mfa_required',
        secondaryMfaRequired: {
          error: 'Secondary MFA required',
          code: 'secondary_mfa_required' as const,
          secondary_challenge_id: 'sec-fp-cancel',
          secondary_methods: ['totp' as const],
          webauthn_purpose: 'account.password_change_secondary',
          backup_emails: [],
        },
      })
      .mockResolvedValueOnce({
        success: false,
        code: 'post_recovery_cooldown',
        postRecoveryCooldownUntil: '2027-01-20T00:00:00Z',
      });
    useUserStore.setState({ changePassword });

    render(<ForgotPasswordInSessionFlow onCancel={onCancel} onSuccess={vi.fn()} />);

    fireEvent.change(screen.getByLabelText('Verification Method'), {
      target: { value: 'totp' },
    });
    fireEvent.change(screen.getByLabelText('6-digit Verification Code'), {
      target: { value: '123456' },
    });
    fireEvent.change(screen.getByLabelText('New Password'), {
      target: { value: STRONG_PASSWORD },
    });
    fireEvent.change(screen.getByLabelText('Confirm New Password'), {
      target: { value: STRONG_PASSWORD },
    });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Reset Password' }));

    await waitFor(() => {
      expect(screen.getByLabelText(/Verification code/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByLabelText('Verification Method')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('6-digit Verification Code'), {
      target: { value: '123456' },
    });
    fireEvent.change(screen.getByLabelText('New Password'), {
      target: { value: STRONG_PASSWORD },
    });
    fireEvent.change(screen.getByLabelText('Confirm New Password'), {
      target: { value: STRONG_PASSWORD },
    });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Reset Password' }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Back to Password Change' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Back to Password Change' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('submits webauthn forgot-password reset and calls onSuccess', async () => {
    const onSuccess = vi.fn();
    mockBeginWebAuthn.mockResolvedValueOnce({ publicKey: {} });
    mockPerformWebAuthn.mockResolvedValueOnce({ id: 'cred-fp-1' });
    mockFinishWebAuthn.mockResolvedValueOnce('wa-tok-fp-1');
    const changePassword = vi.fn().mockResolvedValueOnce({ success: true });
    useUserStore.setState({ changePassword });

    render(<ForgotPasswordInSessionFlow onCancel={vi.fn()} onSuccess={onSuccess} />);

    fireEvent.change(screen.getByLabelText('Verification Method'), {
      target: { value: 'webauthn' },
    });
    fireEvent.change(screen.getByLabelText('New Password'), {
      target: { value: STRONG_PASSWORD },
    });
    fireEvent.change(screen.getByLabelText('Confirm New Password'), {
      target: { value: STRONG_PASSWORD },
    });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Verify & Reset Password' }));

    await waitFor(() => {
      expect(onSuccess).toHaveBeenCalledWith({ success: true });
    });
    expect(mockBeginWebAuthn).toHaveBeenCalledWith(
      'account.password_forgot_supplemental',
      expect.anything(),
      expect.anything()
    );
    expect(changePassword).toHaveBeenCalledWith(
      '',
      STRONG_PASSWORD,
      undefined,
      expect.objectContaining({
        forgotPassword: true,
        supplementalMfa: { method: 'webauthn', code: 'wa-tok-fp-1' },
      })
    );
  });

  it('surfaces WebAuthnInlineError and generic errors on webauthn forgot-password reset', async () => {
    const { WebAuthnInlineError } = await import('@/renderer/services/system/webauthnInlineStepUp');
    mockBeginWebAuthn
      .mockRejectedValueOnce(new WebAuthnInlineError('Security key timed out'))
      .mockRejectedValueOnce(new Error('Cancelled'));

    render(<ForgotPasswordInSessionFlow onCancel={vi.fn()} onSuccess={vi.fn()} />);

    fireEvent.change(screen.getByLabelText('Verification Method'), {
      target: { value: 'webauthn' },
    });
    fireEvent.change(screen.getByLabelText('New Password'), {
      target: { value: STRONG_PASSWORD },
    });
    fireEvent.change(screen.getByLabelText('Confirm New Password'), {
      target: { value: STRONG_PASSWORD },
    });
    fireEvent.click(screen.getByRole('checkbox'));

    fireEvent.click(screen.getByRole('button', { name: 'Verify & Reset Password' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Security key timed out');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Verify & Reset Password' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/failed or was cancelled/i);
    });
  });

  it('catches rejected changePassword inside submitReset and shows reset error', async () => {
    const changePassword = vi.fn().mockRejectedValueOnce(new Error('Network down'));
    useUserStore.setState({ changePassword });

    render(<ForgotPasswordInSessionFlow onCancel={vi.fn()} onSuccess={vi.fn()} />);

    fireEvent.change(screen.getByLabelText('Verification Method'), {
      target: { value: 'totp' },
    });
    fireEvent.change(screen.getByLabelText('6-digit Verification Code'), {
      target: { value: '123456' },
    });
    fireEvent.change(screen.getByLabelText('New Password'), {
      target: { value: STRONG_PASSWORD },
    });
    fireEvent.change(screen.getByLabelText('Confirm New Password'), {
      target: { value: STRONG_PASSWORD },
    });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Reset Password' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/Failed to reset password/i);
    });
  });
});
