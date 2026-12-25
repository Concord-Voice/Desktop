import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  requestUpdateInstall,
  confirmUpdateInstallWithVoiceRecovery,
} from '@/renderer/services/system/updateInstallGuard';
import { useVoiceStore } from '@/renderer/stores/voice/voiceStore';
import { useUserStore } from '@/renderer/stores/auth/userStore';
import { useChannelStore } from '@/renderer/stores/chat/channelStore';
import { useServerStore } from '@/renderer/stores/chat/serverStore';
import { useUpdateStatusStore } from '@/renderer/stores/ui/updateStatusStore';

describe('updateInstallGuard', () => {
  const mockInstallUpdate = vi.fn();
  const mockSavePendingUpdateRejoin = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    useUpdateStatusStore.getState().reset();
    useVoiceStore.setState({
      connectionState: 'disconnected',
      activeChannelId: null,
      isDMCall: false,
      channelServerById: {},
      activeDMCalls: {},
    });
    useUserStore.setState({
      user: {
        id: 'user-1',
        username: 'alice',
        display_name: 'Alice',
        email: 'alice@example.com',
      } as never,
    });
    useServerStore.setState({
      servers: [{ id: 'srv-1', name: 'Main Server' } as never],
      activeServerId: 'srv-1',
    });
    useChannelStore.setState({
      channels: [{ id: 'ch-1', server_id: 'srv-1', name: 'Lounge', type: 'voice' } as never],
    });
    mockSavePendingUpdateRejoin.mockResolvedValue(true);

    (window as unknown as { electron: Record<string, unknown> }).electron = {
      ...(window as unknown as { electron?: Record<string, unknown> }).electron,
      installUpdate: mockInstallUpdate,
      savePendingUpdateRejoin: mockSavePendingUpdateRejoin,
    };
  });

  it('calls installUpdate immediately when not in a voice call', () => {
    requestUpdateInstall();
    expect(mockInstallUpdate).toHaveBeenCalledTimes(1);
    expect(useUpdateStatusStore.getState().voiceRestartConfirmOpen).toBe(false);
  });

  it('opens confirmation dialog instead of installing when in an active voice call', () => {
    useVoiceStore.setState({
      connectionState: 'connected',
      activeChannelId: 'ch-1',
    });

    requestUpdateInstall();
    expect(mockInstallUpdate).not.toHaveBeenCalled();
    expect(useUpdateStatusStore.getState().voiceRestartConfirmOpen).toBe(true);
  });

  it('saves pending rejoin intent and calls installUpdate on confirm', async () => {
    useUpdateStatusStore.getState().setDownloaded('0.9.0');
    useUpdateStatusStore.getState().setVoiceRestartConfirmOpen(true);
    useVoiceStore.setState({
      connectionState: 'connected',
      activeChannelId: 'ch-1',
      isDMCall: false,
    });

    await confirmUpdateInstallWithVoiceRecovery();
    expect(useUpdateStatusStore.getState().voiceRestartConfirmOpen).toBe(false);
    expect(mockSavePendingUpdateRejoin).toHaveBeenCalledWith({
      userId: 'user-1',
      scope: 'server_channel',
      serverId: 'srv-1',
      serverName: 'Main Server',
      channelId: 'ch-1',
      channelName: 'Lounge',
      targetVersion: '0.9.0',
    });
    expect(mockInstallUpdate).toHaveBeenCalledTimes(1);
  });

  it('still installs when savePendingUpdateRejoin rejects', async () => {
    mockSavePendingUpdateRejoin.mockRejectedValueOnce(new Error('disk full'));
    useUpdateStatusStore.getState().setDownloaded('0.9.0');
    useVoiceStore.setState({
      connectionState: 'connected',
      activeChannelId: 'ch-1',
      isDMCall: false,
    });

    await confirmUpdateInstallWithVoiceRecovery();
    expect(mockInstallUpdate).toHaveBeenCalledTimes(1);
  });

  it('prefers voice.activeServerId/activeChannelName and clears pending rejoin if installUpdate returns false', async () => {
    const mockConsumePendingUpdateRejoin = vi.fn().mockResolvedValue(null);
    (window as unknown as { electron: Record<string, unknown> }).electron = {
      ...(window as unknown as { electron?: Record<string, unknown> }).electron,
      installUpdate: vi.fn().mockResolvedValue(false),
      savePendingUpdateRejoin: mockSavePendingUpdateRejoin,
      consumePendingUpdateRejoin: mockConsumePendingUpdateRejoin,
    };
    useUpdateStatusStore.getState().setDownloaded('0.9.1');
    useVoiceStore.setState({
      connectionState: 'connected',
      activeChannelId: 'ch-other',
      activeServerId: 'srv-1',
      activeChannelName: 'Ops Room',
      isDMCall: false,
    });
    useServerStore.setState({
      servers: [{ id: 'srv-1', name: 'Main Server' } as never],
      activeServerId: 'srv-viewed-not-voice',
    });

    await confirmUpdateInstallWithVoiceRecovery();
    expect(mockSavePendingUpdateRejoin).toHaveBeenCalledWith(
      expect.objectContaining({
        serverId: 'srv-1',
        channelId: 'ch-other',
        channelName: 'Ops Room',
      })
    );
    expect(mockConsumePendingUpdateRejoin).toHaveBeenCalledWith('user-1');
  });
});
