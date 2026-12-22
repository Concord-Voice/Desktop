import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import ServerBoostModal from '@/renderer/components/Servers/ServerBoostModal';
import { ModalProvider } from '@/renderer/components/ui/ModalContext';
import * as serverBillingApi from '@/renderer/services/system/serverBillingApi';
import { getWebSocketService } from '@/renderer/services/messaging/websocketService';
import { useChatStore } from '@/renderer/stores/chat/chatStore';
import { useSettingsOverlayStore } from '@/renderer/stores/ui/settingsOverlayStore';
import type { Server } from '@/renderer/types/server';
import type { ServerBoostSummaryResponse } from '@/renderer/services/system/serverBillingApi';

const baseServer: Server = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Test Server',
  owner_id: '22222222-2222-4222-8222-222222222222',
  server_tier: 'mach1',
  allow_embedded_content: false,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
};

function makeSummary(
  overrides: Partial<ServerBoostSummaryResponse> = {}
): ServerBoostSummaryResponse {
  return {
    server_id: baseServer.id,
    tier: 'mach1',
    source: 'stripe',
    status: 'active',
    current_period_end: '2027-01-01T00:00:00Z',
    cancel_at_period_end: false,
    show_booster_credit: false,
    booster: null,
    is_payer: false,
    can_toggle_credit: false,
    can_manage_boost: false,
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
    ...overrides,
  };
}

