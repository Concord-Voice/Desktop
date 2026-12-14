import { LINK_PREVIEW_LIMITS, type LinkPreviewMediaMime } from '../shared/linkPreview';
import { sniffImageMagicBytes } from './linkPreviewHtml';

export interface DirectMediaClassification {
  readonly kind: 'image' | 'audio' | 'video';
  readonly maxBytes: number;
}

const IMAGE_MIME_TYPES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
]);

const AUDIO_MIME_TYPES: ReadonlySet<string> = new Set([
  'audio/mpeg',
  'audio/mp3',
  'audio/ogg',
  'audio/mp4',
  'audio/x-m4a',
  'audio/aac',
  'audio/wav',
  'audio/x-wav',
  'audio/webm',
]);

const VIDEO_MIME_TYPES: ReadonlySet<string> = new Set(['video/mp4', 'video/webm']);

export function classifyDirectMediaContentType(mime: string): DirectMediaClassification | null {
  if (IMAGE_MIME_TYPES.has(mime)) {
    return { kind: 'image', maxBytes: LINK_PREVIEW_LIMITS.maxDirectImageBytes };
  }
  if (AUDIO_MIME_TYPES.has(mime)) {
    return { kind: 'audio', maxBytes: LINK_PREVIEW_LIMITS.maxDirectAudioBytes };
  }
  if (VIDEO_MIME_TYPES.has(mime)) {
    return { kind: 'video', maxBytes: LINK_PREVIEW_LIMITS.maxDirectVideoBytes };
  }
  return null;
}

function matchesAscii(bytes: Uint8Array, offset: number, ascii: string): boolean {
  if (bytes.length < offset + ascii.length) return false;
  for (let i = 0; i < ascii.length; i++) {
    if (bytes[offset + i] !== ascii.codePointAt(i)) return false;
  }
  return true;
}

function isEbmlHeader(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x1a &&
    bytes[1] === 0x45 &&
    bytes[2] === 0xdf &&
    bytes[3] === 0xa3
  );
}

function isIsoBmff(bytes: Uint8Array): boolean {
  return matchesAscii(bytes, 4, 'ftyp');
}

function sniffAudioMagicBytes(bytes: Uint8Array): LinkPreviewMediaMime | null {
  if (bytes.length < 4) return null;
  if (matchesAscii(bytes, 0, 'ID3') || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)) {
    return 'audio/mpeg';
  }
  if (matchesAscii(bytes, 0, 'OggS')) {
    return 'audio/ogg';
  }
  if (matchesAscii(bytes, 0, 'RIFF') && matchesAscii(bytes, 8, 'WAVE')) {
    return 'audio/wav';
  }
  if (isIsoBmff(bytes)) {
    return 'audio/mp4';
  }
  if (isEbmlHeader(bytes)) {
    return 'audio/webm';
  }
  return null;
}

function sniffVideoMagicBytes(bytes: Uint8Array): LinkPreviewMediaMime | null {
  if (bytes.length < 8) return null;
  if (isIsoBmff(bytes)) return 'video/mp4';
  if (isEbmlHeader(bytes)) return 'video/webm';
  return null;
}

export function sniffMediaMagicBytes(
  bytes: Uint8Array,
  kind: 'image' | 'audio' | 'video'
): LinkPreviewMediaMime | null {
  if (kind === 'image') return sniffImageMagicBytes(bytes);
  if (kind === 'audio') return sniffAudioMagicBytes(bytes);
  return sniffVideoMagicBytes(bytes);
}
