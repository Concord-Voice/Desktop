// @vitest-environment node
/**
 * Unit tests for main-process OAuth origin-to-audience policy.
 */
import { describe, expect, it, vi } from 'vitest';

import {
  HOSTED_API_ORIGIN,
  HOSTED_APPLE_BRIDGE_CALLBACK,
  HOSTED_APPLE_CLIENT_ID,
  HOSTED_GOOGLE_CLIENT_ID,
  PACKAGED_OAUTH_POLICY,
  allowsHostedGoogleClientSecret,
  classifyOAuthOrigin,
  resolveAppleOAuthPolicy,
  resolveGoogleOAuthPolicy,
  validateAppleAuthorizeParams,
  validateGoogleAuthorizeParams,
  type OAuthRuntimePolicy,
} from '@/main/oauth/hostedOAuthPolicy';

const DEV_ORIGIN = 'http://localhost:8080';
const DEV_APPLE_CLIENT_ID = 'dev.concordvoice.signin';
const DEV_GOOGLE_CLIENT_ID = 'dev-client.apps.googleusercontent.com';
const DEV_APPLE_CALLBACK = 'https://dev.concordvoice.chat/auth/sso/apple/callback';
const SELF_HOSTED_ORIGIN = 'https://voice.example';

describe('hosted OAuth policy constants', () => {
  it('exports the expected hosted OAuth identifiers and callback', () => {
    expect(HOSTED_API_ORIGIN).toBe('https://api.concordvoice.chat');
    expect(HOSTED_APPLE_CLIENT_ID).toBe('chat.concordvoice.signin');
    expect(HOSTED_GOOGLE_CLIENT_ID).toBe(
      '378150529055-vug1qh2v85t74d5b7gfg0pv69oqmgqmb.apps.googleusercontent.com'
    );
    expect(HOSTED_APPLE_BRIDGE_CALLBACK).toBe(
      'https://api.concordvoice.chat/auth/sso/apple/callback'
    );
    expect(PACKAGED_OAUTH_POLICY).toEqual({ isPackaged: true });
    expect(Object.isFrozen(PACKAGED_OAUTH_POLICY)).toBe(true);
  });
});

describe('classifyOAuthOrigin', () => {
  it('classifies packaged hosted origin and canonicalizes case and default port', () => {
    expect(classifyOAuthOrigin(HOSTED_API_ORIGIN)).toEqual({
      kind: 'hosted',
      apiOrigin: HOSTED_API_ORIGIN,
    });
    expect(classifyOAuthOrigin('HTTPS://API.CONCORDVOICE.CHAT:443/')).toEqual({
      kind: 'hosted',
      apiOrigin: HOSTED_API_ORIGIN,
    });
  });

  it('classifies packaged self-hosted origin', () => {
    expect(classifyOAuthOrigin(SELF_HOSTED_ORIGIN)).toEqual({
      kind: 'self_hosted',
      apiOrigin: SELF_HOSTED_ORIGIN,
    });
    expect(classifyOAuthOrigin('HTTPS://VOICE.EXAMPLE:443/')).toEqual({
      kind: 'self_hosted',
      apiOrigin: SELF_HOSTED_ORIGIN,
    });
  });

  it('classifies unpackaged dev_first_party origin when configured', () => {
    const runtime: OAuthRuntimePolicy = {
      isPackaged: false,
      devFirstPartyOrigin: DEV_ORIGIN,
    };
    expect(classifyOAuthOrigin(DEV_ORIGIN, runtime)).toEqual({
      kind: 'dev_first_party',
      apiOrigin: DEV_ORIGIN,
    });
    expect(classifyOAuthOrigin('HTTP://LOCALHOST:8080/', runtime)).toEqual({
      kind: 'dev_first_party',
      apiOrigin: DEV_ORIGIN,
    });
  });

  it('keeps HOSTED_API_ORIGIN classified as hosted even in unpackaged builds', () => {
    const runtime: OAuthRuntimePolicy = {
      isPackaged: false,
      devFirstPartyOrigin: HOSTED_API_ORIGIN,
      devAppleClientId: DEV_APPLE_CLIENT_ID,
      devGoogleClientId: DEV_GOOGLE_CLIENT_ID,
      devAppleRedirectUri: DEV_APPLE_CALLBACK,
    };
    expect(classifyOAuthOrigin(HOSTED_API_ORIGIN, runtime)).toEqual({
      kind: 'hosted',
      apiOrigin: HOSTED_API_ORIGIN,
    });
  });

  it('classifies unpackaged self-hosted origin as self_hosted', () => {
    const runtime: OAuthRuntimePolicy = {
      isPackaged: false,
      devFirstPartyOrigin: DEV_ORIGIN,
      devAppleClientId: DEV_APPLE_CLIENT_ID,
      devGoogleClientId: DEV_GOOGLE_CLIENT_ID,
    };
    expect(classifyOAuthOrigin(SELF_HOSTED_ORIGIN, runtime)).toEqual({
      kind: 'self_hosted',
      apiOrigin: SELF_HOSTED_ORIGIN,
    });
  });

  it('ignores all dev overrides in packaged builds', () => {
    const runtime: OAuthRuntimePolicy = {
      isPackaged: true,
      devFirstPartyOrigin: DEV_ORIGIN,
      devAppleClientId: DEV_APPLE_CLIENT_ID,
      devGoogleClientId: DEV_GOOGLE_CLIENT_ID,
      devAppleRedirectUri: DEV_APPLE_CALLBACK,
    };
    expect(classifyOAuthOrigin(DEV_ORIGIN, runtime)).toEqual({
      kind: 'self_hosted',
      apiOrigin: DEV_ORIGIN,
    });
  });

  it.each([
    '',
    'not a url',
    'javascript:alert(1)',
    'https://user:pass@voice.example',
    'https://voice.example/x',
    'https://voice.example?a=1',
    'https://voice.example#f',
    'https://169.254.169.254',
    'http://voice.example',
  ])('returns null for invalid or disallowed apiBase: %j', (apiBase) => {
    expect(classifyOAuthOrigin(apiBase)).toBeNull();
  });

  it.each(['http://localhost:8080', 'http://127.0.0.1:8080', 'http://[::1]:8080'])(
    'permits loopback HTTP origin %s as self_hosted when packaged',
    (apiBase) => {
      const classified = classifyOAuthOrigin(apiBase);
      expect(classified).not.toBeNull();
      expect(classified?.kind).toBe('self_hosted');
    }
  );
});

