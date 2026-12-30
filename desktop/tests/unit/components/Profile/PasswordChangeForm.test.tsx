import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, userEvent, waitFor, within } from '../../../test-utils';
import { resetAllStores } from '../../../helpers/store-helpers';
import { bodiesTo, installStepUpApi, jsonResponse, readOffers } from '../../../helpers/stepUpApi';

const mockApiFetch = vi.fn();
vi.mock('@/renderer/services/system/apiClient', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiClientModule>()),
  apiFetch: (...args: unknown[]) => mockApiFetch(...args),
}));

import PasswordChangeForm from '@/renderer/components/Profile/PasswordChangeForm';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { useUserStore } from '@/renderer/stores/auth/userStore';

import type * as ApiClientModule from '@/renderer/services/system/apiClient';

// Named fixtures: the pre-commit detect-secrets hook flags credential-shaped keys.
const OLD = 'fixture-old-value';
const NEW = 'fixture-new-value-1A';
const OTP = '314159';
const CODE_LABEL = 'Authenticator app code';
const DIALOG = "Confirm it's you";

const refused = (status: number, body: { error: string; methods?: string[] }) => ({
  success: false,
  error: body.error,
  refused: { status, body },
});
const MFA_REQUIRED = refused(403, { error: 'mfa_required', methods: ['totp'] });

const changePassword = vi.fn();

async function submitForm() {
  await userEvent.type(screen.getByLabelText('Current Password'), OLD);
  await userEvent.type(screen.getByLabelText('New Password'), NEW);
  await userEvent.type(screen.getByLabelText('Confirm New Password'), NEW);
  await userEvent.click(screen.getByRole('button', { name: 'Change Password' }));
}

async function sendCode() {
  await userEvent.type(await screen.findByLabelText(CODE_LABEL), `${OTP}{Enter}`);
}

beforeEach(() => {
  resetAllStores();
  changePassword.mockReset();
  installStepUpApi(mockApiFetch, {
    read: () => readOffers(['totp']),
    route: () => jsonResponse(200),
  });
  useAuthStore.getState().setAccessToken('mock-access');
  useUserStore.setState({ user: { id: 'acct-1' } as never, changePassword });
});

