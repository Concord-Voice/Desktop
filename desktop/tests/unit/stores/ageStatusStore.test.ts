import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '../../mocks/server';
import { resetAllStores } from '../../helpers/store-helpers';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { useAgeStatusStore } from '@/renderer/stores/auth/ageStatusStore';

const API_BASE = 'http://localhost:8080';

beforeAll(() => server.listen({ onUnhandledFrame: 'bypass' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());

describe('useAgeStatusStore', () => {
  beforeEach(() => {
    resetAllStores();
    useAuthStore.getState().setAccessToken('mock-token');
  });

  it('stores verified 18+ status from GET /api/v1/age/status', async () => {
    server.use(
      http.get(`${API_BASE}/api/v1/age/status`, () =>
        HttpResponse.json({ verified: true, valid_age: true, nsfw_auth: true })
      )
    );

    await useAgeStatusStore.getState().fetchAgeStatus();

    expect(useAgeStatusStore.getState().fetched).toBe(true);
    expect(useAgeStatusStore.getState().status).toEqual({
      state: 'verified',
      validAge: true,
      nsfwAuth: true,
    });
  });

  it('stores verified 16-17 status with nsfwAuth=false', async () => {
    server.use(
      http.get(`${API_BASE}/api/v1/age/status`, () =>
        HttpResponse.json({ verified: true, valid_age: true, nsfw_auth: false })
      )
    );

    await useAgeStatusStore.getState().fetchAgeStatus();

    expect(useAgeStatusStore.getState().status).toEqual({
      state: 'verified',
      validAge: true,
      nsfwAuth: false,
    });
  });

  it('fails closed to unverified when endpoint returns non-OK or network error', async () => {
    server.use(
      http.get(`${API_BASE}/api/v1/age/status`, () => new HttpResponse(null, { status: 500 }))
    );

    await useAgeStatusStore.getState().fetchAgeStatus();
    expect(useAgeStatusStore.getState().status).toEqual({ state: 'unverified' });

    server.use(http.get(`${API_BASE}/api/v1/age/status`, () => HttpResponse.error()));
    await useAgeStatusStore.getState().fetchAgeStatus();
    expect(useAgeStatusStore.getState().status).toEqual({ state: 'unverified' });
  });

  it('ignores stale fetch results when reset() or applyVerifiedClaim() happens mid-flight', async () => {
    let resolveFetch!: (res: Response) => void;
    server.use(
      http.get(
        `${API_BASE}/api/v1/age/status`,
        () =>
          new Promise<Response>((resolve) => {
            resolveFetch = resolve;
          })
      )
    );

    const pending = useAgeStatusStore.getState().fetchAgeStatus();
    useAgeStatusStore.getState().applyVerifiedClaim(true, true);
    await vi.waitFor(() => {
      if (typeof resolveFetch !== 'function') throw new Error('waiting for fetch');
    });
    resolveFetch(HttpResponse.json({ verified: false }));
    await pending;

    expect(useAgeStatusStore.getState().status).toEqual({
      state: 'verified',
      validAge: true,
      nsfwAuth: true,
    });

    useAgeStatusStore.getState().reset();
    expect(useAgeStatusStore.getState().status).toEqual({ state: 'loading' });
    expect(useAgeStatusStore.getState().fetched).toBe(false);
  });

  it('clears inFlightAgeStatusFetch after transient failure so subsequent fetches succeed', async () => {
    server.use(
      http.get(`${API_BASE}/api/v1/age/status`, () => new HttpResponse(null, { status: 500 }))
    );
    await useAgeStatusStore.getState().fetchAgeStatus();
    expect(useAgeStatusStore.getState().status).toEqual({ state: 'unverified' });

    server.use(
      http.get(`${API_BASE}/api/v1/age/status`, () =>
        HttpResponse.json({ verified: true, valid_age: true, nsfw_auth: true })
      )
    );
    await useAgeStatusStore.getState().fetchAgeStatus();
    expect(useAgeStatusStore.getState().status).toEqual({
      state: 'verified',
      validAge: true,
      nsfwAuth: true,
    });
  });

  it('parses v2 provenance metadata and supports force refresh', async () => {
    server.use(
      http.get(`${API_BASE}/api/v1/age/status`, () =>
        HttpResponse.json({
          verified: true,
          valid_age: true,
          nsfw_auth: true,
          claim_source: 'assurance',
          assurance_provider: 'apple',
          assured_date: '2026-12-28T12:00:00Z',
          last_change: '2026-12-29T08:00:00Z',
          conflict_flag: true,
          jurisdiction_obligation: 1,
        })
      )
    );

    await useAgeStatusStore.getState().fetchAgeStatus({ force: true });
    expect(useAgeStatusStore.getState().status).toEqual({
      state: 'verified',
      validAge: true,
      nsfwAuth: true,
      claimSource: 'assurance',
      assuranceProvider: 'apple',
      assuredDate: '2026-12-28T12:00:00Z',
      lastChange: '2026-12-29T08:00:00Z',
      conflictFlag: true,
      jurisdictionObligation: 1,
    });
  });
});
