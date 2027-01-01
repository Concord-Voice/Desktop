import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Download, RefreshCw, Loader, ExternalLink } from 'lucide-react';
import { useAttestationFailureStore } from '../../stores/auth/attestationFailureStore';
import { useClientConfigStore } from '../../stores/ui/clientConfigStore';
import { useTopLayerDialog } from '../../hooks/ui/useTopLayerDialog';
import { bootConnection } from '../../services/system/bootConnection';
import { SAAS_SERVICE_ID } from '../../../shared/connectionIdentity';
import { extractStableDesktopBase } from '../../../shared/serviceCompatibility';
import {
  compareDesktopClientVersionToStableFloor,
  getDesktopClientVersion,
  getDesktopClientDisplayVersion,
} from '../../utils/runtime/clientVersion';
import { requestUpdateInstall } from '../../services/system/updateInstallGuard';
import './ForceUpdateOverlay.css';

type Phase = 'checking' | 'available' | 'downloading' | 'downloaded' | 'error';

interface DismissedFloors {
  minVersion: string;
  minSpaVersion: string;
  minIpcContract: number;
  protocolIncompatible: boolean;
}

function isFloorRaised(current: string, dismissed: string): boolean {
  if (!current) return false;
  if (!dismissed) return true;
  const cmp = compareDesktopClientVersionToStableFloor(current, dismissed);
  return cmp !== null ? cmp > 0 : current !== dismissed;
}

function resolveSelfHostedHost(boot: ReturnType<typeof bootConnection>): string | null {
  if (boot.mode !== 'connection' || boot.identity.serviceId === SAAS_SERVICE_ID) return null;
  try {
    return new URL(boot.identity.apiOrigin).host;
  } catch {
    return boot.identity.apiOrigin;
  }
}

function getDisplayBaseVersion(appVersion: string | null): string | null {
  if (!appVersion) return null;
  const stripped = appVersion.split(/[-+]/, 1)[0];
  return /^\d+\.\d+\.\d+$/.test(stripped) ? stripped : null;
}

function pickEffectiveMinDesktopVersion(
  minVersion: string,
  descriptorMinDesktopVersion: string
): string {
  if (!minVersion) return descriptorMinDesktopVersion;
  if (!descriptorMinDesktopVersion) return minVersion;
  const cmp = compareDesktopClientVersionToStableFloor(descriptorMinDesktopVersion, minVersion);
  return cmp !== null && cmp > 0 ? descriptorMinDesktopVersion : minVersion;
}

function evaluateConfigFloorUpdate(params: {
  ready: boolean;
  lastFetchedAt: number | null;
  descriptorFetchedAt: number | null;
  protocolIncompatible: boolean;
  effectiveMinDesktopVersion: string;
  minSpaVersion: string;
  minIpcContract: number;
  strictAppVersion: string | null | undefined;
  displayBaseVersion: string | null;
  ipcContractVersion: number | null;
}): boolean {
  if (!params.ready || !(params.lastFetchedAt || params.descriptorFetchedAt)) return false;
  if (params.protocolIncompatible) return true;
  const desktopVersionForFloor = params.strictAppVersion ?? params.displayBaseVersion;
  if (params.effectiveMinDesktopVersion && desktopVersionForFloor) {
    const cmp = compareDesktopClientVersionToStableFloor(
      desktopVersionForFloor,
      params.effectiveMinDesktopVersion
    );
    if (cmp !== null && cmp < 0) return true;
  }
  const spaBase =
    (params.strictAppVersion ? extractStableDesktopBase(params.strictAppVersion) : null) ??
    params.displayBaseVersion;
  if (params.minSpaVersion && spaBase) {
    const cmp = compareDesktopClientVersionToStableFloor(spaBase, params.minSpaVersion);
    if (cmp !== null && cmp < 0) return true;
  }
  return (
    params.minIpcContract > 0 &&
    params.ipcContractVersion !== null &&
    params.ipcContractVersion < params.minIpcContract
  );
}

function isDismissedForFloors(
  dismissedFloors: DismissedFloors | null,
  effectiveMinDesktopVersion: string,
  minSpaVersion: string,
  minIpcContract: number,
  protocolIncompatible: boolean
): boolean {
  if (dismissedFloors === null) return false;
  return (
    !isFloorRaised(effectiveMinDesktopVersion, dismissedFloors.minVersion) &&
    !isFloorRaised(minSpaVersion, dismissedFloors.minSpaVersion) &&
    minIpcContract <= dismissedFloors.minIpcContract &&
    (!protocolIncompatible || dismissedFloors.protocolIncompatible)
  );
}

