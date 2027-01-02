/**
 * Client Config Polling Service — fetches server-pushed configuration
 * (feature flags, min version, TURN/media-plane URLs) on a periodic interval.
 *
 * The endpoint GET /api/v1/client/config is public (pre-auth), and we poll
 * from the App root so minVersion enforcement works regardless of auth state.
 */

import { z } from 'zod';
import { CLIENT_CONFIG_PATH, clientConfigQuery } from '../../../shared/clientConfigDiscovery';
import { SAAS_SERVICE_ID } from '../../../shared/connectionIdentity';
import {
  parseServiceDescriptor,
  SUPPORTED_PROTOCOL_VERSION,
} from '../../../shared/serviceDescriptor';
import { isUpdateChannel, type UpdateChannel } from '../../../shared/updateChannel';
import { apiFetch } from './apiClient';
import { bootConnection } from './bootConnection';
import {
  useClientConfigStore,
  mfaEnforcementCapabilityOf,
  ServerCapabilitiesSchema,
  type ServerCapabilities,
} from '../../stores/ui/clientConfigStore';
import { useVoiceStore } from '../../stores/voice/voiceStore';
import { resetAgeJurisdictionPolicyCache } from './ageClaim/jurisdictionPolicyService';

const POLL_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes
const STARTUP_DELAY_MS = 2_000; // 2s after mount — let auth + profile settle first
const SPA_CHECK_MIN_INTERVAL_MS = 60_000;
const CAPABILITIES_FRESH_MS = 30_000;

const ServerConfigSchema = z.object({
  minVersion: z.string(),
  featureFlags: z.object({ gifsEnabled: z.boolean().optional() }),
  mediaPlaneUrl: z.string(),
  turn: z.object({ host: z.string().optional(), realm: z.string().optional() }),
  spaUrl: z.string().optional(),
  spaIpcContract: z.number().int().nonnegative().optional(),
});

function clientConfigFetchOptions(channel: UpdateChannel): { query: URLSearchParams } | undefined {
  const query = clientConfigQuery(channel);
  return query === undefined ? undefined : { query };
}

export class ClientConfigService {
  private readonly explicitDiscoveryChannel?: UpdateChannel;
  private launchChannelPromise: Promise<UpdateChannel> | null = null;

  // Captured once: changing binary update preferences must not switch a live renderer.
  constructor(explicitDiscoveryChannel?: UpdateChannel) {
    this.explicitDiscoveryChannel = explicitDiscoveryChannel;
  }

  private async resolveLaunchChannel(): Promise<UpdateChannel> {
    if (this.explicitDiscoveryChannel !== undefined) {
      return this.explicitDiscoveryChannel;
    }
    this.launchChannelPromise ??= (async () => {
      try {
        const state = await globalThis.electron?.getUpdateChannel?.();
        return state && isUpdateChannel(state.launchChannel) ? state.launchChannel : 'stable';
      } catch {
        return 'stable';
      }
    })();
    return this.launchChannelPromise;
  }

  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private startupTimer: ReturnType<typeof setTimeout> | null = null;
  private configAbortController: AbortController | null = null;
  private capabilityAbortController: AbortController | null = null;
  private descriptorAbortController: AbortController | null = null;
  private descriptorCapabilitiesGeneration = -1;
  private inFlightConfig: { generation: number; promise: Promise<void> } | null = null;
  private inFlightCapabilities: { generation: number; promise: Promise<void> } | null = null;
  private lastCapabilitiesFetchedAt: number | null = null;
  private lastCapabilitiesGeneration: number | null = null;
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

