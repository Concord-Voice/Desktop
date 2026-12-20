import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import ServerBoostSection from '@/renderer/components/Servers/ServerBoostSection';
import * as serverBillingApi from '@/renderer/services/system/serverBillingApi';
import * as serverUpdateApi from '@/renderer/services/system/serverUpdateApi';
import { getWebSocketService } from '@/renderer/services/messaging/websocketService';
import type { ApiRequestContext } from '@/renderer/services/system/requestContext';
import type { Server } from '@/renderer/types/server';

let latestStepUpProps: {
  isOpen: boolean;
  purpose: string;
  send: (mfaCode: string | undefined, ctx: ApiRequestContext) => Promise<unknown>;
  onSuccess: () => void;
} | null = null;

vi.mock('@/renderer/components/Auth/DangerousActionStepUpDialog', () => ({
  default: (props: typeof latestStepUpProps & { isOpen: boolean }) => {
    latestStepUpProps = props.isOpen ? props : null;
    return props.isOpen ? <div data-testid="step-up-dialog" data-purpose={props.purpose} /> : null;
  },
}));

const baseServer: Server = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Afterburner Test Server',
  owner_id: '22222222-2222-4222-8222-222222222222',
  server_tier: 'groundspeed',
  allow_embedded_content: false,
  allow_role_subscription_management: false,
  allow_afterburner: true,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
};