describe('resolveAppleOAuthPolicy and resolveGoogleOAuthPolicy', () => {
  it('resolves packaged hosted policy with exact hosted client IDs and callback', () => {
    expect(resolveAppleOAuthPolicy(HOSTED_API_ORIGIN)).toEqual({
      kind: 'hosted',
      apiOrigin: HOSTED_API_ORIGIN,
      expectedClientId: HOSTED_APPLE_CLIENT_ID,
      forbiddenClientIds: [],
      expectedRedirectUri: HOSTED_APPLE_BRIDGE_CALLBACK,
    });
    expect(resolveGoogleOAuthPolicy(HOSTED_API_ORIGIN)).toEqual({
      kind: 'hosted',
      apiOrigin: HOSTED_API_ORIGIN,
      expectedClientId: HOSTED_GOOGLE_CLIENT_ID,
      forbiddenClientIds: [],
      allowHostedClientSecret: true,
    });
  });

  it('resolves packaged self_hosted policy forbidding hosted audiences and disallowing hosted secret', () => {
    expect(resolveAppleOAuthPolicy(SELF_HOSTED_ORIGIN)).toEqual({
      kind: 'self_hosted',
      apiOrigin: SELF_HOSTED_ORIGIN,
      expectedClientId: null,
      forbiddenClientIds: [HOSTED_APPLE_CLIENT_ID],
      expectedRedirectUri: `${SELF_HOSTED_ORIGIN}/auth/sso/apple/callback`,
    });
    expect(resolveGoogleOAuthPolicy(SELF_HOSTED_ORIGIN)).toEqual({
      kind: 'self_hosted',
      apiOrigin: SELF_HOSTED_ORIGIN,
      expectedClientId: null,
      forbiddenClientIds: [HOSTED_GOOGLE_CLIENT_ID],
      allowHostedClientSecret: false,
    });
  });

  it('fails closed for unpackaged dev_first_party when dev client IDs are unset', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const runtime: OAuthRuntimePolicy = {
        isPackaged: false,
        devFirstPartyOrigin: DEV_ORIGIN,
      };
      expect(resolveAppleOAuthPolicy(DEV_ORIGIN, runtime)).toBeNull();
      expect(resolveGoogleOAuthPolicy(DEV_ORIGIN, runtime)).toBeNull();
    } finally {
      warn.mockRestore();
    }
  });

  it('resolves unpackaged dev_first_party policy when dev client IDs are set', () => {
    const runtime: OAuthRuntimePolicy = {
      isPackaged: false,
      devFirstPartyOrigin: DEV_ORIGIN,
      devAppleClientId: DEV_APPLE_CLIENT_ID,
      devGoogleClientId: DEV_GOOGLE_CLIENT_ID,
    };
    expect(resolveAppleOAuthPolicy(DEV_ORIGIN, runtime)).toEqual({
      kind: 'dev_first_party',
      apiOrigin: DEV_ORIGIN,
      expectedClientId: DEV_APPLE_CLIENT_ID,
      forbiddenClientIds: [HOSTED_APPLE_CLIENT_ID],
      expectedRedirectUri: `${DEV_ORIGIN}/auth/sso/apple/callback`,
    });
    expect(resolveGoogleOAuthPolicy(DEV_ORIGIN, runtime)).toEqual({
      kind: 'dev_first_party',
      apiOrigin: DEV_ORIGIN,
      expectedClientId: DEV_GOOGLE_CLIENT_ID,
      forbiddenClientIds: [HOSTED_GOOGLE_CLIENT_ID],
      allowHostedClientSecret: true,
    });
  });

  it('rejects hosted client IDs configured for unpackaged dev_first_party', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const runtime: OAuthRuntimePolicy = {
        isPackaged: false,
        devFirstPartyOrigin: DEV_ORIGIN,
        devAppleClientId: HOSTED_APPLE_CLIENT_ID.toUpperCase(),
        devGoogleClientId: HOSTED_GOOGLE_CLIENT_ID.toUpperCase(),
      };
      expect(resolveAppleOAuthPolicy(DEV_ORIGIN, runtime)).toBeNull();
      expect(resolveGoogleOAuthPolicy(DEV_ORIGIN, runtime)).toBeNull();
    } finally {
      warn.mockRestore();
    }
  });

  it('ignores dev overrides for unpackaged hosted and self_hosted origins', () => {
    const runtime: OAuthRuntimePolicy = {
      isPackaged: false,
      devFirstPartyOrigin: DEV_ORIGIN,
      devAppleClientId: DEV_APPLE_CLIENT_ID,
      devGoogleClientId: DEV_GOOGLE_CLIENT_ID,
      devAppleRedirectUri: DEV_APPLE_CALLBACK,
    };
    expect(resolveAppleOAuthPolicy(HOSTED_API_ORIGIN, runtime)).toEqual({
      kind: 'hosted',
      apiOrigin: HOSTED_API_ORIGIN,
      expectedClientId: HOSTED_APPLE_CLIENT_ID,
      forbiddenClientIds: [],
      expectedRedirectUri: HOSTED_APPLE_BRIDGE_CALLBACK,
    });
    expect(resolveGoogleOAuthPolicy(HOSTED_API_ORIGIN, runtime)).toEqual({
      kind: 'hosted',
      apiOrigin: HOSTED_API_ORIGIN,
      expectedClientId: HOSTED_GOOGLE_CLIENT_ID,
      forbiddenClientIds: [],
      allowHostedClientSecret: true,
    });
    expect(resolveAppleOAuthPolicy(SELF_HOSTED_ORIGIN, runtime)).toEqual({
      kind: 'self_hosted',
      apiOrigin: SELF_HOSTED_ORIGIN,
      expectedClientId: null,
      forbiddenClientIds: [HOSTED_APPLE_CLIENT_ID],
      expectedRedirectUri: `${SELF_HOSTED_ORIGIN}/auth/sso/apple/callback`,
    });
    expect(resolveGoogleOAuthPolicy(SELF_HOSTED_ORIGIN, runtime)).toEqual({
      kind: 'self_hosted',
      apiOrigin: SELF_HOSTED_ORIGIN,
      expectedClientId: null,
      forbiddenClientIds: [HOSTED_GOOGLE_CLIENT_ID],
      allowHostedClientSecret: false,
    });
  });

  it('ignores dev overrides completely in packaged builds', () => {
    const runtime: OAuthRuntimePolicy = {
      isPackaged: true,
      devFirstPartyOrigin: SELF_HOSTED_ORIGIN,
      devAppleClientId: DEV_APPLE_CLIENT_ID,
      devGoogleClientId: DEV_GOOGLE_CLIENT_ID,
      devAppleRedirectUri: DEV_APPLE_CALLBACK,
    };
    expect(resolveAppleOAuthPolicy(SELF_HOSTED_ORIGIN, runtime)).toEqual({
      kind: 'self_hosted',
      apiOrigin: SELF_HOSTED_ORIGIN,
      expectedClientId: null,
      forbiddenClientIds: [HOSTED_APPLE_CLIENT_ID],
      expectedRedirectUri: `${SELF_HOSTED_ORIGIN}/auth/sso/apple/callback`,
    });
    expect(resolveGoogleOAuthPolicy(SELF_HOSTED_ORIGIN, runtime)).toEqual({
      kind: 'self_hosted',
      apiOrigin: SELF_HOSTED_ORIGIN,
      expectedClientId: null,
      forbiddenClientIds: [HOSTED_GOOGLE_CLIENT_ID],
      allowHostedClientSecret: false,
    });
  });

  it.each(['http://localhost:8080', 'http://127.0.0.1:8080', 'http://[::1]:8080'])(
    'permits loopback HTTP %s for Google self_hosted (without hosted secret) and rejects it for Apple self_hosted',
    (apiBase) => {
      expect(resolveAppleOAuthPolicy(apiBase)).toBeNull();
      const google = resolveGoogleOAuthPolicy(apiBase);
      expect(google).not.toBeNull();
      expect(google?.kind).toBe('self_hosted');
      expect(google?.allowHostedClientSecret).toBe(false);
      expect(google?.forbiddenClientIds).toEqual([HOSTED_GOOGLE_CLIENT_ID]);
    }
  );

  it('accepts a valid HTTPS CONCORD_DEV_APPLE_BRIDGE_CALLBACK override', () => {
    const runtime: OAuthRuntimePolicy = {
      isPackaged: false,
      devFirstPartyOrigin: DEV_ORIGIN,
      devAppleClientId: DEV_APPLE_CLIENT_ID,
      devAppleRedirectUri: DEV_APPLE_CALLBACK,
    };
    expect(resolveAppleOAuthPolicy(DEV_ORIGIN, runtime)?.expectedRedirectUri).toBe(
      DEV_APPLE_CALLBACK
    );
  });

  it.each([
    HOSTED_APPLE_BRIDGE_CALLBACK,
    'http://localhost:8080/auth/sso/apple/callback',
    'https://user:pass@dev.concordvoice.chat/auth/sso/apple/callback',
    'https://dev.concordvoice.chat/auth/sso/apple/callback?x=1',
    'https://dev.concordvoice.chat/auth/sso/apple/callback#frag',
    'not-a-url',
  ])('rejects invalid CONCORD_DEV_APPLE_BRIDGE_CALLBACK: %s', (devAppleRedirectUri) => {
    const runtime: OAuthRuntimePolicy = {
      isPackaged: false,
      devFirstPartyOrigin: DEV_ORIGIN,
      devAppleClientId: DEV_APPLE_CLIENT_ID,
      devAppleRedirectUri,
    };
    expect(resolveAppleOAuthPolicy(DEV_ORIGIN, runtime)).toBeNull();
  });

  it.each([
    '',
    'not a url',
    'javascript:alert(1)',
    'https://169.254.169.254',
    'http://voice.example',
  ])('returns null from both policy resolvers for invalid apiBase: %j', (apiBase) => {
    expect(resolveAppleOAuthPolicy(apiBase)).toBeNull();
    expect(resolveGoogleOAuthPolicy(apiBase)).toBeNull();
  });
});

