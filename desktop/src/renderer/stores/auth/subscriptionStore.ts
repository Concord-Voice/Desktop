import { createStore } from '../../utils/runtime/createStore';
import { apiFetch, safeJson } from '../../services/system/apiClient';
import { EntitlementsChangedSchema, type EntitlementsChangedPayload } from '../../types/ws-events';
import {
  captureAuthLifecycle,
  isHydrationLifecycleCurrent,
  isSameAuthLifecycle,
  type AuthLifecycleSnapshot,
  type HydrationLifecycleGuard,
} from '../../services/system/postLoginHydrationLifecycle';
import { useAuthStore } from './authStore';

// The store holds the entitlement capability set. The wire type (validated at
// the WS dispatch boundary) IS the store type — no transform needed.
export type Entitlement = EntitlementsChangedPayload;

/**
 * Conservative client-side free floor. This is NOT the source of truth — the
 * server's entitlements.For("free") is. It exists only so the store has a valid
 * least-privilege default before the first successful hydrate and after a failed
 * one. Because free is the FLOOR, drift here can never escalate to premium:
 * premium is only ever reached via a successful server fetch/push.
 * Mirrors services/control-plane/internal/entitlements/entitlements.go freeEntitlement.
 */
export const FREE_ENTITLEMENT: Entitlement = {
  tier: 'free',
  allowedAudioTiers: ['minimum', 'low', 'moderate', 'standard'],
  minPtimeMs: 20,
  allowMusicMode: false,
  maxAudioLastN: 8,
  // Split video axes (#1602). Free floor: stream 1080p30/≤5M, camera 720p60/≤2.5M.
  // streamMaxPixelRate (#2163) tiers stream fps: 1080p30 & 720p60 admit, 1080p60 rejected.
  streamMaxHeight: 1080,
  streamMaxFps: 60,
  streamMaxPixelRate: 62208000, // = 1920*1080*30 (1080p30); mirrors Go free floor
  streamMaxBitrate: 5000000,
  cameraMaxHeight: 720,
  cameraMaxFps: 60,
  cameraMaxBitrate: 2500000,
  maxManualBitrateBps: 5000000,
  maxWebcamPublishers: 8,
  maxScreensharePublishers: 8, // raised 1→8 for competitive parity — mirrors the Go free floor
  maxMessageChars: 5120,
  maxAttachmentBytes: 33554432, // 32 MiB — matches Go free floor (entitlements.go, post-#1522)
  maxAvatarBytes: 5242880,
  maxBannerBytes: 5242880,
  allowAnimatedProfile: false,
  usernameChangeIntervalMonths: 6,
};

const ENTITLEMENT_FRESH_MS = 10_000;

interface HydrateGuardEntry {
  guard: HydrationLifecycleGuard;
  detach: () => void;
}

interface HydrateLifecycle {
  generation: number;
  requestSeq: number;
  authSnapshot: AuthLifecycleSnapshot;
  controller: AbortController;
  promise: Promise<void> | null;
  unguardedWaiters: number;
  activeGuards: Set<HydrateGuardEntry>;
  unsubscribeAuth: () => void;
}

let hydrationGeneration = 0;
let hydrateRequestSeq = 0;
let activeHydrate: HydrateLifecycle | null = null;
let lastHydrated: { fetchedAt: number; authGeneration: number } | null = null;

function detachHydrateGuards(lifecycle: HydrateLifecycle): void {
  for (const entry of lifecycle.activeGuards) {
    entry.detach();
  }
  lifecycle.activeGuards.clear();
}

function cancelActiveHydrate(): void {
  const lifecycle = activeHydrate;
  if (lifecycle === null) return;
  activeHydrate = null;
  lifecycle.unsubscribeAuth();
  detachHydrateGuards(lifecycle);
  lifecycle.controller.abort();
}

