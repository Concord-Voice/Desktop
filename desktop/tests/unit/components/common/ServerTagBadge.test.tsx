import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import ServerTagBadge from '@/renderer/components/common/ServerTagBadge';

describe('ServerTagBadge', () => {
  it('renders nothing when tag is null, undefined, or empty', () => {
    const { container, rerender } = render(<ServerTagBadge tag={null} />);
    expect(container.firstChild).toBeNull();

    rerender(<ServerTagBadge tag={undefined} />);
    expect(container.firstChild).toBeNull();

    rerender(<ServerTagBadge tag={{ text: '', icon: 'shield', color: 'cobalt' }} />);
    expect(container.firstChild).toBeNull();
  });

  it('renders curated icon, color token, plain text, and accessible label', () => {
    render(<ServerTagBadge tag={{ text: 'APEX', icon: 'crown', color: 'violet' }} size="md" />);
    const badge = screen.getByRole('img', { name: 'Server tag: APEX' });
    expect(badge).toHaveTextContent('APEX');
    expect(badge).toHaveAttribute('data-tag-icon', 'crown');
    expect(badge).toHaveAttribute('data-tag-color', 'violet');
    expect(badge).toHaveClass('server-tag-badge--md');
  });

  it('falls back safely on unknown or prototype keys and renders untrusted text literally', () => {
    const { container } = render(
      <ServerTagBadge tag={{ text: '<img src=x>', icon: '__proto__', color: 'constructor' }} />
    );
    const badge = screen.getByRole('img', { name: 'Server tag: <img src=x>' });
    expect(badge).toHaveTextContent('<img src=x>');
    expect(badge).toHaveAttribute('data-tag-icon', 'shield');
    expect(badge).toHaveAttribute('data-tag-color', 'slate');
    expect(container.querySelector('img')).toBeNull();
  });
});
