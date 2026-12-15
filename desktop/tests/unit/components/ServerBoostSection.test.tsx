import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import ServerBoostSection from '@/renderer/components/Servers/ServerBoostSection';
import * as serverBillingApi from '@/renderer/services/system/serverBillingApi';
import type { Server } from '@/renderer/types/server';

const baseServer: Server = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Test Server',
  owner_id: '22222222-2222-4222-8222-222222222222',
  server_tier: 'groundspeed',
  allow_embedded_content: false,
  allow_role_subscription_management: false,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
};

describe('ServerBoostSection', () => {
  let originalElectron: typeof globalThis.electron;

  beforeEach(() => {
    vi.restoreAllMocks();
    originalElectron = globalThis.electron;
    globalThis.electron = {
      ...originalElectron,
      openBilling: vi.fn().mockResolvedValue({ result: 'success' }),
    } as typeof globalThis.electron;
  });

  afterEach(() => {
    globalThis.electron = originalElectron;
  });

  it('shows Founders-50 and 30-day trial only on Mach 1', async () => {
    vi.spyOn(serverBillingApi, 'fetchServerBillingStatus').mockResolvedValue({
      server_id: baseServer.id,
      tier: 'groundspeed',
      allow_role_subscription_management: false,
      can_setup_subscription: true,
      subscription: null,
    });
    vi.spyOn(serverBillingApi, 'fetchServerPlans').mockResolvedValue({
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
        {
          plan: 'mach2',
          interval: 'month',
          currency: 'usd',
          unit_amount: 1499,
          trial_days: 0,
        },
        {
          plan: 'mach3',
          interval: 'month',
          currency: 'usd',
          unit_amount: 3499,
          trial_days: 0,
        },
      ],
    });

    render(<ServerBoostSection server={baseServer} isOwner={true} />);

    await waitFor(() => {
      expect(screen.getByTestId('server-boost-plans')).toBeInTheDocument();
    });

    expect(screen.getByText(/Founders 50% off/i)).toBeInTheDocument();
    expect(screen.getByText(/30-day free trial/i)).toBeInTheDocument();
    expect(screen.getByText(/Mach 2 — \$14\.99\/month$/)).toBeInTheDocument();
    expect(screen.getByText(/Mach 3 — \$34\.99\/month$/)).toBeInTheDocument();
    expect(screen.getByText('Allow Role Subscription Management')).toBeInTheDocument();
  });

  it('hides Manage Billing for non-payer owner and hides delegation toggle for non-owners', async () => {
    vi.spyOn(serverBillingApi, 'fetchServerBillingStatus').mockResolvedValue({
      server_id: baseServer.id,
      tier: 'mach2',
      allow_role_subscription_management: true,
      can_setup_subscription: false,
      subscription: {
        tier: 'mach2',
        status: 'active',
        source: 'stripe',
        current_period_end: '2027-01-01T00:00:00Z',
        cancel_at_period_end: false,
        is_payer: false,
        can_open_portal: false,
        can_cancel_at_period_end: true,
      },
    });

    render(<ServerBoostSection server={baseServer} isOwner={false} />);

    await waitFor(() => {
      expect(screen.getByTestId('server-active-subscription')).toBeInTheDocument();
    });

    expect(screen.queryByText('Manage Billing')).not.toBeInTheDocument();
    expect(screen.getByText('Cancel at Period End')).toBeInTheDocument();
    expect(screen.queryByText('Allow Role Subscription Management')).not.toBeInTheDocument();
  });

  it('opens Checkout via openBilling and refreshes status on success', async () => {
    const fetchStatus = vi
      .spyOn(serverBillingApi, 'fetchServerBillingStatus')
      .mockResolvedValueOnce({
        server_id: baseServer.id,
        tier: 'groundspeed',
        allow_role_subscription_management: false,
        can_setup_subscription: true,
        subscription: null,
      })
      .mockResolvedValueOnce({
        server_id: baseServer.id,
        tier: 'mach1',
        allow_role_subscription_management: false,
        can_setup_subscription: false,
        subscription: {
          tier: 'mach1',
          status: 'trialing',
          source: 'stripe',
          current_period_end: '2027-01-01T00:00:00Z',
          cancel_at_period_end: false,
          is_payer: true,
          can_open_portal: true,
          can_cancel_at_period_end: true,
        },
      });
    vi.spyOn(serverBillingApi, 'fetchServerPlans').mockResolvedValue({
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
    });
    const checkoutSpy = vi
      .spyOn(serverBillingApi, 'createServerCheckoutSession')
      .mockResolvedValue({ url: 'https://pay.concordvoice.com/c/pay/cs_test_1' });

    render(<ServerBoostSection server={baseServer} isOwner={true} />);

    await waitFor(() => {
      expect(screen.getByText('Boost Mach 1')).toBeEnabled();
    });

    fireEvent.click(screen.getByText('Boost Mach 1'));

    await waitFor(() => {
      expect(checkoutSpy).toHaveBeenCalledWith(baseServer.id, 'mach1', 'month');
      expect(globalThis.electron?.openBilling).toHaveBeenCalledWith({
        kind: 'checkout',
        url: 'https://pay.concordvoice.com/c/pay/cs_test_1',
      });
      expect(fetchStatus).toHaveBeenCalledTimes(2);
    });
  });

  it('disables checkout and omits portal when openBilling launcher is unavailable', async () => {
    globalThis.electron = {} as typeof globalThis.electron;

    vi.spyOn(serverBillingApi, 'fetchServerBillingStatus').mockResolvedValue({
      server_id: baseServer.id,
      tier: 'groundspeed',
      allow_role_subscription_management: false,
      can_setup_subscription: true,
      subscription: null,
    });
    vi.spyOn(serverBillingApi, 'fetchServerPlans').mockResolvedValue({
      purchase_available: true,
      founders: { active: false, ends_at: '2027-05-01T00:00:00Z' },
      plans: [
        {
          plan: 'mach1',
          interval: 'month',
          currency: 'usd',
          unit_amount: 499,
          trial_days: 0,
        },
      ],
    });

    render(<ServerBoostSection server={baseServer} isOwner={true} />);

    await waitFor(() => {
      expect(screen.getByTestId('server-boost-plans')).toBeInTheDocument();
    });

    expect(
      screen.getByText('Billing launcher unavailable in this shell version.')
    ).toBeInTheDocument();
    expect(screen.getByText('Boost Mach 1')).toBeDisabled();
  });
});
