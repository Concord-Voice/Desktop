import React, { useEffect, useRef, useState } from 'react';
import type { ConnectionCatalogEntry } from '../../../shared/connectionCatalog';
import {
  useConnectionsCatalog,
  type ConnectionsCatalogState,
} from '../../hooks/useConnectionsCatalog';
import ServerInput from '../Auth/ServerInput';
import { ConnectionCard } from './ConnectionCard';
import { ConnectionVaultSection } from './ConnectionVaultSection';
import './ConnectionsManager.css';

interface ConnectionsManagerProps {
  readonly mode: 'settings' | 'pre-login';
  readonly onConnect?: (serverUrl: string) => void;
  readonly onBack?: () => void;
  readonly onJoinConcordVoice?: () => void;
}

interface SelfHostedConnectionsSectionProps {
  readonly catalog: ConnectionsCatalogState;
  readonly entries: readonly ConnectionCatalogEntry[];
  readonly mode: 'settings' | 'pre-login';
}

const SelfHostedConnectionsSection: React.FC<SelfHostedConnectionsSectionProps> = ({
  catalog,
  entries,
  mode,
}) => (
  <section id="section-self-hosted-connections" className="connections-section">
    <h3 className="connections-section-title">Self-Hosted Connections</h3>
    {catalog.loading && <p className="connections-empty">Loading saved connections…</p>}
    {!catalog.loading && entries.length === 0 && (
      <p className="connections-empty">
        No self-hosted connections saved yet. Add a server address below to get started.
      </p>
    )}
    {!catalog.loading && entries.length > 0 && (
      <div className="connections-list">
        {entries.map((entry) => (
          <ConnectionCard
            key={entry.serviceId}
            entry={entry}
            isChecking={catalog.checkingIds.has(entry.serviceId)}
            isBusy={catalog.busyId === entry.serviceId}
            mode={mode}
            onOpen={(id) => void catalog.openConnection(id)}
            onCheck={(id) => void catalog.checkReachability(id)}
            onSaveLabel={catalog.setLabel}
            onClearSignIn={(id) => void catalog.clearSignIn(id)}
            onForget={(id) => void catalog.forgetConnection(id)}
          />
        ))}
      </div>
    )}
  </section>
);

interface AddConnectionSectionProps {
  readonly showAddForm: boolean;
  readonly mode: 'settings' | 'pre-login';
  readonly hasSavedSelfHosted: boolean;
  readonly initialUrl?: string;
  readonly onShowAddForm: () => void;
  readonly onHideAddForm: () => void;
  readonly onConnected: (url: string) => void;
  readonly onBack?: () => void;
}

const AddConnectionSection: React.FC<AddConnectionSectionProps> = ({
  showAddForm,
  mode,
  hasSavedSelfHosted,
  initialUrl,
  onShowAddForm,
  onHideAddForm,
  onConnected,
  onBack,
}) => {
  const sectionRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const el = sectionRef.current;
    if (!el || !showAddForm || !hasSavedSelfHosted) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        event.preventDefault();
        onHideAddForm();
      }
    };
    el.addEventListener('keydown', handleKeyDown);
    return () => el.removeEventListener('keydown', handleKeyDown);
  }, [showAddForm, hasSavedSelfHosted, onHideAddForm]);

  return (
    <section ref={sectionRef} id="section-add-connection" className="connections-section">
      <h3 className="connections-section-title">Add Connection</h3>
      {!showAddForm && (
        <div className="connections-footer-actions">
          <button
            type="button"
            className="connection-btn connection-btn--primary"
            onClick={onShowAddForm}
          >
            Add self-hosted server
          </button>
        </div>
      )}
      {showAddForm && (
        <div className="connections-add-panel">
          <ServerInput
            key={initialUrl ?? 'new'}
            initialUrl={initialUrl}
            onConnect={onConnected}
            onBack={() => {
              if (mode === 'pre-login' && !hasSavedSelfHosted && onBack) {
                onBack();
              } else {
                onHideAddForm();
              }
            }}
          />
        </div>
      )}
    </section>
  );
};

