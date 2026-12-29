import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { resetAllStores } from '../../../../helpers/store-helpers';
import {
  useSubscriptionStore,
  FREE_ENTITLEMENT,
  type Entitlement,
} from '@/renderer/stores/auth/subscriptionStore';
import {
  ServerCapabilitiesSchema,
  useClientConfigStore,
} from '@/renderer/stores/ui/clientConfigStore';
import FeatureGrid from '@/renderer/components/Settings/subscription/FeatureGrid';

// A premium entitlement fixture (mirrors entitlements.go premiumEntitlement for
// the fields the grid reads).
const PREMIUM_ENTITLEMENT: Entitlement = {
  ...FREE_ENTITLEMENT,
  tier: 'premium',
  allowedAudioTiers: ['minimum', 'low', 'moderate', 'standard', 'high', 'hifi', 'studio'],
  maxAttachmentBytes: 1073741824,
  maxMessageChars: 10240,
  cameraMaxHeight: -1,
  allowAnimatedProfile: true,
};

describe('FeatureGrid', () => {
  beforeEach(() => {
    resetAllStores();
  });

  it('renders Band 1 Account features locked with lucide lock SVG icons for the free tier', () => {
    useSubscriptionStore.getState().setEntitlement(FREE_ENTITLEMENT);
    render(<FeatureGrid />);
    expect(screen.getByText('Account features')).toBeInTheDocument();
    expect(screen.getByText('Sonic (Free) → Supersonic')).toBeInTheDocument();
    const list = screen.getByRole('list', { name: 'Supersonic features' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row).toHaveClass('is-locked');
      expect(within(row).getByText('Supersonic')).toBeInTheDocument();
      expect(row.querySelector('svg.lucide-lock')).toBeInTheDocument();
      expect(row.textContent).not.toContain('\u{1F512}');
    }
  });

  it('renders Band 1 Account features granted with lucide check SVG icons for the premium tier', () => {
    useSubscriptionStore.getState().setEntitlement(PREMIUM_ENTITLEMENT);
    render(<FeatureGrid />);
    const list = screen.getByRole('list', { name: 'Supersonic features' });
    const rows = within(list).getAllByRole('listitem');
    for (const row of rows) {
      expect(row).toHaveClass('is-granted');
      expect(within(row).getByText('Included')).toBeInTheDocument();
      expect(row.querySelector('svg.lucide-check')).toBeInTheDocument();
    }
  });

  it('leaves out the plan upload limit when the server operator replaced it', () => {
    const { unmount } = render(<FeatureGrid />);
    expect(screen.getByText('File upload limit, everywhere')).toBeInTheDocument();
    unmount();
    useClientConfigStore.getState().setServerCapabilities(
      ServerCapabilitiesSchema.parse({
        auth: { oauthProviders: [] },
        features: {},
        customizedSettings: [
          { setting: 'attachmentMaxBytes', value: 52_428_800, default: 1_073_741_824 },
        ],
      })
    );
    render(<FeatureGrid />);
    expect(screen.queryByText('File upload limit, everywhere')).not.toBeInTheDocument();
    useClientConfigStore.getState().resetForRuntimeServer();
  });

  it('grants only the rows the entitlement satisfies (mixed state)', () => {
    // Only animated profile granted; the rest stay on the free floor.
    useSubscriptionStore
      .getState()
      .setEntitlement({ ...FREE_ENTITLEMENT, allowAnimatedProfile: true });
    render(<FeatureGrid />);
    const animatedRow = screen.getByText(/Animated GIF avatar/i).closest('li');
    expect(animatedRow).toHaveClass('is-granted');
    expect(animatedRow?.querySelector('svg.lucide-check')).toBeInTheDocument();
    const uploadsRow = screen.getByText('File upload limit, everywhere').closest('li');
    expect(uploadsRow).toHaveClass('is-locked');
    expect(uploadsRow).toHaveTextContent('32 MiB → 1 GiB');
    expect(uploadsRow?.querySelector('svg.lucide-lock')).toBeInTheDocument();
  });

  it('lists no row for features that are free for everyone', () => {
    useSubscriptionStore.getState().setEntitlement(FREE_ENTITLEMENT);
    render(<FeatureGrid />);
    // Positive control: the list rendered, so the absences below are real.
    expect(screen.getByText('File upload limit, everywhere')).toBeInTheDocument();
    expect(screen.queryByText(/message search/i)).toBeNull();
    expect(screen.queryByText(/server creation/i)).toBeNull();
    expect(screen.queryByText(/colour scheme|color scheme/i)).toBeNull();
  });

  it('renders Band 2 Included server boosts table with Mach 1 / Mach 2 / Mach 3 capabilities', () => {
    useSubscriptionStore.getState().setEntitlement(FREE_ENTITLEMENT);
    render(<FeatureGrid />);
    expect(screen.getByText('Included server boosts')).toBeInTheDocument();
    expect(screen.getByText('Hypersonic · Wing + Mach · Squadron')).toBeInTheDocument();

    const table = screen.getByRole('table');
    expect(within(table).getByRole('columnheader', { name: 'Mach 1' })).toBeInTheDocument();
    expect(within(table).getByRole('columnheader', { name: 'Mach 2' })).toBeInTheDocument();
    expect(within(table).getByRole('columnheader', { name: 'Mach 3' })).toBeInTheDocument();

    const videoRow = within(table)
      .getByRole('rowheader', { name: 'Server video floor' })
      .closest('tr')!;
    expect(videoRow).toHaveTextContent('1080p60');
    expect(videoRow).toHaveTextContent('1440p60');
    expect(videoRow).toHaveTextContent('4K60');

    const uploadRow = within(table)
      .getByRole('rowheader', { name: 'Server file uploads' })
      .closest('tr')!;
    expect(uploadRow).toHaveTextContent('256 MiB');
    expect(uploadRow).toHaveTextContent('512 MiB');
    expect(uploadRow).toHaveTextContent('1 GiB');

    const tagRow = within(table).getByRole('rowheader', { name: 'Server Tag' }).closest('tr')!;
    expect(tagRow).toHaveTextContent('—');
    expect(within(tagRow).getAllByText('Included')).toHaveLength(2);
  });
});
