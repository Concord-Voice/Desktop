/**
 * Shared exponential recovery backoff for peer-triggered media decrypt recovery.
 *
 * Used by both the RTCRtpScriptTransform Worker (`e2eeWorker.ts`), the legacy
 * `createEncodedStreams` pipeline (`voiceE2eeTransforms.ts`), and the main-thread
 * recovery sink (`voiceService.ts`). Prevents a single peer from driving repeated
 * recovery attempts via alternating valid and malformed frames.
 */
export const BASE_RECOVERY_COOLDOWN_MS = 5_000;
export const MAX_RECOVERY_COOLDOWN_MS = 60_000;
export const RECOVERY_WINDOW_MS = 5 * 60_000;
export const MAX_RECOVERY_ATTEMPTS_PER_SENDER = 4;
export const MAX_RECOVERY_ATTEMPTS_GLOBAL = 16;
export const HEALTHY_FRAMES_TO_RESET = 100;
export const HEALTHY_DURATION_TO_RESET_MS = 60_000;
export const MAX_TRACKED_RECOVERY_SENDERS = 2048;

interface SenderRecoveryState {
  inProgress: boolean;
  lastAttempt: number;
  windowStart: number;
  attemptsInWindow: number;
  consecutiveBackoff: number;
  healthyFrames: number;
  healthySince: number;
}

interface GlobalRecoveryWindow {
  windowStart: number;
  attemptsInWindow: number;
}

function cooldownForAttempt(consecutiveBackoff: number): number {
  if (consecutiveBackoff <= 0) return 0;
  return Math.min(
    BASE_RECOVERY_COOLDOWN_MS * 2 ** (consecutiveBackoff - 1),
    MAX_RECOVERY_COOLDOWN_MS
  );
}

export class DecryptRecoveryBackoff {
  private readonly senders = new Map<string, SenderRecoveryState>();
  private global: GlobalRecoveryWindow = { windowStart: 0, attemptsInWindow: 0 };

  admit(senderUserId: string, now = Date.now()): boolean {
    if (!senderUserId) return false;
    const state = this.senders.get(senderUserId);
    if (state?.inProgress) return false;
    if (
      state &&
      state.lastAttempt > 0 &&
      now - state.lastAttempt < cooldownForAttempt(state.consecutiveBackoff)
    ) {
      return false;
    }

    const senderAttempts =
      state && now - state.windowStart < RECOVERY_WINDOW_MS ? state.attemptsInWindow : 0;
    const globalAttempts =
      now - this.global.windowStart < RECOVERY_WINDOW_MS ? this.global.attemptsInWindow : 0;
    if (
      senderAttempts >= MAX_RECOVERY_ATTEMPTS_PER_SENDER ||
      globalAttempts >= MAX_RECOVERY_ATTEMPTS_GLOBAL
    ) {
      return false;
    }

    const next: SenderRecoveryState = {
      inProgress: true,
      lastAttempt: now,
      windowStart: senderAttempts > 0 && state ? state.windowStart : now,
      attemptsInWindow: senderAttempts + 1,
      consecutiveBackoff: senderAttempts > 0 && state ? state.consecutiveBackoff + 1 : 1,
      healthyFrames: 0,
      healthySince: 0,
    };
    this.senders.delete(senderUserId);
    this.senders.set(senderUserId, next);
    while (this.senders.size > MAX_TRACKED_RECOVERY_SENDERS) {
      const oldest = this.senders.keys().next().value;
      if (oldest !== undefined) this.senders.delete(oldest);
    }

    this.global = {
      windowStart: globalAttempts > 0 ? this.global.windowStart : now,
      attemptsInWindow: globalAttempts + 1,
    };
    return true;
  }

  finish(senderUserId: string): void {
    const state = this.senders.get(senderUserId);
    if (state) {
      state.inProgress = false;
    }
  }

  recordSuccess(senderUserId: string, now = Date.now()): void {
    const state = this.senders.get(senderUserId);
    if (!state) return;
    state.healthyFrames++;
    if (state.healthySince === 0) {
      state.healthySince = now;
    }
    if (
      !state.inProgress &&
      state.healthyFrames >= HEALTHY_FRAMES_TO_RESET &&
      now - state.healthySince >= HEALTHY_DURATION_TO_RESET_MS
    ) {
      this.senders.delete(senderUserId);
    }
  }

  recordFailure(senderUserId: string): void {
    const state = this.senders.get(senderUserId);
    if (state) {
      state.healthyFrames = 0;
      state.healthySince = 0;
    }
  }

  clearSender(senderUserId: string): void {
    this.senders.delete(senderUserId);
  }

  clear(): void {
    this.senders.clear();
    this.global = { windowStart: 0, attemptsInWindow: 0 };
  }
}
