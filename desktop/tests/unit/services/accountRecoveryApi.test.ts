import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  AccountInRecoveryErrorBodySchema,
  AccountRecoveryApiError,
  AccountRecoveryInProgressErrorBodySchema,
  ForgotPasswordSendCodeResponseSchema,
  MaskedBackupEmailOfferSchema,
  PhoneMfaOfferSchema,
  PostRecoveryCooldownErrorBodySchema,
  SecondaryMFAMethodSchema,
  SecondaryMFARequiredBodySchema,
  SendSecondaryMFAResponseSchema,
  buildRecoveryPortalUrl,
  extractRefusalCode,
  isAccountInRecoveryBody,
  isAccountRecoveryInProgressBody,
  parsePostRecoveryCooldown,
  parseSecondaryMfaRequired,
  sendForgotPasswordEmailCode,
  sendSecondaryMfaCode,
} from '@/renderer/services/auth/accountRecoveryApi';
import { apiFetch } from '@/renderer/services/system/apiClient';
import { captureApiRequestContext } from '@/renderer/services/system/requestContext';
import type * as ApiClientModule from '@/renderer/services/system/apiClient';

vi.mock('@/renderer/services/system/apiClient', async (importOriginal) => {
  const actual = await importOriginal<typeof ApiClientModule>();
  return {
    ...actual,
    apiFetch: vi.fn(),
  };
});

