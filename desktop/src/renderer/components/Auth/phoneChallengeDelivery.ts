import { z } from 'zod';
import type { PhoneRoute } from '../../stores/ui/clientConfigStore';
import { challengeIssuerFor } from '../../services/system/challengeIssuer';
import {
  runtimeServerSelectionIsCurrent,
  type RuntimeServerSelection,
} from '../../services/system/runtimeServerBase';

const instant = z.iso
  .datetime({ offset: true })
  .transform((value) => Date.parse(value))
  .pipe(z.number().finite());
const receipt = z.strictObject({
  sent: z.literal(true),
  retry_after: instant,
  expires_at: instant,
  resend_exhausted: z.boolean(),
});

const refusal = z.object({
  code: z.enum([
    'phone_number_unsupported',
    'phone_route_unavailable',
    'phone_temporarily_blocked',
    'phone_opted_out',
  ]),
});
const refusalMessages = {
  phone_number_unsupported:
    'This phone number can’t receive codes. Use another method, or set up a different number.',
  phone_route_unavailable:
    'That delivery method isn’t available right now. Choose another one or use another method.',
  phone_temporarily_blocked:
    'Codes to this number are blocked for now. Try again later or use another method.',
  phone_opted_out:
    'This number has opted out of verification texts. Reply START to the last text, then try again.',
} as const;

/** Local copy for a send that the provider refused, or null for any other answer. */
export function phoneRefusalMessage(status: number, body: unknown): string | null {
  const parsed = status === 422 ? refusal.safeParse(body) : null;
  return parsed?.success ? refusalMessages[parsed.data.code] : null;
}

export type DeliveryResult =
  | { kind: 'accepted'; retryAt: number; expiresAt: number }
  | { kind: 'limited'; retryAt: number }
  | { kind: 'refused'; message: string }
  | { kind: 'expired' | 'unconfirmed' };

export async function readPhoneDelivery(response: Response, now: number): Promise<DeliveryResult> {
  if (response.status === 401) return { kind: 'expired' };
  if (response.status === 429) {
    const delay = response.headers.get('Retry-After') ?? '';
    const deadline = now + Number(delay) * 1000;
    return {
      kind: 'limited',
      retryAt:
        /^\d+$/.test(delay) && Number.isSafeInteger(deadline) && deadline > now
          ? deadline
          : Infinity,
    };
  }
  const body: unknown = await response.json().catch(() => null);
  const message = phoneRefusalMessage(response.status, body);
  if (message) return { kind: 'refused', message };
  if (response.status !== 202) return { kind: 'unconfirmed' };
  const parsed = receipt.safeParse(body);
  if (!parsed.success) return { kind: 'unconfirmed' };
  const { retry_after: retryAt, expires_at: expiresAt, resend_exhausted: exhausted } = parsed.data;
  if (exhausted ? retryAt !== expiresAt : retryAt >= expiresAt) return { kind: 'unconfirmed' };
  return { kind: 'accepted', retryAt, expiresAt };
}

export function currentPhoneChallenge(token: string, selection: RuntimeServerSelection): boolean {
  const issuer = challengeIssuerFor(token);
  return (
    issuer?.epoch === selection.epoch &&
    issuer.apiBase === selection.apiBase &&
    runtimeServerSelectionIsCurrent(selection)
  );
}

export async function requestPhoneDelivery(
  token: string,
  selection: RuntimeServerSelection,
  route: PhoneRoute,
  signal: AbortSignal
): Promise<DeliveryResult> {
  if (!currentPhoneChallenge(token, selection)) return { kind: 'expired' };
  try {
    const response = await fetch(selection.apiBase + '/api/v1/auth/mfa/phone/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      body: JSON.stringify({ mfa_challenge_token: token, route }),
    });
    return await readPhoneDelivery(response, Date.now());
  } catch {
    // Delivery may already have started. Never replay automatically.
    return { kind: 'unconfirmed' };
  }
}
