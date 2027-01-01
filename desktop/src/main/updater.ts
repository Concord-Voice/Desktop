import {
  autoUpdater,
  type UpdateInfo,
  type UpdateDownloadedEvent,
  type ProgressInfo,
} from 'electron-updater';
import { app, net, type WebContents } from 'electron';
import { createHash, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PILOT_UPDATE_ENDPOINT_URL, UPDATE_ENDPOINT_URL } from '../shared/updateEndpoint';
import {
  channelSwitchRequiresRestart,
  isAutoUpdateLockedByChannel,
  resolveAutoUpdateState,
  UPDATE_AUTO_UPDATE_CHANGED,
  UPDATE_CHANNEL_CHANGED,
  type AutoUpdateSetResult,
  type AutoUpdateState,
  type ReleaseNotesResult,
  type UpdateChannel,
  type UpdateChannelSetResult,
  type UpdateChannelState,
} from '../shared/updateChannel';
import { parseChangelog, stripUnreleasedSections } from '../shared/changelog';
import { ALLOWED_WINDOWS_PUBLISHERS } from '../shared/allowedWindowsPublishers';
import { extractWindowsInstallerVersion, isStrictlyNewerVersion } from '../shared/updateVersion';
import { SAAS_SERVICE_ID } from '../shared/connectionIdentity';
import { rememberSavedKey } from './accountMemory';
import { getApiBaseUrl } from './apiBaseUrl';
import { getAttestationSession } from './attestationService';
import { getMachineId } from './machineId';
import { custodyFor } from './tokenManager';
import {
  fetchPilotSig,
  installPilotTicketInterceptor,
  mintPilotUpdateTicket,
  PilotTicketError,
  type PilotNetSession,
} from './pilotUpdateTicket';
import {
  getLaunchUpdateChannel,
  readAutoUpdatePref,
  writeAutoUpdatePref,
  writeUpdateChannelPref,
} from './updateChannelPrefs';
import { createUpdateLogger, type UpdateLogger } from './updateLogger';
import {
  prepareForUpdate,
  discardPreparedUpdate,
  isVersionLocallyBlocked,
  getMonotonicVersionFloor,
  recordInstalledVersion,
} from './updateSafety';
import {
  evaluateRolloutAdmission,
  fetchRolloutPolicy,
  getOrCreateRolloutSalt,
  type RolloutDecision,
} from './stagedRollout';
import { updateSplashStatus, showSplashProgress, updateSplashError } from './splashWindow';
import {
  installUpdateDownloadGuard,
  validateUpdateManifestFiles,
  type UpdaterNetSession,
} from './updateDownloadGuard';
import {
  extractWindowsSignatureInspection,
  verifyWindowsSignatureInspection,
} from './verifyWindowsSignature';
import {
  verifyLinuxArtifact,
  type LinuxArtifactExpectation,
  type LinuxPackageArch,
  type LinuxPackageType,
  type LinuxVerifyResult,
} from './verifyLinuxSignature';

// Check every 4 hours; delay first check 10s so it doesn't block app startup
const UPDATE_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
const STARTUP_CHECK_DELAY_MS = 10_000;
export const STARTUP_UPDATE_CHECK_TIMEOUT_MS = 8_000;
export const STARTUP_UPDATE_DOWNLOAD_TIMEOUT_MS = 120_000;
export const STARTUP_UPDATE_INSTALL_TIMEOUT_MS = 30_000;
const RELEASE_NOTES_TIMEOUT_MS = 5_000;
const RELEASE_NOTES_MAX_BYTES = 262_144;
const STRICT_SEMVER_RE = /^\d+\.\d+\.\d+$/;
const RELEASE_NOTES_BASE_URL = 'https://raw.githubusercontent.com/Concord-Voice/Desktop';

function logReadError(msg: string): void {
  if (logger) logger.error(msg);
  // eslint-disable-next-line no-restricted-syntax -- msg is a caller-stringified error message (param type `msg: string`), not a raw Error; no err.cause chain to propagate
  else console.error('[updater]', msg);
}

let checkInterval: ReturnType<typeof setInterval> | null = null;
/** Only liveness and `webContents.send` are read; main.ts fans the push out (#86 Task 4). */
type RendererPushTarget = {
  isDestroyed(): boolean;
  readonly webContents: Pick<WebContents, 'send'>;
};

let getWindow: (() => RendererPushTarget | null) | null = null;
let releaseQuitVetoForUpdate: (() => void) | null = null;
let handlersRegistered = false;
let downloadGuardInstalled = false;
let logger: UpdateLogger | null = null;

const PILOT_ERROR_TTL_MS = 15_000;
let pendingUpdateVersion: string | null = null;
// Captured artifact selection for the Windows and Linux install gates.
// Every downloaded event advances its identity, including same-path reuse.
let pendingDownloadedFile: string | null = null;
let pendingExpectedSha512: string | null = null;
let pendingGeneration = 0;
let lastProgressLogPercent = -1;
let lastProgressLogAt = 0;
const PROGRESS_LOG_STEP_PERCENT = 10;
const PROGRESS_LOG_INTERVAL_MS = 1_000;

function resetProgressLogThrottle(): void {
  lastProgressLogPercent = -1;
  lastProgressLogAt = 0;
}

function sanitizeDisplayVersion(version: unknown): string {
  if (typeof version !== 'string') return '';
  return version.replace(/[\x00-\x1f\x7f]/g, '').slice(0, 64);
}

function toSafeUpdateErrorMessage(
  subtype: 'cert-pin-failure' | 'publisher-failure' | undefined
): string {
  if (subtype === 'cert-pin-failure') {
    return 'Update blocked: server certificate verification failed.';
  }
  if (subtype === 'publisher-failure') {
    return 'Update blocked: installer signature verification failed.';
  }
  return 'Update failed. Check the update log for details and try again later.';
}

