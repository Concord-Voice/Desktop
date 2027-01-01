import React from 'react';
import { Lock } from 'lucide-react';

export interface PostRecoveryCooldownBannerProps {
  cooldownUntil: string;
  className?: string;
}

function formatCooldownTimestamp(cooldownUntil: string): string {
  const date = new Date(cooldownUntil);
  if (Number.isNaN(date.getTime())) {
    return cooldownUntil;
  }
  try {
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(date);
  } catch {
    return (
      new Intl.DateTimeFormat('en-US', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'UTC',
      }).format(date) + ' UTC'
    );
  }
}

export const PostRecoveryCooldownBanner: React.FC<PostRecoveryCooldownBannerProps> = ({
  cooldownUntil,
  className,
}) => {
  const formatted = formatCooldownTimestamp(cooldownUntil);

  return (
    <div
      role="status"
      aria-live="polite"
      className={
        className ? `post-recovery-cooldown-banner ${className}` : 'post-recovery-cooldown-banner'
      }
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: '10px',
        padding: '12px 16px',
        borderRadius: '6px',
        border: '1px solid var(--border-color)',
        background: 'var(--bg-secondary)',
        color: 'var(--text-primary)',
        fontSize: 'calc(13px * var(--font-scale, 1))',
        lineHeight: 1.5,
      }}
    >
      <Lock
        size={16}
        aria-hidden="true"
        focusable="false"
        style={{ flexShrink: 0, marginTop: '2px', color: 'var(--text-secondary)' }}
      />
      <span>
        Following account recovery, changes to your primary email, backup emails, and password are
        temporarily locked until <strong>{formatted}</strong>.
      </span>
    </div>
  );
};

export default PostRecoveryCooldownBanner;
