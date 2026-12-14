import { describe, it, expect } from 'vitest';
import {
  extractMessagePreviewUrls,
  extractPreviewUrls,
} from '../../../../src/renderer/utils/messaging/linkUrlExtractor';

describe('utils/messaging/linkUrlExtractor', () => {
  it('extracts https URLs, strips trailing punctuation and fragments, and deduplicates', () => {
    const res = extractPreviewUrls(
      'Check https://example.com/a#section, https://example.com/a#other and (https://docs.rs/tokio).'
    );
    expect(res).toEqual([
      {
        url: 'https://example.com/a#section',
        canonicalUrl: 'https://example.com/a',
        hostname: 'example.com',
      },
      {
        url: 'https://docs.rs/tokio',
        canonicalUrl: 'https://docs.rs/tokio',
        hostname: 'docs.rs',
      },
    ]);
  });

  it('skips http, non-443 ports, IP literals, code blocks, inline code, and canonical invite URLs', () => {
    const text = [
      'http://insecure.example.com',
      'https://example.com:8443/port',
      'https://127.0.0.1/local',
      '`https://inline-code.example.com`',
      '```\nhttps://fenced-code.example.com\n```',
      'https://invite.concordvoice.chat/AbCd2345',
      'https://valid.example.com/ok',
    ].join(' ');
    expect(extractPreviewUrls(text)).toEqual([
      {
        url: 'https://valid.example.com/ok',
        canonicalUrl: 'https://valid.example.com/ok',
        hostname: 'valid.example.com',
      },
    ]);
  });

  it('caps at 3 URLs and returns empty when suppressed or undecrypted', () => {
    const four =
      'https://a.example.com https://b.example.com https://c.example.com https://d.example.com';
    expect(extractPreviewUrls(four)).toHaveLength(3);
    expect(extractMessagePreviewUrls(four, { embedsSuppressed: true })).toEqual([]);
    expect(extractMessagePreviewUrls(four, { pendingKeys: true })).toEqual([]);
    expect(extractMessagePreviewUrls(four, { decryptFailed: true })).toEqual([]);
  });

  it('excludes double-backtick inline code spans and tilde-fenced code blocks', () => {
    const text = [
      '``https://double-tick.example.com/a``',
      '~~~\nhttps://tilde-fence.example.com/b\n~~~',
      'https://real.example.com/c',
    ].join('\n');
    expect(extractPreviewUrls(text)).toEqual([
      {
        url: 'https://real.example.com/c',
        canonicalUrl: 'https://real.example.com/c',
        hostname: 'real.example.com',
      },
    ]);
  });

  it('preserves balanced parentheses in URLs while stripping surrounding prose/Markdown parens', () => {
    expect(
      extractPreviewUrls(
        'See (https://en.wikipedia.org/wiki/Function_(mathematics)). Also [a](https://a.example.com/x_(1))[b](https://b.example.com/y)'
      )
    ).toEqual([
      {
        url: 'https://en.wikipedia.org/wiki/Function_(mathematics)',
        canonicalUrl: 'https://en.wikipedia.org/wiki/Function_(mathematics)',
        hostname: 'en.wikipedia.org',
      },
      {
        url: 'https://a.example.com/x_(1)',
        canonicalUrl: 'https://a.example.com/x_(1)',
        hostname: 'a.example.com',
      },
      {
        url: 'https://b.example.com/y',
        canonicalUrl: 'https://b.example.com/y',
        hostname: 'b.example.com',
      },
    ]);
  });

  it('strips surrounding Markdown emphasis and strikethrough delimiters while preserving bare trailing ~ and *', () => {
    expect(
      extractPreviewUrls(
        '**https://example.com/bold** ~~https://example.com/strike~~ _https://example.com/italic_'
      )
    ).toEqual([
      {
        url: 'https://example.com/bold',
        canonicalUrl: 'https://example.com/bold',
        hostname: 'example.com',
      },
      {
        url: 'https://example.com/strike',
        canonicalUrl: 'https://example.com/strike',
        hostname: 'example.com',
      },
      {
        url: 'https://example.com/italic',
        canonicalUrl: 'https://example.com/italic',
        hostname: 'example.com',
      },
    ]);

    expect(
      extractPreviewUrls(
        '**See https://example.com/page** ~~see https://example.com/page2~~ **done** https://example.com/y*'
      )
    ).toEqual([
      {
        url: 'https://example.com/page',
        canonicalUrl: 'https://example.com/page',
        hostname: 'example.com',
      },
      {
        url: 'https://example.com/page2',
        canonicalUrl: 'https://example.com/page2',
        hostname: 'example.com',
      },
      {
        url: 'https://example.com/y*',
        canonicalUrl: 'https://example.com/y*',
        hostname: 'example.com',
      },
    ]);

    expect(extractPreviewUrls('https://example.com/x~ https://example.com/y*')).toEqual([
      {
        url: 'https://example.com/x~',
        canonicalUrl: 'https://example.com/x~',
        hostname: 'example.com',
      },
      {
        url: 'https://example.com/y*',
        canonicalUrl: 'https://example.com/y*',
        hostname: 'example.com',
      },
    ]);
  });

  it('excludes 4-space and tab-indented Markdown code blocks while keeping normal URLs', () => {
    const text = [
      '    https://indented-spaces.example.com/a',
      '',
      '\thttps://indented-tab.example.com/b',
      '',
      'Normal: https://normal.example.com/c',
    ].join('\n');
    expect(extractPreviewUrls(text)).toEqual([
      {
        url: 'https://normal.example.com/c',
        canonicalUrl: 'https://normal.example.com/c',
        hostname: 'normal.example.com',
      },
    ]);
  });
});
