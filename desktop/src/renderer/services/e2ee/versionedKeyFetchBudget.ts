/**
 * Per-channel 429 lockout and sliding-window budget for versioned E2EE channel
 * key fetches.
 *
 * Sender-chosen key version labels drive versioned key GETs across messages,
 * pinned lists, previews, attachments, and media headers. Keeping the ceiling,
 * per-channel 429 lockouts, and sliding-window admission in one pure module
 * ensures a burst of unknown epochs cannot starve unrelated channels.
 */

export const EPOCH_CEILING_MARGIN = 5;
export const CHANNEL_VERSIONED_FETCH_LIMIT = 6;
export const GLOBAL_VERSIONED_FETCH_LIMIT = 20;
export const VERSIONED_FETCH_WINDOW_MS = 60_000;
export const MAX_TRACKED_CHANNELS = 256;
export const MAX_RETRY_AFTER_SECONDS = 300;
export const DEFAULT_KEY_GET_RETRY_AFTER_SECONDS = 30;
export const DEFAULT_REWRAP_RETRY_AFTER_SECONDS = 60;

/**
 * Returns true when `version` exceeds the highest known epoch for a channel
 * plus `EPOCH_CEILING_MARGIN`. On a cold channel (`knownEpoch < 1`) the ceiling
 * cannot be enforced yet, so this returns false and callers rely on the
 * sliding-window fetch budgets instead.
 */
export function isEpochAboveCeiling(version: number, knownEpoch: number): boolean {
  return knownEpoch >= 1 && version > knownEpoch + EPOCH_CEILING_MARGIN;
}

/**
 * Parses a numeric `Retry-After` header in seconds and clamps it to
 * `[0, MAX_RETRY_AFTER_SECONDS]`. Non-numeric values (such as HTTP-dates) fall
 * back to `defaultSeconds` rather than producing `NaN`.
 */
export function parseRetryAfterSeconds(raw: string | null, defaultSeconds: number): number {
  const parsed = Number.parseInt(raw ?? '', 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return defaultSeconds;
  }
  return Math.min(parsed, MAX_RETRY_AFTER_SECONDS);
}

function pruneExpiredDeadlines(map: Map<string, number>, now: number): void {
  for (const [channelId, until] of map) {
    if (until <= now) {
      map.delete(channelId);
    }
  }
}

function evictOldestIfFull<T>(map: Map<string, T>, maxEntries: number): void {
  while (map.size >= maxEntries) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) {
      break;
    }
    map.delete(oldestKey);
  }
}

function filterActiveTimestamps(timestamps: number[], cutoff: number): number[] {
  let firstActive = 0;
  while (firstActive < timestamps.length && timestamps[firstActive] <= cutoff) {
    firstActive += 1;
  }
  return firstActive === 0 ? timestamps : timestamps.slice(firstActive);
}

export class VersionedKeyFetchBudget {
  private readonly getRateLimitedUntil = new Map<string, number>();
  private readonly rewrapRateLimitedUntil = new Map<string, number>();
  private readonly channelFetchTimestamps = new Map<string, number[]>();
  private globalFetchTimestamps: number[] = [];

  isGetRateLimited(channelId: string, now: number = Date.now()): boolean {
    return this.isDeadlineActive(this.getRateLimitedUntil, channelId, now);
  }

  recordGetRateLimit(
    channelId: string,
    retryAfterHeader: string | null,
    now: number = Date.now()
  ): void {
    const seconds = parseRetryAfterSeconds(retryAfterHeader, DEFAULT_KEY_GET_RETRY_AFTER_SECONDS);
    this.recordDeadline(this.getRateLimitedUntil, channelId, now + seconds * 1000, now);
  }

  isRewrapRateLimited(channelId: string, now: number = Date.now()): boolean {
    return this.isDeadlineActive(this.rewrapRateLimitedUntil, channelId, now);
  }

  recordRewrapRateLimit(
    channelId: string,
    retryAfterHeader: string | null,
    now: number = Date.now()
  ): void {
    const seconds = parseRetryAfterSeconds(retryAfterHeader, DEFAULT_REWRAP_RETRY_AFTER_SECONDS);
    this.recordDeadline(this.rewrapRateLimitedUntil, channelId, now + seconds * 1000, now);
  }

  tryConsumeVersionedFetch(channelId: string, now: number = Date.now()): boolean {
    const cutoff = now - VERSIONED_FETCH_WINDOW_MS;
    this.globalFetchTimestamps = filterActiveTimestamps(this.globalFetchTimestamps, cutoff);
    const channelTimestamps = this.pruneChannelTimestamps(channelId, cutoff);

    if (
      channelTimestamps.length >= CHANNEL_VERSIONED_FETCH_LIMIT ||
      this.globalFetchTimestamps.length >= GLOBAL_VERSIONED_FETCH_LIMIT
    ) {
      return false;
    }

    if (
      !this.channelFetchTimestamps.has(channelId) &&
      this.channelFetchTimestamps.size >= MAX_TRACKED_CHANNELS
    ) {
      this.pruneAllChannelTimestamps(cutoff);
      evictOldestIfFull(this.channelFetchTimestamps, MAX_TRACKED_CHANNELS);
    }

    channelTimestamps.push(now);
    this.channelFetchTimestamps.set(channelId, channelTimestamps);
    this.globalFetchTimestamps.push(now);
    return true;
  }

  reset(): void {
    this.getRateLimitedUntil.clear();
    this.rewrapRateLimitedUntil.clear();
    this.channelFetchTimestamps.clear();
    this.globalFetchTimestamps = [];
  }

  private isDeadlineActive(map: Map<string, number>, channelId: string, now: number): boolean {
    const until = map.get(channelId);
    if (until === undefined) {
      return false;
    }
    if (now < until) {
      return true;
    }
    map.delete(channelId);
    return false;
  }

  private recordDeadline(
    map: Map<string, number>,
    channelId: string,
    nextUntil: number,
    now: number
  ): void {
    pruneExpiredDeadlines(map, now);
    if (!map.has(channelId)) {
      evictOldestIfFull(map, MAX_TRACKED_CHANNELS);
    }
    const existing = map.get(channelId) ?? 0;
    map.set(channelId, Math.max(existing, nextUntil));
  }

  private pruneChannelTimestamps(channelId: string, cutoff: number): number[] {
    const existing = this.channelFetchTimestamps.get(channelId);
    if (!existing) {
      return [];
    }
    const active = filterActiveTimestamps(existing, cutoff);
    if (active.length === 0) {
      this.channelFetchTimestamps.delete(channelId);
      return [];
    }
    this.channelFetchTimestamps.set(channelId, active);
    return active;
  }

  private pruneAllChannelTimestamps(cutoff: number): void {
    for (const [channelId, timestamps] of this.channelFetchTimestamps) {
      const active = filterActiveTimestamps(timestamps, cutoff);
      if (active.length === 0) {
        this.channelFetchTimestamps.delete(channelId);
      } else {
        this.channelFetchTimestamps.set(channelId, active);
      }
    }
  }
}
