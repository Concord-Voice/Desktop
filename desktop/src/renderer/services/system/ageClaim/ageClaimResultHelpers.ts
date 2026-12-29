import type { AgeAssuranceProvider, AgeClaimKind, ObligationLevel } from '../../../../shared/age';
import type { AgeClaimResult, AgeClaimSuccess } from './ageClaimService';

export interface AgeClaimStatusMetadata {
  claimSource?: AgeClaimKind;
  assuranceProvider?: AgeAssuranceProvider;
  assuredDate?: string;
  lastChange?: string;
  conflictFlag?: boolean;
  jurisdictionObligation?: ObligationLevel;
}

export function isAccountDisabledResult(result: AgeClaimResult): boolean {
  return (result.ok && !result.validAge) || (!result.ok && result.code === 'account_disabled');
}

export function toAgeStatusMetadata(result: AgeClaimSuccess): AgeClaimStatusMetadata {
  const meta: AgeClaimStatusMetadata = {};
  if (result.claimSource !== undefined) meta.claimSource = result.claimSource;
  if (result.assuranceProvider !== undefined) meta.assuranceProvider = result.assuranceProvider;
  if (result.assuredDate !== undefined) meta.assuredDate = result.assuredDate;
  if (result.lastChange !== undefined) meta.lastChange = result.lastChange;
  if (result.conflictFlag !== undefined) meta.conflictFlag = result.conflictFlag;
  if (result.jurisdictionObligation !== undefined) {
    meta.jurisdictionObligation = result.jurisdictionObligation;
  }
  return meta;
}
