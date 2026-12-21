import { z } from 'zod';
import { apiFetch } from './apiClient';
import { apiFetchInContext, type ApiRequestContext } from './requestContext';

export type ServerBoostPlan = 'mach1' | 'mach2' | 'mach3';
export type BillingInterval = 'month' | 'year';

export const ServerPlanEntrySchema = z.object({
  plan: z.enum(['mach1', 'mach2', 'mach3']),
  interval: z.enum(['month', 'year']),
  currency: z.string(),
  unit_amount: z.number(),
  founders_unit_amount: z.number().optional(),
  trial_days: z.number(),
});

export const ServerPlansResponseSchema = z.object({
  purchase_available: z.boolean(),
  founders: z.object({
    active: z.boolean(),
    ends_at: z.string().nullable().optional(),
  }),
  plans: z.array(ServerPlanEntrySchema),
});

export type ServerPlanEntry = z.infer<typeof ServerPlanEntrySchema>;
export type ServerPlansResponse = z.infer<typeof ServerPlansResponseSchema>;

export const ServerTierSchema = z.enum(['groundspeed', 'mach1', 'mach2', 'mach3', 'selfhost']);

export const ServerSubscriptionStatusSchema = z.object({
  tier: ServerTierSchema,
  status: z.string(),
  source: z.string(),
  current_period_start: z.string().nullable().optional(),
  current_period_end: z.string().nullable().optional(),
  cancel_at_period_end: z.boolean(),
  is_payer: z.boolean(),
  can_open_portal: z.boolean(),
  can_cancel_at_period_end: z.boolean(),
});

export const ServerBillingStatusResponseSchema = z.object({
  server_id: z.string(),
  tier: ServerTierSchema,
  allow_role_subscription_management: z.boolean(),
  allow_afterburner: z.boolean().optional(),
  can_setup_subscription: z.boolean(),
  subscription: ServerSubscriptionStatusSchema.nullable(),
});

export type AfterburnerTier = 'mach2' | 'mach3';

export const AfterburnerPoolStateSchema = z.enum([
  'pledging',
  'activating',
  'active',
  'dissolving',
  'dissolved',
  'canceled',
]);
export type AfterburnerPoolState = z.infer<typeof AfterburnerPoolStateSchema>;

export const AfterburnerPledgeStateSchema = z.enum([
  'setup_pending',
  'pledged',
  'queued_next_cycle',
  'active',
  'canceling',
  'canceled',
  'expired',
  'payment_failed',
]);
export type AfterburnerPledgeState = z.infer<typeof AfterburnerPledgeStateSchema>;

export const AfterburnerPoolSchema = z.object({
  pool_id: z.string(),
  target_tier: z.enum(['mach2', 'mach3']),
  target_net_cents: z.number(),
  min_pledge_net_cents: z.number(),
  founders_pricing: z.boolean(),
  state: AfterburnerPoolStateSchema,
  funded_net_cents: z.number(),
  contributor_count: z.number(),
  dissolve_at_cycle_end: z.boolean(),
  current_cycle_start: z.string().nullable().optional(),
  current_cycle_end: z.string().nullable().optional(),
  dissolve_reason: z.string().nullable().optional(),
});
export type AfterburnerPool = z.infer<typeof AfterburnerPoolSchema>;

export const AfterburnerPledgeSchema = z.object({
  pledge_id: z.string(),
  pledge_net_cents: z.number(),
  charge_gross_cents: z.number(),
  state: AfterburnerPledgeStateSchema,
  cancel_at_period_end: z.boolean(),
});
export type AfterburnerPledge = z.infer<typeof AfterburnerPledgeSchema>;

export const AfterburnerStatusResponseSchema = z.object({
  server_id: z.string(),
  allow_afterburner: z.boolean(),
  can_initiate: z.boolean(),
  founders_pricing: z.boolean(),
  min_pledge_net_cents: z.number(),
  tiers: z.object({
    mach2: z.object({ target_net_cents: z.number() }),
    mach3: z.object({ target_net_cents: z.number() }),
  }),
  pool: AfterburnerPoolSchema.nullable(),
  my_pledge: AfterburnerPledgeSchema.nullable(),
});
export type AfterburnerStatusResponse = z.infer<typeof AfterburnerStatusResponseSchema>;