  private async checkAndApplySpaUpdate(): Promise<boolean> {
    const boot = bootConnection();
    if (boot.mode === 'connection' && boot.identity.serviceId !== SAAS_SERVICE_ID) {
      return false;
    }
    const launchChannel = await this.resolveLaunchChannel();
    if (launchChannel !== 'prerelease') return false;
    const spaUpdate = globalThis.electron?.spaUpdate;
    if (!spaUpdate) return false;

    const now = Date.now();
    if (this.spaCheckPromise) return this.spaCheckPromise;
    if (!this.deferredSpaReload && now - this.lastSpaCheckAt < SPA_CHECK_MIN_INTERVAL_MS) {
      return false;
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
    const capabilityFetch = this.refreshServerCapabilities({ force: false });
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
          emailVerificationRequired: descriptor.registration.emailVerificationRequired,
          serviceInviteRequired: descriptor.registration.serviceInviteRequired,
          emailPolicy: descriptor.registration.emailPolicy,
          agePolicy: descriptor.registration.agePolicy,
          localRecoveryModes: [...descriptor.registration.localRecoveryModes],
          mfaRequiredAtSignup: descriptor.registration.mfaRequiredAtSignup,
          passkeysSupported: descriptor.auth.passkeysSupported,
          ...(descriptor.registration.termsUrl
            ? { termsUrl: descriptor.registration.termsUrl }
            : {}),
          ...(descriptor.registration.privacyPolicyUrl
            ? { privacyPolicyUrl: descriptor.registration.privacyPolicyUrl }
            : {}),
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
          airspaceSupported: descriptor.capabilities.airspaceSupported,
          linkPreviewPolicySync: descriptor.capabilities.linkPreviewPolicySync,
          ...(descriptor.capabilities.connectionVaultSync !== undefined
            ? { connectionVaultSync: descriptor.capabilities.connectionVaultSync }
            : {}),
        },
      });
      if (capParsed.success) {
        this.descriptorCapabilitiesGeneration = generation;
        this.applyServerCapabilities(capParsed.data);
        this.lastCapabilitiesFetchedAt = Date.now();
        this.lastCapabilitiesGeneration = generation;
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
    const generation = this.runtimeServerGeneration;
    if (this.inFlightConfig !== null && this.inFlightConfig.generation === generation) {
      return this.inFlightConfig.promise;
    }

    const requestRevision = useClientConfigStore.getState().beginConfigRequest();
    this.configAbortController?.abort();
    const controller = new AbortController();
    this.configAbortController = controller;

    const promise = (async () => {
      try {
        const launchChannel = await this.resolveLaunchChannel();
        const res = await apiFetch(
          CLIENT_CONFIG_PATH,
          { signal: controller.signal },
          clientConfigFetchOptions(launchChannel)
        );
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
        const { isFirstFetch, changed } = this.applyFetchedConfig(
          parsed.data,
          launchChannel,
          requestRevision
        );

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
    })();

    this.inFlightConfig = { generation, promise };
    void promise.finally(() => {
      if (this.inFlightConfig?.promise === promise) {
        this.inFlightConfig = null;
      }
    });
    return promise;
  }

  private applyFetchedConfig(
    data: ReturnType<typeof ServerConfigSchema.parse>,
    launchChannel: string,
    requestRevision: number
  ): { isFirstFetch: boolean; changed: boolean } {
    const prevState = useClientConfigStore.getState();
    const prevSpaUrl = prevState.spaUrl;
    const boot = bootConnection();
    const isSelfHosted = boot.mode === 'connection' && boot.identity.serviceId !== SAAS_SERVICE_ID;
    const allowRemoteSpa = launchChannel === 'prerelease' && !isSelfHosted;
    const nextSpaUrl = allowRemoteSpa ? data.spaUrl || '' : '';
    const nextTurn = { host: data.turn?.host ?? '', realm: data.turn?.realm ?? '' };
    const nextSpaIpcContract = allowRemoteSpa ? data.spaIpcContract || 0 : 0;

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

    if (prevSpaUrl && nextSpaUrl && prevSpaUrl !== nextSpaUrl) {
      this.deferredSpaReload = true;
    }

    return { isFirstFetch, changed };
  }

  async refreshServerCapabilities(options?: { force?: boolean }): Promise<void> {
    const force = options?.force ?? true;
    const generation = this.runtimeServerGeneration;
    if (
      !force &&
      this.lastCapabilitiesGeneration === generation &&
      this.lastCapabilitiesFetchedAt !== null &&
      Date.now() - this.lastCapabilitiesFetchedAt < CAPABILITIES_FRESH_MS &&
      useClientConfigStore.getState().serverCapabilities !== null
    ) {
      return;
    }
    if (this.inFlightCapabilities !== null && this.inFlightCapabilities.generation === generation) {
      return this.inFlightCapabilities.promise;
    }

    this.capabilityAbortController?.abort();
    const controller = new AbortController();
    this.capabilityAbortController = controller;

    const promise = (async () => {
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
        this.lastCapabilitiesFetchedAt = Date.now();
        this.lastCapabilitiesGeneration = generation;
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
    })();

    this.inFlightCapabilities = { generation, promise };
    void promise.finally(() => {
      if (this.inFlightCapabilities?.promise === promise) {
        this.inFlightCapabilities = null;
      }
    });
    return promise;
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
    this.inFlightConfig = null;
    this.capabilityAbortController?.abort();
    this.capabilityAbortController = null;
    this.descriptorAbortController?.abort();
    this.descriptorAbortController = null;
    this.inFlightCapabilities = null;
    this.lastCapabilitiesFetchedAt = null;
    this.lastCapabilitiesGeneration = null;
    this.runtimeServerGeneration += 1;
    useClientConfigStore.getState().resetForRuntimeServer();
    resetAgeJurisdictionPolicyCache();
    return Promise.all([
      this.fetchClientConfig(),
      this.refreshServerCapabilities({ force: true }),
      this.refreshServiceDescriptor(),
    ]).then(() => undefined);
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
    this.lastCapabilitiesFetchedAt = null;
    this.lastCapabilitiesGeneration = null;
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
    this.inFlightConfig = null;
    this.capabilityAbortController?.abort();
    this.capabilityAbortController = null;
    this.descriptorAbortController?.abort();
    this.descriptorAbortController = null;
    this.inFlightCapabilities = null;
    this.lastCapabilitiesFetchedAt = null;
    this.lastCapabilitiesGeneration = null;
    globalThis.removeEventListener?.('focus', this.focusListener);
    globalThis.document?.removeEventListener?.('visibilitychange', this.visibilityListener);
    this.lastSpaCheckAt = Number.NEGATIVE_INFINITY;
    this.deferredSpaReload = false;
  }
}

// Singleton
export const clientConfigService = new ClientConfigService();
