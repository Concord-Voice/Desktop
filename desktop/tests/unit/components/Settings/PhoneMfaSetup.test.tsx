import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, userEvent, waitFor } from '../../../test-utils';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import {
  setRuntimeServerBase,
  resetRuntimeServerBase,
} from '@/renderer/services/system/runtimeServerBase';
import { resetAllStores } from '../../../helpers/store-helpers';
import type { PhoneMfaCapability } from '@/renderer/stores/ui/clientConfigStore';

const getPhoneMfaStatus = vi.fn();
const startPhoneMfaEnrollment = vi.fn();
const disablePhoneMfa = vi.fn();
const retryPhoneMfaEnrollment = vi.fn();
const verifyPhoneMfaEnrollment = vi.fn();
let requestContextCurrent = true;
type PhoneApi = typeof import('@/renderer/components/Settings/phoneMfa');
vi.mock('@/renderer/components/Settings/phoneMfa', async (importOriginal) => ({
  ...(await importOriginal<PhoneApi>()),
  getPhoneMfaStatus: (...args: unknown[]) => getPhoneMfaStatus(...args),
  startPhoneMfaEnrollment: (...args: unknown[]) => startPhoneMfaEnrollment(...args),
  disablePhoneMfa: (...args: unknown[]) => disablePhoneMfa(...args),
  retryPhoneMfaEnrollment: (...args: unknown[]) => retryPhoneMfaEnrollment(...args),
  verifyPhoneMfaEnrollment: (...args: unknown[]) => verifyPhoneMfaEnrollment(...args),
}));
vi.mock('@/renderer/services/system/requestContext', () => ({
  captureApiRequestContext: () => ({}),
  apiRequestContextIsCurrent: () => requestContextCurrent,
  isAbortError: () => false,
}));
vi.mock('@/renderer/hooks/auth/useStepUpFactor', () => ({
  useStepUpFactor: () => ({ phase: 'ready' }),
}));
vi.mock('@/renderer/components/Auth/StepUpCredentials', () => ({
  default: ({
    password,
    onPasswordChange,
  }: {
    password: string;
    onPasswordChange: (value: string) => void;
  }) => (
    <label>
      Password
      <input value={password} onChange={(event) => onPasswordChange(event.target.value)} />
    </label>
  ),
  stepUpActivation: (
    _factor: unknown,
    _password: string,
    submit: (code: undefined, context: unknown) => unknown
  ) => ({ ariaDisabled: false, activate: () => submit(undefined, {}) }),
}));
import { PhoneMfaRequestError } from '@/renderer/components/Settings/phoneMfa';
import PhoneMfaSetup from '@/renderer/components/Settings/PhoneMfaSetup';

const capability: PhoneMfaCapability = {
  enabled: true,
  routes: ['whatsapp', 'text'],
  consentVersion: '2026-12-14',
  consentRetentionDays: 30,
  termsUrl: 'https://operator.example/terms',
  privacyUrl: 'https://operator.example/privacy',
  recoverySupported: false,
};
const policyCapability = {
  ...capability,
  enrollmentPolicyVersion: 1 as const,
};
const renderSetup = (hasStandardFactor = true) =>
  render(
    <PhoneMfaSetup
      capability={capability}
      hasStandardFactor={hasStandardFactor}
      onChanged={vi.fn()}
    />
  );

const allowedPolicyStatus = {
  enabled: false,
  enrollmentAllowed: true,
  maskedDestination: '',
  routes: ['whatsapp', 'text'],
  consentVersion: capability.consentVersion,
  withdrawalAvailable: true,
};

const pendingEnrollment = {
  enrollmentId: 'policy-enrollment',
  maskedDestination: '+1 ••• 0123',
  route: 'whatsapp',
  retryAt: Date.now() - 1,
  expiresAt: Date.now() + 60000,
  requiresEmailCode: false,
  emailDeliveryUnconfirmed: false,
};

