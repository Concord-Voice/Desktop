import type { AuthText } from '../../utils/crypto/splitCredential';
import { passwordProblem } from '../../services/auth/passwordProof';
import type { EffectiveRegistrationPolicy } from '../../stores/ui/clientConfigStore';

export interface RegistrationFormData {
  email: string;
  username: string;
  password: string;
  confirmPassword: string;
  serviceInviteCode: string;
  ageConfirmed: boolean;
  termsAccepted: boolean;
  privacyAccepted: boolean;
}

export interface RegistrationFormErrors {
  email?: string;
  username?: string;
  password?: string;
  confirmPassword?: string;
  serviceInviteCode?: string;
  ageConfirmed?: string;
  termsAccepted?: string;
  privacyAccepted?: string;
  general?: string;
}

const EMAIL_RE = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/;
const USERNAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]*[a-zA-Z0-9]$/;

export interface RegistrationFieldVisibility {
  showEmail: boolean;
  requireEmail: boolean;
  emailLabel: string;
  showServiceInvite: boolean;
  showAgeCheckbox: boolean;
  showTermsCheckbox: boolean;
  showPrivacyCheckbox: boolean;
  showLegalFooter: boolean;
  dividerLabel: string;
}

export function getRegistrationFieldVisibility(
  policy: EffectiveRegistrationPolicy
): RegistrationFieldVisibility {
  const showTermsCheckbox = !policy.isSelfHosted || policy.hasServerTermsUrl;
  const showPrivacyCheckbox = !policy.isSelfHosted || policy.hasServerPrivacyPolicyUrl;
  return {
    showEmail: policy.emailPolicy !== 'disabled',
    requireEmail: policy.emailPolicy === 'required',
    emailLabel: policy.emailPolicy === 'optional' ? 'Email (optional)' : 'Email',
    showServiceInvite: policy.serviceInviteRequired,
    showAgeCheckbox: policy.agePolicy === 'enabled',
    showTermsCheckbox,
    showPrivacyCheckbox,
    showLegalFooter: showTermsCheckbox || showPrivacyCheckbox,
    dividerLabel:
      policy.emailPolicy === 'disabled' ? 'or sign up with username' : 'or sign up with email',
  };
}

function validateEmailField(email: string, vis: RegistrationFieldVisibility): string | undefined {
  if (!vis.showEmail) return undefined;
  const trimmed = email.trim();
  if (vis.requireEmail && !trimmed) return 'Email is required';
  if (trimmed && !EMAIL_RE.test(trimmed)) return 'Invalid email format';
  return undefined;
}

function validateUsernameField(username: string): string | undefined {
  if (!username) return 'Username is required';
  if (username.length < 3 || username.length > 32) return 'Username must be 3-32 characters';
  if (!USERNAME_RE.test(username)) {
    return 'Letters, numbers, periods, underscores, and hyphens only. Must start and end with a letter or number.';
  }
  if (/[._-]{2,}/.test(username)) {
    return 'Username cannot contain consecutive special characters (periods, underscores, hyphens).';
  }
  return undefined;
}

function validatePasswordFields(
  password: string,
  confirmPassword: string
): Pick<RegistrationFormErrors, 'password' | 'confirmPassword'> {
  const errors: Pick<RegistrationFormErrors, 'password' | 'confirmPassword'> = {};
  if (!password) {
    errors.password = 'Password is required'; // pragma: allowlist secret
  } else {
    const problem = passwordProblem(password);
    if (problem) errors.password = problem;
  }
  if (!confirmPassword) {
    errors.confirmPassword = 'Please confirm your password'; // pragma: allowlist secret
  } else if (password !== confirmPassword) {
    errors.confirmPassword = 'Passwords do not match'; // pragma: allowlist secret
  }
  return errors;
}

function validateConsentFields(
  formData: RegistrationFormData,
  vis: RegistrationFieldVisibility
): Pick<RegistrationFormErrors, 'ageConfirmed' | 'termsAccepted' | 'privacyAccepted'> {
  const errors: Pick<RegistrationFormErrors, 'ageConfirmed' | 'termsAccepted' | 'privacyAccepted'> =
    {};
  if (vis.showAgeCheckbox && !formData.ageConfirmed) {
    errors.ageConfirmed = 'You must confirm you are at least 16 years old';
  }
  if (vis.showTermsCheckbox && !formData.termsAccepted) {
    errors.termsAccepted = 'You must accept the Terms of Service';
  }
  if (vis.showPrivacyCheckbox && !formData.privacyAccepted) {
    errors.privacyAccepted = 'You must accept the Privacy Policy';
  }
  return errors;
}

export function validateRegistrationFields(
  formData: RegistrationFormData,
  policy: EffectiveRegistrationPolicy
): RegistrationFormErrors {
  const vis = getRegistrationFieldVisibility(policy);
  const errors: RegistrationFormErrors = {
    ...validatePasswordFields(formData.password, formData.confirmPassword),
    ...validateConsentFields(formData, vis),
  };
  const emailErr = validateEmailField(formData.email, vis);
  if (emailErr) errors.email = emailErr;
  if (vis.showServiceInvite && !formData.serviceInviteCode.trim()) {
    errors.serviceInviteCode = 'Service invite code is required';
  }
  const usernameErr = validateUsernameField(formData.username);
  if (usernameErr) errors.username = usernameErr;
  return errors;
}

/** `credential` has every field that comes from the password; the password itself never goes out. */
export function buildRegistrationRequestBody(
  formData: RegistrationFormData,
  policy: EffectiveRegistrationPolicy,
  credential: Readonly<Record<string, string>> & { readonly password: AuthText }
): Record<string, unknown> {
  const vis = getRegistrationFieldVisibility(policy);
  const body: Record<string, unknown> = { username: formData.username, ...credential };
  const trimmedEmail = formData.email.trim();
  if (vis.showEmail && trimmedEmail) {
    body.email = trimmedEmail;
  }
  const trimmedInvite = formData.serviceInviteCode.trim();
  if (trimmedInvite) {
    body.service_invite_code = trimmedInvite;
  }
  if (vis.showAgeCheckbox) {
    body.age_confirmation = formData.ageConfirmed;
  }
  if (vis.showTermsCheckbox) {
    body.terms_accepted = formData.termsAccepted;
  }
  if (vis.showPrivacyCheckbox) {
    body.privacy_accepted = formData.privacyAccepted;
  }
  return body;
}
