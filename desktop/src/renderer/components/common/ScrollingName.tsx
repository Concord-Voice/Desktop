import React, { useLayoutEffect, useRef, useState } from 'react';
import './ScrollingName.css';

const PIXELS_PER_SECOND = 30;

/**
 * One-line name that never leaves its box. A name that fits stands still. A longer one scrolls
 * to the left in a loop, or ends in an ellipsis under Reduce Animations (the CSS decides).
 * Give the control around it a `title` with the full name.
 */
const ScrollingName: React.FC<Readonly<{ name: string; className?: string }>> = ({
  name,
  className = '',
}) => {
  const boxRef = useRef<HTMLSpanElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  /** Full text width while it overflows the box; 0 while it fits. */
  const [overflowWidth, setOverflowWidth] = useState(0);

  const measure = () => {
    const box = boxRef.current;
    const text = textRef.current;
    if (!box || !text) return;
    setOverflowWidth(text.scrollWidth > box.clientWidth ? text.scrollWidth : 0);
  };

  // Every render: a rename or the bold active state changes the text, not the box.
  useLayoutEffect(measure);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(measure);
    if (boxRef.current) observer.observe(boxRef.current);
    return () => observer.disconnect();
  }, []);

  return (
    <span
      ref={boxRef}
      className={`scrolling-name ${overflowWidth ? 'scrolling-name--overflowing' : ''} ${className}`}
    >
      <span
        className="scrolling-name__track"
        style={
          overflowWidth ? { animationDuration: `${overflowWidth / PIXELS_PER_SECOND}s` } : undefined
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
