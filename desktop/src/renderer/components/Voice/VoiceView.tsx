import React, {
  useEffect,
  useRef,
  useCallback,
  useMemo,
  useId,
  useState,
  useSyncExternalStore,
} from 'react';
import { Lock, Users, ChevronUp, ChevronDown } from 'lucide-react';
import { createResizeKeyHandler } from '../../utils/ui/resizeKeyboard';
import {
  useVoiceStore,
  MAX_TUNED_SCREEN_SHARES,
  type ChannelVoiceMember,
} from '../../stores/voice/voiceStore';
import { useChannelStore } from '../../stores/chat/channelStore';
import { useCanAccessNsfw } from '../../hooks/ui/useCanAccessNsfw';
import NsfwChannelGate from '../Channels/NsfwChannelGate';
import { useMemberStore } from '../../stores/chat/memberStore';
import { useHasVoiceTextTarget } from '../../hooks/voice/useVoiceTextChatTarget';
// voiceService is loaded on-demand via dynamic import() — see voiceService.ts
import { UserFrameGrid } from './ParticipantGrid';
import UserFrameBar from './UserFrameBar';
import ShareTunePill from './ShareTunePill';
import VoiceStage from './VoiceStage';
import StreamBar from './StreamBar';
import VoiceControls from './VoiceControls';
import VoiceTextChat from './VoiceTextChat';
import VoiceViewSwitch from './VoiceViewSwitch';
import { CaptureLeaseHint } from './CaptureLeaseAnnouncer';
import { VoiceDisconnectAvatar, VoiceDisconnectNameChip } from './VoiceDisconnectBadge';
import MemberProfileCard, { type ProfileCardMember } from '../Members/MemberProfileCard';
import { resolveUserAccentColors } from '../../utils/ui/schemeColors';
import { isAcquirePending, subscribeAcquirePending } from '../../services/voice/captureLeaseClient';
import './VoiceView.css';

interface VoiceViewProps {
  channelId: string;
  channelName: string;
}

const MIN_CHAT_HEIGHT = 150;
const MAX_CHAT_RATIO = 0.7;
const MIN_CHAT_WIDTH = 250;
const MAX_CHAT_WIDTH_RATIO = 0.5;
const MIN_SECTION_HEIGHT = 80;
const PREJOIN_MAX_VISIBLE = 8;
const EMPTY_MEMBERS: ChannelVoiceMember[] = [];

/** Compute new chat panel size during a drag resize. */
function computeChatResizeValue(
  isVertical: boolean,
  containerRect: DOMRect,
  startPos: number,
  movePos: number,
  startSize: number
): number {
  const delta = startPos - movePos;
  if (isVertical) {
    const maxWidth = containerRect.width * MAX_CHAT_WIDTH_RATIO;
    return Math.min(maxWidth, Math.max(MIN_CHAT_WIDTH, startSize + delta));
  }
  const maxHeight = containerRect.height * MAX_CHAT_RATIO;
  return Math.min(maxHeight, Math.max(MIN_CHAT_HEIGHT, startSize + delta));
}

/* ── Extracted sub-components (reduces cognitive complexity — S3776) ── */

/** Compute the join prompt subtitle text. */
function getJoinSubtitle(
  isConnecting: boolean,
  memberCount: number,
  disconnectedCount: number
): string {
  if (isConnecting) return 'Connecting...';
  if (memberCount > 0) {
    const plural = memberCount === 1 ? '' : 's';
    const base = `${memberCount} user${plural} in this channel`;
    return disconnectedCount > 0 ? `${base} · ${disconnectedCount} disconnected` : base;
  }
  return 'No one is in this voice channel yet.';
}

/** Resolve the label of the voice channel the user would leave when switching. */
function resolveSwitchChannelLabel(
  activeChannelName: string | null,
  fallbackChannelName: string | undefined,
  isDMCall: boolean,
  isGroupDM: boolean
): string {
  const named = activeChannelName?.trim() || fallbackChannelName?.trim();
  if (named) return named;
  if (isDMCall) return isGroupDM ? 'Group voice call' : 'Direct message call';
  return 'your current voice channel';
}

function isMemberSoftDisconnected(member: ChannelVoiceMember): boolean {
  return member.connectionState === 'soft_disconnected' || Boolean(member.disconnectedAt);
}

