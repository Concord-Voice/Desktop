import { authRequestSignal, readAuthJson } from '../../authResponse';
import { GoogleFlowError } from './errors';

export const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';

export async function googleTokenCall(opts: {
  code: string;
  codeVerifier: string;
  clientId: string;
  clientSecret?: string;
  redirectUri: string;
  fetchFn: typeof fetch;
  signal: AbortSignal;
  endpoint?: string; // test seam
}): Promise<{ idToken: string }> {
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code: opts.code,
    code_verifier: opts.codeVerifier,
    client_id: opts.clientId,
    redirect_uri: opts.redirectUri,
  });
  const clientSecret = typeof opts.clientSecret === 'string' ? opts.clientSecret.trim() : '';
  if (clientSecret.length > 0) {
    form.set('client_secret', clientSecret);
  }
  const requestSignal = authRequestSignal(opts.signal);
  let resp: Response;
  try {
    resp = await opts.fetchFn(opts.endpoint ?? GOOGLE_TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
      signal: requestSignal,
    });
  } catch {
    if (opts.signal.aborted) {
      throw new GoogleFlowError('sso_cancelled', 'token');
    }
    throw new GoogleFlowError('google_unavailable', 'token');
  }
  if (resp.status >= 500) throw new GoogleFlowError('google_unavailable', 'token');
  if (resp.status >= 400) throw new GoogleFlowError('google_exchange_rejected', 'token');
  let body: { id_token?: unknown };
  try {
    body = (await readAuthJson(resp, requestSignal)) as { id_token?: unknown };
  } catch {
    if (opts.signal.aborted) throw new GoogleFlowError('sso_cancelled', 'token');
    if (requestSignal.aborted) throw new GoogleFlowError('google_unavailable', 'token');
    throw new GoogleFlowError('google_exchange_rejected', 'token-parse');
  }
  if (typeof body.id_token !== 'string' || body.id_token.length === 0) {
    throw new GoogleFlowError('google_exchange_rejected', 'token-shape');
  }
  return { idToken: body.id_token };
}