export const CreateAfterburnerPoolResponseSchema = z.object({
  pool_id: z.string(),
  server_id: z.string(),
  target_tier: z.enum(['mach2', 'mach3']),
  target_net_cents: z.number(),
  min_pledge_net_cents: z.number(),
  founders_pricing: z.boolean(),
  state: AfterburnerPoolStateSchema,
});
export type CreateAfterburnerPoolResponse = z.infer<typeof CreateAfterburnerPoolResponseSchema>;

export const CreateAfterburnerPledgeResponseSchema = z.object({
  pledge_id: z.string(),
  pledge_net_cents: z.number(),
  charge_gross_cents: z.number(),
  url: z
    .string()
    .url()
    .refine((u) => u.startsWith('https://'), 'Expected HTTPS URL'),
  expires_at: z.string().optional(),
});
export type CreateAfterburnerPledgeResponse = z.infer<typeof CreateAfterburnerPledgeResponseSchema>;

export type ServerSubscriptionStatus = z.infer<typeof ServerSubscriptionStatusSchema>;
export type ServerBillingStatusResponse = z.infer<typeof ServerBillingStatusResponseSchema>;

const BoosterAvatarUrlSchema = z
  .string()
  .refine(
    (u) =>
      u.startsWith('/api/v1/media/') ||
      u.startsWith('data:image/') ||
      u.startsWith('https://') ||
      u.startsWith('http://'),
    'Expected valid media URL'
  );

export const BoosterCreditSchema = z.object({
  display_name: z.string(),
  avatar_url: BoosterAvatarUrlSchema.nullable(),
});
export type BoosterCredit = z.infer<typeof BoosterCreditSchema>;

export const ServerBoostSummaryResponseSchema = z.object({
  server_id: z.string().uuid(),
  tier: ServerTierSchema,
  source: z.enum(['none', 'stripe', 'bundle_slot', 'afterburner', 'code']),
  status: z.string().nullable(),
  current_period_end: z.string().nullable(),
  cancel_at_period_end: z.boolean(),
  show_booster_credit: z.boolean(),
  booster: BoosterCreditSchema.nullable(),
  is_payer: z.boolean(),
  can_toggle_credit: z.boolean(),
  can_manage_boost: z.boolean(),
  allow_afterburner: z.boolean(),
  can_initiate_afterburner: z.boolean(),
  founders_pricing: z.boolean(),
  min_pledge_net_cents: z.number().int().nonnegative(),
  afterburner_tiers: z.object({
    mach2: z.object({ target_net_cents: z.number().int().nonnegative() }),
    mach3: z.object({ target_net_cents: z.number().int().nonnegative() }),
  }),
  afterburner_pool: AfterburnerPoolSchema.nullable(),
  my_pledge: AfterburnerPledgeSchema.nullable(),
});
export type ServerBoostSummaryResponse = z.infer<typeof ServerBoostSummaryResponseSchema>;

export const UpdateServerBoostCreditResponseSchema = z.object({
  server_id: z.string(),
  show_booster_credit: z.boolean(),
});
export type UpdateServerBoostCreditResponse = z.infer<
  typeof UpdateServerBoostCreditResponseSchema
>;

const SessionUrlResponseSchema = z.object({
  url: z
    .string()
    .url()
    .refine((u) => u.startsWith('https://'), 'Expected HTTPS URL'),
  expires_at: z.string().optional(),
});

const CancelResponseSchema = z.object({
  server_id: z.string(),
  subscription: ServerSubscriptionStatusSchema.nullable(),
});

export class ServerBillingApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly mfaRequired?: boolean;
  readonly rawBody?: unknown;

  constructor(
    message: string,
    status: number,
    code?: string,
    mfaRequired?: boolean,
    rawBody?: unknown
  ) {
    super(message);
    this.name = 'ServerBillingApiError';
    this.status = status;
    this.code = code;
    this.mfaRequired = mfaRequired;
    this.rawBody = rawBody;
  }
}

