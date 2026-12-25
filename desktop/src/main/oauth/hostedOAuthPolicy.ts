/**
 * Origin-to-audience policy for main-process Apple and Google OAuth flows.
 *
 * Pure Node module (zero Electron imports) so unit tests can exercise it
 * directly under `@vitest-environment node`. The Electron runtime boundary
 * (`ipc/sso.ts`) supplies `OAuthRuntimePolicy`; direct callers default to
 * `PACKAGED_OAUTH_POLICY`, which ignores all development overrides.
 *
 * The hosted client IDs below are public OAuth client identifiers sent in
 * browser authorization URLs, not secrets.
 */
import { classifyAddress } from '../egressPolicy';

export const HOSTED_API_ORIGIN = 'https://api.concordvoice.chat';
export const HOSTED_APPLE_CLIENT_ID = 'chat.concordvoice.signin';
export const HOSTED_GOOGLE_CLIENT_ID =
  '378150529055-vug1qh2v85t74d5b7gfg0pv69oqmgqmb.apps.googleusercontent.com';
export const HOSTED_APPLE_BRIDGE_CALLBACK = 'https://api.concordvoice.chat/auth/sso/apple/callback';

export interface OAuthRuntimePolicy {
  /** True in packaged builds (and when omitted). Ignores all dev overrides. */
  readonly isPackaged: boolean;
  /** Main-pinned first-party dev origin (`firstPartyApiOrigin()`), used only when `!isPackaged`. */
  readonly devFirstPartyOrigin?: string;
  /** Dev-only Apple Services ID (`CONCORD_DEV_APPLE_CLIENT_ID`), used only when `!isPackaged`. */
  readonly devAppleClientId?: string;
  /** Dev-only Google Desktop Client ID (`CONCORD_DEV_GOOGLE_CLIENT_ID`), used only when `!isPackaged`. */
  readonly devGoogleClientId?: string;
  /** Optional dev-only Apple callback (`CONCORD_DEV_APPLE_BRIDGE_CALLBACK`), used only when `!isPackaged`. */
  readonly devAppleRedirectUri?: string;
}

export const PACKAGED_OAUTH_POLICY: Readonly<OAuthRuntimePolicy> = Object.freeze({
  isPackaged: true,
});

export type OAuthOriginKind = 'hosted' | 'dev_first_party' | 'self_hosted';

export interface AppleOriginPolicy {
  readonly kind: OAuthOriginKind;
  readonly apiOrigin: string;
  /** Exact required client_id (`hosted` & `dev_first_party`), or `null` for `self_hosted`. */
  readonly expectedClientId: string | null;
  /** Client IDs forbidden for this origin (case-insensitive match). */
  readonly forbiddenClientIds: readonly string[];
  /** Exact required Apple `redirect_uri`. */
  readonly expectedRedirectUri: string;
}

export interface GoogleOriginPolicy {
  readonly kind: OAuthOriginKind;
  readonly apiOrigin: string;
  /** Exact required client_id (`hosted` & `dev_first_party`), or `null` for `self_hosted`. */
  readonly expectedClientId: string | null;
  /** Client IDs forbidden for this origin (case-insensitive match). */
  readonly forbiddenClientIds: readonly string[];
  /** True iff Concord's hosted/dev Google `client_secret` may be sent on `/token`. */
  readonly allowHostedClientSecret: boolean;
}

const MAX_CLIENT_ID_LENGTH = 256;
const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f]/;

/** Matches `selfHostedProbe.ts` `isHttpAllowedHost` for loopback HTTP allowance. */
function isHttpAllowedHost(hostname: string): boolean {
  if (hostname.toLowerCase() === 'localhost') return true;
  const decision = classifyAddress(hostname.replace(/^\[|\]$/g, ''));
  return decision.tier === 'tier2' && decision.reason === 'loopback';
}

function parseCanonicalApiOrigin(apiBase: string): string | null {
  if (typeof apiBase !== 'string' || apiBase.length === 0) return null;
  let url: URL;
  try {
    url = new URL(apiBase);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.origin === 'null') return null;
  if (url.username || url.password) return null;
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') return null;

  const bareHost = url.hostname.replace(/^\[|\]$/g, '');
  if (classifyAddress(bareHost).tier === 'tier1') return null;
  if (url.protocol === 'http:' && !isHttpAllowedHost(bareHost)) return null;

  return url.origin;
}

function isValidClientId(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= MAX_CLIENT_ID_LENGTH &&
    value === value.trim() &&
    !CONTROL_CHAR_PATTERN.test(value)
  );
}

function parseDevAppleRedirectUri(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (url.username || url.password || url.search !== '' || url.hash !== '') return null;
  if (url.href === HOSTED_APPLE_BRIDGE_CALLBACK) return null;
  return url.href;
}

function matchesForbidden(forbidden: readonly string[], candidate: string): boolean {
  const lowered = candidate.trim().toLowerCase();
  return forbidden.some((entry) => entry.toLowerCase() === lowered);
}

export function classifyOAuthOrigin(
  apiBase: string,
  runtime: OAuthRuntimePolicy = PACKAGED_OAUTH_POLICY
): { kind: OAuthOriginKind; apiOrigin: string } | null {
  const apiOrigin = parseCanonicalApiOrigin(apiBase);
  if (!apiOrigin) return null;

  if (apiOrigin === HOSTED_API_ORIGIN) {
    return { kind: 'hosted', apiOrigin };
  }
  if (runtime.isPackaged === false && runtime.devFirstPartyOrigin) {
    const devOrigin = parseCanonicalApiOrigin(runtime.devFirstPartyOrigin);
    if (devOrigin && devOrigin === apiOrigin) {
      return { kind: 'dev_first_party', apiOrigin };
    }
  }
  return { kind: 'self_hosted', apiOrigin };
}

