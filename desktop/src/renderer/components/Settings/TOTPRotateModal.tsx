import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import Modal from '../ui/Modal';
import TOTPInput from '../Auth/TOTPInput';
import StepUpCredentials, { stepUpActivation } from '../Auth/StepUpCredentials';
import { PhoneRoutePicker } from '../Auth/PhoneDelivery';
import ErrorBanner from './ErrorBanner';
import TOTPSetupKey from './TOTPSetupKey';
import {
  NETWORK_ERROR_TEXT,
  readSetupKey,
  serverText,
  SESSION_CHANGED_TEXT,
  totpRequest,
} from './totpRequest';
import {
  apiRequestContextIsCurrent,
  captureApiRequestContext,
  type ApiRequestContext,
} from '../../services/system/requestContext';
import { useStepUpFactor, type StepUpSubmit } from '../../hooks/auth/useStepUpFactor';
import { usePhoneMfa, type PhoneRoute } from '../../stores/ui/clientConfigStore';
import {
  isStepUpLocked,
  stepUpBanner,
  stepUpPasswordError,
  submitMfaStepUp,
  toStepUpSubmitOutcome,
  type MfaStepUpResult,
} from './mfaStepUp';

type SoleRotateMethod = 'totp' | 'email' | 'phone' | 'backup_code';

interface TOTPRotateModalProps {
  currentName: string;
  hasWebauthn: boolean;
  emailEnabled: boolean;
  phoneEnabled: boolean;
  /** Hardened Mode: an emailed or phoned code alone is not enough. */
  emailPhoneHardened: boolean;
  /** `undefined` when the server did not report a count. */
  backupCodesRemaining?: number;
  /** The server knows something about the factors that this window does not. */
  onStatusStale: () => void;
  onComplete: () => void;
  onClose: () => void;
}

/** The server drops a pending rotation after 10 minutes. */
const ROTATION_LIFETIME_MS = 10 * 60_000;
const BACKUP_CODE_LENGTH = 8;
const DEFAULT_NAME = 'Authenticator App';
const BEGIN_PATH = '/api/v1/mfa/totp/rotate/begin';
const INCOMPLETE_TEXT = 'The server sent an incomplete setup key. Try again.';
const KEY_NEEDED_TEXT =
  'Your account has a passkey or security key. Use it to replace this authenticator app.';
const KEY_NOT_USABLE_TEXT =
  'Your passkey or security key can’t be used for this. Choose another way to confirm.';
const UNCERTAIN_TEXT =
  "We couldn't confirm the switch. Keep both entries in your authenticator app, then try again with a new code.";
const UNCERTAIN_ENDED_TEXT =
  'This setup can’t be continued, and the switch may already be done. Keep both entries in your authenticator app until you know which one works.';

const SOLE_METHOD_LABELS: Record<SoleRotateMethod, string> = {
  totp: 'Current authenticator app',
  email: 'Email code',
  phone: 'Phone code',
  backup_code: 'Backup code',
};

const BACKUP_LOST_TEXT =
  "Couldn't reach the server. That backup code may be used up, so if it is refused, try another one.";
const PASSWORD_MISSING_TEXT = 'Enter your account password.'; // pragma: allowlist secret

interface PendingRotation {
  rotationId: string;
  secret: string;
  otpauthUrl: string;
  name: string;
}

function readRotation(data: unknown, fallbackName: string): PendingRotation | null {
  if (data === null || typeof data !== 'object') return null;
  const fields = data as Record<string, unknown>;
  const key = readSetupKey(fields);
  if (!key || typeof fields.rotation_id !== 'string') return null;
  const name = typeof fields.authenticator_name === 'string' ? fields.authenticator_name : '';
  return { ...key, rotationId: fields.rotation_id, name: name.trim() || fallbackName };
}

