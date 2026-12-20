import React, { useId, useState } from 'react';
import {
  BOOST_TIERS,
  findPlanPrice,
  useBillingStore,
  type BillingPlans,
  type BoostTier,
  type PlanId,
  type PlanInterval,
} from '../../../stores/auth/billingStore';
import {
  BILLING_COPY,
  PLAN_VALUE_LINE,
  boostTierDisplayName,
  codeOverlapNote,
  formatExpiry,
  formatPrice,
  foundersTerms,
  intervalSuffix,
  planDisplayName,
} from './subscriptionCopy';

// The plan picker (#2033 PR-4, spec §13). It replaces the static PlanCatalog
// snapshot and is fed by GET /billing/plans. SubscriptionSection mounts it only
// when billing is available on this server, the shell has the billing launcher,
// the account has no live Stripe subscription, and `purchase_available` is true.
//
// Subscribing opens Stripe's hosted Checkout in the launcher sheet. Nothing here
// grants anything: the server confirms the purchase through its webhook, and the
// PlanCard shows Confirming until the subscription read says it is live.

interface PlanPickerProps {
  plans: BillingPlans;
  /** The live code row's period end: undefined without one, null when it never lapses. */
  codeExpiry?: string | null;
  /** Account trial eligibility. Only Supersonic carries the trial; Wing starts paid. */
  trialAvailable?: boolean;
}

const PLAN_ORDER: readonly PlanId[] = ['supersonic', 'wing'];

interface BundleFamily {
  key: 'hypersonic' | 'wing_mach';
  title: string;
  planForTier: (tier: BoostTier) => PlanId;
}

const BUNDLE_FAMILIES: readonly BundleFamily[] = [
  { key: 'hypersonic', title: 'Hypersonic', planForTier: (tier) => `hypersonic_${tier}` as PlanId },
  { key: 'wing_mach', title: 'Wing + Mach', planForTier: (tier) => `wing_${tier}` as PlanId },
];

type SquadronSize = 'squadron4' | 'squadron8' | 'squadron12';

const SQUADRON_SIZES: readonly { key: SquadronSize; label: string }[] = [
  { key: 'squadron4', label: 'Squadron-4 (up to 3 members)' },
  { key: 'squadron8', label: 'Squadron-8 (up to 7 members)' },
  { key: 'squadron12', label: 'Squadron-12 (up to 11 members)' },
];

function squadronPlanId(size: SquadronSize, tier: BoostTier): PlanId {
  return `${size}_${tier}` as PlanId;
}

function subscribeLabel(name: string, trial: boolean): string {
  return trial ? `Start 30-day free trial of ${name}` : `Subscribe to ${name}`;
}

interface PlanCardPriceProps {
  regular: string;
  foundersMinor: number | undefined;
  currency: string;
  suffix: string;
}

const PlanCardPrice: React.FC<PlanCardPriceProps> = ({
  regular,
  foundersMinor,
  currency,
  suffix,
}) =>
  foundersMinor === undefined ? (
    <p className="subscription-picker-price">
      <span className="subscription-picker-amount">{regular}</span>
    </p>
  ) : (
    <>
      <p className="subscription-picker-price">
        <s className="subscription-picker-regular">
          <span className="subscription-sr-only">Regular price </span>
          {regular}
        </s>{' '}
        <span className="subscription-picker-amount">
          {formatPrice(foundersMinor, currency)}
          {suffix}
        </span>{' '}
        <span className="subscription-founders-chip">{BILLING_COPY.foundersChip}</span>
      </p>
      <p className="subscription-picker-note">{BILLING_COPY.foundersDiscount}</p>
    </>
  );

interface SquadronPickerCardProps {
  plans: BillingPlans;
  billingInterval: PlanInterval;
  foundersActive: boolean;
  busy: boolean;
  opening: string | null;
  clicked: PlanId | null;
  onSubscribe: (plan: PlanId, e: React.MouseEvent<HTMLButtonElement>) => void;
}

