import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const apiFetchInContextMock = vi.fn();
const apiRequestContextIsCurrentMock = vi.fn(() => true);

vi.mock('../../../../src/renderer/services/system/requestContext', () => ({
  apiFetchInContext: (...args: unknown[]) => apiFetchInContextMock(...args),
  apiRequestContextIsCurrent: () => apiRequestContextIsCurrentMock(),
  captureApiRequestContext: () => ({ userId: 'u1', authGeneration: 1, serverSelection: { apiBase: 'https://api.example' } }),
  isAbortError: () => false,
}));

vi.mock('../../../../src/renderer/components/Settings/QRCodeCanvas', () => ({
  default: ({ ariaLabel }: { ariaLabel?: string }) => <div data-testid="qr-canvas" aria-label={ariaLabel} />,
}));

import { ModalProvider } from '../../../../src/renderer/components/ui/ModalContext';
import TOTPRevealModal from '../../../../src/renderer/components/Settings/TOTPRevealModal';

function renderWithModal(ui: React.ReactElement) {
  return render(<ModalProvider>{ui}</ModalProvider>);
}

function fillTotpDigits(code: string) {
  const inputs = screen.getAllByRole('textbox');
  code.split('').forEach((digit, idx) => {
    fireEvent.change(inputs[idx], { target: { value: digit } });
  });
}

describe('TOTPRevealModal', () => {
  beforeEach(() => {
    apiFetchInContextMock.mockReset();
    apiRequestContextIsCurrentMock.mockReturnValue(true);
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reveals masked secret after password + exact 6-digit TOTP and toggles visibility', async () => {
    apiFetchInContextMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          secret: 'JBSWY3DPEHPK3PXP',
          qr_code_url: 'otpauth://totp/Concord:alice?secret=JBSWY3DPEHPK3PXP',
          authenticator_name: '1Password',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } }
      )
    );

    const onClose = vi.fn();
    renderWithModal(<TOTPRevealModal authenticatorName="1Password" onClose={onClose} />);

    fireEvent.change(screen.getByLabelText('Account password'), { target: { value: 'pw123' } });
    fillTotpDigits('123456');
    fireEvent.click(screen.getByRole('button', { name: 'Reveal Token' }));

    await waitFor(() => {
      expect(screen.getByTestId('totp-reveal-secret')).toBeInTheDocument();
    });

    expect(apiFetchInContextMock).toHaveBeenCalledWith(
      '/api/v1/mfa/totp/reveal',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ password: 'pw123', code: '123456' }),
      }),
      expect.anything()
    );

    // Masked by default, plaintext after Show toggle
    expect(screen.getByTestId('totp-reveal-secret').textContent).toContain('3PXP');
    expect(screen.getByTestId('totp-reveal-secret').textContent).not.toBe('JBSWY3DPEHPK3PXP');

    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    expect(screen.getByTestId('totp-reveal-secret').textContent).toBe('JBSWY3DPEHPK3PXP');
  });

  it('wipes revealed secret on window blur', async () => {
    apiFetchInContextMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          secret: 'JBSWY3DPEHPK3PXP',
          qr_code_url: 'otpauth://totp/Concord:alice?secret=JBSWY3DPEHPK3PXP',
          authenticator_name: '1Password',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    renderWithModal(<TOTPRevealModal authenticatorName="1Password" onClose={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Account password'), { target: { value: 'pw123' } });
    fillTotpDigits('123456');
    fireEvent.click(screen.getByRole('button', { name: 'Reveal Token' }));

    await waitFor(() => {
      expect(screen.getByTestId('totp-reveal-secret')).toBeInTheDocument();
    });

    await act(async () => {
      window.dispatchEvent(new Event('blur'));
    });

    await waitFor(() => {
      expect(screen.queryByTestId('totp-reveal-secret')).not.toBeInTheDocument();
    });
    expect(screen.getByText(/hidden because the window lost focus/i)).toBeInTheDocument();
  });

  it('auto-wipes revealed secret after 60 seconds', async () => {
    apiFetchInContextMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          secret: 'JBSWY3DPEHPK3PXP',
          qr_code_url: 'otpauth://totp/Concord:alice?secret=JBSWY3DPEHPK3PXP',
          authenticator_name: '1Password',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    renderWithModal(<TOTPRevealModal authenticatorName="1Password" onClose={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Account password'), { target: { value: 'pw123' } });
    fillTotpDigits('123456');
    fireEvent.click(screen.getByRole('button', { name: 'Reveal Token' }));

    await waitFor(() => {
      expect(screen.getByTestId('totp-reveal-secret')).toBeInTheDocument();
    });

    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });

    await waitFor(() => {
      expect(screen.queryByTestId('totp-reveal-secret')).not.toBeInTheDocument();
    });
    expect(screen.getByText(/auto-hiding|hidden after 60 seconds/i)).toBeInTheDocument();
  });
});
