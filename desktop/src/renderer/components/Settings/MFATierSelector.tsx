import React, { useCallback, useRef, useState, useEffect } from 'react';
import ToggleSwitch from './ToggleSwitch';
import StepUpCredentials, { stepUpActivation } from '../Auth/StepUpCredentials';
import type { StepUpPurpose } from '../Auth/stepUpPurpose';
import RecoveryApprovalModal from '../Auth/RecoveryApprovalModal';
import Modal from '../ui/Modal';
import ErrorBanner, { FieldError } from './ErrorBanner';
import { useUserStore } from '../../stores/auth/userStore';
import { useAuthStore } from '../../stores/auth/authStore';
import { usePasskeysSupported } from '../../stores/ui/clientConfigStore';
import {
  captureAuthLifecycle,
  isSameAuthLifecycle,
} from '../../services/system/postLoginHydrationLifecycle';
import {
  captureRuntimeServerSelection,
  runtimeServerSelectionIsCurrent,
  onRuntimeServerSelectionChange,
} from '../../services/system/runtimeServerBase';
import {
  listDeviceRecoveryRequests,
  type ReviewableDeviceRecoveryRequest,
} from '../../services/system/deviceRecoveryService';
import { apiFetch } from '../../services/system/apiClient';
import {
  apiRequestContextIsCurrent,
  captureApiRequestContext,
  type ApiRequestContext,
} from '../../services/system/requestContext';
const TOTPRevealModal = React.lazy(() => import('./TOTPRevealModal'));
const TOTPRotateModal = React.lazy(() => import('./TOTPRotateModal'));
import {
  useStepUpFactor,
  type StepUpPhase,
  type StepUpSubmit,
} from '../../hooks/auth/useStepUpFactor';
import {
  isStepUpLocked,
  stepUpBanner,
  stepUpPasswordError,
  toStepUpSubmitOutcome,
  type MfaSeamHandler,
  type MfaStepUpResult,
} from './mfaStepUp';

export interface WebAuthnCredential {
  id: string;
  credential_name: string;
  credential_type: string; // 'hardware' | 'platform' | 'passkey'
  is_passkey?: boolean;
  effective_kind?: 'passkey' | 'security_key';
  backup_eligible?: boolean;
  backup_state?: boolean;
  created_at: string;
  last_used_at?: string | null;
}

interface MFATier {
  level: 'strong' | 'standard' | 'last-resort';
  name: string;
  badgeLabel: string;
  recommended?: boolean;
  methodKey?: string;
  methods: string[];
  description: string;
  locked?: boolean;
  lockReason?: string;
  recoveryOnlyEligible?: boolean;
  /** Methods listed but not yet offered; each renders a "Coming soon" tag. */
  comingSoon?: readonly string[];
}

const tiers: MFATier[] = [
  {
    level: 'strong',
    name: 'Passkeys & Security Keys',
    badgeLabel: 'Strong · Recommended',
    recommended: true,
    methodKey: 'webauthn',
    methods: [
      'YubiKey',
      'Google Titan',
      'SoloKeys',
      'Nitrokey',
      'Windows Hello',
      'Touch ID / Face ID',
      'Android biometrics',
      'Password managers',
    ],
    description:
      'Phishing-resistant FIDO2 protection on a hardware key, built-in biometric, or password manager. Passkeys identify your account and verify in one step; your account password still unlocks encrypted messages. Security keys act as a second-step check only.',
  },
  {
    level: 'standard',
    name: 'Authenticator App',
    badgeLabel: 'Standard',
    methodKey: 'totp',
    methods: [
      'Google Authenticator',
      'Microsoft Authenticator',
      'Authy',
      'Proton Pass',
      'Bitwarden',
      '1Password',
      'Any TOTP app',
    ],
    description:
      '6-digit codes every 30 seconds. Works with any app that supports TOTP, with optional backup codes for account recovery.',
  },
  {
    level: 'last-resort',
    name: 'Email / Phone',
    badgeLabel: 'Last Resort',
    methodKey: 'email',
    methods: ['Email code', 'SMS code'],
    // The server refuses SMS enrolment outside development and test until a
    // provider is integrated (mfa validateEmailSmsMethods).
    comingSoon: ['SMS code'],
    description:
      'Use email or phone codes as additional sign-in or recovery options. Set up a passkey, security key, or authenticator app first.',
    locked: true,
    lockReason: 'Enable a Standard or higher MFA method first',
    recoveryOnlyEligible: true,
  },
];

type DisableTarget = 'both' | 'email' | 'sms';

type ActionType =
  | 'reset-totp'
  | 'revoke-webauthn'
  | 'disable-emailsms'
  | 'set-backup-email'
  | 'toggle-recovery-only'
  | 'toggle-hardened';

interface ActionModalState {
  type: ActionType;
  /** The actual active methods the destructive route will remove. */
  disableTarget?: DisableTarget;
  credentialId?: string;
  credentialName?: string;
  toggleMethod?: string;
  toggleValue?: boolean;
  /** `set-backup-email` only. Empty string means "remove the backup email". */
  pendingBackupEmail?: string;
}

/**
 * Derive the modal title from the current action state. Fixed the instant the
 * modal opens and never mutated afterward (WCAG 4.1.2 / 3.2.2 — Modal binds
 * this to aria-labelledby).
 */
function getActionTitle(modal: ActionModalState | null): string {
  if (!modal) return '';
  switch (modal.type) {
    case 'reset-totp':
      return 'Revoke Authenticator App';
    case 'revoke-webauthn':
      return `Revoke "${modal.credentialName || 'Key'}"`;
    case 'toggle-recovery-only':
      return modal.toggleValue ? 'Enable Recovery Only' : 'Disable Recovery Only';
    case 'toggle-hardened':
      return modal.toggleValue ? 'Enable Hardened Mode' : 'Disable Hardened Mode';
    case 'disable-emailsms':
      switch (modal.disableTarget) {
        case 'both':
          return 'Disable email and phone verification';
        case 'email':
          return 'Disable email verification';
        case 'sms':
          return 'Disable SMS verification';
        default:
          return 'Disable Email/SMS verification';
      }
    case 'set-backup-email':
      return modal.pendingBackupEmail ? 'Save backup email' : 'Remove backup email';
  }
}

/**
 * Derive the modal description from the current action state, for the four
 * sibling action types plus `disable-emailsms`. `set-backup-email` needs the
 * live `backupEmail` prop and its own line breaks, so it is rendered by
 * {@link renderActionBody} instead — this case exists only to keep the switch
 * exhaustive over `ActionType`.
 */
