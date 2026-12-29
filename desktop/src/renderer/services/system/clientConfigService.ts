/**
 * Client Config Polling Service — fetches server-pushed configuration
 * (feature flags, min version, TURN/media-plane URLs) on a periodic interval.
 *
 * The endpoint GET /api/v1/client/config is public (pre-auth), and we poll
 * from the App root so minVersion enforcement works regardless of auth state.
 */

import { z } from 'zod';
import { clientConfigPath, SPA_DISCOVERY_CHANNEL } from '../../../shared/clientConfigDiscovery';
import { SAAS_SERVICE_ID } from '../../../shared/connectionIdentity';
import {
  parseServiceDescriptor,
  SUPPORTED_PROTOCOL_VERSION,
} from '../../../shared/serviceDescriptor';
import type { UpdateChannel } from '../../../shared/updateChannel';
import { apiFetch } from './apiClient';
import { bootConnection } from './bootConnection';
import {
  useClientConfigStore,
  mfaEnforcementCapabilityOf,
  ServerCapabilitiesSchema,
  type ServerCapabilities,
} from '../../stores/ui/clientConfigStore';
import { useVoiceStore } from '../../stores/voice/voiceStore';

const POLL_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes
const STARTUP_DELAY_MS = 2_000; // 2s after mount — let auth + profile settle first
const SPA_CHECK_MIN_INTERVAL_MS = 60_000;

const ServerConfigSchema = z.object({
  minVersion: z.string(),
  featureFlags: z.object({ gifsEnabled: z.boolean().optional() }),
  mediaPlaneUrl: z.string(),
  turn: z.object({ host: z.string().optional(), realm: z.string().optional() }),
  spaUrl: z.string().optional(),
  spaIpcContract: z.number().int().nonnegative().optional(),
});

export class ClientConfigService {
  // Captured once: changing binary update preferences must not switch a live renderer.
  constructor(private readonly discoveryChannel: UpdateChannel = SPA_DISCOVERY_CHANNEL) {}

  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private startupTimer: ReturnType<typeof setTimeout> | null = null;
  private configAbortController: AbortController | null = null;
  private capabilityAbortController: AbortController | null = null;
  private descriptorAbortController: AbortController | null = null;
  private descriptorCapabilitiesGeneration = -1;
  private runtimeServerGeneration = 0;
  private spaCheckPromise: Promise<boolean> | null = null;
  private lastSpaCheckAt = Number.NEGATIVE_INFINITY;
  private deferredSpaReload = false;
  private readonly focusListener = () => {
    void this.checkAndApplySpaUpdate();
  };
  private readonly visibilityListener = () => {
    if (globalThis.document?.visibilityState === 'visible') {
      void this.checkAndApplySpaUpdate();
    }
  };

  private shouldDeferSpaReload(): boolean {
    const voice = useVoiceStore.getState();
    return (
      voice.connectionState === 'connecting' ||
      voice.connectionState === 'connected' ||
      voice.connectionState === 'reconnecting' ||
      voice.isScreenSharing ||
      voice.callState.kind !== 'idle'
    );
  }

  private checkAndApplySpaUpdate(): Promise<boolean> {
    if (this.discoveryChannel === 'pilot') return Promise.resolve(false);
    const boot = bootConnection();
    if (boot.mode === 'connection' && boot.identity.serviceId !== SAAS_SERVICE_ID) {
      return Promise.resolve(false);
    }
    const spaUpdate = globalThis.electron?.spaUpdate;
    if (!spaUpdate) return Promise.resolve(false);

    const now = Date.now();
    if (this.spaCheckPromise) return this.spaCheckPromise;
    if (!this.deferredSpaReload && now - this.lastSpaCheckAt < SPA_CHECK_MIN_INTERVAL_MS) {
      return Promise.resolve(false);
    }

    this.lastSpaCheckAt = now;
    this.spaCheckPromise = (async () => {
      try {
        const status = await spaUpdate.checkForUpdate();
        const shouldApply =
          status.remoteAvailable &&
          (status.currentMode === 'bundled' ||
            status.newerBytesAvailable === true ||
            (this.deferredSpaReload && status.newerBytesAvailable !== false));

        if (!shouldApply) {
          // Clear a pending deferred-reload intent when the server confirms no
          // newer bytes, OR when remote is unavailable. Otherwise the intent
          // sticks true and keeps bypassing the rate limit on every
          // focus/visibility/poll until an exact `false` arrives — a genuinely
          // newer bundle still re-triggers via newerBytesAvailable === true on
          // the next successful check regardless of this flag.
          if (status.newerBytesAvailable === false || !status.remoteAvailable) {
            this.deferredSpaReload = false;
          }
          return false;
        }

        if (this.shouldDeferSpaReload()) {
          this.deferredSpaReload = true;
          console.debug('[ClientConfig] SPA update deferred');
          return false;
        }

        this.deferredSpaReload = false;
        console.debug('[ClientConfig] SPA update applying');
        await spaUpdate.reloadLatest();
        return true;
      } catch (err) {
        console.warn(
          '[ClientConfig] SPA update check failed:',
          err instanceof Error ? err.message : 'unknown'
        );
        return false;
      } finally {
        this.spaCheckPromise = null;
      }
    })();

    return this.spaCheckPromise;
  }

