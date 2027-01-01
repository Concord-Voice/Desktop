// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { runCVNetSignIn, type CVNetFlowDeps } from '@/main/oauth/cvnet/cvnetFlow';
import { CVNetFlowError } from '@/main/oauth/cvnet/errors';
import {
  CVNET_OIDC_AUTHORIZE_PATH,
  CVNET_OIDC_ISSUER_PATH,
  HOSTED_CVNET_AUTHORIZE_ORIGIN,
  HOSTED_CVNET_OP_API_ORIGIN,
} from '@/main/oauth/cvnet/cvnetOidcPolicy';

const API_BASE = 'https://chat.example.org';
const REDIRECT_URI = 'http://127.0.0.1:41234/callback';
const STATE = 'state-from-rp';
const NONCE = 'nonce-from-rp';
const CLIENT_ID = 'cvnet-rp-42';

function makeAuthUrl(codeChallenge: string, intentScope = 'openid email'): string {
  const u = new URL(`${HOSTED_CVNET_AUTHORIZE_ORIGIN}${CVNET_OIDC_AUTHORIZE_PATH}`);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('client_id', CLIENT_ID);
  u.searchParams.set('redirect_uri', REDIRECT_URI);
  u.searchParams.set('code_challenge', codeChallenge);
  u.searchParams.set('code_challenge_method', 'S256');
  u.searchParams.set('state', STATE);
  u.searchParams.set('nonce', NONCE);
  u.searchParams.set('scope', intentScope);
  return u.toString();
}

function makeDeps(
  overrides: {
    intent?: 'sign_in' | 'create';
    serviceInviteCode?: string;
    initiateStatus?: number;
    initiateBody?: Record<string, unknown>;
    sessionStatus?: number;
    sessionBody?: Record<string, unknown>;
    callback?: () => Promise<{ code: string; state: string }>;
    tokenCall?: CVNetFlowDeps['cvnetTokenCall'];
    verifyIdToken?: CVNetFlowDeps['verifyIdToken'];
    openExternal?: CVNetFlowDeps['openExternal'];
  } = {}
) {
  const cancelCalls: Array<{ binding: string | null; body: unknown }> = [];
  const controlPlaneFetch = vi.fn(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = String(input);
      const reqBody = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      const headers = new Headers(init?.headers);
      if (url.endsWith('/initiate')) {
        if (overrides.initiateStatus && overrides.initiateStatus !== 200) {
          return new Response(JSON.stringify(overrides.initiateBody ?? {}), {
            status: overrides.initiateStatus,
          });
        }
        return new Response(
          JSON.stringify(
            overrides.initiateBody ?? {
              intent: reqBody.intent,
              issuer: `${HOSTED_CVNET_OP_API_ORIGIN}${CVNET_OIDC_ISSUER_PATH}`,
              token_endpoint: `${HOSTED_CVNET_OP_API_ORIGIN}${CVNET_OIDC_ISSUER_PATH}/token`,
              client_id: CLIENT_ID,
              state: STATE,
              nonce: NONCE,
              scope: 'openid email',
              auth_url: makeAuthUrl(String(reqBody.code_challenge)),
            }
          ),
          { status: 200 }
        );
      }
      if (url.endsWith('/session')) {
        return new Response(
          JSON.stringify(
            overrides.sessionBody ?? {
              access_token: 'acc-1',
              refresh_token: 'ref-1',
              session_id: '11111111-1111-4111-8111-111111111111',
            }
          ),
          { status: overrides.sessionStatus ?? 200 }
        );
      }
      if (url.endsWith('/cancel')) {
        cancelCalls.push({
          binding: headers.get('X-Concord-SSO-Client-Binding'),
          body: reqBody,
        });
        return new Response(null, { status: 204 });
      }
      return new Response(null, { status: 404 });
    }
  );

  const deps: CVNetFlowDeps = {
    apiBase: API_BASE,
    intent: overrides.intent ?? 'sign_in',
    serviceInviteCode: overrides.serviceInviteCode,
    oauthPolicy: { isPackaged: true },
    controlPlaneFetch: controlPlaneFetch as unknown as typeof fetch,
    cvnetFetch: vi.fn() as unknown as typeof fetch,
    openExternal: overrides.openExternal ?? vi.fn().mockResolvedValue(undefined),
    startLoopback: vi.fn().mockResolvedValue({
      port: 41234,
      redirectURI: REDIRECT_URI,
      promise: overrides.callback
        ? overrides.callback()
        : Promise.resolve({ code: 'cb-code', state: STATE }),
      close: vi.fn(),
    }),
    cvnetTokenCall: overrides.tokenCall ?? vi.fn().mockResolvedValue({ idToken: 'id-tok' }),
    verifyIdToken:
      overrides.verifyIdToken ??
      vi.fn().mockResolvedValue({ sub: 'sub-1', jti: 'jti-1', nonce: NONCE }),
  };

  return { deps, controlPlaneFetch, cancelCalls };
}

