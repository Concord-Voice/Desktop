import React from 'react';
import type { ServerTag } from '../../types/server';
import { getServerTagColorPreset, getServerTagIconPreset } from '../../utils/ui/serverTagPresets';
import './ServerTagBadge.css';

export interface ServerTagBadgeProps {
  /** Tag payload (`{ text, icon, color }`). Renders nothing when null/undefined/empty. */
  tag?: ServerTag | null;
  /** Compact inline pill (`sm` for messages/members/lists) or prominent pill (`md` for headers/previews). */
  size?: 'sm' | 'md';
  /** Optional tooltip override; defaults to `Server tag: <text>`. */
  title?: string;
  /** Extra CSS class for host-specific alignment/spacing. */
  className?: string;
}

/**
 * Compact plain-text server tag pill (#2477).
 *
 * Renders a curated Lucide icon plus plain-text tag label styled with a WCAG AA
 * dark/light color token. Unknown icon/color keys fall back safely to defaults
 * via `Object.hasOwn` lookups.
 */
const ServerTagBadge: React.FC<ServerTagBadgeProps> = ({ tag, size = 'sm', title, className }) => {
  if (!tag || !tag.text) {
    return null;
  }

  const iconPreset = getServerTagIconPreset(tag.icon);
  const colorPreset = getServerTagColorPreset(tag.color);
  const IconComponent = iconPreset.Icon;
  const tooltip = title ?? `Server tag: ${tag.text}`;
  const extraClass = className ? ` ${className}` : '';

  return (
    <span
      className={`server-tag-badge server-tag-badge--${size}${extraClass}`}
      data-tag-color={colorPreset.key}
      data-tag-icon={iconPreset.key}
      role="img"
      title={tooltip}
      aria-label={tooltip}
    >
      <IconComponent
        className="server-tag-badge__icon"
        size={size === 'md' ? 12 : 10}
        strokeWidth={2.25}
        aria-hidden="true"
      />
      <span className="server-tag-badge__text" aria-hidden="true">
        {tag.text}
      </span>
    </span>
  );
};

export default ServerTagBadge;
