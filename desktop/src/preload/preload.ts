import { contextBridge, ipcRenderer, webFrame } from 'electron';

// TYPE-ONLY, and that is load-bearing rather than stylistic: the comment below
// records the file's ONLY runtime local imports, all inlined rather than
// `require`d — a property
// `tests/integration/preload-sandbox-contract.test.ts` pins. `import type` is erased
// by esbuild, so this adds no `require`. Same shape as the `ipcContract` import above.
import type { AudiocapStartResult } from '../main/audiocapHost';
import type {
  ConnectionCreateResult,
  ConnectionGenerationPush,
  ConnectionListResult,
  ConnectionMutationResult,
  ConnectionReachabilityResult,
  CredentialOwner,
  RestoreSessionResult,
  SelfHostedMediaEndpointResult,
  SelfHostedProbeInput,
  SelfHostedProbeResult,
} from '../main/ipcContract';
import type { ServiceDescriptorSnapshot } from '../shared/serviceDescriptor';
import type { AppleSignInResult } from '../shared/appleSso';
import type {
  CVNetSSOSignInOptions,
  PendingSSOAgeAssurance,
  SSOCompleteLinkPayload,
  SSOCompleteMFAPayload,
  SSOCompleteRegistrationPayload,
  SSOCompletionResult,
  SSOSignInResult,
} from '../shared/sso';
import type {
  AccountRecall,
  AccountRememberRequest,
  AccountRememberResult,
  RealmClaimResult,
} from '../shared/credentialMemory';
import type { SpaFallbackDiagnostic } from '../shared/spaIpcTypes';
import type { GpuInfoResult } from '../shared/gpuInfo';
import type { WebAuthnCeremonyRequest, WebAuthnCeremonyResult } from '../shared/webauthnCeremony';
import {
  LINK_PREVIEW_CLEAR_CACHE,
  LINK_PREVIEW_FETCH,
  type LinkPreviewFetchRequest,
  type LinkPreviewFetchResult,
} from '../shared/linkPreview';
import {
  PRESENTATION_ACTION,
  PRESENTATION_ACTIVATE_TARGET,
  PRESENTATION_CLEAR,
  PRESENTATION_GET_SNAPSHOT,
  PRESENTATION_NAVIGATE,
  PRESENTATION_NOTIFY,
  PRESENTATION_PUBLISH,
  PRESENTATION_ROUTE_ACTION,
  PRESENTATION_UPDATED,
  validatePresentationActionEvent,
  validatePresentationNavigateEvent,
  validatePresentationSnapshot,
  type PresentationActionEvent,
  type PresentationActivateTarget,
  type PresentationNavigateEvent,
  type PresentationNotifyPayload,
  type PresentationPublishPayload,
  type PresentationRouteActionPayload,
  type PresentationSnapshot,
} from '../shared/presentationIndex';

// The ONLY runtime local imports in this file (the four below, `connectionIdentity`,
// and `presentationIndex`). `scripts/build-preload.mjs`
// runs esbuild with `bundle: true, external: ['electron']`, so all four are
// inlined into `dist/preload/preload.js` rather than becoming a `require` — which
// is what keeps `tests/integration/preload-sandbox-contract.test.ts` green.
//
// `audiocapProtocol` adds no new code to the bundle: `audiocapRelay` already
// inlines it for `decodeQuantumHeader`, and it has no imports of its own. It is
// imported here for `isAudiocapInterrupted`, so the `audiocap:interrupted` bridge
// narrows against the same anchor main and the renderer use (#3394 PR 2).
import {
  isAudiocapInterrupted,
  type AudiocapInterrupted,
  type AudiocapTargetListResult,
} from '../shared/audiocapProtocol';
import { AUDIOCAP_PORT_TAG, installAudiocapRelay, type AudiocapRelayWindow } from './audiocapRelay';
import { createSetZoomFactor } from './uiZoom';
// `connectionIdentity` is import-free by contract (its own header says the preload
// bundle inlines it). It supplies the exact-key identity codec, so the `whoAmI` answer
// and every `connection:generation` push narrow against the same anchor main and the
// renderer use (#86 §3.7).
import {
  isGeneration,
  parseConnectionIdentity,
  type ConnectionIdentity,
  type GenerationReason,
  type PreferenceScope,
} from '../shared/connectionIdentity';
// `trayStatus` has no imports of its own. It supplies the channel constants and
// `isTrayAction`, so the `tray:action` push narrows against the same closed-enum
// anchor main and the renderer use (tray-status spec §4).
import {
  isTrayAction,
  TRAY_ACTION,
  TRAY_SET_STATUS,
  type TrayAction,
  type TrayStatusSnapshot,
} from '../shared/trayStatus';
import {
  isAutoUpdateState,
  isUpdateChannel,
  isUpdateChannelChangedEvent,
  UPDATE_AUTO_UPDATE_CHANGED,
  UPDATE_CHANNEL_CHANGED,
  UPDATE_GET_AUTO_UPDATE,
  UPDATE_GET_CHANNEL,
  UPDATE_GET_RELEASE_NOTES,
  UPDATE_SET_AUTO_UPDATE,
  UPDATE_SET_CHANNEL,
  type AutoUpdateSetResult,
  type AutoUpdateState,
  type ReleaseNotesResult,
  type UpdateChannel,
  type UpdateChannelChangedEvent,
  type UpdateChannelSetResult,
  type UpdateChannelState,
} from '../shared/updateChannel';
// `captureLease` has no imports of its own. It supplies the channel constants and the
// exact-key guards, so the `capture:lease` and `capture:leaseRevoked` pushes narrow
// against the same anchor main and the renderer use (#87 §3.9).
import {
  CAPTURE_ACQUIRE,
  CAPTURE_LEASE_PUSH,
  CAPTURE_LEASE_REVOKED_PUSH,
  CAPTURE_RELEASE,
  isCaptureLeaseRevoked,
  isCaptureLeaseState,
  type CaptureAcquireInput,
  type CaptureAcquireResult,
  type CaptureLeaseRevoked,
  type CaptureLeaseState,
} from '../shared/captureLease';

// `tsconfig.preload.json` pins `lib` to ES2022 with no DOM, so the global
// `window` has no type in this build leg. Declare exactly the slice the relay
// needs; the runtime object is the same one either way.
declare const window: AudiocapRelayWindow;

// Expose protected methods that allow the renderer process to use
// the ipcRenderer without exposing the entire object
// Desktop source info for screen share picker
export interface DesktopSource {
  id: string;
  name: string;
  thumbnail: string; // data URL
  appIcon: string | null; // data URL
}

// Critical update-error subtypes carried on the `update:error` IPC channel
// (#658, #653). Intentionally narrower than the renderer's
// UpdateCriticalErrorSubtype — `media-crypto-version` reaches the banner via a
// different channel, not update:error.
export type UpdateErrorSubtype = 'cert-pin-failure' | 'publisher-failure' | 'signature-failure';

export type PermissionStatus =
  'granted' | 'denied' | 'not-determined' | 'restricted' | 'unavailable';

export interface TokenRefreshedData {
  accessToken: string;
  sessionId?: string;
  previousSessionId?: string;
}

const GENERATION_REASONS: ReadonlySet<string> = new Set([
  'document',
  'renderer-gone',
  'credential-start',
  'credential-end',
  'disposed',
]);

/**
 * #86 §3.7 (contract v35): which connection this document belongs to. ONE sendSync at
 * preload evaluation, before any renderer module runs. Main answers from its own sender
 * binding, never from anything the page sends, and the answer is re-validated with the
 * shared exact-key codec. Cached for the document's lifetime; only a NEWER generation
 * push for the same connection moves it. `null` means "no connection" and is final.
 */
let connectionIdentity: ConnectionIdentity | null = (() => {
  try {
    return parseConnectionIdentity(ipcRenderer.sendSync('connection:whoAmI'));
  } catch {
    return null;
  }
})();

/** A field-copied push for THIS document's connection, or null. */
function generationPushFor(
  current: ConnectionIdentity,
  data: unknown
): ConnectionGenerationPush | null {
  if (typeof data !== 'object' || data === null) return null;
  const { connectionId, generation, reason } = data as Record<string, unknown>;
  if (connectionId !== current.connectionId || !isGeneration(generation)) return null;
  if (typeof reason !== 'string' || !GENERATION_REASONS.has(reason)) return null;
  return { connectionId: current.connectionId, generation, reason: reason as GenerationReason };
}

/**
 * #87 Review Focus 1: main pushes `capture:lease` to a view the moment it becomes
 * foreground, which can be before the SPA has booted and subscribed. This listener is
 * registered at preload evaluation, so it runs before any subscriber's, and keeps the
 * LAST VALIDATED state (a frozen field copy) for `onLeaseChanged` to replay. A malformed
 * push never reaches it, so it cannot supersede a valid one.
 */
let lastLeaseState: Readonly<CaptureLeaseState> | null = null;
ipcRenderer.on(CAPTURE_LEASE_PUSH, (_event: Electron.IpcRendererEvent, data: unknown) => {
  if (isCaptureLeaseState(data)) {
    lastLeaseState = Object.freeze({ held: data.held, mine: data.mine });
  }
});

