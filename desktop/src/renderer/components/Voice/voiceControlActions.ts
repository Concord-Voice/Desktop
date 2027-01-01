import { popoutWindows } from '../../services/voice/popoutWindows';
import { useOsPermissionStore } from '../../stores/voice/osPermissionStore';
import { useVoiceStore } from '../../stores/voice/voiceStore';

/** The call actions and titles that the voice bar and the call pop-out share. */

export const MIC_PAUSED_TITLE = 'Microphone paused — leave and rejoin to use it';

/**
 * JIT permission pre-check: verify an OS permission before starting a media action.
 * Returns true if permission was denied (caller should abort).
 */
export async function checkPermissionOrWarn(
  permType: 'camera' | 'screen',
  errorMessage: string
): Promise<boolean> {
  // Clear first, so that the same error again is a change: it is announced and timed again.
  useVoiceStore.getState().setVideoSlotError(null);
  const permStore = useOsPermissionStore.getState();
  const status = await permStore.checkOne(permType);
  if (status === 'denied' || status === 'restricted') {
    useVoiceStore.getState().setVideoSlotError(errorMessage);
    permStore.openSettings(permType);
    return true;
  }
  return false;
}

/**
 * Compute mute button tooltip based on enforcement state. All three arguments are
 * REQUIRED: a defaulted `policed` would have exactly one caller that forgot it.
 */
export function muteTitle(policed: boolean, serverMuted: boolean, selfMuted: boolean): string {
  // The #2153 latch wins: serverUnmuteUser cannot lift it (handoff §1a precedence).
  if (policed) return MIC_PAUSED_TITLE;
  if (serverMuted) return 'Server-muted by a moderator';
  if (selfMuted) return 'Unmute';
  return 'Mute';
}

export function deafenTitle(serverDeafened: boolean, selfDeafened: boolean): string {
  if (serverDeafened) return 'Server-deafened by a moderator';
  if (selfDeafened) return 'Undeafen';
  return 'Deafen';
}

type VoiceService = (typeof import('../../services/voice/voiceService'))['voiceService'];

/** Lazily import and return the voice service. */
export async function getVoiceService(): Promise<VoiceService> {
  const { voiceService } = await import('../../services/voice/voiceService');
  return voiceService;
}

// The toggles log a fixed text only: bug reports carry the log, and an error can hold details.
export async function toggleMute(): Promise<void> {
  try {
    await (await getVoiceService()).toggleMute();
  } catch {
    console.error('Toggling mute failed');
  }
}

export async function toggleDeafen(): Promise<void> {
  try {
    (await getVoiceService()).toggleDeafen();
  } catch {
    console.error('Toggling deafen failed');
  }
}

export async function toggleCamera(): Promise<void> {
  const needsPermission = !useVoiceStore.getState().isVideoOn;
  const denied =
    needsPermission &&
    (await checkPermissionOrWarn(
      'camera',
      'Camera access denied. Grant permission in System Settings > Privacy & Security.'
    ));
  if (denied) return;
  try {
    await (await getVoiceService()).toggleVideo();
  } catch {
    console.error('Toggling video failed');
  }
}

export async function leaveVoice(): Promise<void> {
  await (await getVoiceService()).leaveChannel();
}

function reportRefusal(): void {
  useVoiceStore.getState().setVideoSlotError("Couldn't open the pop-out. Close one or try again.");
}

/** Open the call pop-out, replacing an open one. Call from the click handler. */
export function openCallPopout(): void {
  popoutWindows.openCall(reportRefusal);
}

/** Open one sharer's screen in its own window, replacing an open one. */
export function openScreenPopout(userId: string): void {
  popoutWindows.openScreen(userId, reportRefusal);
}