export function resolveAppleOAuthPolicy(
  apiBase: string,
  runtime: OAuthRuntimePolicy = PACKAGED_OAUTH_POLICY
): AppleOriginPolicy | null {
  const classified = classifyOAuthOrigin(apiBase, runtime);
  if (!classified) return null;

  if (classified.kind === 'hosted') {
    return {
      kind: 'hosted',
      apiOrigin: classified.apiOrigin,
      expectedClientId: HOSTED_APPLE_CLIENT_ID,
      forbiddenClientIds: [],
      expectedRedirectUri: HOSTED_APPLE_BRIDGE_CALLBACK,
    };
  }

  if (classified.kind === 'dev_first_party') {
    const devClientId = (runtime.devAppleClientId ?? '').trim();
    if (!isValidClientId(devClientId)) {
      console.warn('[oauth] CONCORD_DEV_APPLE_CLIENT_ID is required for unpackaged dev Apple SSO');
      return null;
    }
    if (matchesForbidden([HOSTED_APPLE_CLIENT_ID], devClientId)) {
      console.warn('[oauth] hosted Apple client ID cannot be reused on a dev origin');
      return null;
    }
    const rawRedirect = runtime.devAppleRedirectUri?.trim();
    const expectedRedirectUri = rawRedirect
      ? parseDevAppleRedirectUri(rawRedirect)
      : `${classified.apiOrigin}/auth/sso/apple/callback`;
    if (!expectedRedirectUri) {
      return null;
    }
    return {
      kind: 'dev_first_party',
      apiOrigin: classified.apiOrigin,
      expectedClientId: devClientId,
      forbiddenClientIds: [HOSTED_APPLE_CLIENT_ID],
      expectedRedirectUri,
    };
  }

  // Apple Sign-In strictly requires HTTPS return URLs for self-hosted origins.
  if (new URL(classified.apiOrigin).protocol !== 'https:') return null;
  return {
    kind: 'self_hosted',
    apiOrigin: classified.apiOrigin,
    expectedClientId: null,
    forbiddenClientIds: [HOSTED_APPLE_CLIENT_ID],
    expectedRedirectUri: `${classified.apiOrigin}/auth/sso/apple/callback`,
  };
}

export function resolveGoogleOAuthPolicy(
  apiBase: string,
  runtime: OAuthRuntimePolicy = PACKAGED_OAUTH_POLICY
): GoogleOriginPolicy | null {
  const classified = classifyOAuthOrigin(apiBase, runtime);
  if (!classified) return null;

  if (classified.kind === 'hosted') {
    return {
      kind: 'hosted',
      apiOrigin: classified.apiOrigin,
      expectedClientId: HOSTED_GOOGLE_CLIENT_ID,
      forbiddenClientIds: [],
      allowHostedClientSecret: true,
    };
  }

  if (classified.kind === 'dev_first_party') {
    const devClientId = (runtime.devGoogleClientId ?? '').trim();
    if (!isValidClientId(devClientId)) {
      console.warn(
        '[oauth] CONCORD_DEV_GOOGLE_CLIENT_ID is required for unpackaged dev Google SSO'
      );
      return null;
    }
    if (matchesForbidden([HOSTED_GOOGLE_CLIENT_ID], devClientId)) {
      console.warn('[oauth] hosted Google client ID cannot be reused on a dev origin');
      return null;
    }
    return {
      kind: 'dev_first_party',
      apiOrigin: classified.apiOrigin,
      expectedClientId: devClientId,
      forbiddenClientIds: [HOSTED_GOOGLE_CLIENT_ID],
      // dev_first_party permits only the dev env secret; ipc/sso.ts restricts googleClientSecret() to kind === 'hosted'.
      allowHostedClientSecret: true,
    };
  }

  return {
    kind: 'self_hosted',
    apiOrigin: classified.apiOrigin,
    expectedClientId: null,
    forbiddenClientIds: [HOSTED_GOOGLE_CLIENT_ID],
    allowHostedClientSecret: false,
  };
}

export function validateAppleAuthorizeParams(
  policy: AppleOriginPolicy,
  params: { clientId: string; redirectUri: string }
): boolean {
  if (!isValidClientId(params.clientId)) return false;
  if (matchesForbidden(policy.forbiddenClientIds, params.clientId)) return false;
  if (policy.expectedClientId !== null && params.clientId !== policy.expectedClientId) {
    return false;
  }
  if (params.redirectUri !== policy.expectedRedirectUri) return false;
  if (policy.kind === 'self_hosted' && params.redirectUri === HOSTED_APPLE_BRIDGE_CALLBACK) {
    return false;
  }
  return true;
}

export function validateGoogleAuthorizeParams(
  policy: GoogleOriginPolicy,
  params: { clientId: string }
): boolean {
  if (!isValidClientId(params.clientId)) return false;
  if (matchesForbidden(policy.forbiddenClientIds, params.clientId)) return false;
  if (policy.expectedClientId !== null && params.clientId !== policy.expectedClientId) {
    return false;
  }
  return true;
}

export function allowsHostedGoogleClientSecret(
  apiBase: string,
  runtime: OAuthRuntimePolicy = PACKAGED_OAUTH_POLICY
): boolean {
  return resolveGoogleOAuthPolicy(apiBase, runtime)?.allowHostedClientSecret === true;
}