async function throwBillingError(res: Response, fallback: string): Promise<never> {
  let message = fallback;
  let code: string | undefined;
  let mfaRequired: boolean | undefined;
  let rawBody: unknown;
  try {
    rawBody = await res.json();
    if (rawBody && typeof rawBody === 'object') {
      const obj = rawBody as Record<string, unknown>;
      if (typeof obj.error === 'string' && obj.error.length > 0) message = obj.error;
      if (typeof obj.code === 'string' && obj.code.length > 0) code = obj.code;
      if (obj.mfa_required === true) mfaRequired = true;
    }
  } catch {
    // non-JSON response
  }
  throw new ServerBillingApiError(message, res.status, code, mfaRequired, rawBody);
}

function billingFetch(
  path: string,
  init?: RequestInit,
  context?: ApiRequestContext
): Promise<Response> {
  if (context) {
    return apiFetchInContext(path, init ?? {}, context);
  }
  return init ? apiFetch(path, init) : apiFetch(path);
}

export async function fetchServerPlans(): Promise<ServerPlansResponse> {
  const res = await apiFetch('/api/v1/billing/server-plans');
  if (!res.ok) {
    return throwBillingError(res, `Failed to load server plans (${res.status})`);
  }
  return ServerPlansResponseSchema.parse(await res.json());
}

export async function fetchServerBillingStatus(
  serverId: string,
  context?: ApiRequestContext
): Promise<ServerBillingStatusResponse> {
  const res = await billingFetch(
    `/api/v1/servers/${encodeURIComponent(serverId)}/billing/status`,
    undefined,
    context
  );
  if (!res.ok) {
    return throwBillingError(res, `Failed to load server billing status (${res.status})`);
  }
  return ServerBillingStatusResponseSchema.parse(await res.json());
}

export async function createServerCheckoutSession(
  serverId: string,
  plan: ServerBoostPlan,
  interval: BillingInterval,
  mfaCode?: string,
  context?: ApiRequestContext
): Promise<{ url: string; expires_at?: string }> {
  const res = await billingFetch(
    `/api/v1/servers/${encodeURIComponent(serverId)}/billing/checkout-session`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ plan, interval, ...(mfaCode ? { mfa_code: mfaCode } : {}) }),
    },
    context
  );
  if (!res.ok) {
    return throwBillingError(res, `Failed to start server checkout (${res.status})`);
  }
  return SessionUrlResponseSchema.parse(await res.json());
}

export async function createServerPortalSession(
  serverId: string,
  context?: ApiRequestContext
): Promise<{ url: string }> {
  const res = await billingFetch(
    `/api/v1/servers/${encodeURIComponent(serverId)}/billing/portal-session`,
    {
      method: 'POST',
    },
    context
  );
  if (!res.ok) {
    return throwBillingError(res, `Failed to open billing portal (${res.status})`);
  }
  return SessionUrlResponseSchema.parse(await res.json());
}

export async function cancelServerSubscription(
  serverId: string,
  mfaCode?: string,
  context?: ApiRequestContext
): Promise<ServerSubscriptionStatus | null> {
  const res = await billingFetch(
    `/api/v1/servers/${encodeURIComponent(serverId)}/billing/cancel`,
    {
      method: 'POST',
      ...(mfaCode
        ? {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mfa_code: mfaCode }),
          }
        : {}),
    },
    context
  );
  if (!res.ok) {
    return throwBillingError(res, `Failed to cancel server subscription (${res.status})`);
  }
  return CancelResponseSchema.parse(await res.json()).subscription;
}

/**
 * Computes the smallest integer-cent gross charge G such that
 * G - (roundHalfUp(G * 29 / 1000) + 30) >= netCents, matching the control
 * plane's Stripe 2.9% + $0.30 fee pass-through calculation.
 */
export function computeAfterburnerGrossChargeCents(netCents: number): number {
  const target = Math.trunc(netCents);
  if (!Number.isSafeInteger(target) || target <= 0 || target > 100_000_000) return 0;
  let g = Math.floor(((target + 30) * 1000 - 500) / 971);
  if (g < target + 30) {
    g = target + 30;
  }
  while (g - (Math.floor((g * 29 + 500) / 1000) + 30) < target) {
    g++;
  }
  return g;
}

