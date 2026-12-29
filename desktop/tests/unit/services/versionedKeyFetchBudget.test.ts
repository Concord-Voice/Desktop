import { describe, it, expect } from 'vitest';
import {
  CHANNEL_VERSIONED_FETCH_LIMIT,
  DEFAULT_KEY_GET_RETRY_AFTER_SECONDS,
  DEFAULT_REWRAP_RETRY_AFTER_SECONDS,
  EPOCH_CEILING_MARGIN,
  GLOBAL_VERSIONED_FETCH_LIMIT,
  MAX_RETRY_AFTER_SECONDS,
  MAX_TRACKED_CHANNELS,
  VERSIONED_FETCH_WINDOW_MS,
  VersionedKeyFetchBudget,
  isEpochAboveCeiling,
  parseRetryAfterSeconds,
} from '@/renderer/services/e2ee/versionedKeyFetchBudget';

describe('isEpochAboveCeiling', () => {
  it('allows any version on a cold channel (knownEpoch < 1)', () => {
    expect(isEpochAboveCeiling(100, 0)).toBe(false);
    expect(isEpochAboveCeiling(100, -1)).toBe(false);
  });

  it('allows versions up to knownEpoch + EPOCH_CEILING_MARGIN', () => {
    expect(isEpochAboveCeiling(1, 3)).toBe(false);
    expect(isEpochAboveCeiling(3 + EPOCH_CEILING_MARGIN, 3)).toBe(false);
  });

  it('rejects versions strictly above knownEpoch + EPOCH_CEILING_MARGIN', () => {
    expect(isEpochAboveCeiling(3 + EPOCH_CEILING_MARGIN + 1, 3)).toBe(true);
    expect(isEpochAboveCeiling(9999, 1)).toBe(true);
  });
});

describe('parseRetryAfterSeconds', () => {
  it('parses valid non-negative integer seconds', () => {
    expect(parseRetryAfterSeconds('0', 30)).toBe(0);
    expect(parseRetryAfterSeconds('45', 30)).toBe(45);
  });

  it('clamps values above MAX_RETRY_AFTER_SECONDS', () => {
    expect(parseRetryAfterSeconds('9999', 30)).toBe(MAX_RETRY_AFTER_SECONDS);
  });

  it('falls back to defaultSeconds for missing, negative, or HTTP-date headers', () => {
    expect(parseRetryAfterSeconds(null, DEFAULT_KEY_GET_RETRY_AFTER_SECONDS)).toBe(
      DEFAULT_KEY_GET_RETRY_AFTER_SECONDS
    );
    expect(parseRetryAfterSeconds('-5', DEFAULT_REWRAP_RETRY_AFTER_SECONDS)).toBe(
      DEFAULT_REWRAP_RETRY_AFTER_SECONDS
    );
    expect(parseRetryAfterSeconds('Wed, 21 Oct 2026 07:28:00 GMT', 30)).toBe(30);
  });
});

describe('VersionedKeyFetchBudget', () => {
  it('scopes GET 429 lockouts per channel and expires them after Retry-After', () => {
    const budget = new VersionedKeyFetchBudget();
    budget.recordGetRateLimit('ch-a', '10', 1_000);

    expect(budget.isGetRateLimited('ch-a', 1_000)).toBe(true);
    expect(budget.isGetRateLimited('ch-b', 1_000)).toBe(false);
    expect(budget.isRewrapRateLimited('ch-a', 1_000)).toBe(false);
    expect(budget.isGetRateLimited('ch-a', 11_000)).toBe(false);
  });

  it('scopes rewrap 429 lockouts separately from key GET lockouts', () => {
    const budget = new VersionedKeyFetchBudget();
    budget.recordRewrapRateLimit('ch-a', '20', 1_000);

    expect(budget.isRewrapRateLimited('ch-a', 1_000)).toBe(true);
    expect(budget.isGetRateLimited('ch-a', 1_000)).toBe(false);
    expect(budget.isRewrapRateLimited('ch-b', 1_000)).toBe(false);
    expect(budget.isRewrapRateLimited('ch-a', 21_000)).toBe(false);
  });

  it('keeps the longer deadline when a second 429 has a shorter Retry-After', () => {
    const budget = new VersionedKeyFetchBudget();
    budget.recordGetRateLimit('ch-a', '60', 1_000);
    budget.recordGetRateLimit('ch-a', '5', 2_000);

    expect(budget.isGetRateLimited('ch-a', 30_000)).toBe(true);
    expect(budget.isGetRateLimited('ch-a', 61_000)).toBe(false);
  });

  it('enforces the per-channel sliding window and recovers once timestamps expire', () => {
    const budget = new VersionedKeyFetchBudget();
    for (let i = 0; i < CHANNEL_VERSIONED_FETCH_LIMIT; i += 1) {
      expect(budget.tryConsumeVersionedFetch('ch-a', 1_000 + i)).toBe(true);
    }
    expect(budget.tryConsumeVersionedFetch('ch-a', 2_000)).toBe(false);
    expect(budget.tryConsumeVersionedFetch('ch-b', 2_000)).toBe(true);

    expect(budget.tryConsumeVersionedFetch('ch-a', 1_000 + VERSIONED_FETCH_WINDOW_MS + 1)).toBe(
      true
    );
  });

  it('enforces the global sliding window across many distinct channels', () => {
    const budget = new VersionedKeyFetchBudget();
    for (let i = 0; i < GLOBAL_VERSIONED_FETCH_LIMIT; i += 1) {
      expect(budget.tryConsumeVersionedFetch(`ch-${i}`, 1_000 + i)).toBe(true);
    }
    expect(budget.tryConsumeVersionedFetch('ch-overflow', 2_000)).toBe(false);
    expect(
      budget.tryConsumeVersionedFetch('ch-overflow', 1_000 + VERSIONED_FETCH_WINDOW_MS + 1)
    ).toBe(true);
  });

  it('bounds tracked rate-limit and fetch-window maps at MAX_TRACKED_CHANNELS', () => {
    const budget = new VersionedKeyFetchBudget();
    for (let i = 0; i < MAX_TRACKED_CHANNELS + 10; i += 1) {
      budget.recordGetRateLimit(`rl-${i}`, '60', 1_000);
      budget.tryConsumeVersionedFetch(`win-${i}`, 1_000 + i * 10_000);
    }
    expect(budget.isGetRateLimited('rl-0', 1_000)).toBe(false);
    expect(budget.isGetRateLimited(`rl-${MAX_TRACKED_CHANNELS + 9}`, 1_000)).toBe(true);
  });

  it('clears all lockouts and sliding-window state on reset()', () => {
    const budget = new VersionedKeyFetchBudget();
    budget.recordGetRateLimit('ch-a', '60', 1_000);
    budget.recordRewrapRateLimit('ch-a', '60', 1_000);
    for (let i = 0; i < CHANNEL_VERSIONED_FETCH_LIMIT; i += 1) {
      budget.tryConsumeVersionedFetch('ch-a', 1_000);
    }

    budget.reset();

    expect(budget.isGetRateLimited('ch-a', 1_000)).toBe(false);
    expect(budget.isRewrapRateLimited('ch-a', 1_000)).toBe(false);
    expect(budget.tryConsumeVersionedFetch('ch-a', 1_000)).toBe(true);
  });
});