contextBridge.exposeInMainWorld('electron', {
  // App info
  getVersion: () => ipcRenderer.invoke('app:getVersion'),
  getPlatform: () => ipcRenderer.invoke('app:getPlatform'),
  // Reserved for Tier 3 remote SPA — the remote renderer calls this to verify
  // compatibility with the shell's IPC contract version before using newer APIs.
  getIpcContract: () => ipcRenderer.invoke('app:getIpcContract') as Promise<number>,
  // Forensic build-tag observability (#920 §5.13, #939). Read-only: returns
  // the CI build tag baked into the packaged app or 'unknown' for dev builds.
  // Threat-model: knowing the tag does not unlock any capability — exposure
  // here is acceptable because the read-only surface is bounded.
  getBuildTag: () => ipcRenderer.invoke('app:getBuildTag') as Promise<string>,

  // #86 §3.7 (contract v35). Feature-detect the namespace: absent means a pre-35 shell
  // and the legacy single-connection path; `whoAmI() === null` means no connection.
  connection: {
    whoAmI: (): ConnectionIdentity | null => connectionIdentity,
    create: (origin: string) =>
      ipcRenderer.invoke('connection:create', origin) as Promise<ConnectionCreateResult>,
    activate: (serviceId: string) =>
      ipcRenderer.invoke('connection:activate', serviceId) as Promise<boolean>,
    /**
     * Validated, then copied. Each subscription delivers only a generation newer than
     * the last one it saw (starting from the cache at subscribe time), and a delivery
     * moves the cache, so a replayed or reordered push never reaches the callback.
     * Unsubscribe disarms as well as removes (same reasoning as `onTrayAction`).
     */
    onGenerationChanged: (callback: (push: ConnectionGenerationPush) => void) => {
      let subscribed = true;
      let seen = connectionIdentity?.generation ?? null;
      const handler = (_event: Electron.IpcRendererEvent, data: unknown) => {
        const current = connectionIdentity;
        if (!subscribed || current === null || seen === null) return;
        const push = generationPushFor(current, data);
        if (push === null || push.generation <= seen) return;
        seen = push.generation;
        if (push.generation > current.generation) {
          connectionIdentity = Object.freeze({ ...current, generation: push.generation });
        }
        callback(push);
      };
      ipcRenderer.on('connection:generation', handler);
      return () => {
        subscribed = false;
        ipcRenderer.removeListener('connection:generation', handler);
      };
    },
    /** #86 Task 9 registers the handler; until then the invoke rejects. */
    preferenceScope: () =>
      ipcRenderer.invoke('connection:preferenceScope') as Promise<PreferenceScope | null>,
    serviceDescriptor: () =>
      ipcRenderer.invoke(
        'connection:serviceDescriptor'
      ) as Promise<ServiceDescriptorSnapshot | null>,
    // Desktop #88 (contract v50): foreground-only shared Connections manager channels.
    list: () => ipcRenderer.invoke('connection:list') as Promise<ConnectionListResult>,
    open: (serviceId: string) =>
      ipcRenderer.invoke('connection:open', serviceId) as Promise<ConnectionCreateResult>,
    checkReachability: (serviceId: string) =>
      ipcRenderer.invoke(
        'connection:checkReachability',
        serviceId
      ) as Promise<ConnectionReachabilityResult>,
    setLabel: (serviceId: string, label: string | null) =>
      ipcRenderer.invoke('connection:setLabel', {
        serviceId,
        label,
      }) as Promise<ConnectionMutationResult>,
    clearSignIn: (serviceId: string) =>
      ipcRenderer.invoke('connection:clearSignIn', serviceId) as Promise<ConnectionMutationResult>,
    forget: (serviceId: string) =>
      ipcRenderer.invoke('connection:forget', serviceId) as Promise<ConnectionMutationResult>,
  },

  // Self-Hosted#113 (contract v59): device-global and per-(service, account) preferences.
  preferences: {
    getGlobal: () => ipcRenderer.invoke('preferences:getGlobal') as Promise<unknown>,
    updateGlobal: (patch: unknown) =>
      ipcRenderer.invoke('preferences:updateGlobal', patch) as Promise<unknown>,
    readService: () => ipcRenderer.invoke('preferences:readService') as Promise<unknown>,
    writeService: (patch: unknown) =>
      ipcRenderer.invoke('preferences:writeService', patch) as Promise<unknown>,
    listCopySources: () => ipcRenderer.invoke('preferences:listCopySources') as Promise<unknown>,
    previewCopy: (payload: unknown) =>
      ipcRenderer.invoke('preferences:previewCopy', payload) as Promise<unknown>,
    applyCopy: (payload: unknown) =>
      ipcRenderer.invoke('preferences:applyCopy', payload) as Promise<unknown>,
    switchSettingsConnection: (serviceId: string, section: string) =>
      ipcRenderer.invoke('preferences:switchSettingsConnection', {
        serviceId,
        section,
      }) as Promise<boolean>,
    onGlobalUpdated: (callback: (snapshot: unknown) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: unknown) => {
        callback(data);
      };
      ipcRenderer.on('preferences:globalUpdated', handler);
      return () => {
        ipcRenderer.removeListener('preferences:globalUpdated', handler);
      };
    },
    onOpenSection: (callback: (payload: { section: string; generation: number }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: unknown) => {
        if (
          typeof data === 'object' &&
          data !== null &&
          typeof (data as { section?: unknown }).section === 'string' &&
          Number.isSafeInteger((data as { generation?: unknown }).generation) &&
          (data as { generation: number }).generation >= 1
        ) {
          callback(data as { section: string; generation: number });
        }
      };
      ipcRenderer.on('preferences:openSection', handler);
      return () => {
        ipcRenderer.removeListener('preferences:openSection', handler);
      };
    },
  },

  // Desktop #89 (contract v55/v58). Display-only cross-service presentation index.
  presentation: {
    publish: (payload: PresentationPublishPayload) =>
      ipcRenderer.invoke(PRESENTATION_PUBLISH, payload) as Promise<boolean>,
    clear: () => ipcRenderer.invoke(PRESENTATION_CLEAR) as Promise<boolean>,
    getSnapshot: () =>
      ipcRenderer.invoke(PRESENTATION_GET_SNAPSHOT) as Promise<PresentationSnapshot>,
    activateTarget: (target: PresentationActivateTarget) =>
      ipcRenderer.invoke(PRESENTATION_ACTIVATE_TARGET, target) as Promise<boolean>,
    routeAction: (payload: PresentationRouteActionPayload) =>
      ipcRenderer.invoke(PRESENTATION_ROUTE_ACTION, payload) as Promise<boolean>,
    notify: (payload: PresentationNotifyPayload) =>
      ipcRenderer.invoke(PRESENTATION_NOTIFY, payload) as Promise<boolean>,
    onUpdated: (callback: (snapshot: PresentationSnapshot) => void) => {
      let subscribed = true;
      const handler = (_event: Electron.IpcRendererEvent, data: unknown) => {
        if (!subscribed) return;
        const snapshot = validatePresentationSnapshot(data);
        if (snapshot !== null) callback(snapshot);
      };
      ipcRenderer.on(PRESENTATION_UPDATED, handler);
      return () => {
        subscribed = false;
        ipcRenderer.removeListener(PRESENTATION_UPDATED, handler);
      };
    },
    onNavigate: (callback: (event: PresentationNavigateEvent) => void) => {
      let subscribed = true;
      const handler = (_event: Electron.IpcRendererEvent, data: unknown) => {
        if (!subscribed) return;
        const nav = validatePresentationNavigateEvent(data);
        if (nav !== null) callback(nav);
      };
      ipcRenderer.on(PRESENTATION_NAVIGATE, handler);
      return () => {
        subscribed = false;
        ipcRenderer.removeListener(PRESENTATION_NAVIGATE, handler);
      };
    },
    onAction: (callback: (event: PresentationActionEvent) => void) => {
      let subscribed = true;
      const handler = (_event: Electron.IpcRendererEvent, data: unknown) => {
        if (!subscribed) return;
        const action = validatePresentationActionEvent(data);
        if (action !== null) callback(action);
      };
      ipcRenderer.on(PRESENTATION_ACTION, handler);
      return () => {
        subscribed = false;
        ipcRenderer.removeListener(PRESENTATION_ACTION, handler);
      };
    },
  },

  // Split login credential (contract v51). A missing namespace means a shell that cannot
  // check a server's identity: the renderer then stops before it uses the password.
  credential: {
    claimRealm: (realm: string, apiBase: string) =>
      ipcRenderer.invoke('credential:claimRealm', realm, apiBase) as Promise<RealmClaimResult>,
    recallAccount: (names: readonly string[], apiBase: string) =>
      ipcRenderer.invoke('credential:recallAccount', names, apiBase) as Promise<AccountRecall>,
    rememberAccount: (request: AccountRememberRequest, apiBase: string) =>
      ipcRenderer.invoke(
        'credential:rememberAccount',
        request,
        apiBase
      ) as Promise<AccountRememberResult>,
    confirmNewAccount: (apiBase: string) =>
      ipcRenderer.invoke('credential:confirmNewAccount', apiBase) as Promise<boolean>,
    resetAccountMemory: () =>
      ipcRenderer.invoke('credential:resetAccountMemory') as Promise<boolean>,
  },

  // SPA self-heal (#753, ADR-0001): renderer signals chunk-load failure or
  // unhandled dynamic-import rejection. Main process refetches client config,
  // re-validates via resolveSpaSource(), and reloads the BrowserWindow once
  // before falling back to the bundled renderer (R2 retry policy).
  spa: {
    /**
     * Signal a chunk-load failure to the main process for self-heal recovery.
     *
     * @param payload.reason  Detection source — `'chunk-load'` (window.error
     *                        on script/link asset) or `'chunk-import-rejected'`
     *                        (unhandledrejection on dynamic import()).
     * @param payload.url     **Diagnostic-only.** The main-process recovery
     *                        primitive ignores this field; it never reaches
     *                        `webContents.loadURL`. Recovery refetches
     *                        `/api/v1/client/config` from scratch and
     *                        re-validates through `resolveSpaSource()`.
     *                        Logged for breadcrumb-style diagnostics only.
     */
    requestSelfHeal: (payload: { reason: 'chunk-load' | 'chunk-import-rejected'; url?: string }) =>
      ipcRenderer.invoke('spa:requestSelfHeal', payload) as Promise<void>,
  },

  // Media: screen capture sources for voice/video screen share
  getDesktopSources: () =>
    ipcRenderer.invoke('media:getDesktopSources') as Promise<DesktopSource[]>,

  // Clipboard (navigator.clipboard.writeText is blocked in Electron renderers)
  writeClipboard: (text: string) => ipcRenderer.invoke('clipboard:writeText', text),

  // GPU, display info & hardware acceleration
  getGPUInfo: () => ipcRenderer.invoke('gpu:getInfo') as Promise<GpuInfoResult | null>,
  getDisplayInfo: () =>
    ipcRenderer.invoke('screen:getDisplayInfo') as Promise<
      {
        width: number;
        height: number;
        refreshRate: number;
        scaleFactor: number;
        isPrimary: boolean;
        colorDepth: number;
        colorSpace: string;
      }[]
    >,
  getHardwareAcceleration: () =>
    ipcRenderer.invoke('app:getHardwareAcceleration') as Promise<boolean>,
  setHardwareAcceleration: (enabled: boolean) =>
    ipcRenderer.invoke('app:setHardwareAcceleration', enabled),
  getContentProtection: () => ipcRenderer.invoke('app:getContentProtection') as Promise<boolean>,
  setContentProtection: (enabled: boolean) =>
    ipcRenderer.invoke('app:setContentProtection', enabled) as Promise<boolean>,
  relaunchApp: () => ipcRenderer.invoke('app:relaunch'),
  quitApp: () => ipcRenderer.invoke('app:quit'),

  // Call pop-out windows (contract 44). The renderer opens one with `window.open`, and
  // main decides; these two act on a pop-out the calling connection already holds.
  // Both resolve `false` when main refuses.
  pip: {
    setAlwaysOnTop: (id: string, flag: boolean) =>
      ipcRenderer.invoke('pip:setAlwaysOnTop', { id, flag }) as Promise<boolean>,
    returnToCall: (id: string) => ipcRenderer.invoke('pip:return', { id }) as Promise<boolean>,
  },

  // Secure auth token management (safeStorage via main process)
  storeRefreshToken: (data: {
    refreshToken: string;
    rememberMe: boolean;
    apiBase: string;
    accessToken?: string;
    serverUserId?: string;
    registrationNonce?: string;
  }) =>
    ipcRenderer.invoke('auth:storeRefreshToken', data) as Promise<
      CredentialOwner | { status: 'rejected' }
    >,
  restoreSession: () => ipcRenderer.invoke('auth:restoreSession') as Promise<RestoreSessionResult>,
  refreshToken: () =>
    ipcRenderer.invoke('auth:refreshToken') as Promise<{
      status: string;
      rejected?: boolean;
      accessToken?: string;
      sessionId?: string;
      previousSessionId?: string;
      mfaChallengeToken?: string;
      mfaMethods?: string[];
      mfaRecoveryOnlyMethods?: string[];
      mfaWebauthnOptions?: unknown;
      mfaApiBase?: string;
      mfaDefaultMethod?: string;
    }>,
  clearTokens: (opts?: { keepDeepLinks?: boolean }) => ipcRenderer.invoke('auth:clearTokens', opts),
  clearTokensIfOwner: (owner: CredentialOwner) =>
    ipcRenderer.invoke('auth:clearTokensIfOwner', owner) as Promise<
      boolean | { status: 'rejected' }
    >,
  logout: (data?: { accessToken?: string }) => ipcRenderer.invoke('auth:logout', data),
  getAuthCapabilities: () =>
    ipcRenderer.invoke('auth:getCapabilities') as Promise<{ persistAvailable: boolean }>,

  selfHosted: {
    probeServer: (input: SelfHostedProbeInput): Promise<SelfHostedProbeResult> =>
      ipcRenderer.invoke('selfHosted:probeServer', input),
    ...(connectionIdentity?.kind === 'selfhost'
      ? {
          mediaEndpoint: (
            url: string,
            allowPrompt: boolean
          ): Promise<SelfHostedMediaEndpointResult> =>
            ipcRenderer.invoke('selfHosted:mediaEndpoint', url, allowPrompt),
        }
      : {}),
  },

  // E2EE key persistence (safeStorage via main process). Resolves true when the
  // keys were persisted or intentionally skipped, false on a genuine write
  // failure (#1288) — the renderer surfaces a non-blocking warning on false.
  stageRegistrationE2EEKeys: (data: {
    wrappingKeyBase64: string;
    preferencesKeyBase64: string;
    wrappedPrivateKeyBase64: string;
    credentialDescriptor?: string;
  }): Promise<{ ok: true; registrationNonce: string } | { ok: false } | { status: 'rejected' }> =>
    ipcRenderer.invoke('auth:stageRegistrationE2EEKeys', data),
  storeE2EEKeys: (data: {
    wrappingKeyBase64: string;
    preferencesKeyBase64: string;
    wrappedPrivateKeyBase64: string;
    credentialDescriptor?: string;
  }): Promise<boolean | { status: 'rejected' }> => ipcRenderer.invoke('auth:storeE2EEKeys', data),
  storeE2EEKeysIfOwner: (
    data: {
      wrappingKeyBase64: string;
      preferencesKeyBase64: string;
      wrappedPrivateKeyBase64: string;
      credentialDescriptor?: string;
    },
    owner: CredentialOwner
  ): Promise<boolean | { status: 'rejected' }> =>
    ipcRenderer.invoke('auth:storeE2EEKeysIfOwner', data, owner),

  // Proactive token refresh event (#254): main process pushes new access token
  // when its timer or sleep/wake handler refreshes proactively.
  onTokenRefreshed: (callback: (data: TokenRefreshedData) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data: TokenRefreshedData) => callback(data);
    ipcRenderer.on('auth:token-refreshed', handler);
    return () => {
      ipcRenderer.removeListener('auth:token-refreshed', handler);
    };
  },

  // Bundled-SPA fallback diagnostic event (#830/#831): main process emits
  // when spaLoader falls back to bundled for an unexpected reason.
  // Renderer subscribes via SpaFallbackOverlay component.
  // Carries a `kind` classifying the reason since #2401 — the renderer needs it
  // to decide whether proof of reachability falsifies the diagnostic. Pure
  // pass-through; no validation here, and `kind` is optional so a payload from
  // a pre-#2401 shell still satisfies the type.
  onConfigFetchFailed: (callback: (data: SpaFallbackDiagnostic) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data: SpaFallbackDiagnostic) =>
      callback(data);
    ipcRenderer.on('app:configFetchFailed', handler);
    return () => {
      ipcRenderer.removeListener('app:configFetchFailed', handler);
    };
  },
  onInviteReceived: (callback: (data: { code: string }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data: { code: string }) => callback(data);
    ipcRenderer.on('invite:received', handler);
    return () => {
      ipcRenderer.removeListener('invite:received', handler);
    };
  },
  inviteRendererReady: () => ipcRenderer.send('invite:renderer-ready'),
  // Forget-only: ends a deep link's session without touching credentials (#2363).
  forgetDeepLinks: () => ipcRenderer.invoke('deeplink:forget'),

  // Friend-code deep link (#945). Deliberately a SEPARATE channel from
  // 'invite:received' rather than a widened invite payload: an older SPA that
  // knows only the invite channel never calls friendRendererReady, so main
  // holds the friend code back instead of it landing in JoinServerModal.
  onFriendCodeReceived: (callback: (data: { code: string }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data: { code: string }) => callback(data);
    ipcRenderer.on('deeplink:friend-code', handler);
    return () => {
      ipcRenderer.removeListener('deeplink:friend-code', handler);
    };
  },
  friendRendererReady: () => ipcRenderer.send('deeplink:renderer-ready'),

  // Account-erasure confirmations carry a bearer secret. This dedicated,
  // field-copied event is intentionally separate from invite/friend routing.
  onAccountErasureConfirmation: (
    callback: (data: { requestId: string; token: string }) => void
  ) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      data: { requestId: string; token: string }
    ) => callback({ requestId: data.requestId, token: data.token });
    ipcRenderer.on('deeplink:account-erasure-confirmation', handler);
    return () => ipcRenderer.removeListener('deeplink:account-erasure-confirmation', handler);
  },
  accountErasureRendererReady: () => ipcRenderer.send('deeplink:account-erasure-ready'),

  // Machine ID for token theft detection (#89)
  getMachineId: (apiBase?: string) =>
    ipcRenderer.invoke('auth:getMachineId', apiBase) as Promise<string>,

  // System info for About page (#155 Tier 4)
  getSystemInfo: () =>
    ipcRenderer.invoke('app:getSystemInfo') as Promise<{
      platform: string;
      arch: string;
      electronVersion: string;
      chromiumVersion: string;
      nodeVersion: string;
    }>,

  // Developer Mode (REMOVE BEFORE BETA)
  getDeveloperMode: () => ipcRenderer.invoke('app:getDeveloperMode') as Promise<boolean>,
  setDeveloperMode: (enabled: boolean) =>
    ipcRenderer.invoke('app:setDeveloperMode', enabled) as Promise<void>,

  // Auto-update (#155, #95)
  checkForUpdates: () => ipcRenderer.invoke('update:check'),
  downloadUpdate: () => ipcRenderer.invoke('update:download'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  getUpdateChannel: () => ipcRenderer.invoke(UPDATE_GET_CHANNEL) as Promise<UpdateChannelState>,
  setUpdateChannel: (channel: UpdateChannel) =>
    isUpdateChannel(channel)
      ? (ipcRenderer.invoke(UPDATE_SET_CHANNEL, channel) as Promise<UpdateChannelSetResult>)
      : Promise.resolve({ ok: false, reason: 'invalid-channel' } as const),
  onUpdateChannelChanged: (callback: (event: UpdateChannelChangedEvent) => void) => {
    let subscribed = true;
    const handler = (_event: Electron.IpcRendererEvent, data: unknown) => {
      if (!subscribed || !isUpdateChannelChangedEvent(data)) return;
      callback({
        channel: data.channel,
        launchChannel: data.launchChannel,
        reason: data.reason,
      });
    };
    ipcRenderer.on(UPDATE_CHANNEL_CHANGED, handler);
    return () => {
      subscribed = false;
      ipcRenderer.removeListener(UPDATE_CHANNEL_CHANGED, handler);
    };
  },
  getAutoUpdate: () => ipcRenderer.invoke(UPDATE_GET_AUTO_UPDATE) as Promise<AutoUpdateState>,
  setAutoUpdate: (enabled: boolean) =>
    typeof enabled === 'boolean'
      ? (ipcRenderer.invoke(UPDATE_SET_AUTO_UPDATE, enabled) as Promise<AutoUpdateSetResult>)
      : Promise.resolve({ ok: false, reason: 'invalid-value' } as const),
  onUpdateAutoUpdateChanged: (callback: (state: AutoUpdateState) => void) => {
    let subscribed = true;
    const handler = (_event: Electron.IpcRendererEvent, data: unknown) => {
      if (!subscribed || !isAutoUpdateState(data)) return;
      callback({
        enabled: data.enabled,
        effective: data.effective,
        lockedByChannel: data.lockedByChannel,
        channel: data.channel,
      });
    };
    ipcRenderer.on(UPDATE_AUTO_UPDATE_CHANGED, handler);
    return () => {
      subscribed = false;
      ipcRenderer.removeListener(UPDATE_AUTO_UPDATE_CHANGED, handler);
    };
  },
  getReleaseNotes: (version: string) =>
    typeof version === 'string'
      ? (ipcRenderer.invoke(UPDATE_GET_RELEASE_NOTES, version) as Promise<ReleaseNotesResult>)
      : Promise.resolve({
          version: '',
          summary: '',
          body: '',
          source: 'unavailable' as const,
        }),
  savePendingUpdateRejoin: (payload: Record<string, unknown>) =>
    ipcRenderer.invoke('voice:savePendingUpdateRejoin', payload) as Promise<boolean>,
  consumePendingUpdateRejoin: (userId: string) =>
    ipcRenderer.invoke('voice:consumePendingUpdateRejoin', userId) as Promise<Record<
      string,
      unknown
    > | null>,
  onUpdateAvailable: (
    callback: (info: { version: string; releaseNotes?: string; releaseDate?: string }) => void
  ) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      data: { version: string; releaseNotes?: string; releaseDate?: string }
    ) => callback(data);
    ipcRenderer.on('update:available', handler);
    return () => {
      ipcRenderer.removeListener('update:available', handler);
    };
  },
  onUpdateNotAvailable: (callback: (info: { version: string }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data: { version: string }) =>
      callback(data);
    ipcRenderer.on('update:not-available', handler);
    return () => {
      ipcRenderer.removeListener('update:not-available', handler);
    };
  },
  onUpdateDownloadProgress: (
    callback: (progress: {
      percent: number;
      transferred: number;
      total: number;
      bytesPerSecond: number;
    }) => void
  ) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      data: { percent: number; transferred: number; total: number; bytesPerSecond: number }
    ) => callback(data);
    ipcRenderer.on('update:download-progress', handler);
    return () => {
      ipcRenderer.removeListener('update:download-progress', handler);
    };
  },
  onUpdateDownloaded: (callback: (info: { version: string }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data: { version: string }) =>
      callback(data);
    ipcRenderer.on('update:downloaded', handler);
    return () => {
      ipcRenderer.removeListener('update:downloaded', handler);
    };
  },
  // Extended payload (#658): `securityEvent` + `subtype` discriminate cert-pin
  // vs. publisher-signature failures so the renderer can render the correct
  // banner (UpdateSecurityBanner). Optional to remain backward-compatible with
  // existing listeners that only read `message`.
  onUpdateError: (
    callback: (error: {
      message: string;
      securityEvent?: boolean;
      subtype?: UpdateErrorSubtype;
    }) => void
  ) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      data: {
        message: string;
        securityEvent?: boolean;
        subtype?: UpdateErrorSubtype;
      }
    ) => callback(data);
    ipcRenderer.on('update:error', handler);
    return () => {
      ipcRenderer.removeListener('update:error', handler);
    };
  },
  onUpdateRollback: (
    callback: (data: { fromVersion: string; toVersion: string; message: string }) => void
  ) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      data: { fromVersion: string; toVersion: string; message: string }
    ) => callback(data);
    ipcRenderer.on('update:rollback', handler);
    return () => {
      ipcRenderer.removeListener('update:rollback', handler);
    };
  },
  getUpdateLogPath: () => ipcRenderer.invoke('update:getLogPath') as Promise<string | null>,

  // OS permission management (#197)
  checkAllPermissions: () =>
    ipcRenderer.invoke('permission:checkAll') as Promise<Record<string, PermissionStatus>>,
  checkPermission: (type: string) =>
    ipcRenderer.invoke('permission:check', type) as Promise<PermissionStatus>,
  requestPermission: (type: string) =>
    ipcRenderer.invoke('permission:request', type) as Promise<PermissionStatus>,
  openPermissionSettings: (type: string) =>
    ipcRenderer.invoke('permission:openSettings', type) as Promise<void>,
  onPermissionChanged: (callback: (data: { type: string; status: PermissionStatus }) => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      data: {
        type: string;
        status: PermissionStatus;
      }
    ) => callback(data);
    ipcRenderer.on('permission:changed', handler);
    return () => {
      ipcRenderer.removeListener('permission:changed', handler);
    };
  },

  // Desktop notification helpers (#175)
  setBadgeCount: (count: number) => ipcRenderer.invoke('app:setBadgeCount', count),
  flashFrame: (flash: boolean) => ipcRenderer.invoke('app:flashFrame', flash),
  focusWindow: () => ipcRenderer.invoke('app:focusWindow'),

  /**
   * Push the closed-enum tray snapshot to main (tray-status spec §4). A PASS-THROUGH
   * THAT AUTHORISES NOTHING: main re-checks the sender frame, that the sender is the
   * main window, a 20/s token bucket and `isTrayStatusSnapshot` before using it. It
   * resolves `false` only when the bucket drops the snapshot (the renderer resends),
   * and `true` otherwise, refusals included. The renderer feature-detects
   * `typeof globalThis.electron?.traySetStatus === 'function'` and `.catch()`es, so an
   * older shell without this channel stays silent; `SPA_MIN_CONTRACT` stays 19.
   */
  traySetStatus: (s: TrayStatusSnapshot) =>
    ipcRenderer.invoke(TRAY_SET_STATUS, s) as Promise<boolean>,

  /**
   * Menu clicks that change client state, pushed by main to the main window. A push, so
   * there is no sender to validate. VALIDATED, THEN COPIED: `isTrayAction` requires the
   * exact key set of one closed-enum variant held as data properties, so the shallow
   * copy is exactly the validated fields and the callback never receives `data` itself.
   * Unsubscribe disarms the handler as well as removing it, so an emit already in
   * flight cannot reach the callback after `unsubscribe()` returns (same reasoning as
   * `audiocap.onInterrupted`).
   */
  onTrayAction: (callback: (action: TrayAction) => void) => {
    let subscribed = true;
    const handler = (_event: Electron.IpcRendererEvent, data: unknown) => {
      if (!subscribed || !isTrayAction(data)) return;
      callback({ ...data });
    };
    ipcRenderer.on(TRAY_ACTION, handler);
    return () => {
      subscribed = false;
      ipcRenderer.removeListener(TRAY_ACTION, handler);
    };
  },

  /**
   * The capture lease (#87 §3.9, contract 36). Feature-detect
   * `typeof globalThis.electron?.capture?.acquire === 'function'`; a shell below 36 keeps
   * today's behaviour. The invokes AUTHORISE NOTHING here: they forward a fresh
   * `{ intent }` and nothing else, and main resolves the connection, the holder and every
   * refusal from its own binding.
   *
   * The pushes are VALIDATED, THEN COPIED with the shared exact-key guards, so a callback
   * never receives `data` itself. `onLeaseChanged` replays the last validated state
   * synchronously on subscribe (a new copy each time) until a newer valid push supersedes
   * it; `onLeaseRevoked` replays nothing, because a revocation is an instruction for the
   * document it was sent to at that moment. Unsubscribe disarms as well as removes (same
   * reasoning as `onTrayAction`).
   */
  capture: {
    acquire: (input: CaptureAcquireInput) =>
      ipcRenderer.invoke(CAPTURE_ACQUIRE, {
        intent: input.intent,
      }) as Promise<CaptureAcquireResult>,
    release: (input: CaptureAcquireInput) =>
      ipcRenderer.invoke(CAPTURE_RELEASE, { intent: input.intent }) as Promise<boolean>,
    onLeaseChanged: (callback: (state: CaptureLeaseState) => void) => {
      const cached = lastLeaseState;
      if (cached !== null) callback({ held: cached.held, mine: cached.mine });
      let subscribed = true;
      const handler = (_event: Electron.IpcRendererEvent, data: unknown) => {
        if (!subscribed || !isCaptureLeaseState(data)) return;
        callback({ held: data.held, mine: data.mine });
      };
      ipcRenderer.on(CAPTURE_LEASE_PUSH, handler);
      return () => {
        subscribed = false;
        ipcRenderer.removeListener(CAPTURE_LEASE_PUSH, handler);
      };
    },
    onLeaseRevoked: (callback: (revoked: CaptureLeaseRevoked) => void) => {
      let subscribed = true;
      const handler = (_event: Electron.IpcRendererEvent, data: unknown) => {
        if (!subscribed || !isCaptureLeaseRevoked(data)) return;
        callback({ reason: data.reason });
      };
      ipcRenderer.on(CAPTURE_LEASE_REVOKED_PUSH, handler);
      return () => {
        subscribed = false;
        ipcRenderer.removeListener(CAPTURE_LEASE_REVOKED_PUSH, handler);
      };
    },
  },

  // Open a URL in the user's default browser via the main process. The main
  // process re-validates the protocol (http/https/mailto only) before calling
  // shell.openExternal — never trust the renderer. Returns `{ ok }` so the
  // renderer can log or surface failures without needing to reason about
  // exceptions. SafeLink.tsx is the canonical caller.
  openExternal: (url: string) =>
    ipcRenderer.invoke('open-external', url) as Promise<{
      ok: boolean;
      reason?: 'untrusted-sender' | 'invalid-protocol' | 'invalid-url';
    }>,

  // Direct-device guarded link preview fetch (Desktop #15, contract v42).
  linkPreview: {
    fetch: (request: LinkPreviewFetchRequest): Promise<LinkPreviewFetchResult> =>
      ipcRenderer.invoke(LINK_PREVIEW_FETCH, {
        url: request.url,
        trigger: request.trigger,
        ...(request.policy !== undefined ? { policy: request.policy } : {}),
        ...(request.stripTrackingParams !== undefined
          ? { stripTrackingParams: request.stripTrackingParams }
          : {}),
      }),
    clearCache: (): Promise<void> => ipcRenderer.invoke(LINK_PREVIEW_CLEAR_CACHE),
  },

  // Save a decrypted image attachment to disk via a native Save-As dialog
  // (#1729). An E2EE attachment is decrypted only in the renderer (a blob URL),
  // so the bytes are passed to the main process, which enforces sender-frame
  // validation, a size cap, filename sanitisation, and a user-chosen path.
  saveImageAs: (bytes: ArrayBuffer, suggestedName: string) =>
    ipcRenderer.invoke('image:saveAs', bytes, suggestedName) as Promise<{
      ok: boolean;
      canceled?: boolean;
      reason?: 'untrusted-sender' | 'invalid-args' | 'too-large' | 'write-failed';
    }>,

  // Run one WebAuthn ceremony in main's security-key window (IPC contract 43): this
  // document's own `app://` origin cannot. Main picks the relying party. A shell below
  // 43 lacks this.
  webauthn: {
    ceremony: (req: WebAuthnCeremonyRequest) =>
      ipcRenderer.invoke('webauthn:ceremony', req) as Promise<WebAuthnCeremonyResult>,
    cancel: () => ipcRenderer.invoke('webauthn:cancel') as Promise<void>,
  },

  // Open Stripe Checkout or the Customer Portal in a modal launcher window
  // (#1305, IPC contract 32). Main re-checks the sender frame and requires the
  // URL's host to be exactly the Stripe custom domain; it resolves when the
  // window closes. A shell below 32 lacks this, and the renderer shows no paid
  // controls (no OS-browser fallback, spec R41).
  openBilling: (req: { kind: 'checkout' | 'portal'; url: string }) =>
    ipcRenderer.invoke('billing:open', req) as Promise<{
      result:
        | 'success'
        | 'cancel'
        | 'already_subscribed'
        | 'returned'
        | 'closed'
        | 'load_failed'
        | 'busy';
    }>,

  // SSO loopback HTTP server bridge (#270, extended for Apple in #271): main
  // process owns a 127.0.0.1 ephemeral-port server that captures the OAuth
  // callback. Renderer drives the provider redirect via the system browser
  // and awaits code+state. Apple's response_mode=form_post additionally
  // delivers the first-auth `user` JSON; the loopback surfaces it as the
  // optional appleUserData field, undefined for Google or Apple subsequent
  // auths.
  // #974: appleSignIn runs the whole Apple flow main-side; appleCancel tears it down.
  sso: {
    startLoopback: (
      expectedState?: string
    ): Promise<{ port: number; redirectURI: string; state: string }> =>
      ipcRenderer.invoke('sso:startLoopback', expectedState),
    awaitCallback: (
      port: number
    ): Promise<{ code: string; state: string; appleUserData?: string }> =>
      ipcRenderer.invoke('sso:awaitCallback', port),
    cancelLoopback: (port: number): void => ipcRenderer.send('sso:cancelLoopback', port),
    appleSignIn: (apiBase: string, serviceInviteCode?: string): Promise<AppleSignInResult> =>
      ipcRenderer.invoke('sso:appleSignIn', apiBase, serviceInviteCode),
    appleCancel: (): void => ipcRenderer.send('sso:appleCancel'),
    googleSignIn: (apiBase: string, serviceInviteCode?: string): Promise<SSOSignInResult> =>
      ipcRenderer.invoke('sso:googleSignIn', apiBase, serviceInviteCode),
    googleCancel: (): void => ipcRenderer.send('sso:googleCancel'),
    cvnetSignIn: (apiBase: string, options: CVNetSSOSignInOptions): Promise<SSOSignInResult> =>
      ipcRenderer.invoke('sso:cvnetSignIn', apiBase, options),
    cvnetCancel: (): void => ipcRenderer.send('sso:cvnetCancel'),
    completeRegistration: (
      apiBase: string,
      payload: SSOCompleteRegistrationPayload
    ): Promise<SSOCompletionResult> =>
      ipcRenderer.invoke('sso:completeRegistration', apiBase, payload),
    completeLink: (
      apiBase: string,
      payload: SSOCompleteLinkPayload
    ): Promise<SSOCompletionResult> => ipcRenderer.invoke('sso:completeLink', apiBase, payload),
    completeMFA: (apiBase: string, payload: SSOCompleteMFAPayload): Promise<SSOCompletionResult> =>
      ipcRenderer.invoke('sso:completeMFA', apiBase, payload),
    // #2394: zero-argument by design — main resolves the target reservation
    // from its own state, so the renderer supplies no authority here.
    abandonReservation: (): Promise<boolean> => ipcRenderer.invoke('sso:abandonReservation'),
    // Desktop#50 (contract v48): zero-argument single-use handoff of derived
    // SSO age assurance from main after E2EE + user identity are ready.
    consumePendingAgeAssurance: (): Promise<PendingSSOAgeAssurance | null> =>
      ipcRenderer.invoke('sso:consumePendingAgeAssurance'),
  },

  // Window chrome control surface (#806): renderer pushes Client Behavior
  // preferences so the main-process [X]/[-] intercept can route correctly,
  // and the theme-color sync keeps the per-platform titleBarOverlay matching
  // the active theme.
  window: {
    setClientBehavior: (cb: { toTray: string; toToolbar: string }): Promise<void> =>
      ipcRenderer.invoke('window:setClientBehavior', cb),
    quit: (): Promise<void> => ipcRenderer.invoke('window:quit'),
    setTitleBarOverlayColor: (options: { color: string; symbolColor: string }): Promise<void> =>
      ipcRenderer.invoke('window:setTitleBarOverlayColor', options),
    // UI Scale on page zoom (#2367 part 2, IPC contract v29). NOT an IPC channel:
    // it zooms THIS frame through `webFrame`, so there is no main handler and no
    // sender to check. The main world may be remote-SPA code, so `uiZoom.ts`
    // re-validates every factor — a non-number or non-finite value is ignored, the
    // rest clamped to 0.5–2 — rather than trusting the renderer's own clamp.
    setZoomFactor: createSetZoomFactor(webFrame),
  },

  // Version surface (#806): packaged app version + active SPA hash for the
  // Titlebar version label. onChange fires when an SPA hot-update lands.
  version: {
    get: (): Promise<{ appVersion: string; spaHash: string | null }> =>
      ipcRenderer.invoke('window:getVersionString'),
    onChange: (callback: (data: { spaHash: string | null }) => void): (() => void) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        data: { spaHash: string | null }
      ): void => callback(data);
      ipcRenderer.on('spa:versionChanged', listener);
      return (): void => {
        ipcRenderer.removeListener('spa:versionChanged', listener);
      };
    },
  },

  // Attestation token bridge (#677): renderer reads the main-process-cached
  // attestation token to attach as X-Attestation-Token, and clears it after
  // a 403 to force re-attest.
  attestation: {
    getToken: (): Promise<string | null> => ipcRenderer.invoke('attestation:get-token'),
    clearToken: (): Promise<void> => ipcRenderer.invoke('attestation:clear-token'),
  },

  // Force an immediate update check (#677): the attestation 403-retry path
  // calls this to pull a newer signed build when the server rejects the
  // current client. Always uses the pinned feed (#719).
  updater: {
    forceCheckForUpdates: (reason: 'attestation_required' | 'user_triggered'): Promise<void> =>
      ipcRenderer.invoke('updater:force-check', reason),
  },
  // SPA (UI) update axis — distinct from the electron-updater desktop-binary
  // axis above. Lets the user check for / load the latest remote UI without an
  // app restart (escape the bundled-fallback cold-start trap). NO URL crosses
  // the bridge: the main process derives the load URL from the authenticated
  // config fetch, so a compromised renderer cannot choose the origin.
  spaUpdate: {
    checkForUpdate: (): Promise<{
      currentMode: 'remote' | 'bundled';
      remoteAvailable: boolean;
      newerBytesAvailable: boolean | null;
      reason: string;
    }> => ipcRenderer.invoke('spa:checkForUpdate'),
    reloadLatest: (): Promise<{
      mode: 'remote' | 'bundled';
      changed: boolean;
      rejected?: boolean;
    }> => ipcRenderer.invoke('spa:reloadLatest'),
  },

  // Per-process screen-share audio (#3195, ADR-0043). The PCM `MessagePort`
  // cannot cross `contextBridge` (C2) — it arrives on a one-shot `window`
  // message tagged with this value, transferred by `installAudiocapRelay`
  // below. What crosses the bridge is the CAPABILITY, not the port: the
  // renderer feature-detects with
  // `typeof window.electron?.audiocap?.getPortMessageTag !== 'function'`, so a
  // shell without the relay loses per-process audio and falls back to
  // video-only — never to a system mix (C9). Capability, not demand (#2967):
  // SPA_MIN_CONTRACT stays 19.
  audiocap: {
    getPortMessageTag: (): string => AUDIOCAP_PORT_TAG,

    /**
     * Machine per-process-audio capability (#3198, contract 28). One bit, pushed by main
     * on handshake settle and on `did-finish-load`. Its PRESENCE is the capability probe;
     * a shell below 28 lacks it and the renderer stays on the pre-addon rungs — video-only,
     * never a system mix (C9).
     *
     * FIELD-COPIED, NOT FORWARDED (#3394 PR 2). A non-object payload or a non-boolean
     * `perProcessAudio` is dropped, and the callback receives a NEW `{ perProcessAudio }`,
     * so no other key the payload carries ever reaches the main world. This was a
     * by-reference pass-through until `onInterrupted` below was written with the copy;
     * hardening one twin and leaving the other forwarding `data` would have made the older
     * channel the weaker one.
     *
     * The value authorises nothing: it feeds the renderer's affordance
     * ladder, and every enforcement decision MAIN MAKES is re-derived from inputs main
     * re-validates — so a renderer that lies to itself about this bit gains nothing.
     *
     * Read that qualifier literally. The unqualified form this comment carried ("every
     * enforcement decision is re-derived in main") was false, and the distinction matters:
     * there is no `setDisplayMediaRequestHandler` and no `permissionRequestHandler` anywhere
     * in `src/main/`, so the `chromeMediaSource: 'desktop'` loopback is NOT main-enforced.
     * For the #2161 path the renderer-side verdict switches are the WHOLE enforcement,
     * exactly as `screenAudioD6.test.ts` says. The claim applies to what main itself
     * decides — #3198 PR 3's `audiocap:start` invoke, which is the `start` method
     * immediately below — never to the Electron loopback. (#3198 Phase-8 review.)
     *
     * This sentence named "PR 2" until PR 3 landed the handler. PR 2 was split on
     * 2026-09-16 and the invoke moved with it, so the marker outlived its own subject
     * for one PR — exactly the drift the docs-ship-with-the-code rule exists to stop.
     */
    onCapability: (callback: (data: { perProcessAudio: boolean }) => void) => {
      // Disarmed on unsubscribe for the reason `onInterrupted` documents below.
      let subscribed = true;
      const handler = (_event: Electron.IpcRendererEvent, data: unknown) => {
        if (!subscribed || typeof data !== 'object' || data === null) return;
        const perProcessAudio = (data as { perProcessAudio?: unknown }).perProcessAudio;
        if (typeof perProcessAudio !== 'boolean') return;
        callback({ perProcessAudio });
      };
      ipcRenderer.on('audiocap:capability', handler);
      return () => {
        subscribed = false;
        ipcRenderer.removeListener('audiocap:capability', handler);
      };
    },

    /**
     * A LIVE per-process capture ended without the user asking (#3394 PR 2, contract 30):
     * the tap faulted mid-share, the capture child crashed, or it broke protocol after
     * `started`. Pushed by main to the main window only. Its PRESENCE is the capability
     * probe — the renderer feature-detects
     * `typeof globalThis.electron?.audiocap?.onInterrupted === 'function'`, and a shell
     * below 30 simply does not tell the user; `SPA_MIN_CONTRACT` stays 19.
     *
     * A push, so there is no sender to validate, exactly as for `onCapability` above.
     *
     * VALIDATED, THEN FIELD-COPIED. `isAudiocapInterrupted` checks both fields against the
     * shared anchor and tolerates extras, so the callback receives a NEW
     * `{ generation, reason }` built from those two fields alone — never `data` itself. A
     * reason this preload does not know (one a newer main might send) is dropped here
     * rather than handed to a renderer that would have to guess at it.
     *
     * UNSUBSCRIBE DISARMS THE HANDLER, NOT ONLY THE REGISTRATION. `ipcRenderer` is an
     * EventEmitter, and a `removeListener` issued while an emit is in progress does not
     * remove the listener from THAT emit (Node `events` docs) — so a subscriber whose
     * sibling unsubscribes it from inside the same push would still be called. The flag
     * makes "nothing after `unsubscribe()` returns" true by construction.
     *
     * Authorises nothing: the renderer uses it to tear down the audio half of a share whose
     * child is already gone. It carries no PID, window handle or diagnostic text.
     */
    onInterrupted: (callback: (data: AudiocapInterrupted) => void) => {
      let subscribed = true;
      const handler = (_event: Electron.IpcRendererEvent, data: unknown) => {
        if (!subscribed || !isAudiocapInterrupted(data)) return;
        callback({ generation: data.generation, reason: data.reason });
      };
      ipcRenderer.on('audiocap:interrupted', handler);
      return () => {
        subscribed = false;
        ipcRenderer.removeListener('audiocap:interrupted', handler);
      };
    },

    /**
     * Ask main to start a per-process capture for a picked window (#3198 PR 3).
     *
     * Named `start`, not `startAudiocap`: inside the namespace the latter reads
     * `audiocap.startAudiocap`.
     *
     * ADDED WITHIN CONTRACT 28 — #3198 PR 3 did not move `IPC_CONTRACT_VERSION`,
     * and `SPA_MIN_CONTRACT` stays 19. The renderer feature-detects
     * `typeof window.electron?.audiocap?.start !== 'function'`, so a shell without
     * this channel loses per-process audio and falls back to video-only, never to a
     * system mix (C9). Capability, not demand (#2967).
     *
     * A PASS-THROUGH THAT AUTHORISES NOTHING. Everything this call carries is
     * re-validated in main: the sender frame, the payload shape, the `window:`
     * prefix, and the id's presence in a live enumeration. The renderer cannot widen
     * a capture by lying here — the worst it can do is name a window it may already
     * name through the picker.
     */
    start: (sourceId: string, audioTargetToken?: string): Promise<AudiocapStartResult> =>
      audioTargetToken !== undefined
        ? ipcRenderer.invoke('audiocap:start', { sourceId, audioTargetToken })
        : ipcRenderer.invoke('audiocap:start', { sourceId }),

    /**
     * Enumerate active Linux PipeWire playback applications (Desktop #202,
     * contract 40). Returns main-minted opaque tokens and sanitized display
     * labels — never PIDs or PipeWire serials. Feature-detected by the renderer
     * so shells below 40 keep video-only on Linux (`SPA_MIN_CONTRACT` stays 19).
     */
    listTargets: (): Promise<AudiocapTargetListResult> =>
      ipcRenderer.invoke('audiocap:listTargets'),

    /**
     * End the live per-process capture (#3198 PR 3).
     *
     * Zero-argument: the renderer triggers, main decides what to reap. Added within
     * contract 28 like `start`, so feature-detect rather than demand -- a shell without
     * it falls back to the quit hooks, which is the pre-PR-3 behaviour.
     */
    stop: (): Promise<void> => ipcRenderer.invoke('audiocap:stop'),
  },
});

