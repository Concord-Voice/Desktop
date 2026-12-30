import { describe, it, expect } from 'vitest';
import {
  CONNECTION_PERSISTENCE_LABEL,
  CONNECTION_STATUS_COPY,
  deriveConnectionStatus,
  type ConnectionReachabilitySnapshot,
} from '@/shared/connectionCatalog';

const baseEntry = {
  isLive: false,
  hasActiveSession: false,
  pendingE2EEUnlock: false,
  authRequired: false,
  reachability: null as ConnectionReachabilitySnapshot | null,
};

describe('connectionCatalog (Desktop#88)', () => {
  it('derives all 7 states with strict precedence', () => {
    expect(deriveConnectionStatus(baseEntry, false)).toBe('not-checked');

    expect(
      deriveConnectionStatus(
        {
          ...baseEntry,
          reachability: {
            status: 'reachable',
            checkedAt: '2026-12-29T00:00:00.000Z',
            nextAllowedAt: 0,
          },
        },
        false
      )
    ).toBe('reachable');

    expect(
      deriveConnectionStatus(
        {
          ...baseEntry,
          isLive: true,
          hasActiveSession: true,
          reachability: {
            status: 'reachable',
            checkedAt: '2026-12-29T00:00:00.000Z',
            nextAllowedAt: 0,
          },
        },
        false
      )
    ).toBe('connected');

    expect(
      deriveConnectionStatus(
        {
          ...baseEntry,
          isLive: true,
          hasActiveSession: true,
          pendingE2EEUnlock: true,
        },
        false
      )
    ).toBe('auth-needed');

    expect(
      deriveConnectionStatus(
        {
          ...baseEntry,
          isLive: true,
          hasActiveSession: true,
          authRequired: true,
        },
        false
      )
    ).toBe('auth-needed');

    expect(
      deriveConnectionStatus(
        {
          ...baseEntry,
          isLive: true,
          hasActiveSession: true,
          reachability: {
            status: 'offline',
            checkedAt: '2026-12-29T00:00:00.000Z',
            nextAllowedAt: 0,
          },
        },
        false
      )
    ).toBe('offline');

    expect(
      deriveConnectionStatus(
        {
          ...baseEntry,
          isLive: true,
          hasActiveSession: true,
          pendingE2EEUnlock: true,
          reachability: {
            status: 'incompatible',
            checkedAt: '2026-12-29T00:00:00.000Z',
            nextAllowedAt: 0,
            reasons: ['server_too_old'],
          },
        },
        false
      )
    ).toBe('incompatible');

    expect(
      deriveConnectionStatus(
        {
          ...baseEntry,
          reachability: {
            status: 'incompatible',
            checkedAt: '2026-12-29T00:00:00.000Z',
            nextAllowedAt: 0,
          },
        },
        true
      )
    ).toBe('checking');
  });

  it('keeps reachable copy honest about not verifying sign-in or media health', () => {
    expect(CONNECTION_STATUS_COPY.reachable.detail).toMatch(/unauthenticated/i);
    expect(CONNECTION_STATUS_COPY.reachable.detail).toMatch(
      /does not verify sign-in or voice\/media/i
    );
    expect(CONNECTION_STATUS_COPY.connected.detail).toMatch(
      /does not verify voice or media health/i
    );
    expect(Object.keys(CONNECTION_PERSISTENCE_LABEL)).toEqual([
      'remembered',
      'session-only',
      'signed-out',
    ]);
  });
});
