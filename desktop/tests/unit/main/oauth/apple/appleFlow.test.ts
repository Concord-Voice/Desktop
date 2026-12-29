// @vitest-environment node
/**
 * appleFlow orchestration tests (#974): every collaborator mocked via deps.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  APPLE_FLOW_TIMEOUT_MS,
  cancelActiveAppleFlow,
  mapSessionResponse,
  runAppleSignIn,
  type AppleFlowDeps,
} from '@/main/oauth/apple/appleFlow';
import { AppleFlowError } from '@/main/oauth/apple/errors';
import { computeSubjectHash } from '@/main/oauth/ageAssurance/subjectHash';
import type { AgeAssuranceProviderAdapter } from '@/main/oauth/ageAssurance/types';
import {
  HOSTED_API_ORIGIN,
  HOSTED_APPLE_BRIDGE_CALLBACK,
  HOSTED_APPLE_CLIENT_ID,
} from '@/main/oauth/hostedOAuthPolicy';
import type { LoopbackHandle, LoopbackResult } from '@/main/ssoLoopback';

// redirect_uri models the server-built value post-#2306: the registered
// Worker-bridge callback, never the desktop loopback.
const WORKER_CALLBACK = HOSTED_APPLE_BRIDGE_CALLBACK;
const AUTH_URL =
  `https://appleid.apple.com/auth/authorize?client_id=${HOSTED_APPLE_CLIENT_ID}` +
  `&redirect_uri=${encodeURIComponent(WORKER_CALLBACK)}` +
  '&response_type=code&state=state-1&nonce=nonce-1&code_challenge=x&code_challenge_method=S256';

interface FakeLoopback {
  handle: LoopbackHandle;
  resolve: (r: LoopbackResult) => void;
  reject: (e: Error) => void;
  closeCalls: () => number;
}

function makeLoopback(): FakeLoopback {
  let resolveFn!: (r: LoopbackResult) => void;
  let rejectFn!: (e: Error) => void;
  let closes = 0;
  const promise = new Promise<LoopbackResult>((res, rej) => {
    resolveFn = res;
    rejectFn = rej;
  });
  promise.catch(() => undefined);
  const handle: LoopbackHandle = {
    port: 51620,
    redirectURI: 'http://127.0.0.1:51620/oauth/callback',
    bindAddress: '127.0.0.1',
    promise,
    close: () => {
      closes += 1;
      rejectFn(new Error('oauth_cancelled'));
    },
  };
  return { handle, resolve: resolveFn, reject: rejectFn, closeCalls: () => closes };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

interface RigOverrides {
  apiBase?: string;
  oauthPolicy?: AppleFlowDeps['oauthPolicy'];
  initiateBody?: unknown;
  initiateStatus?: number;
  sessionBody?: unknown;
  sessionStatus?: number;
  flowTimeoutMs?: number;
}

function makeDeps(lo: FakeLoopback, o: RigOverrides = {}) {
  const controlPlaneFetch = vi.fn(async (url: RequestInfo | URL) => {
    const u = String(url);
    if (u.includes('/api/v1/auth/sso/apple?')) {
      return jsonResponse(
        o.initiateStatus ?? 200,
        o.initiateBody ?? { auth_url: AUTH_URL, state: 'state-1', nonce: 'nonce-1' }
      );
    }
    if (u.endsWith('/api/v1/auth/sso/apple/session')) {
      return jsonResponse(
        o.sessionStatus ?? 200,
        o.sessionBody ?? {
          access_token: 'at-1',
          refresh_token: 'rt-1',
          session_id: 'session-1',
        }
      );
    }
    throw new Error(`unexpected control-plane url: ${u}`);
  });

  const deps: AppleFlowDeps = {
    apiBase: o.apiBase ?? HOSTED_API_ORIGIN,
    oauthPolicy: o.oauthPolicy,
    controlPlaneFetch: controlPlaneFetch as unknown as typeof fetch,
    appleFetch: vi.fn() as unknown as typeof fetch,
    openExternal: vi.fn(async () => undefined),
    startLoopback: vi.fn(async () => lo.handle),
    signClientSecret: vi.fn(async () => 'broker-jwt'),
    appleTokenCall: vi.fn(async () => ({ idToken: 'idt-1' })),
    verifyIdToken: vi.fn(async () => ({ sub: 's', email: 'e@x.test', emailVerified: true })),
    flowTimeoutMs: o.flowTimeoutMs,
  };
  return { deps, controlPlaneFetch };
}

/** Drives the happy callback after the flow has opened the browser. */
function deliverCallback(lo: FakeLoopback, overrides: Partial<LoopbackResult> = {}) {
  lo.resolve({ code: 'code-1', state: 'state-1', ...overrides });
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cancelActiveAppleFlow(); // never leak an active flow between tests
});

