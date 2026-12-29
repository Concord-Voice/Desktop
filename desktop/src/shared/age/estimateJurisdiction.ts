import {
  DEFAULT_AGE_JURISDICTION_POLICY,
  type AgeJurisdictionPolicy,
} from './jurisdictionPolicySchema';
import {
  resolveJurisdictionObligation,
  type NegativeCertificationResponse,
  type ResolvedJurisdictionObligation,
} from './jurisdictionObligation';

/**
 * Ephemeral on-device signals consumed inside estimateJurisdictionObligation and
 * immediately discarded. Never store, log, or transmit any field of this object.
 */
export interface EphemeralDeviceSignals {
  readonly timeZone?: string | null;
  readonly languages?: readonly string[];
  readonly vpnDetected?: boolean;
}

interface RawEstimate {
  readonly countryCode: string | null;
  readonly regionCode: string | null;
}

const UNKNOWN_ESTIMATE: RawEstimate = { countryCode: null, regionCode: null };

const EXACT_TIMEZONE_TO_ESTIMATE: Readonly<Record<string, RawEstimate>> = {
  // Level 2 — Australia & Singapore (canonical + legacy aliases)
  ACT: { countryCode: 'AU', regionCode: null },
  NSW: { countryCode: 'AU', regionCode: null },
  LHI: { countryCode: 'AU', regionCode: null },
  Singapore: { countryCode: 'SG', regionCode: null },
  'Asia/Singapore': { countryCode: 'SG', regionCode: null },

  // US single-state unambiguous zones
  'America/Phoenix': { countryCode: 'US', regionCode: 'US-AZ' },
  'US/Arizona': { countryCode: 'US', regionCode: 'US-AZ' },
  'Pacific/Honolulu': { countryCode: 'US', regionCode: 'US-HI' },
  'US/Hawaii': { countryCode: 'US', regionCode: 'US-HI' },
  'America/Anchorage': { countryCode: 'US', regionCode: 'US-AK' },
  'America/Juneau': { countryCode: 'US', regionCode: 'US-AK' },
  'America/Nome': { countryCode: 'US', regionCode: 'US-AK' },
  'America/Sitka': { countryCode: 'US', regionCode: 'US-AK' },
  'America/Yakutat': { countryCode: 'US', regionCode: 'US-AK' },
  'America/Metlakatla': { countryCode: 'US', regionCode: 'US-AK' },
  'America/Adak': { countryCode: 'US', regionCode: 'US-AK' },
  'US/Alaska': { countryCode: 'US', regionCode: 'US-AK' },
  'America/Detroit': { countryCode: 'US', regionCode: 'US-MI' },
  'US/Michigan': { countryCode: 'US', regionCode: 'US-MI' },
  'US/East-Indiana': { countryCode: 'US', regionCode: 'US-IN' },

  // US multi-state zones -> conservative country-only so negative cert activates
  'America/New_York': { countryCode: 'US', regionCode: null },
  'America/Chicago': { countryCode: 'US', regionCode: null },
  'America/Denver': { countryCode: 'US', regionCode: null },
  'America/Los_Angeles': { countryCode: 'US', regionCode: null },
  'America/Boise': { countryCode: 'US', regionCode: null },
  'America/Menominee': { countryCode: 'US', regionCode: null },
  'US/Eastern': { countryCode: 'US', regionCode: null },
  'US/Central': { countryCode: 'US', regionCode: null },
  'US/Mountain': { countryCode: 'US', regionCode: null },
  'US/Pacific': { countryCode: 'US', regionCode: null },

  // Major unambiguous L0 country zones
  'Europe/London': { countryCode: 'GB', regionCode: null },
  'Europe/Berlin': { countryCode: 'DE', regionCode: null },
  'Europe/Paris': { countryCode: 'FR', regionCode: null },
  'Europe/Madrid': { countryCode: 'ES', regionCode: null },
  'Europe/Rome': { countryCode: 'IT', regionCode: null },
  'Europe/Amsterdam': { countryCode: 'NL', regionCode: null },
  'Europe/Stockholm': { countryCode: 'SE', regionCode: null },
  'Europe/Warsaw': { countryCode: 'PL', regionCode: null },
  'Europe/Zurich': { countryCode: 'CH', regionCode: null },
  'Europe/Dublin': { countryCode: 'IE', regionCode: null },
  'Europe/Lisbon': { countryCode: 'PT', regionCode: null },
  'Europe/Vienna': { countryCode: 'AT', regionCode: null },
  'Europe/Brussels': { countryCode: 'BE', regionCode: null },
  'Europe/Copenhagen': { countryCode: 'DK', regionCode: null },
  'Europe/Oslo': { countryCode: 'NO', regionCode: null },
  'Europe/Helsinki': { countryCode: 'FI', regionCode: null },
  'Europe/Prague': { countryCode: 'CZ', regionCode: null },
  'America/Toronto': { countryCode: 'CA', regionCode: null },
  'America/Vancouver': { countryCode: 'CA', regionCode: null },
  'America/Montreal': { countryCode: 'CA', regionCode: null },
  'America/Edmonton': { countryCode: 'CA', regionCode: null },
  'America/Winnipeg': { countryCode: 'CA', regionCode: null },
  'America/Halifax': { countryCode: 'CA', regionCode: null },
  'America/Mexico_City': { countryCode: 'MX', regionCode: null },
  'America/Sao_Paulo': { countryCode: 'BR', regionCode: null },
  'Asia/Tokyo': { countryCode: 'JP', regionCode: null },
  'Asia/Seoul': { countryCode: 'KR', regionCode: null },
  'Asia/Kolkata': { countryCode: 'IN', regionCode: null },
  'Asia/Shanghai': { countryCode: 'CN', regionCode: null },
  'Asia/Hong_Kong': { countryCode: 'HK', regionCode: null },
  'Asia/Taipei': { countryCode: 'TW', regionCode: null },
  'Pacific/Auckland': { countryCode: 'NZ', regionCode: null },
  'Africa/Johannesburg': { countryCode: 'ZA', regionCode: null },
};