const SquadronPickerCard: React.FC<SquadronPickerCardProps> = ({
  plans,
  billingInterval,
  foundersActive,
  busy,
  opening,
  clicked,
  onSubscribe,
}) => {
  const [size, setSize] = useState<SquadronSize>('squadron4');
  const [tier, setTier] = useState<BoostTier>('mach2');

  const availableSizes = SQUADRON_SIZES.filter((s) =>
    BOOST_TIERS.some(
      (t) => findPlanPrice(plans, squadronPlanId(s.key, t), billingInterval) !== undefined
    )
  );
  if (availableSizes.length === 0) return null;

  const selectedSize = availableSizes.some((s) => s.key === size) ? size : availableSizes[0].key;
  const tiers = BOOST_TIERS.filter(
    (t) => findPlanPrice(plans, squadronPlanId(selectedSize, t), billingInterval) !== undefined
  );
  if (tiers.length === 0) return null;

  const defaultTier = tiers.includes('mach2') ? 'mach2' : tiers[0];
  const selectedTier = tiers.includes(tier) ? tier : defaultTier;
  const selectedPlan = squadronPlanId(selectedSize, selectedTier);
  const price = findPlanPrice(plans, selectedPlan, billingInterval);
  if (!price) return null;

  const name = planDisplayName(selectedPlan) ?? 'Squadron';
  const suffix = intervalSuffix(billingInterval);
  const regular = `${formatPrice(price.unit_amount, price.currency)}${suffix}`;
  const foundersMinor = foundersActive ? price.founders_unit_amount : undefined;

  return (
    <li className="subscription-picker-card">
      <h4 className="subscription-picker-name">Squadron</h4>
      <p className="subscription-picker-value">{PLAN_VALUE_LINE[selectedPlan]}</p>
      <label className="subscription-picker-tier">
        <span>Squadron size</span>
        <select
          aria-label="Squadron size"
          value={selectedSize}
          onChange={(e) => setSize(e.target.value as SquadronSize)}
        >
          {availableSizes.map((s) => (
            <option key={s.key} value={s.key}>
              {s.label}
            </option>
          ))}
        </select>
      </label>
      <label className="subscription-picker-tier">
        <span>Server boost tier</span>
        <select
          aria-label="Squadron server boost tier"
          value={selectedTier}
          onChange={(e) => setTier(e.target.value as BoostTier)}
        >
          {tiers.map((t) => (
            <option key={t} value={t}>
              {boostTierDisplayName(t)}
            </option>
          ))}
        </select>
      </label>
      <PlanCardPrice
        regular={regular}
        foundersMinor={foundersMinor}
        currency={price.currency}
        suffix={suffix}
      />
      <button
        type="button"
        className="subscription-button"
        aria-disabled={busy}
        onClick={(e) => onSubscribe(selectedPlan, e)}
      >
        {opening === 'checkout' && clicked === selectedPlan
          ? BILLING_COPY.openingCheckout
          : subscribeLabel(name, false)}
      </button>
    </li>
  );
};

