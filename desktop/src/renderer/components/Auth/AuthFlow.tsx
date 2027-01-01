import { Suspense, lazy, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { ConnectionMode } from '../../types/auth';
import { useAuthStore } from '../../stores/auth/authStore';
import { useUserStore, UserProfile } from '../../stores/auth/userStore';
import { usePendingRegistrationStore } from '../../stores/auth/pendingRegistrationStore';
import { useSSOStore } from '../../stores/auth/ssoStore';
import { useJurisdictionGateStore } from '../../stores/auth/jurisdictionGateStore';
import { useAgeStatusStore } from '../../stores/auth/ageStatusStore';
import { clientConfigService } from '../../services/system/clientConfigService';
import {
  isEmailVerificationGateSatisfied,
  selectEffectiveRegistrationPolicy,
  useClientConfigStore,
} from '../../stores/ui/clientConfigStore';
import { bootConnection } from '../../services/system/bootConnection';
import { isEmailGateUndecided } from '../../services/system/hostedService';
import {
  getApiBase,
  resetRuntimeServerBase,
  setRuntimeServerBase,
} from '../../services/system/runtimeServerBase';
import { SAAS_SERVICE_ID } from '../../../shared/connectionIdentity';
import ConnectionSelector from './ConnectionSelector';
import Register from './Register';
import Login from './Login';
import EmailVerification from './EmailVerification';
import { ChangeEmail } from './ChangeEmail';
import SSOPassphraseSetup from './SSOPassphraseSetup';
import SSOAccountLinkConfirm from './SSOAccountLinkConfirm';
import CVNetSSOConsent from './CVNetSSOConsent';
import { useSSOFlow } from '../../hooks/ui/useSSOFlow';
const AccountRecovery = lazy(() => import('./AccountRecovery'));
const ConnectionsManager = lazy(() => import('../Connections/ConnectionsManager'));
const SignupMFASetup = lazy(() => import('./SignupMFASetup'));
const SignupAgeVerification = lazy(() => import('./SignupAgeVerification'));
import ssoErrorExpiredIcon from '../../assets/auth/sso-error-expired.svg';
import ssoErrorCancelledIcon from '../../assets/auth/sso-error-cancelled.svg';
import ssoErrorUnavailableIcon from '../../assets/auth/sso-error-unavailable.svg';
import ssoErrorGenericIcon from '../../assets/auth/sso-error-generic.svg';
import './AuthFlow.css';

/**
 * SSOErrorScreen — terminal-state UI for the SSO `error` phase. Maps known
 * stable error codes from the server / loopback layer to actionable copy and
 * gives the user a Try Again button that resets the SSO store back to idle.
 *
 * The renderer wired this branch in #808 review: previously, useSSOFlow set
 * `phase: 'error'` and AuthFlow had no matching branch — the error string was
 * silently held in the store with no UI surface.
 */
interface SSOErrorCopy {
  title: string;
  body: string;
  iconUrl: string;
}

const DEFAULT_SSO_ERROR_COPY: SSOErrorCopy = {
  title: 'Sign-in failed',
  body: "We couldn't complete sign-in. Please try again.",
  iconUrl: ssoErrorGenericIcon,
};

const SSO_ERROR_COPY: Record<string, SSOErrorCopy> = {
  oauth_state_mismatch: {
    title: 'Sign-in interrupted',
    body:
      "The sign-in attempt didn't match our records (possibly multiple browser windows)." +
      ' Please try again from this app.',
    iconUrl: ssoErrorGenericIcon,
  },
  oauth_timeout: {
    title: 'Sign-in timed out',
    body: 'The sign-in window was closed or took too long. Please try again.',
    iconUrl: ssoErrorExpiredIcon,
  },
  redis_unavailable: {
    title: 'Service temporarily unavailable',
    body: "We're having trouble reaching the sign-in service. Please try again in a moment.",
    iconUrl: ssoErrorUnavailableIcon,
  },
  sso_unavailable: {
    title: 'Service temporarily unavailable',
    body: "We're having trouble reaching the sign-in service. Please try again in a moment.",
    iconUrl: ssoErrorUnavailableIcon,
  },
  oauth_cancelled: {
    title: 'Sign-in cancelled',
    body: "You cancelled the sign-in. Please try again when you're ready.",
    iconUrl: ssoErrorCancelledIcon,
  },
  sso_mfa_failed: {
    title: 'Verification failed',
    body: "We couldn't verify your second factor. Please try again.",
    iconUrl: ssoErrorGenericIcon,
  },
  service_invite_required: {
    title: 'Invite code needed',
    body: 'This server needs an invite code for new accounts. Create an account and enter the code from the server operator.',
    iconUrl: ssoErrorGenericIcon,
  },
  service_invite_invalid: {
    title: 'Invite code not accepted',
    body: 'The invite code is wrong, expired, already used or tried too many times. Enter it again, or ask the server operator for a new one. If your account was already created, sign in instead.',
    iconUrl: ssoErrorGenericIcon,
  },
  cvnet_sso_disabled: {
    title: 'Concord Voice sign-in is disabled',
    body: 'This server has turned off Concord Voice sign-in. Sign in with your username and password instead.',
    iconUrl: ssoErrorGenericIcon,
  },
  cvnet_unavailable: {
    title: 'Concord Voice sign-in unavailable',
    body: "We couldn't reach Concord Voice to verify your sign-in right now. Please try again in a moment.",
    iconUrl: ssoErrorUnavailableIcon,
  },
  cvnet_verification_unavailable: {
    title: 'Concord Voice sign-in unavailable',
    body: "We couldn't reach Concord Voice to verify your sign-in right now. Please try again in a moment.",
    iconUrl: ssoErrorUnavailableIcon,
  },
  cvnet_exchange_rejected: {
    title: 'Sign-in could not be verified',
    body: "Concord Voice couldn't verify this sign-in attempt. Please try again.",
    iconUrl: ssoErrorGenericIcon,
  },
  cvnet_id_token_invalid: {
    title: 'Sign-in could not be verified',
    body: "Concord Voice couldn't verify this sign-in attempt. Please try again.",
    iconUrl: ssoErrorGenericIcon,
  },
  oauth_email_unverified: {
    title: 'Email not verified',
    body: 'Please verify the email address on your Concord Voice account before signing in here.',
    iconUrl: ssoErrorGenericIcon,
  },
  account_disabled: {
    title: 'Account disabled',
    body: 'This account has been disabled on this server.',
    iconUrl: ssoErrorGenericIcon,
  },
};

const SSOErrorScreen: React.FC = () => {
  const message = useSSOStore((s) => (s.state.phase === 'error' ? s.state.message : ''));
  const reset = useSSOStore((s) => s.reset);

  // Map known stable codes to actionable copy. Anything else falls through
  // to a generic message — we don't want to dump raw error strings into the UI.
  const { title, body, iconUrl } = Object.hasOwn(SSO_ERROR_COPY, message)
    ? SSO_ERROR_COPY[message]
    : DEFAULT_SSO_ERROR_COPY;

  return (
    <div className="auth-placeholder" role="alert">
      <span
        className="auth-error-icon"
        style={{
          display: 'inline-block',
          backgroundColor: 'currentColor',
          maskImage: `url("${iconUrl}")`,
          maskSize: 'contain',
          maskRepeat: 'no-repeat',
          maskPosition: 'center',
          WebkitMaskImage: `url("${iconUrl}")`,
          WebkitMaskSize: 'contain',
          WebkitMaskRepeat: 'no-repeat',
          WebkitMaskPosition: 'center',
        }}
        aria-hidden="true"
      />
      <h2>{title}</h2>
      <p>{body}</p>
      <button onClick={reset}>Try Again</button>
    </div>
  );
};

type AuthStep =
  | 'connection-select'
  | 'server-input'
  | 'hosted-register'
  | 'hosted-login'
  | 'email-verification'
  | 'change-email'
  | 'age-verification'
  | 'mfa-setup'
  | 'forgot-password';

/**
 * #86 §3.10: where this document's auth flow starts and returns to. A self-hosted
 * connection's API base is pinned to its own origin, so the connection selector's
 * hosted sign-in and sign-up would run against that origin; its home is its own login
 * step. The saas connection and the legacy single-connection path keep the selector.
 */
function homeStep(): AuthStep {
  const boot = bootConnection();
  return boot.mode === 'connection' && boot.identity.serviceId !== SAAS_SERVICE_ID
    ? 'hosted-login'
    : 'connection-select';
}

const AuthFlow: React.FC = () => {
  const navigate = useNavigate();
  const accessToken = useAuthStore((state) => state.accessToken);
  const emailVerified = useAuthStore((state) => state.emailVerified);
  const loginNotice = useAuthStore((state) => state.loginNotice);
  const mfaSetupRequired = useAuthStore((state) => state.mfaSetupRequired);
  const signupMfaPromptPending = useAuthStore((state) => state.signupMfaPromptPending);
  const pendingLevel1Gate = useJurisdictionGateStore((state) => state.pendingLevel1Gate);
  const ageStatus = useAgeStatusStore((state) => state.status);
  const needsLevel1AgeGate =
    pendingLevel1Gate && !(ageStatus.state === 'verified' && ageStatus.validAge);

  const hasPending = usePendingRegistrationStore(
    (s) => s.pendingId !== null && !s.isExpired() && s.matchesOrigin(getApiBase())
  );

  // SSO state takes priority over the standard step flow: when an OAuth callback
  // routes the user into a follow-up flow (consent, passphrase setup for new SSO
  // accounts, password confirmation for account linking), render that wizard
  // instead of the connection-selector chain. Phase 'idle' falls through.
  const ssoPhase = useSSOStore((s) => s.state.phase);
  const { cancel: cancelSSO } = useSSOFlow();

  // Derive initial step: pending registration resumes at email-verification,
  // otherwise a token without verified email goes to verification (login gate),
  // otherwise start at this document's home step.
  const getInitialStep = (): AuthStep => {
    if (hasPending) return 'email-verification';
    if (accessToken && !emailVerified) return 'email-verification';
    if (accessToken && emailVerified && needsLevel1AgeGate) {
      return 'age-verification';
    }
    if (accessToken && emailVerified && (mfaSetupRequired || signupMfaPromptPending)) {
      return 'mfa-setup';
    }
    if (loginNotice) return 'hosted-login';
    return homeStep();
  };

  const [step, setStep] = useState<AuthStep>(getInitialStep);

  // Watch for async verification / MFA-setup state changes (e.g. session restore → /users/me fetch).
  useEffect(() => {
    if (accessToken && !emailVerified) {
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: transitions to email-verification step when store flips emailVerified after session restore; not a render loop
      setStep('email-verification');
    } else if (accessToken && emailVerified && needsLevel1AgeGate) {
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: enforces mandatory Level 1 age gate before completing onboarding
      setStep('age-verification');
    } else if (accessToken && emailVerified && (mfaSetupRequired || signupMfaPromptPending)) {
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: transitions to in-pane MFA setup when server gates account or post-signup prompt is active
      setStep('mfa-setup');
    }
  }, [accessToken, emailVerified, needsLevel1AgeGate, mfaSetupRequired, signupMfaPromptPending]);

  // Desktop#50: ensure a staged loginNotice (e.g. underage disablement after
  // nuclearReset) routes SaaS users off connection-select onto hosted-login
  // where Login renders the notice banner. The MFA setup step needs a session, so
  // it goes there too when a reset ends that session (an email change there can).
  useEffect(() => {
    if (
      loginNotice &&
      (step === 'connection-select' || (step === 'mfa-setup' && accessToken === null))
    ) {
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: routes SaaS home step to hosted-login so loginNotice is visible
      setStep('hosted-login');
    }
  }, [accessToken, loginNotice, step]);

  const handleConnectionSelect = (mode: ConnectionMode) => {
    if (mode === 'hosted') {
      setStep('hosted-register');
    } else if (mode === 'hosted-login') {
      setStep('hosted-login');
    } else {
      setStep('server-input');
    }
  };

  const handleServerConnect = (url: string) => {
    const boot = bootConnection();
    if (boot.mode === 'connection') {
      // #86 §3.10: this document's server base is boot-immutable, so main opens (or
      // activates) the origin in its own connection. The probe answers 'ok' only for
      // this document's own service, so an opened result naming it continues to login
      // here; anything else returns this view to its home step.
      globalThis.electron.connection.create(url).then(
        (result) => {
          const ownService =
            result.status === 'opened' && result.serviceId === boot.identity.serviceId;
          setStep(ownService ? 'hosted-login' : homeStep());
        },
        () => {
          console.warn('[AuthFlow] connection.create failed');
          setStep(homeStep());
        }
      );
      return;
    }
    setRuntimeServerBase(url);
    void clientConfigService.resetAndRefreshRuntimeServer();
    setStep('hosted-login');
  };

  const handleJoinConcordVoice = () => {
    if (bootConnection().mode === 'connection') {
      // Switch to CVNet view without ending or modifying any self-hosted session.
      globalThis.electron.connection.activate(SAAS_SERVICE_ID).then(
        (activated) => {
          if (!activated) console.warn('[AuthFlow] connection.activate refused');
        },
        () => {
          console.warn('[AuthFlow] connection.activate failed');
        }
      );
      return;
    }
    resetRuntimeServerBase();
    void clientConfigService.resetAndRefreshRuntimeServer();
    setStep('connection-select');
  };

  const handleBack = () => {
    if (bootConnection().mode === 'connection') {
      // Back leaves for the saas connection instead of re-homing this document, which
      // returns to its own home step either way: never the selector on a self-hosted one.
      globalThis.electron.connection.activate(SAAS_SERVICE_ID).then(
        (activated) => {
          if (!activated) console.warn('[AuthFlow] connection.activate refused');
        },
        () => {
          console.warn('[AuthFlow] connection.activate failed');
        }
      );
      setStep(homeStep());
      return;
    }
    resetRuntimeServerBase();
    void clientConfigService.resetAndRefreshRuntimeServer();
    setStep('connection-select');
  };

  const handleRegistrationSuccess = (_data: { pendingId: string; email: string }) => {
    console.debug('Registration successful, pending email verification');
    setStep('email-verification');
  };

  const handleDirectRegistrationSuccess = (data: { mfaSetupRequired: boolean }) => {
    if (data.mfaSetupRequired) {
      setStep('mfa-setup');
      return;
    }
    navigate('/app/dms');
  };

  const handleVerificationSuccess = () => {
    const gate = useJurisdictionGateStore.getState();
    const age = useAgeStatusStore.getState().status;
    if (gate.pendingLevel1Gate && !(age.state === 'verified' && age.validAge)) {
      setStep('age-verification');
      return;
    }
    console.debug('Email verified, transitioning to MFA setup pane');
    setStep('mfa-setup');
  };

  const handleAgeVerificationComplete = () => {
    if (mfaSetupRequired || signupMfaPromptPending) {
      setStep('mfa-setup');
      return;
    }
    navigate('/app/dms');
  };

  const handleLoginSuccess = (data: {
    accessToken: string;
    user?: UserProfile;
    rememberMe: boolean;
  }) => {
    console.debug('Login successful, access token received');
    const auth = useAuthStore.getState();
    // Login already admitted this lifecycle before invoking onSuccess. Avoid
    // starting it again (and dropping a refresh-rotated session ID); other
    // callers that have not installed auth yet still begin an atomic pair.
    if (auth.accessToken !== data.accessToken) {
      auth.beginAuthLifecycle(data.accessToken, null);
    }
    useAuthStore.getState().setRememberMe(data.rememberMe);
    if (data.user) {
      useUserStore.getState().setUser(data.user);
      const { emailPolicy } = selectEffectiveRegistrationPolicy(useClientConfigStore.getState());

      // Gate unverified users behind email verification (same as registration)
      // unless email policy is disabled or optional with no email configured.
      // Without an email address, the user store decides when the policy has loaded.
      if (
        !isEmailGateUndecided(data.user) &&
        !isEmailVerificationGateSatisfied(data.user, emailPolicy)
      ) {
        useAuthStore.getState().setEmailVerified(false);
        setStep('email-verification');
        return;
      }
      if (data.user.mfa_setup_required === true) {
        useAuthStore.getState().setEmailVerified(true);
        useAuthStore.getState().setMfaSetupRequired(true);
        setStep('mfa-setup');
        return;
      }
    }
    useAuthStore.getState().setEmailVerified(true);
    useAuthStore.getState().setMfaSetupRequired(false);
    navigate('/app/dms');
  };

  const handleSwitchToLogin = () => {
    setStep('hosted-login');
  };

  const handleSwitchToRegister = () => {
    setStep('hosted-register');
  };

  const handleForgotPassword = () => {
    setStep('forgot-password');
  };

  // SSO branches must render before the standard step flow so an in-flight
  // SSO callback (consent / authenticating / register_required / link_required)
  // cannot be hidden by a stale `step` value left over from a prior interaction.
  if (ssoPhase === 'cvnet_consent') {
    return (
      <main className="auth-flow" data-atmosphere="on" aria-busy={false}>
        <div className="auth-screen">
          <CVNetSSOConsent />
        </div>
      </main>
    );
  }

  if (ssoPhase === 'authenticating') {
    return (
      <main className="auth-flow" data-atmosphere="on" aria-busy={true}>
        <div className="auth-screen">
          <div className="auth-placeholder" role="status" aria-live="polite">
            <h2>Waiting for sign-in</h2>
            <p>Complete sign-in in your browser window to continue.</p>
            <button type="button" onClick={cancelSSO}>
              Cancel
            </button>
          </div>
        </div>
      </main>
    );
  }

  if (ssoPhase === 'register_required') {
    return (
      <main className="auth-flow" data-atmosphere="on" aria-busy={false}>
        <div className="auth-screen">
          <SSOPassphraseSetup />
        </div>
      </main>
    );
  }

  if (ssoPhase === 'link_required') {
    return (
      <main className="auth-flow" data-atmosphere="on" aria-busy={false}>
        <div className="auth-screen">
          <SSOAccountLinkConfirm />
        </div>
      </main>
    );
  }

  // mfa_required is handled by the existing MFAChallengeModal mounted at App
  // root via useSSOFlow's bridge into useMFAChallengeStore.
  if (ssoPhase === 'error') {
    return (
      <main className="auth-flow" data-atmosphere="on" aria-busy={false}>
        <div className="auth-screen">
          <SSOErrorScreen />
        </div>
      </main>
    );
  }

  return (
    <main className="auth-flow" data-atmosphere="on" aria-busy={false}>
      {step === 'connection-select' && (
        <div key="connection-select" className="auth-screen">
          <ConnectionSelector onSelect={handleConnectionSelect} />
        </div>
      )}

      {step === 'server-input' && (
        <div key="server-input" className="auth-screen">
          <Suspense fallback={null}>
            <ConnectionsManager
              mode="pre-login"
              onConnect={handleServerConnect}
              onBack={handleBack}
              onJoinConcordVoice={handleJoinConcordVoice}
            />
          </Suspense>
        </div>
      )}

      {step === 'hosted-register' && (
        <div key="hosted-register" className="auth-screen">
          <Register
            onBack={handleBack}
            onSuccess={handleRegistrationSuccess}
            onDirectSuccess={handleDirectRegistrationSuccess}
            onSwitchToLogin={handleSwitchToLogin}
          />
        </div>
      )}

      {step === 'hosted-login' && (
        <div key="hosted-login" className="auth-screen">
          <Login
            onBack={handleBack}
            onSuccess={handleLoginSuccess}
            onSwitchToRegister={handleSwitchToRegister}
            onForgotPassword={handleForgotPassword}
          />
        </div>
      )}

      {step === 'email-verification' && (
        <div key="email-verification" className="auth-screen">
          <EmailVerification
            maskEmail={false}
            onSuccess={handleVerificationSuccess}
            onChangeEmail={() => setStep('change-email')}
            onCancel={handleBack}
          />
        </div>
      )}

      {step === 'change-email' && (
        <div key="change-email" className="auth-screen">
          <ChangeEmail
            onDone={() => setStep('email-verification')}
            onCancel={() => setStep('email-verification')}
          />
        </div>
      )}

      {step === 'age-verification' && (
        <div key="age-verification" className="auth-screen">
          <Suspense fallback={null}>
            <SignupAgeVerification onComplete={handleAgeVerificationComplete} />
          </Suspense>
        </div>
      )}

      {step === 'mfa-setup' && (
        <div key="mfa-setup" className="auth-screen">
          <Suspense fallback={null}>
            <SignupMFASetup onComplete={() => navigate('/app/dms')} />
          </Suspense>
        </div>
      )}

      {step === 'forgot-password' && (
        <div key="forgot-password" className="auth-screen">
          <Suspense fallback={null}>
            <AccountRecovery
              onBack={() => setStep('hosted-login')}
              onComplete={() => setStep('hosted-login')}
            />
          </Suspense>
        </div>
      )}
    </main>
  );
};

export default AuthFlow;
