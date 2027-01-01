// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  CVNET_OIDC_AUTHORIZE_PATH,
  CVNET_OIDC_ISSUER_PATH,
  HOSTED_CVNET_AUTHORIZE_ORIGIN,
  HOSTED_CVNET_OP_API_ORIGIN,
  resolveCVNetOAuthPolicy,
  validateCVNetInitiateResponse,
  type CVNetInitiateResponse,
} from '@/main/oauth/cvnet/cvnetOidcPolicy';

const SELF_HOSTED = 'https://chat.example.org';
const REDIRECT_URI = 'http://127.0.0.1:41234/callback';
const CODE_CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';

function buildValidInit(overrides: Partial<CVNetInitiateResponse> = {}): CVNetInitiateResponse {
  const base: CVNetInitiateResponse = {
    intent: 'sign_in',
    issuer: `${HOSTED_CVNET_OP_API_ORIGIN}${CVNET_OIDC_ISSUER_PATH}`,
    token_endpoint: `${HOSTED_CVNET_OP_API_ORIGIN}${CVNET_OIDC_ISSUER_PATH}/token`,
    client_id: 'cvnet-rp-123',
    state: 'state-xyz',
    nonce: 'nonce-abc',
    scope: 'openid email',
    auth_url: '',
  };
  const merged = { ...base, ...overrides };
  if (!overrides.auth_url) {
    const u = new URL(`${HOSTED_CVNET_AUTHORIZE_ORIGIN}${CVNET_OIDC_AUTHORIZE_PATH}`);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('client_id', merged.client_id);
    u.searchParams.set('redirect_uri', REDIRECT_URI);
    u.searchParams.set('code_challenge', CODE_CHALLENGE);
    u.searchParams.set('code_challenge_method', 'S256');
    u.searchParams.set('state', merged.state);
    u.searchParams.set('nonce', merged.nonce);
    u.searchParams.set('scope', merged.scope);
    merged.auth_url = u.toString();
  }
  return merged;
}

describe('resolveCVNetOAuthPolicy', () => {
  it('accepts a self-hosted origin and pins OP endpoints to Concord Voice', () => {
    const policy = resolveCVNetOAuthPolicy(SELF_HOSTED, { isPackaged: true });
    expect(policy).toEqual({
      apiOrigin: SELF_HOSTED,
      opIssuer: `${HOSTED_CVNET_OP_API_ORIGIN}${CVNET_OIDC_ISSUER_PATH}`,
      tokenEndpoint: `${HOSTED_CVNET_OP_API_ORIGIN}${CVNET_OIDC_ISSUER_PATH}/token`,
      jwksUrl: `${HOSTED_CVNET_OP_API_ORIGIN}${CVNET_OIDC_ISSUER_PATH}/jwks`,
      authorizeEndpoint: `${HOSTED_CVNET_AUTHORIZE_ORIGIN}${CVNET_OIDC_AUTHORIZE_PATH}`,
      allowInsecureDevAuthorize: false,
    });
  });

  it('rejects hosted SaaS and dev_first_party origins', () => {
    expect(resolveCVNetOAuthPolicy(HOSTED_CVNET_OP_API_ORIGIN, { isPackaged: true })).toBeNull();
    expect(
      resolveCVNetOAuthPolicy('http://127.0.0.1:8080', {
        isPackaged: false,
        devFirstPartyOrigin: 'http://127.0.0.1:8080',
      })
    ).toBeNull();
  });

  it('ignores dev overrides when packaged', () => {
    const policy = resolveCVNetOAuthPolicy(SELF_HOSTED, {
      isPackaged: true,
      devFirstPartyOrigin: 'http://127.0.0.1:8080',
      devCvnetAuthorizeOrigin: 'http://127.0.0.1:5173',
    });
    expect(policy?.opIssuer).toBe(`${HOSTED_CVNET_OP_API_ORIGIN}${CVNET_OIDC_ISSUER_PATH}`);
    expect(policy?.authorizeEndpoint).toBe(
      `${HOSTED_CVNET_AUTHORIZE_ORIGIN}${CVNET_OIDC_AUTHORIZE_PATH}`
    );
    expect(policy?.allowInsecureDevAuthorize).toBe(false);
  });

  it('honors dev overrides when unpackaged and rejects malformed/credentialed origins', () => {
    const policy = resolveCVNetOAuthPolicy(SELF_HOSTED, {
      isPackaged: false,
      devFirstPartyOrigin: 'http://127.0.0.1:8080',
      devCvnetAuthorizeOrigin: 'http://127.0.0.1:5173',
    });
    expect(policy?.opIssuer).toBe('http://127.0.0.1:8080/api/v1/oidc');
    expect(policy?.authorizeEndpoint).toBe('http://127.0.0.1:5173/oidc/authorize');
    expect(policy?.allowInsecureDevAuthorize).toBe(true);

    expect(
      resolveCVNetOAuthPolicy(SELF_HOSTED, {
        isPackaged: false,
        devFirstPartyOrigin: 'http://user:pass@127.0.0.1:8080',
      })
    ).toBeNull();
    expect(
      resolveCVNetOAuthPolicy(SELF_HOSTED, {
        isPackaged: false,
        devCvnetAuthorizeOrigin: 'not-a-url',
      })
    ).toBeNull();
    expect(
      resolveCVNetOAuthPolicy(SELF_HOSTED, {
        isPackaged: false,
        devCvnetAuthorizeOrigin: 'http://127.0.0.1:5173/extra',
      })
    ).toBeNull();
    expect(
      resolveCVNetOAuthPolicy(SELF_HOSTED, {
        isPackaged: false,
        devCvnetAuthorizeOrigin: 'http://evil.example:5173',
      })
    ).toBeNull();
  });
});

