import { render, screen, fireEvent } from '../../../test-utils';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { resetAllStores } from '../../../helpers/store-helpers';
import { readCss, ruleBody } from '../../../helpers/cssRules';
import AirspaceServerCard from '@/renderer/components/Airspace/AirspaceServerCard';
import { useServerStore } from '@/renderer/stores/chat/serverStore';
import { useInviteStore } from '@/renderer/stores/chat/inviteStore';
import type { PublicServerListing } from '@/renderer/services/directory/airspaceApi';

const baseListing: PublicServerListing = {
  server_id: 'srv-1',
  name: 'Flight Deck',
  description: '<script>alert("xss")</script> Hangar chat',
  icon_url: null,
  banner_url: null,
  primary_language: 'en',
  tags: ['gaming', 'community'],
  keywords: ['flight-sim'],
  is_adults_only: false,
  is_nsfw: false,
  auto_nsfw: false,
  effective_nsfw: false,
  member_count: 42,
  invite_code: 'AIR123',
  server_tier: 'free',
  server_tag: { text: 'FLT', icon: 'plane', color: '#4f86f7' },
  listed_at: '2026-12-18T00:00:00Z',
};

describe('AirspaceServerCard', () => {
  beforeEach(() => {
    resetAllStores();
  });

  it('renders plain text safely without HTML injection and shows member_count only', () => {
    render(<AirspaceServerCard listing={baseListing} />);

    expect(screen.getByText('Flight Deck')).toBeInTheDocument();
    expect(screen.getByText('<script>alert("xss")</script> Hangar chat')).toBeInTheDocument();
    expect(screen.getByText('42 members')).toBeInTheDocument();
    expect(screen.getByText('English')).toBeInTheDocument();
    expect(screen.getByText('FLT')).toBeInTheDocument();
    expect(screen.queryByText(/online/i)).not.toBeInTheDocument();
  });

  it('renders NSFW badge when effective_nsfw is true', () => {
    render(<AirspaceServerCard listing={{ ...baseListing, effective_nsfw: true }} />);

    expect(screen.getByText('NSFW')).toBeInTheDocument();
  });

  it('joins via useInviteStore.joinServer and surfaces stale invite failures inline', async () => {
    const joinSpy = vi
      .spyOn(useInviteStore.getState(), 'joinServer')
      .mockResolvedValueOnce({ status: 'failed', reason: 'Invite expired' });

    render(<AirspaceServerCard listing={baseListing} />);

    fireEvent.click(screen.getByRole('button', { name: 'Join' }));
    expect(joinSpy).toHaveBeenCalledWith('AIR123');
    expect(await screen.findByRole('alert')).toHaveTextContent('Invite expired');
  });

  it('shows Open button when server is already in useServerStore', () => {
    useServerStore.setState({
      servers: [
        {
          id: 'srv-1',
          name: 'Flight Deck',
          owner_id: 'u-1',
          allow_embedded_content: false,
          role: 'member',
          created_at: '2026-12-18T00:00:00Z',
          updated_at: '2026-12-18T00:00:00Z',
        },
      ],
    });

    render(<AirspaceServerCard listing={baseListing} />);

    expect(screen.getByRole('button', { name: 'Open' })).toBeInTheDocument();
  });

  it('positions the icon so it paints above the positioned banner', () => {
    // jsdom has no layout, so this only guards the declaration that fixes the paint order.
    const css = readCss('src/renderer/components/Airspace/AirspaceServerCard.css');
    expect(ruleBody(css, '.airspace-card__banner')).toMatch(/position:\s*relative\s*;/);
    expect(ruleBody(css, '.airspace-card__icon')).toMatch(/position:\s*relative\s*;/);
  });
});