function formatForceUpdateMessagePrefix(
  isSelfHostedConnection: boolean,
  selfHostedHost: string | null,
  appVersion: string | null
): string {
  if (isSelfHostedConnection && selfHostedHost) {
    return `${selfHostedHost} requires a newer version of Concord Voice`;
  }
  if (appVersion) {
    return `Your version (v${appVersion}) is below the minimum required version`;
  }
  return 'This server requires an update';
}

const DOWNLOAD_URL = 'https://concordvoice.com/download';
const ESCAPE_AFTER_FAILURES = 2;

const ForceUpdateOverlay: React.FC = () => {
  const minVersion = useClientConfigStore((s) => s.minVersion);
  const descriptorMinDesktopVersion = useClientConfigStore((s) => s.descriptorMinDesktopVersion);
  const minIpcContract = useClientConfigStore((s) => s.minIpcContract);
  const minSpaVersion = useClientConfigStore((s) => s.minSpaVersion);
  const protocolIncompatible = useClientConfigStore((s) => s.protocolIncompatible);
  const lastFetchedAt = useClientConfigStore((s) => s.lastFetchedAt);
  const descriptorFetchedAt = useClientConfigStore((s) => s.descriptorFetchedAt);
  const acceptedConfigRevision = useClientConfigStore((s) => s.acceptedConfigRevision);
  const attestationVisible = useAttestationFailureStore((s) => s.visible);
  const attestationCode = useAttestationFailureStore((s) => s.code);
  const attestationRequiredMinVersion = useAttestationFailureStore((s) => s.requiredMinVersion);
  const failureRevision = useAttestationFailureStore((s) => s.failureRevision);
  const observedConfigRequestRevision = useAttestationFailureStore(
    (s) => s.observedConfigRequestRevision
  );
  const clearVersionFloorIfCurrent = useAttestationFailureStore(
    (s) => s.clearVersionFloorIfCurrent
  );
  const [appVersion, setAppVersion] = useState<string | null>(null);
  const [strictAppVersion, setStrictAppVersion] = useState<string | null | undefined>(undefined);
  const [ipcContractVersion, setIpcContractVersion] = useState<number | null>(null);
  const [phase, setPhase] = useState<Phase | null>(null);
  const [progress, setProgress] = useState(0);
  const [errorMsg, setErrorMsg] = useState('');
  const failureCountRef = useRef(0);
  const [dismissedFloors, setDismissedFloors] = useState<DismissedFloors | null>(null);

  const boot = bootConnection();
  const isSelfHostedConnection =
    boot.mode === 'connection' && boot.identity.serviceId !== SAAS_SERVICE_ID;
  const selfHostedHost = resolveSelfHostedHost(boot);

  // Get current app version and IPC contract on mount
  useEffect(() => {
    void Promise.all([
      getDesktopClientDisplayVersion(),
      getDesktopClientVersion(),
      globalThis.electron?.getIpcContract?.().catch(() => null) ?? Promise.resolve(null),
    ]).then(([displayVersion, strictVersion, ipcVersion]) => {
      setAppVersion(displayVersion);
      setStrictAppVersion(strictVersion);
      setIpcContractVersion(typeof ipcVersion === 'number' ? ipcVersion : null);
    });
  }, []);

  useEffect(() => {
    if (
      !attestationVisible ||
      attestationCode !== 'CLIENT_VERSION_TOO_OLD' ||
      observedConfigRequestRevision === undefined ||
      acceptedConfigRevision <= observedConfigRequestRevision
    ) {
      return;
    }
    const comparison =
      strictAppVersion === undefined || strictAppVersion === null
        ? null
        : compareDesktopClientVersionToStableFloor(strictAppVersion, minVersion);
    if (minVersion === '' || (comparison !== null && comparison >= 0)) {
      const currentConfig = useClientConfigStore.getState();
      if (
        currentConfig.acceptedConfigRevision !== acceptedConfigRevision ||
        currentConfig.minVersion !== minVersion
      ) {
        return;
      }
      clearVersionFloorIfCurrent(failureRevision, observedConfigRequestRevision);
    }
  }, [
    acceptedConfigRevision,
    strictAppVersion,
    attestationCode,
    attestationVisible,
    clearVersionFloorIfCurrent,
    failureRevision,
    minVersion,
    observedConfigRequestRevision,
  ]);

  // Brief grace period on mount so the overlay doesn't flash during initial render.
  // Config fetch has a 2s startup delay, so this just prevents sub-second flicker
  // if cached store state happens to have a stale minVersion.
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setReady(true), 1000);
    return () => clearTimeout(t);
  }, []);

  const attestationRequiresUpdate =
    attestationVisible && attestationCode === 'CLIENT_VERSION_TOO_OLD';
  const displayBaseVersion = getDisplayBaseVersion(appVersion);
  const effectiveMinDesktopVersion = pickEffectiveMinDesktopVersion(
    minVersion,
    descriptorMinDesktopVersion
  );
  const configRequiresUpdate = evaluateConfigFloorUpdate({
    ready,
    lastFetchedAt,
    descriptorFetchedAt,
    protocolIncompatible,
    effectiveMinDesktopVersion,
    minSpaVersion,
    minIpcContract,
    strictAppVersion,
    displayBaseVersion,
    ipcContractVersion,
  });
  const configOnlyRequiresUpdate = configRequiresUpdate && !attestationRequiresUpdate;
  const updateRequired = attestationRequiresUpdate || configRequiresUpdate;
  const configOnlyDismissed = isDismissedForFloors(
    dismissedFloors,
    effectiveMinDesktopVersion,
    minSpaVersion,
    minIpcContract,
    protocolIncompatible
  );
  const configOnlyDismissalRearmed =
    configOnlyRequiresUpdate && dismissedFloors !== null && !configOnlyDismissed;
  const requiredVersion = attestationRequiresUpdate
    ? attestationRequiredMinVersion || undefined
    : effectiveMinDesktopVersion || minSpaVersion || undefined;

  useEffect(() => {
    if (!configOnlyDismissalRearmed) return;
    failureCountRef.current = 0;
    /* eslint-disable @eslint-react/set-state-in-effect -- an increased minimum invalidates
     * the dismissed floor's updater state; the render guard above prevents an escape flash. */
    setPhase(null);
    setErrorMsg('');
    setDismissedFloors(null);
    /* eslint-enable @eslint-react/set-state-in-effect -- floor-transition reset ends here */
  }, [configOnlyDismissalRearmed]);

  // Subscribe to update IPC events when overlay is active
  useEffect(() => {
    if (!updateRequired) return;

    const cleanups: (() => void)[] = [];

    if (globalThis.electron?.onUpdateAvailable) {
      cleanups.push(
        globalThis.electron.onUpdateAvailable(() => {
          if (isSelfHostedConnection) {
            // Do not auto-download on a self-hosted compatibility refusal (Self-Hosted#112).
            setPhase('available');
            return;
          }
          // Auto-download — this is a mandatory update
          setPhase('downloading');
          setProgress(0);
          void globalThis.electron?.downloadUpdate();
        })
      );
    }
    if (globalThis.electron?.onUpdateNotAvailable) {
      cleanups.push(
        globalThis.electron.onUpdateNotAvailable(() => {
          failureCountRef.current++;
          setPhase('error');
          setErrorMsg(
            isSelfHostedConnection
              ? 'This service requires a version not yet released by Concord Voice. Your other connections remain available.'
              : 'No update is available yet. The release may still be building. Please try again shortly.'
          );
        })
      );
    }
    if (globalThis.electron?.onUpdateDownloadProgress) {
      cleanups.push(
        globalThis.electron.onUpdateDownloadProgress((p) => {
          setPhase('downloading');
          setProgress(Math.round(p.percent));
        })
      );
    }
    if (globalThis.electron?.onUpdateDownloaded) {
      cleanups.push(globalThis.electron.onUpdateDownloaded(() => setPhase('downloaded')));
    }
    if (globalThis.electron?.onUpdateError) {
      cleanups.push(
        globalThis.electron.onUpdateError((err) => {
          failureCountRef.current++;
          setPhase('error');
          setErrorMsg(err.message || 'An unexpected error occurred.');
        })
      );
    }

    return () => {
      for (const fn of cleanups) fn();
    };
  }, [updateRequired, isSelfHostedConnection]);

  const handleUpdate = useCallback(async () => {
    setPhase('checking');
    setErrorMsg('');
    if (!globalThis.electron?.checkForUpdates) {
      failureCountRef.current++;
      setPhase('error');
      setErrorMsg('Failed to check for updates.');
      return;
    }
    try {
      await globalThis.electron.checkForUpdates();
    } catch {
      failureCountRef.current++;
      setPhase('error');
      setErrorMsg('Failed to check for updates.');
    }
  }, []);

  const handleDownload = useCallback(() => {
    setPhase('downloading');
    setProgress(0);
    void globalThis.electron?.downloadUpdate?.();
  }, []);

  const handleInstall = useCallback(() => {
    requestUpdateInstall();
  }, []);

  const visible = updateRequired && !(configOnlyRequiresUpdate && configOnlyDismissed);
  const { dialogRef, titleId, descriptionId } = useTopLayerDialog(visible);

  if (!visible) return null;

  const showEscape =
    configOnlyRequiresUpdate &&
    !configOnlyDismissalRearmed &&
    phase === 'error' &&
    failureCountRef.current >= ESCAPE_AFTER_FAILURES;

  // A modal dialog so the update stays reachable over Settings and any open
  // ui/Modal. closedby="none": the update is mandatory, so Escape does nothing
  // (measured, Chromium 152: no cancel or close event fires).
  return (
    <dialog
      ref={dialogRef}
      className="force-update-overlay"
      closedby="none"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
    >
      <div className="force-update-card">
        <div className="force-update-icon">
          <AlertTriangle size={48} />
        </div>
        <h2 id={titleId} className="force-update-title">
          {isSelfHostedConnection
            ? 'This Service Requires a Newer Concord Voice'
            : 'Update Required'}
        </h2>
        <p id={descriptionId} className="force-update-message">
          {formatForceUpdateMessagePrefix(isSelfHostedConnection, selfHostedHost, appVersion)}
          {requiredVersion && (
            <>
              {' '}
              (<strong>v{requiredVersion}</strong>)
            </>
          )}
          {isSelfHostedConnection
            ? '. Your other connections remain available.'
            : '. Please update to continue using Concord.'}
        </p>

        {phase === 'checking' && (
          <div className="force-update-status">
            <Loader size={18} className="force-update-spinner" />
            <span>Checking for updates&hellip;</span>
          </div>
        )}

        {phase === 'available' && (
          <div className="force-update-status">
            <span>An update is available for Concord Voice.</span>
          </div>
        )}

        {phase === 'downloading' && (
          <div className="force-update-status">
            <div className="force-update-progress-bar">
              <div className="force-update-progress-fill" style={{ width: `${progress}%` }} />
            </div>
            <span className="force-update-progress-text">Downloading&hellip; {progress}%</span>
          </div>
        )}

        {phase === 'downloaded' && (
          <div className="force-update-status success">
            <span>Update downloaded and ready to install.</span>
          </div>
        )}

        {phase === 'error' && (
          <div className="force-update-status error">
            <span>{errorMsg}</span>
          </div>
        )}

        <div className="force-update-actions">
          {(!phase || phase === 'error') && (
            <button className="force-update-btn primary" onClick={handleUpdate}>
              <Download size={16} />
              {phase === 'error' ? 'Retry' : 'Update Now'}
            </button>
          )}
          {phase === 'available' && (
            <button className="force-update-btn primary" onClick={handleDownload}>
              <Download size={16} />
              Download Update
            </button>
          )}
          {phase === 'downloaded' && (
            <button className="force-update-btn primary" onClick={handleInstall}>
              <RefreshCw size={16} />
              Install &amp; Restart
            </button>
          )}
        </div>

        {(phase === 'error' || phase === 'available') && (
          <a
            className="force-update-manual-link"
            href={DOWNLOAD_URL}
            target="_blank"
            rel="noopener noreferrer"
          >
            <ExternalLink size={13} />
            Download manually from concordvoice.com
          </a>
        )}

        {showEscape && !isSelfHostedConnection && (
          <button
            className="force-update-btn secondary force-update-escape"
            onClick={() =>
              setDismissedFloors({
                minVersion: effectiveMinDesktopVersion,
                minSpaVersion,
                minIpcContract,
                protocolIncompatible,
              })
            }
          >
            Continue Anyway
          </button>
        )}

        {isSelfHostedConnection && (
          <button
            className="force-update-btn secondary force-update-escape"
            onClick={() => {
              void globalThis.electron?.connection?.activate?.(SAAS_SERVICE_ID);
            }}
          >
            Switch to Concord Voice
          </button>
        )}
      </div>
    </dialog>
  );
};

export default ForceUpdateOverlay;
