import { describe, expect, it } from 'vitest';
import {
  phoneRefusalMessage,
  readPhoneDelivery,
} from '@/renderer/components/Auth/phoneChallengeDelivery';

const retry = '2026-12-14T12:00:30Z';
const expiry = '2026-12-14T12:05:00Z';
const receipt = { sent: true, retry_after: retry, expires_at: expiry, resend_exhausted: false };
const now = Date.parse('2026-12-14T12:00:00Z');

describe('challenge-bound delivery deadlines', () => {
  it('accepts only a complete receipt with ordered deadlines', async () => {
    const read = (data: unknown) => readPhoneDelivery(Response.json(data, { status: 202 }), now);
    expect(await read(receipt)).toEqual({
      kind: 'accepted',
      retryAt: Date.parse(retry),
      expiresAt: Date.parse(expiry),
    });
    expect(await read({ ...receipt, resend_exhausted: true, retry_after: expiry })).toMatchObject({
      kind: 'accepted',
      retryAt: Date.parse(expiry),
    });
    for (const data of [
      { sent: true },
      { ...receipt, retry_after: 'garbage' },
      { ...receipt, sent: false },
      { ...receipt, expires_at: retry },
    ]) {
      expect(await read(data)).toEqual({ kind: 'unconfirmed' });
    }
  });

  it('requires a positive seconds delay and ignores error bodies', async () => {
    const limited = (delay: string) =>
      readPhoneDelivery(
        new Response('opaque', { status: 429, headers: { 'Retry-After': delay } }),
        now
      );
    expect(await limited('45')).toEqual({ kind: 'limited', retryAt: now + 45000 });
    for (const value of ['0', '-1', '1.2', 'not a number', '1e5']) {
      expect(await limited(value)).toEqual({ kind: 'limited', retryAt: Infinity });
    }
    expect(await readPhoneDelivery(new Response('opaque', { status: 503 }), now)).toEqual({
      kind: 'unconfirmed',
    });
    expect(await readPhoneDelivery(new Response('opaque', { status: 401 }), now)).toEqual({
      kind: 'expired',
    });
  });

  it('explains a refused send with local copy only', async () => {
    const read = (body: unknown, status = 422) =>
      readPhoneDelivery(Response.json(body, { status }), now);
    for (const [code, message] of [
      ['phone_number_unsupported', /different number/],
      ['phone_route_unavailable', /Choose another one/],
      ['phone_temporarily_blocked', /Try again later/],
      ['phone_opted_out', /Reply START/],
    ] as const) {
      expect(await read({ error: 'raw +15555550123', code })).toEqual({
        kind: 'refused',
        message: expect.stringMatching(message),
      });
    }
    for (const body of [{ error: 'raw' }, { code: 'new_code' }, { code: 'toString' }, null]) {
      expect(await read(body)).toEqual({ kind: 'unconfirmed' });
    }
    expect(phoneRefusalMessage(503, { code: 'phone_opted_out' })).toBeNull();
  });
});

it('checks the issuer again before sending any challenge', async () => {
  const { requestPhoneDelivery } =
    await import('@/renderer/components/Auth/phoneChallengeDelivery');
  const result = await requestPhoneDelivery(
    'unrecorded',
    { apiBase: 'https://example.invalid', epoch: 1 },
    'text',
    new AbortController().signal
  );
  expect(result.kind).toBe('expired');
});
