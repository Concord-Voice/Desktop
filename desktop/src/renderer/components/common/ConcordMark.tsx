import React from 'react';

interface ConcordMarkProps {
  size?: number;
  className?: string;
}

/**
 * Inline vector Concord Voice emblem (crescent + dual sparkles) derived from
 * `branding/Concord-Voice/logos/symbol-transparent-vector.svg`. Uses
 * `currentColor` so it inherits the surrounding theme's contrast-checked text
 * token.
 */
const ConcordMark: React.FC<ConcordMarkProps> = ({ size = 12, className }) => (
  <svg
    width={size}
    height={size}
    viewBox="0.83 1.5 93.09 97"
    fill="none"
    aria-hidden="true"
    className={className}
  >
    <path
      fill="currentColor"
      d="M.83 50c0 26.786 21.715 48.5 48.5 48.5 19.997 0 37.164-12.102 44.589-29.38a40.839 40.839 0 0 1-28.152 11.192c-22.646 0-41-18.361-41-41.007 0-17.008 10.357-31.595 25.102-37.805C22.869 1.23.83 22.98.83 50zm74.065-6.12h.07c0 6.396 5.23 11.626 11.626 11.626v.07c-6.397 0-11.627 5.23-11.627 11.619h-.069c0-6.39-5.23-11.62-11.626-11.62v-.069c6.396 0 11.626-5.23 11.626-11.626zM54.388 12.864h.118c0 11.185 9.15 20.334 20.334 20.334v.118c-11.185 0-20.334 9.15-20.334 20.334h-.118c0-11.185-9.149-20.334-20.334-20.334v-.118c11.178 0 20.334-9.149 20.334-20.334z"
    />
  </svg>
);

export default ConcordMark;
