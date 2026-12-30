import React, { useCallback, useEffect, useRef, useState } from 'react';
import Modal from '../ui/Modal';
import TOTPInput from '../Auth/TOTPInput';
import StepUpCredentials from '../Auth/StepUpCredentials';
import ErrorBanner from './ErrorBanner';
import QRCodeCanvas from './QRCodeCanvas';
import {
  apiFetchInContext,
  apiRequestContextIsCurrent,
  captureApiRequestContext,
  isAbortError,
} from '../../services/system/requestContext';
import { useStepUpFactor, type StepUpSubmitOutcome } from '../../hooks/auth/useStepUpFactor';
import { mapMfaStepUpResponse, toStepUpSubmitOutcome } from './mfaStepUp';

type SoleRotateMethod = 'totp' | 'email' | 'phone' | 'backup_code';

interface TOTPRotateModalProps {
  currentName: string;
  hasWebauthn: boolean;
  emailEnabled: boolean;
  phoneEnabled: boolean;
  /** `undefined` when the server did not report a count. */
  backupCodesRemaining?: number;
  onComplete: () => void;
  onClose: () => void;
}

/** How long the new key stays on screen before it is covered. */
const KEY_VISIBLE_MS = 60_000;
/** The server drops a pending rotation after 10 minutes. */
const ROTATION_LIFETIME_MS = 10 * 60_000;
const BACKUP_CODE_LENGTH = 8;
const DEFAULT_NAME = 'Authenticator App';

interface PendingRotation {
  rotationId: string;
  secret: string;
  qrCodeUrl: string;
}

const SOLE_METHOD_LABELS: Record<SoleRotateMethod, string> = {
  totp: 'Current Authenticator App',
  email: 'Email recovery code',
  phone: 'Phone recovery code',
  backup_code: 'Backup code',
};

function maskSecret(secret: string): string {
  if (secret.length <= 4) return '••••';
  return `${'•'.repeat(Math.min(secret.length - 4, 16))}${secret.slice(-4)}`;
}

