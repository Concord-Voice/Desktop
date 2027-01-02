import React, { useMemo, useRef, useState } from 'react';
import type { ConnectionCatalogEntry } from '../../../shared/connectionCatalog';
import {
  buildVaultDescriptorsFromCatalog,
  type ConnectionVaultDescriptor,
} from '../../../shared/connectionVault';
import {
  connectionVaultSyncService,
  resolveVaultContext,
} from '../../services/system/connectionVaultSync';
import { useUserStore } from '../../stores/auth/userStore';
import { useClientConfigStore } from '../../stores/ui/clientConfigStore';
import {
  useConnectionVaultStore,
  type ConnectionVaultStatus,
  type DeviceVaultMode,
  type PendingTransitionFrom,
} from '../../stores/ui/connectionVaultStore';

interface ConnectionVaultSectionProps {
  readonly selfHostedEntries: readonly ConnectionCatalogEntry[];
  readonly onRestoreConnect: (origin: string) => void;
}

const STATUS_LABELS: Readonly<Record<ConnectionVaultStatus, string>> = {
  awaiting_choice: 'Choice needed on this device',
  start_fresh: 'Start Fresh · Local only',
  idle: 'Restore & Sync · Ready',
  syncing: 'Syncing…',
  synced: 'Restore & Sync · Synced',
  conflict: 'Conflict needs your choice',
  error: 'Sync error',
  unavailable: 'Unavailable',
};

function findRestorableEntries(
  remoteEntries: readonly ConnectionVaultDescriptor[],
  localEntries: readonly ConnectionCatalogEntry[]
): ConnectionVaultDescriptor[] {
  const localOrigins = new Set(localEntries.map((entry) => entry.origin));
  return remoteEntries.filter((entry) => !entry.deletedAt && !localOrigins.has(entry.origin));
}

function formatAccountHint(entry: ConnectionVaultDescriptor): string | null {
  const ref = entry.accountRef;
  if (!ref) return null;
  if (ref.authMethod === 'cvnet-oidc') {
    const userPart = ref.username ? ` (${ref.username})` : '';
    return `Concord Voice SSO${userPart} — signs in to your existing server account with a fresh device session; no new signup or invite needed.`;
  }
  if (ref.username) {
    return `Account: ${ref.username} — sign in fresh on this device.`;
  }
  return null;
}

interface AwaitingChoiceControlsProps {
  readonly isBusy: boolean;
  readonly onRestore: () => void;
  readonly onStartFresh: () => void;
}

const AwaitingChoiceControls: React.FC<AwaitingChoiceControlsProps> = ({
  isBusy,
  onRestore,
  onStartFresh,
}) => (
  <div className="connection-vault-actions" data-testid="vault-awaiting-choice">
    <p className="connection-vault-privacy">
      This device has not chosen a connection-backup mode for this Concord Voice account yet. No
      backup data has been read, uploaded, or deleted.
    </p>
    <button
      type="button"
      className="connection-btn connection-btn--primary"
      data-testid="vault-choose-restore"
      disabled={isBusy}
      onClick={onRestore}
    >
      Restore Existing Connections
    </button>
    <button
      type="button"
      className="connection-btn"
      data-testid="vault-choose-start-fresh"
      disabled={isBusy}
      onClick={onStartFresh}
    >
      Start Fresh (This Device Only)
    </button>
  </div>
);

interface StartFreshControlsProps {
  readonly isBusy: boolean;
  readonly onSwitchToRestore: () => void;
}

const StartFreshControls: React.FC<StartFreshControlsProps> = ({ isBusy, onSwitchToRestore }) => (
  <div className="connection-vault-actions" data-testid="vault-start-fresh">
    <p className="connection-vault-privacy">
      This device keeps an independent local connection library. It will never read, overwrite, or
      delete your Concord Voice cloud backup across restarts or normal settings sync.
    </p>
    <button
      type="button"
      className="connection-btn"
      data-testid="vault-switch-to-restore"
      disabled={isBusy}
      onClick={onSwitchToRestore}
    >
      Switch to Restore &amp; Sync…
    </button>
  </div>
);

