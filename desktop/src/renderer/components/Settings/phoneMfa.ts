import { z } from 'zod';
import { fetchWithPassword, stoppedMessage } from '../../services/auth/confirmPassword';
import {
  apiFetchInContext,
  isAbortError,
  type ApiRequestContext,
} from '../../services/system/requestContext';
import type { PhoneMfaCapability, PhoneRoute } from '../../stores/ui/clientConfigStore';
import { phoneRefusalMessage } from '../Auth/phoneChallengeDelivery';
import { classifyStepUpRefusal, type StepUpRefusal } from '../../services/system/stepUpRefusal';

const routeSchema = z.enum(['text', 'whatsapp']);
// Accept only the server's MaskE164 projection, even if an unexpected response
// accidentally puts a complete number in the masked field.
const mask = z.string().regex(/^\+\*{4,11}\d{4}$/);
const statusSchema = z
  .object({
    enabled: z.boolean(),
    masked_destination: z.union([mask, z.literal('')]),
    routes: z.array(routeSchema),
    consent_version: z.string(),
    withdrawal_available: z.boolean(),
    // Keep omitted legacy data distinct from a present malformed policy answer.
    enrollment_allowed: z
      .unknown()
      .optional()
      .transform((value) => {
        if (value === undefined) return undefined;
        return typeof value === 'boolean' ? value : null;
      }),
  })
  .refine((value) => value.enabled === Boolean(value.masked_destination));

const timestamp = z.iso
  .datetime({ offset: true })
  .transform((value) => Date.parse(value))
  .pipe(z.number().finite());
const receiptSchema = z.object({
  enrollment_id: z.uuid(),
  retry_after: timestamp,
  expires_at: timestamp,
});
const operationSchema = receiptSchema.extend({
  masked_destination: mask,
  route: routeSchema,
  requires_email_code: z.boolean(),
});
const activated = z.object({ enabled: z.literal(true) });

export interface PhoneMfaStatus {
  enabled: boolean;
  maskedDestination: string;
  routes: readonly PhoneRoute[];
  consentVersion: string;
  withdrawalAvailable: boolean;
  enrollmentAllowed?: boolean | null;
}

export type PhoneEnrollmentDecision = 'legacy' | 'allowed' | 'denied' | 'unavailable';

/**
 * Returns whether a current account may begin a new phone ceremony. The
 * authenticated decision is independent from an enrolled factor and routes.
 */
export function phoneEnrollmentDecision(
  capability: PhoneMfaCapability | undefined,
  status: PhoneMfaStatus | null | undefined
): PhoneEnrollmentDecision {
  if (status?.enrollmentAllowed === false) return 'denied';
  if (!capability || !status) return 'unavailable';
  if (capability.enrollmentPolicyVersion === 1 && status.enrollmentAllowed === true) {
    return 'allowed';
  }
  if (capability.enrollmentPolicyVersion === undefined && status.enrollmentAllowed === undefined) {
    return 'legacy';
  }
  return 'unavailable';
}

export interface PhoneMfaOperation {
  enrollmentId: string;
  maskedDestination: string | null;
  route: PhoneRoute;
  retryAt: number;
  expiresAt: number;
  requiresEmailCode: boolean;
  emailDeliveryUnconfirmed: boolean;
}

export class PhoneMfaRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAt: number | null = null,
    readonly stepUpRefusal: StepUpRefusal = { kind: 'failed' }
  ) {
    super(message);
    this.name = 'PhoneMfaRequestError';
  }
}

function responseError(response: Response, body: unknown, text: string): PhoneMfaRequestError {
  const fallback = stoppedMessage(response) ?? text;
  const delay = response.headers.get('Retry-After');
  const retryAt = delay && /^\d+$/.test(delay) ? Date.now() + Number(delay) * 1000 : null;
  const refusal = classifyStepUpRefusal(response.status, body);
  // The existing classifier can carry arbitrary server text alongside the kind.
  // Keep the structured outcome but only display local copy on this surface.
  return new PhoneMfaRequestError(
    fallback,
    response.status,
    Number.isSafeInteger(retryAt) ? retryAt : null,
    'message' in refusal ? { ...refusal, message: fallback } : refusal
  );
}

