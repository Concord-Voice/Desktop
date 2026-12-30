import { describe, expect, it } from 'vitest';
import {
  DEFAULT_AGE_JURISDICTION_POLICY,
  resolveJurisdictionObligation,
  type AgeJurisdictionPolicy,
  type JurisdictionEstimateInput,
  type NegativeCertificationResponse,
} from '@/shared/age';

const ALLOWED_KEYS = new Set([
  'obligationLevel',
  'confidence',
  'obligationSources',
  'conflictFlag',
  'vpnFlagged',
  'requiresNegativeCertification',
  'gateAction',
  'verifierUrl',
  'policyVersion',
]);

function assertNoLocationLeak(result: Record<string, unknown>) {
  for (const key of Object.keys(result)) {
    expect(ALLOWED_KEYS.has(key)).toBe(true);
  }
  const serialized = JSON.stringify(result);
  for (const forbidden of [
    'countryCode',
    'regionCode',
    'timezone',
    'US-TX',
    'US-UT',
    'US-LA',
    '"AU"',
    '"SG"',
    '"CA"',
    '"US"',
    '"TX"',
    '"NY"',
  ]) {
    expect(serialized).not.toContain(forbidden);
  }
}

describe('resolveJurisdictionObligation', () => {
  it.each<{
    label: string;
    input: JurisdictionEstimateInput;
    level: 0 | 1 | 2;
    confidence: 'high' | 'medium' | 'low';
    conflict: boolean;
    requiresCert: boolean;
    gate: 'checkbox' | 'age_signal_required' | 'level_2_block' | 'level_2_redirect';
  }>([
    {
      label: 'L0/noVPN/unanswered',
      input: { countryCode: 'CA', vpnDetected: false, negativeCertification: 'unanswered' },
      level: 0,
      confidence: 'high',
      conflict: false,
      requiresCert: false,
      gate: 'checkbox',
    },
    {
      label: 'L0/VPN/unanswered does not escalate to L2',
      input: { countryCode: 'CA', vpnDetected: true, negativeCertification: 'unanswered' },
      level: 0,
      confidence: 'low',
      conflict: false,
      requiresCert: true,
      gate: 'checkbox',
    },
    {
      label: 'L0/VPN/certified',
      input: {
        countryCode: 'CA',
        vpnDetected: true,
        negativeCertification: 'certified_non_resident',
      },
      level: 0,
      confidence: 'medium',
      conflict: false,
      requiresCert: false,
      gate: 'checkbox',
    },
    {
      label: 'L1/noVPN/certified conflicts conservatively',
      input: {
        countryCode: 'US',
        regionCode: 'TX',
        vpnDetected: false,
        negativeCertification: 'certified_non_resident',
      },
      level: 1,
      confidence: 'low',
      conflict: true,
      requiresCert: false,
      gate: 'age_signal_required',
    },
    {
      label: 'L2/noVPN/unanswered blocks',
      input: { countryCode: 'AU', vpnDetected: false, negativeCertification: 'unanswered' },
      level: 2,
      confidence: 'high',
      conflict: false,
      requiresCert: false,
      gate: 'level_2_block',
    },
    {
      label: 'L2/noVPN/certified conflicts conservatively',
      input: {
        countryCode: 'SG',
        vpnDetected: false,
        negativeCertification: 'certified_non_resident',
      },
      level: 2,
      confidence: 'low',
      conflict: true,
      requiresCert: false,
      gate: 'level_2_block',
    },
    {
      label: 'US ambiguous/noVPN/unanswered requires cert',
      input: {
        countryCode: 'US',
        regionCode: null,
        vpnDetected: false,
        negativeCertification: 'unanswered',
      },
      level: 0,
      confidence: 'low',
      conflict: false,
      requiresCert: true,
      gate: 'checkbox',
    },
    {
      label: 'US ambiguous/noVPN/declined escalates to L1',
      input: {
        countryCode: 'US',
        regionCode: null,
        vpnDetected: false,
        negativeCertification: 'declined_or_resident',
      },
      level: 1,
      confidence: 'medium',
      conflict: false,
      requiresCert: false,
      gate: 'age_signal_required',
    },
    {
      label: 'US ambiguous/VPN/declined escalates to L2',
      input: {
        countryCode: 'US',
        regionCode: null,
        vpnDetected: true,
        negativeCertification: 'declined_or_resident',
      },
      level: 2,
      confidence: 'low',
      conflict: false,
      requiresCert: false,
      gate: 'level_2_block',
    },
    {
      label: 'unknown/noVPN/unanswered requires cert',
      input: { countryCode: null, vpnDetected: false, negativeCertification: 'unanswered' },
      level: 0,
      confidence: 'low',
      conflict: false,
      requiresCert: true,
      gate: 'checkbox',
    },
    {
      label: 'unknown/noVPN/declined escalates to L2',
      input: {
        countryCode: null,
        vpnDetected: false,
        negativeCertification: 'declined_or_resident',
      },
      level: 2,
      confidence: 'low',
      conflict: false,
      requiresCert: false,
      gate: 'level_2_block',
    },
  ])('$label', (row) => {
    const result = resolveJurisdictionObligation(row.input);
    expect(result.obligationLevel).toBe(row.level);
    expect(result.confidence).toBe(row.confidence);
    expect(result.conflictFlag).toBe(row.conflict);
    expect(result.requiresNegativeCertification).toBe(row.requiresCert);
    expect(result.gateAction).toBe(row.gate);
    assertNoLocationLeak(result as unknown as Record<string, unknown>);
  });

  it('fails closed on unsafe redirect URLs even when bypassing Zod', () => {
    const redirectPolicy: AgeJurisdictionPolicy = {
      ...DEFAULT_AGE_JURISDICTION_POLICY,
      level_2_policy: { action: 'redirect', verifier_url: 'https://verify.example.com/age' },
    };
    const redirected = resolveJurisdictionObligation(
      { countryCode: 'AU', vpnDetected: false, negativeCertification: 'unanswered' },
      redirectPolicy
    );
    expect(redirected.gateAction).toBe('level_2_redirect');
    expect(redirected.verifierUrl).toBe('https://verify.example.com/age');

    const unsafePolicy = {
      ...DEFAULT_AGE_JURISDICTION_POLICY,
      level_2_policy: { action: 'redirect', verifier_url: 'http://evil.example.com' },
    } as unknown as AgeJurisdictionPolicy;
    const blocked = resolveJurisdictionObligation(
      { countryCode: 'AU', vpnDetected: false, negativeCertification: 'unanswered' },
      unsafePolicy
    );
    expect(blocked.gateAction).toBe('level_2_block');
    expect(blocked.verifierUrl).toBeUndefined();
  });

  it('appends conflict_declared_non_resident source on conflict', () => {
    const cert: NegativeCertificationResponse = 'certified_non_resident';
    const result = resolveJurisdictionObligation({
      countryCode: 'US',
      regionCode: 'LA',
      source: 'sso',
      vpnDetected: true,
      negativeCertification: cert,
    });
    expect(result.obligationSources).toEqual([
      'sso',
      'user_declared',
      'conflict_declared_non_resident',
    ]);
  });
});
