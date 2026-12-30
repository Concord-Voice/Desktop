import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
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
        new Response(JSON.stringify({ sent: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            rotation_id: 'rot-123',
            secret: 'NEWSECRET2345678',
            otpauth_url: 'otpauth://totp/Concord:alice?secret=NEWSECRET2345678',
            authenticator_name: 'Old App',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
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
          rotation_id: 'rot-123',
          code: '111222',
          authenticator_name: '1Password',
        }),
      }),
      expect.anything()
    );
  });
});
