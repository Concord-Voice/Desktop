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

export const UPDATE_GET_AUTO_UPDATE = 'update:getAutoUpdate' as const;
export const UPDATE_SET_AUTO_UPDATE = 'update:setAutoUpdate' as const;
export const UPDATE_AUTO_UPDATE_CHANGED = 'update:autoUpdateChanged' as const;
export const UPDATE_GET_RELEASE_NOTES = 'update:getReleaseNotes' as const;

export interface AutoUpdateState {
  /** Persisted user preference (used on Stable; preserved across temporary channel switches). */
  enabled: boolean;
  /** Effective startup auto-update behavior (always true on Pre-Release and Pilot). */
  effective: boolean;
  /** True when the active channel mandates automatic updates. */
  lockedByChannel: boolean;
  channel: UpdateChannel;
}

export type AutoUpdateSetFailureReason =
  | 'locked-by-channel'
  | 'invalid-value'
  | 'persist-failed'
  | 'untrusted-sender'
  | 'not-foreground';

export type AutoUpdateSetResult =
  { ok: true; state: AutoUpdateState } | { ok: false; reason: AutoUpdateSetFailureReason };

export interface ReleaseNotesResult {
  version: string;
  summary: string;
  body: string;
  source: 'remote' | 'feed' | 'unavailable';
}

export function isAutoUpdateLockedByChannel(channel: UpdateChannel): boolean {
  return channel === 'prerelease' || channel === 'pilot';
}

export function resolveAutoUpdateState(
  channel: UpdateChannel,
  storedEnabled: boolean
): AutoUpdateState {
  const lockedByChannel = isAutoUpdateLockedByChannel(channel);
  return {
    enabled: storedEnabled,
    effective: lockedByChannel ? true : storedEnabled,
    lockedByChannel,
    channel,
  };
}

export function isAutoUpdateState(value: unknown): value is AutoUpdateState {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.enabled === 'boolean' &&
    typeof v.effective === 'boolean' &&
    typeof v.lockedByChannel === 'boolean' &&
    isUpdateChannel(v.channel)
  );
}

export function isReleaseNotesResult(value: unknown): value is ReleaseNotesResult {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.version === 'string' &&
    typeof v.summary === 'string' &&
    typeof v.body === 'string' &&
    (v.source === 'remote' || v.source === 'feed' || v.source === 'unavailable')
  );
}