// Installed at module scope, immediately after the bridge, so the relay's
// `load` listener is registered before the document's load event can fire.
// Deferring this races app startup into an intermittent no-audio bug.
installAudiocapRelay(ipcRenderer, window);

// Type definitions for the exposed API
export interface ElectronAPI {
  getVersion: () => Promise<string>;
  getPlatform: () => Promise<string>;
  /** Tier 3 remote SPA: query the shell's IPC contract version for compatibility. */
  getIpcContract: () => Promise<number>;
  /**
   * Forensic build-tag observability (#920 §5.13, #939). Returns the CI build
   * tag baked into the packaged app (via forge `extraResource` `buildtag.json`)
   * or `'unknown'` for local dev builds. Read-only, information-only — knowing
   * the tag does not unlock any capability.
   */
  getBuildTag: () => Promise<string>;

  /**
   * #86 §3.7 (contract v35). `whoAmI` is the identity main gave this document at preload
   * evaluation; `onGenerationChanged` delivers only newer generations of that same
   * connection. A pre-35 shell has no `connection` namespace at all.
   */
  connection: {
    whoAmI: () => ConnectionIdentity | null;
    create: (origin: string) => Promise<ConnectionCreateResult>;
    activate: (serviceId: string) => Promise<boolean>;
    onGenerationChanged: (callback: (push: ConnectionGenerationPush) => void) => () => void;
    preferenceScope: () => Promise<PreferenceScope | null>;
    serviceDescriptor?: () => Promise<ServiceDescriptorSnapshot | null>;
    list?: () => Promise<ConnectionListResult>;
    open?: (serviceId: string) => Promise<ConnectionCreateResult>;
    checkReachability?: (serviceId: string) => Promise<ConnectionReachabilityResult>;
    setLabel?: (serviceId: string, label: string | null) => Promise<ConnectionMutationResult>;
    clearSignIn?: (serviceId: string) => Promise<ConnectionMutationResult>;
    forget?: (serviceId: string) => Promise<ConnectionMutationResult>;
  };

