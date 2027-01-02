import { useCallback, useEffect, useState } from 'react';
import {
  CONNECTION_STATUS_COPY,
  deriveConnectionStatus,
  type ConnectionCatalogEntry,
} from '../../shared/connectionCatalog';
import { SAAS_SERVICE_ID } from '../../shared/connectionIdentity';

export interface ConnectionsCatalogState {
  readonly supported: boolean;
  readonly loading: boolean;
  readonly entries: readonly ConnectionCatalogEntry[];
  readonly checkingIds: ReadonlySet<string>;
  readonly busyId: string | null;
  readonly statusMessage: string;
  readonly errorMessage: string;
  readonly refresh: () => Promise<void>;
  readonly openConnection: (serviceId: string) => Promise<boolean>;
  readonly checkReachability: (serviceId: string) => Promise<void>;
  readonly setLabel: (serviceId: string, label: string | null) => Promise<boolean>;
  readonly clearSignIn: (serviceId: string) => Promise<boolean>;
  readonly forgetConnection: (serviceId: string) => Promise<boolean>;
  readonly joinConcordVoice: () => Promise<boolean>;
}

const MUTATION_ERROR_COPY: Record<string, string> = Object.assign(Object.create(null), {
  'not-foreground': 'Bring this connection to the front and try again.',
  'not-approved': 'This server is no longer approved on this device.',
  'invalid-label': 'Enter a shorter label without control characters.',
  'write-failed': 'Could not save the label on this device.',
  'revoke-failed': 'Could not remove this server approval. Try again.',
  busy: 'Another connection action is already in progress. Try again in a moment.',
  limit: 'Close an open connection before opening another (maximum 4 open at once).',
});

function formatMutationError(reason: string): string {
  return MUTATION_ERROR_COPY[reason] ?? 'Could not update this connection. Try again.';
}

/**
 * Shared controller hook for the Connections Manager (Settings > Connections and
 * pre-login Self-Hosted). Feature-detects contract v50 IPC methods so older shells
 * and web builds degrade gracefully without throwing.
 */
