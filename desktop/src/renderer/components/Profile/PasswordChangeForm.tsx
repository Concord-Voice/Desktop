import React, { useEffect, useRef, useState } from 'react';
import { useUserStore, type PasswordChangeResult } from '../../stores/auth/userStore';
import { useAccountRecoveryStore } from '../../stores/auth/accountRecoveryStore';
import {
  sendSecondaryMfaCode,
  type SecondaryMFARequiredBody,
} from '../../services/auth/accountRecoveryApi';
import { passwordProblem } from '../../services/auth/passwordProof';
import {
  adaptDangerousActionRefusal,
  withPasswordChangeMfaFlag,
} from '../../services/system/stepUpRouteAdapters';
import {
  describeFailureWith,
  FIRST_SEND_SESSION_CHANGED,
} from '../../services/system/dangerousActionRequest';
import {
  apiRequestContextIsCurrent,
  captureApiRequestContext,
  type ApiRequestContext,
} from '../../services/system/requestContext';
import { useSettingsNavStore } from '../../stores/ui/settingsNavStore';
import { useSettingsOverlayStore } from '../../stores/ui/settingsOverlayStore';
import type { StepUpFactorRefusal } from '../../hooks/auth/useStepUpFactor';
import DangerousActionStepUpDialog, {
  type DangerousActionSendResult,
} from '../Auth/DangerousActionStepUpDialog';
import PasswordStrength from '../Auth/PasswordStrength';
import LoadingSpinner from '../Auth/LoadingSpinner';
import PostRecoveryCooldownBanner from '../Settings/PostRecoveryCooldownBanner';
import SecondaryMfaStep from '../Settings/SecondaryMfaStep';
import ForgotPasswordInSessionFlow from '../Settings/ForgotPasswordInSessionFlow';
import type { PasswordFormErrors } from './profileConstants';

const FAILED_TEXT = 'Failed to change password';
const LEFT_TEXT = 'Your password was not changed. Enter it again to verify it is you.';

const describeFailure = describeFailureWith(FAILED_TEXT);

