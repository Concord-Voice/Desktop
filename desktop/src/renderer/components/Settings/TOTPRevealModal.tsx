import React, { useEffect, useId, useRef, useState } from 'react';
import Modal from '../ui/Modal';
import TOTPInput from '../Auth/TOTPInput';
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
} from '../../services/system/requestContext';

const REVEAL_DURATION_SECONDS = 60;

interface TOTPRevealModalProps {
  authenticatorName: string;
  onClose: () => void;
  /** The code was accepted, so the server's "last used" time moved. */
  onVerified?: () => void;
}

const PASSWORD_MISSING_TEXT = 'Enter your account password.'; // pragma: allowlist secret

interface RevealedKey {
  secret: string;
  otpauthUrl: string;
  name: string;
}

export const TOTPRevealModal: React.FC<TOTPRevealModalProps> = ({
  authenticatorName,
  onClose,
  onVerified,
}) => {
  const [context] = useState(captureApiRequestContext);
  const introId = useId();
  const passwordId = useId();
  const codeLabelId = useId();
  const passwordRef = useRef<HTMLInputElement>(null);
  const introRef = useRef<HTMLParagraphElement>(null);
  const codeRef = useRef<HTMLFieldSetElement>(null);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  // Remounts the digits, which hold their own state, when a code is refused.
  const [codeRound, setCodeRound] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [wipedReason, setWipedReason] = useState('');
  // Modal-local only: never persisted to Zustand, localStorage, or logs.
  const [revealed, setRevealed] = useState<RevealedKey | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(REVEAL_DURATION_SECONDS);

  // The countdown wipes the key. It reads the clock, because a hidden window
  // gets its timer ticks late.
  useEffect(() => {
    if (!revealed) return;
    introRef.current?.focus();
    const deadline = Date.now() + REVEAL_DURATION_SECONDS * 1000;
    const wipe = (reason: string) => {
      setRevealed(null);
      setWipedReason(reason);
    };
    const interval = globalThis.setInterval(() => {
      const left = Math.ceil((deadline - Date.now()) / 1000);
      if (!apiRequestContextIsCurrent(context)) wipe(SESSION_CHANGED_TEXT);
      else if (left <= 0) wipe('Setup key hidden after 60 seconds.');
      else setSecondsLeft(left);
    }, 1000);
    return () => globalThis.clearInterval(interval);
  }, [revealed, context]);

  // The countdown removed the control that had focus.
  useEffect(() => {
    if (wipedReason) passwordRef.current?.focus();
  }, [wipedReason]);

  const clearCode = () => {
    setCode('');
    setCodeRound((round) => round + 1);
  };

  const submit = async () => {
    if (!password) {
      passwordRef.current?.focus();
      return setError(PASSWORD_MISSING_TEXT);
    }
    if (!code) {
      codeRef.current?.querySelector('input')?.focus();
      return setError('Enter the 6-digit code from this authenticator app.');
    }
    setSubmitting(true);
    setError('');
    setWipedReason('');
    const result = await totpRequest(
      '/api/v1/mfa/totp/reveal',
      'POST',
      { code },
      context,
      password
    );
    setSubmitting(false);
    if (result.kind === 'stale') {
      setPassword('');
      clearCode();
      return setError(SESSION_CHANGED_TEXT);
    }
    if (result.kind === 'lost') return setError(NETWORK_ERROR_TEXT);
    if (!result.ok) {
      // 422: nothing was sent (`fetchWithPassword`), so the code is still good.
      if (result.status !== 422) clearCode();
      return setError(serverText(result.data, 'Unable to reveal the authenticator setup key.'));
    }
    const key = readSetupKey(result.data);
    setPassword('');
    clearCode();
    onVerified?.();
    if (!key) return setError('Server returned an incomplete setup key.');
    const { authenticator_name: name } = result.data;
    setSecondsLeft(REVEAL_DURATION_SECONDS);
    setRevealed({ ...key, name: typeof name === 'string' && name ? name : authenticatorName });
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      title="Reveal Current Token"
      dismissable={!submitting}
      initialFocusRef={passwordRef}
      describedById={introId}
    >
      {/* Outside both views: a live region is announced only when it changes in place. */}
      <output className="mfa-modal-hint">{wipedReason}</output>
      {revealed ? (
        <div className="mfa-modal-content">
          <p id={introId} ref={introRef} tabIndex={-1} className="mfa-modal-description">
            Scan this QR code or enter the setup key in your authenticator app. The key is covered
            when you switch windows and removed after 60 seconds.
          </p>
          <TOTPSetupKey
            secret={revealed.secret}
            otpauthUrl={revealed.otpauthUrl}
            qrLabel={`QR code for ${revealed.name}`}
          />
          <div className="mfa-reveal-countdown" role="timer" aria-live="off">
            <div className="mfa-reveal-countdown-bar">
              <div
                className="mfa-reveal-countdown-fill"
                style={{ width: `${(secondsLeft / REVEAL_DURATION_SECONDS) * 100}%` }}
              />
            </div>
            <span className="mfa-reveal-countdown-text">Auto-hiding in {secondsLeft}s</span>
          </div>
          <div className="mfa-modal-actions">
            <button type="button" className="btn btn-primary" onClick={onClose}>
              Done
            </button>
          </div>
        </div>
      ) : (
        <form
          className="mfa-modal-content"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (!submitting) void submit();
          }}
        >
          <p id={introId} className="mfa-modal-description">
            To reveal the setup key for <strong>{authenticatorName}</strong>, confirm your password
            and enter the current 6-digit code from <strong>this exact authenticator app</strong>.
          </p>
          <p className="mfa-modal-hint">
            Passkeys, security keys, backup codes, email, and phone cannot be used to reveal this
            token.
          </p>
          <ErrorBanner error={error} />
          <div className="form-group">
            <label htmlFor={passwordId}>Account password</label>
            <input
              id={passwordId}
              ref={passwordRef}
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              readOnly={submitting}
              aria-invalid={error === PASSWORD_MISSING_TEXT}
            />
          </div>
          <fieldset ref={codeRef} className="form-group" aria-labelledby={codeLabelId}>
            <span id={codeLabelId} className="mfa-field-label">
              Current 6-digit code from {authenticatorName}
            </span>
            <TOTPInput
              key={codeRound}
              onSubmit={setCode}
              onCodeChange={setCode}
              readOnly={submitting}
              autoFocus={codeRound > 0}
            />
          </fieldset>
          <div className="mfa-modal-actions">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={onClose}
              disabled={submitting}
            >
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" aria-disabled={submitting}>
              {submitting ? 'Verifying…' : 'Reveal Token'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
};

export default TOTPRevealModal;
