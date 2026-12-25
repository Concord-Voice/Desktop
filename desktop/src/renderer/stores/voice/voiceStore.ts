import { createStore } from '../../utils/runtime/createStore';
import type { CallState } from '../../services/voice/voiceService/callStateMachine';
import type { DynamicGateStatus } from '../../services/voice/micProcessor';
// Type-only, so nothing from the main process is pulled into the renderer bundle --
// the same layering the `CredentialOwner` imports from `main/ipcContract` already use.
// The degrade reasons are AUTHORED in the host because the host is what produces them;
// re-declaring them here would let the two lists drift silently.
import type { ScreenAudioDegradeReason } from '../../../main/audiocapHost';
import type { ScreenAudioInterruptReason } from '../../../shared/audiocapProtocol';
import type { ScreenAudioVerdict } from '../../utils/policy/screenAudioCapability';
import { AUDIO_QUALITY_TIERS, type AudioQualityTier } from './audioQualityTiers';
import type { MediaPolicySource } from '../../services/voice/mediaPolicyEvents';
import {
  releaseVoiceJoinWhenCapturesSettle,
  type CaptureLeaseView,
} from '../../services/voice/captureLeaseClient';
import type { VoiceRosterSnapshotPayload } from '../../types/ws-events';
import type { VoiceRejoinState } from '../ui/connectionStore';

// ---------------------------------------------------------------------------
// Persisted device settings (per-machine via localStorage)
// ---------------------------------------------------------------------------
const VOICE_SETTINGS_KEY = 'concord:voice-settings';

interface PersistedVoiceSettings {
  audioInputDeviceId: string | null;
  audioOutputDeviceId: string | null;
  videoDeviceId: string | null;
  qualityTier: AudioQualityTier;
}

