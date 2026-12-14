import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, userEvent, waitFor } from '../../../test-utils';
import { resetAllStores } from '../../../helpers/store-helpers';
import type { PhoneMfaCapability } from '@/renderer/stores/ui/clientConfigStore';

const getPhoneMfaStatus = vi.fn();
const startPhoneMfaEnrollment = vi.fn();
const disablePhoneMfa = vi.fn();
const retryPhoneMfaEnrollment = vi.fn();
const verifyPhoneMfaEnrollment = vi.fn();
vi.mock('@/renderer/components/Settings/phoneMfa', () => ({
  getPhoneMfaStatus: (...args: unknown[]) => getPhoneMfaStatus(...args),
  startPhoneMfaEnrollment: (...args: unknown[]) => startPhoneMfaEnrollment(...args),
  disablePhoneMfa: (...args: unknown[]) => disablePhoneMfa(...args),
  retryPhoneMfaEnrollment: (...args: unknown[]) => retryPhoneMfaEnrollment(...args),
  verifyPhoneMfaEnrollment: (...args: unknown[]) => verifyPhoneMfaEnrollment(...args),
  PhoneMfaRequestError: class PhoneMfaRequestError extends Error {},
}));
vi.mock('@/renderer/services/system/requestContext', () => ({
  captureApiRequestContext: () => ({}),
  apiRequestContextIsCurrent: () => true,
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
const renderSetup = (hasStandardFactor = true) =>
  render(
    <PhoneMfaSetup
      capability={capability}
      hasStandardFactor={hasStandardFactor}
      onChanged={vi.fn()}
    />
  );

describe('PhoneMfaSetup (#390)', () => {
  beforeEach(() => {
    resetAllStores();
    vi.clearAllMocks();
    getPhoneMfaStatus.mockResolvedValue({
      enabled: false,
      maskedDestination: '',
      routes: ['whatsapp', 'text'],
      consentVersion: capability.consentVersion,
      withdrawalAvailable: true,
    });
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
        name: 'I agree to use this number for WhatsApp verification',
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
    await userEvent.setup().click(screen.getByRole('checkbox', { name: /WhatsApp verification/ }));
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
    await userEvent.setup().click(screen.getByRole('checkbox', { name: /WhatsApp verification/ }));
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
    await userEvent.setup().click(screen.getByRole('checkbox', { name: /WhatsApp verification/ }));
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
    expect(screen.getByRole('dialog', { name: 'Remove phone verification?' })).toBeInTheDocument();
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
});
