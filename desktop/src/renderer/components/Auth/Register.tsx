import React, { useEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod';
import PasswordStrength from './PasswordStrength';
import InfoTooltip from './InfoTooltip';
import LoadingSpinner from './LoadingSpinner';
import { SSOButton } from './SSOButton';
import NegativeCertificationField from './NegativeCertificationField';
import Level2SignupBlock from './Level2SignupBlock';
import { useSSOFlow } from '../../hooks/ui/useSSOFlow';
import { useSSOStore } from '../../stores/auth/ssoStore';
import { isHostedService } from '../../services/system/hostedService';
import { deriveSplitCredential, type AuthText } from '../../utils/crypto/splitCredential';
import {
  fetchCredentialSettings,
  signInName,
  type CredentialSettings,
} from '../../services/auth/credentialSettings';
import { newAccountKey } from '../../services/auth/passwordProof';
import { ensureMachineId, revokeAbortedSession } from '../../services/system/apiClient';
import {
  captureRuntimeServerSelection,
  runtimeServerSelectionIsCurrent,
} from '../../services/system/runtimeServerBase';
import { requireSupportedVersion } from '../../services/system/signInVersionCheck';
import { e2eeService, type E2EESessionKeys } from '../../services/e2ee/e2eeService';
import { errorMessage } from '../../utils/runtime/redactError';
import {
  persistE2EESessionKeys,
  stageRegistrationE2EESessionKeys,
} from '../../utils/crypto/persistE2EESessionKeys';
import { abandonSSOReservation } from '../../services/system/ssoService';
import { ensureAgeJurisdictionPolicyLoaded } from '../../services/system/ageClaim/jurisdictionPolicyService';
import { useJurisdictionGateStore } from '../../stores/auth/jurisdictionGateStore';
import {
  estimateJurisdictionObligation,
  type NegativeCertificationResponse,
} from '../../../shared/age';
import { useAuthStore } from '../../stores/auth/authStore';
import { useUserStore, type UserProfile } from '../../stores/auth/userStore';
import {
  isEmailVerificationGateSatisfied,
  useClientConfigStore,
  useLegalUrls,
  useRegistrationPolicy,
  type EmailPolicy,
} from '../../stores/ui/clientConfigStore';
import { isServerUserId } from '../../../shared/serverUserId';
import type { CredentialOwner } from '../../../main/ipcContract';
import SafeLink from '../Markdown/SafeLink';
import {
  usePendingRegistrationStore,
  type PendingRegistrationResponse,
} from '../../stores/auth/pendingRegistrationStore';
import {
  buildRegistrationRequestBody,
  getRegistrationFieldVisibility,
  validateRegistrationFields,
  type RegistrationFormData,
  type RegistrationFormErrors,
} from './registrationPolicyHelpers';
import './Register.css';
import ConcordWordmark from './ConcordWordmark';

export interface RegisterProps {
  onBack: () => void;
  onSuccess: (data: { pendingId: string; email: string }) => void;
  onDirectSuccess?: (data: { mfaSetupRequired: boolean }) => void;
  onSwitchToLogin: () => void;
}

const DirectRegistrationResponseSchema = z.object({
  pending_verification: z.literal(false),
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  session_id: z.string().optional(),
  mfa_setup_required: z.boolean().optional(),
  user: z.object({
    id: z.string().min(1),
    username: z.string(),
    email_verified: z.boolean().optional(),
    has_email: z.boolean().optional(),
    mfa_setup_required: z.boolean().optional(),
    created_at: z.string().optional(),
  }),
});

async function abortDirectSession(
  issuedSession: Parameters<typeof revokeAbortedSession>[0],
  credentialOwner: CredentialOwner | null,
  message: string
): Promise<never> {
  e2eeService.clearKeys();
  if (credentialOwner !== null) {
    try {
      await globalThis.electron?.clearTokensIfOwner?.(credentialOwner);
    } catch {
      // Server revocation below remains the cleanup backstop.
    }
  }
  await revokeAbortedSession(issuedSession);
  throw new Error(message);
}

async function admitDirectRegistrationSession(params: {
  data: z.infer<typeof DirectRegistrationResponseSchema>;
  emailPolicy: EmailPolicy;
  requestSelection: ReturnType<typeof captureRuntimeServerSelection>;
  /** From this signup's own receipt: another flow can replace the service's keys during an await. */
  sessionKeys: E2EESessionKeys | null;
  onDirectSuccess?: (data: { mfaSetupRequired: boolean }) => void;
}): Promise<boolean> {
  const { data, emailPolicy, requestSelection, sessionKeys, onDirectSuccess } = params;
  const requestApiBase = requestSelection.apiBase;
  const issuedSession = {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    sessionId: data.session_id ?? null,
    apiBase: requestApiBase,
  };
  const emailGateSatisfied = isEmailVerificationGateSatisfied(data.user, emailPolicy);
  if (emailPolicy === 'required' && !emailGateSatisfied) {
    await abortDirectSession(
      issuedSession,
      null,
      'Email verification is required on this server. Please verify your email.'
    );
  }
  if (!runtimeServerSelectionIsCurrent(requestSelection)) {
    await abortDirectSession(
      issuedSession,
      null,
      'Registration interrupted because the server changed. Please try again.'
    );
  }
  let credentialOwner: CredentialOwner | null = null;
  if (globalThis.electron?.storeRefreshToken) {
    const serverUserId = isServerUserId(data.user.id) ? { serverUserId: data.user.id } : {};
    const storedOwner = await globalThis.electron.storeRefreshToken({
      refreshToken: data.refresh_token,
      rememberMe: true,
      apiBase: requestApiBase,
      accessToken: data.access_token,
      ...serverUserId,
    });
    if (typeof storedOwner !== 'number') {
      return await abortDirectSession(
        issuedSession,
        null,
        'Registration failed. Please try again.'
      );
    }
    credentialOwner = storedOwner;
  }
  if (!runtimeServerSelectionIsCurrent(requestSelection)) {
    await abortDirectSession(
      issuedSession,
      credentialOwner,
      'Registration interrupted because the server changed. Please try again.'
    );
  }
  try {
    await persistE2EESessionKeys(sessionKeys, credentialOwner ?? undefined);
  } catch {
    await abortDirectSession(
      issuedSession,
      credentialOwner,
      'Registration failed while saving encryption keys. Please try again.'
    );
  }
  if (!runtimeServerSelectionIsCurrent(requestSelection)) {
    await abortDirectSession(
      issuedSession,
      credentialOwner,
      'Registration interrupted because the server changed. Please try again.'
    );
  }
  const mfaSetupRequired =
    data.mfa_setup_required === true || data.user.mfa_setup_required === true;
  useAuthStore
    .getState()
    .beginAuthLifecycle(data.access_token, data.session_id ?? null, requestApiBase);
  useAuthStore.getState().setEmailVerified(emailGateSatisfied);
  useAuthStore.getState().setMfaSetupRequired(mfaSetupRequired);
  useUserStore.getState().setUser(data.user as UserProfile);
  onDirectSuccess?.({ mfaSetupRequired });
  return true;
}

async function checkSecureStorageForRegistration(): Promise<string | null> {
  if (!globalThis.electron?.checkPermission) return null;
  try {
    const storageStatus = await globalThis.electron.checkPermission('secureStorage');
    if (storageStatus !== 'granted') {
      return 'Secure storage is unavailable. Concord requires keychain / credential manager access to safely store authentication tokens and encryption keys. Please enable it and restart the app.';
    }
    return null;
  } catch {
    return 'Secure storage could not be verified. Please try again, and if the problem persists, restart the app.';
  }
}

async function handleDirectRegistrationResponse(
  data: unknown,
  emailPolicy: EmailPolicy,
  requestSelection: ReturnType<typeof captureRuntimeServerSelection>,
  sessionKeys: E2EESessionKeys | null,
  onDirectSuccess?: (data: { mfaSetupRequired: boolean }) => void
): Promise<void> {
  const directParsed = DirectRegistrationResponseSchema.safeParse(data);
  if (!directParsed.success) {
    e2eeService.clearKeys();
    throw new Error('Server returned an invalid registration response.');
  }
  await admitDirectRegistrationSession({
    data: directParsed.data,
    emailPolicy,
    requestSelection,
    sessionKeys,
    onDirectSuccess,
  });
}

/**
 * The sign-up of this app run that the server still waits to confirm. A user who corrects a
 * mistyped address comes back to a new form, and the settings for the new address do not
 * describe the first sign-up, so its login secret must come from here.
 */
let waitingSignUp: {
  readonly apiBase: string;
  readonly username: string;
  readonly email: string;
  readonly auth: AuthText;
} | null = null;
useAuthStore.subscribe(({ accessToken }) => {
  if (accessToken) waitingSignUp = null;
});

/** Proves to the server that a sign-up which replaces a waiting one comes from the same person. */
async function pendingAuth(
  { username, email, password }: RegistrationFormData,
  settings: CredentialSettings,
  apiBase: string
): Promise<AuthText> {
  if (
    waitingSignUp?.apiBase === apiBase &&
    waitingSignUp.username === username.toLowerCase() &&
    waitingSignUp.email !== email.trim().toLowerCase()
  ) {
    return waitingSignUp.auth;
  }
  return (await deriveSplitCredential(password, settings.descriptor)).auth;
}

type FormErrors = RegistrationFormErrors & { negativeCertification?: string };

function getSSOButtonVisibility(oauthProviders: readonly string[]) {
  const hosted = isHostedService();
  const showGoogleSSO = hosted && oauthProviders.includes('google');
  const showAppleSSO = hosted && oauthProviders.includes('apple');
  const showCVNetSSO =
    !hosted &&
    oauthProviders.includes('cvnet') &&
    typeof globalThis.electron?.sso?.cvnetSignIn === 'function';
  return {
    showGoogleSSO,
    showAppleSSO,
    showCVNetSSO,
    hasDefaultSSO: showGoogleSSO || showAppleSSO || showCVNetSSO,
  };
}

function openCVNetCreateConsent(serviceInviteCode?: string): void {
  useSSOStore.getState().setState({
    phase: 'cvnet_consent',
    intent: 'create',
    ...(serviceInviteCode ? { serviceInviteCode } : {}),
  });
}

const EMPTY_OAUTH_PROVIDERS: string[] = [];

const Register: React.FC<RegisterProps> = ({
  onBack,
  onSuccess,
  onDirectSuccess,
  onSwitchToLogin,
}) => {
  const [formData, setFormData] = useState<RegistrationFormData>({
    email: '',
    username: '',
    password: '',
    confirmPassword: '',
    serviceInviteCode: '',
    ageConfirmed: false,
    termsAccepted: false,
    privacyAccepted: false,
  });

  const [errors, setErrors] = useState<FormErrors>({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [negativeCertification, setNegativeCertification] =
    useState<NegativeCertificationResponse>('unanswered');
  const policy = useJurisdictionGateStore((state) => state.policy);
  const registrationPolicy = useRegistrationPolicy();
  const vis = getRegistrationFieldVisibility(registrationPolicy);
  const agePolicyEnabled = registrationPolicy.agePolicy === 'enabled';
  const { begin: beginSSO } = useSSOFlow();
  const serviceInviteRef = useRef<HTMLInputElement>(null);
  const { termsUrl, privacyPolicyUrl } = useLegalUrls();
  const oauthProviders = useClientConfigStore(
    (state) => state.serverCapabilities?.auth.oauthProviders ?? EMPTY_OAUTH_PROVIDERS
  );
  const { showGoogleSSO, showAppleSSO, showCVNetSSO, hasDefaultSSO } =
    getSSOButtonVisibility(oauthProviders);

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
  const showNegativeCertification =
    agePolicyEnabled &&
    (jurisdiction.requiresNegativeCertification || negativeCertification !== 'unanswered');

  const validateForm = (): boolean => {
    const newErrors: FormErrors = validateRegistrationFields(formData, registrationPolicy);
    if (agePolicyEnabled && jurisdiction.requiresNegativeCertification) {
      newErrors.negativeCertification = 'Please confirm your residency status to continue';
    }
    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrors({});

    if (isLevel2Blocked) {
      setErrors({
        general: 'New account registration is unavailable for your region.',
      });
      return;
    }

    if (!validateForm()) {
      return;
    }

    // Fail-closed safeStorage enforcement (#197): block registration if secure storage is unavailable.
    const storageError = await checkSecureStorageForRegistration();
    if (storageError) {
      setErrors({ general: storageError });
      return;
    }

    setIsSubmitting(true);

    try {
      const requestSelection = captureRuntimeServerSelection();
      await requireSupportedVersion(requestSelection);

      // #2394: claim the pre-credential E2EE staging lane before we generate
      // anything. An SSO attempt the user abandoned leaves a reservation
      // resident in the main process, and the generic staging writer refuses
      // while any reservation exists — which would make the persistE2EESessionKeys
      // call at the bottom of this function a silent no-op and cost this
      // account restart-survival of its keys.
      //
      // AWAITED, and deliberately in the SAME function as that staging call, so
      // the ordering is a language guarantee rather than a scheduling
      // assumption. Do not move this to a mount effect or a route guard: both
      // are unordered against the staging call, and both fire on paths that
      // never reach a submit, which would widen the window in which an SSO
      // flow the user still wants gets released. It sits after validateForm()
      // and after the fail-closed secureStorage gate, so a submit that will
      // abort anyway never releases a reservation. Idempotent on retry.
      await abandonSSOReservation();

      // Generate E2EE keys
      console.debug('Generating E2EE keys...');
      const { emailPolicy } = registrationPolicy;
      const typedEmail = emailPolicy === 'disabled' ? '' : formData.email.trim();
      const settings = await fetchCredentialSettings(
        signInName(typedEmail || formData.username, emailPolicy),
        requestSelection
      );
      const pending_auth = await pendingAuth(formData, settings, requestSelection.apiBase);
      const { credential, descriptorText, wrapped, fields } = await newAccountKey(
        formData.password,
        settings.descriptor.realm,
        1
      );

      console.debug('Keys generated, registering with server...');

      const machineId = await ensureMachineId(requestSelection.apiBase);
      if (!runtimeServerSelectionIsCurrent(requestSelection)) {
        throw new Error('Registration interrupted because the server changed. Please try again.');
      }

      // Register with backend
      const response = await fetch(`${requestSelection.apiBase}/api/v1/auth/register`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(machineId ? { 'X-Machine-Id': machineId } : {}),
        },
        credentials: 'include', // Include cookies for refresh token
        body: JSON.stringify(
          buildRegistrationRequestBody(formData, registrationPolicy, {
            ...fields,
            password: credential.auth,
            pending_auth,
          })
        ),
      });

      const data = (await response.json()) as PendingRegistrationResponse & {
        error?: string;
        pending_verification?: boolean;
      };

      if (!response.ok) {
        throw new Error(data.error ?? 'Registration failed');
      }

      console.debug('Registration successful, pending email verification...');
      waitingSignUp =
        data.pending_verification === false
          ? null
          : {
              apiBase: requestSelection.apiBase,
              username: formData.username.toLowerCase(),
              email: formData.email.trim().toLowerCase(),
              auth: credential.auth,
            };

      // Initialize the E2EE service with the keys we just generated, so the user
      // can use encrypted features (channel creation, messaging) immediately
      // after verifying their email. The registration flow otherwise never calls
      // e2eeService.initialize (only Login.tsx does), leaving
      // e2eeService.isInitialized === false and blocking channel creation with
      // "Setting up secure messaging — try again in a moment". Post-registration
      // the user reaches /app straight from email-verification (no intervening
      // login), so without this they'd be stuck until a manual logout→login.
      //
      // The two failure modes are handled SEPARATELY (per #1278 review):
      //
      //   1. An init failure → clearKeys(). finalizeKeys assigns wrappingKey
      //      before later steps, so a mid-init throw could leave isInitialized
      //      === true on a half-initialized service; rolling back makes it
      //      honestly false. Non-fatal: registration already succeeded
      //      server-side; secure messaging falls back to a manual logout→login.
      let sessionKeys: E2EESessionKeys | null = null;
      try {
        const receipt = await e2eeService.initializeFromDerivedKeys(
          { ...credential, descriptor: descriptorText },
          wrapped
        );
        sessionKeys = receipt?.sessionKeys ?? null;
      } catch (initError) {
        e2eeService.clearKeys();
        console.warn(
          'E2EE init after registration failed; secure messaging will require a manual re-login:',
          errorMessage(initError)
        );
      }

      //   2. Persist E2EE keys for restart-survival. Failure warns only and
      //      NEVER clears the valid in-memory session from (1) (#1278/#1288 —
      //      the warn/never-clear rationale lives in persistE2EESessionKeys).
      //      No-op if (1) failed (getSessionKeys returns null after clearKeys).
      //      #2394: the result was discarded before, which is why the
      //      staging-lane bug was invisible in practice — the #1288 "surface,
      //      don't swallow" contract was honored by the helper and then dropped
      //      here. It is consumed now, but NOT re-warned: the helper already
      //      logs on `false` (persistE2EESessionKeys), and electron.md puts the
      //      warn policy there rather than at each call site. Warn-only is also
      //      the whole policy — registration already succeeded server-side, so
      //      failing it over a recoverable persistence miss would contradict
      //      #1278.
      if (!runtimeServerSelectionIsCurrent(requestSelection)) {
        e2eeService.clearKeys();
        throw new Error('Registration interrupted because the server changed. Please try again.');
      }

      if (data.pending_verification === false) {
        await handleDirectRegistrationResponse(
          data,
          registrationPolicy.emailPolicy,
          requestSelection,
          sessionKeys,
          onDirectSuccess
        );
        return;
      }

      const registrationNonce = await stageRegistrationE2EESessionKeys(
        e2eeService.getSessionKeys()
      );

      if (!runtimeServerSelectionIsCurrent(requestSelection)) {
        e2eeService.clearKeys();
        throw new Error('Registration interrupted because the server changed. Please try again.');
      }

      useJurisdictionGateStore
        .getState()
        .recordSignupObligation(obligationLevel, obligationLevel >= 1);
      usePendingRegistrationStore.getState().setPending(data, {
        apiBase: requestSelection.apiBase,
        registrationNonce,
      });
      onSuccess({ pendingId: data.pending_id, email: data.email });
    } catch (error) {
      console.error('Registration error:', errorMessage(error));
      setErrors({
        general: error instanceof Error ? error.message : 'Registration failed. Please try again.',
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleChange =
    (field: keyof RegistrationFormData) => (e: React.ChangeEvent<HTMLInputElement>) => {
      const value = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
      setFormData((prev) => ({ ...prev, [field]: value }));
      // Clear error for this field when user starts typing
      if (field in errors && errors[field as keyof FormErrors]) {
        setErrors((prev) => ({ ...prev, [field]: undefined }));
      }
      // The mismatch depends on both fields. Left until blur, its line would vanish under the pointer.
      if (field === 'password' && errors.confirmPassword) {
        setErrors((prev) => ({ ...prev, confirmPassword: undefined }));
      }
    };

  // Derived while typing, never on blur: pressing "Create Account" blurs the field, and a line
  // that appears at that moment moves the button away from the pointer and loses the click.
  const passwordsMatch =
    formData.confirmPassword.length > 0 && formData.password === formData.confirmPassword;

  /** Report a mismatch when either password field loses focus */
  const validatePasswordMatch = () => {
    if (formData.confirmPassword.length > 0) {
      setErrors((prev) => ({
        ...prev,
        confirmPassword: passwordsMatch ? undefined : 'Passwords do not match',
      }));
    }
  };

  const handleConfirmPasswordBlur = validatePasswordMatch;
  const handlePasswordBlur = validatePasswordMatch;

  const handleStartSSO = (provider: 'google' | 'apple' | 'cvnet') => {
    if (isLevel2Blocked) return;
    if (agePolicyEnabled && jurisdiction.requiresNegativeCertification) {
      setErrors((prev) => ({
        ...prev,
        negativeCertification: 'Please confirm your residency status to continue',
      }));
      return;
    }
    const serviceInviteCode = vis.showServiceInvite ? formData.serviceInviteCode.trim() : undefined;
    if (serviceInviteCode === '') {
      setErrors((prev) => ({ ...prev, serviceInviteCode: 'Service invite code is required' }));
      serviceInviteRef.current?.focus();
      return;
    }
    useJurisdictionGateStore
      .getState()
      .recordSignupObligation(obligationLevel, obligationLevel >= 1);
    if (provider === 'cvnet') {
      openCVNetCreateConsent(serviceInviteCode);
      return;
    }
    void beginSSO(provider, serviceInviteCode);
  };

  if (isLevel2Blocked) {
    return (
      <div className="register-container">
        <div className="register-content">
          <div className="register-header">
            <ConcordWordmark className="register-logo" />
            <h2 className="register-title">Create Your Account</h2>
          </div>
          <Level2SignupBlock
            gateAction={jurisdiction.gateAction as 'level_2_block' | 'level_2_redirect'}
            verifierUrl={jurisdiction.verifierUrl}
            onBack={onBack}
            onSwitchToLogin={onSwitchToLogin}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="register-container">
      <div className="register-content">
        <div className="register-header">
          <ConcordWordmark className="register-logo" />
          <h2 className="register-title">Create Your Account</h2>
          <p className="register-subtitle">
            Join the Concord Voice network with end-to-end encryption
          </p>
        </div>

        {/* SSO entry point — clicking begins the loopback OAuth flow. New
            users coming from Google or Apple (#271) enter the SSO new-user
            wizard via useSSOStore once Task 21 wires AuthFlow. */}
        {hasDefaultSSO && (
          <div className="register-sso-row">
            {showGoogleSSO && (
              <SSOButton
                provider="google"
                onClick={() => handleStartSSO('google')}
                disabled={isSubmitting}
              />
            )}
            {showAppleSSO && (
              <SSOButton
                provider="apple"
                onClick={() => handleStartSSO('apple')}
                disabled={isSubmitting}
              />
            )}
            {showCVNetSSO && (
              <SSOButton
                provider="cvnet"
                label="Create account with Concord Voice"
                onClick={() => handleStartSSO('cvnet')}
                disabled={isSubmitting}
              />
            )}
          </div>
        )}
        {hasDefaultSSO && (
          <div className="register-divider" role="separator" aria-label={vis.dividerLabel}>
            <span className="register-divider__text">or</span>
          </div>
        )}

        <form className="register-form" onSubmit={handleSubmit}>
          {/* Service Invite Code (self-hosted admission) */}
          {vis.showServiceInvite && (
            <div className="form-group">
              <label htmlFor="register-service-invite" className="form-label">
                Service Invite Code
              </label>
              <input
                id="register-service-invite"
                ref={serviceInviteRef}
                type="text"
                autoComplete="off"
                className={`form-input ${errors.serviceInviteCode ? 'error' : ''}`}
                placeholder="Enter invite code from your server operator"
                value={formData.serviceInviteCode}
                onChange={handleChange('serviceInviteCode')}
                disabled={isSubmitting}
                maxLength={256}
                aria-invalid={!!errors.serviceInviteCode}
                aria-describedby={
                  errors.serviceInviteCode ? 'register-service-invite-error' : undefined
                }
              />
              {errors.serviceInviteCode && (
                <span id="register-service-invite-error" className="form-error">
                  {errors.serviceInviteCode}
                </span>
              )}
            </div>
          )}

          {/* Email */}
          {vis.showEmail && (
            <div className="form-group">
              <label htmlFor="register-email" className="form-label">
                {vis.emailLabel}
              </label>
              <input
                id="register-email"
                type="email"
                className={`form-input ${errors.email ? 'error' : ''}`}
                placeholder="you@example.com"
                value={formData.email}
                onChange={handleChange('email')}
                disabled={isSubmitting}
              />
              {errors.email && <span className="form-error">{errors.email}</span>}
            </div>
          )}

          {/* Username */}
          <div className="form-group">
            <label htmlFor="register-username" className="form-label">
              Username
            </label>
            <input
              id="register-username"
              type="text"
              className={`form-input ${errors.username ? 'error' : ''}`}
              placeholder="your_username"
              value={formData.username}
              onChange={handleChange('username')}
              disabled={isSubmitting}
            />
            {errors.username && <span className="form-error">{errors.username}</span>}
            <span className="form-hint">
              This will be your identity: @{formData.username || 'username'}
            </span>
          </div>

          {/* Password */}
          <div className="form-group">
            <label htmlFor="register-password" className="form-label">
              Password
            </label>
            <input
              id="register-password"
              type="password"
              className={`form-input ${errors.password ? 'error' : ''}`}
              placeholder="Create a strong password"
              value={formData.password}
              onChange={handleChange('password')}
              onBlur={handlePasswordBlur}
              disabled={isSubmitting}
            />
            {errors.password && <span className="form-error">{errors.password}</span>}
            <PasswordStrength password={formData.password} />
          </div>

          {/* Confirm Password */}
          <div className="form-group">
            <label htmlFor="register-confirm-password" className="form-label">
              Confirm Password
            </label>
            <input
              id="register-confirm-password"
              type="password"
              className={`form-input ${errors.confirmPassword ? 'error' : ''} ${passwordsMatch ? 'success' : ''}`}
              placeholder="Confirm your password"
              value={formData.confirmPassword}
              onChange={handleChange('confirmPassword')}
              onBlur={handleConfirmPasswordBlur}
              disabled={isSubmitting}
            />
            {errors.confirmPassword && <span className="form-error">{errors.confirmPassword}</span>}
            {passwordsMatch && <span className="form-success">✓ Passwords match</span>}
          </div>

          {/* E2EE Info Banner */}
          <div className="form-group">
            <div className="info-banner">
              <div className="info-banner-icon">🔒</div>
              <div className="info-banner-content">
                <div className="info-banner-title">
                  End-to-End Encryption Enabled
                  <InfoTooltip
                    content={
                      <div>
                        <strong>What is E2EE?</strong>
                        <p>
                          End-to-End Encryption means your messages are encrypted on your device
                          before being sent. Only you and the recipient can read them.
                        </p>
                        <strong>How it works:</strong>
                        <ul>
                          <li>
                            <strong>User-to-User &amp; Groups:</strong> Always fully encrypted -
                            maximum protection guaranteed
                          </li>
                          <li>
                            <strong>Servers:</strong> Always fully encrypted - complete privacy
                            protection on every server
                          </li>
                          <li>
                            <strong>Your Keys:</strong> Protected by your password - keep it safe!
                          </li>
                        </ul>
                        <strong>Privacy First:</strong> Not even Concord Voice can read your
                        encrypted messages. We can&apos;t reset your password if you forget it.
                      </div>
                    }
                  />
                </div>
                <p className="info-banner-description">
                  Your account uses DEFCON-grade encryption by default. Your messages are encrypted
                  on your device before sending — not even Concord Voice can read them.
                </p>
              </div>
            </div>
          </div>

          {/* Age & Legal Policy Confirmations */}
          {showNegativeCertification && (
            <NegativeCertificationField
              policy={policy}
              value={negativeCertification}
              onChange={(next) => {
                setNegativeCertification(next);
                if (errors.negativeCertification) {
                  setErrors((prev) => ({ ...prev, negativeCertification: undefined }));
                }
              }}
              vpnFlagged={jurisdiction.vpnFlagged}
              disabled={isSubmitting}
              error={errors.negativeCertification}
            />
          )}

          {agePolicyEnabled && jurisdiction.gateAction === 'age_signal_required' && (
            <output className="register-age-notice">
              Your region requires an age check (via Google/Apple sign-in or date-of-birth
              verification right after email confirmation) before completing onboarding.
            </output>
          )}

          {vis.showAgeCheckbox && (
            <div className="form-group">
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={formData.ageConfirmed}
                  onChange={handleChange('ageConfirmed')}
                  disabled={isSubmitting}
                />
                <span className="checkbox-title">I confirm I am at least 16 years old</span>
              </label>
              {errors.ageConfirmed && <span className="form-error">{errors.ageConfirmed}</span>}
            </div>
          )}

          {vis.showTermsCheckbox && (
            <div className="form-group">
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={formData.termsAccepted}
                  onChange={handleChange('termsAccepted')}
                  disabled={isSubmitting}
                />
                <span className="checkbox-title">
                  I accept the <SafeLink href={termsUrl}>Terms of Service</SafeLink>
                </span>
              </label>
              {errors.termsAccepted && <span className="form-error">{errors.termsAccepted}</span>}
            </div>
          )}

          {vis.showPrivacyCheckbox && (
            <div className="form-group">
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={formData.privacyAccepted}
                  onChange={handleChange('privacyAccepted')}
                  disabled={isSubmitting}
                />
                <span className="checkbox-title">
                  I accept the <SafeLink href={privacyPolicyUrl}>Privacy Policy</SafeLink>
                </span>
              </label>
              {errors.privacyAccepted && (
                <span className="form-error">{errors.privacyAccepted}</span>
              )}
            </div>
          )}

          {/* General Error */}
          {errors.general && (
            <div className="form-error-banner">
              <span>{errors.general}</span>
            </div>
          )}

          {/* Submit Button */}
          <button type="submit" className="register-submit-btn" disabled={isSubmitting}>
            {isSubmitting ? (
              <>
                Creating Account...
                <LoadingSpinner size="small" inline />
              </>
            ) : (
              'Create Account'
            )}
          </button>

          {/* Back Button */}
          <button
            type="button"
            className="register-back-btn"
            onClick={onBack}
            disabled={isSubmitting}
          >
            ← Back to Connection Options
          </button>
        </form>

        <div className="register-footer">
          <p className="footer-text">
            Already have an account?{' '}
            <button
              className="switch-to-login-btn"
              onClick={onSwitchToLogin}
              disabled={isSubmitting}
            >
              Sign in
            </button>
          </p>
          {vis.showLegalFooter && (
            <p className="footer-text footer-terms">
              By creating an account, you agree to our Terms of Service and Privacy Policy
            </p>
          )}
        </div>
      </div>
    </div>
  );
};

export default Register;
