/**
 * SSOPassphraseSetup — post-OAuth wizard for first-time SSO users (#270, Task 17).
 *
 * Reached when the SSO sign-in returns `register_required`. This
 * component collects the user's chosen username + passphrase, generates an
 * RSA-4096 keypair, derives the split credential (ADR-0051) from the passphrase,
 * wraps the private key with AES-256-GCM, and submits the login secret and the
 * wrapped key material, never the passphrase, to
 * `POST /api/v1/auth/sso/{provider}/complete-registration`.
 *
 * The user-facing copy uses the word **"passphrase"** (not "password") to
 * nudge the vault-unlock mental model: this string protects the encrypted
 * private key, distinct from the SSO identity provider's authentication.
 *
 * Crypto composition uses the same `newAccountKey` that password-based
 * registration uses (see `Register.tsx`) — SSO and email registration produce identical
 * E2EE key material; only the auth path differs.
 *
 * Defensive render: returns null when ssoStore phase !== 'register_required'
 * so this component is safe to mount unconditionally inside an AuthFlow that
 * hasn't yet routed to it (Task 21 wires AuthFlow).
 */

import React, { useEffect, useMemo, useState } from 'react';
import PasswordStrength from './PasswordStrength';
import LoadingSpinner from './LoadingSpinner';
import NegativeCertificationField from './NegativeCertificationField';
import Level2SignupBlock from './Level2SignupBlock';
import { useSSOStore } from '../../stores/auth/ssoStore';
import { useAuthStore } from '../../stores/auth/authStore';
import { useE2EEStore } from '../../stores/auth/e2eeStore';
import { useJurisdictionGateStore } from '../../stores/auth/jurisdictionGateStore';
import { ensureAgeJurisdictionPolicyLoaded } from '../../services/system/ageClaim/jurisdictionPolicyService';
import {
  estimateJurisdictionObligation,
  type NegativeCertificationResponse,
} from '../../../shared/age';
import {
  abandonSSOReservation,
  completeSSORegistration,
  SSOServiceError,
} from '../../services/system/ssoService';
import { revokeAbortedSession, type AbortedSessionRef } from '../../services/system/apiClient';
import {
  captureRuntimeServerSelection,
  runtimeServerSelectionIsCurrent,
} from '../../services/system/runtimeServerBase';
import { requireSupportedVersion } from '../../services/system/signInVersionCheck';
import { VersionCheckError } from '../../utils/runtime/clientVersion';
import { isHostedService } from '../../services/system/hostedService';
import { useSSOFlow } from '../../hooks/ui/useSSOFlow';
import {
  SignInStoppedError,
  fetchCredentialSettings,
  signInName,
} from '../../services/auth/credentialSettings';
import { rememberAccount } from '../../services/auth/credentialSession';
import {
  newAccountKey,
  passwordProblem,
  type NewAccountKey,
} from '../../services/auth/passwordProof';
import { e2eeService, type E2EEInitializationReceipt } from '../../services/e2ee/e2eeService';
import { E2EEInitTeardownError } from '../../services/e2ee/e2eeErrors';
import { errorMessage } from '../../utils/runtime/redactError';
import { persistE2EESessionKeys } from '../../utils/crypto/persistE2EESessionKeys';
import type { CredentialOwner } from '../../../main/ipcContract';
import { useLegalUrls, useRegistrationPolicy } from '../../stores/ui/clientConfigStore';
import SafeLink from '../Markdown/SafeLink';
import './SSOPassphraseSetup.css';

interface CompleteRegistrationErrorBody {
  error_code?: string;
  error?: string;
  detail?: string;
}

/**
 * Map a server error response to a friendly inline message. Specifically
 * handles 409 conflict cases (username/email already taken) so users see
 * actionable copy instead of a generic "registration failed."
 */
