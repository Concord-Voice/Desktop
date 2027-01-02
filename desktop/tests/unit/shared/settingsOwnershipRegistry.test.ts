import { describe, expect, it } from 'vitest';
import {
  COPY_EXCLUDED_CATEGORIES,
  SETTINGS_OWNERSHIP_REGISTRY,
  applyCopyResolutions,
  assertRegistryCompleteness,
  computePreferenceCopyPreview,
  mergeServicePreferences,
  validateClientGlobalPatch,
  DEFAULT_SERVICE_PREFERENCES_V1,
} from '../../../src/shared/settingsOwnershipRegistry';
import { DEFAULT_CLIENT_BEHAVIOR } from '../../../src/shared/clientBehavior';
import { DEFAULT_LINK_PREVIEW_POLICY } from '../../../src/shared/linkPreview';

describe('settingsOwnershipRegistry (Self-Hosted#113)', () => {
  it('classifies every live store field and forbids copying authoritative/global/privileged entries', () => {
    expect(() =>
      assertRegistryCompleteness({
        'settingsStore.appearance': [
          'theme',
          'colorScheme',
          'fontSize',
          'compactMode',
          'reduceAnimations',
          'uiScale',
          'highContrast',
          'customColors',
          'appFont',
          'dyslexicSupport',
          'gifPlayback',
          'fontMode',
          'fontHeadings',
          'fontNavigation',
          'fontMessages',
          'trayIconStyle',
          'backgroundAtmosphere',
        ],
        'settingsStore.clientBehavior': Object.keys(DEFAULT_CLIENT_BEHAVIOR),
        'linkPreviewStore.policy': Object.keys(DEFAULT_LINK_PREVIEW_POLICY),
        'privacyStore.settings': Object.keys(DEFAULT_SERVICE_PREFERENCES_V1.privacy),
        'richPresenceStore.settings': [
          ...Object.keys(DEFAULT_SERVICE_PREFERENCES_V1.presence),
          'customText',
          'customTextEmoji',
        ],
        audioSettingsStore: [
          'advancedMode',
          'noiseCancellation',
          'echoCancellation',
          'autoGainControl',
          'noiseGateMode',
          'noiseGateLevel',
          'musicMode',
          'frameSize',
          'silenceDetection',
          'stereoOverride',
          'inlineFec',
          'fecHeadroom',
          'opusNack',
          'adaptivePtime',
          'audioPriority',
          'inputVolume',
          'outputVolume',
          'perParticipantVolume',
          'previousParticipantVolume',
          'perScreenShareVolume',
          'quietBoost',
          'quietBoostThreshold',
          'networkType',
          'packetLossWarningThreshold',
        ],
        ttsSettingsStore: ['ttsEnabled', 'ttsSendEnabled', 'ttsVoice', 'ttsRate', 'ttsVolume'],
      })
    ).not.toThrow();

    expect(() =>
      assertRegistryCompleteness({ 'settingsStore.appearance': ['unclassifiedFutureField'] })
    ).toThrow(/Unclassified settings field/);

    const copyable = SETTINGS_OWNERSHIP_REGISTRY.filter((e) => e.copyEligible);
    expect(copyable.length).toBeGreaterThan(0);
    for (const item of copyable) {
      expect(item.scope).toBe('service-account');
      expect(item.privilegedEffect).toBe(false);
    }
    expect(COPY_EXCLUDED_CATEGORIES.length).toBeGreaterThanOrEqual(6);
  });

  it('rejects privileged, service-owned, and unknown fields in validateClientGlobalPatch', () => {
    expect(
      validateClientGlobalPatch({
        'settingsStore.appearance': { theme: 'dark', compactMode: true },
        ttsSettingsStore: { ttsRate: 1.2 },
      })
    ).toEqual({
      'settingsStore.appearance': { theme: 'dark', compactMode: true },
      ttsSettingsStore: { ttsRate: 1.2 },
    });

    // Privileged update/capture/security/vault fields must be rejected.
    expect(validateClientGlobalPatch({ appUpdateAuthority: { updateChannel: 'beta' } })).toBeNull();
    expect(
      validateClientGlobalPatch({ draftSettingsStore: { contentProtection: false } })
    ).toBeNull();
    expect(
      validateClientGlobalPatch({ connectionTrust: { connectionVaultDeviceMode: 'start_fresh' } })
    ).toBeNull();
    expect(
      validateClientGlobalPatch({ 'privacyStore.settings': { dmPrivacyLevel: 3 } })
    ).toBeNull();
    expect(
      validateClientGlobalPatch({ audioSettingsStore: { perParticipantVolume: {} } })
    ).toBeNull();
    expect(validateClientGlobalPatch('not-an-object')).toBeNull();
    // Unsafe / non-finite / oversized values must be rejected.
    expect(
      validateClientGlobalPatch({ audioSettingsStore: { inputVolume: Number.NaN } })
    ).toBeNull();
    expect(
      validateClientGlobalPatch({ 'settingsStore.appearance': { theme: 'x'.repeat(2049) } })
    ).toBeNull();
  });

  it('validates service preference patches and refuses silent coercion on incompatible copies', () => {
    const valid = mergeServicePreferences(DEFAULT_SERVICE_PREFERENCES_V1, {
      accountColorScheme: '{"scheme":"hacker"}',
      privacy: { searchableByEmail: true, nsfwAccessEnabled: true, dmPrivacyLevel: 1 },
      presence: { masterEnabled: false, serverVoiceTier: 0 },
      linkPreview: { mode: 'allow_exceptions', allowDomains: ['example.org'] },
    });
    expect(valid).not.toBeNull();
    expect(
      mergeServicePreferences(DEFAULT_SERVICE_PREFERENCES_V1, { unknownKey: true })
    ).toBeNull();
    expect(
      mergeServicePreferences(DEFAULT_SERVICE_PREFERENCES_V1, {
        privacy: { dmPrivacyLevel: 99 },
      })
    ).toBeNull();
    expect(
      mergeServicePreferences(DEFAULT_SERVICE_PREFERENCES_V1, {
        linkPreview: { allowDomains: ['bad domain with spaces', 'a..b.com'] },
      })
    ).toBeNull();

    const preview = computePreferenceCopyPreview(
      valid!,
      { emailPolicy: 'disabled', agePolicy: 'disabled' },
      'Concord Voice',
      'Self Host A'
    );
    expect(preview.direction).toBe('Concord Voice → Self Host A');
    expect(preview.incompatibleFields.map((f) => f.fieldPath).sort()).toEqual([
      'privacy.nsfwAccessEnabled',
      'privacy.searchableByEmail',
    ]);

    // Missing resolution fails closed.
    const unresolved = applyCopyResolutions(DEFAULT_SERVICE_PREFERENCES_V1, preview, {
      'privacy.searchableByEmail': 'use-default',
    });
    expect(unresolved.ok).toBe(false);

    // Explicit resolutions succeed cleanly without coercing silently.
    const resolved = applyCopyResolutions(DEFAULT_SERVICE_PREFERENCES_V1, preview, {
      'privacy.searchableByEmail': 'use-default',
      'privacy.nsfwAccessEnabled': 'skip',
    });
    expect(resolved.ok).toBe(true);
    if (resolved.ok) {
      expect(resolved.value.privacy.dmPrivacyLevel).toBe(1);
      expect(resolved.value.privacy.searchableByEmail).toBe(false);
      expect(resolved.value.privacy.nsfwAccessEnabled).toBe(false);
      expect(resolved.value.presence.masterEnabled).toBe(false);
      expect(resolved.value.linkPreview.allowDomains).toEqual(['example.org']);
    }
  });
});
