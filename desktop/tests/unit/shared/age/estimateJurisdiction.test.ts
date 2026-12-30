import { describe, expect, it } from 'vitest';
import { estimateJurisdictionObligation } from '@/shared/age/estimateJurisdiction';

function assertNoRawLocationReturned(result: Record<string, unknown>) {
  const serialized = JSON.stringify(result);
  for (const forbidden of [
    'Australia/Sydney',
    'Asia/Singapore',
    'America/Chicago',
    'Europe/Berlin',
    'timeZone',
    'countryCode',
    'regionCode',
    'languages',
  ]) {
    expect(serialized).not.toContain(forbidden);
  }
}

describe('estimateJurisdictionObligation', () => {
  it('resolves unambiguous L0 timezones with high confidence even with en-US locale', () => {
    const result = estimateJurisdictionObligation({
      negativeCertification: 'unanswered',
      signals: { timeZone: 'Europe/Berlin', languages: ['en-US'], vpnDetected: false },
    });
    expect(result.obligationLevel).toBe(0);
    expect(result.confidence).toBe('high');
    expect(result.requiresNegativeCertification).toBe(false);
    expect(result.gateAction).toBe('checkbox');
    assertNoRawLocationReturned(result as unknown as Record<string, unknown>);
  });

  it('resolves unambiguous L2 timezones (Australia/*, Asia/Singapore)', () => {
    for (const tz of ['Australia/Sydney', 'Australia/Perth', 'NSW', 'Asia/Singapore']) {
      const result = estimateJurisdictionObligation({
        negativeCertification: 'unanswered',
        signals: { timeZone: tz, languages: ['en-US'], vpnDetected: false },
      });
      expect(result.obligationLevel).toBe(2);
      expect(result.gateAction).toBe('level_2_block');
      assertNoRawLocationReturned(result as unknown as Record<string, unknown>);
    }
  });

  it('treats multi-state US timezones as ambiguous and requires negative certification', () => {
    const unanswered = estimateJurisdictionObligation({
      negativeCertification: 'unanswered',
      signals: { timeZone: 'America/Chicago', languages: ['en-US'], vpnDetected: false },
    });
    expect(unanswered.obligationLevel).toBe(0);
    expect(unanswered.requiresNegativeCertification).toBe(true);

    const declined = estimateJurisdictionObligation({
      negativeCertification: 'declined_or_resident',
      signals: { timeZone: 'America/Chicago', languages: ['en-US'], vpnDetected: false },
    });
    expect(declined.obligationLevel).toBe(1);
    expect(declined.gateAction).toBe('age_signal_required');
  });

  it('falls back to BCP-47 locale region when timezone is generic UTC', () => {
    const au = estimateJurisdictionObligation({
      negativeCertification: 'unanswered',
      signals: { timeZone: 'UTC', languages: ['en-AU'], vpnDetected: false },
    });
    expect(au.obligationLevel).toBe(2);
    expect(au.gateAction).toBe('level_2_block');

    const unknown = estimateJurisdictionObligation({
      negativeCertification: 'unanswered',
      signals: { timeZone: 'Etc/UTC', languages: ['en'], vpnDetected: false },
    });
    expect(unknown.obligationLevel).toBe(0);
    expect(unknown.requiresNegativeCertification).toBe(true);
  });

  it('does not escalate to L2 solely because vpnDetected is true', () => {
    const result = estimateJurisdictionObligation({
      negativeCertification: 'unanswered',
      signals: { timeZone: 'Europe/London', languages: ['en-GB'], vpnDetected: true },
    });
    expect(result.obligationLevel).toBe(0);
    expect(result.vpnFlagged).toBe(true);
    expect(result.requiresNegativeCertification).toBe(true);
    expect(result.gateAction).toBe('checkbox');
  });
});