  /** Fetch config, capabilities, and service descriptor independently. */
  async fetch(): Promise<void> {
    const configFetch = this.fetchClientConfig();
    const capabilityFetch = this.refreshServerCapabilities();
    const descriptorFetch = this.refreshServiceDescriptor();
    await Promise.all([configFetch, capabilityFetch, descriptorFetch]);
  }

  async refreshServiceDescriptor(): Promise<void> {
    this.descriptorAbortController?.abort();
    const controller = new AbortController();
    this.descriptorAbortController = controller;
    const generation = this.runtimeServerGeneration;
    try {
      const res = await apiFetch('/api/v1/service/descriptor', {
        signal: controller.signal,
        cache: 'no-store',
      });
      if (
        this.descriptorAbortController !== controller ||
        this.runtimeServerGeneration !== generation
      )
        return;
      if (res.status === 404 || res.status === 405 || res.status === 501) {
        return;
      }
      if (!res.ok) return;
      const parsed = parseServiceDescriptor(await res.json());
      if (
        this.descriptorAbortController !== controller ||
        this.runtimeServerGeneration !== generation ||
        !parsed.ok
      )
        return;
      const descriptor = parsed.descriptor;
      const store = useClientConfigStore.getState();
      store.setServiceDescriptor(descriptor);
      store.setCompatibilityFloors({
        minDesktopVersion: descriptor.compatibility.minDesktopVersion ?? '',
        minIpcContract: descriptor.compatibility.minIpcContract ?? 0,
        minSpaVersion: descriptor.compatibility.minSpaVersion ?? '',
        protocolIncompatible: !descriptor.compatibility.supportedProtocolVersions.includes(
          SUPPORTED_PROTOCOL_VERSION
        ),
      });
      const capParsed = ServerCapabilitiesSchema.safeParse({
        auth: {
          oauthProviders: [...descriptor.auth.oauthProviders],
          ...(descriptor.auth.phoneMfa !== undefined ? { phoneMfa: descriptor.auth.phoneMfa } : {}),
        },
        features: {
          ...(descriptor.capabilities.activityHistorySupported !== undefined
            ? { activityHistorySupported: descriptor.capabilities.activityHistorySupported }
            : {}),
          chunkedAttachmentUpload: descriptor.capabilities.chunkedAttachmentUpload,
          ...(descriptor.capabilities.attachmentEnvelopeVersions !== undefined
            ? {
                attachmentEnvelopeVersions: [...descriptor.capabilities.attachmentEnvelopeVersions],
              }
            : {}),
          mfaEnforcedDangerousActions: descriptor.capabilities.mfaEnforcedDangerousActions,
          purgeKeepsPinned: descriptor.capabilities.purgeKeepsPinned,
          expirationPinnedPolicySupported: descriptor.capabilities.expirationPinnedPolicySupported,
          serverTagsSupported: descriptor.capabilities.serverTagsSupported,
          vanityInvitesSupported: descriptor.capabilities.vanityInvitesSupported,
          linkPreviewPolicySync: descriptor.capabilities.linkPreviewPolicySync,
        },
      });
      if (capParsed.success) {
        this.descriptorCapabilitiesGeneration = generation;
        this.applyServerCapabilities(capParsed.data);
      }
      store.applyDescriptorFallbackConfig({
        featureFlags: { gifsEnabled: descriptor.capabilities.gifsEnabled },
        mediaPlaneUrl: descriptor.media.signalingUrl ?? '',
        turn: descriptor.media.turn,
      });
    } catch {
      // Non-fatal: background poll never triggers updater or blocks other connections.
    } finally {
      if (this.descriptorAbortController === controller) {
        this.descriptorAbortController = null;
      }
    }
  }

