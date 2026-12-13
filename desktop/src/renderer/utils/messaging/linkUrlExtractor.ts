import {
  LINK_PREVIEW_LIMITS,
  normalizeDomainEntry,
} from '../../../shared/linkPreview';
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

export function extractPreviewUrls(
  text: string,
  max = LINK_PREVIEW_LIMITS.maxPreviewsPerMessage
): ExtractedPreviewLink[] {
  if (!text) return [];
  const stripped = stripMarkdownCode(text);
  const out: ExtractedPreviewLink[] = [];
  const seen = new Set<string>();

  for (const run of stripped.split(URL_DELIMITER)) {
    const match = /https:\/\//i.exec(run);
    if (!match || run.length <= match.index + match[0].length) continue;

    const candidate = trimTrailing(run.slice(match.index), TRAILING_PUNCTUATION);
    if (candidate.length === 0 || candidate.length > LINK_PREVIEW_LIMITS.maxUrlLength) continue;

    let parsed: URL;
    try {
      parsed = new URL(candidate);
    } catch {
      continue;
    }

    if (parsed.protocol !== 'https:') continue;
    if (parsed.port !== '' && parsed.port !== '443') continue;
    if (parsed.username || parsed.password) continue;

    const hostname = normalizeDomainEntry(parsed.hostname);
    if (!hostname) continue;

    if (isCanonicalInviteUrl(parsed)) continue;

    const rawUrl = parsed.toString();
    parsed.hash = '';
    const canonicalUrl = parsed.toString();

    if (seen.has(canonicalUrl)) continue;
    seen.add(canonicalUrl);
    out.push({ url: rawUrl, canonicalUrl, hostname });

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
