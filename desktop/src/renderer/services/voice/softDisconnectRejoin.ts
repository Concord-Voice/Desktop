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
import { VoiceJoinCancelledError } from './voiceJoinCancelledError';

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

function formatMicrophoneErrorMessage(name: string, err: unknown): string | null {
  if (typeof err !== 'object' || err === null) return null;
  const info = err as { code?: unknown; name?: unknown; captureErrorName?: unknown };
  const isMicPermissionDenied =
    info.name === 'NotAllowedError' ||
    info.name === 'SecurityError' ||
    (info.code === 'microphone_capture_failed' &&
      (info.captureErrorName === 'NotAllowedError' || info.captureErrorName === 'SecurityError'));
  if (isMicPermissionDenied) {
    return `Couldn't rejoin ${name} — microphone permission was denied.`;
  }
  const isMicUnavailable =
    info.code === 'microphone_capture_failed' ||
    info.code === 'microphone_processing_failed' ||
    info.name === 'CaptureLeaseError';
  if (isMicUnavailable) {
    return `Couldn't rejoin ${name} — microphone access is unavailable.`;
  }
  return null;
}

function isChannelAccessDeniedError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const withStatus = err as { status?: unknown; statusCode?: unknown };
  return (
    withStatus.status === 403 ||
    withStatus.statusCode === 403 ||
    withStatus.status === 404 ||
    withStatus.statusCode === 404
  );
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
  const micMessage = formatMicrophoneErrorMessage(name, err);
  if (micMessage) return micMessage;
  return isChannelAccessDeniedError(err)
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
      requestNativeMediaEndpointConsent: true,
    });

    if (isRejoinFenceStale(authSnapshot, voiceActionGeneration)) {
      return;
    }

    const afterJoin = useVoiceStore.getState();
    if (afterJoin.captureDeclinedSeq !== declinedSeqBefore) {
      afterJoin.updateSoftDisconnectPrompt({
        mode:
          prompt.fromUpdateRecovery || prompt.mode === 'update_recovery'
            ? 'update_recovery'
            : 'countdown',
        errorMessage: undefined,
      });
      return;
    }

    afterJoin.clearSoftDisconnectPrompt();
  } catch (err: unknown) {
    // Leave during the rejoin: the prompt would stay on "rejoining" with nothing behind it.
    const current = useVoiceStore.getState().softDisconnectPrompt;
    if (
      err instanceof VoiceJoinCancelledError &&
      isSameAuthLifecycle(authSnapshot) &&
      current?.mode === 'rejoining'
    ) {
      useVoiceStore.getState().clearSoftDisconnectPrompt();
      return;
    }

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

/**
 * Clear a post-update recovery prompt locally without calling the server-side
 * `dismissSoftPresence` endpoint (the grace slot may already have expired).
 */
export function dismissUpdateRecoveryPrompt(): void {
  const prompt = useVoiceStore.getState().softDisconnectPrompt;
  if (!prompt?.fromUpdateRecovery && prompt?.mode !== 'update_recovery') return;
  useVoiceStore.getState().clearSoftDisconnectPrompt();
}
