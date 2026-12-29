import { SAAS_SERVICE_ID, type ServiceId } from '../shared/connectionIdentity';
import type {
  ConnectionReachabilityResult,
  ConnectionReachabilitySnapshot,
} from '../shared/connectionCatalog';
import type { SelfHostedProbeResult } from './ipcContract';

export const SUCCESS_COOLDOWN_MS = 15_000;
export const FAILURE_BASE_BACKOFF_MS = 15_000;
export const FAILURE_MAX_BACKOFF_MS = 120_000;
const BACKOFF_JITTER_RATIO = 0.2;

export interface ReachabilityDeps {
  probe(origin: string): Promise<SelfHostedProbeResult>;
  isValidatedOrigin(origin: string): boolean;
  resolveApprovedOrigin(serviceId: ServiceId): string | null;
  now?: () => number;
  random?: () => number;
}

interface ReachabilityEntry {
  snapshot: ConnectionReachabilitySnapshot;
  consecutiveFailures: number;
}

const entries = new Map<ServiceId, ReachabilityEntry>();
const inFlightByService = new Map<ServiceId, Promise<ConnectionReachabilityResult>>();
// Serializes probes so concurrent checks never collide on probeResolver's single permit.
let probeQueueTail: Promise<void> = Promise.resolve();

function computeFailureDelayMs(consecutiveFailures: number, rand: number): number {
  const exponent = Math.max(0, consecutiveFailures - 1);
  const base = Math.min(FAILURE_MAX_BACKOFF_MS, FAILURE_BASE_BACKOFF_MS * 2 ** exponent);
  const clampedRand = Math.min(1, Math.max(0, rand));
  const jitterFactor = 1 + (clampedRand * 2 - 1) * BACKOFF_JITTER_RATIO;
  return Math.round(base * jitterFactor);
}

function resolveOriginSafely(serviceId: ServiceId, deps: ReachabilityDeps): string | null {
  const origin = deps.resolveApprovedOrigin(serviceId);
  if (origin === null) return null;
  if (serviceId !== SAAS_SERVICE_ID && !deps.isValidatedOrigin(origin)) return null;
  return origin;
}

function snapshotFromProbe(
  result: SelfHostedProbeResult,
  previousFailures: number,
  nowMs: number,
  rand: number
): { snapshot: ConnectionReachabilitySnapshot; consecutiveFailures: number } {
  const checkedAt = new Date(nowMs).toISOString();
  if (result.status === 'ok') {
    return {
      snapshot: {
        status: 'reachable',
        checkedAt,
        nextAllowedAt: nowMs + SUCCESS_COOLDOWN_MS,
        displayName: result.descriptor?.service.displayName ?? null,
      },
      consecutiveFailures: 0,
    };
  }
  if (result.status === 'incompatible') {
    return {
      snapshot: {
        status: 'incompatible',
        checkedAt,
        nextAllowedAt: nowMs + SUCCESS_COOLDOWN_MS,
        reasons: result.reasons,
        required: result.required,
        displayName: result.descriptor?.service.displayName ?? null,
      },
      consecutiveFailures: 0,
    };
  }
  const consecutiveFailures = previousFailures + 1;
  return {
    snapshot: {
      status: 'offline',
      checkedAt,
      nextAllowedAt: nowMs + computeFailureDelayMs(consecutiveFailures, rand),
    },
    consecutiveFailures,
  };
}

/**
 * Bounded, credential-free, once-per-service reachability check.
 * Refuses unapproved or unknown service IDs before any DNS or network I/O.
 */
export function checkApprovedServiceReachability(
  serviceId: ServiceId,
  deps: ReachabilityDeps
): Promise<ConnectionReachabilityResult> {
  const origin = resolveOriginSafely(serviceId, deps);
  if (origin === null) {
    return Promise.resolve({ status: 'rejected', reason: 'not-approved' });
  }

  const existingFlight = inFlightByService.get(serviceId);
  if (existingFlight) return existingFlight;

  const nowFn = deps.now ?? Date.now;
  const randFn = deps.random ?? Math.random;
  const nowMs = nowFn();
  const cached = entries.get(serviceId);
  if (cached && nowMs < cached.snapshot.nextAllowedAt) {
    return Promise.resolve({
      status: 'ok',
      serviceId,
      reachability: cached.snapshot,
      cached: true,
    });
  }

  const run = new Promise<ConnectionReachabilityResult>((resolve) => {
    const task = probeQueueTail.then(async () => {
      // Re-check approval when this queued task actually starts executing.
      if (resolveOriginSafely(serviceId, deps) !== origin) {
        resolve({ status: 'rejected', reason: 'not-approved' });
        return;
      }
      let probeResult: SelfHostedProbeResult;
      try {
        probeResult = await deps.probe(origin);
      } catch {
        probeResult = { status: 'error', code: 'unreachable', message: 'Check failed' };
      }
      const prevFailures = entries.get(serviceId)?.consecutiveFailures ?? 0;
      const next = snapshotFromProbe(probeResult, prevFailures, nowFn(), randFn());
      // Re-check approval after the async probe so a concurrent forget never gets a zombie cache entry.
      if (resolveOriginSafely(serviceId, deps) !== origin) {
        resolve({ status: 'rejected', reason: 'not-approved' });
        return;
      }
      entries.set(serviceId, next);
      resolve({ status: 'ok', serviceId, reachability: next.snapshot, cached: false });
    });
    probeQueueTail = task.catch(() => {
      resolve({ status: 'rejected', reason: 'not-approved' });
    });
  }).finally(() => {
    if (inFlightByService.get(serviceId) === run) {
      inFlightByService.delete(serviceId);
    }
  });

  inFlightByService.set(serviceId, run);
  return run;
}

export function getCachedReachability(serviceId: ServiceId): ConnectionReachabilitySnapshot | null {
  return entries.get(serviceId)?.snapshot ?? null;
}

export function clearReachability(serviceId: ServiceId): void {
  entries.delete(serviceId);
  inFlightByService.delete(serviceId);
}

export function _resetReachabilityForTesting(): void {
  entries.clear();
  inFlightByService.clear();
  probeQueueTail = Promise.resolve();
}