function loadPersistedSettings(): Partial<PersistedVoiceSettings> {
  try {
    const raw = localStorage.getItem(VOICE_SETTINGS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Partial<PersistedVoiceSettings>;
    if (parsed.audioInputDeviceId === 'default') parsed.audioInputDeviceId = '';
    if (parsed.audioOutputDeviceId === 'default') parsed.audioOutputDeviceId = '';
    // Migrate old tier name → new tier name
    if ((parsed.qualityTier as string) === 'voice') parsed.qualityTier = 'low';
    // Every AUDIO_QUALITY_TIERS[qualityTier] lookup in Settings throws on a tier it does
    // not know, so an unrecognised stored value is dropped and the default applies.
    if (
      parsed.qualityTier !== undefined &&
      (typeof parsed.qualityTier !== 'string' ||
        !Object.hasOwn(AUDIO_QUALITY_TIERS, parsed.qualityTier))
    ) {
      delete parsed.qualityTier;
    }
    return parsed;
  } catch {
    return {};
  }
}

function savePersistedSettings(settings: PersistedVoiceSettings): void {
  try {
    localStorage.setItem(VOICE_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // localStorage full or unavailable — ignore
  }
}

// ---------------------------------------------------------------------------
// Local screen-share audio state (#3195, ADR-0043)
// ---------------------------------------------------------------------------

/**
 * How the LOCAL share's audio is being carried right now, and -- when it is not --
 * the mechanism that stopped it.
 *
 * WHY THIS EXISTS RATHER THAN A TOAST. `setVideoSlotError` is auto-dismissed after
 * 5000 ms by `VoiceControls.tsx`, which is right for "that click did nothing" and
 * wrong for "this share has been video-only for the last forty minutes". A share
 * that silently lost its audio needs a DURABLE indicator, so this is store state
 * with no timer attached to it. The transient error path is untouched; the two are
 * complementary, not alternatives.
 *
 * WHY IT IS A UNION AND NOT `{ mode; reason?; overrun }`. C9: degrading NEVER falls
 * back to a system mix -- `degraded` means video-only WITH A REASON. Making `reason`
 * optional across every mode would let a `degraded` state with no reason typecheck,
 * which is precisely the state the user cannot be told anything about. Here the
 * compiler refuses it, and it equally refuses a `reason` riding along on a healthy
 * mode, so a stale mechanism string cannot survive a recovery.
 *
 * `reason` is a closed enum of MECHANISMS. It is a label on a state, never a
 * dimension on a counter -- splitting a metric by cause would be a privacy-decision
 * discriminator under `observability.md` principle 7 (C8).
 */
export type ScreenAudioState =
  | {
      /**
       * `off` no audio in this share · `system` the whole-desktop mix
       * (`chromeMediaSource: 'desktop'`, today's only capture path) ·
       * `per-process` the concord-audiocap tap.
       */
      mode: 'off' | 'system' | 'per-process';
      reason?: undefined;
      /**
       * Quanta the capture child had to drop because the consumer fell behind
       * (design 4c/4f). Surfaced as a VISIBLE FAULT rather than a log line;
       * scalar and deliberately undimensioned.
       */
      overrun: number;
    }
  | { mode: 'degraded'; reason: ScreenAudioDegradeReason; overrun: number }
  | {
      /**
       * A LIVE per-process share lost its audio without the user asking (#3394 PR 2
       * §4.5) -- the share itself is still running, only its audio ended. Distinct
       * from `degraded`, which describes a START that never carried audio: this arm
       * exists only after `per-process` was reached.
       */
      mode: 'interrupted';
      reason: ScreenAudioInterruptReason;
      /**
       * The generation the interrupt was for. Beyond what spec §4.5 states -- §4.6's
       * announce-once-per-generation needs it in the component to tell a fresh
       * interrupt from a remount of the same one.
       */
      generation: number;
      overrun: 0;
    };

// ---------------------------------------------------------------------------
// Soft-presence & voice roster v2 types
// ---------------------------------------------------------------------------
export type VoiceConnectionStatus = 'connected' | 'soft_disconnected';

/**
 * Monotonic ordering rank for same-microsecond voice lifecycle ties:
 * `joined (1) < soft_disconnected (2) < left (3)`.
 * Mirrors the control-plane lifecycle tie-breaking contract.
 */
export type VoiceEventRank = 1 | 2 | 3;

export const VOICE_EVENT_RANK = {
  joined: 1,
  soft_disconnected: 2,
  left: 3,
} as const satisfies Record<'joined' | 'soft_disconnected' | 'left', VoiceEventRank>;

export interface VoiceEventCursorEntry {
  tsUs: number;
  rank: VoiceEventRank;
}

export type SoftDisconnectPromptMode =
  'countdown' | 'expired_notice' | 'rejoining' | 'error' | 'update_recovery';

interface SoftDisconnectPromptBase {
  disconnectedAt: string;
  disconnectExpiresAt: string;
  coldStart: boolean;
  privacyIntent: VoiceRejoinState | null;
  authGeneration: number;
  mode: SoftDisconnectPromptMode;
  fromUpdateRecovery?: boolean;
  errorMessage?: string;
}

export type SoftDisconnectPromptState =
  | (SoftDisconnectPromptBase & {
      scope: 'server_channel';
      serverId: string;
      serverName: string;
      channelId: string;
      channelName: string;
    })
  | (SoftDisconnectPromptBase & {
      scope: 'dm_call';
      conversationId: string;
      conversationName: string | null;
      isGroup: boolean;
      callId: string | null;
    });

export type SoftDisconnectPromptUpdate = Partial<
  Pick<
    SoftDisconnectPromptBase,
    | 'disconnectedAt'
    | 'disconnectExpiresAt'
    | 'coldStart'
    | 'privacyIntent'
    | 'mode'
    | 'errorMessage'
  >
> & {
  serverName?: string;
  channelName?: string;
  conversationName?: string | null;
  callId?: string | null;
};

// ---------------------------------------------------------------------------
// Voice participant state
// ---------------------------------------------------------------------------
export interface VoiceParticipant {
  userId: string;
  username: string;
  displayName?: string;
  avatarUrl?: string;
  isMuted: boolean;
  isDeafened: boolean;
  serverMuted: boolean;
  serverDeafened: boolean;
  isTesting?: boolean;
  isVideoOn: boolean;
  isScreenSharing: boolean;
  isSpeaking: boolean;
  /**
   * #2153: a peer's camera producer is paused (policer or any other cause). Hides the
   * video exactly like camera-off, with NO extra glyph: an ordinary camera-off has none,
   * so a glyph would reveal the cause (handoff T12).
   */
  isCameraPaused?: boolean;
  /** Soft-presence connection state; omitted defaults to `'connected'`. */
  connectionState?: VoiceConnectionStatus;
  disconnectedAt?: string | null;
  disconnectExpiresAt?: string | null;
  eventTsUs?: number;
  audioStream?: MediaStream;
  videoStream?: MediaStream;
  screenStream?: MediaStream;
  screenAudioStream?: MediaStream;
}

// ---------------------------------------------------------------------------
// DM caller role (admin can enforce mute/deafen in group DMs)
// ---------------------------------------------------------------------------
export type DMCallerRole = 'admin' | 'member' | null;

// ---------------------------------------------------------------------------
// Audio quality tiers (must match server-side AUDIO_QUALITY_TIERS). Defined in
// ./audioQualityTiers so the media plane's parity test can import them without
// this store (#2153); re-exported here so no importer changes.
// ---------------------------------------------------------------------------
export {
  AUDIO_QUALITY_TIERS,
  type AudioQualityTier,
  type AudioQualityTierConfig,
} from './audioQualityTiers';

/** The 7-tier audio ladder, ascending. Single source for slider ordering.
 *  Mirrors the Go entitlements.audioTierOrder. */
export const AUDIO_TIER_ORDER: AudioQualityTier[] = [
  'minimum',
  'low',
  'moderate',
  'standard',
  'high',
  'hifi',
  'studio',
];

/**
 * Highest audio tier a channel admin may set, by server tier. Client mirror of
 * the server-axis audio ceiling — binary over the ladder:
 *  Go entitlements.ServerAudioCeilingTier: groundspeed → 'standard' (≤96 kbps),
 *  any Mach level (mach1/mach2/mach3) or selfhost → 'studio' (≤510 kbps).
 *  Fail-closed to 'standard' for unknown/absent/retired ('mach') tiers.
 *  UX gating only — the control-plane is authoritative (see internal-reference).
 *  SOURCE OF TRUTH: services/control-plane/internal/entitlements/audio_tiers.go (ADR-0028).
 */
const STUDIO_CEILING_TIERS = new Set(['mach1', 'mach2', 'mach3', 'selfhost']);
export function serverAudioCeilingTier(serverTier?: string): AudioQualityTier {
  return serverTier && STUDIO_CEILING_TIERS.has(serverTier) ? 'studio' : 'standard';
}

// ---------------------------------------------------------------------------
// Available screen shares (opt-in "Tune In" model)
// ---------------------------------------------------------------------------
export interface AvailableScreenShare {
  producerId: string;
  userId: string;
  username: string;
  displayName?: string;
}

/** Cap on concurrently tuned-in screen shares (incl. the local one). NOT the
 *  `50 - 5*count` slot-cost multiplier — that 5 is a different constant. */
export const MAX_TUNED_SCREEN_SHARES = 5;

/** Voice view mode while streams are tuned in:
 *  'front-center' = user-frame strip above a dominant stream stage;
 *  'tile' = streams + user frames as sibling tiles in one uniform grid. */
export type VoiceViewMode = 'tile' | 'front-center';

/** Owner metadata for every ACTIVE screen-share producer (available AND
 *  tuned-in, local AND remote) — the producerId→owner seam (#2088). */
export interface ActiveScreenShare {
  producerId: string;
  userId: string;
  username: string;
  displayName?: string;
  isLocal: boolean;
  /** #2153: the share's producer is paused; screen surfaces show "Screen share paused". */
  paused?: boolean;
}

/** #2153 eviction/cooldown dialog state. `rejoinAt` is an absolute ms instant, or null when unknown. */
export type MediaPolicyInterrupt =
  | { reason: 'evicted' | 'cooldown'; rejoinAt: number | null }
  | {
      reason: 'video_disabled' | 'video_cooldown';
      rejoinAt: number | null;
      source?: 'camera' | 'screen';
    };

// ---------------------------------------------------------------------------
// Channel voice members (sidebar display — who's in each voice channel)
// ---------------------------------------------------------------------------
export interface ChannelVoiceMember {
  userId: string;
  username: string;
  displayName?: string;
  avatarUrl?: string;
  isMuted: boolean;
  /** Self-deafen (#685). For non-active channels this stays false (the SFU
   *  broadcast is room-scoped), so it is meaningful for the active channel /
   *  local optimistic update; the sidebar's active-channel path reads deafen
   *  from `participants` (VoiceParticipant) which carries the live value. */
  isDeafened: boolean;
  serverMuted: boolean;
  serverDeafened: boolean;
  connectionState?: VoiceConnectionStatus;
  disconnectedAt?: string | null;
  disconnectExpiresAt?: string | null;
  eventTsUs?: number;
}

export interface ActiveDMCallEntry {
  callId: string | null;
  isGroup: boolean;
  participantIds: string[];
  participants: Record<string, ChannelVoiceMember>;
  total: number;
}

/**
 * Wire shape of a voice participant returned by the control-plane REST endpoints
 * (initial fetch + the WS-triggered refetch) and `voice_roster_snapshot`.
 * snake_case per the API contract.
 */
export interface ApiVoiceParticipant {
  user_id: string;
  username: string;
  display_name?: string | null;
  avatar_url?: string | null;
  is_muted?: boolean;
  is_deafened?: boolean;
  server_muted?: boolean;
  server_deafened?: boolean;
  connection_state?: VoiceConnectionStatus;
  disconnected_at?: string | null;
  disconnect_expires_at?: string | null;
  event_ts_us?: number;
}

/**
 * Map a REST API or snapshot participant to a sidebar {@link ChannelVoiceMember}.
 * Shared by the channel-list fetch, WS snapshot bootstrap, and fallback refetch so
 * the mapping lives in one place (#685).
 */
export function channelVoiceMemberFromApi(p: ApiVoiceParticipant): ChannelVoiceMember {
  const connectionState: VoiceConnectionStatus =
    p.connection_state ?? (p.disconnected_at ? 'soft_disconnected' : 'connected');
  return {
    userId: p.user_id,
    username: p.username,
    displayName: p.display_name ?? undefined,
    avatarUrl: p.avatar_url ?? undefined,
    isMuted: p.is_muted || false,
    isDeafened: p.is_deafened || false,
    serverMuted: p.server_muted || false,
    serverDeafened: p.server_deafened || false,
    connectionState,
    disconnectedAt: p.disconnected_at ?? null,
    disconnectExpiresAt: p.disconnect_expires_at ?? null,
    eventTsUs: p.event_ts_us,
  };
}

// ---------------------------------------------------------------------------
// Connection state
// ---------------------------------------------------------------------------
export type VoiceConnectionState =
  'disconnected' | 'connecting' | 'connected' | 'reconnecting' | 'error';

/** Decoder budget profiling health zone (IGNIS). */
export type DecoderHealth = 'green' | 'yellow' | 'red';

// ---------------------------------------------------------------------------
// Voice store
// ---------------------------------------------------------------------------
export type VoiceJoinErrorRecovery = {
  kind: 'microphone_unavailable';
  /** True only when a non-empty persisted/explicit audioInputDeviceId was requested. */
  canUseDefault: boolean;
};

interface VoiceState {
  // Connection
  activeChannelId: string | null;
  activeChannelName: string | null;
  activeServerId: string | null;
  connectionState: VoiceConnectionState;

  // Local user state
  isMuted: boolean;
  isDeafened: boolean;
  isVideoOn: boolean;
  isScreenSharing: boolean;
  /**
   * Is the LOCAL share currently carrying audio? LIVE producer state, not the
   * persisted preference (videoSettingsStore.screenStreamAudio) -- a share is silent
   * whenever its target is a window, however the preference is set.
   */
  isScreenAudioOn: boolean;
  /**
   * WHICH RUNG the LIVE share's target sits on, not merely whether it is capable.
   * Distinct from `isScreenAudioOn`, which is whether audio is actually being sent.
   *
   * A VERDICT, NOT A BOOLEAN, and that is the whole point (#3198 PR 3). This was
   * `isScreenAudioCapable: boolean`, and `VoiceControls` recovered a verdict from it
   * with `isScreenAudioCapable ? 'system-loopback' : 'none'` — a two-value mapping that
   * structurally could not name `'per-process'`. So the live toolbar told a per-process
   * sharer "Share every sound on this computer, not only this screen", the exact claim
   * #3198 exists to delete, while `screenAudioTitle`'s `'per-process'` arm sat in the
   * binary reachable only from its own unit test. A boolean cannot carry a three-rung
   * ladder; widening the channel is the fix, not another mapping at the far end.
   *
   * Consumers that only need "does this offer audio" call `verdictOffersAudio`, so the
   * policy keeps exactly one encoding (#3198 AC: no second inline copy of the ladder).
   */
  screenAudioVerdict: ScreenAudioVerdict;
  /**
   * The MACHINE's per-process-audio claim (#3198), pushed by main over contract 28.
   * `null` = not yet known, which the ladder reads as the pre-addon rungs (I-FC).
   *
   * Distinct from `screenAudioVerdict`, which is about THIS SHARE's live track.
   * NOT PERSISTED: a machine fact that would survive an OS upgrade or a driver change
   * and become a stale grant.
   */
  machineScreenAudioCapable: boolean | null;
  /**
   * The LOCAL share's audio transport and its health -- durable, unlike the 5000 ms
   * `videoSlotError` toast. Orthogonal to `isScreenAudioOn`: that flag answers "is a
   * screen-audio producer live", this answers "by what path, and if none, why".
   */
  screenAudio: ScreenAudioState;
  /**
   * Linux PipeWire only (Desktop #202): sanitized display label of the currently
   * captured playback application, or `null` when not active. Never persisted.
   */
  screenAudioTargetLabel: string | null;
  localIsTesting: boolean;
  dynamicGateStatus: DynamicGateStatus | null;

  // Participants (keyed by userId)
  participants: Record<string, VoiceParticipant>;
  activeSpeakerId: string | null;

  // Device selection
  audioInputDeviceId: string | null;
  audioOutputDeviceId: string | null;
  videoDeviceId: string | null;

  // Quality
  qualityTier: AudioQualityTier;
  effectiveQualityTier: AudioQualityTier; // Resolved: channel override or personal tier

  // Network quality (updated by packet loss monitor)
  packetLossPercent: number;
  packetLossWarning: boolean;

  // Decoder health (IGNIS profiling)
  decoderHealth: DecoderHealth;

  // Available screen shares (opt-in "Tune In" model — not auto-consumed)
  availableScreenShares: AvailableScreenShare[];

  // Active screen-share metadata — producerId → owner (available + tuned-in) (#2088)
  activeScreenShares: Record<string, ActiveScreenShare>;

  // Producers the user manually tuned out of while auto-tune is ON (#2088).
  // Session-scoped: cleared by reset(), producer close, or manual re-tune.
  autoTuneSuppressedProducers: Record<string, true>;

  // Channel voice members (sidebar — all voice channels, not just the one we're in)
  channelVoiceMembers: Record<string, ChannelVoiceMember[]>;

  // Voice text chat
  showVoiceTextChat: boolean;
  voiceTextChatHeight: number;
  voiceTextChatLayout: 'horizontal' | 'vertical';
  voiceTextChatWidth: number;

  // Server-wide voice counts (for tooltip display)
  serverVoiceCounts: Record<string, number>;

  // Multi-stream screen share consumption (producerId → consumerId, up to 5)
  tunedInScreenShares: Record<string, string>;
  dominantScreenShareId: string | null;

  // Video slot enforcement: 50 - (5 * tuned-in screen share count)
  maxVideoSlots: number;
  videoSlotError: string | null;

  // Layout section visibility (Mode B — three-section layout)
  showUserFrameBar: boolean;
  showStreamBar: boolean;
  userFrameBarHeight: number;
  streamBarHeight: number;

  // Stage layout: 'equal' = all streams share center stage equally,
  //               'focus' = one dominant stream + others in bottom StreamBar
  stageLayout: 'equal' | 'focus';

  // Voice view mode while streams are tuned in: 'front-center' (dominant
  // stage) vs 'tile' (uniform grid of streams + frames)
  voiceViewMode: VoiceViewMode;

  // Stream focus behavior
  keepActiveWhileUnfocused: boolean;
  // When true, the local user's own stream previews are hidden to save GPU/decode resources
  localStreamPaused: boolean;

  // Persistent voice controls (when navigated away from voice channel)
  voiceControlsPinned: boolean;
  persistentTextChatHeight: number;

  // DM voice call state
  isDMCall: boolean;
  dmConversationId: string | null;
  isGroupDM: boolean;
  callerDMRole: DMCallerRole;
  effectivePermissions: bigint;

  // DM voice call ring state machine (#1209 plan task D2/D3). Mirror of
  // the call-state machinery in voiceService/callStateMachine.ts —
  // exposed on the store so UI components (IncomingCallBanner,
  // OutgoingCallModal, sidebar "in-call" indicator) can subscribe to
  // state transitions via selective Zustand subscriptions. See spec §7.4.
  callState: CallState;

  // Active DM-call rosters keyed by conversation ID (#1219 R4, voice roster v2).
  // Tracks who is currently in a DM/Group DM voice call (for calls the local user
  // may NOT be in). Fed by `voice_roster_snapshot`, live `dm_voice_state_update`
  // deltas, and legacy conversation-open REST hydration.
  activeDMCalls: Record<string, ActiveDMCallEntry>;

  // Voice roster v2 bootstrap state & soft-presence prompt (preserved across
  // ordinary call leaves in reset(); cleared on logout/account switch in resetService).
  channelServerById: Record<string, string>;
  hasVoiceRosterSnapshot: boolean;
  voiceRosterSnapshotSeq: number;
  voicePruneGenerationByChannel: Record<string, number>;
  voicePruneGenerationByServer: Record<string, number>;
  voiceEventCursor: Record<string, Record<string, VoiceEventCursorEntry>>;
  softDisconnectPrompt: SoftDisconnectPromptState | null;

  // Solo bandwidth saving (applies to both DM calls and server voice)
  isSoloBandwidthSaving: boolean;
  soloBandwidthNotification: boolean;

  // Room codec floor — universally-supported video codecs (lowercase mimeTypes)
  // null = no restriction (<2 participants with capabilities)
  codecFloor: string[] | null;

  // Currently active video codecs (lowercase mimeTypes, null when not producing)
  activeCameraCodec: string | null;
  activeScreenCodec: string | null;

  // Actions
  setConnectionState: (state: VoiceConnectionState) => void;
  setActiveChannel: (channelId: string | null, channelName?: string, serverId?: string) => void;
  setMuted: (muted: boolean) => void;
  setDeafened: (deafened: boolean) => void;
  setVideoOn: (on: boolean) => void;
  setScreenSharing: (sharing: boolean) => void;
  setScreenAudioOn: (on: boolean) => void;
  setScreenAudioVerdict: (verdict: ScreenAudioVerdict) => void;
  setScreenAudioTargetLabel: (label: string | null) => void;
  setMachineScreenAudioCapable: (capable: boolean | null) => void;
  /**
   * Replace the whole screen-audio state. A REPLACE, not a merge: a merge would let a
   * `reason` from a previous degrade survive into the state that succeeded it.
   */
  setScreenAudioState: (next: ScreenAudioState) => void;
  setLocalIsTesting: (testing: boolean) => void;
  setDynamicGateStatus: (status: DynamicGateStatus | null) => void;
  setActiveSpeaker: (userId: string | null) => void;
  setAudioInputDevice: (deviceId: string) => void;
  setAudioOutputDevice: (deviceId: string) => void;
  joinError: string | null;
  joinErrorRecovery: VoiceJoinErrorRecovery | null;
  setJoinError: (error: string | null, recovery?: VoiceJoinErrorRecovery | null) => void;
  setVideoDevice: (deviceId: string) => void;
  setQualityTier: (tier: AudioQualityTier) => void;
  setEffectiveQualityTier: (tier: AudioQualityTier) => void;
  setPacketLoss: (percent: number, warningThreshold?: number) => void;
  setDecoderHealth: (health: 'green' | 'yellow' | 'red') => void;

  // Screen share opt-in management
  addAvailableScreenShare: (share: AvailableScreenShare) => void;
  removeAvailableScreenShare: (producerId: string) => void;
  clearAvailableScreenShares: () => void;

  // Active screen-share metadata + auto-tune suppression (#2088)
  registerActiveScreenShare: (share: ActiveScreenShare) => void;
  unregisterActiveScreenShare: (producerId: string) => void;
  suppressAutoTune: (producerId: string) => void;
  clearAutoTuneSuppression: (producerId: string) => void;
  /** Drop ALL screen-share consumption/metadata/suppression state — used by
   *  the reconnect rebuild, which re-discovers shares from scratch (#2088). */
  resetScreenShareConsumption: () => void;

  // Participant management
  addParticipant: (participant: VoiceParticipant) => void;
  removeParticipant: (userId: string) => void;
  updateParticipant: (userId: string, update: Partial<VoiceParticipant>) => void;
  /**
   * Create-or-merge a participant. Unlike updateParticipant (present-only
   * no-op) this never drops the update: absent → create from defaults +
   * partial; present → merge (preserving existing media streams). Used by the
   * consume path so a consumed track is never lost to the join-vs-consume
   * race — the symptom behind DM calls with no remote audio (#1873).
   */
  upsertParticipant: (userId: string, update: Partial<VoiceParticipant>) => void;
  setParticipants: (participants: VoiceParticipant[]) => void;
  clearParticipants: () => void;

  // Channel voice members management (sidebar)
  setChannelVoiceMembers: (channelId: string, members: ChannelVoiceMember[]) => void;
  addChannelVoiceMember: (channelId: string, member: ChannelVoiceMember) => void;
  removeChannelVoiceMember: (channelId: string, userId: string) => void;
  updateChannelVoiceMember: (
    channelId: string,
    userId: string,
    update: Partial<ChannelVoiceMember>
  ) => void;
  clearAllChannelVoiceMembers: () => void;

  // Voice text chat
  setShowVoiceTextChat: (show: boolean) => void;
  toggleVoiceTextChat: () => void;
  setVoiceTextChatHeight: (height: number) => void;
  setVoiceTextChatLayout: (layout: 'horizontal' | 'vertical') => void;
  toggleVoiceTextChatLayout: () => void;
  setVoiceTextChatWidth: (width: number) => void;

  // Server voice counts (tooltip)
  setServerVoiceCounts: (counts: Record<string, number>) => void;
  setServerVoiceCount: (serverId: string, count: number) => void;
  incrementServerVoiceCount: (serverId: string) => void;
  decrementServerVoiceCount: (serverId: string) => void;

  // Multi-stream screen share
  tuneIn: (producerId: string, consumerId: string) => void;
  tuneOut: (producerId: string) => void;
  setDominantScreenShare: (producerId: string | null) => void;
  recalculateMaxVideoSlots: () => void;
  setVideoSlotError: (msg: string | null) => void;

  // Layout sections (Mode B)
  toggleUserFrameBar: () => void;
  toggleStreamBar: () => void;
  setUserFrameBarHeight: (height: number) => void;
  setStreamBarHeight: (height: number) => void;
  setStageLayout: (layout: 'equal' | 'focus') => void;
  toggleStageLayout: () => void;
  setVoiceViewMode: (mode: VoiceViewMode) => void;
  toggleVoiceViewMode: () => void;

  // Stream focus behavior
  setKeepActiveWhileUnfocused: (keep: boolean) => void;
  setLocalStreamPaused: (paused: boolean) => void;

  // Persistent voice controls
  setVoiceControlsPinned: (pinned: boolean) => void;
  toggleVoiceControlsPinned: () => void;
  setPersistentTextChatHeight: (height: number) => void;

  // DM voice call
  setDMCall: (isDM: boolean, conversationId?: string | null) => void;
  setGroupDMInfo: (isGroupDM: boolean, callerRole: DMCallerRole) => void;
  setEffectivePermissions: (permissions: bigint) => void;

  // DM voice call ring state machine setter (#1209)
  setCallState: (state: CallState) => void;

  // Active DM-call roster actions (#1219 R4, voice roster v2)
  applyDMVoiceState: (
    conversationId: string,
    action: string,
    userId: string | undefined,
    total: number,
    options?: {
      callId?: string | null;
      isGroup?: boolean;
      participant?: ChannelVoiceMember;
    }
  ) => void;
  seedActiveDMCall: (
    conversationId: string,
    participantIds: string[],
    total: number,
    options?: {
      callId?: string | null;
      isGroup?: boolean;
      participants?: ChannelVoiceMember[] | Record<string, ChannelVoiceMember>;
    }
  ) => void;
  clearActiveDMCall: (conversationId: string) => void;
  clearAllActiveDMCalls: () => void;

  // Voice roster v2 snapshot, soft-presence, & monotonic cursor fencing
  applyVoiceRosterSnapshot: (snapshot: VoiceRosterSnapshotPayload, authGeneration: number) => void;
  markParticipantSoftDisconnected: (
    scopeId: string,
    userId: string,
    disconnectedAt: string | null,
    disconnectExpiresAt: string | null,
    isDM?: boolean
  ) => void;
  shouldAcceptVoiceEvent: (
    scopeId: string,
    userId: string,
    tsUs: number,
    rank: VoiceEventRank
  ) => boolean;
  recordVoiceEventCursor: (
    scopeId: string,
    userId: string,
    tsUs: number,
    rank: VoiceEventRank
  ) => void;
  setSoftDisconnectPrompt: (prompt: SoftDisconnectPromptState | null) => void;
  updateSoftDisconnectPrompt: (update: SoftDisconnectPromptUpdate) => void;
  clearSoftDisconnectPrompt: (options?: { keepCaptureLease?: boolean }) => void;
  setHasVoiceRosterSnapshot: (hasSnapshot: boolean) => void;
  resetVoicePruneGeneration: () => void;
  clearVoiceEventCursor: () => void;
  recordChannelServer: (channelId: string, serverId: string) => void;
  pruneChannelVoiceState: (channelId: string) => void;
  pruneServerVoiceState: (serverId: string, knownChannelIds?: string[]) => void;
  pruneDMVoiceState: (conversationId: string) => void;
  pruneServerVoiceMembers: (channelIdsToDrop: string[]) => void;

  // Solo bandwidth saving
  setSoloBandwidthSaving: (saving: boolean) => void;
  setSoloBandwidthNotification: (show: boolean) => void;

  // Codec floor & active codecs
  setCodecFloor: (floor: string[] | null) => void;
  setActiveCameraCodec: (codec: string | null) => void;
  setActiveScreenCodec: (codec: string | null) => void;

  /** Per-sharer screenshare-audio mute intent (userId → muted). Session-scoped (#2162). */
  screenShareMuted: Record<string, boolean>;
  setScreenShareMuted: (userId: string, muted: boolean) => void;

  /** #2153 owner latch: source → producerId the media plane holds paused. Call-scoped. */
  mediaPolicyPaused: Partial<Record<MediaPolicySource, string>>;
  /** #2153 eviction/cooldown dialog. PRESERVED by reset(); cleared by dismiss + resetService. */
  mediaPolicyInterrupt: MediaPolicyInterrupt | null;
  setMediaPolicyPaused: (source: MediaPolicySource, producerId: string) => void;
  clearMediaPolicyPausedByProducer: (producerId: string) => void;
  setMediaPolicyInterrupt: (value: MediaPolicyInterrupt) => void;
  /** F13: was two identically-bodied actions (dismiss/clear) — collapsed to one. Clears the
   *  eviction/cooldown dialog interrupt; called both by the dialog's own dismiss and by
   *  resetService on an account change. */
  clearMediaPolicyInterrupt: () => void;

  /** #87 capture lease as main last pushed it. PRESERVED by reset(); cleared by resetService. */
  captureLease: CaptureLeaseView;
  /** #87 "call ended because the microphone moved" banner. PRESERVED by reset(); cleared by
   *  resetService, the banner's Dismiss and a granted join. */
  captureMovedNotice: boolean;
  /** #87 bumped on each declined join so the announcer speaks once per decline. Transient. */
  captureDeclinedSeq: number;
  setCaptureLease: (v: CaptureLeaseView) => void;
  setCaptureMovedNotice: (v: boolean) => void;
  bumpCaptureDeclined: () => void;

  // Full reset (on disconnect)
  reset: () => void;
}

// Load persisted device settings from localStorage
const persisted = loadPersistedSettings();

const initialState = {
  activeChannelId: null as string | null,
  activeChannelName: null as string | null,
  activeServerId: null as string | null,
  connectionState: 'disconnected' as VoiceConnectionState,
  joinError: null as string | null,
  joinErrorRecovery: null as VoiceJoinErrorRecovery | null,
  isMuted: false,
  isDeafened: false,
  isVideoOn: false,
  isScreenSharing: false,
  isScreenAudioOn: false,
  screenAudioVerdict: 'none' as ScreenAudioVerdict,
  machineScreenAudioCapable: null as boolean | null,
  screenAudio: { mode: 'off', overrun: 0 } as ScreenAudioState,
  screenAudioTargetLabel: null as string | null,
  localIsTesting: false,
  dynamicGateStatus: null as DynamicGateStatus | null,
  participants: {} as Record<string, VoiceParticipant>,
  screenShareMuted: {} as Record<string, boolean>,
  mediaPolicyPaused: {} as Partial<Record<MediaPolicySource, string>>,
  mediaPolicyInterrupt: null as MediaPolicyInterrupt | null,
  captureLease: 'none' as CaptureLeaseView,
  captureMovedNotice: false,
  captureDeclinedSeq: 0,
  activeSpeakerId: null as string | null,
  audioInputDeviceId: persisted.audioInputDeviceId ?? null,
  audioOutputDeviceId: persisted.audioOutputDeviceId ?? null,
  videoDeviceId: persisted.videoDeviceId ?? null,
  qualityTier: persisted.qualityTier ?? 'standard',
  effectiveQualityTier: persisted.qualityTier ?? 'standard',
  packetLossPercent: 0,
  packetLossWarning: false,
  decoderHealth: 'green' as DecoderHealth,
  availableScreenShares: [] as AvailableScreenShare[],
  channelVoiceMembers: {} as Record<string, ChannelVoiceMember[]>,
  showVoiceTextChat: false,
  voiceTextChatHeight: (() => {
    try {
      const s = localStorage.getItem('concord:voice-text-chat-height');
      if (s) {
        const n = Number.parseInt(s, 10);
        if (!Number.isNaN(n) && n >= 150) return n;
      }
    } catch {
      /* ignore */
    }
    return 300;
  })(),
  voiceTextChatLayout: (() => {
    try {
      const s = localStorage.getItem('concord:voice-text-chat-layout');
      if (s === 'horizontal' || s === 'vertical') return s;
    } catch {
      /* ignore */
    }
    return 'horizontal';
    // S4325 false-positive: the assertion narrows the IIFE's inferred return
    // type from `string` (widened literal) to the `'horizontal' | 'vertical'`
    // union required by VoiceState — removing it breaks `tsc --noEmit`.
  })() as 'horizontal' | 'vertical',
  voiceTextChatWidth: (() => {
    try {
      const s = localStorage.getItem('concord:voice-text-chat-width');
      if (s) {
        const n = Number.parseInt(s, 10);
        if (!Number.isNaN(n) && n >= 250) return n;
      }
    } catch {
      /* ignore */
    }
    return 350;
  })(),
  serverVoiceCounts: {} as Record<string, number>,
  activeScreenShares: {} as Record<string, ActiveScreenShare>,
  autoTuneSuppressedProducers: {} as Record<string, true>,
  tunedInScreenShares: {} as Record<string, string>,
  dominantScreenShareId: null as string | null,
  maxVideoSlots: 50,
  videoSlotError: null as string | null,
  showUserFrameBar: true,
  showStreamBar: true,
  userFrameBarHeight: 120,
  streamBarHeight: 120,
  stageLayout: 'focus' as 'equal' | 'focus',
  voiceViewMode: 'front-center' as VoiceViewMode,
  keepActiveWhileUnfocused: (() => {
    try {
      return localStorage.getItem('concord:keep-active-unfocused') === 'true';
    } catch {
      return false;
    }
  })(),
  localStreamPaused: false,
  voiceControlsPinned: true,
  persistentTextChatHeight: 250,
  isDMCall: false,
  dmConversationId: null as string | null,
  isGroupDM: false,
  callerDMRole: null as DMCallerRole,
  effectivePermissions: 0n,
  callState: { kind: 'idle' } as CallState,
  activeDMCalls: {} as Record<string, ActiveDMCallEntry>,
  channelServerById: {} as Record<string, string>,
  hasVoiceRosterSnapshot: false,
  voiceRosterSnapshotSeq: 0,
  voicePruneGenerationByChannel: {} as Record<string, number>,
  voicePruneGenerationByServer: {} as Record<string, number>,
  voiceEventCursor: {} as Record<string, Record<string, VoiceEventCursorEntry>>,
  softDisconnectPrompt: null as SoftDisconnectPromptState | null,
  isSoloBandwidthSaving: false,
  soloBandwidthNotification: false,
  codecFloor: null as string[] | null,
  activeCameraCodec: null as string | null,
  activeScreenCodec: null as string | null,
};

// Entering Front 'n Center promises a dominant-stream stage with ←/→ cycling.
// A persisted 'equal' stageLayout (or a null/dangling dominant from tuning in
// via pills without ever focusing a stream) would otherwise render an equal
// grid with no dominant or cycling, contradicting the control. This repair
// forces focus + a valid dominant on entry, mirroring the stream-tile click
// path in ParticipantGrid (handleFocusStream). It must run on every path that
// switches the view mode — the VoiceViewSwitch buttons call setVoiceViewMode
// directly, not toggleVoiceViewMode, so the invariant cannot live only in the
// toggle.
//
// The repair fires only on an actual transition INTO front-center. Once the
// user is already in front-center, they can deliberately pick the 'equal'
// stage sublayout via the VoiceStage layout toggle; re-confirming the active
// mode (e.g. clicking the already-active Front 'n Center segment) must be
// idempotent and must NOT clobber that choice back to 'focus'.
function enterViewModePatch(state: VoiceState, mode: VoiceViewMode): Partial<VoiceState> {
  if (mode !== 'front-center' || state.voiceViewMode === 'front-center') {
    return { voiceViewMode: mode };
  }
  const dominantValid =
    state.dominantScreenShareId != null && state.dominantScreenShareId in state.tunedInScreenShares;
  return {
    voiceViewMode: mode,
    stageLayout: 'focus',
    dominantScreenShareId: dominantValid
      ? state.dominantScreenShareId
      : (Object.keys(state.tunedInScreenShares)[0] ?? null),
  };
}

function isNewerVoiceEvent(
  existing: VoiceEventCursorEntry | undefined,
  tsUs: number,
  rank: VoiceEventRank
): boolean {
  if (!existing) return true;
  if (tsUs !== existing.tsUs) return tsUs > existing.tsUs;
  return rank > existing.rank;
}

const SOFT_DISCONNECT_COUNTDOWN_MIN_MS = 3_000;

function isDisconnectedWithoutActiveCall(state: VoiceState): boolean {
  return state.connectionState === 'disconnected' && !state.activeChannelId;
}

function computeRemainingAndAdjustedExpiry(
  serverExpiresAt: string,
  snapshotTsUs: number
): { remainingMs: number; disconnectExpiresAt: string } {
  const serverExpiresMs = Date.parse(serverExpiresAt);
  const localNowMs = Date.now();
  if (!Number.isFinite(serverExpiresMs)) {
    return { remainingMs: 0, disconnectExpiresAt: serverExpiresAt };
  }
  if (!Number.isFinite(snapshotTsUs) || snapshotTsUs <= 0) {
    return { remainingMs: serverExpiresMs - localNowMs, disconnectExpiresAt: serverExpiresAt };
  }
  const serverNowMs = snapshotTsUs / 1000;
  const remainingMs = serverExpiresMs - serverNowMs;
  const clockOffsetMs = serverNowMs - localNowMs;
  return {
    remainingMs,
    disconnectExpiresAt: new Date(serverExpiresMs - clockOffsetMs).toISOString(),
  };
}

function matchesExistingInProcessPrompt(
  existing: SoftDisconnectPromptState | null,
  slot: NonNullable<VoiceRosterSnapshotPayload['self_soft_disconnect']>,
  authGeneration: number
): existing is SoftDisconnectPromptState {
  if (
    existing?.coldStart !== false ||
    existing.authGeneration !== authGeneration ||
    existing.scope !== slot.scope
  ) {
    return false;
  }
  return slot.scope === 'server_channel'
    ? existing.scope === 'server_channel' && existing.channelId === slot.channel_id
    : existing.scope === 'dm_call' && existing.conversationId === slot.conversation_id;
}

function buildSoftDisconnectPromptFromSnapshot(
  slot: NonNullable<VoiceRosterSnapshotPayload['self_soft_disconnect']>,
  snapshotTsUs: number,
  authGeneration: number,
  existing: SoftDisconnectPromptState | null
): SoftDisconnectPromptState {
  const { remainingMs, disconnectExpiresAt } = computeRemainingAndAdjustedExpiry(
    slot.disconnect_expires_at,
    snapshotTsUs
  );
  const derivedMode: SoftDisconnectPromptMode =
    Number.isFinite(remainingMs) && remainingMs >= SOFT_DISCONNECT_COUNTDOWN_MIN_MS
      ? 'countdown'
      : 'expired_notice';

  const matchesExistingInProcess = matchesExistingInProcessPrompt(existing, slot, authGeneration);
  const coldStart = !matchesExistingInProcess;
  const privacyIntent = matchesExistingInProcess ? existing.privacyIntent : null;
  const mode: SoftDisconnectPromptMode =
    matchesExistingInProcess && existing.mode === 'rejoining' ? 'rejoining' : derivedMode;

  if (slot.scope === 'server_channel') {
    return {
      scope: 'server_channel',
      serverId: slot.server_id,
      serverName: slot.server_name,
      channelId: slot.channel_id,
      channelName: slot.channel_name,
      disconnectedAt: slot.disconnected_at,
      disconnectExpiresAt,
      coldStart,
      privacyIntent,
      authGeneration,
      mode,
    };
  }

  return {
    scope: 'dm_call',
    conversationId: slot.conversation_id,
    conversationName: slot.conversation_name ?? null,
    isGroup: slot.is_group,
    callId: slot.call_id ?? null,
    disconnectedAt: slot.disconnected_at,
    disconnectExpiresAt,
    coldStart,
    privacyIntent,
    authGeneration,
    mode,
  };
}

function getActiveScopeSnapshotMembers(
  state: VoiceState,
  serverMembers: Record<string, ChannelVoiceMember[]>,
  dmCalls: Record<string, ActiveDMCallEntry>
): Map<string, ChannelVoiceMember> | null {
  if (state.isDMCall) {
    const scopeId = state.dmConversationId ?? state.activeChannelId;
    if (!scopeId) return null;
    return new Map(Object.entries(dmCalls[scopeId]?.participants ?? {}));
  }
  if (!state.activeChannelId) return null;
  return new Map((serverMembers[state.activeChannelId] ?? []).map((m) => [m.userId, m]));
}

function mergeReconciledParticipant(
  participant: VoiceParticipant,
  snapshotMember: ChannelVoiceMember
): VoiceParticipant {
  if (snapshotMember.connectionState === 'soft_disconnected') {
    return {
      ...participant,
      connectionState: 'soft_disconnected',
      disconnectedAt: snapshotMember.disconnectedAt ?? participant.disconnectedAt ?? null,
      disconnectExpiresAt:
        snapshotMember.disconnectExpiresAt ?? participant.disconnectExpiresAt ?? null,
      ...(snapshotMember.eventTsUs !== undefined ? { eventTsUs: snapshotMember.eventTsUs } : {}),
    };
  }
  return {
    ...participant,
    connectionState: 'connected',
    disconnectedAt: null,
    disconnectExpiresAt: null,
    isMuted: snapshotMember.isMuted,
    isDeafened: snapshotMember.isDeafened,
    serverMuted: snapshotMember.serverMuted,
    serverDeafened: snapshotMember.serverDeafened,
    ...(snapshotMember.eventTsUs !== undefined ? { eventTsUs: snapshotMember.eventTsUs } : {}),
  };
}

function isParticipantSoftDisconnected(participant: VoiceParticipant): boolean {
  return participant.connectionState === 'soft_disconnected' || Boolean(participant.disconnectedAt);
}

function reconcileActiveCallParticipants(
  state: VoiceState,
  serverMembers: Record<string, ChannelVoiceMember[]>,
  dmCalls: Record<string, ActiveDMCallEntry>
): Pick<Partial<VoiceState>, 'participants' | 'activeSpeakerId'> {
  const snapshotMembers = getActiveScopeSnapshotMembers(state, serverMembers, dmCalls);
  if (!snapshotMembers) return {};

  let changed = false;
  let clearedSpeaker = false;
  const nextParticipants: Record<string, VoiceParticipant> = {};

  for (const [userId, participant] of Object.entries(state.participants)) {
    if (!isParticipantSoftDisconnected(participant)) {
      nextParticipants[userId] = participant;
      continue;
    }

    const snapshotMember = snapshotMembers.get(userId);
    changed = true;
    if (!snapshotMember) {
      clearedSpeaker = clearedSpeaker || state.activeSpeakerId === userId;
      continue;
    }

    nextParticipants[userId] = mergeReconciledParticipant(participant, snapshotMember);
  }

  if (!changed) return {};
  return clearedSpeaker
    ? { participants: nextParticipants, activeSpeakerId: null }
    : { participants: nextParticipants };
}

function appendUniqueId(ids: string[], id: string): string[] {
  return ids.includes(id) ? ids : [...ids, id];
}

function mergeDMJoinedParticipant(
  curParticipants: Record<string, ChannelVoiceMember>,
  userId: string,
  incomingParticipant: ChannelVoiceMember | undefined
): Record<string, ChannelVoiceMember> {
  const nextParticipants = { ...curParticipants };
  if (incomingParticipant) {
    nextParticipants[userId] = {
      ...curParticipants[userId],
      ...incomingParticipant,
      connectionState: incomingParticipant.connectionState ?? 'connected',
      disconnectedAt: incomingParticipant.disconnectedAt ?? null,
      disconnectExpiresAt: incomingParticipant.disconnectExpiresAt ?? null,
    };
  } else if (curParticipants[userId]) {
    nextParticipants[userId] = {
      ...curParticipants[userId],
      connectionState: 'connected',
      disconnectedAt: null,
      disconnectExpiresAt: null,
    };
  }
  return nextParticipants;
}

function mergeDMSoftDisconnectedParticipant(
  curParticipants: Record<string, ChannelVoiceMember>,
  userId: string,
  incomingParticipant: ChannelVoiceMember | undefined
): Record<string, ChannelVoiceMember> {
  const nextParticipants = { ...curParticipants };
  const baseParticipant = incomingParticipant ?? curParticipants[userId];
  if (baseParticipant) {
    nextParticipants[userId] = {
      ...curParticipants[userId],
      ...baseParticipant,
      connectionState: 'soft_disconnected',
      disconnectedAt:
        incomingParticipant?.disconnectedAt ?? curParticipants[userId]?.disconnectedAt ?? null,
      disconnectExpiresAt:
        incomingParticipant?.disconnectExpiresAt ??
        curParticipants[userId]?.disconnectExpiresAt ??
        null,
    };
  }
  return nextParticipants;
}

const DM_VOICE_ACTION_MEMBER_UPDATES: Partial<Record<string, Partial<ChannelVoiceMember>>> = {
  muted: { isMuted: true },
  unmuted: { isMuted: false },
  server_muted: { serverMuted: true },
  server_unmuted: { serverMuted: false },
  server_deafened: { serverDeafened: true, serverMuted: true },
  server_undeafened: { serverDeafened: false, serverMuted: false },
};

function mergeDMNonLifecycleParticipant(
  current: ChannelVoiceMember,
  actionPatch: Partial<ChannelVoiceMember> | undefined,
  incomingParticipant: ChannelVoiceMember | undefined
): ChannelVoiceMember {
  return {
    ...current,
    ...incomingParticipant,
    ...actionPatch,
    // Non-lifecycle actions (moderation, mute, media toggles) never transition
    // soft-presence state or clear lifecycle timestamps.
    connectionState: current.connectionState,
    disconnectedAt: current.disconnectedAt,
    disconnectExpiresAt: current.disconnectExpiresAt,
    eventTsUs: current.eventTsUs,
  };
}

function reduceDMCallEntry(
  existing: ActiveDMCallEntry | undefined,
  action: string,
  userId: string,
  total: number,
  options?: {
    callId?: string | null;
    isGroup?: boolean;
    participant?: ChannelVoiceMember;
  }
): { changed: boolean; entry?: ActiveDMCallEntry } {
  const curIds = existing?.participantIds ?? [];
  const curParticipants = existing?.participants ?? {};
  const callId = options?.callId === undefined ? (existing?.callId ?? null) : options.callId;
  const isGroup = options?.isGroup ?? existing?.isGroup ?? total > 2;

  if (action === 'joined') {
    return {
      changed: true,
      entry: {
        callId,
        isGroup,
        participantIds: appendUniqueId(curIds, userId),
        participants: mergeDMJoinedParticipant(curParticipants, userId, options?.participant),
        total,
      },
    };
  }
  if (action === 'soft_disconnected') {
    return {
      changed: true,
      entry: {
        callId,
        isGroup,
        participantIds: appendUniqueId(curIds, userId),
        participants: mergeDMSoftDisconnectedParticipant(
          curParticipants,
          userId,
          options?.participant
        ),
        total,
      },
    };
  }
  if (action === 'left') {
    const remaining = curIds.filter((id) => id !== userId);
    if (remaining.length === 0) return { changed: true, entry: undefined };
    const { [userId]: _, ...restParticipants } = curParticipants;
    return {
      changed: true,
      entry: {
        callId,
        isGroup,
        participantIds: remaining,
        participants: restParticipants,
        total,
      },
    };
  }
  const actionPatch = DM_VOICE_ACTION_MEMBER_UPDATES[action];
  const currentParticipant = curParticipants[userId];
  if (existing && currentParticipant && (actionPatch || options?.participant)) {
    return {
      changed: true,
      entry: {
        ...existing,
        callId,
        isGroup,
        total,
        participants: {
          ...curParticipants,
          [userId]: mergeDMNonLifecycleParticipant(
            currentParticipant,
            actionPatch,
            options?.participant
          ),
        },
      },
    };
  }
  return { changed: false };
}

function buildScopeCursorFromSnapshot(
  participants: ReadonlyArray<{
    user_id: string;
    event_ts_us: number;
    connection_state?: string;
  }>
): Record<string, VoiceEventCursorEntry> | null {
  if (participants.length === 0) return null;
  const scopeCursor: Record<string, VoiceEventCursorEntry> = {};
  for (const p of participants) {
    scopeCursor[p.user_id] = {
      tsUs: p.event_ts_us,
      rank:
        p.connection_state === 'soft_disconnected'
          ? VOICE_EVENT_RANK.soft_disconnected
          : VOICE_EVENT_RANK.joined,
    };
  }
  return scopeCursor;
}

function buildServerChannelSnapshotState(
  serverChannels: VoiceRosterSnapshotPayload['server_channels']
): {
  channelVoiceMembers: Record<string, ChannelVoiceMember[]>;
  channelServerById: Record<string, string>;
  cursors: Record<string, Record<string, VoiceEventCursorEntry>>;
} {
  const channelVoiceMembers: Record<string, ChannelVoiceMember[]> = {};
  const channelServerById: Record<string, string> = {};
  const cursors: Record<string, Record<string, VoiceEventCursorEntry>> = {};

  for (const [channelId, entry] of Object.entries(serverChannels)) {
    channelServerById[channelId] = entry.server_id;
    const members = entry.participants.map(channelVoiceMemberFromApi);
    if (members.length > 0) {
      channelVoiceMembers[channelId] = members;
    }
    const scopeCursor = buildScopeCursorFromSnapshot(entry.participants);
    if (scopeCursor) {
      cursors[channelId] = scopeCursor;
    }
  }
  return { channelVoiceMembers, channelServerById, cursors };
}

function buildDMCallsSnapshotState(
  dmCalls: VoiceRosterSnapshotPayload['dm_calls'],
  existingActiveDMCalls: Record<string, ActiveDMCallEntry>
): {
  activeDMCalls: Record<string, ActiveDMCallEntry>;
  cursors: Record<string, Record<string, VoiceEventCursorEntry>>;
} {
  const activeDMCalls: Record<string, ActiveDMCallEntry> = {};
  const cursors: Record<string, Record<string, VoiceEventCursorEntry>> = {};

  for (const [conversationId, entry] of Object.entries(dmCalls)) {
    const members = entry.participants.map(channelVoiceMemberFromApi);
    if (members.length > 0) {
      const participantIds = members.map((m) => m.userId);
      const participants = Object.fromEntries(members.map((m) => [m.userId, m]));
      const existingTotal = existingActiveDMCalls[conversationId]?.total ?? 0;
      activeDMCalls[conversationId] = {
        callId: entry.call_id ?? null,
        isGroup: entry.is_group,
        participantIds,
        participants,
        total: Math.max(existingTotal, members.length),
      };
    }
    const scopeCursor = buildScopeCursorFromSnapshot(entry.participants);
    if (scopeCursor) {
      cursors[conversationId] = scopeCursor;
    }
  }
  return { activeDMCalls, cursors };
}

function applyActiveParticipantSoftDisconnect(
  state: VoiceState,
  scopeId: string,
  userId: string,
  disconnectedAt: string | null,
  disconnectExpiresAt: string | null,
  patch: Partial<VoiceState>
): void {
  const isMatchingActiveScope =
    (state.activeChannelId === null && state.dmConversationId === null) ||
    state.activeChannelId === scopeId ||
    state.dmConversationId === scopeId;
  if (!isMatchingActiveScope) return;

  const existingParticipant = state.participants[userId];
  if (existingParticipant) {
    patch.participants = {
      ...state.participants,
      [userId]: {
        ...existingParticipant,
        connectionState: 'soft_disconnected',
        disconnectedAt,
        disconnectExpiresAt,
        isSpeaking: false,
        isVideoOn: false,
        isScreenSharing: false,
        audioStream: undefined,
        videoStream: undefined,
        screenStream: undefined,
        screenAudioStream: undefined,
      },
    };
  }
  if (state.activeSpeakerId === userId) {
    patch.activeSpeakerId = null;
  }
}

function markChannelMemberSoftDisconnected(
  channelVoiceMembers: Record<string, ChannelVoiceMember[]>,
  scopeId: string,
  userId: string,
  disconnectedAt: string | null,
  disconnectExpiresAt: string | null
): Record<string, ChannelVoiceMember[]> | undefined {
  const existingMembers = channelVoiceMembers[scopeId];
  if (!existingMembers?.some((m) => m.userId === userId)) return undefined;
  return {
    ...channelVoiceMembers,
    [scopeId]: existingMembers.map((m) =>
      m.userId === userId
        ? {
            ...m,
            connectionState: 'soft_disconnected',
            disconnectedAt,
            disconnectExpiresAt,
          }
        : m
    ),
  };
}

function markDMCallMemberSoftDisconnected(
  activeDMCalls: Record<string, ActiveDMCallEntry>,
  scopeId: string,
  userId: string,
  disconnectedAt: string | null,
  disconnectExpiresAt: string | null
): Record<string, ActiveDMCallEntry> | undefined {
  const existingCall = activeDMCalls[scopeId];
  const existingMember = existingCall?.participants[userId];
  if (!existingCall || !existingMember) return undefined;
  return {
    ...activeDMCalls,
    [scopeId]: {
      ...existingCall,
      participants: {
        ...existingCall.participants,
        [userId]: {
          ...existingMember,
          connectionState: 'soft_disconnected',
          disconnectedAt,
          disconnectExpiresAt,
        },
      },
    },
  };
}

function bumpGenerationKeys(
  generations: Record<string, number>,
  keys: Iterable<string>
): Record<string, number> {
  const next = { ...generations };
  for (const key of keys) {
    if (key) next[key] = (next[key] ?? 0) + 1;
  }
  return next;
}

function omitRecordKeys<T>(
  record: Record<string, T>,
  shouldDrop: (key: string, value: T) => boolean
): { changed: boolean; next: Record<string, T> } {
  let changed = false;
  const next: Record<string, T> = {};
  for (const [key, value] of Object.entries(record)) {
    if (shouldDrop(key, value)) {
      changed = true;
    } else {
      next[key] = value;
    }
  }
  return { changed, next };
}

function collectServerChannelIds(
  channelServerById: Record<string, string>,
  serverId: string,
  knownChannelIds?: string[]
): Set<string> {
  const prunedChannelIds = new Set<string>(knownChannelIds ?? []);
  for (const [channelId, mappedServerId] of Object.entries(channelServerById)) {
    if (mappedServerId === serverId) {
      prunedChannelIds.add(channelId);
    }
  }
  return prunedChannelIds;
}

function shouldPruneChannelPrompt(
  prompt: SoftDisconnectPromptState | null,
  dropSet: ReadonlySet<string>,
  serverId?: string
): boolean {
  if (prompt?.scope !== 'server_channel') return false;
  return dropSet.has(prompt.channelId) || (serverId !== undefined && prompt.serverId === serverId);
}

function buildPrunedChannelVoicePatch(
  state: VoiceState,
  dropSet: ReadonlySet<string>,
  serverId?: string
): Partial<VoiceState> | null {
  const membersResult = omitRecordKeys(state.channelVoiceMembers, (id) => dropSet.has(id));
  const cursorResult = omitRecordKeys(state.voiceEventCursor, (id) => dropSet.has(id));
  const indexResult = omitRecordKeys(state.channelServerById, (id) => dropSet.has(id));
  const clearPrompt = shouldPruneChannelPrompt(state.softDisconnectPrompt, dropSet, serverId);

  const patch: Partial<VoiceState> = {};
  if (membersResult.changed) patch.channelVoiceMembers = membersResult.next;
  if (cursorResult.changed) patch.voiceEventCursor = cursorResult.next;
  if (indexResult.changed) patch.channelServerById = indexResult.next;
  if (clearPrompt) patch.softDisconnectPrompt = null;
  return Object.keys(patch).length > 0 ? patch : null;
}

export const useVoiceStore = createStore<VoiceState>()((set, get) => ({
  ...initialState,

  setConnectionState: (connectionState) => set({ connectionState }),
  setActiveChannel: (channelId, channelName, serverId) =>
    set((state) => ({
      activeChannelId: channelId,
      activeChannelName: channelName ?? null,
      activeServerId: serverId ?? null,
      ...(channelId && serverId && state.channelServerById[channelId] !== serverId
        ? { channelServerById: { ...state.channelServerById, [channelId]: serverId } }
        : {}),
    })),
  setMuted: (isMuted) => set({ isMuted }),
  setDeafened: (isDeafened) => set({ isDeafened }),
  setVideoOn: (isVideoOn) => set({ isVideoOn }),
  setScreenSharing: (isScreenSharing) => set({ isScreenSharing }),
  setScreenAudioOn: (isScreenAudioOn) => set({ isScreenAudioOn }),
  setScreenAudioVerdict: (screenAudioVerdict) => set({ screenAudioVerdict }),
  setScreenAudioTargetLabel: (screenAudioTargetLabel) => set({ screenAudioTargetLabel }),
  setMachineScreenAudioCapable: (machineScreenAudioCapable) => set({ machineScreenAudioCapable }),
  setScreenAudioState: (screenAudio) => set({ screenAudio }),
  setLocalIsTesting: (localIsTesting) => set({ localIsTesting }),
  setDynamicGateStatus: (dynamicGateStatus) => set({ dynamicGateStatus }),
  setActiveSpeaker: (activeSpeakerId) => set({ activeSpeakerId }),
  setAudioInputDevice: (audioInputDeviceId) => {
    if (audioInputDeviceId === 'default') audioInputDeviceId = '';
    set({ audioInputDeviceId });
    const s = useVoiceStore.getState();
    savePersistedSettings({
      audioInputDeviceId,
      audioOutputDeviceId: s.audioOutputDeviceId,
      videoDeviceId: s.videoDeviceId,
      qualityTier: s.qualityTier,
    });
  },
  setAudioOutputDevice: (audioOutputDeviceId) => {
    if (audioOutputDeviceId === 'default') audioOutputDeviceId = '';
    set({ audioOutputDeviceId });
    const s = useVoiceStore.getState();
    savePersistedSettings({
      audioInputDeviceId: s.audioInputDeviceId,
      audioOutputDeviceId,
      videoDeviceId: s.videoDeviceId,
      qualityTier: s.qualityTier,
    });
  },
  setVideoDevice: (videoDeviceId) => {
    set({ videoDeviceId });
    const s = useVoiceStore.getState();
    savePersistedSettings({
      audioInputDeviceId: s.audioInputDeviceId,
      audioOutputDeviceId: s.audioOutputDeviceId,
      videoDeviceId,
      qualityTier: s.qualityTier,
    });
  },
  setQualityTier: (qualityTier) => {
    set({ qualityTier });
    const s = useVoiceStore.getState();
    savePersistedSettings({
      audioInputDeviceId: s.audioInputDeviceId,
      audioOutputDeviceId: s.audioOutputDeviceId,
      videoDeviceId: s.videoDeviceId,
      qualityTier,
    });
  },
  setJoinError: (joinError, recovery = null) =>
    set({ joinError, joinErrorRecovery: joinError === null ? null : recovery }),
  setEffectiveQualityTier: (effectiveQualityTier) => set({ effectiveQualityTier }),
  setDecoderHealth: (decoderHealth) => set({ decoderHealth }),
  setPacketLoss: (percent, warningThreshold = 3) => {
    set({ packetLossPercent: percent, packetLossWarning: percent >= warningThreshold });
  },

  // Screen share opt-in
  addAvailableScreenShare: (share) =>
    set((state) => {
      // Avoid duplicates
      if (state.availableScreenShares.some((s) => s.producerId === share.producerId)) return state;
      return { availableScreenShares: [...state.availableScreenShares, share] };
    }),
  removeAvailableScreenShare: (producerId) =>
    set((state) => ({
      availableScreenShares: state.availableScreenShares.filter((s) => s.producerId !== producerId),
    })),
  clearAvailableScreenShares: () => set({ availableScreenShares: [] }),

  registerActiveScreenShare: (share) =>
    set((state) => ({
      activeScreenShares: { ...state.activeScreenShares, [share.producerId]: share },
    })),
  unregisterActiveScreenShare: (producerId) =>
    set((state) => {
      if (!(producerId in state.activeScreenShares)) return state;
      const { [producerId]: _, ...rest } = state.activeScreenShares;
      return { activeScreenShares: rest };
    }),
  suppressAutoTune: (producerId) =>
    set((state) => ({
      autoTuneSuppressedProducers: { ...state.autoTuneSuppressedProducers, [producerId]: true },
    })),
  clearAutoTuneSuppression: (producerId) =>
    set((state) => {
      if (!(producerId in state.autoTuneSuppressedProducers)) return state;
      const { [producerId]: _, ...rest } = state.autoTuneSuppressedProducers;
      return { autoTuneSuppressedProducers: rest };
    }),
  resetScreenShareConsumption: () =>
    set({
      activeScreenShares: {},
      autoTuneSuppressedProducers: {},
      tunedInScreenShares: {},
      dominantScreenShareId: null,
      maxVideoSlots: 50,
      videoSlotError: null,
    }),

  addParticipant: (participant) =>
    set((state) => ({
      participants: { ...state.participants, [participant.userId]: participant },
    })),
  removeParticipant: (userId) =>
    set((state) => {
      const { [userId]: _, ...rest } = state.participants;
      return { participants: rest };
    }),
  updateParticipant: (userId, update) =>
    set((state) => {
      const existing = state.participants[userId];
      if (!existing) return state;
      return {
        participants: {
          ...state.participants,
          [userId]: { ...existing, ...update },
        },
      };
    }),
  upsertParticipant: (userId, update) =>
    set((state) => {
      const existing = state.participants[userId];
      const next: VoiceParticipant = existing
        ? { ...existing, ...update }
        : {
            userId,
            username: '',
            isMuted: false,
            isDeafened: false,
            serverMuted: false,
            serverDeafened: false,
            isVideoOn: false,
            isScreenSharing: false,
            isSpeaking: false,
            ...update,
          };
      return { participants: { ...state.participants, [userId]: next } };
    }),
  setParticipants: (participants) =>
    set({
      participants: Object.fromEntries(participants.map((p) => [p.userId, p])),
    }),
  clearParticipants: () => set({ participants: {} }),

  setScreenShareMuted: (userId, muted) =>
    set((state) => ({
      screenShareMuted: { ...state.screenShareMuted, [userId]: muted },
    })),

  setMediaPolicyPaused: (source, producerId) =>
    set((state) => ({ mediaPolicyPaused: { ...state.mediaPolicyPaused, [source]: producerId } })),
  clearMediaPolicyPausedByProducer: (producerId) =>
    set((state) => {
      const entries = Object.entries(state.mediaPolicyPaused) as [MediaPolicySource, string][];
      if (!entries.some(([, id]) => id === producerId)) return state;
      return {
        mediaPolicyPaused: Object.fromEntries(
          entries.filter(([, id]) => id !== producerId)
        ) as Partial<Record<MediaPolicySource, string>>,
      };
    }),
  setMediaPolicyInterrupt: (mediaPolicyInterrupt) => set({ mediaPolicyInterrupt }),
  clearMediaPolicyInterrupt: () => set({ mediaPolicyInterrupt: null }),
  setCaptureLease: (captureLease) => set({ captureLease }),
  setCaptureMovedNotice: (captureMovedNotice) => set({ captureMovedNotice }),
  bumpCaptureDeclined: () => set((s) => ({ captureDeclinedSeq: s.captureDeclinedSeq + 1 })),

  // Channel voice members (sidebar)
  setChannelVoiceMembers: (channelId, members) =>
    set((state) => ({
      channelVoiceMembers: { ...state.channelVoiceMembers, [channelId]: members },
    })),
  addChannelVoiceMember: (channelId, member) =>
    set((state) => {
      const existing = state.channelVoiceMembers[channelId] || [];
      // Avoid duplicates
      if (existing.some((m) => m.userId === member.userId)) return state;
      return {
        channelVoiceMembers: {
          ...state.channelVoiceMembers,
          [channelId]: [...existing, member],
        },
      };
    }),
  removeChannelVoiceMember: (channelId, userId) =>
    set((state) => {
      const existing = state.channelVoiceMembers[channelId];
      if (!existing) return state;
      const filtered = existing.filter((m) => m.userId !== userId);
      if (filtered.length === 0) {
        const { [channelId]: _, ...rest } = state.channelVoiceMembers;
        return { channelVoiceMembers: rest };
      }
      return {
        channelVoiceMembers: { ...state.channelVoiceMembers, [channelId]: filtered },
      };
    }),
  updateChannelVoiceMember: (channelId, userId, update) =>
    set((state) => {
      const existing = state.channelVoiceMembers[channelId];
      if (!existing) return state;
      return {
        channelVoiceMembers: {
          ...state.channelVoiceMembers,
          [channelId]: existing.map((m) => (m.userId === userId ? { ...m, ...update } : m)),
        },
      };
    }),
  clearAllChannelVoiceMembers: () => set({ channelVoiceMembers: {}, channelServerById: {} }),

  // Voice text chat
  setShowVoiceTextChat: (show) => set({ showVoiceTextChat: show }),
  toggleVoiceTextChat: () => set((state) => ({ showVoiceTextChat: !state.showVoiceTextChat })),
  setVoiceTextChatHeight: (height) => {
    set({ voiceTextChatHeight: height });
    try {
      localStorage.setItem('concord:voice-text-chat-height', String(height));
    } catch {
      /* ignore */
    }
  },
  setVoiceTextChatLayout: (layout) => {
    set({ voiceTextChatLayout: layout });
    try {
      localStorage.setItem('concord:voice-text-chat-layout', layout);
    } catch {
      /* ignore */
    }
  },
  toggleVoiceTextChatLayout: () =>
    set((state) => {
      const next = state.voiceTextChatLayout === 'horizontal' ? 'vertical' : 'horizontal';
      try {
        localStorage.setItem('concord:voice-text-chat-layout', next);
      } catch {
        /* ignore */
      }
      return { voiceTextChatLayout: next };
    }),
  setVoiceTextChatWidth: (width) => {
    set({ voiceTextChatWidth: width });
    try {
      localStorage.setItem('concord:voice-text-chat-width', String(width));
    } catch {
      /* ignore */
    }
  },

  // Server voice counts
  setServerVoiceCounts: (counts) => set({ serverVoiceCounts: counts }),
  setServerVoiceCount: (serverId, count) =>
    set((state) => ({
      serverVoiceCounts: { ...state.serverVoiceCounts, [serverId]: Math.max(0, count) },
    })),
  incrementServerVoiceCount: (serverId) =>
    set((state) => ({
      serverVoiceCounts: {
        ...state.serverVoiceCounts,
        [serverId]: (state.serverVoiceCounts[serverId] ?? 0) + 1,
      },
    })),
  decrementServerVoiceCount: (serverId) =>
    set((state) => ({
      serverVoiceCounts: {
        ...state.serverVoiceCounts,
        [serverId]: Math.max(0, (state.serverVoiceCounts[serverId] ?? 0) - 1),
      },
    })),

  // Multi-stream screen share
  tuneIn: (producerId, consumerId) =>
    set((state) => {
      const wasEmpty = Object.keys(state.tunedInScreenShares).length === 0;
      const next = { ...state.tunedInScreenShares, [producerId]: consumerId };
      const count = Object.keys(next).length;
      const patch = {
        tunedInScreenShares: next,
        maxVideoSlots: 50 - 5 * count,
      };
      // The first tune-in while Front 'n Center is the active view enters the
      // dominant-stream stage directly (via a ShareTunePill, auto-tune, or a
      // preserved/default 'front-center' mode) without passing through
      // toggleVoiceViewMode or handleFocusStream, the paths that normally
      // establish the stage invariant. Without repairing here, a persisted
      // 'equal' stageLayout or a null/dangling dominant would render Front 'n
      // Center as an equal grid with no dominant / no ←→ cycling. Force focus +
      // a valid dominant (the freshly tuned-in share) on that entry.
      if (wasEmpty && state.voiceViewMode === 'front-center') {
        return {
          ...patch,
          stageLayout: 'focus' as const,
          dominantScreenShareId: producerId,
        };
      }
      return patch;
    }),
  tuneOut: (producerId) =>
    set((state) => {
      const { [producerId]: _, ...rest } = state.tunedInScreenShares;
      const count = Object.keys(rest).length;
      const dominant =
        state.dominantScreenShareId === producerId
          ? (Object.keys(rest)[0] ?? null)
          : state.dominantScreenShareId;
      return {
        tunedInScreenShares: rest,
        dominantScreenShareId: dominant,
        maxVideoSlots: 50 - 5 * count,
      };
    }),
  // No-op unless the id is null or currently tuned in: an in-flight focus
  // click can race a producer-close that already reassigned the dominant id —
  // reinstating the closed producer would render a dead black stage cell.
  setDominantScreenShare: (dominantScreenShareId) =>
    set((state) =>
      dominantScreenShareId === null || dominantScreenShareId in state.tunedInScreenShares
        ? { dominantScreenShareId }
        : {}
    ),
  recalculateMaxVideoSlots: () =>
    set((state) => ({
      maxVideoSlots: 50 - 5 * Object.keys(state.tunedInScreenShares).length,
    })),
  setVideoSlotError: (videoSlotError) => set({ videoSlotError }),

  // Layout sections (Mode B)
  toggleUserFrameBar: () => set((state) => ({ showUserFrameBar: !state.showUserFrameBar })),
  toggleStreamBar: () => set((state) => ({ showStreamBar: !state.showStreamBar })),
  setUserFrameBarHeight: (userFrameBarHeight) => set({ userFrameBarHeight }),
  setStreamBarHeight: (streamBarHeight) => set({ streamBarHeight }),
  setStageLayout: (stageLayout) => set({ stageLayout }),
  toggleStageLayout: () =>
    set((state) => ({ stageLayout: state.stageLayout === 'equal' ? 'focus' : 'equal' })),
  setVoiceViewMode: (mode) => set((state) => enterViewModePatch(state, mode)),
  toggleVoiceViewMode: () =>
    set((state) =>
      enterViewModePatch(state, state.voiceViewMode === 'tile' ? 'front-center' : 'tile')
    ),

  // Stream focus behavior
  setKeepActiveWhileUnfocused: (keep) => {
    set({ keepActiveWhileUnfocused: keep });
    try {
      localStorage.setItem('concord:keep-active-unfocused', String(keep));
    } catch {
      /* ignore */
    }
  },
  setLocalStreamPaused: (localStreamPaused) => set({ localStreamPaused }),

  setVoiceControlsPinned: (voiceControlsPinned) => set({ voiceControlsPinned }),
  toggleVoiceControlsPinned: () =>
    set((state) => ({ voiceControlsPinned: !state.voiceControlsPinned })),
  setPersistentTextChatHeight: (persistentTextChatHeight) => set({ persistentTextChatHeight }),

  setDMCall: (isDMCall, conversationId) =>
    set({
      isDMCall,
      dmConversationId: isDMCall ? (conversationId ?? null) : null,
    }),

  setGroupDMInfo: (isGroupDM, callerDMRole) => set({ isGroupDM, callerDMRole }),
  setEffectivePermissions: (effectivePermissions) => set({ effectivePermissions }),

  setCallState: (callState) => set({ callState }),

  // Active DM-call roster reducer (#1219 R4, voice roster v2). Reduces live
  // `dm_voice_state_update` deltas into the per-conversation roster.
  applyDMVoiceState: (conversationId, action, userId, total, options) =>
    set((state) => {
      if (action === 'room_empty') {
        const next = { ...state.activeDMCalls };
        delete next[conversationId];
        return { activeDMCalls: next };
      }
      // joined/left/soft_disconnected require a userId — guard the optional field
      // before mutating (the schema marks user_id optional for some voice actions).
      if (!userId) return {};
      const result = reduceDMCallEntry(
        state.activeDMCalls[conversationId],
        action,
        userId,
        total,
        options
      );
      if (!result.changed) return {};
      const next = { ...state.activeDMCalls };
      if (result.entry) {
        next[conversationId] = result.entry;
      } else {
        delete next[conversationId];
      }
      return { activeDMCalls: next };
    }),
  seedActiveDMCall: (conversationId, participantIds, total, options) =>
    set((state) => {
      const existing = state.activeDMCalls[conversationId];
      const callId = options?.callId !== undefined ? options.callId : (existing?.callId ?? null);
      const isGroup =
        options?.isGroup !== undefined ? options.isGroup : (existing?.isGroup ?? total > 2);
      let participants: Record<string, ChannelVoiceMember>;
      if (Array.isArray(options?.participants)) {
        participants = Object.fromEntries(options.participants.map((p) => [p.userId, p]));
      } else if (options?.participants) {
        participants = { ...options.participants };
      } else if (existing?.participants) {
        const idSet = new Set(participantIds);
        participants = Object.fromEntries(
          Object.entries(existing.participants).filter(([id]) => idSet.has(id))
        );
      } else {
        participants = {};
      }
      return {
        activeDMCalls: {
          ...state.activeDMCalls,
          [conversationId]: { callId, isGroup, participantIds, participants, total },
        },
      };
    }),
  clearActiveDMCall: (conversationId) =>
    set((state) => {
      const next = { ...state.activeDMCalls };
      delete next[conversationId];
      return { activeDMCalls: next };
    }),
  clearAllActiveDMCalls: () => set({ activeDMCalls: {} }),

  applyVoiceRosterSnapshot: (snapshot, authGeneration) => {
    let shouldReleaseLease = false;
    set((state) => {
      const serverSnapshot = buildServerChannelSnapshotState(snapshot.server_channels);
      const dmSnapshot = buildDMCallsSnapshotState(snapshot.dm_calls, state.activeDMCalls);
      const preserveUpdateRecovery =
        snapshot.self_soft_disconnect === null &&
        (state.softDisconnectPrompt?.mode === 'update_recovery' ||
          state.softDisconnectPrompt?.fromUpdateRecovery === true) &&
        state.softDisconnectPrompt.authGeneration === authGeneration &&
        isDisconnectedWithoutActiveCall(state);
      let nextPrompt: SoftDisconnectPromptState | null = null;
      if (snapshot.self_soft_disconnect) {
        nextPrompt = buildSoftDisconnectPromptFromSnapshot(
          snapshot.self_soft_disconnect,
          snapshot.snapshot_ts_us,
          authGeneration,
          state.softDisconnectPrompt
        );
      } else if (preserveUpdateRecovery) {
        nextPrompt = state.softDisconnectPrompt;
      }
      const activeParticipantPatch = reconcileActiveCallParticipants(
        state,
        serverSnapshot.channelVoiceMembers,
        dmSnapshot.activeDMCalls
      );

      if (
        state.softDisconnectPrompt !== null &&
        nextPrompt === null &&
        isDisconnectedWithoutActiveCall(state)
      ) {
        shouldReleaseLease = true;
      }

      return {
        channelVoiceMembers: serverSnapshot.channelVoiceMembers,
        channelServerById: serverSnapshot.channelServerById,
        activeDMCalls: dmSnapshot.activeDMCalls,
        voiceEventCursor: { ...serverSnapshot.cursors, ...dmSnapshot.cursors },
        hasVoiceRosterSnapshot: true,
        voiceRosterSnapshotSeq: state.voiceRosterSnapshotSeq + 1,
        softDisconnectPrompt: nextPrompt,
        ...activeParticipantPatch,
      };
    });
    if (shouldReleaseLease) releaseVoiceJoinWhenCapturesSettle();
  },

  markParticipantSoftDisconnected: (scopeId, userId, disconnectedAt, disconnectExpiresAt, isDM) =>
    set((state) => {
      const patch: Partial<VoiceState> = {};

      applyActiveParticipantSoftDisconnect(
        state,
        scopeId,
        userId,
        disconnectedAt,
        disconnectExpiresAt,
        patch
      );

      if (!isDM) {
        const nextMembers = markChannelMemberSoftDisconnected(
          state.channelVoiceMembers,
          scopeId,
          userId,
          disconnectedAt,
          disconnectExpiresAt
        );
        if (nextMembers) patch.channelVoiceMembers = nextMembers;
      }

      const shouldUpdateDM =
        isDM === true || (isDM === undefined && scopeId in state.activeDMCalls);
      if (shouldUpdateDM) {
        const nextDMCalls = markDMCallMemberSoftDisconnected(
          state.activeDMCalls,
          scopeId,
          userId,
          disconnectedAt,
          disconnectExpiresAt
        );
        if (nextDMCalls) patch.activeDMCalls = nextDMCalls;
      }

      return Object.keys(patch).length > 0 ? patch : state;
    }),

  shouldAcceptVoiceEvent: (scopeId, userId, tsUs, rank) => {
    const existing = get().voiceEventCursor[scopeId]?.[userId];
    return isNewerVoiceEvent(existing, tsUs, rank);
  },

  recordVoiceEventCursor: (scopeId, userId, tsUs, rank) =>
    set((state) => {
      const existingScope = state.voiceEventCursor[scopeId];
      const existing = existingScope?.[userId];
      if (!isNewerVoiceEvent(existing, tsUs, rank)) return state;
      return {
        voiceEventCursor: {
          ...state.voiceEventCursor,
          [scopeId]: {
            ...existingScope,
            [userId]: { tsUs, rank },
          },
        },
      };
    }),

  setSoftDisconnectPrompt: (softDisconnectPrompt) => set({ softDisconnectPrompt }),

  updateSoftDisconnectPrompt: (update) =>
    set((state) => {
      const current = state.softDisconnectPrompt;
      if (!current) return state;
      if (current.scope === 'server_channel') {
        return {
          softDisconnectPrompt: {
            ...current,
            disconnectedAt: update.disconnectedAt ?? current.disconnectedAt,
            disconnectExpiresAt: update.disconnectExpiresAt ?? current.disconnectExpiresAt,
            coldStart: update.coldStart ?? current.coldStart,
            privacyIntent:
              update.privacyIntent !== undefined ? update.privacyIntent : current.privacyIntent,
            mode: update.mode ?? current.mode,
            errorMessage: 'errorMessage' in update ? update.errorMessage : current.errorMessage,
            serverName: update.serverName ?? current.serverName,
            channelName: update.channelName ?? current.channelName,
          },
        };
      }
      return {
        softDisconnectPrompt: {
          ...current,
          disconnectedAt: update.disconnectedAt ?? current.disconnectedAt,
          disconnectExpiresAt: update.disconnectExpiresAt ?? current.disconnectExpiresAt,
          coldStart: update.coldStart ?? current.coldStart,
          privacyIntent:
            update.privacyIntent !== undefined ? update.privacyIntent : current.privacyIntent,
          mode: update.mode ?? current.mode,
          errorMessage: 'errorMessage' in update ? update.errorMessage : current.errorMessage,
          conversationName:
            update.conversationName !== undefined
              ? update.conversationName
              : current.conversationName,
          callId: update.callId !== undefined ? update.callId : current.callId,
        },
      };
    }),

  clearSoftDisconnectPrompt: (options) => {
    let shouldReleaseLease = false;
    set((state) => {
      if (state.softDisconnectPrompt === null) return state;
      if (!options?.keepCaptureLease && isDisconnectedWithoutActiveCall(state)) {
        shouldReleaseLease = true;
      }
      return { softDisconnectPrompt: null };
    });
    if (shouldReleaseLease) releaseVoiceJoinWhenCapturesSettle();
  },
  setHasVoiceRosterSnapshot: (hasVoiceRosterSnapshot) =>
    set((state) => ({
      hasVoiceRosterSnapshot,
      voiceRosterSnapshotSeq: hasVoiceRosterSnapshot ? state.voiceRosterSnapshotSeq : 0,
    })),
  resetVoicePruneGeneration: () =>
    set({ voicePruneGenerationByChannel: {}, voicePruneGenerationByServer: {} }),
  clearVoiceEventCursor: () => set({ voiceEventCursor: {} }),

  recordChannelServer: (channelId, serverId) =>
    set((state) => {
      if (!channelId || !serverId || state.channelServerById[channelId] === serverId) {
        return state;
      }
      return {
        channelServerById: { ...state.channelServerById, [channelId]: serverId },
      };
    }),

  pruneChannelVoiceState: (channelId) => {
    let shouldReleaseLease = false;
    set((state) => {
      const hasMembers = channelId in state.channelVoiceMembers;
      const hasCursor = channelId in state.voiceEventCursor;
      const hasIndex = channelId in state.channelServerById;
      const clearPrompt =
        state.softDisconnectPrompt?.scope === 'server_channel' &&
        state.softDisconnectPrompt.channelId === channelId;

      const patch: Partial<VoiceState> = {
        voicePruneGenerationByChannel: bumpGenerationKeys(state.voicePruneGenerationByChannel, [
          channelId,
        ]),
      };
      if (hasMembers) {
        const { [channelId]: _, ...rest } = state.channelVoiceMembers;
        patch.channelVoiceMembers = rest;
      }
      if (hasCursor) {
        const { [channelId]: _, ...rest } = state.voiceEventCursor;
        patch.voiceEventCursor = rest;
      }
      if (hasIndex) {
        const { [channelId]: _, ...rest } = state.channelServerById;
        patch.channelServerById = rest;
      }
      if (clearPrompt) {
        patch.softDisconnectPrompt = null;
        if (isDisconnectedWithoutActiveCall(state)) shouldReleaseLease = true;
      }
      return patch;
    });
    if (shouldReleaseLease) releaseVoiceJoinWhenCapturesSettle();
  },

  pruneServerVoiceState: (serverId, knownChannelIds) => {
    let shouldReleaseLease = false;
    set((state) => {
      const prunedChannelIds = collectServerChannelIds(
        state.channelServerById,
        serverId,
        knownChannelIds
      );
      const patch = buildPrunedChannelVoicePatch(state, prunedChannelIds, serverId) ?? {};
      patch.voicePruneGenerationByServer = bumpGenerationKeys(state.voicePruneGenerationByServer, [
        serverId,
      ]);
      if (prunedChannelIds.size > 0) {
        patch.voicePruneGenerationByChannel = bumpGenerationKeys(
          state.voicePruneGenerationByChannel,
          prunedChannelIds
        );
      }
      if (patch.softDisconnectPrompt === null && isDisconnectedWithoutActiveCall(state)) {
        shouldReleaseLease = true;
      }
      if (serverId in state.serverVoiceCounts) {
        const { [serverId]: _, ...restCounts } = state.serverVoiceCounts;
        patch.serverVoiceCounts = restCounts;
      }
      return patch;
    });
    if (shouldReleaseLease) releaseVoiceJoinWhenCapturesSettle();
  },

  pruneDMVoiceState: (conversationId) => {
    let shouldReleaseLease = false;
    set((state) => {
      const hasCall = conversationId in state.activeDMCalls;
      const hasCursor = conversationId in state.voiceEventCursor;
      const clearPrompt =
        state.softDisconnectPrompt?.scope === 'dm_call' &&
        state.softDisconnectPrompt.conversationId === conversationId;

      if (!hasCall && !hasCursor && !clearPrompt) return state;

      const patch: Partial<VoiceState> = {};
      if (hasCall) {
        const { [conversationId]: _, ...rest } = state.activeDMCalls;
        patch.activeDMCalls = rest;
      }
      if (hasCursor) {
        const { [conversationId]: _, ...rest } = state.voiceEventCursor;
        patch.voiceEventCursor = rest;
      }
      if (clearPrompt) {
        patch.softDisconnectPrompt = null;
        if (isDisconnectedWithoutActiveCall(state)) shouldReleaseLease = true;
      }
      return patch;
    });
    if (shouldReleaseLease) releaseVoiceJoinWhenCapturesSettle();
  },

  pruneServerVoiceMembers: (channelIdsToDrop) => {
    let shouldReleaseLease = false;
    set((state) => {
      if (channelIdsToDrop.length === 0) return state;
      const patch = buildPrunedChannelVoicePatch(state, new Set(channelIdsToDrop)) ?? {};
      patch.voicePruneGenerationByChannel = bumpGenerationKeys(
        state.voicePruneGenerationByChannel,
        channelIdsToDrop
      );
      if (patch.softDisconnectPrompt === null && isDisconnectedWithoutActiveCall(state)) {
        shouldReleaseLease = true;
      }
      return patch;
    });
    if (shouldReleaseLease) releaseVoiceJoinWhenCapturesSettle();
  },

  setSoloBandwidthSaving: (isSoloBandwidthSaving) => set({ isSoloBandwidthSaving }),
  setSoloBandwidthNotification: (soloBandwidthNotification) => set({ soloBandwidthNotification }),

  setCodecFloor: (codecFloor) => set({ codecFloor }),
  setActiveCameraCodec: (activeCameraCodec) => set({ activeCameraCodec }),
  setActiveScreenCodec: (activeScreenCodec) => set({ activeScreenCodec }),

  reset: () =>
    set((state) => ({
      ...initialState,
      // Preserve server-wide voice member data, active DM call rosters,
      // soft-disconnect prompt, snapshot bootstrap state, and event cursors
      // across ordinary call join/leave. resetService.gracefulReset() clears
      // all of these on logout / account switch.
      channelVoiceMembers: state.channelVoiceMembers,
      channelServerById: state.channelServerById,
      activeDMCalls: state.activeDMCalls,
      softDisconnectPrompt: state.softDisconnectPrompt,
      hasVoiceRosterSnapshot: state.hasVoiceRosterSnapshot,
      voiceRosterSnapshotSeq: state.voiceRosterSnapshotSeq,
      voicePruneGenerationByChannel: state.voicePruneGenerationByChannel,
      voicePruneGenerationByServer: state.voicePruneGenerationByServer,
      voiceEventCursor: state.voiceEventCursor,
      // Preserve the machine's per-process-audio claim (#3198). It is a per-SESSION
      // machine fact, not call state: main pushes it once on handshake settle and on
      // `did-finish-load`, so wiping it here would leave the ladder on the pre-addon
      // rungs for every call after the first -- degraded (never widened), but wrong.
      machineScreenAudioCapable: state.machineScreenAudioCapable,
      // Preserve the #2153 eviction/cooldown interrupt. The server's force-disconnect
      // lands BEFORE the 'io server disconnect' that runs emergencyCleanup() → reset(),
      // and handleJoinFailure resets before its 'error' transition; wiping it here would
      // tear down the one explanation the user gets. resetService clears it on account
      // change instead, and the dialog clears it on dismiss.
      mediaPolicyInterrupt: state.mediaPolicyInterrupt,
      // Preserve the #87 capture lease view and the moved notice: a `moved` revocation
      // sets the notice and then runs emergencyCleanup() → reset(), and the lease is
      // main's fact about this connection, not call state. resetService clears both.
      captureLease: state.captureLease,
      captureMovedNotice: state.captureMovedNotice,
      // Preserve device settings across join/leave (they're persisted to localStorage)
      audioInputDeviceId: state.audioInputDeviceId,
      audioOutputDeviceId: state.audioOutputDeviceId,
      videoDeviceId: state.videoDeviceId,
      qualityTier: state.qualityTier,
      // Preserve text chat preferences
      voiceTextChatHeight: state.voiceTextChatHeight,
      voiceTextChatLayout: state.voiceTextChatLayout,
      voiceTextChatWidth: state.voiceTextChatWidth,
      // Preserve server voice counts (cross-server state)
      serverVoiceCounts: state.serverVoiceCounts,
      // Preserve section height & layout preferences
      userFrameBarHeight: state.userFrameBarHeight,
      streamBarHeight: state.streamBarHeight,
      stageLayout: state.stageLayout,
      voiceViewMode: state.voiceViewMode,
      // Preserve stream focus preference
      keepActiveWhileUnfocused: state.keepActiveWhileUnfocused,
      // Preserve persistent bar text chat height
      persistentTextChatHeight: state.persistentTextChatHeight,
    })),
}));
