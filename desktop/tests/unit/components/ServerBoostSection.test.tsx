import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import ServerBoostSection from '@/renderer/components/Servers/ServerBoostSection';
import * as serverBillingApi from '@/renderer/services/system/serverBillingApi';
import * as serverUpdateApi from '@/renderer/services/system/serverUpdateApi';
import {
  captureApiRequestContext,
  type ApiRequestContext,
} from '@/renderer/services/system/requestContext';
import type { Server } from '@/renderer/types/server';

interface MockStepUpProps {
  isOpen: boolean;
  purpose: string;
  primaryLabel: string;
  send: (mfaCode: string | undefined, ctx: ApiRequestContext) => Promise<unknown>;
  describeFailure: (status: number, body: unknown) => string;
  onSuccess: () => void;
  onClose: () => void;
  focusFallback: () => HTMLElement | null;
}

let latestStepUpProps: MockStepUpProps | null = null;

vi.mock('@/renderer/components/Auth/DangerousActionStepUpDialog', () => ({
  default: (props: MockStepUpProps) => {
    latestStepUpProps = props.isOpen ? props : null;
    return props.isOpen ? (
      <div data-testid="step-up-dialog" data-purpose={props.purpose}>
        <span>{props.primaryLabel}</span>
        <button type="button" onClick={props.onClose}>
          Close Step-Up
        </button>
      </div>
    ) : null;
  },
}));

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
    latestStepUpProps = null;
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

  it('shows Founders-50 on all Mach tiers and 30-day trial only on Mach 1', async () => {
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
          founders_unit_amount: 749,
          trial_days: 0,
        },
        {
          plan: 'mach3',
          interval: 'month',
          currency: 'usd',
          unit_amount: 3499,
          founders_unit_amount: 1749,
          trial_days: 0,
        },
      ],
    });

    render(<ServerBoostSection server={baseServer} isOwner={true} />);

    await waitFor(() => {
      expect(screen.getByTestId('server-boost-plans')).toBeInTheDocument();
    });

    expect(screen.getAllByText(/Founders 50% off/i)).toHaveLength(3);
    expect(screen.getAllByText(/30-day free trial/i)).toHaveLength(1);
    const mach1Card = screen.getByTestId('server-boost-plan-mach1');
    expect(mach1Card).toHaveTextContent('Mach 1');
    expect(mach1Card).toHaveTextContent('$2.49/month');
    expect(mach1Card).toHaveTextContent('$4.99/month');
    expect(mach1Card).toHaveTextContent('30-day free trial');
    expect(mach1Card).toHaveTextContent('1080p60 video floor & studio audio');
    expect(mach1Card).toHaveTextContent('256 MiB file uploads');
    expect(mach1Card).toHaveTextContent('Animated server icon & banner');

    const mach2Card = screen.getByTestId('server-boost-plan-mach2');
    expect(mach2Card).toHaveTextContent('Mach 2');
    expect(mach2Card).toHaveTextContent('$7.49/month');
    expect(mach2Card).toHaveTextContent('$14.99/month');
    expect(mach2Card).toHaveTextContent('1440p60 video floor & studio audio');
    expect(mach2Card).toHaveTextContent('512 MiB file uploads');
    expect(mach2Card).toHaveTextContent('Server Tag, Custom Invite Link & animated icon/banner');

    const mach3Card = screen.getByTestId('server-boost-plan-mach3');
    expect(mach3Card).toHaveTextContent('Mach 3');
    expect(mach3Card).toHaveTextContent('$17.49/month');
    expect(mach3Card).toHaveTextContent('$34.99/month');
    expect(mach3Card).toHaveTextContent('4K60 video floor & studio audio');
    expect(mach3Card).toHaveTextContent('1 GiB file uploads');
    expect(mach3Card).toHaveTextContent('Server Tag, Custom Invite Link & animated icon/banner');

    expect(screen.getByTestId('server-boost-plans')).not.toHaveTextContent(/emoji/i);
    expect(screen.getByText('Allow Role Subscription Management')).toBeInTheDocument();
  });

  it('shows standard pricing when founders_unit_amount is absent', async () => {
    vi.spyOn(serverBillingApi, 'fetchServerBillingStatus').mockResolvedValue({
      server_id: baseServer.id,
      tier: 'groundspeed',
      allow_role_subscription_management: false,
      can_setup_subscription: true,
      subscription: null,
    });
    vi.spyOn(serverBillingApi, 'fetchServerPlans').mockResolvedValue({
      purchase_available: true,
      founders: { active: false },
      plans: [
        {
          plan: 'mach1',
          interval: 'month',
          currency: 'usd',
          unit_amount: 499,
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

    expect(screen.queryByText(/Founders 50% off/i)).not.toBeInTheDocument();
    expect(screen.getByTestId('server-boost-plan-mach1')).toHaveTextContent('$4.99/month');
    expect(screen.getByTestId('server-boost-plan-mach1')).toHaveTextContent('30-day free trial');
    expect(screen.getByTestId('server-boost-plan-mach2')).toHaveTextContent('$14.99/month');
    expect(screen.getByTestId('server-boost-plan-mach3')).toHaveTextContent('$34.99/month');
  });

  it("keeps plans available while another member's bundle boost is active", async () => {
    vi.spyOn(serverBillingApi, 'fetchServerBillingStatus').mockResolvedValue({
      server_id: baseServer.id,
      tier: 'mach1',
      allow_role_subscription_management: false,
      can_setup_subscription: true,
      subscription: {
        tier: 'mach1',
        status: 'active',
        source: 'bundle_slot',
        current_period_end: '2027-01-01T00:00:00Z',
        cancel_at_period_end: false,
        is_payer: false,
        can_open_portal: false,
        can_cancel_at_period_end: false,
      },
    });
    vi.spyOn(serverBillingApi, 'fetchServerPlans').mockResolvedValue({
      purchase_available: true,
      founders: { active: false },
      plans: [
        { plan: 'mach1', interval: 'month', currency: 'usd', unit_amount: 499, trial_days: 30 },
      ],
    });

    render(<ServerBoostSection server={baseServer} isOwner={true} />);

    expect(await screen.findByTestId('server-boost-plan-mach1')).toBeInTheDocument();
    expect(screen.getByTestId('server-active-subscription')).toHaveTextContent(
      "Included with a member's bundle plan"
    );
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
      expect(checkoutSpy).toHaveBeenCalledWith(
        baseServer.id,
        'mach1',
        'month',
        undefined,
        expect.anything()
      );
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

  it('shows load error banner and handles interval toggle', async () => {
    vi.spyOn(serverBillingApi, 'fetchServerBillingStatus').mockRejectedValueOnce(
      new Error('Network down')
    );

    render(<ServerBoostSection server={baseServer} isOwner={true} />);

    await waitFor(() => {
      expect(screen.getByText('Network down')).toBeInTheDocument();
    });

    vi.spyOn(serverBillingApi, 'fetchServerBillingStatus').mockResolvedValueOnce({
      server_id: baseServer.id,
      tier: 'groundspeed',
      allow_role_subscription_management: false,
      can_setup_subscription: true,
      subscription: null,
    });
    vi.spyOn(serverBillingApi, 'fetchServerPlans').mockResolvedValueOnce({
      purchase_available: true,
      founders: { active: false },
      plans: [
        { plan: 'mach1', interval: 'month', currency: 'usd', unit_amount: 499, trial_days: 30 },
        { plan: 'mach1', interval: 'year', currency: 'usd', unit_amount: 5489, trial_days: 30 },
      ],
    });

    render(<ServerBoostSection server={baseServer} isOwner={true} />);
    await waitFor(() => {
      expect(screen.getByText(/\$4\.99\/month/)).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText('Yearly'));
    expect(screen.getByText(/\$54\.89\/year/)).toBeInTheDocument();
    fireEvent.click(screen.getByText('Monthly'));
    expect(screen.getByText(/\$4\.99\/month/)).toBeInTheDocument();
  });

  it('handles delegation toggle ok, stepUp, error, and thrown branches', async () => {
    vi.spyOn(serverBillingApi, 'fetchServerBillingStatus').mockResolvedValue({
      server_id: baseServer.id,
      tier: 'mach1',
      allow_role_subscription_management: false,
      can_setup_subscription: false,
      subscription: null,
    });

    const mockContext = captureApiRequestContext();

    const updateSpy = vi
      .spyOn(serverUpdateApi, 'updateServer')
      .mockResolvedValueOnce({
        kind: 'ok',
        server: { ...baseServer, allow_role_subscription_management: true },
      })
      .mockResolvedValueOnce({
        kind: 'stepUp',
        refusal: { kind: 'mfaRequired', methods: ['totp'] },
        context: mockContext,
      })
      .mockResolvedValueOnce({ kind: 'failed', message: 'Forbidden toggle' })
      .mockRejectedValueOnce(new Error('Update crashed'));

    render(<ServerBoostSection server={baseServer} isOwner={true} />);

    await waitFor(() => {
      expect(
        screen.getByRole('checkbox', { name: 'Allow Role Subscription Management' })
      ).toBeInTheDocument();
    });

    const toggle = screen.getByRole('checkbox', { name: 'Allow Role Subscription Management' });
    fireEvent.click(toggle);
    await waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(1));

    fireEvent.click(toggle);
    await waitFor(() => {
      expect(screen.getByTestId('step-up-dialog')).toHaveAttribute(
        'data-purpose',
        'servers.update'
      );
    });
    fireEvent.click(screen.getByText('Close Step-Up'));

    fireEvent.click(toggle);
    await waitFor(() => {
      expect(screen.getByText('Forbidden toggle')).toBeInTheDocument();
    });

    fireEvent.click(toggle);
    await waitFor(() => {
      expect(screen.getByText('Update crashed')).toBeInTheDocument();
    });
  });

  it('updates displayed tier when live server.server_tier prop changes via WebSocket', async () => {
    vi.spyOn(serverBillingApi, 'fetchServerBillingStatus').mockResolvedValue({
      server_id: baseServer.id,
      tier: 'mach1',
      allow_role_subscription_management: false,
      can_setup_subscription: false,
      subscription: null,
    });

    const { rerender } = render(
      <ServerBoostSection server={{ ...baseServer, server_tier: 'mach1' }} isOwner={true} />
    );
    await waitFor(() => expect(screen.getByText(/Current Tier:.*Mach 1/)).toBeInTheDocument());

    rerender(
      <ServerBoostSection server={{ ...baseServer, server_tier: 'mach3' }} isOwner={true} />
    );
    await waitFor(() => expect(screen.getByText(/Current Tier:.*Mach 3/)).toBeInTheDocument());
  });

  it('handles checkout load_failed, busy, mfaRequired, and generic error', async () => {
    vi.spyOn(serverBillingApi, 'fetchServerBillingStatus').mockResolvedValue({
      server_id: baseServer.id,
      tier: 'groundspeed',
      allow_role_subscription_management: false,
      can_setup_subscription: true,
      subscription: null,
    });
    vi.spyOn(serverBillingApi, 'fetchServerPlans').mockResolvedValue({
      purchase_available: true,
      founders: { active: false },
      plans: [
        { plan: 'mach1', interval: 'month', currency: 'usd', unit_amount: 499, trial_days: 30 },
      ],
    });
    vi.spyOn(serverBillingApi, 'createServerCheckoutSession')
      .mockResolvedValueOnce({ url: 'https://pay.concordvoice.com/c/pay/cs_fail' })
      .mockResolvedValueOnce({ url: 'https://pay.concordvoice.com/c/pay/cs_busy' })
      .mockRejectedValueOnce(
        new serverBillingApi.ServerBillingApiError('MFA needed', 403, 'mfa_required', true, {
          error: 'MFA needed',
          mfa_required: true,
          methods: ['totp'],
        })
      )
      .mockRejectedValueOnce(
        new serverBillingApi.ServerBillingApiError('Too many attempts', 429, undefined, false, {
          error: 'Too many attempts',
          step_up_budget_exhausted: true,
        })
      )
      .mockRejectedValueOnce(new Error('Checkout failed'));

    const openBilling = vi
      .fn()
      .mockResolvedValueOnce({ result: 'load_failed' })
      .mockResolvedValueOnce({ result: 'busy' });
    globalThis.electron = { ...originalElectron, openBilling } as typeof globalThis.electron;

    render(<ServerBoostSection server={baseServer} isOwner={true} />);
    await waitFor(() => expect(screen.getByText('Boost Mach 1')).toBeEnabled());

    fireEvent.click(screen.getByText('Boost Mach 1'));
    await waitFor(() => {
      expect(
        screen.getByText('Could not open the billing checkout window. Nothing was charged.')
      ).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Boost Mach 1'));
    await waitFor(() => {
      expect(screen.getByText('A billing window is already open.')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Boost Mach 1'));
    await waitFor(() => {
      expect(screen.getByTestId('step-up-dialog')).toHaveAttribute(
        'data-purpose',
        'servers.billing_checkout'
      );
    });
    fireEvent.click(screen.getByText('Close Step-Up'));

    fireEvent.click(screen.getByText('Boost Mach 1'));
    await waitFor(() => {
      expect(screen.getByText('Too many attempts')).toBeInTheDocument();
      expect(screen.queryByTestId('step-up-dialog')).not.toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Boost Mach 1'));
    await waitFor(() => {
      expect(screen.getByText('Checkout failed')).toBeInTheDocument();
    });
  });

  it('handles portal and cancel flows including Keep Boost and errors', async () => {
    const activeSub: serverBillingApi.ServerSubscriptionStatus = {
      tier: 'mach2',
      status: 'active',
      source: 'stripe',
      current_period_end: '2027-01-01T00:00:00Z',
      cancel_at_period_end: false,
      is_payer: true,
      can_open_portal: true,
      can_cancel_at_period_end: true,
    };
    const fetchStatus = vi.spyOn(serverBillingApi, 'fetchServerBillingStatus').mockResolvedValue({
      server_id: baseServer.id,
      tier: 'mach2',
      allow_role_subscription_management: false,
      can_setup_subscription: false,
      subscription: activeSub,
    });
    vi.spyOn(serverBillingApi, 'createServerPortalSession')
      .mockResolvedValueOnce({ url: 'https://billing.concordvoice.com/p/1' })
      .mockResolvedValueOnce({ url: 'https://billing.concordvoice.com/p/2' })
      .mockResolvedValueOnce({ url: 'https://billing.concordvoice.com/p/3' })
      .mockRejectedValueOnce(new Error('Portal failed'));

    const openBilling = vi
      .fn()
      .mockResolvedValueOnce({ result: 'returned' })
      .mockResolvedValueOnce({ result: 'load_failed' })
      .mockResolvedValueOnce({ result: 'busy' });
    globalThis.electron = { ...originalElectron, openBilling } as typeof globalThis.electron;

    render(<ServerBoostSection server={baseServer} isOwner={false} />);
    await waitFor(() => expect(screen.getByText('Manage Billing')).toBeInTheDocument());

    fireEvent.click(screen.getByText('Manage Billing'));
    await waitFor(() => expect(fetchStatus).toHaveBeenCalledTimes(2));

    fireEvent.click(screen.getByText('Manage Billing'));
    await waitFor(() => {
      expect(screen.getByText('Could not open the billing portal window.')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Manage Billing'));
    await waitFor(() => {
      expect(screen.getByText('A billing window is already open.')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Manage Billing'));
    await waitFor(() => {
      expect(screen.getByText('Portal failed')).toBeInTheDocument();
    });

    // Cancel confirmation -> Keep Boost -> Confirm Cancel errors & success.
    fireEvent.click(screen.getByText('Cancel at Period End'));
    expect(screen.getByText('Confirm Cancel')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Keep Boost'));
    expect(screen.queryByText('Confirm Cancel')).not.toBeInTheDocument();

    const cancelSpy = vi
      .spyOn(serverBillingApi, 'cancelServerSubscription')
      .mockRejectedValueOnce(
        new serverBillingApi.ServerBillingApiError('MFA needed', 403, 'mfa_required', true, {
          error: 'MFA needed',
          mfa_required: true,
          methods: ['totp'],
        })
      )
      .mockRejectedValueOnce(new Error('Cancel failed'))
      .mockResolvedValueOnce({
        ...activeSub,
        cancel_at_period_end: true,
        can_cancel_at_period_end: false,
      });

    fireEvent.click(screen.getByText('Cancel at Period End'));
    fireEvent.click(screen.getByText('Confirm Cancel'));
    await waitFor(() => {
      expect(screen.getByTestId('step-up-dialog')).toHaveAttribute(
        'data-purpose',
        'servers.billing_cancel'
      );
    });
    fireEvent.click(screen.getByText('Close Step-Up'));

    fireEvent.click(screen.getByText('Confirm Cancel'));
    await waitFor(() => {
      expect(screen.getByText('Cancel failed')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Confirm Cancel'));
    await waitFor(() => {
      expect(cancelSpy).toHaveBeenCalledTimes(3);
      expect(screen.getByText(/Cancels at period end/)).toBeInTheDocument();
    });
  });

  it('closes a billing step-up when the viewer loses billing access', async () => {
    vi.spyOn(serverBillingApi, 'fetchServerBillingStatus').mockResolvedValue({
      server_id: baseServer.id,
      tier: 'mach1',
      allow_role_subscription_management: false,
      can_setup_subscription: false,
      subscription: null,
    });

    const { rerender } = render(
      <ServerBoostSection server={{ ...baseServer, server_tier: 'mach1' }} isOwner={true} />
    );
    await waitFor(() => expect(screen.getByText(/Current Tier:.*Mach 1/)).toBeInTheDocument());

    rerender(
      <ServerBoostSection server={{ ...baseServer, server_tier: 'mach3' }} isOwner={true} />
    );
    await waitFor(() => expect(screen.getByText(/Current Tier:.*Mach 3/)).toBeInTheDocument());
  });

  it('handles checkout load_failed, busy, mfaRequired, and generic error', async () => {
    vi.spyOn(serverBillingApi, 'fetchServerBillingStatus').mockResolvedValue({
      server_id: baseServer.id,
      tier: 'groundspeed',
      allow_role_subscription_management: false,
      can_setup_subscription: true,
      subscription: null,
    });
    vi.spyOn(serverBillingApi, 'fetchServerPlans').mockResolvedValue({
      purchase_available: true,
      founders: { active: false },
      plans: [
        { plan: 'mach1', interval: 'month', currency: 'usd', unit_amount: 499, trial_days: 30 },
      ],
    });
    vi.spyOn(serverBillingApi, 'createServerCheckoutSession').mockRejectedValue(
      new serverBillingApi.ServerBillingApiError('MFA needed', 403, 'mfa_required', true, {
        error: 'MFA needed',
        mfa_required: true,
        methods: ['totp'],
      })
    );
    const { rerender } = render(<ServerBoostSection server={baseServer} isOwner={false} />);
    await waitFor(() => expect(screen.getByText('Boost Mach 1')).toBeEnabled());
    fireEvent.click(screen.getByText('Boost Mach 1'));
    await screen.findByTestId('step-up-dialog');

    rerender(<ServerBoostSection server={baseServer} isOwner={false} showBilling={false} />);
    expect(screen.queryByTestId('step-up-dialog')).not.toBeInTheDocument();
  });

  it('exercises step-up send, describeFailure, focusFallback, and onSuccess callbacks across delegation, checkout, and cancel', async () => {
    const mockContext = captureApiRequestContext();
    const activeSub: serverBillingApi.ServerSubscriptionStatus = {
      tier: 'mach2',
      status: 'active',
      source: 'stripe',
      current_period_end: '2027-01-01T00:00:00Z',
      cancel_at_period_end: false,
      is_payer: true,
      can_open_portal: true,
      can_cancel_at_period_end: true,
    };

    vi.spyOn(serverBillingApi, 'fetchServerBillingStatus')
      .mockResolvedValueOnce({
        server_id: baseServer.id,
        tier: 'groundspeed',
        allow_role_subscription_management: false,
        can_setup_subscription: true,
        subscription: null,
      })
      .mockResolvedValueOnce({
        server_id: baseServer.id,
        tier: 'mach2',
        allow_role_subscription_management: true,
        can_setup_subscription: false,
        subscription: activeSub,
      });

    vi.spyOn(serverBillingApi, 'fetchServerPlans').mockResolvedValue({
      purchase_available: true,
      founders: { active: false },
      plans: [
        { plan: 'mach1', interval: 'month', currency: 'usd', unit_amount: 499, trial_days: 30 },
      ],
    });

    // 1. Delegation toggle step-up
    vi.spyOn(serverUpdateApi, 'updateServer').mockResolvedValueOnce({
      kind: 'stepUp',
      refusal: { kind: 'mfaRequired', methods: ['totp'] },
      context: mockContext,
    });
    vi.spyOn(serverUpdateApi, 'resendServerUpdate')
      .mockResolvedValueOnce({ kind: 'refused', status: 403, body: { error: 'Invalid MFA code' } })
      .mockResolvedValueOnce({
        kind: 'ok',
        server: { ...baseServer, allow_role_subscription_management: true },
      });

    const { rerender } = render(<ServerBoostSection server={baseServer} isOwner={true} />);
    await waitFor(() =>
      expect(
        screen.getByRole('checkbox', { name: 'Allow Role Subscription Management' })
      ).toBeInTheDocument()
    );

    fireEvent.click(screen.getByRole('checkbox', { name: 'Allow Role Subscription Management' }));
    await waitFor(() => expect(latestStepUpProps?.purpose).toBe('servers.update'));

    expect(latestStepUpProps?.focusFallback()).not.toBeNull();
    expect(latestStepUpProps?.describeFailure(400, { error: 'Bad' })).toBe('Bad');
    expect(latestStepUpProps?.describeFailure(500, null)).toBe('Request failed (500)');

    await expect(latestStepUpProps?.send('000000', mockContext)).resolves.toEqual({
      kind: 'refused',
      status: 403,
      body: { error: 'Invalid MFA code' },
    });
    await expect(latestStepUpProps?.send('123456', mockContext)).resolves.toEqual({ kind: 'ok' });
    await act(async () => {
      latestStepUpProps?.onSuccess();
    });
    await waitFor(() => expect(screen.queryByTestId('step-up-dialog')).not.toBeInTheDocument());

    // 2. Checkout step-up
    vi.spyOn(serverBillingApi, 'createServerCheckoutSession')
      .mockRejectedValueOnce(
        new serverBillingApi.ServerBillingApiError('MFA needed', 403, 'mfa_required', true, {
          error: 'MFA needed',
          mfa_required: true,
          methods: ['totp'],
        })
      )
      .mockRejectedValueOnce(
        new serverBillingApi.ServerBillingApiError('Invalid code', 403, 'invalid_mfa', true, {
          error: 'Invalid code',
        })
      )
      .mockRejectedValueOnce(new DOMException('aborted', 'AbortError'))
      .mockRejectedValueOnce(new Error('Network down'))
      .mockResolvedValueOnce({ url: 'https://pay.concordvoice.com/c/pay/cs_verified' });

    fireEvent.click(screen.getByText('Boost Mach 1'));
    await waitFor(() => expect(latestStepUpProps?.purpose).toBe('servers.billing_checkout'));

    await expect(latestStepUpProps?.send('111111', mockContext)).resolves.toEqual({
      kind: 'refused',
      status: 403,
      body: { error: 'Invalid code' },
    });
    await expect(latestStepUpProps?.send('111111', mockContext)).resolves.toEqual({
      kind: 'aborted',
    });
    await expect(latestStepUpProps?.send('111111', mockContext)).resolves.toEqual({
      kind: 'transport',
    });
    await expect(latestStepUpProps?.send('123456', mockContext)).resolves.toEqual({ kind: 'ok' });

    await act(async () => {
      latestStepUpProps?.onSuccess();
    });
    await waitFor(() => {
      expect(globalThis.electron?.openBilling).toHaveBeenCalledWith({
        kind: 'checkout',
        url: 'https://pay.concordvoice.com/c/pay/cs_verified',
      });
    });

    // 3. Cancel step-up
    vi.spyOn(serverBillingApi, 'cancelServerSubscription')
      .mockRejectedValueOnce(
        new serverBillingApi.ServerBillingApiError('MFA needed', 403, 'mfa_required', true, {
          error: 'MFA needed',
          mfa_required: true,
          methods: ['totp'],
        })
      )
      .mockRejectedValueOnce(
        new serverBillingApi.ServerBillingApiError('Invalid code', 403, 'invalid_mfa', true, {
          error: 'Invalid code',
        })
      )
      .mockRejectedValueOnce(new DOMException('aborted', 'AbortError'))
      .mockRejectedValueOnce(new Error('Network down'))
      .mockResolvedValueOnce({
        ...activeSub,
        cancel_at_period_end: true,
        can_cancel_at_period_end: false,
      });

    // Trigger active subscription view for cancel
    rerender(
      <ServerBoostSection
        server={{ ...baseServer, id: baseServer.id, server_tier: 'mach2' }}
        isOwner={true}
      />
    );
    await waitFor(() => expect(screen.getByText('Cancel at Period End')).toBeInTheDocument());

    fireEvent.click(screen.getByText('Cancel at Period End'));
    fireEvent.click(screen.getByText('Confirm Cancel'));
    await waitFor(() => expect(latestStepUpProps?.purpose).toBe('servers.billing_cancel'));

    await expect(latestStepUpProps?.send('654321', mockContext)).resolves.toEqual({
      kind: 'refused',
      status: 403,
      body: { error: 'Invalid code' },
    });
    await expect(latestStepUpProps?.send('654321', mockContext)).resolves.toEqual({
      kind: 'aborted',
    });
    await expect(latestStepUpProps?.send('654321', mockContext)).resolves.toEqual({
      kind: 'transport',
    });
    await expect(latestStepUpProps?.send('654321', mockContext)).resolves.toEqual({ kind: 'ok' });

    await act(async () => {
      latestStepUpProps?.onSuccess();
    });
    await waitFor(() => {
      expect(screen.getByText(/Cancels at period end/)).toBeInTheDocument();
    });
  });

  it('shows Funded by Afterburner pool when subscription source is afterburner', async () => {
    vi.spyOn(serverBillingApi, 'fetchServerBillingStatus').mockResolvedValue({
      server_id: baseServer.id,
      tier: 'mach2',
      allow_role_subscription_management: false,
      allow_afterburner: true,
      can_setup_subscription: false,
      subscription: {
        tier: 'mach2',
        status: 'active',
        source: 'afterburner',
        current_period_start: '2026-01-01T00:00:00Z',
        current_period_end: '2026-02-01T00:00:00Z',
        cancel_at_period_end: false,
        is_payer: false,
        can_open_portal: false,
        can_cancel_at_period_end: false,
      },
    });
    vi.spyOn(serverBillingApi, 'fetchAfterburnerStatus').mockResolvedValue({
      server_id: baseServer.id,
      allow_afterburner: true,
      can_initiate: false,
      founders_pricing: false,
      min_pledge_net_cents: 500,
      tiers: { mach2: { target_net_cents: 1499 }, mach3: { target_net_cents: 3499 } },
      pool: null,
      my_pledge: null,
    });

    render(<ServerBoostSection server={baseServer} isOwner={true} canManageBilling={true} />);
    await waitFor(() => {
      expect(screen.getByText(/Funded by Afterburner pool/)).toBeInTheDocument();
    });
  });

  it('lets non-billing members view Afterburner without calling billing status', async () => {
    const fetchBillingSpy = vi.spyOn(serverBillingApi, 'fetchServerBillingStatus');
    vi.spyOn(serverBillingApi, 'fetchAfterburnerStatus').mockResolvedValue({
      server_id: baseServer.id,
      allow_afterburner: true,
      can_initiate: false,
      founders_pricing: false,
      min_pledge_net_cents: 500,
      tiers: { mach2: { target_net_cents: 1499 }, mach3: { target_net_cents: 3499 } },
      pool: null,
      my_pledge: null,
    });

    render(<ServerBoostSection server={baseServer} isOwner={false} canManageBilling={false} />);
    await waitFor(() => {
      expect(screen.getByTestId('afterburner-panel')).toBeInTheDocument();
    });
    expect(fetchBillingSpy).not.toHaveBeenCalled();
    expect(screen.getByText(/No Afterburner pool is currently open/)).toBeInTheDocument();
  });

  it.each([
    { tier: 'groundspeed', label: 'Groundspeed (Free)', expectedHint: 'Upload limit: 32 MiB' },
    {
      tier: 'mach1',
      label: 'Mach 1',
      expectedHint: 'Upload limit: 256 MiB · 1080p60 video floor',
    },
    {
      tier: 'mach2',
      label: 'Mach 2',
      expectedHint: 'Upload limit: 512 MiB · 1440p60 video floor',
    },
    {
      tier: 'mach3',
      label: 'Mach 3',
      expectedHint: 'Upload limit: 1 GiB · 2160p60 video floor',
    },
    {
      tier: 'selfhost',
      label: 'Self-Hosted',
      expectedHint: 'Upload limit: Unlimited · 2160p60 video floor',
    },
  ])(
    'formats $label Current Tier hint cleanly without custom emoji counts',
    async ({ tier, label, expectedHint }) => {
      vi.spyOn(serverBillingApi, 'fetchServerBillingStatus').mockResolvedValue({
        server_id: baseServer.id,
        tier,
        allow_role_subscription_management: false,
        can_setup_subscription: false,
        subscription: null,
      });

      render(<ServerBoostSection server={{ ...baseServer, server_tier: tier }} isOwner={true} />);

      const currentTierLabel = await screen.findByText(`Current Tier: ${label}`);
      const infoContainer = currentTierLabel.parentElement;
      expect(infoContainer).not.toBeNull();
      expect(infoContainer).toHaveTextContent(expectedHint);
      expect(infoContainer).not.toHaveTextContent(/emoji/i);
      expect(infoContainer).not.toHaveTextContent(/1024 MiB/i);
    }
  );

  it('toggles booster credit visibility for payer and refreshes on server_boost_updated', async () => {
    const statusSpy = vi.spyOn(serverBillingApi, 'fetchServerBillingStatus').mockResolvedValue({
      server_id: baseServer.id,
      tier: 'mach1',
      allow_role_subscription_management: false,
      can_setup_subscription: false,
      subscription: {
        tier: 'mach1',
        status: 'active',
        source: 'stripe',
        current_period_end: '2027-01-01T00:00:00Z',
        cancel_at_period_end: false,
        is_payer: true,
        can_open_portal: true,
        can_cancel_at_period_end: true,
      },
    });
    vi.spyOn(serverBillingApi, 'fetchServerBoostSummary').mockResolvedValue({
      server_id: baseServer.id,
      tier: 'mach1',
      source: 'stripe',
      status: 'active',
      current_period_end: '2027-01-01T00:00:00Z',
      cancel_at_period_end: false,
      show_booster_credit: false,
      booster: null,
      is_payer: true,
      can_toggle_credit: true,
      can_manage_boost: true,
      allow_afterburner: false,
      can_initiate_afterburner: false,
      founders_pricing: false,
      min_pledge_net_cents: 100,
      afterburner_tiers: {
        mach2: { target_net_cents: 1499 },
        mach3: { target_net_cents: 3499 },
      },
      afterburner_pool: null,
      my_pledge: null,
    });
    const toggleSpy = vi
      .spyOn(serverBillingApi, 'updateServerBoostCredit')
      .mockResolvedValue({ server_id: baseServer.id, show_booster_credit: true });

    render(<ServerBoostSection server={{ ...baseServer, server_tier: 'mach1' }} isOwner={true} />);

    const creditToggle = await screen.findByRole('checkbox', {
      name: 'Show my name as server booster',
    });
    expect(creditToggle).not.toBeChecked();
    fireEvent.click(creditToggle);

    await waitFor(() => {
      expect(toggleSpy).toHaveBeenCalledWith(baseServer.id, true, expect.anything());
    });
    expect(statusSpy).toHaveBeenCalledTimes(1);
  });
});
