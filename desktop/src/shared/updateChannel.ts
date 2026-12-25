/** Persisted channel identifiers shared by update preferences and consumers. */
export const UPDATE_CHANNELS = ['stable', 'prerelease', 'pilot'] as const;
export type UpdateChannel = (typeof UPDATE_CHANNELS)[number];
export type RemoteSpaChannel = Exclude<UpdateChannel, 'pilot'>;

export const UPDATE_GET_CHANNEL = 'update:getChannel' as const;
export const UPDATE_SET_CHANNEL = 'update:setChannel' as const;
export const UPDATE_CHANNEL_CHANGED = 'update:channelChanged' as const;

export interface UpdateChannelState {
  /** Active persisted/updater channel (immediately governs desktop binary checks). */
  channel: UpdateChannel;
  /** Immutable channel captured at process launch (governs renderer/SPA and spa-cache://). */
  launchChannel: UpdateChannel;
}

export type UpdateChannelSetFailureReason =
  | 'invalid-channel'
  | 'not-saas'
  | 'busy'
  | 'persist-failed'
  | 'untrusted-sender'
  | 'not-foreground';

export type UpdateChannelSetResult =
  | {
      ok: true;
      channel: UpdateChannel;
      launchChannel: UpdateChannel;
      restartRequired: boolean;
    }
  | {
      ok: false;
      reason: UpdateChannelSetFailureReason;
    };

export type UpdateChannelChangedReason = 'user' | 'pilot-ineligible';

export interface UpdateChannelChangedEvent {
  channel: UpdateChannel;
  launchChannel: UpdateChannel;
  reason: UpdateChannelChangedReason;
}

export function isUpdateChannel(value: unknown): value is UpdateChannel {
  return value === 'stable' || value === 'prerelease' || value === 'pilot';
}

/** Pilot always uses its bundled renderer. */
export function remoteSpaChannel(channel: UpdateChannel): RemoteSpaChannel | null {
  return channel === 'pilot' ? null : channel;
}

/** Under Model A, only 'prerelease' uses remote SPA + spa-cache://; 'stable' and 'pilot' use bundled app://concord. */
export function channelSwitchRequiresRestart(
  launchChannel: UpdateChannel,
  targetChannel: UpdateChannel
): boolean {
  return (launchChannel === 'prerelease') !== (targetChannel === 'prerelease');
}

export function isUpdateChannelChangedEvent(value: unknown): value is UpdateChannelChangedEvent {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    isUpdateChannel(v.channel) &&
    isUpdateChannel(v.launchChannel) &&
    (v.reason === 'user' || v.reason === 'pilot-ineligible')
  );
}
