// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
  BASE_RECOVERY_COOLDOWN_MS,
  DecryptRecoveryBackoff,
  HEALTHY_DURATION_TO_RESET_MS,
  HEALTHY_FRAMES_TO_RESET,
  MAX_RECOVERY_ATTEMPTS_GLOBAL,
  MAX_RECOVERY_ATTEMPTS_PER_SENDER,
  MAX_RECOVERY_COOLDOWN_MS,
  MAX_TRACKED_RECOVERY_SENDERS,
  RECOVERY_WINDOW_MS,
} from '../../../src/renderer/services/e2ee/decryptRecoveryBackoff';

describe('DecryptRecoveryBackoff', () => {
  it('admits immediately on first failure and blocks while in progress', () => {
    const backoff = new DecryptRecoveryBackoff();
    expect(backoff.admit('', 1_000)).toBe(false);
    expect(backoff.admit('peer-a', 1_000)).toBe(true);
    expect(backoff.admit('peer-a', 100_000)).toBe(false);
    backoff.finish('peer-a');
    expect(backoff.admit('peer-a', 1_000 + BASE_RECOVERY_COOLDOWN_MS - 1)).toBe(false);
    expect(backoff.admit('peer-a', 1_000 + BASE_RECOVERY_COOLDOWN_MS)).toBe(true);
  });

  it('applies exponential per-sender cooldown and caps attempts per window', () => {
    const backoff = new DecryptRecoveryBackoff();
    let now = 10_000;

    expect(backoff.admit('peer-a', now)).toBe(true);
    backoff.finish('peer-a');

    // Attempt 2 requires 5s cooldown
    now += BASE_RECOVERY_COOLDOWN_MS - 1;
    expect(backoff.admit('peer-a', now)).toBe(false);
    now += 1;
    expect(backoff.admit('peer-a', now)).toBe(true);
    backoff.finish('peer-a');

    // Attempt 3 requires 10s cooldown
    now += BASE_RECOVERY_COOLDOWN_MS * 2 - 1;
    expect(backoff.admit('peer-a', now)).toBe(false);
    now += 1;
    expect(backoff.admit('peer-a', now)).toBe(true);
    backoff.finish('peer-a');

    // Attempt 4 requires 20s cooldown
    now += Math.min(BASE_RECOVERY_COOLDOWN_MS * 4, MAX_RECOVERY_COOLDOWN_MS) - 1;
    expect(backoff.admit('peer-a', now)).toBe(false);
    now += 1;
    expect(backoff.admit('peer-a', now)).toBe(true);
    backoff.finish('peer-a');

    // Attempt 5 within the 5-minute window is denied even after max cooldown
    now += MAX_RECOVERY_COOLDOWN_MS;
    expect(backoff.admit('peer-a', now)).toBe(false);

    // After the 5-minute window expires, sender is admitted again
    now += RECOVERY_WINDOW_MS;
    expect(backoff.admit('peer-a', now)).toBe(true);
  });

  it('does not reset backoff on a single good frame, only after sustained health', () => {
    const backoff = new DecryptRecoveryBackoff();
    let now = 1_000;

    expect(backoff.admit('peer-a', now)).toBe(true);
    backoff.finish('peer-a');

    // A single valid frame followed by failure must NOT reset the cooldown
    backoff.recordSuccess('peer-a', now + 100);
    backoff.recordFailure('peer-a');
    expect(backoff.admit('peer-a', now + 200)).toBe(false);

    // Sustained health (100+ frames over 60s+) resets backoff state
    const healthyStart = now + 1_000;
    for (let i = 0; i < HEALTHY_FRAMES_TO_RESET; i++) {
      backoff.recordSuccess('peer-a', healthyStart + i * 100);
    }
    // Frames arrived in < 60s — not yet reset
    expect(backoff.admit('peer-a', healthyStart + 2_000)).toBe(false);

    // One more frame past HEALTHY_DURATION_TO_RESET_MS clears the sender state
    backoff.recordSuccess('peer-a', healthyStart + HEALTHY_DURATION_TO_RESET_MS);
    expect(backoff.admit('peer-a', healthyStart + HEALTHY_DURATION_TO_RESET_MS)).toBe(true);
  });

  it('enforces global attempt cap across distinct senders and bounds tracked senders', () => {
    const backoff = new DecryptRecoveryBackoff();
    let admitted = 0;
    for (let i = 0; i < MAX_RECOVERY_ATTEMPTS_GLOBAL + 10; i++) {
      if (backoff.admit(`peer-${i}`, 5_000)) {
        admitted++;
        backoff.finish(`peer-${i}`);
      }
    }
    expect(admitted).toBe(MAX_RECOVERY_ATTEMPTS_GLOBAL);

    backoff.clear();
    let tracked = 0;
    for (let i = 0; i < MAX_TRACKED_RECOVERY_SENDERS + 50; i++) {
      const now = 5_000 + i * RECOVERY_WINDOW_MS;
      if (backoff.admit(`sender-${i}`, now)) {
        backoff.finish(`sender-${i}`);
        tracked++;
      }
    }
    expect(tracked).toBe(MAX_TRACKED_RECOVERY_SENDERS + 50);
    expect(
      (backoff as unknown as { senders: Map<string, unknown> }).senders.size
    ).toBeLessThanOrEqual(MAX_TRACKED_RECOVERY_SENDERS);
  });

  it('clears one sender without affecting others', () => {
    const backoff = new DecryptRecoveryBackoff();
    for (let i = 0; i < MAX_RECOVERY_ATTEMPTS_PER_SENDER; i++) {
      expect(backoff.admit('peer-a', 1_000 + i * 60_000)).toBe(true);
      backoff.finish('peer-a');
    }
    expect(backoff.admit('peer-a', 200_000)).toBe(false);
    backoff.clearSender('peer-a');
    expect(backoff.admit('peer-a', 200_000)).toBe(true);
  });
});
