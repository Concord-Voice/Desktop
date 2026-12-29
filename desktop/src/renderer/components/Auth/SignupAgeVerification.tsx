import React, { useEffect, useState } from 'react';
import { parseDob } from '../Settings/NsfwContentGate';
import { submitSignedAgeClaim } from '../../services/system/ageClaim/ageClaimService';
import {
  AGE_REQUIREMENT_DISABLED_NOTICE,
  submitPendingSSOAgeAssurance,
} from '../../services/system/ageClaim/ssoAgeAssuranceService';
import { useAgeStatusStore } from '../../stores/auth/ageStatusStore';
import { useAuthStore } from '../../stores/auth/authStore';
import { useJurisdictionGateStore } from '../../stores/auth/jurisdictionGateStore';
import {
  apiRequestContextIsCurrent,
  captureApiRequestContext,
} from '../../services/system/requestContext';
import type { AgeSignal } from '../../services/system/ageClaim/evaluateAge';
import LoadingSpinner from './LoadingSpinner';
import './SignupAgeVerification.css';

type BirthdateSignal = Extract<AgeSignal, { kind: 'birthdate' }>;

export interface SignupAgeVerificationProps {
  onComplete: () => void;
}

const ERROR_COPY: Record<string, string> = {
  unavailable: "Couldn't reach the server. Check your connection and try again.",
  invalid_signature: 'Your device key may have changed. Please sign in again and retry.',
  stale_key_version: 'Your device key just rotated. Please try again.',
};

/**
 * Mandatory post-verification age gate for Level 1 jurisdictions (Desktop#585).
 * Lazy-loaded from AuthFlow to stay within INITIAL_GZIP_BUDGET_BYTES.
 * No skip affordance; raw DOB never leaves this component or submitSignedAgeClaim.
 */
