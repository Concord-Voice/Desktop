import { confirmation, proofOf } from '../../../helpers/fakeConfirmPassword';
import { act, fireEvent, render, screen, waitFor } from '../../../test-utils';
import { vi } from 'vitest';
import { resetAllStores } from '../../../helpers/store-helpers';
import { deferred } from '../../../helpers/deferred';
import { bodiesTo, installStepUpApi, jsonResponse, readOffers } from '../../../helpers/stepUpApi';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { useClientConfigStore } from '@/renderer/stores/ui/clientConfigStore';
import TOTPRotateModal from '@/renderer/components/Settings/TOTPRotateModal';

const mockApiFetch = vi.fn();
vi.mock(
  '@/renderer/services/auth/confirmPassword',
  () => import('../../../helpers/fakeConfirmPassword')
);
vi.mock('@/renderer/services/system/apiClient', () => ({
  apiFetch: (...args: unknown[]) => mockApiFetch(...args),
  refreshAccessToken: vi.fn(async () => true),
}));
vi.mock('qrcode', () => ({ default: { toCanvas: vi.fn() } }));

const BEGIN = '/api/v1/mfa/totp/rotate/begin';
const SEND = '/api/v1/mfa/totp/rotate/send-code';
const FINISH = '/api/v1/mfa/totp/rotate/finish';
const KEY_BEGIN = '/api/v1/mfa/webauthn/verify-inline/begin';
const KEY_FINISH = '/api/v1/mfa/webauthn/verify-inline/finish';
const STARTED = {
  rotation_id: 'rot-1',
  secret: 'AAAABBBBCCCCDDDD', // pragma: allowlist secret
  otpauth_url: 'otpauth://totp/Concord:alice',
  authenticator_name: 'Old app',
  expires_in: 600,
};
const CHANGED = 'Your session changed. Close this window and try again.';
const NO_ANSWER = "Couldn't reach the server. Check your connection and try again.";
const UNCERTAIN = /^We couldn't confirm the switch\. Keep both entries/;
const UNCERTAIN_ENDED = /^This setup can’t be continued, and the switch may already be done\./;

type Reply = () => Response | Promise<Response>;
let routes: Record<string, Reply>;
const onStatusStale = vi.fn();
const onComplete = vi.fn();
const onClose = vi.fn();

const open = (over: Partial<React.ComponentProps<typeof TOTPRotateModal>> = {}) =>
  render(
    <TOTPRotateModal
      currentName="Old app"
      hasWebauthn={false}
      emailEnabled={false}
      phoneEnabled={false}
      emailPhoneHardened={false}
      backupCodesRemaining={0}
      onStatusStale={onStatusStale}
      onComplete={onComplete}
      onClose={onClose}
      {...over}
    />
  );
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const choose = (name: string) => fireEvent.click(screen.getByRole('radio', { name }));
const typeCode = (code = '123456') =>
  [...code].forEach((digit, i) =>
    fireEvent.change(screen.getByLabelText(`Digit ${i + 1}`), { target: { value: digit } })
  );
const typePassword = () =>
  fireEvent.change(screen.getByLabelText('Account password'), { target: { value: 'fixture-pw' } });

function beginWithApp() {
  typePassword();
  typeCode();
  click('Verify & Continue');
}

/** Opens the window and reaches the new key. */
async function openEnroll() {
  open();
  beginWithApp();
  await screen.findByTestId('totp-setup-key');
}

function confirm(code = '654321') {
  typeCode(code);
  click('Confirm & Switch');
}

