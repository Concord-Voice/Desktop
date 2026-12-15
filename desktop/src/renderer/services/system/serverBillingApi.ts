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
  can_setup_subscription: z.boolean(),
  subscription: ServerSubscriptionStatusSchema.nullable(),
});

export type ServerSubscriptionStatus = z.infer<typeof ServerSubscriptionStatusSchema>;
export type ServerBillingStatusResponse = z.infer<typeof ServerBillingStatusResponseSchema>;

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