describe('validateAppleAuthorizeParams and validateGoogleAuthorizeParams', () => {
  const hostedApple = resolveAppleOAuthPolicy(HOSTED_API_ORIGIN)!;
  const selfHostedApple = resolveAppleOAuthPolicy(SELF_HOSTED_ORIGIN)!;
  const hostedGoogle = resolveGoogleOAuthPolicy(HOSTED_API_ORIGIN)!;
  const selfHostedGoogle = resolveGoogleOAuthPolicy(SELF_HOSTED_ORIGIN)!;

  it.each([
    ['empty', ''],
    ['leading whitespace', ' client-id'],
    ['trailing whitespace', 'client-id '],
    ['NUL control char', 'client\x00id'],
    ['newline control char', 'client\nid'],
    ['DEL control char', 'client\x7fid'],
    ['length > 256', 'a'.repeat(257)],
  ])('rejects malformed client_id (%s)', (_label, clientId) => {
    expect(
      validateAppleAuthorizeParams(selfHostedApple, {
        clientId,
        redirectUri: selfHostedApple.expectedRedirectUri,
      })
    ).toBe(false);
    expect(validateGoogleAuthorizeParams(selfHostedGoogle, { clientId })).toBe(false);
  });

  it('accepts a valid 256-character client_id for self-hosted origins', () => {
    const maxLenId = 'a'.repeat(256);
    expect(
      validateAppleAuthorizeParams(selfHostedApple, {
        clientId: maxLenId,
        redirectUri: selfHostedApple.expectedRedirectUri,
      })
    ).toBe(true);
    expect(validateGoogleAuthorizeParams(selfHostedGoogle, { clientId: maxLenId })).toBe(true);
  });

  it('enforces exact case-sensitive allowlist on hosted origins', () => {
    expect(
      validateAppleAuthorizeParams(hostedApple, {
        clientId: HOSTED_APPLE_CLIENT_ID,
        redirectUri: HOSTED_APPLE_BRIDGE_CALLBACK,
      })
    ).toBe(true);
    expect(
      validateAppleAuthorizeParams(hostedApple, {
        clientId: HOSTED_APPLE_CLIENT_ID.toUpperCase(),
        redirectUri: HOSTED_APPLE_BRIDGE_CALLBACK,
      })
    ).toBe(false);

    expect(validateGoogleAuthorizeParams(hostedGoogle, { clientId: HOSTED_GOOGLE_CLIENT_ID })).toBe(
      true
    );
    expect(
      validateGoogleAuthorizeParams(hostedGoogle, {
        clientId: HOSTED_GOOGLE_CLIENT_ID.toUpperCase(),
      })
    ).toBe(false);
  });

  it('enforces case-insensitive denylist on self-hosted origins', () => {
    expect(
      validateAppleAuthorizeParams(selfHostedApple, {
        clientId: HOSTED_APPLE_CLIENT_ID,
        redirectUri: selfHostedApple.expectedRedirectUri,
      })
    ).toBe(false);
    expect(
      validateAppleAuthorizeParams(selfHostedApple, {
        clientId: HOSTED_APPLE_CLIENT_ID.toUpperCase(),
        redirectUri: selfHostedApple.expectedRedirectUri,
      })
    ).toBe(false);
    expect(
      validateAppleAuthorizeParams(selfHostedApple, {
        clientId: ` ${HOSTED_APPLE_CLIENT_ID.toUpperCase()} `,
        redirectUri: selfHostedApple.expectedRedirectUri,
      })
    ).toBe(false);

    expect(
      validateGoogleAuthorizeParams(selfHostedGoogle, { clientId: HOSTED_GOOGLE_CLIENT_ID })
    ).toBe(false);
    expect(
      validateGoogleAuthorizeParams(selfHostedGoogle, {
        clientId: HOSTED_GOOGLE_CLIENT_ID.toUpperCase(),
      })
    ).toBe(false);
  });

  it('rejects mismatched or hosted redirect_uri for self-hosted Apple flows', () => {
    expect(
      validateAppleAuthorizeParams(selfHostedApple, {
        clientId: 'example.voice.signin',
        redirectUri: HOSTED_APPLE_BRIDGE_CALLBACK,
      })
    ).toBe(false);
    expect(
      validateAppleAuthorizeParams(selfHostedApple, {
        clientId: 'example.voice.signin',
        redirectUri: 'https://other.example/auth/sso/apple/callback',
      })
    ).toBe(false);
  });
});

