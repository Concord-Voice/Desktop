/**
 * Zero-dependency strict SemVer 2.0 parsing, comparison, and PE version
 * matching helpers shared across main-process update checks.
 */

const STRICT_UPDATE_VERSION_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*))*))?$/;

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

function parsePrereleaseIdentifiers(raw: string | undefined): readonly (number | string)[] {
  if (!raw) return [];
  return raw.split('.').map((part) => (NUMERIC_ID_RE.test(part) ? Number(part) : part));
}

export function parseUpdateVersion(raw: unknown): ParsedUpdateVersion | null {
  if (typeof raw !== 'string') return null;
  const match = STRICT_UPDATE_VERSION_RE.exec(raw);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  const prerelease = parsePrereleaseIdentifiers(match[4]);
  for (const id of prerelease) {
    if (typeof id === 'number' && !Number.isSafeInteger(id)) {
      return null;
    }
  }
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

export function matchesPeProductVersion(peProductVersion: string, expectedVersion: string): boolean {
  if (!parseUpdateVersion(expectedVersion)) return false;
  return peProductVersion.trim() === expectedVersion;
}

export function matchesPeFileVersion(peFileVersion: string, expectedVersion: string): boolean {
  const parsed = parseUpdateVersion(expectedVersion);
  if (!parsed) return false;
  const trimmed = peFileVersion.trim();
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
