import type { ServiceId, ServiceKind } from './connectionIdentity';
import type {
  CompatibilityRefusalReason,
  CompatibilityRequiredFloors,
} from './serviceCompatibility';

export type ConnectionPersistence = 'remembered' | 'session-only' | 'signed-out';

export type ConnectionStatus =
  | 'not-checked'
  | 'checking'
  | 'reachable'
  | 'connected'
  | 'offline'
  | 'auth-needed'
  | 'incompatible';

export type ConnectionReachabilityVerdict = 'reachable' | 'offline' | 'incompatible';

export interface ConnectionReachabilitySnapshot {
  readonly status: ConnectionReachabilityVerdict;
  readonly checkedAt: string;
  readonly nextAllowedAt: number;
  readonly reasons?: readonly CompatibilityRefusalReason[];
  readonly required?: CompatibilityRequiredFloors;
  readonly displayName?: string | null;
}

export interface ConnectionCatalogEntry {
  readonly serviceId: ServiceId;
  readonly kind: ServiceKind;
  readonly origin: string;
  readonly displayName: string | null;
  readonly label: string | null;
  /** Stable control-plane service UUID advertised by `/api/v1/service/descriptor` (Self-Hosted#114). */
  readonly advertisedServiceId?: string | null;
  readonly isLive: boolean;
  readonly isForeground: boolean;
  readonly persistence: ConnectionPersistence;
  readonly hasActiveSession: boolean;
  readonly pendingE2EEUnlock: boolean;
  readonly authRequired: boolean;
  readonly addedAt: string | null;
  readonly reachability: ConnectionReachabilitySnapshot | null;
}

export type ConnectionListResult =
  | { readonly status: 'ok'; readonly entries: readonly ConnectionCatalogEntry[] }
  | { readonly status: 'rejected'; readonly reason: string };

export type ConnectionReachabilityRefusal =
  'invalid-service' | 'not-approved' | 'untrusted-sender' | 'not-foreground' | 'busy';

export type ConnectionReachabilityResult =
  | {
      readonly status: 'ok';
      readonly serviceId: ServiceId;
      readonly reachability: ConnectionReachabilitySnapshot;
      readonly cached: boolean;
    }
  | { readonly status: 'rejected'; readonly reason: ConnectionReachabilityRefusal };

export type ConnectionMutationResult =
  | { readonly status: 'ok'; readonly serviceId: ServiceId }
  | { readonly status: 'rejected'; readonly reason: string };

export const CONNECTION_STATUS_COPY: Readonly<
  Record<ConnectionStatus, { readonly label: string; readonly detail: string }>
> = Object.freeze({
  'not-checked': {
    label: 'Not checked',
    detail: 'Not checked yet.',
  },
  checking: {
    label: 'Checking…',
    detail: 'Checking whether this server responds.',
  },
  reachable: {
    label: 'Reachable',
    detail: 'Server responded to an unauthenticated check. Does not verify sign-in or voice/media.',
  },
  connected: {
    label: 'Connected',
    detail: 'Signed in and active in this window. Does not verify voice or media health.',
  },
  offline: {
    label: 'Offline',
    detail: 'Server could not be reached on the last check.',
  },
  'auth-needed': {
    label: 'Sign-in required',
    detail: 'Sign in, complete MFA, or unlock encryption to use this connection.',
  },
  incompatible: {
    label: 'Incompatible',
    detail: 'This server requires a newer or compatible Concord Voice client.',
  },
});

export const CONNECTION_PERSISTENCE_LABEL: Readonly<Record<ConnectionPersistence, string>> =
  Object.freeze({
    remembered: 'Remembered on this device',
    'session-only': 'Session only',
    'signed-out': 'Not signed in',
  });

/**
 * Pure 7-state status derivation. Reachability is strictly distinct from
 * authenticated session state and voice/media health.
 */
export function deriveConnectionStatus(
  entry: Pick<
    ConnectionCatalogEntry,
    'isLive' | 'hasActiveSession' | 'pendingE2EEUnlock' | 'authRequired' | 'reachability'
  >,
  checking: boolean
): ConnectionStatus {
  if (checking) return 'checking';
  if (entry.reachability?.status === 'incompatible') return 'incompatible';
  if (entry.reachability?.status === 'offline') return 'offline';
  if (entry.pendingE2EEUnlock || entry.authRequired) return 'auth-needed';
  if (entry.isLive && entry.hasActiveSession) return 'connected';
  if (entry.reachability?.status === 'reachable') return 'reachable';
  return 'not-checked';
}
