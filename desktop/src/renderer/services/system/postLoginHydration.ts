/**
 * postLoginHydration (#1297)
 *
 * Single home for the post-login user-state hydration cluster that was
 * previously duplicated inline in Login.completeLoginFromResponse and
 * App.tsx's session-restore path. Every login path uses this same cluster:
 * password/MFA/WebAuthn and session restore invoke it directly, while SSO
 * deliberately defers it until App's eager passphrase-unlock callback has
 * initialized E2EE.
 */

import { preferencesSyncService, type PreferencesSyncDeps } from './preferencesSync';
import { savedGifsSyncService } from './savedGifsSync';
import { friendOrgSyncService } from './friendOrgSync';
import { presenceOverrideSyncService } from './presenceOverrideSync';
import { linkPreviewPolicySyncService } from './linkPreviewPolicySync';
import { clientConfigService } from './clientConfigService';
import { tryHydrateNotificationPrefs } from './notificationPrefsService';
import { useSubscriptionStore } from '../../stores/auth/subscriptionStore';
import { useUserStore } from '../../stores/auth/userStore';
import { useChannelStore } from '../../stores/chat/channelStore';
import { useDMStore } from '../../stores/chat/dmStore';
import { rehydrateEncryptedDrafts } from '../../stores/chat/draftMessageStore';
import { useServerStore } from '../../stores/chat/serverStore';
import { useVoiceStore } from '../../stores/voice/voiceStore';
import { adoptSyncedAppearance, savedAppearance } from '../../stores/ui/draftSettingsStore';
import { useLayoutStore } from '../../stores/ui/layoutStore';
import type { PendingVoiceRejoinRecord } from '../../../main/pendingVoiceRejoin';
import {
  beginPostLoginHydrationGuard,
  captureAuthLifecycle,
  type HydrationLifecycleGuard,
} from './postLoginHydrationLifecycle';

/** Build the dependency bag for preferencesSyncService — extracted to reduce nesting depth. */
export function buildPreferencesSyncDeps(): PreferencesSyncDeps {
  return {
    getAppearance: savedAppearance,
    setAppearance: adoptSyncedAppearance,
    getLayout: () => {
      const s = useLayoutStore.getState();
      return {
        sidebarProfiles: s.sidebarProfiles,
        sidebarLayoutsDecoupled: s.sidebarLayoutsDecoupled,
        serverBarHeight: s.serverBarHeight,
        folderBarHeight: s.folderBarHeight,
        serverFolders: s.serverFolders,
        serverOrder: s.serverOrder,
      };
    },
    setLayout: (patch) => useLayoutStore.setState(patch),
    applySidebarPreferences: (profiles, decoupled) =>
      useLayoutStore.getState().applySidebarPreferences(profiles, decoupled),
  };
}

/**
 * Hydrate all post-login user state — preferences, saved GIFs, notification mute
 * prefs, and the entitlement capability set — in one place so every login path
 * hydrates the same state. Password/MFA/WebAuthn invoke it through
 * Login.completeLoginFromResponse, session restore invokes it in App.tsx, and
 * SSO invokes it from App only after SSOEagerUnlock initializes E2EE.
 * Extracted verbatim from the prior completeLoginFromResponse cluster (#1297).
 */
async function hydrateConnectionAndGlobalPrefs(
  guard: HydrationLifecycleGuard,
  isCurrent: () => boolean
): Promise<void> {
  const { connectionVaultSyncService } = await import('./connectionVaultSync');
  if (!isCurrent()) return;
  await connectionVaultSyncService.hydrateIfOptedIn(guard);
  if (!isCurrent()) return;
  const { hydrateClientGlobalPreferences, startClientGlobalPreferencesListener } =
    await import('./clientGlobalPreferencesSync');
  if (!isCurrent()) return;
  startClientGlobalPreferencesListener();
  await hydrateClientGlobalPreferences();
}

export async function hydratePostLogin(existingGuard?: HydrationLifecycleGuard): Promise<void> {
  const guard = existingGuard ?? beginPostLoginHydrationGuard();
  const isCurrent = guard.isCurrent;

  if (!isCurrent()) return;
  preferencesSyncService.init(buildPreferencesSyncDeps());
  if (!isCurrent()) return;
  // Watch immediately so a delayed startup 401 keeps its retry timer. General
  // saves wait for the source read and for any legacy policy to be protected.
  preferencesSyncService.startWatching(true);
  const preferences = await preferencesSyncService.fetchAndApply(guard);
  if (!isCurrent()) return;
  await clientConfigService.refreshServerCapabilities();
  if (!isCurrent()) return;
  await linkPreviewPolicySyncService.hydrate({
    guard,
    readFailed: preferences.readFailed,
    legacyCandidate: preferences.legacyLinkPreviewCandidate,
    expectedPreferencesVersion: preferences.expectedPreferencesVersion,
  });
  if (!isCurrent()) return;
  await hydrateConnectionAndGlobalPrefs(guard, isCurrent);
  if (!isCurrent()) return;

  savedGifsSyncService.startWatching();
  if (!isCurrent()) return;
  await savedGifsSyncService.fetchAndApply(guard);

  if (!isCurrent()) return;
  friendOrgSyncService.startWatching();
  if (!isCurrent()) return;
  const friendOrgHydrationIsCurrent = await friendOrgSyncService.fetchAndApply();
  if (!isCurrent() || !friendOrgHydrationIsCurrent) return;

  const presenceOverrideHydrationIsCurrent = await presenceOverrideSyncService.fetchAndApply();
  if (!isCurrent() || !presenceOverrideHydrationIsCurrent) return;

  await tryHydrateNotificationPrefs(guard);
  if (!isCurrent()) return;
  await useSubscriptionStore.getState().hydrate(guard);
  if (!isCurrent()) return;
  await rehydrateEncryptedDrafts(guard);
  if (!isCurrent()) return;
  await maybeSeedUpdateRecoveryPrompt(guard);
}

