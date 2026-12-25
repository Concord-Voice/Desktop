import { describe, it, expect, beforeEach, vi } from 'vitest';
import { hydratePostLogin } from '@/renderer/services/system/postLoginHydration';
import { useUserStore } from '@/renderer/stores/auth/userStore';
import { useChannelStore } from '@/renderer/stores/chat/channelStore';
import { useDMStore } from '@/renderer/stores/chat/dmStore';
import { useServerStore } from '@/renderer/stores/chat/serverStore';
import { useVoiceStore } from '@/renderer/stores/voice/voiceStore';
import { useSubscriptionStore } from '@/renderer/stores/auth/subscriptionStore';
import { preferencesSyncService } from '@/renderer/services/system/preferencesSync';
import { savedGifsSyncService } from '@/renderer/services/system/savedGifsSync';
import { friendOrgSyncService } from '@/renderer/services/system/friendOrgSync';
import { presenceOverrideSyncService } from '@/renderer/services/system/presenceOverrideSync';
import { linkPreviewPolicySyncService } from '@/renderer/services/system/linkPreviewPolicySync';
import { clientConfigService } from '@/renderer/services/system/clientConfigService';
import * as notificationPrefsService from '@/renderer/services/system/notificationPrefsService';

describe('postLoginHydration — update recovery prompt seeding', () => {
  const mockConsume = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(preferencesSyncService, 'init').mockImplementation(() => {});
    vi.spyOn(preferencesSyncService, 'startWatching').mockImplementation(() => {});
    vi.spyOn(preferencesSyncService, 'fetchAndApply').mockResolvedValue({
      readFailed: false,
      legacyLinkPreviewCandidate: null,
      expectedPreferencesVersion: null,
    } as never);
    vi.spyOn(clientConfigService, 'refreshServerCapabilities').mockResolvedValue(undefined);
    vi.spyOn(linkPreviewPolicySyncService, 'hydrate').mockResolvedValue(undefined);
    vi.spyOn(savedGifsSyncService, 'startWatching').mockImplementation(() => {});
    vi.spyOn(savedGifsSyncService, 'fetchAndApply').mockResolvedValue(undefined);
    vi.spyOn(friendOrgSyncService, 'startWatching').mockImplementation(() => {});
    vi.spyOn(friendOrgSyncService, 'fetchAndApply').mockResolvedValue(true);
    vi.spyOn(presenceOverrideSyncService, 'fetchAndApply').mockResolvedValue(true);
    vi.spyOn(notificationPrefsService, 'tryHydrateNotificationPrefs').mockResolvedValue(undefined);
    vi.spyOn(useSubscriptionStore.getState(), 'hydrate').mockResolvedValue(undefined);

    useUserStore.setState({
      user: { id: 'user-1', username: 'alice', display_name: 'Alice' } as never,
    });
    useServerStore.setState({
      servers: [{ id: 'srv-1', name: 'Main Server' } as never],
      activeServerId: 'srv-1',
    });
    useChannelStore.setState({
      channels: [{ id: 'ch-1', server_id: 'srv-1', name: 'Lounge', type: 'voice' } as never],
    });
    useDMStore.setState({
      conversations: [{ id: 'conv-1', name: 'Bob', isGroup: false } as never],
    });
    useVoiceStore.setState({
      connectionState: 'disconnected',
      activeChannelId: null,
      softDisconnectPrompt: null,
    });

    (window as unknown as { electron: Record<string, unknown> }).electron = {
      ...(window as unknown as { electron?: Record<string, unknown> }).electron,
      consumePendingUpdateRejoin: mockConsume,
    };
  });

  it('seeds a server_channel update_recovery prompt muted by default', async () => {
    mockConsume.mockResolvedValueOnce({
      serviceId: 'saas',
      userId: 'user-1',
      scope: 'server_channel',
      serverId: 'srv-1',
      serverName: 'Old Name',
      channelId: 'ch-1',
      channelName: 'Old Channel',
      targetVersion: '0.7.0',
      savedAt: 1_700_000_000_000,
    });

    await hydratePostLogin();
    const prompt = useVoiceStore.getState().softDisconnectPrompt;
    expect(prompt).toMatchObject({
      scope: 'server_channel',
      serverId: 'srv-1',
      serverName: 'Main Server',
      channelId: 'ch-1',
      channelName: 'Lounge',
      mode: 'update_recovery',
      coldStart: true,
      privacyIntent: { joinType: 'channel', isMuted: true, isDeafened: false },
    });
  });

  it('seeds a dm_call update_recovery prompt muted by default', async () => {
    mockConsume.mockResolvedValueOnce({
      serviceId: 'saas',
      userId: 'user-1',
      scope: 'dm_call',
      conversationId: 'conv-1',
      conversationName: 'Old Bob',
      isGroup: false,
      callId: 'call-9',
      targetVersion: '0.7.0',
      savedAt: 1_700_000_000_000,
    });

    await hydratePostLogin();
    const prompt = useVoiceStore.getState().softDisconnectPrompt;
    expect(prompt).toMatchObject({
      scope: 'dm_call',
      conversationId: 'conv-1',
      conversationName: 'Bob',
      isGroup: false,
      callId: 'call-9',
      mode: 'update_recovery',
      coldStart: true,
      privacyIntent: { joinType: 'dm', isMuted: true, isDeafened: false },
    });
  });

  it('drops server_channel prompt if the server is no longer in hydrated servers', async () => {
    mockConsume.mockResolvedValueOnce({
      serviceId: 'saas',
      userId: 'user-1',
      scope: 'server_channel',
      serverId: 'srv-removed',
      serverName: 'Removed',
      channelId: 'ch-9',
      channelName: 'Old',
      targetVersion: '0.7.0',
      savedAt: 1_700_000_000_000,
    });

    await hydratePostLogin();
    expect(useVoiceStore.getState().softDisconnectPrompt).toBeNull();
  });

  it('ignores malformed payloads and skips when already in a call', async () => {
    mockConsume.mockResolvedValueOnce({ bad: true });
    await hydratePostLogin();
    expect(useVoiceStore.getState().softDisconnectPrompt).toBeNull();

    mockConsume.mockClear();
    useVoiceStore.setState({ connectionState: 'connected', activeChannelId: 'ch-1' });
    await hydratePostLogin();
    expect(mockConsume).not.toHaveBeenCalled();
  });
});
