// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  PolicyFetcher,
  RolloutPolicy,
  RolloutPolicyFetchResult,
} from '../../../src/main/stagedRollout';

// ── Hoisted mocks ────────────────────────────────────────────────────────

const mockGetPath = vi.hoisted(() => vi.fn());
const mockNetFetch = vi.hoisted(() => vi.fn());

vi.mock('electron', () => ({
  app: {
    getPath: mockGetPath,
  },
  net: {
    fetch: mockNetFetch,
  },
}));

// ── Helpers ──────────────────────────────────────────────────────────────

function makeTmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'stagedRollout-test-'));
}

function createMockLogger() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    flush: vi.fn(),
    getLogPath: vi.fn(() => '/tmp/update.log'),
    getLogDir: vi.fn(() => '/tmp'),
  };
}

function syntheticSalt(seed: number | string): string {
  return createHash('sha256').update(`synthetic-salt-${seed}`, 'utf8').digest('hex');
}

function makeValidPolicy(overrides: Partial<RolloutPolicy> = {}): RolloutPolicy {
  return {
    schemaVersion: 1,
    version: '1.2.3',
    stagingPercentage: 25,
    halted: false,
    updatedAt: '2026-12-20T00:00:00.000Z',
    ...overrides,
  };
}

function makeMockResponse(options: {
  status: number;
  body?: string | Buffer;
  headers?: Record<string, string>;
}): Response {
  const buf =
    options.body === undefined
      ? Buffer.alloc(0)
      : typeof options.body === 'string'
        ? Buffer.from(options.body, 'utf-8')
        : options.body;
  return {
    status: options.status,
    ok: options.status >= 200 && options.status < 300,
    headers: new Headers(options.headers ?? {}),
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
  } as unknown as Response;
}

// ── Tests ────────────────────────────────────────────────────────────────