function getActionDesc(modal: ActionModalState | null, backupCodesRemaining?: number): string {
  if (!modal) return '';
  switch (modal.type) {
    case 'reset-totp': {
      const codesText =
        backupCodesRemaining !== undefined
          ? `all ${backupCodesRemaining} remaining backup code${backupCodesRemaining === 1 ? '' : 's'}`
          : 'all remaining backup codes';
      return `This will permanently remove your authenticator app and delete ${codesText}. You will need to set up a new authenticator app to use TOTP or backup codes again.`;
    }
    case 'revoke-webauthn':
      return 'This will permanently remove this security key. It will no longer work for authentication.';
    case 'toggle-recovery-only':
      return modal.toggleValue
        ? 'This method will only be usable for account recovery, not for login or sensitive actions.'
        : 'This method will be usable for login and sensitive actions again.';
    case 'toggle-hardened':
      return modal.toggleValue
        ? 'When you choose Email + phone at sign-in, enter the email code first, then the phone code. Other sign-in methods stay available. Recovery also requires both codes.'
        : 'Email and phone will become separate sign-in choices. Your previous account recovery setting will apply again.';
    case 'disable-emailsms':
      switch (modal.disableTarget) {
        case 'both':
          return 'This disables email codes. If you have an enrolled phone, this also withdraws consent for phone verification and removes the phone from your account.';
        case 'email':
          return 'This removes email verification.';
        case 'sms':
          return 'This removes SMS verification from your account.';
        default:
          return "You'll no longer be able to use email or text codes to sign in.";
      }
    case 'set-backup-email':
      return '';
  }
}

/** Derive the Confirm button's label. Only the two step-up-gated types get a
 * specific label (spec §4.6.2, T13) — the four siblings keep "Confirm". */
function getActionConfirmLabel(modal: ActionModalState | null): string {
  if (!modal) return 'Confirm';
  switch (modal.type) {
    case 'disable-emailsms':
      switch (modal.disableTarget) {
        case 'both':
          return 'Disable email and phone';
        case 'email':
          return 'Disable email';
        case 'sms':
          return 'Disable SMS';
        default:
          return 'Disable Email/SMS';
      }
    case 'set-backup-email':
      return modal.pendingBackupEmail ? 'Save backup email' : 'Remove backup email';
    default:
      return 'Confirm';
  }
}

/** Derive the Confirm button's class. `set-backup-email` is primary when it
 * would save a value and danger when it would clear one. */
function getActionConfirmClass(modal: ActionModalState | null): string {
  if (!modal) return 'btn btn-sm btn-danger';
  switch (modal.type) {
    case 'toggle-recovery-only':
    case 'toggle-hardened':
      return 'btn btn-sm btn-primary';
    case 'set-backup-email':
      return modal.pendingBackupEmail ? 'btn btn-sm btn-primary' : 'btn btn-sm btn-danger';
    default:
      return 'btn btn-sm btn-danger';
  }
}

/**
 * Render the modal body for the current action. `set-backup-email` needs the
 * live `backupEmail` prop (to name the address being removed) and a two-line
 * body when saving a new one; every other type renders {@link getActionDesc}
 * as a single paragraph.
 */
function renderActionBody(
  modal: ActionModalState | null,
  backupEmail: string | undefined,
  backupCodesRemaining?: number
): React.ReactNode {
  if (!modal) return null;
  if (modal.type === 'set-backup-email') {
    if (modal.pendingBackupEmail) {
      return (
        <>
          <p className="mfa-modal-desc">{modal.pendingBackupEmail}</p>
          <p className="mfa-modal-desc">This address becomes a way to recover your account.</p>
        </>
      );
    }
    return (
      <p className="mfa-modal-desc">
        {backupEmail || 'This address'} will no longer be able to recover your account.
      </p>
    );
  }
  return <p className="mfa-modal-desc">{getActionDesc(modal, backupCodesRemaining)}</p>;
}

/**
 * The step-up purpose of the request an action's code is sent with, which is
 * the one route a WebAuthn inline token minted in its prompt can be spent on.
 */
function actionPurpose(type: ActionType): StepUpPurpose | null {
  switch (type) {
    case 'reset-totp':
      return 'mfa_settings.totp_disable';
    case 'revoke-webauthn':
      return 'mfa_settings.webauthn_delete';
    case 'disable-emailsms':
      return 'mfa_settings.email_sms_disable';
    case 'set-backup-email':
      return 'mfa_settings.backup_email_set';
    case 'toggle-recovery-only':
      return 'mfa_settings.recovery_only_set';
    case 'toggle-hardened':
      return 'mfa_settings.recovery_hardened_set';
  }
}

/** The six action handlers, each a step-up seam handler (mfaStepUp.ts). */
interface ActionHandlers {
  onToggleRecoveryOnly?: MfaSeamHandler<[method: string, recoveryOnly: boolean]>;
  onToggleRecoveryHardened?: MfaSeamHandler<[enabled: boolean]>;
  onResetTOTP?: MfaSeamHandler;
  onRevokeWebAuthnKey?: MfaSeamHandler<[credentialId: string]>;
  onDisableEmailSms?: MfaSeamHandler;
  onSetBackupEmail?: MfaSeamHandler<[email: string]>;
}

/** What an action reports when its handler is not wired or its modal state is incomplete. */
const UNAVAILABLE: MfaStepUpResult = { kind: 'failed' };

/** Runs `toggle-recovery-only`, or reports it unavailable when no handler is
 * wired or the modal is missing its method/value. Extracted from
 * {@link executeAction} to reduce its cognitive complexity (SonarCloud
 * typescript:S3776). */
function runToggleRecoveryOnly(
  modal: ActionModalState,
  handler: ActionHandlers['onToggleRecoveryOnly'],
  password: string,
  mfaCode: string | undefined,
  context: ApiRequestContext
): MfaStepUpResult | Promise<MfaStepUpResult> {
  return handler && modal.toggleMethod !== undefined && modal.toggleValue !== undefined
    ? handler(modal.toggleMethod, modal.toggleValue, password, mfaCode, context)
    : UNAVAILABLE;
}

/** Runs `toggle-hardened`, or reports it unavailable when no handler is wired
 * or the modal is missing its value. Sibling to {@link runToggleRecoveryOnly}. */
function runToggleHardened(
  modal: ActionModalState,
  handler: ActionHandlers['onToggleRecoveryHardened'],
  password: string,
  mfaCode: string | undefined,
  context: ApiRequestContext
): MfaStepUpResult | Promise<MfaStepUpResult> {
  return handler && modal.toggleValue !== undefined
    ? handler(modal.toggleValue, password, mfaCode, context)
    : UNAVAILABLE;
}

/** Runs the action behind the modal, under the capture of the activation that
 * called it (C82). Every one of the six answers with the step-up result shape,
 * so there is one routing path and no action can surface a refusal the others
 * would route differently. */
async function executeAction(
  modal: ActionModalState,
  handlers: ActionHandlers,
  password: string,
  mfaCode: string | undefined,
  context: ApiRequestContext
): Promise<MfaStepUpResult> {
  switch (modal.type) {
    case 'reset-totp':
      return handlers.onResetTOTP ? handlers.onResetTOTP(password, mfaCode, context) : UNAVAILABLE;
    case 'revoke-webauthn':
      return handlers.onRevokeWebAuthnKey && modal.credentialId
        ? handlers.onRevokeWebAuthnKey(modal.credentialId, password, mfaCode, context)
        : UNAVAILABLE;
    case 'toggle-recovery-only':
      return runToggleRecoveryOnly(
        modal,
        handlers.onToggleRecoveryOnly,
        password,
        mfaCode,
        context
      );
    case 'toggle-hardened':
      return runToggleHardened(
        modal,
        handlers.onToggleRecoveryHardened,
        password,
        mfaCode,
        context
      );
    case 'disable-emailsms':
      return handlers.onDisableEmailSms
        ? handlers.onDisableEmailSms(password, mfaCode, context)
        : UNAVAILABLE;
    case 'set-backup-email':
      return handlers.onSetBackupEmail
        ? handlers.onSetBackupEmail(modal.pendingBackupEmail ?? '', password, mfaCode, context)
        : UNAVAILABLE;
  }
}

