/**
 * Staged Rollout Cohort & Policy Engine (#45)
 *
 * Implements two-layer staged rollout admission for high-risk Desktop releases:
 *   1. Immutable release manifest `stagingPercentage` (0..100, optional)
 *   2. Mutable `rollout-policy.json` on the dedicated `rollout-policy` branch
 *
 * Privacy invariant: the cohort salt is strictly local (userData/rollout-cohort.json),
 * separate from machineId.ts (X-Machine-Id), never transmitted, and never logged.
 */

import { app, net } from 'electron';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ROLLOUT_POLICY_URL } from '../shared/updateEndpoint';
import type { UpdateLogger } from './updateLogger';

export const ROLLOUT_COHORT_FILENAME = 'rollout-cohort.json';
export const ROLLOUT_POLICY_TIMEOUT_MS = 5_000;
export const ROLLOUT_POLICY_MAX_BYTES = 4096;

const SEMVER_TRIPLE_RE = /^\d+\.\d+\.\d+$/;
const SALT_HEX_RE = /^[0-9a-f]{64}$/;
const ALLOWED_POLICY_KEYS = new Set([
  'schemaVersion',
  'version',
  'stagingPercentage',
  'halted',
  'updatedAt',
]);

export type UpdateCheckReason = 'scheduled' | 'user_triggered' | 'attestation_required';

export interface RolloutPolicy {
  schemaVersion: 1;
  version: string;
  stagingPercentage: number;
  halted: boolean;
  updatedAt: string;
}

export type RolloutPolicyFetchResult =
  | { status: 'ok'; policy: RolloutPolicy }
  | { status: 'not-found' }
  | { status: 'unavailable'; reason: string }
  | { status: 'malformed'; reason: string };

export type RolloutDecisionReason =
  | 'unrestricted'
  | 'full-rollout'
  | 'cohort-admitted'
  | 'halted'
  | 'out-of-cohort'
  | 'invalid-staging-percentage'
  | 'invalid-version'
  | 'local-blocklist'
  | 'policy-malformed';

export interface RolloutDecision {
  admit: boolean;
  reason: RolloutDecisionReason;
  bucket?: number;
  effectivePercentage?: number;
}

let cachedSalt: string | null = null;
let cachedSaltDir: string | null = null;

function writeSaltAtomic(filePath: string, salt: string): void {
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(tmpPath, JSON.stringify({ salt }), { encoding: 'utf-8', mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
}

/**
 * Load or mint a local 32-byte random hex salt for rollout cohort bucketing.
 * Strictly isolated from machineId.ts so rollout cohorts cannot correlate
 * with server-visible session identifiers.
 */
export function getOrCreateRolloutSalt(
  userDataDir: string = app.getPath('userData'),
  logger?: UpdateLogger | null
): string {
  if (cachedSalt !== null && cachedSaltDir === userDataDir) {
    return cachedSalt;
  }

  const cohortPath = path.join(userDataDir, ROLLOUT_COHORT_FILENAME);
  try {
    const raw = fs.readFileSync(cohortPath, 'utf-8');
    const parsed = JSON.parse(raw) as { salt?: unknown };
    if (typeof parsed.salt === 'string' && SALT_HEX_RE.test(parsed.salt)) {
      cachedSalt = parsed.salt;
      cachedSaltDir = userDataDir;
      return cachedSalt;
    }
    logger?.warn('Invalid rollout cohort salt shape; regenerating local salt');
    try {
      fs.renameSync(cohortPath, `${cohortPath}.corrupt.${Date.now()}`);
    } catch {
      // Best effort quarantine
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (err instanceof SyntaxError) {
      logger?.warn('Corrupt rollout cohort JSON; regenerating local salt');
      try {
        fs.renameSync(cohortPath, `${cohortPath}.corrupt.${Date.now()}`);
      } catch {
        // Best effort quarantine
      }
    } else if (code !== 'ENOENT') {
      logger?.warn(`Failed to read rollout cohort (${code ?? 'unknown'}); using session salt`);
    }
  }

  const salt = randomBytes(32).toString('hex');
  cachedSalt = salt;
  cachedSaltDir = userDataDir;
  try {
    writeSaltAtomic(cohortPath, salt);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    logger?.warn(`Failed to persist rollout cohort (${code ?? 'unknown'})`);
  }
  return salt;
}

/**
 * Compute a uniform deterministic cohort bucket in [0, 99] for (salt, version).
 * Re-shuffles cohorts across versions while remaining stable across restarts.
 */
export function computeCohortBucket(salt: string, version: string): number {
  const digest = createHash('sha256').update(`${salt}:${version}`, 'utf8').digest();
  return Math.floor((digest.readUInt32BE(0) / 0x1_0000_0000) * 100);
}

/** Validate a parsed JSON value against the strict rollout-policy schema. */
export function parseRolloutPolicy(data: unknown): RolloutPolicy | null {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return null;
  }
  const obj = data as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!ALLOWED_POLICY_KEYS.has(key)) return null;
  }
  if (obj.schemaVersion !== 1) return null;
  if (typeof obj.version !== 'string' || !SEMVER_TRIPLE_RE.test(obj.version)) return null;
  if (
    typeof obj.stagingPercentage !== 'number' ||
    !Number.isInteger(obj.stagingPercentage) ||
    obj.stagingPercentage < 0 ||
    obj.stagingPercentage > 100
  ) {
    return null;
  }
  if (typeof obj.halted !== 'boolean') return null;
  if (typeof obj.updatedAt !== 'string' || Number.isNaN(Date.parse(obj.updatedAt))) return null;

  return {
    schemaVersion: 1,
    version: obj.version,
    stagingPercentage: obj.stagingPercentage,
    halted: obj.halted,
    updatedAt: obj.updatedAt,
  };
}

