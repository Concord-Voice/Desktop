/**
 * Scoped client-service compatibility evaluator (Self-Hosted#112).
 *
 * Pure, zero-Node-import module. Evaluates protocol, minimum desktop version,
 * minimum IPC contract, and minimum SPA semver base against the client's real
 * capabilities. Never triggers downgrades, alters update feeds, or affects
 * unrelated connections.
 */

import {
  compareDesktopClientVersionToStableFloor,
  isSupportedDesktopClientVersion,
} from './stableDesktopVersion';
import { SUPPORTED_PROTOCOL_VERSION, type ServiceDescriptorSnapshot } from './serviceDescriptor';

export type CompatibilityRefusalReason =
  | 'server_too_old'
  | 'protocol_unsupported'
  | 'desktop_version_too_old'
  | 'ipc_contract_too_old'
  | 'spa_version_too_old'
  | 'invalid_compatibility_floor'
  | 'client_version_unverifiable';

export interface ClientCompatibilityInput {
  readonly desktopVersion: string;
  readonly ipcContractVersion: number;
  /** Stable X.Y.Z base for the bundled renderer (never a git sha7). */
  readonly spaSemverBase?: string;
}

export interface CompatibilityRequiredFloors {
  readonly protocolVersion?: number;
  readonly minDesktopVersion?: string;
  readonly minIpcContract?: number;
  readonly minSpaVersion?: string;
}

export interface CompatibilityEvaluationResult {
  readonly compatible: boolean;
  readonly reasons: readonly CompatibilityRefusalReason[];
  readonly required: CompatibilityRequiredFloors;
}

/**
 * Extract the stable `X.Y.Z` base from a supported desktop/bundled-SPA version
 * string (e.g. `"0.5.1-pilot.2"` -> `"0.5.1"`, `"0.5.1"` -> `"0.5.1"`).
 * Rejects unsupported prereleases and malformed strings identically to
 * `compareDesktopClientVersionToStableFloor`.
 */
export function extractStableDesktopBase(version: string): string | null {
  if (typeof version !== 'string') return null;
  const trimmed = version.trim();
  if (!isSupportedDesktopClientVersion(trimmed)) return null;
  return trimmed.split('-pilot.')[0];
}

function evaluateVersionFloor(
  actualVersion: string,
  minFloor: string,
  tooOldReason: CompatibilityRefusalReason
): CompatibilityRefusalReason | null {
  const cmp = compareDesktopClientVersionToStableFloor(actualVersion, minFloor);
  if (cmp === null) {
    const floorCheck = compareDesktopClientVersionToStableFloor(minFloor, minFloor);
    return floorCheck === null ? 'invalid_compatibility_floor' : 'client_version_unverifiable';
  }
  return cmp < 0 ? tooOldReason : null;
}

function evaluateIpcContractFloor(
  actualContract: number,
  minIpcContract: number
): CompatibilityRefusalReason | null {
  if (!Number.isInteger(minIpcContract) || minIpcContract < 1) {
    return 'invalid_compatibility_floor';
  }
  return actualContract < minIpcContract ? 'ipc_contract_too_old' : null;
}

export function evaluateServiceCompatibility(
  descriptor: ServiceDescriptorSnapshot,
  client: ClientCompatibilityInput
): CompatibilityEvaluationResult {
  const reasons: CompatibilityRefusalReason[] = [];
  const required: {
    protocolVersion?: number;
    minDesktopVersion?: string;
    minIpcContract?: number;
    minSpaVersion?: string;
  } = {};

  const supported = descriptor.compatibility.supportedProtocolVersions;
  if (!supported.includes(SUPPORTED_PROTOCOL_VERSION)) {
    const maxSupported = Math.max(...supported);
    reasons.push(
      maxSupported < SUPPORTED_PROTOCOL_VERSION ? 'server_too_old' : 'protocol_unsupported'
    );
    required.protocolVersion = descriptor.compatibility.protocolVersion;
  }

  const { minDesktopVersion, minIpcContract, minSpaVersion } = descriptor.compatibility;

  if (minDesktopVersion !== null) {
    required.minDesktopVersion = minDesktopVersion;
    const reason = evaluateVersionFloor(
      client.desktopVersion,
      minDesktopVersion,
      'desktop_version_too_old'
    );
    if (reason) reasons.push(reason);
  }

  if (minIpcContract !== null) {
    required.minIpcContract = minIpcContract;
    const reason = evaluateIpcContractFloor(client.ipcContractVersion, minIpcContract);
    if (reason) reasons.push(reason);
  }

  if (minSpaVersion !== null) {
    required.minSpaVersion = minSpaVersion;
    const spaBase = client.spaSemverBase ?? extractStableDesktopBase(client.desktopVersion) ?? '';
    const reason = evaluateVersionFloor(spaBase, minSpaVersion, 'spa_version_too_old');
    if (reason) reasons.push(reason);
  }

  return {
    compatible: reasons.length === 0,
    reasons,
    required,
  };
}