function mapServerErrorToMessage(
  status: number,
  body: CompleteRegistrationErrorBody,
  providerName: string
): string {
  if (status === 409) {
    switch (body.error_code) {
      case 'username_taken':
        return 'This username is already taken. Try another.';
      case 'email_taken':
        return 'An account with this email already exists. Try linking instead.';
      default:
        return body.detail ?? body.error ?? 'Registration conflict. Please try again.';
    }
  }
  if (status === 400) {
    if (body.error_code === 'invalid_username' || body.error_code === 'invalid_password') {
      return body.detail ?? 'The username or passphrase is invalid.';
    }
  }
  if (status === 401 && body.error_code === 'sso_token_invalid') {
    // The short-lived sso_token expired (or was otherwise consumed) before the
    // user finished this screen. Actionable copy + a re-initiate affordance
    // (see the component) replace the old generic dead-end (#2045). Provider-aware
    // so an Apple registrant is not told to "sign in with Google."
    return `Your sign-in session expired. Please sign in with ${providerName} again.`;
  }
  return body.error ?? body.detail ?? 'Registration failed. Please try again.';
}

/**
 * Apply the inline error state for a failed SSO registration submit and settle
 * `submitting`. Split out of `handleSubmit` so it stays under the S3776
 * cognitive-complexity threshold; the caller has already run its
 * `requestIsCurrent()` guard, so this only maps the error to user-facing copy.
 */
const PROVIDER_DISPLAY_NAMES: Record<'google' | 'apple' | 'cvnet', string> = {
  google: 'Google',
  apple: 'Apple',
  cvnet: 'Concord Voice',
};

interface ApplySSORegistrationErrorParams {
  err: unknown;
  keyMaterialPrepared: boolean;
  provider: 'google' | 'apple' | 'cvnet';
  providerName: string;
  serviceInviteCode: string | undefined;
  setError: (message: string) => void;
  setTokenExpired: (expired: boolean) => void;
  setSubmitting: (submitting: boolean) => void;
}

function applySSORegistrationError(params: ApplySSORegistrationErrorParams): void {
  const {
    err,
    keyMaterialPrepared,
    provider,
    providerName,
    serviceInviteCode,
    setError,
    setTokenExpired,
    setSubmitting,
  } = params;
  if (err instanceof SSOServiceError) {
    const body = (err.body ?? {}) as CompleteRegistrationErrorBody;
    if (err.status === 403 && body.error_code === 'service_invite_invalid') {
      if (provider === 'cvnet') {
        useSSOStore.getState().setState({
          phase: 'cvnet_consent',
          intent: 'create',
          serviceInviteCode,
          error: 'service_invite_invalid',
        });
        return;
      }
      // The sign-up cannot continue without another code, and this form has no field for it.
      useSSOStore.getState().setState({ phase: 'error', message: 'service_invite_invalid' });
      return;
    }
    setError(mapServerErrorToMessage(err.status, body, providerName));
    if (err.status === 401 && body.error_code === 'sso_token_invalid') {
      setTokenExpired(true);
    }
  } else if (err instanceof VersionCheckError || err instanceof SignInStoppedError) {
    setError(err.message);
  } else if (keyMaterialPrepared) {
    // Registration failed after key material was successfully prepared.
    setError('Registration failed. Please try again.');
  } else {
    // Key generation/export threw before the registration was sent.
    setError('Could not prepare encryption keys. Please try again.');
  }
  setSubmitting(false);
}

interface SSOPassphraseSetupActionsProps {
  tokenExpired: boolean;
  submitting: boolean;
  valid: boolean;
  providerName: string;
  onCancel: () => void;
  onRetryProvider: () => void;
}

function SSOPassphraseSetupActions({
  tokenExpired,
  submitting,
  valid,
  providerName,
  onCancel,
  onRetryProvider,
}: Readonly<SSOPassphraseSetupActionsProps>) {
  return (
    <div className="sso-passphrase-setup__actions">
      <button
        type="button"
        className="sso-passphrase-setup__cancel"
        onClick={onCancel}
        disabled={submitting}
      >
        {tokenExpired ? 'Back to sign in' : 'Cancel'}
      </button>
      {tokenExpired ? (
        <button type="button" className="sso-passphrase-setup__submit" onClick={onRetryProvider}>
          Sign in with {providerName} again
        </button>
      ) : (
        <button
          type="submit"
          className="sso-passphrase-setup__submit"
          disabled={!valid || submitting}
        >
          {submitting ? (
            <>
              Creating account…
              <LoadingSpinner size="small" inline />
            </>
          ) : (
            'Create account'
          )}
        </button>
      )}
    </div>
  );
}