describe('PasswordChangeForm', () => {
  it('changes the password without a dialog when the server asks for no code', async () => {
    changePassword.mockResolvedValue({ success: true });
    render(<PasswordChangeForm />);

    await submitForm();

    expect(await screen.findByText('Password changed successfully!')).toBeInTheDocument();
    expect(changePassword.mock.calls).toEqual([[OLD, NEW]]);
    expect(screen.queryByText(DIALOG)).not.toBeInTheDocument();
  });

  it('asks for a code and sends the same change again with it', async () => {
    changePassword.mockResolvedValueOnce(MFA_REQUIRED).mockImplementationOnce(async () => {
      // A committed change starts a new sign-in lifecycle before it returns.
      const auth = useAuthStore.getState();
      auth.beginAuthLifecycleIfCurrent(auth.authGeneration, 'cont-at', 'cont-sid');
      return { success: true };
    });
    render(<PasswordChangeForm />);

    await submitForm();
    await sendCode();

    expect(await screen.findByText('Password changed successfully!')).toBeInTheDocument();
    expect(changePassword.mock.calls).toEqual([
      [OLD, NEW],
      [OLD, NEW, OTP],
    ]);
    expect(screen.queryByText(DIALOG)).not.toBeInTheDocument();
    expect(screen.getByLabelText('Current Password')).toHaveValue('');
  });

  it('offers the methods of the refusal when the requirements cannot be read', async () => {
    installStepUpApi(mockApiFetch, {
      read: () => jsonResponse(500),
      route: () => jsonResponse(200),
    });
    changePassword.mockResolvedValueOnce(MFA_REQUIRED).mockResolvedValueOnce({ success: true });
    render(<PasswordChangeForm />);

    await submitForm();
    await sendCode();

    expect(await screen.findByText('Password changed successfully!')).toBeInTheDocument();
    expect(changePassword).toHaveBeenLastCalledWith(OLD, NEW, OTP);
  });

  it('keeps the dialog open for a wrong code', async () => {
    changePassword
      .mockResolvedValueOnce(MFA_REQUIRED)
      .mockResolvedValueOnce(refused(403, { error: 'Invalid MFA code' }));
    render(<PasswordChangeForm />);

    await submitForm();
    await sendCode();

    await waitFor(() => expect(changePassword).toHaveBeenCalledTimes(2));
    expect(screen.getByText(DIALOG)).toBeInTheDocument();
    expect(await screen.findByLabelText(CODE_LABEL)).toHaveValue('');
    expect(screen.getByText(/That code didn't work/)).toBeInTheDocument();
  });

  it('shows another refusal in the dialog in the words of the server', async () => {
    changePassword
      .mockResolvedValueOnce(MFA_REQUIRED)
      .mockResolvedValueOnce(refused(409, { error: 'MFA enrollment changed' }));
    render(<PasswordChangeForm />);

    await submitForm();
    await sendCode();

    expect(await screen.findByText('MFA enrollment changed')).toBeInTheDocument();
    expect(screen.getByText(DIALOG)).toBeInTheDocument();
  });

  it('closes the dialog and shows the error on the form when the change stopped elsewhere', async () => {
    changePassword
      .mockResolvedValueOnce(MFA_REQUIRED)
      .mockResolvedValueOnce({ success: false, error: 'Password change was cancelled' });
    render(<PasswordChangeForm />);

    await submitForm();
    await sendCode();

    expect(await screen.findByRole('alert')).toHaveTextContent('Password change was cancelled');
    expect(screen.queryByText(DIALOG)).not.toBeInTheDocument();
  });

  it('asks the security key for this purpose', async () => {
    installStepUpApi(mockApiFetch, {
      read: () => readOffers(['webauthn']),
      route: () => jsonResponse(500),
    });
    changePassword.mockResolvedValueOnce(
      refused(403, { error: 'mfa_required', methods: ['webauthn'] })
    );
    render(<PasswordChangeForm />);

    await submitForm();
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Change Password' }));

    await waitFor(() =>
      expect(bodiesTo(mockApiFetch, '/api/v1/mfa/webauthn/verify-inline/begin')).toEqual([
        { purpose: 'account.password_change' },
      ])
    );
  });

  it('goes back to the form when the dialog is cancelled', async () => {
    changePassword.mockImplementationOnce(async () => {
      // A browser takes the focus off a button that gets disabled; jsdom leaves it there.
      (document.activeElement as HTMLElement).blur();
      return MFA_REQUIRED;
    });
    render(<PasswordChangeForm />);

    await submitForm();
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByText(DIALOG)).not.toBeInTheDocument();
    expect(changePassword).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('New Password')).toHaveValue(NEW);
    await waitFor(() => expect(screen.getByLabelText('Current Password')).toHaveFocus());
  });

  it('does not send the change again after another sign-in', async () => {
    changePassword.mockResolvedValueOnce(MFA_REQUIRED);
    render(<PasswordChangeForm />);

    await submitForm();
    const field = await screen.findByLabelText(CODE_LABEL);
    const auth = useAuthStore.getState();
    act(() => {
      auth.beginAuthLifecycleIfCurrent(auth.authGeneration, 'other-at', 'other-sid');
    });
    await userEvent.type(field, `${OTP}{Enter}`);

    expect(changePassword).toHaveBeenCalledTimes(1);
  });

  it('shows a refusal that is not about a code on the form', async () => {
    changePassword.mockResolvedValue(refused(403, { error: 'Current password is incorrect' }));
    render(<PasswordChangeForm />);

    await submitForm();

    expect(await screen.findByRole('alert')).toHaveTextContent('Current password is incorrect');
    expect(screen.queryByText(DIALOG)).not.toBeInTheDocument();
  });
});
