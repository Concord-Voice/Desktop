// Production default age-assurance adapters (Desktop#50).
// - Apple DeclaredAgeRange is a native macOS 26+ Swift/AppKit framework with no OIDC claim.
// - Google Play Age Signals is strictly an Android / Google Play Services SDK.
// Both degrade cleanly to DOB attestation until a native platform bridge is wired.
import type { AgeAssuranceProviderAdapter } from './types';

export const defaultAppleAgeAssuranceAdapter: AgeAssuranceProviderAdapter = {
  fetchAgeSignal: () => Promise.resolve({ status: 'unavailable', reason: 'platform_unsupported' }),
};

export const defaultGoogleAgeAssuranceAdapter: AgeAssuranceProviderAdapter = {
  fetchAgeSignal: () => Promise.resolve({ status: 'unavailable', reason: 'platform_unsupported' }),
};
