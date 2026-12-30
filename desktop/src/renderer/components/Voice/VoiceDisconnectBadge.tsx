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

const ICON_SIZES: Record<VoiceDisconnectAvatarSize, number> = {
  16: 10,
  18: 12,
  24: 14,
  36: 18,
  44: 22,
  56: 24,
};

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

/** The avatar carries the only disconnect icon a person gets, on every surface. */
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
  const resolvedMedia = resolveMediaUrl(avatarUrl ?? undefined);
  const initial = [...displayName][0]?.toUpperCase() ?? '';
  const rootClasses = [
    'voice-disconnect-avatar',
    `voice-disconnect-avatar--${size}`,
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
          {disconnected ? null : initial}
        </span>
      )}
      {disconnected && (
        <span className="voice-disconnect-avatar__overlay" aria-hidden="true">
          <WifiOff size={ICON_SIZES[size]} strokeWidth={2.25} aria-hidden="true" />
        </span>
      )}
    </span>
  );
};

export interface VoiceDisconnectNameProps {
  displayName: string;
  disconnected?: boolean;
  isLocal?: boolean;
  className?: string;
}

/** A plain name. Only screen readers hear the state here; the avatar shows it. */
export const VoiceDisconnectName: React.FC<VoiceDisconnectNameProps> = ({
  displayName,
  disconnected = false,
  isLocal = false,
  className,
}) => (
  <span className={['voice-disconnect-name', className ?? ''].filter(Boolean).join(' ')}>
    {isLocal ? `${displayName} (You)` : displayName}
    {disconnected && (
      <>
        {' '}
        <span className="sr-only">(disconnected)</span>
      </>
    )}
  </span>
);
