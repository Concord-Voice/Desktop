/**
 * softDisconnectRejoin — orchestrates Rejoin / Leave actions for the
 * non-interfering voice soft-disconnect prompt (`VoiceRejoinPrompt`).
 *
 * Every async continuation is fenced on `authGeneration` and
 * `voiceActionGeneration` so logout, account switch, or a manual join/leave
 * never leaks stale UI state or dismisses a successor account's slot.
 */
import { useVoiceStore, type SoftDisconnectPromptState } from '../../stores/voice/voiceStore';
import { useNotificationNavigationStore } from '../../stores/ui/notificationNavigationStore';
import {
  useSettingsOverlayStore,
  isSettingsOverlayDismissBlocked,
} from '../../stores/ui/settingsOverlayStore';
import { captureAuthLifecycle, isSameAuthLifecycle } from '../system/postLoginHydrationLifecycle';
import { getVoiceActionGeneration } from './voiceActionGeneration';
import { releaseVoiceJoinWhenCapturesSettle } from './captureLeaseClient';
import { dismissSoftPresence } from './softPresenceApi';
import { voiceService } from './voiceService';

const COLD_START_PRIVACY_INTENT = { isMuted: true, isDeafened: false } as const;

function promptDisplayName(prompt: SoftDisconnectPromptState): string {
  if (prompt.scope === 'server_channel') {
    return prompt.channelName || 'voice channel';
  }
  if (prompt.conversationName) {
    return prompt.conversationName;
  }
  return prompt.isGroup ? 'Group voice call' : 'Direct message call';
}

function isAccessDeniedError(err: unknown): boolean {
  if (typeof err === 'object' && err !== null) {
    const withStatus = err as { status?: unknown; statusCode?: unknown };
    if (withStatus.status === 403 || withStatus.statusCode === 403) {
      return true;
    }
  }
  if (err instanceof Error) {
    const msg = err.message.toLowerCase();
    return (
      msg.includes('403') ||
      msg.includes('forbidden') ||
      msg.includes('not allowed') ||
      msg.includes('access denied') ||
      msg.includes('permission')
    );
  }
  return false;
}

/**
 * Release a capture lease held across an outage teardown when no live call owns voice.
 */
export function releaseAbandonedRejoinLease(): void {
  const voice = useVoiceStore.getState();
  if (voice.connectionState !== 'disconnected' || voice.activeChannelId) return;
  releaseVoiceJoinWhenCapturesSettle();
}

function prepareUIForSoftDisconnectRejoin(prompt: SoftDisconnectPromptState): void {
  if (prompt.scope === 'server_channel') {
    useNotificationNavigationStore.getState().setPendingNavigation({
      type: 'channel',
      targetId: prompt.channelId,
      serverId: prompt.serverId,
    });
  } else {
    useNotificationNavigationStore.getState().setPendingNavigation({
      type: 'dm',
      targetId: prompt.conversationId,
    });
  }

  const settingsOverlay = useSettingsOverlayStore.getState();
  if (settingsOverlay.open !== null && !isSettingsOverlayDismissBlocked(settingsOverlay.open)) {
    settingsOverlay.close();
  }
}

function resolveRejoinTarget(prompt: SoftDisconnectPromptState): {
  targetId: string;
  joinType: 'channel' | 'dm';
  privacyIntent: { isMuted: boolean; isDeafened: boolean };
} {
  const isServerChannel = prompt.scope === 'server_channel';
  return {
    targetId: isServerChannel ? prompt.channelId : prompt.conversationId,
    joinType: isServerChannel ? 'channel' : 'dm',
    privacyIntent: prompt.coldStart
      ? COLD_START_PRIVACY_INTENT
      : (prompt.privacyIntent ?? COLD_START_PRIVACY_INTENT),
  };
}

function isRejoinFenceStale(
  authSnapshot: ReturnType<typeof captureAuthLifecycle>,
  voiceActionGeneration: number
): boolean {
  return !isSameAuthLifecycle(authSnapshot) || getVoiceActionGeneration() !== voiceActionGeneration;
}

function formatRejoinErrorMessage(prompt: SoftDisconnectPromptState, err: unknown): string {
  const name = promptDisplayName(prompt);
  return isAccessDeniedError(err)
    ? `Couldn't rejoin ${name} — access is no longer available.`
    : "Couldn't rejoin — connection lost.";
}

/**
 * Rejoin the soft-disconnected Server VC or DM call represented by `softDisconnectPrompt`.
 */
export async function executeSoftDisconnectRejoin(): Promise<void> {
  const voiceStore = useVoiceStore.getState();
  const prompt = voiceStore.softDisconnectPrompt;
  if (!prompt || prompt.mode === 'rejoining') return;

  const authSnapshot = captureAuthLifecycle();
  if (authSnapshot.authGeneration !== prompt.authGeneration) return;

  const voiceActionGeneration = getVoiceActionGeneration();
  const declinedSeqBefore = voiceStore.captureDeclinedSeq;

  voiceStore.updateSoftDisconnectPrompt({ mode: 'rejoining', errorMessage: undefined });
  prepareUIForSoftDisconnectRejoin(prompt);

  const { targetId, joinType, privacyIntent } = resolveRejoinTarget(prompt);

  try {
    await voiceService.joinChannel(targetId, joinType, {
      privacyIntent,
      expectedAuthGeneration: prompt.authGeneration,
    });

    if (isRejoinFenceStale(authSnapshot, voiceActionGeneration)) {
      return;
    }

    const afterJoin = useVoiceStore.getState();
    if (afterJoin.captureDeclinedSeq !== declinedSeqBefore) {
      afterJoin.updateSoftDisconnectPrompt({ mode: 'countdown', errorMessage: undefined });
      return;
    }

    afterJoin.clearSoftDisconnectPrompt();
  } catch (err: unknown) {
    if (isRejoinFenceStale(authSnapshot, voiceActionGeneration)) {
      return;
    }

    useVoiceStore.getState().updateSoftDisconnectPrompt({
      mode: 'error',
      errorMessage: formatRejoinErrorMessage(prompt, err),
    });
  }
}

/**
 * Dismiss the caller's soft-disconnect slot ("Leave" click or 10-second prompt timeout).
 * Clears the prompt optimistically, requests server-side ejection, and releases any
 * held `#87` capture lease when no live call owns voice.
 */
export async function dismissSoftDisconnectSlot(): Promise<void> {
  const prompt = useVoiceStore.getState().softDisconnectPrompt;
  if (!prompt) return;

  const authSnapshot = captureAuthLifecycle();
  if (authSnapshot.authGeneration !== prompt.authGeneration) {
    return;
  }

  useVoiceStore.getState().clearSoftDisconnectPrompt();
  releaseAbandonedRejoinLease();

  await dismissSoftPresence(
    prompt.scope === 'server_channel'
      ? {
          scope: 'server_channel',
          channelId: prompt.channelId,
          expectedAuthGeneration: prompt.authGeneration,
        }
      : {
          scope: 'dm_call',
          conversationId: prompt.conversationId,
          expectedAuthGeneration: prompt.authGeneration,
        }
  );
}
