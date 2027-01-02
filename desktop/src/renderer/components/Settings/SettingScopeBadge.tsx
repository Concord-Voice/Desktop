import React from 'react';

export type SettingScopeBadgeKind = 'device' | 'connection' | 'cvnet-only';

const BADGE_COPY: Readonly<Record<SettingScopeBadgeKind, string>> = {
  device: 'This device',
  connection: 'This connection',
  'cvnet-only': 'Concord Voice only',
};

interface SettingScopeBadgeProps {
  readonly scope: SettingScopeBadgeKind;
}

/**
 * Accessible scope badge for mixed Settings modals (Self-Hosted#113, DoR §14),
 * distinguishing shared client/device settings from connection-owned controls.
 */
export const SettingScopeBadge: React.FC<SettingScopeBadgeProps> = ({ scope }) => (
  <span className={`setting-scope-badge setting-scope-badge--${scope}`} data-scope={scope}>
    {BADGE_COPY[scope]}
  </span>
);

export default SettingScopeBadge;
