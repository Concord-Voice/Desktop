import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import './ScrollingName.css';

const PIXELS_PER_SECOND = 40;
// Both match ScrollingName.css: the gap before the copy, and the share of the loop spent moving.
const GAP_PX = 32;
const MOVING_SHARE = 0.85;

interface ScrollingNameProps {
  name: string;
  className?: string;
}

/**
 * One-line name that never leaves its box. A name that fits stands still. A longer one scrolls
 * to the left in a loop, or ends in an ellipsis under Reduce Animations (the CSS decides).
 * Give the control around it a `title` with the full name.
 */
const ScrollingName: React.FC<Readonly<ScrollingNameProps>> = ({ name, className = '' }) => {
  const boxRef = useRef<HTMLSpanElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  /** Full text width while it overflows the box; 0 while it fits. */
  const [overflowWidth, setOverflowWidth] = useState(0);

  const measure = useCallback(() => {
    const box = boxRef.current;
    const text = textRef.current;
    if (!box || !text) return;
    const full = text.scrollWidth;
    // Scrolling changes the layout measured here, and both widths are rounded. The slack keeps a
    // name within a pixel of its box from flipping between the two states on every render.
    setOverflowWidth((prev) => {
      const slack = prev ? -1 : 1;
      return full > box.clientWidth + slack ? full : 0;
    });
  }, []);

  // Every render: a rename or the bold active state changes the text, not the box.
  useLayoutEffect(measure);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(measure);
    if (boxRef.current) observer.observe(boxRef.current);
    // A font change resizes the text without a render.
    if (textRef.current) observer.observe(textRef.current);
    return () => observer.disconnect();
  }, [measure]);

  return (
    <span
      ref={boxRef}
      className={`scrolling-name ${overflowWidth ? 'scrolling-name--overflowing' : ''} ${className}`}
    >
      <span
        className="scrolling-name__track"
        style={
          overflowWidth
            ? {
                animationDuration: `${(overflowWidth + GAP_PX) / (PIXELS_PER_SECOND * MOVING_SHARE)}s`,
              }
            : undefined
        }
      >
        <span ref={textRef} className="scrolling-name__text">
          {name}
        </span>
        {overflowWidth > 0 && (
          <span className="scrolling-name__text scrolling-name__copy" aria-hidden="true">
            {name}
          </span>
        )}
      </span>
    </span>
  );
};

export default ScrollingName;
