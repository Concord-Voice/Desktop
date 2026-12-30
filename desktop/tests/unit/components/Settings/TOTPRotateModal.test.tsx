import React from 'react';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const apiFetchInContextMock = vi.fn();

vi.mock('../../../../src/renderer/services/system/requestContext', () => ({
  apiFetchInContext: (...args: unknown[]) => apiFetchInContextMock(...args),
  apiRequestContextIsCurrent: () => true,
  captureApiRequestContext: () => ({
    userId: 'u1',
    authGeneration: 1,
    serverSelection: { apiBase: 'https://api.example' },
  }),
  isAbortError: () => false,
}));

vi.mock('../../../../src/renderer/components/Settings/QRCodeCanvas', () => ({
  default: ({ ariaLabel }: { ariaLabel?: string }) => (
    <div data-testid="qr-canvas" aria-label={ariaLabel} />
  ),
}));

const useStepUpFactorMock = vi.fn();
vi.mock('../../../../src/renderer/hooks/auth/useStepUpFactor', () => ({
  useStepUpFactor: (...args: unknown[]) => useStepUpFactorMock(...args),
}));

vi.mock('../../../../src/renderer/components/Auth/StepUpCredentials', () => ({
  default: ({
    password,
    onPasswordChange,
  }: {
    password: string;
    onPasswordChange: (v: string) => void;
  }) => (
    <input
      aria-label="Account password"
      type="password"
      value={password}
      onChange={(e) => onPasswordChange(e.target.value)}
    />
  ),
}));

import { ModalProvider } from '../../../../src/renderer/components/ui/ModalContext';
import TOTPRotateModal from '../../../../src/renderer/components/Settings/TOTPRotateModal';

function renderWithModal(ui: React.ReactElement) {
  return render(<ModalProvider>{ui}</ModalProvider>);
}

function fillTotpDigits(code: string) {
  code.split('').forEach((digit, idx) => {
    fireEvent.change(screen.getByLabelText(`Digit ${idx + 1}`), { target: { value: digit } });
  });
}

function beginBody(call: number): unknown {
  const [path, init] = apiFetchInContextMock.mock.calls[call] as [string, RequestInit];
  expect(path).toBe('/api/v1/mfa/totp/rotate/begin');
  return JSON.parse(init.body as string);
}