interface VaultConflictControlsProps {
  readonly isBusy: boolean;
  readonly hasLocalEntries: boolean;
  readonly pendingTransitionFrom: PendingTransitionFrom;
  readonly onResolve: (strategy: 'merge' | 'keep-remote' | 'overwrite-remote') => void;
  readonly onCancelTransition: () => void;
}

const VaultConflictControls: React.FC<VaultConflictControlsProps> = ({
  isBusy,
  hasLocalEntries,
  pendingTransitionFrom,
  onResolve,
  onCancelTransition,
}) => {
  const cancelLabel = pendingTransitionFrom === 'start_fresh' ? 'Stay on Start Fresh' : 'Cancel';
  return (
    <section
      className="connection-vault-conflict"
      aria-label="Resolve connection backup conflict"
      data-testid="connection-vault-conflict"
    >
      <button
        type="button"
        className="connection-btn connection-btn--primary"
        disabled={isBusy}
        onClick={() => onResolve('merge')}
      >
        Merge local &amp; cloud
      </button>
      <button
        type="button"
        className="connection-btn"
        disabled={isBusy}
        onClick={() => onResolve('keep-remote')}
      >
        Keep cloud copy
      </button>
      <button
        type="button"
        className="connection-btn"
        disabled={isBusy || !hasLocalEntries}
        title={
          hasLocalEntries
            ? undefined
            : 'Add at least one local server before overwriting the cloud backup.'
        }
        onClick={() => onResolve('overwrite-remote')}
      >
        Overwrite cloud
      </button>
      {pendingTransitionFrom !== null && (
        <button
          type="button"
          className="connection-btn"
          data-testid="vault-cancel-transition"
          disabled={isBusy}
          onClick={onCancelTransition}
        >
          {cancelLabel}
        </button>
      )}
    </section>
  );
};

interface RestoreSyncControlsProps {
  readonly isBusy: boolean;
  readonly canUpload: boolean;
  readonly confirmRemove: boolean;
  readonly removeTriggerRef: React.RefObject<HTMLButtonElement | null>;
  readonly onSyncNow: () => void;
  readonly onRefresh: () => void;
  readonly onSwitchToStartFresh: () => void;
  readonly onRequestRemove: () => void;
  readonly onCancelRemove: () => void;
  readonly onConfirmRemove: () => void;
}

const RestoreSyncControls: React.FC<RestoreSyncControlsProps> = ({
  isBusy,
  canUpload,
  confirmRemove,
  removeTriggerRef,
  onSyncNow,
  onRefresh,
  onSwitchToStartFresh,
  onRequestRemove,
  onCancelRemove,
  onConfirmRemove,
}) => {
  const handleConfirmKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      event.preventDefault();
      onCancelRemove();
    }
  };

  return (
    <div className="connection-vault-actions" data-testid="vault-restore-sync">
      <button
        type="button"
        className="connection-btn connection-btn--primary"
        disabled={isBusy || !canUpload}
        onClick={onSyncNow}
      >
        Back up now
      </button>
      <button type="button" className="connection-btn" disabled={isBusy} onClick={onRefresh}>
        Refresh from cloud
      </button>
      <button
        type="button"
        className="connection-btn"
        data-testid="vault-switch-to-start-fresh"
        disabled={isBusy}
        onClick={onSwitchToStartFresh}
      >
        Switch to Start Fresh
      </button>
      {!confirmRemove && (
        <button
          ref={removeTriggerRef}
          type="button"
          className="connection-btn connection-btn--danger"
          disabled={isBusy}
          onClick={onRequestRemove}
        >
          Remove cloud backup
        </button>
      )}
      {confirmRemove && (
        <fieldset
          className="connection-vault-confirm"
          aria-label="Confirm remove cloud connection backup"
          data-testid="connection-vault-confirm-remove"
        >
          <span>
            Remove the encrypted backup from Concord Voice and switch this device to Start Fresh?
            Local connections, device sessions (Settings › Security), and server accounts are not
            deleted.
          </span>
          <button
            type="button"
            className="connection-btn connection-btn--danger"
            disabled={isBusy}
            onKeyDown={handleConfirmKeyDown}
            onClick={onConfirmRemove}
          >
            Confirm remove
          </button>
          <button
            type="button"
            className="connection-btn"
            autoFocus
            onKeyDown={handleConfirmKeyDown}
            onClick={onCancelRemove}
          >
            Cancel
          </button>
        </fieldset>
      )}
    </div>
  );
};

