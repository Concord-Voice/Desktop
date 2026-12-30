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

export function validateRegistrationFields(
  formData: RegistrationFormData,
  policy: EffectiveRegistrationPolicy
): RegistrationFormErrors {
  const errors: RegistrationFormErrors = {};
  const vis = getRegistrationFieldVisibility(policy);

  if (vis.showEmail) {
    const trimmedEmail = formData.email.trim();
    if (vis.requireEmail && !trimmedEmail) {
      errors.email = 'Email is required';
    } else if (trimmedEmail && !EMAIL_RE.test(trimmedEmail)) {
      errors.email = 'Invalid email format';
    }
  }

  if (vis.showServiceInvite && !formData.serviceInviteCode.trim()) {
    errors.serviceInviteCode = 'Service invite code is required';
  }

  if (!formData.username) {
    errors.username = 'Username is required';
  } else if (formData.username.length < 3 || formData.username.length > 32) {
    errors.username = 'Username must be 3-32 characters';
  } else if (!USERNAME_RE.test(formData.username)) {
    errors.username =
      'Letters, numbers, periods, underscores, and hyphens only. Must start and end with a letter or number.';
  } else if (/[._-]{2,}/.test(formData.username)) {
    errors.username =
      'Username cannot contain consecutive special characters (periods, underscores, hyphens).';
  }

  if (!formData.password) {
    errors.password = 'Password is required';
  } else if (formData.password.length < 12) {
    errors.password = 'Password must be at least 12 characters';
  }

  if (!formData.confirmPassword) {
    errors.confirmPassword = 'Please confirm your password';
  } else if (formData.password !== formData.confirmPassword) {
    errors.confirmPassword = 'Passwords do not match';
  }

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

export function buildRegistrationRequestBody(
  formData: RegistrationFormData,
  policy: EffectiveRegistrationPolicy,
  keys: {
    publicKeyBase64: string;
    wrappedPrivateKey: string;
    keyDerivationSalt: string;
    keyDerivationAlg: string;
  }
): Record<string, unknown> {
  const vis = getRegistrationFieldVisibility(policy);
  const body: Record<string, unknown> = {
    username: formData.username,
    password: formData.password,
    public_key: keys.publicKeyBase64,
    wrapped_private_key: keys.wrappedPrivateKey,
    key_derivation_salt: keys.keyDerivationSalt,
    key_derivation_alg: keys.keyDerivationAlg,
  };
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
