import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { FieldError } from './ErrorBanner';

const TOTPRevealModal = React.lazy(() => import('./TOTPRevealModal'));
const TOTPRotateModal = React.lazy(() => import('./TOTPRotateModal'));

export type RenameTOTPHandler = (
  name: string
) => Promise<{ ok: true } | { ok: false; error: string }>;

/** `keepOnFailure`: a window is open over the settings, so a failed read must not close it. */
export type RefreshMFAStatus = (options?: { keepOnFailure?: boolean }) => void;

interface TOTPNameEditorProps {
  name: string;
  onRename: RenameTOTPHandler;
  onClose: () => void;
}

const TOTPNameEditor: React.FC<TOTPNameEditorProps> = ({ name, onRename, onClose }) => {
  const errorId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(name);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const save = async () => {
    const trimmed = draft.trim();
    if (!trimmed) {
      setError('Enter a name.');
      return;
    }
    setSaving(true);
    const result = await onRename(trimmed);
    setSaving(false);
    if (result.ok) onClose();
    else setError(result.error);
  };

  return (
    <form
      className="mfa-totp-rename-row"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!saving) void save();
      }}
    >
      <input
        ref={inputRef}
        type="text"
        className="mfa-totp-rename-input"
        maxLength={64}
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          setError('');
        }}
        aria-label="Authenticator name"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        readOnly={saving}
      />
      <button type="submit" className="btn btn-xs btn-primary" aria-disabled={saving}>
        Save
      </button>
      <button
        type="button"
        className="btn btn-xs btn-secondary"
        aria-disabled={saving}
        onClick={() => {
          if (!saving) onClose();
        }}
      >
        Cancel
      </button>
      {error && <FieldError id={errorId}>{error}</FieldError>}
    </form>
  );
};

interface TOTPCredentialRowProps {
  /** `undefined` on a server that cannot rename, reveal or rotate an authenticator. */
  authenticatorName?: string;
  addedAt?: string | null;
  lastUsedAt?: string | null;
  backupCodesRemaining?: number;
  /** The account's only authenticator app, passkey or security key, so it cannot be revoked. */
  isSoleFactor: boolean;
  hasWebauthn: boolean;
  emailEnabled: boolean;
  phoneEnabled: boolean;
  emailPhoneHardened: boolean;
  onRename?: RenameTOTPHandler;
  onRevoke?: () => void;
  onRefreshMFAStatus?: RefreshMFAStatus;
}

/** The enrolled authenticator app, with Rename, Reveal, Rotate and Revoke. */
const TOTPCredentialRow: React.FC<TOTPCredentialRowProps> = ({
  authenticatorName,
  addedAt,
  lastUsedAt,
  backupCodesRemaining,
  isSoleFactor,
  hasWebauthn,
  emailEnabled,
  phoneEnabled,
  emailPhoneHardened,
  onRename,
  onRevoke,
  onRefreshMFAStatus,
}) => {
  const hintId = useId();
  const renameRef = useRef<HTMLButtonElement>(null);
  const restoreFocusRef = useRef(false);
  const [editing, setEditing] = useState(false);
  const [openWindow, setOpenWindow] = useState<'reveal' | 'rotate' | null>(null);
  const manageable = authenticatorName !== undefined;
  const name = authenticatorName ?? 'Authenticator App';

  // Closing the editor removes the control that had focus.
  useEffect(() => {
    if (editing || !restoreFocusRef.current) return;
    restoreFocusRef.current = false;
    renameRef.current?.focus();
  }, [editing]);

  const closeEditor = () => {
    restoreFocusRef.current = true;
    setEditing(false);
  };
  // Stable identities: Modal re-registers its Escape listener when onClose changes.
  const closeWindow = useCallback(() => setOpenWindow(null), []);
  const refreshBehindWindow = useCallback(
    () => onRefreshMFAStatus?.({ keepOnFailure: true }),
    [onRefreshMFAStatus]
  );
  const completeRotation = useCallback(() => {
    setOpenWindow(null);
    onRefreshMFAStatus?.();
  }, [onRefreshMFAStatus]);

  const meta: string[] = [];
  if (addedAt) meta.push(`Added ${new Date(addedAt).toLocaleDateString()}`);
  if (lastUsedAt) meta.push(`Last used ${new Date(lastUsedAt).toLocaleDateString()}`);
  if (backupCodesRemaining !== undefined) {
    const noun = backupCodesRemaining === 1 ? 'backup code' : 'backup codes';
    meta.push(`${backupCodesRemaining} ${noun} remaining`);
  }

  return (
    <div className="mfa-credential-list">
      <div className="mfa-credential-row">
        <div className="mfa-credential-info">
          {editing && onRename ? (
            <TOTPNameEditor name={name} onRename={onRename} onClose={closeEditor} />
          ) : (
            <div className="mfa-credential-title-row">
              <span className="mfa-credential-name">{name}</span>
              <span className="mfa-kind-badge mfa-badge-totp">TOTP</span>
              {manageable && onRename && (
                <button
                  ref={renameRef}
                  type="button"
                  className="btn btn-xs btn-link"
                  onClick={() => setEditing(true)}
                >
                  Rename
                </button>
              )}
            </div>
          )}
          <span className="mfa-credential-meta">{meta.join(' · ')}</span>
        </div>
        <div className="mfa-totp-actions">
          {manageable && (
            <>
              <button
                type="button"
                className="btn btn-sm btn-secondary"
                onClick={() => setOpenWindow('reveal')}
              >
                Reveal
              </button>
              <button
                type="button"
                className="btn btn-sm btn-secondary"
                onClick={() => setOpenWindow('rotate')}
              >
                Rotate
              </button>
            </>
          )}
          {onRevoke && (
            <button
              type="button"
              className="btn btn-sm btn-danger-outline"
              aria-disabled={isSoleFactor ? 'true' : undefined}
              aria-describedby={isSoleFactor ? hintId : undefined}
              onClick={() => {
                if (!isSoleFactor) onRevoke();
              }}
            >
              Revoke
            </button>
          )}
        </div>
      </div>
      {isSoleFactor && (
        <p id={hintId} className="mfa-action-hint">
          A minimum of one authenticator app, passkey, or security key is required on your account
          for security purposes. Add another method before revoking this one
          {manageable ? ', or use Rotate to switch to a new app.' : '.'}
        </p>
      )}
      <React.Suspense fallback={null}>
        {openWindow === 'reveal' && (
          <TOTPRevealModal
            authenticatorName={name}
            onClose={closeWindow}
            onVerified={refreshBehindWindow}
          />
        )}
        {openWindow === 'rotate' && (
          <TOTPRotateModal
            currentName={name}
            hasWebauthn={hasWebauthn}
            emailEnabled={emailEnabled}
            phoneEnabled={phoneEnabled}
            emailPhoneHardened={emailPhoneHardened}
            backupCodesRemaining={backupCodesRemaining}
            onStatusStale={refreshBehindWindow}
            onComplete={completeRotation}
            onClose={closeWindow}
          />
        )}
      </React.Suspense>
    </div>
  );
};

export default TOTPCredentialRow;
