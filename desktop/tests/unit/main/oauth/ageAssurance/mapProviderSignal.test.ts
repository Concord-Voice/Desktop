// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { mapProviderAgeSignal } from '@/main/oauth/ageAssurance/mapProviderSignal';
import type {
  AppleDeclaredAgeRangeSignal,
  GoogleAgeRangeSource,
  GooglePlayAgeSignal,
} from '@/main/oauth/ageAssurance/types';

const NOW = new Date(Date.UTC(2026, 5, 19));

function appleSignal(
  lowerBound: number | null,
  upperBound: number | null,
  parentalSupervision?: boolean
): AppleDeclaredAgeRangeSignal {
  return {
    kind: 'apple_declared_age_range',
    lowerBound,
    upperBound,
    ...(parentalSupervision !== undefined ? { parentalSupervision } : {}),
  };
}

function googleSignal(
  ageLower: number | null,
  ageUpper: number | null,
  ageRangeSource: GoogleAgeRangeSource
): GooglePlayAgeSignal {
  return {
    kind: 'google_play_age_signals',
    ageLower,
    ageUpper,
    ageRangeSource,
  };
}

describe('mapProviderAgeSignal — Apple DeclaredAgeRange', () => {
  it.each<[string, number | null, number | null, boolean, boolean]>([
    ['0-12', 0, 12, false, false],
    ['13-15', 13, 15, false, false],
    ['16-17', 16, 17, true, false],
    ['18+ open-ended', 18, null, true, true],
    ['18-25 bounded', 18, 25, true, true],
    ['lower null, upper 15', null, 15, false, false],
  ])('maps %s to validAge=%s nsfwAuth=%s', (_label, lower, upper, validAge, nsfwAuth) => {
    const mapped = mapProviderAgeSignal(appleSignal(lower, upper), NOW);
    expect(mapped).toEqual({ status: 'mapped', validAge, nsfwAuth });
    expect(Object.hasOwn(mapped, 'parentalSupervision')).toBe(false);
  });

  it('clamps nsfwAuth to false for 18+ when parentalSupervision is true', () => {
    const mapped = mapProviderAgeSignal(appleSignal(18, null, true), NOW);
    expect(mapped).toEqual({
      status: 'mapped',
      validAge: true,
      nsfwAuth: false,
      parentalSupervision: true,
    });
  });

  it('preserves parentalSupervision=false when explicitly reported on 18+', () => {
    const mapped = mapProviderAgeSignal(appleSignal(18, null, false), NOW);
    expect(mapped).toEqual({
      status: 'mapped',
      validAge: true,
      nsfwAuth: true,
      parentalSupervision: false,
    });
  });

  it('omits parentalSupervision when undefined on 18+', () => {
    const mapped = mapProviderAgeSignal(appleSignal(18, null, undefined), NOW);
    expect(mapped).toEqual({
      status: 'mapped',
      validAge: true,
      nsfwAuth: true,
    });
    expect(Object.hasOwn(mapped, 'parentalSupervision')).toBe(false);
  });

  it.each<[string, number | null, number | null]>([
    ['straddling 13-17', 13, 17],
    ['straddling 15-16', 15, 16],
    ['straddling 13-null', 13, null],
    ['lower null, upper 17', null, 17],
    ['lower null, upper 16', null, 16],
    ['lower null, upper 18', null, 18],
  ])('returns ambiguous_signal for %s', (_label, lower, upper) => {
    expect(mapProviderAgeSignal(appleSignal(lower, upper), NOW)).toEqual({
      status: 'unavailable',
      reason: 'ambiguous_signal',
    });
  });

  it.each<[string, number | null, number | null]>([
    ['null/null', null, null],
    ['negative lower', -1, 12],
    ['negative upper', 0, -1],
    ['float lower', 16.5, 17],
    ['float upper', 16, 17.2],
    ['NaN lower', Number.NaN, 17],
    ['NaN upper', 16, Number.NaN],
    ['Infinity upper', 18, Number.POSITIVE_INFINITY],
    ['lower > upper', 18, 16],
  ])('returns invalid_signal for malformed bounds (%s)', (_label, lower, upper) => {
    expect(mapProviderAgeSignal(appleSignal(lower, upper), NOW)).toEqual({
      status: 'unavailable',
      reason: 'invalid_signal',
    });
  });
});

