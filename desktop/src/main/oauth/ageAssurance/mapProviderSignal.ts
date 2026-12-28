// Pure mapper from raw Apple/Google age-band signals to Concord booleans (Desktop#50).
// Delegates threshold evaluation to shared evaluateAge.ts so 16+/18+ live in one place.
// Straddling bands (e.g. 13-17) degrade cleanly to DOB attestation rather than risking
// false permanent account disablement.
import { evaluateAge } from '../../../shared/evaluateAge';
import type { AppleDeclaredAgeRangeSignal, GooglePlayAgeSignal, ProviderAgeSignal } from './types';

export type MappedProviderAge =
  | {
      readonly status: 'mapped';
      readonly validAge: boolean;
      readonly nsfwAuth: boolean;
      readonly parentalSupervision?: boolean;
    }
  | { readonly status: 'unavailable'; readonly reason: 'ambiguous_signal' | 'invalid_signal' };

function isValidBound(value: number | null): boolean {
  return value === null || (Number.isInteger(value) && value >= 0);
}

function validateBounds(lower: number | null, upper: number | null): boolean {
  if (!isValidBound(lower) || !isValidBound(upper)) return false;
  if (lower === null && upper === null) return false;
  if (lower !== null && upper !== null && lower > upper) return false;
  return true;
}

function evaluateBoundedRange(
  lower: number | null,
  upper: number | null,
  parentalSupervision: boolean | undefined,
  now: Date
): MappedProviderAge {
  if (!validateBounds(lower, upper)) {
    return { status: 'unavailable', reason: 'invalid_signal' };
  }

  // Provably underage (e.g. 0-12, 13-15).
  if (upper !== null && upper < 16) {
    const evaluated = evaluateAge({ kind: 'ageBand', minAge: upper }, now);
    return {
      status: 'mapped',
      validAge: evaluated.validAge,
      nsfwAuth: evaluated.nsfwAuth && parentalSupervision !== true,
      ...(parentalSupervision !== undefined ? { parentalSupervision } : {}),
    };
  }

  // Straddles 16 (e.g. 13-17, or unknown lower with upper >= 16 / null): degrade to DOB.
  if (lower === null || lower < 16) {
    return { status: 'unavailable', reason: 'ambiguous_signal' };
  }

  // Provably >= 16 (16-17 -> validAge=true, nsfwAuth=false; 18+ -> both true unless supervised).
  const evaluated = evaluateAge({ kind: 'ageBand', minAge: lower }, now);
  return {
    status: 'mapped',
    validAge: evaluated.validAge,
    nsfwAuth: evaluated.nsfwAuth && parentalSupervision !== true,
    ...(parentalSupervision !== undefined ? { parentalSupervision } : {}),
  };
}

function mapAppleSignal(signal: AppleDeclaredAgeRangeSignal, now: Date): MappedProviderAge {
  return evaluateBoundedRange(
    signal.lowerBound,
    signal.upperBound,
    signal.parentalSupervision,
    now
  );
}

function mapGoogleSignal(signal: GooglePlayAgeSignal, now: Date): MappedProviderAge {
  switch (signal.ageRangeSource) {
    case 'supervised_approval_denied':
      return {
        status: 'mapped',
        validAge: false,
        nsfwAuth: false,
        parentalSupervision: true,
      };
    case 'unknown':
      if (!validateBounds(signal.ageLower, signal.ageUpper)) {
        return { status: 'unavailable', reason: 'invalid_signal' };
      }
      if (signal.ageUpper !== null && signal.ageUpper < 16) {
        return evaluateBoundedRange(signal.ageLower, signal.ageUpper, undefined, now);
      }
      return { status: 'unavailable', reason: 'ambiguous_signal' };
    case 'supervised':
    case 'supervised_approval_pending':
      return evaluateBoundedRange(signal.ageLower, signal.ageUpper, true, now);
    case 'verified':
    case 'declared':
      return evaluateBoundedRange(signal.ageLower, signal.ageUpper, false, now);
    default:
      return { status: 'unavailable', reason: 'invalid_signal' };
  }
}

export function mapProviderAgeSignal(signal: ProviderAgeSignal, now: Date): MappedProviderAge {
  if (signal.kind === 'apple_declared_age_range') {
    return mapAppleSignal(signal, now);
  }
  return mapGoogleSignal(signal, now);
}