  /** Desktop #89 (contract v55/v58) & Self-Hosted#114 (contract v56): optional presentation bridge. */
  presentation?: {
    publish: (payload: PresentationPublishPayload) => Promise<boolean>;
    clear?: () => Promise<boolean>;
    getSnapshot: () => Promise<PresentationSnapshot>;
    activateTarget: (target: PresentationActivateTarget) => Promise<boolean>;
    routeAction?: (payload: PresentationRouteActionPayload) => Promise<boolean>;
    notify: (payload: PresentationNotifyPayload) => Promise<boolean>;
    onUpdated: (callback: (snapshot: PresentationSnapshot) => void) => () => void;
    onNavigate: (callback: (event: PresentationNavigateEvent) => void) => () => void;
    onAction?: (callback: (event: PresentationActionEvent) => void) => () => void;
  };

  /** Self-Hosted#113 (contract v59): device-global and per-(service, account) preferences. */
  preferences?: {
    getGlobal: () => Promise<unknown>;
    updateGlobal: (patch: unknown) => Promise<unknown>;
    readService: () => Promise<unknown>;
    writeService: (patch: unknown) => Promise<unknown>;
    listCopySources: () => Promise<unknown>;
    previewCopy: (payload: unknown) => Promise<unknown>;
    applyCopy: (payload: unknown) => Promise<unknown>;
    switchSettingsConnection: (serviceId: string, section: string) => Promise<boolean>;
    onGlobalUpdated: (callback: (snapshot: unknown) => void) => () => void;
    onOpenSection: (
      callback: (payload: { section: string; generation: number }) => void
    ) => () => void;
  };

