import React from 'react';
import { isValidPublicHttpsVerifierUrl, type JurisdictionGateAction } from '../../../shared/age';
import SafeLink from '../Markdown/SafeLink';

export interface Level2SignupBlockProps {
  gateAction: Extract<JurisdictionGateAction, 'level_2_block' | 'level_2_redirect'>;
  verifierUrl?: string;
  onBack: () => void;
  onSwitchToLogin?: () => void;
}

const Level2SignupBlock: React.FC<Level2SignupBlockProps> = ({
  gateAction,
  verifierUrl,
  onBack,
  onSwitchToLogin,
}) => {
  const safeRedirectUrl =
    gateAction === 'level_2_redirect' &&
    typeof verifierUrl === 'string' &&
    isValidPublicHttpsVerifierUrl(verifierUrl)
      ? verifierUrl
      : null;

  return (
    <div className="level2-signup-block" role="alert">
      <h3 className="level2-signup-block__title">Account creation is unavailable</h3>
      <p className="level2-signup-block__body">
        {safeRedirectUrl
          ? 'Your region requires independent age verification before creating a new account. Complete verification with the approved provider below.'
          : 'New account registration is currently unavailable under the age-verification requirements for your region. Existing account holders can still sign in.'}
      </p>

      {safeRedirectUrl && (
        <p className="level2-signup-block__link">
          <SafeLink href={safeRedirectUrl}>Verify your age with an approved provider</SafeLink>
        </p>
      )}

      <div className="level2-signup-block__actions">
        {onSwitchToLogin && (
          <button type="button" className="switch-to-login-btn" onClick={onSwitchToLogin}>
            Sign in to an existing account
          </button>
        )}
        <button type="button" className="register-back-btn" onClick={onBack}>
          ← Back
        </button>
      </div>
    </div>
  );
};

export default Level2SignupBlock;
