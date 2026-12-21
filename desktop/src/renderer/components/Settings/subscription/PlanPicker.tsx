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

function resolveActiveAudience(
  audience: Audience,
  hasIndividualPlans: boolean,
  hasGroupPlans: boolean
): Audience {
  if (audience === 'group' && hasGroupPlans) return 'group';
  if (!hasIndividualPlans && hasGroupPlans) return 'group';
  return 'individual';
}

function resolveWingPlanId(selectedOption: WingBoostOption | undefined): PlanId | undefined {
  if (selectedOption === undefined) return undefined;
  if (selectedOption === 'none') return 'wing';
  return `wing_${selectedOption}` as PlanId;
}

function checkYearSavesMonth(plans: BillingPlans): boolean {
  const availablePlans = Array.from(new Set(plans.plans.map((p) => p.plan)));
  if (availablePlans.length === 0) return false;
  return availablePlans.every((plan) => {
    const month = findPlanPrice(plans, plan, 'month');
    const year = findPlanPrice(plans, plan, 'year');
    return month !== undefined && year !== undefined && year.unit_amount === month.unit_amount * 11;
  });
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

interface SharedCardProps {
  plans: BillingPlans;
  billingInterval: PlanInterval;
  foundersActive: boolean;
  yearSavesMonth: boolean;
  busy: boolean;
  opening: string | null;
  clicked: PlanId | null;
  onSubscribe: (plan: PlanId, e: React.MouseEvent<HTMLButtonElement>) => void;
}

const SupersonicPickerCard: React.FC<SharedCardProps & { trialAvailable: boolean }> = ({
  plans,
  billingInterval,
  foundersActive,
  yearSavesMonth,
  trialAvailable,
  busy,
  opening,
  clicked,
  onSubscribe,
}) => {
  if (!findPlanPrice(plans, 'supersonic', billingInterval)) return null;
  return (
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
        onSubscribe={onSubscribe}
      />
    </li>
  );
};

const HypersonicPickerCard: React.FC<SharedCardProps> = ({
  plans,
  billingInterval,
  foundersActive,
  yearSavesMonth,
  busy,
  opening,
  clicked,
  onSubscribe,
}) => {
  const [tier, setTier] = useState<BoostTier>('mach1');
  const tiers = BOOST_TIERS.filter(
    (t) => findPlanPrice(plans, `hypersonic_${t}` as PlanId, billingInterval) !== undefined
  );
  if (tiers.length === 0) return null;

  const selectedTier = tiers.includes(tier) ? tier : tiers[0];
  const selectedPlan = `hypersonic_${selectedTier}` as PlanId;

  return (
    <li className="subscription-picker-card">
      <div className="subscription-picker-card-header">
        <h4 className="subscription-picker-name">Hypersonic</h4>
        <p className="subscription-picker-value">{PLAN_VALUE_LINE[selectedPlan]}</p>
      </div>
      <div className="subscription-picker-controls">
        <fieldset className="subscription-pill-group">
          <legend className="subscription-pill-label">Server boost tier</legend>
          <div className="subscription-pill-row">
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
        </fieldset>
      </div>
      <PlanCardPrice
        plans={plans}
        plan={selectedPlan}
        billingInterval={billingInterval}
        foundersActive={foundersActive}
        yearSavesMonth={yearSavesMonth}
      />
      <PerkList
        perks={[
          'Everything in Supersonic for your account',
          MACH_BOOST_BULLET[selectedTier],
          'Moveable server boost slot',
        ]}
      />
      <PlanCta
        plan={selectedPlan}
        label={subscribeLabel(planDisplayName(selectedPlan) ?? 'Hypersonic', false)}
        busy={busy}
        opening={opening}
        clicked={clicked}
        onSubscribe={onSubscribe}
      />
    </li>
  );
};

const WingPickerCard: React.FC<SharedCardProps> = ({
  plans,
  billingInterval,
  foundersActive,
  yearSavesMonth,
  busy,
  opening,
  clicked,
  onSubscribe,
}) => {
  const [wingBoost, setWingBoost] = useState<WingBoostOption>('none');
  const wingNoneAvailable = findPlanPrice(plans, 'wing', billingInterval) !== undefined;
  const wingMachTiers = BOOST_TIERS.filter(
    (t) => findPlanPrice(plans, `wing_${t}` as PlanId, billingInterval) !== undefined
  );
  const wingOptions: WingBoostOption[] = [
    ...(wingNoneAvailable ? (['none'] as const) : []),
    ...wingMachTiers,
  ];
  const selectedOption = wingOptions.includes(wingBoost) ? wingBoost : wingOptions[0];
  const wingPlan = resolveWingPlanId(selectedOption);
  if (!wingPlan || selectedOption === undefined) return null;

  return (
    <li className="subscription-picker-card">
      <div className="subscription-picker-card-header">
        <h4 className="subscription-picker-name">Wing</h4>
        <p className="subscription-picker-value">{PLAN_VALUE_LINE[wingPlan]}</p>
      </div>
      <div className="subscription-picker-controls">
        <fieldset className="subscription-pill-group">
          <legend className="subscription-pill-label">Server boost tier</legend>
          <div className="subscription-pill-row">
            {wingOptions.map((opt) => (
              <button
                key={opt}
                type="button"
                className={`subscription-pill${selectedOption === opt ? ' is-selected' : ''}`}
                aria-pressed={selectedOption === opt}
                onClick={() => setWingBoost(opt)}
              >
                {opt === 'none' ? BILLING_COPY.wingBoostNone : boostTierDisplayName(opt)}
              </button>
            ))}
          </div>
        </fieldset>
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
          selectedOption === 'none'
            ? 'Optional Mach server boost anytime'
            : MACH_BOOST_BULLET[selectedOption],
        ]}
      />
      <PlanCta
        plan={wingPlan}
        label={subscribeLabel(planDisplayName(wingPlan) ?? 'Wing', false)}
        busy={busy}
        opening={opening}
        clicked={clicked}
        onSubscribe={onSubscribe}
      />
    </li>
  );
};

