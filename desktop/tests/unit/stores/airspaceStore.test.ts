import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '../../mocks/server';
import { resetAllStores } from '../../helpers/store-helpers';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { useAgeStatusStore } from '@/renderer/stores/auth/ageStatusStore';
import { usePrivacyStore } from '@/renderer/stores/ui/privacyStore';
import {
  AIRSPACE_NSFW_FILTER_STORAGE_KEY,
  useAirspaceStore,
} from '@/renderer/stores/directory/airspaceStore';

const API_BASE = 'http://localhost:8080';

beforeAll(() => server.listen({ onUnhandledFrame: 'bypass' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());

const sampleListing = (id: string, name: string) => ({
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
  member_count: 12,
  invite_code: `inv-${id}`,
  server_tier: 'free',
  server_tag: null,
  listed_at: '2026-12-18T00:00:00Z',
});

describe('useAirspaceStore', () => {
  beforeEach(() => {
    resetAllStores();
    useAuthStore.getState().setAccessToken('mock-token');
  });

  it('defaults sort to newest and searches /api/v1/directory/servers with pagination', async () => {
    expect(useAirspaceStore.getState().sort).toBe('newest');

    const requests: string[] = [];
    server.use(
      http.get(`${API_BASE}/api/v1/directory/servers`, ({ request }) => {
        requests.push(request.url);
        const url = new URL(request.url);
        if (url.searchParams.get('cursor') === 'c2') {
          return HttpResponse.json({
            servers: [sampleListing('srv-2', 'Beta')],
            next_cursor: null,
          });
        }
        return HttpResponse.json({
          servers: [sampleListing('srv-1', 'Alpha')],
          next_cursor: 'c2',
        });
      })
    );

    useAirspaceStore.getState().setQuery('alpha');
    useAirspaceStore.getState().toggleTag('gaming');
    await useAirspaceStore.getState().search();

    expect(useAirspaceStore.getState().items).toHaveLength(1);
    expect(useAirspaceStore.getState().nextCursor).toBe('c2');
    expect(requests[0]).toContain('sort=newest');
    expect(requests[0]).toContain('q=alpha');
    expect(requests[0]).toContain('tags=gaming');

    await useAirspaceStore.getState().loadMore();
    expect(useAirspaceStore.getState().items).toHaveLength(2);
    expect(useAirspaceStore.getState().nextCursor).toBeNull();
  });

  it('persists includeNsfw only when eligible, preserves during loading, and clears on ineligible', async () => {
    useAgeStatusStore.getState().applyVerifiedClaim(true, true);
    usePrivacyStore.setState((s) => ({
      loaded: true,
      settings: { ...s.settings, nsfwAccessEnabled: true },
    }));

    useAirspaceStore.getState().setIncludeNsfw(true);
    expect(useAirspaceStore.getState().includeNsfw).toBe(true);
    expect(localStorage.getItem(AIRSPACE_NSFW_FILTER_STORAGE_KEY)).toBe('true');

    // Loading must NOT clear the saved setting.
    useAirspaceStore.getState().syncNsfwEligibility('loading');
    expect(useAirspaceStore.getState().includeNsfw).toBe(true);
    expect(localStorage.getItem(AIRSPACE_NSFW_FILTER_STORAGE_KEY)).toBe('true');

    // Ineligible reasons must clear both in-memory and persisted storage.
    useAirspaceStore.getState().syncNsfwEligibility('opt_out');
    expect(useAirspaceStore.getState().includeNsfw).toBe(false);
    expect(localStorage.getItem(AIRSPACE_NSFW_FILTER_STORAGE_KEY)).toBeNull();
  });

  it('never sends nsfw=include when ineligible even if localStorage was tampered', async () => {
    localStorage.setItem(AIRSPACE_NSFW_FILTER_STORAGE_KEY, 'true');
    useAirspaceStore.setState({ includeNsfw: true });
    useAgeStatusStore.setState({ status: { state: 'unverified' }, fetched: true });
    usePrivacyStore.setState({ loaded: true });

    let capturedUrl = '';
    server.use(
      http.get(`${API_BASE}/api/v1/directory/servers`, ({ request }) => {
        capturedUrl = request.url;
        return HttpResponse.json({ servers: [], next_cursor: null });
      })
    );

    await useAirspaceStore.getState().search();
    expect(capturedUrl).not.toContain('nsfw=include');
  });
});
