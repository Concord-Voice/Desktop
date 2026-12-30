import { render, screen } from '../../../test-utils';
import {
  VoiceDisconnectAvatar,
  VoiceDisconnectName,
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
    expect(root).toHaveClass('voice-disconnect-avatar--18');
    expect(root).not.toHaveClass('voice-disconnect-avatar--disconnected');
    expect(container.querySelector('.voice-disconnect-avatar__img')).toBeInTheDocument();
    expect(container.querySelector('.voice-disconnect-avatar__overlay')).not.toBeInTheDocument();
    expect(container.querySelector('.lucide-wifi-off')).not.toBeInTheDocument();
  });

  it.each([
    [16, '10'],
    [18, '12'],
    [24, '14'],
    [36, '18'],
    [44, '22'],
    [56, '24'],
  ] as const)(
    'renders one centred WifiOff over the %ipx avatar when disconnected (%spx)',
    (size, expectedIconSize) => {
      const { container } = render(
        <VoiceDisconnectAvatar
          size={size}
          avatarUrl="/api/v1/media/avatars/u1.png"
          displayName="Alice"
          disconnected
        />
      );

      expect(container.querySelector('.voice-disconnect-avatar')).toHaveClass(
        `voice-disconnect-avatar--${size}`,
        'voice-disconnect-avatar--disconnected'
      );
      const icons = container.querySelectorAll('.voice-disconnect-avatar__overlay > svg');
      expect(icons).toHaveLength(1);
      expect(icons[0]).toHaveClass('lucide-wifi-off');
      expect(icons[0]).toHaveAttribute('aria-hidden', 'true');
      expect(icons[0]).toHaveAttribute('width', expectedIconSize);
      expect(icons[0]).toHaveAttribute('height', expectedIconSize);
    }
  );

  it('renders initial fallback with astral code-point support and userColors without <img>', () => {
    const { container, rerender } = render(
      <VoiceDisconnectAvatar
        size={44}
        avatarUrl={null}
        displayName="🎧Zara"
        userColors={{ background: 'var(--brand-fill)', color: 'var(--on-brand)' }}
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

  it('drops the initial behind the icon but keeps the coloured circle when disconnected', () => {
    const { container } = render(
      <VoiceDisconnectAvatar
        size={44}
        displayName="Alice"
        userColors={{ background: 'var(--brand-fill)', color: 'var(--on-brand)' }}
        disconnected
      />
    );

    const initial = container.querySelector<HTMLElement>('.voice-disconnect-avatar__initial');
    expect(initial).toBeEmptyDOMElement();
    expect(initial?.style.background).toBe('var(--brand-fill)');
  });
});

describe('VoiceDisconnectName', () => {
  beforeEach(() => {
    resetAllStores();
  });

  it('renders only the name when connected', () => {
    const { container } = render(<VoiceDisconnectName displayName="Alice" className="extra" />);

    expect(container.querySelector('.voice-disconnect-name.extra')?.textContent).toBe('Alice');
    expect(container.querySelector('.sr-only')).not.toBeInTheDocument();
  });

  it('adds screen-reader text and no icon when disconnected', () => {
    const { container } = render(<VoiceDisconnectName displayName="Alice" disconnected isLocal />);

    expect(screen.getByText('Alice (You)')).toBeInTheDocument();
    expect(container.querySelector('.sr-only')?.textContent).toBe('(disconnected)');
    expect(container.querySelector('svg')).not.toBeInTheDocument();
  });
});
