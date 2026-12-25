import React, { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../../services/system/apiClient';
import { useAuthStore } from '../../stores/auth/authStore';
import {
  useMfaRequiredAtSignup,
  usePasskeysSupported,
  usePhoneMfa,
} from '../../stores/ui/clientConfigStore';
import MFASetup from '../Settings/MFASetup';
import EmailSmsSetup from '../Settings/EmailSmsSetup';
import BackupEmailsSection from '../Settings/BackupEmailsSection';
import PhoneMfaSetup from '../Settings/PhoneMfaSetup';

type ActiveWizard = 'none' | 'totp' | 'passkey' | 'hardware' | 'email' | 'phone';

interface SignupMFASetupProps {
  onComplete: () => void;
}

interface MfaStatusPayload {
  mfa_enabled?: boolean;
  methods?: string[];
  totp_enabled?: boolean;
  totp_confirmed?: boolean;
  webauthn_credentials?: number;
  email_mfa_enabled?: boolean;
  sms_mfa_enabled?: boolean;
}

export const SignupMFASetup: React.FC<SignupMFASetupProps> = ({ onComplete }) => {
  const mfaRequiredAtSignup = useMfaRequiredAtSignup();
  const mfaSetupRequired = useAuthStore((s) => s.mfaSetupRequired);
  const mfaRequired = mfaRequiredAtSignup || mfaSetupRequired;
  const passkeysSupported = usePasskeysSupported();
  const phoneMfa = usePhoneMfa();

  const [wizard, setWizard] = useState<ActiveWizard>('none');
  const [hasPossessionFactor, setHasPossessionFactor] = useState(false);
  const [hasAnyFactor, setHasAnyFactor] = useState(false);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [statusError, setStatusError] = useState<string | null>(null);

  const refreshStatus = useCallback(async () => {
    setStatusError(null);
    try {
      const res = await apiFetch('/api/v1/mfa/status');
      if (!res.ok) {
        setStatusError('Could not check your current security status.');
        return;
      }
      const data = (await res.json()) as MfaStatusPayload;
      const methods = Array.isArray(data.methods) ? data.methods : [];
      const totpActive =
        methods.includes('totp') || (data.totp_enabled === true && data.totp_confirmed === true);
      const webauthnActive = methods.includes('webauthn') || (data.webauthn_credentials ?? 0) > 0;
      const possession = totpActive || webauthnActive;
      const any =
        possession ||
        data.mfa_enabled === true ||
        methods.length > 0 ||
        data.email_mfa_enabled === true ||
        data.sms_mfa_enabled === true;
      setHasPossessionFactor(possession);
      setHasAnyFactor(any);
    } catch {
      setStatusError('Could not check your current security status.');
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  const finishSetup = () => {
    if (hasPossessionFactor || !mfaRequired) {
      useAuthStore.getState().setMfaSetupRequired(false);
    }
    useAuthStore.getState().setSignupMfaPromptPending(false);
    onComplete();
  };

  if (wizard === 'totp') {
    return (
      <div className="auth-mfa-setup-pane">
        <div className="auth-mfa-setup-card">
          <MFASetup
            method="totp"
            mfaActive={hasAnyFactor}
            onComplete={() => {
              setWizard('none');
              void refreshStatus();
            }}
            onCancel={() => setWizard('none')}
          />
        </div>
      </div>
    );
  }

  if (wizard === 'passkey' || wizard === 'hardware') {
    return (
      <div className="auth-mfa-setup-pane">
        <div className="auth-mfa-setup-card">
          <MFASetup
            method="webauthn"
            credentialType={wizard}
            mfaActive={hasAnyFactor}
            onComplete={() => {
              setWizard('none');
              void refreshStatus();
            }}
            onCancel={() => setWizard('none')}
          />
        </div>
      </div>
    );
  }

  if (wizard === 'email') {
    return (
      <div className="auth-mfa-setup-pane">
        <div className="auth-mfa-setup-card">
          <EmailSmsSetup
            onComplete={() => {
              setWizard('none');
              void refreshStatus();
            }}
            onCancel={() => setWizard('none')}
          />
          <BackupEmailsSection onChanged={() => void refreshStatus()} />
        </div>
      </div>
    );
  }

  if (wizard === 'phone' && phoneMfa) {
    return (
      <div className="auth-mfa-setup-pane">
        <div className="auth-mfa-setup-card">
          <PhoneMfaSetup
            capability={phoneMfa}
            hasStandardFactor={hasPossessionFactor}
            onChanged={() => {
              setWizard('none');
              void refreshStatus();
            }}
          />
          <div className="auth-mfa-setup-actions">
            <button type="button" className="btn btn-secondary" onClick={() => setWizard('none')}>
              Back
            </button>
          </div>
        </div>
      </div>
    );
  }

  const canContinue = mfaRequired ? hasPossessionFactor : hasAnyFactor;

  return (
    <div className="auth-mfa-setup-pane">
      <div className="auth-mfa-setup-card">
        <div className="auth-mfa-setup-header">
          <h2>Protect Your Account with Two-Factor Authentication</h2>
          <p>
            {mfaRequired
              ? 'This server requires an authenticator app, passkey, or security key before you can continue.'
              : 'Add two-factor authentication now to protect your account, or skip and set it up later in Settings.'}
          </p>
        </div>

        <div
          className="mfa-setup-options"
          role="group"
          aria-label="Two-factor authentication options"
        >
          <button type="button" className="btn btn-secondary" onClick={() => setWizard('totp')}>
            Authenticator App (TOTP)
          </button>
          {passkeysSupported && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setWizard('passkey')}
            >
              Passkey
            </button>
          )}
          <button type="button" className="btn btn-secondary" onClick={() => setWizard('hardware')}>
            Security Key
          </button>
          <button type="button" className="btn btn-secondary" onClick={() => setWizard('email')}>
            Email &amp; Backup Emails (Optional)
          </button>
          {phoneMfa && (
            <button type="button" className="btn btn-secondary" onClick={() => setWizard('phone')}>
              Phone Verification (Optional)
            </button>
          )}
        </div>

        {loadingStatus && <p className="form-hint">Checking current security status…</p>}

        {statusError && (
          <p className="error-message" role="alert">
            {statusError}
          </p>
        )}

        {hasPossessionFactor && (
          <p className="form-success" role="status">
            ✓ Two-factor authentication is active on your account.
          </p>
        )}

        <div className="auth-mfa-setup-actions">
          {!mfaRequired && (
            <button type="button" className="btn btn-secondary" onClick={finishSetup}>
              Skip for now
            </button>
          )}
          <button
            type="button"
            className="btn btn-primary"
            disabled={!canContinue}
            onClick={finishSetup}
          >
            Continue to Concord
          </button>
        </div>
      </div>
    </div>
  );
};

export default SignupMFASetup;