describe('TOTPRotateModal', () => {
  beforeEach(() => {
    resetAllStores();
    vi.clearAllMocks();
    useAuthStore.getState().setAccessToken('mock-token');
    routes = {
      [BEGIN]: () => jsonResponse(200, STARTED),
      [FINISH]: () => jsonResponse(200, { message: 'ok' }),
    };
    installStepUpApi(mockApiFetch, {
      read: () => readOffers(['webauthn']),
      route: (path) => {
        const reply = routes[path];
        if (!reply) throw new Error(`Unexpected request to ${path}`);
        return reply();
      },
    });
  });
  afterEach(() => {
    confirmation.stopped = null;
    vi.useRealTimers();
  });

  describe('without a passkey or security key', () => {
    it('replaces the app with the password and the current code', async () => {
      await openEnroll();
      expect(bodiesTo(mockApiFetch, BEGIN)).toEqual([
        { password: proofOf('fixture-pw'), method: 'totp', code: '123456' },
      ]);
      await waitFor(() => expect(screen.getByText(/^Scan the new QR code/)).toHaveFocus());

      fireEvent.change(screen.getByLabelText('Authenticator name'), {
        target: { value: ' New\t app ' },
      });
      confirm();
      await waitFor(() => expect(onComplete).toHaveBeenCalledOnce());
      expect(bodiesTo(mockApiFetch, FINISH)).toEqual([
        { rotation_id: 'rot-1', code: '654321', authenticator_name: 'New app' },
      ]);
    });

    it('asks for what is missing before it sends anything', () => {
      open();
      click('Verify & Continue');
      expect(screen.getByText('Enter your account password.')).toBeInTheDocument();
      expect(screen.getByLabelText('Account password')).toBeInvalid();
      expect(screen.getByLabelText('Account password')).toHaveFocus();
      typePassword();
      click('Verify & Continue');
      expect(screen.getByText('Enter the 6-digit verification code.')).toBeInTheDocument();
      expect(screen.getByLabelText('Account password')).toBeValid();
      expect(screen.getByLabelText('Digit 1')).toHaveFocus();
      expect(mockApiFetch).not.toHaveBeenCalled();
    });

    it('offers only the methods the account can use', () => {
      const { unmount } = open({
        emailEnabled: true,
        phoneEnabled: true,
        backupCodesRemaining: 3,
      });
      const names = () => screen.queryAllByRole('radio').map((r) => r.parentElement?.textContent);
      expect(names()).toEqual([
        'Current authenticator app',
        'Email code',
        'Phone code',
        'Backup code',
      ]);
      unmount();

      const hardened = open({
        emailEnabled: true,
        phoneEnabled: true,
        emailPhoneHardened: true,
        backupCodesRemaining: undefined,
      });
      expect(names()).toEqual(['Current authenticator app', 'Backup code']);
      hardened.unmount();

      open();
      expect(names()).toEqual([]);
    });

    it('accepts the password and a backup code for a lost app', async () => {
      open({ backupCodesRemaining: 3 });
      choose('Backup code');
      typePassword();
      const field = screen.getByRole('textbox', { name: 'Backup code' });
      fireEvent.change(field, { target: { value: 'abcd' } });
      click('Verify & Continue');
      expect(screen.getByText('Enter one of your 8-character backup codes.')).toBeInTheDocument();
      expect(mockApiFetch).not.toHaveBeenCalled();

      fireEvent.change(field, { target: { value: 'abcd-1234' } });
      click('Verify & Continue');
      expect(await screen.findByTestId('totp-setup-key')).toBeInTheDocument();
      expect(bodiesTo(mockApiFetch, BEGIN)).toEqual([
        { password: proofOf('fixture-pw'), method: 'backup_code', code: 'ABCD1234' },
      ]);
      expect(onStatusStale, 'one backup code fewer').toHaveBeenCalledOnce();
    });

    it('says a backup code may be used up when no answer arrives', async () => {
      routes[BEGIN] = () => Promise.reject(new TypeError('Failed to fetch'));
      open({ backupCodesRemaining: 3 });
      choose('Backup code');
      typePassword();
      fireEvent.change(screen.getByRole('textbox', { name: 'Backup code' }), {
        target: { value: 'abcd1234' },
      });
      click('Verify & Continue');
      expect(await screen.findByText(/That backup code may be used up/)).toBeInTheDocument();
      expect(onStatusStale).toHaveBeenCalledOnce();
    });

    it('says why nothing was sent and keeps the backup code usable', async () => {
      confirmation.stopped = 'Sign in again.';
      open({ backupCodesRemaining: 3 });
      choose('Backup code');
      typePassword();
      fireEvent.change(screen.getByRole('textbox', { name: 'Backup code' }), {
        target: { value: 'abcd1234' },
      });
      click('Verify & Continue');
      expect(await screen.findByText('Sign in again.')).toBeInTheDocument();
      expect(mockApiFetch).not.toHaveBeenCalled();
      expect(onStatusStale).not.toHaveBeenCalled();
    });

    it('keeps focus in the code while a request runs', async () => {
      const answer = deferred<Response>();
      routes[BEGIN] = () => answer.promise;
      open();
      typePassword();
      typeCode();
      screen.getByLabelText('Digit 6').focus();
      click('Verify & Continue');
      expect(screen.getByRole('button', { name: 'Starting…' })).toBeInTheDocument();
      fireEvent.change(screen.getByLabelText('Digit 6'), { target: { value: '9' } });
      fireEvent.paste(screen.getByLabelText('Digit 1'), {
        clipboardData: { getData: () => '999999' },
      });
      expect(screen.getByLabelText('Digit 6')).toHaveFocus();
      expect(screen.getByLabelText('Digit 6')).toHaveValue('6');
      await act(async () => answer.resolve(jsonResponse(200, STARTED)));
    });

    it('sends an email code and pairs it with that send', async () => {
      routes[SEND] = () => jsonResponse(200, { challenge_id: 'ch-1' });
      open({ emailEnabled: true });
      choose('Email code');
      typePassword();
      click('Verify & Continue');
      expect(screen.getByText('Send a verification code first.')).toBeInTheDocument();

      click('Send verification code');
      expect(
        await screen.findByText('A verification code was sent to your email address.')
      ).toBeInTheDocument();
      expect(bodiesTo(mockApiFetch, SEND)).toEqual([
        { password: proofOf('fixture-pw'), method: 'email' },
      ]);
      typeCode();
      click('Verify & Continue');
      expect(await screen.findByTestId('totp-setup-key')).toBeInTheDocument();
      expect(bodiesTo(mockApiFetch, BEGIN)).toEqual([
        { password: proofOf('fixture-pw'), method: 'email', code: '123456', challenge_id: 'ch-1' },
      ]);
    });

    it.each<[string, Reply]>([
      ['no answer arrives', () => Promise.reject(new TypeError('Failed to fetch'))],
      ['the server fails', () => jsonResponse(503, { error: 'Not sent.' })],
    ])('asks for a new email code when a resend fails because %s', async (_why, reply) => {
      routes[SEND] = () => jsonResponse(200, { challenge_id: 'ch-1' });
      open({ emailEnabled: true });
      choose('Email code');
      typePassword();
      click('Send verification code');
      await screen.findByText('A verification code was sent to your email address.');
      routes[SEND] = reply;
      click('Send verification code');
      await screen.findByRole('alert');
      typeCode();
      click('Verify & Continue');
      expect(screen.getByText('Send a verification code first.')).toBeInTheDocument();
      expect(bodiesTo(mockApiFetch, BEGIN)).toEqual([]);
    });

    it('reads the account again when a code may no longer be sent', async () => {
      routes[SEND] = () => jsonResponse(409, { error: 'Verify with a passkey.' });
      open({ emailEnabled: true });
      choose('Email code');
      typePassword();
      click('Send verification code');
      expect(await screen.findByText('Verify with a passkey.')).toBeInTheDocument();
      expect(onStatusStale).toHaveBeenCalledOnce();
    });

    it('drops the sent code when another method is chosen', async () => {
      routes[SEND] = () => jsonResponse(200, { challenge_id: 'ch-1' });
      open({ emailEnabled: true });
      choose('Email code');
      typePassword();
      click('Send verification code');
      await screen.findByText('A verification code was sent to your email address.');
      choose('Current authenticator app');
      beginWithApp();
      await screen.findByTestId('totp-setup-key');
      expect(bodiesTo(mockApiFetch, BEGIN)).toEqual([
        { password: proofOf('fixture-pw'), method: 'totp', code: '123456' },
      ]);
    });

    function servePhoneRoutes(phoneRoutes: ('text' | 'whatsapp')[]) {
      routes[SEND] = () => jsonResponse(200, { challenge_id: 'ch-2' });
      useClientConfigStore.setState({
        serverCapabilities: {
          auth: { phoneMfa: { enabled: true, routes: phoneRoutes } },
        } as unknown as ReturnType<typeof useClientConfigStore.getState>['serverCapabilities'],
      });
    }

    it('names the only delivery method a server offers', async () => {
      servePhoneRoutes(['whatsapp']);
      open({ phoneEnabled: true });
      choose('Phone code');
      expect(screen.queryByText('How should we send your code?')).not.toBeInTheDocument();
      typePassword();
      click('Send verification code');
      expect(
        await screen.findByText('A verification code was sent to your phone.')
      ).toBeInTheDocument();
      expect(bodiesTo(mockApiFetch, SEND)).toEqual([
        { password: proofOf('fixture-pw'), method: 'phone', route: 'whatsapp' },
      ]);
    });

    it('sends the phone code by the chosen delivery method', async () => {
      servePhoneRoutes(['text', 'whatsapp']);
      open({ phoneEnabled: true });
      choose('Phone code');
      choose('WhatsApp');
      typePassword();
      click('Send verification code');
      await screen.findByText('A verification code was sent to your phone.');
      expect(bodiesTo(mockApiFetch, SEND)).toEqual([
        { password: proofOf('fixture-pw'), method: 'phone', route: 'whatsapp' },
      ]);
    });

    it('asks for the password before it sends a code', () => {
      open({ emailEnabled: true });
      choose('Email code');
      click('Send verification code');
      expect(screen.getByText('Enter your account password.')).toBeInTheDocument();
      expect(screen.getByLabelText('Account password')).toHaveFocus();
      expect(mockApiFetch).not.toHaveBeenCalled();
    });

    it.each([
      [403, 'Invalid password', ''],
      [423, 'Too many incorrect passwords. Try again later.', 'fixture-pw'],
      [429, 'Wait before you ask again.', 'fixture-pw'],
    ])('shows a %i refusal to send and keeps the code sent before', async (status, error, left) => {
      routes[SEND] = () => jsonResponse(200, { challenge_id: 'ch-1' });
      open({ emailEnabled: true });
      choose('Email code');
      typePassword();
      click('Send verification code');
      await screen.findByText('A verification code was sent to your email address.');

      routes[SEND] = () => jsonResponse(status, { error });
      click('Send verification code');
      expect(await screen.findByText(error)).toBeInTheDocument();
      expect(screen.getByLabelText('Account password')).toHaveValue(left);
      if (!left) expect(screen.getByLabelText('Account password')).toHaveFocus();

      beginWithApp();
      await screen.findByTestId('totp-setup-key');
      expect(bodiesTo(mockApiFetch, BEGIN)).toEqual([
        { password: proofOf('fixture-pw'), method: 'email', code: '123456', challenge_id: 'ch-1' },
      ]);
    });

    it.each([
      [403, 'Wrong code.', ''],
      [429, 'Too many attempts.', '1'],
    ])('shows a %i refusal and stays on the form', async (status, error, digit) => {
      routes[BEGIN] = () => jsonResponse(status, { error, methods: ['totp'] });
      open();
      beginWithApp();
      expect(await screen.findByText(error)).toBeInTheDocument();
      expect(screen.getByLabelText('Digit 1')).toHaveValue(digit);
      if (!digit) await waitFor(() => expect(screen.getByLabelText('Digit 1')).toHaveFocus());
      expect(screen.getByLabelText('Account password')).toHaveValue('fixture-pw');
      expect(onStatusStale).not.toHaveBeenCalled();
    });

    it.each<[string, Reply, string]>([
      ['no answer arrives', () => Promise.reject(new TypeError('Failed to fetch')), NO_ANSWER],
      [
        'the answer has no key',
        () => jsonResponse(200, { rotation_id: 'rot-1' }),
        'The server sent an incomplete setup key. Try again.',
      ],
    ])('says so when %s', async (_why, reply, message) => {
      routes[BEGIN] = reply;
      open();
      beginWithApp();
      expect(await screen.findByText(message)).toBeInTheDocument();
      expect(screen.queryByTestId('totp-setup-key')).not.toBeInTheDocument();
    });

    it('shows no key to another account that signed in meanwhile', async () => {
      const answer = deferred<Response>();
      routes[BEGIN] = () => answer.promise;
      open();
      beginWithApp();
      await waitFor(() => expect(bodiesTo(mockApiFetch, BEGIN)).toHaveLength(1));
      useAuthStore.getState().setAccessToken('other-account-token');
      await act(async () => answer.resolve(jsonResponse(200, STARTED)));
      expect(screen.getByText(CHANGED)).toBeInTheDocument();
      expect(screen.getByLabelText('Account password')).toHaveValue('');
      expect(screen.getByLabelText('Digit 1')).toHaveValue('');
      expect(screen.queryByTestId('totp-setup-key')).not.toBeInTheDocument();
    });

    it('asks for the key when the server says the account has one', async () => {
      routes[BEGIN] = () => jsonResponse(403, { error: 'Key needed.', methods: ['webauthn'] });
      open();
      beginWithApp();
      expect(
        await screen.findByText(
          'Your account has a passkey or security key. Use it to replace this authenticator app.'
        )
      ).toBeInTheDocument();
      expect(screen.queryByLabelText('Digit 1')).not.toBeInTheDocument();
      expect(onStatusStale).toHaveBeenCalledOnce();
    });
  });

  describe('confirming the new app', () => {
    it('asks for the new code before it sends anything', async () => {
      await openEnroll();
      click('Confirm & Switch');
      expect(
        screen.getByText('Enter the 6-digit code from your new authenticator app.')
      ).toBeInTheDocument();
      expect(bodiesTo(mockApiFetch, FINISH)).toEqual([]);
    });

    it('keeps the new key after a wrong code', async () => {
      routes[FINISH] = () => jsonResponse(403, { error: 'Wrong code.' });
      await openEnroll();
      confirm();
      expect(await screen.findByText('Wrong code.')).toBeInTheDocument();
      expect(screen.getByLabelText('Digit 1')).toHaveValue('');
      await waitFor(() => expect(screen.getByLabelText('Digit 1')).toHaveFocus());
      expect(screen.getByTestId('totp-setup-key')).toBeInTheDocument();
      expect(onStatusStale).not.toHaveBeenCalled();
      expect(onComplete).not.toHaveBeenCalled();
    });

    it.each([400, 409])('starts again when the server ended the setup (%i)', async (status) => {
      routes[FINISH] = () => jsonResponse(status, { error: 'Start rotation again.' });
      await openEnroll();
      confirm();
      expect(await screen.findByText('Start rotation again.')).toBeInTheDocument();
      expect(screen.queryByTestId('totp-setup-key')).not.toBeInTheDocument();
      await waitFor(() => expect(screen.getByLabelText('Account password')).toHaveFocus());
      expect(onStatusStale).toHaveBeenCalledOnce();
      expect(onComplete).not.toHaveBeenCalled();
    });

    it.each<[string, Reply]>([
      ['the answer is lost', () => Promise.reject(new TypeError('Failed to fetch'))],
      ['the server fails', () => jsonResponse(500, { error: 'Not switched.' })],
    ])('says both entries may be needed when %s', async (_why, reply) => {
      routes[FINISH] = reply;
      await openEnroll();
      confirm();
      expect(await screen.findByText(UNCERTAIN)).toBeInTheDocument();
      expect(screen.queryByText('Not switched.')).not.toBeInTheDocument();
      expect(onStatusStale).toHaveBeenCalledOnce();

      // The retry finds the setup gone: the first try may have switched it.
      routes[FINISH] = () => jsonResponse(400, { error: 'Start rotation again.' });
      confirm();
      expect(await screen.findByText(UNCERTAIN_ENDED)).toBeInTheDocument();
      expect(screen.queryByText('Start rotation again.')).not.toBeInTheDocument();
    });

    /** Reaches the new key under fake timers. */
    async function enrollWithTimers() {
      vi.useFakeTimers();
      open();
      beginWithApp();
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(screen.getByTestId('totp-setup-key')).toBeInTheDocument();
    }

    it('removes the new key after ten minutes', async () => {
      await enrollWithTimers();
      act(() => vi.advanceTimersByTime(599_000));
      expect(screen.getByLabelText('Authenticator name')).toBeInTheDocument();
      act(() => vi.advanceTimersByTime(1000));
      expect(
        screen.getByText('This setup key expired. Start again to continue.')
      ).toBeInTheDocument();
      expect(screen.queryByLabelText('Authenticator name')).not.toBeInTheDocument();
    });

    it('does not call an unanswered switch expired', async () => {
      routes[FINISH] = () => jsonResponse(503);
      await enrollWithTimers();
      confirm();
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(screen.getByText(UNCERTAIN)).toBeInTheDocument();
      act(() => vi.advanceTimersByTime(600_000));
      expect(screen.getByText(UNCERTAIN_ENDED)).toBeInTheDocument();
    });

    it('does not call a switch expired while its answer is on the way', async () => {
      routes[FINISH] = () => new Promise<Response>(() => {});
      await enrollWithTimers();
      confirm();
      act(() => vi.advanceTimersByTime(600_000));
      expect(screen.getByText(UNCERTAIN_ENDED)).toBeInTheDocument();
    });

    it('calls the setup expired after a plain refusal', async () => {
      routes[FINISH] = () => jsonResponse(403, { error: 'Wrong code.' });
      await enrollWithTimers();
      confirm();
      await act(async () => vi.advanceTimersByTimeAsync(0));
      act(() => vi.advanceTimersByTime(600_000));
      expect(
        screen.getByText('This setup key expired. Start again to continue.')
      ).toBeInTheDocument();
    });

    it('removes the new key when the account changes', async () => {
      await enrollWithTimers();
      act(() => {
        useAuthStore.getState().setAccessToken('other-account-token');
        vi.advanceTimersByTime(1000);
      });
      expect(screen.getByText(CHANGED)).toBeInTheDocument();
      expect(screen.queryByTestId('totp-setup-key')).not.toBeInTheDocument();
    });
  });

  describe('with a passkey or security key', () => {
    beforeEach(() => {
      routes[KEY_BEGIN] = () =>
        jsonResponse(200, {
          publicKey: { challenge: 'AQID', rpId: 'localhost', allowCredentials: [] },
        });
      routes[KEY_FINISH] = () => jsonResponse(200, { mfa_token: 'inline-token' });
      const bytes = new Uint8Array([1, 2, 3]).buffer;
      Object.defineProperty(navigator, 'credentials', {
        value: {
          get: vi.fn(async () => ({
            id: 'credential-id',
            rawId: bytes,
            type: 'public-key',
            response: {
              authenticatorData: bytes,
              clientDataJSON: bytes,
              signature: bytes,
              userHandle: null,
            },
          })),
        },
        writable: true,
        configurable: true,
      });
    });

    async function verifyWithKey() {
      const primary = screen.getByRole('button', { name: 'Verify & Continue' });
      fireEvent.change(await screen.findByLabelText('Password'), {
        target: { value: 'fixture-pw' },
      });
      await waitFor(() => expect(primary).toHaveAttribute('aria-disabled', 'false'));
      fireEvent.click(primary);
    }

    it('needs the password and that key, and offers nothing weaker', async () => {
      open({ hasWebauthn: true, emailEnabled: true, backupCodesRemaining: 3 });
      expect(screen.queryByRole('radio')).not.toBeInTheDocument();
      await verifyWithKey();
      expect(await screen.findByTestId('totp-setup-key')).toBeInTheDocument();
      expect(bodiesTo(mockApiFetch, KEY_BEGIN)).toEqual([{ purpose: 'mfa_settings.totp_rotate' }]);
      expect(bodiesTo(mockApiFetch, BEGIN)).toEqual([
        { method: 'webauthn', password: proofOf('fixture-pw'), mfa_code: 'inline-token' },
      ]);
    });

    it('says so when the answer has no key', async () => {
      routes[BEGIN] = () => jsonResponse(200, {});
      open({ hasWebauthn: true });
      await verifyWithKey();
      expect(
        await screen.findByText('The server sent an incomplete setup key. Try again.')
      ).toBeInTheDocument();
    });

    it('offers the other methods when the key is gone', async () => {
      installStepUpApi(mockApiFetch, {
        read: () => readOffers(['totp']),
        route: () => jsonResponse(500),
      });
      open({ hasWebauthn: true });
      expect(await screen.findByText(/^Your passkey or security key can’t be used/)).toBeVisible();
      expect(screen.getByLabelText('Digit 1')).toBeInTheDocument();
      expect(onStatusStale).toHaveBeenCalledOnce();
    });

    it('offers the other methods when the server refuses the key', async () => {
      routes[BEGIN] = () =>
        jsonResponse(403, { error: 'Refused.', mfa_required: true, methods: ['totp'] });
      open({ hasWebauthn: true });
      await verifyWithKey();
      expect(await screen.findByText(/^Your passkey or security key can’t be used/)).toBeVisible();
      expect(onStatusStale).toHaveBeenCalledOnce();
    });
  });
});
