// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { cvnetTokenCall } from '@/main/oauth/cvnet/cvnetTokenCall';
import { CVNetFlowError } from '@/main/oauth/cvnet/errors';

const BASE_OPTS = {
  endpoint: 'https://api.concordvoice.chat/api/v1/oidc/token',
  code: 'auth-code-123',
  codeVerifier: 'verifier-456',
  clientId: 'cvnet-rp-1',
  redirectUri: 'http://127.0.0.1:41234/callback',
};

describe('cvnetTokenCall', () => {
  it('posts a cookie-less form-encoded PKCE request without client_secret', async () => {
    const fetchFn = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id_token: 'header.payload.sig' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );

    const result = await cvnetTokenCall({
      ...BASE_OPTS,
      fetchFn: fetchFn as typeof fetch,
      signal: new AbortController().signal,
    });

    expect(result).toEqual({ idToken: 'header.payload.sig' });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(BASE_OPTS.endpoint);
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('omit');
    expect(init.redirect).toBe('error');
    const body = new URLSearchParams(String(init.body));
    expect(body.get('grant_type')).toBe('authorization_code');
    expect(body.get('code')).toBe(BASE_OPTS.code);
    expect(body.get('code_verifier')).toBe(BASE_OPTS.codeVerifier);
    expect(body.get('client_id')).toBe(BASE_OPTS.clientId);
    expect(body.get('redirect_uri')).toBe(BASE_OPTS.redirectUri);
    expect(body.has('client_secret')).toBe(false);
  });

  it('maps 4xx responses to cvnet_exchange_rejected', async () => {
    const fetchFn = vi.fn().mockResolvedValue(new Response('{}', { status: 400 }));
    await expect(
      cvnetTokenCall({
        ...BASE_OPTS,
        fetchFn: fetchFn as typeof fetch,
        signal: new AbortController().signal,
      })
    ).rejects.toMatchObject({ name: 'CVNetFlowError', code: 'cvnet_exchange_rejected' });
  });

  it('maps 5xx and network failures to cvnet_unavailable', async () => {
    const fetch500 = vi.fn().mockResolvedValue(new Response('{}', { status: 503 }));
    await expect(
      cvnetTokenCall({
        ...BASE_OPTS,
        fetchFn: fetch500 as typeof fetch,
        signal: new AbortController().signal,
      })
    ).rejects.toMatchObject({ name: 'CVNetFlowError', code: 'cvnet_unavailable' });

    const fetchNet = vi.fn().mockRejectedValue(new TypeError('network down'));
    await expect(
      cvnetTokenCall({
        ...BASE_OPTS,
        fetchFn: fetchNet as typeof fetch,
        signal: new AbortController().signal,
      })
    ).rejects.toMatchObject({ name: 'CVNetFlowError', code: 'cvnet_unavailable' });
  });

  it('maps aborted caller signal to sso_cancelled', async () => {
    const ac = new AbortController();
    ac.abort();
    const fetchFn = vi.fn().mockRejectedValue(new DOMException('aborted', 'AbortError'));
    await expect(
      cvnetTokenCall({
        ...BASE_OPTS,
        fetchFn: fetchFn as typeof fetch,
        signal: ac.signal,
      })
    ).rejects.toMatchObject({ name: 'CVNetFlowError', code: 'sso_cancelled' });
  });

  it('rejects missing or empty id_token', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ id_token: '' }), { status: 200 }));
    await expect(
      cvnetTokenCall({
        ...BASE_OPTS,
        fetchFn: fetchFn as typeof fetch,
        signal: new AbortController().signal,
      })
    ).rejects.toBeInstanceOf(CVNetFlowError);
  });
});
