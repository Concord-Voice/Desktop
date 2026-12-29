import React, { useState, useEffect, useCallback, useRef } from 'react';
import { ExternalLink } from 'lucide-react';
import CollapsibleSection from './CollapsibleSection';
import ToggleSwitch from './ToggleSwitch';
import RememberedDisclosure from './RememberedDisclosure';
import LegalDocumentContent from './LegalDocumentContent';
import SystemPermissionsSection from './SystemPermissionsSection';
import SafeLink from '../Markdown/SafeLink';
import { legalDisclosureId } from './legalDocumentLinks';
import { SPA_VERSION } from '../../config';
import {
  DEVELOPER_LEGAL_DOCUMENTS,
  LEGAL_DOCUMENTS,
  type LegalDocument,
} from '../../legalDocuments';
import { useSettingsCollapsibleStore } from '../../stores/ui/settingsCollapsibleStore';
import { compactSpaHash } from '../../utils/runtime/clientVersion';
import {
  type AutoUpdateState,
  type UpdateChannel,
  type UpdateChannelChangedReason,
} from '../../../shared/updateChannel';
import { useUpdateStatusStore } from '../../stores/ui/updateStatusStore';
import { requestUpdateInstall } from '../../services/system/updateInstallGuard';
import { UpdateChannelPicker } from './UpdateChannelPicker';
import './AboutUpdateSection.css';

interface LegalDocumentDisclosureProps {
  document: LegalDocument;
}

const LegalDocumentDisclosure: React.FC<LegalDocumentDisclosureProps> = ({ document }) => {
  const id = legalDisclosureId(document);
  const open = useSettingsCollapsibleStore((state) => state.openSections[id] === true);
  return (
    <RememberedDisclosure
      className="about-legal-document"
      summaryClassName="about-legal-summary"
      id={id}
      summary={document.label}
    >
      {open && <LegalDocumentContent document={document} />}
    </RememberedDisclosure>
  );
};

type UpdateStatus =
  'idle' | 'checking' | 'up-to-date' | 'available' | 'downloading' | 'downloaded' | 'error';

// SPA (UI) update axis — distinct from the electron-updater desktop-binary axis.
type SpaCheckStatus =
  'idle' | 'checking' | 'on-latest' | 'newer-available' | 'on-bundled' | 'error';

export type SpaSignal = {
  variant: 'up-to-date' | 'available' | 'error';
  text: string;
  showLoad: boolean;
};

// Pure derivation of the Interface (SPA/UI) status row. Extracted from the
// component so AboutUpdateSection stays under the S3776 cognitive-complexity
// ceiling (it already carries many render conditionals). Clean at rest: only a
// genuinely-available UI update surfaces without a check; the up-to-date
// confirmation and the neutral/offline/error states appear only after the user
// checks. 'checking' returns null (the button conveys progress).
export function resolveSpaSignal(
  spaStatus: SpaCheckStatus,
  spaChecked: boolean,
  launchChannel: UpdateChannel = 'prerelease'
): SpaSignal | null {
  if (launchChannel !== 'prerelease') {
    if (spaChecked) {
      return { variant: 'up-to-date', text: 'Built-in interface is up to date', showLoad: false };
    }
    return null;
  }
  if (spaStatus === 'newer-available') {
    return { variant: 'available', text: 'Interface update available', showLoad: true };
  }
  if (spaChecked && spaStatus === 'on-latest') {
    return { variant: 'up-to-date', text: 'Interface is up to date', showLoad: false };
  }
  if (spaChecked && spaStatus === 'on-bundled') {
    return { variant: 'available', text: 'Offline fallback UI', showLoad: true };
  }
  if (spaChecked && spaStatus === 'error') {
    return { variant: 'error', text: "Couldn't check the interface", showLoad: true };
  }
  if (spaChecked && spaStatus === 'idle') {
    return { variant: 'available', text: 'Reload to refresh', showLoad: true };
  }
  return null;
}

interface SystemInfo {
  platform: string;
  arch: string;
  electronVersion: string;
  chromiumVersion: string;
  nodeVersion: string;
}

function formatPlatform(platform: string): string {
  switch (platform) {
    case 'darwin':
      return 'macOS';
    case 'win32':
      return 'Windows';
    case 'linux':
      return 'Linux';
    default:
      return platform;
  }
}

