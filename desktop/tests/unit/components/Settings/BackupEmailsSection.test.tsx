import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import BackupEmailsSection, {
  type BackupEmailItem,
} from '@/renderer/components/Settings/BackupEmailsSection';
import { credentialChangeInFlight } from '@/renderer/services/system/credentialChangeHold';
import { useUserStore } from '@/renderer/stores/auth/userStore';

const mockApiFetch = vi.hoisted(() => vi.fn());
const mockSubmitMfaStepUp = vi.hoisted(() => vi.fn());
const mockKeepSession = vi.hoisted(() => vi.fn());

vi.mock('@/renderer/services/system/apiClient', () => ({
  apiFetch: mockApiFetch,
  ensureMachineId: vi.fn().mockRejectedValue(new Error('IPC torn down')),
}));

vi.mock('@/renderer/utils/auth/adoptContinuation', () => ({
  keepSessionAfterEmailChange: mockKeepSession,
}));

vi.mock('@/renderer/services/system/requestContext', () => ({
  captureApiRequestContext: () => ({ id: 1, serverSelection: { apiBase: 'https://a.test' } }),
  apiRequestContextIsCurrent: () => true,
}));

vi.mock('@/renderer/hooks/auth/useStepUpFactor', () => ({
  useStepUpFactor: () => ({ state: { kind: 'ready' } }),
}));

vi.mock('@/renderer/components/Auth/StepUpCredentials', () => ({
  default: ({
    password,
    onPasswordChange,
  }: {
    password: string;
    onPasswordChange: (v: string) => void;
  }) => (
    <input
      aria-label="Step-up password"
      type="password"
      value={password}
      onChange={(e) => onPasswordChange(e.target.value)}
    />
  ),
  stepUpActivation: (
    _factor: unknown,
    password: string,
    submit: (mfa: string | undefined, ctx: { id: number }) => Promise<unknown>
  ) => ({
    ariaDisabled: !password,
    activate: () => {
      void submit(undefined, { id: 1 });
    },
  }),
}));

