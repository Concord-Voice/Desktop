import { describe, it, expect, beforeEach } from 'vitest';
import { resetAllStores } from '../../helpers/store-helpers';
import { evaluateNsfwAccess, openNsfwSettings } from '@/renderer/hooks/ui/useCanAccessNsfw';
import { useSettingsOverlayStore } from '@/renderer/stores/ui/settingsOverlayStore';
import { useSettingsNavStore } from '@/renderer/stores/ui/settingsNavStore';

describe('evaluateNsfwAccess', () => {
  beforeEach(() => {
    resetAllStores();
  });

  it('returns loading when ageStatus is loading or privacyLoaded is false', () => {
    expect(evaluateNsfwAccess({ state: 'loading' }, true, true)).toEqual({
      canAccess: false,
      reason: 'loading',
    });
    expect(
      evaluateNsfwAccess({ state: 'verified', validAge: true, nsfwAuth: true }, false, true)
    ).toEqual({
      canAccess: false,
      reason: 'loading',
    });
  });

  it('returns unverified when ageStatus is unverified', () => {
    expect(evaluateNsfwAccess({ state: 'unverified' }, true, true)).toEqual({
      canAccess: false,
      reason: 'unverified',
    });
  });

  it('returns underage when validAge or nsfwAuth is false', () => {
    expect(
      evaluateNsfwAccess({ state: 'verified', validAge: false, nsfwAuth: false }, true, true)
    ).toEqual({
      canAccess: false,
      reason: 'underage',
    });
    expect(
      evaluateNsfwAccess({ state: 'verified', validAge: true, nsfwAuth: false }, true, true)
    ).toEqual({
      canAccess: false,
      reason: 'underage',
    });
  });

  it('returns opt_out when verified 18+ but nsfwAccessEnabled is false', () => {
    expect(
      evaluateNsfwAccess({ state: 'verified', validAge: true, nsfwAuth: true }, true, false)
    ).toEqual({
      canAccess: false,
      reason: 'opt_out',
    });
  });

  it('returns allowed only when verified 18+, privacyLoaded, and nsfwAccessEnabled', () => {
    expect(
      evaluateNsfwAccess({ state: 'verified', validAge: true, nsfwAuth: true }, true, true)
    ).toEqual({
      canAccess: true,
      reason: 'allowed',
    });
  });
});

describe('openNsfwSettings', () => {
  beforeEach(() => {
    resetAllStores();
  });

  it('opens app settings and requests focus on allow-nsfw-content for opt_out', () => {
    openNsfwSettings('opt_out');
    expect(useSettingsOverlayStore.getState().open).toBe('app');
    expect(useSettingsNavStore.getState().focusRequest).toEqual({
      section: 'account',
      controlId: 'allow-nsfw-content',
    });
  });

  it('opens app settings and requests focus on section-nsfw-content for unverified', () => {
    openNsfwSettings('unverified');
    expect(useSettingsOverlayStore.getState().open).toBe('app');
    expect(useSettingsNavStore.getState().focusRequest).toEqual({
      section: 'account',
      controlId: 'section-nsfw-content',
    });
  });
});
