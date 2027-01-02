import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  sendForgotPasswordEmailCode,
  sendSecondaryMfaCode,
  AccountRecoveryApiError,
  parsePostRecoveryCooldown,
  type SecondaryMFARequiredBody,
  type SupplementalMFACredential,
} from '../../services/auth/accountRecoveryApi';
import { passwordProblem } from '../../services/auth/passwordProof';
import {
  beginWebAuthnInlineVerification,
  finishWebAuthnVerification,
  performWebAuthnAssertion,
  WebAuthnInlineError,
} from '../../services/system/webauthnInlineStepUp';
import {
  apiRequestContextIsCurrent,
  captureApiRequestContext,
  isAbortError,
  type ApiRequestContext,
} from '../../services/system/requestContext';
import { useAccountRecoveryStore } from '../../stores/auth/accountRecoveryStore';
import { useUserStore, type PasswordChangeResult } from '../../stores/auth/userStore';
import {
  adaptDangerousActionRefusal,
  withPasswordChangeMfaFlag,
} from '../../services/system/stepUpRouteAdapters';
import type { StepUpFactorRefusal } from '../../hooks/auth/useStepUpFactor';
import DangerousActionStepUpDialog, {
  type DangerousActionSendResult,
} from '../Auth/DangerousActionStepUpDialog';
import PasswordStrength from '../Auth/PasswordStrength';
import LoadingSpinner from '../Auth/LoadingSpinner';
import PostRecoveryCooldownBanner, {
  useActivePostRecoveryCooldown,
} from './PostRecoveryCooldownBanner';
import SecondaryMfaStep from './SecondaryMfaStep';

type SupplementalMethod = 'email_code' | 'totp' | 'webauthn';

export interface ForgotPasswordInSessionFlowProps {
  onCancel: () => void;
  onSuccess: (result: PasswordChangeResult) => void;
}

function formatExpiry(expiresAt: string): string {
  const date = new Date(expiresAt);
  if (Number.isNaN(date.getTime())) return expiresAt;
  try {
    return new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(date);
  } catch {
    return expiresAt;
  }
}