interface VerifyFormProps {
  context: ApiRequestContext;
  currentName: string;
  introId: string;
  passwordRef: React.RefObject<HTMLInputElement | null>;
  /** Why the window is showing this form again, or ''. */
  notice: string;
  onBusy: (busy: boolean) => void;
  onStarted: (pending: PendingRotation) => void;
  /** The account needs the other form. */
  onSwitch: (keyRequired: boolean) => void;
  onClose: () => void;
}

/** Password plus a passkey or security key: the only way in for an account that has one. */
const KeyVerifyForm: React.FC<VerifyFormProps> = ({
  context,
  currentName,
  introId,
  passwordRef,
  notice,
  onBusy,
  onStarted,
  onSwitch,
  onClose,
}) => {
  const primaryRef = useRef<HTMLButtonElement>(null);
  const [password, setPassword] = useState('');
  const [result, setResult] = useState<MfaStepUpResult | null>(null);
  const [incomplete, setIncomplete] = useState(false);
  const factor = useStepUpFactor({
    enabled: true,
    purpose: 'mfa_settings.totp_rotate',
    passwordLeg: 'always', // pragma: allowlist secret
    readFailure: 'block',
    allowBackup: false,
    allowedMethods: ['webauthn'],
  });
  // The key can be gone when the window opens, or be refused later.
  const noKey =
    factor.status.kind === 'noUsableMethod' ||
    (factor.status.kind === 'ready' && factor.methods.length === 0);

  useEffect(() => {
    if (noKey) onSwitch(false);
  }, [noKey, onSwitch]);

  const submit: StepUpSubmit = async (mfaCode, runContext) => {
    onBusy(true);
    setIncomplete(false);
    const answer = await submitMfaStepUp(
      BEGIN_PATH,
      'POST',
      { method: 'webauthn' },
      { password, mfaCode },
      { context: runContext }
    );
    onBusy(false);
    if (!apiRequestContextIsCurrent(runContext)) {
      setPassword('');
      return { kind: 'aborted' };
    }
    setResult(answer);
    if (stepUpPasswordError(answer) !== undefined) setPassword('');
    if (answer.kind === 'accepted') {
      const pending = readRotation(answer.data, currentName || DEFAULT_NAME);
      if (!pending) {
        setIncomplete(true);
        return { kind: 'answered' };
      }
      onStarted(pending);
    }
    return toStepUpSubmitOutcome(answer);
  };

  const locked = isStepUpLocked(result);
  const { ariaDisabled, activate } = stepUpActivation(factor, password, submit, {
    capture: context,
  });
  const label = {
    idle: 'Verify & Continue',
    ceremony: 'Waiting for key…',
    submitting: 'Starting…',
  };

  return (
    <div className="mfa-modal-content">
      <p id={introId} className="mfa-modal-description">
        Replace your authenticator app without turning off MFA. Your current app keeps working until
        you verify the new one, and your backup codes are kept.
      </p>
      <p className="mfa-modal-hint">
        Because you have a passkey or security key, confirm with your password and that key.
      </p>
      <StepUpCredentials
        factor={factor}
        password={password}
        onPasswordChange={setPassword}
        primaryRef={primaryRef}
        passwordRef={passwordRef}
        capture={context}
      />
      <ErrorBanner error={incomplete ? INCOMPLETE_TEXT : (stepUpBanner(result) ?? notice)} />
      <div className="mfa-modal-actions">
        <button
          type="button"
          className="btn btn-secondary"
          onClick={onClose}
          disabled={factor.phase === 'submitting'}
        >
          Cancel
        </button>
        <button
          ref={primaryRef}
          type="button"
          className="btn btn-primary"
          aria-disabled={locked || ariaDisabled}
          onClick={() => {
            if (!locked) activate();
          }}
        >
          {label[factor.phase]}
        </button>
      </div>
    </div>
  );
};

interface SoleVerifyFormProps extends VerifyFormProps {
  methods: readonly SoleRotateMethod[];
  onStatusStale: () => void;
}