export const TOTPRotateModal: React.FC<TOTPRotateModalProps> = ({
  currentName,
  hasWebauthn,
  emailEnabled,
  phoneEnabled,
  backupCodesRemaining,
  onComplete,
  onClose,
}) => {
  const captureRef = useRef(captureApiRequestContext());
  const primaryRef = useRef<HTMLButtonElement>(null);
  const copiedRef = useRef(false);
  const [step, setStep] = useState<'verify' | 'enroll'>('verify');
  const [password, setPassword] = useState('');
  const [soleMethod, setSoleMethod] = useState<SoleRotateMethod>('totp');
  const [verifyCode, setVerifyCode] = useState('');
  const [sendingCode, setSendingCode] = useState(false);
  const [codeSentNotice, setCodeSentNotice] = useState<string | null>(null);

  /** Pairs an email or phone code with the send that produced it. */
  const [challengeId, setChallengeId] = useState('');

  const [pending, setPending] = useState<PendingRotation | null>(null);
  const [authenticatorName, setAuthenticatorName] = useState(currentName || DEFAULT_NAME);
  const [confirmCode, setConfirmCode] = useState('');
  const [keyCovered, setKeyCovered] = useState(false);
  const [showPlainSecret, setShowPlainSecret] = useState(false);
  const [copied, setCopied] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const clearClipboardIfCopied = useCallback(() => {
    if (copiedRef.current) {
      copiedRef.current = false;
      void navigator.clipboard?.writeText('').catch(() => undefined);
    }
  }, []);

  const wipePending = useCallback(
    (reason?: string) => {
      setPending(null);
      setShowPlainSecret(false);
      setCopied(false);
      setPassword('');
      setVerifyCode('');
      setConfirmCode('');
      clearClipboardIfCopied();
      if (reason) {
        setStep('verify');
        setError(reason);
      }
    },
    [clearClipboardIfCopied]
  );

  const handleClose = useCallback(() => {
    wipePending();
    onClose();
  }, [wipePending, onClose]);

  // Losing focus covers the key but keeps the rotation: the user leaves this
  // window to paste the key into an authenticator app, and starting again would
  // cost another backup code or recovery code.
  useEffect(() => {
    if (!pending) return;
    const cover = () => {
      setKeyCovered(true);
      setShowPlainSecret(false);
    };
    const onVisibilityChange = () => {
      if (document.hidden) cover();
    };
    window.addEventListener('blur', cover);
    document.addEventListener('visibilitychange', onVisibilityChange);
    const interval = window.setInterval(() => {
      if (!apiRequestContextIsCurrent(captureRef.current)) {
        wipePending('Your session changed. Please reopen to replace your authenticator.');
      }
    }, 1000);
    const lifetime = window.setTimeout(() => {
      wipePending('This setup key expired. Start again to continue.');
    }, ROTATION_LIFETIME_MS);
    return () => {
      window.removeEventListener('blur', cover);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.clearInterval(interval);
      window.clearTimeout(lifetime);
    };
  }, [pending, wipePending]);

  useEffect(() => {
    if (!pending || keyCovered) return;
    const timeout = window.setTimeout(() => {
      setKeyCovered(true);
      setShowPlainSecret(false);
    }, KEY_VISIBLE_MS);
    return () => window.clearTimeout(timeout);
  }, [pending, keyCovered]);

  useEffect(() => {
    return () => {
      setPending(null);
      setShowPlainSecret(false);
      clearClipboardIfCopied();
    };
  }, [clearClipboardIfCopied]);

  // When a usable WebAuthn credential exists, Option B1 strictly requires
  // Password + WebAuthn inline proof with purpose `mfa_settings.totp_rotate`.
  const webauthnFactor = useStepUpFactor({
    enabled: hasWebauthn && step === 'verify',
    purpose: 'mfa_settings.totp_rotate',
    passwordLeg: 'always', // pragma: allowlist secret
    readFailure: 'block',
    allowBackup: false,
    allowedMethods: ['webauthn'],
  });

  /** Moves to the enroll step, or reports a payload it cannot use. */
  const acceptPending = (data: Record<string, unknown>): boolean => {
    if (
      typeof data.rotation_id !== 'string' ||
      typeof data.secret !== 'string' || // pragma: allowlist secret
      typeof data.otpauth_url !== 'string'
    ) {
      setError('Server returned an incomplete authenticator rotation payload.');
      return false;
    }
    const name = typeof data.authenticator_name === 'string' ? data.authenticator_name.trim() : '';
    setPassword('');
    setVerifyCode('');
    setChallengeId('');
    setCodeSentNotice(null);
    setKeyCovered(false);
    setPending({
      rotationId: data.rotation_id,
      secret: data.secret,
      qrCodeUrl: data.otpauth_url,
    });
    setAuthenticatorName(name || currentName || DEFAULT_NAME);
    setStep('enroll');
    return true;
  };

  const selectMethod = (method: SoleRotateMethod) => {
    setSoleMethod(method);
    setVerifyCode('');
    setChallengeId('');
    setCodeSentNotice(null);
  };

  const handleBeginWithWebAuthn = async (e: React.FormEvent) => {
    e.preventDefault();
    const missing = webauthnFactor.firstMissing(password);
    if (missing) {
      webauthnFactor.announceMissing(missing);
      return;
    }
    setError(null);
    await webauthnFactor.run(async (mfaCode, ctx): Promise<StepUpSubmitOutcome> => {
      try {
        const res = await apiFetchInContext(
          '/api/v1/mfa/totp/rotate/begin',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              password,
              method: 'webauthn',
              mfa_code: mfaCode,
            }),
          },
          ctx
        );
        if (!apiRequestContextIsCurrent(ctx)) {
          return { kind: 'aborted' };
        }
        const mapped = await mapMfaStepUpResponse(res);
        if (mapped.kind === 'accepted') {
          if (!acceptPending((mapped.data ?? {}) as Record<string, unknown>)) {
            return { kind: 'answered' };
          }
          return { kind: 'success' };
        }
        if (
          mapped.kind === 'failed' ||
          mapped.kind === 'unavailable' ||
          mapped.kind === 'inlineFactorRequired'
        ) {
          setError(
            mapped.kind === 'unavailable'
              ? 'MFA service temporarily unavailable.'
              : (mapped.message ?? 'Could not start rotation.')
          );
        }
        return toStepUpSubmitOutcome(mapped);
      } catch (err) {
        if (isAbortError(err)) return { kind: 'aborted' };
        setError('Network error. Please try again.');
        return { kind: 'transport' };
      }
    }, captureRef.current);
  };

  const handleSendRecoveryCode = async () => {
    if (soleMethod !== 'email' && soleMethod !== 'phone') return;
    if (!apiRequestContextIsCurrent(captureRef.current)) {
      setError('Your session changed. Close this dialog and try again.');
      return;
    }
    setSendingCode(true);
    setError(null);
    setCodeSentNotice(null);
    try {
      const res = await apiFetchInContext(
        '/api/v1/mfa/totp/rotate/send-code',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ method: soleMethod }),
        },
        captureRef.current
      );
      if (!apiRequestContextIsCurrent(captureRef.current)) return;
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(typeof data.error === 'string' ? data.error : 'Could not send verification code.');
        return;
      }
      setChallengeId(typeof data.challenge_id === 'string' ? data.challenge_id : '');
      setCodeSentNotice(
        soleMethod === 'email'
          ? 'A verification code was sent to your email address.'
          : 'A verification code was sent to your phone.'
      );
    } catch (err) {
      if (!isAbortError(err)) setError('Network error. Please try again.');
    } finally {
      setSendingCode(false);
    }
  };

  const handleBeginSoleFactor = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanCode = verifyCode.replace(/[ -]/g, '').toUpperCase();
    if (!password) {
      setError('Enter your account password.');
      return;
    }
    if (soleMethod === 'backup_code') {
      if (cleanCode.length !== BACKUP_CODE_LENGTH) {
        setError('Enter one of your 8-character backup codes.');
        return;
      }
    } else if (!/^\d{6}$/.test(cleanCode)) {
      setError('Enter the 6-digit verification code.');
      return;
    } else if (soleMethod !== 'totp' && !challengeId) {
      setError('Send a verification code first.');
      return;
    }
    if (!apiRequestContextIsCurrent(captureRef.current)) {
      setError('Your session changed. Close this dialog and try again.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await apiFetchInContext(
        '/api/v1/mfa/totp/rotate/begin',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            password,
            method: soleMethod,
            code: cleanCode,
            ...(challengeId && { challenge_id: challengeId }),
          }),
        },
        captureRef.current
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(typeof data.error === 'string' ? data.error : 'Could not start rotation.');
        return;
      }
      acceptPending(data as Record<string, unknown>);
    } catch (err) {
      if (!isAbortError(err)) setError('Network error. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleFinishRotation = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanCode = confirmCode.replace(/[ -]/g, '');
    if (!/^\d{6}$/.test(cleanCode)) {
      setError('Enter the 6-digit code from your new authenticator app.');
      return;
    }
    if (!apiRequestContextIsCurrent(captureRef.current)) {
      wipePending();
      setError('Your session changed. Close this dialog and try again.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await apiFetchInContext(
        '/api/v1/mfa/totp/rotate/finish',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            rotation_id: pending?.rotationId,
            code: cleanCode,
            authenticator_name: authenticatorName.trim() || DEFAULT_NAME,
          }),
        },
        captureRef.current
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(
          typeof data.error === 'string'
            ? data.error
            : 'Could not complete authenticator rotation. Your previous authenticator is still active.'
        );
        return;
      }
      wipePending();
      onComplete();
    } catch (err) {
      if (!isAbortError(err)) setError('Network error. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopy = async () => {
    if (!pending) return;
    try {
      await navigator.clipboard.writeText(pending.secret);
      copiedRef.current = true;
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setError('Could not copy setup key to clipboard.');
    }
  };

  const soleMethods: SoleRotateMethod[] = [
    'totp',
    ...(emailEnabled ? (['email'] as const) : []),
    ...(phoneEnabled ? (['phone'] as const) : []),
    ...(backupCodesRemaining === 0 ? [] : (['backup_code'] as const)),
  ];

  return (
    <Modal isOpen={true} onClose={handleClose} title="Rotate Authenticator Token">
      <div className="mfa-modal-content">
        {step === 'verify' && hasWebauthn && (
          <form onSubmit={(e) => void handleBeginWithWebAuthn(e)} className="mfa-modal-form">
            <p className="mfa-modal-description">
              Replace your authenticator app secret without turning off MFA. Your current
              authenticator stays active until you verify the new one, and your backup codes are
              kept.
            </p>
            <p className="mfa-modal-hint">
              Because you have a passkey or security key enrolled, confirm with your password and
              that key to rotate.
            </p>
            {error && <ErrorBanner error={error} />}
            <StepUpCredentials
              factor={webauthnFactor}
              password={password}
              onPasswordChange={setPassword}
              primaryRef={primaryRef}
            />
            <div className="mfa-modal-actions">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={handleClose}
                disabled={webauthnFactor.phase !== 'idle'}
              >
                Cancel
              </button>
              <button
                ref={primaryRef}
                type="submit"
                className="btn btn-primary"
                disabled={webauthnFactor.phase !== 'idle'}
              >
                {webauthnFactor.phase === 'ceremony'
                  ? 'Waiting for key…'
                  : webauthnFactor.phase === 'submitting'
                    ? 'Starting…'
                    : 'Verify & Continue'}
              </button>
            </div>
          </form>
        )}

        {step === 'verify' && !hasWebauthn && (
          <form onSubmit={(e) => void handleBeginSoleFactor(e)} className="mfa-modal-form">
            <p className="mfa-modal-description">
              Your current authenticator stays active until the new one is verified, and your backup
              codes are preserved.
            </p>
            {soleMethods.length > 1 && (
              <div
                className="mfa-rotate-method-picker"
                role="radiogroup"
                aria-label="Verification method"
              >
                {soleMethods.map((method) => (
                  <label key={method} className="mfa-radio-pill">
                    <input
                      type="radio"
                      name="rotate-method"
                      checked={soleMethod === method}
                      disabled={submitting || sendingCode}
                      onChange={() => selectMethod(method)}
                    />
                    <span>{SOLE_METHOD_LABELS[method]}</span>
                  </label>
                ))}
              </div>
            )}
            {soleMethod === 'backup_code' && (
              <p className="mfa-modal-hint">
                Use this if you lost your authenticator app. It uses up the backup code, even if you
                do not finish.
              </p>
            )}
            {codeSentNotice && (
              <div className="mfa-info-banner" role="status">
                {codeSentNotice}
              </div>
            )}
            {error && <ErrorBanner error={error} />}
            <div className="form-group">
              <label htmlFor="totp-rotate-password-sole">Account password</label>
              <input
                id="totp-rotate-password-sole"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                disabled={submitting}
                required
              />
            </div>
            {(soleMethod === 'email' || soleMethod === 'phone') && (
              <div className="form-group">
                <button
                  type="button"
                  className="btn btn-sm btn-secondary"
                  onClick={() => void handleSendRecoveryCode()}
                  disabled={sendingCode || submitting}
                >
                  {sendingCode ? 'Sending…' : 'Send verification code'}
                </button>
              </div>
            )}
            {soleMethod === 'backup_code' ? (
              <div className="form-group">
                <label htmlFor="totp-rotate-backup-code">Backup code</label>
                <input
                  id="totp-rotate-backup-code"
                  type="text"
                  value={verifyCode}
                  onChange={(e) => setVerifyCode(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={submitting}
                />
              </div>
            ) : (
              <div className="form-group" key={soleMethod}>
                <label htmlFor="totp-rotate-verify-code">
                  {soleMethod === 'totp'
                    ? 'Current 6-digit authenticator code'
                    : `6-digit ${soleMethod} recovery code`}
                </label>
                <TOTPInput
                  onSubmit={(c) => setVerifyCode(c)}
                  onCodeChange={setVerifyCode}
                  disabled={submitting}
                  autoFocus={false}
                />
              </div>
            )}
            <div className="mfa-modal-actions">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={handleClose}
                disabled={submitting}
              >
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={submitting}>
                {submitting ? 'Starting…' : 'Verify & Continue'}
              </button>
            </div>
          </form>
        )}

        {step === 'enroll' && pending && (
          <form onSubmit={(e) => void handleFinishRotation(e)} className="mfa-modal-form">
            <p className="mfa-modal-description">
              Scan the new QR code or enter the setup key in your authenticator app. Your old
              authenticator stays active until you confirm a code below.
            </p>
            {keyCovered ? (
              <div className="form-group">
                <p className="mfa-modal-hint">The setup key is hidden for your security.</p>
                <button
                  type="button"
                  className="btn btn-sm btn-secondary"
                  onClick={() => setKeyCovered(false)}
                >
                  Show setup key
                </button>
              </div>
            ) : (
              <>
                <div className="mfa-qr-container">
                  <QRCodeCanvas value={pending.qrCodeUrl} ariaLabel="New authenticator QR code" />
                </div>
                <div className="mfa-secret-row">
                  <code className="mfa-secret-code" data-testid="totp-rotate-secret">
                    {showPlainSecret ? pending.secret : maskSecret(pending.secret)}
                  </code>
                  <button
                    type="button"
                    className="btn btn-sm btn-secondary"
                    onClick={() => setShowPlainSecret((v) => !v)}
                  >
                    {showPlainSecret ? 'Hide' : 'Show'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-secondary"
                    onClick={() => void handleCopy()}
                  >
                    {copied ? 'Copied' : 'Copy'}
                  </button>
                </div>
              </>
            )}
            <div className="form-group">
              <label htmlFor="totp-rotate-name">Authenticator name</label>
              <input
                id="totp-rotate-name"
                type="text"
                maxLength={64}
                value={authenticatorName}
                onChange={(e) => setAuthenticatorName(e.target.value)}
                placeholder="e.g. 1Password, Authy, Google Authenticator"
                disabled={submitting}
              />
            </div>
            <div className="form-group">
              <label htmlFor="totp-rotate-confirm-code">
                Enter the 6-digit code from your new authenticator app
              </label>
              <TOTPInput
                onSubmit={(c) => setConfirmCode(c)}
                onCodeChange={setConfirmCode}
                disabled={submitting}
                autoFocus={false}
              />
            </div>
            {error && <ErrorBanner error={error} />}
            <div className="mfa-modal-actions">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={handleClose}
                disabled={submitting}
              >
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={submitting}>
                {submitting ? 'Confirming…' : 'Confirm & Switch'}
              </button>
            </div>
          </form>
        )}
      </div>
    </Modal>
  );
};

export default TOTPRotateModal;
