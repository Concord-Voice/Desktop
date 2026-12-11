import { render, screen } from '../../../test-utils';
import {
  VoiceDisconnectAvatar,
  VoiceDisconnectNameChip,
} from '@/renderer/components/Voice/VoiceDisconnectBadge';
import { resetAllStores } from '../../../helpers/store-helpers';

describe('VoiceDisconnectAvatar', () => {
  beforeEach(() => {
    resetAllStores();
  });

  it('renders an image avatar without disconnect overlay when connected', () => {
    const { container } = render(
      <VoiceDisconnectAvatar
        size={18}
        avatarUrl="/api/v1/media/avatars/u1.png"
        displayName="Alice"
        disconnected={false}
      />
    );

    const root = container.querySelector('.voice-disconnect-avatar');
    expect(root).toBeInTheDocument();
    expect(root).toHaveClass('voice-disconnect-avatar--18', 'voice-disconnect-avatar--small');
    expect(root).not.toHaveClass('voice-disconnect-avatar--disconnected');
    expect(container.querySelector('.voice-disconnect-avatar__img')).toBeInTheDocument();
    expect(container.querySelector('.voice-disconnect-avatar__overlay')).not.toBeInTheDocument();
    expect(container.querySelector('.lucide-wifi-off')).not.toBeInTheDocument();
  });

  it.each([
    [16, '9'],
    [18, '10'],
    [24, '12'],
  ] as const)(
    'renders small (%ipx) disconnected overlay with centered WifiOff (%spx) and no opaque disc',
    (size, expectedIconSize) => {
      const { container } = render(
        <VoiceDisconnectAvatar
          size={size}
          avatarUrl="/api/v1/media/avatars/u1.png"
          displayName="Alice"
          disconnected
        />
      );

      const root = container.querySelector('.voice-disconnect-avatar');
      expect(root).toHaveClass(
        `voice-disconnect-avatar--${size}`,
        'voice-disconnect-avatar--small',
        'voice-disconnect-avatar--disconnected'
      );
      expect(container.querySelector('.voice-disconnect-avatar__overlay')).toBeInTheDocument();
      expect(container.querySelector('.voice-disconnect-avatar__disc')).not.toBeInTheDocument();
      const icon = container.querySelector('.lucide-wifi-off');
      expect(icon).toBeInTheDocument();
      expect(icon).toHaveAttribute('aria-hidden', 'true');
      expect(icon).toHaveAttribute('width', expectedIconSize);
      expect(icon).toHaveAttribute('height', expectedIconSize);
    }
  );

  it.each([
    [36, '11'],
    [44, '12'],
    [56, '14'],
  ] as const)(
    'renders medium/large (%ipx) disconnected overlay with opaque disc housing WifiOff (%spx)',
    (size, expectedIconSize) => {
      const { container } = render(
        <VoiceDisconnectAvatar
          size={size}
          avatarUrl="/api/v1/media/avatars/u1.png"
          displayName="Alice"
          disconnected
        />
      );

      const root = container.querySelector('.voice-disconnect-avatar');
      expect(root).toHaveClass(
        `voice-disconnect-avatar--${size}`,
        'voice-disconnect-avatar--large',
        'voice-disconnect-avatar--disconnected'
      );
      const disc = container.querySelector('.voice-disconnect-avatar__disc');
      expect(disc).toBeInTheDocument();
      const icon = disc?.querySelector('.lucide-wifi-off');
      expect(icon).toBeInTheDocument();
      expect(icon).toHaveAttribute('aria-hidden', 'true');
      expect(icon).toHaveAttribute('width', expectedIconSize);
      expect(icon).toHaveAttribute('height', expectedIconSize);
    }
  );

  it('renders initial fallback with astral code-point support and userColors without <img>', () => {
    const { container, rerender } = render(
      <VoiceDisconnectAvatar
        size={44}
        avatarUrl={null}
        displayName="🎧Zara"
        userColors={{ background: 'var(--brand-fill)', color: 'var(--on-brand)' }}
        disconnected
      />
    );

    expect(container.querySelector('img')).not.toBeInTheDocument();
    const initial = container.querySelector<HTMLElement>('.voice-disconnect-avatar__initial');
    expect(initial).toBeInTheDocument();
    expect(initial?.textContent).toBe('🎧');
    expect(initial?.style.background).toBe('var(--brand-fill)');
    expect(initial?.style.color).toBe('var(--on-brand)');

    // Also supports SchemeAccentColors shape ({ fill, text }) from resolveUserAccentColors
    rerender(
      <VoiceDisconnectAvatar
        size={44}
        avatarUrl="javascript:alert(1)"
        displayName="alice"
        userColors={{ fill: 'var(--brand-fill)', text: 'var(--on-brand)' }}
        disconnected={false}
      />
    );
    expect(container.querySelector('img')).not.toBeInTheDocument();
    const updatedInitial = container.querySelector<HTMLElement>(
      '.voice-disconnect-avatar__initial'
    );
    expect(updatedInitial?.textContent).toBe('A');
    expect(updatedInitial?.style.background).toBe('var(--brand-fill)');
    expect(updatedInitial?.style.color).toBe('var(--on-brand)');
  });
});

describe('VoiceDisconnectNameChip', () => {
  beforeEach(() => {
    resetAllStores();
  });

  it('renders a plain truncated span when connected', () => {
    const { container } = render(
      <VoiceDisconnectNameChip displayName="Alice" disconnected={false} />
    );

    expect(screen.getByText('Alice')).toBeInTheDocument();
    expect(container.querySelector('.voice-disconnect-name-chip')).not.toBeInTheDocument();
    expect(container.querySelector('.lucide-wifi-off')).not.toBeInTheDocument();
    expect(container.querySelector('.sr-only')).not.toBeInTheDocument();
  });

  it('renders dashed warning chip, leading WifiOff, and sr-only label when disconnected', () => {
    const { container } = render(
      <VoiceDisconnectNameChip displayName="Alice" disconnected isLocal />
    );

    const chip = container.querySelector('.voice-disconnect-name-chip');
    expect(chip).toBeInTheDocument();
    expect(screen.getByText('Alice (You)')).toBeInTheDocument();

    const icon = chip?.querySelector('.lucide-wifi-off');
    expect(icon).toBeInTheDocument();
    expect(icon).toHaveAttribute('aria-hidden', 'true');
    expect(icon).toHaveAttribute('width', '11');

    const srOnly = chip?.querySelector('.sr-only');
    expect(srOnly).toBeInTheDocument();
    expect(srOnly?.textContent).toBe(' (disconnected)');
  });

  it('uses 10px WifiOff and compact modifier when compact is true', () => {
    const { container } = render(
      <VoiceDisconnectNameChip displayName="Bob" disconnected compact />
    );

    const chip = container.querySelector('.voice-disconnect-name-chip--compact');
    expect(chip).toBeInTheDocument();
    const icon = chip?.querySelector('.lucide-wifi-off');
    expect(icon).toHaveAttribute('width', '10');
    expect(icon).toHaveAttribute('height', '10');
  });
});
