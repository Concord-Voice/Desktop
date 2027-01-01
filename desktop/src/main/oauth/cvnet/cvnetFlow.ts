/**
 * CVNet OIDC sign-in orchestrator for self-hosted services (Desktop#90).
 *
 * Pure Node module (zero Electron imports):
 *   pkce → loopback → POST /api/v1/auth/sso/cvnet/initiate (both `sign_in`
 *   and `create` intents; reserves creation invite server-side before browser
 *   launch) → strict policy check against pinned CVNet OP → system browser →
 *   loopback callback → constant-time state check → cookie-less PKCE `/token`
 *   exchange (no client_secret) → local ES384+jti+nonce verification →
 *   POST /api/v1/auth/sso/cvnet/session → main-only sign-in result.
 *
 * On ANY exit where `/session` did not succeed after `/initiate` returned a
 * state, a best-effort `POST /api/v1/auth/sso/cvnet/cancel` runs with a fresh
 * `AbortSignal.timeout(5_000)` so invite reservations are never stranded.
 */
import { authRequestSignal, readAuthJson } from '../../authResponse';
import type { CVNetSSOIntent, SSOSignInErrorCode } from '../../../shared/sso';
import type { LoopbackHandle, startLoopback as startLoopbackFn } from '../../ssoLoopback';
import { codeChallengeS256, generateCodeVerifier } from '../pkce';
import {
  constantTimeEquals,
  mapSessionResponse,
  refusalCode,
  toErrorCode as toErrorCodeShared,
  type Ceremony,
  type MainSSOSignInResult,
} from '../ssoFlowShared';
import {
  resolveCVNetOAuthPolicy,
  validateCVNetInitiateResponse,
  type CVNetInitiateResponse,
  type CVNetOAuthRuntimePolicy,
} from './cvnetOidcPolicy';
import type { cvnetTokenCall as cvnetTokenCallFn } from './cvnetTokenCall';
import { CVNetFlowError } from './errors';
import type { verifyCVNetIDToken as verifyCVNetIDTokenFn } from './idTokenVerifier';

export const CVNET_FLOW_TIMEOUT_MS = 5 * 60 * 1000;
const CANCEL_TIMEOUT_MS = 5000;

export interface CVNetFlowDeps {
  apiBase: string;
  intent: CVNetSSOIntent;
  serviceInviteCode?: string;
  oauthPolicy?: CVNetOAuthRuntimePolicy;
  controlPlaneFetch: typeof fetch;
  /** Cookie-less fetch for CVNet OP `/token`. */
  cvnetFetch: typeof fetch;
  openExternal: (url: string) => Promise<void>;
  startLoopback: typeof startLoopbackFn;
  cvnetTokenCall: typeof cvnetTokenCallFn;
  verifyIdToken: typeof verifyCVNetIDTokenFn;
  flowTimeoutMs?: number;
}

interface ActiveFlow {
  abort: AbortController;
  loopback: LoopbackHandle | null;
  binding: string;
}

let activeFlow: ActiveFlow | null = null;

export function cancelActiveCVNetFlow(): void {
  if (!activeFlow) return;
  const flow = activeFlow;
  activeFlow = null;
  flow.binding = '';
  flow.loopback?.close();
  flow.abort.abort();
}

function toErrorCode(err: unknown): SSOSignInErrorCode {
  return toErrorCodeShared(
    err,
    (e): e is CVNetFlowError => e instanceof CVNetFlowError,
    'cvnetFlow'
  );
}

async function releasePendingState(ceremony: Ceremony, state: string): Promise<void> {
  await ceremony
    .fetchFn(`${ceremony.apiOrigin}/api/v1/auth/sso/cvnet/cancel`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Concord-SSO-Client-Binding': ceremony.binding,
      },
      body: JSON.stringify({ state }),
      signal: AbortSignal.timeout(CANCEL_TIMEOUT_MS),
    })
    .catch(() => undefined);
}