interface RestorableDescriptorsListProps {
  readonly entries: readonly ConnectionVaultDescriptor[];
  readonly onRestoreConnect: (origin: string) => void;
}

const RestorableDescriptorsList: React.FC<RestorableDescriptorsListProps> = ({
  entries,
  onRestoreConnect,
}) => (
  <div className="connection-vault-restorable" data-testid="connection-vault-restorable">
    <h4 className="connections-section-title">Restored from Cloud Backup</h4>
    <p className="connection-vault-privacy">
      Restored servers are never contacted automatically. Review and approve each server below
      individually, then sign in with a fresh device session.
    </p>
    <ul className="connection-vault-list">
      {entries.map((entry) => {
        const hint = formatAccountHint(entry);
        return (
          <li key={entry.origin} className="connection-vault-item">
            <div className="connection-vault-item-meta">
              <strong>{entry.label ?? entry.displayName ?? entry.origin}</strong>
              <span className="connection-vault-item-origin">{entry.origin}</span>
              {hint && <span className="connection-vault-item-hint">{hint}</span>}
            </div>
            <button
              type="button"
              className="connection-btn connection-btn--primary"
              onClick={() => onRestoreConnect(entry.origin)}
            >
              Connect &amp; Approve…
            </button>
          </li>
        );
      })}
    </ul>
  </div>
);

function renderModeBody(params: {
  deviceMode: DeviceVaultMode;
  status: ConnectionVaultStatus;
  isBusy: boolean;
  canUpload: boolean;
  confirmRemove: boolean;
  removeTriggerRef: React.RefObject<HTMLButtonElement | null>;
  onRestore: () => void;
  onStartFresh: () => void;
  onSyncNow: () => void;
  onRefresh: () => void;
  onRequestRemove: () => void;
  onCancelRemove: () => void;
  onConfirmRemove: () => void;
}): React.ReactNode {
  if (params.status === 'conflict') return null;
  if (params.deviceMode === 'awaiting_choice') {
    return (
      <AwaitingChoiceControls
        isBusy={params.isBusy}
        onRestore={params.onRestore}
        onStartFresh={params.onStartFresh}
      />
    );
  }
  if (params.deviceMode === 'start_fresh') {
    return <StartFreshControls isBusy={params.isBusy} onSwitchToRestore={params.onRestore} />;
  }
  return (
    <RestoreSyncControls
      isBusy={params.isBusy}
      canUpload={params.canUpload}
      confirmRemove={params.confirmRemove}
      removeTriggerRef={params.removeTriggerRef}
      onSyncNow={params.onSyncNow}
      onRefresh={params.onRefresh}
      onSwitchToStartFresh={params.onStartFresh}
      onRequestRemove={params.onRequestRemove}
      onCancelRemove={params.onCancelRemove}
      onConfirmRemove={params.onConfirmRemove}
    />
  );
}

/**
 * Opt-in E2EE CVNet connection descriptor backup & explicit per-device
 * Restore / Start Fresh controls (Desktop#91, Desktop#92).
 * Rendered ONLY in Settings > Connections when signed into CVNet with
 * connectionVaultSync enabled. Never rendered on self-hosted instances or pre-login.
 */
