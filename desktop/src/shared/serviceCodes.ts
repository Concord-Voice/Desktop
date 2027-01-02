// Versioned, typed, service-bound code envelopes (Self-Hosted#114).
//
// Exact parity with `services/control-plane/internal/servicecodes` in Self-Hosted:
//   - Service admission invite (#115): cvsi1.<m|o>.<serviceUUID>.<b64url(24B)>
//   - Community invite (#114):         cvci1.<serviceUUID>.<8-char-or-vanity>
//   - Friend code (#114):              cvfc1.<serviceUUID>.<8-char>
//   - Legacy bare code:                <8-char-or-vanity> (community) | <8-char> (friend)
//
// MUST stay runtime-import-free so the preload bundle can inline it if imported.

export type ServiceCodeKind = 'service_invite' | 'community_invite' | 'friend_code';
export type ExpectedServiceCodeKind = 'community_invite' | 'friend_code';

export const PREFIX_SERVICE_INVITE = 'cvsi1';
export const PREFIX_COMMUNITY_INVITE = 'cvci1';
export const PREFIX_FRIEND_CODE = 'cvfc1';
export const MAX_SERVICE_CODE_LENGTH = 128;

const EIGHT_CHAR_CODE_RE = /^[A-HJ-NP-Za-hj-km-np-z2-9]{8}$/;
const VANITY_SLUG_CHARS_RE = /^[a-zA-Z0-9-]+$/;
const VANITY_SLUG_MIN_LENGTH = 3;
const VANITY_SLUG_MAX_LENGTH = 32;
const LOWER_CANONICAL_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NIL_UUID = '00000000-0000-0000-0000-000000000000';

export type ParsedServiceCode =
  | {
      readonly status: 'structured';
      readonly kind: ExpectedServiceCodeKind;
      readonly serviceUuid: string;
      readonly secret: string;
      readonly raw: string;
    }
  | {
      readonly status: 'legacy';
      readonly secret: string;
      readonly raw: string;
    }
  | {
      readonly status: 'kind-mismatch';
      readonly actualKind: ServiceCodeKind;
    }
  | {
      readonly status: 'malformed';
    };

export function isValidEightCharCode(code: string): boolean {
  return EIGHT_CHAR_CODE_RE.test(code);
}

export function isValidVanitySlug(slug: string): boolean {
  return (
    slug.length >= VANITY_SLUG_MIN_LENGTH &&
    slug.length <= VANITY_SLUG_MAX_LENGTH &&
    VANITY_SLUG_CHARS_RE.test(slug) &&
    !slug.startsWith('-') &&
    !slug.endsWith('-') &&
    !slug.includes('--')
  );
}

export function isValidCommunitySecret(secret: string): boolean {
  return isValidEightCharCode(secret) || isValidVanitySlug(secret);
}

function isCanonicalNonNilUuid(value: string): boolean {
  return LOWER_CANONICAL_UUID_RE.test(value) && value !== NIL_UUID;
}

export function inspectServiceCodeKind(
  raw: string
): { readonly kind: ServiceCodeKind; readonly structured: true } | { readonly structured: false } {
  const trimmed = raw.trim();
  if (trimmed.startsWith(`${PREFIX_SERVICE_INVITE}.`)) {
    return { kind: 'service_invite', structured: true };
  }
  if (trimmed.startsWith(`${PREFIX_COMMUNITY_INVITE}.`)) {
    return { kind: 'community_invite', structured: true };
  }
  if (trimmed.startsWith(`${PREFIX_FRIEND_CODE}.`)) {
    return { kind: 'friend_code', structured: true };
  }
  return { structured: false };
}

function hasUnknownStructuredPrefix(trimmed: string): boolean {
  if (!trimmed.startsWith('cv')) return false;
  const dot = trimmed.indexOf('.');
  return dot > 2 && dot <= 8;
}

export function formatCommunityInviteCode(serviceUuid: string, secret: string): string | null {
  if (!isCanonicalNonNilUuid(serviceUuid) || !isValidCommunitySecret(secret)) return null;
  return `${PREFIX_COMMUNITY_INVITE}.${serviceUuid}.${secret}`;
}

export function formatFriendCode(serviceUuid: string, secret: string): string | null {
  if (!isCanonicalNonNilUuid(serviceUuid) || !isValidEightCharCode(secret)) return null;
  return `${PREFIX_FRIEND_CODE}.${serviceUuid}.${secret}`;
}

export function isStructuredServiceCode(raw: string): boolean {
  return inspectServiceCodeKind(raw).structured;
}

/**
 * Parse a community invite or friend code strictly without network calls.
 * Disjoint code kinds return `kind-mismatch`; unknown `cv*1.` prefixes return `malformed`.
 */
export function parseServiceCode(
  raw: string,
  expectedKind: ExpectedServiceCodeKind
): ParsedServiceCode {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_SERVICE_CODE_LENGTH) {
    return { status: 'malformed' };
  }

  const validateSecret =
    expectedKind === 'community_invite' ? isValidCommunitySecret : isValidEightCharCode;
  const expectedPrefix =
    expectedKind === 'community_invite' ? PREFIX_COMMUNITY_INVITE : PREFIX_FRIEND_CODE;

  const inspected = inspectServiceCodeKind(trimmed);
  if (inspected.structured) {
    if (inspected.kind !== expectedKind) {
      return { status: 'kind-mismatch', actualKind: inspected.kind };
    }
    const parts = trimmed.split('.');
    if (parts.length !== 3 || parts[0] !== expectedPrefix) {
      return { status: 'malformed' };
    }
    const serviceUuid = parts[1];
    const secret = parts[2];
    if (!isCanonicalNonNilUuid(serviceUuid) || !validateSecret(secret)) {
      return { status: 'malformed' };
    }
    return { status: 'structured', kind: expectedKind, serviceUuid, secret, raw: trimmed };
  }

  if (hasUnknownStructuredPrefix(trimmed)) {
    return { status: 'malformed' };
  }
  if (!validateSecret(trimmed)) {
    return { status: 'malformed' };
  }
  return { status: 'legacy', secret: trimmed, raw: trimmed };
}

export function serviceCodeKindLabel(kind: ServiceCodeKind): string {
  switch (kind) {
    case 'service_invite':
      return 'service admission invite';
    case 'community_invite':
      return 'server invite';
    case 'friend_code':
      return 'friend code';
  }
}