function attachHydrateWaiter(lifecycle: HydrateLifecycle, guard?: HydrationLifecycleGuard): void {
  if (guard === undefined) {
    lifecycle.unguardedWaiters += 1;
    return;
  }
  const entry: HydrateGuardEntry = {
    guard,
    detach: () => undefined,
  };
  const onAbort = (): void => {
    lifecycle.activeGuards.delete(entry);
    entry.detach();
    if (
      activeHydrate === lifecycle &&
      lifecycle.unguardedWaiters === 0 &&
      lifecycle.activeGuards.size === 0
    ) {
      cancelActiveHydrate();
    }
  };
  entry.detach = () => guard.signal.removeEventListener('abort', onAbort);
  guard.signal.addEventListener('abort', onAbort, { once: true });
  lifecycle.activeGuards.add(entry);
}

function beginHydrateFetch(guard?: HydrationLifecycleGuard): HydrateLifecycle {
  cancelActiveHydrate();
  hydrateRequestSeq += 1;
  const authSnapshot = captureAuthLifecycle();
  const lifecycle: HydrateLifecycle = {
    generation: hydrationGeneration,
    requestSeq: hydrateRequestSeq,
    authSnapshot,
    controller: new AbortController(),
    promise: null,
    unguardedWaiters: 0,
    activeGuards: new Set(),
    unsubscribeAuth: () => undefined,
  };
  activeHydrate = lifecycle;
  lifecycle.unsubscribeAuth = useAuthStore.subscribe((auth) => {
    if (activeHydrate !== lifecycle) return;
    if (auth.accessToken === null || auth.authGeneration !== authSnapshot.authGeneration) {
      lastHydrated = null;
      cancelActiveHydrate();
    }
  });
  attachHydrateWaiter(lifecycle, guard);
  return lifecycle;
}

function isHydrateCurrent(lifecycle: HydrateLifecycle): boolean {
  if (activeHydrate !== lifecycle || lifecycle.controller.signal.aborted) return false;
  if (lifecycle.generation !== hydrationGeneration || lifecycle.requestSeq !== hydrateRequestSeq)
    return false;
  if (!isSameAuthLifecycle(lifecycle.authSnapshot)) return false;
  return (
    lifecycle.unguardedWaiters > 0 ||
    Array.from(lifecycle.activeGuards).some((entry) => isHydrationLifecycleCurrent(entry.guard))
  );
}

function finishHydrateFetch(lifecycle: HydrateLifecycle): void {
  if (activeHydrate !== lifecycle) return;
  activeHydrate = null;
  lifecycle.unsubscribeAuth();
  detachHydrateGuards(lifecycle);
}

function canReuseFreshEntitlement(
  hydrated: boolean,
  degraded: boolean,
  authGeneration: number
): boolean {
  return (
    hydrated &&
    !degraded &&
    lastHydrated !== null &&
    lastHydrated.authGeneration === authGeneration &&
    Date.now() - lastHydrated.fetchedAt < ENTITLEMENT_FRESH_MS
  );
}

function canJoinActiveHydrate(lifecycle: HydrateLifecycle | null): lifecycle is HydrateLifecycle {
  return (
    lifecycle !== null &&
    lifecycle.promise !== null &&
    !lifecycle.controller.signal.aborted &&
    lifecycle.generation === hydrationGeneration &&
    isSameAuthLifecycle(lifecycle.authSnapshot)
  );
}

interface SubscriptionState {
  entitlement: Entitlement;
  // true when the last hydrate failed. On a FIRST-LOAD failure the entitlement is the
  // free floor; on a RECONNECT failure the last-known-good entitlement is preserved (#2172).
  degraded: boolean;
  /**
   * True once an AUTHORITATIVE entitlement has been received — a successful
   * `hydrate()` or an `entitlements_changed` WS push via `setEntitlement`. It is
   * NOT set by a failed hydrate (which only flips `degraded`). Consumers that
   * take a DESTRUCTIVE action on `tier` (e.g. the launch-reset free-tier clamp,
   * #1301) MUST gate on `hydrated && !degraded` — otherwise they act on the
   * pre-hydrate FREE default and silently wipe a premium user's settings.
   */
  hydrated: boolean;
  setEntitlement: (e: Entitlement) => void;
  hydrate: (
    guard?: HydrationLifecycleGuard,
    options?: { force?: boolean; allowFreshCache?: boolean }
  ) => Promise<void>;
  /**
   * Reset to the least-privilege free floor. Called on logout / account-switch
   * (resetService.gracefulReset) so a prior user's premium capability set can
   * never leak into the next session's in-memory store ("no ghost profiles").
   */
  reset: () => void;
}