describe('runCVNetSignIn', () => {
  it('completes sign_in happy path without calling /cancel', async () => {
    const { deps, cancelCalls } = makeDeps({
      sessionBody: {
        access_token: 'acc-1',
        refresh_token: 'ref-1',
        session_id: '11111111-1111-4111-8111-111111111111',
        existing_account_fallback: true,
      },
    });
    const result = await runCVNetSignIn(deps);
    expect(result).toEqual({
      kind: 'tokens',
      accessToken: 'acc-1',
      refreshToken: 'ref-1',
      sessionId: '11111111-1111-4111-8111-111111111111',
      existingAccountFallback: true,
    });
    expect(cancelCalls).toHaveLength(0);
  });

  it('allows empty email on registration_required and propagates existing_account_fallback on MFA', async () => {
    const createDeps = makeDeps({
      intent: 'create',
      serviceInviteCode: 'inv-123',
      sessionBody: {
        status: 'registration_required',
        sso_token: 'sso-tok-1',
        email: '',
      },
    });
    const createResult = await runCVNetSignIn(createDeps.deps);
    expect(createResult).toEqual({
      kind: 'sso_token',
      branch: 'new_user',
      ssoToken: 'sso-tok-1',
      email: '',
    });

    const mfaDeps = makeDeps({
      intent: 'create',
      sessionBody: {
        mfa_required: true,
        mfa_challenge_token: 'mfa-tok-1',
        methods: ['totp'],
        existing_account_fallback: true,
      },
    });
    const mfaResult = await runCVNetSignIn(mfaDeps.deps);
    expect(mfaResult).toMatchObject({
      kind: 'mfa_challenge',
      mfaChallengeToken: 'mfa-tok-1',
      existingAccountFallback: true,
    });
  });

  it('rejects serviceInviteCode on sign_in before making any network call', async () => {
    const { deps, controlPlaneFetch } = makeDeps({
      intent: 'sign_in',
      serviceInviteCode: 'forbidden-invite',
    });
    const result = await runCVNetSignIn(deps);
    expect(result).toEqual({ kind: 'error', code: 'sso_initiate_failed' });
    expect(controlPlaneFetch).not.toHaveBeenCalled();
  });

  it('calls /cancel with matching binding and state on failures after /initiate', async () => {
    const stateMismatch = makeDeps({
      callback: () => Promise.resolve({ code: 'cb-code', state: 'wrong-state' }),
    });
    expect(await runCVNetSignIn(stateMismatch.deps)).toEqual({
      kind: 'error',
      code: 'oauth_provider_error:state_mismatch',
    });
    expect(stateMismatch.cancelCalls).toHaveLength(1);
    expect(stateMismatch.cancelCalls[0].body).toEqual({ state: STATE });
    expect(stateMismatch.cancelCalls[0].binding).toBeTruthy();

    const tokenFail = makeDeps({
      tokenCall: vi.fn().mockRejectedValue(new CVNetFlowError('cvnet_exchange_rejected', 'token')),
    });
    expect(await runCVNetSignIn(tokenFail.deps)).toEqual({
      kind: 'error',
      code: 'cvnet_exchange_rejected',
    });
    expect(tokenFail.cancelCalls).toHaveLength(1);

    const verifyFail = makeDeps({
      verifyIdToken: vi
        .fn()
        .mockRejectedValue(new CVNetFlowError('cvnet_id_token_invalid', 'verify')),
    });
    expect(await runCVNetSignIn(verifyFail.deps)).toEqual({
      kind: 'error',
      code: 'cvnet_id_token_invalid',
    });
    expect(verifyFail.cancelCalls).toHaveLength(1);

    const sessionFail = makeDeps({
      sessionStatus: 403,
      sessionBody: { error_code: 'account_disabled' },
    });
    expect(await runCVNetSignIn(sessionFail.deps)).toEqual({
      kind: 'error',
      code: 'account_disabled',
    });
    expect(sessionFail.cancelCalls).toHaveLength(1);
  });

  it('does NOT call /cancel when /initiate itself fails', async () => {
    const { deps, cancelCalls } = makeDeps({
      initiateStatus: 403,
      initiateBody: { error_code: 'sso_disabled_self_hosted' },
    });
    expect(await runCVNetSignIn(deps)).toEqual({
      kind: 'error',
      code: 'cvnet_sso_disabled',
    });
    expect(cancelCalls).toHaveLength(0);
  });

  it('refuses account_link_available on CVNet', async () => {
    const { deps } = makeDeps({
      sessionBody: {
        account_link_available: true,
        sso_token: 'link-tok',
        masked_email: 'a***@example.org',
      },
    });
    expect(await runCVNetSignIn(deps)).toEqual({
      kind: 'error',
      code: 'sso_session_rejected',
    });
  });

  it('returns sso_initiate_failed on HTTP 200 null body from /initiate', async () => {
    const { deps } = makeDeps();
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response('null', { status: 200, headers: { 'content-type': 'application/json' } })
      );
    deps.controlPlaneFetch = fetchMock as unknown as typeof fetch;
    expect(await runCVNetSignIn(deps)).toEqual({
      kind: 'error',
      code: 'sso_initiate_failed',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/initiate$/);
  });

  it('releases state when /initiate returns malformed 2xx body that includes state', async () => {
    const { deps } = makeDeps();
    const cancelCalls: Array<{ binding: string | null; body: unknown }> = [];
    deps.controlPlaneFetch = vi.fn(
      async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/initiate')) {
          return new Response(JSON.stringify({ state: 'partial-state-1' }), { status: 200 });
        }
        if (url.endsWith('/cancel')) {
          cancelCalls.push({
            binding: new Headers(init?.headers).get('X-Concord-SSO-Client-Binding'),
            body: init?.body ? JSON.parse(String(init.body)) : null,
          });
          return new Response(null, { status: 204 });
        }
        return new Response(null, { status: 404 });
      }
    ) as unknown as typeof fetch;
    expect(await runCVNetSignIn(deps)).toEqual({
      kind: 'error',
      code: 'sso_initiate_failed',
    });
    expect(cancelCalls).toHaveLength(1);
    expect(cancelCalls[0].body).toEqual({ state: 'partial-state-1' });
  });

  it('still calls /cancel when cancelled while /initiate is in flight', async () => {
    const { cancelActiveCVNetFlow } = await import('@/main/oauth/cvnet/cvnetFlow');
    const cancelCalls: Array<{ binding: string | null; body: unknown }> = [];
    const deps = makeDeps().deps;
    deps.controlPlaneFetch = vi.fn(
      async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const url = String(input);
        const reqBody = init?.body
          ? (JSON.parse(String(init.body)) as Record<string, unknown>)
          : {};
        const headers = new Headers(init?.headers);
        if (url.endsWith('/initiate')) {
          cancelActiveCVNetFlow();
          return new Response(
            JSON.stringify({
              intent: reqBody.intent,
              issuer: `${HOSTED_CVNET_OP_API_ORIGIN}${CVNET_OIDC_ISSUER_PATH}`,
              token_endpoint: `${HOSTED_CVNET_OP_API_ORIGIN}${CVNET_OIDC_ISSUER_PATH}/token`,
              client_id: CLIENT_ID,
              state: STATE,
              nonce: NONCE,
              scope: 'openid email',
              auth_url: makeAuthUrl(String(reqBody.code_challenge)),
            }),
            { status: 200 }
          );
        }
        if (url.endsWith('/cancel')) {
          cancelCalls.push({
            binding: headers.get('X-Concord-SSO-Client-Binding'),
            body: reqBody,
          });
          return new Response(null, { status: 204 });
        }
        return new Response(null, { status: 404 });
      }
    ) as unknown as typeof fetch;

    expect(await runCVNetSignIn(deps)).toEqual({
      kind: 'error',
      code: 'sso_cancelled',
    });
    expect(cancelCalls).toHaveLength(1);
    expect(cancelCalls[0].body).toEqual({ state: STATE });
  });
});
