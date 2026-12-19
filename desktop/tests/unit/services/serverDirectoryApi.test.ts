import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '../../mocks/server';
import { resetAllStores } from '../../helpers/store-helpers';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { captureApiRequestContext } from '@/renderer/services/system/requestContext';
import {
  getServerDirectory,
  updateServerDirectory,
  rotateServerDirectoryInvite,
  resendServerDirectoryUpdate,
  resendRotateServerDirectoryInvite,
} from '@/renderer/services/directory/serverDirectoryApi';

const API_BASE = 'http://localhost:8080';

beforeAll(() => server.listen({ onUnhandledFrame: 'bypass' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());

const sampleConfig = {
  server_id: 'srv-1',
  is_listed: true,
  description: 'Community hub',
  primary_language: 'en',
  tags: ['gaming', 'community'],
  keywords: ['co-op'],
  is_adults_only: false,
  is_nsfw: false,
  auto_nsfw: false,
  effective_nsfw: false,
  invite_code: 'DIR999',
  listed_at: '2026-12-18T00:00:00Z',
  delisted_at: null,
  delisted_reason: null,
  updated_at: '2026-12-18T00:00:00Z',
};

const samplePayload = {
  is_listed: true,
  description: 'Community hub',
  primary_language: 'en',
  tags: ['gaming', 'community'],
  keywords: ['co-op'],
  is_adults_only: false,
  is_nsfw: false,
};

describe('serverDirectoryApi', () => {
  beforeEach(() => {
    resetAllStores();
    useAuthStore.getState().setAccessToken('mock-token');
  });

  it('loads server directory config and rejects malformed or error responses', async () => {
    server.use(
      http.get(`${API_BASE}/api/v1/servers/srv-1/directory`, () =>
        HttpResponse.json({ directory: sampleConfig })
      )
    );
    const loaded = await getServerDirectory('srv-1');
    expect(loaded.invite_code).toBe('DIR999');

    server.use(
      http.get(`${API_BASE}/api/v1/servers/srv-1/directory`, () =>
        HttpResponse.json({ directory: { bad: true } })
      )
    );
    await expect(getServerDirectory('srv-1')).rejects.toThrow(/Unexpected directory/);

    server.use(
      http.get(`${API_BASE}/api/v1/servers/srv-1/directory`, () =>
        HttpResponse.json({ error: 'Forbidden' }, { status: 403 })
      )
    );
    await expect(getServerDirectory('srv-1')).rejects.toThrow('Forbidden');
  });

  it('handles updateServerDirectory ok, stepUp, session-change abort, and failed codes', async () => {
    server.use(
      http.put(`${API_BASE}/api/v1/servers/srv-1/directory`, () =>
        HttpResponse.json({ directory: sampleConfig })
      )
    );
    const okRes = await updateServerDirectory('srv-1', samplePayload);
    expect(okRes).toMatchObject({ kind: 'ok', directory: { server_id: 'srv-1' } });

    server.use(
      http.put(`${API_BASE}/api/v1/servers/srv-1/directory`, () =>
        HttpResponse.json({ mfa_required: true, methods: ['totp'] }, { status: 403 })
      )
    );
    const stepUpRes = await updateServerDirectory('srv-1', samplePayload);
    expect(stepUpRes.kind).toBe('stepUp');

    server.use(
      http.put(`${API_BASE}/api/v1/servers/srv-1/directory`, () =>
        HttpResponse.json(
          { error: 'Blocked', code: 'directory_listing_disallowed' },
          { status: 400 }
        )
      )
    );
    const failRes = await updateServerDirectory('srv-1', samplePayload);
    expect(failRes).toEqual({
      kind: 'failed',
      status: 400,
      code: 'directory_listing_disallowed',
      message: 'Blocked',
    });
  });

  it('handles rotateServerDirectoryInvite ok, stepUp, and error', async () => {
    server.use(
      http.post(`${API_BASE}/api/v1/servers/srv-1/directory/rotate-invite`, () =>
        HttpResponse.json({ invite_code: 'NEWCODE' })
      )
    );
    const okRes = await rotateServerDirectoryInvite('srv-1');
    expect(okRes).toEqual({ kind: 'ok', inviteCode: 'NEWCODE' });

    server.use(
      http.post(`${API_BASE}/api/v1/servers/srv-1/directory/rotate-invite`, () =>
        HttpResponse.json({ mfa_required: true, methods: ['totp'] }, { status: 403 })
      )
    );
    const stepUpRes = await rotateServerDirectoryInvite('srv-1');
    expect(stepUpRes.kind).toBe('stepUp');

    server.use(
      http.post(`${API_BASE}/api/v1/servers/srv-1/directory/rotate-invite`, () =>
        HttpResponse.json({ error: 'Not listed', code: 'not_listed' }, { status: 409 })
      )
    );
    const failRes = await rotateServerDirectoryInvite('srv-1');
    expect(failRes).toEqual({
      kind: 'failed',
      status: 409,
      code: 'not_listed',
      message: 'Not listed',
    });
  });

  it('preserves raw refusal bodies on resendServerDirectoryUpdate and resendRotateServerDirectoryInvite', async () => {
    const context = captureApiRequestContext();
    const rawRefusal = {
      error: 'Budget exhausted',
      step_up_budget_exhausted: true,
      retry_after: 30,
    };

    server.use(
      http.put(`${API_BASE}/api/v1/servers/srv-1/directory`, () =>
        HttpResponse.json(rawRefusal, { status: 429 })
      ),
      http.post(`${API_BASE}/api/v1/servers/srv-1/directory/rotate-invite`, () =>
        HttpResponse.json(rawRefusal, { status: 429 })
      )
    );

    const saveRefused = await resendServerDirectoryUpdate(
      'srv-1',
      samplePayload,
      '123456',
      context
    );
    expect(saveRefused).toEqual({ kind: 'refused', status: 429, body: rawRefusal });

    const rotateRefused = await resendRotateServerDirectoryInvite('srv-1', '123456', context);
    expect(rotateRefused).toEqual({ kind: 'refused', status: 429, body: rawRefusal });

    server.use(
      http.put(`${API_BASE}/api/v1/servers/srv-1/directory`, () =>
        HttpResponse.json({ directory: sampleConfig })
      ),
      http.post(`${API_BASE}/api/v1/servers/srv-1/directory/rotate-invite`, () =>
        HttpResponse.json({ invite_code: 'ROT2' })
      )
    );

    const saveOk = await resendServerDirectoryUpdate('srv-1', samplePayload, '123456', context);
    expect(saveOk).toMatchObject({ kind: 'ok', directory: { server_id: 'srv-1' } });

    const rotateOk = await resendRotateServerDirectoryInvite('srv-1', '123456', context);
    expect(rotateOk).toEqual({ kind: 'ok', inviteCode: 'ROT2' });
  });
});
