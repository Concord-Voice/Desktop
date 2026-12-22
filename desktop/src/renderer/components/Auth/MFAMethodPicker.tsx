import React from 'react';
import KeyIcon from './icons/KeyIcon';
import PhoneIcon from './icons/PhoneIcon';

/** MFA method categories in priority order (highest security first) */
export type MFAMethodCategory =
  'webauthn' | 'totp' | 'phone' | 'email-phone' | 'email-sms' | 'backup';

const METHOD_SUBTITLES = {
  totp: 'Enter the 6-digit code from your authenticator app',
  backup: 'Enter one of your backup codes',
  webauthn: 'Use your security key or biometrics',
  'email-phone': 'Step 1 of 2: enter the code sent to your email',
  'email-sms': 'Enter the verification code sent to you',
} as const;

export function mfaMethodSubtitle(
  mode: MFAMethodCategory | 'method-select',
  unavailable: boolean,
  phonePrompt: string
): string {
  if (unavailable) return 'No verification method is available';
  if (mode === 'method-select') return 'Select a verification method';
  if (mode === 'phone') return phonePrompt;
  return METHOD_SUBTITLES[mode];
}

// Keep the selected method paired while advancing only its visible step.
// Both sign-in surfaces must stop email delivery before activating the phone.
export function getVerificationPanel(
  mode: MFAMethodCategory | 'method-select',
  emailVerified: boolean,
  unavailable: boolean,
  phonePrompt: string,
  pairedPhonePrompt: string
) {
  const secondStep = mode === 'email-phone' && emailVerified;
  return {
    emailMode: secondStep ? ('method-select' as const) : mode,
    showPairedEmail: mode === 'email-phone' && !emailVerified,
    phoneActive: mode === 'phone' || secondStep,
    subtitle: secondStep ? pairedPhonePrompt : mfaMethodSubtitle(mode, unavailable, phonePrompt),
  };
}

interface MethodOption {
  category: MFAMethodCategory;
  label: string;
  description: string;
  icon: React.ReactNode;
}

const ALL_METHODS: MethodOption[] = [
  {
    category: 'webauthn',
    label: 'Security Key / Biometrics',
    description: 'Hardware key, fingerprint, or face recognition',
    icon: <KeyIcon />,
  },
  {
    category: 'totp',
    label: 'Authenticator App',
    description: '6-digit code from your authenticator',
    icon: <PhoneIcon />,
  },
  {
    category: 'phone',
    label: 'Phone Code',
    description: 'Verification code sent to your phone',
    icon: <PhoneIcon />,
  },
  {
    category: 'email-phone',
    label: 'Email + phone verification',
    description: 'Verify your email, then choose how to receive a phone code',
    icon: (
      <svg
        aria-hidden="true"
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      >
        <path d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
        <path d="M18 15v4m-2-2h4" />
      </svg>
    ),
  },
  {
    category: 'email-sms',
    label: 'Email / SMS Code',
    description: 'Verification code sent to your email or phone',
    icon: (
      <svg
        aria-hidden="true"
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      >
        <path d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
      </svg>
    ),
  },
  {
    category: 'backup',
    label: 'Backup Code',
    description: 'One-time use recovery code',
    icon: (
      <svg
        aria-hidden="true"
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      >
        <path d="M9 12h6m-3-3v6m-7 4h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
      </svg>
    ),
  },
];

/** Security priority: higher index = lower security */
const PRIORITY: MFAMethodCategory[] = [
  'webauthn',
  'totp',
  'phone',
  'email-phone',
  'email-sms',
  'backup',
];

/** Maps raw server method strings to our categories.
 *
 * `phoneEligible` is deliberately tri-state. Older step-up callers omit it
 * and retain the legacy combined email/SMS category. Sign-in and SSO provide
 * it: `true` means a challenge-specific phone offer survived validation, and
 * `false` means SMS is not a usable factor for this challenge.
 */
function methodToCategory(
  method: string,
  phoneEligible: boolean | undefined
): MFAMethodCategory | null {
  switch (method) {
    case 'webauthn':
      return 'webauthn';
    case 'totp':
      return 'totp';
    case 'email_phone':
      return phoneEligible ? 'email-phone' : null;
    case 'email':
      return 'email-sms';
    case 'sms':
      if (phoneEligible === undefined) return 'email-sms';
      return phoneEligible ? 'phone' : null;
    default:
      return null;
  }
}

