import '@testing-library/jest-dom/vitest';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import PostRecoveryCooldownBanner from '@/renderer/components/Settings/PostRecoveryCooldownBanner';

describe('PostRecoveryCooldownBanner', () => {
  it('renders role="status" with aria-live="polite", lock icon, and explanatory text', () => {
    const cooldownUntil = '2027-01-03T15:30:00Z';
    const { container } = render(<PostRecoveryCooldownBanner cooldownUntil={cooldownUntil} />);

    const banner = screen.getByRole('status');
    expect(banner).toHaveAttribute('aria-live', 'polite');
    expect(banner).toHaveTextContent(
      /Following account recovery, changes to your primary email, backup emails, and password are temporarily locked until/i
    );

    const icon = container.querySelector('svg');
    expect(icon).toBeInTheDocument();
    expect(icon).toHaveAttribute('aria-hidden', 'true');
  });

  it('formats valid ISO timestamps using Intl.DateTimeFormat', () => {
    const cooldownUntil = '2027-01-03T15:30:00Z';
    const expected = new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(cooldownUntil));

    render(<PostRecoveryCooldownBanner cooldownUntil={cooldownUntil} />);

    expect(screen.getByText(expected)).toBeInTheDocument();
  });

  it('falls back to raw string for invalid timestamps and preserves custom className', () => {
    render(
      <PostRecoveryCooldownBanner
        cooldownUntil="not-a-valid-date"
        className="custom-banner-class"
      />
    );

    const banner = screen.getByRole('status');
    expect(banner).toHaveClass('post-recovery-cooldown-banner', 'custom-banner-class');
    expect(screen.getByText('not-a-valid-date')).toBeInTheDocument();
  });
});
