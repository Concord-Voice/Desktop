import * as jose from 'jose';
import { constantTimeEquals } from '../ssoFlowShared';
import { CVNetFlowError } from './errors';

export interface CVNetIDTokenClaims {
  sub: string;
  jti: string;
  email?: string;
  email_verified?: boolean;
  nonce: string;
}

const jwksCache = new Map<string, jose.JWTVerifyGetKey>();

function getRemoteJwks(jwksUrl: string): jose.JWTVerifyGetKey {
  const existing = jwksCache.get(jwksUrl);
  if (existing) return existing;
  const created = jose.createRemoteJWKSet(new URL(jwksUrl));
  jwksCache.set(jwksUrl, created);
  return created;
}

/**
 * Local `jose` verification gate for CVNet OIDC ID tokens.
 * Pins `algorithms: ['ES384']`, exact `issuer`, exact `aud` (and `azp`),
 * constant-time `nonce`, non-empty `sub`, and required non-empty `jti`.
 */
export async function verifyCVNetIDToken(opts: {
  idToken: string;
  clientId: string;
  expectedIssuer: string;
  expectedNonce: string;
  jwksUrl: string;
  signal?: AbortSignal;
  jwks?: jose.JWTVerifyGetKey; // test seam
}): Promise<CVNetIDTokenClaims> {
  if (opts.signal?.aborted) throw new CVNetFlowError('sso_cancelled', 'verify');
  if (!opts.clientId || !opts.expectedIssuer || !opts.expectedNonce) {
    throw new CVNetFlowError('cvnet_id_token_invalid', 'verify-args');
  }

  const keySet = opts.jwks ?? getRemoteJwks(opts.jwksUrl);
  let payload: jose.JWTPayload;
  try {
    ({ payload } = await jose.jwtVerify(opts.idToken, keySet, {
      algorithms: ['ES384'],
      issuer: opts.expectedIssuer,
      audience: opts.clientId,
      requiredClaims: ['exp', 'iat'],
    }));
  } catch (err) {
    if (opts.signal?.aborted) throw new CVNetFlowError('sso_cancelled', 'verify');
    if (
      err instanceof jose.errors.JWKSNoMatchingKey ||
      err instanceof jose.errors.JWKSTimeout ||
      err instanceof jose.errors.JWKSInvalid ||
      err instanceof TypeError ||
      (err instanceof jose.errors.JOSEError && err.code === 'ERR_JOSE_GENERIC')
    ) {
      throw new CVNetFlowError('cvnet_verification_unavailable', 'verify');
    }
    throw new CVNetFlowError('cvnet_id_token_invalid', 'verify');
  }

  if (typeof payload.aud !== 'string' || payload.aud !== opts.clientId) {
    throw new CVNetFlowError('cvnet_id_token_invalid', 'verify-aud');
  }
  if (
    payload.azp !== undefined &&
    (typeof payload.azp !== 'string' || payload.azp !== opts.clientId)
  ) {
    throw new CVNetFlowError('cvnet_id_token_invalid', 'verify-azp');
  }
  if (typeof payload.nonce !== 'string' || !constantTimeEquals(payload.nonce, opts.expectedNonce)) {
    throw new CVNetFlowError('cvnet_id_token_invalid', 'verify-nonce');
  }
  if (typeof payload.sub !== 'string' || payload.sub.length === 0) {
    throw new CVNetFlowError('cvnet_id_token_invalid', 'verify-sub');
  }
  if (typeof payload.jti !== 'string' || payload.jti.length === 0) {
    throw new CVNetFlowError('cvnet_id_token_invalid', 'verify-jti');
  }

  return {
    sub: payload.sub,
    jti: payload.jti,
    email: typeof payload.email === 'string' ? payload.email : undefined,
    email_verified: payload.email_verified === true,
    nonce: payload.nonce,
  };
}
