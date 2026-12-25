import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  DEFAULT_MOBILE_POLICY_URL,
  type PhoneMfaCapability,
  type PhoneRoute,
} from '../../stores/ui/clientConfigStore';
import SafeLink from '../Markdown/SafeLink';
import { usePhoneMfaOwner } from './usePhoneMfaOwner';
import {
  apiRequestContextIsCurrent,
  captureApiRequestContext,
  isAbortError,
  type ApiRequestContext,
} from '../../services/system/requestContext';
import StepUpCredentials, { stepUpActivation } from '../Auth/StepUpCredentials';
import {
  PhoneDisclosure,
  PhoneRetry,
  PhoneRoutePicker,
  phoneConsentText,
  phoneSender,
} from '../Auth/PhoneDelivery';
import { useStepUpFactor, type StepUpSubmit } from '../../hooks/auth/useStepUpFactor';
import ErrorBanner from './ErrorBanner';
import {
  PhoneMfaRequestError,
  disablePhoneMfa,
  getPhoneMfaStatus,
  phoneEnrollmentDecision,
  retryPhoneMfaEnrollment,
  startPhoneMfaEnrollment,
  verifyPhoneMfaEnrollment,
  type PhoneMfaOperation,
  type PhoneMfaStatus,
} from './phoneMfa';

type Stage =
  'status' | 'enroll' | 'enroll-step-up' | 'verify' | 'retry' | 'remove-confirm' | 'remove-step-up';

export interface PhoneMfaSetupProps {
  capability: PhoneMfaCapability;
  hasStandardFactor: boolean;
  emailPhoneHardened?: boolean;
  onChanged: () => void;
  onEnrollmentStatus?: (enabled: boolean | null) => void;
}

function stableError(error: unknown, fallback: string): string {
  if (error instanceof PhoneMfaRequestError) return error.message;
  return fallback;
}

// The form can stay mounted across a cooldown or expiry without another input.
function useDeadlinePassed(deadline: number): boolean {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!Number.isFinite(deadline) || deadline <= now) return;
    const timer = setTimeout(
      () => setNow(Date.now()),
      Math.min(2_147_483_647, Math.max(0, deadline - Date.now()))
    );
    return () => clearTimeout(timer);
  }, [deadline, now]);
  return now >= deadline;
}

function codeIsComplete(code: string): boolean {
  return code.length >= 4 && code.length <= 10;
}

function enrollmentCodesReady(
  operation: PhoneMfaOperation,
  phoneCode: string,
  emailCode: string
): boolean {
  if (operation.emailDeliveryUnconfirmed || !codeIsComplete(phoneCode)) return false;
  return !operation.requiresEmailCode || codeIsComplete(emailCode);
}

interface PendingEnrollment {
  operation: PhoneMfaOperation;
  context: ApiRequestContext;
  // Detect a change between adding a first phone and replacing one.
  originalMask: string;
}