interface PreJoinParticipantCardProps {
  member: ChannelVoiceMember;
  onSelect: (event: React.MouseEvent<HTMLButtonElement>, member: ChannelVoiceMember) => void;
}

const PreJoinParticipantCard: React.FC<PreJoinParticipantCardProps> = ({ member, onSelect }) => {
  const displayName = member.displayName || member.username;
  const isDisconnected = isMemberSoftDisconnected(member);
  const memberColorScheme = useMemberStore(
    (s) => s.members.find((m) => m.user_id === member.userId)?.color_scheme
  );
  const userColors = useMemo(() => resolveUserAccentColors(memberColorScheme), [memberColorScheme]);

  return (
    <button
      type="button"
      className={`voice-view__join-card${isDisconnected ? ' voice-view__join-card--disconnected' : ''}`}
      title={isDisconnected ? `${displayName} — Disconnected — waiting to reconnect…` : displayName}
      onClick={(e) => onSelect(e, member)}
    >
      <span className="voice-view__join-card-avatar" aria-hidden="true">
        <VoiceDisconnectAvatar
          size={44}
          avatarUrl={member.avatarUrl}
          displayName={displayName}
          userColors={userColors}
          disconnected={isDisconnected}
        />
      </span>
      <span className="voice-view__join-card-name">
        <VoiceDisconnectNameChip displayName={displayName} disconnected={isDisconnected} compact />
      </span>
    </button>
  );
};

interface JoinPromptProps {
  channelName: string;
  isConnecting: boolean;
  members: ChannelVoiceMember[];
  activeChannelId: string | null;
  activeChannelName: string | null;
  isDMCall: boolean;
  isGroupDM: boolean;
  targetChannelId: string;
  onJoin: () => void;
}

function getJoinButtonLabel(showConnecting: boolean, isSwitching: boolean): string {
  if (showConnecting) return 'Connecting...';
  return isSwitching ? 'Switch to Voice' : 'Join Voice';
}