const PasswordChangeForm: React.FC = () => {
  const changePassword = useUserStore((state) => state.changePassword);
  const user = useUserStore((state) => state.user);
  const storeCooldownUntil = useAccountRecoveryStore((state) => state.cooldownUntil);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordErrors, setPasswordErrors] = useState<PasswordFormErrors>({});
  const [isPasswordSubmitting, setIsPasswordSubmitting] = useState(false);
  const [showForgotFlow, setShowForgotFlow] = useState(false);
  const [localCooldownUntil, setLocalCooldownUntil] = useState<string | null>(null);
  const [secondaryMfaRequest, setSecondaryMfaRequest] = useState<{
    challenge: SecondaryMFARequiredBody;
    context: ApiRequestContext;
    userId: string | undefined;
    current: string;
    next: string;
    mfaCode?: string;
  } | null>(null);
  const [mfaRequest, setMfaRequest] = useState<{
    refusal: StepUpFactorRefusal;
    context: ApiRequestContext;
    userId: string | undefined;
    current: string;
    next: string;
  } | null>(null);
  const currentPasswordRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const outcome = useUserStore((state) =>
    state.passwordChangeOutcome?.userId === state.user?.id
      ? state.passwordChangeOutcome?.result
      : undefined
  );
  const [nowMs] = useState(() => Date.now());
  const rawCooldownUntil =
    localCooldownUntil ?? outcome?.postRecoveryCooldownUntil ?? storeCooldownUntil;
  const parsedCooldownMs = rawCooldownUntil ? Date.parse(rawCooldownUntil) : Number.NaN;
  let activeCooldownUntil: string | null = null;
  if (rawCooldownUntil && (!Number.isFinite(parsedCooldownMs) || parsedCooldownMs > nowMs)) {
    activeCooldownUntil = rawCooldownUntil;
  }
  const failure = outcome?.success === false ? outcome.error || FAILED_TEXT : undefined;

  // The status region is in the page before its text, or a screen reader stays silent.
  const [showSuccess, setShowSuccess] = useState(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setShowSuccess(outcome?.success === true));
    return () => cancelAnimationFrame(frame);
  }, [outcome]);

  useEffect(() => {
    const form = formRef.current;
    return () => {
      // StrictMode replays this on mount with the form still in the document.
      if (!form?.isConnected) {
        useUserStore.getState().setPasswordChangeOutcome(null);
        setSecondaryMfaRequest(null);
        setMfaRequest(null);
        setCurrentPassword('');
        setNewPassword('');
        setConfirmPassword('');
      }
    };
  }, []);

  /**
   * Closes the verification dialog and shows how the change ended. A finished
   * change has usually replaced this form by now: Settings mounts again at its
   * first page, so the new form is brought back into view.
   */
  const settle = (result: PasswordChangeResult, userId: string | undefined) => {
    setMfaRequest(null);
    if (result.postRecoveryCooldownUntil) {
      setLocalCooldownUntil(result.postRecoveryCooldownUntil);
    }
    if (result.secondaryMfaRequired) {
      setSecondaryMfaRequest({
        challenge: result.secondaryMfaRequired,
        context: captureApiRequestContext(),
        userId,
        current: currentPassword,
        next: newPassword,
      });
      return;
    }
    setSecondaryMfaRequest(null);
    if (result.success) {
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setShowForgotFlow(false);
    }
    if (useUserStore.getState().user?.id !== userId) return;
    useUserStore.getState().setPasswordChangeOutcome({ userId, result });
    if (!formRef.current && useSettingsOverlayStore.getState().open === 'app') {
      useSettingsNavStore.getState().requestFocus('security', 'section-password');
    }
  };

  const sendWithCode = async (
    mfaCode: string | undefined,
    context: ApiRequestContext
  ): Promise<DangerousActionSendResult> => {
    if (mfaRequest === null || !apiRequestContextIsCurrent(context)) return { kind: 'aborted' };
    const result = await changePassword(mfaRequest.current, mfaRequest.next, mfaCode);
    if (result.secondaryMfaRequired) {
      setMfaRequest(null);
      setSecondaryMfaRequest({
        challenge: result.secondaryMfaRequired,
        context,
        userId: mfaRequest.userId,
        current: mfaRequest.current,
        next: mfaRequest.next,
        mfaCode,
      });
      return { kind: 'aborted' };
    }
    if (result.postRecoveryCooldownUntil) {
      setLocalCooldownUntil(result.postRecoveryCooldownUntil);
      settle(result, mfaRequest.userId);
      return { kind: 'aborted' };
    }
    if (result.refused) {
      return {
        kind: 'refused',
        status: result.refused.status,
        body: withPasswordChangeMfaFlag(result.refused.body),
      };
    }
    // Settled here, not in onSuccess: a finished change starts a new sign-in
    // lifecycle, and the dialog then drops the answer as one for the old session.
    settle(result, mfaRequest.userId);
    return { kind: result.success ? 'ok' : 'aborted' };
  };

  const handleSecondaryMfaSubmit = async (payload: {
    secondaryChallengeId: string;
    secondaryMfa: { method: 'totp' | 'webauthn' | 'backup_email' | 'phone'; code: string };
  }): Promise<{ ok: boolean; error?: string; code?: string }> => {
    if (
      !secondaryMfaRequest ||
      !apiRequestContextIsCurrent(secondaryMfaRequest.context) ||
      useUserStore.getState().user?.id !== secondaryMfaRequest.userId
    ) {
      setSecondaryMfaRequest(null);
      return { ok: false, error: 'Verification request expired. Please try again.' };
    }
    const result = await changePassword(
      secondaryMfaRequest.current,
      secondaryMfaRequest.next,
      secondaryMfaRequest.mfaCode,
      {
        secondaryChallengeId: payload.secondaryChallengeId,
        secondaryMfa: payload.secondaryMfa,
      }
    );
    if (result.postRecoveryCooldownUntil) {
      setLocalCooldownUntil(result.postRecoveryCooldownUntil);
      settle(result, secondaryMfaRequest.userId);
      return { ok: false, error: result.error, code: result.code };
    }
    if (result.success) {
      settle(result, secondaryMfaRequest.userId);
      return { ok: true };
    }
    if (result.secondaryMfaRequired) {
      setSecondaryMfaRequest({
        ...secondaryMfaRequest,
        challenge: result.secondaryMfaRequired,
      });
    }
    return { ok: false, error: result.error, code: result.code };
  };

  const handleSendSecondaryCode = async (req: {
    challenge_id: string;
    method: 'backup_email' | 'phone';
    backup_email_id?: string;
    route?: 'text' | 'whatsapp';
  }) => {
    const res = await sendSecondaryMfaCode(req, { context: captureApiRequestContext() });
    return {
      sent: res.sent,
      method: res.method,
      expires_at: res.expires_at,
      retry_after: String(res.retry_after),
    };
  };

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const errors: PasswordFormErrors = {};

    if (!currentPassword) errors.currentPassword = 'Current password is required';
    if (!newPassword) {
      errors.newPassword = 'New password is required';
    } else {
      errors.newPassword = passwordProblem(newPassword) ?? undefined;
    }
    if (!confirmPassword) {
      errors.confirmPassword = 'Please confirm your new password';
    } else if (newPassword !== confirmPassword) {
      errors.confirmPassword = 'Passwords do not match';
    }

    if (Object.values(errors).some(Boolean)) {
      setPasswordErrors(errors);
      return;
    }

    setIsPasswordSubmitting(true);
    setPasswordErrors({});
    useUserStore.getState().setPasswordChangeOutcome(null);

    const context = captureApiRequestContext();
    const userId = useUserStore.getState().user?.id;
    const result = await changePassword(currentPassword, newPassword);

    const refusal =
      result.refused &&
      adaptDangerousActionRefusal(
        result.refused.status,
        withPasswordChangeMfaFlag(result.refused.body)
      );
    if (result.secondaryMfaRequired && !apiRequestContextIsCurrent(context)) {
      settle({ success: false, error: FIRST_SEND_SESSION_CHANGED }, userId);
    } else if (result.secondaryMfaRequired) {
      setSecondaryMfaRequest({
        challenge: result.secondaryMfaRequired,
        context,
        userId,
        current: currentPassword,
        next: newPassword,
      });
    } else if (refusal?.kind === 'mfaRequired' && !apiRequestContextIsCurrent(context)) {
      settle({ success: false, error: FIRST_SEND_SESSION_CHANGED }, userId);
    } else if (refusal?.kind === 'mfaRequired' && !formRef.current) {
      settle({ success: false, error: LEFT_TEXT }, userId);
    } else if (refusal?.kind === 'mfaRequired') {
      setMfaRequest({ refusal, context, userId, current: currentPassword, next: newPassword });
    } else {
      settle(result, userId);
    }

    setIsPasswordSubmitting(false);
  };

  if (user?.password_login_disabled === true) {
    return (
      <output className="profile-section">
        <p className="settings-section-description">
          Password sign-in is disabled for this account. You sign in using your connected Google or
          Apple SSO provider, so there is no password to change here.
        </p>
      </output>
    );
  }

  if (showForgotFlow) {
    return (
      <ForgotPasswordInSessionFlow
        onCancel={() => setShowForgotFlow(false)}
        onSuccess={(result) => {
          setShowForgotFlow(false);
          settle(result, useUserStore.getState().user?.id);
        }}
      />
    );
  }

  if (secondaryMfaRequest) {
    return (
      <div className="profile-section">
        <SecondaryMfaStep
          challenge={secondaryMfaRequest.challenge}
          onSubmit={handleSecondaryMfaSubmit}
          onCancel={() => setSecondaryMfaRequest(null)}
          sendCode={handleSendSecondaryCode}
        />
      </div>
    );
  }

  const formDisabled = isPasswordSubmitting || Boolean(activeCooldownUntil);

  return (
    <>
      <form ref={formRef} className="profile-section" onSubmit={handlePasswordSubmit}>
        {activeCooldownUntil && (
          <div className="form-group">
            <PostRecoveryCooldownBanner cooldownUntil={activeCooldownUntil} />
          </div>
        )}

        {/* Current Password */}
        <div className="form-group">
          <label htmlFor="current-password" className="form-label">
            Current Password
          </label>
          <input
            id="current-password"
            ref={currentPasswordRef}
            type="password"
            className={`form-input ${passwordErrors.currentPassword ? 'error' : ''}`}
            placeholder="Enter your current password"
            value={currentPassword}
            onChange={(e) => {
              setCurrentPassword(e.target.value);
              if (passwordErrors.currentPassword)
                setPasswordErrors((prev) => ({ ...prev, currentPassword: undefined }));
            }}
            disabled={formDisabled}
          />
          {passwordErrors.currentPassword && (
            <span className="form-error">{passwordErrors.currentPassword}</span>
          )}
          <button
            type="button"
            className="btn-link"
            style={{
              marginTop: '6px',
              padding: 0,
              background: 'none',
              border: 'none',
              color: 'var(--accent-primary)',
              fontSize: 'calc(12px * var(--font-scale, 1))',
              cursor: 'pointer',
              textAlign: 'left',
            }}
            disabled={formDisabled}
            onClick={() => {
              setCurrentPassword('');
              setNewPassword('');
              setConfirmPassword('');
              setPasswordErrors({});
              useUserStore.getState().setPasswordChangeOutcome(null);
              setShowForgotFlow(true);
            }}
          >
            Forgot your current password?
          </button>
        </div>

        {/* New Password */}
        <div className="form-group">
          <label htmlFor="new-password" className="form-label">
            New Password
          </label>
          <input
            id="new-password"
            type="password"
            className={`form-input ${passwordErrors.newPassword ? 'error' : ''}`}
            placeholder="Enter your new password"
            value={newPassword}
            onChange={(e) => {
              setNewPassword(e.target.value);
              if (passwordErrors.newPassword)
                setPasswordErrors((prev) => ({ ...prev, newPassword: undefined }));
            }}
            disabled={formDisabled}
          />
          {passwordErrors.newPassword && (
            <span className="form-error">{passwordErrors.newPassword}</span>
          )}
          <PasswordStrength password={newPassword} />
        </div>

        {/* Confirm New Password */}
        <div className="form-group">
          <label htmlFor="confirm-new-password" className="form-label">
            Confirm New Password
          </label>
          <input
            id="confirm-new-password"
            type="password"
            className={`form-input ${passwordErrors.confirmPassword ? 'error' : ''}`}
            placeholder="Confirm your new password"
            value={confirmPassword}
            onChange={(e) => {
              setConfirmPassword(e.target.value);
              if (passwordErrors.confirmPassword)
                setPasswordErrors((prev) => ({ ...prev, confirmPassword: undefined }));
            }}
            disabled={formDisabled}
          />
          {passwordErrors.confirmPassword && (
            <span className="form-error">{passwordErrors.confirmPassword}</span>
          )}
        </div>

        {/* Password Error */}
        {failure && (
          <div className="form-error-banner" role="alert">
            <span>{failure}</span>
          </div>
        )}

        {/* Password Success */}
        <output>
          {showSuccess && (
            <span className="form-success-banner">
              <span>Password changed successfully!</span>
            </span>
          )}
        </output>

        {/* Password Action */}
        <div className="profile-actions">
          <button type="submit" className="profile-password-btn" disabled={formDisabled}>
            {isPasswordSubmitting ? (
              <>
                Changing...
                <LoadingSpinner size="small" inline />
              </>
            ) : (
              'Change Password'
            )}
          </button>
        </div>
      </form>
      <DangerousActionStepUpDialog
        isOpen={mfaRequest !== null}
        seed={mfaRequest?.refusal}
        capture={mfaRequest?.context}
        purpose="account.password_change"
        intro="Verify it's you to change your password."
        primaryLabel="Change Password"
        busyLabel="Changing..."
        send={sendWithCode}
        describeFailure={describeFailure}
        onSuccess={() => setMfaRequest(null)}
        onClose={() => setMfaRequest(null)}
        focusFallback={() => currentPasswordRef.current}
      />
    </>
  );
};

export default PasswordChangeForm;
