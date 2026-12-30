// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  FAILURE_BASE_BACKOFF_MS,
  FAILURE_MAX_BACKOFF_MS,
  SUCCESS_COOLDOWN_MS,
  _resetReachabilityForTesting,
  checkApprovedServiceReachability,
  clearReachability,
  getCachedReachability,
} from '@/main/connectionReachability';
import { SAAS_SERVICE_ID, type ServiceId } from '@/shared/connectionIdentity';

const SELF_HOST_ID = 'selfhost-0123456789abcdef' as ServiceId;
const SELF_HOST_ORIGIN = 'https://voice.example.com';

describe('connectionReachability (Desktop#88)', () => {
  beforeEach(() => {
    _resetReachabilityForTesting();
  });

  it('refuses unapproved or unknown service IDs with zero probe calls', async () => {
    const probe = vi.fn();
    const res = await checkApprovedServiceReachability(SELF_HOST_ID, {
      probe,
      isValidatedOrigin: () => false,
      resolveApprovedOrigin: () => SELF_HOST_ORIGIN,
    });
    expect(res).toEqual({ status: 'rejected', reason: 'not-approved' });
    expect(probe).not.toHaveBeenCalled();

    const missing = await checkApprovedServiceReachability(SELF_HOST_ID, {
      probe,
      isValidatedOrigin: () => true,
      resolveApprovedOrigin: () => null,
    });
    expect(missing).toEqual({ status: 'rejected', reason: 'not-approved' });
    expect(probe).not.toHaveBeenCalled();
  });

  it('deduplicates concurrent checks (single-flight) and honors success cooldown', async () => {
    let nowMs = 1_000_000;
    let resolveProbe!: (v: {
      status: 'ok';
      apiBase: string;
      clientConfig: Record<string, never>;
      capabilities: Record<string, never>;
    }) => void;
    const probe = vi.fn(
      () =>
        new Promise<{
          status: 'ok';
          apiBase: string;
          clientConfig: Record<string, never>;
          capabilities: Record<string, never>;
        }>((resolve) => {
          resolveProbe = resolve;
        })
    );
    const deps = {
      probe,
      isValidatedOrigin: () => true,
      resolveApprovedOrigin: () => SELF_HOST_ORIGIN,
      now: () => nowMs,
      random: () => 0.5,
    };

    const p1 = checkApprovedServiceReachability(SELF_HOST_ID, deps);
    const p2 = checkApprovedServiceReachability(SELF_HOST_ID, deps);
    await Promise.resolve();
    resolveProbe({
      status: 'ok',
      apiBase: SELF_HOST_ORIGIN,
      clientConfig: {},
      capabilities: {},
    });
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(r1).toMatchObject({
      status: 'ok',
      cached: false,
      reachability: { status: 'reachable' },
    });
    expect(r2).toEqual(r1);

    // Within cooldown: returns cached verdict without probing again.
    nowMs += SUCCESS_COOLDOWN_MS - 1;
    const r3 = await checkApprovedServiceReachability(SELF_HOST_ID, deps);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(r3).toMatchObject({ status: 'ok', cached: true, reachability: { status: 'reachable' } });
  });

  it('applies exponential backoff with jitter on offline failures and caps at max', async () => {
    let nowMs = 2_000_000;
    const probe = vi.fn().mockResolvedValue({ status: 'error', code: 'unreachable', message: 'x' });
    const deps = {
      probe,
      isValidatedOrigin: () => true,
      resolveApprovedOrigin: () => SELF_HOST_ORIGIN,
      now: () => nowMs,
      random: () => 0.5, // neutral jitter = 1.0
    };

    const first = await checkApprovedServiceReachability(SELF_HOST_ID, deps);
    expect(first).toMatchObject({ status: 'ok', reachability: { status: 'offline' } });
    expect(getCachedReachability(SELF_HOST_ID)?.nextAllowedAt).toBe(
      nowMs + FAILURE_BASE_BACKOFF_MS
    );

    nowMs += FAILURE_BASE_BACKOFF_MS;
    await checkApprovedServiceReachability(SELF_HOST_ID, deps);
    expect(getCachedReachability(SELF_HOST_ID)?.nextAllowedAt).toBe(
      nowMs + FAILURE_BASE_BACKOFF_MS * 2
    );

    // Push past max cap
    for (let i = 0; i < 6; i++) {
      nowMs += FAILURE_MAX_BACKOFF_MS + 1;
      await checkApprovedServiceReachability(SELF_HOST_ID, deps);
    }
    expect(getCachedReachability(SELF_HOST_ID)?.nextAllowedAt).toBe(nowMs + FAILURE_MAX_BACKOFF_MS);

    clearReachability(SELF_HOST_ID);
    expect(getCachedReachability(SELF_HOST_ID)).toBeNull();
  });

  it('maps incompatible responses and permits SaaS service ID', async () => {
    const probe = vi.fn().mockResolvedValue({
      status: 'incompatible',
      apiBase: 'https://api.concordvoice.chat',
      reasons: ['desktop_too_old'],
      required: { minDesktopVersion: '9.0.0' },
    });
    const res = await checkApprovedServiceReachability(SAAS_SERVICE_ID, {
      probe,
      isValidatedOrigin: () => false,
      resolveApprovedOrigin: () => 'https://api.concordvoice.chat',
      now: () => 5_000,
      random: () => 0.5,
    });
    expect(res).toMatchObject({
      status: 'ok',
      reachability: {
        status: 'incompatible',
        reasons: ['desktop_too_old'],
      },
    });
  });

  it('drops reachability result if approval is revoked while probe is in flight', async () => {
    let approved = true;
    const probe = vi.fn(async () => {
      approved = false;
      clearReachability(SELF_HOST_ID);
      return {
        status: 'ok' as const,
        apiBase: SELF_HOST_ORIGIN,
        clientConfig: {},
        capabilities: {},
      };
    });
    const res = await checkApprovedServiceReachability(SELF_HOST_ID, {
      probe,
      isValidatedOrigin: () => approved,
      resolveApprovedOrigin: () => (approved ? SELF_HOST_ORIGIN : null),
      now: () => 9_000,
      random: () => 0.5,
    });
    expect(res).toEqual({ status: 'rejected', reason: 'not-approved' });
    expect(getCachedReachability(SELF_HOST_ID)).toBeNull();
  });
});
