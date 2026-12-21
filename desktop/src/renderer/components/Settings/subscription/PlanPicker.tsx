import React, { useId, useRef, useState } from 'react';
import { Check } from 'lucide-react';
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
  MACH_BOOST_BULLET,
  PLAN_VALUE_LINE,
  SUPERSONIC_PERKS,
  boostTierDisplayName,
  codeOverlapNote,
  formatExpiry,
  formatPrice,
  foundersTerms,
  intervalSuffix,
  planDisplayName,
} from './subscriptionCopy';

// The plan picker fed by GET /billing/plans. SubscriptionSection mounts it only
// when billing is available on this server, the shell has the billing launcher,
// the account has no live Stripe subscription, and `purchase_available` is true.

interface PlanPickerProps {
  plans: BillingPlans;
  /** The live code row's period end: undefined without one, null when it never lapses. */
  codeExpiry?: string | null;
  /** Account trial eligibility. Only Supersonic carries the trial; other plans start paid. */
  trialAvailable?: boolean;
}

type Audience = 'individual' | 'group';
type WingBoostOption = 'none' | BoostTier;
type SquadronSize = 'squadron4' | 'squadron8' | 'squadron12';

const SQUADRON_SIZES: readonly { key: SquadronSize; shortLabel: string; seatsSummary: string }[] = [
  {
    key: 'squadron4',
    shortLabel: '4 seats',
    seatsSummary: 'Supersonic for you and up to 3 members',
  },
  {
    key: 'squadron8',
    shortLabel: '8 seats',
    seatsSummary: 'Supersonic for you and up to 7 members',
  },
  {
    key: 'squadron12',
    shortLabel: '12 seats',
    seatsSummary: 'Supersonic for you and up to 11 members',
  },
];

function squadronPlanId(size: SquadronSize, tier: BoostTier): PlanId {
  return `${size}_${tier}` as PlanId;
}

function subscribeLabel(name: string, trial: boolean): string {
  return trial ? `Start 30-day free trial of ${name}` : `Subscribe to ${name}`;
}

interface PlanCardPriceProps {
  plans: BillingPlans;
  plan: PlanId;
  billingInterval: PlanInterval;
  foundersActive: boolean;
  yearSavesMonth: boolean;
}

const PlanCardPrice: React.FC<PlanCardPriceProps> = ({
  plans,
  plan,
  billingInterval,
  foundersActive,
  yearSavesMonth,
}) => {
  const activePrice = findPlanPrice(plans, plan, billingInterval);
  if (!activePrice) return null;

  const otherInterval: PlanInterval = billingInterval === 'month' ? 'year' : 'month';
  const otherPrice = findPlanPrice(plans, plan, otherInterval);

  const suffix = intervalSuffix(billingInterval);
  const regular = `${formatPrice(activePrice.unit_amount, activePrice.currency)}${suffix}`;
  const foundersMinor = foundersActive ? activePrice.founders_unit_amount : undefined;

  const renderCompanionLine = (): React.ReactNode => {
    if (!otherPrice) return null;
    const otherMinor =
      foundersActive && otherPrice.founders_unit_amount !== undefined
        ? otherPrice.founders_unit_amount
        : otherPrice.unit_amount;
    const formattedOther = `${formatPrice(otherMinor, otherPrice.currency)}${intervalSuffix(otherInterval)}`;
    const prefix = otherInterval === 'year' ? 'Yearly' : 'Monthly';
    const note = otherInterval === 'year' && yearSavesMonth ? ' · 1 month free' : '';
    return (
      <p className="subscription-picker-alt-price">
        {prefix}: {formattedOther}
        {note}
      </p>
    );
  };

  return (
    <div className="subscription-picker-price-block">
      {foundersMinor === undefined ? (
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
              {formatPrice(foundersMinor, activePrice.currency)}
              {suffix}
            </span>{' '}
            <span className="subscription-founders-chip">{BILLING_COPY.foundersChip}</span>
          </p>
          <p className="subscription-picker-note">{BILLING_COPY.foundersDiscount}</p>
        </>
      )}
      {renderCompanionLine()}
    </div>
  );
};

