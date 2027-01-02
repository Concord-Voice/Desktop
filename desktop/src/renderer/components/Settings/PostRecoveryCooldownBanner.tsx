import React, { useEffect, useState } from 'react';
import { Lock } from 'lucide-react';

const MAX_TIMEOUT_MS = 2_147_483_647;

/**
 * Returns `cooldownUntil` only while it has not elapsed (or cannot be parsed as a date),
 * and schedules a re-render shortly after the deadline so locked forms unlock automatically.
 */
export function useActivePostRecoveryCooldown(
  cooldownUntil: string | null | undefined
): string | null {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!cooldownUntil) return;
    const parsed = Date.parse(cooldownUntil);
    if (!Number.isFinite(parsed)) return;
    const remainingMs = parsed - Date.now();
    if (remainingMs <= 0) return;
    const timer = globalThis.setTimeout(
      () => setNowMs(Date.now()),
      Math.min(remainingMs + 50, MAX_TIMEOUT_MS)
    );
    return () => globalThis.clearTimeout(timer);
  }, [cooldownUntil]);

  if (!cooldownUntil) return null;
  const parsed = Date.parse(cooldownUntil);
  return !Number.isFinite(parsed) || parsed > nowMs ? cooldownUntil : null;
}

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
