/**
 * Policy & initiate-response validation for self-hosted CVNet OIDC SSO
 * (Desktop#90, Self-Hosted#117).
 *
 * Pure Node module (zero Electron imports) so unit tests run directly under
 * `@vitest-environment node`.
 *
 * Enforces both trust boundaries:
 *   1. Relying party (RP) MUST be classified as `'self_hosted'` — CVNet SaaS
 *      and `dev_first_party` can never act as their own relying party.
 *   2. OpenID Provider (OP) endpoints (`issuer`, `token_endpoint`, `jwks_uri`,
 *      `authorization_endpoint`) are pinned to Concord's own origin — a
 *      self-hosted RP can never redirect OP traffic to an attacker host.
 */
import type { CVNetSSOIntent } from '../../../shared/sso';
import {
  HOSTED_API_ORIGIN,
  classifyOAuthOrigin,
  type OAuthRuntimePolicy,
} from '../hostedOAuthPolicy';
import { parseProviderAuthUrl } from '../providerAuthUrl';

export const HOSTED_CVNET_OP_API_ORIGIN = HOSTED_API_ORIGIN;
export const HOSTED_CVNET_AUTHORIZE_ORIGIN = 'https://app.concordvoice.chat';
export const CVNET_OIDC_ISSUER_PATH = '/api/v1/oidc';
export const CVNET_OIDC_AUTHORIZE_PATH = '/oidc/authorize';

const MAX_CLIENT_ID_LENGTH = 256;
const MAX_STATE_NONCE_LENGTH = 512;
const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f]/;
const ALLOWED_SCOPES = new Set(['openid', 'email']);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export interface CVNetOAuthRuntimePolicy extends OAuthRuntimePolicy {
  /** Dev-only OP authorize origin (ignored when `isPackaged !== false`). */
  readonly devCvnetAuthorizeOrigin?: string;
}

export interface CVNetOriginPolicy {
  /** Canonical self-hosted relying-party API origin. */
  readonly apiOrigin: string;
  /** Pinned CVNet OP issuer URL (`<opApiOrigin>/api/v1/oidc`). */
  readonly opIssuer: string;
  /** Pinned CVNet OP token endpoint (`<opApiOrigin>/api/v1/oidc/token`). */
  readonly tokenEndpoint: string;
  /** Pinned CVNet OP JWKS URL (`<opApiOrigin>/api/v1/oidc/jwks`). */
  readonly jwksUrl: string;
  /** Pinned CVNet OP authorization endpoint (`<opAuthorizeOrigin>/oidc/authorize`). */
  readonly authorizeEndpoint: string;
  /** True only when `runtime.isPackaged === false`. */
  readonly allowInsecureDevAuthorize: boolean;
}

export interface CVNetInitiateResponse {
  auth_url: string;
  state: string;
  nonce: string;
  intent: string;
  issuer: string;
  token_endpoint: string;
  client_id: string;
  scope: string;
}

function canonicalOrigin(raw: string, allowInsecureLoopback: boolean): string | null {
  try {
    const parsed = new URL(raw);
    const isLoopbackHttp =
      allowInsecureLoopback &&
      parsed.protocol === 'http:' &&
      LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
    if (parsed.protocol !== 'https:' && !isLoopbackHttp) {
      return null;
    }
    if (parsed.origin === 'null' || parsed.username || parsed.password) return null;
    if (parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function isValidOpaqueToken(value: string, maxLength: number): boolean {
  return (
    value.length > 0 &&
    value.length <= maxLength &&
    value === value.trim() &&
    !CONTROL_CHAR_PATTERN.test(value)
  );
}

function isValidClientId(value: string): boolean {
  return isValidOpaqueToken(value, MAX_CLIENT_ID_LENGTH);
}

function isAllowedScopeString(scope: string): boolean {
  const tokens = scope.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0 || !tokens.includes('openid')) return false;
  return tokens.every((tok) => ALLOWED_SCOPES.has(tok));
}

export function resolveCVNetOAuthPolicy(
  apiBase: string,
  runtime: CVNetOAuthRuntimePolicy = { isPackaged: true }
): CVNetOriginPolicy | null {
  const classified = classifyOAuthOrigin(apiBase, runtime);
  if (classified?.kind !== 'self_hosted') {
    return null;
  }

  const isDev = runtime.isPackaged === false;
  const opApiOrigin =
    isDev && runtime.devFirstPartyOrigin
      ? (canonicalOrigin(runtime.devFirstPartyOrigin, true) ?? null)
      : HOSTED_CVNET_OP_API_ORIGIN;
  if (!opApiOrigin) return null;

  const opAuthorizeOrigin =
    isDev && runtime.devCvnetAuthorizeOrigin
      ? (canonicalOrigin(runtime.devCvnetAuthorizeOrigin, true) ?? null)
      : HOSTED_CVNET_AUTHORIZE_ORIGIN;
  if (!opAuthorizeOrigin) return null;

  const opIssuer = `${opApiOrigin}${CVNET_OIDC_ISSUER_PATH}`;
  return {
    apiOrigin: classified.apiOrigin,
    opIssuer,
    tokenEndpoint: `${opIssuer}/token`,
    jwksUrl: `${opIssuer}/jwks`,
    authorizeEndpoint: `${opAuthorizeOrigin}${CVNET_OIDC_AUTHORIZE_PATH}`,
    allowInsecureDevAuthorize: isDev,
  };
}

/**
 * Validates the self-hosted RP's `/initiate` response against the pinned OP
 * endpoints and the client-generated PKCE/loopback parameters.
 */
export function validateCVNetInitiateResponse(
  init: CVNetInitiateResponse,
  policy: CVNetOriginPolicy,
  expected: {
    intent: CVNetSSOIntent;
    redirectUri: string;
    codeChallenge: string;
  }
): { clientId: string; authUrl: string } | null {
  if (init.intent !== expected.intent) return null;
  if (init.issuer !== policy.opIssuer) return null;
  if (init.token_endpoint !== policy.tokenEndpoint) return null;
  if (!isValidClientId(init.client_id)) return null;
  if (
    !isValidOpaqueToken(init.state, MAX_STATE_NONCE_LENGTH) ||
    !isValidOpaqueToken(init.nonce, MAX_STATE_NONCE_LENGTH)
  ) {
    return null;
  }
  if (!isAllowedScopeString(init.scope)) return null;

  const parsed = parseProviderAuthUrl(init.auth_url, policy.authorizeEndpoint);
  if (!parsed) return null;

  const sp = parsed.searchParams;
  if (sp.get('response_type') !== 'code') return null;
  if (sp.get('client_id') !== init.client_id) return null;
  if (sp.get('redirect_uri') !== expected.redirectUri) return null;
  if (sp.get('code_challenge') !== expected.codeChallenge) return null;
  if (sp.get('code_challenge_method') !== 'S256') return null;
  if (sp.get('state') !== init.state) return null;
  if (sp.get('nonce') !== init.nonce) return null;
  if (sp.get('scope') !== init.scope) return null;

  return { clientId: init.client_id, authUrl: parsed.toString() };
}
