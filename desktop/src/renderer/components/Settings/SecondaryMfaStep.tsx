import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  beginWebAuthnInlineVerification,
  finishWebAuthnVerification,
  performWebAuthnAssertion,
  WebAuthnInlineError,
} from '../../services/system/webauthnInlineStepUp';
import { captureApiRequestContext, isAbortError } from '../../services/system/requestContext';
import { STEP_UP_PURPOSES, type StepUpPurpose } from '../Auth/stepUpPurpose';
import ErrorBanner from './ErrorBanner';

export type SecondaryMfaMethod = 'totp' | 'webauthn' | 'backup_email' | 'phone';

export interface SecondaryMfaChallenge {
  secondary_challenge_id: string;
  secondary_methods: Array<'totp' | 'webauthn' | 'backup_email' | 'phone'>;
  webauthn_purpose: string;
  backup_emails: Array<{ id: string; masked_email: string }>;
  phone_mfa?: { masked_destination?: string; routes?: Array<'text' | 'whatsapp'> } | null;
}

export interface SecondaryMfaStepProps {
  challenge: SecondaryMfaChallenge;
  onSubmit: (payload: {
    secondaryChallengeId: string;
    secondaryMfa: { method: 'totp' | 'webauthn' | 'backup_email' | 'phone'; code: string };
  }) => Promise<{ ok: boolean; error?: string; code?: string }>;
  onCancel: () => void;
  sendCode?: (req: {
    challenge_id: string;
    method: 'backup_email' | 'phone';
    backup_email_id?: string;
    route?: 'text' | 'whatsapp';
  }) => Promise<{
    sent: true;
    method: 'backup_email' | 'phone';
    expires_at: string;
    retry_after: string;
  }>;
}

const SEND_COOLDOWN_SECONDS = 30;
const SECONDARY_MFA_NOT_READY_MESSAGE =
  'A secondary verification method is not ready yet. Newly added verification factors must wait 72 hours before they can be used here, and recently removed factors trigger a 72-hour cooldown.';

const METHOD_LABELS: Record<SecondaryMfaMethod, string> = {
  totp: 'Authenticator app',
  webauthn: 'Passkey or security key',
  backup_email: 'Backup email',
  phone: 'Phone code',
};

function asStepUpPurpose(value: string): StepUpPurpose | null {
  return (STEP_UP_PURPOSES as readonly string[]).includes(value) ? (value as StepUpPurpose) : null;
}