async function postInitiate(
  deps: CVNetFlowDeps,
  ceremony: Ceremony,
  redirectUri: string,
  codeChallenge: string,
  cancelSignal: AbortSignal
): Promise<CVNetInitiateResponse> {
  const payload: Record<string, string> = {
    intent: deps.intent,
    redirect_uri: redirectUri,
    code_challenge: codeChallenge,
  };
  if (deps.intent === 'create' && deps.serviceInviteCode) {
    payload.service_invite_code = deps.serviceInviteCode;
  }
  // Use a non-cancel-aborted signal so a cancellation/deadline arriving while
  // /initiate is in flight still yields `init.state` for best-effort /cancel
  // release of any reserved invite code (matching ssoFlowShared.trackInvite).
  const reqSignal = authRequestSignal(new AbortController().signal);
  let res: Response;
  try {
    res = await ceremony.fetchFn(`${ceremony.apiOrigin}/api/v1/auth/sso/cvnet/initiate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Concord-SSO-Client-Binding': ceremony.binding,
      },
      body: JSON.stringify(payload),
      signal: reqSignal,
    });
  } catch {
    if (cancelSignal.aborted) throw new CVNetFlowError('sso_cancelled', 'initiate');
    throw new CVNetFlowError('cvnet_unavailable', 'initiate');
  }
  if (res.status === 429) throw new CVNetFlowError('sso_rate_limited', 'initiate');
  if (res.status === 503) throw new CVNetFlowError('cvnet_unavailable', 'initiate');
  if (!res.ok) {
    throw new CVNetFlowError(await refusalCode(res, reqSignal, 'sso_initiate_failed'), 'initiate');
  }
  const body = (await readAuthJson(res, reqSignal)) as Partial<CVNetInitiateResponse> | null;
  if (
    !body ||
    typeof body !== 'object' ||
    typeof body.auth_url !== 'string' ||
    typeof body.state !== 'string' ||
    typeof body.nonce !== 'string' ||
    typeof body.intent !== 'string' ||
    typeof body.issuer !== 'string' ||
    typeof body.token_endpoint !== 'string' ||
    typeof body.client_id !== 'string' ||
    typeof body.scope !== 'string'
  ) {
    if (body && typeof body === 'object' && typeof body.state === 'string' && body.state) {
      await releasePendingState(ceremony, body.state);
    }
    throw new CVNetFlowError('sso_initiate_failed', 'initiate-shape');
  }
  return body as CVNetInitiateResponse;
}

async function postSession(
  ceremony: Ceremony,
  idToken: string,
  state: string,
  signal: AbortSignal
): Promise<Record<string, unknown>> {
  const reqSignal = authRequestSignal(signal);
  let res: Response;
  try {
    res = await ceremony.fetchFn(`${ceremony.apiOrigin}/api/v1/auth/sso/cvnet/session`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Concord-SSO-Client-Binding': ceremony.binding,
      },
      body: JSON.stringify({ id_token: idToken, state }),
      signal: reqSignal,
    });
  } catch {
    if (signal.aborted) throw new CVNetFlowError('sso_cancelled', 'session');
    throw new CVNetFlowError('cvnet_unavailable', 'session');
  }
  if (res.status === 429) throw new CVNetFlowError('sso_rate_limited', 'session');
  if (res.status === 503) throw new CVNetFlowError('cvnet_unavailable', 'session');
  if (!res.ok) {
    throw new CVNetFlowError(await refusalCode(res, reqSignal, 'sso_session_rejected'), 'session');
  }
  const body = (await readAuthJson(res, reqSignal)) as Record<string, unknown> | null;
  if (!body || typeof body !== 'object') {
    throw new CVNetFlowError('sso_session_rejected', 'session-shape');
  }
  return body;
}

export async function runCVNetSignIn(deps: CVNetFlowDeps): Promise<MainSSOSignInResult> {
  if (deps.intent !== 'sign_in' && deps.intent !== 'create') {
    return { kind: 'error', code: 'sso_initiate_failed' };
  }
  if (deps.intent === 'sign_in' && deps.serviceInviteCode !== undefined) {
    return { kind: 'error', code: 'sso_initiate_failed' };
  }

  cancelActiveCVNetFlow();
  const abort = new AbortController();
  const flow: ActiveFlow = { abort, loopback: null, binding: '' };
  activeFlow = flow;

  const timeoutMs = deps.flowTimeoutMs ?? CVNET_FLOW_TIMEOUT_MS;
  const deadline = setTimeout(() => {
    if (activeFlow === flow) cancelActiveCVNetFlow();
  }, timeoutMs);

  let pendingRelease: { ceremony: Ceremony; state: string } | null = null;
  try {
    const policy = resolveCVNetOAuthPolicy(deps.apiBase, deps.oauthPolicy);
    if (!policy) throw new CVNetFlowError('sso_initiate_failed', 'policy');

    flow.binding = generateCodeVerifier();
    const verifier = generateCodeVerifier();
    const challenge = codeChallengeS256(verifier);

    const expectedState = { value: '' };
    const loopback = await deps.startLoopback({
      timeoutMs,
      expectedState: () => expectedState.value,
    });
    flow.loopback = loopback;
    if (abort.signal.aborted) {
      loopback.close();
      throw new CVNetFlowError('sso_cancelled', 'loopback');
    }

    const ceremony: Ceremony = {
      fetchFn: deps.controlPlaneFetch,
      apiOrigin: policy.apiOrigin,
      provider: 'cvnet',
      binding: flow.binding,
    };
    const init = await postInitiate(deps, ceremony, loopback.redirectURI, challenge, abort.signal);
    expectedState.value = init.state;
    pendingRelease = { ceremony, state: init.state };

    if (abort.signal.aborted) throw new CVNetFlowError('sso_cancelled', 'initiate');
    const validated = validateCVNetInitiateResponse(init, policy, {
      intent: deps.intent,
      redirectUri: loopback.redirectURI,
      codeChallenge: challenge,
    });
    if (!validated) throw new CVNetFlowError('sso_initiate_failed', 'initiate-policy');

    await deps.openExternal(validated.authUrl);
    const cb = await loopback.promise;
    if (!constantTimeEquals(cb.state, init.state)) {
      throw new CVNetFlowError('oauth_provider_error:state_mismatch', 'state');
    }

    const { idToken } = await deps.cvnetTokenCall({
      endpoint: policy.tokenEndpoint,
      code: cb.code,
      codeVerifier: verifier,
      clientId: validated.clientId,
      redirectUri: loopback.redirectURI,
      fetchFn: deps.cvnetFetch,
      signal: abort.signal,
    });

    await deps.verifyIdToken({
      idToken,
      clientId: validated.clientId,
      expectedIssuer: policy.opIssuer,
      expectedNonce: init.nonce,
      jwksUrl: policy.jwksUrl,
      signal: abort.signal,
    });

    if (abort.signal.aborted) throw new CVNetFlowError('sso_cancelled', 'session');
    const sessionBody = await postSession(ceremony, idToken, init.state, abort.signal);
    pendingRelease = null;
    return mapSessionResponse(sessionBody, { allowEmptyEmail: true, allowAccountLink: false });
  } catch (err) {
    if (pendingRelease) {
      await releasePendingState(pendingRelease.ceremony, pendingRelease.state);
    }
    return { kind: 'error', code: toErrorCode(err) };
  } finally {
    clearTimeout(deadline);
    flow.binding = '';
    flow.abort.abort();
    if (activeFlow === flow) {
      activeFlow = null;
      flow.loopback?.close();
    }
  }
}
