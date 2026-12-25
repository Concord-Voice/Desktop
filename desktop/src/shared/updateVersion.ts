/**
 * Zero-dependency strict SemVer 2.0 parsing, comparison, and PE version
 * matching helpers shared across main-process update checks.
 */

const MAX_UPDATE_VERSION_LENGTH = 128;
const CORE_VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const PRERELEASE_ID_RE = /^[0-9A-Za-z-]+$/;
const NUMERIC_ID_RE = /^(0|[1-9]\d*)$/;

const WINDOWS_INSTALLER_VERSION_RE =
  /^ConcordVoice-([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)-windows-(?:x64|arm64)-Setup\.exe$/;

export interface ParsedUpdateVersion {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly (number | string)[];
  readonly raw: string;
}

function parsePrereleaseIdentifiers(raw: string | undefined): readonly (number | string)[] | null {
  if (raw === undefined) return [];
  if (raw.length === 0) return null;
  const result: (number | string)[] = [];
  for (const part of raw.split('.')) {
    if (!part || !PRERELEASE_ID_RE.test(part)) return null;
    if (/^\d+$/.test(part)) {
      if (!NUMERIC_ID_RE.test(part)) return null;
      const num = Number(part);
      if (!Number.isSafeInteger(num)) return null;
      result.push(num);
    } else {
      result.push(part);
    }
  }
  return result;
}

export function parseUpdateVersion(raw: unknown): ParsedUpdateVersion | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_UPDATE_VERSION_LENGTH) {
    return null;
  }
  const dashIdx = raw.indexOf('-');
  const corePart = dashIdx === -1 ? raw : raw.slice(0, dashIdx);
  const prePart = dashIdx === -1 ? undefined : raw.slice(dashIdx + 1);
  const coreMatch = CORE_VERSION_RE.exec(corePart);
  if (!coreMatch) return null;
  const major = Number(coreMatch[1]);
  const minor = Number(coreMatch[2]);
  const patch = Number(coreMatch[3]);
  if (
    !Number.isSafeInteger(major) ||
    !Number.isSafeInteger(minor) ||
    !Number.isSafeInteger(patch)
  ) {
    return null;
  }
  const prerelease = parsePrereleaseIdentifiers(prePart);
  if (!prerelease) return null;
  return { major, minor, patch, prerelease, raw };
}

function compareCore(a: ParsedUpdateVersion, b: ParsedUpdateVersion): -1 | 0 | 1 {
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;
  return 0;
}

function compareIdentifier(a: number | string, b: number | string): -1 | 0 | 1 {
  if (a === b) return 0;
  const aIsNum = typeof a === 'number';
  const bIsNum = typeof b === 'number';
  if (aIsNum && bIsNum) return a < b ? -1 : 1;
  if (aIsNum !== bIsNum) return aIsNum ? -1 : 1;
  return a < b ? -1 : 1;
}

function comparePrerelease(
  a: readonly (number | string)[],
  b: readonly (number | string)[]
): -1 | 0 | 1 {
  if (a.length === 0 && b.length === 0) return 0;
  if (a.length === 0) return 1;
  if (b.length === 0) return -1;

  const limit = Math.min(a.length, b.length);
  for (let i = 0; i < limit; i += 1) {
    const cmp = compareIdentifier(a[i], b[i]);
    if (cmp !== 0) return cmp;
  }
  if (a.length === b.length) return 0;
  return a.length < b.length ? -1 : 1;
}

export function compareUpdateVersions(a: string, b: string): -1 | 0 | 1 | null {
  const pa = parseUpdateVersion(a);
  const pb = parseUpdateVersion(b);
  if (!pa || !pb) return null;
  const coreCmp = compareCore(pa, pb);
  if (coreCmp !== 0) return coreCmp;
  return comparePrerelease(pa.prerelease, pb.prerelease);
}

export function isStrictlyNewerVersion(candidate: string, baseline: string): boolean {
  return compareUpdateVersions(candidate, baseline) === 1;
}

export function isVersionAtOrAbove(candidate: string, floor: string): boolean {
  const cmp = compareUpdateVersions(candidate, floor);
  return cmp !== null && cmp >= 0;
}

export function maxUpdateVersion(
  a: string | null | undefined,
  b: string | null | undefined
): string | null {
  const pa = parseUpdateVersion(a);
  const pb = parseUpdateVersion(b);
  if (!pa) return pb ? pb.raw : null;
  if (!pb) return pa.raw;
  const cmp = compareUpdateVersions(pa.raw, pb.raw);
  return cmp !== null && cmp >= 0 ? pa.raw : pb.raw;
}

export function matchesPeProductVersion(
  peProductVersion: string,
  expectedVersion: string
): boolean {
  if (!parseUpdateVersion(expectedVersion)) return false;
  return peProductVersion.trim() === expectedVersion;
}

export function matchesPeFileVersion(peFileVersion: string, expectedVersion: string): boolean {
  const parsed = parseUpdateVersion(expectedVersion);
  if (!parsed) return false;
  const trimmed = peFileVersion.trim();
  // Pilot/prerelease NSIS builds embed the full SemVer string as FileVersion.
  if (trimmed === expectedVersion) return true;
  const baseTriple = `${parsed.major}.${parsed.minor}.${parsed.patch}`;
  if (trimmed === baseTriple) return true;
  if (!trimmed.startsWith(`${baseTriple}.`)) return false;
  return NUMERIC_ID_RE.test(trimmed.slice(baseTriple.length + 1));
}

export function extractWindowsInstallerVersion(filename: string): string | null {
  const match = WINDOWS_INSTALLER_VERSION_RE.exec(filename);
  if (!match) return null;
  return parseUpdateVersion(match[1]) ? match[1] : null;
}