const PerkList: React.FC<{ perks: readonly string[] }> = ({ perks }) => (
  <ul className="subscription-picker-perks">
    {perks.map((perk) => (
      <li key={perk} className="subscription-picker-perk">
        <Check size={14} className="subscription-picker-perk-icon" aria-hidden="true" />
        <span>{perk}</span>
      </li>
    ))}
  </ul>
);

interface PlanCtaProps {
  plan: PlanId;
  label: string;
  busy: boolean;
  opening: string | null;
  clicked: PlanId | null;
  onSubscribe: (plan: PlanId, e: React.MouseEvent<HTMLButtonElement>) => void;
}

const PlanCta: React.FC<PlanCtaProps> = ({ plan, label, busy, opening, clicked, onSubscribe }) => (
  <button
    type="button"
    className="subscription-button subscription-button--primary"
    aria-disabled={busy}
    onClick={(e) => onSubscribe(plan, e)}
  >
    {opening === 'checkout' && clicked === plan ? BILLING_COPY.openingCheckout : label}
  </button>
);

interface SquadronPickerCardProps {
  plans: BillingPlans;
  billingInterval: PlanInterval;
  foundersActive: boolean;
  yearSavesMonth: boolean;
  busy: boolean;
  opening: string | null;
  clicked: PlanId | null;
  onSubscribe: (plan: PlanId, e: React.MouseEvent<HTMLButtonElement>) => void;
}

const SquadronPickerCard: React.FC<SquadronPickerCardProps> = ({
  plans,
  billingInterval,
  foundersActive,
  yearSavesMonth,
  busy,
  opening,
  clicked,
  onSubscribe,
}) => {
  const [size, setSize] = useState<SquadronSize>('squadron4');
  const [tier, setTier] = useState<BoostTier>('mach2');
  const sizeGroupId = useId();
  const boostGroupId = useId();

  const availableSizes = SQUADRON_SIZES.filter((s) =>
    BOOST_TIERS.some(
      (t) => findPlanPrice(plans, squadronPlanId(s.key, t), billingInterval) !== undefined
    )
  );
  if (availableSizes.length === 0) return null;

  const selectedSizeEntry = availableSizes.find((s) => s.key === size) ?? availableSizes[0];
  const selectedSize = selectedSizeEntry.key;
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
  const perks = [
    selectedSizeEntry.seatsSummary,
    MACH_BOOST_BULLET[selectedTier],
    'Centralized seat roster & moveable boost slot',
  ];

  return (
    <li className="subscription-picker-card">
      <div className="subscription-picker-card-header">
        <h4 className="subscription-picker-name">Squadron</h4>
        <p className="subscription-picker-value">{PLAN_VALUE_LINE[selectedPlan]}</p>
      </div>

      <div className="subscription-picker-controls">
        <div className="subscription-pill-group">
          <span id={sizeGroupId} className="subscription-pill-label">
            Squadron size
          </span>
          <div className="subscription-pill-row" role="group" aria-labelledby={sizeGroupId}>
            {availableSizes.map((s) => (
              <button
                key={s.key}
                type="button"
                className={`subscription-pill${selectedSize === s.key ? ' is-selected' : ''}`}
                aria-pressed={selectedSize === s.key}
                onClick={() => setSize(s.key)}
              >
                {s.shortLabel}
              </button>
            ))}
          </div>
        </div>

        <div className="subscription-pill-group">
          <span id={boostGroupId} className="subscription-pill-label">
            Server boost tier
          </span>
          <div className="subscription-pill-row" role="group" aria-labelledby={boostGroupId}>
            {tiers.map((t) => (
              <button
                key={t}
                type="button"
                className={`subscription-pill${selectedTier === t ? ' is-selected' : ''}`}
                aria-pressed={selectedTier === t}
                onClick={() => setTier(t)}
              >
                {boostTierDisplayName(t)}
              </button>
            ))}
          </div>
        </div>
      </div>

      <PlanCardPrice
        plans={plans}
        plan={selectedPlan}
        billingInterval={billingInterval}
        foundersActive={foundersActive}
        yearSavesMonth={yearSavesMonth}
      />
      <PerkList perks={perks} />
      <PlanCta
        plan={selectedPlan}
        label={subscribeLabel(name, false)}
        busy={busy}
        opening={opening}
        clicked={clicked}
        onSubscribe={onSubscribe}
      />
    </li>
  );
};