const TIMEZONE_PREFIX_TO_ESTIMATE: ReadonlyArray<readonly [string, RawEstimate]> = [
  ['Australia/', { countryCode: 'AU', regionCode: null }],
  ['America/Indiana/', { countryCode: 'US', regionCode: 'US-IN' }],
  ['America/Kentucky/', { countryCode: 'US', regionCode: 'US-KY' }],
  ['America/North_Dakota/', { countryCode: 'US', regionCode: 'US-ND' }],
  ['Canada/', { countryCode: 'CA', regionCode: null }],
  ['America/Argentina/', { countryCode: 'AR', regionCode: null }],
];

const GENERIC_TIMEZONE_RE = /^(?:UTC|GMT|Etc\/(?:UTC|GMT[+-]?\d*))$/i;
const BCP47_REGION_RE = /^[A-Za-z]{2,3}(?:-[A-Za-z]{4})?-([A-Za-z]{2})(?:$|-)/;

function estimateFromTimeZone(rawTimeZone?: string | null): RawEstimate {
  const tz = rawTimeZone?.trim() ?? '';
  if (tz.length === 0 || GENERIC_TIMEZONE_RE.test(tz)) {
    return UNKNOWN_ESTIMATE;
  }
  const exact = Object.hasOwn(EXACT_TIMEZONE_TO_ESTIMATE, tz)
    ? EXACT_TIMEZONE_TO_ESTIMATE[tz]
    : undefined;
  if (exact) {
    return exact;
  }
  for (const [prefix, estimate] of TIMEZONE_PREFIX_TO_ESTIMATE) {
    if (tz.startsWith(prefix)) {
      return estimate;
    }
  }
  return UNKNOWN_ESTIMATE;
}

function extractRegionFromTag(tag: string): string | null {
  const trimmed = tag.trim();
  if (trimmed.length === 0) return null;
  if (typeof Intl !== 'undefined' && typeof Intl.Locale === 'function') {
    try {
      const region = new Intl.Locale(trimmed).region?.toUpperCase();
      if (region && /^[A-Z]{2}$/.test(region)) {
        return region;
      }
    } catch {
      // Fall through to regex fallback for malformed tags.
    }
  }
  const match = BCP47_REGION_RE.exec(trimmed);
  return match ? match[1].toUpperCase() : null;
}

function estimateFromLanguages(languages?: readonly string[]): RawEstimate {
  if (!languages) return UNKNOWN_ESTIMATE;
  for (const tag of languages) {
    const region = extractRegionFromTag(tag);
    if (region !== null) {
      return { countryCode: region, regionCode: null };
    }
  }
  return UNKNOWN_ESTIMATE;
}

/**
 * Reads ephemeral OS/browser signals in memory. Callers should pass these
 * directly into estimateJurisdictionObligation and never persist or log them.
 */
export function readEphemeralDeviceSignals(): EphemeralDeviceSignals {
  let timeZone: string | null = null;
  try {
    timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? null;
  } catch {
    timeZone = null;
  }

  let languages: readonly string[] = [];
  try {
    if (typeof navigator !== 'undefined') {
      if (Array.isArray(navigator.languages) && navigator.languages.length > 0) {
        languages = navigator.languages;
      } else if (typeof navigator.language === 'string' && navigator.language.length > 0) {
        languages = [navigator.language];
      }
    }
  } catch {
    languages = [];
  }

  return { timeZone, languages, vpnDetected: false };
}

export interface EstimateJurisdictionOptions {
  readonly policy?: AgeJurisdictionPolicy;
  readonly negativeCertification: NegativeCertificationResponse;
  readonly signals?: EphemeralDeviceSignals;
}

/**
 * Pure, zero-I/O on-device jurisdiction obligation estimator.
 *
 * Non-generic IANA timezone takes priority over BCP-47 locale so developers
 * outside the US using `en-US` are not falsely classified as US. When timezone
 * is generic (`UTC`, `Etc/GMT*`) or unrecognized, falls back to the locale's
 * region subtag. Raw inputs are discarded before returning.
 */
export function estimateJurisdictionObligation(
  options: EstimateJurisdictionOptions
): ResolvedJurisdictionObligation {
  const policy = options.policy ?? DEFAULT_AGE_JURISDICTION_POLICY;
  const signals = options.signals ?? readEphemeralDeviceSignals();
  const fromTz = estimateFromTimeZone(signals.timeZone);
  const estimate = fromTz.countryCode !== null ? fromTz : estimateFromLanguages(signals.languages);

  return resolveJurisdictionObligation(
    {
      countryCode: estimate.countryCode,
      regionCode: estimate.regionCode,
      source: 'client',
      vpnDetected: signals.vpnDetected === true,
      negativeCertification: options.negativeCertification,
    },
    policy
  );
}