  private async fetchClientConfig(): Promise<void> {
    const requestRevision = useClientConfigStore.getState().beginConfigRequest();
    this.configAbortController?.abort();
    const controller = new AbortController();
    this.configAbortController = controller;
    const generation = this.runtimeServerGeneration;

    try {
      const res = await apiFetch(clientConfigPath(this.discoveryChannel), {
        signal: controller.signal,
      });
      if (!this.isCurrentConfigRequest(controller, generation)) return;
      if (!res.ok) {
        console.warn('[ClientConfig] Fetch failed');
        return;
      }

      const rawData: unknown = await res.json();
      if (!this.isCurrentConfigRequest(controller, generation)) return;
      const parsed = ServerConfigSchema.safeParse(rawData);
      if (!this.isCurrentConfigRequest(controller, generation)) return;
      if (!parsed.success) {
        console.warn('[ClientConfig] Invalid config response');
        return;
      }
      const data = parsed.data;
      // Snapshot the previous config so we can decide whether to log a
      // change. Polling fires every 5 minutes; without this gate the
      // [ClientConfig] Updated config line spammed the console every poll
      // even when nothing actually changed. Now the log only fires on the
      // first fetch (no prior config) or when one of the tracked fields
      // differs.
      const prevState = useClientConfigStore.getState();
      const prevSpaUrl = prevState.spaUrl;
      const boot = bootConnection();
      const isSelfHosted =
        boot.mode === 'connection' && boot.identity.serviceId !== SAAS_SERVICE_ID;
      const nextSpaUrl = this.discoveryChannel === 'pilot' || isSelfHosted ? '' : data.spaUrl || '';
      const nextTurn = { host: data.turn?.host ?? '', realm: data.turn?.realm ?? '' };
      const nextSpaIpcContract =
        this.discoveryChannel === 'pilot' || isSelfHosted ? 0 : data.spaIpcContract || 0;

      const isFirstFetch = !prevState.lastFetchedAt;
      const changed =
        prevState.minVersion !== data.minVersion ||
        prevSpaUrl !== nextSpaUrl ||
        prevState.mediaPlaneUrl !== data.mediaPlaneUrl ||
        prevState.spaIpcContract !== nextSpaIpcContract ||
        JSON.stringify(prevState.featureFlags) !== JSON.stringify(data.featureFlags) ||
        JSON.stringify(prevState.turn) !== JSON.stringify(nextTurn);

      useClientConfigStore.getState().setConfig(
        {
          minVersion: data.minVersion,
          featureFlags: data.featureFlags,
          mediaPlaneUrl: data.mediaPlaneUrl,
          turn: nextTurn,
          spaUrl: nextSpaUrl,
          spaIpcContract: nextSpaIpcContract,
        },
        requestRevision
      );

      // SPA updates are applied through main's spaUpdate bridge so the shell
      // re-runs resolveSpaSource and keeps session-only auth in main memory.
      // Constant Pages URLs no longer change per deploy, so we always ask main
      // to compare served bytes. A non-empty URL transition still marks the
      // check urgent for legacy per-SHA deployments.
      if (prevSpaUrl && nextSpaUrl && prevSpaUrl !== nextSpaUrl) {
        this.deferredSpaReload = true;
      }

      const spaApplied = await this.checkAndApplySpaUpdate();
      if (spaApplied) {
        return;
      }

      if (isFirstFetch || changed) {
        console.debug('[ClientConfig] Updated config');
      }
    } catch {
      if (this.isCurrentConfigRequest(controller, generation)) {
        console.warn('[ClientConfig] Fetch error');
      }
    } finally {
      if (this.configAbortController === controller) {
        this.configAbortController = null;
      }
    }
  }

