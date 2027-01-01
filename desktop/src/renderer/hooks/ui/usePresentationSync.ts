import { useEffect } from 'react';
import {
  MAX_PRESENTATION_COMMUNITIES,
  MAX_PRESENTATION_COUNT,
  MAX_PRESENTATION_DMS,
  MAX_PRESENTATION_NAME_LENGTH,
  sanitizePresentationText,
  type PresentationPublishCommunity,
  type PresentationPublishDm,
  type PresentationPublishPayload,
} from '../../../shared/presentationIndex';
import { bootConnection } from '../../services/system/bootConnection';
import { useAuthStore } from '../../stores/auth/authStore';
import { useUserStore } from '../../stores/auth/userStore';
import { useDMStore, type DMConversation } from '../../stores/chat/dmStore';
import { useServerStore } from '../../stores/chat/serverStore';
import { useUnreadStore } from '../../stores/chat/unreadStore';
import { useConnectionStore } from '../../stores/ui/connectionStore';
import {
  isEntryCurrentlyMuted,
  isServerUnreadVisible,
  useNotificationPrefsStore,
} from '../../stores/ui/notificationPrefsStore';
import { useNotificationNavigationStore } from '../../stores/ui/notificationNavigationStore';
import { usePresentationStore } from '../../stores/ui/presentationStore';

const PUBLISH_DEBOUNCE_MS = 150;

function clampCount(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return Math.min(MAX_PRESENTATION_COUNT, Math.floor(raw));
}

function dmDisplayName(conv: DMConversation, currentUserId: string): string {
  if (conv.isGroup) {
    const joined = conv.participants.map((p) => p.displayName || p.username).join(', ');
    return sanitizePresentationText(conv.name || joined || 'Group', MAX_PRESENTATION_NAME_LENGTH);
  }
  const other = conv.participants.find((p) => p.userId !== currentUserId);
  return sanitizePresentationText(
    other?.displayName || other?.username || 'Unknown',
    MAX_PRESENTATION_NAME_LENGTH
  );
}

function dmLastActivityMs(conv: DMConversation): number {
  const raw = conv.lastMessage?.createdAt ?? conv.createdAt;
  if (!raw) return 0;
  const parsed = Date.parse(raw);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
}

/** Build this connection's bounded presentation payload from local renderer stores. */
export function buildPresentationPublishPayload(): PresentationPublishPayload {
  const { servers } = useServerStore.getState();
  const { conversations } = useDMStore.getState();
  const { serverUnreadSet, serverUnreadPreciseSet, serverMentionSet } = useUnreadStore.getState();
  const { mutedServers, mutedDMs } = useNotificationPrefsStore.getState();
  const { phase } = useConnectionStore.getState();
  const currentUserId = useUserStore.getState().user?.id ?? '';

  const state = phase === 'stable' || phase === 'grace_period' ? 'online' : 'offline';

  const communities: PresentationPublishCommunity[] = servers
    .slice(0, MAX_PRESENTATION_COMMUNITIES)
    .map((server) => {
      const muted = isEntryCurrentlyMuted(mutedServers.get(server.id));
      const hasUnread = isServerUnreadVisible(
        server.id,
        serverUnreadSet,
        serverUnreadPreciseSet,
        mutedServers
      );
      return {
        id: server.id,
        name: sanitizePresentationText(server.name, MAX_PRESENTATION_NAME_LENGTH),
        unreadCount: hasUnread ? 1 : 0,
        hasMention: serverMentionSet.has(server.id),
        muted,
      };
    });

  const dms: PresentationPublishDm[] = conversations
    .filter((conv) => !conv.isPersonal)
    .slice(0, MAX_PRESENTATION_DMS)
    .map((conv) => ({
      id: conv.id,
      name: dmDisplayName(conv, currentUserId),
      unreadCount: clampCount(conv.unreadCount),
      hasMention: false,
      muted: isEntryCurrentlyMuted(mutedDMs.get(conv.id)),
      lastActivityMs: dmLastActivityMs(conv),
      isGroup: conv.isGroup,
    }));

  return { v: 1, state, communities, dms };
}

/**
 * Syncs this view's bounded navigation metadata to the main-process presentation index
 * and consumes unified snapshots + owner-local navigation commands.
 * No-ops gracefully on legacy shells without `electron.presentation`.
 */
export function usePresentationSync(): void {
  useEffect(() => {
    const bridge = globalThis.electron?.presentation;
    if (!bridge) return;

    const boot = bootConnection();
    const localServiceId = boot.mode === 'connection' ? boot.identity.serviceId : null;
    if (localServiceId === null) return;

    let active = true;
    let receivedUpdate = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const publishNow = () => {
      if (!active || !useAuthStore.getState().accessToken) return;
      void bridge.publish(buildPresentationPublishPayload()).catch(() => {
        /* non-fatal best-effort presentation sync */
      });
    };

    const schedulePublish = () => {
      if (!active) return;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        publishNow();
      }, PUBLISH_DEBOUNCE_MS);
    };

    void bridge
      .getSnapshot()
      .then((snapshot) => {
        if (active && !receivedUpdate) usePresentationStore.getState().setSnapshot(snapshot);
      })
      .catch(() => {
        /* non-fatal initial snapshot load */
      });

    const unsubUpdated = bridge.onUpdated((snapshot) => {
      if (!active) return;
      receivedUpdate = true;
      usePresentationStore.getState().setSnapshot(snapshot);
    });

    const unsubNavigate = bridge.onNavigate((nav) => {
      if (!active || nav.serviceId !== localServiceId) return;
      const navStore = useNotificationNavigationStore.getState();
      if (nav.kind === 'community') {
        useServerStore.getState().setActiveServer(nav.entityId);
        navStore.setPendingNavigation({
          type: 'channel',
          targetId: nav.channelId ?? '',
          serverId: nav.entityId,
        });
      } else {
        navStore.setPendingNavigation({ type: 'dm', targetId: nav.entityId });
      }
    });

    const unsubAction = bridge.onAction?.((event) => {
      if (!active || event.serviceId !== localServiceId) return;
      usePresentationStore.getState().setPendingAction(event);
    });

    const unsubGeneration = globalThis.electron?.connection?.onGenerationChanged?.((event) => {
      if (event.reason === 'credential-end' && timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    });

    const unsubStores = [
      useServerStore.subscribe(schedulePublish),
      useDMStore.subscribe(schedulePublish),
      useUnreadStore.subscribe(schedulePublish),
      useNotificationPrefsStore.subscribe(schedulePublish),
      useConnectionStore.subscribe(schedulePublish),
      useUserStore.subscribe(schedulePublish),
    ];

    publishNow();

    return () => {
      active = false;
      if (timer !== null) clearTimeout(timer);
      if (!useAuthStore.getState().accessToken) {
        void bridge.clear?.()?.catch(() => {
          /* non-fatal best-effort presentation cleanup */
        });
      }
      unsubUpdated();
      unsubNavigate();
      unsubAction?.();
      unsubGeneration?.();
      for (const unsub of unsubStores) unsub();
      usePresentationStore.getState().reset();
    };
  }, []);
}
