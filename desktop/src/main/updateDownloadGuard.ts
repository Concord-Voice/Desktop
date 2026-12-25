import {
  ALLOWED_GITHUB_RELEASE_CDN_HOSTS,
  GITHUB_RELEASE_DOWNLOAD_HOST,
  GITHUB_RELEASE_LATEST_PREFIX,
  GITHUB_RELEASE_TAG_PREFIX,
} from '../shared/updateEndpoint';
import type { UpdateChannel } from '../shared/updateChannel';
import { isAllowedR2PresignedUrl, isPilotAssetUrl } from './pilotUpdateTicket';

const MAX_UPDATE_FILENAME_LENGTH = 255;

const WINDOWS_INSTALLER_FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._ -]*\.exe$/;
const WINDOWS_WHITESPACE_BEFORE_EXT_RE = /\s\.exe$/;

const MACOS_ARTIFACT_FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._ -]*\.zip(?:\.blockmap)?$/;
const MACOS_WHITESPACE_BEFORE_EXT_RE = /\s\.zip(?:\.blockmap)?$/;

const LINUX_ARTIFACT_FILENAME_RE =
  /^[A-Za-z0-9][A-Za-z0-9._ -]*\.(?:AppImage|deb|rpm)(?:\.blockmap)?$/;
const LINUX_WHITESPACE_BEFORE_EXT_RE = /\s\.(?:AppImage|deb|rpm)(?:\.blockmap)?$/;

const RELEASE_TAG_RE = /^v?[0-9A-Za-z._-]+$/;
const ENCODED_SEPARATOR_OR_NUL_RE = /%2f|%5c|%00/i;
const RAW_TRAVERSAL_RE = /\/\.\.(?:\/|\?|#|$)|%2e%2e/i;

export interface UpdaterNetSession {
  readonly webRequest?: {
    onBeforeRequest?(
      filter: { urls: string[] },
      listener: (
        details: { url: string },
        callback: (response: { cancel?: boolean }) => void
      ) => void
    ): void;
  };
}

function hasSafeFilenameShape(name: string): boolean {
  return (
    name.length > 0 &&
    name.length <= MAX_UPDATE_FILENAME_LENGTH &&
    !name.includes('..') &&
    !/[\0\r\n/\\:%]/.test(name)
  );
}

/**
 * Strict allow-list for Windows installer filenames received from update feeds
 * or passed to the Authenticode verifier.
 */
export function isAllowedWindowsInstallerFilename(name: string): boolean {
  return (
    hasSafeFilenameShape(name) &&
    WINDOWS_INSTALLER_FILENAME_RE.test(name) &&
    !WINDOWS_WHITESPACE_BEFORE_EXT_RE.test(name)
  );
}

/** Strict allow-list for platform update artifact filenames. */
export function isAllowedPlatformArtifactFilename(
  name: string,
  platform: NodeJS.Platform
): boolean {
  if (!hasSafeFilenameShape(name)) return false;
  if (platform === 'win32') return isAllowedWindowsInstallerFilename(name);
  if (platform === 'darwin') {
    return MACOS_ARTIFACT_FILENAME_RE.test(name) && !MACOS_WHITESPACE_BEFORE_EXT_RE.test(name);
  }
  if (platform === 'linux') {
    return LINUX_ARTIFACT_FILENAME_RE.test(name) && !LINUX_WHITESPACE_BEFORE_EXT_RE.test(name);
  }
  return false;
}

/** Strict allow-list for electron-updater channel manifest filenames. */
export function isAllowedChannelManifestFilename(
  name: string,
  channel: UpdateChannel,
  platform: NodeJS.Platform
): boolean {
  const prefix = channel === 'pilot' ? 'pilot' : 'latest';
  if (platform === 'win32') return name === `${prefix}.yml`;
  if (platform === 'darwin') return name === `${prefix}-mac.yml`;
  if (platform === 'linux') {
    return (
      name === `${prefix}-linux.yml` ||
      name === `${prefix}-linux-arm64.yml` ||
      name === `${prefix}-linux-x64.yml`
    );
  }
  return false;
}

/**
 * Validate update manifest artifact entries before admission or download.
 * Rejects empty/missing file lists, absolute URLs, traversal segments, and
 * characters outside the platform filename allow-list.
 */
export function validateUpdateManifestFiles(
  info: { files?: unknown; path?: unknown } | null | undefined,
  platform: NodeJS.Platform
): boolean {
  if (info == null || !Array.isArray(info.files) || info.files.length === 0) {
    return false;
  }
  for (const entry of info.files) {
    if (typeof entry !== 'object' || entry === null) return false;
    const url = (entry as { url?: unknown }).url;
    if (typeof url !== 'string' || !isAllowedPlatformArtifactFilename(url, platform)) {
      return false;
    }
  }
  if (info.path !== undefined) {
    if (typeof info.path !== 'string' || !isAllowedPlatformArtifactFilename(info.path, platform)) {
      return false;
    }
  }
  return true;
}

function extractSafeDecodedFilename(segment: string): string | null {
  if (!segment || ENCODED_SEPARATOR_OR_NUL_RE.test(segment)) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    return null;
  }
  if (!decoded || decoded.includes('/') || decoded.includes('\\') || decoded.includes('\0')) {
    return null;
  }
  if (decoded.includes('..')) return null;
  return decoded;
}

