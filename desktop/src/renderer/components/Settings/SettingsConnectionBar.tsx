import React, { useState } from 'react';
import {
  SECTION_SCOPE_SUMMARY,
  type SettingsSectionId,
} from '../../../shared/settingsOwnershipRegistry';
import { useConnectionsCatalog } from '../../hooks/useConnectionsCatalog';
import { currentServiceId } from '../../services/system/connectionScope';
import { useClientConfigStore } from '../../stores/ui/clientConfigStore';
import { useDraftSettingsStore } from '../../stores/ui/draftSettingsStore';
import { useServicePreferencesStore } from '../../stores/ui/servicePreferencesStore';
import { CopySettingsModal } from './CopySettingsModal';
import { SettingScopeBadge } from './SettingScopeBadge';

interface SettingsConnectionBarProps {
  readonly activeSection: SettingsSectionId;
}

function entryLabel(entry: {
  kind: string;
  label: string | null;
  displayName: string | null;
  origin: string;
}): string {
  if (entry.kind === 'saas') return 'Concord Voice';
  return entry.label ?? entry.displayName ?? entry.origin;
}

/**
 * Displays the Connection selector dropdown and one-time Copy Settings trigger
 * on Settings modals with connection-owned controls whenever >= 2 connections
 * exist (Self-Hosted#113, DoR §14). Pure client-global modals show a shared notice.
 */
export const SettingsConnectionBar: React.FC<SettingsConnectionBarProps> = ({ activeSection }) => {
  const catalog = useConnectionsCatalog();
  const [copyOpen, setCopyOpen] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const serviceDescriptor = useClientConfigStore((s) => s.serviceDescriptor);
  const sectionScope = SECTION_SCOPE_SUMMARY[activeSection];

  if (!catalog.supported || catalog.entries.length < 2) return null;
  if (sectionScope === 'connections-manager') return null;

  const activeId = currentServiceId();
  const activeEntry = catalog.entries.find((e) => e.serviceId === activeId) ?? catalog.entries[0];
  const otherEntries = catalog.entries.filter(
    (e) => e.serviceId !== activeEntry.serviceId && e.isLive && e.hasActiveSession
  );

  if (sectionScope === 'client-global') {
    return (
      <output className="settings-connection-global-notice" data-testid="settings-global-notice">
        <SettingScopeBadge scope="device" /> Shared across all connections on this device. Hardware
        settings stay local to this machine.
      </output>
    );
  }

  const handleSwitch = async (targetServiceId: string) => {
    if (!targetServiceId || targetServiceId === activeId) return;
    setSwitchError(null);
    const switchFn = globalThis.electron?.preferences?.switchSettingsConnection;
    if (typeof switchFn !== 'function') {
      void catalog.openConnection(targetServiceId);
      return;
    }
    try {
      const ok = await switchFn(targetServiceId, activeSection);
      if (!ok) {
        setSwitchError('Could not switch to that connection. Your unsaved changes are still here.');
        return;
      }
      useServicePreferencesStore.getState().beginOwnerSwitch();
      useDraftSettingsStore.getState().revert();
    } catch {
      setSwitchError('Could not switch to that connection. Your unsaved changes are still here.');
    }
  };

  const targetConstraints = {
    emailPolicy: serviceDescriptor?.registration?.emailPolicy,
    agePolicy: serviceDescriptor?.registration?.agePolicy,
  };

  return (
    <div className="settings-connection-bar" data-testid="settings-connection-bar">
      <div className="settings-connection-bar-row">
        <label htmlFor="settings-connection-select" className="settings-connection-label">
          Connection
        </label>
        <select
          id="settings-connection-select"
          aria-label="Settings connection profile"
          value={activeEntry.serviceId}
          onChange={(e) => void handleSwitch(e.target.value)}
        >
          {catalog.entries.map((entry) => {
            const unavailable = !entry.isLive && entry.serviceId !== activeEntry.serviceId;
            return (
              <option key={entry.serviceId} value={entry.serviceId} disabled={unavailable}>
                {entryLabel(entry)} ({entry.origin}){unavailable ? ' — not connected' : ''}
              </option>
            );
          })}
        </select>
        {sectionScope === 'mixed' && <SettingScopeBadge scope="connection" />}
        {otherEntries.length > 0 && !copyOpen && (
          <button
            type="button"
            className="connection-btn"
            data-testid="settings-copy-from-btn"
            onClick={() => setCopyOpen(true)}
          >
            Copy settings from…
          </button>
        )}
      </div>

      {switchError && (
        <p className="settings-error-banner" role="alert">
          {switchError}
        </p>
      )}

      {copyOpen && (
        <CopySettingsModal
          open={copyOpen}
          targetLabel={entryLabel(activeEntry)}
          targetConstraints={targetConstraints}
          sources={otherEntries}
          onClose={() => setCopyOpen(false)}
          onApplied={(doc, expectedGen) => {
            if (doc && typeof expectedGen === 'number') {
              useServicePreferencesStore.getState().applyDocument(doc, expectedGen);
            }
          }}
        />
      )}
    </div>
  );
};

export default SettingsConnectionBar;
