import { LINK_PREVIEW_LIMITS, type LinkPreviewThumbnailMime } from '../shared/linkPreview';

export interface ParsedLinkMetadata {
  readonly title: string | null;
  readonly description: string | null;
  readonly siteName: string | null;
  readonly imageUrl: string | null;
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]+/g;
const COLLAPSE_WS_RE = /\s+/g;

export function decodeHtmlEntities(input: string): string {
  if (!input.includes('&')) return input;
  let out = '';
  let i = 0;
  while (i < input.length) {
    const amp = input.indexOf('&', i);
    if (amp === -1) {
      out += input.slice(i);
      break;
    }
    out += input.slice(i, amp);
    const semi = input.indexOf(';', amp + 1);
    if (semi === -1 || semi - amp > 12) {
      out += '&';
      i = amp + 1;
      continue;
    }
    const entity = input.slice(amp + 1, semi);
    let decoded: string | null = null;
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const hex = entity.slice(2);
      if (/^[0-9a-fA-F]+$/.test(hex)) {
        const cp = Number.parseInt(hex, 16);
        if (cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)) {
          decoded = String.fromCodePoint(cp);
        }
      }
    } else if (entity.startsWith('#')) {
      const dec = entity.slice(1);
      if (/^\d+$/.test(dec)) {
        const cp = Number.parseInt(dec, 10);
        if (cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)) {
          decoded = String.fromCodePoint(cp);
        }
      }
    } else {
      const named = NAMED_ENTITIES[entity.toLowerCase()];
      if (named !== undefined) decoded = named;
    }

    if (decoded !== null) {
      out += decoded;
      i = semi + 1;
    } else {
      out += '&';
      i = amp + 1;
    }
  }
  return out;
}

function cleanText(raw: string | undefined, maxLen: number): string | null {
  if (!raw) return null;
  const decoded = decodeHtmlEntities(raw)
    .replace(CONTROL_CHARS_RE, ' ')
    .replace(COLLAPSE_WS_RE, ' ')
    .trim();
  if (decoded.length === 0) return null;
  if (decoded.length <= maxLen) return decoded;
  return `${decoded.slice(0, maxLen - 1).trimEnd()}…`;
}

function parseAttributes(tagBody: string): Map<string, string> {
  const attrs = new Map<string, string>();
  let i = 0;
  const len = tagBody.length;
  while (i < len) {
    while (i < len && /\s/.test(tagBody[i])) i++;
    if (i >= len || tagBody[i] === '/' || tagBody[i] === '>') break;
    const nameStart = i;
    while (i < len && !/[\s=/>]/.test(tagBody[i])) i++;
    const name = tagBody.slice(nameStart, i).toLowerCase();
    while (i < len && /\s/.test(tagBody[i])) i++;
    if (i >= len || tagBody[i] !== '=') {
      if (name) attrs.set(name, '');
      continue;
    }
    i++; // skip '='
    while (i < len && /\s/.test(tagBody[i])) i++;
    if (i >= len) break;
    let value = '';
    const quote = tagBody[i];
    if (quote === '"' || quote === "'") {
      i++;
      const valStart = i;
      while (i < len && tagBody[i] !== quote) i++;
      value = tagBody.slice(valStart, i);
      if (i < len && tagBody[i] === quote) i++;
    } else {
      const valStart = i;
      while (i < len && !/[\s>]/.test(tagBody[i])) i++;
      value = tagBody.slice(valStart, i);
    }
    if (name && !attrs.has(name)) {
      attrs.set(name, value);
    }
  }
  return attrs;
}

