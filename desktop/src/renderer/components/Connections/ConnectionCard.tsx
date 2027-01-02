import React, { useRef, useState } from 'react';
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

interface LabelEditorProps {
  readonly serviceId: string;
  readonly placeholder: string;
  readonly draftLabel: string;
  readonly isBusy: boolean;
  readonly onChange: (value: string) => void;
  readonly onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void;
  readonly onSave: () => void;
  readonly onCancel: () => void;
}

const ConnectionLabelEditor: React.FC<LabelEditorProps> = ({
  serviceId,
  placeholder,
  draftLabel,
  isBusy,
  onChange,
  onKeyDown,
  onSave,
  onCancel,
}) => (
  <div className="connection-card-edit">
    <label htmlFor={`connection-label-${serviceId}`} className="connection-field-label">
      Local label (stored on this device only)
    </label>
    <div className="connection-card-edit-row">
      <input
        id={`connection-label-${serviceId}`}
        type="text"
        className="connection-label-input"
        maxLength={64}
        value={draftLabel}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        autoFocus
      />
      <button
        type="button"
        className="connection-btn connection-btn--primary"
        disabled={isBusy}
        onClick={onSave}
      >
        Save label
      </button>
      <button type="button" className="connection-btn" onClick={onCancel}>
        Cancel
      </button>
    </div>
  </div>
);

interface SaasCardActionsProps {
  readonly entry: ConnectionCatalogEntry;
  readonly targetDesc: string;
  readonly isChecking: boolean;
  readonly isBusy: boolean;
  readonly onOpen: (serviceId: string) => void;
  readonly onCheck: (serviceId: string) => void;
  readonly onJoinConcordVoice?: () => void;
}