async function request(
  action: '' | '/setup' | '/retry' | '/verify' | '/disable',
  context: ApiRequestContext,
  body?: Record<string, unknown>,
  password = ''
) {
  const path = '/api/v1/mfa/phone' + action;
  try {
    const response = body
      ? await fetchWithPassword(path, 'POST', body, 'password', password, context)
      : await apiFetchInContext(path, { method: 'GET', cache: 'no-store' }, context);
    const payload: unknown =
      response.status === 204 ? null : await response.json().catch(() => null);
    return { response, payload };
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw new PhoneMfaRequestError('Could not confirm the request. Check your connection.', 0);
  }
}

export async function getPhoneMfaStatus(context: ApiRequestContext): Promise<PhoneMfaStatus> {
  const { response, payload } = await request('', context);
  const status = statusSchema.safeParse(payload);
  if (response.status !== 200 || !status.success) {
    throw responseError(response, payload, 'We could not load phone verification status.');
  }
  return {
    enabled: status.data.enabled,
    maskedDestination: status.data.masked_destination,
    routes: [...new Set(status.data.routes)],
    consentVersion: status.data.consent_version,
    withdrawalAvailable: status.data.withdrawal_available,
    enrollmentAllowed: status.data.enrollment_allowed,
  };
}

async function requestOperation(
  action: '/setup' | '/retry',
  body: Record<string, unknown> & { route: PhoneRoute },
  context: ApiRequestContext,
  password?: string
): Promise<PhoneMfaOperation> {
  const { response, payload } = await request(action, context, body, password);
  // SMTP may fail after a confirmed phone send. Only a structured 503 can
  // resume that enrollment. A new setup would create a competing operation.
  const partial = response.status === 503;
  const parsed = partial
    ? receiptSchema
        .transform((receipt) => ({
          ...receipt,
          route: body.route,
          masked_destination: null,
          requires_email_code: true,
        }))
        .safeParse(payload)
    : operationSchema.safeParse(payload);
  const expectedStatus = action === '/setup' ? 201 : 202;
  if (
    !parsed.success ||
    (!partial && response.status !== expectedStatus) ||
    parsed.data.expires_at <= Date.now() ||
    (action === '/retry' && parsed.data.enrollment_id !== body.enrollment_id) ||
    parsed.data.route !== body.route
  ) {
    throw responseError(
      response,
      payload,
      phoneRefusalMessage(response.status, payload) ?? 'Phone verification could not be started.'
    );
  }
  const data = parsed.data;
  return {
    enrollmentId: data.enrollment_id,
    maskedDestination: data.masked_destination,
    route: body.route,
    retryAt: data.retry_after,
    expiresAt: data.expires_at,
    requiresEmailCode: data.requires_email_code,
    emailDeliveryUnconfirmed: partial,
  };
}

interface StepUp {
  password: string;
  mfaCode: string | undefined;
}

const mfaField = (input: StepUp) => (input.mfaCode ? { mfa_code: input.mfaCode } : {});

export function startPhoneMfaEnrollment(
  input: StepUp & { phone: string; route: PhoneRoute; consentVersion: string },
  context: ApiRequestContext
): Promise<PhoneMfaOperation> {
  return requestOperation(
    '/setup',
    {
      ...mfaField(input),
      phone: input.phone,
      route: input.route,
      consent_version: input.consentVersion,
      consented: true,
    },
    context,
    input.password
  );
}

export function retryPhoneMfaEnrollment(
  input: { enrollmentId: string; route: PhoneRoute; consentVersion?: string },
  context: ApiRequestContext
): Promise<PhoneMfaOperation> {
  return requestOperation(
    '/retry',
    {
      enrollment_id: input.enrollmentId,
      route: input.route,
      ...(input.consentVersion ? { consented: true, consent_version: input.consentVersion } : {}),
    },
    context
  );
}

export async function verifyPhoneMfaEnrollment(
  input: { enrollmentId: string; code: string; emailCode?: string },
  context: ApiRequestContext
): Promise<void> {
  const { response, payload } = await request('/verify', context, {
    enrollment_id: input.enrollmentId,
    code: input.code,
    ...(input.emailCode ? { email_code: input.emailCode } : {}),
  });
  if (response.status !== 200 || !activated.safeParse(payload).success) {
    throw responseError(response, payload, 'Phone verification could not be completed.');
  }
}

export async function disablePhoneMfa(input: StepUp, context: ApiRequestContext): Promise<void> {
  const { response, payload } = await request('/disable', context, mfaField(input), input.password);
  if (response.status !== 204) {
    throw responseError(response, payload, 'Phone verification could not be removed.');
  }
}
