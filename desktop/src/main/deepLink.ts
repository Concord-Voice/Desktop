/**
 * The 8-char ambiguity-stripped charset predicate for this surface. It is one of
 * THREE independent copies — the others are `INVITE_CODE_PATTERN` in
 * internal-reference and `CODE_CLASS`
 * in desktop/src/renderer/utils/messaging/inviteUrl.ts. #1557's variable-length
 * vanity slugs must relax all three; missing the Worker copy is a validation
 * bypass on the anonymous edge path.
 */
const INVITE_CODE_RE = /^[A-HJ-NP-Za-hj-km-np-z2-9]{8}$/;
const VANITY_SLUG_MIN_LENGTH = 3;
const VANITY_SLUG_MAX_LENGTH = 32;
const VANITY_SLUG_CHARS_RE = /^[a-zA-Z0-9-]+$/;

function isVanitySlug(value: string): boolean {
  return (
    value.length >= VANITY_SLUG_MIN_LENGTH &&
    value.length <= VANITY_SLUG_MAX_LENGTH &&
    VANITY_SLUG_CHARS_RE.test(value) &&
    !value.startsWith('-') &&
    !value.endsWith('-') &&
    !value.includes('--')
  );
}

function isServerInviteIdentifier(value: string): boolean {
  return INVITE_CODE_RE.test(value) || isVanitySlug(value);
}

export type DeepLinkKind = 'invite' | 'friend';

const CANONICAL_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const BASE64URL_SECRET_RE = /^[A-Za-z0-9_-]{43}$/;

export type AccountErasureDeepLinkResult =
  | { ok: true; requestId: string; token: string }
  | { ok: false; reason: 'empty' | 'invalid_url' | 'invalid_shape' };

/**
 * Parses the erasure confirmation link as a closed capability transport. The
 * token must never enter a generic invite/friend handler or a log line.
 */
export function normalizeAccountErasureDeepLink(
  raw: string | undefined
): AccountErasureDeepLinkResult {
  if (!raw) return { ok: false, reason: 'empty' };
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, reason: 'invalid_url' };
  }
  if (
    parsed.protocol !== 'concord:' ||
    parsed.host !== 'account-erasure' ||
    parsed.search !== '' ||
    parsed.hash !== ''
  ) {
    return { ok: false, reason: 'invalid_shape' };
  }
  const parts = parsed.pathname.split('/').filter(Boolean);
  if (
    parts.length !== 3 ||
    parts[0] !== 'confirm' ||
    !CANONICAL_UUID_RE.test(parts[1] ?? '') ||
    !BASE64URL_SECRET_RE.test(parts[2] ?? '')
  ) {
    return { ok: false, reason: 'invalid_shape' };
  }
  return { ok: true, requestId: parts[1] as string, token: parts[2] as string };
}

export type InviteDeepLinkResult =
  | { ok: true; kind: DeepLinkKind; code: string }
  | {
      ok: false;
      reason: 'empty' | 'invalid-url' | 'wrong-protocol' | 'wrong-host' | 'bad-path' | 'bad-code';
    };

export function normalizeInviteDeepLink(raw: string | undefined): InviteDeepLinkResult {
  if (!raw) return { ok: false, reason: 'empty' };

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, reason: 'invalid-url' };
  }

  if (parsed.protocol !== 'concord:') return { ok: false, reason: 'wrong-protocol' };
  if (parsed.host !== 'invite' && parsed.host !== 'friend') {
    return { ok: false, reason: 'wrong-host' };
  }

  const parts = parsed.pathname.split('/').filter(Boolean);
  if (parts.length !== 1) return { ok: false, reason: 'bad-path' };

  const code = parts[0];
  const kind: DeepLinkKind = parsed.host === 'friend' ? 'friend' : 'invite';
  const valid =
    code !== undefined &&
    (kind === 'friend' ? INVITE_CODE_RE.test(code) : isServerInviteIdentifier(code));
  if (!valid) {
    return { ok: false, reason: 'bad-code' };
  }
  return { ok: true, kind, code };
}

export function extractInviteDeepLinkFromArgv(argv?: readonly string[]): InviteDeepLinkResult {
  if (!Array.isArray(argv)) return { ok: false, reason: 'empty' };

  for (const arg of argv) {
    const result = normalizeInviteDeepLink(arg);
    if (result.ok) return result;
  }
  return { ok: false, reason: 'empty' };
}