export function useConnectionsCatalog(): ConnectionsCatalogState {
  const bridge = globalThis.electron?.connection;
  const supported = typeof bridge?.list === 'function';

  const [loading, setLoading] = useState(supported);
  const [entries, setEntries] = useState<readonly ConnectionCatalogEntry[]>([]);
  const [checkingIds, setCheckingIds] = useState<ReadonlySet<string>>(() => new Set());
  const [busyId, setBusyId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  const refresh = useCallback(async () => {
    const listFn = globalThis.electron?.connection?.list;
    if (typeof listFn !== 'function') {
      setLoading(false);
      return;
    }
    try {
      const result = await listFn();
      if (result.status === 'ok') {
        setEntries(result.entries);
        setErrorMessage('');
      } else {
        setErrorMessage(formatMutationError(result.reason));
      }
    } catch {
      setErrorMessage('Could not load saved connections.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const checkReachability = useCallback(async (serviceId: string) => {
    const checkFn = globalThis.electron?.connection?.checkReachability;
    if (typeof checkFn !== 'function') return;
    setErrorMessage('');
    setCheckingIds((prev) => new Set(prev).add(serviceId));
    try {
      const result = await checkFn(serviceId);
      if (result.status === 'ok') {
        setEntries((prev) =>
          prev.map((entry) =>
            entry.serviceId === serviceId ? { ...entry, reachability: result.reachability } : entry
          )
        );
        const nextStatus = deriveConnectionStatus(
          {
            isLive: false,
            hasActiveSession: false,
            pendingE2EEUnlock: false,
            authRequired: false,
            reachability: result.reachability,
          },
          false
        );
        const suffix = result.cached ? ' (recent check)' : '';
        setStatusMessage(`${CONNECTION_STATUS_COPY[nextStatus].label}${suffix}.`);
      } else {
        setErrorMessage(formatMutationError(result.reason));
      }
    } catch {
      setErrorMessage('Could not check server reachability right now.');
    } finally {
      setCheckingIds((prev) => {
        const next = new Set(prev);
        next.delete(serviceId);
        return next;
      });
    }
  }, []);

  const openConnection = useCallback(
    async (serviceId: string): Promise<boolean> => {
      const openFn = globalThis.electron?.connection?.open;
      if (typeof openFn !== 'function') return false;
      setErrorMessage('');
      setBusyId(serviceId);
      try {
        const result = await openFn(serviceId);
        if (result.status === 'opened') {
          setStatusMessage('Connection opened.');
          await refresh();
          return true;
        }
        setErrorMessage(formatMutationError(result.reason));
        return false;
      } catch {
        setErrorMessage('Could not open this connection.');
        return false;
      } finally {
        setBusyId(null);
      }
    },
    [refresh]
  );

  const setLabel = useCallback(
    async (serviceId: string, label: string | null): Promise<boolean> => {
      const setLabelFn = globalThis.electron?.connection?.setLabel;
      if (typeof setLabelFn !== 'function') return false;
      setErrorMessage('');
      setBusyId(serviceId);
      try {
        const result = await setLabelFn(serviceId, label);
        if (result.status === 'ok') {
          setStatusMessage(label ? 'Label saved on this device.' : 'Label cleared.');
          await refresh();
          return true;
        }
        setErrorMessage(formatMutationError(result.reason));
        return false;
      } catch {
        setErrorMessage('Could not save the label.');
        return false;
      } finally {
        setBusyId(null);
      }
    },
    [refresh]
  );

  const clearSignIn = useCallback(
    async (serviceId: string): Promise<boolean> => {
      const clearFn = globalThis.electron?.connection?.clearSignIn;
      if (typeof clearFn !== 'function') return false;
      setErrorMessage('');
      setBusyId(serviceId);
      try {
        const result = await clearFn(serviceId);
        if (result.status === 'ok') {
          setStatusMessage('Remembered sign-in cleared. The server remains saved.');
          await refresh();
          return true;
        }
        setErrorMessage(formatMutationError(result.reason));
        return false;
      } catch {
        setErrorMessage('Could not clear the saved sign-in.');
        return false;
      } finally {
        setBusyId(null);
      }
    },
    [refresh]
  );

  const forgetConnection = useCallback(
    async (serviceId: string): Promise<boolean> => {
      const forgetFn = globalThis.electron?.connection?.forget;
      if (typeof forgetFn !== 'function') return false;
      setErrorMessage('');
      setBusyId(serviceId);
      try {
        const result = await forgetFn(serviceId);
        if (result.status === 'ok') {
          setStatusMessage('Connection forgotten and approval removed from this device.');
          await refresh();
          return true;
        }
        if (result.reason === 'cancelled') {
          setStatusMessage('Forget connection cancelled.');
          return false;
        }
        setErrorMessage(formatMutationError(result.reason));
        return false;
      } catch {
        setErrorMessage('Could not forget this connection.');
        return false;
      } finally {
        setBusyId(null);
      }
    },
    [refresh]
  );

  const joinConcordVoice = useCallback(async (): Promise<boolean> => {
    const activateFn = globalThis.electron?.connection?.activate;
    if (typeof activateFn !== 'function') return false;
    setErrorMessage('');
    try {
      const activated = await activateFn(SAAS_SERVICE_ID);
      if (activated) {
        setStatusMessage('Switched to Concord Voice. Your self-hosted connections remain active.');
        return true;
      }
      setErrorMessage('Could not switch to Concord Voice right now.');
      return false;
    } catch {
      setErrorMessage('Could not switch to Concord Voice right now.');
      return false;
    }
  }, []);

  return {
    supported,
    loading,
    entries,
    checkingIds,
    busyId,
    statusMessage,
    errorMessage,
    refresh,
    openConnection,
    checkReachability,
    setLabel,
    clearSignIn,
    forgetConnection,
    joinConcordVoice,
  };
}
