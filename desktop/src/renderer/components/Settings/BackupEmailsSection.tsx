import React, { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, ensureMachineId } from '../../services/system/apiClient';
import { holdForCredentialChange } from '../../services/system/credentialChangeHold';
import {
  apiRequestContextIsCurrent,
  captureApiRequestContext,
} from '../../services/system/requestContext';
import {
  extractRefusalCode,
  parsePostRecoveryCooldown,
  parseSecondaryMfaRequired,
  sendSecondaryMfaCode,
  type SecondaryMFARequiredBody,
} from '../../services/auth/accountRecoveryApi';
import { useAccountRecoveryStore } from '../../stores/auth/accountRecoveryStore';
import { useUserStore } from '../../stores/auth/userStore';
import { keepSessionAfterEmailChange } from '../../utils/auth/adoptContinuation';
import { parseContinuationPair } from '../../utils/crypto/continuationPair';
import { useStepUpFactor, type StepUpSubmit } from '../../hooks/auth/useStepUpFactor';
import StepUpCredentials, { stepUpActivation } from '../Auth/StepUpCredentials';
import ErrorBanner from './ErrorBanner';
import PostRecoveryCooldownBanner from './PostRecoveryCooldownBanner';
import SecondaryMfaStep, { type SecondaryMfaStepProps } from './SecondaryMfaStep';
import {
  stepUpBanner,
  submitMfaStepUp,
  toStepUpSubmitOutcome,
  type MfaStepUpResult,
} from './mfaStepUp';

export interface BackupEmailItem {
  id: string;
  email: string;
  verified: boolean;
  mature: boolean;
  matures_at?: string;
  created_at: string;
}

interface BackupEmailsSectionProps {
  onChanged?: () => void;
  autoLoad?: boolean;
}

const SSO_REAUTH_MESSAGE =
  'Password-disabled Google or Apple SSO accounts require fresh provider re-authentication before changing your primary email. In-app SSO re-authentication is not yet supported on Desktop — please complete this change on the web once enabled.';

const SECONDARY_MFA_NOT_READY_MESSAGE =
  'A secondary verification method is not ready yet. Newly added verification factors must wait 72 hours before they can be used here, and recently removed factors trigger a 72-hour cooldown.';

function isCooldownActive(cooldownUntil: string | null): boolean {
  if (!cooldownUntil) return false;
  const ms = Date.parse(cooldownUntil);
  return !Number.isFinite(ms) || ms > Date.now();
}

function getRawBody(result: MfaStepUpResult): unknown {
  return 'rawBody' in result ? result.rawBody : undefined;
}

function backupEmailStatusLabel(item: BackupEmailItem): string {
  if (!item.verified) return 'Pending verification';
  return item.mature ? 'Verified & ready for MFA' : 'Verified (waiting period active)';
}

