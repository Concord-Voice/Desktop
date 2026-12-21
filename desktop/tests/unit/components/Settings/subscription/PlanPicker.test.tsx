import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, userEvent, within } from '../../../../test-utils';
import { resetAllStores } from '../../../../helpers/store-helpers';
import PlanPicker from '@/renderer/components/Settings/subscription/PlanPicker';
import {
  MACH_BOOST_BULLET,
  SUPERSONIC_PERKS,
  formatExpiry,
  formatPrice,
} from '@/renderer/components/Settings/subscription/subscriptionCopy';
import { useBillingStore, type BillingPlans } from '@/renderer/stores/auth/billingStore';

const ORIGINAL = useBillingStore.getState();
const FOUNDERS_END = '2027-05-01T12:00:00Z';

function catalog(founders: boolean): BillingPlans {
  const f = (amount: number) => (founders ? { founders_unit_amount: Math.floor(amount / 2) } : {});
  return {
    purchase_available: true,
    founders: founders ? { active: true, ends_at: FOUNDERS_END } : { active: false },
    plans: [
      { plan: 'supersonic', interval: 'month', currency: 'usd', unit_amount: 899, ...f(899) },
      { plan: 'supersonic', interval: 'year', currency: 'usd', unit_amount: 9889, ...f(9889) },
      { plan: 'wing', interval: 'month', currency: 'usd', unit_amount: 1499, ...f(1499) },
      { plan: 'wing', interval: 'year', currency: 'usd', unit_amount: 16489, ...f(16489) },
    ],
  };
}

function fullCatalogFixture(founders: boolean): BillingPlans {
  const f = (amount: number) => (founders ? { founders_unit_amount: Math.floor(amount / 2) } : {});
  return {
    ...catalog(founders),
    plans: [
      ...catalog(founders).plans,
      {
        plan: 'hypersonic_mach1',
        interval: 'month',
        currency: 'usd',
        unit_amount: 1199,
        ...f(1199),
        trial_days: 0,
      },
      {
        plan: 'hypersonic_mach1',
        interval: 'year',
        currency: 'usd',
        unit_amount: 13189,
        ...f(13189),
        trial_days: 0,
      },
      {
        plan: 'hypersonic_mach2',
        interval: 'month',
        currency: 'usd',
        unit_amount: 2199,
        ...f(2199),
        trial_days: 0,
      },
      {
        plan: 'hypersonic_mach2',
        interval: 'year',
        currency: 'usd',
        unit_amount: 24189,
        ...f(24189),
        trial_days: 0,
      },
      {
        plan: 'wing_mach1',
        interval: 'month',
        currency: 'usd',
        unit_amount: 1998,
        ...f(1998),
        trial_days: 0,
      },
      {
        plan: 'wing_mach1',
        interval: 'year',
        currency: 'usd',
        unit_amount: 21978,
        ...f(21978),
        trial_days: 0,
      },
      {
        plan: 'squadron4_mach1',
        interval: 'month',
        currency: 'usd',
        unit_amount: 3299,
        ...f(3299),
        seat_capacity: 3,
        included_mach_tier: 'mach1',
        trial_days: 0,
      },
      {
        plan: 'squadron4_mach2',
        interval: 'month',
        currency: 'usd',
        unit_amount: 4299,
        ...f(4299),
        seat_capacity: 3,
        included_mach_tier: 'mach2',
        trial_days: 0,
      },
      {
        plan: 'squadron8_mach2',
        interval: 'month',
        currency: 'usd',
        unit_amount: 7299,
        ...f(7299),
        seat_capacity: 7,
        included_mach_tier: 'mach2',
        trial_days: 0,
      },
    ],
  };
}

function card(name: string): HTMLElement {
  const heading = screen.getByRole('heading', { name });
  const item = heading.closest('li');
  if (!item) throw new Error(`no card for ${name}`);
  return item;
}

