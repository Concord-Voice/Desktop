import { LINK_PREVIEW_LIMITS, normalizeDomainEntry } from '../../../shared/linkPreview';
import { INVITE_HOST, isValidInviteCode } from './inviteUrl';

export interface ExtractedPreviewLink {
  readonly url: string;
  readonly canonicalUrl: string;
  readonly hostname: string;
}

const URL_DELIMITER = /[\s<>"')]/;
const TRAILING_PUNCTUATION = new Set(['.', ',', '!', '?', ';', ':', "'", '"', ')', ']', '}']);

function trimTrailing(value: string, chars: ReadonlySet<string>): string {
  let end = value.length;
  while (end > 0 && chars.has(value[end - 1])) end--;
  return value.slice(0, end);
}

/**
 * Strip fenced code blocks (```...```) and inline code spans (`...`) in linear time
 * so URLs inside code snippets never trigger link preview cards.
 */
function stripMarkdownCode(text: string): string {
  let out = '';
  let i = 0;
  const len = text.length;
  while (i < len) {
    if (text.startsWith('```', i)) {
      const close = text.indexOf('```', i + 3);
      if (close === -1) {
        break;
      }
      out += ' ';
      i = close + 3;
      continue;
    }
    if (text[i] === '`') {
      const close = text.indexOf('`', i + 1);
      if (close === -1) {
        out += text.slice(i);
        break;
      }
      out += ' ';
      i = close + 1;
      continue;
    }
    out += text[i];
    i += 1;
  }
  return out;
}

function isCanonicalInviteUrl(parsed: URL): boolean {
  if (parsed.host !== INVITE_HOST) return false;
  let path = parsed.pathname.replace(/^\/+/, '');
  while (path.endsWith('/')) path = path.slice(0, -1);
  return isValidInviteCode(path);
}

function parseCandidateUrl(run: string): ExtractedPreviewLink | null {
  const match = /https:\/\//i.exec(run);
  if (!match || run.length <= match.index + match[0].length) return null;

  const candidate = trimTrailing(run.slice(match.index), TRAILING_PUNCTUATION);
  if (candidate.length === 0 || candidate.length > LINK_PREVIEW_LIMITS.maxUrlLength) return null;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:') return null;
  if (parsed.port !== '' && parsed.port !== '443') return null;
  if (parsed.username || parsed.password) return null;

  const hostname = normalizeDomainEntry(parsed.hostname);
  if (!hostname || isCanonicalInviteUrl(parsed)) return null;

  const url = parsed.toString();
  parsed.hash = '';
  return { url, canonicalUrl: parsed.toString(), hostname };
}

export function extractPreviewUrls(
  text: string,
  max = LINK_PREVIEW_LIMITS.maxPreviewsPerMessage
): ExtractedPreviewLink[] {
  if (!text) return [];
  const stripped = stripMarkdownCode(text);
  const out: ExtractedPreviewLink[] = [];
  const seen = new Set<string>();

  for (const run of stripped.split(URL_DELIMITER)) {
    const extracted = parseCandidateUrl(run);
    if (!extracted || seen.has(extracted.canonicalUrl)) continue;
    seen.add(extracted.canonicalUrl);
    out.push(extracted);
    if (out.length >= max) break;
  }

  return out;
}

export function extractMessagePreviewUrls(
  content: string,
  flags: {
    readonly pendingKeys?: boolean;
    readonly decryptFailed?: boolean;
    readonly embedsSuppressed?: boolean;
  }
): ExtractedPreviewLink[] {
  if (flags.pendingKeys || flags.decryptFailed || flags.embedsSuppressed) return [];
  return extractPreviewUrls(content);
}