describe('allowsHostedGoogleClientSecret', () => {
  it('returns true only for hosted and configured unpackaged dev_first_party origins', () => {
    const devRuntime: OAuthRuntimePolicy = {
      isPackaged: false,
      devFirstPartyOrigin: DEV_ORIGIN,
      devGoogleClientId: DEV_GOOGLE_CLIENT_ID,
    };
    expect(allowsHostedGoogleClientSecret(HOSTED_API_ORIGIN)).toBe(true);
    expect(allowsHostedGoogleClientSecret(HOSTED_API_ORIGIN, devRuntime)).toBe(true);
    expect(allowsHostedGoogleClientSecret(DEV_ORIGIN, devRuntime)).toBe(true);
  });

  it('returns false for self_hosted, unconfigured dev_first_party, and invalid origins', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      expect(allowsHostedGoogleClientSecret(SELF_HOSTED_ORIGIN)).toBe(false);
      expect(allowsHostedGoogleClientSecret(DEV_ORIGIN)).toBe(false);
      expect(
        allowsHostedGoogleClientSecret(DEV_ORIGIN, {
          isPackaged: false,
          devFirstPartyOrigin: DEV_ORIGIN,
        })
      ).toBe(false);
      expect(allowsHostedGoogleClientSecret('')).toBe(false);
      expect(allowsHostedGoogleClientSecret('https://169.254.169.254')).toBe(false);
      expect(allowsHostedGoogleClientSecret('http://voice.example')).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });
});
