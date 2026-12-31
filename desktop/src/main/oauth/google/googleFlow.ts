/**
 * Google sign-in orchestrator (#975) — spec flow steps 2–7, main-process only.
 *
 *   pkce → loopback (flow-deadline timeout) → initiate request
 *   (GET, or POST with an invite code; challenge + nonce
 *   out, {auth_url, state, nonce} back) → system browser → loopback callback →
 *   constant-time state check → POST Google /token (client-driven PKCE, embedded
 *   non-confidential client_secret) → local jose verification (nonce binding) →
 *   POST /session → main-only discriminated sign-in result. A failed sign-up with an
 *   invite code also POSTs /cancel, which gives the invite back.
 *
 * Google is simpler than Apple: RFC 8252 loopback (no Worker bridge), plain-string
 * client_secret (no broker), no appleUserData, dual-issuer verification.
 *
 * Lifecycle: ONE AbortController + the loopback handle per flow, torn down by
 * (a) sso:googleCancel, (b) main-window 'closed', (c) the 5-minute overall
 * deadline, or (d) a superseding invocation. Single-flight by design.
 *
 * SECURITY:
 *   - The verifier, id_token, and token response exist only inside
 *     runGoogleSignIn's scope — never logged, never IPC'd (spec §Secrets lifetime).
 *   - This function NEVER rejects: every failure folds to
 *     { kind: 'error', code } so no raw Error (with a potential cause chain)
 *     crosses the IPC boundary (internal-reference).
 */
import { authRequestSignal, readAuthJson } from '../../authResponse';
import type { SSOSignInErrorCode } from '../../../shared/sso';
import type { startLoopback as startLoopbackFn, LoopbackHandle } from '../../ssoLoopback';

import { collectAgeAssurance } from '../ageAssurance/collectAgeAssurance';
import { defaultGoogleAgeAssuranceAdapter } from '../ageAssurance/defaultAdapters';
import type { AgeAssuranceProviderAdapter } from '../ageAssurance/types';
import { GoogleFlowError } from './errors';
import type { googleTokenCall as googleTokenCallFn } from './googleTokenCall';
import type { verifyGoogleIDToken as verifyGoogleIDTokenFn } from './idTokenVerifier';
import {
  resolveGoogleOAuthPolicy,
  validateGoogleAuthorizeParams,
  type GoogleOriginPolicy,
  type OAuthRuntimePolicy,
} from '../hostedOAuthPolicy';
import { codeChallengeS256, generateCodeVerifier } from '../pkce';
import { parseProviderAuthUrl } from '../providerAuthUrl';
import {
  constantTimeEquals,
  mapSessionResponse as mapSessionResponseShared,
  refusalCode,
  requestInitiate,
  toErrorCode as toErrorCodeShared,
  trackInvite,
  type Ceremony,
  type MainSSOSignInResult,
} from '../ssoFlowShared';

/** Overall flow deadline (spec R2). */
export const GOOGLE_FLOW_TIMEOUT_MS = 5 * 60 * 1000;

export interface GoogleFlowDeps {
  apiBase: string;
  /** Runtime policy supplied by Electron main; defaults to packaged rules. */
  oauthPolicy?: OAuthRuntimePolicy;
  /**
   * Optional Google client_secret. Only forwarded to `/token` when the resolved
   * origin policy sets `allowHostedClientSecret` (`hosted` or explicit dev
   * first-party). Self-hosted flows always strip it.
   */
  clientSecret?: string;
  /**
   * fetch for control-plane calls. MUST be Electron net.fetch bound with
   * credentials:'include' so /session's Set-Cookie (the refresh token) lands
   * in the default-session jar the renderer reads at /auth/refresh.
   */
  controlPlaneFetch: typeof fetch;
  /** fetch for Google endpoints (cookie-less by design). */
  googleFetch: typeof fetch;
  openExternal: (url: string) => Promise<void>;
  /** Admission code for a sign-up on an invite-only server. */
  serviceInviteCode?: string;
  startLoopback: typeof startLoopbackFn;
  googleTokenCall: typeof googleTokenCallFn;
  verifyIdToken: typeof verifyGoogleIDTokenFn;
  /** Optional provider age-assurance adapter (Desktop#50). Defaults to unavailable. */
  ageAssuranceAdapter?: AgeAssuranceProviderAdapter;
  /** Test seam — clock for assuredDate. */
  now?: () => Date;
  /** Test seam — production callers omit (defaults to GOOGLE_FLOW_TIMEOUT_MS). */
  flowTimeoutMs?: number;
}

interface ActiveFlow {
  abort: AbortController;
  loopback: LoopbackHandle | null;
  binding: string;
}