function urlBasename(rawUrl: string): string {
  const clean = rawUrl.split(/[?#]/, 1)[0] ?? rawUrl;
  return path.basename(clean);
}

function extractExpectedSha512(event: UpdateDownloadedEvent): string | null {
  const files = (
    event as UpdateDownloadedEvent & { files?: Array<{ url?: string; sha512?: string }> }
  ).files;
  if (Array.isArray(files) && files.length > 0) {
    const base = event.downloadedFile ? path.basename(event.downloadedFile) : '';
    const match =
      files.find((f) => typeof f?.url === 'string' && urlBasename(f.url) === base) ??
      (files.length === 1 ? files[0] : undefined);
    if (typeof match?.sha512 === 'string' && match.sha512.trim() !== '') {
      return match.sha512.trim();
    }
  }
  const topLevel = (event as UpdateDownloadedEvent & { sha512?: unknown }).sha512;
  return typeof topLevel === 'string' && topLevel.trim() !== '' ? topLevel.trim() : null;
}

const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

async function verifyFileSha512(
  filePath: string,
  expectedBase64: string
): Promise<'verified' | 'tampered' | 'unavailable'> {
  if (!BASE64_RE.test(expectedBase64)) return 'tampered';
  const expectedBuf = Buffer.from(expectedBase64, 'base64');
  if (expectedBuf.length !== 64) return 'tampered';
  try {
    const hash = createHash('sha512');
    await new Promise<void>((resolve, reject) => {
      const stream = fs.createReadStream(filePath);
      stream.on('data', (chunk) => hash.update(chunk));
      stream.on('end', () => resolve());
      stream.on('error', (err) => reject(err));
    });
    const actualBuf = hash.digest();
    if (actualBuf.length !== expectedBuf.length) return 'tampered';
    return timingSafeEqual(actualBuf, expectedBuf) ? 'verified' : 'tampered';
  } catch {
    return 'unavailable';
  }
}
let activeUpdateChannel: UpdateChannel = 'stable';
let pendingUpdateChannel: UpdateChannel = 'stable';
let announcedUpdateChannel: UpdateChannel | null = null;
let downloadStartChannel: UpdateChannel | null = null;
let installInFlight = false;
let downloadsInFlight = 0;
let lastRolloutDecision: { version: string; decision: RolloutDecision } | null = null;
const haltedVersions = new Set<string>();
let lastPilotTicketError: { error: PilotTicketError; at: number } | null = null;
let lastHandledPilotError: PilotTicketError | null = null;
let activeCheckOrigin: 'scheduled' | 'manual' | 'forced' | 'startup' | null = null;
let pilotRevertFollowUpInFlight = false;
let pendingPilotIneligibleRevert = false;
let feedSwitchedRequiresCheck = false;
let startupAvailableVersion: string | null = null;
let startupSplashActive = false;
let announcedReleaseNotes: string | null = null;
const releaseNotesCache = new Map<string, ReleaseNotesResult>();
const RELEASE_NOTES_CACHE_MAX_ENTRIES = 16;

function consumeHandledPilotError(): PilotTicketError | null {
  const err = lastHandledPilotError;
  lastHandledPilotError = null;
  return err;
}
// Status-aware tray (tray-status spec §4): the update phase is main-owned and reaches
// the tray through this callback, injected by main.ts at init. `announcedUpdateVersion`
// remembers an `update-available` that has not been downloaded yet, so an unrelated
// error does not drop the tray's "Download update" row (autoDownload is off, so
// "available" is a lasting state).
export type TrayUpdateState = 'none' | 'available' | 'downloading' | 'ready';
let onTrayUpdateState: ((state: TrayUpdateState, percent?: number) => void) | null = null;
let announcedUpdateVersion: string | null = null;

/** Clear pending update state when a version is halted or locally blocked. */
function clearRevokedPendingUpdate(version: string): void {
  if (announcedUpdateVersion === version) {
    announcedUpdateVersion = null;
    announcedUpdateChannel = null;
  }
  if (pendingUpdateVersion === version && !installInFlight && downloadsInFlight === 0) {
    pendingUpdateVersion = null;
    pendingDownloadedFile = null;
    pendingExpectedSha512 = null;
    pendingGeneration += 1;
    discardPreparedUpdate(requireLogger(), true);
    notifyTray(settledTrayState());
  } else if (!pendingUpdateVersion && downloadsInFlight === 0) {
    notifyTray(settledTrayState());
  }
}

function notifyTray(state: TrayUpdateState, percent?: number): void {
  if (onTrayUpdateState === null) return;
  try {
    if (percent === undefined) onTrayUpdateState(state);
    else onTrayUpdateState(state, percent);
  } catch {
    // The tray is optional chrome: it can never break an updater event.
  }
}

/** The phase the tray should show when no event names a newer one. */
function settledTrayState(): TrayUpdateState {
  if (pendingUpdateVersion) return 'ready';
  return announcedUpdateVersion ? 'available' : 'none';
}

type WindowsVerification = 'verified' | 'rejected' | 'unavailable';

function isBlockedByVersionFloor(candidateVersion: unknown): boolean {
  if (typeof candidateVersion !== 'string') return true;
  const floor = getMonotonicVersionFloor(app.getVersion());
  if (floor === null) return true;
  return !isStrictlyNewerVersion(candidateVersion, floor);
}

function resolveLinuxExpectedArch(): LinuxPackageArch | null {
  if (process.arch === 'arm64') return 'arm64';
  if (process.arch === 'x64') return 'x64';
  return null;
}

function resolveRuntimeLinuxPackageType(): LinuxPackageType {
  if (process.env.APPIMAGE) return 'appimage';
  if (process.resourcesPath) {
    try {
      const raw = fs.readFileSync(path.join(process.resourcesPath, 'package-type'), 'utf-8').trim();
      if (raw === 'deb' || raw === 'rpm' || raw === 'appimage') return raw;
    } catch {
      // Fall through to appimage default when package-type marker is absent.
    }
  }
  return 'appimage';
}

function discardUpdateForFloor(version: string): void {
  if (announcedUpdateVersion === version) {
    announcedUpdateVersion = null;
    announcedUpdateChannel = null;
  }
  discardPreparedUpdate(requireLogger(), true);
  notifyTray(settledTrayState());
  sendToRenderer('update:not-available', { version: app.getVersion() });
}

function rejectInstallForVersionFloor(targetVersion: string): void {
  logger?.error('SECURITY: Refusing install rejected by monotonic version floor');
  pendingUpdateVersion = null;
  pendingDownloadedFile = null;
  pendingExpectedSha512 = null;
  pendingGeneration += 1;
  if (announcedUpdateVersion === targetVersion) {
    announcedUpdateVersion = null;
    announcedUpdateChannel = null;
  }
  discardPreparedUpdate(requireLogger(), true);
  notifyTray(settledTrayState());
  sendToRenderer('update:error', {
    message: 'Update blocked: version is not newer than the installed version.',
    securityEvent: true,
  });
}

/** Shared extraction, chain pinning, and PE version binding for download and install gates. */
async function verifyWindowsUpdateSignature(
  filePath: string,
  publisherNames: readonly string[],
  expectedVersion?: string
): Promise<WindowsVerification> {
  if (!expectedVersion || isBlockedByVersionFloor(expectedVersion)) {
    logger?.error('SECURITY: Windows update rejected: missing or non-advancing target version');
    return 'rejected';
  }
  try {
    const inspection = await extractWindowsSignatureInspection(filePath);
    if (inspection === null) {
      logger?.warn('Windows update signature extraction unavailable');
      return 'unavailable';
    }
    if (
      verifyWindowsSignatureInspection(inspection, {
        allowedPublishers: publisherNames,
        expectedVersion,
      }) !== null
    ) {
      logger?.error(
        'SECURITY: Windows update signature rejected by publisher/chain/version policy'
      );
      return 'rejected';
    }
    logger?.info('Runtime chain verification passed');
    return 'verified';
  } catch {
    // PowerShell output can contain local paths; expose only the bounded verdict.
    logger?.warn('Windows update signature extraction unavailable');
    return 'unavailable';
  }
}

/**
 * Returns the module logger, throwing if it has not been initialized.
 * Used inside code paths that only run after ensureUpdaterReady() has
 * executed (event handlers, post-init hooks). Converts a structural
 * invariant into an explicit runtime check so we don't need non-null
 * assertions sprinkled at every call site.
 */
function requireLogger(): UpdateLogger {
  if (!logger) {
    throw new Error('updater: logger accessed before ensureUpdaterReady()');
  }
  return logger;
}

function logPublisherVerificationPosture(): void {
  if (process.platform === 'win32') {
    logger?.info(`Publisher verification active: ${ALLOWED_WINDOWS_PUBLISHERS.join(', ')}`);
  } else if (process.platform === 'darwin') {
    logger?.info('Publisher verification delegated to macOS Gatekeeper/notarization');
  } else {
    logger?.warn('Publisher verification not enforced by electron-updater on this platform');
  }
}

function mintSaaSPilotTicket(): Promise<string> {
  return mintPilotUpdateTicket(
    net.fetch,
    () => custodyFor(SAAS_SERVICE_ID, getApiBaseUrl()).getCachedAccessToken(),
    () => {
      const att = getAttestationSession();
      if (!att) return {};
      const headers: Record<string, string> = {
        'X-Attestation-Token': att.token,
        'X-Session-ID': att.sessionId,
      };
      const machineId = getMachineId();
      if (machineId) {
        headers['X-Machine-Id'] = machineId;
      }
      return headers;
    }
  );
}

function applyFeedConfig(channel: UpdateChannel): void {
  if (channel === 'pilot') {
    autoUpdater.channel = 'pilot';
    // Setting channel in electron-updater flips allowDowngrade = true; re-assert immediately.
    autoUpdater.allowDowngrade = false;
    autoUpdater.allowPrerelease = false;
    autoUpdater.disableDifferentialDownload = true;
    autoUpdater.setFeedURL({
      provider: 'generic',
      url: PILOT_UPDATE_ENDPOINT_URL,
      channel: 'pilot',
      publisherName: [...ALLOWED_WINDOWS_PUBLISHERS],
    });
    logPublisherVerificationPosture();
    requireLogger().info(`Feed URL set to ${PILOT_UPDATE_ENDPOINT_URL} (channel=pilot)`);
    return;
  }

  autoUpdater.channel = 'latest';
  autoUpdater.allowDowngrade = false;
  autoUpdater.allowPrerelease = false;
  autoUpdater.disableDifferentialDownload = false;
  autoUpdater.setFeedURL({
    provider: 'generic',
    url: UPDATE_ENDPOINT_URL,
    publisherName: [...ALLOWED_WINDOWS_PUBLISHERS],
  });
  // electron-updater silently sets allowDowngrade=true whenever channel is set.
  // Explicitly enforce no-downgrade after feed configuration (Self-Hosted#112).
  autoUpdater.allowDowngrade = false;
  logPublisherVerificationPosture();
  requireLogger().info(`Feed URL set to ${UPDATE_ENDPOINT_URL}`);
}

function configureUpdateFeed(): void {
  applyFeedConfig(activeUpdateChannel);
}

export function configureUpdateChannel(channel: UpdateChannel): void {
  activeUpdateChannel = channel;
  if (handlersRegistered) {
    applyFeedConfig(channel);
  }
}

export function getUpdateChannel(): UpdateChannel {
  return activeUpdateChannel;
}

export function getUpdateChannelState(): UpdateChannelState {
  return {
    channel: activeUpdateChannel,
    launchChannel: getLaunchUpdateChannel(),
  };
}

export function getAutoUpdateState(): AutoUpdateState {
  const storedEnabled = readAutoUpdatePref(logReadError);
  return resolveAutoUpdateState(activeUpdateChannel, storedEnabled);
}

function emitAutoUpdateState(): void {
  sendToRenderer(UPDATE_AUTO_UPDATE_CHANGED, getAutoUpdateState());
}

export function setAutoUpdateEnabled(enabled: unknown): AutoUpdateSetResult {
  if (typeof enabled !== 'boolean') {
    return { ok: false, reason: 'invalid-value' };
  }
  if (isAutoUpdateLockedByChannel(activeUpdateChannel)) {
    return { ok: false, reason: 'locked-by-channel' };
  }
  if (!writeAutoUpdatePref(enabled, logReadError)) {
    return { ok: false, reason: 'persist-failed' };
  }
  const state = resolveAutoUpdateState(activeUpdateChannel, enabled);
  sendToRenderer(UPDATE_AUTO_UPDATE_CHANGED, state);
  return { ok: true, state };
}

function revertPilotToStable(): void {
  if (activeUpdateChannel !== 'pilot') return;
  writeUpdateChannelPref('stable', logReadError);
  activeUpdateChannel = 'stable';
  feedSwitchedRequiresCheck = true;
  announcedUpdateVersion = null;
  announcedUpdateChannel = null;
  lastRolloutDecision = null;
  if (!installInFlight && pendingUpdateChannel === 'pilot' && pendingUpdateVersion !== null) {
    pendingUpdateVersion = null;
    pendingDownloadedFile = null;
    pendingExpectedSha512 = null;
    pendingUpdateChannel = 'stable';
    pendingGeneration += 1;
    if (logger) {
      discardPreparedUpdate(logger, true);
    }
  }
  if (handlersRegistered) {
    applyFeedConfig('stable');
  }
  notifyTray(settledTrayState());
  sendToRenderer(UPDATE_CHANNEL_CHANGED, {
    channel: 'stable',
    launchChannel: getLaunchUpdateChannel(),
    reason: 'pilot-ineligible',
  });
  emitAutoUpdateState();
}

export function setUpdateChannel(newChannel: UpdateChannel): UpdateChannelSetResult {
  if (installInFlight || downloadsInFlight > 0 || activeCheckOrigin !== null) {
    return { ok: false, reason: 'busy' };
  }
  const launchChannel = getLaunchUpdateChannel();
  if (newChannel === activeUpdateChannel) {
    return {
      ok: true,
      channel: newChannel,
      launchChannel,
      restartRequired: channelSwitchRequiresRestart(launchChannel, newChannel),
    };
  }
  if (!writeUpdateChannelPref(newChannel, logReadError)) {
    return { ok: false, reason: 'persist-failed' };
  }

  const feedChanged = (activeUpdateChannel === 'pilot') !== (newChannel === 'pilot');
  activeUpdateChannel = newChannel;

  if (feedChanged) {
    const hadStaleUpdate = announcedUpdateVersion !== null || pendingUpdateVersion !== null;
    feedSwitchedRequiresCheck = true;
    announcedUpdateVersion = null;
    announcedUpdateChannel = null;
    lastRolloutDecision = null;
    if (pendingUpdateVersion !== null) {
      pendingUpdateVersion = null;
      pendingDownloadedFile = null;
      pendingExpectedSha512 = null;
      pendingUpdateChannel = newChannel;
      pendingGeneration += 1;
      if (logger) {
        discardPreparedUpdate(logger, true);
      }
    }
    if (handlersRegistered) {
      applyFeedConfig(newChannel);
    }
    if (hadStaleUpdate) {
      sendToRenderer('update:not-available', { version: app.getVersion() });
    }
    notifyTray(settledTrayState());
  } else if (announcedUpdateChannel !== null) {
    // Stable and Pre-Release share the public 'latest' binary feed, so a valid
    // announcement remains valid across Stable <-> Pre-Release switches.
    announcedUpdateChannel = newChannel;
  }

  sendToRenderer(UPDATE_CHANNEL_CHANGED, {
    channel: newChannel,
    launchChannel,
    reason: 'user',
  });
  emitAutoUpdateState();
  return {
    ok: true,
    channel: newChannel,
    launchChannel,
    restartRequired: channelSwitchRequiresRestart(launchChannel, newChannel),
  };
}

/** Send an IPC event to the renderer (if the window exists). */
function sendToRenderer(channel: string, data: unknown): void {
  const win = getWindow?.();
  if (win && !win.isDestroyed()) {
    win.webContents.send(channel, data);
  }
}

function consumeFreshPilotTicketError(): PilotTicketError | null {
  if (!lastPilotTicketError || Date.now() - lastPilotTicketError.at > PILOT_ERROR_TTL_MS) {
    return null;
  }
  const err = lastPilotTicketError.error;
  lastPilotTicketError = null;
  return err;
}

function handlePilotTicketUpdaterError(err: PilotTicketError): void {
  lastHandledPilotError = err;
  if (err.kind === 'ineligible') {
    requireLogger().info('Pilot update access denied; reverting channel to stable');
    revertPilotToStable();
    return;
  }
  if (err.kind === 'unauthenticated') {
    if (activeCheckOrigin === 'scheduled' || activeCheckOrigin === 'startup') {
      requireLogger().info('Skipping Pilot update check: no active SaaS session');
      return;
    }
    const authMsg = 'Sign in to Concord Voice to check for Pilot updates.';
    requireLogger().warn(authMsg);
    updateSplashError(authMsg);
    sendToRenderer('update:error', { message: authMsg });
    notifyTray(settledTrayState());
    return;
  }
  const transientMsg = 'Could not reach the Pilot update service. Please try again later.';
  requireLogger().warn(`Pilot update ticket error: ${err.message}`);
  updateSplashError(transientMsg);
  sendToRenderer('update:error', { message: transientMsg });
  notifyTray(settledTrayState());
}

/** Configure updater settings and register event handlers (runs exactly once). */
function ensureUpdaterReady(): void {
  if (handlersRegistered) return;
  handlersRegistered = true;

  // Initialize structured file logger (#383)
  logger = createUpdateLogger();
  autoUpdater.logger = logger;
  recordInstalledVersion(app.getVersion(), logger);

  activeUpdateChannel = getLaunchUpdateChannel(logReadError);

  // Privacy-first: require explicit user action to download.
  // autoInstallOnAppQuit is false so updates always go through safeQuitAndInstall (#384).
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  // No-downgrade invariant (#45): never allow downgrades across feeds or channels.
  // Never permit downgrade from any channel or service response (Self-Hosted#112).
  autoUpdater.allowDowngrade = false;
  autoUpdater.allowPrerelease = false;

  const updaterNetSession = (
    autoUpdater as typeof autoUpdater & { netSession?: PilotNetSession & UpdaterNetSession }
  ).netSession;
  downloadGuardInstalled = installUpdateDownloadGuard(
    updaterNetSession,
    () => activeUpdateChannel,
    process.platform,
    (reason) => {
      requireLogger().error(`SECURITY: Blocked update request (${reason})`);
    }
  );
  if (!downloadGuardInstalled) {
    requireLogger().error('SECURITY: Update download guard unavailable on updater netSession');
  }

  installPilotTicketInterceptor(
    updaterNetSession,
    () => activeUpdateChannel,
    mintSaaSPilotTicket,
    (err) => {
      lastPilotTicketError = { error: err, at: Date.now() };
    }
  );

  // Reject manifests whose artifact filenames fail the platform allow-list before
  // rollout admission, update-available emission, or any download write to disk.
  const previousIsUpdateSupported =
    typeof autoUpdater.isUpdateSupported === 'function'
      ? autoUpdater.isUpdateSupported.bind(autoUpdater)
      : null;
  autoUpdater.isUpdateSupported = async (info: UpdateInfo): Promise<boolean> => {
    if (!validateUpdateManifestFiles(info, process.platform)) {
      requireLogger().error(
        'SECURITY: Update manifest rejected by platform artifact filename allow-list'
      );
      return false;
    }
    if (isBlockedByVersionFloor(info.version)) {
      requireLogger().error('SECURITY: Update manifest rejected by monotonic version floor');
      return false;
    }
    if (previousIsUpdateSupported) {
      return await Promise.resolve(previousIsUpdateSupported(info));
    }
    return true;
  };

  // Staged rollout cohort & halt gate (#45): runs inside electron-updater's
  // isUpdateAvailable() before update-available is emitted.
  autoUpdater.isUserWithinRollout = async (info: UpdateInfo): Promise<boolean> => {
    if (activeUpdateChannel === 'pilot') {
      const blocked = isVersionLocallyBlocked(info.version);
      lastRolloutDecision = {
        version: info.version,
        decision: { admit: !blocked, reason: blocked ? 'local-blocklist' : 'unrestricted' },
      };
      if (blocked) {
        clearRevokedPendingUpdate(info.version);
      }
      return !blocked;
    }
    const policyFetch = await fetchRolloutPolicy(net.fetch);
    const salt = getOrCreateRolloutSalt(app.getPath('userData'), logger);
    const manifestStagingPercentage = (info as UpdateInfo & { stagingPercentage?: unknown })
      .stagingPercentage;
    const decision = evaluateRolloutAdmission({
      version: info.version,
      manifestStagingPercentage,
      policyFetch,
      salt,
      isLocallyBlocked: isVersionLocallyBlocked,
    });
    lastRolloutDecision = { version: info.version, decision };
    if (decision.admit) {
      haltedVersions.delete(info.version);
    } else if (decision.reason === 'halted') {
      haltedVersions.add(info.version);
    }
    const safeVersion = typeof info.version === 'string' ? info.version.replace(/[\r\n]/g, '') : '';
    const pctSuffix =
      decision.effectivePercentage !== undefined ? `, pct=${decision.effectivePercentage}` : '';
    requireLogger().info(
      `Rollout admission for v${safeVersion}: ${decision.admit ? 'admitted' : 'denied'} (${decision.reason}${pctSuffix})`
    );
    if (
      !decision.admit &&
      (decision.reason === 'halted' || decision.reason === 'local-blocklist')
    ) {
      clearRevokedPendingUpdate(info.version);
    }
    return decision.admit;
  };

  // Windows-only runtime cert-chain verification. Defeats MITM scenarios
  // where an attacker obtains a CN-matching cert from a different CA —
  // pinning the Microsoft Trusted Signing intermediate blocks that.
  //
  // Leaf-thumbprint pinning is intentionally NOT used: Microsoft Trusted
  // Signing leaf certs are 72-hour short-lived, auto-renewed daily. See
  // spec internal-reference
  if (process.platform === 'win32') {
    // electron-updater exposes `verifyUpdateCodeSignature` as a runtime hook
    // on the AppUpdater instance — it's a documented monkey-patch point in
    // electron-builder's codebase but is not in the published TypeScript
    // types. A narrow intersection cast `as typeof autoUpdater & { ... }` is
    // redundant per typescript:S4323 (the intersection doesn't actually
    // change the assignability, since `autoUpdater` already accepts property
    // assignment). `as any` is the pragmatic workaround with a specific
    // invariant rationale rather than a pretend-narrower type.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- electron-updater.AppUpdater type omits the runtime-monkey-patchable verifyUpdateCodeSignature hook; see extractChain comment block above for the pinning rationale this override enables
    (autoUpdater as any).verifyUpdateCodeSignature = async (
      publisherNames: string[],
      filePath: string
    ): Promise<string | null> => {
      const expectedVersion =
        announcedUpdateVersion ??
        extractWindowsInstallerVersion(path.win32.basename(filePath)) ??
        undefined;
      const result = await verifyWindowsUpdateSignature(filePath, publisherNames, expectedVersion);
      return result === 'verified' ? null : 'Windows update signature verification failed';
    };
  }

  // ─── Event handlers ─────────────────────────────────────────────────

  autoUpdater.on('checking-for-update', () => {
    requireLogger().info(
      `Checking for updates (current: v${app.getVersion()}, ${process.platform}/${process.arch})`
    );
    updateSplashStatus('Checking the airwaves...');
  });

  const suppressUpdateAnnouncement = (version: string): void => {
    if (announcedUpdateVersion === version) {
      announcedUpdateVersion = null;
      announcedUpdateChannel = null;
    }
    updateSplashStatus('All systems go');
    sendToRenderer('update:not-available', { version: app.getVersion() });
    notifyTray(settledTrayState());
  };

  const hasInvalidManifestFiles = (info: UpdateInfo): boolean => {
    const rawInfo = info as UpdateInfo & { files?: unknown; path?: unknown };
    return (
      (rawInfo.files !== undefined || rawInfo.path !== undefined) &&
      !validateUpdateManifestFiles(rawInfo, process.platform)
    );
  };

  autoUpdater.on('update-available', (info: UpdateInfo) => {
    feedSwitchedRequiresCheck = false;
    // Defense-in-depth: reject unsafe manifest artifact entries if present.
    if (hasInvalidManifestFiles(info)) {
      requireLogger().error(
        'SECURITY: Update announcement suppressed by platform artifact filename allow-list'
      );
      suppressUpdateAnnouncement(info.version);
      return;
    }
    if (isBlockedByVersionFloor(info.version)) {
      requireLogger().error('SECURITY: Update announcement suppressed by monotonic version floor');
      suppressUpdateAnnouncement(info.version);
      return;
    }
    // Defense-in-depth: suppress announcement if denied by local blocklist,
    // cached rollout decision, invalid manifest value, or manifest=0 without policy admission.
    const manifestPct = (info as UpdateInfo & { stagingPercentage?: unknown }).stagingPercentage;
    const cachedMatches = lastRolloutDecision?.version === info.version;
    const cachedAdmitted = cachedMatches && lastRolloutDecision?.decision.admit === true;
    const cachedDenied = cachedMatches && lastRolloutDecision?.decision.admit === false;
    const invalidManifestPct =
      manifestPct !== undefined &&
      (typeof manifestPct !== 'number' ||
        !Number.isInteger(manifestPct) ||
        manifestPct < 0 ||
        manifestPct > 100);
    const manifestHalted = manifestPct === 0;
    if (
      isVersionLocallyBlocked(info.version) ||
      cachedDenied ||
      invalidManifestPct ||
      (manifestHalted && !cachedAdmitted)
    ) {
      const safeVersion =
        typeof info.version === 'string' ? info.version.replace(/[\r\n]/g, '') : '';
      requireLogger().info(`Update announcement suppressed for v${safeVersion} by rollout guard`);
      suppressUpdateAnnouncement(info.version);
      return;
    }
    requireLogger().info(
      `Update available: v${app.getVersion()} → v${info.version} (released ${info.releaseDate ?? 'unknown'})`
    );
    resetProgressLogThrottle();
    updateSplashStatus(`New flight plan detected: v${sanitizeDisplayVersion(info.version)}`);
    sendToRenderer('update:available', {
      version: info.version,
      releaseNotes: info.releaseNotes,
      releaseDate: info.releaseDate,
    });
    announcedUpdateVersion = info.version;
    announcedUpdateChannel = activeUpdateChannel;
    announcedReleaseNotes = typeof info.releaseNotes === 'string' ? info.releaseNotes : null;
    if (startupSplashActive && activeCheckOrigin === 'startup') {
      startupAvailableVersion = info.version;
    }
    notifyTray(settledTrayState());
  });

  autoUpdater.on('update-not-available', (info: UpdateInfo) => {
    feedSwitchedRequiresCheck = false;
    requireLogger().info(`Up to date (v${info.version})`);
    updateSplashStatus('All systems go');
    sendToRenderer('update:not-available', { version: info.version });
    if (!pendingUpdateVersion) {
      announcedUpdateVersion = null;
      announcedUpdateChannel = null;
      notifyTray('none');
    }
  });

  autoUpdater.on('download-progress', (progress: ProgressInfo) => {
    const now = Date.now();
    if (
      progress.percent >= 100 ||
      lastProgressLogPercent < 0 ||
      progress.percent - lastProgressLogPercent >= PROGRESS_LOG_STEP_PERCENT ||
      now - lastProgressLogAt >= PROGRESS_LOG_INTERVAL_MS
    ) {
      lastProgressLogPercent = progress.percent;
      lastProgressLogAt = now;
      const msg = `${progress.percent.toFixed(1)}% (${formatBytes(progress.transferred)}/${formatBytes(progress.total)})`;
      requireLogger().info(`Download: ${msg}`);
    }
    showSplashProgress(progress.percent);
    updateSplashStatus(`Fueling up... ${progress.percent.toFixed(0)}%`);
    sendToRenderer('update:download-progress', {
      percent: progress.percent,
      transferred: progress.transferred,
      total: progress.total,
      bytesPerSecond: progress.bytesPerSecond,
    });
    notifyTray('downloading', progress.percent);
  });

  autoUpdater.on('update-downloaded', (event: UpdateDownloadedEvent) => {
    if (isBlockedByVersionFloor(event.version)) {
      requireLogger().error(
        'SECURITY: Discarding downloaded update rejected by monotonic version floor'
      );
      discardUpdateForFloor(event.version);
      return;
    }
    if (isVersionLocallyBlocked(event.version) || haltedVersions.has(event.version)) {
      const safeVersion =
        typeof event.version === 'string' ? event.version.replace(/[\r\n]/g, '') : '';
      requireLogger().warn(
        `Discarding downloaded update v${safeVersion}: revoked by rollout guard`
      );
      if (announcedUpdateVersion === event.version) {
        announcedUpdateVersion = null;
        announcedUpdateChannel = null;
      }
      discardPreparedUpdate(requireLogger(), true);
      notifyTray(settledTrayState());
      sendToRenderer('update:not-available', { version: app.getVersion() });
      return;
    }
    pendingGeneration += 1;
    pendingUpdateVersion = event.version;
    pendingDownloadedFile = event.downloadedFile;
    pendingExpectedSha512 = extractExpectedSha512(event);
    pendingUpdateChannel = downloadStartChannel ?? activeUpdateChannel;
    downloadStartChannel = null;
    resetProgressLogThrottle();
    requireLogger().info(`Downloaded v${event.version} — ready to install`);
    showSplashProgress(100);
    updateSplashStatus('Ready for liftoff');
    sendToRenderer('update:downloaded', { version: event.version });
    notifyTray('ready');
  });

  autoUpdater.on('error', (error: Error) => {
    feedSwitchedRequiresCheck = false;
    const freshPilotErr = consumeFreshPilotTicketError();
    if (freshPilotErr) {
      handlePilotTicketUpdaterError(freshPilotErr);
      return;
    }

    const msg = error.message;
    // Cert-pin failures surface as net-layer TLS errors (e.g. ERR_CERT_*,
    // "certificate verify failed"). They are security events with their own
    // subtype so the renderer can show the cert-pin-specific banner copy. #658
    const isCertPinFailure = /certificate|cert.?pin|ERR_CERT/i.test(msg);
    const isPublisherFailure = /publisher|signature|not signed/i.test(msg);
    const isSecurityEvent = isCertPinFailure || isPublisherFailure;
    let subtype: 'cert-pin-failure' | 'publisher-failure' | undefined;
    if (isCertPinFailure) {
      subtype = 'cert-pin-failure';
    } else if (isPublisherFailure) {
      subtype = 'publisher-failure';
    }

    if (isSecurityEvent) {
      const label = isCertPinFailure ? 'cert-pin verification' : 'signer verification';
      requireLogger().error(
        `SECURITY: Update ${label} failed — ${msg}${error.stack ? '\n' + error.stack : ''}`
      );
      updateSplashError(
        isCertPinFailure
          ? 'Update blocked: cert verification failed'
          : 'Update blocked: signature verification failed'
      );
    } else {
      requireLogger().error(`Error: ${msg}${error.stack ? '\n' + error.stack : ''}`);
      updateSplashError('Houston, we have a problem');
    }
    resetProgressLogThrottle();
    sendToRenderer('update:error', {
      message: toSafeUpdateErrorMessage(subtype),
      securityEvent: isSecurityEvent,
      subtype,
    });
    // 'none' only when no version is pending: a downloaded update stays ready, an
    // announced one stays downloadable.
    notifyTray(settledTrayState());
  });
}

/** Start the scheduled update check interval (idempotent). */
export function startScheduledUpdateChecks(opts?: { skipInitialDelayCheck?: boolean }): void {
  if (checkInterval) return;

  const scheduledCheck = () => {
    runUpdateCheck('scheduled').catch((err: unknown) => {
      logger?.error(`Scheduled update check failed: ${(err as Error).message}`);
    });
  };
  if (!opts?.skipInitialDelayCheck) {
    setTimeout(scheduledCheck, STARTUP_CHECK_DELAY_MS);
  }
  checkInterval = setInterval(scheduledCheck, UPDATE_CHECK_INTERVAL_MS);
}

export function initAutoUpdater(
  mainWindowGetter: () => RendererPushTarget | null,
  releaseUpdateQuitVeto?: () => void,
  trayUpdateState?: (state: TrayUpdateState, percent?: number) => void,
  options?: { deferScheduledChecks?: boolean }
): void {
  getWindow = mainWindowGetter;
  releaseQuitVetoForUpdate = releaseUpdateQuitVeto ?? null;
  onTrayUpdateState = trayUpdateState ?? null;

  if (!app.isPackaged) {
    // No logger yet in dev mode — use console directly
    console.debug('[updater] Skipping auto-update in development');
    return;
  }

  // Always register settings and event handlers so renderer events work
  // even when login/session restore has not run yet.
  ensureUpdaterReady();

  configureUpdateFeed();
  if (!options?.deferScheduledChecks) {
    startScheduledUpdateChecks();
  }
}

// ─── Public API (consumed by IPC handlers in main.ts) ─────────────────

async function runUpdateCheck(
  origin: 'scheduled' | 'manual' | 'forced' | 'startup'
): Promise<void> {
  if (
    activeUpdateChannel === 'pilot' &&
    custodyFor(SAAS_SERVICE_ID, getApiBaseUrl()).getCachedAccessToken() === null
  ) {
    if (origin === 'scheduled' || origin === 'startup') {
      logger?.info('Skipping Pilot update check: no active SaaS session');
      return;
    }
    const authMsg = 'Sign in to Concord Voice to check for Pilot updates.';
    sendToRenderer('update:error', { message: authMsg });
    throw new PilotTicketError('unauthenticated', authMsg);
  }

  lastPilotTicketError = null;
  lastHandledPilotError = null;
  activeCheckOrigin = origin;
  try {
    await autoUpdater.checkForUpdates();
  } catch (error) {
    const handled = consumeHandledPilotError();
    if (handled?.kind === 'ineligible') {
      revertPilotToStable();
      if (!pilotRevertFollowUpInFlight) {
        pilotRevertFollowUpInFlight = true;
        try {
          await autoUpdater.checkForUpdates();
        } finally {
          pilotRevertFollowUpInFlight = false;
        }
      }
      return;
    }
    if (handled?.kind === 'unauthenticated' && (origin === 'scheduled' || origin === 'startup')) {
      return;
    }
    // Log raw sanitized diagnostics, then throw fixed copy so IPC callers
    // never surface third-party error text directly in first-party UI.
    logger?.error(`Check failed: ${(error as Error).message}`);
    throw new Error('Update check failed. Please try again later.');
  } finally {
    activeCheckOrigin = null;
  }
}

async function raceWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number
): Promise<{ timedOut: true } | { timedOut: false; value: T }> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise.then((value) => ({ timedOut: false as const, value })),
      new Promise<{ timedOut: true }>((resolve) => {
        timer = setTimeout(() => resolve({ timedOut: true }), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

async function ensurePilotAuthForStartup(deadlineMs: number): Promise<boolean> {
  const custody = custodyFor(SAAS_SERVICE_ID, getApiBaseUrl());
  if (custody.getCachedAccessToken() !== null) return true;
  const remaining = Math.max(0, deadlineMs - Date.now());
  if (remaining === 0) return false;
  try {
    const restored = await raceWithTimeout(custody.restoreRefreshToken(), remaining);
    if (restored.timedOut || restored.value.status !== 'ok') return false;
    const remembered = await raceWithTimeout(
      rememberSavedKey(custody, new URL(getApiBaseUrl()).origin),
      Math.max(0, deadlineMs - Date.now())
    );
    if (remembered.timedOut) return false;
    const refreshRemaining = Math.max(0, deadlineMs - Date.now());
    if (refreshRemaining === 0) return false;
    const refreshed = await raceWithTimeout(custody.performRefresh(), refreshRemaining);
    if (refreshed.timedOut) return false;
    return custody.getCachedAccessToken() !== null;
  } catch {
    return false;
  }
}

/**
 * Run a bounded pre-login auto-update check and silent install during the startup splash screen.
 * Fails open to launching the main window on offline, timeout, or verification errors.
 */
export async function runStartupSplashAutoUpdate(opts: {
  skipDueToRollbackOrCrashLoop: boolean;
}): Promise<'installing' | 'checked' | 'skipped'> {
  if (!app.isPackaged || opts.skipDueToRollbackOrCrashLoop) {
    return 'skipped';
  }
  ensureUpdaterReady();
  if (!getAutoUpdateState().effective) {
    logger?.info('Startup splash auto-update skipped (disabled on Stable channel)');
    return 'skipped';
  }

  const deadlineMs = Date.now() + STARTUP_UPDATE_CHECK_TIMEOUT_MS;
  if (activeUpdateChannel === 'pilot') {
    const authenticated = await ensurePilotAuthForStartup(deadlineMs);
    if (!authenticated) {
      logger?.info('Startup splash Pilot check skipped: no active SaaS session');
      return 'skipped';
    }
  }

  startupAvailableVersion = null;
  startupSplashActive = true;
  try {
    updateSplashStatus('Checking for updates...');
    const remaining = Math.max(100, deadlineMs - Date.now());
    try {
      const checkResult = await raceWithTimeout(runUpdateCheck('startup'), remaining);
      if (checkResult.timedOut) {
        logger?.warn('Startup splash update check timed out; continuing launch');
        updateSplashStatus('Preparing for launch...');
        return 'checked';
      }
    } catch (err) {
      logger?.warn(`Startup splash update check failed: ${(err as Error).message}`);
      updateSplashStatus('Preparing for launch...');
      return 'checked';
    }

    const targetVersion = startupAvailableVersion;
    startupAvailableVersion = null;
    if (!targetVersion) {
      updateSplashStatus('All systems go');
      return 'checked';
    }

    try {
      updateSplashStatus(`Downloading v${targetVersion}...`);
      const downloadResult = await raceWithTimeout(
        downloadUpdate(),
        STARTUP_UPDATE_DOWNLOAD_TIMEOUT_MS
      );
      if (downloadResult.timedOut) {
        logger?.warn('Startup splash update download timed out; continuing launch');
        updateSplashError('Update timed out — launching current version');
        return 'checked';
      }
      const installResult = await raceWithTimeout(
        safeQuitAndInstall(),
        STARTUP_UPDATE_INSTALL_TIMEOUT_MS
      );
      if (installResult.timedOut) {
        logger?.warn('Startup splash update install handoff timed out; continuing launch');
        updateSplashError('Update timed out — launching current version');
        return 'checked';
      }
      if (installResult.value) return 'installing';
      updateSplashError('Update failed — launching current version');
      return 'checked';
    } catch (err) {
      logger?.warn(`Startup splash update download failed: ${(err as Error).message}`);
      updateSplashError('Update failed — launching current version');
      return 'checked';
    }
  } finally {
    startupSplashActive = false;
  }
}

function buildFallbackReleaseNotes(version: string): ReleaseNotesResult {
  const feedNotes = announcedReleaseNotes?.trim();
  if (announcedUpdateVersion === version && feedNotes) {
    return {
      version,
      summary: '',
      body: feedNotes,
      source: 'feed',
    };
  }
  return {
    version: STRICT_SEMVER_RE.test(version) ? version : '',
    summary: '',
    body: '',
    source: 'unavailable',
  };
}

async function readBoundedResponseText(res: Response, maxBytes: number): Promise<string | null> {
  const contentLength = res.headers?.get?.('content-length');
  if (contentLength) {
    const parsedLen = Number(contentLength);
    if (Number.isFinite(parsedLen) && parsedLen > maxBytes) {
      return null;
    }
  }
  if (!res.body || typeof res.body.getReader !== 'function') {
    const text = await res.text();
    return Buffer.byteLength(text, 'utf-8') <= maxBytes ? text : null;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf-8');
}

/**
 * Fetch release notes for a public desktop release tag from the static GitHub raw host.
 * Strictly validates X.Y.Z semver, forbids redirects, bounds timeout (5s) and size (256 KiB).
 */
export async function fetchRemoteReleaseNotes(rawVersion: unknown): Promise<ReleaseNotesResult> {
  if (typeof rawVersion !== 'string' || !STRICT_SEMVER_RE.test(rawVersion)) {
    const version = typeof rawVersion === 'string' ? rawVersion : '';
    return buildFallbackReleaseNotes(version);
  }
  const cached = releaseNotesCache.get(rawVersion);
  if (cached) return cached;

  const url = `${RELEASE_NOTES_BASE_URL}/v${rawVersion}/CHANGELOG.md`;
  try {
    const res = await net.fetch(url, {
      method: 'GET',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(RELEASE_NOTES_TIMEOUT_MS),
    });
    if (!res.ok) {
      return buildFallbackReleaseNotes(rawVersion);
    }
    const text = await readBoundedResponseText(res, RELEASE_NOTES_MAX_BYTES);
    if (!text) {
      return buildFallbackReleaseNotes(rawVersion);
    }
    const stripped = stripUnreleasedSections(text);
    const sections = parseChangelog(stripped);
    const match = sections.find((s) => s.version === rawVersion);
    if (!match) {
      return buildFallbackReleaseNotes(rawVersion);
    }
    const result: ReleaseNotesResult = {
      version: rawVersion,
      summary: match.preamble || '',
      body: match.body,
      source: 'remote',
    };
    if (releaseNotesCache.size >= RELEASE_NOTES_CACHE_MAX_ENTRIES) {
      const oldestKey = releaseNotesCache.keys().next().value;
      if (oldestKey !== undefined) releaseNotesCache.delete(oldestKey);
    }
    releaseNotesCache.set(rawVersion, result);
    return result;
  } catch {
    return buildFallbackReleaseNotes(rawVersion);
  }
}

export async function checkForUpdates(): Promise<void> {
  await runUpdateCheck('manual');
}

/**
 * Force an immediate update check, bypassing the scheduled-check cadence.
 * Invoked by the renderer's attestation 403-retry path (and user-triggered
 * "check now" actions). Always uses the static public recovery feed (#1981) —
 * never a server-supplied URL.
 */
export async function forceCheckForUpdates(
  reason: 'attestation_required' | 'user_triggered'
): Promise<void> {
  logger?.info(`forceCheckForUpdates: ${reason}`);
  await runUpdateCheck('forced');
}

export async function downloadUpdate(): Promise<string[]> {
  if (handlersRegistered && !downloadGuardInstalled) {
    throw new Error('Update download blocked: request guard unavailable');
  }
  if (installInFlight) throw new Error('Update installation in progress. Please try again later.');
  const targetRevoked =
    announcedUpdateVersion !== null
      ? isVersionLocallyBlocked(announcedUpdateVersion) ||
        haltedVersions.has(announcedUpdateVersion) ||
        (lastRolloutDecision?.version === announcedUpdateVersion &&
          !lastRolloutDecision.decision.admit)
      : lastRolloutDecision !== null && !lastRolloutDecision.decision.admit;
  if (targetRevoked) {
    announcedUpdateVersion = null;
    announcedUpdateChannel = null;
    notifyTray(settledTrayState());
    throw new Error('Update is no longer eligible for download.');
  }
  if (
    feedSwitchedRequiresCheck ||
    (announcedUpdateVersion !== null && announcedUpdateChannel !== activeUpdateChannel)
  ) {
    announcedUpdateVersion = null;
    announcedUpdateChannel = null;
    notifyTray(settledTrayState());
    throw new Error('Update channel changed; please check for updates again.');
  }
  // Upstream changes its installer selection before emitting update-downloaded.
  lastPilotTicketError = null;
  lastHandledPilotError = null;
  downloadsInFlight += 1;
  downloadStartChannel = activeUpdateChannel;
  try {
    return await autoUpdater.downloadUpdate();
  } catch (err) {
    const handled = consumeHandledPilotError();
    if (handled?.kind === 'ineligible') {
      revertPilotToStable();
      throw new Error('Pilot access is no longer active. Switched back to the Stable channel.');
    }
    throw err;
  } finally {
    downloadsInFlight -= 1;
    if (downloadsInFlight === 0) {
      downloadStartChannel = null;
    }
  }
}

/**
 * Linux-only pre-install signature gate (#653). Verifies the downloaded
 * artifact's detached Ed25519 signature against the bundled public key.
 * Returns a LinuxVerifyResult — `verified: true` to proceed, otherwise REFUSE.
 * Fail-closed: a missing downloaded path refuses with `kind: 'unavailable'`
 * (a config/availability state, not evidence of tampering). The `.sig` is
 * fetched from the same static public recovery feed the updater already uses.
 */
async function verifyLinuxUpdateBeforeInstall(
  file: string | null,
  targetVersion: string
): Promise<LinuxVerifyResult> {
  if (!file) {
    return { verified: false, reason: 'no downloaded artifact path captured', kind: 'unavailable' };
  }
  const fileName = path.basename(file);
  const expectedType = resolveRuntimeLinuxPackageType();
  const expectedArch = resolveLinuxExpectedArch();
  if (!expectedArch) {
    return {
      verified: false,
      reason: 'unsupported Linux update architecture',
      kind: 'unavailable',
    };
  }
  const expected: LinuxArtifactExpectation = {
    expectedName: fileName,
    expectedVersion: targetVersion,
    expectedType,
    expectedArch,
  };
  if (pendingUpdateChannel === 'pilot') {
    const sigUrl = `${PILOT_UPDATE_ENDPOINT_URL}/${fileName}.sig.json`;
    try {
      return await verifyLinuxArtifact(
        file,
        sigUrl,
        async (url) => {
          try {
            return await fetchPilotSig(url, net.fetch, mintSaaSPilotTicket, (opts) =>
              net.request(opts)
            );
          } catch (err) {
            if (err instanceof PilotTicketError && err.kind === 'ineligible') {
              pendingPilotIneligibleRevert = true;
            }
            throw err;
          }
        },
        expected
      );
    } catch (err) {
      if (err instanceof PilotTicketError) {
        if (err.kind === 'ineligible') {
          pendingPilotIneligibleRevert = true;
          return {
            verified: false,
            reason: 'Pilot access is no longer active',
            kind: 'unavailable',
          };
        }
        return { verified: false, reason: err.message, kind: 'unavailable' };
      }
      throw err;
    }
  }
  const sigUrl = `${UPDATE_ENDPOINT_URL}/${fileName}.sig.json`;
  return verifyLinuxArtifact(file, sigUrl, net.fetch, expected);
}

/** Refuse a Windows installer whose trust could not be re-established this session. */
function refuseUnverifiedWindowsInstaller(verdict: Exclude<WindowsVerification, 'verified'>): void {
  if (announcedUpdateVersion === null && pendingUpdateVersion !== null) {
    announcedUpdateVersion = pendingUpdateVersion;
    announcedUpdateChannel = pendingUpdateChannel;
  }
  pendingUpdateVersion = null;
  pendingDownloadedFile = null;
  pendingExpectedSha512 = null;
  pendingGeneration += 1;
  discardPreparedUpdate(requireLogger());
  // The installer was discarded; the user must download again.
  notifyTray(settledTrayState());
  updateSplashError('Update could not be verified');
  sendToRenderer(
    'update:error',
    verdict === 'rejected'
      ? {
          message:
            'Update blocked: Windows signature verification failed. Please download the update again.',
          securityEvent: true,
          subtype: 'publisher-failure',
        }
      : {
          message:
            'Update could not be verified right now. Please download the update again and retry.',
        }
  );
}

/** Report a Linux pre-install refusal with tamper-vs-availability copy. */
function refuseUnverifiedLinuxInstaller(
  result: Extract<LinuxVerifyResult, { verified: false }>
): void {
  if (result.kind === 'tampered') {
    requireLogger().error(`SECURITY: Linux update signature INVALID — ${result.reason}`);
    updateSplashError('Update blocked: signature verification failed');
    sendToRenderer('update:error', {
      message: 'Update blocked: installer signature verification failed.',
      securityEvent: true,
      subtype: 'signature-failure',
    });
    return;
  }
  requireLogger().warn(`Linux update could not be verified — ${result.reason}`);
  updateSplashError('Update could not be verified — try again later');
  sendToRenderer('update:error', {
    message:
      'Update could not be verified right now. Please try again later, or download the latest from the official Releases page.',
  });
}

function refuseUnverifiedDarwinInstaller(verdict: 'tampered' | 'unavailable'): void {
  if (verdict === 'tampered') {
    requireLogger().error('SECURITY: macOS update sha512 verification failed');
    updateSplashError('Update blocked: integrity verification failed');
    sendToRenderer('update:error', {
      message: 'Update blocked: installer integrity verification failed.',
      securityEvent: true,
      subtype: 'signature-failure',
    });
    return;
  }
  requireLogger().warn('macOS update integrity could not be verified right now');
  updateSplashError('Update could not be verified — try again later');
  sendToRenderer('update:error', {
    message: 'Update could not be verified right now. Please download the update again and retry.',
  });
}

async function verifyWindowsInstallGate(
  downloadedFile: string | null,
  targetVersion: string,
  abandonStaleSelection: () => boolean
): Promise<boolean> {
  // Cached NSIS bytes bypass the download hook in electron-updater 6.8.9.
  // Re-establish trust in this session using the binary-owned publisher policy.
  const verdict = downloadedFile
    ? await verifyWindowsUpdateSignature(downloadedFile, ALLOWED_WINDOWS_PUBLISHERS, targetVersion)
    : 'unavailable';
  if (abandonStaleSelection()) return false;
  if (verdict === 'verified') return true;
  refuseUnverifiedWindowsInstaller(verdict);
  return false;
}

async function verifyLinuxInstallGate(
  downloadedFile: string | null,
  targetVersion: string,
  abandonStaleSelection: () => boolean
): Promise<boolean> {
  const result = await verifyLinuxUpdateBeforeInstall(downloadedFile, targetVersion);
  if (abandonStaleSelection()) return false;
  if (result.verified) return true;
  refuseUnverifiedLinuxInstaller(result);
  return false;
}

async function verifyDarwinInstallGate(
  downloadedFile: string | null,
  abandonStaleSelection: () => boolean
): Promise<boolean> {
  const verdict =
    downloadedFile && pendingExpectedSha512
      ? await verifyFileSha512(downloadedFile, pendingExpectedSha512)
      : 'tampered';
  if (abandonStaleSelection()) return false;
  if (verdict === 'verified') return true;
  refuseUnverifiedDarwinInstaller(verdict);
  return false;
}

/**
 * Platform pre-install signature/integrity gate. Returns true only when
 * installation may proceed; every refusal (including a selection that changed
 * during the await) has already been reported to the renderer.
 */
async function passesPlatformInstallGate(
  downloadedFile: string | null,
  targetVersion: string,
  abandonStaleSelection: () => boolean
): Promise<boolean> {
  if (process.platform === 'win32') {
    return verifyWindowsInstallGate(downloadedFile, targetVersion, abandonStaleSelection);
  }
  if (process.platform === 'linux') {
    return verifyLinuxInstallGate(downloadedFile, targetVersion, abandonStaleSelection);
  }
  if (process.platform === 'darwin') {
    return verifyDarwinInstallGate(downloadedFile, abandonStaleSelection);
  }
  return true;
}

function refuseRevokedInstall(targetVersion: string, locallyBlocked: boolean): void {
  logger?.warn(
    `Refusing install of ${locallyBlocked ? 'locally blocked' : 'remotely halted'} version v${targetVersion}`
  );
  pendingUpdateVersion = null;
  pendingDownloadedFile = null;
  pendingExpectedSha512 = null;
  pendingGeneration += 1;
  if (announcedUpdateVersion === targetVersion) {
    announcedUpdateVersion = null;
    announcedUpdateChannel = null;
  }
  discardPreparedUpdate(requireLogger(), true);
  notifyTray(settledTrayState());
  sendToRenderer('update:error', {
    message: locallyBlocked
      ? 'This update version previously crashed on startup and has been blocked. A newer fixed release is required.'
      : 'This update release has been paused. A newer release is required.',
  });
}

/**
 * Safe quit-and-install: creates a backup + sentinel before handing off
 * to electron-updater's quitAndInstall(). If backup creation fails the
 * install is aborted and the user is notified (#384).
 */
export async function safeQuitAndInstall(): Promise<boolean> {
  if (installInFlight || downloadsInFlight > 0) {
    sendToRenderer('update:error', {
      message: 'An update operation is in progress. Please try again later.',
    });
    return false;
  }
  const currentVersion = app.getVersion();
  const targetVersion = pendingUpdateVersion;
  const downloadedFile = pendingDownloadedFile;
  const generation = pendingGeneration;
  if (!targetVersion) {
    logger?.error('safeQuitAndInstall called but no pending update version');
    sendToRenderer('update:error', { message: 'No update downloaded.' });
    return false;
  }
  if (isBlockedByVersionFloor(targetVersion)) {
    rejectInstallForVersionFloor(targetVersion);
    return false;
  }
  const locallyBlocked = isVersionLocallyBlocked(targetVersion);
  if (locallyBlocked || haltedVersions.has(targetVersion)) {
    refuseRevokedInstall(targetVersion, locallyBlocked);
    return false;
  }
  // Own the install before the first await; public downloads cannot overlap it.
  installInFlight = true;
  const selectionIsCurrent = (): boolean =>
    pendingGeneration === generation &&
    pendingUpdateVersion === targetVersion &&
    pendingDownloadedFile === downloadedFile;
  const abandonStaleSelection = (): boolean => {
    if (!selectionIsCurrent()) {
      discardPreparedUpdate(requireLogger(), false);
      logger?.warn('Update selection changed; install aborted');
      sendToRenderer('update:error', {
        message: 'The downloaded update changed. Please try installing again.',
      });
      return true;
    }
    const blockedNow = isVersionLocallyBlocked(targetVersion);
    if (blockedNow || haltedVersions.has(targetVersion)) {
      refuseRevokedInstall(targetVersion, blockedNow);
      return true;
    }
    return false;
  };
  try {
    logger?.info(`Preparing safe update: v${currentVersion} → v${targetVersion}`);
    const prepared = await prepareForUpdate(currentVersion, targetVersion, requireLogger());
    if (abandonStaleSelection()) return false;
    if (!prepared) {
      logger?.error('Failed to prepare safety backup, aborting update install');
      sendToRenderer('update:error', {
        message: 'Failed to create safety backup. Update aborted — you can retry.',
      });
      return false;
    }
    if (!(await passesPlatformInstallGate(downloadedFile, targetVersion, abandonStaleSelection)))
      return false;

    if (abandonStaleSelection()) return false;
    logger?.info('Safety sentinel written, proceeding with quitAndInstall(true, true)');
    // No await between final selection check, veto release, and installer handoff.
    releaseQuitVetoForUpdate?.();
    autoUpdater.quitAndInstall(true, true);
    return true;
  } catch {
    logger?.error('Update installation aborted: safety operation unavailable');
    sendToRenderer('update:error', {
      message: 'Update installation could not be prepared. Please try again later.',
    });
    return false;
  } finally {
    installInFlight = false;
    if (pendingPilotIneligibleRevert) {
      pendingPilotIneligibleRevert = false;
      revertPilotToStable();
    }
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Compatibility hook after login; packaged builds keep the static recovery feed. */
export function setUpdateFeedUrl(_apiBase: string): void {
  if (!app.isPackaged) {
    console.debug('[updater] setUpdateFeedUrl: no-op in development mode');
    return;
  }
  ensureUpdaterReady();
  configureUpdateFeed();
  startScheduledUpdateChecks();
}

/** Stop scheduled update checks (called on app quit). */
export function stopAutoUpdater(): void {
  if (checkInterval) {
    clearInterval(checkInterval);
    checkInterval = null;
  }
}

/** Get the update logger instance (available after initAutoUpdater or ensureUpdaterReady). */
export function getUpdateLogger(): UpdateLogger | null {
  return logger;
}

/** Get the path to today's update log file. */
export function getUpdateLogPath(): string | null {
  return logger?.getLogPath() ?? null;
}