describe('accountRecoveryApi', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('schemas', () => {
    it('validates SecondaryMFAMethodSchema', () => {
      for (const method of ['totp', 'webauthn', 'backup_email', 'phone']) {
        expect(SecondaryMFAMethodSchema.safeParse(method).success).toBe(true);
      }
      expect(SecondaryMFAMethodSchema.safeParse('sms').success).toBe(false);
    });

    it('validates MaskedBackupEmailOfferSchema', () => {
      expect(
        MaskedBackupEmailOfferSchema.safeParse({ id: 'be-1', masked_email: 'a***@example.com' })
          .success
      ).toBe(true);
      expect(MaskedBackupEmailOfferSchema.safeParse({ id: 'be-1' }).success).toBe(false);
    });

    it('validates PhoneMfaOfferSchema strictly', () => {
      expect(
        PhoneMfaOfferSchema.safeParse({
          masked_destination: '+******1234',
          routes: ['text', 'whatsapp'],
        }).success
      ).toBe(true);
      expect(
        PhoneMfaOfferSchema.safeParse({
          masked_destination: '+******1234',
          routes: ['text', 'text'],
        }).success
      ).toBe(false);
      expect(
        PhoneMfaOfferSchema.safeParse({
          masked_destination: 'not-masked',
          routes: ['text'],
        }).success
      ).toBe(false);
    });

    it('normalizes AccountInRecoveryErrorBodySchema from code or error_code', () => {
      const fromErrorCode = AccountInRecoveryErrorBodySchema.safeParse({
        error: 'Account locked',
        error_code: 'account_in_recovery',
      });
      expect(fromErrorCode.success).toBe(true);
      if (fromErrorCode.success) {
        expect(fromErrorCode.data).toEqual({
          error: 'Account locked',
          code: 'account_in_recovery',
          error_code: 'account_in_recovery',
        });
      }

      const fromCode = AccountInRecoveryErrorBodySchema.safeParse({
        code: 'account_in_recovery',
      });
      expect(fromCode.success).toBe(true);
      if (fromCode.success) {
        expect(fromCode.data).toEqual({
          error: '',
          code: 'account_in_recovery',
          error_code: 'account_in_recovery',
        });
      }

      expect(
        AccountInRecoveryErrorBodySchema.safeParse({
          error: 'nope',
          code: 'something_else',
        }).success
      ).toBe(false);
    });

    it('validates PostRecoveryCooldownErrorBodySchema and AccountRecoveryInProgressErrorBodySchema', () => {
      expect(
        PostRecoveryCooldownErrorBodySchema.safeParse({
          error: 'Cooldown active',
          code: 'post_recovery_cooldown',
          cooldown_until: '2027-01-02T00:00:00Z',
        }).success
      ).toBe(true);
      expect(
        PostRecoveryCooldownErrorBodySchema.safeParse({
          error: 'Cooldown active',
          code: 'post_recovery_cooldown',
        }).success
      ).toBe(false);

      expect(
        AccountRecoveryInProgressErrorBodySchema.safeParse({
          error: 'Recovery in progress',
          code: 'account_recovery_in_progress',
        }).success
      ).toBe(true);
    });

    it('validates SecondaryMFARequiredBodySchema with and without phone_mfa', () => {
      const base = {
        error: 'Secondary MFA required',
        code: 'secondary_mfa_required',
        secondary_challenge_id: 'ch-123',
        secondary_methods: ['totp', 'backup_email'],
        webauthn_purpose: 'account_change',
        backup_emails: [{ id: 'be-1', masked_email: 'b***@example.com' }],
      };

      expect(SecondaryMFARequiredBodySchema.safeParse(base).success).toBe(true);
      expect(SecondaryMFARequiredBodySchema.safeParse({ ...base, phone_mfa: null }).success).toBe(
        true
      );
      expect(
        SecondaryMFARequiredBodySchema.safeParse({
          ...base,
          phone_mfa: { masked_destination: '+*****9876', routes: ['text'] },
        }).success
      ).toBe(true);
      expect(
        SecondaryMFARequiredBodySchema.safeParse({
          ...base,
          phone_mfa: { masked_destination: 'invalid', routes: ['text'] },
        }).success
      ).toBe(false);
    });

    it('validates SendSecondaryMFAResponseSchema and ForgotPasswordSendCodeResponseSchema', () => {
      expect(
        SendSecondaryMFAResponseSchema.safeParse({
          sent: true,
          method: 'backup_email',
          expires_at: '2027-01-01T18:00:00Z',
          retry_after: '2027-01-01T17:50:30Z',
        }).success
      ).toBe(true);
      expect(
        SendSecondaryMFAResponseSchema.safeParse({
          sent: false,
          method: 'phone',
          expires_at: '2027-01-01T18:00:00Z',
          retry_after: '2027-01-01T17:50:30Z',
        }).success
      ).toBe(false);
      expect(
        SendSecondaryMFAResponseSchema.safeParse({
          sent: true,
          method: 'phone',
          expires_at: '2027-01-01T18:00:00Z',
          retry_after: 60,
        }).success
      ).toBe(false);

      expect(
        ForgotPasswordSendCodeResponseSchema.safeParse({
          challenge_id: 'fp-1',
          masked_email: 'u***@example.com',
          expires_at: '2027-01-01T18:00:00Z',
        }).success
      ).toBe(true);
    });
  });

  describe('helpers', () => {
    it('classifies recovery refusal bodies and parses cooldown / secondary MFA', () => {
      expect(isAccountInRecoveryBody({ error_code: 'account_in_recovery' })).toBe(true);
      expect(isAccountInRecoveryBody({ code: 'account_in_recovery' })).toBe(true);
      expect(isAccountInRecoveryBody({ code: 'other' })).toBe(false);
      expect(isAccountInRecoveryBody(null)).toBe(false);

      expect(
        parsePostRecoveryCooldown({
          error: 'Cooldown',
          code: 'post_recovery_cooldown',
          cooldown_until: '2027-01-03T12:00:00Z',
        })
      ).toBe('2027-01-03T12:00:00Z');
      expect(parsePostRecoveryCooldown({ code: 'other' })).toBeNull();

      expect(
        isAccountRecoveryInProgressBody({
          error: 'In progress',
          code: 'account_recovery_in_progress',
        })
      ).toBe(true);
      expect(isAccountRecoveryInProgressBody({ code: 'other' })).toBe(false);

      const parsed = parseSecondaryMfaRequired({
        error: 'Need second factor',
        code: 'secondary_mfa_required',
        secondary_challenge_id: 'sc-1',
        secondary_methods: ['webauthn'],
        webauthn_purpose: 'email_change',
        backup_emails: [],
      });
      expect(parsed?.secondary_challenge_id).toBe('sc-1');
      expect(parseSecondaryMfaRequired({ code: 'other' })).toBeNull();
    });

    it('extractRefusalCode prefers code and falls back to error_code', () => {
      expect(extractRefusalCode({ code: 'alpha', error_code: 'beta' })).toBe('alpha');
      expect(extractRefusalCode({ error_code: 'beta' })).toBe('beta');
      expect(extractRefusalCode({ code: '', error_code: 'beta' })).toBe('beta');
      expect(extractRefusalCode({})).toBeNull();
      expect(extractRefusalCode(['code'])).toBeNull();
      expect(extractRefusalCode(null)).toBeNull();
    });
  });

  describe('API calls', () => {
    it('sendSecondaryMfaCode posts JSON with context and signal and validates response', async () => {
      const apiFetchMock = vi.mocked(apiFetch);
      apiFetchMock.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            sent: true,
            method: 'phone',
            expires_at: '2027-01-01T18:00:00Z',
            retry_after: '2027-01-01T17:50:30Z',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );

      const context = captureApiRequestContext();
      const controller = new AbortController();
      const result = await sendSecondaryMfaCode(
        { challenge_id: 'ch-1', method: 'phone', route: 'text' },
        { context, signal: controller.signal }
      );

      expect(result).toEqual({
        sent: true,
        method: 'phone',
        expires_at: '2027-01-01T18:00:00Z',
        retry_after: '2027-01-01T17:50:30Z',
      });
      expect(apiFetchMock).toHaveBeenCalledWith(
        '/api/v1/users/me/account-change/secondary-mfa/send',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ challenge_id: 'ch-1', method: 'phone', route: 'text' }),
          signal: controller.signal,
        },
        { context }
      );
    });

    it('sendSecondaryMfaCode throws AccountRecoveryApiError on refusal and rejects invalid 200', async () => {
      const apiFetchMock = vi.mocked(apiFetch);
      apiFetchMock.mockResolvedValueOnce(
        new Response(
          JSON.stringify({ error: 'Cooldown active', error_code: 'post_recovery_cooldown' }),
          { status: 403, headers: { 'Content-Type': 'application/json' } }
        )
      );

      await expect(
        sendSecondaryMfaCode({
          challenge_id: 'ch-1',
          method: 'backup_email',
          backup_email_id: 'b1',
        })
      ).rejects.toSatisfy((err: unknown) => {
        return (
          err instanceof AccountRecoveryApiError &&
          err.status === 403 &&
          err.code === 'post_recovery_cooldown' &&
          err.message === 'Cooldown active'
        );
      });

      apiFetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify({ sent: false }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
      await expect(
        sendSecondaryMfaCode({ challenge_id: 'ch-1', method: 'backup_email' })
      ).rejects.toThrow(/Invalid secondary MFA send response/);
    });

    it('sendForgotPasswordEmailCode posts and validates response', async () => {
      const apiFetchMock = vi.mocked(apiFetch);
      apiFetchMock.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            challenge_id: 'fp-9',
            masked_email: 'm***@example.com',
            expires_at: '2027-01-01T18:10:00Z',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );

      const result = await sendForgotPasswordEmailCode();
      expect(result).toEqual({
        challenge_id: 'fp-9',
        masked_email: 'm***@example.com',
        expires_at: '2027-01-01T18:10:00Z',
      });
      expect(apiFetchMock).toHaveBeenCalledWith(
        '/api/v1/users/me/password/forgot/send-code',
        { method: 'POST' },
        {}
      );
    });

    it('sendForgotPasswordEmailCode throws on non-ok and malformed 200', async () => {
      const apiFetchMock = vi.mocked(apiFetch);
      apiFetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'In recovery', code: 'account_in_recovery' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        })
      );
      await expect(sendForgotPasswordEmailCode()).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof AccountRecoveryApiError &&
          err.status === 403 &&
          err.code === 'account_in_recovery'
      );

      apiFetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify({}), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
      await expect(sendForgotPasswordEmailCode()).rejects.toThrow(
        /Invalid forgot-password send-code response/
      );
    });
  });

  describe('buildRecoveryPortalUrl', () => {
    it('returns origin/recovery/ for valid https URLs', () => {
      expect(buildRecoveryPortalUrl('https://voice.example.com')).toBe(
        'https://voice.example.com/recovery/'
      );
      expect(buildRecoveryPortalUrl('https://voice.example.com:8443/api/v1')).toBe(
        'https://voice.example.com:8443/recovery/'
      );
    });

    it('allows loopback http only when allowLoopbackHttp is true', () => {
      expect(buildRecoveryPortalUrl('http://127.0.0.1:8080', { allowLoopbackHttp: true })).toBe(
        'http://127.0.0.1:8080/recovery/'
      );
      expect(buildRecoveryPortalUrl('http://localhost:3000/api', { allowLoopbackHttp: true })).toBe(
        'http://localhost:3000/recovery/'
      );
      expect(buildRecoveryPortalUrl('http://[::1]:8080', { allowLoopbackHttp: true })).toBe(
        'http://[::1]:8080/recovery/'
      );

      expect(
        buildRecoveryPortalUrl('http://127.0.0.1:8080', { allowLoopbackHttp: false })
      ).toBeNull();
      expect(
        buildRecoveryPortalUrl('http://localhost:3000', { allowLoopbackHttp: false })
      ).toBeNull();
      expect(buildRecoveryPortalUrl('http://[::1]:8080', { allowLoopbackHttp: false })).toBeNull();
      expect(buildRecoveryPortalUrl('http://example.com', { allowLoopbackHttp: true })).toBeNull();
    });

    it('rejects credentials, queries, hashes, non-http(s) schemes, and invalid inputs', () => {
      expect(buildRecoveryPortalUrl('https://user:pass@voice.example.com')).toBeNull();
      expect(buildRecoveryPortalUrl('https://user@voice.example.com')).toBeNull();
      expect(buildRecoveryPortalUrl('https://voice.example.com?foo=bar')).toBeNull();
      expect(buildRecoveryPortalUrl('https://voice.example.com#section')).toBeNull();
      expect(buildRecoveryPortalUrl('https://voice.example.com/?')).toBeNull();
      expect(buildRecoveryPortalUrl('https://voice.example.com/#')).toBeNull();
      expect(buildRecoveryPortalUrl('ftp://voice.example.com')).toBeNull();
      expect(buildRecoveryPortalUrl('javascript:alert(1)')).toBeNull();
      expect(buildRecoveryPortalUrl('')).toBeNull();
      expect(buildRecoveryPortalUrl('not a url')).toBeNull();
    });
  });
});