export const BackupEmailsSection: React.FC<BackupEmailsSectionProps> = ({
  onChanged,
  autoLoad = true,
}) => {
  const userEmail = useUserStore((s) => s.user?.email ?? '');
  const cooldownUntil = useAccountRecoveryStore((s) => s.cooldownUntil);
  const cooldownActive = isCooldownActive(cooldownUntil);
  const [items, setItems] = useState<BackupEmailItem[]>([]);
  const [loading, setLoading] = useState(autoLoad);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Add backup email flow
  const [adding, setAdding] = useState(false);
  const [newBackupEmail, setNewBackupEmail] = useState('');
  const [addPassword, setAddPassword] = useState('');
  const addPrimaryRef = useRef<HTMLButtonElement>(null);

  // Verify pending backup email
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [verifyCode, setVerifyCode] = useState('');

  // Remove backup email
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [removePassword, setRemovePassword] = useState('');
  const removePrimaryRef = useRef<HTMLButtonElement>(null);

  // Email MFA target selection
  const [selectedTargetId, setSelectedTargetId] = useState<string>('');
  const [targetPassword, setTargetPassword] = useState('');
  const [updatingTarget, setUpdatingTarget] = useState(false);
  const targetPrimaryRef = useRef<HTMLButtonElement>(null);

  // Primary email change flow
  const [changingPrimary, setChangingPrimary] = useState(false);
  const [newPrimaryEmail, setNewPrimaryEmail] = useState('');
  const [primaryPassword, setPrimaryPassword] = useState('');
  const [primaryChangeId, setPrimaryChangeId] = useState<string | null>(null);
  const [primaryCode, setPrimaryCode] = useState('');
  const [confirmingPrimary, setConfirmingPrimary] = useState(false);
  const [secondaryChallenge, setSecondaryChallenge] = useState<SecondaryMFARequiredBody | null>(
    null
  );
  const primaryMfaRef = useRef<string | undefined>(undefined);
  const primaryBtnRef = useRef<HTMLButtonElement>(null);

  const resetPrimaryChange = useCallback(() => {
    setChangingPrimary(false);
    setPrimaryChangeId(null);
    setNewPrimaryEmail('');
    setPrimaryPassword('');
    setPrimaryCode('');
    setSecondaryChallenge(null);
    primaryMfaRef.current = undefined;
  }, []);

  useEffect(() => {
    return () => {
      primaryMfaRef.current = undefined;
    };
  }, []);

  const captureCooldown = useCallback((result: MfaStepUpResult): boolean => {
    const until = parsePostRecoveryCooldown(getRawBody(result));
    if (!until) return false;
    useAccountRecoveryStore.getState().setPostRecoveryCooldown(until);
    return true;
  }, []);

  const addFactor = useStepUpFactor({
    enabled: adding,
    purpose: 'mfa_settings.backup_email_set',
    passwordLeg: 'always', // pragma: allowlist secret
    readFailure: 'passwordOnly',
    allowBackup: true,
  });

  const removeFactor = useStepUpFactor({
    enabled: removingId !== null,
    purpose: 'mfa_settings.backup_email_set',
    passwordLeg: 'always', // pragma: allowlist secret
    readFailure: 'passwordOnly',
    allowBackup: true,
  });

  const targetFactor = useStepUpFactor({
    enabled: updatingTarget,
    purpose: 'mfa_settings.backup_email_set',
    passwordLeg: 'always', // pragma: allowlist secret
    readFailure: 'passwordOnly',
    allowBackup: true,
  });

  const primaryFactor = useStepUpFactor({
    enabled: changingPrimary && primaryChangeId === null,
    purpose: 'mfa_settings.backup_email_set',
    passwordLeg: 'always', // pragma: allowlist secret
    readFailure: 'passwordOnly',
    allowBackup: true,
  });

  const loadBackupEmails = useCallback(async () => {
    const context = captureApiRequestContext();
    setLoading(true);
    try {
      const [res, statusRes] = await Promise.all([
        apiFetch('/api/v1/mfa/backup-emails'),
        apiFetch('/api/v1/mfa/email-sms/status').catch(() => null),
      ]);
      if (!apiRequestContextIsCurrent(context)) return;
      if (!res.ok) {
        setError('Could not load backup emails.');
        return;
      }
      const data = (await res.json()) as { backup_emails?: BackupEmailItem[] };
      if (!apiRequestContextIsCurrent(context)) return;
      setItems(Array.isArray(data.backup_emails) ? data.backup_emails : []);
      if (statusRes?.ok) {
        const statusData = (await statusRes.json().catch(() => ({}))) as {
          email_target_id?: string | null;
        };
        if (apiRequestContextIsCurrent(context)) {
          setSelectedTargetId(statusData.email_target_id ?? '');
        }
      }
    } catch {
      if (apiRequestContextIsCurrent(context)) {
        setError('Could not load backup emails.');
      }
    } finally {
      if (apiRequestContextIsCurrent(context)) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!autoLoad) return;
    void loadBackupEmails();
  }, [autoLoad, loadBackupEmails]);

  const submitAdd: StepUpSubmit = async (mfa, context) => {
    setError('');
    setNotice('');
    const result = await submitMfaStepUp(
      '/api/v1/mfa/backup-emails',
      'POST',
      { email: newBackupEmail.trim() },
      { password: addPassword, mfaCode: mfa },
      { context }
    );
    if (!apiRequestContextIsCurrent(context)) return toStepUpSubmitOutcome(result);
    if (captureCooldown(result)) {
      setAddPassword('');
      setAdding(false);
      setError('');
      return toStepUpSubmitOutcome(result);
    }
    setError(stepUpBanner(result) ?? '');
    if (result.kind === 'invalidPassword' || result.kind === 'accepted') setAddPassword('');
    if (result.kind === 'accepted') {
      const data = result.data as { id?: string } | null;
      setAdding(false);
      setNewBackupEmail('');
      if (data?.id) setVerifyingId(data.id);
      setNotice('Verification code sent to your backup email.');
      void loadBackupEmails();
    }
    return toStepUpSubmitOutcome(result);
  };

  const { ariaDisabled: addDisabled, activate: activateAdd } = stepUpActivation(
    addFactor,
    addPassword,
    submitAdd
  );

  const handleVerifyBackupEmail = async (id: string) => {
    const context = captureApiRequestContext();
    setError('');
    setNotice('');
    try {
      const res = await apiFetch(`/api/v1/mfa/backup-emails/${id}/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: verifyCode.trim() }),
      });
      if (!apiRequestContextIsCurrent(context)) return;
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(body.error ?? 'Verification failed');
        return;
      }
      setVerifyingId(null);
      setVerifyCode('');
      setNotice('Backup email verified.');
      await loadBackupEmails();
      onChanged?.();
    } catch {
      if (apiRequestContextIsCurrent(context)) {
        setError('Verification failed');
      }
    }
  };

  const submitRemove: StepUpSubmit = async (mfa, context) => {
    if (!removingId) return { kind: 'aborted' };
    setError('');
    const result = await submitMfaStepUp(
      `/api/v1/mfa/backup-emails/${removingId}`,
      'DELETE',
      {},
      { password: removePassword, mfaCode: mfa },
      { context }
    );
    if (!apiRequestContextIsCurrent(context)) return toStepUpSubmitOutcome(result);
    if (captureCooldown(result)) {
      setRemovePassword('');
      setRemovingId(null);
      setError('');
      return toStepUpSubmitOutcome(result);
    }
    setError(stepUpBanner(result) ?? '');
    if (result.kind === 'invalidPassword' || result.kind === 'accepted') setRemovePassword('');
    if (result.kind === 'accepted') {
      setRemovingId(null);
      setNotice('Backup email removed.');
      void loadBackupEmails();
      onChanged?.();
    }
    return toStepUpSubmitOutcome(result);
  };

  const { ariaDisabled: removeDisabled, activate: activateRemove } = stepUpActivation(
    removeFactor,
    removePassword,
    submitRemove
  );

  const submitEmailTarget: StepUpSubmit = async (mfa, context) => {
    setError('');
    const result = await submitMfaStepUp(
      '/api/v1/mfa/email-target',
      'PUT',
      { target_id: selectedTargetId || null },
      { password: targetPassword, mfaCode: mfa },
      { context }
    );
    if (!apiRequestContextIsCurrent(context)) return toStepUpSubmitOutcome(result);
    if (captureCooldown(result)) {
      setTargetPassword('');
      setUpdatingTarget(false);
      setError('');
      return toStepUpSubmitOutcome(result);
    }
    setError(stepUpBanner(result) ?? '');
    if (result.kind === 'invalidPassword' || result.kind === 'accepted') setTargetPassword('');
    if (result.kind === 'accepted') {
      setUpdatingTarget(false);
      setNotice('Email MFA delivery target updated.');
      onChanged?.();
    }
    return toStepUpSubmitOutcome(result);
  };

  const { ariaDisabled: targetDisabled, activate: activateTarget } = stepUpActivation(
    targetFactor,
    targetPassword,
    submitEmailTarget
  );

  const submitPrimaryBegin: StepUpSubmit = async (mfa, context) => {
    setError('');
    setNotice('');
    primaryMfaRef.current = mfa;
    const result = await submitMfaStepUp(
      '/api/v1/users/me/email/begin',
      'POST',
      { new_email: newPrimaryEmail.trim() },
      { password: primaryPassword, mfaCode: mfa },
      { context }
    );
    if (!apiRequestContextIsCurrent(context)) return toStepUpSubmitOutcome(result);
    if (result.kind === 'accepted') {
      setPrimaryPassword('');
      primaryMfaRef.current = undefined;
      setSecondaryChallenge(null);
      const data = result.data as { change_id?: string } | null;
      if (data?.change_id) {
        setPrimaryChangeId(data.change_id);
        setNotice(
          'Verification code sent to your new primary email. Your existing primary email remains active until the code is confirmed.'
        );
      }
      return toStepUpSubmitOutcome(result);
    }

    if (captureCooldown(result)) {
      resetPrimaryChange();
      setError('');
      return { kind: 'answered' };
    }

    const rawBody = getRawBody(result);
    const code = extractRefusalCode(rawBody);
    if (code === 'secondary_mfa_required') {
      const challenge = parseSecondaryMfaRequired(rawBody);
      if (challenge) {
        setSecondaryChallenge(challenge);
        setError('');
        return { kind: 'answered' };
      }
      setError(SECONDARY_MFA_NOT_READY_MESSAGE);
      return { kind: 'answered' };
    }
    if (code === 'secondary_mfa_not_ready') {
      setError(SECONDARY_MFA_NOT_READY_MESSAGE);
      return { kind: 'answered' };
    }
    if (code === 'secondary_mfa_invalid') {
      setError('That secondary verification code is not valid. Please try again.');
      return { kind: 'answered' };
    }
    if (code === 'sso_reauth_required' || code === 'sso_reauth_not_allowed') {
      setPrimaryPassword('');
      primaryMfaRef.current = undefined;
      setError(SSO_REAUTH_MESSAGE);
      return { kind: 'answered' };
    }

    setError(stepUpBanner(result) ?? '');
    if (result.kind === 'invalidPassword') {
      setPrimaryPassword('');
      primaryMfaRef.current = undefined;
    }
    return toStepUpSubmitOutcome(result);
  };

  const handleSendSecondaryCode: NonNullable<SecondaryMfaStepProps['sendCode']> = async (req) => {
    const context = captureApiRequestContext();
    const res = await sendSecondaryMfaCode(req, { context });
    return { ...res, retry_after: String(res.retry_after) };
  };

  const handleSecondaryMfaSubmit: SecondaryMfaStepProps['onSubmit'] = async ({
    secondaryChallengeId,
    secondaryMfa,
  }) => {
    const context = captureApiRequestContext();
    setError('');
    setNotice('');
    const result = await submitMfaStepUp(
      '/api/v1/users/me/email/begin',
      'POST',
      {
        new_email: newPrimaryEmail.trim(),
        secondary_challenge_id: secondaryChallengeId,
        secondary_mfa: secondaryMfa,
      },
      { password: primaryPassword, mfaCode: primaryMfaRef.current },
      { context }
    );
    if (!apiRequestContextIsCurrent(context)) {
      return { ok: false, error: 'Request cancelled.' };
    }
    if (result.kind === 'accepted') {
      setPrimaryPassword('');
      primaryMfaRef.current = undefined;
      setSecondaryChallenge(null);
      const data = result.data as { change_id?: string } | null;
      if (data?.change_id) {
        setPrimaryChangeId(data.change_id);
        setNotice(
          'Verification code sent to your new primary email. Your existing primary email remains active until the code is confirmed.'
        );
      }
      return { ok: true };
    }

    if (captureCooldown(result)) {
      resetPrimaryChange();
      setError('');
      return { ok: false, code: 'post_recovery_cooldown' };
    }

    const rawBody = getRawBody(result);
    const code = extractRefusalCode(rawBody);
    if (code === 'sso_reauth_required' || code === 'sso_reauth_not_allowed') {
      setSecondaryChallenge(null);
      setPrimaryPassword('');
      primaryMfaRef.current = undefined;
      setError(SSO_REAUTH_MESSAGE);
      return { ok: false, error: SSO_REAUTH_MESSAGE, code };
    }
    if (code === 'secondary_mfa_required') {
      const nextChallenge = parseSecondaryMfaRequired(rawBody);
      if (nextChallenge) setSecondaryChallenge(nextChallenge);
      return {
        ok: false,
        code,
        error: 'A fresh secondary verification is required. Please try again.',
      };
    }
    if (code === 'secondary_mfa_not_ready') {
      return { ok: false, code, error: SECONDARY_MFA_NOT_READY_MESSAGE };
    }
    if (code === 'secondary_mfa_invalid') {
      return {
        ok: false,
        code,
        error: 'That secondary verification code is not valid. Please try again.',
      };
    }
    if (result.kind === 'invalidPassword') {
      setSecondaryChallenge(null);
      setPrimaryPassword('');
      primaryMfaRef.current = undefined;
    }
    return {
      ok: false,
      error: stepUpBanner(result) ?? 'Secondary verification failed. Please try again.',
      ...(code ? { code } : {}),
    };
  };

  const { ariaDisabled: primaryDisabled, activate: activatePrimary } = stepUpActivation(
    primaryFactor,
    primaryPassword,
    submitPrimaryBegin
  );

  const handleConfirmPrimaryChange = async () => {
    if (!primaryChangeId || confirmingPrimary) return;
    const context = captureApiRequestContext();
    const releaseHold = holdForCredentialChange();
    setError('');
    setConfirmingPrimary(true);
    try {
      // The new session is stored under the account id. The sign-up MFA step can
      // get here before the profile has loaded.
      if (!useUserStore.getState().user) await useUserStore.getState().fetchUser();
      if (!apiRequestContextIsCurrent(context)) return;
      const userId = useUserStore.getState().user?.id;
      if (!userId) {
        setError('Failed to confirm primary email change');
        return;
      }
      // apiFetch reads the machine id synchronously. Warm it so that the new
      // session is bound to this device; a failure only costs that binding.
      await ensureMachineId(context.serverSelection.apiBase).catch(() => '');
      if (!apiRequestContextIsCurrent(context)) return;
      const res = await apiFetch('/api/v1/users/me/email/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ change_id: primaryChangeId, code: primaryCode.trim() }),
      });
      if (!apiRequestContextIsCurrent(context)) return;
      const body = ((await res.json().catch(() => null)) ?? {}) as Record<string, unknown>;
      if (!res.ok) {
        setError(
          typeof body.error === 'string' ? body.error : 'Failed to confirm primary email change'
        );
        return;
      }
      // The change ended this session on the server. Store the new tokens before
      // any other request, because the old access token is already refused.
      if (!(await keepSessionAfterEmailChange(parseContinuationPair(body), context, userId))) {
        return;
      }
      resetPrimaryChange();
      setNotice(
        'Primary email updated. A 24-hour recovery notification has been sent to your previous primary email and any verified backup emails.'
      );
      void useUserStore.getState().fetchUser();
      onChanged?.();
    } catch {
      if (apiRequestContextIsCurrent(context)) {
        setError('Failed to confirm primary email change');
      }
    } finally {
      releaseHold();
      setConfirmingPrimary(false);
    }
  };

  const verifiedCount = items.filter((item) => item.verified).length;
  const readyBackupEmails = items.filter((item) => item.verified && item.mature);

  return (
    <div className="backup-emails-section">
      <h4>Account &amp; Backup Emails</h4>
      {cooldownActive && cooldownUntil && (
        <PostRecoveryCooldownBanner cooldownUntil={cooldownUntil} />
      )}
      <p className="settings-section-description">
        Primary email: <strong>{userEmail || 'Not set'}</strong>{' '}
        {!changingPrimary && (
          <button
            type="button"
            className="btn btn-sm btn-secondary"
            disabled={cooldownActive}
            onClick={() => {
              setChangingPrimary(true);
              setSecondaryChallenge(null);
              setError('');
            }}
          >
            Change Primary Email
          </button>
        )}
      </p>

      {changingPrimary && !cooldownActive && (
        <div className="mfa-setup-step">
          {primaryChangeId === null ? (
            secondaryChallenge ? (
              <SecondaryMfaStep
                challenge={secondaryChallenge}
                onSubmit={handleSecondaryMfaSubmit}
                onCancel={resetPrimaryChange}
                sendCode={handleSendSecondaryCode}
              />
            ) : (
              <>
                <label htmlFor="primary-email-new">New primary email</label>
                <input
                  id="primary-email-new"
                  type="email"
                  className="form-input"
                  value={newPrimaryEmail}
                  onChange={(e) => setNewPrimaryEmail(e.target.value)}
                  placeholder="new@example.com"
                />
                <StepUpCredentials
                  factor={primaryFactor}
                  password={primaryPassword}
                  onPasswordChange={setPrimaryPassword}
                  primaryRef={primaryBtnRef}
                />
                <div className="mfa-setup-actions">
                  <button
                    ref={primaryBtnRef}
                    type="button"
                    className="btn btn-primary btn-sm"
                    aria-disabled={primaryDisabled || !newPrimaryEmail.trim() || undefined}
                    onClick={() => {
                      if (!newPrimaryEmail.trim()) return;
                      activatePrimary();
                    }}
                  >
                    Send Verification Code
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={resetPrimaryChange}
                  >
                    Cancel
                  </button>
                </div>
              </>
            )
          ) : (
            <>
              <p className="settings-section-description">
                Your existing primary email (<strong>{userEmail || 'current address'}</strong>)
                remains active until the verification code is confirmed.
              </p>
              <label htmlFor="primary-email-code">6-digit verification code</label>
              <input
                id="primary-email-code"
                type="text"
                className="form-input"
                maxLength={6}
                value={primaryCode}
                onChange={(e) => setPrimaryCode(e.target.value)}
                placeholder="000000"
              />
              <div className="mfa-setup-actions">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={confirmingPrimary || primaryCode.trim().length !== 6}
                  onClick={() => void handleConfirmPrimaryChange()}
                >
                  Confirm Primary Email
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={resetPrimaryChange}
                >
                  Cancel
                </button>
              </div>
            </>
          )}
        </div>
      )}

      <div className="backup-emails-list">
        {loading && <p className="form-hint">Loading backup emails…</p>}
        {!loading && items.length === 0 && (
          <p className="form-hint">No backup email addresses added yet (up to 2 verified).</p>
        )}
        {items.map((item) => (
          <div key={item.id} className="backup-email-row">
            <span>
              <strong>{item.email}</strong> — {backupEmailStatusLabel(item)}
            </span>
            <div className="backup-email-actions">
              {!item.verified && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => setVerifyingId(item.id)}
                >
                  Enter Code
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm btn-danger"
                disabled={cooldownActive}
                onClick={() => setRemovingId(item.id)}
              >
                Remove
              </button>
            </div>
          </div>
        ))}
      </div>

      {verifyingId && (
        <div className="mfa-setup-step">
          <label htmlFor="backup-email-verify-code">Verification code</label>
          <input
            id="backup-email-verify-code"
            type="text"
            className="form-input"
            maxLength={6}
            value={verifyCode}
            onChange={(e) => setVerifyCode(e.target.value)}
            placeholder="6-digit code"
          />
          <div className="mfa-setup-actions">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={verifyCode.trim().length !== 6}
              onClick={() => void handleVerifyBackupEmail(verifyingId)}
            >
              Verify Backup Email
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setVerifyingId(null)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {removingId && (
        <div className="mfa-setup-step">
          <p>Confirm your password to remove this backup email.</p>
          <StepUpCredentials
            factor={removeFactor}
            password={removePassword}
            onPasswordChange={setRemovePassword}
            primaryRef={removePrimaryRef}
          />
          <div className="mfa-setup-actions">
            <button
              ref={removePrimaryRef}
              type="button"
              className="btn btn-danger btn-sm"
              aria-disabled={removeDisabled || undefined}
              onClick={activateRemove}
            >
              Confirm Removal
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setRemovingId(null)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {!adding && verifiedCount < 2 && (
        <button
          type="button"
          className="btn btn-sm btn-secondary"
          disabled={cooldownActive}
          onClick={() => {
            setAdding(true);
            setError('');
          }}
        >
          + Add Verified Backup Email
        </button>
      )}

      {adding && (
        <div className="mfa-setup-step">
          <label htmlFor="backup-email-input">Backup email address</label>
          <input
            id="backup-email-input"
            type="email"
            className="form-input"
            value={newBackupEmail}
            onChange={(e) => setNewBackupEmail(e.target.value)}
            placeholder="backup@example.com"
          />
          <StepUpCredentials
            factor={addFactor}
            password={addPassword}
            onPasswordChange={setAddPassword}
            primaryRef={addPrimaryRef}
          />
          <div className="mfa-setup-actions">
            <button
              ref={addPrimaryRef}
              type="button"
              className="btn btn-primary btn-sm"
              aria-disabled={addDisabled || !newBackupEmail.trim() || undefined}
              onClick={() => {
                if (!newBackupEmail.trim()) return;
                activateAdd();
              }}
            >
              Send Verification Code
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setAdding(false)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {readyBackupEmails.length > 0 && (
        <div className="email-mfa-target-picker">
          <label htmlFor="email-mfa-target-select">Email MFA delivery target</label>
          <select
            id="email-mfa-target-select"
            className="form-input"
            value={selectedTargetId}
            disabled={cooldownActive}
            onChange={(e) => {
              setSelectedTargetId(e.target.value);
              setUpdatingTarget(true);
            }}
          >
            <option value="">Primary email ({userEmail})</option>
            {readyBackupEmails.map((item) => (
              <option key={item.id} value={item.id}>
                {item.email}
              </option>
            ))}
          </select>
          {updatingTarget && (
            <div className="mfa-setup-step">
              <StepUpCredentials
                factor={targetFactor}
                password={targetPassword}
                onPasswordChange={setTargetPassword}
                primaryRef={targetPrimaryRef}
              />
              <div className="mfa-setup-actions">
                <button
                  ref={targetPrimaryRef}
                  type="button"
                  className="btn btn-primary btn-sm"
                  aria-disabled={targetDisabled || undefined}
                  onClick={activateTarget}
                >
                  Save Delivery Target
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setUpdatingTarget(false)}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      <ErrorBanner error={error} />
      {notice && (
        <output className="form-success" style={{ display: 'block' }}>
          {notice}
        </output>
      )}
    </div>
  );
};

export default BackupEmailsSection;