/**
 * Reset TOTP binds a TOTP `code` as required, so TOTP is this route's floor
 * (Q3): a failed read leaves it offered and a read can only add to it.
 */
const RESET_TOTP_FLOOR = ['totp'] as const;

/** The primary's label by phase; the in-flight ones replace the action's own. */
function primaryLabel(modal: ActionModalState, phase: StepUpPhase, busy: boolean): string {
  if (phase === 'ceremony') return 'Waiting…';
  return busy ? 'Processing...' : getActionConfirmLabel(modal);
}

interface ActionModalProps {
  modal: ActionModalState;
  backupEmail: string | undefined;
  backupCodesRemaining?: number;
  handlers: ActionHandlers;
  onClose: () => void;
  /** The action was accepted; the host closes the modal. */
  onAccepted: (modal: ActionModalState) => void;
}

/**
 * The confirmation modal of one action (handoff §1.1). Mounted only while an
 * action is open, so every open starts from a fresh password, factor and
 * result. The title is fixed at open and never mutated (WCAG 4.1.2 / 3.2.2).
 *
 * Five actions take the password and a code through `StepUpCredentials`.
 * Revoking a key takes the password alone, so its factor hook is disabled and
 * the password is collected and sent here (D10).
 */
const ActionModal: React.FC<ActionModalProps> = ({
  modal,
  backupEmail,
  backupCodesRemaining,
  handlers,
  onClose,
  onAccepted,
}) => {
  const [password, setPassword] = useState('');
  // The last answer. The banner and the lock derive from it (mfaStepUp.ts), so
  // they cannot disagree. The lock clears only when the modal is reopened
  // (handoff §1.1 / §5).
  const [result, setResult] = useState<MfaStepUpResult | null>(null);
  const [openedContext] = useState(captureApiRequestContext);
  const passwordRef = useRef<HTMLInputElement>(null);
  const primaryRef = useRef<HTMLButtonElement>(null);

  const factor = useStepUpFactor({
    enabled: true,
    purpose: actionPurpose(modal.type),
    passwordLeg: 'always', // pragma: allowlist secret
    readFailure: 'passwordOnly',
    allowBackup: true,
    floorMethods: modal.type === 'reset-totp' ? RESET_TOTP_FLOOR : undefined,
  });
  const submitting = factor.phase === 'submitting';
  const locked = isStepUpLocked(result);

  /** Applies an answer, unless the account or server changed since `context`:
   * an answer for the old one is neither shown nor acted on. Only a refused
   * password is dropped (handoff §1.1); the hook decides about the code. */
  const settle = (answer: MfaStepUpResult, context: ApiRequestContext) => {
    if (!apiRequestContextIsCurrent(context)) return;
    setResult(answer);
    if (stepUpPasswordError(answer) !== undefined) setPassword('');
    if (answer.kind === 'accepted') onAccepted(modal);
  };

  const submit: StepUpSubmit = async (mfa, context) => {
    const answer = await executeAction(modal, handlers, password, mfa, context);
    settle(answer, context);
    return toStepUpSubmitOutcome(answer);
  };

  const { ariaDisabled, activate } = stepUpActivation(factor, password, submit, {
    capture: openedContext,
  });
  const onPrimary = () => {
    if (locked || submitting) return;
    activate();
  };
  const primaryDisabled = locked || ariaDisabled;

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={getActionTitle(modal)}
      width="small"
      dismissable={!submitting}
      initialFocusRef={passwordRef}
    >
      <div className="mfa-action-body">
        {renderActionBody(modal, backupEmail, backupCodesRemaining)}

        <StepUpCredentials
          factor={factor}
          password={password}
          onPasswordChange={setPassword}
          primaryRef={primaryRef}
          passwordRef={passwordRef}
        />

        <ErrorBanner error={stepUpBanner(result) ?? ''} />

        <div className="mfa-setup-actions">
          <button
            ref={primaryRef}
            type="button"
            className={getActionConfirmClass(modal)}
            aria-disabled={primaryDisabled || undefined}
            onClick={onPrimary}
          >
            {primaryLabel(modal, factor.phase, submitting)}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-secondary"
            onClick={onClose}
            disabled={submitting}
          >
            Cancel
          </button>
        </div>
      </div>
    </Modal>
  );
};

interface RecoveryCircleConfig {
  has_circle: boolean;
  threshold_k?: number;
  total_shares_n?: number;
  contacts?: Array<{ username: string }>;
}

/**
 * GETs `path` and returns its JSON only for a 2xx. A refusal, a non-JSON body
 * and a request that never completed all read as null, so a caller keeps its
 * current state instead of rendering an error body as the resource (F13).
 */
