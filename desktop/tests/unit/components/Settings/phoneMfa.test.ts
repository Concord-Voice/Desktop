import { proofOf } from '../../../helpers/fakeConfirmPassword';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAllStores } from '../../../helpers/store-helpers';
import type { ApiRequestContext } from '@/renderer/services/system/requestContext';

const { apiFetchInContext } = vi.hoisted(() => ({ apiFetchInContext: vi.fn() }));

vi.mock(
  '@/renderer/services/auth/confirmPassword',
  () => import('../../../helpers/fakeConfirmPassword')
);
vi.mock('@/renderer/services/system/requestContext', () => ({
  apiFetchInContext,
  isAbortError: (error: unknown) => error instanceof DOMException && error.name === 'AbortError',
}));

import {
  disablePhoneMfa,
  getPhoneMfaStatus,
  phoneEnrollmentDecision,
  PhoneMfaRequestError,
  retryPhoneMfaEnrollment,
  startPhoneMfaEnrollment,
  type PhoneMfaStatus,
  verifyPhoneMfaEnrollment,
} from '@/renderer/components/Settings/phoneMfa';
import type { PhoneMfaCapability } from '@/renderer/stores/ui/clientConfigStore';

const context = {} as ApiRequestContext;
const samplePhrase = 'correct horse battery staple';
const sampleWord = 'password';
const capability = (enrollmentPolicyVersion?: 1 | null): PhoneMfaCapability => ({
  enabled: true,
  routes: ['text'],
  consentVersion: '2026-12-14',
  consentRetentionDays: 30,
  termsUrl: 'https://operator.example/terms',
  privacyUrl: 'https://operator.example/privacy',
  recoverySupported: false,
  enrollmentPolicyVersion,
});

const phoneStatus = (enrollmentAllowed?: boolean | null): PhoneMfaStatus => ({
  enabled: false,
  maskedDestination: '',
  routes: [],
  consentVersion: '2026-12-14',
  withdrawalAvailable: true,
  enrollmentAllowed,
});
const NOW = new Date('2026-12-14T12:00:00Z').valueOf();
const ENROLLMENT_ID = '11111111-1111-4111-8111-111111111111';
const MASKED_DESTINATION = '+*******0123';

function jsonResponse(body: unknown, status = 200, headers?: HeadersInit): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function operation(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    enrollment_id: ENROLLMENT_ID,
    masked_destination: MASKED_DESTINATION,
    route: 'whatsapp',
    retry_after: new Date(NOW + 30_000).toISOString(),
    expires_at: new Date(NOW + 300_000).toISOString(),
    requires_email_code: false,
    ...overrides,
  };
}

function requestBody(call = 0): Record<string, unknown> {
  return JSON.parse(String((apiFetchInContext.mock.calls[call]?.[1] as RequestInit).body));
}

