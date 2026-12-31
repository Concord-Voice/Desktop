// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cancelActiveAppleFlow, runAppleSignIn } from '@/main/oauth/apple/appleFlow';
import { cancelActiveGoogleFlow, runGoogleSignIn } from '@/main/oauth/google/googleFlow';
import {
  HOSTED_API_ORIGIN,
  HOSTED_APPLE_BRIDGE_CALLBACK,
  HOSTED_APPLE_CLIENT_ID,
  HOSTED_GOOGLE_CLIENT_ID,
} from '@/main/oauth/hostedOAuthPolicy';

const LOOPBACK_URI = 'http://127.0.0.1:5123/oauth/callback';
const INVITE = 'cvsi1.example-invite';
const BINDING_HEADER = 'X-Concord-SSO-Client-Binding';

type Reply = { status: number; body?: unknown; after?: Promise<void> };

function authUrl(provider: 'google' | 'apple'): string {
  const [base, clientId, redirect] =
    provider === 'google'
      ? ['https://accounts.google.com/o/oauth2/v2/auth', HOSTED_GOOGLE_CLIENT_ID, LOOPBACK_URI]
      : [
          'https://appleid.apple.com/auth/authorize',
          HOSTED_APPLE_CLIENT_ID,
          HOSTED_APPLE_BRIDGE_CALLBACK,
        ];
  return `${base}?${new URLSearchParams({ client_id: clientId, redirect_uri: redirect })}`;
}

/** A flow whose browser step answers at once, or never when `callback` is false. */
function rig(
  provider: 'google' | 'apple',
  replies: { initiate?: Reply; session?: Reply; cancel?: () => Promise<Response> } = {},
  callback = true
) {
  const calls: { path: string; init: RequestInit }[] = [];
  const reply = ({ status, body }: Reply) => new Response(JSON.stringify(body ?? {}), { status });
  const controlPlaneFetch = vi.fn(async (input: unknown, init: RequestInit = {}) => {
    const path = String(input).slice(`${HOSTED_API_ORIGIN}/api/v1/auth/sso/${provider}`.length);
    calls.push({ path, init });
    if (path === '/session') {
      return reply(
        replies.session ?? {
          status: 200,
          body: { status: 'registration_required', sso_token: 'TOK', provider, email: 'n@e.test' },
        }
      );
    }
    if (path === '/cancel') return replies.cancel?.() ?? new Response(null, { status: 204 });
    await replies.initiate?.after;
    return reply(
      replies.initiate ?? {
        status: 200,
        body: { auth_url: authUrl(provider), state: 'STATE', nonce: 'NONCE' },
      }
    );
  });
  let rejectCallback!: (err: Error) => void;
  const promise = new Promise<{ code: string; state: string }>((resolve, reject) => {
    rejectCallback = reject;
    if (callback) resolve({ code: 'CODE', state: 'STATE' });
  });
  promise.catch(() => undefined);
  const shared = {
    apiBase: HOSTED_API_ORIGIN,
    controlPlaneFetch: controlPlaneFetch as unknown as typeof fetch,
    openExternal: vi.fn(async () => {}),
    startLoopback: vi.fn(async () => ({
      port: 5123,
      redirectURI: LOOPBACK_URI,
      bindAddress: '127.0.0.1' as const,
      promise,
      close: () => rejectCallback(new Error('oauth_cancelled')),
    })) as never,
    flowTimeoutMs: 5000,
  };
  const run = (serviceInviteCode?: string) =>
    provider === 'google'
      ? runGoogleSignIn({
          ...shared,
          serviceInviteCode,
          clientSecret: 'sek', // pragma: allowlist secret
          googleFetch: vi.fn() as never,
          googleTokenCall: vi.fn(async () => ({ idToken: 'IDT' })),
          verifyIdToken: vi.fn(async () => ({ sub: 's', email: 'n@e.test' })) as never,
        })
      : runAppleSignIn({
          ...shared,
          serviceInviteCode,
          appleFetch: vi.fn() as never,
          signClientSecret: vi.fn(async () => 'broker-jwt'),
          appleTokenCall: vi.fn(async () => ({ idToken: 'IDT' })),
          verifyIdToken: vi.fn(async () => ({ sub: 's', email: 'n@e.test' })) as never,
        });
  const cancel = provider === 'google' ? cancelActiveGoogleFlow : cancelActiveAppleFlow;
  return { run, cancel, calls, openExternal: shared.openExternal };
}

const body = (call: { init: RequestInit }) => JSON.parse(String(call.init.body)) as unknown;
const binding = (call: { init: RequestInit }) => new Headers(call.init.headers).get(BINDING_HEADER);