async function beginVersionOneEnrollment() {
  startPhoneMfaEnrollment.mockResolvedValue(pendingEnrollment);
  await act(async () => {
    render(<PhoneMfaSetup capability={policyCapability} hasStandardFactor onChanged={vi.fn()} />);
  });
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Set up phone verification' }));
  await user.type(screen.getByLabelText('Phone number'), '+15555550123');
  await user.click(screen.getByRole('radio', { name: 'WhatsApp' }));
  await user.click(screen.getByRole('checkbox', { name: /in WhatsApp at this number/ }));
  await user.click(screen.getByRole('button', { name: 'Send code' }));
  await user.click(screen.getByRole('button', { name: 'Send code' }));
  expect(screen.getByLabelText('Phone verification code')).toBeInTheDocument();
  return user;
}

describe('PhoneMfaSetup (#390)', () => {
  beforeEach(() => {
    resetAllStores();
    vi.clearAllMocks();
    requestContextCurrent = true;
    getPhoneMfaStatus.mockResolvedValue({
      enabled: false,
      maskedDestination: '',
      routes: ['whatsapp', 'text'],
      consentVersion: capability.consentVersion,
      withdrawalAvailable: true,
    });
    startPhoneMfaEnrollment.mockReset();
  });
  it('does not read status or offer enrollment before a Standard factor exists', () => {
    renderSetup(false);
    expect(screen.getByText(/enable a Standard or higher MFA method first/i)).toBeInTheDocument();
    expect(getPhoneMfaStatus).not.toHaveBeenCalled();
  });
  it('requires route-specific consent and explicit send before starting enrollment', async () => {
    renderSetup();
    await userEvent
      .setup()
      .click(await screen.findByRole('button', { name: 'Set up phone verification' }));
    await userEvent.setup().type(screen.getByLabelText('Phone number'), '+15555550123');
    await userEvent.setup().click(screen.getByRole('radio', { name: 'WhatsApp' }));
    expect(startPhoneMfaEnrollment).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Send code' })).toBeDisabled();
    await userEvent.setup().click(
      screen.getByRole('checkbox', {
        name: /I agree to receive verification codes from your server operator in WhatsApp/i,
      })
    );
    expect(startPhoneMfaEnrollment).not.toHaveBeenCalled();
  });

  it('submits paired proofs and refreshes after successful verification', async () => {
    startPhoneMfaEnrollment.mockResolvedValue({
      enrollmentId: 'opaque',
      maskedDestination: '+1 ••• 0123',
      route: 'whatsapp',
      retryAt: Date.now() + 1,
      expiresAt: Date.now() + 60000,
      requiresEmailCode: true,
      emailDeliveryUnconfirmed: false,
    });
    verifyPhoneMfaEnrollment.mockResolvedValue(undefined);
    const changed = vi.fn();
    render(<PhoneMfaSetup capability={capability} hasStandardFactor onChanged={changed} />);
    await userEvent
      .setup()
      .click(await screen.findByRole('button', { name: 'Set up phone verification' }));
    await userEvent.setup().type(screen.getByLabelText('Phone number'), '+15555550123');
    await userEvent.setup().click(screen.getByRole('radio', { name: 'WhatsApp' }));
    await userEvent
      .setup()
      .click(screen.getByRole('checkbox', { name: /in WhatsApp at this number/ }));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Send code' }));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Send code' }));
    await screen.findByLabelText('Email verification code');
    await userEvent.setup().type(screen.getByLabelText('Phone verification code'), '1234');
    await userEvent.setup().type(screen.getByLabelText('Email verification code'), '5678');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Verify phone' }));
    await waitFor(() =>
      expect(verifyPhoneMfaEnrollment).toHaveBeenCalledWith(
        { enrollmentId: 'opaque', code: '1234', emailCode: '5678' },
        expect.anything()
      )
    );
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('keeps a structured partial email-delivery failure resumable without displaying its opaque enrollment ID', async () => {
    startPhoneMfaEnrollment.mockResolvedValue({
      enrollmentId: 'opaque-enrollment-id',
      maskedDestination: null,
      route: 'whatsapp',
      retryAt: Date.now() + 30000,
      expiresAt: Date.now() + 120000,
      requiresEmailCode: true,
      emailDeliveryUnconfirmed: true,
    });
    renderSetup();
    await userEvent
      .setup()
      .click(await screen.findByRole('button', { name: 'Set up phone verification' }));
    await userEvent.setup().type(screen.getByLabelText('Phone number'), '+15555550123');
    await userEvent.setup().click(screen.getByRole('radio', { name: 'WhatsApp' }));
    await userEvent
      .setup()
      .click(screen.getByRole('checkbox', { name: /in WhatsApp at this number/ }));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Send code' }));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Send code' }));
    expect(await screen.findByRole('status')).toHaveTextContent(/request another code/i);
    expect(screen.queryByText('opaque-enrollment-id')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Email verification code')).toBeInTheDocument();
  });

  it('ignores a late enrollment result after cancellation', async () => {
    let resolve!: (value: unknown) => void;
    startPhoneMfaEnrollment.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      })
    );
    renderSetup();
    await userEvent
      .setup()
      .click(await screen.findByRole('button', { name: 'Set up phone verification' }));
    await userEvent.setup().type(screen.getByLabelText('Phone number'), '+15555550123');
    await userEvent.setup().click(screen.getByRole('radio', { name: 'WhatsApp' }));
    await userEvent
      .setup()
      .click(screen.getByRole('checkbox', { name: /in WhatsApp at this number/ }));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Send code' }));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Send code' }));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Back' }));
    await act(async () => {
      resolve({
        enrollmentId: 'late',
        maskedDestination: '+1 ••• 0123',
        route: 'whatsapp',
        retryAt: Date.now() + 1000,
        expiresAt: Date.now() + 60000,
        requiresEmailCode: false,
        emailDeliveryUnconfirmed: false,
      });
    });
    expect(screen.getByLabelText('Phone number')).toBeInTheDocument();
    expect(screen.queryByLabelText('Phone verification code')).not.toBeInTheDocument();
  });

  it('confirms cancellation before withdrawing an enrolled phone factor', async () => {
    getPhoneMfaStatus.mockResolvedValue({
      enabled: true,
      maskedDestination: '+1 ••• ••• 0123',
      routes: ['text'],
      consentVersion: capability.consentVersion,
      withdrawalAvailable: true,
    });
    renderSetup();
    await userEvent
      .setup()
      .click(await screen.findByRole('button', { name: 'Remove phone verification' }));
    expect(screen.getByRole('dialog', { name: 'Remove phone verification?' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Cancel' }));
    expect(disablePhoneMfa).not.toHaveBeenCalled();
  });

  it('hides setup after a status failure until Retry phone status succeeds', async () => {
    getPhoneMfaStatus.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({
      enabled: false,
      maskedDestination: '',
      routes: ['text'],
      consentVersion: capability.consentVersion,
      withdrawalAvailable: true,
    });
    renderSetup();
    expect(await screen.findByRole('button', { name: 'Retry phone status' })).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Set up phone verification' })
    ).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry phone status' }));
    expect(
      await screen.findByRole('button', { name: 'Set up phone verification' })
    ).toBeInTheDocument();
  });

  it('keeps an enrolled phone removable while account policy denies replacement', async () => {
    getPhoneMfaStatus.mockResolvedValueOnce({
      enabled: true,
      enrollmentAllowed: false,
      maskedDestination: '+1 ••• 0123',
      routes: ['text'],
      consentVersion: capability.consentVersion,
      withdrawalAvailable: true,
    });
    render(<PhoneMfaSetup capability={policyCapability} hasStandardFactor onChanged={vi.fn()} />);

    expect(await screen.findByText('+1 ••• 0123')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Change phone number' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove phone verification' })).toBeEnabled();
    expect(screen.getByRole('status')).toHaveTextContent(/phone setup is unavailable/i);
  });

  it('checks current eligibility after step-up and does not send when it was revoked', async () => {
    getPhoneMfaStatus
      .mockResolvedValueOnce({
        enabled: false,
        enrollmentAllowed: true,
        maskedDestination: '',
        routes: ['text'],
        consentVersion: capability.consentVersion,
        withdrawalAvailable: true,
      })
      .mockResolvedValueOnce({
        enabled: false,
        enrollmentAllowed: false,
        maskedDestination: '',
        routes: ['text'],
        consentVersion: capability.consentVersion,
        withdrawalAvailable: true,
      });
    render(<PhoneMfaSetup capability={policyCapability} hasStandardFactor onChanged={vi.fn()} />);

    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Set up phone verification' }));
    await user.type(screen.getByLabelText('Phone number'), '+15555550123');
    await user.click(screen.getByRole('radio', { name: 'WhatsApp' }));
    await user.click(screen.getByRole('checkbox', { name: /in WhatsApp at this number/ }));
    await user.click(screen.getByRole('button', { name: 'Send code' }));
    await user.click(screen.getByRole('button', { name: 'Send code' }));

    await waitFor(() => expect(getPhoneMfaStatus).toHaveBeenCalledTimes(2));
    expect(startPhoneMfaEnrollment).not.toHaveBeenCalled();
    expect(await screen.findByText(/phone setup is unavailable/i)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Phone verification' })).toHaveFocus();
  });

  it('allows a first enrollment when version one status has no enrolled routes', async () => {
    getPhoneMfaStatus.mockResolvedValueOnce({
      enabled: false,
      enrollmentAllowed: true,
      maskedDestination: '',
      routes: [],
      consentVersion: capability.consentVersion,
      withdrawalAvailable: true,
    });
    render(<PhoneMfaSetup capability={policyCapability} hasStandardFactor onChanged={vi.fn()} />);

    expect(await screen.findByRole('button', { name: 'Set up phone verification' })).toBeEnabled();
  });

  it('keeps legacy enrollment on the original single status read', async () => {
    startPhoneMfaEnrollment.mockResolvedValue(pendingEnrollment);
    renderSetup();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Set up phone verification' }));
    await user.type(screen.getByLabelText('Phone number'), '+15555550123');
    await user.click(screen.getByRole('radio', { name: 'WhatsApp' }));
    await user.click(screen.getByRole('checkbox', { name: /in WhatsApp at this number/ }));
    await user.click(screen.getByRole('button', { name: 'Send code' }));
    await user.click(screen.getByRole('button', { name: 'Send code' }));

    await screen.findByLabelText('Phone verification code');
    expect(getPhoneMfaStatus).toHaveBeenCalledTimes(1);
    expect(startPhoneMfaEnrollment).toHaveBeenCalledTimes(1);
  });

  it('withholds enrollment when version one status omits the decision', async () => {
    getPhoneMfaStatus.mockResolvedValueOnce({
      enabled: false,
      maskedDestination: '',
      routes: [],
      consentVersion: capability.consentVersion,
      withdrawalAvailable: true,
    });
    render(<PhoneMfaSetup capability={policyCapability} hasStandardFactor onChanged={vi.fn()} />);

    expect(await screen.findByText(/phone setup is unavailable/i)).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Set up phone verification' })
    ).not.toBeInTheDocument();
    expect(startPhoneMfaEnrollment).not.toHaveBeenCalled();
  });

  it('ignores a stale status response and never restores enrollment actions', async () => {
    let resolve!: (status: unknown) => void;
    getPhoneMfaStatus.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      })
    );
    render(<PhoneMfaSetup capability={policyCapability} hasStandardFactor onChanged={vi.fn()} />);

    expect(screen.getByRole('status')).toHaveTextContent(/loading phone verification/i);
    requestContextCurrent = false;
    await act(async () => {
      resolve({
        enabled: false,
        enrollmentAllowed: true,
        maskedDestination: '',
        routes: ['text'],
        consentVersion: capability.consentVersion,
        withdrawalAvailable: true,
      });
    });

    expect(
      screen.queryByRole('button', { name: 'Set up phone verification' })
    ).not.toBeInTheDocument();
    expect(startPhoneMfaEnrollment).not.toHaveBeenCalled();
  });

  it('returns focus to the phone heading after cancelling verification', async () => {
    getPhoneMfaStatus.mockResolvedValue(allowedPolicyStatus);
    const user = await beginVersionOneEnrollment();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('heading', { name: 'Phone verification' })).toHaveFocus();
  });

  it.each(['account', 'server'])('rejects a late preflight after a change of %s', async (owner) => {
    getPhoneMfaStatus.mockResolvedValue(allowedPolicyStatus);
    const user = await beginVersionOneEnrollment();
    let complete!: (status: unknown) => void;
    getPhoneMfaStatus.mockReturnValueOnce(
      new Promise((resolve) => {
        complete = resolve;
      })
    );
    await user.type(screen.getByLabelText('Phone verification code'), '0123');
    await user.click(screen.getByRole('button', { name: 'Verify phone' }));
    expect(getPhoneMfaStatus).toHaveBeenCalledTimes(3);
    getPhoneMfaStatus.mockResolvedValue({ ...allowedPolicyStatus, enrollmentAllowed: false });
    await act(async () => {
      if (owner === 'account') {
        useAuthStore.setState((s) => ({ authGeneration: s.authGeneration + 1 }));
      } else {
        setRuntimeServerBase('https://other.example');
        resetRuntimeServerBase();
      }
    });
    await act(async () => {
      complete(allowedPolicyStatus);
    });
    expect(screen.getByText(/phone setup is unavailable/i)).toBeInTheDocument();
    expect(screen.queryByLabelText('Phone verification code')).not.toBeInTheDocument();
    expect(verifyPhoneMfaEnrollment).not.toHaveBeenCalled();
  });

  it.each(['resume', 'verify'])(
    'clears expired proofs on %s before a delayed timer fires',
    async (action) => {
      getPhoneMfaStatus.mockResolvedValue(allowedPolicyStatus);
      const user = await beginVersionOneEnrollment();
      await user.type(screen.getByLabelText('Phone verification code'), '0123');
      const clock = vi.spyOn(Date, 'now').mockReturnValue(pendingEnrollment.expiresAt);
      try {
        if (action === 'resume') fireEvent(document, new Event('visibilitychange'));
        else fireEvent.click(screen.getByRole('button', { name: 'Verify phone' }));
        expect(screen.getByText(/request expired/i)).toBeInTheDocument();
        expect(screen.queryByLabelText('Phone verification code')).not.toBeInTheDocument();
        expect(getPhoneMfaStatus).toHaveBeenCalledTimes(2);
        expect(verifyPhoneMfaEnrollment).not.toHaveBeenCalled();
      } finally {
        clock.mockRestore();
      }
    }
  );

  it.each(['preflight', 'write'])('handles receipt expiry during a pending %s', async (phase) => {
    getPhoneMfaStatus.mockResolvedValue(allowedPolicyStatus);
    const user = await beginVersionOneEnrollment();
    await user.type(screen.getByLabelText('Phone verification code'), '0123');
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    try {
      let complete!: (status: unknown) => void;
      const pending = new Promise((resolve) => {
        complete = resolve;
      });
      (phase === 'preflight' ? getPhoneMfaStatus : verifyPhoneMfaEnrollment).mockReturnValueOnce(
        pending
      );
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Verify phone' }));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(61000);
      });
      getPhoneMfaStatus.mockResolvedValue({
        ...allowedPolicyStatus,
        enabled: true,
        maskedDestination: '+1 ••• 0123',
      });
      await act(async () => {
        complete(allowedPolicyStatus);
      });
      if (phase === 'preflight') {
        expect(verifyPhoneMfaEnrollment).not.toHaveBeenCalled();
        expect(screen.getByText(/request expired/i)).toBeInTheDocument();
      } else {
        expect(verifyPhoneMfaEnrollment).toHaveBeenCalledTimes(1);
        expect(screen.getByText('+1 ••• 0123')).toBeInTheDocument();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not resend a code when eligibility is revoked before a retry', async () => {
    getPhoneMfaStatus
      .mockResolvedValueOnce(allowedPolicyStatus)
      .mockResolvedValueOnce(allowedPolicyStatus)
      .mockResolvedValueOnce({ ...allowedPolicyStatus, enrollmentAllowed: false });
    const user = await beginVersionOneEnrollment();

    await user.click(screen.getByRole('button', { name: /didn.t receive a code/i }));
    await user.click(screen.getByRole('button', { name: 'Send code' }));

    await waitFor(() => expect(getPhoneMfaStatus).toHaveBeenCalledTimes(3));
    expect(retryPhoneMfaEnrollment).not.toHaveBeenCalled();
    expect(await screen.findByText(/phone setup is unavailable/i)).toBeInTheDocument();
  });

  it('does not verify a code when eligibility is revoked before verification', async () => {
    getPhoneMfaStatus
      .mockResolvedValueOnce(allowedPolicyStatus)
      .mockResolvedValueOnce(allowedPolicyStatus)
      .mockResolvedValueOnce({ ...allowedPolicyStatus, enrollmentAllowed: false });
    const user = await beginVersionOneEnrollment();

    await user.type(screen.getByLabelText('Phone verification code'), '0123');
    await user.click(screen.getByRole('button', { name: 'Verify phone' }));

    await waitFor(() => expect(getPhoneMfaStatus).toHaveBeenCalledTimes(3));
    expect(verifyPhoneMfaEnrollment).not.toHaveBeenCalled();
    expect(await screen.findByText(/phone setup is unavailable/i)).toBeInTheDocument();
  });

  it('keeps a receipt inert after a retry preflight failure until an explicit status retry resumes it', async () => {
    getPhoneMfaStatus
      .mockResolvedValueOnce(allowedPolicyStatus)
      .mockResolvedValueOnce(allowedPolicyStatus)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(allowedPolicyStatus);
    const user = await beginVersionOneEnrollment();

    await user.type(screen.getByLabelText('Phone verification code'), '0123');
    await user.click(screen.getByRole('button', { name: /didn.t receive a code/i }));
    await user.click(screen.getByRole('button', { name: 'Send code' }));

    expect(await screen.findByRole('button', { name: 'Retry phone status' })).toBeInTheDocument();
    expect(retryPhoneMfaEnrollment).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Retry phone status' }));

    expect(await screen.findByLabelText('Phone verification code')).toHaveValue('');
    expect(startPhoneMfaEnrollment).toHaveBeenCalledTimes(1);
    expect(retryPhoneMfaEnrollment).not.toHaveBeenCalled();
  });

  it('completes removal after confirmation and refreshes status', async () => {
    getPhoneMfaStatus
      .mockResolvedValueOnce({
        enabled: true,
        maskedDestination: '+1 ••• 0123',
        routes: ['text'],
        consentVersion: capability.consentVersion,
        withdrawalAvailable: true,
      })
      .mockResolvedValue({
        enabled: false,
        maskedDestination: '',
        routes: ['text'],
        consentVersion: capability.consentVersion,
        withdrawalAvailable: true,
      });
    disablePhoneMfa.mockResolvedValue(undefined);
    const changed = vi.fn();
    render(<PhoneMfaSetup capability={capability} hasStandardFactor onChanged={changed} />);
    await userEvent
      .setup()
      .click(await screen.findByRole('button', { name: 'Remove phone verification' }));
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Remove phone verification' }));
    await userEvent.setup().type(screen.getByLabelText('Password'), 'fixture-password');
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Remove phone verification' }));
    await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  });

  async function enterProofsAndRequestRetry() {
    const enrollment = {
      enrollmentId: 'same-enrollment',
      maskedDestination: '+1 ••• 0123',
      route: 'whatsapp',
      retryAt: Date.now() - 1,
      expiresAt: Date.now() + 60000,
      requiresEmailCode: true,
      emailDeliveryUnconfirmed: false,
    };
    startPhoneMfaEnrollment.mockResolvedValue(enrollment);
    renderSetup();
    await userEvent
      .setup()
      .click(await screen.findByRole('button', { name: 'Set up phone verification' }));
    await userEvent.setup().type(screen.getByLabelText('Phone number'), '+15555550123');
    expect(
      screen.getByText(/one-time verification code from your server operator at this number/)
    ).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('radio', { name: 'WhatsApp' }));
    await userEvent
      .setup()
      .click(screen.getByRole('checkbox', { name: /in WhatsApp at this number/ }));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Send code' }));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Send code' }));
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Phone verification code'), '0123');
    await user.type(screen.getByLabelText('Email verification code'), '4567');
    await user.click(screen.getByRole('button', { name: /didn.t receive a code/i }));
    return enrollment;
  }

  it('keeps existing codes usable when the server throttles a resend', async () => {
    const user = userEvent.setup();
    await enterProofsAndRequestRetry();
    retryPhoneMfaEnrollment.mockRejectedValueOnce(
      new PhoneMfaRequestError('Wait', 429, Date.now() + 30000)
    );
    await user.click(screen.getByRole('button', { name: 'Send code' }));
    expect(await screen.findByRole('timer')).toHaveTextContent(/request another code/i);
    expect(
      screen.queryByRole('button', { name: /didn.t receive a code/i })
    ).not.toBeInTheDocument();
    expect(screen.getByLabelText('Phone verification code')).toHaveValue('0123');
    expect(screen.getByLabelText('Email verification code')).toHaveValue('4567');
    expect(screen.getByRole('button', { name: 'Verify phone' })).toBeEnabled();
    expect(startPhoneMfaEnrollment).toHaveBeenCalledTimes(1);
    expect(retryPhoneMfaEnrollment).toHaveBeenCalledTimes(1);
  });

  it('shows why the provider refused a resend', async () => {
    await enterProofsAndRequestRetry();
    retryPhoneMfaEnrollment.mockRejectedValueOnce(
      new PhoneMfaRequestError('That delivery method isn’t available right now.', 422)
    );
    await userEvent.setup().click(screen.getByRole('button', { name: 'Send code' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/isn’t available right now/);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByLabelText('Phone verification code')).toHaveValue('0123');
  });

  it('requires renewed consent for a changed-route retry and keeps the enrollment identity', async () => {
    const enrollment = await enterProofsAndRequestRetry();
    retryPhoneMfaEnrollment.mockResolvedValue({
      ...enrollment,
      route: 'text',
      retryAt: Date.now() + 30000,
    });
    await userEvent
      .setup()
      .click(screen.getByRole('radio', { name: 'Text message (RCS when available)' }));
    expect(screen.getByRole('button', { name: 'Send code' })).toBeDisabled();
    await userEvent
      .setup()
      .click(screen.getByRole('checkbox', { name: /verification codes by text message from/ }));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Send code' }));
    await waitFor(() =>
      expect(retryPhoneMfaEnrollment).toHaveBeenCalledWith(
        {
          enrollmentId: 'same-enrollment',
          route: 'text',
          consentVersion: capability.consentVersion,
        },
        expect.anything()
      )
    );
    expect(retryPhoneMfaEnrollment.mock.calls[0][1]).toBe(startPhoneMfaEnrollment.mock.calls[0][1]);
    expect(screen.getByLabelText('Phone verification code')).toHaveValue('');
    expect(screen.getByLabelText('Email verification code')).toHaveValue('');
  });
});
