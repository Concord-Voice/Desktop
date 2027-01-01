import React, { useEffect, useState } from 'react';
import type { ConnectionCatalogEntry } from '../../../shared/connectionCatalog';
import type { ServiceId } from '../../../shared/connectionIdentity';
import type { PresentationActionKind } from '../../../shared/presentationIndex';
import { bootConnection } from '../../services/system/bootConnection';
import { useSettingsOverlayStore } from '../../stores/ui/settingsOverlayStore';
import { useSettingsNavStore } from '../../stores/ui/settingsNavStore';
import './OwningServiceSelector.css';

export function connectionDisplayLabel(entry: ConnectionCatalogEntry): string {
  if (entry.label?.trim()) return entry.label.trim();
  if (entry.displayName?.trim()) return entry.displayName.trim();
  if (entry.kind === 'saas') return 'Concord Voice';
  try {
    return new URL(entry.origin).host;
  } catch {
    return entry.origin;
  }
}

export function useOwningServicesCatalog(isOpen: boolean): {
  readonly localServiceId: ServiceId | null;
  readonly entries: readonly ConnectionCatalogEntry[];
  readonly hasSelfHosted: boolean;
} {
  const boot = bootConnection();
  const localServiceId = boot.mode === 'connection' ? boot.identity.serviceId : null;
  const [entries, setEntries] = useState<readonly ConnectionCatalogEntry[]>([]);

  useEffect(() => {
    if (!isOpen) return;
    const listFn = globalThis.electron?.connection?.list;
    if (!listFn) return;
    let active = true;
    void listFn()
      .then((res) => {
        if (active && res.status === 'ok') {
          setEntries(res.entries);
        }
      })
      .catch(() => {
        /* non-fatal catalog read; falls back to current service only */
      });
    return () => {
      active = false;
    };
  }, [isOpen]);

  const hasSelfHosted = entries.some((entry) => entry.kind === 'selfhost');
  return { localServiceId, entries, hasSelfHosted };
}

/**
 * Hand off a modal action (`create-server`, `join-server`, or `add-friend`) with optional code
 * prefill to another approved service connection.
 *
 * Calls `presentation:routeAction` FIRST while the caller is still foreground (calling
 * `connection:open` first would switch foreground away and cause `app-global-mutate` to refuse
 * with `not-foreground`). Only falls back to `connection:open` when the target is not live yet.
 */
export async function routeActionToService(
  serviceId: ServiceId,
  action: PresentationActionKind,
  code?: string
): Promise<boolean> {
  const routeFn = globalThis.electron?.presentation?.routeAction;
  const openFn = globalThis.electron?.connection?.open;
  if (routeFn) {
    const routed = await routeFn({
      serviceId,
      action,
      ...(code !== undefined ? { code } : {}),
    });
    if (routed) return true;
  }
  if (!openFn) return false;
  const opened = await openFn(serviceId);
  return opened.status === 'opened';
}

function connectionStatusLabel(entry: ConnectionCatalogEntry): string {
  if (entry.isForeground) return 'Active';
  if (entry.authRequired) return 'Sign-in required';
  if (entry.isLive) return 'Open';
  return 'Offline';
}

export function openConnectionsOnboarding(): void {
  useSettingsNavStore.getState().requestFocus('connections', 'section-self-hosted-connections');
  useSettingsOverlayStore.getState().openSettings('app');
}

interface OwningServiceSelectorProps {
  id: string;
  label: string;
  entries: readonly ConnectionCatalogEntry[];
  selectedServiceId: ServiceId | null;
  onSelect: (serviceId: ServiceId) => void;
  disabled?: boolean;
}

export const OwningServiceSelector: React.FC<OwningServiceSelectorProps> = ({
  id,
  label,
  entries,
  selectedServiceId,
  onSelect,
  disabled = false,
}) => {
  const hasSelfHosted = entries.some((entry) => entry.kind === 'selfhost');
  if (!hasSelfHosted) return null;

  return (
    <div className="owning-service-selector">
      <label htmlFor={id} className="owning-service-label">
        {label}
      </label>
      <select
        id={id}
        className="owning-service-select"
        value={selectedServiceId ?? ''}
        disabled={disabled}
        onChange={(e) => onSelect(e.target.value as ServiceId)}
      >
        {entries.map((entry) => {
          const name = connectionDisplayLabel(entry);
          const status = connectionStatusLabel(entry);
          return (
            <option key={entry.serviceId} value={entry.serviceId}>
              {name} ({status})
            </option>
          );
        })}
      </select>
    </div>
  );
};
