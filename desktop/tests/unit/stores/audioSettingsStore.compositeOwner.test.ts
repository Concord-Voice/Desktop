import { describe, expect, it } from 'vitest';
import {
  extractGlobalAudioPatch,
  readOwnerScopedVolume,
  volumeOwnerKey,
} from '../../../src/renderer/stores/audio/audioSettingsStore';
import { SAAS_SERVICE_ID, type ServiceId } from '../../../src/shared/connectionIdentity';

const HOST_A = 'selfhost-1111111111111111' as ServiceId;
const HOST_B = 'selfhost-2222222222222222' as ServiceId;

describe('audioSettingsStore composite-owner volume isolation (Self-Hosted#113)', () => {
  it('isolates colliding user IDs across CVNet, Service A, and Service B', () => {
    const saasKey = volumeOwnerKey(SAAS_SERVICE_ID, 'user-1');
    const hostAKey = volumeOwnerKey(HOST_A, 'user-1');
    const hostBKey = volumeOwnerKey(HOST_B, 'user-1');

    expect(new Set([saasKey, hostAKey, hostBKey]).size).toBe(3);

    const map: Record<string, number> = {
      'user-1': 50,
      [hostAKey]: 120,
      [hostBKey]: 30,
    };

    expect(readOwnerScopedVolume(map, SAAS_SERVICE_ID, 'user-1')).toBe(50);
    expect(readOwnerScopedVolume(map, HOST_A, 'user-1')).toBe(120);
    expect(readOwnerScopedVolume(map, HOST_B, 'user-1')).toBe(30);
    // Legacy bare key must never leak into self-hosted connections.
    expect(readOwnerScopedVolume({ 'user-1': 75 }, HOST_A, 'user-1')).toBeUndefined();
  });

  it('strips composite-owner volume maps from client-global audio patches', () => {
    const safe = extractGlobalAudioPatch({
      noiseCancellation: false,
      inputVolume: 110,
      perParticipantVolume: { 'user-1': 40 },
      previousParticipantVolume: { 'user-1': 100 },
      perScreenShareVolume: { 'user-1': 20 },
    });
    expect(safe).toEqual({ noiseCancellation: false, inputVolume: 110 });
  });
});
