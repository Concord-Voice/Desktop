import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fetchServerBoostSummary,
  updateServerBoostCredit,
} from '@/renderer/services/system/serverBillingApi';
import * as apiClient from '@/renderer/services/system/apiClient';

const SERVER_ID = '11111111-1111-4111-8111-111111111111';

describe('serverBillingApi boost summary & credit', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('fetchServerBoostSummary parses valid summary and throws ServerBillingApiError on failure', async () => {
    const payload = {
      server_id: SERVER_ID,
      tier: 'mach1',
      source: 'stripe',
      status: 'active',
      current_period_end: '2027-01-01T00:00:00Z',
      cancel_at_period_end: false,
      show_booster_credit: true,
      booster: { display_name: 'Alice', avatar_url: '/api/v1/media/abc' },
      is_payer: true,
      can_toggle_credit: true,
      can_manage_boost: true,
      allow_afterburner: false,
      can_initiate_afterburner: false,
      founders_pricing: true,
      min_pledge_net_cents: 100,
      afterburner_tiers: {
        mach2: { target_net_cents: 749 },
        mach3: { target_net_cents: 1749 },
      },
      afterburner_pool: null,
      my_pledge: null,
    };

    const apiSpy = vi
      .spyOn(apiClient, 'apiFetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify(payload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'Forbidden', code: 'forbidden' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        })
      );

    const parsed = await fetchServerBoostSummary(SERVER_ID);
    expect(parsed.booster?.display_name).toBe('Alice');
    expect(apiSpy).toHaveBeenCalledWith(`/api/v1/servers/${SERVER_ID}/boost-summary`);

    await expect(fetchServerBoostSummary(SERVER_ID)).rejects.toThrow('Forbidden');
  });

  it('updateServerBoostCredit sends PATCH and handles error responses', async () => {
    const apiSpy = vi
      .spyOn(apiClient, 'apiFetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ server_id: SERVER_ID, show_booster_credit: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'Only payer can toggle' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        })
      );

    const res = await updateServerBoostCredit(SERVER_ID, true);
    expect(res).toEqual({ server_id: SERVER_ID, show_booster_credit: true });
    expect(apiSpy).toHaveBeenCalledWith(
      `/api/v1/servers/${SERVER_ID}/boost-credit`,
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ show_booster_credit: true }),
      })
    );

    await expect(updateServerBoostCredit(SERVER_ID, false)).rejects.toThrow(
      'Only payer can toggle'
    );
  });
});