/**
 * Shared Connections manager used by both Settings > Connections and the
 * pre-login Self-Hosted flow (Desktop#88).
 */
export const ConnectionsManager: React.FC<ConnectionsManagerProps> = ({
  mode,
  onConnect,
  onBack,
  onJoinConcordVoice,
}) => {
  const catalog = useConnectionsCatalog();
  const [showAddForm, setShowAddForm] = useState(mode === 'pre-login');
  const [prefillUrl, setPrefillUrl] = useState<string | undefined>(undefined);

  const saasEntry = catalog.entries.find((entry) => entry.kind === 'saas') ?? null;
  const selfHostedEntries = catalog.entries.filter((entry) => entry.kind === 'selfhost');
  const hasSavedSelfHosted = selfHostedEntries.length > 0;

  const handleServerConnected = (url: string) => {
    void catalog.refresh();
    setShowAddForm(false);
    setPrefillUrl(undefined);
    if (onConnect) {
      onConnect(url);
    }
  };

  const handleRestoreConnect = (origin: string) => {
    setPrefillUrl(origin);
    setShowAddForm(true);
  };

  const handleJoinConcordVoice = () => {
    if (onJoinConcordVoice) {
      onJoinConcordVoice();
      return;
    }
    void catalog.joinConcordVoice();
  };

  return (
    <div
      className={`connections-manager connections-manager--${mode}`}
      data-testid="connections-manager"
    >
      <div className="connections-manager-header">
        <h2 className="connections-manager-title">Connections</h2>
        <p className="connections-manager-subtitle">
          Manage your Concord Voice account and locally approved self-hosted services. Server labels
          and saved profiles stay on this device by default.
        </p>
      </div>

      {catalog.errorMessage && (
        <p className="connections-error-banner" role="alert">
          {catalog.errorMessage}
        </p>
      )}
      <p className="connections-live-status" role="status" aria-live="polite">
        {catalog.statusMessage}
      </p>

      {!catalog.supported && (
        <p className="connections-empty">
          Saved connection management is unavailable in this app version. You can still connect to a
          self-hosted server below.
        </p>
      )}

      {catalog.supported && saasEntry && (
        <section id="section-concord-voice" className="connections-section">
          <h3 className="connections-section-title">Concord Voice</h3>
          <ConnectionCard
            entry={saasEntry}
            isChecking={catalog.checkingIds.has(saasEntry.serviceId)}
            isBusy={catalog.busyId === saasEntry.serviceId}
            mode={mode}
            onOpen={(id) => void catalog.openConnection(id)}
            onCheck={(id) => void catalog.checkReachability(id)}
            onSaveLabel={catalog.setLabel}
            onClearSignIn={(id) => void catalog.clearSignIn(id)}
            onForget={(id) => void catalog.forgetConnection(id)}
            onJoinConcordVoice={handleJoinConcordVoice}
          />
        </section>
      )}

      {catalog.supported && (
        <SelfHostedConnectionsSection catalog={catalog} entries={selfHostedEntries} mode={mode} />
      )}

      {mode === 'settings' && (
        <ConnectionVaultSection
          selfHostedEntries={selfHostedEntries}
          onRestoreConnect={handleRestoreConnect}
        />
      )}

      <AddConnectionSection
        showAddForm={showAddForm}
        mode={mode}
        hasSavedSelfHosted={hasSavedSelfHosted}
        initialUrl={prefillUrl}
        onShowAddForm={() => {
          setPrefillUrl(undefined);
          setShowAddForm(true);
        }}
        onHideAddForm={() => {
          setPrefillUrl(undefined);
          setShowAddForm(false);
        }}
        onConnected={handleServerConnected}
        onBack={onBack}
      />

      {mode === 'pre-login' && onBack && (
        <div className="connections-footer-actions">
          <button type="button" className="connection-btn" onClick={onBack}>
            ← Back to Connection Options
          </button>
          <button
            type="button"
            className="connection-btn connection-btn--primary"
            onClick={handleJoinConcordVoice}
          >
            Join Concord Voice
          </button>
        </div>
      )}
    </div>
  );
};

export default ConnectionsManager;
