import { LINK_PREVIEW_LIMITS, normalizeDomainEntry } from '../../../shared/linkPreview';
import { INVITE_HOST, isValidInviteCode } from './inviteUrl';

export interface ExtractedPreviewLink {
  readonly url: string;
  readonly canonicalUrl: string;
  readonly hostname: string;
}

const TRAILING_PUNCTUATION = new Set(['.', ',', '!', '?', ';', ':', "'", '"', ']', '}']);
const HTTPS_SCHEME_RE = /https:\/\//gi;

function trimTrailing(value: string, chars: ReadonlySet<string>): string {
  let end = value.length;
  while (end > 0 && chars.has(value[end - 1])) end--;
  return value.slice(0, end);
}

function countRun(text: string, start: number, ch: string): number {
  let end = start;
  while (end < text.length && text[end] === ch) end += 1;
  return end - start;
}

function matchFenceOpen(
  text: string,
  lineStart: number
): {
  readonly fenceChar: '`' | '~';
  readonly fenceLen: number;
  readonly contentStart: number;
} | null {
  let pos = lineStart;
  let spaces = 0;
  while (pos < text.length && text[pos] === ' ' && spaces < 3) {
    pos += 1;
    spaces += 1;
  }
  const ch = text[pos];
  if (ch !== '`' && ch !== '~') return null;
  const fenceLen = countRun(text, pos, ch);
  if (fenceLen < 3) return null;

  const nl = text.indexOf('\n', pos + fenceLen);
  const infoEnd = nl === -1 ? text.length : nl;
  if (ch === '`' && text.slice(pos + fenceLen, infoEnd).includes('`')) {
    return null;
  }
  return {
    fenceChar: ch,
    fenceLen,
    contentStart: nl === -1 ? text.length : nl + 1,
  };
}

function isClosingFenceLine(
  text: string,
  lineStart: number,
  lineEnd: number,
  fenceChar: '`' | '~',
  minLen: number
): boolean {
  let pos = lineStart;
  let spaces = 0;
  while (pos < lineEnd && text[pos] === ' ' && spaces < 3) {
    pos += 1;
    spaces += 1;
  }
  const runLen = countRun(text, pos, fenceChar);
  if (runLen < minLen) return false;
  for (let k = pos + runLen; k < lineEnd; k += 1) {
    if (text[k] !== ' ' && text[k] !== '\t' && text[k] !== '\r') return false;
  }
  return true;
}

function findFenceClose(text: string, from: number, fenceChar: '`' | '~', minLen: number): number {
  let lineStart = from;
  while (lineStart < text.length) {
    const nl = text.indexOf('\n', lineStart);
    const lineEnd = nl === -1 ? text.length : nl;
    if (isClosingFenceLine(text, lineStart, lineEnd, fenceChar, minLen)) {
      return nl === -1 ? text.length : nl + 1;
    }
    if (nl === -1) break;
    lineStart = nl + 1;
  }
  return text.length;
}

function findMatchingBacktickSpan(text: string, afterOpen: number, openLen: number): number {
  let pos = afterOpen;
  while (pos < text.length) {
    const tick = text.indexOf('`', pos);
    if (tick === -1) return -1;
    const runLen = countRun(text, tick, '`');
    if (runLen === openLen) return tick + runLen;
    pos = tick + runLen;
  }
  return -1;
}

/**
 * Strip fenced code blocks (``` / ~~~) and inline code spans (`...`, ``...``) in linear time
 * so URLs inside code snippets never trigger link preview cards.
 */
function stripMarkdownCode(text: string): string {
  let out = '';
  let i = 0;
  const len = text.length;
  while (i < len) {
    const atLineStart = i === 0 || text[i - 1] === '\n';
    if (atLineStart) {
      const fence = matchFenceOpen(text, i);
      if (fence) {
        out += ' ';
        i = findFenceClose(text, fence.contentStart, fence.fenceChar, fence.fenceLen);
        continue;
      }
    }
    if (text[i] === '`') {
      const openLen = countRun(text, i, '`');
      const closeEnd = findMatchingBacktickSpan(text, i + openLen, openLen);
      if (closeEnd === -1) {
        out += text.slice(i, i + openLen);
        i += openLen;
      } else {
        out += ' ';
        i = closeEnd;
      }
      continue;
    }
    out += text[i];
    i += 1;
  }
  return out;
}

function scanUrlEnd(text: string, start: number): number {
  let i = start;
  let parenDepth = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch <= ' ' || ch === '<' || ch === '>' || ch === '"' || ch === "'") {
      break;
    }
    if (ch === '(') {
      parenDepth += 1;
    } else if (ch === ')') {
      if (parenDepth === 0) break;
      parenDepth -= 1;
    }
    i += 1;
  }
  return i;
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

function trimMatchingMarkdownDelimiters(run: string, text: string, matchStart: number): string {
  const delim = matchStart > 0 ? text[matchStart - 1] : '';
  if (delim !== '_' && delim !== '*' && delim !== '~') return run;
  let leading = 0;
  while (matchStart - 1 - leading >= 0 && text[matchStart - 1 - leading] === delim) {
    leading += 1;
  }
  let end = run.length;
  let trimmed = 0;
  while (end > 0 && trimmed < leading && run[end - 1] === delim) {
    end -= 1;
    trimmed += 1;
  }
  return run.slice(0, end);
}

export function extractPreviewUrls(
  text: string,
  max = LINK_PREVIEW_LIMITS.maxPreviewsPerMessage
): ExtractedPreviewLink[] {
  if (!text) return [];
  const stripped = stripMarkdownCode(text);
  const out: ExtractedPreviewLink[] = [];
  const seen = new Set<string>();

  HTTPS_SCHEME_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = HTTPS_SCHEME_RE.exec(stripped)) !== null) {
    const tokenEnd = scanUrlEnd(stripped, match.index);
    const rawRun = stripped.slice(match.index, tokenEnd);
    const run = trimMatchingMarkdownDelimiters(rawRun, stripped, match.index);
    HTTPS_SCHEME_RE.lastIndex = Math.max(tokenEnd, match.index + match[0].length);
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
