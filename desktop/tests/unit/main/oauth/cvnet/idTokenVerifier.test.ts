// @vitest-environment node
import * as jose from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { verifyCVNetIDToken } from '@/main/oauth/cvnet/idTokenVerifier';

const ISSUER = 'https://api.concordvoice.chat/api/v1/oidc';
const CLIENT_ID = 'cvnet-rp-1';
const NONCE = 'nonce-123456';
const JWKS_URL = `${ISSUER}/jwks`;

let esPrivateKey: CryptoKey;
let localJwks: jose.JWTVerifyGetKey;
let rsPrivateKey: CryptoKey;
let rsJwks: jose.JWTVerifyGetKey;

beforeAll(async () => {
  const esPair = await jose.generateKeyPair('ES384');
  esPrivateKey = esPair.privateKey;
  const esJwk = await jose.exportJWK(esPair.publicKey);
  esJwk.kid = 'es-key-1';
  esJwk.alg = 'ES384';
  esJwk.use = 'sig';
  localJwks = jose.createLocalJWKSet({ keys: [esJwk] });

  const rsPair = await jose.generateKeyPair('RS256');
  rsPrivateKey = rsPair.privateKey;
  const rsJwk = await jose.exportJWK(rsPair.publicKey);
  rsJwk.kid = 'rs-key-1';
  rsJwk.alg = 'RS256';
  rsJwk.use = 'sig';
  rsJwks = jose.createLocalJWKSet({ keys: [rsJwk] });
});

async function signES384(
  claims: Record<string, unknown>,
  options: { expiresIn?: string | number; issuer?: string; audience?: string | string[] } = {}
): Promise<string> {
  let builder = new jose.SignJWT(claims)
    .setProtectedHeader({ alg: 'ES384', kid: 'es-key-1' })
    .setIssuer(options.issuer ?? ISSUER)
    .setAudience(options.audience ?? CLIENT_ID)
    .setIssuedAt();
  if (options.expiresIn !== undefined) {
    builder = builder.setExpirationTime(options.expiresIn);
  } else {
    builder = builder.setExpirationTime('5m');
  }
  return builder.sign(esPrivateKey);
}

describe('verifyCVNetIDToken', () => {
  it('accepts a valid ES384 ID token with matching iss, aud, azp, nonce, sub, and jti', async () => {
    const token = await signES384({
      sub: 'user-sub-1',
      jti: 'jti-unique-1',
      nonce: NONCE,
      azp: CLIENT_ID,
      email: 'alice@example.org',
      email_verified: true,
    });

    const claims = await verifyCVNetIDToken({
      idToken: token,
      clientId: CLIENT_ID,
      expectedIssuer: ISSUER,
      expectedNonce: NONCE,
      jwksUrl: JWKS_URL,
      jwks: localJwks,
    });

    expect(claims).toEqual({
      sub: 'user-sub-1',
      jti: 'jti-unique-1',
      email: 'alice@example.org',
      email_verified: true,
      nonce: NONCE,
    });
  });

  it('rejects RS256-signed tokens', async () => {
    const token = await new jose.SignJWT({ sub: 'u1', jti: 'j1', nonce: NONCE })
      .setProtectedHeader({ alg: 'RS256', kid: 'rs-key-1' })
      .setIssuer(ISSUER)
      .setAudience(CLIENT_ID)
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(rsPrivateKey);

    await expect(
      verifyCVNetIDToken({
        idToken: token,
        clientId: CLIENT_ID,
        expectedIssuer: ISSUER,
        expectedNonce: NONCE,
        jwksUrl: JWKS_URL,
        jwks: rsJwks,
      })
    ).rejects.toMatchObject({ code: 'cvnet_id_token_invalid' });
  });

  it('rejects wrong issuer, audience, azp, nonce, missing sub/jti, and expired token', async () => {
    const wrongIss = await signES384(
      { sub: 'u1', jti: 'j1', nonce: NONCE },
      { issuer: 'https://evil.example/oidc' }
    );
    const wrongAud = await signES384(
      { sub: 'u1', jti: 'j1', nonce: NONCE },
      { audience: 'other-client' }
    );
    const wrongAzp = await signES384({ sub: 'u1', jti: 'j1', nonce: NONCE, azp: 'other-client' });
    const wrongNonce = await signES384({ sub: 'u1', jti: 'j1', nonce: 'wrong-nonce' });
    const missingSub = await signES384({ jti: 'j1', nonce: NONCE });
    const missingJti = await signES384({ sub: 'u1', nonce: NONCE });
    const expired = await signES384(
      { sub: 'u1', jti: 'j1', nonce: NONCE },
      { expiresIn: Math.floor(Date.now() / 1000) - 60 }
    );
    const missingExp = await new jose.SignJWT({ sub: 'u1', jti: 'j1', nonce: NONCE })
      .setProtectedHeader({ alg: 'ES384', kid: 'es-key-1' })
      .setIssuer(ISSUER)
      .setAudience(CLIENT_ID)
      .setIssuedAt()
      .sign(esPrivateKey);
    const missingIat = await new jose.SignJWT({ sub: 'u1', jti: 'j1', nonce: NONCE })
      .setProtectedHeader({ alg: 'ES384', kid: 'es-key-1' })
      .setIssuer(ISSUER)
      .setAudience(CLIENT_ID)
      .setExpirationTime('5m')
      .sign(esPrivateKey);

    for (const token of [
      wrongIss,
      wrongAud,
      wrongAzp,
      wrongNonce,
      missingSub,
      missingJti,
      expired,
      missingExp,
      missingIat,
    ]) {
      await expect(
        verifyCVNetIDToken({
          idToken: token,
          clientId: CLIENT_ID,
          expectedIssuer: ISSUER,
          expectedNonce: NONCE,
          jwksUrl: JWKS_URL,
          jwks: localJwks,
        })
      ).rejects.toMatchObject({ code: 'cvnet_id_token_invalid' });
    }
  });

  it('maps JWKS lookup failures to cvnet_verification_unavailable and abort to sso_cancelled', async () => {
    const token = await signES384({ sub: 'u1', jti: 'j1', nonce: NONCE });
    const timeoutJwks: jose.JWTVerifyGetKey = () => {
      throw new jose.errors.JWKSTimeout();
    };
    await expect(
      verifyCVNetIDToken({
        idToken: token,
        clientId: CLIENT_ID,
        expectedIssuer: ISSUER,
        expectedNonce: NONCE,
        jwksUrl: JWKS_URL,
        jwks: timeoutJwks,
      })
    ).rejects.toMatchObject({ code: 'cvnet_verification_unavailable' });

    const invalidJwks: jose.JWTVerifyGetKey = () => {
      throw new jose.errors.JWKSInvalid('malformed jwks');
    };
    await expect(
      verifyCVNetIDToken({
        idToken: token,
        clientId: CLIENT_ID,
        expectedIssuer: ISSUER,
        expectedNonce: NONCE,
        jwksUrl: JWKS_URL,
        jwks: invalidJwks,
      })
    ).rejects.toMatchObject({ code: 'cvnet_verification_unavailable' });

    const ac = new AbortController();
    ac.abort();
    await expect(
      verifyCVNetIDToken({
        idToken: token,
        clientId: CLIENT_ID,
        expectedIssuer: ISSUER,
        expectedNonce: NONCE,
        jwksUrl: JWKS_URL,
        jwks: localJwks,
        signal: ac.signal,
      })
    ).rejects.toMatchObject({ code: 'sso_cancelled' });
  });
});