let activeFlow: ActiveFlow | null = null;

/**
 * Tears down the in-flight Google flow: renderer cancel (sso:googleCancel),
 * window close, deadline, or supersession. Idempotent — safe to call with
 * no flow active.
 */
export function cancelActiveGoogleFlow(): void {
  if (!activeFlow) return;
  const flow = activeFlow;
  activeFlow = null;
  flow.binding = '';
  flow.loopback?.close(); // rejects the loopback promise with oauth_cancelled
  flow.abort.abort(); // aborts any in-flight fetch
}

interface InitiateResponse {
  auth_url: string;
  state: string;
  nonce: string;
}

async function initiate(
  deps: GoogleFlowDeps,
  ceremony: Ceremony,
  redirectURI: string,
  codeChallenge: string,
  signal: AbortSignal
): Promise<InitiateResponse> {
  const requestSignal = authRequestSignal(signal);
  let res: Response;
  try {
    res = await requestInitiate(
      ceremony,
      { redirectURI, codeChallenge, serviceInviteCode: deps.serviceInviteCode },
      requestSignal
    );
  } catch {
    if (signal.aborted) throw new GoogleFlowError('sso_cancelled', 'initiate');
    throw new GoogleFlowError('sso_initiate_failed', 'initiate');
  }
  if (!res.ok) {
    throw new GoogleFlowError(
      await refusalCode(res, requestSignal, 'sso_initiate_failed'),
      'initiate'
    );
  }
  const body = (await readAuthJson(res, requestSignal).catch(() => {
    if (signal.aborted) throw new GoogleFlowError('sso_cancelled', 'initiate');
    return null;
  })) as Partial<InitiateResponse> | null;
  if (
    !body ||
    typeof body.auth_url !== 'string' ||
    typeof body.state !== 'string' ||
    typeof body.nonce !== 'string'
  ) {
    throw new GoogleFlowError('sso_initiate_failed', 'initiate');
  }
  return body as InitiateResponse;
}

/**
 * Parses and origin-validates client_id out of the server-built Google
 * authorize URL against the resolved origin policy.
 */
function parseGoogleAuthUrl(
  authUrl: string,
  redirectUri: string,
  policy: GoogleOriginPolicy
): { clientId: string; url: string } {
  const parsed = parseProviderAuthUrl(authUrl, 'https://accounts.google.com/o/oauth2/v2/auth');
  if (!parsed) throw new GoogleFlowError('sso_initiate_failed', 'initiate');
  const clientId = parsed.searchParams.get('client_id') ?? '';
  if (
    !validateGoogleAuthorizeParams(policy, { clientId }) ||
    parsed.searchParams.get('redirect_uri') !== redirectUri
  )
    throw new GoogleFlowError('sso_initiate_failed', 'initiate');
  return { clientId, url: parsed.href };
}

