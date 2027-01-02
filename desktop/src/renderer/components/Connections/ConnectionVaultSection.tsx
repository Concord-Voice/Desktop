import React, { useMemo, useState } from 'react';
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
import { useConnectionVaultStore } from '../../stores/ui/connectionVaultStore';

interface ConnectionVaultSectionProps {
  readonly selfHostedEntries: readonly ConnectionCatalogEntry[];
  readonly onRestoreConnect: (origin: string) => void;
}

const STATUS_LABELS: Readonly<Record<string, string>> = {
  disabled: 'Off on this device',
  idle: 'Ready',
  syncing: 'Syncing…',
  synced: 'Synced',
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

/**
 * Opt-in E2EE CVNet connection descriptor backup controls (Desktop#91).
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

  const optedIn = useConnectionVaultStore((s) => s.optedIn);
  const status = useConnectionVaultStore((s) => s.status);
  const remoteVersion = useConnectionVaultStore((s) => s.remoteVersion);
  const entries = useConnectionVaultStore((s) => s.entries);
  const errorMessage = useConnectionVaultStore((s) => s.errorMessage);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const eligible = resolveVaultContext() !== null;
  const restorableEntries = useMemo(
    () => findRestorableEntries(entries, selfHostedEntries),
    [entries, selfHostedEntries]
  );

  if (!eligible) return null;

  const isBusy = status === 'syncing';
  const statusLabel = STATUS_LABELS[status] ?? 'Off on this device';
  const buildLocalDescriptors = () =>
    buildVaultDescriptorsFromCatalog(selfHostedEntries, new Date().toISOString());

  const handleEnable = () => {
    void connectionVaultSyncService.enableBackup(buildLocalDescriptors());
  };

  const handleSyncNow = () => {
    void connectionVaultSyncService.syncNow(buildLocalDescriptors());
  };

  const handleDisableLocal = () => {
    setConfirmRemove(false);
    connectionVaultSyncService.disableLocalSyncOnly();
  };

  const handleRemoveCloud = () => {
    setConfirmRemove(false);
    void connectionVaultSyncService.removeCloudBackup();
  };

  const handleResolveConflict = (strategy: 'merge' | 'keep-remote' | 'overwrite-remote') => {
    void connectionVaultSyncService.resolveConflict(strategy, buildLocalDescriptors());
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
        tokens, cookies, live sessions, endpoint approvals, and machine identities always stay on
        this device.
      </p>
      <p className="connection-vault-privacy">
        <strong>What Concord Voice can observe:</strong> account ownership, when you update the
        backup, and its padded bucket size (4, 16, 64, or 128 KiB). Storage encryption does not
        conceal OIDC sign-in participation between Concord Voice and a self-hosted server.
      </p>
      <p className="connection-vault-privacy">
        <strong>Separate actions:</strong> forgetting a connection locally, turning off backup on
        this device, removing the cloud backup, clearing sign-in/revoking a device session, and
        deleting a server account are independent operations.
      </p>

      {errorMessage && (
        <p className="connections-error-banner" role="alert">
          {errorMessage}
        </p>
      )}

      {status === 'conflict' && (
        <div className="connection-vault-conflict" data-testid="connection-vault-conflict">
          <button
            type="button"
            className="connection-btn connection-btn--primary"
            disabled={isBusy}
            onClick={() => handleResolveConflict('merge')}
          >
            Merge &amp; retry
          </button>
          <button
            type="button"
            className="connection-btn"
            disabled={isBusy}
            onClick={() => handleResolveConflict('keep-remote')}
          >
            Keep cloud copy
          </button>
          <button
            type="button"
            className="connection-btn"
            disabled={isBusy}
            onClick={() => handleResolveConflict('overwrite-remote')}
          >
            Overwrite cloud
          </button>
        </div>
      )}

      <div className="connection-vault-actions">
        {!optedIn && (
          <button
            type="button"
            className="connection-btn connection-btn--primary"
            disabled={isBusy}
            onClick={handleEnable}
          >
            Enable encrypted backup
          </button>
        )}
        {optedIn && (
          <>
            <button
              type="button"
              className="connection-btn connection-btn--primary"
              disabled={isBusy}
              onClick={handleSyncNow}
            >
              Back up now
            </button>
            <button
              type="button"
              className="connection-btn"
              disabled={isBusy}
              onClick={handleDisableLocal}
            >
              Turn off on this device
            </button>
          </>
        )}
        {(optedIn || remoteVersion > 0) && !confirmRemove && (
          <button
            type="button"
            className="connection-btn connection-btn--danger"
            disabled={isBusy}
            onClick={() => setConfirmRemove(true)}
          >
            Remove cloud backup
          </button>
        )}
        {confirmRemove && (
          <div className="connection-vault-confirm" data-testid="connection-vault-confirm-remove">
            <span>Remove encrypted backup from Concord Voice? Local connections stay saved.</span>
            <button
              type="button"
              className="connection-btn connection-btn--danger"
              disabled={isBusy}
              onClick={handleRemoveCloud}
            >
              Confirm remove
            </button>
            <button
              type="button"
              className="connection-btn"
              disabled={isBusy}
              onClick={() => setConfirmRemove(false)}
            >
              Cancel
            </button>
          </div>
        )}
      </div>

      {optedIn && restorableEntries.length > 0 && (
        <div className="connection-vault-restorable" data-testid="connection-vault-restorable">
          <h4 className="connections-section-title">Restored from Cloud Backup</h4>
          <p className="connection-vault-privacy">
            Review and explicitly approve each server below before connecting.
          </p>
          <ul className="connection-vault-list">
            {restorableEntries.map((entry) => (
              <li key={entry.origin} className="connection-vault-item">
                <div className="connection-vault-item-meta">
                  <strong>{entry.label ?? entry.displayName ?? entry.origin}</strong>
                  <span className="connection-vault-item-origin">{entry.origin}</span>
                </div>
                <button
                  type="button"
                  className="connection-btn connection-btn--primary"
                  onClick={() => onRestoreConnect(entry.origin)}
                >
                  Connect &amp; Approve…
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
};

export default ConnectionVaultSection;
