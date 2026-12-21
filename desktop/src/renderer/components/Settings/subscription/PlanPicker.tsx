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

interface PillOption<T extends string> {
  value: T;
  label: string;
}

function PillSelector<T extends string>({
  legend,
  options,
  selected,
  onSelect,
}: {
  legend: string;
  options: readonly PillOption<T>[];
  selected: T;
  onSelect: (value: T) => void;
}): React.JSX.Element {
  return (
    <fieldset className="subscription-pill-group">
      <legend className="subscription-pill-label">{legend}</legend>
      <div className="subscription-pill-row">
        {options.map((opt) => (
          <button
            key={opt.value}
            type="button"
            className={`subscription-pill${selected === opt.value ? ' is-selected' : ''}`}
            aria-pressed={selected === opt.value}
            onClick={() => onSelect(opt.value)}
          >
            {opt.label}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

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

interface PlanCardShellProps extends SharedCardProps {
  title: string;
  plan: PlanId;
  ctaLabel: string;
  perks: readonly string[];
  controls?: React.ReactNode;
}

const PlanCardShell: React.FC<PlanCardShellProps> = ({
  title,
  plan,
  ctaLabel,
  perks,
  controls,
  plans,
  billingInterval,
  foundersActive,
  yearSavesMonth,
  busy,
  opening,
  clicked,
  onSubscribe,
}) => (
  <li className="subscription-picker-card">
    <div className="subscription-picker-card-header">
      <h4 className="subscription-picker-name">{title}</h4>
      <p className="subscription-picker-value">{PLAN_VALUE_LINE[plan]}</p>
    </div>
    {controls ? <div className="subscription-picker-controls">{controls}</div> : null}
    <PlanCardPrice
      plans={plans}
      plan={plan}
      billingInterval={billingInterval}
      foundersActive={foundersActive}
      yearSavesMonth={yearSavesMonth}
    />
    <ul className="subscription-picker-perks">
      {perks.map((perk) => (
        <li key={perk} className="subscription-picker-perk">
          <Check size={14} className="subscription-picker-perk-icon" aria-hidden="true" />
          <span>{perk}</span>
        </li>
      ))}
    </ul>
    <button
      type="button"
      className="subscription-button subscription-button--primary"
      aria-disabled={busy}
      onClick={(e) => onSubscribe(plan, e)}
    >
      {opening === 'checkout' && clicked === plan ? BILLING_COPY.openingCheckout : ctaLabel}
    </button>
  </li>
);

const SupersonicPickerCard: React.FC<SharedCardProps & { trialAvailable: boolean }> = ({
  trialAvailable,
  ...shared
}) => {
  if (!findPlanPrice(shared.plans, 'supersonic', shared.billingInterval)) return null;
  return (
    <PlanCardShell
      {...shared}
      title="Supersonic"
      plan="supersonic"
      ctaLabel={subscribeLabel('Supersonic', trialAvailable)}
      perks={SUPERSONIC_PERKS}
    />
  );
};

const HypersonicPickerCard: React.FC<SharedCardProps> = (shared) => {
  const [tier, setTier] = useState<BoostTier>('mach1');
  const tiers = BOOST_TIERS.filter(
    (t) =>
      findPlanPrice(shared.plans, `hypersonic_${t}` as PlanId, shared.billingInterval) !== undefined
  );
  if (tiers.length === 0) return null;

  const selectedTier = tiers.includes(tier) ? tier : tiers[0];
  const selectedPlan = `hypersonic_${selectedTier}` as PlanId;

  return (
    <PlanCardShell
      {...shared}
      title="Hypersonic"
      plan={selectedPlan}
      ctaLabel={subscribeLabel(planDisplayName(selectedPlan) ?? 'Hypersonic', false)}
      controls={
        <PillSelector
          legend="Server boost tier"
          options={tiers.map((t) => ({ value: t, label: boostTierDisplayName(t) }))}
          selected={selectedTier}
          onSelect={setTier}
        />
      }
      perks={[
        'Everything in Supersonic for your account',
        MACH_BOOST_BULLET[selectedTier],
        'Moveable server boost slot',
      ]}
    />
  );
};

const WingPickerCard: React.FC<SharedCardProps> = (shared) => {
  const [wingBoost, setWingBoost] = useState<WingBoostOption>('none');
  const wingNoneAvailable =
    findPlanPrice(shared.plans, 'wing', shared.billingInterval) !== undefined;
  const wingMachTiers = BOOST_TIERS.filter(
    (t) => findPlanPrice(shared.plans, `wing_${t}` as PlanId, shared.billingInterval) !== undefined
  );
  const wingOptions: WingBoostOption[] = [
    ...(wingNoneAvailable ? (['none'] as const) : []),
    ...wingMachTiers,
  ];
  const selectedOption = wingOptions.includes(wingBoost) ? wingBoost : wingOptions[0];
  const wingPlan = resolveWingPlanId(selectedOption);
  if (!wingPlan || selectedOption === undefined) return null;

  return (
    <PlanCardShell
      {...shared}
      title="Wing"
      plan={wingPlan}
      ctaLabel={subscribeLabel(planDisplayName(wingPlan) ?? 'Wing', false)}
      controls={
        <PillSelector
          legend="Server boost tier"
          options={wingOptions.map((opt) => ({
            value: opt,
            label: opt === 'none' ? BILLING_COPY.wingBoostNone : boostTierDisplayName(opt),
          }))}
          selected={selectedOption}
          onSelect={setWingBoost}
        />
      }
      perks={[
        'Supersonic for you + 1 friend (2 seats)',
        '1 GiB uploads, Studio audio & native video for both',
        selectedOption === 'none'
          ? 'Optional Mach server boost anytime'
          : MACH_BOOST_BULLET[selectedOption],
      ]}
    />
  );
};

const SquadronPickerCard: React.FC<SharedCardProps> = (shared) => {
  const [size, setSize] = useState<SquadronSize>('squadron4');
  const [tier, setTier] = useState<BoostTier>('mach2');

  const availableSizes = SQUADRON_SIZES.filter((s) =>
    BOOST_TIERS.some(
      (t) =>
        findPlanPrice(shared.plans, squadronPlanId(s.key, t), shared.billingInterval) !== undefined
    )
  );
  if (availableSizes.length === 0) return null;

  const selectedSizeEntry = availableSizes.find((s) => s.key === size) ?? availableSizes[0];
  const selectedSize = selectedSizeEntry.key;
  const tiers = BOOST_TIERS.filter(
    (t) =>
      findPlanPrice(shared.plans, squadronPlanId(selectedSize, t), shared.billingInterval) !==
      undefined
  );
  if (tiers.length === 0) return null;

  const defaultTier = tiers.includes('mach2') ? 'mach2' : tiers[0];
  const selectedTier = tiers.includes(tier) ? tier : defaultTier;
  const selectedPlan = squadronPlanId(selectedSize, selectedTier);
  if (!findPlanPrice(shared.plans, selectedPlan, shared.billingInterval)) return null;

  return (
    <PlanCardShell
      {...shared}
      title="Squadron"
      plan={selectedPlan}
      ctaLabel={subscribeLabel(planDisplayName(selectedPlan) ?? 'Squadron', false)}
      controls={
        <>
          <PillSelector
            legend="Squadron size"
            options={availableSizes.map((s) => ({ value: s.key, label: s.shortLabel }))}
            selected={selectedSize}
            onSelect={setSize}
          />
          <PillSelector
            legend="Server boost tier"
            options={tiers.map((t) => ({ value: t, label: boostTierDisplayName(t) }))}
            selected={selectedTier}
            onSelect={setTier}
          />
        </>
      }
      perks={[
        selectedSizeEntry.seatsSummary,
        MACH_BOOST_BULLET[selectedTier],
        'Centralized seat roster & moveable boost slot',
      ]}
    />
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
