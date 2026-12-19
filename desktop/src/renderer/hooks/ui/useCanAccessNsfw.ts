import { useAgeStatusStore, type AgeStatus } from '../../stores/auth/ageStatusStore';
import { usePrivacyStore } from '../../stores/ui/privacyStore';
import { useSettingsOverlayStore } from '../../stores/ui/settingsOverlayStore';
import { useSettingsNavStore } from '../../stores/ui/settingsNavStore';

export type NsfwAccessReason = 'loading' | 'unverified' | 'underage' | 'opt_out' | 'allowed';

export interface NsfwAccessDecision {
  canAccess: boolean;
  reason: NsfwAccessReason;
}

/**
 * Pure fail-closed evaluator combining durable 18+ age verification with
 * server-synced privacy_settings.nsfw_access_enabled.
 */
export function evaluateNsfwAccess(
  ageStatus: AgeStatus,
  privacyLoaded: boolean,
  nsfwAccessEnabled: boolean
): NsfwAccessDecision {
  if (ageStatus.state === 'loading' || !privacyLoaded) {
    return { canAccess: false, reason: 'loading' };
  }
  if (ageStatus.state !== 'verified') {
    return { canAccess: false, reason: 'unverified' };
  }
  if (!ageStatus.validAge || !ageStatus.nsfwAuth) {
    return { canAccess: false, reason: 'underage' };
  }
  if (!nsfwAccessEnabled) {
    return { canAccess: false, reason: 'opt_out' };
  }
  return { canAccess: true, reason: 'allowed' };
}

export function useCanAccessNsfw(): NsfwAccessDecision {
  const ageStatus = useAgeStatusStore((s) => s.status);
  const privacyLoaded = usePrivacyStore((s) => s.loaded);
  const nsfwAccessEnabled = usePrivacyStore((s) => s.settings.nsfwAccessEnabled);
  return evaluateNsfwAccess(ageStatus, privacyLoaded, nsfwAccessEnabled);
}

export function getCanAccessNsfw(): NsfwAccessDecision {
  const { status } = useAgeStatusStore.getState();
  const { loaded, settings } = usePrivacyStore.getState();
  return evaluateNsfwAccess(status, loaded, settings.nsfwAccessEnabled);
}

export function openNsfwSettings(reason: NsfwAccessReason): void {
  useSettingsNavStore
    .getState()
    .requestFocus('account', reason === 'opt_out' ? 'allow-nsfw-content' : 'section-nsfw-content');
  useSettingsOverlayStore.getState().openSettings('app');
}
