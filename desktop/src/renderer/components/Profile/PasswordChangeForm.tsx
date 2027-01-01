import React, { useEffect, useRef, useState } from 'react';
import { useUserStore, type PasswordChangeResult } from '../../stores/auth/userStore';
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
import type { PasswordFormErrors } from './profileConstants';

const FAILED_TEXT = 'Failed to change password';
const LEFT_TEXT = 'Your password was not changed. Enter it again to verify it is you.';

const describeFailure = describeFailureWith(FAILED_TEXT);

const PasswordChangeForm: React.FC = () => {
  const changePassword = useUserStore((state) => state.changePassword);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordErrors, setPasswordErrors] = useState<PasswordFormErrors>({});
  const [isPasswordSubmitting, setIsPasswordSubmitting] = useState(false);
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
      if (!form?.isConnected) useUserStore.getState().setPasswordChangeOutcome(null);
    };
  }, []);

  /**
   * Closes the verification dialog and shows how the change ended. A finished
   * change has usually replaced this form by now: Settings mounts again at its
   * first page, so the new form is brought back into view.
   */
  const settle = (result: PasswordChangeResult, userId: string | undefined) => {
    setMfaRequest(null);
    if (result.success) {
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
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
    if (refusal?.kind === 'mfaRequired' && !apiRequestContextIsCurrent(context)) {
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

  return (
    <>
      <form ref={formRef} className="profile-section" onSubmit={handlePasswordSubmit}>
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
            disabled={isPasswordSubmitting}
          />
          {passwordErrors.currentPassword && (
            <span className="form-error">{passwordErrors.currentPassword}</span>
          )}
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
            disabled={isPasswordSubmitting}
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
            disabled={isPasswordSubmitting}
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
          <button type="submit" className="profile-password-btn" disabled={isPasswordSubmitting}>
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
