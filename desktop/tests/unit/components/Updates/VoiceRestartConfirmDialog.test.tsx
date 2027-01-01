import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '../../../test-utils';
import VoiceRestartConfirmDialog from '@/renderer/components/Updates/VoiceRestartConfirmDialog';
import { useUpdateStatusStore } from '@/renderer/stores/ui/updateStatusStore';
import { useVoiceStore } from '@/renderer/stores/voice/voiceStore';
import { useChannelStore } from '@/renderer/stores/chat/channelStore';
import { useServerStore } from '@/renderer/stores/chat/serverStore';
import { useUserStore } from '@/renderer/stores/auth/userStore';

describe('VoiceRestartConfirmDialog', () => {
  const mockInstallUpdate = vi.fn();
  const mockSavePendingUpdateRejoin = vi.fn().mockResolvedValue(true);

  beforeEach(() => {
    vi.clearAllMocks();
    useUpdateStatusStore.getState().reset();
    useVoiceStore.setState({
      connectionState: 'connected',
      activeChannelId: 'ch-1',
      isDMCall: false,
      channelServerById: { 'ch-1': 'srv-1' },
      activeDMCalls: {},
    });
    useServerStore.setState({
      servers: [{ id: 'srv-1', name: 'HQ' } as never],
      activeServerId: 'srv-1',
    });
    useChannelStore.setState({
      channels: [{ id: 'ch-1', server_id: 'srv-1', name: 'General', type: 'voice' } as never],
    });
    useUserStore.setState({
      user: {
        id: 'user-1',
        username: 'alice',
        display_name: 'Alice',
        email: 'alice@example.com',
      } as never,
    });
    (window as unknown as { electron: Record<string, unknown> }).electron = {
      ...(window as unknown as { electron?: Record<string, unknown> }).electron,
      installUpdate: mockInstallUpdate,
      savePendingUpdateRejoin: mockSavePendingUpdateRejoin,
    };
  });

  it('closes without installing when Stay in Call is clicked', () => {
    useUpdateStatusStore.getState().setVoiceRestartConfirmOpen(true);
    render(<VoiceRestartConfirmDialog />);

    expect(screen.getByText('General in HQ')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Stay in Call' }));
    expect(useUpdateStatusStore.getState().voiceRestartConfirmOpen).toBe(false);
    expect(mockInstallUpdate).not.toHaveBeenCalled();
  });

  it.each([
    ['the keyboard', 0],
    ['a single click', 1],
  ])('saves recovery intent and installs on Restart & Update with %s', async (_how, detail) => {
    useUpdateStatusStore.getState().setDownloaded('0.9.0');
    useUpdateStatusStore.getState().setVoiceRestartConfirmOpen(true);
    render(<VoiceRestartConfirmDialog />);

    fireEvent.click(screen.getByRole('button', { name: 'Restart & Update' }), { detail });
    await waitFor(() => {
      expect(mockSavePendingUpdateRejoin).toHaveBeenCalledTimes(1);
      expect(mockInstallUpdate).toHaveBeenCalledTimes(1);
    });
  });

  it('ignores the second click of a double-click that opened the prompt', () => {
    useUpdateStatusStore.getState().setVoiceRestartConfirmOpen(true);
    render(<VoiceRestartConfirmDialog />);

    fireEvent.click(screen.getByRole('button', { name: 'Restart & Update' }), { detail: 2 });
    expect(useUpdateStatusStore.getState().voiceRestartConfirmOpen).toBe(true);
    expect(mockSavePendingUpdateRejoin).not.toHaveBeenCalled();
    expect(mockInstallUpdate).not.toHaveBeenCalled();
  });

  it('isolates the call name so its text direction cannot reorder the warning', () => {
    useChannelStore.setState({
      channels: [{ id: 'ch-1', server_id: 'srv-1', name: '\u202EGeneral', type: 'voice' } as never],
    });
    useUpdateStatusStore.getState().setVoiceRestartConfirmOpen(true);
    render(<VoiceRestartConfirmDialog />);

    expect(screen.getByText('\u202EGeneral in HQ').tagName).toBe('BDI');
  });
});