export type PolicyFetcher = typeof net.fetch;

/**
 * Fetch and strictly validate the mutable rollout-policy.json document.
 * Whole-operation timeout spans headers and body; enforces a 4 KiB cap.
 */
export async function fetchRolloutPolicy(
  fetcher: PolicyFetcher = net.fetch,
  url: string = ROLLOUT_POLICY_URL,
  timeoutMs: number = ROLLOUT_POLICY_TIMEOUT_MS
): Promise<RolloutPolicyFetchResult> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const response = await fetcher(url, {
      signal: controller.signal,
      headers: { 'Cache-Control': 'no-cache' },
      cache: 'no-store',
    });

    if (response.status === 404) {
      return { status: 'not-found' };
    }
    if (!response.ok) {
      return { status: 'unavailable', reason: `HTTP ${response.status}` };
    }

    const rawLength = response.headers.get('content-length');
    if (rawLength !== null) {
      const declared = Number(rawLength);
      if (Number.isFinite(declared) && declared > ROLLOUT_POLICY_MAX_BYTES) {
        return { status: 'malformed', reason: 'content-length exceeds 4 KiB cap' };
      }
    }

    let buf: Buffer;
    if (response.body && typeof response.body.getReader === 'function') {
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let totalBytes = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > ROLLOUT_POLICY_MAX_BYTES) {
            await reader.cancel().catch(() => {});
            return { status: 'malformed', reason: 'body exceeds 4 KiB cap' };
          }
          chunks.push(value);
        }
      }
      buf = Buffer.concat(chunks, totalBytes);
    } else {
      buf = Buffer.from(await response.arrayBuffer());
      if (buf.byteLength > ROLLOUT_POLICY_MAX_BYTES) {
        return { status: 'malformed', reason: 'body exceeds 4 KiB cap' };
      }
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(buf.toString('utf-8'));
    } catch {
      return { status: 'malformed', reason: 'invalid JSON' };
    }

    const policy = parseRolloutPolicy(parsed);
    if (!policy) {
      return { status: 'malformed', reason: 'schema validation failed' };
    }

    return { status: 'ok', policy };
  } catch (err) {
    return {
      status: 'unavailable',
      reason: timedOut ? `timeout after ${timeoutMs}ms` : (err as Error).message,
    };
  } finally {
    clearTimeout(timer);
  }
}

export interface EvaluateRolloutParams {
  version: string;
  manifestStagingPercentage?: unknown;
  policyFetch: RolloutPolicyFetchResult;
  salt: string;
  isLocallyBlocked: (version: string) => boolean;
  /** Passed for audit/context; cohort gating is uniform across all check reasons. */
  checkReason?: UpdateCheckReason;
}

/**
 * Evaluate whether the current installation should admit `version`.
 * Applies uniformly across scheduled, user_triggered, and attestation_required checks.
 */
export function evaluateRolloutAdmission(params: EvaluateRolloutParams): RolloutDecision {
  const { version, manifestStagingPercentage, policyFetch, salt, isLocallyBlocked } = params;

  if (typeof version !== 'string' || version.trim().length === 0) {
    return { admit: false, reason: 'invalid-version' };
  }

  if (isLocallyBlocked(version)) {
    return { admit: false, reason: 'local-blocklist' };
  }

  if (policyFetch.status === 'malformed') {
    return { admit: false, reason: 'policy-malformed' };
  }

  if (policyFetch.status === 'ok' && policyFetch.policy.version === version) {
    const { halted, stagingPercentage } = policyFetch.policy;
    if (halted || stagingPercentage === 0) {
      return { admit: false, reason: 'halted', effectivePercentage: 0 };
    }
    if (stagingPercentage === 100) {
      return { admit: true, reason: 'full-rollout', effectivePercentage: 100 };
    }
    const bucket = computeCohortBucket(salt, version);
    return bucket < stagingPercentage
      ? {
          admit: true,
          reason: 'cohort-admitted',
          bucket,
          effectivePercentage: stagingPercentage,
        }
      : {
          admit: false,
          reason: 'out-of-cohort',
          bucket,
          effectivePercentage: stagingPercentage,
        };
  }

  // Fallback to immutable manifest stagingPercentage when policy is absent,
  // unavailable, or describes a different release version.
  if (manifestStagingPercentage === undefined) {
    return { admit: true, reason: 'unrestricted', effectivePercentage: 100 };
  }

  if (
    typeof manifestStagingPercentage !== 'number' ||
    !Number.isInteger(manifestStagingPercentage) ||
    manifestStagingPercentage < 0 ||
    manifestStagingPercentage > 100
  ) {
    return { admit: false, reason: 'invalid-staging-percentage' };
  }

  if (manifestStagingPercentage === 0) {
    return { admit: false, reason: 'halted', effectivePercentage: 0 };
  }

  if (manifestStagingPercentage === 100) {
    return { admit: true, reason: 'full-rollout', effectivePercentage: 100 };
  }

  const bucket = computeCohortBucket(salt, version);
  return bucket < manifestStagingPercentage
    ? {
        admit: true,
        reason: 'cohort-admitted',
        bucket,
        effectivePercentage: manifestStagingPercentage,
      }
    : {
        admit: false,
        reason: 'out-of-cohort',
        bucket,
        effectivePercentage: manifestStagingPercentage,
      };
}

export function _resetRolloutCohortForTesting(): void {
  cachedSalt = null;
  cachedSaltDir = null;
}
