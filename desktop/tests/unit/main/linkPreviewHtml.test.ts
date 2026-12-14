import { describe, it, expect } from 'vitest';
import {
  decodeHtmlEntities,
  extractHtmlMetadata,
  sniffImageMagicBytes,
} from '../../../src/main/linkPreviewHtml';

describe('main/linkPreviewHtml', () => {
  it('decodes named and numeric HTML entities safely', () => {
    expect(decodeHtmlEntities('Tom &amp; Jerry &lt;3&#39;s &#x27;test&#x27;')).toBe(
      "Tom & Jerry <3's 'test'"
    );
    expect(decodeHtmlEntities('&#xD800; &#99999999;')).toBe('&#xD800; &#99999999;');
  });

  it('extracts OG, Twitter, and HTML metadata with correct precedence', () => {
    const html = `
      <!doctype html>
      <html>
        <head>
          <title>Fallback Title</title>
          <meta name="description" content="Fallback desc" />
          <meta property="og:title" content="OG &amp; Title" />
          <meta name="twitter:title" content="Twitter Title" />
          <meta name="twitter:description" content="Twitter desc" />
          <meta property="og:site_name" content="Example Site" />
          <meta property="og:image" content="/assets/card.png#frag" />
        </head>
        <body><p>Body</p></body>
      </html>
    `;
    expect(extractHtmlMetadata(html, 'https://example.com/post/1')).toEqual({
      title: 'OG & Title',
      description: 'Twitter desc',
      siteName: 'Example Site',
      imageUrl: 'https://example.com/assets/card.png',
      audioUrl: null,
      durationSeconds: null,
    });
  });

  it('ignores meta tags inside comments, scripts, and styles', () => {
    const html = `
      <head>
        <!-- <meta property="og:title" content="Commented" /> -->
        <script>const x = '<meta property="og:title" content="Scripted" />';</script>
        <style>/* <meta property="og:title" content="Styled" /> */</style>
        <title>Real Title</title>
      </head>
    `;
    expect(extractHtmlMetadata(html, 'https://example.com')).toEqual({
      title: 'Real Title',
      description: null,
      siteName: null,
      imageUrl: null,
      audioUrl: null,
      durationSeconds: null,
    });
  });

  it('discards non-https image URLs and truncates overly long strings', () => {
    const longTitle = 'A'.repeat(250);
    const html = `
      <head>
        <meta property="og:title" content="${longTitle}" />
        <meta property="og:image" content="http://insecure.example.com/a.png" />
      </head>
    `;
    const meta = extractHtmlMetadata(html, 'https://example.com');
    expect(meta.title).toHaveLength(200);
    expect(meta.title?.endsWith('…')).toBe(true);
    expect(meta.imageUrl).toBeNull();
  });

  it('sniffs PNG, JPEG, GIF, and WebP magic bytes and rejects SVG/HTML', () => {
    expect(
      sniffImageMagicBytes(
        new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
      )
    ).toBe('image/png');
    expect(
      sniffImageMagicBytes(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]))
    ).toBe('image/jpeg');
    expect(sniffImageMagicBytes(Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00'))).toBe('image/gif');
    expect(sniffImageMagicBytes(Buffer.from('RIFF\x24\x00\x00\x00WEBP'))).toBe('image/webp');
    expect(
      sniffImageMagicBytes(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg">'))
    ).toBeNull();
    expect(sniffImageMagicBytes(Buffer.from('<html><body></body></html>'))).toBeNull();
  });

  it('stops scanning at </head> or <body> so body metadata cannot override head metadata', () => {
    const html = `
      <html>
        <head><title>Head Title</title></head>
        <body>
          <meta property="og:title" content="Body Override" />
          <meta property="og:image" content="https://evil.example.com/body.png" />
        </body>
      </html>
    `;
    expect(extractHtmlMetadata(html, 'https://example.com/page')).toEqual({
      title: 'Head Title',
      description: null,
      siteName: null,
      imageUrl: null,
      audioUrl: null,
      durationSeconds: null,
    });
  });

  it('extracts og:audio and music/video duration metadata', () => {
    const html = `
      <head>
        <meta property="og:title" content="Track" />
        <meta property="og:audio:secure_url" content="https://p.scdn.co/mp3-preview/abc" />
        <meta property="music:duration" content="195" />
      </head>
    `;
    expect(extractHtmlMetadata(html, 'https://open.spotify.com/track/123')).toEqual({
      title: 'Track',
      description: null,
      siteName: null,
      imageUrl: null,
      audioUrl: 'https://p.scdn.co/mp3-preview/abc',
      durationSeconds: 195,
    });
  });
});