describe('stagedRollout', () => {
  let tmpDir: string;
  let userDataDir: string;

  beforeEach(() => {
    tmpDir = makeTmpDir();
    userDataDir = path.join(tmpDir, 'userData');
    fs.mkdirSync(userDataDir, { recursive: true });
    mockGetPath.mockReset().mockReturnValue(userDataDir);
    mockNetFetch.mockReset();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    const { _resetRolloutCohortForTesting } = await import('../../../src/main/stagedRollout');
    _resetRolloutCohortForTesting();
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // best effort
    }
  });

  describe('getOrCreateRolloutSalt', () => {
    it('creates rollout-cohort.json with mode 0o600 and a 64-hex salt', async () => {
      const { getOrCreateRolloutSalt, ROLLOUT_COHORT_FILENAME, _resetRolloutCohortForTesting } =
        await import('../../../src/main/stagedRollout');
      _resetRolloutCohortForTesting();

      const salt = getOrCreateRolloutSalt(userDataDir, createMockLogger());

      expect(salt).toMatch(/^[0-9a-f]{64}$/);
      const cohortPath = path.join(userDataDir, ROLLOUT_COHORT_FILENAME);
      const fd = fs.openSync(cohortPath, 'r');
      try {
        expect(fs.fstatSync(fd).mode & 0o777).toBe(0o600);
        expect(JSON.parse(fs.readFileSync(fd, 'utf-8'))).toEqual({ salt });
      } finally {
        fs.closeSync(fd);
      }
    });

    it('reuses cached salt in-process and persisted salt after cache reset', async () => {
      const { getOrCreateRolloutSalt, _resetRolloutCohortForTesting } =
        await import('../../../src/main/stagedRollout');
      _resetRolloutCohortForTesting();

      const first = getOrCreateRolloutSalt(userDataDir);
      const second = getOrCreateRolloutSalt(userDataDir);
      expect(second).toBe(first);

      _resetRolloutCohortForTesting();
      const persisted = getOrCreateRolloutSalt(userDataDir);
      expect(persisted).toBe(first);
    });

    it('defaults userDataDir to app.getPath("userData") when omitted', async () => {
      const { getOrCreateRolloutSalt, ROLLOUT_COHORT_FILENAME, _resetRolloutCohortForTesting } =
        await import('../../../src/main/stagedRollout');
      _resetRolloutCohortForTesting();

      const salt = getOrCreateRolloutSalt();

      expect(mockGetPath).toHaveBeenCalledWith('userData');
      expect(fs.existsSync(path.join(userDataDir, ROLLOUT_COHORT_FILENAME))).toBe(true);
      expect(salt).toMatch(/^[0-9a-f]{64}$/);
    });

    it('quarantines corrupt JSON as rollout-cohort.json.corrupt.* and regenerates a valid 64-hex salt', async () => {
      const { getOrCreateRolloutSalt, ROLLOUT_COHORT_FILENAME, _resetRolloutCohortForTesting } =
        await import('../../../src/main/stagedRollout');
      _resetRolloutCohortForTesting();

      const cohortPath = path.join(userDataDir, ROLLOUT_COHORT_FILENAME);
      fs.writeFileSync(cohortPath, '{not-valid-json', 'utf-8');
      const logger = createMockLogger();

      const salt = getOrCreateRolloutSalt(userDataDir, logger);

      expect(salt).toMatch(/^[0-9a-f]{64}$/);
      expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/corrupt/i));
      const files = fs.readdirSync(userDataDir);
      expect(files).toContain(ROLLOUT_COHORT_FILENAME);
      expect(files.some((f) => f.startsWith(`${ROLLOUT_COHORT_FILENAME}.corrupt.`))).toBe(true);
      expect(JSON.parse(fs.readFileSync(cohortPath, 'utf-8'))).toEqual({ salt });
    });

    it('quarantines invalid salt shape and regenerates a valid 64-hex salt', async () => {
      const { getOrCreateRolloutSalt, ROLLOUT_COHORT_FILENAME, _resetRolloutCohortForTesting } =
        await import('../../../src/main/stagedRollout');
      _resetRolloutCohortForTesting();

      const cohortPath = path.join(userDataDir, ROLLOUT_COHORT_FILENAME);
      fs.writeFileSync(cohortPath, JSON.stringify({ salt: 'too-short' }), 'utf-8');
      const logger = createMockLogger();

      const salt = getOrCreateRolloutSalt(userDataDir, logger);

      expect(salt).toMatch(/^[0-9a-f]{64}$/);
      expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/invalid.*salt/i));
      const files = fs.readdirSync(userDataDir);
      expect(files.some((f) => f.startsWith(`${ROLLOUT_COHORT_FILENAME}.corrupt.`))).toBe(true);
    });

    it('never imports or reads machineId.ts or machine-id files', async () => {
      const sourcePath = path.resolve(__dirname, '../../../src/main/stagedRollout.ts');
      const source = fs.readFileSync(sourcePath, 'utf-8');
      // Only a comment mentions machineId.ts as the isolation invariant; ensure zero imports/references.
      const nonCommentLines = source
        .split('\n')
        .filter((line) => !line.trimStart().startsWith('*') && !line.trimStart().startsWith('//'))
        .join('\n');
      expect(nonCommentLines).not.toMatch(/machineId|machine-id/);

      const readSpy = vi.spyOn(fs, 'readFileSync');
      const { getOrCreateRolloutSalt, _resetRolloutCohortForTesting } =
        await import('../../../src/main/stagedRollout');
      _resetRolloutCohortForTesting();

      getOrCreateRolloutSalt(userDataDir);
      for (const call of readSpy.mock.calls) {
        expect(String(call[0])).not.toMatch(/machineId|machine-id/i);
      }
    });
  });

  describe('computeCohortBucket', () => {
    it('is deterministic for a given (salt, version) pair', async () => {
      const { computeCohortBucket } = await import('../../../src/main/stagedRollout');
      const salt = syntheticSalt(1);

      const first = computeCohortBucket(salt, '1.2.3');
      const second = computeCohortBucket(salt, '1.2.3');

      expect(first).toBe(second);
      expect(Number.isInteger(first)).toBe(true);
      expect(first).toBeGreaterThanOrEqual(0);
      expect(first).toBeLessThan(100);
    });

    it('re-shuffles cohorts independently across different versions', async () => {
      const { computeCohortBucket } = await import('../../../src/main/stagedRollout');
      const salt = syntheticSalt('version-independence');

      const buckets = Array.from({ length: 30 }, (_, i) => computeCohortBucket(salt, `0.1.${i}`));
      expect(new Set(buckets).size).toBeGreaterThan(10);
    });

    it('satisfies monotonicity (bucket < 5 implies bucket < 25 implies bucket < 50)', async () => {
      const { computeCohortBucket, evaluateRolloutAdmission } =
        await import('../../../src/main/stagedRollout');

      let sawUnder5 = 0;
      for (let i = 0; i < 200; i += 1) {
        const salt = syntheticSalt(i);
        const bucket = computeCohortBucket(salt, '2.0.0');
        if (bucket < 5) {
          sawUnder5 += 1;
          expect(bucket).toBeLessThan(25);
          expect(bucket).toBeLessThan(50);

          const at5 = evaluateRolloutAdmission({
            version: '2.0.0',
            manifestStagingPercentage: 5,
            policyFetch: { status: 'not-found' },
            salt,
            isLocallyBlocked: () => false,
          });
          const at25 = evaluateRolloutAdmission({
            version: '2.0.0',
            manifestStagingPercentage: 25,
            policyFetch: { status: 'not-found' },
            salt,
            isLocallyBlocked: () => false,
          });
          const at50 = evaluateRolloutAdmission({
            version: '2.0.0',
            manifestStagingPercentage: 50,
            policyFetch: { status: 'not-found' },
            salt,
            isLocallyBlocked: () => false,
          });
          expect(at5.admit).toBe(true);
          expect(at25.admit).toBe(true);
          expect(at50.admit).toBe(true);
        }
      }
      expect(sawUnder5).toBeGreaterThan(0);
    });

    it('distributes ~5% of 2,000 synthetic salts into buckets < 5 (uniformity sanity check)', async () => {
      const { computeCohortBucket } = await import('../../../src/main/stagedRollout');

      let admittedAt5 = 0;
      for (let i = 0; i < 2000; i += 1) {
        const bucket = computeCohortBucket(syntheticSalt(i), '1.2.3');
        expect(Number.isInteger(bucket)).toBe(true);
        expect(bucket).toBeGreaterThanOrEqual(0);
        expect(bucket).toBeLessThan(100);
        if (bucket < 5) admittedAt5 += 1;
      }

      // Expected = 100, stddev = sqrt(2000 * 0.05 * 0.95) ≈ 9.75; ±40 is >4 sigma.
      expect(admittedAt5).toBeGreaterThanOrEqual(60);
      expect(admittedAt5).toBeLessThanOrEqual(140);
    });
  });

  describe('fetchRolloutPolicy', () => {
    it('returns { status: "ok", policy } on HTTP 200 with valid JSON policy', async () => {
      const { fetchRolloutPolicy } = await import('../../../src/main/stagedRollout');
      const policy = makeValidPolicy();
      const fetcher = vi.fn().mockResolvedValue(
        makeMockResponse({
          status: 200,
          body: JSON.stringify(policy),
        })
      );

      const result = await fetchRolloutPolicy(fetcher as unknown as PolicyFetcher);

      expect(result).toEqual({ status: 'ok', policy });
      expect(fetcher).toHaveBeenCalledWith(
        expect.stringContaining('rollout-policy.json'),
        expect.objectContaining({
          headers: { 'Cache-Control': 'no-cache' },
          cache: 'no-store',
          signal: expect.any(AbortSignal),
        })
      );
    });

    it('returns { status: "not-found" } on HTTP 404', async () => {
      const { fetchRolloutPolicy } = await import('../../../src/main/stagedRollout');
      const fetcher = vi.fn().mockResolvedValue(makeMockResponse({ status: 404 }));

      const result = await fetchRolloutPolicy(fetcher as unknown as PolicyFetcher);

      expect(result).toEqual({ status: 'not-found' });
    });

    it('returns { status: "unavailable" } on HTTP 500', async () => {
      const { fetchRolloutPolicy } = await import('../../../src/main/stagedRollout');
      const fetcher = vi.fn().mockResolvedValue(makeMockResponse({ status: 500 }));

      const result = await fetchRolloutPolicy(fetcher as unknown as PolicyFetcher);

      expect(result).toEqual({ status: 'unavailable', reason: 'HTTP 500' });
    });

    it('returns { status: "unavailable" } on network rejection', async () => {
      const { fetchRolloutPolicy } = await import('../../../src/main/stagedRollout');
      const fetcher = vi.fn().mockRejectedValue(new Error('net::ERR_NAME_NOT_RESOLVED'));

      const result = await fetchRolloutPolicy(fetcher as unknown as PolicyFetcher);

      expect(result).toEqual({
        status: 'unavailable',
        reason: 'net::ERR_NAME_NOT_RESOLVED',
      });
    });

    it('aborts and returns { status: "unavailable" } on 5s timeout', async () => {
      vi.useFakeTimers();
      const { fetchRolloutPolicy, ROLLOUT_POLICY_TIMEOUT_MS } =
        await import('../../../src/main/stagedRollout');
      expect(ROLLOUT_POLICY_TIMEOUT_MS).toBe(5_000);

      const fetcher = vi.fn((_url: string, init?: RequestInit) => {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted', 'AbortError'));
          });
        });
      });

      const pending = fetchRolloutPolicy(fetcher as unknown as PolicyFetcher);
      await vi.advanceTimersByTimeAsync(ROLLOUT_POLICY_TIMEOUT_MS);
      const result = await pending;

      expect(result).toEqual({
        status: 'unavailable',
        reason: `timeout after ${ROLLOUT_POLICY_TIMEOUT_MS}ms`,
      });
    });

    it('returns { status: "malformed" } on invalid JSON', async () => {
      const { fetchRolloutPolicy } = await import('../../../src/main/stagedRollout');
      const fetcher = vi
        .fn()
        .mockResolvedValue(makeMockResponse({ status: 200, body: '{invalid-json' }));

      const result = await fetchRolloutPolicy(fetcher as unknown as PolicyFetcher);

      expect(result).toEqual({ status: 'malformed', reason: 'invalid JSON' });
    });

    it('returns { status: "malformed" } when content-length exceeds 4096 bytes', async () => {
      const { fetchRolloutPolicy, ROLLOUT_POLICY_MAX_BYTES } =
        await import('../../../src/main/stagedRollout');
      const fetcher = vi.fn().mockResolvedValue(
        makeMockResponse({
          status: 200,
          headers: { 'content-length': String(ROLLOUT_POLICY_MAX_BYTES + 1) },
          body: JSON.stringify(makeValidPolicy()),
        })
      );

      const result = await fetchRolloutPolicy(fetcher as unknown as PolicyFetcher);

      expect(result).toEqual({ status: 'malformed', reason: 'content-length exceeds 4 KiB cap' });
    });

    it('returns { status: "malformed" } when actual body exceeds 4096 bytes', async () => {
      const { fetchRolloutPolicy, ROLLOUT_POLICY_MAX_BYTES } =
        await import('../../../src/main/stagedRollout');
      const oversizedBody = ' '.repeat(ROLLOUT_POLICY_MAX_BYTES + 1);
      const fetcher = vi
        .fn()
        .mockResolvedValue(makeMockResponse({ status: 200, body: oversizedBody }));

      const result = await fetchRolloutPolicy(fetcher as unknown as PolicyFetcher);

      expect(result).toEqual({ status: 'malformed', reason: 'body exceeds 4 KiB cap' });
    });

    it.each([
      [
        'missing schemaVersion',
        {
          version: '1.2.3',
          stagingPercentage: 10,
          halted: false,
          updatedAt: '2026-12-20T00:00:00.000Z',
        },
      ],
      [
        'missing version',
        {
          schemaVersion: 1,
          stagingPercentage: 10,
          halted: false,
          updatedAt: '2026-12-20T00:00:00.000Z',
        },
      ],
      [
        'missing stagingPercentage',
        {
          schemaVersion: 1,
          version: '1.2.3',
          halted: false,
          updatedAt: '2026-12-20T00:00:00.000Z',
        },
      ],
      [
        'missing halted',
        {
          schemaVersion: 1,
          version: '1.2.3',
          stagingPercentage: 10,
          updatedAt: '2026-12-20T00:00:00.000Z',
        },
      ],
      [
        'missing updatedAt',
        { schemaVersion: 1, version: '1.2.3', stagingPercentage: 10, halted: false },
      ],
      ['wrong schemaVersion (2)', makeValidPolicy({ schemaVersion: 2 as unknown as 1 })],
      ['wrong schemaVersion ("1")', makeValidPolicy({ schemaVersion: '1' as unknown as 1 })],
      ['invalid version (v-prefix)', makeValidPolicy({ version: 'v1.2.3' })],
      ['invalid version (two-part)', makeValidPolicy({ version: '1.2' })],
      ['invalid version (prerelease)', makeValidPolicy({ version: '1.2.3-rc.1' })],
      ['stagingPercentage -1', makeValidPolicy({ stagingPercentage: -1 })],
      ['stagingPercentage 101', makeValidPolicy({ stagingPercentage: 101 })],
      ['stagingPercentage 12.5', makeValidPolicy({ stagingPercentage: 12.5 })],
      [
        'stagingPercentage string',
        makeValidPolicy({ stagingPercentage: '50' as unknown as number }),
      ],
      ['non-bool halted (string)', makeValidPolicy({ halted: 'false' as unknown as boolean })],
      ['non-bool halted (number)', makeValidPolicy({ halted: 1 as unknown as boolean })],
      ['invalid updatedAt', makeValidPolicy({ updatedAt: 'not-a-timestamp' })],
      ['extra key', { ...makeValidPolicy(), extraKey: true }],
      ['null payload', null],
      ['array payload', []],
    ])('returns { status: "malformed" } on %s', async (_label, payload) => {
      const { fetchRolloutPolicy } = await import('../../../src/main/stagedRollout');
      const fetcher = vi.fn().mockResolvedValue(
        makeMockResponse({
          status: 200,
          body: JSON.stringify(payload),
        })
      );

      const result = await fetchRolloutPolicy(fetcher as unknown as PolicyFetcher);

      expect(result.status).toBe('malformed');
    });
  });

  describe('evaluateRolloutAdmission', () => {
    async function findSaltForCohort(
      version: string,
      predicate: (bucket: number) => boolean
    ): Promise<{ salt: string; bucket: number }> {
      const { computeCohortBucket } = await import('../../../src/main/stagedRollout');
      for (let i = 0; i < 10_000; i += 1) {
        const salt = syntheticSalt(i);
        const bucket = computeCohortBucket(salt, version);
        if (predicate(bucket)) return { salt, bucket };
      }
      throw new Error(`No synthetic salt matched predicate for v${version}`);
    }

    it('denies invalid or empty version with "invalid-version"', async () => {
      const { evaluateRolloutAdmission } = await import('../../../src/main/stagedRollout');
      const salt = syntheticSalt(1);

      for (const badVersion of ['', '   ', undefined as unknown as string]) {
        const decision = evaluateRolloutAdmission({
          version: badVersion,
          policyFetch: { status: 'not-found' },
          salt,
          isLocallyBlocked: () => false,
        });
        expect(decision).toEqual({ admit: false, reason: 'invalid-version' });
      }
    });

    it('denies locally blocked version with "local-blocklist" even when rollout is 100%', async () => {
      const { evaluateRolloutAdmission } = await import('../../../src/main/stagedRollout');
      const isLocallyBlocked = vi.fn((v: string) => v === '1.2.3');

      const decision = evaluateRolloutAdmission({
        version: '1.2.3',
        manifestStagingPercentage: 100,
        policyFetch: { status: 'ok', policy: makeValidPolicy({ stagingPercentage: 100 }) },
        salt: syntheticSalt(1),
        isLocallyBlocked,
      });

      expect(isLocallyBlocked).toHaveBeenCalledWith('1.2.3');
      expect(decision).toEqual({ admit: false, reason: 'local-blocklist' });
    });

    it('fails closed with "policy-malformed" when policyFetch is malformed', async () => {
      const { evaluateRolloutAdmission } = await import('../../../src/main/stagedRollout');

      const decision = evaluateRolloutAdmission({
        version: '1.2.3',
        manifestStagingPercentage: 100,
        policyFetch: { status: 'malformed', reason: 'schema validation failed' },
        salt: syntheticSalt(1),
        isLocallyBlocked: () => false,
      });

      expect(decision).toEqual({ admit: false, reason: 'policy-malformed' });
    });

    describe('when policy.version matches candidate version', () => {
      it('denies with "halted" when policy.halted is true (even at 100%)', async () => {
        const { evaluateRolloutAdmission } = await import('../../../src/main/stagedRollout');

        const decision = evaluateRolloutAdmission({
          version: '1.2.3',
          manifestStagingPercentage: 100,
          policyFetch: {
            status: 'ok',
            policy: makeValidPolicy({ stagingPercentage: 100, halted: true }),
          },
          salt: syntheticSalt(1),
          isLocallyBlocked: () => false,
        });

        expect(decision).toEqual({ admit: false, reason: 'halted', effectivePercentage: 0 });
      });

      it('denies with "halted" when policy.stagingPercentage is 0', async () => {
        const { evaluateRolloutAdmission } = await import('../../../src/main/stagedRollout');

        const decision = evaluateRolloutAdmission({
          version: '1.2.3',
          manifestStagingPercentage: 100,
          policyFetch: {
            status: 'ok',
            policy: makeValidPolicy({ stagingPercentage: 0, halted: false }),
          },
          salt: syntheticSalt(1),
          isLocallyBlocked: () => false,
        });

        expect(decision).toEqual({ admit: false, reason: 'halted', effectivePercentage: 0 });
      });

      it('admits with "full-rollout" when policy.stagingPercentage is 100', async () => {
        const { evaluateRolloutAdmission } = await import('../../../src/main/stagedRollout');

        const decision = evaluateRolloutAdmission({
          version: '1.2.3',
          manifestStagingPercentage: 5,
          policyFetch: {
            status: 'ok',
            policy: makeValidPolicy({ stagingPercentage: 100, halted: false }),
          },
          salt: syntheticSalt(1),
          isLocallyBlocked: () => false,
        });

        expect(decision).toEqual({ admit: true, reason: 'full-rollout', effectivePercentage: 100 });
      });

      it('admits with "cohort-admitted" when bucket < policy.stagingPercentage', async () => {
        const { evaluateRolloutAdmission } = await import('../../../src/main/stagedRollout');
        const { salt, bucket } = await findSaltForCohort('1.2.3', (b) => b < 25);

        const decision = evaluateRolloutAdmission({
          version: '1.2.3',
          manifestStagingPercentage: 0,
          policyFetch: {
            status: 'ok',
            policy: makeValidPolicy({ stagingPercentage: 25, halted: false }),
          },
          salt,
          isLocallyBlocked: () => false,
        });

        expect(decision).toEqual({
          admit: true,
          reason: 'cohort-admitted',
          bucket,
          effectivePercentage: 25,
        });
      });

      it('denies with "out-of-cohort" when bucket >= policy.stagingPercentage', async () => {
        const { evaluateRolloutAdmission } = await import('../../../src/main/stagedRollout');
        const { salt, bucket } = await findSaltForCohort('1.2.3', (b) => b >= 25);

        const decision = evaluateRolloutAdmission({
          version: '1.2.3',
          manifestStagingPercentage: 100,
          policyFetch: {
            status: 'ok',
            policy: makeValidPolicy({ stagingPercentage: 25, halted: false }),
          },
          salt,
          isLocallyBlocked: () => false,
        });

        expect(decision).toEqual({
          admit: false,
          reason: 'out-of-cohort',
          bucket,
          effectivePercentage: 25,
        });
      });
    });

    describe('fallback to manifestStagingPercentage when policy is stale, not-found, or unavailable', () => {
      const fallbackPolicies: Array<[string, RolloutPolicyFetchResult]> = [
        [
          'stale version',
          {
            status: 'ok',
            policy: makeValidPolicy({ version: '1.2.2', halted: true, stagingPercentage: 0 }),
          },
        ],
        ['not-found', { status: 'not-found' }],
        ['unavailable', { status: 'unavailable', reason: 'HTTP 503' }],
      ];

      it.each(fallbackPolicies)(
        'admits with "unrestricted" when manifestStagingPercentage is undefined (%s)',
        async (_label, policyFetch) => {
          const { evaluateRolloutAdmission } = await import('../../../src/main/stagedRollout');

          const decision = evaluateRolloutAdmission({
            version: '1.2.3',
            manifestStagingPercentage: undefined,
            policyFetch,
            salt: syntheticSalt(1),
            isLocallyBlocked: () => false,
          });

          expect(decision).toEqual({
            admit: true,
            reason: 'unrestricted',
            effectivePercentage: 100,
          });
        }
      );

      it.each(fallbackPolicies)(
        'denies with "halted" when manifestStagingPercentage is 0 (%s)',
        async (_label, policyFetch) => {
          const { evaluateRolloutAdmission } = await import('../../../src/main/stagedRollout');

          const decision = evaluateRolloutAdmission({
            version: '1.2.3',
            manifestStagingPercentage: 0,
            policyFetch,
            salt: syntheticSalt(1),
            isLocallyBlocked: () => false,
          });

          expect(decision).toEqual({ admit: false, reason: 'halted', effectivePercentage: 0 });
        }
      );

      it.each(fallbackPolicies)(
        'admits with "full-rollout" when manifestStagingPercentage is 100 (%s)',
        async (_label, policyFetch) => {
          const { evaluateRolloutAdmission } = await import('../../../src/main/stagedRollout');

          const decision = evaluateRolloutAdmission({
            version: '1.2.3',
            manifestStagingPercentage: 100,
            policyFetch,
            salt: syntheticSalt(1),
            isLocallyBlocked: () => false,
          });

          expect(decision).toEqual({
            admit: true,
            reason: 'full-rollout',
            effectivePercentage: 100,
          });
        }
      );

      it('gates partial manifestStagingPercentage (1..99) by cohort bucket', async () => {
        const { evaluateRolloutAdmission } = await import('../../../src/main/stagedRollout');
        const admitted = await findSaltForCohort('1.2.3', (b) => b < 10);
        const denied = await findSaltForCohort('1.2.3', (b) => b >= 10);

        expect(
          evaluateRolloutAdmission({
            version: '1.2.3',
            manifestStagingPercentage: 10,
            policyFetch: { status: 'not-found' },
            salt: admitted.salt,
            isLocallyBlocked: () => false,
          })
        ).toEqual({
          admit: true,
          reason: 'cohort-admitted',
          bucket: admitted.bucket,
          effectivePercentage: 10,
        });

        expect(
          evaluateRolloutAdmission({
            version: '1.2.3',
            manifestStagingPercentage: 10,
            policyFetch: { status: 'not-found' },
            salt: denied.salt,
            isLocallyBlocked: () => false,
          })
        ).toEqual({
          admit: false,
          reason: 'out-of-cohort',
          bucket: denied.bucket,
          effectivePercentage: 10,
        });
      });

      it.each([-1, 101, 12.5, '50', null])(
        'denies invalid manifestStagingPercentage (%j) with "invalid-staging-percentage"',
        async (badPct) => {
          const { evaluateRolloutAdmission } = await import('../../../src/main/stagedRollout');

          const decision = evaluateRolloutAdmission({
            version: '1.2.3',
            manifestStagingPercentage: badPct,
            policyFetch: { status: 'not-found' },
            salt: syntheticSalt(1),
            isLocallyBlocked: () => false,
          });

          expect(decision).toEqual({ admit: false, reason: 'invalid-staging-percentage' });
        }
      );
    });

    it('passes redirect: "error" to fetcher and returns unavailable on redirect rejection', async () => {
      const { fetchRolloutPolicy } = await import('../../../src/main/stagedRollout');
      const fetcher = vi.fn().mockRejectedValue(new TypeError('redirect mode is set to error'));

      const result = await fetchRolloutPolicy(fetcher as unknown as PolicyFetcher);

      expect(fetcher).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ redirect: 'error', cache: 'no-store' })
      );
      expect(result).toEqual({ status: 'unavailable', reason: 'redirect mode is set to error' });
    });

    it('applies uniform gating regardless of check type', async () => {
      const { evaluateRolloutAdmission } = await import('../../../src/main/stagedRollout');
      const outOfCohort = await findSaltForCohort('1.2.3', (b) => b >= 15);
      const inCohort = await findSaltForCohort('1.2.3', (b) => b < 15);

      expect(
        evaluateRolloutAdmission({
          version: '1.2.3',
          policyFetch: { status: 'ok', policy: makeValidPolicy({ stagingPercentage: 15 }) },
          salt: outOfCohort.salt,
          isLocallyBlocked: () => false,
        })
      ).toEqual({
        admit: false,
        reason: 'out-of-cohort',
        bucket: outOfCohort.bucket,
        effectivePercentage: 15,
      });

      expect(
        evaluateRolloutAdmission({
          version: '1.2.3',
          policyFetch: {
            status: 'ok',
            policy: makeValidPolicy({ halted: true, stagingPercentage: 100 }),
          },
          salt: inCohort.salt,
          isLocallyBlocked: () => false,
        })
      ).toEqual({
        admit: false,
        reason: 'halted',
        effectivePercentage: 0,
      });

      expect(
        evaluateRolloutAdmission({
          version: '1.2.3',
          policyFetch: { status: 'ok', policy: makeValidPolicy({ stagingPercentage: 15 }) },
          salt: inCohort.salt,
          isLocallyBlocked: () => false,
        })
      ).toEqual({
        admit: true,
        reason: 'cohort-admitted',
        bucket: inCohort.bucket,
        effectivePercentage: 15,
      });
    });
  });
});
