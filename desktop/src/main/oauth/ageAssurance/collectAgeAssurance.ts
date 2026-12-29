// Shared main-process collector for Apple/Google SSO age assurance (Desktop#50).
// Evaluates the raw provider signal immediately, hashes verified `sub`, and discards
// both the raw signal (incl. rawToken & numeric bounds) and raw `sub` inside this call frame.
// Never throws and never logs sensitive material.
import type { PendingSSOAgeAssurance } from '../../../shared/sso';
import { mapProviderAgeSignal } from './mapProviderSignal';
import { computeSubjectHash } from './subjectHash';
import type { AgeAssuranceProvider, AgeAssuranceProviderAdapter } from './types';

export interface CollectAgeAssuranceInput {
  readonly provider: AgeAssuranceProvider;
  readonly verifiedSub: string;
  readonly adapter: AgeAssuranceProviderAdapter;
  readonly signal: AbortSignal;
  readonly now?: () => Date;
}

export async function collectAgeAssurance(
  input: CollectAgeAssuranceInput
): Promise<PendingSSOAgeAssurance | null> {
  if (
    input.signal.aborted ||
    typeof input.verifiedSub !== 'string' ||
    input.verifiedSub.length === 0
  ) {
    return null;
  }

  let outcome;
  try {
    outcome = await input.adapter.fetchAgeSignal({
      provider: input.provider,
      signal: input.signal,
    });
  } catch {
    if (!input.signal.aborted) {
      // Fixed token-free message only — never log the caught error object.
      console.warn('[ageAssurance] provider unavailable');
    }
    return null;
  }

  if (input.signal.aborted || outcome.status !== 'available') {
    return null;
  }

  const nowDate = input.now ? input.now() : new Date();
  const mapped = mapProviderAgeSignal(outcome.signal, nowDate);
  if (mapped.status !== 'mapped') {
    return null;
  }

  const subHash = computeSubjectHash(input.provider, input.verifiedSub);
  const assuredDate = nowDate.toISOString().slice(0, 10);

  return {
    provider: input.provider,
    validAge: mapped.validAge,
    nsfwAuth: mapped.nsfwAuth,
    assuredDate,
    subHash,
    ...(mapped.parentalSupervision !== undefined
      ? { parentalSupervision: mapped.parentalSupervision }
      : {}),
  };
}