describe.each(['google', 'apple'] as const)('%s sign-up with a service invite code', (provider) => {
  afterEach(() => {
    cancelActiveGoogleFlow();
    cancelActiveAppleFlow();
    vi.restoreAllMocks();
  });

  it('sends the code in the body, never the URL, and reaches registration', async () => {
    const { run, calls } = rig(provider);

    expect(await run(INVITE)).toEqual({
      kind: 'sso_token',
      branch: 'new_user',
      ssoToken: 'TOK',
      email: 'n@e.test',
      name: undefined,
    });
    expect(calls.map((c) => c.path)).toEqual(['/initiate', '/session']);
    expect(calls[0].init.method).toBe('POST');
    expect(body(calls[0])).toEqual({
      intent: 'create',
      redirect_uri: LOOPBACK_URI,
      code_challenge: expect.any(String),
      service_invite_code: INVITE,
    });
    expect(binding(calls[0])).toBe(binding(calls[1]));
  });

  it('keeps the existing request when there is no code', async () => {
    const { run, calls } = rig(provider);
    await run();
    expect(calls[0].path).toMatch(/^\?redirect_uri=/);
    expect(calls[0].init.method).toBeUndefined();
  });

  it.each(['service_invite_invalid', 'service_invite_required'])(
    'reports %s from either step',
    async (code) => {
      const refusal = { status: 403, body: { error_code: code } };
      const initiate = rig(provider, { initiate: refusal });
      expect(await initiate.run(INVITE)).toEqual({ kind: 'error', code });
      expect(initiate.openExternal).not.toHaveBeenCalled();

      expect(await rig(provider, { session: refusal }).run()).toEqual({ kind: 'error', code });
    }
  );

  it('does not pass on other server error codes', async () => {
    const refusal = { status: 403, body: { error_code: 'something_else' } };
    expect(await rig(provider, { initiate: refusal }).run(INVITE)).toEqual({
      kind: 'error',
      code: 'sso_initiate_failed',
    });
    expect(await rig(provider, { session: refusal }).run(INVITE)).toEqual({
      kind: 'error',
      code: 'sso_session_rejected',
    });
  });

  it('releases the invite when the person cancels, and a retry waits for that', async () => {
    let finishRelease!: () => void;
    const first = rig(
      provider,
      {
        cancel: () =>
          new Promise((resolve) => {
            finishRelease = () => resolve(new Response(null, { status: 204 }));
          }),
      },
      false
    );
    const pending = first.run(INVITE);
    await vi.waitFor(() => expect(first.openExternal).toHaveBeenCalled());
    first.cancel();
    await vi.waitFor(() => expect(first.calls.at(-1)?.path).toBe('/cancel'));
    expect(body(first.calls[1])).toEqual({ state: 'STATE' });
    expect(binding(first.calls[1])).toBe(binding(first.calls[0]));

    const retry = rig(provider);
    const retried = retry.run(INVITE);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(retry.calls).toEqual([]);

    finishRelease();
    expect(await pending).toEqual({ kind: 'error', code: 'sso_cancelled' });
    expect((await retried).kind).toBe('sso_token');
  });

  it('releases an invite that the server reserved while the person cancelled', async () => {
    let answer!: () => void;
    const first = rig(provider, {
      initiate: {
        status: 200,
        body: { auth_url: authUrl(provider), state: 'STATE', nonce: 'NONCE' },
        after: new Promise((resolve) => {
          answer = resolve;
        }),
      },
    });
    const pending = first.run(INVITE);
    await vi.waitFor(() => expect(first.calls).toHaveLength(1));

    // A second click supersedes the first attempt before the server has answered it.
    const retry = rig(provider);
    const retried = retry.run(INVITE);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(first.calls[0].init.signal?.aborted).toBe(false);
    expect(retry.calls).toEqual([]);

    answer();
    expect(await pending).toEqual({ kind: 'error', code: 'sso_cancelled' });
    expect(first.openExternal).not.toHaveBeenCalled();
    expect(body(first.calls[1])).toEqual({ state: 'STATE' });
    expect(binding(first.calls[1])).toBe(binding(first.calls[0]));
    expect((await retried).kind).toBe('sso_token');
  });

  it('can be cancelled while it waits for an earlier sign-up, and never waits for good', async () => {
    const waitLimit = new AbortController();
    const realTimeout = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) =>
      ms === 10_000 ? waitLimit.signal : realTimeout(ms)
    );
    const stuck = rig(provider);
    stuck.openExternal.mockReturnValue(new Promise(() => {}));
    void stuck.run(INVITE);
    await vi.waitFor(() => expect(stuck.openExternal).toHaveBeenCalled());

    const waiting = rig(provider);
    const cancelled = waiting.run(INVITE);
    await new Promise((resolve) => setTimeout(resolve, 20));
    waiting.cancel();
    expect(await cancelled).toEqual({ kind: 'error', code: 'sso_cancelled' });
    expect(waiting.calls).toEqual([]);

    waitLimit.abort();
    expect((await rig(provider).run(INVITE)).kind).toBe('sso_token');
  });

  it('still reports the cancel when the release fails, and sends none without a code', async () => {
    const failing = rig(provider, { cancel: () => Promise.reject(new Error('offline')) }, false);
    const pending = failing.run(INVITE);
    await vi.waitFor(() => expect(failing.openExternal).toHaveBeenCalled());
    failing.cancel();
    expect(await pending).toEqual({ kind: 'error', code: 'sso_cancelled' });

    const plain = rig(provider, {}, false);
    const plainPending = plain.run();
    await vi.waitFor(() => expect(plain.openExternal).toHaveBeenCalled());
    plain.cancel();
    await plainPending;
    expect(plain.calls).toHaveLength(1);
  });
});
