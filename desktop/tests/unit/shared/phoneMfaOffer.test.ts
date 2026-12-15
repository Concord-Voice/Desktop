import { describe, expect, it } from 'vitest';
import { parsePhoneMfaOffer } from '../../../src/shared/phoneMfaOffer';

describe('phone challenge wire contract', () => {
  const mask = '+*******0123';
  for (const routes of [['text'], ['whatsapp'], ['whatsapp', 'text']]) {
    it('preserves the masked offer for ' + routes.join(', '), () => {
      const offer = { masked_destination: mask, routes };
      expect(parsePhoneMfaOffer(offer)).toEqual(offer);
    });
  }
  it('drops incomplete, malformed, duplicated or unsupported offers', () => {
    for (const value of [
      undefined,
      null,
      {},
      { masked_destination: mask },
      { masked_destination: '+14155550123', routes: ['text'] },
      { masked_destination: mask, routes: [] },
      { masked_destination: mask, routes: ['text', 'text'] },
      { masked_destination: mask, routes: ['voice'] },
      { masked_destination: mask, routes: ['text'], extra: 'unexpected' },
    ])
      expect(parsePhoneMfaOffer(value)).toBeUndefined();
  });
});