  /** Split login credential (contract v51): absent on an older shell. */
  credential?: {
    claimRealm: (realm: string, apiBase: string) => Promise<RealmClaimResult>;
    recallAccount: (names: readonly string[], apiBase: string) => Promise<AccountRecall>;
    rememberAccount: (
      request: AccountRememberRequest,
      apiBase: string
    ) => Promise<AccountRememberResult>;
    confirmNewAccount: (apiBase: string) => Promise<boolean>;
    resetAccountMemory: () => Promise<boolean>;
  };

  /**
   * SPA self-heal (#753, ADR-0001): renderer requests the main process refetch
   * client config and reload the BrowserWindow once after a chunk-load failure.
   */
  spa: {
    requestSelfHeal: (payload: {
      reason: 'chunk-load' | 'chunk-import-rejected';
      url?: string;
    }) => Promise<void>;
  };

  getDesktopSources: () => Promise<DesktopSource[]>;
  writeClipboard: (text: string) => Promise<void>;
  getGPUInfo: () => Promise<GpuInfoResult | null>;
  getDisplayInfo: () => Promise<
    {
      width: number;
      height: number;
      refreshRate: number;
      scaleFactor: number;
      isPrimary: boolean;
      colorDepth: number;
      colorSpace: string;
    }[]
  >;
  getHardwareAcceleration: () => Promise<boolean>;
  setHardwareAcceleration: (enabled: boolean) => Promise<void>;
  getContentProtection: () => Promise<boolean>;
  setContentProtection: (enabled: boolean) => Promise<boolean>;
  relaunchApp: () => Promise<void>;
  quitApp: () => Promise<void>;

