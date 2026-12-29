import React, { useState } from 'react';
import {
  CONNECTION_PERSISTENCE_LABEL,
  CONNECTION_STATUS_COPY,
  deriveConnectionStatus,
  type ConnectionCatalogEntry,
} from '../../../shared/connectionCatalog';
import { useUserStore } from '../../stores/auth/userStore';
import { bootConnection } from '../../services/system/bootConnection';

interface ConnectionCardProps {
  readonly entry: ConnectionCatalogEntry;
  readonly isChecking: boolean;
  readonly isBusy: boolean;
  readonly mode: 'settings' | 'pre-login';
  readonly onOpen: (serviceId: string) => void;
  readonly onCheck: (serviceId: string) => void;
  readonly onSaveLabel: (serviceId: string, label: string | null) => Promise<boolean>;
  readonly onClearSignIn: (serviceId: string) => void;
  readonly onForget: (serviceId: string) => void;
  readonly onJoinConcordVoice?: () => void;
}

function formatName(entry: ConnectionCatalogEntry): string {
  if (entry.kind === 'saas') return 'Concord Voice';
  return entry.label ?? entry.displayName ?? entry.origin;
}

function isViewingSaasDocument(): boolean {
  const boot = bootConnection();
  return boot.mode === 'legacy' || (boot.mode === 'connection' && boot.identity.kind === 'saas');
}

export const ConnectionCard: React.FC<ConnectionCardProps> = ({
  entry,
  isChecking,
  isBusy,
  mode,
  onOpen,
  onCheck,
  onSaveLabel,
  onClearSignIn,
  onForget,
  onJoinConcordVoice,
}) => {
  const [editing, setEditing] = useState(false);
  const [draftLabel, setDraftLabel] = useState(entry.label ?? '');
  const currentUser = useUserStore((s) => s.user);
  const status = deriveConnectionStatus(entry, isChecking);
  const statusInfo = CONNECTION_STATUS_COPY[status];
  const persistenceLabel = CONNECTION_PERSISTENCE_LABEL[entry.persistence];
  const title = formatName(entry);
  const targetDesc = `${title} (${entry.origin})`;
  const showSaasIdentity = entry.kind === 'saas' && isViewingSaasDocument() && currentUser !== null;

  const commitLabel = async () => {
    const trimmed = draftLabel.trim();
    const ok = await onSaveLabel(entry.serviceId, trimmed.length > 0 ? trimmed : null);
    if (ok) setEditing(false);
  };

  const handleLabelKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      // Keep Escape inside the inline edit without closing the Settings <dialog>.
      event.stopPropagation();
      event.preventDefault();
      setDraftLabel(entry.label ?? '');
      setEditing(false);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      void commitLabel();
    }
  };

  return (
    <article className="connection-card" aria-label={targetDesc}>
      <div className="connection-card-header">
        <div className="connection-card-identity">
          <div className="connection-card-title-row">
            <h3 className="connection-card-title">{title}</h3>
            <span
              className={`connection-pill connection-pill--${status}`}
              title={statusInfo.detail}
            >
              {statusInfo.label}
            </span>
            <span className="connection-pill connection-pill--persistence">{persistenceLabel}</span>
            {entry.isForeground && (
              <span className="connection-pill connection-pill--active">Current</span>
            )}
          </div>
          <p className="connection-card-origin">{entry.origin}</p>
          {showSaasIdentity && (
            <p className="connection-card-account">
              Signed in as {currentUser.display_name || currentUser.username}
            </p>
          )}
          <p className="connection-card-status-detail">{statusInfo.detail}</p>
        </div>
      </div>

      {editing && (
        <div className="connection-card-edit">
          <label htmlFor={`connection-label-${entry.serviceId}`} className="connection-field-label">
            Local label (stored on this device only)
          </label>
          <div className="connection-card-edit-row">
            <input
              id={`connection-label-${entry.serviceId}`}
              type="text"
              className="connection-label-input"
              maxLength={64}
              value={draftLabel}
              placeholder={entry.displayName ?? 'Optional nickname'}
              onChange={(e) => setDraftLabel(e.target.value)}
              onKeyDown={handleLabelKeyDown}
              autoFocus
            />
            <button
              type="button"
              className="connection-btn connection-btn--primary"
              disabled={isBusy}
              onClick={() => void commitLabel()}
            >
              Save label
            </button>
            <button
              type="button"
              className="connection-btn"
              onClick={() => {
                setDraftLabel(entry.label ?? '');
                setEditing(false);
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      <div className="connection-card-actions">
        {entry.kind === 'saas' ? (
          <>
            {!entry.isForeground && (
              <button
                type="button"
                className="connection-btn connection-btn--primary"
                disabled={isBusy}
                aria-label={
                  entry.hasActiveSession
                    ? 'Switch to Concord Voice'
                    : 'Join Concord Voice (Sign in or create account)'
                }
                onClick={() => {
                  if (onJoinConcordVoice) {
                    onJoinConcordVoice();
                  } else {
                    onOpen(entry.serviceId);
                  }
                }}
              >
                {entry.hasActiveSession ? 'Switch to Concord Voice' : 'Join Concord Voice'}
              </button>
            )}
            <button
              type="button"
              className="connection-btn"
              disabled={isChecking || isBusy}
              aria-label={`Check status for ${targetDesc}`}
              onClick={() => onCheck(entry.serviceId)}
            >
              {isChecking ? 'Checking…' : 'Check status'}
            </button>
          </>
        ) : (
          <>
            {!entry.isForeground && (
              <button
                type="button"
                className="connection-btn connection-btn--primary"
                disabled={isBusy}
                aria-label={`Open ${targetDesc}`}
                onClick={() => onOpen(entry.serviceId)}
              >
                {mode === 'pre-login' ? 'Use server' : 'Switch to connection'}
              </button>
            )}
            <button
              type="button"
              className="connection-btn"
              disabled={isChecking || isBusy}
              aria-label={`Check status for ${targetDesc}`}
              onClick={() => onCheck(entry.serviceId)}
            >
              {isChecking ? 'Checking…' : 'Check status'}
            </button>
            {status === 'incompatible' && (
              <button
                type="button"
                className="connection-btn"
                onClick={() => void globalThis.electron?.checkForUpdates?.()}
              >
                Check for Updates
              </button>
            )}
            {!editing && (
              <button
                type="button"
                className="connection-btn"
                disabled={isBusy}
                aria-label={`Rename ${targetDesc}`}
                onClick={() => {
                  setDraftLabel(entry.label ?? '');
                  setEditing(true);
                }}
              >
                Rename
              </button>
            )}
            {entry.persistence !== 'signed-out' && (
              <button
                type="button"
                className="connection-btn"
                disabled={isBusy}
                aria-label={`Clear remembered sign-in for ${targetDesc}`}
                onClick={() => onClearSignIn(entry.serviceId)}
              >
                Clear sign-in
              </button>
            )}
            <button
              type="button"
              className="connection-btn connection-btn--danger"
              disabled={isBusy}
              aria-label={`Forget ${targetDesc}`}
              onClick={() => onForget(entry.serviceId)}
            >
              Forget
            </button>
          </>
        )}
      </div>
    </article>
  );
};