function pendingResponse() {
  return new Response(
    JSON.stringify({
      rotation_id: 'rot-1',
      secret: 'AAAABBBB', // pragma: allowlist secret
      otpauth_url: 'otpauth://totp/Concord:alice',
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
}

function renderSole(props: { backupCodesRemaining?: number; emailEnabled?: boolean } = {}) {
  return renderWithModal(
    <TOTPRotateModal
      currentName="Old App"
      hasWebauthn={false}
      emailEnabled={false}
      phoneEnabled={false}
      onComplete={vi.fn()}
      onClose={vi.fn()}
      {...props}
    />
  );
}

async function beginWithBackupCode() {
  apiFetchInContextMock.mockResolvedValueOnce(pendingResponse());
  renderSole({ backupCodesRemaining: 3 });
  fireEvent.click(screen.getByRole('radio', { name: 'Backup code' }));
  fireEvent.change(screen.getByLabelText('Account password'), { target: { value: 'pw123' } });
  fireEvent.change(screen.getByRole('textbox', { name: 'Backup code' }), {
    target: { value: 'abcd-2345' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Verify & Continue' }));
  await screen.findByTestId('totp-rotate-secret');
}

describe('TOTPRotateModal', () => {
  beforeEach(() => {
    apiFetchInContextMock.mockReset();
    useStepUpFactorMock.mockReturnValue({
      status: { kind: 'ready' },
      methods: ['webauthn'],
      method: 'webauthn',
      passwordLegShown: true,
      code: '',
      attempt: 0,
      phase: 'idle',
      notice: null,
      reread: null,
      setCode: vi.fn(),
      switchTo: vi.fn(),
      retryRead: vi.fn(),
      firstMissing: () => null,
      announceMissing: vi.fn(),
      run: async (submit: (mfa: string | undefined, ctx: unknown) => Promise<unknown>) =>
        submit('webauthn-token', {
          userId: 'u1',
          authGeneration: 1,
          serverSelection: { apiBase: 'https://api.example' },
        }),
      confirmCurrent: () => true,
    });
  });

  it('restricts useStepUpFactor to webauthn when hasWebauthn is true', () => {
    renderWithModal(
      <TOTPRotateModal
        currentName="Old App"
        hasWebauthn={true}
        emailEnabled={true}
        phoneEnabled={true}
        onComplete={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(useStepUpFactorMock).toHaveBeenCalledWith(
      expect.objectContaining({
        purpose: 'mfa_settings.totp_rotate',
        allowedMethods: ['webauthn'],
        allowBackup: false,
      })
    );
  });

  it('supports sole-TOTP email recovery send-code and atomic finish with renamed label', async () => {
    apiFetchInContextMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ challenge_id: 'ch-1', method: 'email' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      )
      .mockResolvedValueOnce(pendingResponse())
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ rotated: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );

    const onComplete = vi.fn();
    renderWithModal(
      <TOTPRotateModal
        currentName="Old App"
        hasWebauthn={false}
        emailEnabled={true}
        phoneEnabled={false}
        onComplete={onComplete}
        onClose={vi.fn()}
      />
    );

    fireEvent.click(screen.getByLabelText('Email recovery code'));
    fireEvent.click(screen.getByRole('button', { name: 'Send verification code' }));
    await waitFor(() => {
      expect(screen.getByText(/sent to your email/i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText('Account password'), { target: { value: 'pw123' } });
    fillTotpDigits('654321');
    fireEvent.click(screen.getByRole('button', { name: 'Verify & Continue' }));

    await waitFor(() => {
      expect(screen.getByTestId('totp-rotate-secret')).toBeInTheDocument();
    });

    // The server refuses an email or phone code without the send's challenge.
    expect(beginBody(1)).toEqual({
      password: 'pw123', // pragma: allowlist secret
      method: 'email',
      code: '654321',
      challenge_id: 'ch-1',
    });

    fireEvent.change(screen.getByLabelText('Authenticator name'), {
      target: { value: '1Password' },
    });
    fillTotpDigits('111222');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm & Switch' }));

    await waitFor(() => {
      expect(onComplete).toHaveBeenCalledTimes(1);
    });
    expect(apiFetchInContextMock).toHaveBeenLastCalledWith(
      '/api/v1/mfa/totp/rotate/finish',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          rotation_id: 'rot-1',
          code: '111222',
          authenticator_name: '1Password',
        }),
      }),
      expect.anything()
    );
  });

  it('replaces a lost authenticator with a backup code', async () => {
    await beginWithBackupCode();
    expect(beginBody(0)).toEqual({
      password: 'pw123', // pragma: allowlist secret
      method: 'backup_code',
      code: 'ABCD2345',
    });
  });

  it('refuses a short backup code before it sends anything', () => {
    renderSole({ backupCodesRemaining: 3 });
    fireEvent.click(screen.getByRole('radio', { name: 'Backup code' }));
    fireEvent.change(screen.getByLabelText('Account password'), { target: { value: 'pw123' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Backup code' }), {
      target: { value: 'ABC' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Verify & Continue' }));
    expect(screen.getByText('Enter one of your 8-character backup codes.')).toBeInTheDocument();
    expect(apiFetchInContextMock).not.toHaveBeenCalled();
  });

  it('asks for a send before it accepts an email code', () => {
    renderSole({ emailEnabled: true });
    fireEvent.click(screen.getByLabelText('Email recovery code'));
    fireEvent.change(screen.getByLabelText('Account password'), { target: { value: 'pw123' } });
    fillTotpDigits('654321');
    fireEvent.click(screen.getByRole('button', { name: 'Verify & Continue' }));
    expect(screen.getByText('Send a verification code first.')).toBeInTheDocument();
    expect(apiFetchInContextMock).not.toHaveBeenCalled();
  });

  it('does not offer a backup code when none is left', () => {
    renderSole({ backupCodesRemaining: 0 });
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
  });

  it('covers the key when the window loses focus and keeps the rotation', async () => {
    await beginWithBackupCode();
    fireEvent.blur(window);
    expect(screen.queryByTestId('totp-rotate-secret')).not.toBeInTheDocument();
    expect(screen.queryByTestId('qr-canvas')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Show setup key' }));
    expect(screen.getByTestId('totp-rotate-secret')).toBeInTheDocument();

    fireEvent.blur(window);
    apiFetchInContextMock.mockResolvedValueOnce(new Response('{}', { status: 200 }));
    fillTotpDigits('111222');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm & Switch' }));
    await waitFor(() => {
      expect(apiFetchInContextMock).toHaveBeenLastCalledWith(
        '/api/v1/mfa/totp/rotate/finish',
        expect.objectContaining({ body: expect.stringContaining('"rotation_id":"rot-1"') }),
        expect.anything()
      );
    });
  });

  it('covers the key after a minute and drops the rotation after ten', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await beginWithBackupCode();
      await act(async () => {}); // the timers start in an effect
      act(() => vi.advanceTimersByTime(60_000));
      expect(screen.getByRole('button', { name: 'Show setup key' })).toBeInTheDocument();
      act(() => vi.advanceTimersByTime(540_000));
      expect(
        screen.getByText('This setup key expired. Start again to continue.')
      ).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});