  // Call pop-out windows. Optional: absent on shells below IPC contract 44, so callers
  // feature-detect it and hide the pop-out controls when it is missing.
  pip?: {
    /** Pin or unpin one of this connection's pop-outs; `false` when main refuses. */
    setAlwaysOnTop: (id: string, flag: boolean) => Promise<boolean>;
    /** Show the main window on this connection's call; `false` when main refuses. */
    returnToCall: (id: string) => Promise<boolean>;
  };

  // Secure auth token management
  storeRefreshToken: (data: {
    refreshToken: string;
    rememberMe: boolean;
    apiBase: string;
    accessToken?: string;
    /** #86 T9: hashed in main into the connection's account key; never stored in clear. */
    serverUserId?: string;
    /** Main-issued nonce from `stageRegistrationE2EEKeys` for signup key adoption. */
    registrationNonce?: string;
  }) => Promise<CredentialOwner | { status: 'rejected' }>;
  restoreSession: () => Promise<RestoreSessionResult>;
  refreshToken: () => Promise<{
    status: string;
    rejected?: boolean;
    accessToken?: string;
    sessionId?: string;
    previousSessionId?: string;
    mfaChallengeToken?: string;
    mfaMethods?: string[];
    mfaRecoveryOnlyMethods?: string[];
    mfaWebauthnOptions?: unknown;
    mfaApiBase?: string;
    mfaDefaultMethod?: string;
  }>;
  clearTokens: (opts?: { keepDeepLinks?: boolean }) => Promise<void>;
  clearTokensIfOwner: (owner: CredentialOwner) => Promise<boolean | { status: 'rejected' }>;
  logout: (data?: { accessToken?: string }) => Promise<void>;
  getAuthCapabilities: () => Promise<{ persistAvailable: boolean }>;