describe('mapProviderAgeSignal — Google Play Age Signals', () => {
  it.each<GoogleAgeRangeSource>(['verified', 'declared'])(
    'maps %s bounds with parentalSupervision=false',
    (source) => {
      expect(mapProviderAgeSignal(googleSignal(0, 12, source), NOW)).toEqual({
        status: 'mapped',
        validAge: false,
        nsfwAuth: false,
        parentalSupervision: false,
      });
      expect(mapProviderAgeSignal(googleSignal(13, 15, source), NOW)).toEqual({
        status: 'mapped',
        validAge: false,
        nsfwAuth: false,
        parentalSupervision: false,
      });
      expect(mapProviderAgeSignal(googleSignal(16, 17, source), NOW)).toEqual({
        status: 'mapped',
        validAge: true,
        nsfwAuth: false,
        parentalSupervision: false,
      });
      expect(mapProviderAgeSignal(googleSignal(18, null, source), NOW)).toEqual({
        status: 'mapped',
        validAge: true,
        nsfwAuth: true,
        parentalSupervision: false,
      });
      expect(mapProviderAgeSignal(googleSignal(13, 17, source), NOW)).toEqual({
        status: 'unavailable',
        reason: 'ambiguous_signal',
      });
      expect(mapProviderAgeSignal(googleSignal(null, null, source), NOW)).toEqual({
        status: 'unavailable',
        reason: 'invalid_signal',
      });
    }
  );

  it.each<GoogleAgeRangeSource>(['supervised', 'supervised_approval_pending'])(
    'maps %s with parentalSupervision=true and clamps nsfwAuth to false',
    (source) => {
      expect(mapProviderAgeSignal(googleSignal(13, 15, source), NOW)).toEqual({
        status: 'mapped',
        validAge: false,
        nsfwAuth: false,
        parentalSupervision: true,
      });
      expect(mapProviderAgeSignal(googleSignal(16, 17, source), NOW)).toEqual({
        status: 'mapped',
        validAge: true,
        nsfwAuth: false,
        parentalSupervision: true,
      });
      expect(mapProviderAgeSignal(googleSignal(18, null, source), NOW)).toEqual({
        status: 'mapped',
        validAge: true,
        nsfwAuth: false,
        parentalSupervision: true,
      });
      expect(mapProviderAgeSignal(googleSignal(13, 17, source), NOW)).toEqual({
        status: 'unavailable',
        reason: 'ambiguous_signal',
      });
      expect(mapProviderAgeSignal(googleSignal(null, null, source), NOW)).toEqual({
        status: 'unavailable',
        reason: 'invalid_signal',
      });
    }
  );

  it.each<[string, number | null, number | null, ReturnType<typeof mapProviderAgeSignal>]>([
    [
      '0-12 bounds',
      0,
      12,
      { status: 'mapped', validAge: false, nsfwAuth: false, parentalSupervision: true },
    ],
    [
      '13-15 bounds',
      13,
      15,
      { status: 'mapped', validAge: false, nsfwAuth: false, parentalSupervision: true },
    ],
    [
      '16-17 bounds',
      16,
      17,
      { status: 'mapped', validAge: true, nsfwAuth: false, parentalSupervision: true },
    ],
    [
      '18+ bounds',
      18,
      null,
      { status: 'mapped', validAge: true, nsfwAuth: false, parentalSupervision: true },
    ],
    ['null/null bounds', null, null, { status: 'unavailable', reason: 'invalid_signal' }],
  ])(
    'evaluates age bounds for supervised_approval_denied (%s) and clamps nsfwAuth',
    (_label, ageLower, ageUpper, expected) => {
      expect(
        mapProviderAgeSignal(googleSignal(ageLower, ageUpper, 'supervised_approval_denied'), NOW)
      ).toEqual(expected);
    }
  );

  describe('unknown ageRangeSource', () => {
    it('maps provably underage bounds (ageUpper < 16) without parentalSupervision', () => {
      const mapped = mapProviderAgeSignal(googleSignal(0, 12, 'unknown'), NOW);
      expect(mapped).toEqual({ status: 'mapped', validAge: false, nsfwAuth: false });
      expect(Object.hasOwn(mapped, 'parentalSupervision')).toBe(false);

      expect(mapProviderAgeSignal(googleSignal(null, 15, 'unknown'), NOW)).toEqual({
        status: 'mapped',
        validAge: false,
        nsfwAuth: false,
      });
    });

    it.each<[string, number | null, number | null]>([
      ['ageUpper 16', 16, 17],
      ['ageUpper 17 with null lower', null, 17],
      ['straddling 13-17', 13, 17],
      ['open-ended 18+', 18, null],
    ])('returns ambiguous_signal when ageUpper >= 16 or null (%s)', (_label, lower, upper) => {
      expect(mapProviderAgeSignal(googleSignal(lower, upper, 'unknown'), NOW)).toEqual({
        status: 'unavailable',
        reason: 'ambiguous_signal',
      });
    });

    it.each<[string, number | null, number | null]>([
      ['null/null', null, null],
      ['negative bound', -1, 10],
      ['float bound', 10.5, 15],
      ['NaN bound', 10, Number.NaN],
      ['lower > upper', 15, 12],
    ])('returns invalid_signal for malformed bounds (%s)', (_label, lower, upper) => {
      expect(mapProviderAgeSignal(googleSignal(lower, upper, 'unknown'), NOW)).toEqual({
        status: 'unavailable',
        reason: 'invalid_signal',
      });
    });
  });
});