const SaasCardActions: React.FC<SaasCardActionsProps> = ({
  entry,
  targetDesc,
  isChecking,
  isBusy,
  onOpen,
  onCheck,
  onJoinConcordVoice,
}) => {
  const joinLabel = entry.hasActiveSession
    ? 'Switch to Concord Voice'
    : 'Join Concord Voice (Sign in or create account)';
  const joinText = entry.hasActiveSession ? 'Switch to Concord Voice' : 'Join Concord Voice';
  const handleJoin = () => {
    if (onJoinConcordVoice) {
      onJoinConcordVoice();
    } else {
      onOpen(entry.serviceId);
    }
  };

  return (
    <>
      {!entry.isForeground && (
        <button
          type="button"
          className="connection-btn connection-btn--primary"
          disabled={isBusy}
          aria-label={joinLabel}
          onClick={handleJoin}
        >
          {joinText}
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
  );
};

interface SelfHostedCardActionsProps {
  readonly entry: ConnectionCatalogEntry;
  readonly status: ReturnType<typeof deriveConnectionStatus>;
  readonly targetDesc: string;
  readonly isChecking: boolean;
  readonly isBusy: boolean;
  readonly editing: boolean;
  readonly confirmingClearSignIn: boolean;
  readonly mode: 'settings' | 'pre-login';
  readonly renameButtonRef: React.RefObject<HTMLButtonElement | null>;
  readonly clearSignInButtonRef: React.RefObject<HTMLButtonElement | null>;
  readonly onOpen: (serviceId: string) => void;
  readonly onCheck: (serviceId: string) => void;
  readonly onStartRename: () => void;
  readonly onRequestClearSignIn: () => void;
  readonly onForget: (serviceId: string) => void;
}

const SelfHostedCardActions: React.FC<SelfHostedCardActionsProps> = ({
  entry,
  status,
  targetDesc,
  isChecking,
  isBusy,
  editing,
  confirmingClearSignIn,
  mode,
  renameButtonRef,
  clearSignInButtonRef,
  onOpen,
  onCheck,
  onStartRename,
  onRequestClearSignIn,
  onForget,
}) => (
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
        aria-label={`Check for updates for ${targetDesc}`}
        onClick={() => void globalThis.electron?.checkForUpdates?.()}
      >
        Check for Updates
      </button>
    )}
    {!editing && (
      <button
        ref={renameButtonRef}
        type="button"
        className="connection-btn"
        disabled={isBusy}
        aria-label={`Rename ${targetDesc}`}
        onClick={onStartRename}
      >
        Rename
      </button>
    )}
    {entry.persistence !== 'signed-out' && !confirmingClearSignIn && (
      <button
        ref={clearSignInButtonRef}
        type="button"
        className="connection-btn"
        disabled={isBusy}
        aria-label={`Clear remembered sign-in for ${targetDesc}`}
        onClick={onRequestClearSignIn}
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
);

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
  const [confirmingClearSignIn, setConfirmingClearSignIn] = useState(false);
  const [draftLabel, setDraftLabel] = useState(entry.label ?? '');
  const renameButtonRef = useRef<HTMLButtonElement | null>(null);
  const clearSignInButtonRef = useRef<HTMLButtonElement | null>(null);
  const currentUser = useUserStore((s) => s.user);
  const status = deriveConnectionStatus(entry, isChecking);
  const statusInfo = CONNECTION_STATUS_COPY[status];
  const persistenceLabel = CONNECTION_PERSISTENCE_LABEL[entry.persistence];
  const title = formatName(entry);
  const targetDesc = `${title} (${entry.origin})`;
  const showSaasIdentity = entry.kind === 'saas' && isViewingSaasDocument() && currentUser !== null;

  const restoreRenameFocus = () => {
    setTimeout(() => renameButtonRef.current?.focus(), 0);
  };

  const cancelClearSignIn = () => {
    setConfirmingClearSignIn(false);
    setTimeout(() => clearSignInButtonRef.current?.focus(), 0);
  };

  const handleClearConfirmKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'Escape') {
      // Keep Escape inside the inline confirmation without closing the Settings <dialog>.
      event.stopPropagation();
      event.preventDefault();
      cancelClearSignIn();
    }
  };

  const commitLabel = async () => {
    const trimmed = draftLabel.trim();
    const ok = await onSaveLabel(entry.serviceId, trimmed.length > 0 ? trimmed : null);
    if (ok) {
      setEditing(false);
      restoreRenameFocus();
    }
  };

  const cancelEdit = () => {
    setDraftLabel(entry.label ?? '');
    setEditing(false);
    restoreRenameFocus();
  };

  const handleLabelKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      // Keep Escape inside the inline edit without closing the Settings <dialog>.
      event.stopPropagation();
      event.preventDefault();
      cancelEdit();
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
        <ConnectionLabelEditor
          serviceId={entry.serviceId}
          placeholder={entry.displayName ?? 'Optional nickname'}
          draftLabel={draftLabel}
          isBusy={isBusy}
          onChange={setDraftLabel}
          onKeyDown={handleLabelKeyDown}
          onSave={() => void commitLabel()}
          onCancel={cancelEdit}
        />
      )}

      {confirmingClearSignIn && (
        <fieldset
          className="connection-vault-confirm"
          aria-label={`Confirm clear remembered sign-in for ${targetDesc}`}
          data-testid={`connection-confirm-clear-sign-in-${entry.serviceId}`}
        >
          <span>
            Clear remembered sign-in and revoke this device&apos;s session for {title}? The server
            stays approved on this device; your cloud backup and server account are unchanged.
          </span>
          <button
            type="button"
            className="connection-btn connection-btn--danger"
            disabled={isBusy}
            onKeyDown={handleClearConfirmKeyDown}
            onClick={() => {
              setConfirmingClearSignIn(false);
              onClearSignIn(entry.serviceId);
            }}
          >
            Confirm clear sign-in
          </button>
          <button
            type="button"
            className="connection-btn"
            autoFocus
            onKeyDown={handleClearConfirmKeyDown}
            onClick={cancelClearSignIn}
          >
            Cancel
          </button>
        </fieldset>
      )}

      <div className="connection-card-actions">
        {entry.kind === 'saas' ? (
          <SaasCardActions
            entry={entry}
            targetDesc={targetDesc}
            isChecking={isChecking}
            isBusy={isBusy}
            onOpen={onOpen}
            onCheck={onCheck}
            onJoinConcordVoice={onJoinConcordVoice}
          />
        ) : (
          <SelfHostedCardActions
            entry={entry}
            status={status}
            targetDesc={targetDesc}
            isChecking={isChecking}
            isBusy={isBusy}
            editing={editing}
            confirmingClearSignIn={confirmingClearSignIn}
            mode={mode}
            renameButtonRef={renameButtonRef}
            clearSignInButtonRef={clearSignInButtonRef}
            onOpen={onOpen}
            onCheck={onCheck}
            onStartRename={() => {
              setDraftLabel(entry.label ?? '');
              setEditing(true);
            }}
            onRequestClearSignIn={() => setConfirmingClearSignIn(true)}
            onForget={onForget}
          />
        )}
      </div>
    </article>
  );
};