  selfHosted: {
    probeServer: (input: SelfHostedProbeInput) => Promise<SelfHostedProbeResult>;
    /** Optional because a renderer can run in a shell below contract v39. */
    mediaEndpoint?: (url: string, allowPrompt: boolean) => Promise<SelfHostedMediaEndpointResult>;
  };

  // E2EE key persistence. Resolves true when the keys were persisted or
  // intentionally skipped (session-only / no safeStorage); false on a genuine
  // keychain/disk write failure (#1288).
  // Optional on shells below IPC contract v47; callers fall back gracefully.
  stageRegistrationE2EEKeys?: (data: {
    wrappingKeyBase64: string;
    preferencesKeyBase64: string;
    wrappedPrivateKeyBase64: string;
    credentialDescriptor?: string;
  }) => Promise<{ ok: true; registrationNonce: string } | { ok: false } | { status: 'rejected' }>;
  storeE2EEKeys: (data: {
    wrappingKeyBase64: string;
    preferencesKeyBase64: string;
    wrappedPrivateKeyBase64: string;
    credentialDescriptor?: string;
  }) => Promise<boolean | { status: 'rejected' }>;
  storeE2EEKeysIfOwner: (
    data: {
      wrappingKeyBase64: string;
      preferencesKeyBase64: string;
      wrappedPrivateKeyBase64: string;
      credentialDescriptor?: string;
    },
    owner: CredentialOwner
  ) => Promise<boolean | { status: 'rejected' }>;

  // Proactive token refresh event (#254)
  onTokenRefreshed: (callback: (data: TokenRefreshedData) => void) => () => void;

  // Bundled-SPA fallback diagnostic event (#830/#831)
  onConfigFetchFailed: (callback: (data: SpaFallbackDiagnostic) => void) => () => void;
  onInviteReceived: (callback: (data: { code: string }) => void) => () => void;
  inviteRendererReady: () => void;
  forgetDeepLinks: () => Promise<void>;
  onFriendCodeReceived: (callback: (data: { code: string }) => void) => () => void;
  friendRendererReady: () => void;
  onAccountErasureConfirmation: (
    callback: (data: { requestId: string; token: string }) => void
  ) => () => void;
  accountErasureRendererReady: () => void;

  // Machine ID for token theft detection
  getMachineId: (apiBase?: string) => Promise<string>;

  // System info for About page (#155 Tier 4)
  getSystemInfo: () => Promise<{
    platform: string;
    arch: string;
    electronVersion: string;
    chromiumVersion: string;
    nodeVersion: string;
  }>;

  // Developer Mode (REMOVE BEFORE BETA)
  getDeveloperMode: () => Promise<boolean>;
  setDeveloperMode: (enabled: boolean) => Promise<void>;

