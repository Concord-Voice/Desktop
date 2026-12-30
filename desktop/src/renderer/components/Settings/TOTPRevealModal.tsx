import React, { useCallback, useEffect, useRef, useState } from 'react';
import Modal from '../ui/Modal';
import TOTPInput from '../Auth/TOTPInput';
import ErrorBanner from './ErrorBanner';
import QRCodeCanvas from './QRCodeCanvas';
import {
  apiFetchInContext,
  apiRequestContextIsCurrent,
  captureApiRequestContext,
  isAbortError,
} from '../../services/system/requestContext';

const REVEAL_DURATION_SECONDS = 60;

interface TOTPRevealModalProps {
  authenticatorName: string;
  onClose: () => void;
  onVerified?: () => void;
}

interface RevealedMaterial {
  secret: string;
  qrCodeUrl: string;
  authenticatorName: string;
}

function maskSecret(secret: string): string {
  if (secret.length <= 4) return '••••';
  return `${'•'.repeat(Math.min(secret.length - 4, 16))}${secret.slice(-4)}`;
}

export const TOTPRevealModal: React.FC<TOTPRevealModalProps> = ({
  authenticatorName,
  onClose,
  onVerified,
}) => {
  const captureRef = useRef(captureApiRequestContext());
  const copiedRef = useRef(false);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Modal-local only: never persisted to Zustand, localStorage, or logs.
  const [revealed, setRevealed] = useState<RevealedMaterial | null>(null);
  const [showPlainSecret, setShowPlainSecret] = useState(false);
  const [copied, setCopied] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(REVEAL_DURATION_SECONDS);
  const [wipedReason, setWipedReason] = useState<string | null>(null);

  const wipeSecret = useCallback((reason?: string) => {
    setRevealed(null);
    setShowPlainSecret(false);
    setCopied(false);
    setPassword('');
    setCode('');
    if (copiedRef.current) {
      copiedRef.current = false;
      void navigator.clipboard?.writeText('').catch(() => undefined);
    }
    if (reason) setWipedReason(reason);
  }, []);

  const handleClose = useCallback(() => {
    wipeSecret();
    onClose();
  }, [wipeSecret, onClose]);

  // Wipe secret when window loses focus, tab becomes hidden, or component unmounts.
  useEffect(() => {
    if (!revealed) return;
    const onBlur = () => wipeSecret('Setup key hidden because the window lost focus.');
    const onVisibilityChange = () => {
      if (document.hidden) {
        wipeSecret('Setup key hidden because the window was moved to the background.');
      }
    };
    window.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [revealed, wipeSecret]);

  // Wipe secret on unmount.
  useEffect(() => {
    return () => {
      setRevealed(null);
      setShowPlainSecret(false);
    };
  }, []);

  // 60-second countdown timer.
  useEffect(() => {
    if (!revealed) return;
    const interval = window.setInterval(() => {
      if (!apiRequestContextIsCurrent(captureRef.current)) {
        wipeSecret('Your session changed. Please reopen to reveal the setup key.');
        return;
      }
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          window.clearInterval(interval);
          wipeSecret('Setup key hidden after 60 seconds.');
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(interval);
  }, [revealed, wipeSecret]);

  const handleRevealSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanCode = code.replace(/[ -]/g, '');
    if (!password) {
      setError('Enter your account password.');
      return;
    }
    if (!/^\d{6}$/.test(cleanCode)) {
      setError('Enter the 6-digit code from this authenticator app.');
      return;
    }
    if (!apiRequestContextIsCurrent(captureRef.current)) {
      setError('Your session changed. Close this dialog and try again.');
      return;
    }

    setSubmitting(true);
    setError(null);
    setWipedReason(null);
    try {
      const res = await apiFetchInContext(
        '/api/v1/mfa/totp/reveal',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password, code: cleanCode }),
        },
        captureRef.current
      );
      if (!apiRequestContextIsCurrent(captureRef.current)) {
        wipeSecret('Your session changed. Please try again.');
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(
          typeof data.error === 'string' && data.error.trim()
            ? data.error
            : 'Unable to reveal the authenticator setup key.'
        );
        return;
      }
      if (typeof data.secret !== 'string' || typeof data.qr_code_url !== 'string') {
        setError('Server returned an incomplete setup key.');
        return;
      }
      setPassword('');
      setCode('');
      setSecondsLeft(REVEAL_DURATION_SECONDS);
      setRevealed({
        secret: data.secret,
        qrCodeUrl: data.qr_code_url,
        authenticatorName:
          typeof data.authenticator_name === 'string' && data.authenticator_name.trim()
            ? data.authenticator_name
            : authenticatorName,
      });
      onVerified?.();
    } catch (err) {
      if (!isAbortError(err)) {
        setError('Network error. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopy = async () => {
    if (!revealed) return;
    try {
      await navigator.clipboard.writeText(revealed.secret);
      copiedRef.current = true;
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setError('Could not copy setup key to clipboard.');
    }
  };

  const progressPct = Math.max(0, Math.min(100, (secondsLeft / REVEAL_DURATION_SECONDS) * 100));

  return (
    <Modal isOpen={true} onClose={handleClose} title="Reveal Current Token">
      <div className="mfa-modal-content">
        {!revealed ? (
          <form onSubmit={(e) => void handleRevealSubmit(e)} className="mfa-modal-form">
            <p className="mfa-modal-description">
              To reveal the setup key for <strong>{authenticatorName}</strong>, confirm your password
              and enter the current 6-digit code from <strong>this exact authenticator app</strong>.
            </p>
            <p className="mfa-modal-hint">
              Passkeys, security keys, backup codes, email, and phone cannot be used to reveal this
              token.
            </p>
            {wipedReason && (
              <div className="mfa-info-banner" role="status">
                {wipedReason}
              </div>
            )}
            {error && <ErrorBanner error={error} />}
            <div className="form-group">
              <label htmlFor="totp-reveal-password">Account password</label>
              <input
                id="totp-reveal-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                disabled={submitting}
                required
              />
            </div>
            <div className="form-group">
              <label htmlFor="totp-reveal-code">Current 6-digit code from {authenticatorName}</label>
              <TOTPInput
                onSubmit={(c) => setCode(c)}
                onCodeChange={setCode}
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
                {submitting ? 'Verifying…' : 'Reveal Token'}
              </button>
            </div>
          </form>
        ) : (
          <div className="mfa-reveal-body">
            <p className="mfa-modal-description">
              Scan this QR code or enter the setup key in your authenticator app. This key hides
              automatically after 60 seconds or if you switch windows.
            </p>
            <div className="mfa-qr-container">
              <QRCodeCanvas
                value={revealed.qrCodeUrl}
                ariaLabel={`QR code for ${revealed.authenticatorName}`}
              />
            </div>
            <div className="mfa-secret-row">
              <code className="mfa-secret-code" data-testid="totp-reveal-secret">
                {showPlainSecret ? revealed.secret : maskSecret(revealed.secret)}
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
            <div className="mfa-reveal-countdown" role="timer" aria-live="off">
              <div className="mfa-reveal-countdown-bar">
                <div
                  className="mfa-reveal-countdown-fill"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
              <span className="mfa-reveal-countdown-text">
                Auto-hiding in {secondsLeft}s
              </span>
            </div>
            {error && <ErrorBanner error={error} />}
            <div className="mfa-modal-actions">
              <button type="button" className="btn btn-primary" onClick={handleClose}>
                Done
              </button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
};

export default TOTPRevealModal;