describe('ServerBoostModal', () => {
  let originalElectron: typeof globalThis.electron;

  beforeEach(() => {
    vi.restoreAllMocks();
    useChatStore.setState({ isConnected: true });
    originalElectron = globalThis.electron;
    globalThis.electron = {
      ...originalElectron,
      openBilling: vi.fn().mockResolvedValue({ result: 'success' }),
    } as typeof globalThis.electron;
  });

  afterEach(() => {
    globalThis.electron = originalElectron;
  });

  it('renders stripe boost with opted-in booster credit and inline toggle for payer', async () => {
    vi.spyOn(serverBillingApi, 'fetchServerBoostSummary').mockResolvedValue(
      makeSummary({
        source: 'stripe',
        show_booster_credit: true,
        booster: { display_name: 'Alice', avatar_url: null },
        is_payer: true,
        can_toggle_credit: true,
        can_manage_boost: true,
      })
    );
    const toggleSpy = vi
      .spyOn(serverBillingApi, 'updateServerBoostCredit')
      .mockResolvedValue({ server_id: baseServer.id, show_booster_credit: false });

    render(
      <ModalProvider>
        <ServerBoostModal isOpen server={baseServer} onClose={vi.fn()} />
      </ModalProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('boost-modal-attribution')).toBeInTheDocument();
    });
    expect(screen.getByText('Alice')).toBeInTheDocument();

    const toggle = screen.getByRole('checkbox', { name: 'Show my name as server booster' });
    expect(toggle).toBeChecked();
    fireEvent.click(toggle);

    await waitFor(() => {
      expect(toggleSpy).toHaveBeenCalledWith(baseServer.id, false, expect.anything());
    });
  });

  it('renders bundle_slot, code, and unboosted states accurately', async () => {
    const fetchSpy = vi
      .spyOn(serverBillingApi, 'fetchServerBoostSummary')
      .mockResolvedValueOnce(
        makeSummary({
          source: 'bundle_slot',
          booster: null,
          can_toggle_credit: false,
        })
      )
      .mockResolvedValueOnce(
        makeSummary({
          source: 'code',
          tier: 'mach2',
          can_toggle_credit: false,
        })
      )
      .mockResolvedValueOnce(
        makeSummary({
          source: 'none',
          tier: 'groundspeed',
          status: null,
          current_period_end: null,
        })
      );

    const { rerender } = render(
      <ModalProvider>
        <ServerBoostModal isOpen server={baseServer} onClose={vi.fn()} />
      </ModalProvider>
    );
    await waitFor(() => {
      expect(screen.getByText(/Included with a member's bundle plan/)).toBeInTheDocument();
    });
    expect(screen.getByText('Boosted by a server member')).toBeInTheDocument();

    rerender(
      <ModalProvider>
        <ServerBoostModal isOpen={false} server={baseServer} onClose={vi.fn()} />
      </ModalProvider>
    );
    rerender(
      <ModalProvider>
        <ServerBoostModal isOpen server={baseServer} onClose={vi.fn()} />
      </ModalProvider>
    );
    await waitFor(() => {
      expect(screen.getByText(/Promotional boost/)).toBeInTheDocument();
    });
    expect(screen.queryByTestId('boost-modal-attribution')).not.toBeInTheDocument();

    rerender(
      <ModalProvider>
        <ServerBoostModal isOpen={false} server={baseServer} onClose={vi.fn()} />
      </ModalProvider>
    );
    rerender(
      <ModalProvider>
        <ServerBoostModal isOpen server={baseServer} onClose={vi.fn()} />
      </ModalProvider>
    );
    await waitFor(() => {
      expect(screen.getByTestId('boost-modal-unboosted')).toBeInTheDocument();
    });
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it('renders Afterburner pool, supports inline pledge, and refreshes on server_boost_updated', async () => {
    const pool = {
      pool_id: '33333333-3333-4333-8333-333333333333',
      target_tier: 'mach2' as const,
      target_net_cents: 749,
      min_pledge_net_cents: 100,
      founders_pricing: true,
      state: 'pledging' as const,
      funded_net_cents: 300,
      contributor_count: 2,
      dissolve_at_cycle_end: false,
      current_cycle_start: null,
      current_cycle_end: null,
      dissolve_reason: null,
    };

    const fetchSpy = vi
      .spyOn(serverBillingApi, 'fetchServerBoostSummary')
      .mockResolvedValueOnce(
        makeSummary({
          tier: 'groundspeed',
          source: 'none',
          status: null,
          current_period_end: null,
          afterburner_pool: pool,
          my_pledge: null,
        })
      )
      .mockResolvedValueOnce(
        makeSummary({
          tier: 'groundspeed',
          source: 'none',
          status: null,
          current_period_end: null,
          afterburner_pool: { ...pool, funded_net_cents: 500, contributor_count: 3 },
          my_pledge: {
            pledge_id: '44444444-4444-4444-8444-444444444444',
            pledge_net_cents: 200,
            charge_gross_cents: 237,
            state: 'pledged',
            cancel_at_period_end: false,
          },
        })
      );

    const pledgeSpy = vi.spyOn(serverBillingApi, 'createAfterburnerPledge').mockResolvedValue({
      pledge_id: '44444444-4444-4444-8444-444444444444',
      pledge_net_cents: 100,
      charge_gross_cents: 134,
      url: 'https://checkout.stripe.com/c/pay/test',
    });

    const ws = getWebSocketService();
    const handlers: Array<(msg: { type: string; data: { server_id: string } }) => void> = [];
    const origOn = ws.on.bind(ws);
    vi.spyOn(ws, 'on').mockImplementation(((event: string, cb: (...args: unknown[]) => void) => {
      if (event === 'server_boost_updated') {
        handlers.push(cb as (msg: { type: string; data: { server_id: string } }) => void);
      }
      return origOn(event as never, cb as never);
    }) as typeof ws.on);

    render(
      <ModalProvider>
        <ServerBoostModal isOpen server={baseServer} onClose={vi.fn()} />
      </ModalProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('boost-modal-afterburner')).toBeInTheDocument();
    });
    expect(screen.getByText(/2 contributors/)).toBeInTheDocument();

    fireEvent.click(screen.getByText('Pledge with Card'));
    await waitFor(() => {
      expect(pledgeSpy).toHaveBeenCalledWith(baseServer.id, pool.pool_id, 100, expect.anything());
    });
    await waitFor(() => {
      expect(screen.getByTestId('boost-modal-my-pledge')).toBeInTheDocument();
    });

    expect(handlers.length).toBeGreaterThanOrEqual(1);
    const callsBeforeWs = fetchSpy.mock.calls.length;
    await act(async () => {
      handlers[0]({
        type: 'server_boost_updated',
        data: { server_id: baseServer.id },
      });
    });
    await waitFor(() => {
      expect(fetchSpy.mock.calls.length).toBeGreaterThan(callsBeforeWs);
    });
  });

  it('shows offline refresh cue when WebSocket is disconnected and closes modal before opening Server Settings', async () => {
    useChatStore.setState({ isConnected: false });
    vi.spyOn(serverBillingApi, 'fetchServerBoostSummary').mockResolvedValue(
      makeSummary({ can_manage_boost: true })
    );

    const callOrder: string[] = [];
    const onClose = vi.fn(() => {
      callOrder.push('close');
    });
    const openSettingsSpy = vi
      .spyOn(useSettingsOverlayStore.getState(), 'openSettings')
      .mockImplementation(() => {
        callOrder.push('openSettings');
      });

    render(
      <ModalProvider>
        <ServerBoostModal isOpen server={baseServer} onClose={onClose} />
      </ModalProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('boost-modal-manage-settings')).toBeInTheDocument();
    });
    expect(screen.getByText('Live updates paused while offline.')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('boost-modal-manage-settings'));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(openSettingsSpy).toHaveBeenCalledWith('server', {
      serverId: baseServer.id,
      section: 'boost',
    });
    expect(callOrder).toEqual(['close', 'openSettings']);
  });

  it('handles pledge validation, withdraw, preset buttons, and error states cleanly', async () => {
    const pool = {
      pool_id: '33333333-3333-4333-8333-333333333333',
      target_tier: 'mach2' as const,
      target_net_cents: 749,
      min_pledge_net_cents: 100,
      founders_pricing: true,
      state: 'pledging' as const,
      funded_net_cents: 300,
      contributor_count: 2,
      dissolve_at_cycle_end: false,
      current_cycle_start: null,
      current_cycle_end: null,
      dissolve_reason: null,
    };

    const fetchSpy = vi
      .spyOn(serverBillingApi, 'fetchServerBoostSummary')
      .mockRejectedValueOnce(new Error('Network offline'))
      .mockResolvedValueOnce(
        makeSummary({
          source: 'afterburner',
          tier: 'mach2',
          afterburner_pool: pool,
          my_pledge: null,
        })
      )
      .mockResolvedValueOnce(
        makeSummary({
          source: 'afterburner',
          tier: 'mach2',
          afterburner_pool: pool,
          my_pledge: {
            pledge_id: '44444444-4444-4444-8444-444444444444',
            pledge_net_cents: 200,
            charge_gross_cents: 237,
            state: 'pledged',
            cancel_at_period_end: false,
          },
        })
      );

    useChatStore.setState({ isConnected: false });

    render(
      <ModalProvider>
        <ServerBoostModal isOpen server={baseServer} onClose={vi.fn()} />
      </ModalProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Network offline')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Refresh'));
    await waitFor(() => {
      expect(screen.getByTestId('boost-modal-pledge-form')).toBeInTheDocument();
    });

    const input = screen.getByLabelText('Monthly Pledge (USD)');
    fireEvent.change(input, { target: { value: '0.50' } });
    fireEvent.click(screen.getByText('Pledge with Card'));
    await waitFor(() => {
      expect(screen.getByText(/Enter an amount between/)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText(/Remaining/));
    expect((input as HTMLInputElement).value).toBe('4.49');
    fireEvent.click(screen.getByText(/Min \(/));
    expect((input as HTMLInputElement).value).toBe('1.00');

    const withdrawSpy = vi
      .spyOn(serverBillingApi, 'withdrawAfterburnerPledge')
      .mockResolvedValueOnce();

    // Trigger refresh to load my_pledge row
    fireEvent.click(screen.getByText('Refresh'));
    await waitFor(() => {
      expect(screen.getByText('Withdraw Pledge')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText('Withdraw Pledge'));
    await waitFor(() => {
      expect(withdrawSpy).toHaveBeenCalledWith(baseServer.id, pool.pool_id, expect.anything());
    });
    expect(fetchSpy).toHaveBeenCalledTimes(4);
  });
});