  // Auto-update (#155, #95)
  checkForUpdates: () => Promise<void>;
  downloadUpdate: () => Promise<string[]>;
  installUpdate: () => Promise<void>;
  getUpdateChannel?: () => Promise<UpdateChannelState>;
  setUpdateChannel?: (channel: UpdateChannel) => Promise<UpdateChannelSetResult>;
  onUpdateChannelChanged?: (callback: (event: UpdateChannelChangedEvent) => void) => () => void;
  getAutoUpdate?: () => Promise<AutoUpdateState>;
  setAutoUpdate?: (enabled: boolean) => Promise<AutoUpdateSetResult>;
  onUpdateAutoUpdateChanged?: (callback: (state: AutoUpdateState) => void) => () => void;
  getReleaseNotes?: (version: string) => Promise<ReleaseNotesResult>;
  savePendingUpdateRejoin?: (payload: Record<string, unknown>) => Promise<boolean>;
  consumePendingUpdateRejoin?: (userId: string) => Promise<Record<string, unknown> | null>;
  onUpdateAvailable: (
    callback: (info: { version: string; releaseNotes?: string; releaseDate?: string }) => void
  ) => () => void;
  onUpdateNotAvailable: (callback: (info: { version: string }) => void) => () => void;
  onUpdateDownloadProgress: (
    callback: (progress: {
      percent: number;
      transferred: number;
      total: number;
      bytesPerSecond: number;
    }) => void
  ) => () => void;
  onUpdateDownloaded: (callback: (info: { version: string }) => void) => () => void;
  onUpdateError: (
    callback: (error: {
      message: string;
      securityEvent?: boolean;
      subtype?: UpdateErrorSubtype;
    }) => void
  ) => () => void;
  onUpdateRollback: (
    callback: (data: { fromVersion: string; toVersion: string; message: string }) => void
  ) => () => void;
  getUpdateLogPath: () => Promise<string | null>;

  // OS permission management (#197)
  checkAllPermissions: () => Promise<Record<string, PermissionStatus>>;
  checkPermission: (type: string) => Promise<PermissionStatus>;
  requestPermission: (type: string) => Promise<PermissionStatus>;
  openPermissionSettings: (type: string) => Promise<void>;
  onPermissionChanged: (
    callback: (data: { type: string; status: PermissionStatus }) => void
  ) => () => void;

  // Desktop notification helpers (#175)
  setBadgeCount: (count: number) => Promise<void>;
  flashFrame: (flash: boolean) => Promise<void>;
  focusWindow: () => Promise<void>;

  // Status-aware tray (tray-status spec §4).
  /** Resolves `false` only when main's rate limit dropped the snapshot. */
  traySetStatus: (s: TrayStatusSnapshot) => Promise<boolean>;
  onTrayAction: (callback: (action: TrayAction) => void) => () => void;

  // Capture lease (#87 §3.9, contract 36). `onLeaseChanged` replays the last validated
  // state on subscribe; `onLeaseRevoked` does not.
  capture: {
    acquire: (input: CaptureAcquireInput) => Promise<CaptureAcquireResult>;
    release: (input: CaptureAcquireInput) => Promise<boolean>;
    onLeaseChanged: (callback: (state: CaptureLeaseState) => void) => () => void;
    onLeaseRevoked: (callback: (revoked: CaptureLeaseRevoked) => void) => () => void;
  };

  // Open an external URL via shell.openExternal (main process enforces
  // http/https/mailto protocol allowlist).
  openExternal: (url: string) => Promise<{
    ok: boolean;
    reason?: 'untrusted-sender' | 'invalid-protocol' | 'invalid-url';
  }>;

  // Guarded direct-device link preview IPC (Desktop #15, IPC contract 42).
  // Optional: absent on shells below contract 41, so callers feature-detect it.
  linkPreview?: {
    fetch: (request: LinkPreviewFetchRequest) => Promise<LinkPreviewFetchResult>;
    clearCache: () => Promise<void>;
  };

  // Save a decrypted image attachment to disk via a native Save-As dialog (#1729).
  saveImageAs: (
    bytes: ArrayBuffer,
    suggestedName: string
  ) => Promise<{
    ok: boolean;
    canceled?: boolean;
    reason?: 'untrusted-sender' | 'invalid-args' | 'too-large' | 'write-failed';
  }>;

  // Security-key window. Optional: absent on shells below IPC contract 43.
  webauthn?: {
    ceremony: (req: WebAuthnCeremonyRequest) => Promise<WebAuthnCeremonyResult>;
    cancel: () => Promise<void>;
  };

  // Open Stripe Checkout or the Customer Portal in the billing launcher (#1305).
  // Optional: absent on shells below IPC contract 32, so callers must
  // feature-detect it and hide paid controls when it is missing.
  openBilling?: (req: { kind: 'checkout' | 'portal'; url: string }) => Promise<{
    result:
      'success' | 'cancel' | 'already_subscribed' | 'returned' | 'closed' | 'load_failed' | 'busy';
  }>;

  // SSO loopback HTTP server bridge (#270, extended for Apple in #271)
  sso: {
    startLoopback: () => Promise<{ port: number; redirectURI: string }>;
    awaitCallback: (
      port: number
    ) => Promise<{ code: string; state: string; appleUserData?: string }>;
    cancelLoopback: (port: number) => void;
    appleSignIn: (apiBase: string, serviceInviteCode?: string) => Promise<AppleSignInResult>;
    appleCancel: () => void;
    googleSignIn: (apiBase: string, serviceInviteCode?: string) => Promise<SSOSignInResult>;
    googleCancel: () => void;
    // Optional: absent on shells below IPC contract v54.
    cvnetSignIn?: (apiBase: string, options: CVNetSSOSignInOptions) => Promise<SSOSignInResult>;
    cvnetCancel?: () => void;
    completeRegistration: (
      apiBase: string,
      payload: SSOCompleteRegistrationPayload
    ) => Promise<SSOCompletionResult>;
    completeLink: (
      apiBase: string,
      payload: SSOCompleteLinkPayload
    ) => Promise<SSOCompletionResult>;
    completeMFA: (apiBase: string, payload: SSOCompleteMFAPayload) => Promise<SSOCompletionResult>;
    // Optional by design: a shell older than IPC contract v21 does not expose
    // this channel, and the renderer's optional-chain guard degrades to the
    // pre-#2394 behaviour. Declaring it non-optional would make that documented
    // path type-invisible, so a refactor could drop the guard without a
    // compile error.
    abandonReservation?: () => Promise<boolean>;
    // Optional by design: a shell older than IPC contract v48 does not expose
    // this channel; the renderer degrades cleanly to DOB attestation.
    consumePendingAgeAssurance?: () => Promise<PendingSSOAgeAssurance | null>;
  };

  // Window chrome control surface (#806)
  window: {
    setClientBehavior: (cb: { toTray: string; toToolbar: string }) => Promise<void>;
    quit: () => Promise<void>;
    setTitleBarOverlayColor: (options: { color: string; symbolColor: string }) => Promise<void>;
    // Optional by design (the v21 `abandonReservation` precedent): a shell older
    // than IPC contract v29 does not expose it, and the renderer feature-detects
    // it (`utils/ui/uiZoom.ts` getZoomBridge) and keeps the legacy `--ui-scale`.
    setZoomFactor?: (factor: number) => void;
  };

  // Version + SPA hash surface (#806)
  version: {
    get: () => Promise<{ appVersion: string; spaHash: string | null }>;
    onChange: (callback: (data: { spaHash: string | null }) => void) => () => void;
  };

  // Attestation token bridge (#677)
  attestation: {
    getToken: () => Promise<string | null>;
    clearToken: () => Promise<void>;
  };

  // Force-check bridge (#677)
  updater: {
    forceCheckForUpdates: (reason: 'attestation_required' | 'user_triggered') => Promise<void>;
  };

  // SPA (UI) update axis — check for / load the latest remote UI without restart.
  spaUpdate: {
    checkForUpdate: () => Promise<{
      currentMode: 'remote' | 'bundled';
      remoteAvailable: boolean;
      newerBytesAvailable: boolean | null;
      reason: string;
    }>;
    reloadLatest: () => Promise<{
      mode: 'remote' | 'bundled';
      changed: boolean;
      rejected?: boolean;
    }>;
  };

  /**
   * Per-process screen-share audio (#3195). EVERY member is feature-detected on its
   * own — `typeof globalThis.electron?.audiocap?.<member> === 'function'` — because
   * each arrived in a different shell and `SPA_MIN_CONTRACT` stays 19: a renderer on
   * an older shell loses that one member's feature and nothing else. The contract
   * each arrived in is noted per member, so the version a shell must reach for a
   * given feature is read here rather than reconstructed from `ipcContract.ts`.
   */
  audiocap: {
    /**
     * Contract 27. Its value is the discriminator on the one-shot `window` message
     * that carries the relay's main-world `MessagePort`.
     */
    getPortMessageTag: () => string;
    /** Contract 28. Field-copied: the callback receives a new `{ perProcessAudio }`. */
    onCapability: (callback: (data: { perProcessAudio: boolean }) => void) => () => void;
    /**
     * Contract 30 (#3394 PR 2). Validated and field-copied: the callback receives a
     * new `{ generation, reason }`, and a reason outside the shared anchor never
     * arrives. A shell below 30 simply does not tell the user.
     */
    onInterrupted: (callback: (data: AudiocapInterrupted) => void) => () => void;
    /**
     * #3198 PR 3. Shipped inside contract 28 without a bump, so a v28 shell may
     * lack it — feature-detection, not the contract number, is the only test.
     */
    start: (sourceId: string, audioTargetToken?: string) => Promise<AudiocapStartResult>;
    /** Contract 40 (Desktop #202). Enumerate active Linux PipeWire playback apps. */
    listTargets: () => Promise<AudiocapTargetListResult>;
    /** #3198 PR 3. Zero-argument; shipped inside contract 28 like `start`. */
    stop: () => Promise<void>;
  };
}

declare global {
  var electron: ElectronAPI;
  interface Window {
    electron: ElectronAPI;
  }
}
