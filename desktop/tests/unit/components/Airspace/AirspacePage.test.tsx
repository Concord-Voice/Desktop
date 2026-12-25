import { render, screen, fireEvent, waitFor } from '../../../test-utils';
import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '../../../mocks/server';
import { resetAllStores } from '../../../helpers/store-helpers';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { useAgeStatusStore } from '@/renderer/stores/auth/ageStatusStore';
import { usePrivacyStore } from '@/renderer/stores/ui/privacyStore';
import AirspacePage from '@/renderer/components/Airspace/AirspacePage';
import {
  ServerCapabilitiesSchema,
  useClientConfigStore,
} from '@/renderer/stores/ui/clientConfigStore';

const API_BASE = 'http://localhost:8080';

beforeAll(() => server.listen({ onUnhandledFrame: 'bypass' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());

const listing = (id: string, name: string) => ({
  server_id: id,
  name,
  description: 'A public community',
  icon_url: null,
  banner_url: null,
  primary_language: 'en',
  tags: ['gaming', 'community'],
  keywords: ['co-op'],
  is_adults_only: false,
  is_nsfw: false,
  auto_nsfw: false,
  effective_nsfw: false,
  member_count: 15,
  invite_code: `inv-${id}`,
  server_tier: 'free',
  server_tag: null,
  listed_at: '2026-12-18T00:00:00Z',
});

describe('AirspacePage', () => {
  beforeEach(() => {
    resetAllStores();
    useAuthStore.getState().setAccessToken('mock-token');
    useAgeStatusStore.setState({ status: { state: 'unverified' }, fetched: true });
    usePrivacyStore.setState({ loaded: true });
  });

  it('renders non-endorsement notice without curated copy and hides NSFW filter when ineligible', async () => {
    server.use(
      http.get(`${API_BASE}/api/v1/directory/servers`, () =>
        HttpResponse.json({ servers: [listing('srv-1', 'Hangar One')], next_cursor: null })
      )
    );

    render(<AirspacePage />);

    expect(screen.getByRole('heading', { name: 'Airspace' })).toBeInTheDocument();
    expect(screen.getByText(/listing does not imply endorsement by Concord/i)).toBeInTheDocument();
    expect(screen.queryByText(/featured|recommended|trending/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Show NSFW servers')).not.toBeInTheDocument();
    expect(await screen.findByText('Hangar One')).toBeInTheDocument();
  });

  it('shows NSFW filter only for verified 18+ opted-in users and supports pagination', async () => {
    useAgeStatusStore.getState().applyVerifiedClaim(true, true);
    usePrivacyStore.setState((s) => ({
      loaded: true,
      settings: { ...s.settings, nsfwAccessEnabled: true },
    }));

    server.use(
      http.get(`${API_BASE}/api/v1/directory/servers`, ({ request }) => {
        const url = new URL(request.url);
        if (url.searchParams.get('cursor') === 'next-1') {
          return HttpResponse.json({
            servers: [listing('srv-2', 'Hangar Two')],
            next_cursor: null,
          });
        }
        return HttpResponse.json({
          servers: [listing('srv-1', 'Hangar One')],
          next_cursor: 'next-1',
        });
      })
    );

    render(<AirspacePage />);

    expect(screen.getByRole('checkbox', { name: 'Show NSFW servers' })).toBeInTheDocument();
    expect(await screen.findByText('Hangar One')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('Hangar Two')).toBeInTheDocument();
  });

  // A tag-filtered search can scan its page budget, keep nothing, and still
  // return a cursor. That is not "no results": more listings may follow.
  it('keeps Load more on an empty page that still has a continuation cursor', async () => {
    server.use(
      http.get(`${API_BASE}/api/v1/directory/servers`, ({ request }) => {
        if (new URL(request.url).searchParams.get('cursor') === 'next-1') {
          return HttpResponse.json({
            servers: [listing('srv-2', 'Hangar Two')],
            next_cursor: null,
          });
        }
        return HttpResponse.json({ servers: [], next_cursor: 'next-1' });
      })
    );

    render(<AirspacePage />);

    expect(
      await screen.findByText('No matches in this batch yet. Load more to keep searching.')
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('Hangar Two')).toBeInTheDocument();
    expect(screen.queryByText('No listed servers match your filters')).not.toBeInTheDocument();
  });

  it('renders empty state with Clear filters button and error state with Retry', async () => {
    server.use(
      http.get(`${API_BASE}/api/v1/directory/servers`, () =>
        HttpResponse.json({ error: 'Directory unavailable' }, { status: 500 })
      )
    );

    render(<AirspacePage />);

    expect(await screen.findByRole('alert')).toHaveTextContent('Directory unavailable');

    server.use(
      http.get(`${API_BASE}/api/v1/directory/servers`, () =>
        HttpResponse.json({ servers: [], next_cursor: null })
      )
    );

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('No listed servers match your filters')).toBeInTheDocument();
  });

  it('supports search, tag, language, sort, NSFW filter, and Clear filters', async () => {
    useAgeStatusStore.getState().applyVerifiedClaim(true, true);
    usePrivacyStore.setState((s) => ({
      loaded: true,
      settings: { ...s.settings, nsfwAccessEnabled: true },
    }));

    server.use(
      http.get(`${API_BASE}/api/v1/directory/servers`, () =>
        HttpResponse.json({ servers: [listing('srv-1', 'Hangar One')], next_cursor: null })
      )
    );

    render(<AirspacePage />);
    expect(await screen.findByText('Hangar One')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Search Airspace servers'), {
      target: { value: 'hangar' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Clear search query' }));
    fireEvent.change(screen.getByLabelText('Filter by server tag'), {
      target: { value: 'FLT' },
    });
    fireEvent.change(screen.getByLabelText('Filter by primary language'), {
      target: { value: 'en' },
    });
    fireEvent.change(screen.getByLabelText('Sort Airspace servers'), {
      target: { value: 'members_desc' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Gaming' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show NSFW servers' }));

    const clearBtn = screen.getByRole('button', { name: 'Clear filters' });
    fireEvent.click(clearBtn);
    expect(screen.getByLabelText('Search Airspace servers')).toHaveValue('');
  });

  it('leaves the route without querying the directory on a server without airspaceSupported', async () => {
    let requested = false;
    server.use(
      http.get(`${API_BASE}/api/v1/directory/servers`, () => {
        requested = true;
        return HttpResponse.json({ servers: [], next_cursor: null });
      })
    );
    useClientConfigStore.setState({
      serverCapabilities: ServerCapabilitiesSchema.parse({
        auth: { oauthProviders: [] },
        features: {},
      }),
    });

    globalThis.history.replaceState({}, '', '/app/airspace');

    render(<AirspacePage />);

    await waitFor(() => expect(globalThis.location.pathname).toBe('/app'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(requested).toBe(false);
  });
});