const SSOPassphraseSetup: React.FC = () => {
  const state = useSSOStore((s) => s.state);
  const setSSOState = useSSOStore((s) => s.setState);
  // begin(provider) re-mints a fresh sso_token via the full OAuth round-trip —
  // the recovery path when the current token has expired (#2045).
  const { begin } = useSSOFlow();

  const [username, setUsername] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [confirm, setConfirm] = useState('');
  const [ageConfirmed, setAgeConfirmed] = useState(false);
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [privacyAccepted, setPrivacyAccepted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tokenExpired, setTokenExpired] = useState(false);
  const [negativeCertification, setNegativeCertification] =
    useState<NegativeCertificationResponse>('unanswered');
  const policy = useJurisdictionGateStore((s) => s.policy);
  const { termsUrl, privacyPolicyUrl } = useLegalUrls();
  const { emailPolicy, agePolicy } = useRegistrationPolicy();
  const agePolicyEnabled = agePolicy === 'enabled';

  useEffect(() => {
    if (agePolicyEnabled) {
      void ensureAgeJurisdictionPolicyLoaded();
    }
  }, [agePolicyEnabled]);

  const jurisdiction = useMemo(
    () => estimateJurisdictionObligation({ policy, negativeCertification }),
    [policy, negativeCertification]
  );
  // A server with the age policy off refuses every age claim, so never gate on one.
  const obligationLevel = agePolicyEnabled ? jurisdiction.obligationLevel : 0;
  const isLevel2Blocked =
    agePolicyEnabled &&
    (jurisdiction.gateAction === 'level_2_block' || jurisdiction.gateAction === 'level_2_redirect');
  const needsNegativeCertification = agePolicyEnabled && jurisdiction.requiresNegativeCertification;
  const showNegativeCertification =
    agePolicyEnabled &&
    (jurisdiction.requiresNegativeCertification || negativeCertification !== 'unanswered');

  // Defensive: only render in the register_required phase. Routing into this
  // component happens in AuthFlow (Task 21); a wrong-state render would imply
  // a bug, but null-render is the safest fallback.
  if (state.phase !== 'register_required') {
    return null;
  }

  if (isLevel2Blocked) {
    return (
      <div className="sso-passphrase-setup">
        <div className="sso-passphrase-setup__form">
          <Level2SignupBlock
            gateAction={jurisdiction.gateAction as 'level_2_block' | 'level_2_redirect'}
            verifierUrl={jurisdiction.verifierUrl}
            onBack={() => setSSOState({ phase: 'idle' })}
          />
        </div>
      </div>
    );
  }

  // Display name for the expiry copy + re-initiate button + intro line.
  const providerName = PROVIDER_DISPLAY_NAMES[state.provider];

  const passphraseWeakness = passwordProblem(passphrase);
  const matches = passphrase === confirm && passphrase.length > 0;
  const usernameValid = username.length >= 3;
  const valid =
    !isLevel2Blocked &&
    !needsNegativeCertification &&
    passphraseWeakness === null &&
    matches &&
    usernameValid &&
    (ageConfirmed || !agePolicyEnabled) &&
    termsAccepted &&
    privacyAccepted;

  const handleSubmit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!valid || submitting || isLevel2Blocked) {
      return;
    }
    useJurisdictionGateStore
      .getState()
      .recordSignupObligation(obligationLevel, obligationLevel >= 1);
    const requestSelection = captureRuntimeServerSelection();
    const requestAuthGeneration = useAuthStore.getState().authGeneration;
    const requestIsCurrent = () =>
      runtimeServerSelectionIsCurrent(requestSelection) &&
      useAuthStore.getState().authGeneration === requestAuthGeneration;
    setSubmitting(true);
    setError(null);
    setTokenExpired(false);

    let teardownEpoch = e2eeService.captureTeardownEpoch();
    let keyMaterialPrepared = false;
    let issuedSession: AbortedSessionRef | null = null;
    let credentialOwner: CredentialOwner | null = null;
    let needsSSOUnlock = false;
    let admittedGeneration: number | null = null;
    let flowInitializationReceipt: E2EEInitializationReceipt | null = null;

    const clearFlowSessionKeys = () => {
      e2eeService.clearKeysIfInitializationCurrent(flowInitializationReceipt);
    };
    const cleanupIssuedSession = async () => {
      clearFlowSessionKeys();
      const auth = useAuthStore.getState();
      if (admittedGeneration !== null && auth.authGeneration === admittedGeneration) {
        auth.clearAccessToken();
      }
      if (credentialOwner !== null) {
        const e2ee = useE2EEStore.getState();
        if (e2ee.ssoCredentialOwner === credentialOwner) {
          e2ee.setNeedsSSOUnlock(false);
        }
        try {
          await globalThis.electron?.clearTokensIfOwner?.(credentialOwner);
        } catch {
          // Explicit server revocation below is the cleanup backstop.
        }
      }
      if (issuedSession) await revokeAbortedSession(issuedSession);
    };
    const staleAttemptCleanup = (): Promise<void> | null =>
      requestIsCurrent() ? null : cleanupIssuedSession();
    const showInterrupted = () => {
      const auth = useAuthStore.getState();
      if (
        runtimeServerSelectionIsCurrent(requestSelection) &&
        auth.authGeneration === requestAuthGeneration &&
        auth.accessToken === null
      ) {
        setError('Your session ended during setup. Please sign in again to continue.');
        setTokenExpired(true);
        setSubmitting(false);
        // The account exists now and its invite is used, so the next start is a sign-in.
        setSSOState({ ...state, serviceInviteCode: undefined });
      }
    };
    // Init E2EE, persist keys, and admit the session — the tail of the happy
    // path. Kept as its own closure (measured separately for cognitive
    // complexity) so `handleSubmit` stays under the S3776 threshold. It closes
    // over the same mutable flow state and cleanup helpers, so every
    // stale-attempt / receipt-ordering (CWE-212) and admission fence is
    // preserved exactly; an early `return` here simply ends the tail (nothing
    // follows its call), matching the original inline control flow.
    const finalizeAdmission = async (
      { credential, descriptorText, wrapped }: NewAccountKey,
      result: Awaited<ReturnType<typeof completeSSORegistration>>
    ): Promise<void> => {
      let staleCleanup: Promise<void> | null;
      try {
        // #2423: initialize() returns THIS invocation's commit receipt (null if
        // its guard declined the commit), captured BEFORE the stale-attempt
        // cleanup below. Otherwise a request that goes stale in the microtask
        // window between the synchronous key commit and this check would run
        // cleanupIssuedSession() -> clearFlowSessionKeys() against a still-null
        // receipt, leaving the just-committed keyset resident (CWE-212). The
        // returned receipt is null when no keyset committed, and
        // clearKeysIfInitializationCurrent is identity+attempt-guarded, so it can
        // never erase a successor's keys.
        flowInitializationReceipt = await e2eeService.initializeFromDerivedKeys(
          { ...credential, descriptor: descriptorText },
          wrapped,
          { signal: new AbortController().signal, isCurrent: requestIsCurrent },
          teardownEpoch
        );
        staleCleanup = staleAttemptCleanup();
        if (staleCleanup) {
          await staleCleanup;
          return;
        }
      } catch (initError) {
        if (initError instanceof E2EEInitTeardownError || !requestIsCurrent()) {
          await cleanupIssuedSession();
          showInterrupted();
          return;
        }
        e2eeService.clearKeys();
        teardownEpoch = e2eeService.captureTeardownEpoch();
        needsSSOUnlock = true;
        console.warn(
          'E2EE init after SSO passphrase setup failed; gating admission on SSO eager unlock:',
          errorMessage(initError)
        );
      }

      await persistE2EESessionKeys(
        flowInitializationReceipt?.sessionKeys ?? null,
        result.credentialOwner
      );
      staleCleanup = staleAttemptCleanup();
      if (staleCleanup) {
        await staleCleanup;
        return;
      }
      if (e2eeService.wasTornDownSince(teardownEpoch)) {
        await cleanupIssuedSession();
        showInterrupted();
        return;
      }

      if (needsSSOUnlock) {
        useE2EEStore.getState().setNeedsSSOUnlock(true, result.credentialOwner);
      }
      admittedGeneration = useAuthStore
        .getState()
        .beginAuthLifecycleIfCurrent(requestAuthGeneration, result.accessToken, result.sessionId);
      if (admittedGeneration === null) {
        await cleanupIssuedSession();
        return;
      }
      if (
        runtimeServerSelectionIsCurrent(requestSelection) &&
        useAuthStore.getState().authGeneration === admittedGeneration
      ) {
        useAuthStore.getState().setSignupMfaPromptPending?.(true);
        useAuthStore.getState().setCommunityEntryPending(isHostedService());
        setSSOState({ phase: 'idle' });
        if (flowInitializationReceipt) {
          const names = [state.email, username].filter(Boolean);
          void rememberAccount(names, flowInitializationReceipt.sessionKeys, requestSelection);
        }
      } else {
        await cleanupIssuedSession();
      }
    };

    try {
      await requireSupportedVersion(requestSelection);
      const settings = await fetchCredentialSettings(
        signInName(state.email || username, emailPolicy),
        requestSelection
      );
      const keys = await newAccountKey(passphrase, settings.descriptor.realm, 1);
      keyMaterialPrepared = true;
      let staleCleanup = staleAttemptCleanup();
      if (staleCleanup) {
        await staleCleanup;
        return;
      }

      const result = await completeSSORegistration(
        {
          provider: state.provider,
          ssoToken: state.ssoToken,
          username,
          auth: keys.credential.auth,
          credentialDescriptor: keys.descriptorText,
          wrappedPrivateKey: keys.wrapped,
          keyDerivationSalt: keys.fields.key_derivation_salt,
          publicKey: keys.fields.public_key,
          termsAccepted,
          privacyAccepted,
          ...(state.provider === 'cvnet' && agePolicyEnabled && ageConfirmed
            ? { ageAcknowledged: true }
            : {}),
        },
        requestSelection
      );
      issuedSession = {
        accessToken: result.accessToken,
        sessionId: result.sessionId,
        apiBase: requestSelection.apiBase,
      };
      credentialOwner = result.credentialOwner;
      staleCleanup = staleAttemptCleanup();
      if (staleCleanup) {
        await staleCleanup;
        return;
      }

      await finalizeAdmission(keys, result);
    } catch (err) {
      const mayReport = requestIsCurrent();
      await cleanupIssuedSession();
      if (!mayReport || !requestIsCurrent()) return;
      applySSORegistrationError({
        err,
        keyMaterialPrepared,
        provider: state.provider,
        providerName,
        serviceInviteCode: state.serviceInviteCode,
        setError,
        setTokenExpired,
        setSubmitting,
      });
    }
  };

  const handleCancel = () => {
    // Desktop#62: offer an explicit exit from passphrase setup without reloading.
    // Release the orphaned main-process reservation so a later password sign-in
    // or registration is not blocked.
    void abandonSSOReservation();
    setSSOState({ phase: 'idle' });
  };

  const handleRetryProvider = () => {
    if (state.provider === 'cvnet') {
      setSSOState({
        phase: 'cvnet_consent',
        intent: 'create',
        serviceInviteCode: state.serviceInviteCode,
      });
      return;
    }
    void begin(state.provider, state.serviceInviteCode);
  };

  const firstName = state.name?.split(' ')[0];
  const hasEmail = Boolean(state.email);

  return (
    <div className="sso-passphrase-setup">
      <form onSubmit={handleSubmit} className="sso-passphrase-setup__form" noValidate>
        <h2 className="sso-passphrase-setup__title">
          {firstName ? `Welcome to Concord, ${firstName}` : 'Welcome to Concord'}
        </h2>
        <p className="sso-passphrase-setup__intro">
          {hasEmail ? (
            <>
              Signing in as <strong>{state.email}</strong>.{' '}
            </>
          ) : null}
          Create a passphrase to protect your encrypted messages — even we can&apos;t read them
          without it. You can still sign in with {providerName} anytime.
        </p>

        <div className="sso-passphrase-setup__field">
          <label htmlFor="sso-username" className="sso-passphrase-setup__label">
            Username
          </label>
          <input
            id="sso-username"
            type="text"
            className="sso-passphrase-setup__input"
            value={username}
            onChange={(ev) => setUsername(ev.target.value)}
            autoComplete="username"
            disabled={submitting}
            placeholder="your_username"
          />
          <span className="sso-passphrase-setup__hint">
            This will be your identity: @{username || 'username'}
          </span>
        </div>

        <div className="sso-passphrase-setup__field">
          <label htmlFor="sso-passphrase" className="sso-passphrase-setup__label">
            Passphrase
          </label>
          <input
            id="sso-passphrase"
            type="password"
            className="sso-passphrase-setup__input"
            value={passphrase}
            onChange={(ev) => setPassphrase(ev.target.value)}
            autoComplete="new-password"
            aria-describedby={passphraseWeakness ? 'sso-passphrase-weakness' : undefined}
            disabled={submitting}
            placeholder="At least 12 characters"
          />
          <PasswordStrength password={passphrase} />
          {passphrase && passphraseWeakness && (
            <span id="sso-passphrase-weakness" className="sso-passphrase-setup__field-error">
              {passphraseWeakness}
            </span>
          )}
        </div>

        <div className="sso-passphrase-setup__field">
          <label htmlFor="sso-confirm-passphrase" className="sso-passphrase-setup__label">
            Confirm passphrase
          </label>
          <input
            id="sso-confirm-passphrase"
            type="password"
            className="sso-passphrase-setup__input"
            value={confirm}
            onChange={(ev) => setConfirm(ev.target.value)}
            autoComplete="new-password"
            disabled={submitting}
            placeholder="Re-enter your passphrase"
          />
          {confirm.length > 0 && matches && (
            <span className="sso-passphrase-setup__success">✓ Passphrases match</span>
          )}
          {confirm.length > 0 && !matches && (
            <span className="sso-passphrase-setup__field-error">Passphrases do not match</span>
          )}
        </div>

        <div className="sso-passphrase-setup__field">
          {showNegativeCertification && (
            <NegativeCertificationField
              policy={policy}
              value={negativeCertification}
              onChange={setNegativeCertification}
              vpnFlagged={jurisdiction.vpnFlagged}
              disabled={submitting}
            />
          )}
          {agePolicyEnabled && (
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={ageConfirmed}
                onChange={(ev) => setAgeConfirmed(ev.target.checked)}
                disabled={submitting}
              />
              <span className="checkbox-title">I confirm I am at least 16 years old</span>
            </label>
          )}
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={termsAccepted}
              onChange={(ev) => setTermsAccepted(ev.target.checked)}
              disabled={submitting}
            />
            <span className="checkbox-title">
              I accept the <SafeLink href={termsUrl}>Terms of Service</SafeLink>
            </span>
          </label>
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={privacyAccepted}
              onChange={(ev) => setPrivacyAccepted(ev.target.checked)}
              disabled={submitting}
            />
            <span className="checkbox-title">
              I accept the <SafeLink href={privacyPolicyUrl}>Privacy Policy</SafeLink>
            </span>
          </label>
        </div>

        {error && (
          <div className="sso-passphrase-setup__error" role="alert">
            {error}
          </div>
        )}

        <SSOPassphraseSetupActions
          tokenExpired={tokenExpired}
          submitting={submitting}
          valid={valid}
          providerName={providerName}
          onCancel={handleCancel}
          onRetryProvider={handleRetryProvider}
        />
      </form>
    </div>
  );
};

export default SSOPassphraseSetup;
