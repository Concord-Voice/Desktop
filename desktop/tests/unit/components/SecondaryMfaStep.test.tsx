import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import SecondaryMfaStep, {
  type SecondaryMfaChallenge,
} from '@/renderer/components/Settings/SecondaryMfaStep';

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

vi.mock('@/renderer/services/system/requestContext', () => ({
  captureApiRequestContext: () => ({ id: 1, serverSelection: { apiBase: 'https://voice.test' } }),
  isAbortError: (err: unknown) => err instanceof Error && err.name === 'AbortError',
}));

const fullChallenge: SecondaryMfaChallenge = {
  secondary_challenge_id: 'sec-ch-1',
  secondary_methods: ['totp', 'webauthn', 'backup_email', 'phone'],
  webauthn_purpose: 'account.password_change_secondary',
  backup_emails: [
    { id: 'be-1', masked_email: 'b***@example.com' },
    { id: 'be-2', masked_email: 'c***@example.com' },
  ],
};

describe('SecondaryMfaStep', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('supports method selection across all 4 methods (totp, webauthn, backup_email, phone)', async () => {
    const onSubmit = vi.fn().mockResolvedValue({ ok: true });
    const onCancel = vi.fn();
    const sendCode = vi.fn().mockResolvedValue({
      sent: true as const,
      method: 'backup_email' as const,
      expires_at: '2027-01-01T18:00:00Z',
      retry_after: '2027-01-01T17:50:30Z',
    });

    mockBeginWebAuthn.mockResolvedValueOnce({ publicKey: {} });
    mockPerformWebAuthn.mockResolvedValueOnce({ id: 'cred-1' });
    mockFinishWebAuthn.mockResolvedValueOnce('webauthn-token-123');

    render(
      <SecondaryMfaStep
        challenge={fullChallenge}
        onSubmit={onSubmit}
        onCancel={onCancel}
        sendCode={sendCode}
      />
    );

    const methodSelect = screen.getByLabelText('Verification method');
    expect(methodSelect).toHaveValue('totp');
    expect(screen.getByLabelText('6-digit verification code')).toBeInTheDocument();

    // Switch to backup_email
    fireEvent.change(methodSelect, { target: { value: 'backup_email' } });
    expect(screen.getByLabelText('Backup email')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send code' })).toBeInTheDocument();

    // Switch to phone
    fireEvent.change(methodSelect, { target: { value: 'phone' } });
    expect(screen.getByLabelText('Delivery method')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send code' })).toBeInTheDocument();

    // Switch to webauthn and trigger assertion
    fireEvent.change(methodSelect, { target: { value: 'webauthn' } });
    expect(screen.queryByLabelText('6-digit verification code')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Use passkey or security key' }));
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith({
        secondaryChallengeId: 'sec-ch-1',
        secondaryMfa: { method: 'webauthn', code: 'webauthn-token-123' },
      });
    });
  });

  it('starts a 30s sendCode cooldown timer and clears interval on unmount', async () => {
    vi.useFakeTimers();
    const clearIntervalSpy = vi.spyOn(window, 'clearInterval');
    const sendCode = vi.fn().mockResolvedValue({
      sent: true as const,
      method: 'phone' as const,
      expires_at: '2027-01-01T18:00:00Z',
      retry_after: '2027-01-01T17:50:30Z',
    });

    const { unmount } = render(
      <SecondaryMfaStep
        challenge={{
          ...fullChallenge,
          secondary_methods: ['phone'],
        }}
        onSubmit={vi.fn().mockResolvedValue({ ok: true })}
        onCancel={vi.fn()}
        sendCode={sendCode}
      />
    );

    const sendBtn = screen.getByRole('button', { name: 'Send code' });
    await act(async () => {
      fireEvent.click(sendBtn);
      await Promise.resolve();
    });

    expect(sendCode).toHaveBeenCalledWith({
      challenge_id: 'sec-ch-1',
      method: 'phone',
      route: 'text',
    });
    expect(screen.getByRole('button', { name: 'Resend code (30s)' })).toBeDisabled();

    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(screen.getByRole('button', { name: 'Resend code (25s)' })).toBeDisabled();

    unmount();
    expect(clearIntervalSpy).toHaveBeenCalled();
  });

  it('shows 72-hour factor maturity copy on secondary_mfa_not_ready', async () => {
    const onSubmit = vi.fn().mockResolvedValue({
      ok: false,
      code: 'secondary_mfa_not_ready',
      error: 'ignored generic error',
    });

    render(
      <SecondaryMfaStep
        challenge={{ ...fullChallenge, secondary_methods: ['totp'] }}
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />
    );

    fireEvent.change(screen.getByLabelText('6-digit verification code'), {
      target: { value: '123456' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Verify & continue' }));

    await waitFor(() => {
      expect(
        screen.getByText(/Newly added verification factors must wait 72 hours/i)
      ).toBeInTheDocument();
    });
  });

  it('clears the code input on successful submit and on unmount', async () => {
    const onSubmit = vi.fn().mockResolvedValue({ ok: true });
    const { unmount } = render(
      <SecondaryMfaStep
        challenge={{ ...fullChallenge, secondary_methods: ['totp'] }}
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />
    );

    const codeInput = screen.getByLabelText('6-digit verification code') as HTMLInputElement;
    fireEvent.change(codeInput, { target: { value: '654321' } });
    expect(codeInput.value).toBe('654321');

    fireEvent.click(screen.getByRole('button', { name: 'Verify & continue' }));
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith({
        secondaryChallengeId: 'sec-ch-1',
        secondaryMfa: { method: 'totp', code: '654321' },
      });
    });
    expect(codeInput.value).toBe('');

    // Fill again and verify unmount clears the DOM input value
    fireEvent.change(codeInput, { target: { value: '999888' } });
    expect(codeInput.value).toBe('999888');
    unmount();
    expect(codeInput.value).toBe('');
  });

  it('sends backup_email code and surfaces sendCode errors', async () => {
    const sendCode = vi
      .fn()
      .mockResolvedValueOnce({
        sent: true as const,
        method: 'backup_email' as const,
        expires_at: '2027-01-01T18:00:00Z',
        retry_after: '2027-01-01T17:50:30Z',
      })
      .mockRejectedValueOnce(new Error('Email delivery failed'));

    render(
      <SecondaryMfaStep
        challenge={{ ...fullChallenge, secondary_methods: ['backup_email'] }}
        onSubmit={vi.fn().mockResolvedValue({ ok: true })}
        onCancel={vi.fn()}
        sendCode={sendCode}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Send code' }));
    await waitFor(() => {
      expect(screen.getByText(/Verification code sent to your backup email/i)).toBeInTheDocument();
    });
    expect(sendCode).toHaveBeenCalledWith({
      challenge_id: 'sec-ch-1',
      method: 'backup_email',
      backup_email_id: 'be-1',
    });

    const { unmount } = render(
      <SecondaryMfaStep
        challenge={{ ...fullChallenge, secondary_methods: ['backup_email'] }}
        onSubmit={vi.fn().mockResolvedValue({ ok: true })}
        onCancel={vi.fn()}
        sendCode={sendCode}
      />
    );
    const sendButtons = screen.getAllByRole('button', { name: 'Send code' });
    fireEvent.click(sendButtons[sendButtons.length - 1]);
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Email delivery failed');
    });
    unmount();
  });

  it('handles WebAuthn inline/generic errors, unsupported purpose, and rejected onSubmit', async () => {
    const { WebAuthnInlineError } = await import('@/renderer/services/system/webauthnInlineStepUp');
    mockBeginWebAuthn
      .mockRejectedValueOnce(new WebAuthnInlineError('Key removed'))
      .mockRejectedValueOnce(new Error('User aborted'));

    const { unmount } = render(
      <SecondaryMfaStep
        challenge={{ ...fullChallenge, secondary_methods: ['webauthn'] }}
        onSubmit={vi.fn().mockResolvedValue({ ok: true })}
        onCancel={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Use passkey or security key' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Key removed');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Use passkey or security key' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/failed or was cancelled/i);
    });
    unmount();

    const { unmount: unmountBadPurpose } = render(
      <SecondaryMfaStep
        challenge={{
          ...fullChallenge,
          secondary_methods: ['webauthn'],
          webauthn_purpose: 'unsupported.purpose',
        }}
        onSubmit={vi.fn().mockResolvedValue({ ok: true })}
        onCancel={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Use passkey or security key' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/unavailable for this action/i);
    });
    unmountBadPurpose();

    const onSubmit = vi.fn().mockRejectedValueOnce(new Error('Server unavailable'));
    render(
      <SecondaryMfaStep
        challenge={{ ...fullChallenge, secondary_methods: ['totp'] }}
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />
    );
    fireEvent.change(screen.getByLabelText('6-digit verification code'), {
      target: { value: '123456' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Verify & continue' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Server unavailable');
    });
  });
});
