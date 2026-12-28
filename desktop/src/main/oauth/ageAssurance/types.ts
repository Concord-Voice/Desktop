// Main-process-only raw provider age-signal types and adapter interface (Desktop#50).
// NEVER re-export these types from src/shared/ or src/preload/ so raw provider tokens
// and age bounds cannot cross IPC.
import type { AgeAssuranceProvider } from '../../../shared/sso';

export type { AgeAssuranceProvider };

export interface AppleDeclaredAgeRangeSignal {
  readonly kind: 'apple_declared_age_range';
  /** Inclusive lower bound (e.g. 0, 13, 16, 18), or null if unspecified. */
  readonly lowerBound: number | null;
  /** Inclusive upper bound (e.g. 12, 15, 17), or null for open-ended (18+). */
  readonly upperBound: number | null;
  /** Family Sharing / parental supervision flag when reported. */
  readonly parentalSupervision?: boolean;
  /** Optional raw framework payload/token; discarded immediately after evaluation. */
  readonly rawToken?: string;
}

export type GoogleAgeRangeSource =
  | 'verified'
  | 'supervised'
  | 'supervised_approval_pending'
  | 'supervised_approval_denied'
  | 'declared'
  | 'unknown';

export interface GooglePlayAgeSignal {
  readonly kind: 'google_play_age_signals';
  /** Inclusive lower bound (e.g. 0, 13, 16, 18), or null if unknown. */
  readonly ageLower: number | null;
  /** Inclusive upper bound (e.g. 12, 15, 17), or null for open-ended (18+). */
  readonly ageUpper: number | null;
  readonly ageRangeSource: GoogleAgeRangeSource;
  /** Optional raw Play Age Signals token/response; discarded immediately. */
  readonly rawToken?: string;
}

export type ProviderAgeSignal = AppleDeclaredAgeRangeSignal | GooglePlayAgeSignal;

export type AgeAssuranceUnavailableReason =
  | 'platform_unsupported'
  | 'entitlement_unavailable'
  | 'user_declined'
  | 'provider_unavailable'
  | 'ambiguous_signal'
  | 'invalid_signal';

export type AgeAssuranceFetchOutcome =
  | { readonly status: 'available'; readonly signal: ProviderAgeSignal }
  | { readonly status: 'unavailable'; readonly reason: AgeAssuranceUnavailableReason };

export interface AgeAssuranceFetchContext {
  readonly provider: AgeAssuranceProvider;
  readonly signal: AbortSignal;
}

export interface AgeAssuranceProviderAdapter {
  fetchAgeSignal(ctx: AgeAssuranceFetchContext): Promise<AgeAssuranceFetchOutcome>;
}
