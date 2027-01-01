/**
 * Shared helpers for the Apple (#974) and Google (#975) SSO flow
 * orchestrators. Extracted to eliminate verbatim duplication between
 * appleFlow.ts and googleFlow.ts (SonarCloud new_duplicated_lines_density gate).
 *
 * All helpers are behaviour-identical across providers — only the log prefix
 * and provider-specific Error class differ, so those are passed as parameters.
 */
import { timingSafeEqual } from 'node:crypto';

import { readAuthJson } from '../authResponse';
import type { PendingSSOAgeAssurance, SSOSignInErrorCode, SSOSignInResult } from '../../shared/sso';
import { parsePhoneMfaOffer } from '../../shared/phoneMfaOffer';

/**
 * Main-only response shape. Refresh credentials and pending age assurance are
 * removed by the IPC handler before returning to the renderer.
 *
 * The `mfa_challenge` variant OMITS `credentialOwner` here: the flow orchestrator
 * (`mapSessionResponse`) parses the /session body before an owner exists — the SSO
 * IPC handler reserves the owner and attaches it in `finishSignIn` when mapping to
 * the renderer-facing `SSOSignInResult` (#2424).
 */
export type MainSSOSignInResult =
  | {
      kind: 'tokens';
      accessToken: string;
      refreshToken: string;
      sessionId: string;
      ageAssurance?: PendingSSOAgeAssurance;
      existingAccountFallback?: true;
    }
  | (Omit<Extract<SSOSignInResult, { kind: 'mfa_challenge' }>, 'credentialOwner'> & {
      ageAssurance?: PendingSSOAgeAssurance;
    })
  | (Exclude<SSOSignInResult, { kind: 'tokens' | 'mfa_challenge' | 'error' }> & {
      ageAssurance?: PendingSSOAgeAssurance;
    })
  | Extract<SSOSignInResult, { kind: 'error' }>;

/**
 * Constant-time string equality via Node crypto.timingSafeEqual.
 * Length is not secret (both values are CSPRNG-shaped); the over-equal-length
 * compare is what must be constant-time (CWE-385 defence).
 */