export const ForgotPasswordInSessionFlow: React.FC<ForgotPasswordInSessionFlowProps> = ({
  onCancel,
  onSuccess,
}) => {
  const baseId = useId();
  const methodId = `${baseId}-method`;
  const codeId = `${baseId}-code`;
  const newPasswordId = `${baseId}-new-password`;
  const confirmPasswordId = `${baseId}-confirm-password`;
  const ackId = `${baseId}-ack`;

  const changePassword = useUserStore((s) => s.changePassword);
  const storeCooldownUntil = useAccountRecoveryStore((s) => s.cooldownUntil);

  const [method, setMethod] = useState<SupplementalMethod>('email_code');
  const [challengeId, setChallengeId] = useState<string | null>(null);
  const [maskedEmail, setMaskedEmail] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [acknowledgeDataLoss, setAcknowledgeDataLoss] = useState(false);

  const [sendingEmail, setSendingEmail] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [localCooldownUntil, setLocalCooldownUntil] = useState<string | null>(null);
  const [secondaryChallenge, setSecondaryChallenge] = useState<SecondaryMFARequiredBody | null>(
    null
  );
  const [pendingSupplemental, setPendingSupplemental] = useState<SupplementalMFACredential | null>(
    null
  );
  const [pendingNewPassword, setPendingNewPassword] = useState('');
  const [pendingPrimaryMfaCode, setPendingPrimaryMfaCode] = useState<string | undefined>(undefined);
  const [primaryMfaRequest, setPrimaryMfaRequest] = useState<{
    refusal: StepUpFactorRefusal;
    context: ApiRequestContext;
    supplemental: SupplementalMFACredential;
    nextPassword: string;
  } | null>(null);

  const mountedRef = useRef(true);
  const webauthnAbortRef = useRef<AbortController | null>(null);
  const codeInputRef = useRef<HTMLInputElement | null>(null);
  const newPasswordInputRef = useRef<HTMLInputElement | null>(null);
  const confirmPasswordInputRef = useRef<HTMLInputElement | null>(null);

  const activeCooldownUntil = useActivePostRecoveryCooldown(
    localCooldownUntil ?? storeCooldownUntil
  );

  const clearSensitiveFields = useCallback(() => {
    setCode('');
    setNewPassword('');
    setConfirmPassword('');
    setPendingSupplemental(null);
    setPendingNewPassword('');
    setPendingPrimaryMfaCode(undefined);
    setPrimaryMfaRequest(null);
    setChallengeId(null);
    setAcknowledgeDataLoss(false);
    if (codeInputRef.current) codeInputRef.current.value = '';
    if (newPasswordInputRef.current) newPasswordInputRef.current.value = '';
    if (confirmPasswordInputRef.current) confirmPasswordInputRef.current.value = '';
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const codeEl = codeInputRef.current;
    const newEl = newPasswordInputRef.current;
    const confirmEl = confirmPasswordInputRef.current;
    return () => {
      mountedRef.current = false;
      webauthnAbortRef.current?.abort();
      webauthnAbortRef.current = null;
      if (codeEl) codeEl.value = '';
      if (newEl) newEl.value = '';
      if (confirmEl) confirmEl.value = '';
      setCode('');
      setNewPassword('');
      setConfirmPassword('');
    };
  }, []);

  const handleCancel = () => {
    webauthnAbortRef.current?.abort();
    webauthnAbortRef.current = null;
    clearSensitiveFields();
    setSecondaryChallenge(null);
    setError('');
    setNotice('');
    onCancel();
  };

  const handleMethodChange = (next: SupplementalMethod) => {
    webauthnAbortRef.current?.abort();
    webauthnAbortRef.current = null;
    setMethod(next);
    setCode('');
    setError('');
    setNotice('');
  };

  const handleSendEmailCode = async () => {
    if (sendingEmail || submitting || activeCooldownUntil) return;
    setSendingEmail(true);
    setError('');
    setNotice('');
    try {
      const res = await sendForgotPasswordEmailCode({ context: captureApiRequestContext() });
      if (!mountedRef.current) return;
      setChallengeId(res.challenge_id);
      setMaskedEmail(res.masked_email);
      setExpiresAt(res.expires_at);
      setNotice(`Verification code sent to ${res.masked_email}.`);
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof AccountRecoveryApiError && err.code === 'post_recovery_cooldown') {
        const until = parsePostRecoveryCooldown(err.body);
        if (until) {
          useAccountRecoveryStore.getState().setPostRecoveryCooldown(until);
          setLocalCooldownUntil(until);
        }
      }
      setError(
        err instanceof Error && err.message
          ? err.message
          : 'Could not send verification code. Please try again.'
      );
    } finally {
      if (mountedRef.current) setSendingEmail(false);
    }
  };

  const applyPasswordResetResult = (result: PasswordChangeResult): boolean => {
    if (result.postRecoveryCooldownUntil) {
      setLocalCooldownUntil(result.postRecoveryCooldownUntil);
      useAccountRecoveryStore.getState().setPostRecoveryCooldown(result.postRecoveryCooldownUntil);
    }
    if (result.secondaryMfaRequired) {
      setSecondaryChallenge(result.secondaryMfaRequired);
      setError('');
      return false;
    }
    if (result.success) {
      clearSensitiveFields();
      setSecondaryChallenge(null);
      onSuccess(result);
      return true;
    }
    setError(result.error || 'Failed to reset password.');
    return false;
  };

  const submitReset = async (supplemental: SupplementalMFACredential, nextPassword: string) => {
    setPendingSupplemental(supplemental);
    setPendingNewPassword(nextPassword);
    const context = captureApiRequestContext();
    setSubmitting(true);
    setError('');
    try {
      const result = await changePassword('', nextPassword, pendingPrimaryMfaCode, {
        forgotPassword: true,
        e2eeReset: true,
        acknowledgeDataLoss: true,
        supplementalMfa: supplemental,
      });
      if (!mountedRef.current) return;
      const refusal =
        result.refused &&
        adaptDangerousActionRefusal(
          result.refused.status,
          withPasswordChangeMfaFlag(result.refused.body)
        );
      if (refusal?.kind === 'mfaRequired' && apiRequestContextIsCurrent(context)) {
        setPrimaryMfaRequest({ refusal, context, supplemental, nextPassword });
        return;
      }
      applyPasswordResetResult(result);
    } catch {
      if (mountedRef.current) setError('Failed to reset password. Please try again.');
    } finally {
      if (mountedRef.current) setSubmitting(false);
    }
  };

  const sendWithPrimaryMfa = async (
    mfaCode: string | undefined,
    context: ApiRequestContext
  ): Promise<DangerousActionSendResult> => {
    if (!primaryMfaRequest || !apiRequestContextIsCurrent(context)) return { kind: 'aborted' };
    setPendingPrimaryMfaCode(mfaCode);
    const result = await changePassword('', primaryMfaRequest.nextPassword, mfaCode, {
      forgotPassword: true,
      e2eeReset: true,
      acknowledgeDataLoss: true,
      supplementalMfa: primaryMfaRequest.supplemental,
    });
    if (!mountedRef.current) return { kind: 'aborted' };
    if (result.refused) {
      return {
        kind: 'refused',
        status: result.refused.status,
        body: withPasswordChangeMfaFlag(result.refused.body),
      };
    }
    setPrimaryMfaRequest(null);
    return { kind: applyPasswordResetResult(result) ? 'ok' : 'aborted' };
  };

  const validateNewPasswordFields = (): string | null => {
    if (!newPassword) return 'New password is required.';
    const problem = passwordProblem(newPassword);
    if (problem) return problem;
    if (!confirmPassword) return 'Please confirm your new password.';
    if (newPassword !== confirmPassword) return 'Passwords do not match.';
    if (!acknowledgeDataLoss) {
      return 'You must acknowledge permanent loss of encrypted history to reset your password.';
    }
    return null;
  };

  const handleWebAuthnSubmit = async () => {
    if (submitting || activeCooldownUntil) return;
    const validationError = validateNewPasswordFields();
    if (validationError) {
      setError(validationError);
      return;
    }
    webauthnAbortRef.current?.abort();
    const controller = new AbortController();
    webauthnAbortRef.current = controller;

    setSubmitting(true);
    setError('');
    setNotice('Waiting for your passkey or security key…');
    try {
      const context = captureApiRequestContext();
      const options = await beginWebAuthnInlineVerification(
        'account.password_forgot_supplemental',
        context,
        controller.signal
      );
      const assertion = await performWebAuthnAssertion(options, controller.signal);
      const token = await finishWebAuthnVerification(assertion, context, controller.signal);
      if (!mountedRef.current || controller.signal.aborted) return;
      setNotice('');
      await submitReset({ method: 'webauthn', code: token }, newPassword);
    } catch (err) {
      if (!mountedRef.current || isAbortError(err)) return;
      setNotice('');
      if (err instanceof WebAuthnInlineError) {
        setError(err.message);
      } else {
        setError('Passkey or security key verification failed or was cancelled.');
      }
    } finally {
      if (webauthnAbortRef.current === controller) {
        webauthnAbortRef.current = null;
      }
      if (mountedRef.current) setSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || activeCooldownUntil) return;
    if (method === 'webauthn') {
      await handleWebAuthnSubmit();
      return;
    }
    const validationError = validateNewPasswordFields();
    if (validationError) {
      setError(validationError);
      return;
    }
    const trimmed = code.replaceAll(/\D/g, '').slice(0, 6);
    if (trimmed.length !== 6) {
      setError('Enter the 6-digit verification code.');
      return;
    }
    if (method === 'email_code') {
      if (!challengeId) {
        setError('Send a verification code to your email first.');
        return;
      }
      await submitReset(
        { method: 'email_code', challenge_id: challengeId, code: trimmed },
        newPassword
      );
      return;
    }
    await submitReset({ method: 'totp', code: trimmed }, newPassword);
  };

  const handleSecondarySubmit = async (payload: {
    secondaryChallengeId: string;
    secondaryMfa: { method: 'totp' | 'webauthn' | 'backup_email' | 'phone'; code: string };
  }): Promise<{ ok: boolean; error?: string; code?: string }> => {
    if (!pendingSupplemental || !pendingNewPassword) {
      return { ok: false, error: 'Password reset session expired. Please try again.' };
    }
    const result = await changePassword('', pendingNewPassword, pendingPrimaryMfaCode, {
      forgotPassword: true,
      e2eeReset: true,
      acknowledgeDataLoss: true,
      supplementalMfa: pendingSupplemental,
      secondaryChallengeId: payload.secondaryChallengeId,
      secondaryMfa: payload.secondaryMfa,
    });
    if (result.postRecoveryCooldownUntil) {
      setLocalCooldownUntil(result.postRecoveryCooldownUntil);
      useAccountRecoveryStore.getState().setPostRecoveryCooldown(result.postRecoveryCooldownUntil);
    }
    if (result.success) {
      clearSensitiveFields();
      setSecondaryChallenge(null);
      onSuccess(result);
      return { ok: true };
    }
    if (result.secondaryMfaRequired) {
      setSecondaryChallenge(result.secondaryMfaRequired);
    }
    return { ok: false, error: result.error, code: result.code };
  };

  const handleSendSecondaryCode = async (req: {
    challenge_id: string;
    method: 'backup_email' | 'phone';
    backup_email_id?: string;
    route?: 'text' | 'whatsapp';
  }) => {
    const res = await sendSecondaryMfaCode(req, { context: captureApiRequestContext() });
    return {
      sent: res.sent,
      method: res.method,
      expires_at: res.expires_at,
      retry_after: String(res.retry_after),
    };
  };

  if (activeCooldownUntil) {
    return (
      <div className="profile-section">
        <PostRecoveryCooldownBanner cooldownUntil={activeCooldownUntil} />
        <div className="profile-actions">
          <button type="button" className="btn btn-secondary btn-sm" onClick={handleCancel}>
            Back to Password Change
          </button>
        </div>
      </div>
    );
  }

  if (secondaryChallenge) {
    return (
      <div className="profile-section">
        <SecondaryMfaStep
          challenge={secondaryChallenge}
          onSubmit={handleSecondarySubmit}
          onCancel={() => {
            setSecondaryChallenge(null);
            clearSensitiveFields();
          }}
          sendCode={handleSendSecondaryCode}
        />
      </div>
    );
  }

  const submitDisabled =
    submitting ||
    !acknowledgeDataLoss ||
    !newPassword ||
    !confirmPassword ||
    (method === 'email_code' && (!challengeId || code.replaceAll(/\D/g, '').length !== 6)) ||
    (method === 'totp' && code.replaceAll(/\D/g, '').length !== 6);

  let sendCodeButtonLabel = 'Send verification code to primary email';
  if (sendingEmail) {
    sendCodeButtonLabel = 'Sending code…';
  } else if (challengeId) {
    sendCodeButtonLabel = 'Resend verification code';
  }

  let submitButtonContent: React.ReactNode =
    method === 'webauthn' ? 'Verify & Reset Password' : 'Reset Password';
  if (submitting) {
    submitButtonContent = (
      <>
        Resetting...
        <LoadingSpinner size="small" inline />
      </>
    );
  }

  return (
    <form className="profile-section" onSubmit={(e) => void handleSubmit(e)}>
      <p className="settings-section-description">
        Reset your password using a verification code sent to your primary email or a second MFA
        factor. This will replace your account encryption key.
      </p>

      <div className="form-group">
        <label htmlFor={methodId} className="form-label">
          Verification Method
        </label>
        <select
          id={methodId}
          className="form-input"
          value={method}
          onChange={(e) => handleMethodChange(e.target.value as SupplementalMethod)}
          disabled={submitting}
        >
          <option value="email_code">Email verification code</option>
          <option value="totp">Authenticator app (TOTP)</option>
          <option value="webauthn">Passkey or security key</option>
        </select>
      </div>

      {method === 'email_code' && (
        <div className="form-group">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => void handleSendEmailCode()}
            disabled={sendingEmail || submitting}
          >
            {sendCodeButtonLabel}
          </button>
          {maskedEmail && expiresAt && (
            <span
              className="settings-section-description"
              style={{ display: 'block', marginTop: 6 }}
            >
              Code sent to <strong>{maskedEmail}</strong> (expires at {formatExpiry(expiresAt)}).
            </span>
          )}
        </div>
      )}

      {(method === 'email_code' || method === 'totp') && (
        <div className="form-group">
          <label htmlFor={codeId} className="form-label">
            6-digit Verification Code
          </label>
          <input
            ref={codeInputRef}
            id={codeId}
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            spellCheck={false}
            className="form-input"
            maxLength={6}
            placeholder="000000"
            value={code}
            onChange={(e) => setCode(e.target.value.replaceAll(/\D/g, '').slice(0, 6))}
            disabled={submitting}
          />
        </div>
      )}

      <div className="form-group">
        <label htmlFor={newPasswordId} className="form-label">
          New Password
        </label>
        <input
          ref={newPasswordInputRef}
          id={newPasswordId}
          type="password"
          autoComplete="new-password"
          className="form-input"
          placeholder="Enter your new password"
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
          disabled={submitting}
        />
        <PasswordStrength password={newPassword} />
      </div>

      <div className="form-group">
        <label htmlFor={confirmPasswordId} className="form-label">
          Confirm New Password
        </label>
        <input
          ref={confirmPasswordInputRef}
          id={confirmPasswordId}
          type="password"
          autoComplete="new-password"
          className="form-input"
          placeholder="Confirm your new password"
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
          disabled={submitting}
        />
      </div>

      <div
        className="form-group"
        style={{
          padding: '10px 12px',
          borderRadius: '6px',
          border: '1px solid var(--border-color)',
          background: 'var(--bg-secondary)',
        }}
      >
        <label
          htmlFor={ackId}
          style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', cursor: 'pointer' }}
        >
          <input
            id={ackId}
            type="checkbox"
            checked={acknowledgeDataLoss}
            onChange={(e) => setAcknowledgeDataLoss(e.target.checked)}
            disabled={submitting}
            style={{ marginTop: '3px', flexShrink: 0 }}
          />
          <span style={{ fontSize: 'calc(13px * var(--font-scale, 1))', lineHeight: 1.45 }}>
            I understand that resetting my password without my current password permanently erases
            my encrypted message history, cached drafts, and old synced preferences.
          </span>
        </label>
      </div>

      {error && (
        <div className="form-error-banner" role="alert">
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <output className="settings-section-description" style={{ display: 'block' }}>
          {notice}
        </output>
      )}

      <div className="profile-actions" style={{ display: 'flex', gap: '8px' }}>
        <button type="submit" className="profile-password-btn" disabled={submitDisabled}>
          {submitButtonContent}
        </button>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={handleCancel}
          disabled={submitting}
        >
          Cancel
        </button>
      </div>
      <DangerousActionStepUpDialog
        isOpen={primaryMfaRequest !== null}
        seed={primaryMfaRequest?.refusal}
        capture={primaryMfaRequest?.context}
        purpose="account.password_change"
        intro="Verify it's you to reset your password."
        primaryLabel="Reset Password"
        busyLabel="Resetting..."
        send={sendWithPrimaryMfa}
        describeFailure={() => 'Verification failed. Please try again.'}
        onSuccess={() => setPrimaryMfaRequest(null)}
        onClose={() => setPrimaryMfaRequest(null)}
        focusFallback={() => codeInputRef.current}
      />
    </form>
  );
};

export default ForgotPasswordInSessionFlow;
