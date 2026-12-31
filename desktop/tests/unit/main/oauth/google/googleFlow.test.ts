// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  runGoogleSignIn,
  cancelActiveGoogleFlow,
  GOOGLE_FLOW_TIMEOUT_MS,
} from '../../../../../src/main/oauth/google/googleFlow';
import type { GoogleFlowDeps } from '../../../../../src/main/oauth/google/googleFlow';
import { computeSubjectHash } from '../../../../../src/main/oauth/ageAssurance/subjectHash';
import type { AgeAssuranceProviderAdapter } from '../../../../../src/main/oauth/ageAssurance/types';
import {
  HOSTED_API_ORIGIN,
  HOSTED_GOOGLE_CLIENT_ID,
} from '../../../../../src/main/oauth/hostedOAuthPolicy';

function makeLoopback() {
  let resolveCb!: (v: { code: string; state: string }) => void;
  let rejectCb!: (e: Error) => void;
  const promise = new Promise<{ code: string; state: string }>((res, rej) => {
    resolveCb = res;
    rejectCb = rej;
  });
  promise.catch(() => undefined);
  return {
    handle: {
      port: 5123,
      redirectURI: 'http://127.0.0.1:5123/oauth/callback',
      bindAddress: '127.0.0.1',
      promise,
      close: vi.fn(() => rejectCb(new Error('oauth_cancelled'))),
    },
    resolveCb,
    rejectCb,
  };
}

function makeDeps(
  lo: ReturnType<typeof makeLoopback>,
  over: Partial<GoogleFlowDeps> = {}
): GoogleFlowDeps {
  return {
    apiBase: HOSTED_API_ORIGIN,
    clientSecret: 'sek',
    controlPlaneFetch: vi.fn(async (input: unknown) => {
      const url = String(input);
      if (url.includes('/auth/sso/google?'))
        return new Response(
          JSON.stringify({
            auth_url: `https://accounts.google.com/o/oauth2/v2/auth?client_id=${encodeURIComponent(HOSTED_GOOGLE_CLIENT_ID)}&redirect_uri=http%3A%2F%2F127.0.0.1%3A5123%2Foauth%2Fcallback&x=1`,
            state: 'STATE',
            nonce: 'NONCE',
          }),
          { status: 200 }
        );
      if (url.endsWith('/auth/sso/google/session'))
        return new Response(
          JSON.stringify({
            status: 'authenticated',
            access_token: 'AT',
            refresh_token: 'RT',
            session_id: 'SID',
          }),
          { status: 200 }
        );
      return new Response('{}', { status: 404 });
    }) as unknown as typeof fetch,
    googleFetch: vi.fn(async () => new Response('{}', { status: 200 })) as unknown as typeof fetch,
    openExternal: vi.fn(async () => {}),
    startLoopback: vi.fn(async () => lo.handle) as unknown as GoogleFlowDeps['startLoopback'],
    googleTokenCall: vi.fn(async () => ({ idToken: 'IDT' })),
    verifyIdToken: vi.fn(async () => ({ sub: 'g-sub', email: 'a@b.com', email_verified: true })),
    flowTimeoutMs: 1000,
    ...over,
  };
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => cancelActiveGoogleFlow());