export function constantTimeEquals(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/**
 * Maps a raw /session response body into a main-process-only result. The IPC
 * handler stores refreshToken and returns the sanitized SSOSignInResult.
 */
/** The SSO MFA challenge, each field projected explicitly so an unknown key is dropped. */
function mapMfaChallenge(body: Record<string, unknown>, token: string): MainSSOSignInResult {
  const phoneMfa = parsePhoneMfaOffer(body.phone_mfa);
  return {
    kind: 'mfa_challenge',
    mfaChallengeToken: token,
    methods: Array.isArray(body.methods) ? (body.methods as string[]) : [],
    recoveryOnlyMethods: Array.isArray(body.recovery_only_methods)
      ? (body.recovery_only_methods as string[])
      : undefined,
    webauthnOptions: body.webauthn_options,
    defaultMethod: typeof body.default_method === 'string' ? body.default_method : undefined,
    ...(phoneMfa ? { phoneMfa } : {}),
    ...(body.existing_account_fallback === true ? { existingAccountFallback: true as const } : {}),
  };
}

export interface MapSessionOptions {
  /** Allow empty/absent `email` on `registration_required` (self-hosted EMAIL_POLICY=disabled). */
  allowEmptyEmail?: boolean;
  /** Disable `account_link_available` mapping (self-hosted forbids email-based auto-linking). */
  allowAccountLink?: boolean;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function mapRegistrationBranch(
  body: Record<string, unknown>,
  allowEmptyEmail: boolean
): MainSSOSignInResult | null {
  const hasValidEmail =
    typeof body.email === 'string' || (allowEmptyEmail && body.email === undefined);
  const isNewUser =
    body.sso_registration_required === true || body.status === 'registration_required';
  if (!isNewUser || typeof body.sso_token !== 'string' || !hasValidEmail) return null;
  return {
    kind: 'sso_token',
    branch: 'new_user',
    ssoToken: body.sso_token,
    email: typeof body.email === 'string' ? body.email : '',
    name: isNonEmptyString(body.name) ? body.name : undefined,
  };
}

export function mapSessionResponse(
  body: Record<string, unknown>,
  opts?: MapSessionOptions
): MainSSOSignInResult {
  if (
    isNonEmptyString(body.access_token) &&
    isNonEmptyString(body.refresh_token) &&
    isNonEmptyString(body.session_id)
  ) {
    return {
      kind: 'tokens',
      accessToken: body.access_token,
      refreshToken: body.refresh_token,
      sessionId: body.session_id,
      ...(body.existing_account_fallback === true
        ? { existingAccountFallback: true as const }
        : {}),
    };
  }
  if (isNonEmptyString(body.mfa_challenge_token)) {
    return mapMfaChallenge(body, body.mfa_challenge_token);
  }
  const registration = mapRegistrationBranch(body, opts?.allowEmptyEmail === true);
  if (registration) return registration;
  if (
    opts?.allowAccountLink !== false &&
    body.account_link_available === true &&
    typeof body.sso_token === 'string' &&
    typeof body.masked_email === 'string'
  ) {
    return {
      kind: 'sso_token',
      branch: 'account_link',
      ssoToken: body.sso_token,
      maskedEmail: body.masked_email,
    };
  }
  return { kind: 'error', code: 'sso_session_rejected' };
}

/**
 * Flow-failure logger: emits [<prefix>] stage + taxonomy code only.
 * Never logs raw errors (Error.cause may carry token material;
 * internal-reference).
 */
export function logFlowFailure(prefix: string, stage: string, code: string): void {
  console.error(`[${prefix}] sign-in failed at ${stage}: ${code}`);
}

/** One provider ceremony on one server, as both sides identify it. */
export interface Ceremony {
  fetchFn: typeof fetch;
  apiOrigin: string;
  provider: 'apple' | 'google' | 'cvnet';
  binding: string;
}

function postCeremony(
  { fetchFn, apiOrigin, provider, binding }: Ceremony,
  step: 'initiate' | 'cancel',
  body: Record<string, string>,
  signal: AbortSignal
): Promise<Response> {
  return fetchFn(`${apiOrigin}/api/v1/auth/sso/${provider}/${step}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Concord-SSO-Client-Binding': binding },
    body: JSON.stringify(body),
    signal,
  });
}

/**
 * Start a ceremony. With a service invite code it is a sign-up on an invite-only
 * server, which reserves the invite. The code goes in the body, never in the URL.
 */
export function requestInitiate(
  ceremony: Ceremony,
  args: { redirectURI: string; codeChallenge: string; serviceInviteCode?: string },
  signal: AbortSignal
): Promise<Response> {
  const challenge = { redirect_uri: args.redirectURI, code_challenge: args.codeChallenge };
  if (args.serviceInviteCode !== undefined) {
    return postCeremony(
      ceremony,
      'initiate',
      { intent: 'create', ...challenge, service_invite_code: args.serviceInviteCode },
      signal
    );
  }
  const { fetchFn, apiOrigin, provider, binding } = ceremony;
  const qs = new URLSearchParams(challenge);
  return fetchFn(`${apiOrigin}/api/v1/auth/sso/${provider}?${qs.toString()}`, {
    headers: { 'X-Concord-SSO-Client-Binding': binding },
    signal,
  });
}

const INVITE_RELEASE_TIMEOUT_MS = 5000;
/** The longest that one cancelled sign-up may hold up the next. */
const CANCELLED_SIGN_UP_WAIT_MS = 10_000;

const aborted = (signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener('abort', () => resolve(), { once: true });
  });

/** Settles once every cancelled sign-up has given its invite back or run out of time. Never rejects. */
let cancelledSignUps: Promise<void> = Promise.resolve();

interface InviteTracker {
  /** Wait for this before the initiate request. It also settles when this flow is cancelled. */
  earlierSignUps: Promise<void>;
  /**
   * For the initiate request: a cancel must not abort it, because only its answer
   * holds the state that a release needs. The request timeout still applies.
   */
  initiateSignal: AbortSignal;
  reserved(ceremony: Ceremony, state: string): void;
  release(): Promise<void>;
  /** Call when the sign-up has ended, after any release. */
  settle(): void;
}

/**
 * Follows the invite that one sign-up reserves on the server, so a failed sign-up can
 * give it back. The server refuses a code that an earlier attempt still holds. Release
 * is best effort: the server also frees it when the reservation expires. It counts
 * starts, though, and refuses a code for good after five of them.
 */
export function trackInvite(flowSignal: AbortSignal): InviteTracker {
  let settle!: () => void;
  const settled = new Promise<void>((resolve) => {
    settle = resolve;
  });
  let reservation: { ceremony: Ceremony; state: string } | undefined;
  const earlierSignUps = Promise.race([cancelledSignUps, aborted(flowSignal)]);
  flowSignal.addEventListener(
    'abort',
    () => {
      const ended = Promise.race([
        settled,
        aborted(AbortSignal.timeout(CANCELLED_SIGN_UP_WAIT_MS)),
      ]);
      cancelledSignUps = Promise.all([cancelledSignUps, ended]).then(() => undefined);
    },
    { once: true }
  );
  return {
    earlierSignUps,
    initiateSignal: new AbortController().signal,
    reserved(ceremony: Ceremony, state: string): void {
      reservation = { ceremony, state };
    },
    async release(): Promise<void> {
      if (!reservation) return;
      const { ceremony, state } = reservation;
      await postCeremony(
        ceremony,
        'cancel',
        { state },
        AbortSignal.timeout(INVITE_RELEASE_TIMEOUT_MS)
      ).catch(() => undefined);
    },
    settle,
  };
}

const REFUSAL_CODE_MAP: Record<string, SSOSignInErrorCode> = {
  service_invite_required: 'service_invite_required',
  service_invite_invalid: 'service_invite_invalid',
  sso_disabled_self_hosted: 'cvnet_sso_disabled',
  oauth_email_unverified: 'oauth_email_unverified',
  account_disabled: 'account_disabled',
};

/** The error code for a refused request: known refusal codes by name, anything else as `fallback`. */
export async function refusalCode(
  res: Response,
  signal: AbortSignal,
  fallback: SSOSignInErrorCode
): Promise<SSOSignInErrorCode> {
  if (res.status !== 403) return fallback;
  const body = (await readAuthJson(res, signal).catch(() => null)) as {
    error_code?: unknown;
  } | null;
  const code = body?.error_code;
  return typeof code === 'string' && Object.hasOwn(REFUSAL_CODE_MAP, code)
    ? REFUSAL_CODE_MAP[code]
    : fallback;
}

/** Type constraint shared by AppleFlowError and GoogleFlowError. */
export interface FlowError {
  readonly code: SSOSignInErrorCode;
  readonly stage: string;
}

/**
 * Converts an unknown caught value to the provider's error-code taxonomy.
 * @param err       The caught value.
 * @param isFlowErr Predicate returning true when err is the provider's FlowError.
 * @param prefix    Log prefix for this provider (e.g. 'appleFlow').
 */
export function toErrorCode(
  err: unknown,
  isFlowErr: (e: unknown) => e is FlowError,
  prefix: string
): SSOSignInErrorCode {
  if (isFlowErr(err)) {
    logFlowFailure(prefix, err.stage, err.code);
    return err.code;
  }
  const message = err instanceof Error ? err.message : 'unknown';
  if (message === 'oauth_cancelled' || message === 'oauth_timeout') {
    // Loopback teardown paths (renderer cancel, deadline, window close).
    logFlowFailure(prefix, 'loopback', 'sso_cancelled');
    return 'sso_cancelled';
  }
  if (message.startsWith('oauth_provider_error:')) {
    logFlowFailure(prefix, 'loopback', message);
    return message as SSOSignInErrorCode;
  }
  // Unknown failure — fold into the generic flow-setup code. Only the
  // stable message string is logged, never the error object.
  logFlowFailure(prefix, 'unknown', 'sso_initiate_failed');
  return 'sso_initiate_failed';
}
