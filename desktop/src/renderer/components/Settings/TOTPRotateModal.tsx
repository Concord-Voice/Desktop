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

type SoleRotateMethod = 'totp' | 'email' | 'phone';

interface TOTPRotateModalProps {
  currentName: string;
  hasWebauthn: boolean;
  emailEnabled: boolean;
  phoneEnabled: boolean;
  onComplete: () => void;
  onClose: () => void;
}

const ROTATE_SECRET_DURATION_SECONDS = 60;

interface PendingRotation {
  rotationId: string;
  secret: string;
  qrCodeUrl: string;
  authenticatorName: string;
}

function maskSecret(secret: string): string {
  if (secret.length <= 4) return '••••';
  return `${'•'.repeat(Math.min(secret.length - 4, 16))}${secret.slice(-4)}`;
}

export const TOTPRotateModal: React.FC<TOTPRotateModalProps> = ({
  currentName,
  hasWebauthn,
  emailEnabled,
  phoneEnabled,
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

  const [pending, setPending] = useState<PendingRotation | null>(null);
  const [authenticatorName, setAuthenticatorName] = useState(currentName || 'Authenticator App');
  const [confirmCode, setConfirmCode] = useState('');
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

  useEffect(() => {
    if (!pending) return;
    const onBlur = () =>
      wipePending(
        'Pending setup key hidden because the window lost focus. Restart rotation to continue.'
      );
    const onVisibilityChange = () => {
      if (document.hidden) {
        wipePending(
          'Pending setup key hidden because the window was moved to the background. Restart rotation to continue.'
        );
      }
    };
    window.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', onVisibilityChange);
    const interval = window.setInterval(() => {
      if (!apiRequestContextIsCurrent(captureRef.current)) {
        wipePending('Your session changed. Please reopen to rotate your authenticator.');
      }
    }, 1000);
    const timeout = window.setTimeout(() => {
      wipePending('Pending setup key expired after 60 seconds. Restart rotation to continue.');
    }, ROTATE_SECRET_DURATION_SECONDS * 1000);
    return () => {
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.clearInterval(interval);
      window.clearTimeout(timeout);
    };
  }, [pending, wipePending]);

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
    passwordLeg: 'always',
    readFailure: 'block',
    allowBackup: false,
    allowedMethods: ['webauthn'],
  });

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
          const data = (mapped.data ?? {}) as Record<string, unknown>;
          if (
            typeof data.rotation_id !== 'string' ||
            typeof data.secret !== 'string' ||
            typeof data.otpauth_url !== 'string'
          ) {
            setError('Server returned an incomplete authenticator rotation payload.');
            return { kind: 'answered' };
          }
          setPassword('');
          setPending({
            rotationId: data.rotation_id,
            secret: data.secret,
            qrCodeUrl: data.otpauth_url,
            authenticatorName:
              typeof data.authenticator_name === 'string' && data.authenticator_name.trim()
                ? data.authenticator_name
                : currentName || 'Authenticator App',
          });
          setAuthenticatorName(
            typeof data.authenticator_name === 'string' && data.authenticator_name.trim()
              ? data.authenticator_name
              : currentName || 'Authenticator App'
          );
          setStep('enroll');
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
    if (soleMethod === 'totp') return;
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
    const cleanCode = verifyCode.replace(/[ -]/g, '');
    if (!password) {
      setError('Enter your account password.');
      return;
    }
    if (!/^\d{6}$/.test(cleanCode)) {
      setError('Enter the 6-digit verification code.');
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
          }),
        },
        captureRef.current
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(typeof data.error === 'string' ? data.error : 'Could not start rotation.');
        return;
      }
      if (
        typeof data.rotation_id !== 'string' ||
        typeof data.secret !== 'string' ||
        typeof data.otpauth_url !== 'string'
      ) {
        setError('Server returned an incomplete authenticator rotation payload.');
        return;
      }
      setPassword('');
      setVerifyCode('');
      setPending({
        rotationId: data.rotation_id,
        secret: data.secret,
        qrCodeUrl: data.otpauth_url,
        authenticatorName:
          typeof data.authenticator_name === 'string' && data.authenticator_name.trim()
            ? data.authenticator_name
            : currentName || 'Authenticator App',
      });
      setAuthenticatorName(
        typeof data.authenticator_name === 'string' && data.authenticator_name.trim()
          ? data.authenticator_name
          : currentName || 'Authenticator App'
      );
      setStep('enroll');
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
            authenticator_name: authenticatorName.trim() || 'Authenticator App',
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
            {(emailEnabled || phoneEnabled) && (
              <div
                className="mfa-rotate-method-picker"
                role="radiogroup"
                aria-label="Verification method"
              >
                <label className="mfa-radio-pill">
                  <input
                    type="radio"
                    name="rotate-method"
                    checked={soleMethod === 'totp'}
                    onChange={() => {
                      setSoleMethod('totp');
                      setVerifyCode('');
                      setCodeSentNotice(null);
                    }}
                  />
                  <span>Current Authenticator App</span>
                </label>
                {emailEnabled && (
                  <label className="mfa-radio-pill">
                    <input
                      type="radio"
                      name="rotate-method"
                      checked={soleMethod === 'email'}
                      onChange={() => {
                        setSoleMethod('email');
                        setVerifyCode('');
                        setCodeSentNotice(null);
                      }}
                    />
                    <span>Email recovery code</span>
                  </label>
                )}
                {phoneEnabled && (
                  <label className="mfa-radio-pill">
                    <input
                      type="radio"
                      name="rotate-method"
                      checked={soleMethod === 'phone'}
                      onChange={() => {
                        setSoleMethod('phone');
                        setVerifyCode('');
                        setCodeSentNotice(null);
                      }}
                    />
                    <span>Phone recovery code</span>
                  </label>
                )}
              </div>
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
            {soleMethod !== 'totp' && (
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
            <div className="form-group">
              <label htmlFor="totp-rotate-verify-code">
                {soleMethod === 'totp'
                  ? 'Current 6-digit authenticator code (backup codes not accepted)'
                  : `6-digit ${soleMethod} recovery code`}
              </label>
              <TOTPInput
                onSubmit={(c) => setVerifyCode(c)}
                onCodeChange={setVerifyCode}
                disabled={submitting}
                autoFocus={false}
              />
            </div>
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
