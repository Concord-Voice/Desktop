import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import ScrollingName from '@/renderer/components/common/ScrollingName';

// jsdom has no layout, so these pin the measured widths. The real layout, the motion and the
// ellipsis are covered in tests/e2e/voice-text-chat-name.spec.ts.
let textWidth = 0;
let boxWidth = 0;
const scrollWidth = vi
  .spyOn(Element.prototype, 'scrollWidth', 'get')
  .mockImplementation(() => textWidth);
vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(() => boxWidth);

describe('ScrollingName', () => {
  const originalResizeObserver = globalThis.ResizeObserver;
  afterEach(() => {
    globalThis.ResizeObserver = originalResizeObserver;
  });

  it('shows one still copy of a name that fits', () => {
    [textWidth, boxWidth] = [100, 100];
    const { container } = render(<ScrollingName name="Lounge Text Chat" />);
    expect(screen.getAllByText('Lounge Text Chat')).toHaveLength(1);
    expect(container.querySelector('.scrolling-name--overflowing')).toBeNull();
  });

  it('scrolls a longer name at a constant speed and hides the copy from assistive tech', () => {
    [textWidth, boxWidth] = [308, 100];
    const { container } = render(<ScrollingName name="A long name" className="channel-name" />);
    expect(container.firstElementChild).toHaveClass('scrolling-name--overflowing', 'channel-name');
    expect(container.querySelector('.scrolling-name__track')).toHaveStyle({
      animationDuration: '10s',
    });
    const [text, copy] = screen.getAllByText('A long name');
    expect(text).not.toHaveAttribute('aria-hidden');
    expect(copy).toHaveAttribute('aria-hidden', 'true');
  });

  it('measures again when the name changes', () => {
    [textWidth, boxWidth] = [100, 100];
    const { container, rerender } = render(<ScrollingName name="Lounge" />);
    textWidth = 300;
    rerender(<ScrollingName name="A long name" />);
    expect(container.querySelector('.scrolling-name--overflowing')).not.toBeNull();
  });

  it.each([
    ['reads wider while still', 101, 60],
    ['reads narrower while scrolling', 102, 100],
  ])('settles when rounding differs between the two layouts: %s', (_, still, scrolling) => {
    boxWidth = 100;
    scrollWidth.mockImplementation(function (this: Element) {
      return this.closest('.scrolling-name--overflowing') ? scrolling : still;
    });
    expect(() => render(<ScrollingName name="Borderline" />)).not.toThrow();
    scrollWidth.mockImplementation(() => textWidth);
  });

  it('measures again when the box resizes, and stops observing on unmount', () => {
    let resize = () => {};
    const disconnect = vi.fn();
    globalThis.ResizeObserver = class {
      constructor(callback: ResizeObserverCallback) {
        resize = () => callback([], this);
      }
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = disconnect;
    };
    [textWidth, boxWidth] = [300, 100];
    const { container, unmount } = render(<ScrollingName name="A long name" />);
    boxWidth = 400;
    act(() => resize());
    expect(container.querySelector('.scrolling-name--overflowing')).toBeNull();
    unmount();
    expect(disconnect).toHaveBeenCalledOnce();
  });
});
