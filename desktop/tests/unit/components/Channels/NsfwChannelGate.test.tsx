import { render, screen, fireEvent } from '../../../test-utils';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { resetAllStores } from '../../../helpers/store-helpers';
import NsfwChannelGate from '@/renderer/components/Channels/NsfwChannelGate';
import { useSettingsOverlayStore } from '@/renderer/stores/ui/settingsOverlayStore';
import { useSettingsNavStore } from '@/renderer/stores/ui/settingsNavStore';

describe('NsfwChannelGate', () => {
  beforeEach(() => {
    resetAllStores();
  });

  it('renders loading state when reason is loading', () => {
    render(<NsfwChannelGate reason="loading" channelName="after-hours" />);
    expect(screen.getByRole('status')).toHaveTextContent('Checking age verification status…');
    expect(screen.getByText(/#after-hours is marked NSFW/i)).toBeInTheDocument();
  });

  it('renders Verify Age CTA for unverified users and opens Account Settings', () => {
    render(<NsfwChannelGate reason="unverified" channelName="after-hours" />);
    expect(screen.getByText('This channel is marked NSFW')).toBeInTheDocument();
    const cta = screen.getByRole('button', { name: 'Verify Age in Account Settings' });
    fireEvent.click(cta);
    expect(useSettingsOverlayStore.getState().open).toBe('app');
    expect(useSettingsNavStore.getState().focusRequest?.controlId).toBe('section-nsfw-content');
  });

  it('renders Enable NSFW Access CTA for opt_out users and targets allow-nsfw-content', () => {
    render(<NsfwChannelGate reason="opt_out" />);
    const cta = screen.getByRole('button', { name: 'Enable NSFW Access in Settings' });
    fireEvent.click(cta);
    expect(useSettingsOverlayStore.getState().open).toBe('app');
    expect(useSettingsNavStore.getState().focusRequest?.controlId).toBe('allow-nsfw-content');
  });

  it('renders underage message with no settings CTA', () => {
    render(<NsfwChannelGate reason="underage" />);
    expect(
      screen.getByText('You must be 18 or older to access NSFW channels.')
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Settings/i })).not.toBeInTheDocument();
  });

  it('invokes onBackToChannels when Back to channel list is clicked', () => {
    const onBack = vi.fn();
    render(<NsfwChannelGate reason="opt_out" onBackToChannels={onBack} />);
    fireEvent.click(screen.getByRole('button', { name: 'Back to channel list' }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
