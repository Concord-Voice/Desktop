import { describe, expect, it } from 'vitest';
import {
  SERVER_TIER_ENTITLEMENTS,
  serverEntitlementsFor,
  serverTierById,
  serverVideoFloorForTier,
} from '@/renderer/utils/policy/serverEntitlements';

describe('serverEntitlementsFor', () => {
  it('mirrors the Go ladder values (server_entitlements.go is source of truth)', () => {
    expect(SERVER_TIER_ENTITLEMENTS.groundspeed).toEqual({
      maxCustomEmoji: 100,
      maxStickers: 10,
      maxSoundboards: 15, // founder entitlement matrix baseline; public page omits the line item
      maxUploadBytes: 33_554_432,
      allowAnimatedBanner: false, // animated GIF server banner is Mach 1+ (#1302)
      allowAnimatedIcon: false, // animated GIF server icon is Mach 1+
      allowServerTag: false,
      allowVanityInvite: false,
      videoFloor: null,
    });
    expect(SERVER_TIER_ENTITLEMENTS.mach1).toEqual({
      maxCustomEmoji: 250,
      maxStickers: 75,
      maxSoundboards: 30,
      maxUploadBytes: 268_435_456,
      allowAnimatedBanner: true,
      allowAnimatedIcon: true,
      allowServerTag: false,
      allowVanityInvite: false,
      videoFloor: { height: 1080, fps: 60 },
    });
    expect(SERVER_TIER_ENTITLEMENTS.mach2).toEqual({
      maxCustomEmoji: 350,
      maxStickers: 100,
      maxSoundboards: 40,
      maxUploadBytes: 536_870_912,
      allowAnimatedBanner: true,
      allowAnimatedIcon: true,
      allowServerTag: true,
      allowVanityInvite: true,
      videoFloor: { height: 1440, fps: 60 },
    });
    expect(SERVER_TIER_ENTITLEMENTS.mach3).toEqual({
      maxCustomEmoji: 500,
      maxStickers: 150,
      maxSoundboards: 55,
      maxUploadBytes: 1_073_741_824,
      allowAnimatedBanner: true,
      allowAnimatedIcon: true,
      allowServerTag: true,
      allowVanityInvite: true,
      videoFloor: { height: 2160, fps: 60 },
    });
    expect(SERVER_TIER_ENTITLEMENTS.selfhost).toEqual({
      maxCustomEmoji: -1,
      maxStickers: -1,
      maxSoundboards: -1,
      maxUploadBytes: -1,
      allowAnimatedBanner: true,
      allowAnimatedIcon: true,
      allowServerTag: true,
      allowVanityInvite: true,
      videoFloor: { height: 2160, fps: 60 },
    });
  });

  it('fails closed to groundspeed for unknown/absent tiers', () => {
    expect(serverEntitlementsFor(undefined)).toEqual(SERVER_TIER_ENTITLEMENTS.groundspeed);
    expect(serverEntitlementsFor('mach')).toEqual(SERVER_TIER_ENTITLEMENTS.groundspeed); // retired binary string
    expect(serverEntitlementsFor('MACH2')).toEqual(SERVER_TIER_ENTITLEMENTS.groundspeed);
  });

  it('serverVideoFloorForTier returns Mach floors and fails closed to undefined', () => {
    expect(serverVideoFloorForTier('groundspeed')).toBeUndefined();
    expect(serverVideoFloorForTier(undefined)).toBeUndefined();
    expect(serverVideoFloorForTier('mach')).toBeUndefined();
    expect(serverVideoFloorForTier('MACH1')).toBeUndefined();
    expect(serverVideoFloorForTier('mach1')).toEqual({ height: 1080, fps: 60 });
    expect(serverVideoFloorForTier('mach2')).toEqual({ height: 1440, fps: 60 });
    expect(serverVideoFloorForTier('mach3')).toEqual({ height: 2160, fps: 60 });
    expect(serverVideoFloorForTier('selfhost')).toEqual({ height: 2160, fps: 60 });
  });

  it('serverTierById resolves a matching server tier and returns undefined when absent', () => {
    const servers = [
      { id: 'srv-1', server_tier: 'mach1' },
      { id: 'srv-2', server_tier: undefined },
    ];
    expect(serverTierById(servers, 'srv-1')).toBe('mach1');
    expect(serverTierById(servers, 'srv-2')).toBeUndefined();
    expect(serverTierById(servers, 'missing')).toBeUndefined();
    expect(serverTierById(servers, null)).toBeUndefined();
    expect(serverTierById(servers, undefined)).toBeUndefined();
  });

  it('rows and nested videoFloor objects are frozen — accidental mutation throws', () => {
    expect(Object.isFrozen(SERVER_TIER_ENTITLEMENTS)).toBe(true);
    for (const tier of Object.keys(SERVER_TIER_ENTITLEMENTS)) {
      expect(Object.isFrozen(SERVER_TIER_ENTITLEMENTS[tier])).toBe(true);
      if (SERVER_TIER_ENTITLEMENTS[tier].videoFloor) {
        expect(Object.isFrozen(SERVER_TIER_ENTITLEMENTS[tier].videoFloor)).toBe(true);
      }
    }
    expect(() => {
      (serverEntitlementsFor('mach1') as { maxCustomEmoji: number }).maxCustomEmoji = 9999;
    }).toThrow(TypeError);
    expect(() => {
      (serverEntitlementsFor('mach1').videoFloor as { height: number }).height = 9999;
    }).toThrow(TypeError);
    expect(SERVER_TIER_ENTITLEMENTS.mach1.maxCustomEmoji).toBe(250);
    expect(SERVER_TIER_ENTITLEMENTS.mach1.videoFloor?.height).toBe(1080);
  });
});