describe('AfterburnerPoolPanel (via ServerBoostSection)', () => {
  let originalElectron: typeof globalThis.electron;

  beforeEach(() => {
    latestStepUpProps = null;
    vi.restoreAllMocks();
    originalElectron = globalThis.electron;
    globalThis.electron = {
      ...originalElectron,
      openBilling: vi.fn().mockResolvedValue({ result: 'success' }),
    } as typeof globalThis.electron;

    vi.spyOn(serverBillingApi, 'fetchServerBillingStatus').mockResolvedValue({
      server_id: baseServer.id,
      tier: 'groundspeed',
      allow_role_subscription_management: false,
      allow_afterburner: true,
      can_setup_subscription: true,
      subscription: null,
    });
    vi.spyOn(serverBillingApi, 'fetchServerPlans').mockResolvedValue({
      purchase_available: true,
      founders: { active: false },
      plans: [],
    });
  });

  afterEach(() => {
    globalThis.electron = originalElectron;
  });

  it('lets owner toggle Afterburner and start a pool (with step-up support)', async () => {
    const abSpy = vi.spyOn(serverBillingApi, 'fetchAfterburnerStatus').mockResolvedValue({
      server_id: baseServer.id,
      allow_afterburner: true,
      can_initiate: true,
      founders_pricing: false,
      min_pledge_net_cents: 500,
      tiers: { mach2: { target_net_cents: 1499 }, mach3: { target_net_cents: 3499 } },
      pool: null,
      my_pledge: null,
    });
    const updateSpy = vi
      .spyOn(serverUpdateApi, 'updateServer')
      .mockResolvedValueOnce({ kind: 'ok', server: { ...baseServer, allow_afterburner: false } });
    const createPoolSpy = vi
      .spyOn(serverBillingApi, 'createAfterburnerPool')
      .mockRejectedValueOnce(
        new serverBillingApi.ServerBillingApiError('MFA required', 403, 'mfa_required', true, {
          mfa_required: true,
        })
      )
      .mockResolvedValueOnce({
        pool_id: 'pool-1',
        server_id: baseServer.id,
        target_tier: 'mach3',
        target_net_cents: 3499,
        min_pledge_net_cents: 500,
        founders_pricing: false,
        state: 'pledging',
      });

    render(<ServerBoostSection server={baseServer} isOwner={true} />);
    await waitFor(() => expect(screen.getByTestId('afterburner-create-card')).toBeInTheDocument());

    fireEvent.click(screen.getByText('Mach 3 ($34.99)'));
    fireEvent.click(screen.getByText('Start Afterburner Pool'));
    await waitFor(() => expect(latestStepUpProps?.purpose).toBe('servers.afterburner_pool_create'));

    await expect(latestStepUpProps?.send('123456', {} as ApiRequestContext)).resolves.toEqual({
      kind: 'ok',
    });
    expect(createPoolSpy).toHaveBeenLastCalledWith(
      baseServer.id,
      'mach3',
      '123456',
      expect.anything()
    );
    await act(async () => {
      latestStepUpProps?.onSuccess();
    });

    fireEvent.click(screen.getByRole('checkbox', { name: 'Afterburner Crowd-Funded Boosts' }));
    await waitFor(() =>
      expect(updateSpy).toHaveBeenCalledWith(baseServer.id, {
        name: baseServer.name,
        allow_afterburner: false,
      })
    );
    expect(abSpy).toHaveBeenCalled();
  });

  it('shows pool progress, live gross charge preview, pledge checkout, withdraw, and cancel', async () => {
    const abSpy = vi
      .spyOn(serverBillingApi, 'fetchAfterburnerStatus')
      .mockResolvedValueOnce({
        server_id: baseServer.id,
        allow_afterburner: true,
        can_initiate: true,
        founders_pricing: false,
        min_pledge_net_cents: 500,
        tiers: { mach2: { target_net_cents: 1499 }, mach3: { target_net_cents: 3499 } },
        pool: {
          pool_id: 'pool-1',
          target_tier: 'mach2',
          target_net_cents: 1499,
          min_pledge_net_cents: 500,
          founders_pricing: false,
          state: 'pledging',
          funded_net_cents: 500,
          contributor_count: 1,
          dissolve_at_cycle_end: false,
        },
        my_pledge: null,
      })
      .mockResolvedValue({
        server_id: baseServer.id,
        allow_afterburner: true,
        can_initiate: true,
        founders_pricing: false,
        min_pledge_net_cents: 500,
        tiers: { mach2: { target_net_cents: 1499 }, mach3: { target_net_cents: 3499 } },
        pool: {
          pool_id: 'pool-1',
          target_tier: 'mach2',
          target_net_cents: 1499,
          min_pledge_net_cents: 500,
          founders_pricing: false,
          state: 'pledging',
          funded_net_cents: 1000,
          contributor_count: 2,
          dissolve_at_cycle_end: false,
        },
        my_pledge: {
          pledge_id: 'pledge-1',
          pledge_net_cents: 500,
          charge_gross_cents: 546,
          state: 'pledged',
          cancel_at_period_end: false,
        },
      });

    const pledgeSpy = vi.spyOn(serverBillingApi, 'createAfterburnerPledge').mockResolvedValue({
      pledge_id: 'pledge-1',
      pledge_net_cents: 500,
      charge_gross_cents: 546,
      url: 'https://pay.concordvoice.com/c/pay/cs_ab_1',
    });
    const withdrawSpy = vi.spyOn(serverBillingApi, 'withdrawAfterburnerPledge').mockResolvedValue();
    const cancelPoolSpy = vi.spyOn(serverBillingApi, 'cancelAfterburnerPool').mockResolvedValue();

    render(<ServerBoostSection server={baseServer} isOwner={true} />);
    await waitFor(() => expect(screen.getByTestId('afterburner-pool-card')).toBeInTheDocument());
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '33');

    fireEvent.click(screen.getByText('Min ($5.00)'));
    expect(screen.getByText(/Total charged incl\. Stripe fee: \$5\.46\/mo/)).toBeInTheDocument();

    fireEvent.click(screen.getByText('Pledge with Card'));
    await waitFor(() =>
      expect(pledgeSpy).toHaveBeenCalledWith(baseServer.id, 'pool-1', 500, expect.anything())
    );
    await waitFor(() => expect(screen.getByTestId('afterburner-my-pledge')).toBeInTheDocument());

    fireEvent.click(screen.getByText('Withdraw Pledge'));
    await waitFor(() =>
      expect(withdrawSpy).toHaveBeenCalledWith(baseServer.id, 'pool-1', expect.anything())
    );

    fireEvent.click(screen.getByText('Cancel Pool'));
    fireEvent.click(screen.getByText('Confirm'));
    await waitFor(() =>
      expect(cancelPoolSpy).toHaveBeenCalledWith(
        baseServer.id,
        'pool-1',
        undefined,
        expect.anything()
      )
    );
    expect(abSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('refreshes Afterburner status on afterburner_pool_updated WS events', async () => {
    const wsCallbacks = new Map<string, (msg: unknown) => void>();
    const ws = getWebSocketService();
    vi.spyOn(ws, 'on').mockImplementation(((event: string, cb: (msg: unknown) => void) => {
      wsCallbacks.set(event, cb);
      return () => wsCallbacks.delete(event);
    }) as typeof ws.on);

    const abSpy = vi.spyOn(serverBillingApi, 'fetchAfterburnerStatus').mockResolvedValue({
      server_id: baseServer.id,
      allow_afterburner: false,
      can_initiate: false,
      founders_pricing: false,
      min_pledge_net_cents: 500,
      tiers: { mach2: { target_net_cents: 1499 }, mach3: { target_net_cents: 3499 } },
      pool: null,
      my_pledge: null,
    });

    render(<ServerBoostSection server={baseServer} isOwner={false} />);
    await waitFor(() => expect(abSpy).toHaveBeenCalledTimes(1));

    await act(async () => {
      wsCallbacks.get('afterburner_pool_updated')?.({
        type: 'afterburner_pool_updated',
        data: {
          server_id: baseServer.id,
          pool_id: '33333333-3333-4333-8333-333333333333',
          state: 'active',
        },
      });
    });
    await waitFor(() => expect(abSpy).toHaveBeenCalledTimes(2));
  });
});