/** What is wrong with the entered code, or '' when it can be sent. */
function codeProblem(method: SoleRotateMethod, code: string, challengeId: string): string {
  if (method === 'backup_code') {
    return code.length === BACKUP_CODE_LENGTH ? '' : 'Enter one of your 8-character backup codes.';
  }
  if (method !== 'totp' && !challengeId) return 'Send a verification code first.';
  return /^\d{6}$/.test(code) ? '' : 'Enter the 6-digit verification code.';
}

/** Password plus one enabled factor, for an account with no passkey or security key. */
const SoleVerifyForm: React.FC<SoleVerifyFormProps> = ({
  context,
  currentName,
  introId,
  passwordRef,
  notice,
  methods,
  onBusy,
  onStarted,
  onSwitch,
  onStatusStale,
  onClose,
}) => {
  const id = useId();
  const codeRef = useRef<HTMLFieldSetElement>(null);
  const phoneRoutes = usePhoneMfa()?.routes ?? [];
  const [password, setPassword] = useState('');
  const [chosen, setChosen] = useState<SoleRotateMethod>('totp');
  const method = methods.includes(chosen) ? chosen : 'totp';
  const [code, setCode] = useState('');
  // Remounts the digits, which hold their own state, when a code is refused.
  const [codeRound, setCodeRound] = useState(0);
  /** Pairs an email or phone code with the send that produced it. */
  const [challengeId, setChallengeId] = useState('');
  const [sentNotice, setSentNotice] = useState('');
  const [chosenRoute, setChosenRoute] = useState<PhoneRoute | null>(null);
  const [busy, setBusy] = useState<'sending' | 'submitting' | null>(null);
  const [error, setError] = useState(notice);
  const route = chosenRoute ?? phoneRoutes[0];

  const clearCode = () => {
    setCode('');
    setCodeRound((round) => round + 1);
  };
  const run = async (
    kind: 'sending' | 'submitting',
    path: string,
    body: Record<string, unknown>,
    confirmPassword?: string
  ) => {
    setBusy(kind);
    onBusy(true);
    setError('');
    const result = await totpRequest(path, 'POST', body, context, confirmPassword);
    setBusy(null);
    onBusy(false);
    if (result.kind === 'answered') return result;
    if (result.kind === 'stale') {
      setPassword('');
      clearCode();
      setError(SESSION_CHANGED_TEXT);
    } else if (kind === 'submitting' && method === 'backup_code') {
      setError(BACKUP_LOST_TEXT);
      onStatusStale();
    } else {
      setError(NETWORK_ERROR_TEXT);
    }
    return null;
  };

  const sendCode = async () => {
    if (!password) {
      showProblem(PASSWORD_MISSING_TEXT);
      return;
    }
    setSentNotice('');
    const answer = await run(
      'sending',
      '/api/v1/mfa/totp/rotate/send-code',
      { method, ...(method === 'phone' && route && { route }) },
      password
    );
    // An unanswered email send may have replaced the code that was sent before.
    if (method === 'email' && (!answer || answer.status >= 500)) setChallengeId('');
    if (!answer) return;
    if (!answer.ok || typeof answer.data.challenge_id !== 'string') {
      // The account has a key now, or needs both codes together.
      if (answer.status === 409) onStatusStale();
      // Only the password is checked here, so a 403 means it was wrong.
      if (answer.status === 403) {
        setPassword('');
        passwordRef.current?.focus();
      }
      setError(serverText(answer.data, 'Could not send a verification code.'));
      return;
    }
    setChallengeId(answer.data.challenge_id);
    clearCode();
    setSentNotice(
      method === 'email'
        ? 'A verification code was sent to your email address.'
        : 'A verification code was sent to your phone.'
    );
  };

  /** Shows what is missing and moves focus to that field. */
  const showProblem = (problem: string) => {
    setError(problem);
    if (password) codeRef.current?.querySelector('input')?.focus();
    else passwordRef.current?.focus();
  };

  const begin = async () => {
    const cleanCode = code.replace(/[ -]/g, '').toUpperCase();
    const problem = password ? codeProblem(method, cleanCode, challengeId) : PASSWORD_MISSING_TEXT;
    if (problem) {
      showProblem(problem);
      return;
    }
    const answer = await run(
      'submitting',
      BEGIN_PATH,
      { method, code: cleanCode, ...(challengeId && { challenge_id: challengeId }) },
      password
    );
    if (!answer) return;
    if (answer.ok) {
      if (method === 'backup_code') onStatusStale();
      const pending = readRotation(answer.data, currentName || DEFAULT_NAME);
      if (pending) onStarted(pending);
      else setError(INCOMPLETE_TEXT);
      return;
    }
    const required = answer.data.methods;
    if (answer.status === 403 && Array.isArray(required) && required.includes('webauthn')) {
      onSwitch(true);
      return;
    }
    if (answer.status === 403) clearCode();
    setError(serverText(answer.data, 'Could not start. Try again.'));
  };

  return (
    <form
      className="mfa-modal-content"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (busy === null) void begin();
      }}
    >
      <p id={introId} className="mfa-modal-description">
        Your current authenticator app keeps working until you verify the new one, and your backup
        codes are kept.
      </p>
      {methods.length > 1 && (
        <fieldset className="mfa-rotate-method-picker" disabled={busy !== null}>
          <legend>Verification method</legend>
          {methods.map((option) => (
            <label key={option} className="mfa-radio-pill">
              <input
                type="radio"
                name={`${id}-method`}
                checked={method === option}
                onChange={() => {
                  setChosen(option);
                  setChallengeId('');
                  setSentNotice('');
                  setCode('');
                  setCodeRound(0);
                }}
              />
              <span>{SOLE_METHOD_LABELS[option]}</span>
            </label>
          ))}
        </fieldset>
      )}
      {method === 'backup_code' && (
        <p className="mfa-modal-hint">
          Use this if you lost your authenticator app. It uses up the backup code, even if you do
          not finish.
        </p>
      )}
      <output className="mfa-modal-hint">{sentNotice}</output>
      <ErrorBanner error={error} />
      <div className="form-group">
        <label htmlFor={`${id}-password`}>Account password</label>
        <input
          id={`${id}-password`}
          ref={passwordRef}
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="current-password"
          readOnly={busy !== null}
          aria-invalid={error === PASSWORD_MISSING_TEXT}
        />
      </div>
      {method === 'phone' && phoneRoutes.length > 1 && (
        <PhoneRoutePicker
          routes={phoneRoutes}
          value={route ?? null}
          onChange={setChosenRoute}
          disabled={busy !== null}
        />
      )}
      {(method === 'email' || method === 'phone') && (
        <div className="form-group">
          <button
            type="button"
            className="btn btn-sm btn-secondary"
            aria-disabled={busy !== null}
            onClick={() => {
              if (busy === null) void sendCode();
            }}
          >
            {busy === 'sending' ? 'Sending…' : 'Send verification code'}
          </button>
        </div>
      )}
      {method === 'backup_code' ? (
        <div className="form-group">
          <label htmlFor={`${id}-backup`}>Backup code</label>
          <input
            id={`${id}-backup`}
            type="text"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            readOnly={busy !== null}
          />
        </div>
      ) : (
        <fieldset ref={codeRef} className="form-group" aria-labelledby={`${id}-code`}>
          <span id={`${id}-code`} className="mfa-field-label">
            {method === 'totp' ? 'Current 6-digit authenticator code' : `6-digit ${method} code`}
          </span>
          <TOTPInput
            key={`${method}-${codeRound}`}
            onSubmit={setCode}
            onCodeChange={setCode}
            readOnly={busy !== null}
            autoFocus={codeRound > 0}
          />
        </fieldset>
      )}
      <div className="mfa-modal-actions">
        <button
          type="button"
          className="btn btn-secondary"
          onClick={onClose}
          disabled={busy !== null}
        >
          Cancel
        </button>
        <button type="submit" className="btn btn-primary" aria-disabled={busy !== null}>
          {busy === 'submitting' ? 'Starting…' : 'Verify & Continue'}
        </button>
      </div>
    </form>
  );
};

