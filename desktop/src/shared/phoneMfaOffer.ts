import { z } from 'zod';

// Only a masked, account-specific offer may cross from SSO to the renderer.
// A missing or malformed optional extension leaves other factors usable.
const phoneMfaOffer = z.strictObject({
  masked_destination: z.string().regex(/^\+\*{4,11}\d{4}$/),
  routes: z
    .array(z.enum(['text', 'whatsapp']))
    .min(1)
    .max(2)
    .refine((routes) => new Set(routes).size === routes.length),
});

export type PhoneMfaOffer = z.infer<typeof phoneMfaOffer>;

export function parsePhoneMfaOffer(value: unknown): PhoneMfaOffer | undefined {
  return phoneMfaOffer.safeParse(value).data;
}
