import { describe, it, expect } from 'vitest';
import {
  classifyDirectMediaContentType,
  sniffMediaMagicBytes,
} from '../../../src/main/linkPreviewMedia';

describe('main/linkPreviewMedia', () => {
  it('classifies direct image, audio, and video content types with bounded caps', () => {
    expect(classifyDirectMediaContentType('image/png')?.kind).toBe('image');
    expect(classifyDirectMediaContentType('audio/mpeg')?.kind).toBe('audio');
    expect(classifyDirectMediaContentType('audio/mp4')?.kind).toBe('audio');
    expect(classifyDirectMediaContentType('video/mp4')?.kind).toBe('video');
    expect(classifyDirectMediaContentType('video/webm')?.kind).toBe('video');
    expect(classifyDirectMediaContentType('image/svg+xml')).toBeNull();
    expect(classifyDirectMediaContentType('text/html')).toBeNull();
  });

  it('sniffs MP3, OGG, WAV, M4A, WebM audio, and MP4/WebM video magic bytes and rejects HTML/SVG', () => {
    expect(sniffMediaMagicBytes(Buffer.from('ID3\x04\x00\x00\x00\x00'), 'audio')).toBe(
      'audio/mpeg'
    );
    expect(sniffMediaMagicBytes(new Uint8Array([0xff, 0xfb, 0x90, 0x00]), 'audio')).toBe(
      'audio/mpeg'
    );
    expect(sniffMediaMagicBytes(Buffer.from('OggS\x00\x02\x00\x00'), 'audio')).toBe('audio/ogg');
    expect(sniffMediaMagicBytes(Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt '), 'audio')).toBe(
      'audio/wav'
    );
    expect(
      sniffMediaMagicBytes(
        new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]),
        'audio'
      )
    ).toBe('audio/mp4');
    expect(sniffMediaMagicBytes(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x93]), 'audio')).toBe(
      'audio/webm'
    );

    expect(
      sniffMediaMagicBytes(
        new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]),
        'video'
      )
    ).toBe('video/mp4');
    expect(
      sniffMediaMagicBytes(
        new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x93, 0x42, 0x86, 0x81]),
        'video'
      )
    ).toBe('video/webm');

    expect(sniffMediaMagicBytes(Buffer.from('<html><body></body></html>'), 'audio')).toBeNull();
    expect(sniffMediaMagicBytes(Buffer.from('<svg></svg>'), 'video')).toBeNull();
  });
});