export async function fetchAfterburnerStatus(
  serverId: string,
  context?: ApiRequestContext
): Promise<AfterburnerStatusResponse> {
  const res = await billingFetch(
    `/api/v1/servers/${encodeURIComponent(serverId)}/afterburner`,
    undefined,
    context
  );
  if (!res.ok) {
    return throwBillingError(res, `Failed to load Afterburner status (${res.status})`);
  }
  return AfterburnerStatusResponseSchema.parse(await res.json());
}

export async function createAfterburnerPool(
  serverId: string,
  targetTier: AfterburnerTier,
  mfaCode?: string,
  context?: ApiRequestContext
): Promise<CreateAfterburnerPoolResponse> {
  const res = await billingFetch(
    `/api/v1/servers/${encodeURIComponent(serverId)}/afterburner/pools`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target_tier: targetTier, ...(mfaCode ? { mfa_code: mfaCode } : {}) }),
    },
    context
  );
  if (!res.ok) {
    return throwBillingError(res, `Failed to create Afterburner pool (${res.status})`);
  }
  return CreateAfterburnerPoolResponseSchema.parse(await res.json());
}

export async function cancelAfterburnerPool(
  serverId: string,
  poolId: string,
  mfaCode?: string,
  context?: ApiRequestContext
): Promise<void> {
  const res = await billingFetch(
    `/api/v1/servers/${encodeURIComponent(serverId)}/afterburner/pools/${encodeURIComponent(poolId)}`,
    {
      method: 'DELETE',
      ...(mfaCode
        ? {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mfa_code: mfaCode }),
          }
        : {}),
    },
    context
  );
  if (!res.ok) {
    return throwBillingError(res, `Failed to cancel Afterburner pool (${res.status})`);
  }
}

export async function createAfterburnerPledge(
  serverId: string,
  poolId: string,
  pledgeNetCents: number,
  context?: ApiRequestContext
): Promise<CreateAfterburnerPledgeResponse> {
  const res = await billingFetch(
    `/api/v1/servers/${encodeURIComponent(serverId)}/afterburner/pools/${encodeURIComponent(poolId)}/pledges`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pledge_net_cents: pledgeNetCents }),
    },
    context
  );
  if (!res.ok) {
    return throwBillingError(res, `Failed to create Afterburner pledge (${res.status})`);
  }
  return CreateAfterburnerPledgeResponseSchema.parse(await res.json());
}

export async function withdrawAfterburnerPledge(
  serverId: string,
  poolId: string,
  context?: ApiRequestContext
): Promise<void> {
  const res = await billingFetch(
    `/api/v1/servers/${encodeURIComponent(serverId)}/afterburner/pools/${encodeURIComponent(poolId)}/pledges/me`,
    {
      method: 'DELETE',
    },
    context
  );
  if (!res.ok) {
    return throwBillingError(res, `Failed to withdraw Afterburner pledge (${res.status})`);
  }
}

export async function fetchServerBoostSummary(
  serverId: string,
  context?: ApiRequestContext
): Promise<ServerBoostSummaryResponse> {
  const res = await billingFetch(
    `/api/v1/servers/${encodeURIComponent(serverId)}/boost-summary`,
    undefined,
    context
  );
  if (!res.ok) {
    return throwBillingError(res, `Failed to load server boost summary (${res.status})`);
  }
  return ServerBoostSummaryResponseSchema.parse(await res.json());
}

export async function updateServerBoostCredit(
  serverId: string,
  showBoosterCredit: boolean,
  context?: ApiRequestContext
): Promise<UpdateServerBoostCreditResponse> {
  const res = await billingFetch(
    `/api/v1/servers/${encodeURIComponent(serverId)}/boost-credit`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ show_booster_credit: showBoosterCredit }),
    },
    context
  );
  if (!res.ok) {
    return throwBillingError(res, `Failed to update booster credit (${res.status})`);
  }
  return UpdateServerBoostCreditResponseSchema.parse(await res.json());
}
