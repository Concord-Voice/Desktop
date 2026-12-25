import { useEffect } from 'react';
import { useUpdateStatusStore } from '../../stores/ui/updateStatusStore';

/**
 * Single root subscription to auto-updater lifecycle IPC events.
 * Populates `useUpdateStatusStore` so the discreet Titlebar button,
 * `UpdateModal`, and `Settings → About & Updates` share one source of truth.
 */
export function useUpdateLifecycleListener(): void {
  useEffect(() => {
    const electron = globalThis.electron;
    if (!electron?.onUpdateAvailable) return;

    const cleanups: Array<() => void> = [];

    cleanups.push(
      electron.onUpdateAvailable((info) => {
        useUpdateStatusStore.getState().setAvailable({
          version: info.version,
          releaseDate: info.releaseDate ?? null,
          releaseNotes: typeof info.releaseNotes === 'string' ? info.releaseNotes : null,
        });
      })
    );

    if (electron.onUpdateNotAvailable) {
      cleanups.push(
        electron.onUpdateNotAvailable(() => {
          useUpdateStatusStore.getState().setUpToDate();
        })
      );
    }

    if (electron.onUpdateDownloadProgress) {
      cleanups.push(
        electron.onUpdateDownloadProgress((prog) => {
          useUpdateStatusStore.getState().setDownloadProgress(prog);
        })
      );
    }

    if (electron.onUpdateDownloaded) {
      cleanups.push(
        electron.onUpdateDownloaded((info) => {
          useUpdateStatusStore.getState().setDownloaded(info.version);
        })
      );
    }

    if (electron.onUpdateError) {
      cleanups.push(
        electron.onUpdateError((err) => {
          const message =
            typeof err === 'object' &&
            err !== null &&
            'message' in err &&
            typeof err.message === 'string'
              ? err.message
              : 'Update error';
          useUpdateStatusStore.getState().setError(message);
        })
      );
    }

    if (electron.onUpdateRollback) {
      cleanups.push(
        electron.onUpdateRollback((data) => {
          useUpdateStatusStore.getState().setRollback(data.message);
        })
      );
    }

    return () => {
      for (const cleanup of cleanups) {
        cleanup();
      }
    };
  }, []);
}
