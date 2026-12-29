import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import PremiumChip from '@/renderer/components/common/PremiumChip';

describe('PremiumChip', () => {
  it('renders the Concord emblem SVG with its accessible name', () => {
    render(<PremiumChip />);
    const glyph = screen.getByLabelText('Supersonic feature');
    expect(glyph).toBeInTheDocument();
    expect(glyph.querySelector('svg')).toBeInTheDocument();
    expect(glyph.textContent).toBe('');
  });

  it('renders the literal word "Supersonic" (a11y P2)', () => {
    render(<PremiumChip />);
    expect(screen.getByText('Supersonic')).toBeInTheDocument();
  });

  it('renders an optional trailing label', () => {
    render(<PremiumChip label="High / Hi-Fi / Studio" />);
    expect(screen.getByText('High / Hi-Fi / Studio')).toBeInTheDocument();
  });

  it('is a static span (no button role) when onActivate is omitted', () => {
    render(<PremiumChip />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('is a native button when onActivate is supplied', () => {
    render(<PremiumChip onActivate={vi.fn()} />);
    expect(screen.getByRole('button')).toBeInTheDocument();
  });

  it('fires onActivate on click', async () => {
    const onActivate = vi.fn();
    render(<PremiumChip onActivate={onActivate} />);
    await userEvent.click(screen.getByRole('button'));
    expect(onActivate).toHaveBeenCalledTimes(1);
  });

  // Exactly once: a native <button> already turns Enter/Space into a click, so a key
  // handler on top double-fires unless the host happens to call preventDefault().
  it.each([
    ['Enter', '{Enter}'],
    ['Space', ' '],
  ])('fires onActivate exactly once on %s (keyboard)', async (_key, keys) => {
    const onActivate = vi.fn();
    render(<PremiumChip onActivate={onActivate} />);
    screen.getByRole('button').focus();
    await userEvent.keyboard(keys);
    expect(onActivate).toHaveBeenCalledTimes(1);
  });

  it('omits the glyph when locked={false}', () => {
    render(<PremiumChip locked={false} />);
    expect(screen.queryByLabelText('Supersonic feature')).not.toBeInTheDocument();
    // The word "Supersonic" still renders (P2 conveys state by word, not glyph alone).
    expect(screen.getByText('Supersonic')).toBeInTheDocument();
  });

  it('forwards id (for aria-describedby wiring)', () => {
    render(<PremiumChip id="chip-1" />);
    expect(document.getElementById('chip-1')).toBeInTheDocument();
  });
});
