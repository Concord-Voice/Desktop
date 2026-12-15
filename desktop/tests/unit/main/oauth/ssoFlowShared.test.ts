import { describe, expect, it } from 'vitest';
import { mapSessionResponse } from '../../../../src/main/oauth/ssoFlowShared';

describe('shared SSO phone challenges', () => {
  it('maps a valid optional phone_mfa offer without exposing any other extension fields', () => {
    expect(
      mapSessionResponse({
        mfa_challenge_token: 'm',
        methods: ['sms'],
        phone_mfa: {
          masked_destination: '+*******0123',
          routes: ['whatsapp', 'text'],
        },
        unknown_phone_metadata: 'must-not-cross-the-parser-boundary',
      })
    ).toEqual({
      kind: 'mfa_challenge',
      mfaChallengeToken: 'm',
      methods: ['sms'],
      recoveryOnlyMethods: undefined,
      webauthnOptions: undefined,
      defaultMethod: undefined,
      phoneMfa: {
        masked_destination: '+*******0123',
        routes: ['whatsapp', 'text'],
      },
    });
  });

  it('keeps other factors when an optional phone offer fails validation', () => {
    const result = mapSessionResponse({
      mfa_challenge_token: 'm',
      methods: ['totp', 'sms'],
      phone_mfa: { masked_destination: 'invalid', routes: ['text'] },
    });
    expect(result).toMatchObject({ kind: 'mfa_challenge', methods: ['totp', 'sms'] });
    expect(result).not.toHaveProperty('phoneMfa');
  });
});
