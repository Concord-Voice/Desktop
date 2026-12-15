import { expect, it } from 'vitest';
import { eligiblePhoneOffer } from '@/renderer/components/Auth/PhoneChallenge';
import type { PhoneMfaCapability } from '@/renderer/stores/ui/clientConfigStore';

it('gates both sign-in and recovery on the advertised routes and specific offer', () => {
  const cap: PhoneMfaCapability = {
    enabled: true,
    routes: ['text'],
    consentVersion: 'v1',
    consentRetentionDays: 30,
    termsUrl: 'https://example.test/terms',
    privacyUrl: 'https://example.test/privacy',
    recoverySupported: false,
  };
  const offer = { masked_destination: '+*******0123', routes: ['text', 'whatsapp'] };
  expect(eligiblePhoneOffer(offer, ['sms'], cap, false)?.routes).toEqual(['text']);
  expect(eligiblePhoneOffer(offer, ['sms'], cap, true)).toBeUndefined();
  expect(eligiblePhoneOffer(offer, ['totp'], cap, false)).toBeUndefined();
  expect(eligiblePhoneOffer(offer, ['sms'], undefined, false)).toBeUndefined();
  expect(
    eligiblePhoneOffer({ ...offer, routes: ['whatsapp'] }, ['sms'], cap, false)
  ).toBeUndefined();
});