describe('runGoogleSignIn', () => {
  it('uses a fresh client binding on each sign-in attempt', async () => {
    const bindings: string[] = [];
    for (let i = 0; i < 2; i++) {
      const lo = makeLoopback();
      lo.resolveCb({ code: 'CODE', state: 'STATE' });
      const deps = makeDeps(lo);
      expect((await runGoogleSignIn(deps)).kind).toBe('tokens');
      bindings.push(
        new Headers(vi.mocked(deps.controlPlaneFetch).mock.calls[0][1]?.headers).get(
          'X-Concord-SSO-Client-Binding'
        )!
      );
    }
    expect(bindings[0]).not.toBe(bindings[1]);
  });

  it('installs the initiated state before opening the browser', async () => {
    const lo = makeLoopback();
    lo.resolveCb({ code: 'CODE', state: 'STATE' });
    const deps = makeDeps(lo);
    vi.mocked(deps.openExternal).mockImplementation(async () => {
      expect(vi.mocked(deps.startLoopback).mock.calls[0][0]?.expectedState?.()).toBe('STATE');
    });
    expect((await runGoogleSignIn(deps)).kind).toBe('tokens');
    expect(deps.openExternal).toHaveBeenCalledOnce();
  });

  it('rejects an empty initiated state before opening the browser', async () => {
    const lo = makeLoopback();
    const deps = makeDeps(lo, {
      controlPlaneFetch: vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              auth_url: `https://accounts.google.com/o/oauth2/v2/auth?client_id=${encodeURIComponent(HOSTED_GOOGLE_CLIENT_ID)}&redirect_uri=http%3A%2F%2F127.0.0.1%3A5123%2Foauth%2Fcallback&x=1`,
              state: '',
              nonce: 'NONCE',
            })
          )
      ) as unknown as typeof fetch,
    });
    expect(await runGoogleSignIn(deps)).toEqual({ kind: 'error', code: 'sso_initiate_failed' });
    expect(deps.openExternal).not.toHaveBeenCalled();
  });

  it('reports cancellation while the initiation body is stalled', async () => {
    const lo = makeLoopback();
    const controlPlaneFetch = vi.fn(
      async () => new Response(new ReadableStream<Uint8Array>({}))
    ) as unknown as typeof fetch;
    const deps = makeDeps(lo, { controlPlaneFetch });
    const pending = runGoogleSignIn(deps);
    await vi.waitFor(() => expect(controlPlaneFetch).toHaveBeenCalledOnce());
    cancelActiveGoogleFlow();
    expect(await pending).toEqual({ kind: 'error', code: 'sso_cancelled' });
    expect(deps.openExternal).not.toHaveBeenCalled();
  });

  it('posts nothing to /session when cancelled during ID-token verification', async () => {
    const lo = makeLoopback();
    lo.resolveCb({ code: 'CODE', state: 'STATE' });
    let releaseVerify!: () => void;
    // A verifier that ignores its signal, so the cancel lands while it is pending.
    const deps = makeDeps(lo, {
      verifyIdToken: vi.fn(
        () =>
          new Promise((resolve) => {
            releaseVerify = () => resolve({ sub: 'g-sub', email: 'a@b.com', email_verified: true });
          })
      ) as never,
    });
    const pending = runGoogleSignIn(deps);
    await vi.waitFor(() => expect(deps.verifyIdToken).toHaveBeenCalled());
    cancelActiveGoogleFlow();
    releaseVerify();
    expect(await pending).toEqual({ kind: 'error', code: 'sso_cancelled' });
    expect(
      vi
        .mocked(deps.controlPlaneFetch)
        .mock.calls.some((c) => String(c[0]).endsWith('/auth/sso/google/session'))
    ).toBe(false);
  });

  it('rejects an oversized initiation before opening the browser', async () => {
    const lo = makeLoopback();
    const deps = makeDeps(lo, {
      controlPlaneFetch: vi.fn(
        async () => new Response(JSON.stringify({ padding: 'x'.repeat(2 * 1024 * 1024) }))
      ) as unknown as typeof fetch,
    });
    expect(await runGoogleSignIn(deps)).toEqual({ kind: 'error', code: 'sso_initiate_failed' });
    expect(deps.openExternal).not.toHaveBeenCalled();
  });

  it('rejects a phishing authorization URL before opening the browser', async () => {
    const lo = makeLoopback();
    lo.resolveCb({ code: 'CODE', state: 'STATE' });
    const deps = makeDeps(lo, {
      controlPlaneFetch: vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              auth_url:
                'https://evil.example/?client_id=gid&redirect_uri=http%3A%2F%2F127.0.0.1%3A5123%2Foauth%2Fcallback',
              state: 'STATE',
              nonce: 'NONCE',
            }),
            { status: 200 }
          )
      ) as unknown as typeof fetch,
    });
    expect(await runGoogleSignIn(deps)).toEqual({ kind: 'error', code: 'sso_initiate_failed' });
    expect(deps.openExternal).not.toHaveBeenCalled();
    expect(deps.googleTokenCall).not.toHaveBeenCalled();
    expect(lo.handle.close).toHaveBeenCalledOnce();
  });

  it('rejects a Google URL that redirects to an attacker-controlled callback', async () => {
    const lo = makeLoopback();
    lo.resolveCb({ code: 'CODE', state: 'STATE' });
    const deps = makeDeps(lo, {
      controlPlaneFetch: vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              auth_url:
                'https://accounts.google.com/o/oauth2/v2/auth?client_id=attacker&redirect_uri=https%3A%2F%2Fevil.example%2Fcallback',
              state: 'STATE',
              nonce: 'NONCE',
            })
          )
      ) as unknown as typeof fetch,
    });
    expect(await runGoogleSignIn(deps)).toEqual({ kind: 'error', code: 'sso_initiate_failed' });
    expect(deps.openExternal).not.toHaveBeenCalled();
  });

  it.each([
    'https://accounts.google.com.evil.example/o/oauth2/v2/auth?client_id=gid',
    'https://accounts.google.com@evil.example/o/oauth2/v2/auth?client_id=gid',
    'https://user:password@accounts.google.com/o/oauth2/v2/auth?client_id=gid',
    'https://accounts.google.com:444/o/oauth2/v2/auth?client_id=gid',
    'https://accounts.google.com/o/oauth2/v2/auth/other?client_id=gid',
    'https://appleid.apple.com/auth/authorize?client_id=gid',
    'http://accounts.google.com/o/oauth2/v2/auth?client_id=gid',
    'https://accounts.google.com/o/oauth2/v2/auth?client_id=gid#fragment',
    'https://accounts.google.com/o/oauth2/v2/auth?client_id=gid#',
    'https://accounts.google.com/o/oauth2/v2/auth?client_id=gid&client_%69d=other',
    'https://accounts.google.com/o/oauth2/v2/auth?client_id=gid&state=one&state=two',
    'https://accounts.google.com/o/oauth2/v2/auth?client_id=gid&nonce=%zz',
    'not a URL',
  ])('rejects an unsafe Google authorization URL: %s', async (authUrl) => {
    const lo = makeLoopback();
    lo.resolveCb({ code: 'CODE', state: 'STATE' });
    const fragment = authUrl.indexOf('#');
    const beforeFragment = fragment < 0 ? authUrl : authUrl.slice(0, fragment);
    const withRedirect = `${beforeFragment}${beforeFragment.includes('?') ? '&' : '?'}redirect_uri=${encodeURIComponent(lo.handle.redirectURI)}${fragment < 0 ? '' : authUrl.slice(fragment)}`;
    const deps = makeDeps(lo, {
      controlPlaneFetch: vi.fn(
        async () =>
          new Response(JSON.stringify({ auth_url: withRedirect, state: 'STATE', nonce: 'NONCE' }))
      ) as unknown as typeof fetch,
    });
    expect(await runGoogleSignIn(deps)).toEqual({ kind: 'error', code: 'sso_initiate_failed' });
    expect(deps.openExternal).not.toHaveBeenCalled();
    expect(deps.googleTokenCall).not.toHaveBeenCalled();
    expect(lo.handle.close).toHaveBeenCalledOnce();
  });

  it('opens the canonical validated Google URL', async () => {
    const lo = makeLoopback();
    lo.resolveCb({ code: 'CODE', state: 'STATE' });
    const deps = makeDeps(lo, {
      controlPlaneFetch: vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              auth_url: `HTTPS://ACCOUNTS.GOOGLE.COM:443/o/oauth2/v2/auth?client_id=${encodeURIComponent(HOSTED_GOOGLE_CLIENT_ID)}&redirect_uri=http%3A%2F%2F127.0.0.1%3A5123%2Foauth%2Fcallback`,
              state: 'STATE',
              nonce: 'NONCE',
            })
          )
      ) as unknown as typeof fetch,
    });
    await runGoogleSignIn(deps);
    expect(deps.openExternal).toHaveBeenCalledWith(
      `https://accounts.google.com/o/oauth2/v2/auth?client_id=${encodeURIComponent(HOSTED_GOOGLE_CLIENT_ID)}&redirect_uri=http%3A%2F%2F127.0.0.1%3A5123%2Foauth%2Fcallback`
    );
  });

  it('completes the happy path → tokens', async () => {
    const lo = makeLoopback();
    const deps = makeDeps(lo);
    const p = runGoogleSignIn(deps);
    await vi.waitFor(() => expect(deps.openExternal).toHaveBeenCalled());
    lo.resolveCb({ code: 'CODE', state: 'STATE' });
    const result = await p;
    expect(result).toEqual({
      kind: 'tokens',
      accessToken: 'AT',
      refreshToken: 'RT',
      sessionId: 'SID',
    });
    const calls = vi.mocked(deps.controlPlaneFetch).mock.calls;
    const binding = new Headers(calls[0][1]?.headers).get('X-Concord-SSO-Client-Binding');
    expect(binding).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(new Headers(calls[1][1]?.headers).get('X-Concord-SSO-Client-Binding')).toBe(binding);
    expect(String(calls[0][0])).not.toContain(binding!);
    expect(String(calls[1][1]?.body)).not.toContain(binding!);
    // The binding is its own secret, never the PKCE verifier or its challenge.
    const codeChallenge = new URL(String(calls[0][0])).searchParams.get('code_challenge');
    const { codeVerifier } = vi.mocked(deps.googleTokenCall).mock.calls[0][0];
    expect(codeChallenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(codeVerifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(binding).not.toBe(codeVerifier);
    expect(binding).not.toBe(codeChallenge);
    expect(deps.googleTokenCall).toHaveBeenCalledWith(
      expect.objectContaining({ clientSecret: 'sek', clientId: HOSTED_GOOGLE_CLIENT_ID })
    );
  });

  it('fails when the server auth_url lacks client_id', async () => {
    const lo = makeLoopback();
    const deps = makeDeps(lo, {
      controlPlaneFetch: vi.fn(async (input: unknown) => {
        const url = String(input);
        if (url.includes('/auth/sso/google?'))
          return new Response(
            JSON.stringify({
              auth_url:
                'https://accounts.google.com/o/oauth2/v2/auth?redirect_uri=http%3A%2F%2F127.0.0.1%3A5123%2Foauth%2Fcallback&x=1',
              state: 'STATE',
              nonce: 'NONCE',
            }),
            { status: 200 }
          );
        return new Response('{}', { status: 404 });
      }) as unknown as typeof fetch,
    });
    const result = await runGoogleSignIn(deps);
    expect(result).toEqual({ kind: 'error', code: 'sso_initiate_failed' });
    expect(deps.googleTokenCall).not.toHaveBeenCalled();
  });

  it('rejects a state mismatch with oauth_provider_error:state_mismatch (mirrors appleFlow)', async () => {
    const lo = makeLoopback();
    const deps = makeDeps(lo);
    const p = runGoogleSignIn(deps);
    await vi.waitFor(() => expect(deps.openExternal).toHaveBeenCalled());
    lo.resolveCb({ code: 'CODE', state: 'WRONG' });
    const result = await p;
    expect(result).toEqual({ kind: 'error', code: 'oauth_provider_error:state_mismatch' });
  });

  it('exports a 5-minute default flow timeout constant', () => {
    expect(GOOGLE_FLOW_TIMEOUT_MS).toBe(5 * 60 * 1000);
  });
});

