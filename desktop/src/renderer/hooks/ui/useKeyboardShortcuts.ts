import { useEffect } from 'react';
import { keyboardShortcutService } from '../../services/system/keyboardShortcutService';
import { useSettingsOverlayStore } from '../../stores/ui/settingsOverlayStore';
import { useKeyboardShortcutStore } from '../../stores/ui/keyboardShortcutStore';
import { useChannelStore } from '../../stores/chat/channelStore';
import { useUnreadStore } from '../../stores/chat/unreadStore';
import { useVoiceStore } from '../../stores/voice/voiceStore';
import { isChannelMuted } from '../../stores/ui/notificationPrefsStore';
import type { Channel } from '../../types/chat';

/**
 * Prev/Next Unread must honor mutes. A muted channel keeps its count in the
 * unread store (so un-muting reveals the badge without a refetch) but renders
 * no unread indicator, so unread navigation must skip it, mirroring the
 * visibility gate ChannelList applies to badges (#84 / epic #1029 close audit,
 * P2 review follow-up). Without this, Prev/Next Unread can jump to a muted
 * channel that shows nothing.
 */
function channelHasVisibleUnread(channel: Channel, unreadCounts: Map<string, number>): boolean {
  return (unreadCounts.get(channel.id) || 0) > 0 && !isChannelMuted(channel.id, channel.server_id);
}

/**
 * Mute or deafen with the same call as the toolbar button. The store setters change
 * only the UI flags, while voiceService also pauses the call audio and keeps
 * moderator and media-policy locks.
 */
async function toggleInCall(action: 'toggleMute' | 'toggleDeafen'): Promise<void> {
  try {
    const { voiceService } = await import('../../services/voice/voiceService');
    // Checked after the import, so a call that ended meanwhile is not changed.
    if (useVoiceStore.getState().activeChannelId) await voiceService[action]();
  } catch {
    console.error(`[shortcuts] ${action} failed`);
  }
}

/**
 * Starts the shortcut service and registers mute and deafen. AuthenticatedLayout calls
 * it once, so both work on every signed-in page, not only in MainView.
 */
export function useVoiceShortcuts(): void {
  useEffect(() => {
    keyboardShortcutService.init();
    keyboardShortcutService.registerHandler('toggle-mute', () => void toggleInCall('toggleMute'));
    keyboardShortcutService.registerHandler(
      'toggle-deafen',
      () => void toggleInCall('toggleDeafen')
    );
    return () => keyboardShortcutService.destroy();
  }, []);
}

/** The shortcuts that act on MainView, registered only while it is mounted. */
const MAIN_VIEW_SHORTCUTS = [
  'channel-switcher',
  'nav-channel-up',
  'nav-channel-down',
  'nav-unread-up',
  'nav-unread-down',
  'close-modal',
  'search',
  'shortcut-overlay',
  'open-settings',
];

/**
 * Registers the MainView shortcut handlers. The cleanup removes only these, because
 * useVoiceShortcuts owns the service and its handlers must outlive MainView.
 */
export function useKeyboardShortcuts(): void {
  useEffect(() => {
    const service = keyboardShortcutService;

    // Navigation
    service.registerHandler('channel-switcher', () => {
      useKeyboardShortcutStore.getState().openChannelSwitcher();
    });

    service.registerHandler('nav-channel-up', () => {
      const { channels, activeChannelId, setActiveChannel } = useChannelStore.getState();
      const textChannels = channels.filter((c) => c.type === 'text');
      const idx = textChannels.findIndex((c) => c.id === activeChannelId);
      if (idx > 0) setActiveChannel(textChannels[idx - 1].id);
    });

    service.registerHandler('nav-channel-down', () => {
      const { channels, activeChannelId, setActiveChannel } = useChannelStore.getState();
      const textChannels = channels.filter((c) => c.type === 'text');
      const idx = textChannels.findIndex((c) => c.id === activeChannelId);
      if (idx >= 0 && idx < textChannels.length - 1) setActiveChannel(textChannels[idx + 1].id);
    });

    service.registerHandler('nav-unread-up', () => {
      const { channels, activeChannelId, setActiveChannel } = useChannelStore.getState();
      const unreadCounts = useUnreadStore.getState().unreadCounts;
      const textChannels = channels.filter((c) => c.type === 'text');
      const idx = textChannels.findIndex((c) => c.id === activeChannelId);
      // Search backwards for next unread
      for (let i = idx - 1; i >= 0; i--) {
        if (channelHasVisibleUnread(textChannels[i], unreadCounts)) {
          setActiveChannel(textChannels[i].id);
          return;
        }
      }
      // Wrap around from end
      for (let i = textChannels.length - 1; i > idx; i--) {
        if (channelHasVisibleUnread(textChannels[i], unreadCounts)) {
          setActiveChannel(textChannels[i].id);
          return;
        }
      }
    });

    service.registerHandler('nav-unread-down', () => {
      const { channels, activeChannelId, setActiveChannel } = useChannelStore.getState();
      const unreadCounts = useUnreadStore.getState().unreadCounts;
      const textChannels = channels.filter((c) => c.type === 'text');
      const idx = textChannels.findIndex((c) => c.id === activeChannelId);
      // Search forward for next unread
      for (let i = idx + 1; i < textChannels.length; i++) {
        if (channelHasVisibleUnread(textChannels[i], unreadCounts)) {
          setActiveChannel(textChannels[i].id);
          return;
        }
      }
      // Wrap around from start
      for (let i = 0; i < idx; i++) {
        if (channelHasVisibleUnread(textChannels[i], unreadCounts)) {
          setActiveChannel(textChannels[i].id);
          return;
        }
      }
    });

    service.registerHandler('close-modal', () => {
      const store = useKeyboardShortcutStore.getState();
      if (store.overlayOpen) store.closeOverlay();
      if (store.channelSwitcherOpen) store.closeChannelSwitcher();
    });

    // Messaging
    service.registerHandler('search', () => {
      globalThis.dispatchEvent(new CustomEvent('concord:toggle-search'));
    });

    // App
    service.registerHandler('shortcut-overlay', () => {
      useKeyboardShortcutStore.getState().toggleOverlay();
    });

    service.registerHandler('open-settings', () => {
      useSettingsOverlayStore.getState().openSettings('app');
    });

    return () => MAIN_VIEW_SHORTCUTS.forEach((id) => service.unregisterHandler(id));
  }, []);
}
