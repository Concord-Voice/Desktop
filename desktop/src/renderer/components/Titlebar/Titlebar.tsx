import React, { useEffect, useState } from 'react';
import { AlertTriangle, Download, RefreshCw } from 'lucide-react';
import './Titlebar.css';
import { SPA_VERSION } from '../../config';
import { compactSpaHash, formatClientVersion } from '../../utils/runtime/clientVersion';
import { useUpdateStatusStore } from '../../stores/ui/updateStatusStore';

const RENDERER_SPA_VERSION = compactSpaHash(SPA_VERSION) ? SPA_VERSION : null;

function selectDisplaySpaHash(ipcSpaHash: string | null): string | null {
  return RENDERER_SPA_VERSION ?? ipcSpaHash;
}

export const Titlebar: React.FC = () => {
  // Split state to eliminate the synthesis race: pre-fix code stored a
  // composite VersionInfo and synthesized { appVersion: '' } when onChange
  // fired before get() resolved, briefly rendering 'v' or 'v-<hash>'. The
  // two slices update independently and the formatter gates on appVersion.
  const [appVersion, setAppVersion] = useState<string | null>(null);
  const [spaHash, setSpaHash] = useState<string | null>(RENDERER_SPA_VERSION);
  const updatePhase = useUpdateStatusStore((s) => s.phase);
  const availableVersion = useUpdateStatusStore((s) => s.availableVersion);
  const dismissedVersion = useUpdateStatusStore((s) => s.dismissedVersion);
  const downloadPercent = useUpdateStatusStore((s) => s.progress?.percent ?? null);
  const setUpdateModalOpen = useUpdateStatusStore((s) => s.setUpdateModalOpen);

  const platform =
    typeof navigator === 'undefined'
      ? ''
      : ((navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData
          ?.platform ??
        navigator.platform ??
        '');
  const isMac = platform.toLowerCase().includes('mac');

  useEffect(() => {
    // Defensive `?.` chains: in unit-test environments and during the brief
    // preload-bridge initialization window, `window.electron.version` may not
    // be installed yet. Skipping the fetch + subscription cleanly lets the
    // component render the brand text without crashing.
    const versionApi = globalThis.electron?.version;
    if (!versionApi) {
      return;
    }

    let mounted = true;
    void (async () => {
      try {
        const v = await versionApi.get();
        if (mounted) {
          setAppVersion(v.appVersion);
          setSpaHash(selectDisplaySpaHash(v.spaHash));
        }
      } catch (err) {
        console.error('[Titlebar] failed to fetch version:', (err as Error).message);
      }
    })();

    // onChange writes only spaHash. If it fires before get() resolves,
    // appVersion stays null and formatVersionText returns ''; no broken
    // 'v' or 'v-<hash>' state is ever rendered.
    const unsubscribe = versionApi.onChange((data) => {
      setSpaHash(selectDisplaySpaHash(data.spaHash));
    });

    return () => {
      mounted = false;
      unsubscribe();
    };
  }, []);

  const versionText = formatClientVersion(appVersion, spaHash);

  const showUpdateButton =
    (updatePhase === 'available' && (!dismissedVersion || dismissedVersion !== availableVersion)) ||
    updatePhase === 'downloading' ||
    updatePhase === 'downloaded' ||
    updatePhase === 'rollback';

  let updateLabel = 'Update';
  if (updatePhase === 'downloading') {
    const pct = downloadPercent !== null ? Math.round(downloadPercent) : 0;
    updateLabel = `Downloading ${pct}%`;
  } else if (updatePhase === 'downloaded') {
    updateLabel = 'Restart';
  } else if (updatePhase === 'rollback') {
    updateLabel = 'Update issue';
  }

  return (
    <div className={`titlebar ${isMac ? 'titlebar--mac' : ''}`}>
      <div className="titlebar-center">
        <span className="titlebar-title">Concord Voice</span>
        {versionText && <span className="titlebar-version">{versionText}</span>}
      </div>
      {showUpdateButton && (
        <button
          type="button"
          className={`titlebar-update-btn titlebar-update-btn--${updatePhase}`}
          aria-label={updateLabel}
          title={updateLabel}
          onClick={() => setUpdateModalOpen(true)}
        >
          <span className="titlebar-update-btn__icon" aria-hidden="true">
            {updatePhase === 'rollback' && <AlertTriangle size={14} />}
            {updatePhase === 'downloaded' && <RefreshCw size={14} />}
            {(updatePhase === 'available' || updatePhase === 'downloading') && (
              <Download size={14} />
            )}
          </span>
          <span className="titlebar-update-btn__label">{updateLabel}</span>
        </button>
      )}
    </div>
  );
};