const SquadronPickerCard: React.FC<SharedCardProps> = ({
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
        <fieldset className="subscription-pill-group">
          <legend className="subscription-pill-label">Squadron size</legend>
          <div className="subscription-pill-row">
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
        </fieldset>

        <fieldset className="subscription-pill-group">
          <legend className="subscription-pill-label">Server boost tier</legend>
          <div className="subscription-pill-row">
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
        </fieldset>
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
  const busy = opening !== null || pending;

  const foundersActive = plans.founders.active;
  const yearSavesMonth = checkYearSavesMonth(plans);
  const foundersEnd = foundersActive ? formatExpiry(plans.founders.ends_at) : undefined;

  const hasIndividualPlans =
    findPlanPrice(plans, 'supersonic', billingInterval) !== undefined ||
    BOOST_TIERS.some(
      (t) => findPlanPrice(plans, `hypersonic_${t}` as PlanId, billingInterval) !== undefined
    );

  const hasGroupPlans =
    findPlanPrice(plans, 'wing', billingInterval) !== undefined ||
    BOOST_TIERS.some(
      (t) => findPlanPrice(plans, `wing_${t}` as PlanId, billingInterval) !== undefined
    ) ||
    SQUADRON_SIZES.some((s) =>
      BOOST_TIERS.some(
        (t) => findPlanPrice(plans, squadronPlanId(s.key, t), billingInterval) !== undefined
      )
    );

  const activeAudience = resolveActiveAudience(audience, hasIndividualPlans, hasGroupPlans);
  const showAudienceTabs = hasIndividualPlans && hasGroupPlans;

  const subscribe = async (plan: PlanId, e: React.MouseEvent<HTMLButtonElement>): Promise<void> => {
    if (busy) return;
    const trigger = e.currentTarget;
    setClicked(plan);
    await startCheckout(plan, billingInterval);
    setClicked(null);
    if (trigger.isConnected) trigger.focus();
  };

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>): void => {
    if (!showAudienceTabs) return;
    const keyMap: Record<string, Audience> = {
      Home: 'individual',
      End: 'group',
      ArrowLeft: activeAudience === 'individual' ? 'group' : 'individual',
      ArrowRight: activeAudience === 'individual' ? 'group' : 'individual',
    };
    const next = keyMap[e.key];
    if (!next) return;
    e.preventDefault();
    setAudience(next);
    if (next === 'individual') individualTabRef.current?.focus();
    else groupTabRef.current?.focus();
  };

  const sharedCardProps: SharedCardProps = {
    plans,
    billingInterval,
    foundersActive,
    yearSavesMonth,
    busy,
    opening,
    clicked,
    onSubscribe: (plan, e) => {
      void subscribe(plan, e);
    },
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

      {showAudienceTabs && (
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
          id={showAudienceTabs ? individualPanelId : undefined}
          role={showAudienceTabs ? 'tabpanel' : undefined}
          aria-labelledby={showAudienceTabs ? individualTabId : undefined}
          hidden={showAudienceTabs && activeAudience !== 'individual'}
          className="subscription-picker-panel"
        >
          <ul className="subscription-picker-grid">
            <SupersonicPickerCard {...sharedCardProps} trialAvailable={trialAvailable} />
            <HypersonicPickerCard {...sharedCardProps} />
          </ul>
        </div>
      )}

      {hasGroupPlans && (
        <div
          id={showAudienceTabs ? groupPanelId : undefined}
          role={showAudienceTabs ? 'tabpanel' : undefined}
          aria-labelledby={showAudienceTabs ? groupTabId : undefined}
          hidden={showAudienceTabs && activeAudience !== 'group'}
          className="subscription-picker-panel"
        >
          <ul className="subscription-picker-grid">
            <WingPickerCard {...sharedCardProps} />
            <SquadronPickerCard {...sharedCardProps} />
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
