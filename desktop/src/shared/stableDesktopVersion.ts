const STABLE_DESKTOP_VERSION_RE = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const PILOT_DESKTOP_VERSION_RE = /^((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.0)-pilot\.(0|[1-9]\d*)$/;
const MAX_STABLE_DESKTOP_VERSION_BYTES = 32;
const MAX_UINT64 = (1n << 64n) - 1n;

/** Matches the control-plane's stable X.Y.Z client-version contract. */
export function isStableDesktopVersion(version: string): boolean {
  const match = STABLE_DESKTOP_VERSION_RE.exec(version);
  if (version.length > MAX_STABLE_DESKTOP_VERSION_BYTES || match?.[0] !== version) {
    return false;
  }
  return version.split('.').every((component) => BigInt(component) <= MAX_UINT64);
}

/** Matches Pilot builds (X.Y.0-pilot.N). */
export function isPilotDesktopVersion(version: string): boolean {
  if (version.length > MAX_STABLE_DESKTOP_VERSION_BYTES) return false;
  const match = PILOT_DESKTOP_VERSION_RE.exec(version);
  return (
    match?.[0] === version && isStableDesktopVersion(match[1]) && BigInt(match[2]) <= MAX_UINT64
  );
}

/** Accepts stable releases and the bounded X.Y.0-pilot.N admission declaration. */
export function isSupportedDesktopClientVersion(version: string): boolean {
  if (isStableDesktopVersion(version)) return true;
  return isPilotDesktopVersion(version);
}

/** Compares two strict stable X.Y.Z versions numerically. */
export function compareStableDesktopVersions(a: string, b: string): number | null {
  if (!isStableDesktopVersion(a) || !isStableDesktopVersion(b)) return null;
  const left = a.split('.').map(BigInt);
  const right = b.split('.').map(BigInt);
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] < right[index]) return -1;
    if (left[index] > right[index]) return 1;
  }
  return 0;
}

/** Compares admission compatibility only; never use this to order update releases. */
export function compareDesktopClientVersionToStableFloor(
  client: string,
  floor: string
): number | null {
  if (!isSupportedDesktopClientVersion(client)) return null;
  return compareStableDesktopVersions(client.split('-pilot.')[0], floor);
}