function findTagEnd(html: string, start: number): number {
  let quote: string | null = null;
  for (let i = start; i < html.length; i++) {
    const ch = html[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
  }
  return -1;
}

export function extractHtmlMetadata(html: string, baseUrl: string): ParsedLinkMetadata {
  let ogTitle: string | undefined;
  let twitterTitle: string | undefined;
  let docTitle: string | undefined;
  let ogDesc: string | undefined;
  let twitterDesc: string | undefined;
  let metaDesc: string | undefined;
  let ogSiteName: string | undefined;
  let ogImageSecure: string | undefined;
  let ogImage: string | undefined;
  let twitterImage: string | undefined;
  let twitterImageSrc: string | undefined;

  let i = 0;
  const len = html.length;

  while (i < len) {
    const lt = html.indexOf('<', i);
    if (lt === -1) break;

    if (html.startsWith('<!--', lt)) {
      const endComment = html.indexOf('-->', lt + 4);
      if (endComment === -1) break;
      i = endComment + 3;
      continue;
    }

    const gt = findTagEnd(html, lt + 1);
    if (gt === -1) break;

    const rawTag = html.slice(lt + 1, gt).trim();
    i = gt + 1;
    if (!rawTag || rawTag.startsWith('!') || rawTag.startsWith('?')) continue;

    let nameEnd = 0;
    while (nameEnd < rawTag.length && !/[\s/]/.test(rawTag[nameEnd])) nameEnd++;
    const tagName = rawTag.slice(0, nameEnd).toLowerCase();

    if (tagName === 'script' || tagName === 'style') {
      const closeIdx = html.toLowerCase().indexOf(`</${tagName}`, i);
      if (closeIdx === -1) break;
      const closeGt = html.indexOf('>', closeIdx);
      if (closeGt === -1) break;
      i = closeGt + 1;
      continue;
    }

    if (tagName === '/head') {
      break;
    }

    if (tagName === 'title' && docTitle === undefined) {
      const closeTitle = html.toLowerCase().indexOf('</title', i);
      if (closeTitle !== -1) {
        docTitle = html.slice(i, closeTitle);
        const closeGt = html.indexOf('>', closeTitle);
        if (closeGt !== -1) i = closeGt + 1;
      }
      continue;
    }

    if (tagName === 'meta') {
      const attrs = parseAttributes(rawTag.slice(nameEnd));
      const key = (attrs.get('property') ?? attrs.get('name') ?? '').trim().toLowerCase();
      const content = attrs.get('content');
      if (!key || content === undefined) continue;

      switch (key) {
        case 'og:title':
          if (ogTitle === undefined) ogTitle = content;
          break;
        case 'twitter:title':
          if (twitterTitle === undefined) twitterTitle = content;
          break;
        case 'og:description':
          if (ogDesc === undefined) ogDesc = content;
          break;
        case 'twitter:description':
          if (twitterDesc === undefined) twitterDesc = content;
          break;
        case 'description':
          if (metaDesc === undefined) metaDesc = content;
          break;
        case 'og:site_name':
          if (ogSiteName === undefined) ogSiteName = content;
          break;
        case 'og:image:secure_url':
          if (ogImageSecure === undefined) ogImageSecure = content;
          break;
        case 'og:image':
          if (ogImage === undefined) ogImage = content;
          break;
        case 'twitter:image':
          if (twitterImage === undefined) twitterImage = content;
          break;
        case 'twitter:image:src':
          if (twitterImageSrc === undefined) twitterImageSrc = content;
          break;
      }
    }
  }

  const rawImage = ogImageSecure ?? ogImage ?? twitterImage ?? twitterImageSrc;
  let imageUrl: string | null = null;
  if (rawImage) {
    const trimmedImg = decodeHtmlEntities(rawImage).trim();
    if (trimmedImg.length > 0 && trimmedImg.length <= LINK_PREVIEW_LIMITS.maxUrlLength) {
      try {
        const resolved = new URL(trimmedImg, baseUrl);
        if (resolved.protocol === 'https:') {
          resolved.hash = '';
          imageUrl = resolved.toString();
        }
      } catch {
        imageUrl = null;
      }
    }
  }

  return {
    title: cleanText(ogTitle ?? twitterTitle ?? docTitle, LINK_PREVIEW_LIMITS.maxTitleChars),
    description: cleanText(
      ogDesc ?? twitterDesc ?? metaDesc,
      LINK_PREVIEW_LIMITS.maxDescriptionChars
    ),
    siteName: cleanText(ogSiteName, LINK_PREVIEW_LIMITS.maxSiteNameChars),
    imageUrl,
  };
}

export function sniffImageMagicBytes(bytes: Uint8Array): LinkPreviewThumbnailMime | null {
  if (bytes.length < 12) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }

  // GIF: GIF87a or GIF89a
  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return 'image/gif';
  }

  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }

  return null;
}