interface EnrollFormProps {
  context: ApiRequestContext;
  pending: PendingRotation;
  introId: string;
  onBusy: (busy: boolean) => void;
  onStatusStale: () => void;
  /** The pending rotation is over without a confirmed switch. */
  onEnded: (reason: string) => void;
  onComplete: () => void;
  onClose: () => void;
}

/** The new key, and the code that proves it was saved. */
const EnrollForm: React.FC<EnrollFormProps> = ({
  context,
  pending,
  introId,
  onBusy,
  onStatusStale,
  onEnded,
  onComplete,
  onClose,
}) => {
  const id = useId();
  const introRef = useRef<HTMLParagraphElement>(null);
  const [name, setName] = useState(pending.name);
  const [code, setCode] = useState('');
  const [codeRound, setCodeRound] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  // An answer was lost: the switch may be done, so nothing may say it is not.
  const uncertainRef = useRef(false);
  const codeRef = useRef<HTMLFieldSetElement>(null);

  useEffect(() => {
    introRef.current?.focus();
  }, []);

  // Read at the moment the setup ends, so an unanswered finish is reported too.
  useEffect(() => {
    const interval = globalThis.setInterval(() => {
      if (!apiRequestContextIsCurrent(context)) onEnded(SESSION_CHANGED_TEXT);
    }, 1000);
    const lifetime = globalThis.setTimeout(() => {
      onEnded(
        uncertainRef.current
          ? UNCERTAIN_ENDED_TEXT
          : 'This setup key expired. Start again to continue.'
      );
    }, ROTATION_LIFETIME_MS);
    return () => {
      globalThis.clearInterval(interval);
      globalThis.clearTimeout(lifetime);
    };
  }, [context, onEnded]);

  const clearCode = () => {
    setCode('');
    setCodeRound((round) => round + 1);
  };

  const finish = async () => {
    if (!code) {
      setError('Enter the 6-digit code from your new authenticator app.');
      codeRef.current?.querySelector('input')?.focus();
      return;
    }
    setSubmitting(true);
    onBusy(true);
    setError('');
    const wasUncertain = uncertainRef.current;
    uncertainRef.current = true;
    const result = await totpRequest(
      '/api/v1/mfa/totp/rotate/finish',
      'POST',
      {
        rotation_id: pending.rotationId,
        code,
        authenticator_name: name.replace(/\p{Cc}/gu, '').trim() || DEFAULT_NAME,
      },
      context
    );
    setSubmitting(false);
    onBusy(false);
    if (result.kind === 'stale') return onEnded(SESSION_CHANGED_TEXT);
    if (result.kind === 'lost' || result.status >= 500) {
      clearCode();
      setError(UNCERTAIN_TEXT);
      return onStatusStale();
    }
    if (result.ok) return onComplete();
    uncertainRef.current = wasUncertain;
    const message = serverText(result.data, 'Could not confirm the new authenticator app.');
    // 400 and 409 end the setup on the server, so only a new start can work.
    if (result.status === 400 || result.status === 409) {
      onStatusStale();
      return onEnded(wasUncertain ? UNCERTAIN_ENDED_TEXT : message);
    }
    if (result.status === 403) clearCode();
    setError(message);
  };

  return (
    <form
      className="mfa-modal-content"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!submitting) void finish();
      }}
    >
      <p id={introId} ref={introRef} tabIndex={-1} className="mfa-modal-description">
        Scan the new QR code or enter the setup key in your authenticator app. Your old
        authenticator keeps working until you confirm a code below.
      </p>
      <TOTPSetupKey
        secret={pending.secret}
        otpauthUrl={pending.otpauthUrl}
        qrLabel="New authenticator QR code"
      />
      <div className="form-group">
        <label htmlFor={`${id}-name`}>Authenticator name</label>
        <input
          id={`${id}-name`}
          type="text"
          maxLength={64}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. Work phone"
          readOnly={submitting}
        />
      </div>
      <fieldset ref={codeRef} className="form-group" aria-labelledby={`${id}-code`}>
        <span id={`${id}-code`} className="mfa-field-label">
          6-digit code from your new authenticator app
        </span>
        <TOTPInput
          key={codeRound}
          onSubmit={setCode}
          onCodeChange={setCode}
          readOnly={submitting}
          autoFocus={codeRound > 0}
        />
      </fieldset>
      <ErrorBanner error={error} />
      <div className="mfa-modal-actions">
        <button type="button" className="btn btn-secondary" onClick={onClose} disabled={submitting}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary" aria-disabled={submitting}>
          {submitting ? 'Confirming…' : 'Confirm & Switch'}
        </button>
      </div>
    </form>
  );
};

