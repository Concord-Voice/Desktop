import { describe, it, expect, beforeEach } from 'vitest';
import { useAccountRecoveryStore } from '@/renderer/stores/auth/accountRecoveryStore';

describe('accountRecoveryStore', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    useAccountRecoveryStore.getState().clearRecoveryState();
  });

  it('starts in a cleared, non-persisted state', () => {
    const state = useAccountRecoveryStore.getState();
    expect(state.inRecovery).toBe(false);
    expect(state.cooldownUntil).toBeNull();
    expect(state.detectedOrigin).toBeNull();
    expect('persist' in useAccountRecoveryStore).toBe(false);
  });

  it('marks in recovery with normalized HTTP(S) origin and does not persist to storage', () => {
    useAccountRecoveryStore.getState().markInRecovery('https://voice.example.com/api/v1');

    const state = useAccountRecoveryStore.getState();
    expect(state.inRecovery).toBe(true);
    expect(state.detectedOrigin).toBe('https://voice.example.com');
    expect(localStorage).toHaveLength(0);
    expect(sessionStorage).toHaveLength(0);
  });

  it('sets detectedOrigin to null when markInRecovery receives an invalid or non-HTTP(S) URL', () => {
    useAccountRecoveryStore.getState().markInRecovery('ftp://invalid.example');
    expect(useAccountRecoveryStore.getState().inRecovery).toBe(true);
    expect(useAccountRecoveryStore.getState().detectedOrigin).toBeNull();

    useAccountRecoveryStore.getState().markInRecovery('not-a-url');
    expect(useAccountRecoveryStore.getState().inRecovery).toBe(true);
    expect(useAccountRecoveryStore.getState().detectedOrigin).toBeNull();
  });

  it('sets post-recovery cooldown and clears all recovery state', () => {
    const store = useAccountRecoveryStore.getState();
    store.markInRecovery('https://voice.example.com');
    store.setPostRecoveryCooldown('2027-01-05T00:00:00Z');

    expect(useAccountRecoveryStore.getState().inRecovery).toBe(true);
    expect(useAccountRecoveryStore.getState().cooldownUntil).toBe('2027-01-05T00:00:00Z');
    expect(useAccountRecoveryStore.getState().detectedOrigin).toBe('https://voice.example.com');

    store.clearRecoveryState();
    expect(useAccountRecoveryStore.getState().inRecovery).toBe(false);
    expect(useAccountRecoveryStore.getState().cooldownUntil).toBeNull();
    expect(useAccountRecoveryStore.getState().detectedOrigin).toBeNull();
    expect(localStorage).toHaveLength(0);
    expect(sessionStorage).toHaveLength(0);
  });
});
