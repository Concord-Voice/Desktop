/** Canonical public host for invite links (Slice 2 will serve a landing page here). */
export const INVITE_HOST = 'invite.concordvoice.chat';

/**
 * 8 chars from the ambiguity-stripped invite code charset:
 *   ABCDEFGHJKLMNPQRSTUVWXYZ abcdefghjkmnpqrstuvwxyz 23456789
 * Upper excludes I,O (keeps L); lower excludes i,l,o; digits exclude 0,1.
 *
 * `isValidInviteCode` stays strict for 8-char codes (including friend codes),
 * while `isValidVanitySlug` and `isValidServerInviteIdentifier` accept 3–32 char
 * custom vanity server invite slugs in parity with `desktop/src/main/deepLink.ts`
 * and the invite-landing Worker.
 */
const CODE_CLASS = 'A-HJ-NP-Za-hj-km-np-z2-9';
const INVITE_CODE_RE = new RegExp(`^[${CODE_CLASS}]{8}$`);

export const VANITY_SLUG_MIN_LENGTH = 3;
export const VANITY_SLUG_MAX_LENGTH = 32;
const VANITY_SLUG_CHARS_RE = /^[a-zA-Z0-9-]+$/;

export function isValidInviteCode(code: string): boolean {
  return INVITE_CODE_RE.test(code);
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

export function isValidServerInviteIdentifier(value: string): boolean {
  return isValidInviteCode(value) || isValidVanitySlug(value);
}

export function buildInviteUrl(code: string): string {
  return `https://${INVITE_HOST}/${code}`;
}

/** Characters that separate a URL from surrounding prose. */
const URL_DELIMITER = /[\s<>"')]/;
const MAX_URL_CANDIDATE_LENGTH = 2048;
const SLASH: ReadonlySet<string> = new Set(['/']);
const TRAILING_PUNCTUATION = new Set(['.', ',', '!', '?', ';', ':', "'", '"', ')', ']', '}']);

/**
 * Each run of non-delimiter text, from its first `http://` / `https://`
 * (case-insensitive) to the run's end. Same matches as
 * `/https?:\/\/[^\s<>"')]+/gi`, without the unbounded class: the split class
 * matches one character and the scheme regex has no repetition, so the scan
 * stays linear on hostile input.
 */
function urlCandidates(text: string): string[] {
  const out: string[] = [];
  for (const run of text.split(URL_DELIMITER)) {
    // Match on the original string: toLowerCase() can change its length (U+0130),
    // which would shift any index taken from the lowered copy.
    const m = /https?:\/\//i.exec(run);
    if (!m || run.length <= m.index + m[0].length) continue;
    const candidate = run.slice(m.index);
    if (candidate.length > MAX_URL_CANDIDATE_LENGTH) continue;
    out.push(candidate);
  }
  return out;
}

function trimTrailing(value: string, chars: ReadonlySet<string>): string {
  let end = value.length;
  while (end > 0 && chars.has(value[end - 1])) end--;
  return value.slice(0, end);
}

/**
 * Find canonical server invite identifiers (8-char codes or 3–32 char vanity
 * slugs) in free text. ONLY exact-host `https://invite.concordvoice.chat/{id}`
 * URLs match (host parsed via the URL API for exactness — no bare codes, no
 * look-alike hosts, https only). 8-char invite codes deduplicate
 * case-sensitively, while vanity slugs deduplicate case-insensitively, capped
 * (default 3) — the anti-probing / anti-amplification rule.
 */
function parseInviteIdentifier(candidate: string): string | null {
  if (candidate.length > MAX_URL_CANDIDATE_LENGTH) return null;
  try {
    // Strip trailing punctuation that can never be part of a canonical invite
    // URL but may appear when a link ends a sentence or sits inside brackets.
    const trimmed = trimTrailing(candidate, TRAILING_PUNCTUATION);
    const u = new URL(trimmed);
    if (u.protocol !== 'https:' || u.host !== INVITE_HOST) return null;
    const path = trimTrailing(u.pathname.replace(/^\/+/, ''), SLASH);
    return isValidServerInviteIdentifier(path) ? path : null;
  } catch {
    return null;
  }
}

function inviteDedupeKey(code: string): string {
  return isValidInviteCode(code) ? code : code.toLowerCase();
}

export function extractInviteCodes(text: string, max = 3): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const cand of urlCandidates(text)) {
    const code = parseInviteIdentifier(cand);
    if (!code) continue;
    const dedupeKey = inviteDedupeKey(code);
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    out.push(code);
    if (out.length >= max) break;
  }
  return out;
}

/** Render-gate: never resolve invites in a message whose content isn't decrypted. */
export function messageInviteCodes(
  content: string,
  flags: { pendingKeys?: boolean; decryptFailed?: boolean }
): string[] {
  if (flags.pendingKeys || flags.decryptFailed) return [];
  return extractInviteCodes(content);
}