function extractGitHubReleaseFilename(pathname: string): string | null {
  if (pathname.startsWith(GITHUB_RELEASE_LATEST_PREFIX)) {
    const rest = pathname.slice(GITHUB_RELEASE_LATEST_PREFIX.length);
    if (!rest || rest.includes('/')) return null;
    return extractSafeDecodedFilename(rest);
  }
  if (pathname.startsWith(GITHUB_RELEASE_TAG_PREFIX)) {
    const rest = pathname.slice(GITHUB_RELEASE_TAG_PREFIX.length);
    const slashIdx = rest.indexOf('/');
    if (slashIdx <= 0) return null;
    const tag = rest.slice(0, slashIdx);
    const asset = rest.slice(slashIdx + 1);
    if (!RELEASE_TAG_RE.test(tag) || tag.includes('..')) return null;
    if (!asset || asset.includes('/')) return null;
    return extractSafeDecodedFilename(asset);
  }
  return null;
}

function isAllowedFilenameForChannel(
  name: string,
  channel: UpdateChannel,
  platform: NodeJS.Platform
): boolean {
  return (
    isAllowedChannelManifestFilename(name, channel, platform) ||
    isAllowedPlatformArtifactFilename(name, platform)
  );
}

function isAllowedPilotRequestUrl(
  rawUrl: string,
  pathname: string,
  platform: NodeJS.Platform
): boolean {
  if (isAllowedR2PresignedUrl(rawUrl)) return true;
  if (!isPilotAssetUrl(rawUrl)) return false;
  const lastSlash = pathname.lastIndexOf('/');
  const name = extractSafeDecodedFilename(pathname.slice(lastSlash + 1));
  return name !== null && isAllowedFilenameForChannel(name, 'pilot', platform);
}

function hasUnsafeUrlShape(rawUrl: string, parsed: URL): boolean {
  if (parsed.protocol !== 'https:') return true;
  if (parsed.username !== '' || parsed.password !== '' || parsed.port !== '') return true;
  const rawPath = rawUrl.split(/[?#]/, 1)[0] ?? '';
  return (
    RAW_TRAVERSAL_RE.test(rawPath) ||
    ENCODED_SEPARATOR_OR_NUL_RE.test(parsed.pathname) ||
    parsed.pathname.split('/').includes('..')
  );
}

/**
 * Channel-scoped host, path, and hop-1 filename allow-list for requests made
 * through electron-updater's dedicated netSession.
 *
 * Hop-2 storage/CDN redirect targets (GitHub release asset CDNs and R2
 * presigned URLs) use opaque object paths without installer extensions, so they
 * are pinned by HTTPS scheme, empty userinfo/port, and exact host policy.
 */
export function isAllowedUpdateRequestUrl(
  rawUrl: string,
  channel: UpdateChannel,
  platform: NodeJS.Platform
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (hasUnsafeUrlShape(rawUrl, parsed)) return false;

  if (channel === 'pilot') {
    return isAllowedPilotRequestUrl(rawUrl, parsed.pathname, platform);
  }

  const host = parsed.hostname.toLowerCase();
  if ((ALLOWED_GITHUB_RELEASE_CDN_HOSTS as readonly string[]).includes(host)) {
    return true;
  }
  if (host !== GITHUB_RELEASE_DOWNLOAD_HOST) return false;
  const name = extractGitHubReleaseFilename(parsed.pathname);
  return name !== null && isAllowedFilenameForChannel(name, channel, platform);
}

/**
 * Install the channel-scoped download guard on electron-updater's netSession.
 * Uses `onBeforeRequest` — a separate Chromium event slot from
 * `pilotUpdateTicket.ts`'s `onBeforeSendHeaders` — so both coexist and blocked
 * Pilot URLs are cancelled before a single-use ticket is minted.
 */
export function installUpdateDownloadGuard(
  netSession: UpdaterNetSession | undefined,
  getActiveChannel: () => UpdateChannel,
  platform: NodeJS.Platform,
  onBlocked?: (reason: string) => void
): boolean {
  const webRequest = netSession?.webRequest;
  const onBeforeRequest = webRequest?.onBeforeRequest;
  if (!webRequest || typeof onBeforeRequest !== 'function') {
    return false;
  }
  onBeforeRequest.call(webRequest, { urls: ['*://*/*'] }, (details, callback) => {
    if (isAllowedUpdateRequestUrl(details.url, getActiveChannel(), platform)) {
      callback({});
      return;
    }
    onBlocked?.('disallowed update request URL');
    callback({ cancel: true });
  });
  return true;
}
