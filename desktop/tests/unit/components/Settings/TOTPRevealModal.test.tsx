import { confirmation, proofOf } from '../../../helpers/fakeConfirmPassword';
import { act, fireEvent, render, screen, waitFor } from '../../../test-utils';
import { vi } from 'vitest';
import { resetAllStores } from '../../../helpers/store-helpers';
import { deferred } from '../../../helpers/deferred';
import { bodiesTo, jsonResponse } from '../../../helpers/stepUpApi';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import TOTPRevealModal from '@/renderer/components/Settings/TOTPRevealModal';

const mockApiFetch = vi.fn();
vi.mock(
  '@/renderer/services/auth/confirmPassword',
  () => import('../../../helpers/fakeConfirmPassword')
);
vi.mock('@/renderer/services/system/apiClient', () => ({
  apiFetch: (...args: unknown[]) => mockApiFetch(...args),
}));
vi.mock('qrcode', () => ({ default: { toCanvas: vi.fn() } }));

const PATH = '/api/v1/mfa/totp/reveal';
const KEY = 'AAAABBBBCCCCDDDD'; // pragma: allowlist secret
const REVEALED = {
  secret: KEY,
  otpauth_url: 'otpauth://totp/Concord:alice',
  authenticator_name: 'Work app',
};
const CHANGED = 'Your session changed. Close this window and try again.';

const onClose = vi.fn();
const onVerified = vi.fn();
const open = () =>
  render(
    <TOTPRevealModal authenticatorName="Old name" onClose={onClose} onVerified={onVerified} />
  );
const passwordField = () => screen.getByLabelText<HTMLInputElement>('Account password');
const typeCode = () =>
  [...'123456'].forEach((digit, i) =>
    fireEvent.change(screen.getByLabelText(`Digit ${i + 1}`), { target: { value: digit } })
  );
const submit = () => fireEvent.click(screen.getByRole('button', { name: 'Reveal Token' }));

function fillAndSubmit() {
  fireEvent.change(passwordField(), { target: { value: 'fixture-pw' } });
  typeCode();
  submit();
}

describe('TOTPRevealModal', () => {
  beforeEach(() => {
    resetAllStores();
    vi.clearAllMocks();
    mockApiFetch.mockReset().mockImplementation(async () => jsonResponse(200, REVEALED));
    useAuthStore.getState().setAccessToken('mock-token');
  });
  afterEach(() => {
    confirmation.stopped = null;
    vi.useRealTimers();
  });

  it('shows the key for the password and the exact current code', async () => {
    open();
    fillAndSubmit();

    expect(await screen.findByTestId('totp-setup-key')).toBeInTheDocument();
    expect(screen.getByRole('figure', { name: 'QR code for Work app' })).toBeInTheDocument();
    expect(bodiesTo(mockApiFetch, PATH)).toEqual([
      { password: proofOf('fixture-pw'), code: '123456' },
    ]);
    expect(onVerified).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('asks for what is missing before it sends anything', () => {
    open();
    submit();
    expect(screen.getByText('Enter your account password.')).toBeInTheDocument();
    fireEvent.change(passwordField(), { target: { value: 'fixture-pw' } });
    submit();
    expect(
      screen.getByText('Enter the 6-digit code from this authenticator app.')
    ).toBeInTheDocument();
    expect(mockApiFetch).not.toHaveBeenCalled();
  });

  it('shows a refusal, keeps the password and empties the code', async () => {
    mockApiFetch.mockImplementation(async () => jsonResponse(403, { error: 'Wrong code.' }));
    open();
    fillAndSubmit();

    expect(await screen.findByText('Wrong code.')).toBeInTheDocument();
    expect(passwordField().value).toBe('fixture-pw');
    expect(screen.getByLabelText('Digit 1')).toHaveValue('');
    expect(screen.getByLabelText('Digit 1')).toHaveFocus();
    expect(onVerified).not.toHaveBeenCalled();
  });

  it('says why nothing was sent and keeps the unused code', async () => {
    confirmation.stopped = 'Sign in again.';
    open();
    fillAndSubmit();

    expect(await screen.findByText('Sign in again.')).toBeInTheDocument();
    expect(screen.getByLabelText('Digit 1')).toHaveValue('1');
    expect(mockApiFetch).not.toHaveBeenCalled();
  });

  it.each([
    [
      'no answer arrives',
      () => Promise.reject(new TypeError('Failed to fetch')),
      "Couldn't reach the server. Check your connection and try again.",
    ],
    [
      'the answer has no key',
      () => Promise.resolve(jsonResponse(200, { secret: KEY })),
      'Server returned an incomplete setup key.',
    ],
    [
      'the refusal has no text',
      () => Promise.resolve(jsonResponse(500)),
      'Unable to reveal the authenticator setup key.',
    ],
  ])('says so when %s', async (_why, answer, message) => {
    mockApiFetch.mockImplementation(answer);
    open();
    fillAndSubmit();
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.queryByTestId('totp-setup-key')).not.toBeInTheDocument();
  });

  it('shows no key to another account that signed in meanwhile', async () => {
    const answer = deferred<Response>();
    mockApiFetch.mockImplementation(() => answer.promise);
    open();
    fillAndSubmit();
    await waitFor(() => expect(mockApiFetch).toHaveBeenCalledOnce());
    useAuthStore.getState().setAccessToken('other-account-token');
    await act(async () => answer.resolve(jsonResponse(200, REVEALED)));

    expect(screen.getByText(CHANGED)).toBeInTheDocument();
    expect(screen.queryByTestId('totp-setup-key')).not.toBeInTheDocument();
    expect(passwordField().value).toBe('');
    expect(onVerified).not.toHaveBeenCalled();
  });

  /** Reveals under fake timers. */
  async function revealWithTimers() {
    vi.useFakeTimers();
    open();
    fillAndSubmit();
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByTestId('totp-setup-key')).toBeInTheDocument();
  }

  it('removes the key after 60 seconds and asks again', async () => {
    await revealWithTimers();
    const [liveRegion] = screen.getAllByRole('status');
    act(() => vi.advanceTimersByTime(30_000));
    expect(screen.getByText('Auto-hiding in 30s')).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(30_000));

    expect(screen.getByText('Setup key hidden after 60 seconds.')).toBe(liveRegion);
    expect(passwordField()).toHaveFocus();
    expect(passwordField().value).toBe('');
  });

  it('removes the key when the account changes', async () => {
    await revealWithTimers();
    act(() => {
      useAuthStore.getState().setAccessToken('other-account-token');
      vi.advanceTimersByTime(1000);
    });
    expect(screen.queryByTestId('totp-setup-key')).not.toBeInTheDocument();
    expect(screen.getByText(CHANGED)).toBeInTheDocument();
  });
});
