import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cancelAfterburnerPool,
  cancelServerSubscription,
  computeAfterburnerGrossChargeCents,
  createAfterburnerPledge,
  createAfterburnerPool,
  createServerCheckoutSession,
  createServerPortalSession,
  fetchAfterburnerStatus,
  fetchServerBillingStatus,
  fetchServerPlans,
  ServerBillingApiError,
  withdrawAfterburnerPledge,
} from '@/renderer/services/system/serverBillingApi';
import { apiFetch } from '@/renderer/services/system/apiClient';
import {
  apiFetchInContext,
  type ApiRequestContext,
} from '@/renderer/services/system/requestContext';

vi.mock('@/renderer/services/system/apiClient', () => ({
  apiFetch: vi.fn(),
}));

vi.mock('@/renderer/services/system/requestContext', () => ({
  apiFetchInContext: vi.fn(),
}));

const mockedApiFetch = vi.mocked(apiFetch);
const mockedApiFetchInContext = vi.mocked(apiFetchInContext);

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('serverBillingApi', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('fetchServerPlans parses valid plans and throws ServerBillingApiError on error', async () => {
    const payload = {
      purchase_available: true,
      founders: { active: true, ends_at: '2027-05-01T00:00:00Z' },
      plans: [
        {
          plan: 'mach1',
          interval: 'month',
          currency: 'usd',
          unit_amount: 499,
          founders_unit_amount: 249,
          trial_days: 30,
        },
      ],
    };
    mockedApiFetch.mockResolvedValueOnce(jsonResponse(payload));
    await expect(fetchServerPlans()).resolves.toEqual(payload);
    expect(mockedApiFetch).toHaveBeenCalledWith('/api/v1/billing/server-plans');

    mockedApiFetch.mockResolvedValueOnce(
      jsonResponse({ error: 'Catalog unavailable', code: 'catalog_unavailable' }, 503)
    );
    await expect(fetchServerPlans()).rejects.toMatchObject({
      name: 'ServerBillingApiError',
      message: 'Catalog unavailable',
      status: 503,
      code: 'catalog_unavailable',
    });
  });

  it('fetchServerBillingStatus parses status and handles non-JSON errors', async () => {
    const payload = {
      server_id: 'srv-1',
      tier: 'groundspeed',
      allow_role_subscription_management: false,
      can_setup_subscription: true,
      subscription: null,
    };
    mockedApiFetch.mockResolvedValueOnce(jsonResponse(payload));
    await expect(fetchServerBillingStatus('srv-1')).resolves.toEqual(payload);
    expect(mockedApiFetch).toHaveBeenCalledWith('/api/v1/servers/srv-1/billing/status');

    mockedApiFetch.mockResolvedValueOnce(new Response('bad gateway', { status: 502 }));
    await expect(fetchServerBillingStatus('srv-1')).rejects.toMatchObject({
      message: 'Failed to load server billing status (502)',
      status: 502,
      code: undefined,
      mfaRequired: undefined,
    });
  });

  it('createServerCheckoutSession sends optional mfa_code and surfaces mfa_required', async () => {
    mockedApiFetch.mockResolvedValueOnce(
      jsonResponse(
        { url: 'https://pay.concordvoice.com/c/pay/cs_1', expires_at: '2027-01-01T00:00:00Z' },
        201
      )
    );
    await expect(createServerCheckoutSession('srv-1', 'mach1', 'month')).resolves.toEqual({
      url: 'https://pay.concordvoice.com/c/pay/cs_1',
      expires_at: '2027-01-01T00:00:00Z',
    });
    expect(mockedApiFetch).toHaveBeenLastCalledWith(
      '/api/v1/servers/srv-1/billing/checkout-session',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plan: 'mach1', interval: 'month' }),
      }
    );

    mockedApiFetch.mockResolvedValueOnce(
      jsonResponse({ url: 'https://pay.concordvoice.com/c/pay/cs_2' }, 201)
    );
    await createServerCheckoutSession('srv-1', 'mach2', 'year', '123456');
    expect(mockedApiFetch).toHaveBeenLastCalledWith(
      '/api/v1/servers/srv-1/billing/checkout-session',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plan: 'mach2', interval: 'year', mfa_code: '123456' }),
      }
    );

    mockedApiFetch.mockResolvedValueOnce(
      jsonResponse({ error: 'MFA required', code: 'mfa_required', mfa_required: true }, 403)
    );
    await expect(createServerCheckoutSession('srv-1', 'mach1', 'month')).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ServerBillingApiError &&
        err.status === 403 &&
        err.code === 'mfa_required' &&
        err.mfaRequired === true
    );
  });

  it('createServerPortalSession returns URL and throws on error', async () => {
    mockedApiFetch.mockResolvedValueOnce(
      jsonResponse({ url: 'https://billing.concordvoice.com/p/1' })
    );
    await expect(createServerPortalSession('srv-1')).resolves.toEqual({
      url: 'https://billing.concordvoice.com/p/1',
    });
    expect(mockedApiFetch).toHaveBeenLastCalledWith(
      '/api/v1/servers/srv-1/billing/portal-session',
      {
        method: 'POST',
      }
    );

    mockedApiFetch.mockResolvedValueOnce(jsonResponse({ url: 'http://insecure.example.com/p/1' }));
    await expect(createServerPortalSession('srv/1')).rejects.toThrow('Expected HTTPS URL');
    expect(mockedApiFetch).toHaveBeenLastCalledWith(
      '/api/v1/servers/srv%2F1/billing/portal-session',
      {
        method: 'POST',
      }
    );

    mockedApiFetch.mockResolvedValueOnce(
      jsonResponse({ error: 'Payer only', code: 'payer_only' }, 403)
    );
    await expect(createServerPortalSession('srv-1')).rejects.toMatchObject({
      status: 403,
      code: 'payer_only',
    });
  });

  it('cancelServerSubscription handles optional mfa_code and errors', async () => {
    const sub = {
      tier: 'mach1',
      status: 'active',
      source: 'stripe',
      cancel_at_period_end: true,
      is_payer: true,
      can_open_portal: true,
      can_cancel_at_period_end: false,
    };
    mockedApiFetch.mockResolvedValueOnce(jsonResponse({ server_id: 'srv-1', subscription: sub }));
    await expect(cancelServerSubscription('srv-1')).resolves.toEqual(sub);
    expect(mockedApiFetch).toHaveBeenLastCalledWith('/api/v1/servers/srv-1/billing/cancel', {
      method: 'POST',
    });

    mockedApiFetch.mockResolvedValueOnce(jsonResponse({ server_id: 'srv-1', subscription: sub }));
    await cancelServerSubscription('srv-1', '654321');
    expect(mockedApiFetch).toHaveBeenLastCalledWith('/api/v1/servers/srv-1/billing/cancel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mfa_code: '654321' }),
    });

    mockedApiFetch.mockResolvedValueOnce(
      jsonResponse({ error: 'MFA required', code: 'mfa_required', mfa_required: true }, 403)
    );
    await expect(cancelServerSubscription('srv-1')).rejects.toMatchObject({
      status: 403,
      mfaRequired: true,
    });
  });

  it('routes requests through apiFetchInContext when ApiRequestContext is provided', async () => {
    const ctx = {
      authLifecycle: { accessToken: 'tok', authGeneration: 1, sessionId: 'sess-1' },
      serverSelection: { apiBase: 'https://concord.test', epoch: 1 },
    } as unknown as ApiRequestContext;

    const statusPayload = {
      server_id: 'srv-1',
      tier: 'mach1',
      allow_role_subscription_management: true,
      can_setup_subscription: false,
      subscription: null,
    };
    mockedApiFetchInContext.mockResolvedValueOnce(jsonResponse(statusPayload));
    await expect(fetchServerBillingStatus('srv-1', ctx)).resolves.toEqual(statusPayload);
    expect(mockedApiFetchInContext).toHaveBeenCalledWith(
      '/api/v1/servers/srv-1/billing/status',
      {},
      ctx
    );

    mockedApiFetchInContext.mockResolvedValueOnce(
      jsonResponse({ url: 'https://billing.concordvoice.com/p/ctx' })
    );
    await expect(createServerPortalSession('srv-1', ctx)).resolves.toEqual({
      url: 'https://billing.concordvoice.com/p/ctx',
    });
    expect(mockedApiFetchInContext).toHaveBeenLastCalledWith(
      '/api/v1/servers/srv-1/billing/portal-session',
      { method: 'POST' },
      ctx
    );
  });

  it('computes Afterburner gross charge matching Stripe 2.9% + $0.30 pass-through', () => {
    expect(computeAfterburnerGrossChargeCents(0)).toBe(0);
    expect(computeAfterburnerGrossChargeCents(-100)).toBe(0);
    expect(computeAfterburnerGrossChargeCents(1e16)).toBe(0);
    expect(computeAfterburnerGrossChargeCents(500)).toBe(546);
    expect(computeAfterburnerGrossChargeCents(1499)).toBe(1575);
  });

  it('supports Afterburner status, pool create/cancel, and pledge create/withdraw', async () => {
    const abStatus = {
      server_id: 'srv-1',
      allow_afterburner: true,
      can_initiate: true,
      founders_pricing: false,
      min_pledge_net_cents: 500,
      tiers: {
        mach2: { target_net_cents: 1499 },
        mach3: { target_net_cents: 3499 },
      },
      pool: null,
      my_pledge: null,
    };
    mockedApiFetch.mockResolvedValueOnce(jsonResponse(abStatus));
    await expect(fetchAfterburnerStatus('srv-1')).resolves.toEqual(abStatus);

    const createdPool = {
      pool_id: 'pool-1',
      server_id: 'srv-1',
      target_tier: 'mach2',
      target_net_cents: 1499,
      min_pledge_net_cents: 500,
      founders_pricing: false,
      state: 'pledging',
    };
    mockedApiFetch.mockResolvedValueOnce(jsonResponse(createdPool, 201));
    await expect(createAfterburnerPool('srv-1', 'mach2', '123456')).resolves.toEqual(createdPool);
    expect(mockedApiFetch).toHaveBeenLastCalledWith('/api/v1/servers/srv-1/afterburner/pools', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target_tier: 'mach2', mfa_code: '123456' }),
    });

    const createdPledge = {
      pledge_id: 'pledge-1',
      pledge_net_cents: 500,
      charge_gross_cents: 546,
      url: 'https://pay.concordvoice.com/c/pay/cs_ab_1',
    };
    mockedApiFetch.mockResolvedValueOnce(jsonResponse(createdPledge, 201));
    await expect(createAfterburnerPledge('srv-1', 'pool-1', 500)).resolves.toEqual(createdPledge);

    // Reject non-HTTPS pledge checkout URL.
    mockedApiFetch.mockResolvedValueOnce(
      jsonResponse({ ...createdPledge, url: 'http://insecure.example/cs' }, 201)
    );
    await expect(createAfterburnerPledge('srv-1', 'pool-1', 500)).rejects.toThrow();

    mockedApiFetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(withdrawAfterburnerPledge('srv-1', 'pool-1')).resolves.toBeUndefined();

    mockedApiFetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(cancelAfterburnerPool('srv-1', 'pool-1', '654321')).resolves.toBeUndefined();
    expect(mockedApiFetch).toHaveBeenLastCalledWith(
      '/api/v1/servers/srv-1/afterburner/pools/pool-1',
      {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mfa_code: '654321' }),
      }
    );
  });
});
