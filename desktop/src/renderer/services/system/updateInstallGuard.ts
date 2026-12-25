import type { PendingVoiceRejoinInput } from '../../../main/pendingVoiceRejoin';
import { useChannelStore } from '../../stores/chat/channelStore';
import { useDMStore } from '../../stores/chat/dmStore';
import { useServerStore } from '../../stores/chat/serverStore';
import { useUserStore } from '../../stores/auth/userStore';
import { useUpdateStatusStore } from '../../stores/ui/updateStatusStore';
import { useVoiceStore } from '../../stores/voice/voiceStore';

function buildPendingVoiceRejoinPayload(): PendingVoiceRejoinInput | null {
  const voice = useVoiceStore.getState();
  const userId = useUserStore.getState().user?.id;
  const activeChannelId = voice.activeChannelId;
  if (!userId || !activeChannelId || voice.connectionState === 'disconnected') {
    return null;
  }

  const targetVersion = useUpdateStatusStore.getState().availableVersion || 'unknown';
  if (voice.isDMCall) {
    const conv = useDMStore.getState().conversations.find((c) => c.id === activeChannelId);
    const activeCall = voice.activeDMCalls[activeChannelId];
    return {
      userId,
      scope: 'dm_call',
      conversationId: activeChannelId,
      conversationName: conv?.name ?? null,
      isGroup: Boolean(conv?.isGroup || activeCall?.isGroup),
      callId: activeCall?.callId ?? null,
      targetVersion,
    };
  }

  const channel = useChannelStore.getState().channels.find((c) => c.id === activeChannelId);
  const serverId =
    voice.activeServerId ??
    channel?.server_id ??
    voice.channelServerById[activeChannelId] ??
    useServerStore.getState().activeServerId ??
    '';
  const server = useServerStore.getState().servers.find((s) => s.id === serverId);
  if (!serverId) return null;

  return {
    userId,
    scope: 'server_channel',
    serverId,
    serverName: server?.name ?? '',
    channelId: activeChannelId,
    channelName: voice.activeChannelName ?? channel?.name ?? 'voice channel',
    targetVersion,
  };
}

/**
 * Guard every update-restart surface: if the user is in an active voice call,
 * open `VoiceRestartConfirmDialog` instead of restarting immediately.
 */
export function requestUpdateInstall(): void {
  const voice = useVoiceStore.getState();
  if (voice.connectionState !== 'disconnected' && voice.activeChannelId !== null) {
    useUpdateStatusStore.getState().setVoiceRestartConfirmOpen(true);
    return;
  }
  void globalThis.electron?.installUpdate?.();
}

/**
 * Confirmed restart while in a voice call: best-effort persist local recovery
 * intent, deliberately do NOT call `leaveChannel()` (so the server's 60s
 * soft-disconnect grace slot also activates), then trigger `installUpdate()`.
 */
export async function confirmUpdateInstallWithVoiceRecovery(): Promise<void> {
  useUpdateStatusStore.getState().setVoiceRestartConfirmOpen(false);
  const payload = buildPendingVoiceRejoinPayload();
  let saved = false;
  if (payload && globalThis.electron?.savePendingUpdateRejoin) {
    try {
      saved = await globalThis.electron.savePendingUpdateRejoin(payload);
    } catch {
      // Best-effort — never block an update install on local recovery persistence.
    }
  }
  try {
    const handedOff = await (globalThis.electron?.installUpdate?.() as
      Promise<boolean | void> | boolean | void);
    if (handedOff === false && saved && payload) {
      void globalThis.electron?.consumePendingUpdateRejoin?.(payload.userId);
    }
  } catch {
    if (saved && payload) {
      void globalThis.electron?.consumePendingUpdateRejoin?.(payload.userId);
    }
  }
}
