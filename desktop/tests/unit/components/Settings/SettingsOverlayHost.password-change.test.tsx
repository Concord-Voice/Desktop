/**
 * App.tsx keys Settings on `authGeneration`, and a finished password change
 * starts a new sign-in lifecycle. The form that sent the change is therefore
 * gone before the change ends, and Settings mounts again at its first page.
 */
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { act, render, screen, userEvent, waitFor } from '../../../test-utils';
import { resetAllStores } from '../../../helpers/store-helpers';
import { installStepUpApi, jsonResponse, readOffers } from '../../../helpers/stepUpApi';
import { mockUser } from '../../../mocks/fixtures';

const mockApiFetch = vi.fn();
vi.mock('@/renderer/services/system/apiClient', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiClientModule>()),
  apiFetch: (...args: unknown[]) => mockApiFetch(...args),
}));

import SettingsOverlayHost from '@/renderer/components/Settings/SettingsOverlayHost';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { useUserStore, type PasswordChangeResult } from '@/renderer/stores/auth/userStore';
import { useSettingsNavStore } from '@/renderer/stores/ui/settingsNavStore';
import { useSettingsOverlayStore } from '@/renderer/stores/ui/settingsOverlayStore';

import type * as ApiClientModule from '@/renderer/services/system/apiClient';

// Named fixtures: the pre-commit detect-secrets hook flags credential-shaped keys.
const OLD = 'fixture-old-value';
const NEW = 'fixture-new-value-1A';
const OTP = '314159';
/** Settings renders a whole page here, which is slow on a busy machine. */
const SLOW = { timeout: 10_000 };

const changePassword = vi.fn();
let finish: (result: PasswordChangeResult) => void;

/** The server committed the change: a new lifecycle starts, and the work goes on after it. */
const commit = () =>
  new Promise<PasswordChangeResult>((resolve) => {
    finish = resolve;
    const auth = useAuthStore.getState();
    auth.beginAuthLifecycleIfCurrent(auth.authGeneration, 'cont-at', 'cont-sid');
  });

function KeyedSettings() {
  return <SettingsOverlayHost key={useAuthStore((s) => s.authGeneration)} />;
}

async function submitForm() {
  act(() => {
    useSettingsOverlayStore.getState().openSettings('app');
    useSettingsNavStore.getState().requestFocus('security', 'section-password');
  });
  const current = await screen.findByLabelText('Current Password', {}, SLOW);
  // The link moves the focus a moment later. Typing before that would lose characters.
  await waitFor(() => expect(useSettingsNavStore.getState().focusRequest).toBeNull(), SLOW);
  await userEvent.type(current, OLD);
  await userEvent.type(screen.getByLabelText('New Password'), NEW);
  await userEvent.type(screen.getByLabelText('Confirm New Password'), `${NEW}{Enter}`);
}

async function finishWith(result: PasswordChangeResult) {
  // The first page is open now, without the form.
  await waitFor(() => expect(screen.queryByLabelText('Current Password')).toBeNull(), SLOW);
  await act(async () => finish(result));
}

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

beforeEach(() => {
  resetAllStores();
  changePassword.mockReset();
  installStepUpApi(mockApiFetch, {
    read: () => readOffers(['totp']),
    route: () => jsonResponse(200, { sessions: [], past_sessions: [], identities: [] }),
  });
  useAuthStore.getState().setAccessToken('mock-access');
  useUserStore.setState({ user: mockUser, changePassword });
});

it('goes back to the form and shows that the password changed', async () => {
  changePassword.mockImplementationOnce(commit);
  render(<KeyedSettings />);

  await submitForm();
  await finishWith({ success: true });

  expect(await screen.findByText('Password changed successfully!', {}, SLOW)).toBeInTheDocument();
  expect(screen.getByLabelText('Current Password')).toHaveValue('');
}, 30_000);

it('does the same after a verification code', async () => {
  changePassword
    .mockResolvedValueOnce({
      success: false,
      error: 'mfa_required',
      refused: { status: 403, body: { error: 'mfa_required', methods: ['totp'] } },
    })
    .mockImplementationOnce(commit);
  render(<KeyedSettings />);

  await submitForm();
  await userEvent.type(
    await screen.findByLabelText('Authenticator app code', {}, SLOW),
    `${OTP}{Enter}`
  );
  await finishWith({ success: true });

  expect(await screen.findByText('Password changed successfully!', {}, SLOW)).toBeInTheDocument();
}, 30_000);

it('shows a problem that came after the change', async () => {
  changePassword.mockImplementationOnce(commit);
  render(<KeyedSettings />);

  await submitForm();
  await finishWith({ success: false, error: 'Some settings were not encrypted again' });

  expect(
    await screen.findByText('Some settings were not encrypted again', {}, SLOW)
  ).toBeInTheDocument();
}, 30_000);

it('says that nothing changed when the user left the page before the code was asked for', async () => {
  changePassword.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  render(<KeyedSettings />);

  await submitForm();
  act(() => useSettingsNavStore.getState().requestFocus('about', 'none'));
  await finishWith({
    success: false,
    error: 'mfa_required',
    refused: { status: 403, body: { error: 'mfa_required', methods: ['totp'] } },
  });

  expect(await screen.findByText(/Your password was not changed/, {}, SLOW)).toBeInTheDocument();
  expect(screen.queryByText("Confirm it's you")).not.toBeInTheDocument();
}, 30_000);

it('shows nothing to an account that signed in meanwhile', async () => {
  changePassword.mockImplementationOnce(commit);
  render(<KeyedSettings />);

  await submitForm();
  act(() => useUserStore.setState({ user: { ...mockUser, id: 'someone-else' } }));
  await finishWith({ success: true });

  expect(useUserStore.getState().passwordChangeOutcome).toBeNull();
  expect(useSettingsNavStore.getState().focusRequest).toBeNull();
}, 30_000);