async function postSession(
  deps: GoogleFlowDeps,
  apiOrigin: string,
  args: { idToken: string; state: string },
  binding: string,
  signal: AbortSignal
): Promise<Record<string, unknown>> {
  const payload: Record<string, string> = { id_token: args.idToken, state: args.state };
  const requestSignal = authRequestSignal(signal);
  let res: Response;
  try {
    res = await deps.controlPlaneFetch(`${apiOrigin}/api/v1/auth/sso/google/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Concord-SSO-Client-Binding': binding },
      body: JSON.stringify(payload),
      signal: requestSignal,
    });
  } catch {
    if (signal.aborted) throw new GoogleFlowError('sso_cancelled', 'session');
    throw new GoogleFlowError('sso_session_rejected', 'session');
  }
  if (!res.ok) {
    throw new GoogleFlowError(
      await refusalCode(res, requestSignal, 'sso_session_rejected'),
      'session'
    );
  }
  const body = (await readAuthJson(res, requestSignal).catch(() => {
    if (signal.aborted) throw new GoogleFlowError('sso_cancelled', 'session');
    return null;
  })) as Record<string, unknown> | null;
  if (!body) throw new GoogleFlowError('sso_session_rejected', 'session');
  return body;
}

/**
 * Maps the /session response into the main-only discriminated union.
 * Exported for direct unit coverage. The IPC handler stores and removes the
 * refresh credential before returning.
 */
export function mapSessionResponse(body: Record<string, unknown>): MainSSOSignInResult {
  return mapSessionResponseShared(body);
}

function toErrorCode(err: unknown): SSOSignInErrorCode {
  return toErrorCodeShared(
    err,
    (e): e is GoogleFlowError => e instanceof GoogleFlowError,
    'googleFlow'
  );
}

export async function runGoogleSignIn(deps: GoogleFlowDeps): Promise<MainSSOSignInResult> {
  // Single-flight: a new invocation supersedes any in-flight flow.
  cancelActiveGoogleFlow();

  const abort = new AbortController();
  const flow: ActiveFlow = { abort, loopback: null, binding: '' };
  activeFlow = flow;

  const timeoutMs = deps.flowTimeoutMs ?? GOOGLE_FLOW_TIMEOUT_MS;
  const deadline = setTimeout(() => {
    if (activeFlow === flow) cancelActiveGoogleFlow();
  }, timeoutMs);

  const invite = deps.serviceInviteCode === undefined ? undefined : trackInvite(abort.signal);
  try {
    const policy = resolveGoogleOAuthPolicy(deps.apiBase, deps.oauthPolicy);
    if (!policy) throw new GoogleFlowError('sso_initiate_failed', 'policy');

    flow.binding = generateCodeVerifier(); // Independent 32-byte base64url secret for this SSO attempt.
    const verifier = generateCodeVerifier();
    const challenge = codeChallengeS256(verifier);

    const expectedState = { value: '' };
    const loopback = await deps.startLoopback({
      timeoutMs,
      expectedState: () => expectedState.value,
    });
    flow.loopback = loopback;
    await invite?.earlierSignUps;
    if (abort.signal.aborted) {
      loopback.close();
      throw new GoogleFlowError('sso_cancelled', 'loopback');
    }

    const ceremony: Ceremony = {
      fetchFn: deps.controlPlaneFetch,
      apiOrigin: policy.apiOrigin,
      provider: 'google',
      binding: flow.binding,
    };
    const init = await initiate(
      deps,
      ceremony,
      loopback.redirectURI,
      challenge,
      invite?.initiateSignal ?? abort.signal
    );
    if (!init.state) throw new GoogleFlowError('sso_initiate_failed', 'initiate');
    expectedState.value = init.state;
    invite?.reserved(ceremony, init.state);
    if (abort.signal.aborted) throw new GoogleFlowError('sso_cancelled', 'initiate');
    const { clientId, url } = parseGoogleAuthUrl(init.auth_url, loopback.redirectURI, policy);

    await deps.openExternal(url);

    // Rejects with oauth_cancelled / oauth_timeout / oauth_provider_error:<x>.
    const cb = await loopback.promise;

    if (!constantTimeEquals(cb.state, init.state)) {
      // State mismatch — folded into the provider-error family (mirrors appleFlow D3).
      throw new GoogleFlowError('oauth_provider_error:state_mismatch', 'state');
    }

    const { idToken } = await deps.googleTokenCall({
      code: cb.code,
      codeVerifier: verifier,
      clientId,
      // Defense in depth: never forward Concord's hosted secret for non-hosted origins.
      clientSecret:
        policy.allowHostedClientSecret && deps.clientSecret ? deps.clientSecret : undefined,
      redirectUri: loopback.redirectURI,
      fetchFn: deps.googleFetch,
      signal: abort.signal,
    });

    // Local gate only: a tampered token never leaves the device.
    const verifiedClaims = await deps.verifyIdToken({
      idToken,
      clientId,
      expectedNonce: init.nonce,
      disallowedAudiences: policy.forbiddenClientIds,
      signal: abort.signal,
    });

    // A cancel during verify must not still post the ID token to /session.
    if (abort.signal.aborted) throw new GoogleFlowError('sso_cancelled', 'session');

    const sessionBody = await postSession(
      deps,
      policy.apiOrigin,
      { idToken, state: init.state },
      flow.binding,
      abort.signal
    );
    const mapped = mapSessionResponse(sessionBody);
    if (mapped.kind === 'error' || abort.signal.aborted) {
      return mapped;
    }
    const ageAssurance = await collectAgeAssurance({
      provider: 'google',
      verifiedSub: verifiedClaims.sub,
      adapter: deps.ageAssuranceAdapter ?? defaultGoogleAgeAssuranceAdapter,
      signal: abort.signal,
      now: deps.now,
    });
    if (abort.signal.aborted) throw new GoogleFlowError('sso_cancelled', 'session');
    return ageAssurance ? { ...mapped, ageAssurance } : mapped;
  } catch (err) {
    await invite?.release();
    return { kind: 'error', code: toErrorCode(err) };
  } finally {
    invite?.settle();
    clearTimeout(deadline);
    flow.binding = '';
    flow.abort.abort();
    if (activeFlow === flow) {
      activeFlow = null;
      flow.loopback?.close();
    }
  }
}