describe('PlanPicker', () => {
  let startCheckout: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    resetAllStores();
    startCheckout = vi.fn().mockResolvedValue('cancel');
    useBillingStore.setState({ startCheckout });
  });

  afterEach(() => {
    useBillingStore.setState({ startCheckout: ORIGINAL.startCheckout });
  });

  it('offers Monthly and Yearly as native radios, defaulting to Monthly', () => {
    render(<PlanPicker plans={catalog(false)} />);
    const group = screen.getByRole('group', { name: 'Billing period' });
    expect(within(group).getByRole('radio', { name: 'Monthly' })).toBeChecked();
    expect(within(group).getByRole('radio', { name: /Yearly/ })).not.toBeChecked();
    expect(within(group).getByText('1 month free')).toBeInTheDocument();
  });

  it('drops the "1 month free" claim when the catalog does not bear it out', () => {
    const plans = catalog(false);
    plans.plans[1] = { ...plans.plans[1], unit_amount: 9999 };
    render(<PlanPicker plans={plans} />);
    expect(screen.getByRole('radio', { name: 'Yearly' })).toBeInTheDocument();
    expect(screen.queryByText('1 month free')).not.toBeInTheDocument();
  });

  it('shows plans with their value lines and regular prices across audience tabs', async () => {
    const user = userEvent.setup();
    render(<PlanPicker plans={catalog(false)} />);
    expect(
      within(card('Supersonic')).getByText('All Supersonic features for your account.')
    ).toBeInTheDocument();
    expect(
      within(card('Supersonic')).getByText(`${formatPrice(899, 'usd')}/month`)
    ).toBeInTheDocument();
    expect(screen.queryByText('Founders 50% off')).not.toBeInTheDocument();
    expect(screen.queryByText(/Founders rate: 50% off/)).not.toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Group' }));
    expect(
      within(card('Wing')).getByText('Supersonic for you and one friend you choose.')
    ).toBeInTheDocument();

    await user.click(screen.getByRole('radio', { name: /Yearly/ }));
    expect(within(card('Wing')).getByText(`${formatPrice(16489, 'usd')}/year`)).toBeInTheDocument();
  });

  it('strikes the regular price under founders pricing and states the terms', () => {
    render(<PlanPicker plans={catalog(true)} />);
    const supersonic = card('Supersonic');
    const regular = supersonic.querySelector('s');
    expect(regular).toHaveTextContent(`Regular price ${formatPrice(899, 'usd')}/month`);
    expect(within(regular as HTMLElement).getByText('Regular price')).toHaveClass(
      'subscription-sr-only'
    );
    expect(within(supersonic).getByText(`${formatPrice(449, 'usd')}/month`)).toBeInTheDocument();
    expect(within(supersonic).getByText('Founders 50% off')).toBeInTheDocument();
    expect(
      within(supersonic).getByText('50% off while you stay subscribed. Canceling ends it.')
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        `Founders rate: 50% off for as long as you stay subscribed. If you cancel, you lose it. Available for subscriptions started before ${formatExpiry(FOUNDERS_END)}.`
      )
    ).toBeInTheDocument();
    expect(screen.getByText('Renews automatically until you cancel.')).toBeInTheDocument();
    expect(
      screen.getByText("You'll pay on Stripe's secure page. Concord never sees your card.")
    ).toBeInTheDocument();
  });

  it('notes a code that already covers the account', () => {
    render(<PlanPicker plans={catalog(false)} codeExpiry="2027-03-15T12:00:00Z" />);
    expect(
      screen.getByText(
        `Your code already covers Supersonic until ${formatExpiry('2027-03-15T12:00:00Z')}. Subscribing starts billing today.`
      )
    ).toBeInTheDocument();
  });

  it('offers an eligible account a 30-day Supersonic trial with card collection and conversion terms', async () => {
    const user = userEvent.setup();
    render(<PlanPicker plans={catalog(false)} trialAvailable codeExpiry="2027-03-15T12:00:00Z" />);
    expect(screen.getByText(/Supersonic comes with a 30-day free trial/)).toHaveTextContent(
      'Supersonic comes with a 30-day free trial. It starts billing when the trial ends unless you cancel before then. Any redeemed code credit reduces the first paid charge. Wing has no trial and starts billing today.'
    );
    expect(screen.getByText(/enter your card on Stripe/)).toBeInTheDocument();
    expect(screen.getByText(/Your code already covers/)).toHaveTextContent(
      'A Supersonic trial starts today; paid billing begins when it ends unless you cancel. Wing starts billing today.'
    );
    expect(screen.queryByText(/Subscribing starts billing today/)).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Start 30-day free trial of Supersonic' }));
    expect(startCheckout).toHaveBeenCalledWith('supersonic', 'month');

    // Wing never carries the trial: it keeps the paid label on the Group tab.
    await user.click(screen.getByRole('tab', { name: 'Group' }));
    expect(screen.queryByRole('button', { name: /free trial of Wing/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Subscribe to Wing' })).toBeInTheDocument();
  });

  it('notes a never-lapsing code without a date, and nothing without a code', () => {
    const { rerender } = render(<PlanPicker plans={catalog(false)} codeExpiry={null} />);
    expect(
      screen.getByText('Your code already covers Supersonic. Subscribing starts billing today.')
    ).toBeInTheDocument();
    rerender(<PlanPicker plans={catalog(false)} />);
    expect(screen.queryByText(/Your code already covers/)).not.toBeInTheDocument();
  });

  it('starts Checkout for the chosen plan and interval and returns focus to the trigger', async () => {
    render(<PlanPicker plans={catalog(false)} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('radio', { name: /Yearly/ }));
    await user.click(screen.getByRole('tab', { name: 'Group' }));
    const trigger = screen.getByRole('button', { name: 'Subscribe to Wing' });
    await user.click(trigger);
    expect(startCheckout).toHaveBeenCalledWith('wing', 'year');
    expect(trigger).toHaveFocus();
  });

  it('marks the triggers aria-disabled and labels the clicked one while Checkout opens', async () => {
    let finish: () => void = () => {};
    startCheckout.mockImplementation(() => {
      useBillingStore.setState({ opening: 'checkout' });
      return new Promise((resolve) => {
        finish = () => {
          useBillingStore.setState({ opening: null });
          resolve('success');
        };
      });
    });
    render(<PlanPicker plans={fullCatalogFixture(false)} />);
    const user = userEvent.setup();
    const trigger = screen.getByRole('button', { name: 'Subscribe to Supersonic' });
    await user.click(trigger);
    expect(trigger).toHaveTextContent('Opening secure checkout…');
    expect(trigger).toHaveAttribute('aria-disabled', 'true');
    const hypersonic = screen.getByRole('button', { name: 'Subscribe to Hypersonic (Mach 1)' });
    expect(hypersonic).toHaveAttribute('aria-disabled', 'true');
    await user.click(hypersonic);
    expect(startCheckout).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    expect(trigger).toHaveTextContent('Subscribe to Supersonic');
    expect(trigger).toHaveFocus();
  });

  it('keeps the triggers aria-disabled while a purchase is Confirming', async () => {
    useBillingStore.setState({ pending: true });
    render(<PlanPicker plans={catalog(false)} />);
    const trigger = screen.getByRole('button', { name: 'Subscribe to Supersonic' });
    expect(trigger).toHaveAttribute('aria-disabled', 'true');
    await userEvent.setup().click(trigger);
    expect(startCheckout).not.toHaveBeenCalled();
  });

  it('switches between Individual and Group audience tabs via click and keyboard', async () => {
    const user = userEvent.setup();
    render(<PlanPicker plans={fullCatalogFixture(false)} />);

    const tablist = screen.getByRole('tablist', { name: 'Plan audience' });
    const individualTab = within(tablist).getByRole('tab', { name: 'Individual' });
    const groupTab = within(tablist).getByRole('tab', { name: 'Group' });

    expect(individualTab).toHaveAttribute('aria-selected', 'true');
    expect(groupTab).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('tabpanel', { name: 'Individual' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Supersonic' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Hypersonic' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Wing' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Squadron' })).not.toBeInTheDocument();

    // Click switches to Group tab
    await user.click(groupTab);
    expect(groupTab).toHaveAttribute('aria-selected', 'true');
    expect(individualTab).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('tabpanel', { name: 'Group' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Wing' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Squadron' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Supersonic' })).not.toBeInTheDocument();

    // Keyboard navigation: ArrowLeft -> Individual, ArrowRight -> Group, Home -> Individual, End -> Group
    groupTab.focus();
    await user.keyboard('{ArrowLeft}');
    expect(individualTab).toHaveAttribute('aria-selected', 'true');
    expect(individualTab).toHaveFocus();
    expect(screen.getByRole('heading', { name: 'Supersonic' })).toBeInTheDocument();

    await user.keyboard('{ArrowRight}');
    expect(groupTab).toHaveAttribute('aria-selected', 'true');
    expect(groupTab).toHaveFocus();
    expect(screen.getByRole('heading', { name: 'Wing' })).toBeInTheDocument();

    await user.keyboard('{Home}');
    expect(individualTab).toHaveAttribute('aria-selected', 'true');
    expect(individualTab).toHaveFocus();

    await user.keyboard('{End}');
    expect(groupTab).toHaveAttribute('aria-selected', 'true');
    expect(groupTab).toHaveFocus();
  });

  it('shows dual-interval 2-line price stack with yearly savings companion line', async () => {
    const user = userEvent.setup();
    render(<PlanPicker plans={catalog(false)} />);
    const supersonic = card('Supersonic');
    expect(within(supersonic).getByText(`${formatPrice(899, 'usd')}/month`)).toBeInTheDocument();
    expect(
      within(supersonic).getByText(`Yearly: ${formatPrice(9889, 'usd')}/year · 1 month free`)
    ).toBeInTheDocument();

    await user.click(screen.getByRole('radio', { name: /Yearly/ }));
    expect(within(supersonic).getByText(`${formatPrice(9889, 'usd')}/year`)).toBeInTheDocument();
    expect(
      within(supersonic).getByText(`Monthly: ${formatPrice(899, 'usd')}/month`)
    ).toBeInTheDocument();
  });

  it('renders Hypersonic inline boost pills with tier selection and 0 trial days', async () => {
    const user = userEvent.setup();
    render(<PlanPicker plans={fullCatalogFixture(true)} trialAvailable />);

    const hypersonic = card('Hypersonic');
    const boostGroup = within(hypersonic).getByRole('group', { name: 'Server boost tier' });
    const mach1Pill = within(boostGroup).getByRole('button', { name: 'Mach 1' });
    const mach2Pill = within(boostGroup).getByRole('button', { name: 'Mach 2' });
    expect(mach1Pill).toHaveAttribute('aria-pressed', 'true');
    expect(mach2Pill).toHaveAttribute('aria-pressed', 'false');

    expect(within(hypersonic).getByText(`${formatPrice(599, 'usd')}/month`)).toBeInTheDocument();
    expect(
      within(hypersonic).getByRole('button', { name: 'Subscribe to Hypersonic (Mach 1)' })
    ).toBeInTheDocument();

    await user.click(mach2Pill);
    expect(mach2Pill).toHaveAttribute('aria-pressed', 'true');
    expect(mach1Pill).toHaveAttribute('aria-pressed', 'false');
    expect(within(hypersonic).getByText(`${formatPrice(1099, 'usd')}/month`)).toBeInTheDocument();
    await user.click(
      within(hypersonic).getByRole('button', { name: 'Subscribe to Hypersonic (Mach 2)' })
    );
    expect(startCheckout).toHaveBeenCalledWith('hypersonic_mach2', 'month');
  });

  it('renders unified Wing card switching from None to Mach 1 and calling startCheckout', async () => {
    const user = userEvent.setup();
    render(<PlanPicker plans={fullCatalogFixture(false)} />);

    await user.click(screen.getByRole('tab', { name: 'Group' }));
    const wing = card('Wing');
    const boostGroup = within(wing).getByRole('group', { name: 'Server boost tier' });
    const nonePill = within(boostGroup).getByRole('button', { name: 'None' });
    const mach1Pill = within(boostGroup).getByRole('button', { name: 'Mach 1' });

    expect(nonePill).toHaveAttribute('aria-pressed', 'true');
    expect(mach1Pill).toHaveAttribute('aria-pressed', 'false');
    expect(within(wing).getByRole('button', { name: 'Subscribe to Wing' })).toBeInTheDocument();
    expect(within(wing).getByText('Optional Mach server boost anytime')).toBeInTheDocument();

    await user.click(mach1Pill);
    expect(mach1Pill).toHaveAttribute('aria-pressed', 'true');
    expect(nonePill).toHaveAttribute('aria-pressed', 'false');
    expect(within(wing).getByText(MACH_BOOST_BULLET.mach1)).toBeInTheDocument();

    await user.click(within(wing).getByRole('button', { name: 'Subscribe to Wing + Mach 1' }));
    expect(startCheckout).toHaveBeenCalledWith('wing_mach1', 'month');
  });

  it('renders Squadron card with inline size and Mach tier pills defaulting to Mach 2', async () => {
    const user = userEvent.setup();
    render(<PlanPicker plans={fullCatalogFixture(false)} />);

    await user.click(screen.getByRole('tab', { name: 'Group' }));
    const squadron = card('Squadron');
    const sizeGroup = within(squadron).getByRole('group', { name: 'Squadron size' });
    const boostGroup = within(squadron).getByRole('group', { name: 'Server boost tier' });

    expect(within(sizeGroup).getByRole('button', { name: '4 seats' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(within(boostGroup).getByRole('button', { name: 'Mach 2' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    await user.click(within(sizeGroup).getByRole('button', { name: '8 seats' }));
    await user.click(
      within(squadron).getByRole('button', { name: 'Subscribe to Squadron-8 (Mach 2)' })
    );
    expect(startCheckout).toHaveBeenCalledWith('squadron8_mach2', 'month');
  });

  it('renders verified perk bullets on Supersonic, Hypersonic, Wing, and Squadron cards', async () => {
    const user = userEvent.setup();
    render(<PlanPicker plans={fullCatalogFixture(false)} />);

    const supersonic = card('Supersonic');
    for (const perk of SUPERSONIC_PERKS) {
      expect(within(supersonic).getByText(perk)).toBeInTheDocument();
    }

    const hypersonic = card('Hypersonic');
    expect(
      within(hypersonic).getByText('Everything in Supersonic for your account')
    ).toBeInTheDocument();
    expect(within(hypersonic).getByText(MACH_BOOST_BULLET.mach1)).toBeInTheDocument();
    expect(within(hypersonic).getByText('Moveable server boost slot')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Group' }));
    const wing = card('Wing');
    expect(within(wing).getByText('Supersonic for you + 1 friend (2 seats)')).toBeInTheDocument();
    expect(
      within(wing).getByText('1 GiB uploads, Studio audio & native video for both')
    ).toBeInTheDocument();
    expect(within(wing).getByText('Optional Mach server boost anytime')).toBeInTheDocument();

    const squadron = card('Squadron');
    expect(
      within(squadron).getByText('Supersonic for you and up to 3 members')
    ).toBeInTheDocument();
    expect(within(squadron).getByText(MACH_BOOST_BULLET.mach2)).toBeInTheDocument();
    expect(
      within(squadron).getByText('Centralized seat roster & moveable boost slot')
    ).toBeInTheDocument();
  });
});
