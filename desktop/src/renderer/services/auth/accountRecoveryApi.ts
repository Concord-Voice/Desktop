/**
 * Account Recovery & Secondary MFA Step-Up API Contracts (#606)
 *
 * Zod v4 schemas, normalizers, error-code extractors, and thin fetch wrappers
 * matching Self-Hosted #936 / #937 1:1.
 *
 * All helpers fail closed: malformed server payloads never produce permissive
 * results, and `buildRecoveryPortalUrl` enforces strict HTTPS (loopback HTTP
 * only when explicitly permitted or in dev builds).
 */
import { z } from 'zod';
import { apiFetch, safeJson } from '../system/apiClient';
import type { ApiRequestContext } from '../system/requestContext';
import type { PhoneMfaOffer } from '../../../shared/phoneMfaOffer';

export type { PhoneMfaOffer };

// ─── Constants ────────────────────────────────────────────────────────

const SECONDARY_MFA_SEND_PATH = '/api/v1/users/me/account-change/secondary-mfa/send';
const FORGOT_PASSWORD_SEND_CODE_PATH = '/api/v1/users/me/password/forgot/send-code';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

// ─── Schemas & Types ──────────────────────────────────────────────────

export const SecondaryMFAMethodSchema = z.enum(['totp', 'webauthn', 'backup_email', 'phone']);
export type SecondaryMFAMethod = z.infer<typeof SecondaryMFAMethodSchema>;

export const MaskedBackupEmailOfferSchema = z.object({
  id: z.string(),
  masked_email: z.string(),
});
export type MaskedBackupEmailOffer = z.infer<typeof MaskedBackupEmailOfferSchema>;

/**
 * Mirrors `phoneMfaOffer` in `src/shared/phoneMfaOffer.ts` so the exact same
 * structural constraint is enforced inside `SecondaryMFARequiredBodySchema`.
 */
export const PhoneMfaOfferSchema: z.ZodType<PhoneMfaOffer> = z.strictObject({
  masked_destination: z.string().regex(/^\+\*{4,11}\d{4}$/),
  routes: z
    .array(z.enum(['text', 'whatsapp']))
    .min(1)
    .max(2)
    .refine((routes) => new Set(routes).size === routes.length),
});

export const SecondaryMFARequiredBodySchema = z.object({
  error: z.string(),
  code: z.literal('secondary_mfa_required'),
  secondary_challenge_id: z.string(),
  secondary_methods: z.array(SecondaryMFAMethodSchema),
  webauthn_purpose: z.string(),
  backup_emails: z.array(MaskedBackupEmailOfferSchema),
  phone_mfa: PhoneMfaOfferSchema.nullable().optional(),
});
export type SecondaryMFARequiredBody = z.infer<typeof SecondaryMFARequiredBodySchema>;

/**
 * Accepts either `error_code: 'account_in_recovery'` or `code: 'account_in_recovery'`
 * (or both) and normalizes both fields to `'account_in_recovery'`.
 */
export const AccountInRecoveryErrorBodySchema = z
  .object({
    error: z.string().optional(),
    code: z.string().optional(),
    error_code: z.string().optional(),
  })
  .refine(
    (data) => data.code === 'account_in_recovery' || data.error_code === 'account_in_recovery',
    { message: 'Expected account_in_recovery error code' }
  )
  .transform((data) => ({
    error: data.error ?? '',
    code: 'account_in_recovery' as const,
    error_code: 'account_in_recovery' as const,
  }));
export type AccountInRecoveryErrorBody = z.infer<typeof AccountInRecoveryErrorBodySchema>;

export const PostRecoveryCooldownErrorBodySchema = z.object({
  error: z.string(),
  code: z.literal('post_recovery_cooldown'),
  cooldown_until: z.string(),
});
export type PostRecoveryCooldownErrorBody = z.infer<typeof PostRecoveryCooldownErrorBodySchema>;

export const AccountRecoveryInProgressErrorBodySchema = z.object({
  error: z.string(),
  code: z.literal('account_recovery_in_progress'),
});
export type AccountRecoveryInProgressErrorBody = z.infer<
  typeof AccountRecoveryInProgressErrorBodySchema
>;

export interface SendSecondaryMFARequest {
  challenge_id: string;
  method: 'backup_email' | 'phone';
  backup_email_id?: string;
  route?: 'text' | 'whatsapp';
}

export const SendSecondaryMFAResponseSchema = z.object({
  sent: z.literal(true),
  method: z.enum(['backup_email', 'phone']),
  expires_at: z.string(),
  retry_after: z.string(),
});
export type SendSecondaryMFAResponse = z.infer<typeof SendSecondaryMFAResponseSchema>;

export const ForgotPasswordSendCodeResponseSchema = z.object({
  challenge_id: z.string(),
  masked_email: z.string(),
  expires_at: z.string(),
});
export type ForgotPasswordSendCodeResponse = z.infer<typeof ForgotPasswordSendCodeResponseSchema>;

export type SupplementalMFACredential =
  | { method: 'email_code'; challenge_id: string; code: string }
  | { method: 'totp' | 'webauthn'; code: string }
  | { method: 'sso_reauth'; sso_reauth_token: string };

export interface SecondaryMFACredential {
  method: SecondaryMFAMethod;
  code: string;
}

// ─── Error Type ───────────────────────────────────────────────────────