/** Given available server methods, returns available categories in priority order.
 *  excludeMethods: optional list of raw method strings to exclude (e.g. recovery-only methods).
 *
 *  Backup codes belong to the authenticator app: the server tries one only while
 *  TOTP is set up, and refuses them at sign-in while TOTP is recovery-only
 *  (#3563). So they are offered only when `methods` names `totp` (picker spec
 *  C16, C50). A sign-in challenge leaves a recovery-only TOTP out of `methods`,
 *  which takes its backup codes with it; a step-up list still names it, so
 *  excluding `totp` there keeps the backup codes. Step-up accepts a
 *  recovery-only TOTP too, so when excluding leaves nothing, `totp` stays. */
export function getAvailableCategories(
  methods: string[],
  excludeMethods?: string[],
  phoneEligible?: boolean
): MFAMethodCategory[] {
  const excluded = excludeMethods ? new Set(excludeMethods) : null;
  const categories = new Set<MFAMethodCategory>();
  for (const m of methods) {
    if (excluded?.has(m)) continue;
    const cat = methodToCategory(m, phoneEligible);
    if (cat) categories.add(cat);
  }
  if (methods.includes('totp')) {
    if (categories.size === 0) categories.add('totp');
    categories.add('backup');
  }
  return PRIORITY.filter((p) => categories.has(p));
}

/** Returns the highest-security category available */
export function getDefaultMethod(
  methods: string[],
  excludeMethods?: string[],
  phoneEligible?: boolean
): MFAMethodCategory {
  const available = getAvailableCategories(methods, excludeMethods, phoneEligible);
  return available[0] || 'totp';
}

/** The server's advisory default, only when this exact challenge still offers it. */
export function getPreferredMethod(
  methods: string[],
  serverDefault: string | null | undefined,
  excludeMethods?: string[],
  phoneEligible?: boolean
): MFAMethodCategory {
  const available = getAvailableCategories(methods, excludeMethods, phoneEligible);
  const preferred =
    typeof serverDefault === 'string' && methods.includes(serverDefault)
      ? methodToCategory(serverDefault, phoneEligible)
      : null;
  return preferred && available.includes(preferred) ? preferred : available[0] || 'totp';
}

interface MFAMethodPickerProps {
  methods: string[];
  currentMethod: MFAMethodCategory;
  onSelect: (method: MFAMethodCategory) => void;
  onCancel?: () => void;
  excludeMethods?: string[];
  /** Present only on sign-in / SSO challenges with a validated phone offer. */
  phoneEligible?: boolean;
}

const MFAMethodPicker: React.FC<MFAMethodPickerProps> = ({
  methods,
  currentMethod,
  onSelect,
  onCancel,
  excludeMethods,
  phoneEligible,
}) => {
  const available = getAvailableCategories(methods, excludeMethods, phoneEligible);
  const options = ALL_METHODS.filter((m) => available.includes(m.category)).map((option) =>
    option.category === 'email-sms' && available.includes('phone')
      ? { ...option, label: 'Email Code', description: 'Verification code sent to your email' }
      : option
  );

  return (
    <div className="mfa-method-picker">
      <h4 className="mfa-method-picker-title">Choose verification method</h4>
      <div className="mfa-method-picker-list">
        {options.map((opt) => (
          <button
            key={opt.category}
            type="button"
            className={`mfa-method-picker-option ${opt.category === currentMethod ? 'mfa-method-picker-active' : ''}`}
            onClick={() => onSelect(opt.category)}
          >
            <span className="mfa-method-picker-icon">{opt.icon}</span>
            <span className="mfa-method-picker-text">
              <span className="mfa-method-picker-label">{opt.label}</span>
              <span className="mfa-method-picker-desc">{opt.description}</span>
            </span>
          </button>
        ))}
      </div>
      {onCancel && (
        <button type="button" className="totp-backup-link" onClick={onCancel}>
          Cancel
        </button>
      )}
    </div>
  );
};

export default MFAMethodPicker;