export const ConnectionVaultSection: React.FC<ConnectionVaultSectionProps> = ({
  selfHostedEntries,
  onRestoreConnect,
}) => {
  // Subscribe to eligibility inputs so late capability/descriptor/user updates
  // reveal or hide the section reactively without needing an unrelated render.
  useClientConfigStore((s) => s.serverCapabilities);
  useClientConfigStore((s) => s.serviceDescriptor);
  useUserStore((s) => s.user?.id);

  const deviceMode = useConnectionVaultStore((s) => s.deviceMode);
  const status = useConnectionVaultStore((s) => s.status);
  const remoteVersion = useConnectionVaultStore((s) => s.remoteVersion);
  const entries = useConnectionVaultStore((s) => s.entries);
  const pendingTransitionFrom = useConnectionVaultStore((s) => s.pendingTransitionFrom);
  const errorMessage = useConnectionVaultStore((s) => s.errorMessage);
  const infoMessage = useConnectionVaultStore((s) => s.infoMessage);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const removeTriggerRef = useRef<HTMLButtonElement | null>(null);

  const eligible = resolveVaultContext() !== null;
  const restorableEntries = useMemo(
    () => findRestorableEntries(entries, selfHostedEntries),
    [entries, selfHostedEntries]
  );

  if (!eligible) return null;

  const isBusy = status === 'syncing';
  const hasLocalEntries = selfHostedEntries.length > 0;
  const canUpload = hasLocalEntries || entries.length > 0 || remoteVersion > 0;
  const statusLabel = STATUS_LABELS[status];
  const buildLocalDescriptors = () =>
    buildVaultDescriptorsFromCatalog(selfHostedEntries, new Date().toISOString());

  const cancelRemoveWithFocus = () => {
    setConfirmRemove(false);
    setTimeout(() => removeTriggerRef.current?.focus(), 0);
  };

  return (
    <section
      id="section-connection-vault"
      className="connections-section connection-vault-section"
      data-testid="connection-vault-section"
    >
      <div className="connection-vault-header">
        <h3 className="connections-section-title">Encrypted Cloud Backup (Concord Voice)</h3>
        <span className="connection-vault-status" data-testid="connection-vault-status">
          {statusLabel}
          {remoteVersion > 0 ? ` · v${remoteVersion}` : ''}
        </span>
      </div>

      <p className="connection-vault-privacy">
        <strong>Optional end-to-end encrypted backup.</strong> Only server addresses, ports, display
        names, custom labels, and non-secret account references are encrypted (AES-256-GCM in
        fixed-size padded buckets) under your Concord Voice account key. Passwords, rotating refresh
        tokens, cookies, live sessions, endpoint approvals, certificate exceptions, and machine
        identities always stay on this device.
      </p>
      <p className="connection-vault-privacy">
        <strong>What Concord Voice can observe:</strong> account ownership, when you update the
        backup, and its padded bucket size (4, 16, 64, or 128 KiB). Storage encryption does not
        conceal OIDC sign-in participation between Concord Voice and a self-hosted server.
      </p>
      <p className="connection-vault-privacy">
        <strong>Separate actions:</strong> forgetting a connection locally, clearing a remembered
        device sign-in, removing the cloud backup, revoking a device session (Settings › Security),
        and deleting a server account are independent operations.
      </p>

      {errorMessage && (
        <p className="connections-error-banner" role="alert">
          {errorMessage}
        </p>
      )}
      {infoMessage && <output className="connection-vault-privacy">{infoMessage}</output>}

      {status === 'conflict' && (
        <VaultConflictControls
          isBusy={isBusy}
          hasLocalEntries={hasLocalEntries}
          pendingTransitionFrom={pendingTransitionFrom}
          onResolve={(strategy) =>
            void connectionVaultSyncService.resolveConflict(strategy, buildLocalDescriptors())
          }
          onCancelTransition={() => connectionVaultSyncService.cancelPendingModeTransition()}
        />
      )}

      {renderModeBody({
        deviceMode,
        status,
        isBusy,
        canUpload,
        confirmRemove,
        removeTriggerRef,
        onRestore: () =>
          void connectionVaultSyncService.chooseRestoreExistingConnections(buildLocalDescriptors()),
        onStartFresh: () => {
          setConfirmRemove(false);
          connectionVaultSyncService.chooseStartFresh();
        },
        onSyncNow: () => void connectionVaultSyncService.syncNow(buildLocalDescriptors()),
        onRefresh: () => void connectionVaultSyncService.refreshFromCloud(),
        onRequestRemove: () => setConfirmRemove(true),
        onCancelRemove: cancelRemoveWithFocus,
        onConfirmRemove: () => {
          setConfirmRemove(false);
          void connectionVaultSyncService.removeCloudBackup();
        },
      })}

      {deviceMode === 'restore_sync' && restorableEntries.length > 0 && (
        <RestorableDescriptorsList
          entries={restorableEntries}
          onRestoreConnect={onRestoreConnect}
        />
      )}
    </section>
  );
};

export default ConnectionVaultSection;
