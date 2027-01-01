// Shared SSO sign-in result + error-code union for client-driven OAuth flows
// (Apple #974, Google #975). Provider-specific error codes coexist; the
// discriminated-union SHAPE is identical across providers because the server
// `/session` endpoint returns the same response variants for every provider.
//
// Renamed from AppleSignInResult (#975 §Design): appleSso.ts re-exports these
// under the legacy names during migration.

import type { CredentialOwner } from '../main/ipcContract';
import type { PhoneMfaOffer } from './phoneMfaOffer';

export type AgeAssuranceProvider = 'apple' | 'google';

export type SSOProvider = 'google' | 'apple' | 'cvnet';
export type LinkableSSOProvider = 'google' | 'apple';
export type CVNetSSOIntent = 'sign_in' | 'create';

export interface CVNetSSOSignInOptions {
  intent: CVNetSSOIntent;
  serviceInviteCode?: string;
}

/**
 * Derived, renderer-safe SSO age assurance (Desktop#50). Contains zero raw
 * provider tokens, zero numeric age bounds, and zero raw OIDC `sub`.
 */
export interface PendingSSOAgeAssurance {
  readonly provider: AgeAssuranceProvider;
  readonly validAge: boolean;
  readonly nsfwAuth: boolean;
  readonly assuredDate: string; // UTC YYYY-MM-DD
  readonly subHash: string; // 64 lowercase hex SHA-256
  readonly parentalSupervision?: boolean;
}

/** Optional metadata attached to PUT /api/v1/age/claim for SSO-assured claims (Self-Hosted#61 seam). */
export interface AgeClaimAssuranceMetadata {
  readonly provider: AgeAssuranceProvider;
  readonly assuredDate: string;
  readonly subHash: string;
  readonly parentalSupervision?: boolean;
}

export type SSOSignInErrorCode =
  | 'sso_initiate_failed'
  | 'sso_cancelled'
  | `oauth_provider_error:${string}`
  | 'sso_state_expired'
  | 'sso_rate_limited'
  | 'sso_session_rejected'
  // Invite-only servers
  | 'service_invite_required'
  | 'service_invite_invalid'
  // Apple-specific (#974)
  | 'apple_exchange_rejected'
  | 'apple_unavailable'
  | 'apple_verification_unavailable'
  | 'apple_id_token_invalid'
  // Google-specific (#975)
  | 'google_exchange_rejected'
  | 'google_unavailable'
  | 'google_verification_unavailable'
  | 'google_id_token_invalid'
  // CVNet OIDC self-hosted SSO (Desktop#90)
  | 'cvnet_exchange_rejected'
  | 'cvnet_unavailable'
  | 'cvnet_verification_unavailable'
  | 'cvnet_id_token_invalid'
  | 'cvnet_sso_disabled'
  | 'oauth_email_unverified'
  | 'account_disabled';

export type SSOSignInResult =
  | {
      kind: 'tokens';
      accessToken: string;
      sessionId: string;
      credentialOwner: CredentialOwner;
      existingAccountFallback?: true;
    }
  | {
      kind: 'mfa_challenge';
      mfaChallengeToken: string;
      methods: string[];
      recoveryOnlyMethods?: string[];
      webauthnOptions?: unknown;
      /** The server's advisory `default_method`: the factor used most recently. */
      defaultMethod?: string;
      /** Parsed account-specific phone routes and mask; absent when the optional wire field is invalid. */
      phoneMfa?: PhoneMfaOffer;
      // #2424: the SSO CredentialOwner reserved at sign-in is preserved across the
      // MFA challenge and returned as opaque challenge context. The renderer must
      // pass it back to sso:completeMFA so main can conditionally store the MFA
      // credential under that exact owner — the raw refresh token never returns
      // to the renderer.
      credentialOwner: CredentialOwner;
      existingAccountFallback?: true;
    }
  | { kind: 'sso_token'; branch: 'new_user'; ssoToken: string; email: string; name?: string }
  | { kind: 'sso_token'; branch: 'account_link'; ssoToken: string; maskedEmail: string }
  | { kind: 'error'; code: SSOSignInErrorCode };

export interface SSOCompleteRegistrationPayload {
  provider: SSOProvider;
  ssoToken: string;
  username: string;
  /** The login secret of the split credential (ADR-0051), never the passphrase. */
  auth: string;
  credentialDescriptor: string;
  wrappedPrivateKey: string;
  keyDerivationSalt: string;
  publicKey: string;
  termsAccepted: boolean;
  privacyAccepted: boolean;
  /** Forwarded as `age_acknowledged: true` when self-hosted AGE_POLICY=enabled. */
  ageAcknowledged?: boolean;
}

export interface SSOCompleteLinkPayload {
  provider: LinkableSSOProvider;
  ssoToken: string;
  /** The login secret of the split credential (ADR-0051), never the password. */
  auth: string;
}

/**
 * #2424: the SSO MFA proof the renderer routes to the `sso:completeMFA` main
 * handler. Main re-validates the reserved owner, submits the proof to
 * `/api/v1/auth/mfa/verify`, and conditionally stores the resulting credential
 * under that owner — no refresh token crosses back to the renderer. `code` is
 * the TOTP/backup value; `assertion` is the WebAuthn assertion collected by the
 * renderer's ceremony, through main's security-key window on the bundled origins.
 */
export interface SSOCompleteMFAPayload {
  provider: SSOProvider;
  mfaChallengeToken: string;
  credentialOwner: CredentialOwner;
  method: string;
  code?: string;
  assertion?: unknown;
}

export interface SSOCompletionErrorBody {
  error_code?: string;
  /** The account has no split credential yet: only a password sign-in can upgrade it. */
  credential_upgrade_required?: true;
  error?: string;
  detail?: string;
  attempts_remaining?: number;
  retry_after_seconds?: number;
}

/** Renderer-safe result: refresh credentials remain exclusively in main. */
export type SSOCompletionResult =
  | {
      kind: 'tokens';
      accessToken: string;
      sessionId: string;
      credentialOwner: CredentialOwner;
      existingAccountFallback?: true;
    }
  | {
      kind: 'mfa_challenge';
      mfaChallengeToken: string;
      methods: string[];
      recoveryOnlyMethods?: string[];
      webauthnOptions?: unknown;
      defaultMethod?: string;
      /** Parsed account-specific phone routes and mask; absent when the optional wire field is invalid. */
      phoneMfa?: PhoneMfaOffer;
      credentialOwner: CredentialOwner;
    }
  | {
      kind: 'error';
      status: number;
      code: string;
      body?: SSOCompletionErrorBody;
    };
