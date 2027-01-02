import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import AccountRecoveryModeView from '@/renderer/components/Auth/AccountRecoveryModeView';

describe('AccountRecoveryModeView', () => {
  const originalElectron = (globalThis as { electron?: unknown }).electron;
  const originalClipboard = navigator.clipboard;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    (globalThis as { electron?: unknown }).electron = originalElectron;
    Object.defineProperty(navigator, 'clipboard', {
      value: originalClipboard,
      configurable: true,
    });
  });

  it('displays clean-device/cellular malware warning and info-stealer risks', () => {
    render(
      <AccountRecoveryModeView apiBase="https://voice.example.com" onReturnToLogin={vi.fn()} />
    );

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(/Use a clean device and cellular network/i);
    expect(alert).toHaveTextContent(/malware/i);
    expect(alert).toHaveTextContent(/info-stealers/i);
    expect(alert).toHaveTextContent(/hidden forwarding rules/i);
  });

  it('calls electron.openExternal with validated https://<host>/recovery/ URL', async () => {
    const openExternal = vi.fn().mockResolvedValue({ ok: true });
    (globalThis as { electron?: unknown }).electron = { openExternal };

    render(
      <AccountRecoveryModeView
        apiBase="https://voice.example.com:8443/api/v1"
        onReturnToLogin={vi.fn()}
      />
    );

    expect(screen.getByText('https://voice.example.com:8443/recovery/')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Open Recovery Portal in Browser/i }));

    await waitFor(() => {
      expect(openExternal).toHaveBeenCalledWith('https://voice.example.com:8443/recovery/');
    });
    expect(
      screen.queryByText(/Could not open your browser automatically/i)
    ).not.toBeInTheDocument();
  });

  it('shows copy-URL fallback when openExternal returns { ok: false }', async () => {
    const openExternal = vi.fn().mockResolvedValue({ ok: false });
    const writeText = vi.fn().mockResolvedValue(undefined);
    (globalThis as { electron?: unknown }).electron = { openExternal };
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    render(
      <AccountRecoveryModeView apiBase="https://voice.example.com" onReturnToLogin={vi.fn()} />
    );

    fireEvent.click(screen.getByRole('button', { name: /Open Recovery Portal in Browser/i }));
    await waitFor(() => {
      expect(screen.getByText(/Could not open your browser automatically/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Copy URL/i }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('https://voice.example.com/recovery/');
      expect(screen.getByRole('button', { name: /Copied/i })).toBeInTheDocument();
    });
  });

  it('shows copy-URL fallback when openExternal throws', async () => {
    const openExternal = vi.fn().mockRejectedValue(new Error('Shell failed'));
    (globalThis as { electron?: unknown }).electron = { openExternal };

    render(
      <AccountRecoveryModeView apiBase="https://voice.example.com" onReturnToLogin={vi.fn()} />
    );

    fireEvent.click(screen.getByRole('button', { name: /Open Recovery Portal in Browser/i }));
    await waitFor(() => {
      expect(screen.getByText(/Could not open your browser automatically/i)).toBeInTheDocument();
    });
  });

  it.each([null, '', 'not-a-url', 'javascript:alert(1)', 'https://user:pass@voice.example.com'])(
    'shows operator-contact fallback when apiBase is invalid/null (%s)',
    (apiBase) => {
      render(<AccountRecoveryModeView apiBase={apiBase} onReturnToLogin={vi.fn()} />);

      expect(screen.queryByRole('button', { name: /Open Recovery Portal in Browser/i })).toBeNull();
      expect(screen.getByText(/Contact your server operator/i)).toBeInTheDocument();
    }
  );

  it('invokes onReturnToLogin when clicking Return to Sign In', () => {
    const onReturnToLogin = vi.fn();
    render(
      <AccountRecoveryModeView
        apiBase="https://voice.example.com"
        onReturnToLogin={onReturnToLogin}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Return to Sign In' }));
    expect(onReturnToLogin).toHaveBeenCalledTimes(1);
  });
});
