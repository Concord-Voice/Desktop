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
    if (maxSupported < SUPPORTED_PROTOCOL_VERSION) {
      reasons.push('server_too_old');
    } else {
      reasons.push('protocol_unsupported');
    }
    required.protocolVersion = descriptor.compatibility.protocolVersion;
  }

  const { minDesktopVersion, minIpcContract, minSpaVersion } = descriptor.compatibility;

  if (minDesktopVersion !== null) {
    required.minDesktopVersion = minDesktopVersion;
    const cmp = compareDesktopClientVersionToStableFloor(client.desktopVersion, minDesktopVersion);
    if (cmp === null) {
      const floorCheck = compareDesktopClientVersionToStableFloor(
        minDesktopVersion,
        minDesktopVersion
      );
      reasons.push(
        floorCheck === null ? 'invalid_compatibility_floor' : 'client_version_unverifiable'
      );
    } else if (cmp < 0) {
      reasons.push('desktop_version_too_old');
    }
  }

  if (minIpcContract !== null) {
    required.minIpcContract = minIpcContract;
    if (!Number.isInteger(minIpcContract) || minIpcContract < 1) {
      reasons.push('invalid_compatibility_floor');
    } else if (client.ipcContractVersion < minIpcContract) {
      reasons.push('ipc_contract_too_old');
    }
  }

  if (minSpaVersion !== null) {
    required.minSpaVersion = minSpaVersion;
    const spaBase = client.spaSemverBase ?? extractStableDesktopBase(client.desktopVersion) ?? '';
    const cmp = compareDesktopClientVersionToStableFloor(spaBase, minSpaVersion);
    if (cmp === null) {
      const floorCheck = compareDesktopClientVersionToStableFloor(minSpaVersion, minSpaVersion);
      reasons.push(
        floorCheck === null ? 'invalid_compatibility_floor' : 'client_version_unverifiable'
      );
    } else if (cmp < 0) {
      reasons.push('spa_version_too_old');
    }
  }

  return {
    compatible: reasons.length === 0,
    reasons,
    required,
  };
}