export const useSubscriptionStore = createStore<SubscriptionState>()((set, get) => ({
  entitlement: FREE_ENTITLEMENT,
  degraded: false,
  hydrated: false,
  setEntitlement: (e) => {
    lastHydrated = {
      fetchedAt: Date.now(),
      authGeneration: captureAuthLifecycle().authGeneration,
    };
    set({ entitlement: e, degraded: false, hydrated: true });
  },
  hydrate: async (guard, options) => {
    if (!isHydrationLifecycleCurrent(guard)) return;
    const force = options?.force === true;
    const allowFreshCache = options?.allowFreshCache === true;
    const authSnapshot = captureAuthLifecycle();
    if (
      !force &&
      allowFreshCache &&
      canReuseFreshEntitlement(get().hydrated, get().degraded, authSnapshot.authGeneration)
    ) {
      return;
    }
    if (!force && canJoinActiveHydrate(activeHydrate)) {
      attachHydrateWaiter(activeHydrate, guard);
      await activeHydrate.promise;
      return;
    }

    const lifecycle = beginHydrateFetch(guard);
    const requestPromise = (async () => {
      try {
        const res = await apiFetch('/api/v1/entitlements', { signal: lifecycle.controller.signal });
        if (!isHydrateCurrent(lifecycle)) return;
        if (!res.ok) throw new Error(`entitlements fetch ${res.status}`);
        const raw = await safeJson<unknown>(res);
        if (!isHydrateCurrent(lifecycle)) return;
        // Runtime-validate against the SAME zod schema the WS push is checked
        // with (safeJson only checks Content-Type + casts — no runtime check).
        // A drifted/partial 200 (missing fields, wrong types, proxy-injected
        // HTML that still parses as JSON) thus fails closed to the free floor via
        // the catch below, rather than being stored as authoritative with
        // undefined fields. Keeps the fetch path symmetric with the
        // entitlements_changed dispatch boundary (#1297 / Gitar review).
        const dto = EntitlementsChangedSchema.shape.data.parse(raw);
        if (!isHydrateCurrent(lifecycle)) return;
        lastHydrated = {
          fetchedAt: Date.now(),
          authGeneration: lifecycle.authSnapshot.authGeneration,
        };
        set({ entitlement: dto, degraded: false, hydrated: true });
      } catch {
        if (!isHydrateCurrent(lifecycle)) return;
        lastHydrated = null;
        // Distinguish a FIRST-LOAD failure from a RECONNECT failure (#2172):
        //  - First load (`!hydrated`, never authoritatively hydrated): fail CLOSED to
        //    the free floor. Premium is only ever reached via a successful server
        //    fetch/push, so a user who never authenticated as premium can NEVER obtain
        //    it via a degraded state — the monetization invariant.
        //  - Reconnect (`hydrated`, a prior authoritative hydrate succeeded): PRESERVE
        //    the last-known-good entitlement and only flip `degraded`. A premium user's
        //    screen share / features are not clamped to free by a transient network blip.
        //    (A genuine downgrade arrives via a SUCCESSFUL fetch/push, not a failure, so
        //    the only residue is a just-expired user holding stale premium across sustained
        //    fetch failures — bounded, self-limiting, and moot for anything server-gated.)
        // `hydrated` is left untouched either way: on reconnect it stays true (still
        // authoritative), on first load it stays false (destructive tier-gated consumers
        // keep waiting — the #1301 data-loss guard).
        set((s) =>
          s.hydrated ? { degraded: true } : { entitlement: FREE_ENTITLEMENT, degraded: true }
        );
      } finally {
        finishHydrateFetch(lifecycle);
      }
    })();

    lifecycle.promise = requestPromise;
    await requestPromise;
  },
  // Account-switch resets to un-hydrated free so the next user's launch-reset
  // waits for THEIR authoritative entitlement rather than acting on the prior
  // session's (or the default) state.
  reset: () => {
    hydrationGeneration += 1;
    cancelActiveHydrate();
    lastHydrated = null;
    set({ entitlement: FREE_ENTITLEMENT, degraded: false, hydrated: false });
  },
}));