export const SecondaryMfaStep: React.FC<SecondaryMfaStepProps> = ({
  challenge,
  onSubmit,
  onCancel,
  sendCode,
}) => {
  const baseId = useId();
  const methodSelectId = `${baseId}-method`;
  const backupEmailSelectId = `${baseId}-backup-email`;
  const phoneRouteSelectId = `${baseId}-phone-route`;
  const codeInputId = `${baseId}-code`;

  const [selectedMethod, setSelectedMethod] = useState<SecondaryMfaMethod | null>(
    () => challenge.secondary_methods[0] ?? null
  );
  const [selectedBackupEmailId, setSelectedBackupEmailId] = useState<string>(
    () => challenge.backup_emails[0]?.id ?? ''
  );
  const availablePhoneRoutes: Array<'text' | 'whatsapp'> =
    challenge.phone_mfa?.routes && challenge.phone_mfa.routes.length > 0
      ? challenge.phone_mfa.routes
      : ['text', 'whatsapp'];
  const [phoneRoute, setPhoneRoute] = useState<'text' | 'whatsapp'>(
    () => availablePhoneRoutes[0] ?? 'text'
  );
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [sending, setSending] = useState(false);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);

  const mountedRef = useRef(true);
  const cooldownTimerRef = useRef<ReturnType<typeof globalThis.setInterval> | null>(null);
  const webauthnAbortRef = useRef<AbortController | null>(null);
  const codeRef = useRef<HTMLInputElement | null>(null);

  const activeMethod: SecondaryMfaMethod | null =
    selectedMethod && challenge.secondary_methods.includes(selectedMethod)
      ? selectedMethod
      : (challenge.secondary_methods[0] ?? null);

  const activeBackupEmailId =
    selectedBackupEmailId &&
    challenge.backup_emails.some((entry) => entry.id === selectedBackupEmailId)
      ? selectedBackupEmailId
      : (challenge.backup_emails[0]?.id ?? '');

  const clearCooldownTimer = useCallback(() => {
    if (cooldownTimerRef.current !== null) {
      globalThis.clearInterval(cooldownTimerRef.current);
      cooldownTimerRef.current = null;
    }
  }, []);

  const startCooldown = useCallback(() => {
    clearCooldownTimer();
    setCooldownSeconds(SEND_COOLDOWN_SECONDS);
    cooldownTimerRef.current = globalThis.setInterval(() => {
      setCooldownSeconds((prev) => {
        if (prev <= 1) {
          clearCooldownTimer();
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
  }, [clearCooldownTimer]);

  useEffect(() => {
    mountedRef.current = true;
    const inputEl = codeRef.current;
    return () => {
      mountedRef.current = false;
      clearCooldownTimer();
      webauthnAbortRef.current?.abort();
      webauthnAbortRef.current = null;
      if (inputEl) {
        inputEl.value = '';
      }
      setCode('');
    };
  }, [clearCooldownTimer]);

  const handleMethodChange = (next: SecondaryMfaMethod) => {
    webauthnAbortRef.current?.abort();
    webauthnAbortRef.current = null;
    setSelectedMethod(next);
    setCode('');
    setError('');
    setNotice('');
  };

  const applySubmitResult = (result: { ok: boolean; error?: string; code?: string }) => {
    if (!mountedRef.current) return;
    if (result.ok) {
      setCode('');
      setError('');
      setNotice('');
      return;
    }
    if (result.code === 'secondary_mfa_not_ready') {
      setError(SECONDARY_MFA_NOT_READY_MESSAGE);
      return;
    }
    setError(result.error || 'Secondary verification failed. Please try again.');
  };

  const handleSendCode = async () => {
    if (!sendCode || sending || cooldownSeconds > 0 || !activeMethod) return;
    if (activeMethod !== 'backup_email' && activeMethod !== 'phone') return;

    setSending(true);
    setError('');
    setNotice('');
    try {
      const req =
        activeMethod === 'backup_email'
          ? {
              challenge_id: challenge.secondary_challenge_id,
              method: 'backup_email' as const,
              ...(activeBackupEmailId ? { backup_email_id: activeBackupEmailId } : {}),
            }
          : {
              challenge_id: challenge.secondary_challenge_id,
              method: 'phone' as const,
              route: phoneRoute,
            };
      await sendCode(req);
      if (!mountedRef.current) return;
      startCooldown();
      setNotice(
        activeMethod === 'backup_email'
          ? 'Verification code sent to your backup email.'
          : 'Verification code sent to your phone.'
      );
    } catch (err) {
      if (!mountedRef.current) return;
      setError(
        err instanceof Error && err.message
          ? err.message
          : 'Could not send verification code. Please try again.'
      );
    } finally {
      if (mountedRef.current) setSending(false);
    }
  };

  const handleCodeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeMethod || activeMethod === 'webauthn' || submitting) return;
    const trimmed = code.replaceAll(/\D/g, '').slice(0, 6);
    if (trimmed.length !== 6) {
      setError('Enter the 6-digit verification code.');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      const result = await onSubmit({
        secondaryChallengeId: challenge.secondary_challenge_id,
        secondaryMfa: { method: activeMethod, code: trimmed },
      });
      applySubmitResult(result);
    } catch (err) {
      if (!mountedRef.current) return;
      setError(err instanceof Error && err.message ? err.message : 'Verification failed.');
    } finally {
      if (mountedRef.current) setSubmitting(false);
    }
  };

  const handleWebAuthn = async () => {
    if (submitting) return;
    const purpose = asStepUpPurpose(challenge.webauthn_purpose);
    if (!purpose) {
      setError('Passkey or security key verification is unavailable for this action.');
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
      const options = await beginWebAuthnInlineVerification(purpose, context, controller.signal);
      const assertion = await performWebAuthnAssertion(options, controller.signal);
      const token = await finishWebAuthnVerification(assertion, context, controller.signal);
      if (!mountedRef.current || controller.signal.aborted) return;
      const result = await onSubmit({
        secondaryChallengeId: challenge.secondary_challenge_id,
        secondaryMfa: { method: 'webauthn', code: token },
      });
      applySubmitResult(result);
    } catch (err) {
      if (!mountedRef.current || isAbortError(err)) return;
      if (err instanceof WebAuthnInlineError) {
        setError(err.message);
      } else {
        setError('Passkey or security key verification failed or was cancelled.');
      }
      setNotice('');
    } finally {
      if (webauthnAbortRef.current === controller) {
        webauthnAbortRef.current = null;
      }
      if (mountedRef.current) setSubmitting(false);
    }
  };

  if (!activeMethod) {
    return (
      <div className="mfa-setup-step">
        <ErrorBanner error={SECONDARY_MFA_NOT_READY_MESSAGE} />
        <div className="mfa-setup-actions">
          <button type="button" className="btn btn-secondary btn-sm" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <form className="mfa-setup-step" onSubmit={(e) => void handleCodeSubmit(e)}>
      <p className="settings-section-description">
        Confirm this sensitive change using a second verification method.
      </p>

      {challenge.secondary_methods.length > 1 && (
        <div className="mfa-setup-field">
          <label htmlFor={methodSelectId}>Verification method</label>
          <select
            id={methodSelectId}
            className="form-input"
            value={activeMethod}
            onChange={(e) => handleMethodChange(e.target.value as SecondaryMfaMethod)}
            disabled={submitting}
          >
            {challenge.secondary_methods.map((method) => (
              <option key={method} value={method}>
                {METHOD_LABELS[method]}
              </option>
            ))}
          </select>
        </div>
      )}

      {activeMethod === 'backup_email' && (
        <div className="mfa-setup-field">
          {challenge.backup_emails.length > 0 && (
            <>
              <label htmlFor={backupEmailSelectId}>Backup email</label>
              <select
                id={backupEmailSelectId}
                className="form-input"
                value={activeBackupEmailId}
                onChange={(e) => setSelectedBackupEmailId(e.target.value)}
                disabled={sending || submitting}
              >
                {challenge.backup_emails.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.masked_email}
                  </option>
                ))}
              </select>
            </>
          )}
          {sendCode && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={sending || submitting || cooldownSeconds > 0}
              onClick={() => void handleSendCode()}
            >
              {cooldownSeconds > 0 ? `Resend code (${cooldownSeconds}s)` : 'Send code'}
            </button>
          )}
        </div>
      )}

      {activeMethod === 'phone' && (
        <div className="mfa-setup-field">
          <label htmlFor={phoneRouteSelectId}>Delivery method</label>
          <select
            id={phoneRouteSelectId}
            className="form-input"
            value={phoneRoute}
            onChange={(e) => setPhoneRoute(e.target.value as 'text' | 'whatsapp')}
            disabled={sending || submitting}
          >
            {availablePhoneRoutes.map((route) => (
              <option key={route} value={route}>
                {route === 'whatsapp' ? 'WhatsApp' : 'Text message (SMS)'}
              </option>
            ))}
          </select>
          {sendCode && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={sending || submitting || cooldownSeconds > 0}
              onClick={() => void handleSendCode()}
            >
              {cooldownSeconds > 0 ? `Resend code (${cooldownSeconds}s)` : 'Send code'}
            </button>
          )}
        </div>
      )}

      {activeMethod === 'webauthn' ? (
        <div className="mfa-setup-actions">
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={submitting}
            onClick={() => void handleWebAuthn()}
          >
            {submitting ? 'Verifying…' : 'Use passkey or security key'}
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={submitting}
            onClick={onCancel}
          >
            Cancel
          </button>
        </div>
      ) : (
        <>
          <div className="mfa-setup-field">
            <label htmlFor={codeInputId}>6-digit verification code</label>
            <input
              ref={codeRef}
              id={codeInputId}
              type="text"
              inputMode="numeric"
              autoComplete="off"
              spellCheck={false}
              className="form-input"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replaceAll(/\D/g, '').slice(0, 6))}
              placeholder="000000"
              disabled={submitting}
            />
          </div>
          <div className="mfa-setup-actions">
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={submitting || code.replaceAll(/\D/g, '').length !== 6}
            >
              {submitting ? 'Verifying…' : 'Verify & continue'}
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={submitting}
              onClick={onCancel}
            >
              Cancel
            </button>
          </div>
        </>
      )}

      <ErrorBanner error={error} />
      {notice && (
        <output className="settings-section-description" style={{ display: 'block' }}>
          {notice}
        </output>
      )}
    </form>
  );
};

export default SecondaryMfaStep;