describe('runAppleSignIn — happy path', () => {
  it('uses a fresh client binding on each sign-in attempt', async () => {
    const bindings: string[] = [];
    for (let i = 0; i < 2; i++) {
      const lo = makeLoopback();
      deliverCallback(lo);
      const { deps, controlPlaneFetch } = makeDeps(lo);
      expect((await runAppleSignIn(deps)).kind).toBe('tokens');
      bindings.push(
        new Headers((controlPlaneFetch.mock.calls[0][1] as RequestInit).headers).get(
          'X-Concord-SSO-Client-Binding'
        )!
      );
    }
    expect(bindings[0]).not.toBe(bindings[1]);
  });

  it('installs the initiated state before opening the browser', async () => {
    const lo = makeLoopback();
    deliverCallback(lo);
    const { deps } = makeDeps(lo);
    vi.mocked(deps.openExternal).mockImplementation(async () => {
      expect(vi.mocked(deps.startLoopback).mock.calls[0][0]?.expectedState?.()).toBe('state-1');
    });
    expect((await runAppleSignIn(deps)).kind).toBe('tokens');
    expect(deps.openExternal).toHaveBeenCalledOnce();
  });

  it('rejects an empty initiated state before opening the browser', async () => {
    const lo = makeLoopback();
    const { deps } = makeDeps(lo, {
      initiateBody: { auth_url: AUTH_URL, state: '', nonce: 'nonce-1' },
    });
    expect(await runAppleSignIn(deps)).toEqual({ kind: 'error', code: 'sso_initiate_failed' });
    expect(deps.openExternal).not.toHaveBeenCalled();
  });

  it('reports cancellation while the initiation body is stalled', async () => {
    const lo = makeLoopback();
    const { deps } = makeDeps(lo);
    deps.controlPlaneFetch = vi.fn(
      async () => new Response(new ReadableStream<Uint8Array>({}))
    ) as unknown as typeof fetch;
    const pending = runAppleSignIn(deps);
    await vi.waitFor(() => expect(deps.controlPlaneFetch).toHaveBeenCalledOnce());
    cancelActiveAppleFlow();
    expect(await pending).toEqual({ kind: 'error', code: 'sso_cancelled' });
    expect(deps.openExternal).not.toHaveBeenCalled();
  });

  it('posts nothing to /session when cancelled during ID-token verification', async () => {
    const lo = makeLoopback();
    deliverCallback(lo);
    const { deps, controlPlaneFetch } = makeDeps(lo);
    let releaseVerify!: () => void;
    // A verifier that ignores its signal, so the cancel lands while it is pending.
    deps.verifyIdToken = vi.fn(
      () =>
        new Promise((resolve) => {
          releaseVerify = () => resolve({ sub: 's', email: 'e@x.test', emailVerified: true });
        })
    ) as never;
    const pending = runAppleSignIn(deps);
    await vi.waitFor(() => expect(deps.verifyIdToken).toHaveBeenCalled());
    cancelActiveAppleFlow();
    releaseVerify();
    expect(await pending).toEqual({ kind: 'error', code: 'sso_cancelled' });
    expect(
      controlPlaneFetch.mock.calls.some((c) =>
        String(c[0]).endsWith('/api/v1/auth/sso/apple/session')
      )
    ).toBe(false);
  });

  it('rejects an oversized initiation before opening the browser', async () => {
    const lo = makeLoopback();
    const { deps } = makeDeps(lo, { initiateBody: { padding: 'x'.repeat(2 * 1024 * 1024) } });
    expect(await runAppleSignIn(deps)).toEqual({ kind: 'error', code: 'sso_initiate_failed' });
    expect(deps.openExternal).not.toHaveBeenCalled();
  });

  it('rejects a phishing authorization URL before opening the browser', async () => {
    const lo = makeLoopback();
    lo.resolve({ code: 'code-1', state: 'state-1' });
    const { deps } = makeDeps(lo, {
      initiateBody: {
        auth_url: `https://evil.example/?client_id=x&redirect_uri=${encodeURIComponent(WORKER_CALLBACK)}`,
        state: 'state-1',
        nonce: 'nonce-1',
      },
    });
    expect(await runAppleSignIn(deps)).toEqual({ kind: 'error', code: 'sso_initiate_failed' });
    expect(deps.openExternal).not.toHaveBeenCalled();
    expect(deps.appleTokenCall).not.toHaveBeenCalled();
    expect(lo.closeCalls()).toBe(1);
  });

  it('rejects an Apple URL that redirects away from the registered bridge', async () => {
    const lo = makeLoopback();
    lo.resolve({ code: 'code-1', state: 'state-1' });
    const { deps } = makeDeps(lo, {
      initiateBody: {
        auth_url:
          'https://appleid.apple.com/auth/authorize?client_id=attacker&redirect_uri=https%3A%2F%2Fevil.example%2Fcallback',
        state: 'state-1',
        nonce: 'nonce-1',
      },
    });
    expect(await runAppleSignIn(deps)).toEqual({ kind: 'error', code: 'sso_initiate_failed' });
    expect(deps.openExternal).not.toHaveBeenCalled();
  });

  it.each([
    'https://appleid.apple.com.evil.example/auth/authorize?client_id=x&redirect_uri=y',
    'https://appleid.apple.com@evil.example/auth/authorize?client_id=x&redirect_uri=y',
    'https://user:password@appleid.apple.com/auth/authorize?client_id=x&redirect_uri=y',
    'https://appleid.apple.com:444/auth/authorize?client_id=x&redirect_uri=y',
    'https://appleid.apple.com/auth/authorize/other?client_id=x&redirect_uri=y',
    'https://accounts.google.com/o/oauth2/v2/auth?client_id=x&redirect_uri=y',
    'http://appleid.apple.com/auth/authorize?client_id=x&redirect_uri=y',
    'https://appleid.apple.com/auth/authorize?client_id=x&redirect_uri=y#fragment',
    'https://appleid.apple.com/auth/authorize?client_id=x&redirect_uri=y#',
    'https://appleid.apple.com/auth/authorize?client_id=x&redirect_uri=y&redirect_%75ri=z',
    'https://appleid.apple.com/auth/authorize?client_id=x&redirect_uri=y&nonce=a&nonce=b',
    'https://appleid.apple.com/auth/authorize?client_id=x&redirect_uri=y&state=%zz',
    'not a URL',
  ])('rejects an unsafe Apple authorization URL: %s', async (authUrl) => {
    const lo = makeLoopback();
    lo.resolve({ code: 'code-1', state: 'state-1' });
    const { deps } = makeDeps(lo, {
      initiateBody: {
        auth_url: authUrl.replace(
          'redirect_uri=y',
          `redirect_uri=${encodeURIComponent(WORKER_CALLBACK)}`
        ),
        state: 'state-1',
        nonce: 'nonce-1',
      },
    });
    expect(await runAppleSignIn(deps)).toEqual({ kind: 'error', code: 'sso_initiate_failed' });
    expect(deps.openExternal).not.toHaveBeenCalled();
    expect(deps.appleTokenCall).not.toHaveBeenCalled();
    expect(lo.closeCalls()).toBe(1);
  });

  it('opens the canonical validated Apple URL', async () => {
    const lo = makeLoopback();
    lo.resolve({ code: 'code-1', state: 'state-1' });
    const { deps } = makeDeps(lo, {
      initiateBody: {
        auth_url: `HTTPS://APPLEID.APPLE.COM:443/auth/authorize?client_id=${HOSTED_APPLE_CLIENT_ID}&redirect_uri=${encodeURIComponent(WORKER_CALLBACK)}`,
        state: 'state-1',
        nonce: 'nonce-1',
      },
    });
    await runAppleSignIn(deps);
    expect(deps.openExternal).toHaveBeenCalledWith(
      `https://appleid.apple.com/auth/authorize?client_id=${HOSTED_APPLE_CLIENT_ID}&redirect_uri=${encodeURIComponent(WORKER_CALLBACK)}`
    );
  });

  it('chains pkce → loopback → initiate → browser → broker → token → verify → session', async () => {
    const lo = makeLoopback();
    const { deps, controlPlaneFetch } = makeDeps(lo);
    const p = runAppleSignIn(deps);
    await vi.waitFor(() => expect(deps.openExternal).toHaveBeenCalledWith(AUTH_URL));
    deliverCallback(lo, { appleUserData: '{"name":{"firstName":"Jane"}}' });

    await expect(p).resolves.toEqual({
      kind: 'tokens',
      accessToken: 'at-1',
      refreshToken: 'rt-1',
      sessionId: 'session-1',
    });

    // initiate carried the loopback redirect AND a shaped S256 challenge
    const initiateUrl = String(controlPlaneFetch.mock.calls[0][0]);
    expect(initiateUrl).toContain('redirect_uri=http%3A%2F%2F127.0.0.1%3A51620%2Foauth%2Fcallback');
    expect(initiateUrl).toMatch(/code_challenge=[A-Za-z0-9_-]{43}/);
    const binding = new Headers((controlPlaneFetch.mock.calls[0][1] as RequestInit).headers).get(
      'X-Concord-SSO-Client-Binding'
    );
    expect(binding).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(
      new Headers((controlPlaneFetch.mock.calls[1][1] as RequestInit).headers).get(
        'X-Concord-SSO-Client-Binding'
      )
    ).toBe(binding);
    expect(initiateUrl).not.toContain(binding!);

    // token call got client_id + redirect_uri parsed from the auth_url, the
    // loopback code, and a verifier whose S256 equals the sent challenge
    const tokenArgs = (deps.appleTokenCall as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(tokenArgs.clientId).toBe('chat.concordvoice.signin');
    // Byte-for-byte replay of the Worker redirect Apple saw at /authorize
    // (RFC 6749 §4.1.3) — parsed from auth_url, NOT the local loopback.
    expect(tokenArgs.redirectUri).toBe(WORKER_CALLBACK);
    expect(tokenArgs.code).toBe('code-1');
    expect(tokenArgs.clientSecret).toBe('broker-jwt');
    // The binding is its own secret, never the PKCE verifier or its challenge.
    const codeChallenge = new URL(initiateUrl).searchParams.get('code_challenge');
    expect(codeChallenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(tokenArgs.codeVerifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(binding).not.toBe(tokenArgs.codeVerifier);
    expect(binding).not.toBe(codeChallenge);

    // verify bound the initiate nonce AND the flow AbortSignal (so JWKS
    // fetches die with the flow — #1486 review fix)
    const verifyArgs = (deps.verifyIdToken as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(verifyArgs.expectedNonce).toBe('nonce-1');
    expect(verifyArgs.idToken).toBe('idt-1');
    expect(verifyArgs.signal).toBeInstanceOf(AbortSignal);

    // session POST threaded id_token + state + apple_user_data
    const sessionInit = controlPlaneFetch.mock.calls[1][1] as RequestInit;
    expect(JSON.parse(String(sessionInit.body))).toEqual({
      id_token: 'idt-1',
      state: 'state-1',
      apple_user_data: '{"name":{"firstName":"Jane"}}',
    });
    expect(String(sessionInit.body)).not.toContain(binding!);

    // loopback gets the FLOW deadline, not the 60s default (spec R2)
    expect(deps.startLoopback).toHaveBeenCalledWith({
      timeoutMs: APPLE_FLOW_TIMEOUT_MS,
      expectedState: expect.any(Function),
    });
  });

  it('omits apple_user_data when the loopback returned none', async () => {
    const lo = makeLoopback();
    const { deps, controlPlaneFetch } = makeDeps(lo);
    const p = runAppleSignIn(deps);
    await vi.waitFor(() => expect(deps.openExternal).toHaveBeenCalled());
    deliverCallback(lo);
    await p;
    const sessionInit = controlPlaneFetch.mock.calls[1][1] as RequestInit;
    expect(JSON.parse(String(sessionInit.body))).not.toHaveProperty('apple_user_data');
  });
});

describe('runAppleSignIn — origin-to-audience binding', () => {
  const SELF_HOSTED_ORIGIN = 'https://voice.example';
  const SELF_HOSTED_CLIENT_ID = 'example.voice.signin';
  const SELF_HOSTED_CALLBACK = `${SELF_HOSTED_ORIGIN}/auth/sso/apple/callback`;

  it('hosted happy path enforces HOSTED_APPLE_CLIENT_ID, HOSTED_APPLE_BRIDGE_CALLBACK, and empty disallowedAudiences', async () => {
    const lo = makeLoopback();
    deliverCallback(lo);
    const { deps } = makeDeps(lo);
    await expect(runAppleSignIn(deps)).resolves.toMatchObject({ kind: 'tokens' });
    expect(deps.appleTokenCall).toHaveBeenCalledWith(
      expect.objectContaining({
        clientId: HOSTED_APPLE_CLIENT_ID,
        redirectUri: HOSTED_APPLE_BRIDGE_CALLBACK,
      })
    );
    expect(deps.verifyIdToken).toHaveBeenCalledWith(
      expect.objectContaining({
        clientId: HOSTED_APPLE_CLIENT_ID,
        disallowedAudiences: [],
      })
    );
  });

  it('self-hosted happy path validates origin callback and passes disallowedAudiences: [HOSTED_APPLE_CLIENT_ID]', async () => {
    const lo = makeLoopback();
    deliverCallback(lo);
    const selfHostedAuthUrl =
      `https://appleid.apple.com/auth/authorize?client_id=${SELF_HOSTED_CLIENT_ID}` +
      `&redirect_uri=${encodeURIComponent(SELF_HOSTED_CALLBACK)}` +
      '&response_type=code&state=state-1&nonce=nonce-1';
    const { deps, controlPlaneFetch } = makeDeps(lo, {
      apiBase: SELF_HOSTED_ORIGIN,
      initiateBody: { auth_url: selfHostedAuthUrl, state: 'state-1', nonce: 'nonce-1' },
    });

    await expect(runAppleSignIn(deps)).resolves.toMatchObject({ kind: 'tokens' });
    expect(String(controlPlaneFetch.mock.calls[0][0])).toMatch(
      new RegExp(`^${SELF_HOSTED_ORIGIN}/api/v1/auth/sso/apple\\?`)
    );
    expect(deps.openExternal).toHaveBeenCalledWith(selfHostedAuthUrl);
    expect(deps.appleTokenCall).toHaveBeenCalledWith(
      expect.objectContaining({
        clientId: SELF_HOSTED_CLIENT_ID,
        redirectUri: SELF_HOSTED_CALLBACK,
      })
    );
    expect(deps.verifyIdToken).toHaveBeenCalledWith(
      expect.objectContaining({
        clientId: SELF_HOSTED_CLIENT_ID,
        disallowedAudiences: [HOSTED_APPLE_CLIENT_ID],
      })
    );
  });

  it.each([HOSTED_APPLE_CLIENT_ID, HOSTED_APPLE_CLIENT_ID.toUpperCase()])(
    'rejects self-hosted origin returning hosted client_id (%s) before openExternal',
    async (clientId) => {
      const lo = makeLoopback();
      deliverCallback(lo);
      const { deps } = makeDeps(lo, {
        apiBase: SELF_HOSTED_ORIGIN,
        initiateBody: {
          auth_url:
            `https://appleid.apple.com/auth/authorize?client_id=${encodeURIComponent(clientId)}` +
            `&redirect_uri=${encodeURIComponent(SELF_HOSTED_CALLBACK)}`,
          state: 'state-1',
          nonce: 'nonce-1',
        },
      });

      await expect(runAppleSignIn(deps)).resolves.toEqual({
        kind: 'error',
        code: 'sso_initiate_failed',
      });
      expect(deps.openExternal).not.toHaveBeenCalled();
      expect(deps.appleTokenCall).not.toHaveBeenCalled();
      expect(lo.closeCalls()).toBe(1);
    }
  );

  it.each([HOSTED_APPLE_BRIDGE_CALLBACK, 'https://other.example/auth/sso/apple/callback'])(
    'rejects self-hosted origin returning disallowed callback (%s) before openExternal',
    async (redirectUri) => {
      const lo = makeLoopback();
      deliverCallback(lo);
      const { deps } = makeDeps(lo, {
        apiBase: SELF_HOSTED_ORIGIN,
        initiateBody: {
          auth_url:
            `https://appleid.apple.com/auth/authorize?client_id=${SELF_HOSTED_CLIENT_ID}` +
            `&redirect_uri=${encodeURIComponent(redirectUri)}`,
          state: 'state-1',
          nonce: 'nonce-1',
        },
      });

      await expect(runAppleSignIn(deps)).resolves.toEqual({
        kind: 'error',
        code: 'sso_initiate_failed',
      });
      expect(deps.openExternal).not.toHaveBeenCalled();
      expect(deps.appleTokenCall).not.toHaveBeenCalled();
      expect(lo.closeCalls()).toBe(1);
    }
  );

  it('rejects hosted origin returning a non-hosted client_id before openExternal', async () => {
    const lo = makeLoopback();
    deliverCallback(lo);
    const { deps } = makeDeps(lo, {
      initiateBody: {
        auth_url:
          'https://appleid.apple.com/auth/authorize?client_id=other.concordvoice.signin' +
          `&redirect_uri=${encodeURIComponent(HOSTED_APPLE_BRIDGE_CALLBACK)}`,
        state: 'state-1',
        nonce: 'nonce-1',
      },
    });

    await expect(runAppleSignIn(deps)).resolves.toEqual({
      kind: 'error',
      code: 'sso_initiate_failed',
    });
    expect(deps.openExternal).not.toHaveBeenCalled();
    expect(deps.appleTokenCall).not.toHaveBeenCalled();
    expect(lo.closeCalls()).toBe(1);
  });

  it.each([
    '',
    'https://169.254.169.254',
    'https://voice.example/subpath',
    'http://localhost:8080',
  ])(
    'rejects invalid or packaged loopback apiBase (%j) before startLoopback and controlPlaneFetch',
    async (apiBase) => {
      const lo = makeLoopback();
      const { deps, controlPlaneFetch } = makeDeps(lo, { apiBase });

      await expect(runAppleSignIn(deps)).resolves.toEqual({
        kind: 'error',
        code: 'sso_initiate_failed',
      });
      expect(deps.startLoopback).not.toHaveBeenCalled();
      expect(controlPlaneFetch).not.toHaveBeenCalled();
      expect(deps.openExternal).not.toHaveBeenCalled();
    }
  );

  it('unpackaged dev_first_party fails closed when devAppleClientId is unset and succeeds when set', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const devOrigin = 'http://localhost:8080';
      const loUnset = makeLoopback();
      const { deps: unsetDeps, controlPlaneFetch: unsetFetch } = makeDeps(loUnset, {
        apiBase: devOrigin,
        oauthPolicy: {
          isPackaged: false,
          devFirstPartyOrigin: devOrigin,
        },
      });
      await expect(runAppleSignIn(unsetDeps)).resolves.toEqual({
        kind: 'error',
        code: 'sso_initiate_failed',
      });
      expect(unsetDeps.startLoopback).not.toHaveBeenCalled();
      expect(unsetFetch).not.toHaveBeenCalled();

      const devClientId = 'dev.concordvoice.signin';
      const devCallback = `${devOrigin}/auth/sso/apple/callback`;
      const loSet = makeLoopback();
      deliverCallback(loSet);
      const { deps: setDeps } = makeDeps(loSet, {
        apiBase: devOrigin,
        oauthPolicy: {
          isPackaged: false,
          devFirstPartyOrigin: devOrigin,
          devAppleClientId: devClientId,
        },
        initiateBody: {
          auth_url:
            `https://appleid.apple.com/auth/authorize?client_id=${devClientId}` +
            `&redirect_uri=${encodeURIComponent(devCallback)}`,
          state: 'state-1',
          nonce: 'nonce-1',
        },
      });
      await expect(runAppleSignIn(setDeps)).resolves.toMatchObject({ kind: 'tokens' });
      expect(setDeps.appleTokenCall).toHaveBeenCalledWith(
        expect.objectContaining({
          clientId: devClientId,
          redirectUri: devCallback,
        })
      );
      expect(setDeps.verifyIdToken).toHaveBeenCalledWith(
        expect.objectContaining({
          clientId: devClientId,
          disallowedAudiences: [HOSTED_APPLE_CLIENT_ID],
        })
      );
    } finally {
      warn.mockRestore();
    }
  });
});

describe('runAppleSignIn — failure taxonomy', () => {
  it('initiate non-OK → sso_initiate_failed', async () => {
    const lo = makeLoopback();
    const { deps } = makeDeps(lo, { initiateStatus: 503 });
    await expect(runAppleSignIn(deps)).resolves.toEqual({
      kind: 'error',
      code: 'sso_initiate_failed',
    });
  });

  it('initiate malformed body (missing nonce) → sso_initiate_failed', async () => {
    const lo = makeLoopback();
    const { deps } = makeDeps(lo, { initiateBody: { auth_url: AUTH_URL, state: 'state-1' } });
    await expect(runAppleSignIn(deps)).resolves.toEqual({
      kind: 'error',
      code: 'sso_initiate_failed',
    });
  });

  it('loopback timeout → sso_cancelled', async () => {
    const lo = makeLoopback();
    const { deps } = makeDeps(lo);
    const p = runAppleSignIn(deps);
    await vi.waitFor(() => expect(deps.openExternal).toHaveBeenCalled());
    lo.reject(new Error('oauth_timeout'));
    await expect(p).resolves.toEqual({ kind: 'error', code: 'sso_cancelled' });
  });

  it('provider error passes through the oauth_provider_error family', async () => {
    const lo = makeLoopback();
    const { deps } = makeDeps(lo);
    const p = runAppleSignIn(deps);
    await vi.waitFor(() => expect(deps.openExternal).toHaveBeenCalled());
    lo.reject(new Error('oauth_provider_error:user_cancelled_authorize'));
    await expect(p).resolves.toEqual({
      kind: 'error',
      code: 'oauth_provider_error:user_cancelled_authorize',
    });
  });

  it('callback state mismatch → oauth_provider_error:state_mismatch (constant-time compare)', async () => {
    const lo = makeLoopback();
    const { deps } = makeDeps(lo);
    const p = runAppleSignIn(deps);
    await vi.waitFor(() => expect(deps.openExternal).toHaveBeenCalled());
    deliverCallback(lo, { state: 'tampered-state' });
    await expect(p).resolves.toEqual({
      kind: 'error',
      code: 'oauth_provider_error:state_mismatch',
    });
    expect(deps.signClientSecret).not.toHaveBeenCalled();
  });

  it('broker failure surfaces its taxonomy code', async () => {
    const lo = makeLoopback();
    const { deps } = makeDeps(lo);
    (deps.signClientSecret as ReturnType<typeof vi.fn>).mockRejectedValue(
      new AppleFlowError('sso_state_expired', 'broker')
    );
    const p = runAppleSignIn(deps);
    await vi.waitFor(() => expect(deps.openExternal).toHaveBeenCalled());
    deliverCallback(lo);
    await expect(p).resolves.toEqual({ kind: 'error', code: 'sso_state_expired' });
  });

  it('apple 5xx retries ONCE then surfaces apple_unavailable', async () => {
    const lo = makeLoopback();
    const { deps } = makeDeps(lo);
    (deps.appleTokenCall as ReturnType<typeof vi.fn>).mockRejectedValue(
      new AppleFlowError('apple_unavailable', 'apple_token')
    );
    const p = runAppleSignIn(deps);
    await vi.waitFor(() => expect(deps.openExternal).toHaveBeenCalled());
    deliverCallback(lo);
    await expect(p).resolves.toEqual({ kind: 'error', code: 'apple_unavailable' });
    expect(deps.appleTokenCall).toHaveBeenCalledTimes(2);
  });

  it('apple 400 is NOT retried', async () => {
    const lo = makeLoopback();
    const { deps } = makeDeps(lo);
    (deps.appleTokenCall as ReturnType<typeof vi.fn>).mockRejectedValue(
      new AppleFlowError('apple_exchange_rejected', 'apple_token')
    );
    const p = runAppleSignIn(deps);
    await vi.waitFor(() => expect(deps.openExternal).toHaveBeenCalled());
    deliverCallback(lo);
    await expect(p).resolves.toEqual({ kind: 'error', code: 'apple_exchange_rejected' });
    expect(deps.appleTokenCall).toHaveBeenCalledTimes(1);
  });

  it('JWKS-unavailable retries once and can SUCCEED on the second attempt', async () => {
    const lo = makeLoopback();
    const { deps } = makeDeps(lo);
    (deps.verifyIdToken as ReturnType<typeof vi.fn>)
      .mockRejectedValueOnce(new AppleFlowError('apple_verification_unavailable', 'verify'))
      .mockResolvedValueOnce({ sub: 's', emailVerified: true });
    const p = runAppleSignIn(deps);
    await vi.waitFor(() => expect(deps.openExternal).toHaveBeenCalled());
    deliverCallback(lo);
    await expect(p).resolves.toEqual({
      kind: 'tokens',
      accessToken: 'at-1',
      refreshToken: 'rt-1',
      sessionId: 'session-1',
    });
    expect(deps.verifyIdToken).toHaveBeenCalledTimes(2);
  });

  it('invalid id_token is NEVER retried', async () => {
    const lo = makeLoopback();
    const { deps } = makeDeps(lo);
    (deps.verifyIdToken as ReturnType<typeof vi.fn>).mockRejectedValue(
      new AppleFlowError('apple_id_token_invalid', 'verify')
    );
    const p = runAppleSignIn(deps);
    await vi.waitFor(() => expect(deps.openExternal).toHaveBeenCalled());
    deliverCallback(lo);
    await expect(p).resolves.toEqual({ kind: 'error', code: 'apple_id_token_invalid' });
    expect(deps.verifyIdToken).toHaveBeenCalledTimes(1);
  });

  it('session non-OK → sso_session_rejected', async () => {
    const lo = makeLoopback();
    const { deps } = makeDeps(lo, {
      sessionStatus: 401,
      sessionBody: { error_code: 'invalid_state' },
    });
    const p = runAppleSignIn(deps);
    await vi.waitFor(() => expect(deps.openExternal).toHaveBeenCalled());
    deliverCallback(lo);
    await expect(p).resolves.toEqual({ kind: 'error', code: 'sso_session_rejected' });
  });
});

describe('runAppleSignIn — lifecycle', () => {
  it('cancelActiveAppleFlow mid-loopback → sso_cancelled + loopback closed', async () => {
    const lo = makeLoopback();
    const { deps } = makeDeps(lo);
    const p = runAppleSignIn(deps);
    await vi.waitFor(() => expect(deps.openExternal).toHaveBeenCalled());
    cancelActiveAppleFlow();
    await expect(p).resolves.toEqual({ kind: 'error', code: 'sso_cancelled' });
    expect(lo.closeCalls()).toBeGreaterThanOrEqual(1);
  });

  it('the flow deadline tears the flow down → sso_cancelled', async () => {
    const lo = makeLoopback();
    const { deps } = makeDeps(lo, { flowTimeoutMs: 20 });
    const p = runAppleSignIn(deps); // never deliver the callback
    await expect(p).resolves.toEqual({ kind: 'error', code: 'sso_cancelled' });
    expect(lo.closeCalls()).toBeGreaterThanOrEqual(1);
  });

  it('a second invocation supersedes (cancels) the first', async () => {
    const lo1 = makeLoopback();
    const { deps: deps1 } = makeDeps(lo1);
    const p1 = runAppleSignIn(deps1);
    await vi.waitFor(() => expect(deps1.openExternal).toHaveBeenCalled());

    const lo2 = makeLoopback();
    const { deps: deps2 } = makeDeps(lo2);
    const p2 = runAppleSignIn(deps2);

    await expect(p1).resolves.toEqual({ kind: 'error', code: 'sso_cancelled' });
    await vi.waitFor(() => expect(deps2.openExternal).toHaveBeenCalled());
    deliverCallback(lo2);
    await expect(p2).resolves.toEqual({
      kind: 'tokens',
      accessToken: 'at-1',
      refreshToken: 'rt-1',
      sessionId: 'session-1',
    });
  });

  it('rejects a non-https auth_url without opening the browser', async () => {
    const lo = makeLoopback();
    const { deps } = makeDeps(lo, {
      initiateBody: {
        auth_url: 'http://appleid.apple.com/auth/authorize?client_id=x&redirect_uri=y',
        state: 'state-1',
        nonce: 'nonce-1',
      },
    });
    await expect(runAppleSignIn(deps)).resolves.toEqual({
      kind: 'error',
      code: 'sso_initiate_failed',
    });
    expect(deps.openExternal).not.toHaveBeenCalled();
  });
});

describe('mapSessionResponse', () => {
  it('maps the complete session credential tuple → main-only tokens', () => {
    expect(mapSessionResponse({ access_token: 'a', refresh_token: 'r', session_id: 's' })).toEqual({
      kind: 'tokens',
      accessToken: 'a',
      refreshToken: 'r',
      sessionId: 's',
    });
  });

  it('rejects an incomplete credential tuple', () => {
    expect(mapSessionResponse({ access_token: 'a' })).toEqual({
      kind: 'error',
      code: 'sso_session_rejected',
    });
  });

  it('maps mfa_challenge_token → mfa_challenge with methods passthrough', () => {
    expect(
      mapSessionResponse({
        mfa_challenge_token: 'm',
        methods: ['totp', 'webauthn'],
        recovery_only_methods: ['backup_code'],
        webauthn_options: { rpId: 'x' },
        default_method: 'totp',
      })
    ).toEqual({
      kind: 'mfa_challenge',
      mfaChallengeToken: 'm',
      methods: ['totp', 'webauthn'],
      recoveryOnlyMethods: ['backup_code'],
      webauthnOptions: { rpId: 'x' },
      defaultMethod: 'totp',
    });
  });

  // #3663 review. Mutant: the field copied unchecked.
  it('drops a default_method that is not a string', () => {
    const mapped = mapSessionResponse({ mfa_challenge_token: 'm', methods: [], default_method: 7 });
    expect(mapped).toMatchObject({ kind: 'mfa_challenge' });
    expect((mapped as { defaultMethod?: unknown }).defaultMethod).toBeUndefined();
  });

  it('maps sso_registration_required → sso_token/new_user', () => {
    expect(
      mapSessionResponse({
        sso_registration_required: true,
        sso_token: 't',
        email: 'e@x.test',
        name: 'Jane Doe',
      })
    ).toEqual({
      kind: 'sso_token',
      branch: 'new_user',
      ssoToken: 't',
      email: 'e@x.test',
      name: 'Jane Doe',
    });
  });

  it('maps account_link_available → sso_token/account_link', () => {
    expect(
      mapSessionResponse({
        account_link_available: true,
        sso_token: 't',
        masked_email: 'j***@x.test',
      })
    ).toEqual({
      kind: 'sso_token',
      branch: 'account_link',
      ssoToken: 't',
      maskedEmail: 'j***@x.test',
    });
  });

  it('maps an unrecognized shape → error sso_session_rejected', () => {
    expect(mapSessionResponse({ surprise: true })).toEqual({
      kind: 'error',
      code: 'sso_session_rejected',
    });
  });
});

describe('runAppleSignIn — age assurance (Desktop#50)', () => {
  const FIXED_NOW = new Date(Date.UTC(2026, 4, 10)); // 2026-05-10

  function adultAdapter(): AgeAssuranceProviderAdapter {
    return {
      fetchAgeSignal: vi.fn(async () => ({
        status: 'available',
        signal: {
          kind: 'apple_declared_age_range',
          lowerBound: 18,
          upperBound: null,
          rawToken: 'RAW_APPLE_TOKEN_SENTINEL',
        },
      })),
    };
  }

  it('omits ageAssurance when ageAssuranceAdapter is omitted', async () => {
    const lo = makeLoopback();
    deliverCallback(lo);
    const { deps } = makeDeps(lo);

    const result = await runAppleSignIn(deps);
    expect(result).toEqual({
      kind: 'tokens',
      accessToken: 'at-1',
      refreshToken: 'rt-1',
      sessionId: 'session-1',
    });
    expect(Object.hasOwn(result, 'ageAssurance')).toBe(false);
  });

  it.each<{
    label: string;
    sessionBody: Record<string, unknown>;
    expectedKind: 'tokens' | 'mfa_challenge' | 'sso_token';
    expectedBranch?: 'new_user' | 'account_link';
  }>([
    {
      label: 'tokens',
      sessionBody: { access_token: 'at-1', refresh_token: 'rt-1', session_id: 'session-1' },
      expectedKind: 'tokens',
    },
    {
      label: 'mfa_challenge',
      sessionBody: { mfa_challenge_token: 'mfa-1', methods: ['totp'] },
      expectedKind: 'mfa_challenge',
    },
    {
      label: 'sso_token (new_user)',
      sessionBody: {
        sso_registration_required: true,
        sso_token: 'sso-reg-1',
        email: 'a@x.test',
      },
      expectedKind: 'sso_token',
      expectedBranch: 'new_user',
    },
    {
      label: 'sso_token (account_link)',
      sessionBody: {
        account_link_available: true,
        sso_token: 'sso-link-1',
        masked_email: 'a***@x.test',
      },
      expectedKind: 'sso_token',
      expectedBranch: 'account_link',
    },
  ])(
    'attaches derived ageAssurance on $label when adapter provides a signal',
    async ({ sessionBody, expectedKind, expectedBranch }) => {
      const lo = makeLoopback();
      deliverCallback(lo);
      const { deps } = makeDeps(lo, { sessionBody });
      deps.ageAssuranceAdapter = adultAdapter();
      deps.now = () => FIXED_NOW;

      const result = await runAppleSignIn(deps);
      expect(result.kind).toBe(expectedKind);
      if (expectedBranch && result.kind === 'sso_token') {
        expect(result.branch).toBe(expectedBranch);
      }
      expect(result).toMatchObject({
        ageAssurance: {
          provider: 'apple',
          validAge: true,
          nsfwAuth: true,
          assuredDate: '2026-05-10',
          subHash: computeSubjectHash('apple', 's'),
        },
      });
      expect(JSON.stringify(result)).not.toContain('RAW_APPLE_TOKEN_SENTINEL');
    }
  );

  it('NEVER attaches ageAssurance on error results', async () => {
    const lo = makeLoopback();
    deliverCallback(lo);
    const { deps } = makeDeps(lo, {
      sessionStatus: 401,
      sessionBody: { error_code: 'invalid_state' },
    });
    const adapter = adultAdapter();
    deps.ageAssuranceAdapter = adapter;

    const result = await runAppleSignIn(deps);
    expect(result).toEqual({ kind: 'error', code: 'sso_session_rejected' });
    expect(Object.hasOwn(result, 'ageAssurance')).toBe(false);
    expect(adapter.fetchAgeSignal).not.toHaveBeenCalled();
  });

  it('does not fail SSO sign-in when ageAssuranceAdapter throws', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const lo = makeLoopback();
      deliverCallback(lo);
      const { deps } = makeDeps(lo);
      deps.ageAssuranceAdapter = {
        fetchAgeSignal: vi.fn(async () => {
          throw new Error('native bridge crash');
        }),
      };

      const result = await runAppleSignIn(deps);
      expect(result).toEqual({
        kind: 'tokens',
        accessToken: 'at-1',
        refreshToken: 'rt-1',
        sessionId: 'session-1',
      });
      expect(Object.hasOwn(result, 'ageAssurance')).toBe(false);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('returns sso_cancelled if flow is cancelled while awaiting ageAssuranceAdapter', async () => {
    const lo = makeLoopback();
    deliverCallback(lo);
    const { deps } = makeDeps(lo);
    deps.ageAssuranceAdapter = {
      fetchAgeSignal: vi.fn(async () => {
        cancelActiveAppleFlow();
        return {
          status: 'available' as const,
          signal: {
            kind: 'apple_declared_age_range' as const,
            lowerBound: 18,
            upperBound: null,
          },
        };
      }),
    };

    await expect(runAppleSignIn(deps)).resolves.toEqual({ kind: 'error', code: 'sso_cancelled' });
  });
});
