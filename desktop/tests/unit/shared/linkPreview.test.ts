import { describe, it, expect } from 'vitest';
import {
  DEFAULT_LINK_PREVIEW_POLICY,
  LINK_PREVIEW_LIMITS,
  applyTrustDomainToPolicy,
  deriveCoarseAllowEmbeddedContent,
  deriveTrustDomain,
  domainMatchesRule,
  evaluateLinkPreviewPolicy,
  isIpLiteralHost,
  normalizeDomainEntry,
  normalizeDomainList,
  sanitizeLinkPreviewPolicy,
  stripUrlTrackingParams,
} from '../../../src/shared/linkPreview';

describe('shared/linkPreview', () => {
  describe('isIpLiteralHost', () => {
    it('detects IPv4, IPv6, and integer/hex IP literals', () => {
      expect(isIpLiteralHost('127.0.0.1')).toBe(true);
      expect(isIpLiteralHost('1.1.1.1')).toBe(true);
      expect(isIpLiteralHost('[::1]')).toBe(true);
      expect(isIpLiteralHost('::1')).toBe(true);
      expect(isIpLiteralHost('2130706433')).toBe(true);
      expect(isIpLiteralHost('0x7f000001')).toBe(true);
      expect(isIpLiteralHost('example.com')).toBe(false);
    });
  });

  describe('normalizeDomainEntry', () => {
    it('normalizes uppercase, wildcards, leading/trailing dots, URLs, and IDN punycode', () => {
      expect(normalizeDomainEntry('  Example.COM.  ')).toBe('example.com');
      expect(normalizeDomainEntry('*.github.com')).toBe('github.com');
      expect(normalizeDomainEntry('.docs.rs')).toBe('docs.rs');
      expect(normalizeDomainEntry('https://News.YCombinator.com/item?id=1')).toBe(
        'news.ycombinator.com'
      );
      expect(normalizeDomainEntry('münchen.de')).toBe('xn--mnchen-3ya.de');
    });

    it('rejects invalid inputs, IP literals, single-label hosts, and public suffixes', () => {
      expect(normalizeDomainEntry('')).toBeNull();
      expect(normalizeDomainEntry('   ')).toBeNull();
      expect(normalizeDomainEntry('bad domain.com')).toBeNull();
      expect(normalizeDomainEntry('example.com\n')).toBe('example.com'); // trimmed
      expect(normalizeDomainEntry('exa\nmple.com')).toBeNull();
      expect(normalizeDomainEntry('example.com/path')).toBeNull();
      expect(normalizeDomainEntry('example.com:443')).toBeNull();
      expect(normalizeDomainEntry('https://user:pass@example.com')).toBeNull();
      expect(normalizeDomainEntry('127.0.0.1')).toBeNull();
      expect(normalizeDomainEntry('[::1]')).toBeNull();
      expect(normalizeDomainEntry('0x7f000001')).toBeNull();
      expect(normalizeDomainEntry('localhost')).toBeNull();
      expect(normalizeDomainEntry('com')).toBeNull();
      expect(normalizeDomainEntry('co.uk')).toBeNull();
      expect(normalizeDomainEntry('com.au')).toBeNull();
      expect(normalizeDomainEntry('-bad.example.com')).toBeNull();
      expect(normalizeDomainEntry(`${'a'.repeat(250)}.com`)).toBeNull();
    });
  });

  describe('normalizeDomainList & sanitizeLinkPreviewPolicy', () => {
    it('deduplicates, sorts, and caps at maxDomainsPerList', () => {
      const list = Array.from(
        { length: 220 },
        (_, i) => `d${String(i).padStart(3, '0')}.example.com`
      );
      list.push('d000.example.com', 'invalid', '127.0.0.1');
      const normalized = normalizeDomainList(list);
      expect(normalized).toHaveLength(LINK_PREVIEW_LIMITS.maxDomainsPerList);
      expect(normalized[0]).toBe('d000.example.com');
    });

    it('sanitizes malformed policy objects fail-closed to deny_all', () => {
      expect(sanitizeLinkPreviewPolicy(null)).toEqual(DEFAULT_LINK_PREVIEW_POLICY);
      expect(sanitizeLinkPreviewPolicy({ mode: 'bogus', allowDomains: ['GitHub.com'] })).toEqual({
        mode: 'deny_all',
        allowDomains: ['github.com'],
        denyDomains: [],
        stripTrackingParams: true,
      });
      expect(
        sanitizeLinkPreviewPolicy({ mode: 'allow_all', stripTrackingParams: false })
          .stripTrackingParams
      ).toBe(false);
    });
  });

  describe('domainMatchesRule & evaluateLinkPreviewPolicy', () => {
    it('matches exact and subdomain labels only', () => {
      expect(domainMatchesRule('github.com', 'github.com')).toBe(true);
      expect(domainMatchesRule('gist.github.com', 'github.com')).toBe(true);
      expect(domainMatchesRule('evilgithub.com', 'github.com')).toBe(false);
      expect(domainMatchesRule('github.com.evil.com', 'github.com')).toBe(false);
    });

    it('evaluates all 4 policy modes accurately', () => {
      expect(
        evaluateLinkPreviewPolicy('github.com', {
          mode: 'deny_all',
          allowDomains: ['github.com'],
          denyDomains: [],
        })
      ).toBe('deny');

      expect(
        evaluateLinkPreviewPolicy('gist.github.com', {
          mode: 'allow_exceptions',
          allowDomains: ['github.com'],
          denyDomains: [],
        })
      ).toBe('allow');
      expect(
        evaluateLinkPreviewPolicy('example.com', {
          mode: 'allow_exceptions',
          allowDomains: ['github.com'],
          denyDomains: [],
        })
      ).toBe('deny');

      expect(
        evaluateLinkPreviewPolicy('tracker.evil.com', {
          mode: 'deny_exceptions',
          allowDomains: [],
          denyDomains: ['evil.com'],
        })
      ).toBe('deny');
      expect(
        evaluateLinkPreviewPolicy('example.com', {
          mode: 'deny_exceptions',
          allowDomains: [],
          denyDomains: ['evil.com'],
        })
      ).toBe('allow');

      expect(
        evaluateLinkPreviewPolicy('example.com', {
          mode: 'allow_all',
          allowDomains: [],
          denyDomains: ['example.com'],
        })
      ).toBe('allow');
    });
  });

  describe('deriveTrustDomain & applyTrustDomainToPolicy', () => {
    it('strips a single leading www. when remaining domain is valid', () => {
      expect(deriveTrustDomain('www.nytimes.com')).toBe('nytimes.com');
      expect(deriveTrustDomain('gist.github.com')).toBe('gist.github.com');
      expect(deriveTrustDomain('www.co.uk')).toBe('www.co.uk');
    });

    it('handles trust transitions across all 4 modes', () => {
      const fromDenyAll = applyTrustDomainToPolicy(DEFAULT_LINK_PREVIEW_POLICY, 'www.example.com');
      expect(fromDenyAll).toEqual({
        domain: 'example.com',
        policy: {
          mode: 'allow_exceptions',
          allowDomains: ['example.com'],
          denyDomains: [],
          stripTrackingParams: true,
        },
      });

      const fromAllowExceptions = applyTrustDomainToPolicy(
        { mode: 'allow_exceptions', allowDomains: ['a.com'], denyDomains: [] },
        'b.com'
      );
      expect(fromAllowExceptions).toEqual({
        domain: 'b.com',
        policy: { mode: 'allow_exceptions', allowDomains: ['a.com', 'b.com'], denyDomains: [] },
      });

      const fromDenyExceptions = applyTrustDomainToPolicy(
        { mode: 'deny_exceptions', allowDomains: [], denyDomains: ['example.com', 'other.com'] },
        'sub.example.com'
      );
      expect(fromDenyExceptions).toEqual({
        domain: 'sub.example.com',
        policy: { mode: 'deny_exceptions', allowDomains: [], denyDomains: ['other.com'] },
      });

      const fullList = Array.from(
        { length: LINK_PREVIEW_LIMITS.maxDomainsPerList },
        (_, i) => `d${i}.example.com`
      );
      expect(
        applyTrustDomainToPolicy(
          { mode: 'allow_exceptions', allowDomains: fullList, denyDomains: [] },
          'extra.example.com'
        )
      ).toEqual({ error: 'list_full' });
      expect(
        applyTrustDomainToPolicy(
          { mode: 'deny_all', allowDomains: fullList, denyDomains: [] },
          'extra.example.com'
        )
      ).toEqual({ error: 'list_full' });
    });
  });

  describe('deriveCoarseAllowEmbeddedContent', () => {
    it('maps 4-state policy to server coarse boolean', () => {
      expect(deriveCoarseAllowEmbeddedContent(DEFAULT_LINK_PREVIEW_POLICY)).toBe(false);
      expect(
        deriveCoarseAllowEmbeddedContent({
          mode: 'allow_exceptions',
          allowDomains: [],
          denyDomains: [],
        })
      ).toBe(false);
      expect(
        deriveCoarseAllowEmbeddedContent({
          mode: 'allow_exceptions',
          allowDomains: ['github.com'],
          denyDomains: [],
        })
      ).toBe(true);
      expect(
        deriveCoarseAllowEmbeddedContent({
          mode: 'deny_exceptions',
          allowDomains: [],
          denyDomains: [],
        })
      ).toBe(true);
      expect(
        deriveCoarseAllowEmbeddedContent({
          mode: 'allow_all',
          allowDomains: [],
          denyDomains: [],
        })
      ).toBe(true);
    });
  });

  describe('stripUrlTrackingParams', () => {
    it('strips sharer-identifying and ad-tracking params while preserving functional params', () => {
      expect(
        stripUrlTrackingParams(
          'https://www.youtube.com/watch?v=dQw4w9WgXcQ&si=abc123&t=42s&utm_source=share&feature=shared'
        )
      ).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s');

      expect(
        stripUrlTrackingParams(
          'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC?si=xyz&utm_medium=copy'
        )
      ).toBe('https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC');

      expect(
        stripUrlTrackingParams('https://www.instagram.com/reel/C123/?igsh=MzRlODBiNWFlZA==')
      ).toBe('https://www.instagram.com/reel/C123/');

      expect(
        stripUrlTrackingParams(
          'https://www.tiktok.com/@user/video/12345?_t=8abc&_r=1&sender_device=pc'
        )
      ).toBe('https://www.tiktok.com/@user/video/12345');

      expect(
        stripUrlTrackingParams('https://music.apple.com/us/album/foo/123?i=456&fbclid=bad')
      ).toBe('https://music.apple.com/us/album/foo/123?i=456');
    });
  });
});