const UPDATE_RECOVERY_TTL_MS = 10 * 60 * 1000;

function parsePendingUpdateRejoin(raw: unknown): PendingVoiceRejoinRecord | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.savedAt !== 'number' || !Number.isFinite(r.savedAt)) return null;
  if (typeof r.userId !== 'string' || typeof r.targetVersion !== 'string') return null;
  if (typeof r.serviceId !== 'string') return null;
  if (r.scope === 'server_channel') {
    if (
      typeof r.serverId !== 'string' ||
      typeof r.serverName !== 'string' ||
      typeof r.channelId !== 'string' ||
      typeof r.channelName !== 'string'
    ) {
      return null;
    }
    return r as unknown as PendingVoiceRejoinRecord;
  }
  if (r.scope === 'dm_call') {
    if (
      typeof r.conversationId !== 'string' ||
      !(r.conversationName === null || typeof r.conversationName === 'string') ||
      typeof r.isGroup !== 'boolean' ||
      !(r.callId === null || typeof r.callId === 'string')
    ) {
      return null;
    }
    return r as unknown as PendingVoiceRejoinRecord;
  }
  return null;
}

export async function maybeSeedUpdateRecoveryPrompt(guard: {
  isCurrent: () => boolean;
}): Promise<void> {
  const consume = globalThis.electron?.consumePendingUpdateRejoin;
  if (typeof consume !== 'function') return;
  const userId = useUserStore.getState().user?.id;
  if (!userId) return;
  const initialVoice = useVoiceStore.getState();
  if (
    initialVoice.connectionState !== 'disconnected' ||
    initialVoice.activeChannelId !== null ||
    initialVoice.softDisconnectPrompt !== null
  ) {
    return;
  }

  let rawRecord: unknown;
  try {
    rawRecord = await consume(userId);
  } catch {
    return;
  }
  const record = parsePendingUpdateRejoin(rawRecord);
  if (!record || !guard.isCurrent()) return;

  const voice = useVoiceStore.getState();
  if (
    voice.connectionState !== 'disconnected' ||
    voice.activeChannelId !== null ||
    voice.softDisconnectPrompt !== null
  ) {
    return;
  }

  const authGeneration = captureAuthLifecycle().authGeneration;
  const disconnectedAt = new Date(record.savedAt).toISOString();
  const disconnectExpiresAt = new Date(record.savedAt + UPDATE_RECOVERY_TTL_MS).toISOString();

  if (record.scope === 'server_channel') {
    const servers = useServerStore.getState().servers;
    const server = servers.find((s) => s.id === record.serverId);
    if (servers.length > 0 && !server) return;
    const channel = useChannelStore.getState().channels.find((c) => c.id === record.channelId);
    voice.setSoftDisconnectPrompt({
      scope: 'server_channel',
      serverId: record.serverId,
      serverName: server?.name ?? record.serverName,
      channelId: record.channelId,
      channelName: channel?.name ?? record.channelName,
      disconnectedAt,
      disconnectExpiresAt,
      coldStart: true,
      privacyIntent: { joinType: 'channel', isMuted: true, isDeafened: false },
      authGeneration,
      mode: 'update_recovery',
      fromUpdateRecovery: true,
    });
    return;
  }

  const conversations = useDMStore.getState().conversations;
  const conv = conversations.find((c) => c.id === record.conversationId);
  if (conversations.length > 0 && !conv) return;
  voice.setSoftDisconnectPrompt({
    scope: 'dm_call',
    conversationId: record.conversationId,
    conversationName: conv?.name ?? record.conversationName,
    isGroup: record.isGroup,
    callId: record.callId,
    disconnectedAt,
    disconnectExpiresAt,
    coldStart: true,
    privacyIntent: { joinType: 'dm', isMuted: true, isDeafened: false },
    authGeneration,
    mode: 'update_recovery',
    fromUpdateRecovery: true,
  });
}