describe('phoneMfa adapter (#390)', () => {
  beforeEach(() => {
    resetAllStores();
    apiFetchInContext.mockReset();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads an authenticated no-factor status through the captured request context', async () => {
    apiFetchInContext.mockResolvedValueOnce(
      jsonResponse({
        enabled: false,
        masked_destination: '',
        routes: [],
        consent_version: '2026-12-14',
        withdrawal_available: true,
      })
    );

    await expect(getPhoneMfaStatus(context)).resolves.toEqual({
      enabled: false,
      maskedDestination: '',
      routes: [],
      consentVersion: '2026-12-14',
      withdrawalAvailable: true,
      enrollmentAllowed: undefined,
    });
    expect(apiFetchInContext).toHaveBeenCalledExactlyOnceWith(
      '/api/v1/mfa/phone',
      { method: 'GET', cache: 'no-store' },
      context
    );
  });

  it.each([true, false])('preserves the explicit enrollment decision %s', async (decision) => {
    apiFetchInContext.mockResolvedValueOnce(
      jsonResponse({
        enabled: false,
        masked_destination: '',
        routes: [],
        consent_version: '2026-12-14',
        withdrawal_available: true,
        enrollment_allowed: decision,
      })
    );

    await expect(getPhoneMfaStatus(context)).resolves.toMatchObject({
      enabled: false,
      enrollmentAllowed: decision,
    });
  });
  it.each([
    ['both policy fields are absent on a legacy server', undefined, undefined, 'legacy'],
    ['version one allows the account', 1, true, 'allowed'],
    ['version one denies the account', 1, false, 'denied'],
    ['an explicit denial without a revision', undefined, false, 'denied'],
    ['version one omits the account decision', 1, undefined, 'unavailable'],
    ['a decision without a revision', undefined, true, 'unavailable'],
    ['an invalid revision', null, true, 'unavailable'],
    ['a malformed account decision', 1, null, 'unavailable'],
  ])('classifies enrollment eligibility when %s', (_label, revision, allowed, expected) => {
    expect(phoneEnrollmentDecision(capability(revision), phoneStatus(allowed))).toBe(expected);
  });

  it.each([
    ['a string decision', 'yes'],
    ['a numeric decision', 1],
    ['a null decision', null],
  ])(
    'preserves a malformed enrollment decision as unavailable for %s',
    async (_label, decision) => {
      apiFetchInContext.mockResolvedValueOnce(
        jsonResponse({
          enabled: false,
          masked_destination: '',
          routes: [],
          consent_version: '2026-12-14',
          withdrawal_available: true,
          enrollment_allowed: decision,
        })
      );

      await expect(getPhoneMfaStatus(context)).resolves.toMatchObject({
        enabled: false,
        withdrawalAvailable: true,
        enrollmentAllowed: null,
      });
    }
  );

  it('starts enrollment from a 201 operation without exposing the submitted number', async () => {
    apiFetchInContext.mockResolvedValueOnce(jsonResponse(operation(), 201));

    await expect(
      startPhoneMfaEnrollment(
        {
          phone: '+15555550123',
          route: 'whatsapp',
          consentVersion: '2026-12-14',
          password: samplePhrase,
          mfaCode: undefined,
        },
        context
      )
    ).resolves.toMatchObject({
      enrollmentId: ENROLLMENT_ID,
      maskedDestination: MASKED_DESTINATION,
      route: 'whatsapp',
      retryAt: NOW + 30_000,
      expiresAt: NOW + 300_000,
      requiresEmailCode: false,
      emailDeliveryUnconfirmed: false,
    });
    expect(apiFetchInContext).toHaveBeenCalledExactlyOnceWith(
      '/api/v1/mfa/phone/setup',
      expect.objectContaining({ method: 'POST' }),
      context
    );
    expect(requestBody()).toEqual({
      phone: '+15555550123',
      route: 'whatsapp',
      consent_version: '2026-12-14',
      consented: true,
      password: proofOf(samplePhrase),
    });
  });

  it('retains only the limited operation after a partial-email 503', async () => {
    apiFetchInContext.mockResolvedValueOnce(
      jsonResponse(
        {
          enrollment_id: ENROLLMENT_ID,
          retry_after: new Date(NOW + 30_000).toISOString(),
          expires_at: new Date(NOW + 300_000).toISOString(),
        },
        503
      )
    );

    await expect(
      startPhoneMfaEnrollment(
        {
          phone: '+15555550123',
          route: 'text',
          consentVersion: '2026-12-14',
          password: sampleWord,
          mfaCode: undefined,
        },
        context
      )
    ).resolves.toMatchObject({
      enrollmentId: ENROLLMENT_ID,
      maskedDestination: null,
      route: 'text',
      emailDeliveryUnconfirmed: true,
      requiresEmailCode: true,
    });
  });

  it('says what to do when the provider refuses the send', async () => {
    apiFetchInContext.mockResolvedValueOnce(
      jsonResponse({ error: 'raw +15555550123', code: 'phone_number_unsupported' }, 422)
    );
    await expect(
      startPhoneMfaEnrollment(
        {
          phone: '+15555550123',
          route: 'text',
          consentVersion: '2026-12-14',
          password: sampleWord,
          mfaCode: undefined,
        },
        context
      )
    ).rejects.toMatchObject({
      status: 422,
      message:
        'This phone number can’t receive codes. Use another method, or set up a different number.',
    });
  });

  it('says what to do when the provider refuses a resend', async () => {
    apiFetchInContext.mockResolvedValueOnce(
      jsonResponse({ error: 'raw', code: 'phone_opted_out' }, 422)
    );
    await expect(
      retryPhoneMfaEnrollment({ enrollmentId: ENROLLMENT_ID, route: 'whatsapp' }, context)
    ).rejects.toMatchObject({ status: 422, message: expect.stringContaining('opted out') });
  });

  it('rejects a generic 503 with stable local copy instead of raw error data', async () => {
    const rawProviderError = 'provider said +15555550123 token=secret';
    apiFetchInContext.mockResolvedValueOnce(jsonResponse({ error: rawProviderError }, 503));

    const error = await startPhoneMfaEnrollment(
      {
        phone: '+15555550123',
        route: 'text',
        consentVersion: '2026-12-14',
        password: sampleWord,
        mfaCode: undefined,
      },
      context
    ).catch((reason: unknown) => reason);

    expect(error).toMatchObject({
      name: PhoneMfaRequestError.name,
      status: 503,
      message: 'Phone verification could not be started.',
    });
    expect(error).not.toHaveProperty('message', expect.stringContaining(rawProviderError));
  });

  it('retries only the same enrollment ID and sends fresh consent on a route change', async () => {
    apiFetchInContext.mockResolvedValueOnce(
      jsonResponse(operation({ route: 'text', requires_email_code: true }), 202)
    );

    await expect(
      retryPhoneMfaEnrollment(
        { enrollmentId: ENROLLMENT_ID, route: 'text', consentVersion: '2026-12-15' },
        context
      )
    ).resolves.toMatchObject({ enrollmentId: ENROLLMENT_ID, route: 'text' });
    expect(requestBody()).toEqual({
      enrollment_id: ENROLLMENT_ID,
      route: 'text',
      consented: true,
      consent_version: '2026-12-15',
    });
  });

  it.each([
    ['a changed route', operation({ route: 'text' })],
    [
      'a changed enrollment ID',
      operation({ enrollment_id: '22222222-2222-4222-8222-222222222222' }),
    ],
  ])('rejects retry responses with %s', async (_label, response) => {
    apiFetchInContext.mockResolvedValueOnce(jsonResponse(response, 202));

    await expect(
      retryPhoneMfaEnrollment({ enrollmentId: ENROLLMENT_ID, route: 'whatsapp' }, context)
    ).rejects.toMatchObject({ name: PhoneMfaRequestError.name, status: 202 });
  });

  it('accepts a delayed but still-live operation reply', async () => {
    let resolve!: (response: Response) => void;
    apiFetchInContext.mockReturnValueOnce(new Promise<Response>((done) => (resolve = done)));

    const request = startPhoneMfaEnrollment(
      {
        phone: '+15555550123',
        route: 'whatsapp',
        consentVersion: '2026-12-14',
        password: sampleWord,
        mfaCode: undefined,
      },
      context
    );
    vi.setSystemTime(NOW + 45_000);
    resolve(jsonResponse(operation({ retry_after: new Date(NOW + 30_000).toISOString() }), 201));

    await expect(request).resolves.toMatchObject({ enrollmentId: ENROLLMENT_ID });
  });

  it('verifies leading-zero paired codes and omits an absent email proof', async () => {
    apiFetchInContext
      .mockResolvedValueOnce(jsonResponse({ enabled: true }))
      .mockResolvedValueOnce(jsonResponse({ enabled: true }));

    await verifyPhoneMfaEnrollment({ enrollmentId: ENROLLMENT_ID, code: '000123' }, context);
    await verifyPhoneMfaEnrollment(
      { enrollmentId: ENROLLMENT_ID, code: '000123', emailCode: '000987' },
      context
    );

    expect(requestBody(0)).toEqual({ enrollment_id: ENROLLMENT_ID, code: '000123' });
    expect(requestBody(1)).toEqual({
      enrollment_id: ENROLLMENT_ID,
      code: '000123',
      email_code: '000987',
    });
  });

  it('accepts a 204 withdrawal response', async () => {
    apiFetchInContext.mockResolvedValueOnce(new Response(null, { status: 204 }));

    await expect(
      disablePhoneMfa({ password: sampleWord, mfaCode: undefined }, context)
    ).resolves.toBeUndefined();
    expect(apiFetchInContext).toHaveBeenCalledExactlyOnceWith(
      '/api/v1/mfa/phone/disable',
      expect.objectContaining({ method: 'POST' }),
      context
    );
  });

  it('derives 429 retry timing from a valid Retry-After header', async () => {
    apiFetchInContext.mockResolvedValueOnce(
      jsonResponse({ error: 'rate-limited' }, 429, { 'Retry-After': '45' })
    );

    await expect(getPhoneMfaStatus(context)).rejects.toMatchObject({
      name: PhoneMfaRequestError.name,
      status: 429,
      retryAt: NOW + 45_000,
    });
  });

  it('rejects an unmasked destination rather than returning raw phone data', async () => {
    apiFetchInContext.mockResolvedValueOnce(
      jsonResponse(operation({ masked_destination: '+15555550123' }), 201)
    );

    await expect(
      startPhoneMfaEnrollment(
        {
          phone: '+15555550123',
          route: 'whatsapp',
          consentVersion: '2026-12-14',
          password: sampleWord,
          mfaCode: undefined,
        },
        context
      )
    ).rejects.toMatchObject({ name: PhoneMfaRequestError.name, status: 201 });
  });
});