const PhoneMfaSetupInner: React.FC<PhoneMfaSetupProps> = ({
  capability,
  hasStandardFactor,
  emailPhoneHardened,
  onEnrollmentStatus,
  onChanged,
}) => {
  const [stage, setStage] = useState<Stage>('status');
  const [status, setStatus] = useState<PhoneMfaStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(hasStandardFactor);
  const [phone, setPhone] = useState('');
  const [route, setRoute] = useState<PhoneRoute | null>(null);
  const [consented, setConsented] = useState(false);
  const [pending, setPending] = useState<PendingEnrollment | null>(null);
  const operation = pending?.operation;
  const operationContext = pending?.context;
  const decision = phoneEnrollmentDecision(capability, status);
  const canEnroll = decision === 'allowed' || decision === 'legacy';
  const [retryBlockedUntil, setRetryBlockedUntil] = useState(0);
  const [verifyBlockedUntil, setVerifyBlockedUntil] = useState(0);
  const canVerify = useDeadlinePassed(verifyBlockedUntil);
  const [phoneCode, setPhoneCode] = useState('');
  const [emailCode, setEmailCode] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [requestPhase, setRequestPhase] = useState<'idle' | 'checking' | 'sent'>('idle');
  const requesting = requestPhase !== 'idle';
  const phoneCodeRef = useRef<HTMLInputElement>(null);
  const enrollmentPrimaryRef = useRef<HTMLButtonElement>(null);
  const disablePrimaryRef = useRef<HTMLButtonElement>(null);
  const cancelRemovalRef = useRef<HTMLButtonElement>(null);
  const removeButtonRef = useRef<HTMLButtonElement>(null);
  const generationRef = useRef(0);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const restoreFocusRef = useRef(false);
  const sectionRef = useRef<HTMLDivElement>(null);

  const current = useCallback(
    (generation: number, context: ApiRequestContext) =>
      generation === generationRef.current && apiRequestContextIsCurrent(context),
    []
  );

  const enrollmentFactor = useStepUpFactor({
    enabled: stage === 'enroll-step-up',
    purpose: 'mfa_settings.phone_enrollment',
    passwordLeg: 'always', // pragma: allowlist secret
    readFailure: 'passwordOnly',
    allowBackup: true,
  });
  const disableFactor = useStepUpFactor({
    enabled: stage === 'remove-step-up',
    purpose: 'mfa_settings.phone_disable',
    passwordLeg: 'always', // pragma: allowlist secret
    readFailure: 'passwordOnly',
    allowBackup: true,
  });

  const resetEnrollment = useCallback((keepReceipt = false): void => {
    restoreFocusRef.current = sectionRef.current?.contains(document.activeElement) ?? false;
    generationRef.current += 1;
    setPhone('');
    setRoute(null);
    setConsented(false);
    if (!keepReceipt) {
      setPending(null);
      setRetryBlockedUntil(0);
      setVerifyBlockedUntil(0);
    }
    setPhoneCode('');
    setEmailCode('');
    setPassword('');
    setError('');
    setRequestPhase('idle');
    setStage('status');
  }, []);

  // Never let a status refresh send a code. A manual refresh can only
  // resume the original, unexpired operation at its empty proof form.
  const loadStatus = useCallback(
    async (resume?: PendingEnrollment): Promise<void> => {
      const generation = ++generationRef.current;
      const context = captureApiRequestContext();
      setStatus(null);
      onEnrollmentStatus?.(null);
      setStatusLoading(true);
      setError('');
      try {
        const next = await getPhoneMfaStatus(context);
        if (!current(generation, context)) return;
        setStatus(next);
        onEnrollmentStatus?.(next.enabled);
        if (resume) {
          if (
            next.enrollmentAllowed === true &&
            next.maskedDestination === resume.originalMask &&
            apiRequestContextIsCurrent(resume.context) &&
            Date.now() < resume.operation.expiresAt
          ) {
            setStage('verify');
          } else {
            setPending(null);
            setRetryBlockedUntil(0);
            setVerifyBlockedUntil(0);
          }
        }
      } catch (error_) {
        if (!isAbortError(error_) && current(generation, context)) {
          setError('We couldn’t check phone verification status.');
        }
      } finally {
        if (current(generation, context)) setStatusLoading(false);
      }
    },
    [current, onEnrollmentStatus]
  );

  useLayoutEffect(
    () => () => {
      generationRef.current += 1;
    },
    []
  );
  useEffect(() => {
    if (!hasStandardFactor) return undefined;
    void loadStatus();
    return () => {
      generationRef.current += 1;
      onEnrollmentStatus?.(null);
    };
  }, [hasStandardFactor, loadStatus, onEnrollmentStatus]);

  useEffect(() => {
    if (stage === 'verify') phoneCodeRef.current?.focus();
    if (stage === 'remove-confirm') cancelRemovalRef.current?.focus();
    if (
      stage === 'status' &&
      !statusLoading &&
      restoreFocusRef.current &&
      document.activeElement === document.body
    ) {
      headingRef.current?.focus();
    }
    if (!statusLoading) restoreFocusRef.current = false;
  }, [stage, statusLoading]);

  // A background tab can delay timers. Recheck on return and on each
  // user action. A write sent before expiry may still return a verified
  // factor or a renewed receipt.
  const expireIfDue = useCallback(() => {
    if (!operation || requestPhase === 'sent' || Date.now() < operation.expiresAt) return false;
    resetEnrollment();
    setStatusLoading(false);
    setError('This phone setup request expired. Start again when setup is available.');
    return true;
  }, [operation, requestPhase, resetEnrollment]);

  useEffect(() => {
    if (!operation || requestPhase === 'sent') return;
    const deadline = operation.expiresAt;
    let timer: ReturnType<typeof setTimeout>;
    const scheduleExpiry = () => {
      timer = setTimeout(
        () => {
          if (!expireIfDue()) scheduleExpiry();
        },
        Math.min(2_147_483_647, Math.max(0, deadline - Date.now()))
      );
    };
    scheduleExpiry();
    document.addEventListener('visibilitychange', expireIfDue);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', expireIfDue);
    };
  }, [operation, requestPhase, expireIfDue]);

  // For a policy-aware server the displayed offer may have changed while
  // the user was entering credentials or waiting out a cooldown.
  const checkEnrollment = async (
    generation: number,
    context: ApiRequestContext
  ): Promise<boolean> => {
    if (!current(generation, context) || !status || !canEnroll) return false;
    if (decision === 'legacy') return true;
    let next: PhoneMfaStatus;
    try {
      next = await getPhoneMfaStatus(context);
    } catch {
      if (current(generation, context)) {
        resetEnrollment(true);
        setStatus(null);
        onEnrollmentStatus?.(null);
        setError('We couldn’t check phone verification status.');
      }
      return false;
    }
    if (!current(generation, context)) return false;
    setStatus(next);
    onEnrollmentStatus?.(next.enabled);
    if (
      phoneEnrollmentDecision(capability, next) !== 'allowed' ||
      status.maskedDestination !== next.maskedDestination
    ) {
      resetEnrollment();
      return false;
    }
    return true;
  };

  const chooseRoute = (next: PhoneRoute): void => {
    setRoute(next);
    setConsented(false);
  };

  const startSubmit: StepUpSubmit = async (mfaCode, context) => {
    if (!status || !route || !consented || !phone.trim() || !canEnroll) return { kind: 'answered' };
    const generation = ++generationRef.current;
    setError('');
    try {
      if (!(await checkEnrollment(generation, context)) || !current(generation, context)) {
        return { kind: 'aborted' };
      }
      const next = await startPhoneMfaEnrollment(
        {
          phone,
          route,
          consentVersion: capability.consentVersion,
          password,
          mfaCode,
        },
        context
      );
      if (generation !== generationRef.current || !apiRequestContextIsCurrent(context)) {
        return { kind: 'aborted' };
      }
      setPhone('');
      setPassword('');
      setPending({ operation: next, context, originalMask: status.maskedDestination });
      setPhoneCode('');
      setEmailCode('');
      setStage('verify');
      if (next.emailDeliveryUnconfirmed) {
        setError(
          'The phone code was requested, but we could not confirm email-code delivery. Retry this enrollment to send a fresh email code.'
        );
      }
      return { kind: 'success' };
    } catch (error_) {
      if (
        isAbortError(error_) ||
        generation !== generationRef.current ||
        !apiRequestContextIsCurrent(context)
      ) {
        return { kind: 'aborted' };
      }
      setError(stableError(error_, 'Phone verification could not be started.'));
      return error_ instanceof PhoneMfaRequestError
        ? { kind: 'refusal', refusal: error_.stepUpRefusal }
        : { kind: 'answered' };
    }
  };

  const disableSubmit: StepUpSubmit = async (mfaCode, context) => {
    const generation = ++generationRef.current;
    setError('');
    try {
      await disablePhoneMfa({ password, mfaCode }, context);
      if (generation !== generationRef.current || !apiRequestContextIsCurrent(context)) {
        return { kind: 'aborted' };
      }
      setPassword('');
      resetEnrollment();
      onChanged();
      void loadStatus();
      return { kind: 'success' };
    } catch (error_) {
      if (
        isAbortError(error_) ||
        generation !== generationRef.current ||
        !apiRequestContextIsCurrent(context)
      ) {
        return { kind: 'aborted' };
      }
      setError(stableError(error_, 'Phone verification could not be removed.'));
      return error_ instanceof PhoneMfaRequestError
        ? { kind: 'refusal', refusal: error_.stepUpRefusal }
        : { kind: 'answered' };
    }
  };

  const enrollmentActivation = stepUpActivation(enrollmentFactor, password, startSubmit);
  const disableActivation = stepUpActivation(disableFactor, password, disableSubmit);

  const verify = async (): Promise<void> => {
    if (
      !operation ||
      requesting ||
      expireIfDue() ||
      !enrollmentCodesReady(operation, phoneCode, emailCode)
    )
      return;
    const generation = ++generationRef.current;
    const context = operationContext;
    if (!context || !apiRequestContextIsCurrent(context)) return;
    if (Date.now() < verifyBlockedUntil) return;
    setRequestPhase('checking');
    setError('');
    try {
      if (
        !(await checkEnrollment(generation, context)) ||
        !current(generation, context) ||
        expireIfDue() ||
        Date.now() < verifyBlockedUntil
      )
        return;
      setRequestPhase('sent');
      await verifyPhoneMfaEnrollment(
        {
          enrollmentId: operation.enrollmentId,
          code: phoneCode,
          ...(operation.requiresEmailCode ? { emailCode } : {}),
        },
        context
      );
      if (generation !== generationRef.current || !apiRequestContextIsCurrent(context)) return;
      resetEnrollment();
      onChanged();
      void loadStatus();
    } catch (error_) {
      if (
        !isAbortError(error_) &&
        generation === generationRef.current &&
        apiRequestContextIsCurrent(context)
      ) {
        setError(stableError(error_, 'Phone verification could not be completed.'));
        if (error_ instanceof PhoneMfaRequestError && error_.status === 429) {
          const deadline = error_.retryAt ?? operation.expiresAt;
          setVerifyBlockedUntil((current) => Math.max(current, deadline));
          setError('Too many checks. Wait before verifying again.');
        }
      }
    } finally {
      if (generation === generationRef.current) setRequestPhase('idle');
    }
  };

  const handleRetryError = (error_: unknown, expiresAt: number) => {
    if (error_ instanceof PhoneMfaRequestError && error_.status === 429) {
      const deadline = error_.retryAt ?? expiresAt;
      setRetryBlockedUntil((current) => Math.max(current, deadline));
      setError('Please wait before requesting another code.');
      setStage('verify');
      return;
    }
    setError(stableError(error_, 'Phone verification could not be retried.'));
  };

  const retry = async (): Promise<void> => {
    if (requesting || !operation || !operationContext || !route) return;
    const now = Date.now();
    if (expireIfDue() || now < Math.max(operation.retryAt, retryBlockedUntil)) return;
    if (!apiRequestContextIsCurrent(operationContext)) return;
    const changingRoute = route !== operation.route;
    if (changingRoute && !consented) return;
    const generation = ++generationRef.current;
    const context = operationContext;
    setRequestPhase('checking');
    setError('');
    try {
      if (
        !(await checkEnrollment(generation, context)) ||
        !current(generation, context) ||
        expireIfDue() ||
        Date.now() < Math.max(operation.retryAt, retryBlockedUntil)
      )
        return;
      setRequestPhase('sent');
      const next = await retryPhoneMfaEnrollment(
        {
          enrollmentId: operation.enrollmentId,
          route,
          ...(changingRoute ? { consentVersion: capability.consentVersion } : {}),
        },
        context
      );
      if (generation !== generationRef.current || !apiRequestContextIsCurrent(context)) return;
      setPending({ ...pending, operation: next });
      setRetryBlockedUntil(0);
      setPhoneCode('');
      setEmailCode('');
      setConsented(false);
      setStage('verify');
      if (next.emailDeliveryUnconfirmed) {
        setError(
          'We could not confirm email-code delivery. Retry this enrollment to send a fresh email code.'
        );
      }
    } catch (error_) {
      if (
        !isAbortError(error_) &&
        generation === generationRef.current &&
        apiRequestContextIsCurrent(context)
      ) {
        handleRetryError(error_, operation.expiresAt);
      }
    } finally {
      if (generation === generationRef.current) setRequestPhase('idle');
    }
  };

  function renderPhoneStatus() {
    return (
      <section className="mfa-backup-email-section" aria-labelledby="phone-verification-heading">
        <h4
          ref={headingRef}
          tabIndex={-1}
          id="phone-verification-heading"
          className="mfa-backup-email-label"
        >
          Phone verification
        </h4>
        {status?.enabled && <p className="mfa-backup-email-hint">{status.maskedDestination}</p>}
        {status && !canEnroll && (
          <p className="mfa-backup-email-hint">
            <output>Phone setup is unavailable right now.</output>
          </p>
        )}
        {canEnroll && !status?.enabled && (
          <p className="mfa-backup-email-hint">
            Add a phone for verification using an available delivery method.
          </p>
        )}
        {error && <ErrorBanner error={error} />}
        <div className="mfa-backup-email-actions">
          {canEnroll && (
            <button
              type="button"
              className="btn btn-xs btn-secondary"
              onClick={() => {
                setError('');
                setStage('enroll');
              }}
            >
              {status?.enabled ? 'Change phone number' : 'Set up phone verification'}
            </button>
          )}
          {status?.enabled && status.withdrawalAvailable && (
            <button
              ref={removeButtonRef}
              disabled={emailPhoneHardened}
              aria-describedby={emailPhoneHardened ? 'mfa-hardened-hint' : undefined}
              type="button"
              className="btn btn-xs btn-danger"
              onClick={() => setStage('remove-confirm')}
            >
              Remove phone verification
            </button>
          )}
          {(!status ||
            (decision === 'unavailable' && capability.enrollmentPolicyVersion !== null)) && (
            <button
              type="button"
              className="btn btn-xs btn-secondary"
              onClick={() => {
                restoreFocusRef.current = true;
                void loadStatus(pending ?? undefined);
              }}
            >
              Retry phone status
            </button>
          )}
        </div>
      </section>
    );
  }

  if (!hasStandardFactor) {
    return (
      <section className="mfa-backup-email-section" aria-labelledby="phone-verification-heading">
        <h4 id="phone-verification-heading" className="mfa-backup-email-label">
          Phone verification
        </h4>
        <p className="mfa-backup-email-hint">Enable a Standard or higher MFA method first.</p>
      </section>
    );
  }

  if (statusLoading)
    return (
      <p className="settings-section-description">
        <output>Loading phone verification…</output>
      </p>
    );

  if (stage === 'status') return renderPhoneStatus();

  if (stage === 'remove-confirm') {
    return (
      <dialog
        open
        aria-label="Remove phone verification?"
        className="mfa-action-body phone-remove-confirm"
      >
        <h4>Remove phone verification?</h4>
        <p>Your phone will no longer be available for verification or recovery.</p>
        <div className="mfa-setup-actions">
          <button
            type="button"
            className="btn btn-danger"
            onClick={() => setStage('remove-step-up')}
          >
            Remove phone verification
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            ref={cancelRemovalRef}
            onClick={() => {
              setStage('status');
              requestAnimationFrame(() => removeButtonRef.current?.focus());
            }}
          >
            Cancel
          </button>
        </div>
      </dialog>
    );
  }

  if (stage === 'remove-step-up') {
    return (
      <div ref={sectionRef} className="mfa-setup-wizard">
        <h3>Remove phone verification</h3>
        <StepUpCredentials
          factor={disableFactor}
          password={password}
          onPasswordChange={setPassword}
          primaryRef={disablePrimaryRef}
        />
        <ErrorBanner error={error} />
        <div className="mfa-setup-actions">
          <button
            type="button"
            className="btn btn-danger"
            aria-disabled={disableActivation.ariaDisabled || undefined}
            onClick={disableActivation.activate}
          >
            Remove phone verification
          </button>
          <button type="button" className="btn btn-secondary" onClick={() => resetEnrollment()}>
            Cancel
          </button>
        </div>
      </div>
    );
  }

  if (stage === 'enroll') {
    return (
      <div ref={sectionRef} className="mfa-setup-wizard">
        <h3>Get verification codes on your phone</h3>
        <p>
          You will get a one-time verification code from {phoneSender()} at this number when you
          choose this method to sign in or to recover your account.
        </p>
        <div className="mfa-setup-step">
          <label htmlFor="phone-mfa-number">Phone number</label>
          <p id="phone-mfa-number-hint">
            Include the country code, starting with +. You may also need a code sent to your primary
            email.
          </p>
          <input
            id="phone-mfa-number"
            aria-describedby="phone-mfa-number-hint"
            className="form-input"
            type="tel"
            autoComplete="tel"
            value={phone}
            onChange={(event) => {
              setPhone(event.target.value);
              setConsented(false);
            }}
          />
          <PhoneRoutePicker routes={capability.routes} value={route} onChange={chooseRoute} />
          {route && (
            <label>
              <input
                type="checkbox"
                checked={consented}
                onChange={(event) => setConsented(event.target.checked)}
              />{' '}
              {phoneConsentText(route)} I also accept the{' '}
              <SafeLink href={capability.mobilePolicyUrl ?? DEFAULT_MOBILE_POLICY_URL}>
                Mobile Verification Policy
              </SafeLink>
              .
            </label>
          )}
          <PhoneDisclosure capability={capability} />
          <ErrorBanner error={error} />
          <div className="mfa-setup-actions">
            <button
              type="button"
              className="btn btn-primary"
              disabled={!phone.trim() || !route || !consented}
              onClick={() => {
                setError('');
                setStage('enroll-step-up');
              }}
            >
              Send code
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => resetEnrollment()}>
              Cancel
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (stage === 'enroll-step-up') {
    return (
      <div ref={sectionRef} className="mfa-setup-wizard">
        <h3>Confirm phone verification</h3>
        <p>Confirm it&apos;s you before we send a verification code.</p>
        <StepUpCredentials
          factor={enrollmentFactor}
          password={password}
          onPasswordChange={setPassword}
          primaryRef={enrollmentPrimaryRef}
        />
        <ErrorBanner error={error} />
        <div className="mfa-setup-actions">
          <button
            ref={enrollmentPrimaryRef}
            type="button"
            className="btn btn-primary"
            aria-disabled={enrollmentActivation.ariaDisabled || undefined}
            onClick={enrollmentActivation.activate}
          >
            Send code
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              generationRef.current += 1;
              setError('');
              setPassword('');
              setStage('enroll');
            }}
          >
            Back
          </button>
        </div>
      </div>
    );
  }

  if (stage === 'retry' && operation) {
    const changingRoute = route !== operation.route;
    return (
      <div ref={sectionRef} className="mfa-setup-wizard">
        <h3>Request another code</h3>
        <PhoneRoutePicker
          routes={capability.routes}
          value={route}
          onChange={chooseRoute}
          disabled={requesting}
        />
        {changingRoute && route && (
          <>
            <PhoneDisclosure capability={capability} />
            <label>
              <input
                type="checkbox"
                checked={consented}
                onChange={(event) => setConsented(event.target.checked)}
              />{' '}
              {phoneConsentText(route)} I also accept the{' '}
              <SafeLink href={capability.mobilePolicyUrl ?? DEFAULT_MOBILE_POLICY_URL}>
                Mobile Verification Policy
              </SafeLink>
              .
            </label>
          </>
        )}
        <ErrorBanner error={error} />
        <div className="mfa-setup-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={requesting || !route || (changingRoute && !consented)}
            onClick={() => void retry()}
          >
            Send code
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={requesting}
            onClick={() => setStage('verify')}
          >
            Back
          </button>
        </div>
      </div>
    );
  }

  if (!operation) return null;
  return (
    <div ref={sectionRef} className="mfa-setup-wizard">
      <h3>Verify your phone</h3>
      {operation.maskedDestination && <p>Enter the code sent to {operation.maskedDestination}.</p>}
      {operation.emailDeliveryUnconfirmed && (
        <p>
          <output>
            Your phone code was requested. Request another code to send a fresh email code.
          </output>
        </p>
      )}
      <label htmlFor="phone-mfa-code">Phone verification code</label>
      <input
        id="phone-mfa-code"
        ref={phoneCodeRef}
        className="form-input"
        value={phoneCode}
        onChange={(event) => setPhoneCode(event.target.value)}
        autoComplete="one-time-code"
        maxLength={10}
      />
      {operation.requiresEmailCode && (
        <>
          <label htmlFor="phone-mfa-email-code">Email verification code</label>
          <input
            id="phone-mfa-email-code"
            className="form-input"
            value={emailCode}
            onChange={(event) => setEmailCode(event.target.value)}
            autoComplete="one-time-code"
            maxLength={10}
          />
        </>
      )}
      <ErrorBanner error={error} />
      <PhoneRetry
        retryAt={Math.max(operation.retryAt, retryBlockedUntil)}
        expiresAt={operation.expiresAt}
        disabled={requesting}
        onRetry={() => {
          if (expireIfDue()) return;
          setRoute(operation.route);
          setConsented(false);
          setStage('retry');
        }}
      />
      <div className="mfa-setup-actions">
        <button
          type="button"
          className="btn btn-primary"
          disabled={
            requesting || !canVerify || !enrollmentCodesReady(operation, phoneCode, emailCode)
          }
          onClick={() => void verify()}
        >
          {requesting ? 'Verifying...' : 'Verify phone'}
        </button>
        <button type="button" className="btn btn-secondary" onClick={() => resetEnrollment()}>
          Cancel
        </button>
      </div>
    </div>
  );
};

export default function PhoneMfaSetup(props: Readonly<PhoneMfaSetupProps>) {
  const owner = usePhoneMfaOwner(props.capability, props.hasStandardFactor);
  return <PhoneMfaSetupInner key={owner} {...props} />;
}