/** Displayed when the user is not connected to the voice channel. */
const JoinPrompt: React.FC<JoinPromptProps> = ({
  channelName,
  isConnecting,
  members,
  activeChannelId,
  activeChannelName,
  isDMCall,
  isGroupDM,
  targetChannelId,
  onJoin,
}) => {
  // #87: from the click until main answers the capture prompt, the control is busy but
  // stays focusable (aria-disabled + a guarded click, never native `disabled`), so focus
  // is still here when the user chooses Stay.
  const joinPending = useSyncExternalStore(subscribeAcquirePending, isAcquirePending);
  const leaseHeldElsewhere = useVoiceStore((s) => s.captureLease === 'other');
  const fallbackActiveChannelName = useChannelStore((s) =>
    activeChannelId ? s.channels.find((c) => c.id === activeChannelId)?.name : undefined
  );
  const [expanded, setExpanded] = useState(false);
  const [profileCard, setProfileCard] = useState<{
    member: ProfileCardMember;
    position: { x: number; y: number };
  } | null>(null);

  const leaseHintId = useId();
  const switchHintId = useId();
  const showConnecting = isConnecting || joinPending;
  const isSwitching = Boolean(activeChannelId && activeChannelId !== targetChannelId);
  const switchLabel = isSwitching
    ? resolveSwitchChannelLabel(activeChannelName, fallbackActiveChannelName, isDMCall, isGroupDM)
    : null;

  const disconnectedCount = members.filter(isMemberSoftDisconnected).length;
  const hasOverflow = members.length > PREJOIN_MAX_VISIBLE;
  const visibleMembers =
    !hasOverflow || expanded ? members : members.slice(0, PREJOIN_MAX_VISIBLE - 1);
  const hiddenCount = members.length - (PREJOIN_MAX_VISIBLE - 1);

  const describedBy =
    [isSwitching ? switchHintId : null, leaseHeldElsewhere ? leaseHintId : null]
      .filter(Boolean)
      .join(' ') || undefined;

  const handleCardSelect = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>, member: ChannelVoiceMember) => {
      event.stopPropagation();
      const serverMember = useMemberStore
        .getState()
        .members.find((m) => m.user_id === member.userId);
      const rect = event.currentTarget.getBoundingClientRect();
      setProfileCard({
        member: {
          user_id: member.userId,
          username: member.username,
          display_name: member.displayName ?? serverMember?.display_name ?? undefined,
          avatar_url: member.avatarUrl ?? serverMember?.avatar_url ?? undefined,
          bio: serverMember?.bio ?? undefined,
          header_image_url: serverMember?.header_image_url ?? undefined,
          color_scheme: serverMember?.color_scheme ?? undefined,
          role: serverMember?.role,
          joined_at: serverMember?.joined_at,
        },
        position: {
          x: event.clientX > 0 ? event.clientX : rect.right,
          y: event.clientY > 0 ? event.clientY : rect.bottom,
        },
      });
    },
    []
  );

  return (
    <div className="voice-view">
      <div className="voice-view__join">
        {members.length === 0 && (
          <div className="voice-view__join-icon">
            <Users size={48} aria-hidden="true" />
          </div>
        )}
        <h2 className="voice-view__join-title">{channelName}</h2>
        {members.length > 0 && (
          <div className="voice-view__join-roster">
            {visibleMembers.map((member) => (
              <PreJoinParticipantCard
                key={member.userId}
                member={member}
                onSelect={handleCardSelect}
              />
            ))}
            {hasOverflow && (
              <button
                type="button"
                className="voice-view__join-overflow"
                aria-expanded={expanded}
                onClick={() => setExpanded((v) => !v)}
              >
                {expanded ? 'Show less' : `+${hiddenCount}`}
              </button>
            )}
          </div>
        )}
        <p className="voice-view__join-subtitle">
          {getJoinSubtitle(showConnecting, members.length, disconnectedCount)}
        </p>
        <button
          type="button"
          className="voice-view__join-btn"
          onClick={() => {
            if (!joinPending) onJoin();
          }}
          disabled={isConnecting && !joinPending}
          aria-disabled={joinPending || undefined}
          aria-busy={joinPending || undefined}
          aria-describedby={describedBy}
        >
          {getJoinButtonLabel(showConnecting, isSwitching)}
        </button>
        {isSwitching && switchLabel && (
          <p id={switchHintId} className="voice-view__join-switch-hint">
            You&apos;ll leave {switchLabel}
          </p>
        )}
        {leaseHeldElsewhere && <CaptureLeaseHint id={leaseHintId} />}
        {profileCard && (
          <MemberProfileCard
            member={profileCard.member}
            position={profileCard.position}
            onClose={() => setProfileCard(null)}
          />
        )}
      </div>
    </div>
  );
};

interface HeaderBadgesProps {
  participantCount: number;
  effectiveQualityTier: string;
  decoderHealth: string;
}

/** Header metadata badges: E2EE, participant count, quality tier, decoder health. */
const HeaderBadges: React.FC<HeaderBadgesProps> = ({
  participantCount,
  effectiveQualityTier,
  decoderHealth,
}) => (
  <div className="voice-view__header-meta">
    <span className="voice-view__badge voice-view__badge--encrypted">
      <Lock size={12} />
      E2EE
    </span>
    <span className="voice-view__badge">
      <Users size={12} />
      {participantCount}
    </span>
    <span className="voice-view__badge voice-view__badge--quality">{effectiveQualityTier}</span>
    {decoderHealth !== 'green' && (
      <span className={`voice-view__badge voice-view__badge--decoder-${decoderHealth}`}>
        {decoderHealth === 'yellow' ? 'Decode Warning' : 'Decode Overload'}
      </span>
    )}
  </div>
);

interface ScreenShareLayoutProps {
  showUserFrameBar: boolean;
  userFrameBarHeight: number;
  onUserFrameResize: (e: React.MouseEvent) => void;
  userFrameResizeKeyHandler: (e: React.KeyboardEvent) => void;
  toggleUserFrameBar: () => void;
  showStreamSection: boolean;
  streamBarHeight: number;
  onStreamBarResize: (e: React.MouseEvent) => void;
  streamBarResizeKeyHandler: (e: React.KeyboardEvent) => void;
  toggleStreamBar: () => void;
  showStreamBar: boolean;
}

/**
 * Slim fallback strip of per-share tune pills, shown in Front 'n Center when
 * the user-frame bar (the pills' normal home) is collapsed — per-share tune
 * in/out must stay reachable in every layout state.
 */