export const TOTPRotateModal: React.FC<TOTPRotateModalProps> = ({
  currentName,
  hasWebauthn,
  emailEnabled,
  phoneEnabled,
  emailPhoneHardened,
  backupCodesRemaining,
  onStatusStale,
  onComplete,
  onClose,
}) => {
  const [context] = useState(captureApiRequestContext);
  const introId = useId();
  const passwordRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  // Modal-local only: never persisted to Zustand, localStorage, or logs.
  const [pending, setPending] = useState<PendingRotation | null>(null);
  const [notice, setNotice] = useState('');
  /** The server's answer to which form applies, once it has corrected ours. */
  const [keyOverride, setKeyOverride] = useState<boolean | null>(null);
  const keyRequired = keyOverride ?? hasWebauthn;

  // Moving between the forms removes the control that had focus.
  useEffect(() => {
    if (!pending) passwordRef.current?.focus();
  }, [pending, keyRequired]);

  const switchForm = useCallback(
    (needsKey: boolean) => {
      setKeyOverride(needsKey);
      setNotice(needsKey ? KEY_NEEDED_TEXT : KEY_NOT_USABLE_TEXT);
      onStatusStale();
    },
    [onStatusStale]
  );
  const endPending = useCallback((reason: string) => {
    setPending(null);
    setNotice(reason);
  }, []);

  const codesAllowed = !emailPhoneHardened;
  const methods: SoleRotateMethod[] = ['totp'];
  if (emailEnabled && codesAllowed) methods.push('email');
  if (phoneEnabled && codesAllowed) methods.push('phone');
  if (backupCodesRemaining !== 0) methods.push('backup_code');

  const verifyProps: VerifyFormProps = {
    context,
    currentName,
    introId,
    passwordRef,
    notice,
    onBusy: setBusy,
    onStarted: setPending,
    onSwitch: switchForm,
    onClose,
  };
  const verifyForm = keyRequired ? (
    <KeyVerifyForm {...verifyProps} />
  ) : (
    <SoleVerifyForm {...verifyProps} methods={methods} onStatusStale={onStatusStale} />
  );

  return (
    <Modal
      isOpen
      onClose={onClose}
      title="Rotate Authenticator Token"
      dismissable={!busy}
      initialFocusRef={passwordRef}
      describedById={introId}
    >
      {pending ? (
        <EnrollForm
          context={context}
          pending={pending}
          introId={introId}
          onBusy={setBusy}
          onStatusStale={onStatusStale}
          onEnded={endPending}
          onComplete={onComplete}
          onClose={onClose}
        />
      ) : (
        verifyForm
      )}
    </Modal>
  );
};

export default TOTPRotateModal;
