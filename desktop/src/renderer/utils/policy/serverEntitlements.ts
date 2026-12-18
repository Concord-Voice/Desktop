// Client mirror of the server-axis entitlement ladder. SOURCE OF TRUTH:
// services/control-plane/internal/entitlements/server_entitlements.go
// (ADR-0028; founder entitlement matrix docs/design/entitlements/
// entitlement-matrix.md, 2026-06-18). Values are public marketing numbers,
// mirrored for lock-affordance UX and client upload shaping (allowAnimatedBanner
// decides whether ImageCropEditor sends a GIF whole) — the control-plane is authoritative
// and hard-enforces at the (future) create boundaries.
// -1 = unlimited (selfhost). Same mirror-comment discipline as
// AUDIO_QUALITY_TIERS in stores/voice/voiceStore.ts.
//
// Rows are deep-frozen: unlike Go's ForServer (which returns a value copy),
// serverEntitlementsFor hands back the shared row object — freezing makes an
// accidental consumer mutation throw (strict mode) instead of silently
// corrupting every reader.

/** Server-granted screen-share video floor (minimum resolution height & fps). */
export interface ServerVideoFloor {
  readonly height: number;
  readonly fps: number;
}

export interface ServerTierEntitlements {
  readonly maxCustomEmoji: number; // includes animated at every tier
  readonly maxStickers: number;
  readonly maxSoundboards: number;
  readonly maxUploadBytes: number; // per-file, server-wide
  readonly allowAnimatedBanner: boolean; // animated GIF server BANNER, Mach 1+ (#1302)
  readonly allowAnimatedIcon: boolean; // animated GIF server ICON, Mach 1+
  readonly allowServerTag: boolean; // customizable server tag + opt-in user badge, Mach 2+ (#2477)
  readonly allowVanityInvite: boolean; // custom vanity invite link slug, Mach 2+
  readonly videoFloor: ServerVideoFloor | null; // server-wide screen-share floor (Desktop #54)
}

export const SERVER_TIER_ENTITLEMENTS: Record<string, ServerTierEntitlements> = Object.freeze({
  groundspeed: Object.freeze({
    maxCustomEmoji: 100,
    maxStickers: 10,
    maxSoundboards: 15,
    maxUploadBytes: 33_554_432,
    allowAnimatedBanner: false,
    allowAnimatedIcon: false,
    allowServerTag: false,
    allowVanityInvite: false,
    videoFloor: null,
  }),
  mach1: Object.freeze({
    maxCustomEmoji: 250,
    maxStickers: 75,
    maxSoundboards: 30,
    maxUploadBytes: 268_435_456,
    allowAnimatedBanner: true,
    allowAnimatedIcon: true,
    allowServerTag: false,
    allowVanityInvite: false,
    videoFloor: Object.freeze({ height: 1080, fps: 60 }),
  }),
  mach2: Object.freeze({
    maxCustomEmoji: 350,
    maxStickers: 100,
    maxSoundboards: 40,
    maxUploadBytes: 536_870_912,
    allowAnimatedBanner: true,
    allowAnimatedIcon: true,
    allowServerTag: true,
    allowVanityInvite: true,
    videoFloor: Object.freeze({ height: 1440, fps: 60 }),
  }),
  mach3: Object.freeze({
    maxCustomEmoji: 500,
    maxStickers: 150,
    maxSoundboards: 55,
    maxUploadBytes: 1_073_741_824,
    allowAnimatedBanner: true,
    allowAnimatedIcon: true,
    allowServerTag: true,
    allowVanityInvite: true,
    videoFloor: Object.freeze({ height: 2160, fps: 60 }),
  }),
  selfhost: Object.freeze({
    maxCustomEmoji: -1,
    maxStickers: -1,
    maxSoundboards: -1,
    maxUploadBytes: -1,
    allowAnimatedBanner: true,
    allowAnimatedIcon: true,
    allowServerTag: true,
    allowVanityInvite: true,
    videoFloor: Object.freeze({ height: 2160, fps: 60 }),
  }),
});

/** Fail-closed accessor: unknown/absent/retired tiers resolve to groundspeed. */
export function serverEntitlementsFor(tier?: string): ServerTierEntitlements {
  if (tier && Object.hasOwn(SERVER_TIER_ENTITLEMENTS, tier)) {
    return SERVER_TIER_ENTITLEMENTS[tier];
  }
  return SERVER_TIER_ENTITLEMENTS.groundspeed;
}

/** Fail-closed server video floor accessor: groundspeed/unknown/absent tiers return undefined. */
export function serverVideoFloorForTier(tier?: string): ServerVideoFloor | undefined {
  return serverEntitlementsFor(tier).videoFloor ?? undefined;
}

/** Pure server-tier lookup by server ID for Zustand selectors and imperative callers. */
export function serverTierById(
  servers: readonly { id: string; server_tier?: string }[],
  serverId: string | null | undefined
): string | undefined {
  if (!serverId) return undefined;
  return servers.find((srv) => srv.id === serverId)?.server_tier;
}
