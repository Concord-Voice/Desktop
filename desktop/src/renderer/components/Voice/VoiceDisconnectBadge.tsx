import React from 'react';
import { WifiOff } from 'lucide-react';
import { resolveMediaUrl } from '../../utils/ui/resolveMediaUrl';
import { AuthenticatedMediaImage } from '../common/AuthenticatedMediaImage';
import { identityInitialStyle, type SchemeAccentColors } from '../../utils/ui/schemeColors';
import './VoiceDisconnectBadge.css';

export type VoiceDisconnectAvatarSize = 16 | 18 | 24 | 36 | 44 | 56;

export type VoiceDisconnectAvatarColors =
  | Pick<SchemeAccentColors, 'fill' | 'text'>
  | { background: string; color: string; border?: string };

export interface VoiceDisconnectAvatarProps {
  size: VoiceDisconnectAvatarSize;
  avatarUrl?: string | null;
  displayName: string;
  userColors?: VoiceDisconnectAvatarColors | null;
  disconnected?: boolean;
  className?: string;
  imgClassName?: string;
  initialClassName?: string;
  alt?: string;
  title?: string;
}

const SMALL_ICON_SIZES: Record<16 | 18 | 24, number> = {
  16: 9,
  18: 10,
  24: 12,
};

const LARGE_ICON_SIZES: Record<36 | 44 | 56, number> = {
  36: 11,
  44: 12,
  56: 14,
};

function isLargeAvatarSize(size: VoiceDisconnectAvatarSize): size is 36 | 44 | 56 {
  return size >= 36;
}

function resolveAvatarInitialStyle(
  userColors?: VoiceDisconnectAvatarColors | null
): React.CSSProperties | undefined {
  if (!userColors) return undefined;
  if ('fill' in userColors) {
    return identityInitialStyle(userColors);
  }
  return {
    background: userColors.background,
    color: userColors.color,
    ...(userColors.border ? { border: userColors.border } : {}),
  };
}

export const VoiceDisconnectAvatar: React.FC<VoiceDisconnectAvatarProps> = ({
  size,
  avatarUrl,
  displayName,
  userColors,
  disconnected = false,
  className,
  imgClassName,
  initialClassName,
  alt = '',
  title,
}) => {
  const isLarge = isLargeAvatarSize(size);
  const resolvedMedia = resolveMediaUrl(avatarUrl ?? undefined);
  const initial = [...displayName][0]?.toUpperCase() ?? '';
  const rootClasses = [
    'voice-disconnect-avatar',
    `voice-disconnect-avatar--${size}`,
    isLarge ? 'voice-disconnect-avatar--large' : 'voice-disconnect-avatar--small',
    disconnected ? 'voice-disconnect-avatar--disconnected' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');
  const imgClasses = ['voice-disconnect-avatar__img', imgClassName ?? ''].filter(Boolean).join(' ');
  const initialClasses = ['voice-disconnect-avatar__initial', initialClassName ?? '']
    .filter(Boolean)
    .join(' ');

  return (
    <span
      className={rootClasses}
      data-size={size}
      data-disconnected={disconnected ? 'true' : undefined}
      title={title}
    >
      {resolvedMedia ? (
        <AuthenticatedMediaImage source={avatarUrl ?? undefined} alt={alt} className={imgClasses} />
      ) : (
        <span className={initialClasses} style={resolveAvatarInitialStyle(userColors)}>
          {initial}
        </span>
      )}
      {disconnected && (
        <span className="voice-disconnect-avatar__overlay" aria-hidden="true">
          {isLarge ? (
            <span className="voice-disconnect-avatar__disc">
              <WifiOff size={LARGE_ICON_SIZES[size]} strokeWidth={2.25} aria-hidden="true" />
            </span>
          ) : (
            <WifiOff size={SMALL_ICON_SIZES[size]} strokeWidth={2.25} aria-hidden="true" />
          )}
        </span>
      )}
    </span>
  );
};

export interface VoiceDisconnectNameChipProps {
  displayName: string;
  disconnected?: boolean;
  isLocal?: boolean;
  compact?: boolean;
  className?: string;
}

export const VoiceDisconnectNameChip: React.FC<VoiceDisconnectNameChipProps> = ({
  displayName,
  disconnected = false,
  isLocal = false,
  compact = false,
  className,
}) => {
  const label = isLocal ? `${displayName} (You)` : displayName;

  if (!disconnected) {
    const plainClasses = ['voice-disconnect-name-plain', className ?? ''].filter(Boolean).join(' ');
    return <span className={plainClasses}>{label}</span>;
  }

  const chipClasses = [
    'voice-disconnect-name-chip',
    compact ? 'voice-disconnect-name-chip--compact' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <span className={chipClasses}>
      <WifiOff
        size={compact ? 10 : 11}
        strokeWidth={2.25}
        className="voice-disconnect-name-chip__icon"
        aria-hidden="true"
      />
      <span className="voice-disconnect-name-chip__text">{label}</span>{' '}
      <span className="sr-only"> (disconnected)</span>
    </span>
  );
};