function formatArch(arch: string): string {
  switch (arch) {
    case 'x64':
      return 'x86_64';
    case 'arm64':
      return 'ARM64';
    case 'ia32':
      return 'x86';
    default:
      return arch;
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

interface AutoUpdateToggleProps {
  state: AutoUpdateState;
  updating: boolean;
  error: string | null;
  onToggle: (enabled: boolean) => void;
}

const AutoUpdateToggle: React.FC<AutoUpdateToggleProps> = ({
  state,
  updating,
  error,
  onToggle,
}) => {
  const locked = state.lockedByChannel;
  const checked = locked ? true : state.enabled;
  return (
    <div className="about-auto-update">
      <div className="about-setting-row">
        <div className="about-setting-info">
          <span className="about-setting-label">Automatic Updates on Startup</span>
          <span className="about-setting-description">
            {locked
              ? 'Automatic updates are required on Pre-Release and Pilot channels to keep up with frequent changes.'
              : 'Checks for, downloads, and installs updates on startup before signing in.'}
          </span>
        </div>
        <ToggleSwitch
          checked={checked}
          disabled={locked || updating}
          onChange={onToggle}
          label="Automatic Updates on Startup"
          inputRole="switch"
        />
      </div>
      {!locked && !state.enabled && (
        <div className="about-update-warning" role="note">
          Delaying updates may cause your client to lose access to the{' '}
          <strong>Hosted Concord Voice Network</strong> if it falls behind the minimum required
          version or misses a critical security patch. <strong>Self-hosted servers</strong> set
          their own version parameters and may still allow connections.
        </div>
      )}
      {error && (
        <div className="about-update-error-text" role="alert">
          {error}
        </div>
      )}
    </div>
  );
};

// Status-row icons, shared by the Interface and Client signals so the two lines
// read as one system (the user's "two clean signals" ask).
const CheckCircleIcon: React.FC = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <circle cx="8" cy="8" r="7" stroke="currentColor" strokeWidth="1.5" />
    <path
      d="M5 8l2 2 4-4"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

const DownloadIcon: React.FC = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      d="M8 2v8M5 7l3 3 3-3"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path d="M3 12h10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);

const AlertIcon: React.FC = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <circle cx="8" cy="8" r="7" stroke="currentColor" strokeWidth="1.5" />
    <path d="M8 5v3M8 10.5v.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);

const AboutUpdateSection: React.FC = () => {
  // Client info state
  const [appVersion, setAppVersion] = useState('');
  const [systemInfo, setSystemInfo] = useState<SystemInfo | null>(null);

  // Update settings state
  const [selectedChannel, setSelectedChannel] = useState<UpdateChannel>('stable');
  const [launchChannel, setLaunchChannel] = useState<UpdateChannel>('stable');
  const [channelUpdating, setChannelUpdating] = useState(false);
  const [channelError, setChannelError] = useState<string | null>(null);
  const [channelChangeReason, setChannelChangeReason] = useState<UpdateChannelChangedReason | null>(
    null
  );
  const [autoUpdateState, setAutoUpdateState] = useState<AutoUpdateState>({
    enabled: true,
    effective: true,
    lockedByChannel: false,
    channel: 'stable',
  });
  const [autoUpdateUpdating, setAutoUpdateUpdating] = useState(false);
  const [autoUpdateError, setAutoUpdateError] = useState<string | null>(null);

  const updatePhase = useUpdateStatusStore((s) => s.phase);
  const updateVersion = useUpdateStatusStore((s) => s.availableVersion);
  const progress = useUpdateStatusStore((s) => s.progress);
  const errorMessage = useUpdateStatusStore((s) => s.errorMessage);
  const lastCheckedAt = useUpdateStatusStore((s) => s.lastCheckedAt);
  const updateStatus: UpdateStatus = updatePhase === 'rollback' ? 'error' : updatePhase;
  const lastChecked = lastCheckedAt !== null ? new Date(lastCheckedAt) : null;

  // SPA (UI) update axis state — bundled-vs-remote + a manual "Load latest UI".
  const [spaStatus, setSpaStatus] = useState<SpaCheckStatus>('idle');
  const [spaReloading, setSpaReloading] = useState(false);
  // Has the user run an explicit check this session? Gates the "up to date"
  // confirmation so the section stays clean at rest (a mount-time refresh
  // populates the Client Info chip without showing a status row).
  const [spaChecked, setSpaChecked] = useState(false);

  // Developer Mode (TEMPORARY — remove before BETA)
  const [developerMode, setDeveloperMode] = useState(false);

  const [logPath, setLogPath] = useState<string | null>(null);
  const [logPathCopied, setLogPathCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const openUpdateSettings = useCallback(() => {
    const el = document.getElementById('section-update-settings');
    if (el instanceof HTMLDetailsElement) el.open = true;
    el?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  }, []);

  // Cleanup copy timer on unmount to avoid state update on unmounted component
  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  // Load client info on mount
  useEffect(() => {
    void globalThis.electron?.getVersion?.().then(setAppVersion);
    void globalThis.electron?.getSystemInfo?.().then(setSystemInfo);
    void globalThis.electron?.getUpdateChannel?.().then((state) => {
      if (state) {
        setSelectedChannel(state.channel);
        setLaunchChannel(state.launchChannel);
      }
    });
    void globalThis.electron?.getDeveloperMode?.().then(setDeveloperMode);
    void globalThis.electron?.getUpdateLogPath?.().then(setLogPath);
    void globalThis.electron?.getAutoUpdate?.().then((state) => {
      if (state) setAutoUpdateState(state);
    });
  }, []);

  useEffect(() => {
    const unsubscribe = globalThis.electron?.onUpdateChannelChanged?.((event) => {
      setSelectedChannel(event.channel);
      setLaunchChannel(event.launchChannel);
      setChannelChangeReason(event.reason);
      setChannelError(null);
    });
    return () => {
      unsubscribe?.();
    };
  }, []);

  useEffect(() => {
    const unsubscribe = globalThis.electron?.onUpdateAutoUpdateChanged?.((state) => {
      setAutoUpdateState(state);
      setAutoUpdateError(null);
    });
    return () => {
      unsubscribe?.();
    };
  }, []);

  // SPA (UI) update axis: is the renderer on the bundled fallback vs remote, and
  // are newer remote-SPA bytes available? Read-only; the main process derives
  // everything (no URL crosses the bridge).
  const refreshSpaStatus = useCallback(async () => {
    setSpaStatus('checking');
    try {
      const res = await globalThis.electron?.spaUpdate?.checkForUpdate();
      if (!res) {
        setSpaStatus('error');
        return;
      }
      if (res.currentMode === 'bundled') setSpaStatus('on-bundled');
      else if (res.newerBytesAvailable === true) setSpaStatus('newer-available');
      else if (res.newerBytesAvailable === false) setSpaStatus('on-latest');
      // null = hash re-fetch failed (unknown) → neutral, still offer a reload.
      else setSpaStatus('idle');
    } catch {
      setSpaStatus('error');
    }
  }, []);

  const handleCheckForUpdates = useCallback(async () => {
    const store = useUpdateStatusStore.getState();
    const checkFn = globalThis.electron?.checkForUpdates;
    store.setManualCheckPending(true);
    store.setChecking();
    setSpaChecked(true);
    let desktopCheckFailed = false;
    const desktopCheck = (async () => {
      if (!checkFn) {
        desktopCheckFailed = true;
        return;
      }
      try {
        await checkFn();
      } catch {
        desktopCheckFailed = true;
      }
    })();

    await Promise.all([desktopCheck, refreshSpaStatus()]);
    if (desktopCheckFailed) {
      store.setError('Failed to check for updates.');
    }
  }, [refreshSpaStatus]);

  // "Load latest UI": main re-resolves the SPA source and navigates the window
  // to the validated remote SPA. On success the renderer tears down and this
  // component unmounts mid-call; the fresh SPA re-auths from the main-process
  // token (no re-login).
  const handleLoadLatestUi = useCallback(async () => {
    setSpaReloading(true);
    try {
      await globalThis.electron?.spaUpdate?.reloadLatest();
    } catch {
      setSpaReloading(false);
    }
  }, []);

  useEffect(() => {
    refreshSpaStatus().catch(() => setSpaStatus('error'));
  }, [refreshSpaStatus]);

  const handleDownload = useCallback(async () => {
    const store = useUpdateStatusStore.getState();
    store.setDownloadProgress({ percent: 0, transferred: 0, total: 0, bytesPerSecond: 0 });
    try {
      await globalThis.electron?.downloadUpdate();
    } catch (err) {
      // The IPC rejection carries the real electron-updater error.
      // onUpdateError also fires (via a separate IPC channel) with the same info.
      const msg = err instanceof Error ? err.message : String(err);
      store.setError(msg || 'Download failed.');
    }
  }, []);

  const handleAutoUpdateToggle = useCallback(async (enabled: boolean) => {
    const setter = globalThis.electron?.setAutoUpdate;
    if (!setter) return;
    setAutoUpdateUpdating(true);
    setAutoUpdateError(null);
    try {
      const result = await setter(enabled);
      if (result.ok) {
        setAutoUpdateState(result.state);
      } else if (result.reason === 'locked-by-channel') {
        setAutoUpdateError('Automatic updates cannot be disabled on Pre-Release or Pilot.');
      } else {
        setAutoUpdateError('Could not save your automatic update setting. Please try again.');
      }
    } catch {
      setAutoUpdateError('Could not save your automatic update setting. Please try again.');
    } finally {
      setAutoUpdateUpdating(false);
    }
  }, []);

  const handleInstall = useCallback(() => {
    requestUpdateInstall();
  }, []);

  const handleDeveloperModeToggle = useCallback((enabled: boolean) => {
    setDeveloperMode(enabled);
    void globalThis.electron?.setDeveloperMode?.(enabled);
  }, []);

  const handleChannelSelect = useCallback(async (nextChannel: UpdateChannel) => {
    const setter = globalThis.electron?.setUpdateChannel;
    if (!setter) return;
    setChannelUpdating(true);
    setChannelError(null);
    setChannelChangeReason(null);
    try {
      const result = await setter(nextChannel);
      if (result.ok) {
        setSelectedChannel(result.channel);
        setLaunchChannel(result.launchChannel);
        setChannelChangeReason('user');
      } else if (result.reason === 'busy') {
        setChannelError('Cannot switch channels while an update is downloading or installing.');
      } else if (result.reason === 'not-saas') {
        setChannelError('Pilot is only available on Concord Voice (SaaS).');
      } else {
        setChannelError('Could not save your update channel preference. Please try again.');
      }
    } catch {
      setChannelError('Could not update your channel preference. Please try again.');
    } finally {
      setChannelUpdating(false);
    }
  }, []);

  const handleRelaunch = useCallback(() => {
    void globalThis.electron?.relaunchApp?.();
  }, []);

  let appUpdateIndicator: { label: string; ariaLabel: string } | null = null;
  if (updateStatus === 'downloaded') {
    appUpdateIndicator = { label: 'Ready', ariaLabel: 'App update ready' };
  } else if (updateStatus === 'available' || updateStatus === 'downloading') {
    appUpdateIndicator = { label: 'Update', ariaLabel: 'App update available' };
  }

  const spaUpdateIndicator =
    launchChannel === 'prerelease' && spaStatus === 'newer-available'
      ? { label: 'Update', ariaLabel: 'Interface update available' }
      : null;

  // Interface (SPA/UI) signal — parallels the client signal below (see resolveSpaSignal).
  const spaSignal = resolveSpaSignal(spaStatus, spaChecked, launchChannel);

  return (
    <>
      {/* Client Info */}
      <CollapsibleSection id="section-client-info" title="Client Info">
        <div className="about-info-grid">
          <div className="about-info-row">
            <span className="about-info-label">App Version</span>
            <span className="about-info-value about-version-value">
              <span>v{appVersion || '...'}</span>
              {appUpdateIndicator && (
                <button
                  className="about-update-chip"
                  onClick={openUpdateSettings}
                  aria-label={appUpdateIndicator.ariaLabel}
                  title="Go to Update Settings"
                >
                  {appUpdateIndicator.label}
                </button>
              )}
            </span>
          </div>
          <div className="about-info-row">
            <span className="about-info-label">SPA Build</span>
            <span className="about-info-value about-version-value">
              <span>{compactSpaHash(SPA_VERSION) ?? SPA_VERSION}</span>
              {spaUpdateIndicator && (
                <button
                  className="about-update-chip"
                  onClick={openUpdateSettings}
                  aria-label={spaUpdateIndicator.ariaLabel}
                  title="Go to Update Settings"
                >
                  {spaUpdateIndicator.label}
                </button>
              )}
            </span>
          </div>
          {systemInfo && (
            <>
              <div className="about-info-row">
                <span className="about-info-label">Platform</span>
                <span className="about-info-value">
                  {formatPlatform(systemInfo.platform)} ({formatArch(systemInfo.arch)})
                </span>
              </div>
              <div className="about-info-row">
                <span className="about-info-label">Electron</span>
                <span className="about-info-value">v{systemInfo.electronVersion}</span>
              </div>
              <div className="about-info-row">
                <span className="about-info-label">Chromium</span>
                <span className="about-info-value">v{systemInfo.chromiumVersion}</span>
              </div>
              <div className="about-info-row">
                <span className="about-info-label">Node.js</span>
                <span className="about-info-value">v{systemInfo.nodeVersion}</span>
              </div>
            </>
          )}
          {logPath && (
            <div className="about-info-row">
              <span className="about-info-label">Update Log</span>
              <span className="about-info-value about-info-value--log">
                <span className="about-info-log-path" title={logPath}>
                  {logPath}
                </span>
                <button
                  className="about-info-copy-btn"
                  onClick={async () => {
                    try {
                      await globalThis.electron?.writeClipboard(logPath);
                      setLogPathCopied(true);
                      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
                      copyTimerRef.current = setTimeout(() => setLogPathCopied(false), 2000);
                    } catch {
                      // Clipboard write failed — don't show "Copied"
                    }
                  }}
                >
                  {logPathCopied ? 'Copied' : 'Copy Path'}
                </button>
              </span>
            </div>
          )}
        </div>

        <div className="about-legal">
          <h3 className="about-legal-title">Legal &amp; Attribution</h3>
          <div className="about-legal-list">
            {LEGAL_DOCUMENTS.map((doc) => (
              <LegalDocumentDisclosure key={doc.sourcePath} document={doc} />
            ))}
          </div>
        </div>

        <div className="about-third-party">
          <h3 className="about-third-party-title">Third-Party Services</h3>
          <div className="about-third-party-item">
            <strong>Powered by KLIPY</strong>
            <p>KLIPY provides GIF search and delivery.</p>
            <p>
              Concord Voice is independently developed and not affiliated with or endorsed by KLIPY.
            </p>
            <SafeLink href="https://klipy.com/support/privacy-policy">
              KLIPY Privacy Policy
              <ExternalLink size={13} className="settings-external-link-icon" aria-hidden="true" />
            </SafeLink>
          </div>
          {/* Mirrored in the root NOTICE.md, § Third-Party Services › Trademarks and Video Codecs. */}
          <div className="about-third-party-item">
            <strong>Trademarks and video codecs</strong>
            <p>
              Apple is a trademark of Apple Inc. Intel is a trademark of Intel Corporation or its
              subsidiaries. NVIDIA is a trademark of NVIDIA Corporation. AMD is a trademark of
              Advanced Micro Devices, Inc. Qualcomm is a trademark of Qualcomm Incorporated. Arm is
              a trademark of Arm Limited or its subsidiaries. AV1 is a trademark of the Alliance for
              Open Media. VP8 is a trademark of Google LLC.
            </p>
            <p>
              Concord Voice uses these names only to identify graphics hardware and video formats,
              and is not affiliated with or endorsed by these companies or organizations.
            </p>
            <p>
              Software video codecs come from OpenH264 (H.264 encoding), FFmpeg (H.264 decoding),
              libvpx (VP8 and VP9), libaom (AV1 encoding) and dav1d (AV1 decoding), included with
              Electron.
            </p>
          </div>
        </div>
      </CollapsibleSection>

      {/* Update Settings */}
      <CollapsibleSection id="section-update-settings" title="Update Settings">
        {/* Update Channel Picker (#95) */}
        {typeof globalThis.electron?.getUpdateChannel === 'function' && (
          <UpdateChannelPicker
            channel={selectedChannel}
            launchChannel={launchChannel}
            appVersion={appVersion}
            updating={channelUpdating}
            errorMessage={channelError}
            changeReason={channelChangeReason}
            onSelectChannel={handleChannelSelect}
            onRelaunch={handleRelaunch}
          />
        )}

        {/* Auto-Update toggle */}
        <AutoUpdateToggle
          state={autoUpdateState}
          updating={autoUpdateUpdating}
          error={autoUpdateError}
          onToggle={(enabled) => {
            void handleAutoUpdateToggle(enabled);
          }}
        />

        {/* Check for updates */}
        <div className="about-update-check">
          <button
            className="about-update-btn"
            onClick={handleCheckForUpdates}
            disabled={
              updateStatus === 'checking' ||
              updateStatus === 'downloading' ||
              updateStatus === 'downloaded'
            }
          >
            {updateStatus === 'checking' ? 'Checking...' : 'Check for Updates'}
          </button>
          {lastChecked && (
            <span className="about-update-last-checked">
              Last checked: {lastChecked.toLocaleTimeString()}
            </span>
          )}
        </div>

        {/* Interface (SPA/UI) status */}
        {spaSignal && (
          <div className={`about-update-status about-update-status--${spaSignal.variant}`}>
            <div className="about-update-status-row">
              {spaSignal.variant === 'up-to-date' && <CheckCircleIcon />}
              {spaSignal.variant === 'available' && <DownloadIcon />}
              {spaSignal.variant === 'error' && <AlertIcon />}
              <span
                className={spaSignal.variant === 'error' ? 'about-update-error-text' : undefined}
              >
                {spaSignal.text}
              </span>
              {spaSignal.showLoad && (
                <button
                  className="about-update-action-btn"
                  disabled={spaReloading}
                  onClick={handleLoadLatestUi}
                  title="Reloads the interface to the latest version. Brief reconnect — you won't be logged out."
                >
                  {spaReloading ? 'Loading...' : 'Load latest UI'}
                </button>
              )}
            </div>
          </div>
        )}

        {/* Client (desktop app) status */}
        {updateStatus !== 'idle' && updateStatus !== 'checking' && (
          <div className={`about-update-status about-update-status--${updateStatus}`}>
            {updateStatus === 'up-to-date' && (
              <div className="about-update-status-row">
                <CheckCircleIcon />
                <span>Client is up to date (v{appVersion})</span>
              </div>
            )}

            {updateStatus === 'available' && (
              <div className="about-update-status-row">
                <DownloadIcon />
                <span>Update available: v{updateVersion}</span>
                <button className="about-update-action-btn" onClick={handleDownload}>
                  Download
                </button>
              </div>
            )}

            {updateStatus === 'downloading' && (
              <div className="about-update-status-col">
                <div className="about-update-status-row">
                  <span>
                    Downloading{updateVersion ? ` v${updateVersion}` : ''}...
                    {progress ? ` ${progress.percent.toFixed(0)}%` : ''}
                  </span>
                </div>
                {progress && (
                  <>
                    <div className="about-update-progress-bar">
                      <div
                        className="about-update-progress-fill"
                        style={{ width: `${progress.percent}%` }}
                      />
                    </div>
                    <span className="about-update-progress-detail">
                      {formatBytes(progress.transferred)} / {formatBytes(progress.total)}
                      {progress.bytesPerSecond > 0 &&
                        ` \u2014 ${formatBytes(progress.bytesPerSecond)}/s`}
                    </span>
                  </>
                )}
              </div>
            )}

            {updateStatus === 'downloaded' && (
              <div className="about-update-status-row">
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path
                    d="M1 8a7 7 0 1114 0A7 7 0 011 8z"
                    stroke="currentColor"
                    strokeWidth="1.5"
                  />
                  <path
                    d="M5 8l2 2 4-4"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                <span>v{updateVersion} ready to install</span>
                <button
                  className="about-update-action-btn about-update-action-btn--primary"
                  onClick={handleInstall}
                >
                  Restart Now
                </button>
              </div>
            )}

            {updateStatus === 'error' && (
              <div className="about-update-status-row">
                <AlertIcon />
                <span className="about-update-error-text">
                  Update error: {errorMessage || 'Unknown error'}
                </span>
              </div>
            )}
          </div>
        )}
      </CollapsibleSection>

      <SystemPermissionsSection />

      {/* Developer (TEMPORARY — remove before BETA). Move the Developer Agreements list
          elsewhere in About before removing this section. */}
      <CollapsibleSection id="section-developer" title="Developer">
        <div className="about-setting-row">
          <div className="about-setting-info">
            <span className="about-setting-label">Developer Mode</span>
            <span className="about-setting-description">
              Enables Chromium DevTools (Cmd/Ctrl+Opt+I) for inspecting the renderer. Toggling this
              opens or closes DevTools immediately and persists across restarts. Intended for
              Alpha-phase debugging only.
            </span>
          </div>
          <ToggleSwitch
            checked={developerMode}
            onChange={handleDeveloperModeToggle}
            label="Developer Mode"
          />
        </div>

        <div className="about-legal">
          <h3 className="about-legal-title">Developer Agreements</h3>
          <div className="about-legal-list">
            {DEVELOPER_LEGAL_DOCUMENTS.map((doc) => (
              <LegalDocumentDisclosure key={doc.sourcePath} document={doc} />
            ))}
          </div>
        </div>
      </CollapsibleSection>
    </>
  );
};

export default AboutUpdateSection;