const PlanPicker: React.FC<PlanPickerProps> = ({ plans, codeExpiry, trialAvailable = false }) => {
  const [audience, setAudience] = useState<Audience>('individual');
  const [billingInterval, setBillingInterval] = useState<PlanInterval>('month');
  const [hypersonicTier, setHypersonicTier] = useState<BoostTier>('mach1');
  const [wingBoost, setWingBoost] = useState<WingBoostOption>('none');
  const [clicked, setClicked] = useState<PlanId | null>(null);
  const opening = useBillingStore((s) => s.opening);
  const pending = useBillingStore((s) => s.pending);
  const startCheckout = useBillingStore((s) => s.startCheckout);
  const legendId = useId();
  const individualTabId = useId();
  const groupTabId = useId();
  const individualPanelId = useId();
  const groupPanelId = useId();
  const individualTabRef = useRef<HTMLButtonElement>(null);
  const groupTabRef = useRef<HTMLButtonElement>(null);
  const hypersonicBoostLabelId = useId();
  const wingBoostLabelId = useId();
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

  const supersonicPrice = findPlanPrice(plans, 'supersonic', billingInterval);
  const hypersonicTiers = BOOST_TIERS.filter(
    (tier) => findPlanPrice(plans, `hypersonic_${tier}` as PlanId, billingInterval) !== undefined
  );
  const hasIndividualPlans = supersonicPrice !== undefined || hypersonicTiers.length > 0;

  const wingNoneAvailable = findPlanPrice(plans, 'wing', billingInterval) !== undefined;
  const wingMachTiers = BOOST_TIERS.filter(
    (tier) => findPlanPrice(plans, `wing_${tier}` as PlanId, billingInterval) !== undefined
  );
  const wingOptions: WingBoostOption[] = [
    ...(wingNoneAvailable ? (['none'] as const) : []),
    ...wingMachTiers,
  ];
  const hasSquadronPlans = SQUADRON_SIZES.some((s) =>
    BOOST_TIERS.some(
      (t) => findPlanPrice(plans, squadronPlanId(s.key, t), billingInterval) !== undefined
    )
  );
  const hasGroupPlans = wingOptions.length > 0 || hasSquadronPlans;

  const activeAudience: Audience =
    audience === 'group' && hasGroupPlans
      ? 'group'
      : !hasIndividualPlans && hasGroupPlans
        ? 'group'
        : 'individual';

  const selectedHypersonicTier = hypersonicTiers.includes(hypersonicTier)
    ? hypersonicTier
    : hypersonicTiers[0];
  const hypersonicPlan = selectedHypersonicTier
    ? (`hypersonic_${selectedHypersonicTier}` as PlanId)
    : undefined;

  const selectedWingOption: WingBoostOption | undefined = wingOptions.includes(wingBoost)
    ? wingBoost
    : wingOptions[0];
  const wingPlan: PlanId | undefined =
    selectedWingOption === undefined
      ? undefined
      : selectedWingOption === 'none'
        ? 'wing'
        : (`wing_${selectedWingOption}` as PlanId);

  const subscribe = async (plan: PlanId, e: React.MouseEvent<HTMLButtonElement>): Promise<void> => {
    if (busy) return;
    const trigger = e.currentTarget;
    setClicked(plan);
    await startCheckout(plan, billingInterval);
    setClicked(null);
    // The sheet hands focus back to the window; return it to the kept-mounted trigger.
    if (trigger.isConnected) trigger.focus();
  };

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>): void => {
    if (!hasIndividualPlans || !hasGroupPlans) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      let next: Audience;
      if (e.key === 'Home') {
        next = 'individual';
      } else if (e.key === 'End') {
        next = 'group';
      } else {
        next = activeAudience === 'individual' ? 'group' : 'individual';
      }
      setAudience(next);
      if (next === 'individual') {
        individualTabRef.current?.focus();
      } else {
        groupTabRef.current?.focus();
      }
    }
  };

  return (
    <section className="subscription-picker" aria-labelledby={legendId}>
      <div className="subscription-picker-topbar">
        <h3 id={legendId} className="subscription-picker-title">
          Choose a plan
        </h3>

        <fieldset className="subscription-interval">
          <legend className="subscription-sr-only">Billing period</legend>
          <label
            className={`subscription-interval-option${billingInterval === 'month' ? ' is-selected' : ''}`}
          >
            <input
              type="radio"
              name="subscription-interval"
              value="month"
              checked={billingInterval === 'month'}
              onChange={() => setBillingInterval('month')}
            />
            <span>Monthly</span>
          </label>
          <label
            className={`subscription-interval-option${billingInterval === 'year' ? ' is-selected' : ''}`}
          >
            <input
              type="radio"
              name="subscription-interval"
              value="year"
              checked={billingInterval === 'year'}
              onChange={() => setBillingInterval('year')}
            />
            <span>Yearly</span>
            {yearSavesMonth && <span className="subscription-interval-badge">1 month free</span>}
          </label>
        </fieldset>
      </div>

      {hasIndividualPlans && hasGroupPlans && (
        <div className="subscription-audience-tabs" role="tablist" aria-label="Plan audience">
          <button
            ref={individualTabRef}
            type="button"
            id={individualTabId}
            role="tab"
            aria-selected={activeAudience === 'individual'}
            aria-controls={individualPanelId}
            tabIndex={activeAudience === 'individual' ? 0 : -1}
            className={`subscription-audience-tab${activeAudience === 'individual' ? ' is-selected' : ''}`}
            onClick={() => setAudience('individual')}
            onKeyDown={handleTabKeyDown}
          >
            {BILLING_COPY.audienceIndividual}
          </button>
          <button
            ref={groupTabRef}
            type="button"
            id={groupTabId}
            role="tab"
            aria-selected={activeAudience === 'group'}
            aria-controls={groupPanelId}
            tabIndex={activeAudience === 'group' ? 0 : -1}
            className={`subscription-audience-tab${activeAudience === 'group' ? ' is-selected' : ''}`}
            onClick={() => setAudience('group')}
            onKeyDown={handleTabKeyDown}
          >
            {BILLING_COPY.audienceGroup}
          </button>
        </div>
      )}

      {hasIndividualPlans && (
        <div
          id={hasGroupPlans ? individualPanelId : undefined}
          role={hasGroupPlans ? 'tabpanel' : undefined}
          aria-labelledby={hasGroupPlans ? individualTabId : undefined}
          hidden={hasGroupPlans && activeAudience !== 'individual'}
          className="subscription-picker-panel"
        >
          <ul className="subscription-picker-grid">
            {supersonicPrice && (
              <li className="subscription-picker-card">
                <div className="subscription-picker-card-header">
                  <h4 className="subscription-picker-name">Supersonic</h4>
                  <p className="subscription-picker-value">{PLAN_VALUE_LINE.supersonic}</p>
                </div>
                <PlanCardPrice
                  plans={plans}
                  plan="supersonic"
                  billingInterval={billingInterval}
                  foundersActive={foundersActive}
                  yearSavesMonth={yearSavesMonth}
                />
                <PerkList perks={SUPERSONIC_PERKS} />
                <PlanCta
                  plan="supersonic"
                  label={subscribeLabel('Supersonic', trialAvailable)}
                  busy={busy}
                  opening={opening}
                  clicked={clicked}
                  onSubscribe={(plan, e) => {
                    void subscribe(plan, e);
                  }}
                />
              </li>
            )}

            {hypersonicPlan && selectedHypersonicTier && (
              <li className="subscription-picker-card">
                <div className="subscription-picker-card-header">
                  <h4 className="subscription-picker-name">Hypersonic</h4>
                  <p className="subscription-picker-value">{PLAN_VALUE_LINE[hypersonicPlan]}</p>
                </div>
                <div className="subscription-picker-controls">
                  <div className="subscription-pill-group">
                    <span id={hypersonicBoostLabelId} className="subscription-pill-label">
                      Server boost tier
                    </span>
                    <div
                      className="subscription-pill-row"
                      role="group"
                      aria-labelledby={hypersonicBoostLabelId}
                    >
                      {hypersonicTiers.map((tier) => (
                        <button
                          key={tier}
                          type="button"
                          className={`subscription-pill${selectedHypersonicTier === tier ? ' is-selected' : ''}`}
                          aria-pressed={selectedHypersonicTier === tier}
                          onClick={() => setHypersonicTier(tier)}
                        >
                          {boostTierDisplayName(tier)}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
                <PlanCardPrice
                  plans={plans}
                  plan={hypersonicPlan}
                  billingInterval={billingInterval}
                  foundersActive={foundersActive}
                  yearSavesMonth={yearSavesMonth}
                />
                <PerkList
                  perks={[
                    'Everything in Supersonic for your account',
                    MACH_BOOST_BULLET[selectedHypersonicTier],
                    'Moveable server boost slot',
                  ]}
                />
                <PlanCta
                  plan={hypersonicPlan}
                  label={subscribeLabel(planDisplayName(hypersonicPlan) ?? 'Hypersonic', false)}
                  busy={busy}
                  opening={opening}
                  clicked={clicked}
                  onSubscribe={(plan, e) => {
                    void subscribe(plan, e);
                  }}
                />
              </li>
            )}
          </ul>
        </div>
      )}

      {hasGroupPlans && (
        <div
          id={hasIndividualPlans ? groupPanelId : undefined}
          role={hasIndividualPlans ? 'tabpanel' : undefined}
          aria-labelledby={hasIndividualPlans ? groupTabId : undefined}
          hidden={hasIndividualPlans && activeAudience !== 'group'}
          className="subscription-picker-panel"
        >
          <ul className="subscription-picker-grid">
            {wingPlan && selectedWingOption !== undefined && (
              <li className="subscription-picker-card">
                <div className="subscription-picker-card-header">
                  <h4 className="subscription-picker-name">Wing</h4>
                  <p className="subscription-picker-value">{PLAN_VALUE_LINE[wingPlan]}</p>
                </div>
                <div className="subscription-picker-controls">
                  <div className="subscription-pill-group">
                    <span id={wingBoostLabelId} className="subscription-pill-label">
                      Server boost tier
                    </span>
                    <div
                      className="subscription-pill-row"
                      role="group"
                      aria-labelledby={wingBoostLabelId}
                    >
                      {wingOptions.map((opt) => (
                        <button
                          key={opt}
                          type="button"
                          className={`subscription-pill${selectedWingOption === opt ? ' is-selected' : ''}`}
                          aria-pressed={selectedWingOption === opt}
                          onClick={() => setWingBoost(opt)}
                        >
                          {opt === 'none' ? BILLING_COPY.wingBoostNone : boostTierDisplayName(opt)}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
                <PlanCardPrice
                  plans={plans}
                  plan={wingPlan}
                  billingInterval={billingInterval}
                  foundersActive={foundersActive}
                  yearSavesMonth={yearSavesMonth}
                />
                <PerkList
                  perks={[
                    'Supersonic for you + 1 friend (2 seats)',
                    '1 GiB uploads, Studio audio & native video for both',
                    selectedWingOption === 'none'
                      ? 'Optional Mach server boost anytime'
                      : MACH_BOOST_BULLET[selectedWingOption],
                  ]}
                />
                <PlanCta
                  plan={wingPlan}
                  label={subscribeLabel(planDisplayName(wingPlan) ?? 'Wing', false)}
                  busy={busy}
                  opening={opening}
                  clicked={clicked}
                  onSubscribe={(plan, e) => {
                    void subscribe(plan, e);
                  }}
                />
              </li>
            )}

            <SquadronPickerCard
              plans={plans}
              billingInterval={billingInterval}
              foundersActive={foundersActive}
              yearSavesMonth={yearSavesMonth}
              busy={busy}
              opening={opening}
              clicked={clicked}
              onSubscribe={(plan, e) => {
                void subscribe(plan, e);
              }}
            />
          </ul>
        </div>
      )}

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