export class AccountRecoveryApiError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly body: unknown;

  constructor(message: string, status: number, code: string | null, body: unknown) {
    super(message);
    this.name = 'AccountRecoveryApiError';
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

// ─── Parsing / Classification Helpers ─────────────────────────────────

export function isAccountInRecoveryBody(body: unknown): boolean {
  return AccountInRecoveryErrorBodySchema.safeParse(body).success;
}

export function parsePostRecoveryCooldown(body: unknown): string | null {
  const parsed = PostRecoveryCooldownErrorBodySchema.safeParse(body);
  return parsed.success ? parsed.data.cooldown_until : null;
}

export function isAccountRecoveryInProgressBody(body: unknown): boolean {
  return AccountRecoveryInProgressErrorBodySchema.safeParse(body).success;
}

export function parseSecondaryMfaRequired(body: unknown): SecondaryMFARequiredBody | null {
  const parsed = SecondaryMFARequiredBodySchema.safeParse(body);
  return parsed.success ? parsed.data : null;
}

export function extractRefusalCode(body: unknown): string | null {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  if (typeof record.code === 'string' && record.code.length > 0) return record.code;
  if (typeof record.error_code === 'string' && record.error_code.length > 0) {
    return record.error_code;
  }
  return null;
}

function extractErrorMessage(body: unknown, fallback: string): string {
  if (body !== null && typeof body === 'object' && !Array.isArray(body)) {
    const record = body as Record<string, unknown>;
    if (typeof record.error === 'string' && record.error.length > 0) return record.error;
  }
  return fallback;
}

// ─── API Requests ─────────────────────────────────────────────────────

export interface AccountRecoveryRequestOptions {
  context?: ApiRequestContext;
  signal?: AbortSignal;
}

function buildFetchOpts(opts?: AccountRecoveryRequestOptions): { context?: ApiRequestContext } {
  return opts?.context === undefined ? {} : { context: opts.context };
}

export async function sendSecondaryMfaCode(
  req: SendSecondaryMFARequest,
  opts?: AccountRecoveryRequestOptions
): Promise<SendSecondaryMFAResponse> {
  const res = await apiFetch(
    SECONDARY_MFA_SEND_PATH,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
      ...(opts?.signal === undefined ? {} : { signal: opts.signal }),
    },
    buildFetchOpts(opts)
  );

  const body: unknown = await safeJson(res).catch(() => null);
  if (!res.ok) {
    const code = extractRefusalCode(body);
    const message = extractErrorMessage(
      body,
      `Failed to send secondary MFA code (HTTP ${res.status})`
    );
    throw new AccountRecoveryApiError(message, res.status, code, body);
  }

  const parsed = SendSecondaryMFAResponseSchema.safeParse(body);
  if (!parsed.success) {
    throw new Error('Invalid secondary MFA send response from server');
  }
  return parsed.data;
}

export async function sendForgotPasswordEmailCode(
  opts?: AccountRecoveryRequestOptions
): Promise<ForgotPasswordSendCodeResponse> {
  const res = await apiFetch(
    FORGOT_PASSWORD_SEND_CODE_PATH,
    {
      method: 'POST',
      ...(opts?.signal === undefined ? {} : { signal: opts.signal }),
    },
    buildFetchOpts(opts)
  );

  const body: unknown = await safeJson(res).catch(() => null);
  if (!res.ok) {
    const code = extractRefusalCode(body);
    const message = extractErrorMessage(
      body,
      `Failed to send password reset email code (HTTP ${res.status})`
    );
    throw new AccountRecoveryApiError(message, res.status, code, body);
  }

  const parsed = ForgotPasswordSendCodeResponseSchema.safeParse(body);
  if (!parsed.success) {
    throw new Error('Invalid forgot-password send-code response from server');
  }
  return parsed.data;
}

// ─── Portal URL Builder ───────────────────────────────────────────────

export interface BuildRecoveryPortalUrlOptions {
  allowLoopbackHttp?: boolean;
}

/**
 * Validates `apiBase` and returns `${origin}/recovery/`, or `null` if invalid
 * or disallowed.
 *
 * - Enforces `https:`.
 * - Allows `http:` only for loopback hosts (`127.0.0.1`, `localhost`, `[::1]`)
 *   when `allowLoopbackHttp` is true (defaults to `Boolean(import.meta.env?.DEV)`).
 * - Rejects embedded credentials (`username` / `password`).
 * - Rejects any query string or fragment (including bare `?` or `#`).
 */
export function buildRecoveryPortalUrl(
  apiBase: string,
  options?: BuildRecoveryPortalUrlOptions
): string | null {
  if (typeof apiBase !== 'string') return null;
  const trimmed = apiBase.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.includes('?') || trimmed.includes('#')) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.username !== '' || parsed.password !== '') return null;
  if (parsed.search !== '' || parsed.hash !== '') return null;

  const allowLoopbackHttp = options?.allowLoopbackHttp ?? Boolean(import.meta.env?.DEV);
  const isHttps = parsed.protocol === 'https:';
  const isAllowedLoopbackHttp =
    parsed.protocol === 'http:' && allowLoopbackHttp && LOOPBACK_HOSTS.has(parsed.hostname);

  if (!isHttps && !isAllowedLoopbackHttp) return null;

  return `${parsed.origin}/recovery/`;
}