describe('validateCVNetInitiateResponse', () => {
  const policy = resolveCVNetOAuthPolicy(SELF_HOSTED, { isPackaged: true })!;
  const expected = {
    intent: 'sign_in' as const,
    redirectUri: REDIRECT_URI,
    codeChallenge: CODE_CHALLENGE,
  };

  it('accepts valid sign_in and create responses', () => {
    const init = buildValidInit();
    const res = validateCVNetInitiateResponse(init, policy, expected);
    expect(res).not.toBeNull();
    expect(res?.clientId).toBe('cvnet-rp-123');

    const createInit = buildValidInit({ intent: 'create', scope: 'openid' });
    expect(
      validateCVNetInitiateResponse(createInit, policy, { ...expected, intent: 'create' })
    ).not.toBeNull();
  });

  it('rejects mismatched intent, issuer, token_endpoint, or invalid client_id', () => {
    expect(
      validateCVNetInitiateResponse(buildValidInit({ intent: 'create' }), policy, expected)
    ).toBeNull();
    expect(
      validateCVNetInitiateResponse(
        buildValidInit({ issuer: 'https://evil.example/api/v1/oidc' }),
        policy,
        expected
      )
    ).toBeNull();
    expect(
      validateCVNetInitiateResponse(
        buildValidInit({ token_endpoint: 'https://evil.example/api/v1/oidc/token' }),
        policy,
        expected
      )
    ).toBeNull();
    expect(
      validateCVNetInitiateResponse(buildValidInit({ client_id: 'bad\nclient' }), policy, expected)
    ).toBeNull();
    expect(
      validateCVNetInitiateResponse(buildValidInit({ client_id: '' }), policy, expected)
    ).toBeNull();
    expect(
      validateCVNetInitiateResponse(buildValidInit({ state: 'bad\nstate' }), policy, expected)
    ).toBeNull();
    expect(
      validateCVNetInitiateResponse(buildValidInit({ nonce: 'x'.repeat(513) }), policy, expected)
    ).toBeNull();
  });

  it('rejects disallowed scopes and missing openid', () => {
    expect(
      validateCVNetInitiateResponse(buildValidInit({ scope: 'openid profile' }), policy, expected)
    ).toBeNull();
    expect(
      validateCVNetInitiateResponse(buildValidInit({ scope: 'email' }), policy, expected)
    ).toBeNull();
  });

  it('rejects wrong authorize host/path, duplicate query params, and mismatched PKCE/state/nonce', () => {
    const wrongHost = buildValidInit();
    wrongHost.auth_url = wrongHost.auth_url.replace(
      HOSTED_CVNET_AUTHORIZE_ORIGIN,
      'https://evil.example'
    );
    expect(validateCVNetInitiateResponse(wrongHost, policy, expected)).toBeNull();

    const dupParam = buildValidInit();
    dupParam.auth_url += '&state=injected';
    expect(validateCVNetInitiateResponse(dupParam, policy, expected)).toBeNull();

    const wrongChallenge = buildValidInit();
    wrongChallenge.auth_url = wrongChallenge.auth_url.replace(CODE_CHALLENGE, 'wrong');
    expect(validateCVNetInitiateResponse(wrongChallenge, policy, expected)).toBeNull();

    const wrongMethod = buildValidInit();
    wrongMethod.auth_url = wrongMethod.auth_url.replace('S256', 'plain');
    expect(validateCVNetInitiateResponse(wrongMethod, policy, expected)).toBeNull();

    const wrongRedirect = buildValidInit();
    wrongRedirect.auth_url = wrongRedirect.auth_url.replace(
      encodeURIComponent(REDIRECT_URI),
      encodeURIComponent('http://127.0.0.1:9999/callback')
    );
    expect(validateCVNetInitiateResponse(wrongRedirect, policy, expected)).toBeNull();
  });
});