async function readOkJson<T>(path: string): Promise<T | null> {
  try {
    const res = await apiFetch(path);
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

/** Determine whether a tier is currently active based on active methods and credentials */
function isTierActive(
  tier: MFATier,
  hasTotp: boolean,
  hasWebauthn: boolean,
  hasEmailOrSms: boolean
): boolean {
  switch (tier.level) {
    case 'standard':
      return hasTotp;
    case 'strong':
      return hasWebauthn;
    case 'last-resort':
      return hasEmailOrSms;
    default:
      return false;
  }
}

/** Get the filtered WebAuthn credentials for a tier */
function getTierCredentials(
  tier: MFATier,
  isActive: boolean,
  webauthnCredentials: WebAuthnCredential[]
): WebAuthnCredential[] {
  if (tier.methodKey !== 'webauthn' || !isActive) return [];
  return webauthnCredentials;
}

function isPasskeyCredential(cred: WebAuthnCredential): boolean {
  return (
    cred.effective_kind === 'passkey' ||
    cred.is_passkey === true ||
    cred.credential_type === 'passkey'
  );
}

function disableTargetFor(
  hasModernPhoneControls: boolean,
  hasEmail: boolean,
  hasSms: boolean
): DisableTarget | undefined {
  if (hasModernPhoneControls && hasEmail && hasSms) return 'both';
  if (hasModernPhoneControls && hasEmail) return 'email';
  if (!hasModernPhoneControls && hasSms && !hasEmail) return 'sms';
  return undefined;
}

function recoveryLabel(isPhoneTier: boolean, method: string): string {
  if (!isPhoneTier) return 'Recovery only';
  return method === 'email' ? 'Email recovery only' : 'Phone recovery only';
}

function disableButtonLabel(target: DisableTarget | undefined): string {
  switch (target) {
    case 'both':
      return 'Disable email and phone';
    case 'email':
      return 'Disable email';
    case 'sms':
      return 'Disable SMS';
    default:
      return 'Disable';
  }
}

interface MFATierSelectorProps extends ActionHandlers {
  activeMethods: string[];
  recoveryOnlyMethods?: string[];
  backupCodesRemaining?: number;
  webauthnCredentials?: WebAuthnCredential[];
  backupEmail?: string;
  authenticatorName?: string;
  totpCreatedAt?: string | null;
  totpConfirmedAt?: string | null;
  totpLastUsedAt?: string | null;
  minMfaRequired?: boolean;
  onSetupTOTP: () => void;
  onSetupWebAuthn: (credentialType: 'hardware' | 'platform' | 'passkey') => void;
  onSetupEmailSms?: () => void;
  onRenameTOTP?: (name: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  onRefreshMFAStatus?: () => void;
  /** Capability-gated phone controls owned by SecuritySection. */
  phoneMfaSetup?: React.ReactNode;
  /** An SMS method can be a legacy marker even on a phone-capable server. */
  phoneEnrolled?: boolean | null;
  emailPhoneHardened?: boolean;
  recoveryHardened?: boolean;
}

const MFATierSelector: React.FC<MFATierSelectorProps> = ({
  activeMethods,
  recoveryOnlyMethods = [],
  backupCodesRemaining,
  webauthnCredentials = [],
  backupEmail,
  authenticatorName = 'Authenticator App',
  totpCreatedAt,
  totpConfirmedAt,
  totpLastUsedAt,
  minMfaRequired: _minMfaRequired = false,
  onSetupTOTP,
  onSetupWebAuthn,
  onSetupEmailSms,
  onRenameTOTP,
  onRefreshMFAStatus,
  phoneMfaSetup,
  phoneEnrolled,
  emailPhoneHardened,
  recoveryHardened,
  onToggleRecoveryOnly,
  onToggleRecoveryHardened,
  onResetTOTP,
  onRevokeWebAuthnKey,
  onDisableEmailSms,
  onSetBackupEmail,
}) => {
  const passkeysSupported = usePasskeysSupported();
  const hasTotp = activeMethods.includes('totp');
  const hasWebauthn = activeMethods.includes('webauthn') || webauthnCredentials.length > 0;
  const hasEmail = activeMethods.includes('email');
  const hasSms = activeMethods.includes('sms');
  const hasEmailOrSms = hasEmail || hasSms;
  const hasRealMFA = hasTotp || hasWebauthn;
  const realFactorCount = (hasTotp ? 1 : 0) + webauthnCredentials.length;
  // Server 409 min_mfa_required remains authoritative; UI fails closed at <= 1.
  const isSoleRealFactor = hasRealMFA && realFactorCount <= 1;
  const [showRevealModal, setShowRevealModal] = useState(false);
  const [showRotateModal, setShowRotateModal] = useState(false);
  const [editingTotpName, setEditingTotpName] = useState(false);
  const [totpNameDraft, setTotpNameDraft] = useState(authenticatorName);
  const [totpNameError, setTotpNameError] = useState('');
  const [savingTotpName, setSavingTotpName] = useState(false);
  const independent = emailPhoneHardened !== undefined;
  const pairReady =
    independent &&
    hasRealMFA &&
    hasEmail &&
    phoneEnrolled === true &&
    !!phoneMfaSetup &&
    !recoveryOnlyMethods.includes('email') &&
    !recoveryOnlyMethods.includes('sms');
  function hardenedHint() {
    if (emailPhoneHardened)
      return 'Enter your email code, then your phone code. Other sign-in options stay available. Turn off Hardened Mode before removing either method or using it for recovery only.';
    if (pairReady)
      return 'Combine email and phone into one sign-in option. Enter the email code first, then the phone code. Other methods stay available. Recovery requires both codes.';
    if (!independent) return 'This server does not support paired sign-in.';
    if (!phoneMfaSetup) return 'Enable both email and phone verification to use Hardened Mode.';
    if (!hasRealMFA) return 'Enable a Standard or higher MFA method first.';
    if (!hasEmail) return 'Set up email verification first.';
    if (phoneEnrolled !== true) return 'Set up phone verification first.';
    return 'Turn off recovery only for email and phone to use them together at sign-in.';
  }
  // Min-1 invariant: at least one real MFA factor must stay enabled.
  void realFactorCount;

  function tierOptions(tier: MFATier) {
    const isLocked = tier.locked && !hasRealMFA;
    const isActive = isTierActive(tier, hasTotp, hasWebauthn, hasEmailOrSms);
    const cardClass = `mfa-tier-card ${isLocked ? 'mfa-tier-locked' : ''} ${isActive ? 'mfa-tier-active' : ''}`;
    // A phone alone can make the combined tier active. Email remains independently available.
    const isPhoneTier = tier.level === 'last-resort' && (independent || Boolean(phoneMfaSetup));
    const canAddEmail = isPhoneTier && !hasEmail;
    // Keep legacy removal available only after a successful status read
    // has ruled out a modern phone, or on servers without phone controls.
    const legacySms = hasSms && (!isPhoneTier || phoneEnrolled === false);
    const disableTarget =
      independent && hasEmail
        ? ('email' as const)
        : disableTargetFor(isPhoneTier && !legacySms, hasEmail, hasSms);
    const canDisableEmailSms = hasEmail || legacySms;
    const methods = isPhoneTier ? ['Email code', 'Phone code'] : tier.methods;
    const recoveryMethods = tier.recoveryOnlyEligible
      ? activeMethods.filter(
          (method) =>
            method === 'email' || (isPhoneTier && phoneEnrolled === true && method === 'sms')
        )
      : [];
    const isRecoveryOnly =
      recoveryMethods.length > 0 &&
      recoveryMethods.every((method) => recoveryOnlyMethods.includes(method));
    return {
      isActive,
      isLocked,
      cardClass,
      canAddEmail,
      isPhoneTier,
      disableTarget,
      canDisableEmailSms,
      methods,
      recoveryMethods,
      isRecoveryOnly,
    };
  }

  // The open action; the modal itself owns the rest of its state.
  const [actionModal, setActionModal] = useState<ActionModalState | null>(null);

  // Recovery key state
  const [hasRecoveryKey, setHasRecoveryKey] = useState(false);
  const [recoveryKeyCreatedAt, setRecoveryKeyCreatedAt] = useState<string | null>(null);

  // Recovery circle state
  const [circleConfig, setCircleConfig] = useState<RecoveryCircleConfig | null>(null);
  const refreshCircleConfig = useCallback(() => {
    void readOkJson<RecoveryCircleConfig>('/api/v1/mfa/recovery-circle').then((data) => {
      if (data) setCircleConfig(data);
    });
  }, []);

  // Trusted devices state
  const [trustedDevices, setTrustedDevices] = useState<
    Array<{ id: string; device_name: string; machine_id: string; designated_at: string }>
  >([]);
  const userId = useUserStore((state) => state.user?.id);
  const authGeneration = useAuthStore((state) => state.authGeneration);
  const [serverGeneration, setServerGeneration] = useState(0);
  const [pendingRecoveryRequests, setPendingRecoveryRequests] = useState<
    ReviewableDeviceRecoveryRequest[]
  >([]);
  const [activeRecoveryRequest, setActiveRecoveryRequest] =
    useState<ReviewableDeviceRecoveryRequest | null>(null);
  const [recoveryRequestError, setRecoveryRequestError] = useState('');
  const [recoveryRefresh, setRecoveryRefresh] = useState(0);
  const recoveryRefreshGuardRef = useRef({ busy: false, retryAt: 0 });
  const resolvedRecoveryRequestsRef = useRef(new Set<string>());
  useEffect(
    () => onRuntimeServerSelectionChange(() => setServerGeneration((generation) => generation + 1)),
    []
  );
  useEffect(() => {
    resolvedRecoveryRequestsRef.current.clear();
    let current = true;
    void Promise.resolve().then(() => {
      if (current) {
        setPendingRecoveryRequests([]);
        setActiveRecoveryRequest(null);
      }
    });
    return () => {
      current = false;
    };
  }, [userId, authGeneration, serverGeneration]);
  useEffect(() => {
    let mounted = true;
    let refreshing = false;
    const refreshGuard = { busy: false, retryAt: 0 };
    recoveryRefreshGuardRef.current = refreshGuard;
    let timer: ReturnType<typeof setTimeout>;
    const auth = captureAuthLifecycle();
    const server = captureRuntimeServerSelection();
    const assertCurrent = () => {
      if (
        !mounted ||
        !isSameAuthLifecycle(auth) ||
        !runtimeServerSelectionIsCurrent(server) ||
        useUserStore.getState().user?.id !== userId
      )
        throw new Error('Recovery context changed.');
    };

    const refresh = async () => {
      if (!userId || refreshing) return;
      refreshing = true;
      refreshGuard.busy = true;
      let delay = 15_000;
      try {
        const requests = await listDeviceRecoveryRequests(userId, assertCurrent);
        assertCurrent();
        setPendingRecoveryRequests(
          requests.filter((request) => !resolvedRecoveryRequestsRef.current.has(request.request_id))
        );
        setRecoveryRequestError('');
      } catch (error) {
        try {
          assertCurrent();
          setRecoveryRequestError(
            error instanceof Error ? error.message : 'Recovery requests could not be refreshed.'
          );
          if (
            error &&
            typeof error === 'object' &&
            'retryAfterMs' in error &&
            typeof error.retryAfterMs === 'number'
          )
            delay = Math.max(delay, error.retryAfterMs);
          refreshGuard.retryAt = Date.now() + delay;
        } catch {
          /* A stale list never replaces the current account's rows. */
        }
      } finally {
        refreshing = false;
        refreshGuard.busy = false;
        if (mounted)
          timer = setTimeout(() => {
            void refresh();
          }, delay);
      }
    };
    void refresh();
    return () => {
      mounted = false;
      clearTimeout(timer);
    };
  }, [userId, authGeneration, serverGeneration, recoveryRefresh]);

  const closeRecoveryRequest = useCallback(() => setActiveRecoveryRequest(null), []);
  const resolveRecoveryRequest = useCallback((requestId: string) => {
    // Terminal acknowledgements must survive list reads begun before the write.
    resolvedRecoveryRequestsRef.current.add(requestId);
    setPendingRecoveryRequests((rows) => rows.filter((row) => row.request_id !== requestId));
  }, []);

  useEffect(() => {
    // A non-2xx body is an error object, not the resource: reading it as one
    // would report "no recovery key" / "no circle" for a read that failed.
    // Each section keeps its initial state instead.
    void readOkJson<{ has_recovery_key?: unknown; created_at?: unknown }>(
      '/api/v1/mfa/recovery-key'
    ).then((data) => {
      if (!data) return;
      setHasRecoveryKey(data.has_recovery_key === true);
      setRecoveryKeyCreatedAt(typeof data.created_at === 'string' ? data.created_at : null);
    });

    void readOkJson<{ devices?: unknown }>('/api/v1/mfa/trusted-devices').then((data) => {
      if (data) setTrustedDevices(Array.isArray(data.devices) ? data.devices : []);
    });

    refreshCircleConfig();
  }, [refreshCircleConfig]);

  // Backup email state
  const [editingBackupEmail, setEditingBackupEmail] = useState(false);
  const [backupEmailDraft, setBackupEmailDraft] = useState(backupEmail || '');
  const [backupEmailError, setBackupEmailError] = useState('');

  // Stable identity: Modal re-registers its Escape listener whenever onClose
  // changes, which an inline arrow would do on every render.
  const clearActionModal = useCallback(() => setActionModal(null), []);

  // The draft-email reset is scoped to a saved/removed backup email —
  // cancelling or failing the modal leaves the draft untouched (handoff §1.2).
  const closeAcceptedAction = (accepted: ActionModalState) => {
    if (accepted.type === 'set-backup-email') setEditingBackupEmail(false);
    clearActionModal();
  };

  /**
   * Trim and validate locally (no credentials needed for a format error),
   * then hand off to the shared step-up modal. Save no longer writes
   * directly — the request happens on Confirm (handoff §1.2).
   */
  const handleSaveBackupEmail = () => {
    const trimmed = backupEmailDraft.trim();
    if (trimmed && !/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(trimmed)) {
      setBackupEmailError('Please enter a valid email address.');
      return;
    }
    setBackupEmailError('');
    if (trimmed === (backupEmail || '')) {
      setEditingBackupEmail(false);
      return;
    }
    setActionModal({ type: 'set-backup-email', pendingBackupEmail: trimmed });
  };

  function renderEmailSettings(isLocked: boolean | undefined) {
    return (
      <section className="mfa-backup-email-section" aria-labelledby="mfa-email-heading">
        <h4 id="mfa-email-heading" className="mfa-backup-email-label">
          Email verification
        </h4>
        <p className="mfa-backup-email-hint">
          {hasEmail
            ? 'Email verification is enabled.'
            : 'Add email verification for sign-in and recovery.'}
        </p>
        {!hasEmail && !isLocked && onSetupEmailSms && (
          <button type="button" className="btn btn-xs btn-secondary" onClick={onSetupEmailSms}>
            Set up email verification
          </button>
        )}
        {hasEmail && onDisableEmailSms && (
          <button
            type="button"
            className="btn btn-xs btn-danger"
            disabled={emailPhoneHardened}
            aria-describedby={emailPhoneHardened ? 'mfa-hardened-hint' : undefined}
            onClick={() => setActionModal({ type: 'disable-emailsms', disableTarget: 'email' })}
          >
            Disable email verification
          </button>
        )}
      </section>
    );
  }

  return (
    <div className="mfa-tier-selector">
      {tiers.map((tier) => {
        const {
          isActive,
          isLocked,
          cardClass,
          canAddEmail,
          isPhoneTier,
          disableTarget,
          canDisableEmailSms,
          methods,
          recoveryMethods,
          isRecoveryOnly,
        } = tierOptions(tier);
        const tierCredentials = getTierCredentials(tier, isActive, webauthnCredentials);

        return (
          <div key={tier.level} className={cardClass}>
            <div className="mfa-tier-header">
              <div className="mfa-tier-title-group">
                <h4 className="mfa-tier-name">{isPhoneTier ? 'Email / Phone' : tier.name}</h4>
                <span
                  className={`mfa-tier-level-pill ${tier.recommended ? 'mfa-tier-level-recommended' : ''}`}
                >
                  {tier.badgeLabel}
                </span>
              </div>
              {isActive && !isRecoveryOnly && <span className="mfa-tier-badge">Configured</span>}
              {isActive && isRecoveryOnly && (
                <span className="mfa-tier-badge mfa-tier-badge-recovery">Recovery Only</span>
              )}
            </div>
            <p className="mfa-tier-desc">{tier.description}</p>
            {!(tier.methodKey === 'webauthn' && isActive) && (
              <div className="mfa-tier-methods-row">
                <div className="mfa-tier-methods">
                  {methods.map((m) => (
                    <span key={m} className="mfa-tier-method">
                      {m}
                      {tier.comingSoon?.includes(m) && (
                        <>
                          {' '}
                          <span className="mfa-coming-soon">Coming soon</span>
                        </>
                      )}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* Active Authenticator App row with Rename, Reveal, Rotate, Revoke */}
            {tier.level === 'standard' && isActive && (
              <div className="mfa-credential-list">
                <div className="mfa-credential-row">
                  <div className="mfa-credential-info">
                    {editingTotpName ? (
                      <div className="mfa-totp-rename-row">
                        <input
                          type="text"
                          className="mfa-totp-rename-input"
                          maxLength={64}
                          value={totpNameDraft}
                          onChange={(e) => {
                            setTotpNameDraft(e.target.value);
                            setTotpNameError('');
                          }}
                          aria-label="Authenticator name"
                          disabled={savingTotpName}
                        />
                        <button
                          type="button"
                          className="btn btn-xs btn-primary"
                          disabled={savingTotpName}
                          onClick={() => {
                            const trimmed = totpNameDraft.trim();
                            if (!trimmed) {
                              setTotpNameError('Enter a name.');
                              return;
                            }
                            if (!onRenameTOTP) return;
                            setSavingTotpName(true);
                            void onRenameTOTP(trimmed).then((res) => {
                              setSavingTotpName(false);
                              if (!res.ok) {
                                setTotpNameError(res.error);
                                return;
                              }
                              setEditingTotpName(false);
                            });
                          }}
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          className="btn btn-xs btn-secondary"
                          disabled={savingTotpName}
                          onClick={() => {
                            setEditingTotpName(false);
                            setTotpNameDraft(authenticatorName);
                            setTotpNameError('');
                          }}
                        >
                          Cancel
                        </button>
                        {totpNameError && (
                          <FieldError id="mfa-totp-name-error">{totpNameError}</FieldError>
                        )}
                      </div>
                    ) : (
                      <div className="mfa-credential-title-row">
                        <span className="mfa-credential-name">{authenticatorName}</span>
                        <span className="mfa-kind-badge mfa-badge-totp">TOTP</span>
                        {onRenameTOTP && (
                          <button
                            type="button"
                            className="btn btn-xs btn-link"
                            onClick={() => {
                              setTotpNameDraft(authenticatorName);
                              setTotpNameError('');
                              setEditingTotpName(true);
                            }}
                          >
                            Rename
                          </button>
                        )}
                      </div>
                    )}
                    <span className="mfa-credential-meta">
                      {(() => {
                        const addedAt = totpConfirmedAt ?? totpCreatedAt;
                        return addedAt ? `Added ${new Date(addedAt).toLocaleDateString()}` : null;
                      })()}
                      {totpLastUsedAt &&
                        ` · Last used ${new Date(totpLastUsedAt).toLocaleDateString()}`}
                      {backupCodesRemaining !== undefined &&
                        ` · ${backupCodesRemaining} backup code${backupCodesRemaining === 1 ? '' : 's'} remaining`}
                    </span>
                  </div>
                  <div className="mfa-totp-actions">
                    <button
                      type="button"
                      className="btn btn-sm btn-secondary"
                      onClick={() => setShowRevealModal(true)}
                    >
                      Reveal
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-secondary"
                      onClick={() => setShowRotateModal(true)}
                    >
                      Rotate
                    </button>
                    {onResetTOTP && (
                      <button
                        type="button"
                        className="btn btn-sm btn-danger-outline"
                        aria-disabled={isSoleRealFactor ? 'true' : undefined}
                        aria-describedby={isSoleRealFactor ? 'mfa-sole-factor-hint' : undefined}
                        onClick={() => {
                          if (isSoleRealFactor) return;
                          setActionModal({ type: 'reset-totp' });
                        }}
                      >
                        Revoke
                      </button>
                    )}
                  </div>
                </div>
                {isSoleRealFactor && hasTotp && !hasWebauthn && (
                  <p id="mfa-sole-factor-hint" className="mfa-action-hint">
                    A minimum of one authenticator app, passkey, or security key is required on your
                    account for security purposes. Add another method before revoking this one, or
                    use Rotate to switch to a new app.
                  </p>
                )}
              </div>
            )}

            {/* WebAuthn credential list with server-authoritative kind badges */}
            {tier.methodKey === 'webauthn' && isActive && tierCredentials.length > 0 && (
              <div className="mfa-credential-list">
                {tierCredentials.map((cred) => {
                  const isPasskey = isPasskeyCredential(cred);
                  const disableRemove =
                    isSoleRealFactor && !hasTotp && webauthnCredentials.length === 1;
                  return (
                    <div key={cred.id} className="mfa-credential-row">
                      <div className="mfa-credential-info">
                        <div className="mfa-credential-title-row">
                          <span className="mfa-credential-name">{cred.credential_name}</span>
                          <span
                            className={`mfa-kind-badge ${isPasskey ? 'mfa-badge-passkey' : 'mfa-badge-security-key'}`}
                          >
                            {isPasskey ? 'Passkey' : 'Security Key'}
                          </span>
                          {cred.backup_eligible !== undefined && (
                            <span className="mfa-kind-badge mfa-badge-sync">
                              {cred.backup_state ? 'Synced' : 'Device-bound'}
                            </span>
                          )}
                        </div>
                        <span className="mfa-credential-meta">
                          Added {new Date(cred.created_at).toLocaleDateString()}
                          {cred.last_used_at &&
                            ` · Last used ${new Date(cred.last_used_at).toLocaleDateString()}`}
                        </span>
                      </div>
                      {onRevokeWebAuthnKey && (
                        <button
                          type="button"
                          className="btn btn-uniform btn-danger-outline"
                          aria-disabled={disableRemove ? 'true' : undefined}
                          aria-describedby={disableRemove ? 'mfa-sole-factor-hint' : undefined}
                          onClick={() => {
                            if (disableRemove) return;
                            setActionModal({
                              type: 'revoke-webauthn',
                              credentialId: cred.id,
                              credentialName: cred.credential_name,
                            });
                          }}
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  );
                })}
                {isSoleRealFactor && !hasTotp && webauthnCredentials.length === 1 && (
                  <p id="mfa-sole-factor-hint" className="mfa-action-hint">
                    A minimum of one authenticator app, passkey, or security key is required on your
                    account for security purposes. Add another method before removing this one.
                  </p>
                )}
                {webauthnCredentials.length < 10 && (
                  <button
                    type="button"
                    className="btn btn-uniform btn-secondary mfa-add-key-btn"
                    onClick={() => onSetupWebAuthn(passkeysSupported ? 'passkey' : 'hardware')}
                  >
                    + Add Passkey or Security Key
                  </button>
                )}
              </div>
            )}

            {tier.level === 'last-resort' && independent && renderEmailSettings(isLocked)}

            {/* On newer servers only a confirmed legacy SMS-only entry needs this action.
                Email and enrolled phones have their own removal controls. */}
            {tier.level === 'last-resort' &&
              (!independent || (disableTarget === 'sms' && !emailPhoneHardened)) &&
              isActive &&
              onDisableEmailSms &&
              canDisableEmailSms && (
                <div className="mfa-tier-actions">
                  <button
                    type="button"
                    className="btn btn-uniform btn-danger"
                    onClick={() => setActionModal({ type: 'disable-emailsms', disableTarget })}
                  >
                    {disableButtonLabel(disableTarget)}
                  </button>
                </div>
              )}

            {tier.level === 'last-resort' &&
              (phoneMfaSetup ?? (
                <section className="mfa-backup-email-section" aria-labelledby="mfa-phone-heading">
                  <h4 id="mfa-phone-heading" className="mfa-backup-email-label">
                    Phone verification
                  </h4>
                  <p className="mfa-backup-email-hint">
                    Phone verification is unavailable on this server. Ask an administrator to enable
                    it.
                  </p>
                </section>
              ))}

            {onToggleRecoveryOnly &&
              !emailPhoneHardened &&
              recoveryMethods.map((method) => {
                const label = recoveryLabel(isPhoneTier, method);
                const hintId = `mfa-recovery-hint-${method}`;
                return (
                  <div className="mfa-toggle-row" key={method}>
                    <div className="mfa-toggle-text">
                      <span className="mfa-recovery-only-label">{label}</span>
                      <span id={hintId} className="mfa-recovery-only-hint">
                        Use this method for account recovery and exclude it from sign-in.
                      </span>
                    </div>
                    <ToggleSwitch
                      label={label}
                      aria-describedby={hintId}
                      checked={recoveryOnlyMethods.includes(method)}
                      onChange={(checked) =>
                        setActionModal({
                          type: 'toggle-recovery-only',
                          toggleMethod: method,
                          toggleValue: checked,
                        })
                      }
                    />
                  </div>
                );
              })}

            {tier.level === 'last-resort' && onToggleRecoveryHardened && (
              <div className="mfa-toggle-row mfa-hardened-toggle">
                <div className="mfa-toggle-text">
                  <span className="mfa-recovery-only-label">Hardened Mode</span>
                  <span id="mfa-hardened-hint" className="mfa-recovery-only-hint">
                    {hardenedHint()}
                    {recoveryHardened &&
                      !emailPhoneHardened &&
                      phoneEnrolled === true &&
                      ' Your existing recovery policy still requires both codes.'}
                  </span>
                </div>
                <ToggleSwitch
                  checked={emailPhoneHardened === true}
                  disabled={!emailPhoneHardened && !pairReady}
                  onChange={(checked) =>
                    setActionModal({ type: 'toggle-hardened', toggleValue: checked })
                  }
                  label="Hardened Mode"
                  aria-describedby="mfa-hardened-hint"
                />
              </div>
            )}

            {/* Backup Email — under Email/SMS tier */}
            {tier.level === 'last-resort' && isActive && onSetBackupEmail && (
              <div className="mfa-backup-email-section">
                <label htmlFor="mfa-backup-email" className="mfa-backup-email-label">
                  Backup Email
                </label>
                <span className="mfa-backup-email-hint">
                  A secondary email for recovery if your primary email is compromised.
                </span>
                {editingBackupEmail ? (
                  <div className="mfa-backup-email-edit">
                    <input
                      id="mfa-backup-email"
                      type="email"
                      className="mfa-backup-email-input"
                      value={backupEmailDraft}
                      onChange={(e) => {
                        setBackupEmailDraft(e.target.value);
                        setBackupEmailError('');
                      }}
                      placeholder="backup@example.com"
                      aria-invalid={backupEmailError !== ''}
                      aria-describedby={
                        backupEmailError
                          ? 'mfa-backup-email-error'
                          : 'mfa-backup-email-confirm-hint'
                      }
                    />
                    <span id="mfa-backup-email-confirm-hint" className="mfa-backup-email-hint">
                      You&apos;ll confirm with your password before this is saved.
                    </span>
                    {backupEmailError && (
                      <FieldError id="mfa-backup-email-error">{backupEmailError}</FieldError>
                    )}
                    <div className="mfa-backup-email-actions">
                      <button
                        type="button"
                        className="btn btn-xs btn-primary"
                        onClick={handleSaveBackupEmail}
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        className="btn btn-xs btn-secondary"
                        onClick={() => {
                          setEditingBackupEmail(false);
                          setBackupEmailDraft(backupEmail || '');
                          setBackupEmailError('');
                        }}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="mfa-backup-email-display">
                    <button
                      type="button"
                      className="btn btn-xs btn-secondary"
                      onClick={() => {
                        setEditingBackupEmail(true);
                        setBackupEmailDraft(backupEmail || '');
                      }}
                    >
                      {backupEmail ? 'Change' : 'Add'}
                    </button>
                    <span className="mfa-backup-email-value">{backupEmail || 'Not set'}</span>
                  </div>
                )}
              </div>
            )}

            {/* Recovery-Only description for eligible but inactive tiers */}
            {tier.recoveryOnlyEligible && !isActive && !isLocked && (
              <p className="mfa-recovery-only-preview">
                Once set up, this method can be restricted to account recovery only.
              </p>
            )}

            {isLocked && (
              <div className="mfa-tier-lock-overlay">
                <span>{tier.lockReason}</span>
              </div>
            )}
            {!isLocked && (!isActive || canAddEmail) && (
              <div className="mfa-tier-actions mfa-tier-actions-left">
                {tier.level === 'standard' && (
                  <button
                    type="button"
                    className="btn btn-uniform btn-primary"
                    onClick={onSetupTOTP}
                  >
                    Set Up
                  </button>
                )}
                {tier.level === 'strong' && (
                  <button
                    type="button"
                    className="btn btn-uniform btn-primary"
                    onClick={() => onSetupWebAuthn(passkeysSupported ? 'passkey' : 'hardware')}
                  >
                    Set Up Passkey or Security Key
                  </button>
                )}
                {tier.level === 'last-resort' && !independent && onSetupEmailSms && (
                  <button
                    type="button"
                    className="btn btn-uniform btn-primary"
                    onClick={onSetupEmailSms}
                  >
                    {phoneMfaSetup ? 'Set up email' : 'Set Up'}
                  </button>
                )}
              </div>
            )}
          </div>
        );
      })}

      {/* Recovery Key Section */}
      {hasRealMFA && (
        <div
          className="mfa-tier-section"
          style={{
            marginTop: 24,
            borderTop: '1px solid var(--border-color, #2d3748)',
            paddingTop: 24,
          }}
        >
          <h4 style={{ color: 'var(--text-primary)', margin: '0 0 8px' }}>Recovery Key</h4>
          <p style={{ color: 'var(--text-secondary)', fontSize: 14, margin: '0 0 12px' }}>
            {(() => {
              if (!hasRecoveryKey) {
                return 'No recovery key configured. Without one, losing your password means losing all encrypted message history.';
              }
              const dateStr = recoveryKeyCreatedAt
                ? ` on ${new Date(recoveryKeyCreatedAt).toLocaleDateString()}`
                : '';
              return `Recovery key configured${dateStr}.`;
            })()}
          </p>
          <button
            className="btn btn-secondary"
            disabled
            title="Recovery key management will be available in a future update"
          >
            {hasRecoveryKey ? 'Regenerate Recovery Key' : 'Generate Recovery Key'}
          </button>
        </div>
      )}

      {/* Trusted Devices Section */}
      {hasRealMFA && (
        <div
          className="mfa-tier-section"
          style={{
            marginTop: 24,
            borderTop: '1px solid var(--border-color, #2d3748)',
            paddingTop: 24,
          }}
        >
          <h4 style={{ color: 'var(--text-primary)', margin: '0 0 8px' }}>Trusted Devices</h4>
          <p style={{ color: 'var(--text-secondary)', fontSize: 14, margin: '0 0 12px' }}>
            Designate this device as trusted to allow account recovery from it.
          </p>
          {trustedDevices.length > 0 && (
            <div style={{ marginBottom: 12 }}>
              {trustedDevices.map((device) => (
                <div
                  key={device.id}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    padding: '8px 0',
                    borderBottom: '1px solid var(--border-color, #2d3748)',
                  }}
                >
                  <span style={{ color: 'var(--text-primary)', fontSize: 14 }}>
                    {device.device_name}
                  </span>
                  <span style={{ color: 'var(--text-secondary)', fontSize: 12 }}>
                    {new Date(device.designated_at).toLocaleDateString()}
                  </span>
                </div>
              ))}
            </div>
          )}
          <button
            className="btn btn-secondary"
            onClick={() => {
              // Designate-device flow not yet implemented
            }}
          >
            Designate This Device
          </button>

          {recoveryRequestError && <p role="alert">{recoveryRequestError}</p>}
          <button
            className="btn btn-secondary"
            style={{ minHeight: 44 }}
            onClick={() => {
              const guard = recoveryRefreshGuardRef.current;
              if (!guard.busy && Date.now() >= guard.retryAt)
                setRecoveryRefresh((generation) => generation + 1);
            }}
          >
            Refresh recovery requests
          </button>
          {/* Pending Recovery Requests */}
          {pendingRecoveryRequests.length > 0 && (
            <div style={{ marginTop: 16 }}>
              <h5 style={{ color: 'var(--text-primary)', margin: '0 0 8px' }}>
                Pending Recovery Requests
              </h5>
              {pendingRecoveryRequests.map((req) => (
                <div
                  key={req.request_id}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    padding: '8px 0',
                  }}
                >
                  <span style={{ color: 'var(--text-secondary)', fontSize: 14 }}>
                    Request expires {new Date(req.expires_at).toLocaleTimeString()}
                  </span>
                  <button
                    className="btn btn-secondary"
                    style={{ fontSize: 12, padding: '4px 12px', minHeight: 44 }}
                    onClick={() => setActiveRecoveryRequest(req)}
                  >
                    Review
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Recovery Circle Section. Setup is paused with recovery: the server refuses
          the save, so ./RecoveryCircle is not offered until it reopens. */}
      {hasRealMFA && (
        <div
          className="mfa-tier-section"
          style={{
            marginTop: 24,
            borderTop: '1px solid var(--border-color, #2d3748)',
            paddingTop: 24,
          }}
        >
          <h4 style={{ color: 'var(--text-primary)', margin: '0 0 8px' }}>Recovery Circle</h4>
          <p style={{ color: 'var(--text-secondary)', fontSize: 14, margin: '0 0 12px' }}>
            {circleConfig?.has_circle
              ? "Recovery Circle is temporarily paused. Your saved contacts are retained, but you can't use or change them for now. Use another recovery method."
              : "Recovery Circle is temporarily paused, so you can't set one up for now. Use another recovery method."}
          </p>
          {circleConfig?.has_circle && (
            <p style={{ color: 'var(--text-secondary)', fontSize: 14, margin: '0 0 12px' }}>
              Saved configuration: {circleConfig.threshold_k} of {circleConfig.total_shares_n}{' '}
              contacts.
            </p>
          )}
          {circleConfig?.has_circle && circleConfig.contacts && (
            <div style={{ marginBottom: 12 }}>
              {circleConfig.contacts.map((c) => (
                <span
                  key={c.username}
                  style={{ color: 'var(--text-primary)', fontSize: 13, marginRight: 8 }}
                >
                  @{c.username}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Recovery Approval Modal */}
      {activeRecoveryRequest && (
        <RecoveryApprovalModal
          key={activeRecoveryRequest.request_id}
          request={activeRecoveryRequest}
          onClose={closeRecoveryRequest}
          onResolved={resolveRecoveryRequest}
        />
      )}

      {/* Action confirmation modal — reused by all six action types (handoff
          §1.1), on ui/Modal for dialog semantics (role, Tab trap, Escape, focus
          return). Mounted per open, so each starts from empty credentials. */}
      {actionModal && (
        <ActionModal
          modal={actionModal}
          backupEmail={backupEmail}
          backupCodesRemaining={backupCodesRemaining}
          handlers={{
            onToggleRecoveryOnly,
            onToggleRecoveryHardened,
            onResetTOTP,
            onRevokeWebAuthnKey,
            onDisableEmailSms,
            onSetBackupEmail,
          }}
          onClose={clearActionModal}
          onAccepted={closeAcceptedAction}
        />
      )}
      {/* Reveal Current TOTP Token Modal */}
      {showRevealModal && (
        <React.Suspense fallback={null}>
          <TOTPRevealModal
            authenticatorName={authenticatorName}
            onClose={() => setShowRevealModal(false)}
            onVerified={onRefreshMFAStatus}
          />
        </React.Suspense>
      )}

      {/* Rotate TOTP Token Modal */}
      {showRotateModal && (
        <React.Suspense fallback={null}>
          <TOTPRotateModal
            currentName={authenticatorName}
            hasWebauthn={hasWebauthn}
            emailEnabled={hasEmail}
            phoneEnabled={phoneEnrolled === true}
            backupCodesRemaining={backupCodesRemaining}
            onComplete={() => {
              setShowRotateModal(false);
              onRefreshMFAStatus?.();
            }}
            onClose={() => setShowRotateModal(false)}
          />
        </React.Suspense>
      )}
    </div>
  );
};

export default MFATierSelector;
