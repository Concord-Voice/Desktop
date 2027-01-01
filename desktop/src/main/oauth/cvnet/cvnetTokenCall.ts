import { authRequestSignal, readAuthJson } from '../../authResponse';
import { CVNetFlowError } from './errors';

/**
 * Cookie-less RFC 6749 §4.1.3 PKCE authorization-code exchange against the
 * policy-pinned CVNet OIDC `/token` endpoint.
 *
 * SECURITY:
 *   - `credentials: 'omit'` and `redirect: 'error'` prevent CVNet app cookies
 *     or redirects from leaking across origins.
 *   - Never sends a `client_secret` (public native client + PKCE S256).
 */
export async function cvnetTokenCall(opts: {
  endpoint: string;
  code: string;
  codeVerifier: string;
  clientId: string;
  redirectUri: string;
  fetchFn: typeof fetch;
  signal: AbortSignal;
}): Promise<{ idToken: string }> {
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code: opts.code,
    code_verifier: opts.codeVerifier,
    client_id: opts.clientId,
    redirect_uri: opts.redirectUri,
  });

  const requestSignal = authRequestSignal(opts.signal);
  let resp: Response;
  try {
    resp = await opts.fetchFn(opts.endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
      credentials: 'omit',
      redirect: 'error',
      signal: requestSignal,
    });
  } catch {
    if (opts.signal.aborted) {
      throw new CVNetFlowError('sso_cancelled', 'token');
    }
    throw new CVNetFlowError('cvnet_unavailable', 'token');
  }

  if (resp.status >= 500) throw new CVNetFlowError('cvnet_unavailable', 'token');
  if (resp.status >= 400) throw new CVNetFlowError('cvnet_exchange_rejected', 'token');

  let body: { id_token?: unknown };
  try {
    body = (await readAuthJson(resp, requestSignal)) as { id_token?: unknown };
  } catch {
    if (opts.signal.aborted) throw new CVNetFlowError('sso_cancelled', 'token');
    if (requestSignal.aborted) throw new CVNetFlowError('cvnet_unavailable', 'token');
    throw new CVNetFlowError('cvnet_exchange_rejected', 'token-parse');
  }

  if (typeof body.id_token !== 'string' || body.id_token.length === 0) {
    throw new CVNetFlowError('cvnet_exchange_rejected', 'token-shape');
  }
  return { idToken: body.id_token };
}
