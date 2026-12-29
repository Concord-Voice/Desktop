import {
  DEFAULT_AGE_JURISDICTION_POLICY,
  safeParseAgeJurisdictionPolicy,
  type AgeJurisdictionPolicy,
} from '../../../../shared/age';
import { useJurisdictionGateStore } from '../../../stores/auth/jurisdictionGateStore';
import {
  captureRuntimeServerSelection,
  getApiBase,
  runtimeServerSelectionIsCurrent,
} from '../runtimeServerBase';

interface InFlightPolicyFetch {
  readonly origin: string;
  readonly promise: Promise<AgeJurisdictionPolicy>;
}

let inFlightFetch: InFlightPolicyFetch | null = null;
let fetchGeneration = 0;

/**
 * Fetches the strictly IP-blind GET /api/v1/age/policy document from the active
 * server, validates it with safeParseAgeJurisdictionPolicy, and falls back to
 * DEFAULT_AGE_JURISDICTION_POLICY on any 404, offline, or schema error.
 */
export async function fetchAgeJurisdictionPolicy(
  explicitApiBase?: string
): Promise<AgeJurisdictionPolicy> {
  const selection = captureRuntimeServerSelection();
  const base = (explicitApiBase ?? getApiBase()).replace(/\/$/, '');
  if (inFlightFetch && inFlightFetch.origin === base) {
    return inFlightFetch.promise;
  }

  const gen = ++fetchGeneration;
  const run = (async (): Promise<AgeJurisdictionPolicy> => {
    let resolved: AgeJurisdictionPolicy = DEFAULT_AGE_JURISDICTION_POLICY;
    try {
      const signal =
        typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? AbortSignal.timeout(5_000)
          : undefined;
      const response = await fetch(`${base}/api/v1/age/policy`, {
        method: 'GET',
        credentials: 'omit',
        headers: { Accept: 'application/json' },
        ...(signal ? { signal } : {}),
      });
      if (response.ok) {
        const raw: unknown = await response.json();
        resolved = safeParseAgeJurisdictionPolicy(raw);
      }
    } catch {
      // Offline / network / invalid JSON -> fail closed to embedded default policy.
      resolved = DEFAULT_AGE_JURISDICTION_POLICY;
    }

    if (gen === fetchGeneration && runtimeServerSelectionIsCurrent(selection)) {
      useJurisdictionGateStore.getState().setPolicy(resolved, base);
    }
    return resolved;
  })();

  const entry: InFlightPolicyFetch = {
    origin: base,
    promise: run.finally(() => {
      if (inFlightFetch === entry) {
        inFlightFetch = null;
      }
    }),
  };
  inFlightFetch = entry;
  return entry.promise;
}

/**
 * Returns the cached policy if already loaded for the active origin; otherwise
 * triggers a single fenced fetch.
 */
export async function ensureAgeJurisdictionPolicyLoaded(
  explicitApiBase?: string
): Promise<AgeJurisdictionPolicy> {
  const base = (explicitApiBase ?? getApiBase()).replace(/\/$/, '');
  const state = useJurisdictionGateStore.getState();
  if (state.policyLoaded && state.policyOrigin === base) {
    return state.policy;
  }
  return fetchAgeJurisdictionPolicy(base);
}

/**
 * Invalidates cached policy state when switching between self-hosted servers.
 */
export function resetAgeJurisdictionPolicyCache(): void {
  fetchGeneration += 1;
  inFlightFetch = null;
  useJurisdictionGateStore.getState().resetPolicyForServerSwitch();
}
