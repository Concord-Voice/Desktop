import {
  LINK_PREVIEW_LIMITS,
  normalizeDomainEntry,
  type LinkPreviewPolicy,
  type LinkPreviewPolicyMode,
} from '../../../shared/linkPreview';

export const LINK_PREVIEW_POLICY_DOCUMENT_VERSION = 1;
export const LINK_PREVIEW_POLICY_DOCUMENT_KIND = 'link_preview_policy';

export interface LinkPreviewPolicyDocument {
  readonly v: typeof LINK_PREVIEW_POLICY_DOCUMENT_VERSION;
  readonly kind: typeof LINK_PREVIEW_POLICY_DOCUMENT_KIND;
  readonly policy: LinkPreviewPolicy;
}

const POLICY_MODES: ReadonlySet<LinkPreviewPolicyMode> = new Set([
  'deny_all',
  'allow_exceptions',
  'deny_exceptions',
  'allow_all',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function parseDomains(value: unknown): readonly string[] | null {
  if (!Array.isArray(value) || value.length > LINK_PREVIEW_LIMITS.maxDomainsPerList) return null;

  const domains: string[] = [];
  const seen = new Set<string>();
  for (const rawDomain of value) {
    if (typeof rawDomain !== 'string') return null;
    const normalized = normalizeDomainEntry(rawDomain);
    // A malformed item must invalidate the whole document: dropping a blocked
    // domain can widen automatic-preview permission.
    if (!normalized || normalized !== rawDomain || seen.has(normalized)) return null;
    seen.add(normalized);
    domains.push(normalized);
  }
  return domains;
}

/**
 * Parses a policy value without repairing it. This is intentionally stricter
 * than the settings-input sanitizer: encrypted sync input is authorization
 * data, so accepting a partial list could broaden the resulting policy.
 */
export function parseLinkPreviewPolicy(value: unknown): LinkPreviewPolicy | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ['mode', 'allowDomains', 'denyDomains', 'stripTrackingParams'])
  ) {
    return null;
  }
  if (typeof value.mode !== 'string' || !POLICY_MODES.has(value.mode as LinkPreviewPolicyMode)) {
    return null;
  }
  const allowDomains = parseDomains(value.allowDomains);
  const denyDomains = parseDomains(value.denyDomains);
  if (!allowDomains || !denyDomains) return null;
  // Pre-#398 data had no tracking field. Its historical behavior was stripping,
  // so treat the omission as the restrictive true value only for valid input.
  if (value.stripTrackingParams !== undefined && typeof value.stripTrackingParams !== 'boolean') {
    return null;
  }
  return {
    mode: value.mode as LinkPreviewPolicyMode,
    allowDomains,
    denyDomains,
    stripTrackingParams: value.stripTrackingParams ?? true,
  };
}

export function parseLinkPreviewPolicyDocument(value: unknown): LinkPreviewPolicy | null {
  if (!isRecord(value) || !hasOnlyKeys(value, ['v', 'kind', 'policy'])) return null;
  if (
    value.v !== LINK_PREVIEW_POLICY_DOCUMENT_VERSION ||
    value.kind !== LINK_PREVIEW_POLICY_DOCUMENT_KIND
  ) {
    return null;
  }
  // Only legacy policies predate the explicit tracking preference.
  if (!isRecord(value.policy) || typeof value.policy.stripTrackingParams !== 'boolean') return null;
  return parseLinkPreviewPolicy(value.policy);
}

export function createLinkPreviewPolicyDocument(
  policy: LinkPreviewPolicy
): LinkPreviewPolicyDocument {
  return {
    v: LINK_PREVIEW_POLICY_DOCUMENT_VERSION,
    kind: LINK_PREVIEW_POLICY_DOCUMENT_KIND,
    policy: {
      mode: policy.mode,
      allowDomains: [...policy.allowDomains],
      denyDomains: [...policy.denyDomains],
      stripTrackingParams: policy.stripTrackingParams !== false,
    },
  };
}

/** A legacy general-preferences value may be imported only if it is restrictive. */
export function parseRestrictiveLegacyLinkPreviewPolicy(value: unknown): LinkPreviewPolicy | null {
  const policy = parseLinkPreviewPolicy(value);
  if (!policy) return null;
  if (policy.mode === 'deny_all' || policy.mode === 'allow_exceptions') return policy;
  if (policy.mode === 'deny_exceptions' && policy.denyDomains.length > 0) return policy;
  return null;
}
