import React from 'react';
import ConcordMark from './ConcordMark';
import './PremiumChip.css';

export interface PremiumChipProps {
  /**
   * Optional extra context after the Concord emblem + "Supersonic" label
   * (e.g. "High / Hi-Fi / Studio").
   */
  label?: string;
  /**
   * Whether the affordance represents a locked state. Drives the emblem; the
   * chip is always "Supersonic"-labelled. Defaults to `true`.
   */
  locked?: boolean;
  /**
   * When provided, the chip is an interactive native `<button>` that calls this
   * on click. The button turns Enter/Space into that click itself, so the chip
   * adds no key handler: one would fire twice per key unless the host called
   * preventDefault(). When omitted, the chip is a non-interactive `<span>`
   * (decorative/inline label only). Never a role+tabindex span (Sonar S6819 / a11y).
   */
  onActivate?: (event?: React.MouseEvent | React.KeyboardEvent) => void;
  /** Optional id so a gated control's `aria-describedby` can point at this chip. */
  id?: string;
  /** Extra class for host-specific positioning (e.g. overlay vs inline). */
  className?: string;
}

/** The Concord emblem + accessible name, shared by both the button and span shapes. */
function ChipBody({
  locked,
  label,
}: Readonly<{ locked: boolean; label?: string }>): React.JSX.Element {
  return (
    <>
      {locked && (
        <span className="premium-chip__glyph" aria-label="Supersonic feature" role="img">
          <ConcordMark size={11} />
        </span>
      )}
      <span className="premium-chip__word">Supersonic</span>
      {label ? <span className="premium-chip__label">{label}</span> : null}
    </>
  );
}

/**
 * Subtle, theme-harmonized Supersonic affordance (#1301). Displays the Concord
 * emblem + "Supersonic" so gated features indicate what includes them without
 * intrusive banners. Interactive (native `<button>`) when `onActivate` is
 * supplied — routing to the Subscription page — otherwise a static inline `<span>`.
 */
const PremiumChip: React.FC<PremiumChipProps> = ({
  label,
  locked = true,
  onActivate,
  id,
  className,
}) => {
  const extraClass = className ? ` ${className}` : '';
  const rootClass = `premium-chip${extraClass}`;

  if (onActivate) {
    return (
      <button
        type="button"
        id={id}
        className={`${rootClass} premium-chip--interactive`}
        onClick={(e) => onActivate(e)}
      >
        <ChipBody locked={locked} label={label} />
      </button>
    );
  }

  return (
    <span id={id} className={rootClass}>
      <ChipBody locked={locked} label={label} />
    </span>
  );
};

export default PremiumChip;
