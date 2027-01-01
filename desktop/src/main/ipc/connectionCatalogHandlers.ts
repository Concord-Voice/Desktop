import { isServiceId, SAAS_SERVICE_ID, type ServiceId } from '../../shared/connectionIdentity';
import type {
  ConnectionCatalogEntry,
  ConnectionListResult,
  ConnectionMutationResult,
  ConnectionPersistence,
  ConnectionReachabilityResult,
  ConnectionReachabilitySnapshot,
} from '../../shared/connectionCatalog';
import {
  foreground,
  getService,
  liveConnections,
  MAX_LIVE_CONNECTIONS,
  unregisterService,
  type ConnectionRecord,
  type ServiceRecord,
} from '../connectionRegistry';
import type { ConnectionsFileEntry } from '../connectionsFile';
import { tryAcquireModal } from '../modalMutex';
import { sanitizeProfileLabel } from '../profileMeta';
import type { ApprovalRecord } from '../selfHostedApprovals';
import { serviceIdForApiBase } from '../selfHostedProfile';
import type { ConnectionCreateResult } from '../ipcContract';
import type { ConnectionSender } from './connectionSender';
import { clearPresentationForConnection } from './presentation';
import { registerIpc } from './registry';

export interface ConnectionCatalogDeps {
  listApprovals(): readonly ApprovalRecord[];
  isValidatedOrigin(origin: string): boolean;
  firstPartyOrigin(): string;
  getPersistedConnections(): readonly ConnectionsFileEntry[];
  readProfileLabel(origin: string): string | null;
  writeProfileLabel(origin: string, label: string | null): boolean;
  hasPersistedRememberedSession(origin: string): boolean;
  clearProfileCustodyFiles(origin: string): void;
  evictCustody(serviceId: ServiceId): void;
  revokeApproval(origin: string): boolean;
  removePersistedConnection(serviceId: ServiceId): Promise<void>;
  clearActiveProfileIfOrigin(origin: string): void;
  removeProfileDir(origin: string): void;
  /** What this device remembers about the accounts of `origin` (accountMemory.ts). */
  forgetAccounts(origin: string): void;
  disposeConnectionView(connectionId: ConnectionRecord['connectionId']): void;
  activateConnection(serviceId: ServiceId): boolean;
  openApproved(opener: ConnectionSender, origin: string): Promise<ConnectionCreateResult>;
  confirmForget(origin: string, displayLabel: string | null): Promise<boolean>;
  checkReachability(serviceId: ServiceId): Promise<ConnectionReachabilityResult>;
  getCachedReachability(serviceId: ServiceId): ConnectionReachabilitySnapshot | null;
  clearReachability(serviceId: ServiceId): void;
  isCreateInFlight(origin: string): boolean;
  isOpenerCurrent(opener: ConnectionSender): boolean;
}

function persistenceFor(
  service: ServiceRecord | undefined,
  origin: string,
  deps: ConnectionCatalogDeps
): {
  persistence: ConnectionPersistence;
  hasActiveSession: boolean;
  pendingE2EEUnlock: boolean;
} {
  if (service) {
    const custodyState = service.custody.getCredentialCustodyState();
    const hasActiveSession = custodyState.credentialOwner !== null;
    if (hasActiveSession) {
      const remembered = deps.hasPersistedRememberedSession(origin);
      return {
        persistence: remembered ? 'remembered' : 'session-only',
        hasActiveSession: true,
        pendingE2EEUnlock: custodyState.pendingE2EEUnlock,
      };
    }
  }
  const remembered = deps.hasPersistedRememberedSession(origin);
  return {
    persistence: remembered ? 'remembered' : 'signed-out',
    hasActiveSession: false,
    pendingE2EEUnlock: false,
  };
}

function buildEntry(
  serviceId: ServiceId,
  origin: string,
  displayName: string | null,
  deps: ConnectionCatalogDeps,
  addedByService: Map<ServiceId, string>,
  advertisedServiceId: string | null = null
): ConnectionCatalogEntry {
  const service = getService(serviceId);
  const live = liveConnections().find(
    (record) => record.serviceId === serviceId && record.state !== 'disposed'
  );
  const isForeground = live !== undefined && foreground()?.connectionId === live.connectionId;
  const authState = persistenceFor(service, origin, deps);
  const isSelfHost = serviceId !== SAAS_SERVICE_ID;
  const label = isSelfHost ? deps.readProfileLabel(origin) : null;
  const reachability = deps.getCachedReachability(serviceId);
  const effectiveDisplayName =
    service?.descriptor?.service.displayName ?? reachability?.displayName ?? displayName;

  return {
    serviceId,
    kind: isSelfHost ? 'selfhost' : 'saas',
    origin,
    displayName: effectiveDisplayName,
    label,
    advertisedServiceId: service?.descriptor?.service.id ?? advertisedServiceId,
    isLive: live !== undefined,
    isForeground,
    persistence: authState.persistence,
    hasActiveSession: authState.hasActiveSession,
    pendingE2EEUnlock: authState.pendingE2EEUnlock,
    authRequired: authState.pendingE2EEUnlock,
    addedAt: addedByService.get(serviceId) ?? null,
    reachability,
  };
}