  async refreshServerCapabilities(): Promise<void> {
    this.capabilityAbortController?.abort();
    const controller = new AbortController();
    this.capabilityAbortController = controller;
    const generation = this.runtimeServerGeneration;

    try {
      const res = await apiFetch('/api/v1/server/capabilities', {
        signal: controller.signal,
        cache: 'no-store',
      });
      if (!this.isCurrentCapabilityRequest(controller, generation)) return;
      if (!res.ok) {
        if (this.descriptorCapabilitiesGeneration !== generation) {
          this.setCapabilityError();
        }
        return;
      }

      const parsed = ServerCapabilitiesSchema.safeParse(await res.json());
      if (!this.isCurrentCapabilityRequest(controller, generation)) return;
      if (!parsed.success) {
        if (this.descriptorCapabilitiesGeneration !== generation) {
          this.setCapabilityError();
        }
        return;
      }

      this.applyServerCapabilities(parsed.data);
    } catch {
      if (
        this.isCurrentCapabilityRequest(controller, generation) &&
        this.descriptorCapabilitiesGeneration !== generation
      ) {
        this.setCapabilityError();
      }
    } finally {
      if (this.capabilityAbortController === controller) {
        this.capabilityAbortController = null;
      }
    }
  }

  private applyServerCapabilities(capabilities: ServerCapabilities): void {
    const store = useClientConfigStore.getState();
    store.setServerCapabilities(capabilities);
    store.setActivityHistoryCapability(
      capabilities.features.activityHistorySupported === true
        ? { status: 'supported' }
        : { status: 'confirmed-unsupported' }
    );
    store.setChunkedUploadCapability(
      capabilities.features.chunkedAttachmentUpload === true
        ? { status: 'supported' }
        : { status: 'confirmed-unsupported' }
    );
    store.setMfaEnforcementCapability(mfaEnforcementCapabilityOf(capabilities));
  }

  resetAndRefreshRuntimeServer(): Promise<void> {
    this.configAbortController?.abort();
    this.configAbortController = null;
    this.capabilityAbortController?.abort();
    this.capabilityAbortController = null;
    this.descriptorAbortController?.abort();
    this.descriptorAbortController = null;
    this.runtimeServerGeneration += 1;
    useClientConfigStore.getState().resetForRuntimeServer();
    return this.fetch();
  }

  private isCurrentConfigRequest(controller: AbortController, generation: number): boolean {
    return this.configAbortController === controller && this.runtimeServerGeneration === generation;
  }

  private isCurrentCapabilityRequest(controller: AbortController, generation: number): boolean {
    return (
      this.capabilityAbortController === controller && this.runtimeServerGeneration === generation
    );
  }

  private setCapabilityError(): void {
    const store = useClientConfigStore.getState();
    const previous = store.activityHistoryCapability;
    store.setServerCapabilities(null);
    // 'error' is NOT 'confirmed-unsupported'. Both fail closed to the legacy
    // path, but only one of them is a fact about the server -- and the copy the
    // user sees differs.
    store.setChunkedUploadCapability({ status: 'error' });
    store.setMfaEnforcementCapability({ status: 'error' });
    store.setActivityHistoryCapability({
      status: 'error',
      lastConfirmedSupported:
        previous.status === 'supported' ||
        (previous.status === 'error' && previous.lastConfirmedSupported),
    });
  }

  /** Start polling. Safe to call multiple times — stops previous timers first. */
  start(): void {
    this.stop();

    // Initial fetch after short delay
    this.startupTimer = setTimeout(() => {
      this.startupTimer = null;
      void this.fetch();
    }, STARTUP_DELAY_MS);

    // Periodic polling
    this.pollTimer = setInterval(() => {
      void this.fetch();
    }, POLL_INTERVAL_MS);

    globalThis.addEventListener?.('focus', this.focusListener);
    globalThis.document?.addEventListener?.('visibilitychange', this.visibilityListener);
  }

  /** Stop polling and clear all timers. */
  stop(): void {
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.configAbortController?.abort();
    this.configAbortController = null;
    this.capabilityAbortController?.abort();
    this.capabilityAbortController = null;
    this.descriptorAbortController?.abort();
    this.descriptorAbortController = null;
    globalThis.removeEventListener?.('focus', this.focusListener);
    globalThis.document?.removeEventListener?.('visibilitychange', this.visibilityListener);
    this.lastSpaCheckAt = Number.NEGATIVE_INFINITY;
    this.deferredSpaReload = false;
  }
}

// Singleton
export const clientConfigService = new ClientConfigService();
