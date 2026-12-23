import { describe, expect, it } from 'vitest';
import { renderHostedHeaders } from './web-headers';

interface Rule {
  path: string;
  headers: [name: string, value: string][];
}

function parseRules(text: string): Rule[] {
  const rules: Rule[] = [];
  for (const line of text.split('\n')) {
    if (line === '' || line.startsWith('#')) continue;
    const header = /^ {2}([\w-]+): (.+)$/.exec(line);
    if (header) rules.at(-1)?.headers.push([header[1], header[2]]);
    else rules.push({ path: line, headers: [] });
  }
  return rules;
}

const text = renderHostedHeaders();
const rules = parseRules(text);

/** What the host sends: every matching rule applies, and a header set twice is joined. */
function headersFor(url: string): Record<string, string> {
  const sent: Record<string, string> = {};
  for (const { path, headers } of rules) {
    const matches = path.endsWith('*') ? url.startsWith(path.slice(0, -1)) : url === path;
    if (!matches) continue;
    for (const [name, value] of headers) {
      sent[name] = name in sent ? `${sent[name]}, ${value}` : value;
    }
  }
  return sent;
}

const csp = Object.fromEntries(
  headersFor('/')
    ['Content-Security-Policy'].split('; ')
    .map((directive) => {
      const [name, ...values] = directive.split(' ');
      return [name, values];
    })
);

describe('hosted _headers for the web client', () => {
  it.each([
    ['/', 'no-cache'],
    ['/index.html', 'no-cache'],
    ['/version.json', 'no-store'],
    ['/assets/main-abc123.js', 'public, max-age=31536000, immutable'],
    ['/sounds/dm.wav', undefined],
  ])('gives %s one Cache-Control value', (url, expected) => {
    expect(headersFor(url)['Cache-Control']).toBe(expected);
  });

  it.each(['/', '/version.json', '/assets/main-abc123.js', '/sounds/dm.wav'])(
    'sends the security headers on %s',
    (url) => {
      expect(headersFor(url)).toMatchObject({
        'Content-Security-Policy': expect.stringContaining("frame-ancestors 'none'"),
        'Cross-Origin-Opener-Policy': 'same-origin',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
      });
    }
  );

  it('allows exactly these sources: no loopback, wildcard or bare scheme', () => {
    const api = 'https://api.concordvoice.chat';
    expect(csp).toEqual({
      'default-src': ["'self'"],
      'script-src': ["'self'", "'wasm-unsafe-eval'"],
      'style-src': ["'self'", "'unsafe-inline'"],
      'connect-src': [
        "'self'",
        api,
        'wss://api.concordvoice.chat',
        'https://media.concordvoice.chat',
        'wss://media.concordvoice.chat',
      ],
      'img-src': ["'self'", 'data:', 'blob:', api],
      'media-src': ["'self'", 'blob:', api],
      'font-src': ["'self'"],
      'worker-src': ["'self'"],
      'frame-src': ["'none'"],
      'object-src': ["'none'"],
      'base-uri': ["'none'"],
      'form-action': ["'none'"],
      'frame-ancestors': ["'none'"],
    });
  });

  it('lets the page capture camera, microphone and screen', () => {
    expect(headersFor('/')['Permissions-Policy']).toContain(
      'camera=(self), microphone=(self), display-capture=(self)'
    );
  });

  it('keeps each line under the 2,000 characters that Cloudflare reads', () => {
    expect(Math.max(...text.split('\n').map((line) => line.length))).toBeLessThan(2000);
  });
});