function listApprovedConnections(deps: ConnectionCatalogDeps): ConnectionListResult {
  const addedByService = new Map<ServiceId, string>();
  for (const entry of deps.getPersistedConnections()) {
    addedByService.set(entry.serviceId, entry.addedAt);
  }

  const out: ConnectionCatalogEntry[] = [
    buildEntry(SAAS_SERVICE_ID, deps.firstPartyOrigin(), 'Concord Voice', deps, addedByService),
  ];

  // Deduplicate append-only approval records, keeping the latest per origin.
  const latestByOrigin = new Map<string, ApprovalRecord>();
  for (const record of deps.listApprovals()) {
    if (!deps.isValidatedOrigin(record.origin)) continue;
    latestByOrigin.set(record.origin, record);
  }

  for (const [origin, record] of latestByOrigin) {
    const serviceId = serviceIdForApiBase(origin);
    if (serviceId === SAAS_SERVICE_ID) continue;
    out.push(
      buildEntry(
        serviceId,
        origin,
        record.displayName ?? null,
        deps,
        addedByService,
        record.advertisedServiceId ?? null
      )
    );
  }
  return { status: 'ok', entries: out };
}

function resolveApprovedSelfHostOrigin(
  serviceId: unknown,
  deps: ConnectionCatalogDeps
): {
  readonly serviceId: ServiceId;
  readonly origin: string;
  readonly displayName: string | null;
} | null {
  if (!isServiceId(serviceId) || serviceId === SAAS_SERVICE_ID) return null;
  let match: ApprovalRecord | null = null;
  for (const record of deps.listApprovals()) {
    if (serviceIdForApiBase(record.origin) === serviceId && deps.isValidatedOrigin(record.origin)) {
      match = record;
    }
  }
  if (match === null) return null;
  return { serviceId, origin: match.origin, displayName: match.displayName ?? null };
}

async function openCatalogConnection(
  opener: ConnectionSender,
  serviceId: unknown,
  deps: ConnectionCatalogDeps
): Promise<ConnectionCreateResult> {
  if (!isServiceId(serviceId)) return { status: 'rejected', reason: 'invalid-origin' };
  const isLive = liveConnections().some(
    (record) => record.serviceId === serviceId && record.state !== 'disposed'
  );
  if (isLive) {
    deps.activateConnection(serviceId);
    return { status: 'opened', serviceId };
  }
  const target = resolveApprovedSelfHostOrigin(serviceId, deps);
  if (target === null) return { status: 'rejected', reason: 'declined' };
  if (liveConnections().length >= MAX_LIVE_CONNECTIONS) {
    return { status: 'rejected', reason: 'limit' };
  }
  return deps.openApproved(opener, target.origin);
}

async function clearConnectionSignIn(
  serviceId: unknown,
  deps: ConnectionCatalogDeps
): Promise<ConnectionMutationResult> {
  const target = resolveApprovedSelfHostOrigin(serviceId, deps);
  if (target === null) return { status: 'rejected', reason: 'not-approved' };
  const clearLivePresentation = (): void => {
    for (const record of liveConnections()) {
      if (record.serviceId === target.serviceId && record.state !== 'disposed') {
        clearPresentationForConnection(record.connectionId);
      }
    }
  };
  clearLivePresentation();
  const service = getService(target.serviceId);
  if (service) {
    try {
      await service.custody.performLogout();
    } catch {
      /* best effort network logout */
    } finally {
      service.custody.clearTokens();
      clearLivePresentation();
    }
  } else {
    clearLivePresentation();
  }
  deps.clearProfileCustodyFiles(target.origin);
  return { status: 'ok', serviceId: target.serviceId };
}