const SignupAgeVerification: React.FC<SignupAgeVerificationProps> = ({ onComplete }) => {
  const [year, setYear] = useState('');
  const [month, setMonth] = useState('');
  const [day, setDay] = useState('');
  const [pendingSignal, setPendingSignal] = useState<BirthdateSignal | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [checkingSso, setCheckingSso] = useState(
    () => typeof globalThis.electron?.sso?.consumePendingAgeAssurance === 'function'
  );
  const [error, setError] = useState<string | null>(null);
  const [now] = useState(() => new Date());

  useEffect(() => {
    if (!checkingSso) return;
    let active = true;
    const context = captureApiRequestContext();
    const obligationLevel = useJurisdictionGateStore.getState().obligationLevel;
    void submitPendingSSOAgeAssurance({
      jurisdictionObligation: obligationLevel === 2 ? 2 : 1,
    }).then((outcome) => {
      if (!active || !apiRequestContextIsCurrent(context)) return;
      if (outcome === 'verified') {
        useJurisdictionGateStore.getState().clearLevel1Gate();
        onComplete();
        return;
      }
      if (outcome === 'disabled') {
        return;
      }
      setCheckingSso(false);
    });
    return () => {
      active = false;
    };
  }, [checkingSso, onComplete]);

  const handleContinue = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const parsed = parseDob(year, month, day, now);
    if (!parsed) {
      setError('Enter a valid date of birth.');
      return;
    }
    setPendingSignal(parsed);
  };

  const handleConfirm = async () => {
    if (!pendingSignal || submitting) return;
    setSubmitting(true);
    setError(null);
    const context = captureApiRequestContext();
    const obligationLevel = useJurisdictionGateStore.getState().obligationLevel;
    const result = await submitSignedAgeClaim({
      signal: pendingSignal,
      jurisdictionObligation: obligationLevel === 2 ? 2 : 1,
    });
    if (!apiRequestContextIsCurrent(context)) return;

    if ((result.ok && !result.validAge) || (!result.ok && result.code === 'account_disabled')) {
      const { nuclearReset } = await import('../../services/system/resetService');
      if (!apiRequestContextIsCurrent(context)) return;
      useAgeStatusStore.getState().applyVerifiedClaim(false, false);
      useJurisdictionGateStore.getState().clearLevel1Gate();
      useAuthStore.getState().setLoginNotice(AGE_REQUIREMENT_DISABLED_NOTICE);
      nuclearReset();
      return;
    }

    if (result.ok) {
      useAgeStatusStore.getState().applyVerifiedClaim(true, result.nsfwAuth, {
        ...(result.claimSource !== undefined ? { claimSource: result.claimSource } : {}),
        ...(result.assuranceProvider !== undefined
          ? { assuranceProvider: result.assuranceProvider }
          : {}),
        ...(result.assuredDate !== undefined ? { assuredDate: result.assuredDate } : {}),
        ...(result.lastChange !== undefined ? { lastChange: result.lastChange } : {}),
        ...(result.conflictFlag !== undefined ? { conflictFlag: result.conflictFlag } : {}),
        ...(result.jurisdictionObligation !== undefined
          ? { jurisdictionObligation: result.jurisdictionObligation }
          : {}),
      });
      useJurisdictionGateStore.getState().clearLevel1Gate();
      onComplete();
      return;
    }

    setPendingSignal(null);
    setError(ERROR_COPY[result.code] ?? 'Could not submit age verification. Please try again.');
    setSubmitting(false);
  };

  if (checkingSso) {
    return (
      <div className="signup-age-gate">
        <div className="signup-age-gate__card">
          <h2 className="signup-age-gate__title">Checking age verification</h2>
          <p className="signup-age-gate__intro">
            Completing your age check using your sign-in provider…
          </p>
          <LoadingSpinner size="small" />
        </div>
      </div>
    );
  }

  return (
    <div className="signup-age-gate">
      <div className="signup-age-gate__card">
        <h2 className="signup-age-gate__title">Verify your age</h2>
        <p className="signup-age-gate__intro">
          Your region requires an age check before finishing account setup. Your date of birth is
          evaluated strictly on your device and is never sent to or stored by Concord Voice.
        </p>

        {pendingSignal === null ? (
          <form className="signup-age-gate__form" onSubmit={handleContinue}>
            <div className="signup-age-gate__fields">
              <label className="signup-age-gate__field">
                <span>Month</span>
                <input
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={12}
                  placeholder="MM"
                  value={month}
                  onChange={(e) => setMonth(e.target.value)}
                />
              </label>
              <label className="signup-age-gate__field">
                <span>Day</span>
                <input
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={31}
                  placeholder="DD"
                  value={day}
                  onChange={(e) => setDay(e.target.value)}
                />
              </label>
              <label className="signup-age-gate__field">
                <span>Year</span>
                <input
                  type="number"
                  inputMode="numeric"
                  min={1900}
                  max={now.getUTCFullYear()}
                  placeholder="YYYY"
                  value={year}
                  onChange={(e) => setYear(e.target.value)}
                />
              </label>
            </div>

            {error && (
              <p className="signup-age-gate__error" role="alert">
                {error}
              </p>
            )}

            <button type="submit" className="signup-age-gate__submit">
              Continue
            </button>
          </form>
        ) : (
          <div className="signup-age-gate__confirm">
            <p>
              Confirm your date of birth:{' '}
              <strong>
                {String(pendingSignal.month).padStart(2, '0')}/
                {String(pendingSignal.day).padStart(2, '0')}/{pendingSignal.year}
              </strong>
            </p>
            <p className="signup-age-gate__note">
              This is checked locally and discarded immediately after signing your age claim.
            </p>
            <div className="signup-age-gate__actions">
              <button
                type="button"
                className="signup-age-gate__submit"
                disabled={submitting}
                onClick={() => void handleConfirm()}
              >
                {submitting ? (
                  <>
                    Verifying…
                    <LoadingSpinner size="small" inline />
                  </>
                ) : (
                  'Confirm and Continue'
                )}
              </button>
              <button
                type="button"
                className="signup-age-gate__cancel"
                disabled={submitting}
                onClick={() => setPendingSignal(null)}
              >
                Edit
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default SignupAgeVerification;