describe('runGoogleSignIn — age assurance (Desktop#50)', () => {
  const FIXED_NOW = new Date(Date.UTC(2026, 4, 10)); // 2026-05-10

  function verifiedAdultAdapter(): AgeAssuranceProviderAdapter {
    return {
      fetchAgeSignal: vi.fn(async () => ({
        status: 'available',
        signal: {
          kind: 'google_play_age_signals',
          ageLower: 18,
          ageUpper: null,
          ageRangeSource: 'verified',
          rawToken: 'RAW_GOOGLE_TOKEN_SENTINEL',
        },
      })),
    };
  }

  function makeSessionDeps(
    lo: ReturnType<typeof makeLoopback>,
    sessionStatus: number,
    sessionBody: unknown,
    over: Partial<GoogleFlowDeps> = {}
  ): GoogleFlowDeps {
    return makeDeps(lo, {
      controlPlaneFetch: vi.fn(async (input: unknown) => {
        const url = String(input);
        if (url.includes('/auth/sso/google?')) {
          return new Response(
            JSON.stringify({
              auth_url: `https://accounts.google.com/o/oauth2/v2/auth?client_id=${encodeURIComponent(HOSTED_GOOGLE_CLIENT_ID)}&redirect_uri=http%3A%2F%2F127.0.0.1%3A5123%2Foauth%2Fcallback&x=1`,
              state: 'STATE',
              nonce: 'NONCE',
            }),
            { status: 200 }
          );
        }
        if (url.endsWith('/auth/sso/google/session')) {
          return new Response(JSON.stringify(sessionBody), { status: sessionStatus });
        }
        return new Response('{}', { status: 404 });
      }) as unknown as typeof fetch,
      ...over,
    });
  }

  it('omits ageAssurance when ageAssuranceAdapter is omitted', async () => {
    const lo = makeLoopback();
    lo.resolveCb({ code: 'CODE', state: 'STATE' });
    const deps = makeDeps(lo);

    const result = await runGoogleSignIn(deps);
    expect(result).toEqual({
      kind: 'tokens',
      accessToken: 'AT',
      refreshToken: 'RT',
      sessionId: 'SID',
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
      sessionBody: { access_token: 'AT', refresh_token: 'RT', session_id: 'SID' },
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
        email: 'a@b.com',
      },
      expectedKind: 'sso_token',
      expectedBranch: 'new_user',
    },
    {
      label: 'sso_token (account_link)',
      sessionBody: {
        account_link_available: true,
        sso_token: 'sso-link-1',
        masked_email: 'a***@b.com',
      },
      expectedKind: 'sso_token',
      expectedBranch: 'account_link',
    },
  ])(
    'attaches derived ageAssurance on $label when adapter provides a signal',
    async ({ sessionBody, expectedKind, expectedBranch }) => {
      const lo = makeLoopback();
      lo.resolveCb({ code: 'CODE', state: 'STATE' });
      const deps = makeSessionDeps(lo, 200, sessionBody, {
        ageAssuranceAdapter: verifiedAdultAdapter(),
        now: () => FIXED_NOW,
      });

      const result = await runGoogleSignIn(deps);
      expect(result.kind).toBe(expectedKind);
      if (expectedBranch && result.kind === 'sso_token') {
        expect(result.branch).toBe(expectedBranch);
      }
      expect(result).toMatchObject({
        ageAssurance: {
          provider: 'google',
          validAge: true,
          nsfwAuth: true,
          assuredDate: '2026-05-10',
          subHash: computeSubjectHash('google', 'g-sub'),
          parentalSupervision: false,
        },
      });
      expect(JSON.stringify(result)).not.toContain('RAW_GOOGLE_TOKEN_SENTINEL');
    }
  );

  it('NEVER attaches ageAssurance on error results', async () => {
    const lo = makeLoopback();
    lo.resolveCb({ code: 'CODE', state: 'STATE' });
    const adapter = verifiedAdultAdapter();
    const deps = makeSessionDeps(
      lo,
      401,
      { error_code: 'invalid_state' },
      { ageAssuranceAdapter: adapter }
    );

    const result = await runGoogleSignIn(deps);
    expect(result).toEqual({ kind: 'error', code: 'sso_session_rejected' });
    expect(Object.hasOwn(result, 'ageAssurance')).toBe(false);
    expect(adapter.fetchAgeSignal).not.toHaveBeenCalled();
  });

  it('does not fail SSO sign-in when ageAssuranceAdapter throws', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const lo = makeLoopback();
      lo.resolveCb({ code: 'CODE', state: 'STATE' });
      const deps = makeDeps(lo, {
        ageAssuranceAdapter: {
          fetchAgeSignal: vi.fn(async () => {
            throw new Error('play age signals unavailable');
          }),
        },
      });

      const result = await runGoogleSignIn(deps);
      expect(result).toEqual({
        kind: 'tokens',
        accessToken: 'AT',
        refreshToken: 'RT',
        sessionId: 'SID',
      });
      expect(Object.hasOwn(result, 'ageAssurance')).toBe(false);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('returns sso_cancelled if flow is cancelled while awaiting ageAssuranceAdapter', async () => {
    const lo = makeLoopback();
    lo.resolveCb({ code: 'CODE', state: 'STATE' });
    const deps = makeDeps(lo, {
      ageAssuranceAdapter: {
        fetchAgeSignal: vi.fn(async () => {
          cancelActiveGoogleFlow();
          return {
            status: 'available' as const,
            signal: {
              kind: 'google_play_age_signals' as const,
              ageLower: 18,
              ageUpper: null,
              ageRangeSource: 'verified' as const,
            },
          };
        }),
      },
    });

    await expect(runGoogleSignIn(deps)).resolves.toEqual({ kind: 'error', code: 'sso_cancelled' });
  });
});

describe('runGoogleSignIn — origin-to-audience binding', () => {
  const SELF_HOSTED_ORIGIN = 'https://voice.example';
  const SELF_HOSTED_CLIENT_ID = 'selfhosted-client.apps.googleusercontent.com';

  function makeInitiateFetch(clientId: string, apiOrigin: string) {
    return vi.fn(async (input: unknown) => {
      const url = String(input);
      if (url.includes('/auth/sso/google?')) {
        return new Response(
          JSON.stringify({
            auth_url: `https://accounts.google.com/o/oauth2/v2/auth?client_id=${encodeURIComponent(clientId)}&redirect_uri=http%3A%2F%2F127.0.0.1%3A5123%2Foauth%2Fcallback`,
            state: 'STATE',
            nonce: 'NONCE',
          }),
          { status: 200 }
        );
      }
      if (url === `${apiOrigin}/api/v1/auth/sso/google/session`) {
        return new Response(
          JSON.stringify({
            access_token: 'AT',
            refresh_token: 'RT',
            session_id: 'SID',
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;
  }

  it('hosted happy path forwards clientSecret and enforces HOSTED_GOOGLE_CLIENT_ID', async () => {
    const lo = makeLoopback();
    lo.resolveCb({ code: 'CODE', state: 'STATE' });
    const deps = makeDeps(lo);

    await expect(runGoogleSignIn(deps)).resolves.toMatchObject({ kind: 'tokens' });
    expect(deps.googleTokenCall).toHaveBeenCalledWith(
      expect.objectContaining({
        clientId: HOSTED_GOOGLE_CLIENT_ID,
        clientSecret: 'sek',
      })
    );
    expect(deps.verifyIdToken).toHaveBeenCalledWith(
      expect.objectContaining({
        clientId: HOSTED_GOOGLE_CLIENT_ID,
        disallowedAudiences: [],
      })
    );
  });

  it('self-hosted happy path strips clientSecret to undefined and passes disallowedAudiences: [HOSTED_GOOGLE_CLIENT_ID]', async () => {
    const lo = makeLoopback();
    lo.resolveCb({ code: 'CODE', state: 'STATE' });
    const deps = makeDeps(lo, {
      apiBase: SELF_HOSTED_ORIGIN,
      clientSecret: 'sek',
      controlPlaneFetch: makeInitiateFetch(SELF_HOSTED_CLIENT_ID, SELF_HOSTED_ORIGIN),
    });

    await expect(runGoogleSignIn(deps)).resolves.toMatchObject({ kind: 'tokens' });
    expect(deps.googleTokenCall).toHaveBeenCalledWith(
      expect.objectContaining({
        clientId: SELF_HOSTED_CLIENT_ID,
        clientSecret: undefined,
      })
    );
    expect(deps.verifyIdToken).toHaveBeenCalledWith(
      expect.objectContaining({
        clientId: SELF_HOSTED_CLIENT_ID,
        disallowedAudiences: [HOSTED_GOOGLE_CLIENT_ID],
      })
    );
  });

  it.each([HOSTED_GOOGLE_CLIENT_ID, HOSTED_GOOGLE_CLIENT_ID.toUpperCase()])(
    'rejects self-hosted origin returning hosted client_id (%s) before openExternal',
    async (clientId) => {
      const lo = makeLoopback();
      lo.resolveCb({ code: 'CODE', state: 'STATE' });
      const deps = makeDeps(lo, {
        apiBase: SELF_HOSTED_ORIGIN,
        controlPlaneFetch: makeInitiateFetch(clientId, SELF_HOSTED_ORIGIN),
      });

      await expect(runGoogleSignIn(deps)).resolves.toEqual({
        kind: 'error',
        code: 'sso_initiate_failed',
      });
      expect(deps.openExternal).not.toHaveBeenCalled();
      expect(deps.googleTokenCall).not.toHaveBeenCalled();
      expect(lo.handle.close).toHaveBeenCalledOnce();
    }
  );

  it('rejects hosted origin returning a non-hosted client_id before openExternal', async () => {
    const lo = makeLoopback();
    lo.resolveCb({ code: 'CODE', state: 'STATE' });
    const deps = makeDeps(lo, {
      controlPlaneFetch: makeInitiateFetch(
        'other-client.apps.googleusercontent.com',
        HOSTED_API_ORIGIN
      ),
    });

    await expect(runGoogleSignIn(deps)).resolves.toEqual({
      kind: 'error',
      code: 'sso_initiate_failed',
    });
    expect(deps.openExternal).not.toHaveBeenCalled();
    expect(deps.googleTokenCall).not.toHaveBeenCalled();
    expect(lo.handle.close).toHaveBeenCalledOnce();
  });

  it.each(['', 'https://169.254.169.254', 'http://voice.example'])(
    'rejects invalid apiBase (%j) before startLoopback and controlPlaneFetch',
    async (apiBase) => {
      const lo = makeLoopback();
      const deps = makeDeps(lo, { apiBase });

      await expect(runGoogleSignIn(deps)).resolves.toEqual({
        kind: 'error',
        code: 'sso_initiate_failed',
      });
      expect(deps.startLoopback).not.toHaveBeenCalled();
      expect(deps.controlPlaneFetch).not.toHaveBeenCalled();
      expect(deps.openExternal).not.toHaveBeenCalled();
    }
  );

  it('unpackaged dev_first_party fails closed when devGoogleClientId is unset and succeeds with clientSecret when set', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const devOrigin = 'http://localhost:8080';
      const loUnset = makeLoopback();
      const unsetDeps = makeDeps(loUnset, {
        apiBase: devOrigin,
        oauthPolicy: {
          isPackaged: false,
          devFirstPartyOrigin: devOrigin,
        },
      });
      await expect(runGoogleSignIn(unsetDeps)).resolves.toEqual({
        kind: 'error',
        code: 'sso_initiate_failed',
      });
      expect(unsetDeps.startLoopback).not.toHaveBeenCalled();
      expect(unsetDeps.controlPlaneFetch).not.toHaveBeenCalled();

      const devClientId = 'dev-client.apps.googleusercontent.com';
      const loSet = makeLoopback();
      loSet.resolveCb({ code: 'CODE', state: 'STATE' });
      const setDeps = makeDeps(loSet, {
        apiBase: devOrigin,
        clientSecret: 'sek',
        oauthPolicy: {
          isPackaged: false,
          devFirstPartyOrigin: devOrigin,
          devGoogleClientId: devClientId,
        },
        controlPlaneFetch: makeInitiateFetch(devClientId, devOrigin),
      });
      await expect(runGoogleSignIn(setDeps)).resolves.toMatchObject({ kind: 'tokens' });
      expect(setDeps.googleTokenCall).toHaveBeenCalledWith(
        expect.objectContaining({
          clientId: devClientId,
          clientSecret: 'sek',
        })
      );
      expect(setDeps.verifyIdToken).toHaveBeenCalledWith(
        expect.objectContaining({
          clientId: devClientId,
          disallowedAudiences: [HOSTED_GOOGLE_CLIENT_ID],
        })
      );
    } finally {
      warn.mockRestore();
    }
  });
});