async function forgetConnection(
  opener: ConnectionSender,
  serviceId: unknown,
  deps: ConnectionCatalogDeps
): Promise<ConnectionMutationResult> {
  const target = resolveApprovedSelfHostOrigin(serviceId, deps);
  if (target === null) return { status: 'rejected', reason: 'not-approved' };
  if (deps.isCreateInFlight(target.origin)) return { status: 'rejected', reason: 'busy' };

  const releaseModal = tryAcquireModal('connection-forget');
  if (!releaseModal) return { status: 'rejected', reason: 'busy' };
  let confirmed = false;
  try {
    const label = deps.readProfileLabel(target.origin) ?? target.displayName;
    confirmed = await deps.confirmForget(target.origin, label);
  } finally {
    releaseModal();
  }

  if (!deps.isOpenerCurrent(opener)) return { status: 'rejected', reason: 'untrusted-sender' };
  if (!confirmed) return { status: 'rejected', reason: 'cancelled' };
  if (deps.isCreateInFlight(target.origin)) return { status: 'rejected', reason: 'busy' };

  // Strict teardown order: dispose view -> clear custody -> revoke approval ->
  // forget accounts -> remove connections.json -> clear reachability & active-profile -> remove dir.
  const live = liveConnections().find(
    (record) => record.serviceId === target.serviceId && record.state !== 'disposed'
  );
  if (live) {
    if (foreground()?.connectionId === live.connectionId) {
      deps.activateConnection(SAAS_SERVICE_ID);
    }
    deps.disposeConnectionView(live.connectionId);
  }

  const service = getService(target.serviceId);
  if (service) {
    service.custody.stopProactiveRefresh();
    service.custody.clearTokens();
    unregisterService(target.serviceId);
  }
  deps.evictCustody(target.serviceId);
  deps.clearProfileCustodyFiles(target.origin);
  const revoked = deps.revokeApproval(target.origin);
  if (!revoked) return { status: 'rejected', reason: 'revoke-failed' };
  deps.forgetAccounts(target.origin);

  try {
    await deps.removePersistedConnection(target.serviceId);
  } catch {
    /* Approval is already revoked; finish clearing local state and profile directory. */
  }
  deps.clearReachability(target.serviceId);
  deps.clearActiveProfileIfOrigin(target.origin);
  deps.removeProfileDir(target.origin);
  return { status: 'ok', serviceId: target.serviceId };
}

export function registerConnectionCatalogHandlers(deps: ConnectionCatalogDeps): void {
  registerIpc(
    'connection:list',
    'app-global-mutate',
    (): ConnectionListResult => listApprovedConnections(deps),
    { refusal: (reason): ConnectionListResult => ({ status: 'rejected', reason }) }
  );

  registerIpc(
    'connection:open',
    'app-global-mutate',
    (opener, _event, serviceId: unknown) => openCatalogConnection(opener, serviceId, deps),
    {
      refusal: (reason): Promise<ConnectionCreateResult> =>
        Promise.resolve({
          status: 'rejected',
          reason: reason === 'not-foreground' ? reason : 'untrusted-sender',
        }),
    }
  );

  registerIpc(
    'connection:checkReachability',
    'app-global-mutate',
    (_sender, _event, serviceId: unknown): Promise<ConnectionReachabilityResult> => {
      if (!isServiceId(serviceId)) {
        return Promise.resolve({ status: 'rejected', reason: 'invalid-service' });
      }
      return deps.checkReachability(serviceId);
    },
    {
      refusal: (reason): Promise<ConnectionReachabilityResult> =>
        Promise.resolve({
          status: 'rejected',
          reason: reason === 'not-foreground' ? reason : 'untrusted-sender',
        }),
    }
  );

  registerIpc(
    'connection:setLabel',
    'app-global-mutate',
    (_sender, _event, payload: unknown): ConnectionMutationResult => {
      if (typeof payload !== 'object' || payload === null) {
        return { status: 'rejected', reason: 'invalid-payload' };
      }
      const { serviceId, label } = payload as { serviceId?: unknown; label?: unknown };
      const target = resolveApprovedSelfHostOrigin(serviceId, deps);
      if (target === null) return { status: 'rejected', reason: 'not-approved' };
      const sanitized = label === null ? null : sanitizeProfileLabel(label);
      if (sanitized === undefined) return { status: 'rejected', reason: 'invalid-label' };
      if (!deps.writeProfileLabel(target.origin, sanitized)) {
        return { status: 'rejected', reason: 'write-failed' };
      }
      return { status: 'ok', serviceId: target.serviceId };
    },
    { refusal: (reason): ConnectionMutationResult => ({ status: 'rejected', reason }) }
  );

  registerIpc(
    'connection:clearSignIn',
    'app-global-mutate',
    (_sender, _event, serviceId: unknown) => clearConnectionSignIn(serviceId, deps),
    {
      refusal: (reason): Promise<ConnectionMutationResult> =>
        Promise.resolve({ status: 'rejected', reason }),
    }
  );

  registerIpc(
    'connection:forget',
    'app-global-mutate',
    (opener, _event, serviceId: unknown) => forgetConnection(opener, serviceId, deps),
    {
      refusal: (reason): Promise<ConnectionMutationResult> =>
        Promise.resolve({ status: 'rejected', reason }),
    }
  );
}
