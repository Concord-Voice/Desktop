import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { AudioLines, HeadphoneOff, Lock, MicOff, Monitor, VolumeX } from 'lucide-react';
import { VoiceDisconnectAvatar, VoiceDisconnectName } from './VoiceDisconnectBadge';
import { useRenderStateReporter } from '../../hooks/voice/useRenderStateReporter';
import { useAudioSettingsStore } from '../../stores/audio/audioSettingsStore';
import { useMemberStore } from '../../stores/chat/memberStore';
import type { VoiceParticipant } from '../../stores/voice/voiceStore';
import { resolveUserAccentColors } from '../../utils/ui/schemeColors';
import './PopoutParticipantCard.css';

const AVATAR_SIZE = { featured: 56, cell: 44, strip: 24 } as const;

interface PopoutParticipantCardProps {
  participant: VoiceParticipant;
  isLocal: boolean;
  isSharing: boolean;
  size: keyof typeof AVATAR_SIZE;
}

/** The one mute or deafen state worth showing. A moderator's action outranks your own. */
function audioState(p: VoiceParticipant) {
  if (p.serverDeafened)
    return { Icon: HeadphoneOff, byModerator: true, text: 'deafened by a moderator' };
  if (p.serverMuted) return { Icon: MicOff, byModerator: true, text: 'muted by a moderator' };
  if (p.isDeafened) return { Icon: HeadphoneOff, byModerator: false, text: 'deafened' };
  if (p.isMuted) return { Icon: MicOff, byModerator: false, text: 'muted' };
  return null;
}

/** One person in the call pop-out. It only displays: no menu, profile card or volume. */
export const PopoutParticipantCard: React.FC<PopoutParticipantCardProps> = ({
  participant,
  isLocal,
  isSharing,
  size,
}) => {
  const { userId } = participant;
  const videoRef = useRef<HTMLVideoElement>(null);
  const tileId = useId();
  const mutedByMe = useAudioSettingsStore((s) => s.perParticipantVolume[userId] === 0);
  const colorScheme = useMemberStore(
    (s) => s.members.find((member) => member.user_id === userId)?.color_scheme
  );
  const userColors = useMemo(() => resolveUserAccentColors(colorScheme), [colorScheme]);

  const displayName = participant.displayName || participant.username;
  const disconnected =
    participant.connectionState === 'soft_disconnected' || Boolean(participant.disconnectedAt);
  const speaking = participant.isSpeaking && !disconnected;
  // A paused camera looks exactly like a camera that is off.
  const stream =
    participant.isVideoOn && !participant.isCameraPaused && !disconnected
      ? participant.videoStream
      : undefined;

  // The stream that has painted a frame. Until then the avatar covers the <video>. The
  // <video> and its reporter must not wait for that frame: a camera that starts while the
  // main window is hidden stays paused until this element is reported as shown.
  const [loaded, setLoaded] = useState<MediaStream>();
  if (loaded && loaded !== stream) setLoaded(undefined);

  useRenderStateReporter({
    userId,
    tileId,
    source: 'camera',
    elementRef: videoRef,
    role: size === 'strip' ? 'thumbnail' : 'grid',
    enabled: !isLocal && !!stream,
  });

  useEffect(() => {
    const el = videoRef.current;
    if (!el || !stream) return undefined;
    el.srcObject = stream;
    el.play().catch(() => {});
    return () => {
      el.srcObject = null;
    };
  }, [stream]);

  const audio = audioState(participant);
  const states = [
    speaking && 'speaking',
    audio?.text,
    mutedByMe && 'muted by you',
    isSharing && 'sharing a screen',
  ].filter(Boolean);

  return (
    <li className={`popout-card popout-card--${size}`} data-speaking={speaking || undefined}>
      {stream && (
        <video
          ref={videoRef}
          className="popout-card__video"
          autoPlay
          playsInline
          muted
          onLoadedData={() => setLoaded(stream)}
        />
      )}
      {!loaded && (
        <div className="popout-card__avatar">
          <VoiceDisconnectAvatar
            size={AVATAR_SIZE[size]}
            avatarUrl={participant.avatarUrl}
            displayName={displayName}
            userColors={userColors}
            initialClassName="popout-card__initial"
            disconnected={disconnected}
          />
        </div>
      )}
      <div className="popout-card__meta">
        <span
          className="popout__chip"
          title={
            disconnected ? `${displayName} — Disconnected — waiting to reconnect…` : displayName
          }
        >
          {speaking && <AudioLines size={12} aria-hidden="true" />}
          <VoiceDisconnectName
            displayName={displayName}
            disconnected={disconnected}
            isLocal={isLocal}
          />
          {states.length > 0 && <span className="popout__sr-only">{`, ${states.join(', ')}`}</span>}
        </span>
        <span className="popout-card__badges" aria-hidden="true">
          {audio && (
            <span
              className={`popout-card__badge ${audio.byModerator ? 'popout-card__badge--locked' : 'popout-card__badge--muted'}`}
            >
              <audio.Icon size={12} />
              {audio.byModerator && <Lock size={8} />}
            </span>
          )}
          {mutedByMe && (
            <span className="popout-card__badge">
              <VolumeX size={12} />
            </span>
          )}
          {isSharing && (
            <span className="popout-card__badge">
              <Monitor size={12} />
            </span>
          )}
        </span>
      </div>
    </li>
  );
};