const SharePillStrip: React.FC = () => {
  const activeScreenShares = useVoiceStore((s) => s.activeScreenShares);
  const tunedInScreenShares = useVoiceStore((s) => s.tunedInScreenShares);
  const remoteShares = Object.values(activeScreenShares).filter((s) => !s.isLocal);
  if (remoteShares.length === 0) return null;
  const atCap = Object.keys(tunedInScreenShares).length >= MAX_TUNED_SCREEN_SHARES;
  return (
    <div className="voice-view__share-pill-strip">
      {remoteShares.map((share) => (
        <ShareTunePill
          key={share.producerId}
          share={share}
          tunedIn={share.producerId in tunedInScreenShares}
          atCap={atCap}
          compact
          showName
        />
      ))}
    </div>
  );
};

/** Three-section layout when screen shares are active (user frames, stage, stream bar). */
const ScreenShareLayout: React.FC<ScreenShareLayoutProps> = ({
  showUserFrameBar,
  userFrameBarHeight,
  onUserFrameResize,
  userFrameResizeKeyHandler,
  toggleUserFrameBar,
  showStreamSection,
  streamBarHeight,
  onStreamBarResize,
  streamBarResizeKeyHandler,
  toggleStreamBar,
  showStreamBar,
}) => (
  <>
    {showUserFrameBar ? <UserFrameBar height={userFrameBarHeight} /> : <SharePillStrip />}

    <div className="voice-view__section-handle">
      <button
        type="button"
        className="voice-view__section-handle-grip"
        onMouseDown={onUserFrameResize}
        onKeyDown={userFrameResizeKeyHandler}
        tabIndex={0}
        aria-label="Resize user frame bar"
      />
      <button
        className="voice-view__section-toggle"
        onClick={toggleUserFrameBar}
        title={showUserFrameBar ? 'Hide user frames' : 'Show user frames'}
      >
        {showUserFrameBar ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
      </button>
    </div>

    <VoiceStage />

    {showStreamSection && (
      <div className="voice-view__section-handle">
        <button
          type="button"
          className="voice-view__section-handle-grip"
          onMouseDown={onStreamBarResize}
          onKeyDown={streamBarResizeKeyHandler}
          tabIndex={0}
          aria-label="Resize stream bar"
        />
        <button
          className="voice-view__section-toggle"
          onClick={toggleStreamBar}
          title={showStreamBar ? 'Hide stream bar' : 'Show stream bar'}
        >
          {showStreamBar ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
        </button>
      </div>
    )}

    {showStreamSection && showStreamBar && <StreamBar height={streamBarHeight} />}
  </>
);

const VoiceView: React.FC<VoiceViewProps> = ({ channelId, channelName }) => {
  const activeChannelId = useVoiceStore((s) => s.activeChannelId);
  const voiceChannel = useChannelStore((s) => s.channels.find((c) => c.id === channelId));
  const nsfw = useCanAccessNsfw();
  const isNsfwGated = voiceChannel?.is_nsfw === true && !nsfw.canAccess;
  const activeChannelName = useVoiceStore((s) => s.activeChannelName);
  const isDMCall = useVoiceStore((s) => s.isDMCall);
  const isGroupDM = useVoiceStore((s) => s.isGroupDM);
  const connectionState = useVoiceStore((s) => s.connectionState);
  const participants = useVoiceStore((s) => s.participants);
  const preJoinMembers = useVoiceStore((s) => s.channelVoiceMembers[channelId] ?? EMPTY_MEMBERS);
  const effectiveQualityTier = useVoiceStore((s) => s.effectiveQualityTier);
  const decoderHealth = useVoiceStore((s) => s.decoderHealth);
  const showVoiceTextChat = useVoiceStore((s) => s.showVoiceTextChat);
  const voiceTextChatHeight = useVoiceStore((s) => s.voiceTextChatHeight);
  const setVoiceTextChatHeight = useVoiceStore((s) => s.setVoiceTextChatHeight);
  const voiceTextChatLayout = useVoiceStore((s) => s.voiceTextChatLayout);
  const voiceTextChatWidth = useVoiceStore((s) => s.voiceTextChatWidth);
  const setVoiceTextChatWidth = useVoiceStore((s) => s.setVoiceTextChatWidth);
  const tunedInScreenShares = useVoiceStore((s) => s.tunedInScreenShares);
  const showUserFrameBar = useVoiceStore((s) => s.showUserFrameBar);
  const showStreamBar = useVoiceStore((s) => s.showStreamBar);
  const userFrameBarHeight = useVoiceStore((s) => s.userFrameBarHeight);
  const streamBarHeight = useVoiceStore((s) => s.streamBarHeight);
  const setUserFrameBarHeight = useVoiceStore((s) => s.setUserFrameBarHeight);
  const setStreamBarHeight = useVoiceStore((s) => s.setStreamBarHeight);
  const toggleUserFrameBar = useVoiceStore((s) => s.toggleUserFrameBar);
  const toggleStreamBar = useVoiceStore((s) => s.toggleStreamBar);
  const stageLayout = useVoiceStore((s) => s.stageLayout);
  const voiceViewMode = useVoiceStore((s) => s.voiceViewMode);
  const isScreenSharing = useVoiceStore((s) => s.isScreenSharing);
  const keepActiveWhileUnfocused = useVoiceStore((s) => s.keepActiveWhileUnfocused);

  // DM calls always have a conversation to show in the text panel; server
  // voice still requires an explicitly linked text channel (#1873).
  const hasLinkedText = useHasVoiceTextTarget(channelId);

  const hasJoinedRef = useRef(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const resizingRef = useRef(false);
  const participantCount = Object.keys(participants).length;

  const hasScreenShares = Object.keys(tunedInScreenShares).length > 0;

  const isConnected = activeChannelId === channelId && connectionState === 'connected';
  const isConnecting = connectionState === 'connecting';

  const handleJoin = async () => {
    if (isNsfwGated || hasJoinedRef.current) return;
    hasJoinedRef.current = true;
    try {
      const { voiceService } = await import('../../services/voice/voiceService');
      await voiceService.joinChannel(channelId, 'channel', {
        requestNativeMediaEndpointConsent: true,
      });
    } catch {
      // joinChannel surfaces its own user-facing error.
    } finally {
      // A declined capture prompt (#87) resolves without joining; re-arm the control.
      const voice = useVoiceStore.getState();
      hasJoinedRef.current =
        voice.activeChannelId === channelId && voice.connectionState === 'connected';
    }
  };

  useEffect(() => {
    hasJoinedRef.current = isConnected;
  }, [channelId, isConnected]);

  // Disconnect if the active voice channel becomes NSFW-gated mid-call
  useEffect(() => {
    if (isConnected && isNsfwGated) {
      void import('../../services/voice/voiceService')
        .then(({ voiceService }) => voiceService.leaveChannel())
        .catch(() => {});
    }
  }, [isConnected, isNsfwGated]);

  // A tune action can swap the whole layout branch (grid ↔ stage), unmounting
  // the control that had keyboard focus. When focus fell back to <body>, land
  // it on the voice area so keyboard/screen-reader users resume from the
  // voice UI instead of the app root.
  const voiceAreaRef = useRef<HTMLDivElement>(null);
  const layoutBranch = hasScreenShares && voiceViewMode === 'front-center' ? 'stage' : 'grid';
  const prevLayoutBranchRef = useRef(layoutBranch);
  useEffect(() => {
    if (prevLayoutBranchRef.current === layoutBranch) return;
    prevLayoutBranchRef.current = layoutBranch;
    if (document.activeElement === document.body) {
      voiceAreaRef.current?.focus();
    }
  }, [layoutBranch]);

  // Auto-pause: hide local stream previews when window loses focus to save
  // GPU/decode resources. The producer keeps running — other participants
  // still see the stream. Only the local rendering is paused.
  useEffect(() => {
    if (!isConnected || !isScreenSharing) {
      useVoiceStore.getState().setLocalStreamPaused(false);
      return;
    }

    const handleBlur = () => {
      if (keepActiveWhileUnfocused) return;
      useVoiceStore.getState().setLocalStreamPaused(true);
    };

    const handleFocus = () => {
      if (!useVoiceStore.getState().localStreamPaused) return;
      useVoiceStore.getState().setLocalStreamPaused(false);
    };

    globalThis.addEventListener('blur', handleBlur);
    globalThis.addEventListener('focus', handleFocus);
    return () => {
      globalThis.removeEventListener('blur', handleBlur);
      globalThis.removeEventListener('focus', handleFocus);
      // Ensure we unpause if this effect cleans up (e.g. screen share stops)
      useVoiceStore.getState().setLocalStreamPaused(false);
    };
  }, [isConnected, isScreenSharing, keepActiveWhileUnfocused]);

  // Text chat resize (layout-aware: vertical uses X axis, horizontal uses Y axis)
  const handleChatResizeStart = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      resizingRef.current = true;
      const isVertical = voiceTextChatLayout === 'vertical';
      const startPos = isVertical ? e.clientX : e.clientY;
      const startSize = isVertical ? voiceTextChatWidth : voiceTextChatHeight;
      const setter = isVertical ? setVoiceTextChatWidth : setVoiceTextChatHeight;

      document.body.style.cursor = isVertical ? 'col-resize' : 'row-resize';
      document.body.style.userSelect = 'none';

      const onMouseMove = (moveEvent: MouseEvent) => {
        if (!resizingRef.current || !containerRef.current) return;
        const rect = containerRef.current.getBoundingClientRect();
        const movePos = isVertical ? moveEvent.clientX : moveEvent.clientY;
        setter(computeChatResizeValue(isVertical, rect, startPos, movePos, startSize));
      };

      const onMouseUp = () => {
        resizingRef.current = false;
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        document.removeEventListener('mousemove', onMouseMove);
        document.removeEventListener('mouseup', onMouseUp);
      };

      document.addEventListener('mousemove', onMouseMove);
      document.addEventListener('mouseup', onMouseUp);
    },
    [
      voiceTextChatLayout,
      voiceTextChatHeight,
      voiceTextChatWidth,
      setVoiceTextChatHeight,
      setVoiceTextChatWidth,
    ]
  );

  // Section resize factory (for UserFrameBar / StreamBar)
  const makeSectionResizeStart = useCallback(
    (section: 'top' | 'bottom', currentHeight: number, setter: (h: number) => void) =>
      (e: React.MouseEvent) => {
        e.preventDefault();
        const startY = e.clientY;
        const startHeight = currentHeight;

        const onMouseMove = (moveEvent: MouseEvent) => {
          const delta = section === 'top' ? moveEvent.clientY - startY : startY - moveEvent.clientY;
          const newHeight = Math.max(MIN_SECTION_HEIGHT, startHeight + delta);
          setter(newHeight);
        };

        const onMouseUp = () => {
          document.removeEventListener('mousemove', onMouseMove);
          document.removeEventListener('mouseup', onMouseUp);
        };

        document.addEventListener('mousemove', onMouseMove);
        document.addEventListener('mouseup', onMouseUp);
      },
    []
  );

  // Keyboard handlers for resize handles
  const userFrameResizeKeyHandler = useMemo(
    () =>
      createResizeKeyHandler({
        axis: 'vertical',
        direction: 'grow',
        min: MIN_SECTION_HEIGHT,
        max: 600,
        getValue: () => userFrameBarHeight,
        setValue: setUserFrameBarHeight,
      }),
    [userFrameBarHeight, setUserFrameBarHeight]
  );

  const streamBarResizeKeyHandler = useMemo(
    () =>
      createResizeKeyHandler({
        axis: 'vertical',
        direction: 'shrink',
        min: MIN_SECTION_HEIGHT,
        max: 600,
        getValue: () => streamBarHeight,
        setValue: setStreamBarHeight,
      }),
    [streamBarHeight, setStreamBarHeight]
  );

  const chatVerticalResizeKeyHandler = useMemo(
    () =>
      createResizeKeyHandler({
        axis: 'horizontal',
        direction: 'shrink',
        min: MIN_CHAT_WIDTH,
        max: 1200,
        getValue: () => voiceTextChatWidth,
        setValue: setVoiceTextChatWidth,
      }),
    [voiceTextChatWidth, setVoiceTextChatWidth]
  );

  const chatHorizontalResizeKeyHandler = useMemo(
    () =>
      createResizeKeyHandler({
        axis: 'vertical',
        direction: 'shrink',
        min: MIN_CHAT_HEIGHT,
        max: 1200,
        getValue: () => voiceTextChatHeight,
        setValue: setVoiceTextChatHeight,
      }),
    [voiceTextChatHeight, setVoiceTextChatHeight]
  );

  if (isNsfwGated && nsfw.reason !== 'allowed') {
    return <NsfwChannelGate reason={nsfw.reason} channelName={channelName} />;
  }

  // Not connected — show join prompt
  if (!isConnected) {
    return (
      <JoinPrompt
        key={channelId}
        channelName={channelName}
        isConnecting={isConnecting}
        members={preJoinMembers}
        activeChannelId={activeChannelId}
        activeChannelName={activeChannelName}
        isDMCall={isDMCall}
        isGroupDM={isGroupDM}
        targetChannelId={channelId}
        onJoin={handleJoin}
      />
    );
  }

  const showChat = showVoiceTextChat && hasLinkedText;
  const isVerticalLayout = showChat && voiceTextChatLayout === 'vertical';
  const tunedInCount = Object.keys(tunedInScreenShares).length;
  const nonDominantCount = tunedInCount - 1;
  const showStreamSection = stageLayout === 'focus' && nonDominantCount > 0;

  return (
    <div className="voice-view" ref={containerRef}>
      {/* Header */}
      <div className="voice-view__header">
        <h2 className="voice-view__channel-name">{channelName}</h2>
        <HeaderBadges
          participantCount={participantCount}
          effectiveQualityTier={effectiveQualityTier}
          decoderHealth={decoderHealth}
        />
      </div>

      {/* Content wrapper: voice area + optional text chat (switches flex direction) */}
      <div
        className={`voice-view__content ${isVerticalLayout ? 'voice-view__content--vertical' : 'voice-view__content--horizontal'}`}
      >
        {/* Voice area — one resizable entity vs text chat.
            With tuned-in streams: 'front-center' = strip + dominant stage;
            'tile' = streams as grid tiles beside the user frames. */}
        <div className="voice-view__voice-area" ref={voiceAreaRef} tabIndex={-1}>
          {/* Tile ↔ Front 'n Center switch — floats over the voice area, shown
              only while a stream is tuned in (both modes exist). Relocated here
              from the controls bar so it sits on the content it reorganizes. */}
          {hasScreenShares && <VoiceViewSwitch />}
          {hasScreenShares && voiceViewMode === 'front-center' ? (
            <ScreenShareLayout
              showUserFrameBar={showUserFrameBar}
              userFrameBarHeight={userFrameBarHeight}
              onUserFrameResize={makeSectionResizeStart(
                'top',
                userFrameBarHeight,
                setUserFrameBarHeight
              )}
              userFrameResizeKeyHandler={userFrameResizeKeyHandler}
              toggleUserFrameBar={toggleUserFrameBar}
              showStreamSection={showStreamSection}
              streamBarHeight={streamBarHeight}
              onStreamBarResize={makeSectionResizeStart(
                'bottom',
                streamBarHeight,
                setStreamBarHeight
              )}
              streamBarResizeKeyHandler={streamBarResizeKeyHandler}
              toggleStreamBar={toggleStreamBar}
              showStreamBar={showStreamBar}
            />
          ) : (
            <UserFrameGrid includeStreamTiles={hasScreenShares} />
          )}
        </div>

        {/* Text chat panel — vertical (side-by-side) layout only */}
        {showChat && isVerticalLayout && (
          <>
            <button
              type="button"
              className="voice-text-chat-resize voice-text-chat-resize--vertical"
              onMouseDown={handleChatResizeStart}
              onKeyDown={chatVerticalResizeKeyHandler}
              tabIndex={0}
              aria-label="Resize voice text chat"
            >
              <div className="voice-text-chat-resize__grip" />
            </button>
            <div
              className="voice-view__text-chat voice-view__text-chat--vertical"
              style={{ width: voiceTextChatWidth }}
            >
              <VoiceTextChat />
            </div>
          </>
        )}
      </div>

      {/* Controls bar — attached to voice area, above horizontal text chat */}
      <VoiceControls />

      {/* Text chat panel — horizontal (bottom) layout only */}
      {showChat && !isVerticalLayout && (
        <>
          <button
            type="button"
            className="voice-text-chat-resize"
            onMouseDown={handleChatResizeStart}
            onKeyDown={chatHorizontalResizeKeyHandler}
            tabIndex={0}
            aria-label="Resize voice text chat"
          >
            <div className="voice-text-chat-resize__grip" />
          </button>
          <div className="voice-view__text-chat" style={{ height: voiceTextChatHeight }}>
            <VoiceTextChat />
          </div>
        </>
      )}
    </div>
  );
};

export default VoiceView;