vi.mock('@/renderer/components/Settings/mfaStepUp', async () => {
  const actual = (await vi.importActual('@/renderer/components/Settings/mfaStepUp')) as Record<
    string,
    unknown
  >;
  return {
    ...actual,
    submitMfaStepUp: mockSubmitMfaStepUp,
  };
});

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('BackupEmailsSection', () => {
  beforeEach(() => {
    mockApiFetch.mockReset();
    mockSubmitMfaStepUp.mockReset();
    useUserStore.getState().setUser({
      id: 'u1',
      email: 'primary@example.com',
      username: 'alice',
    } as never);
  });

  it('renders pending, waiting, and mature backup emails and hides Add button at 2 verified', async () => {
    const items: BackupEmailItem[] = [
      {
        id: 'b1',
        email: 'pending@example.test',
        verified: false,
        mature: false,
        created_at: '2026-01-01T00:00:00Z',
      },
      {
        id: 'b2',
        email: 'waiting@example.test',
        verified: true,
        mature: false,
        created_at: '2026-01-02T00:00:00Z',
      },
      {
        id: 'b3',
        email: 'mature@example.test',
        verified: true,
        mature: true,
        created_at: '2026-01-03T00:00:00Z',
      },
    ];
    mockApiFetch
      .mockResolvedValueOnce(jsonRes({ backup_emails: items }))
      .mockResolvedValueOnce(jsonRes({ email_target_id: 'b3' }));

    render(<BackupEmailsSection />);

    expect(await screen.findByText(/Pending verification/i)).toBeInTheDocument();
    expect(screen.getByText(/Verified \(waiting period active\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Verified & ready for MFA/i)).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /\+ Add Verified Backup Email/i })
    ).not.toBeInTheDocument();
    expect(screen.getByLabelText(/Email MFA delivery target/i)).toHaveValue('b3');
  });

  it('handles initial load HTTP error and network rejection', async () => {
    mockApiFetch.mockResolvedValueOnce(jsonRes({}, 500)).mockResolvedValueOnce(jsonRes({}));
    const { rerender } = render(<BackupEmailsSection />);
    expect(await screen.findByText(/Could not load backup emails\./i)).toBeInTheDocument();

    mockApiFetch.mockRejectedValueOnce(new Error('network down'));
    rerender(<BackupEmailsSection autoLoad={false} />);
    mockApiFetch.mockRejectedValueOnce(new Error('network down'));
    render(<BackupEmailsSection />);
    expect(await screen.findAllByText(/Could not load backup emails\./i)).not.toHaveLength(0);
  });

  it('adds and verifies a backup email, handles errors and cancels', async () => {
    mockApiFetch
      .mockResolvedValueOnce(jsonRes({ backup_emails: [] }))
      .mockResolvedValueOnce(jsonRes({ email_target_id: null }));
    const onChanged = vi.fn();
    render(<BackupEmailsSection onChanged={onChanged} />);

    expect(await screen.findByText(/No backup email addresses added yet/i)).toBeInTheDocument();

    // Open add form and cancel
    fireEvent.click(screen.getByRole('button', { name: /\+ Add Verified Backup Email/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText(/Backup email address/i)).not.toBeInTheDocument();

    // Open add form and submit
    fireEvent.click(screen.getByRole('button', { name: /\+ Add Verified Backup Email/i }));
    fireEvent.change(screen.getByLabelText(/Backup email address/i), {
      target: { value: 'backup@example.test' },
    });
    fireEvent.change(screen.getByLabelText('Step-up password'), {
      target: { value: 'secret123' },
    });

    mockSubmitMfaStepUp.mockResolvedValueOnce({ kind: 'invalidPassword' });
    fireEvent.click(screen.getByRole('button', { name: 'Send Verification Code' }));
    await waitFor(() => expect(mockSubmitMfaStepUp).toHaveBeenCalledTimes(1));

    fireEvent.change(screen.getByLabelText('Step-up password'), {
      target: { value: 'secret123' },
    });
    mockSubmitMfaStepUp.mockResolvedValueOnce({ kind: 'accepted', data: { id: 'b-new' } });
    mockApiFetch
      .mockResolvedValueOnce(
        jsonRes({
          backup_emails: [
            {
              id: 'b-new',
              email: 'backup@example.test',
              verified: false,
              mature: false,
              created_at: '2026-01-01T00:00:00Z',
            },
          ],
        })
      )
      .mockResolvedValueOnce(jsonRes({ email_target_id: null }));

    fireEvent.click(screen.getByRole('button', { name: 'Send Verification Code' }));
    expect(
      await screen.findByText(/Verification code sent to your backup email\./i)
    ).toBeInTheDocument();

    // Verify failure (400), network error, then success (200)
    fireEvent.change(screen.getByLabelText(/Verification code/i), { target: { value: '123456' } });
    mockApiFetch.mockResolvedValueOnce(jsonRes({ error: 'Wrong code' }, 400));
    fireEvent.click(screen.getByRole('button', { name: 'Verify Backup Email' }));
    expect(await screen.findByText(/Wrong code/i)).toBeInTheDocument();

    mockApiFetch.mockRejectedValueOnce(new Error('offline'));
    fireEvent.click(screen.getByRole('button', { name: 'Verify Backup Email' }));
    expect(await screen.findByText(/Verification failed/i)).toBeInTheDocument();

    mockApiFetch
      .mockResolvedValueOnce(jsonRes({ message: 'ok' }, 200))
      .mockResolvedValueOnce(jsonRes({ backup_emails: [] }))
      .mockResolvedValueOnce(jsonRes({ email_target_id: null }));
    fireEvent.click(screen.getByRole('button', { name: 'Verify Backup Email' }));
    expect(await screen.findByText(/Backup email verified\./i)).toBeInTheDocument();
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it('removes a backup email, updates Email MFA target, and changes primary email', async () => {
    const items: BackupEmailItem[] = [
      {
        id: 'b3',
        email: 'mature@example.test',
        verified: true,
        mature: true,
        created_at: '2026-01-03T00:00:00Z',
      },
    ];
    mockApiFetch
      .mockResolvedValueOnce(jsonRes({ backup_emails: items }))
      .mockResolvedValueOnce(jsonRes({ email_target_id: '' }));
    const onChanged = vi.fn();
    render(<BackupEmailsSection onChanged={onChanged} />);

    await screen.findByText(/Verified & ready for MFA/i);

    // 1. Update Email MFA target
    fireEvent.change(screen.getByLabelText(/Email MFA delivery target/i), {
      target: { value: 'b3' },
    });
    fireEvent.change(screen.getByLabelText('Step-up password'), {
      target: { value: 'secret123' },
    });
    mockSubmitMfaStepUp.mockResolvedValueOnce({ kind: 'accepted', data: {} });
    fireEvent.click(screen.getByRole('button', { name: 'Save Delivery Target' }));
    expect(await screen.findByText(/Email MFA delivery target updated\./i)).toBeInTheDocument();

    // 2. Remove backup email
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    fireEvent.change(screen.getByLabelText('Step-up password'), {
      target: { value: 'secret123' },
    });
    mockSubmitMfaStepUp.mockResolvedValueOnce({ kind: 'accepted', data: {} });
    mockApiFetch
      .mockResolvedValueOnce(jsonRes({ backup_emails: [] }))
      .mockResolvedValueOnce(jsonRes({ email_target_id: null }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Removal' }));
    expect(await screen.findByText(/Backup email removed\./i)).toBeInTheDocument();

    // 3. Change primary email (begin -> confirm error -> confirm network -> confirm success)
    fireEvent.click(screen.getByRole('button', { name: 'Change Primary Email' }));
    fireEvent.change(screen.getByLabelText(/New primary email/i), {
      target: { value: 'new@example.test' },
    });
    fireEvent.change(screen.getByLabelText('Step-up password'), {
      target: { value: 'secret123' },
    });
    mockSubmitMfaStepUp.mockResolvedValueOnce({ kind: 'accepted', data: { change_id: 'chg-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send Verification Code' }));
    expect(
      await screen.findByText(/Verification code sent to your new primary email\./i)
    ).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/6-digit verification code/i), {
      target: { value: '654321' },
    });
    mockApiFetch.mockResolvedValueOnce(jsonRes({ error: 'Invalid code' }, 400));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Primary Email' }));
    expect(await screen.findByText(/Invalid code/i)).toBeInTheDocument();

    mockApiFetch.mockRejectedValueOnce(new Error('offline'));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Primary Email' }));
    expect(await screen.findByText(/Failed to confirm primary email change/i)).toBeInTheDocument();

    mockApiFetch
      .mockResolvedValueOnce(
        jsonRes({
          message: 'Primary email updated',
          access_token: 'new-at',
          refresh_token: 'new-rt',
          session_id: 'new-sid',
        })
      )
      .mockResolvedValueOnce(
        jsonRes({ user: { id: 'u1', email: 'new@example.test', username: 'alice' } }, 200)
      );
    // The new tokens must be stored before the profile refetch goes out.
    const callsBeforeConfirm = mockApiFetch.mock.calls.length;
    let callsWhenStored = -1;
    mockKeepSession.mockImplementationOnce(async () => {
      callsWhenStored = mockApiFetch.mock.calls.length;
      return true;
    });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Primary Email' }));
    expect(await screen.findByText(/Primary email updated\./i)).toBeInTheDocument();
    expect(mockKeepSession).toHaveBeenCalledWith(
      { accessToken: 'new-at', refreshToken: 'new-rt', sessionId: 'new-sid' },
      expect.objectContaining({ id: 1 }),
      'u1'
    );
    expect(callsWhenStored).toBe(callsBeforeConfirm + 1);
    expect(mockApiFetch.mock.calls.length).toBeGreaterThan(callsWhenStored);
    expect(onChanged).toHaveBeenCalled();
  });

  async function openConfirmStep(onChanged?: () => void) {
    mockApiFetch
      .mockResolvedValueOnce(jsonRes({ backup_emails: [] }))
      .mockResolvedValueOnce(jsonRes({ email_target_id: '' }));
    render(<BackupEmailsSection onChanged={onChanged} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Change Primary Email' }));
    fireEvent.change(screen.getByLabelText(/New primary email/i), {
      target: { value: 'new@example.test' },
    });
    fireEvent.change(screen.getByLabelText('Step-up password'), {
      target: { value: 'secret123' },
    });
    mockSubmitMfaStepUp.mockResolvedValueOnce({ kind: 'accepted', data: { change_id: 'chg-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send Verification Code' }));
    fireEvent.change(await screen.findByLabelText(/6-digit verification code/i), {
      target: { value: '654321' },
    });
    mockApiFetch.mockReset();
    mockKeepSession.mockReset();
  }

  it('makes no further request when the session could not be kept', async () => {
    const onChanged = vi.fn();
    await openConfirmStep(onChanged);
    mockApiFetch.mockResolvedValueOnce(jsonRes({ message: 'Primary email updated' }));
    mockKeepSession.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Primary Email' }));
    await waitFor(() =>
      expect(mockKeepSession).toHaveBeenCalledWith(null, expect.anything(), 'u1')
    );
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('loads the profile first when sign-up reaches the confirm step without one', async () => {
    await openConfirmStep();
    useUserStore.setState({ user: null });
    mockApiFetch
      .mockResolvedValueOnce(jsonRes({ user: { id: 'u2', email: 'a@b.test', username: 'bob' } }))
      .mockResolvedValueOnce(jsonRes({ message: 'Primary email updated' }));
    mockKeepSession.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Primary Email' }));
    await waitFor(() =>
      expect(mockKeepSession).toHaveBeenCalledWith(null, expect.anything(), 'u2')
    );
    expect(mockApiFetch.mock.calls.map(([path]) => path)).toEqual([
      '/api/v1/users/me',
      '/api/v1/users/me/email/confirm',
    ]);
  });

  it('shows an error and changes nothing when the profile cannot be loaded', async () => {
    await openConfirmStep();
    useUserStore.setState({ user: null });
    mockApiFetch.mockResolvedValueOnce(jsonRes({ error: 'down' }, 500));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Primary Email' }));
    expect(await screen.findByText(/Failed to confirm primary email change/i)).toBeInTheDocument();
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
  });

  it('sends one confirm request for a double click', async () => {
    await openConfirmStep();
    let respond: (res: Response) => void = () => {};
    mockApiFetch.mockReturnValueOnce(new Promise<Response>((resolve) => (respond = resolve)));
    const confirm = screen.getByRole('button', { name: 'Confirm Primary Email' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(confirm).toBeDisabled();
    await waitFor(() => expect(mockApiFetch).toHaveBeenCalledTimes(1));
    // The server closes the chat socket before it answers a confirmed change.
    expect(credentialChangeInFlight()).toBe(true);
    respond(jsonRes({ error: 'Invalid code' }, 400));
    expect(await screen.findByText(/Invalid code/i)).toBeInTheDocument();
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(confirm).toBeEnabled();
    expect(credentialChangeInFlight()).toBe(false);
  });
});