const PlanPicker: React.FC<PlanPickerProps> = ({ plans, codeExpiry, trialAvailable = false }) => {
  const [billingInterval, setBillingInterval] = useState<PlanInterval>('month');
  const [bundleTiers, setBundleTiers] = useState<Record<BundleFamily['key'], BoostTier>>({
    hypersonic: 'mach1',
    wing_mach: 'mach1',
  });
  const [clicked, setClicked] = useState<PlanId | null>(null);
  const opening = useBillingStore((s) => s.opening);
  const pending = useBillingStore((s) => s.pending);
  const startCheckout = useBillingStore((s) => s.startCheckout);
  const legendId = useId();
  const busy = opening !== null || pending;

  const foundersActive = plans.founders.active;
  const availablePlans = Array.from(new Set(plans.plans.map((p) => p.plan)));
  // The "1 month free" claim is shown only while the catalog bears it out.
  const yearSavesMonth =
    availablePlans.length > 0 &&
    availablePlans.every((plan) => {
      const month = findPlanPrice(plans, plan, 'month');
      const year = findPlanPrice(plans, plan, 'year');
      return (
        month !== undefined && year !== undefined && year.unit_amount === month.unit_amount * 11
      );
    });
  const foundersEnd = foundersActive ? formatExpiry(plans.founders.ends_at) : undefined;

  const subscribe = async (plan: PlanId, e: React.MouseEvent<HTMLButtonElement>): Promise<void> => {
    if (busy) return;
    const trigger = e.currentTarget;
    setClicked(plan);
    await startCheckout(plan, billingInterval);
    setClicked(null);
    // The sheet hands focus back to the window; return it to the kept-mounted trigger.
    if (trigger.isConnected) trigger.focus();
  };

  return (
    <section className="subscription-picker" aria-labelledby={legendId}>
      <h3 id={legendId} className="subscription-picker-title">
        Choose a plan
      </h3>
      <fieldset className="subscription-interval">
        <legend className="subscription-interval-legend">Billing period</legend>
        <label className="subscription-interval-option">
          <input
            type="radio"
            name="subscription-interval"
            value="month"
            checked={billingInterval === 'month'}
            onChange={() => setBillingInterval('month')}
          />
          <span>Monthly</span>
        </label>
        <label className="subscription-interval-option">
          <input
            type="radio"
            name="subscription-interval"
            value="year"
            checked={billingInterval === 'year'}
            onChange={() => setBillingInterval('year')}
          />
          {yearSavesMonth ? 'Yearly (1 month free)' : 'Yearly'}
        </label>
      </fieldset>

      <ul className="subscription-picker-grid">
        {PLAN_ORDER.map((plan) => {
          const price = findPlanPrice(plans, plan, billingInterval);
          if (!price) return null;
          const name = planDisplayName(plan) ?? plan;
          const suffix = intervalSuffix(billingInterval);
          const regular = `${formatPrice(price.unit_amount, price.currency)}${suffix}`;
          const foundersMinor = foundersActive ? price.founders_unit_amount : undefined;
          return (
            <li key={plan} className="subscription-picker-card">
              <h4 className="subscription-picker-name">{name}</h4>
              <p className="subscription-picker-value">{PLAN_VALUE_LINE[plan]}</p>
              <PlanCardPrice
                regular={regular}
                foundersMinor={foundersMinor}
                currency={price.currency}
                suffix={suffix}
              />
              <button
                type="button"
                className="subscription-button"
                aria-disabled={busy}
                onClick={(e) => {
                  void subscribe(plan, e);
                }}
              >
                {opening === 'checkout' && clicked === plan
                  ? BILLING_COPY.openingCheckout
                  : subscribeLabel(name, trialAvailable && plan === 'supersonic')}
              </button>
            </li>
          );
        })}
        {BUNDLE_FAMILIES.map((family) => {
          const tiers = BOOST_TIERS.filter(
            (tier) => findPlanPrice(plans, family.planForTier(tier), billingInterval) !== undefined
          );
          if (tiers.length === 0) return null;
          const selectedTier = tiers.includes(bundleTiers[family.key])
            ? bundleTiers[family.key]
            : tiers[0];
          const selectedPlan = family.planForTier(selectedTier);
          const price = findPlanPrice(plans, selectedPlan, billingInterval);
          if (!price) return null;
          const name = planDisplayName(selectedPlan) ?? family.title;
          const suffix = intervalSuffix(billingInterval);
          const regular = `${formatPrice(price.unit_amount, price.currency)}${suffix}`;
          const foundersMinor = foundersActive ? price.founders_unit_amount : undefined;
          return (
            <li key={family.key} className="subscription-picker-card">
              <h4 className="subscription-picker-name">{family.title}</h4>
              <p className="subscription-picker-value">{PLAN_VALUE_LINE[selectedPlan]}</p>
              <label className="subscription-picker-tier">
                <span>Server boost tier</span>
                <select
                  aria-label={`${family.title} server boost tier`}
                  value={selectedTier}
                  onChange={(e) => {
                    const next = e.target.value as BoostTier;
                    setBundleTiers((prev) => ({ ...prev, [family.key]: next }));
                  }}
                >
                  {tiers.map((tier) => (
                    <option key={tier} value={tier}>
                      {boostTierDisplayName(tier)}
                    </option>
                  ))}
                </select>
              </label>
              <PlanCardPrice
                regular={regular}
                foundersMinor={foundersMinor}
                currency={price.currency}
                suffix={suffix}
              />
              <button
                type="button"
                className="subscription-button"
                aria-disabled={busy}
                onClick={(e) => {
                  void subscribe(selectedPlan, e);
                }}
              >
                {opening === 'checkout' && clicked === selectedPlan
                  ? BILLING_COPY.openingCheckout
                  : subscribeLabel(name, false)}
              </button>
            </li>
          );
        })}
        <SquadronPickerCard
          plans={plans}
          billingInterval={billingInterval}
          foundersActive={foundersActive}
          busy={busy}
          opening={opening}
          clicked={clicked}
          onSubscribe={(plan, e) => {
            void subscribe(plan, e);
          }}
        />
      </ul>

      {codeExpiry !== undefined && (
        <p className="subscription-picker-note">
          {codeOverlapNote(formatExpiry(codeExpiry ?? undefined), trialAvailable)}
        </p>
      )}

      <div className="subscription-terms">
        {foundersEnd && <p>{foundersTerms(foundersEnd)}</p>}
        {trialAvailable && <p>{BILLING_COPY.trialTerms}</p>}
        <p>{BILLING_COPY.renewsAutomatically}</p>
        <p>{trialAvailable ? BILLING_COPY.trialStripePage : BILLING_COPY.stripePage}</p>
      </div>
    </section>
  );
};

export default PlanPicker;
