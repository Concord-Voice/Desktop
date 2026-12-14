// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import https from 'node:https';
import type dns from 'node:dns';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fetchLinkPreview } from '../../../src/main/linkPreviewFetcher';
import { LINK_PREVIEW_LIMITS } from '../../../src/shared/linkPreview';

const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

function generateSelfSignedCert(): { key: string; cert: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-cert-'));
  const keyPath = path.join(dir, 'key.pem');
  const certPath = path.join(dir, 'cert.pem');
  try {
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-keyout',
        keyPath,
        '-out',
        certPath,
        '-days',
        '1',
        '-nodes',
        '-subj',
        '/CN=preview.example.com',
        '-addext',
        'subjectAltName=DNS:preview.example.com,DNS:cdn.example.com,DNS:other.example.org',
      ],
      { stdio: 'ignore' }
    );
    return {
      key: fs.readFileSync(keyPath, 'utf8'),
      cert: fs.readFileSync(certPath, 'utf8'),
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('main/linkPreviewFetcher', () => {
  let server: https.Server;
  let port: number;
  let certPem: string;
  let lastRequestHeaders: Record<string, string | string[] | undefined> = {};

  beforeAll(async () => {
    const { key, cert } = generateSelfSignedCert();
    certPem = cert;
    server = https.createServer({ key, cert }, (req, res) => {
      lastRequestHeaders = req.headers;
      const url = req.url ?? '/';

      if (url === '/article') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`
          <html>
            <head>
              <meta property="og:title" content="Article Title" />
              <meta property="og:description" content="Article summary" />
              <meta property="og:site_name" content="Example" />
              <meta property="og:image" content="https://cdn.example.com:${port}/thumb.png" />
            </head>
            <body>Hello</body>
          </html>
        `);
        return;
      }

      if (url === '/thumb.png') {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(VALID_PNG);
        return;
      }

      if (url === '/track.mp3') {
        res.writeHead(200, { 'Content-Type': 'audio/mpeg' });
        res.end(Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x00'));
        return;
      }

      if (url === '/clip.mp4') {
        res.writeHead(200, { 'Content-Type': 'video/mp4' });
        res.end(
          new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d])
        );
        return;
      }

      if (url.startsWith('/yt-oembed')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            title: 'Mock Video',
            author_name: 'Creator',
            provider_name: 'YouTube',
            thumbnail_url: 'https://cdn.example.com/thumb.png',
          })
        );
        return;
      }

      if (url === '/tracked?v=1') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><head><title>Stripped OK</title></head></html>');
        return;
      }

      if (url === '/thumb-svg-spoof.png') {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
        return;
      }

      if (url === '/article-spoof-thumb') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`
          <html><head>
            <meta property="og:title" content="Text Survives" />
            <meta property="og:image" content="/thumb-svg-spoof.png" />
          </head></html>
        `);
        return;
      }

      if (url === '/redirect-other') {
        res.writeHead(302, { Location: `https://other.example.org:${port}/article` });
        res.end();
        return;
      }

      if (url === '/redirect-http') {
        res.writeHead(302, { Location: 'http://preview.example.com/article' });
        res.end();
        return;
      }

      if (url === '/redirect-loop') {
        res.writeHead(302, { Location: '/redirect-loop' });
        res.end();
        return;
      }

      if (url === '/plain-json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"hello":"world"}');
        return;
      }

      if (url === '/large-html') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        const head = '<head><meta property="og:title" content="Truncated OK" /></head>';
        const filler = 'x'.repeat(LINK_PREVIEW_LIMITS.maxHtmlBytes + 50_000);
        res.end(`<html>${head}<body>${filler}</body></html>`);
        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        port = typeof addr === 'object' && addr ? addr.port : 0;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const loopbackResolver: typeof dns.lookup = ((
    _host: string,
    _opts: unknown,
    cb: (err: NodeJS.ErrnoException | null, addresses: dns.LookupAddress[]) => void
  ) => {
    cb(null, [{ address: '127.0.0.1', family: 4 }]);
  }) as unknown as typeof dns.lookup;

  it('rejects non-https schemes, non-443 ports in prod, and IP literals', async () => {
    expect(await fetchLinkPreview({ url: 'http://example.com/a', trigger: 'on-demand' })).toEqual({
      ok: false,
      reason: 'unsupported_scheme',
    });

    expect(
      await fetchLinkPreview({ url: 'https://example.com:8443/a', trigger: 'on-demand' })
    ).toEqual({ ok: false, reason: 'unsupported_scheme' });

    expect(await fetchLinkPreview({ url: 'https://127.0.0.1/a', trigger: 'on-demand' })).toEqual({
      ok: false,
      reason: 'blocked_address',
    });

    expect(await fetchLinkPreview({ url: 'https://[::1]/a', trigger: 'on-demand' })).toEqual({
      ok: false,
      reason: 'blocked_address',
    });
  });

  it('wholesale-denies DNS answers containing any private, loopback, metadata, or NAT64 address', async () => {
    const cases = [
      [
        { address: '93.184.216.34', family: 4 },
        { address: '127.0.0.1', family: 4 },
      ],
      [{ address: '169.254.169.254', family: 4 }],
      [{ address: '10.0.0.5', family: 4 }],
      [{ address: '64:ff9b::10.0.0.1', family: 6 }],
    ];

    for (const addrs of cases) {
      const resolver = ((
        _h: string,
        _o: unknown,
        cb: (err: NodeJS.ErrnoException | null, a: dns.LookupAddress[]) => void
      ) => cb(null, addrs)) as unknown as typeof dns.lookup;

      const res = await fetchLinkPreview(
        { url: 'https://example.com/test', trigger: 'on-demand' },
        { resolver }
      );
      expect(res).toEqual({ ok: false, reason: 'blocked_address' });
    }
  });

  it('fetches metadata + magic-byte-verified thumbnail with zero credentials and DNS pinning', async () => {
    let dnsCalls = 0;
    const countingResolver: typeof dns.lookup = ((
      host: string,
      opts: unknown,
      cb: (err: NodeJS.ErrnoException | null, a: dns.LookupAddress[]) => void
    ) => {
      dnsCalls += 1;
      loopbackResolver(host, opts as dns.LookupAllOptions, cb);
    }) as unknown as typeof dns.lookup;

    const res = await fetchLinkPreview(
      {
        url: `https://preview.example.com:${port}/article`,
        trigger: 'auto',
        policy: {
          mode: 'allow_exceptions',
          allowDomains: ['example.com'],
          denyDomains: [],
        },
      },
      {
        resolver: countingResolver,
        allowTestPort: true,
        allowLoopbackForTestServer: true,
        testCa: certPem,
      }
    );

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.preview.title).toBe('Article Title');
      expect(res.preview.description).toBe('Article summary');
      expect(res.preview.siteName).toBe('Example');
      expect(res.preview.finalDomain).toBe('preview.example.com');
      expect(res.preview.thumbnail?.mimeType).toBe('image/png');
      expect(Buffer.from(res.preview.thumbnail!.bytes)).toEqual(VALID_PNG);
    }
    // 1 DNS lookup for HTML + 1 for thumbnail
    expect(dnsCalls).toBe(2);
    expect(lastRequestHeaders.cookie).toBeUndefined();
    expect(lastRequestHeaders.referer).toBeUndefined();
    expect(lastRequestHeaders['accept-encoding']).toBe('identity');
  });

  it('drops spoofed SVG thumbnails while preserving text metadata', async () => {
    const res = await fetchLinkPreview(
      { url: `https://preview.example.com:${port}/article-spoof-thumb`, trigger: 'on-demand' },
      {
        resolver: loopbackResolver,
        allowTestPort: true,
        allowLoopbackForTestServer: true,
        testCa: certPem,
      }
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.preview.title).toBe('Text Survives');
      expect(res.preview.thumbnail).toBeNull();
    }
  });

  it('enforces policy on redirect hops for auto trigger and skips unapproved CDN thumbnails under allow_exceptions', async () => {
    const deniedRedirect = await fetchLinkPreview(
      {
        url: `https://preview.example.com:${port}/redirect-other`,
        trigger: 'auto',
        policy: {
          mode: 'allow_exceptions',
          allowDomains: ['preview.example.com'],
          denyDomains: [],
        },
      },
      {
        resolver: loopbackResolver,
        allowTestPort: true,
        allowLoopbackForTestServer: true,
        testCa: certPem,
      }
    );
    expect(deniedRedirect).toEqual({ ok: false, reason: 'policy_denied' });

    const textOnlyThumbDenied = await fetchLinkPreview(
      {
        url: `https://preview.example.com:${port}/article`,
        trigger: 'auto',
        policy: {
          mode: 'allow_exceptions',
          allowDomains: ['preview.example.com'], // cdn.example.com is NOT allowed
          denyDomains: [],
        },
      },
      {
        resolver: loopbackResolver,
        allowTestPort: true,
        allowLoopbackForTestServer: true,
        testCa: certPem,
      }
    );
    expect(textOnlyThumbDenied.ok).toBe(true);
    if (textOnlyThumbDenied.ok) {
      expect(textOnlyThumbDenied.preview.title).toBe('Article Title');
      expect(textOnlyThumbDenied.preview.thumbnail).toBeNull();
    }
  });

  it('blocks HTTPS->HTTP downgrade redirects, redirect loops, and non-HTML content', async () => {
    const baseDeps = {
      resolver: loopbackResolver,
      allowTestPort: true,
      allowLoopbackForTestServer: true,
      testCa: certPem,
    };

    expect(
      await fetchLinkPreview(
        { url: `https://preview.example.com:${port}/redirect-http`, trigger: 'on-demand' },
        baseDeps
      )
    ).toEqual({ ok: false, reason: 'unsupported_scheme' });

    expect(
      await fetchLinkPreview(
        { url: `https://preview.example.com:${port}/redirect-loop`, trigger: 'on-demand' },
        baseDeps
      )
    ).toEqual({ ok: false, reason: 'too_many_redirects' });

    expect(
      await fetchLinkPreview(
        { url: `https://preview.example.com:${port}/plain-json`, trigger: 'on-demand' },
        baseDeps
      )
    ).toEqual({ ok: false, reason: 'unsupported_content' });

    const largeRes = await fetchLinkPreview(
      { url: `https://preview.example.com:${port}/large-html`, trigger: 'on-demand' },
      baseDeps
    );
    expect(largeRes.ok).toBe(true);
    if (largeRes.ok) {
      expect(largeRes.preview.title).toBe('Truncated OK');
    }
  });

  it('aborts promptly while DNS lookup is pending without releasing semaphore until resolver completes', async () => {
    let pendingCb!: (err: NodeJS.ErrnoException | null, a: dns.LookupAddress[]) => void;
    const hungResolver = ((
      _h: string,
      _o: unknown,
      cb: (err: NodeJS.ErrnoException | null, a: dns.LookupAddress[]) => void
    ) => {
      pendingCb = cb;
    }) as unknown as typeof dns.lookup;

    let released = false;
    const trackingSemaphore = {
      acquire: async () => () => {
        released = true;
      },
    };

    const controller = new AbortController();
    const pending = fetchLinkPreview(
      { url: 'https://example.com/hung-dns', trigger: 'on-demand' },
      { resolver: hungResolver, dnsSemaphore: trackingSemaphore, signal: controller.signal }
    );

    await vi.waitFor(() => expect(pendingCb).toBeTypeOf('function'));
    controller.abort();
    expect(await pending).toEqual({ ok: false, reason: 'timeout' });
    expect(released).toBe(false);

    pendingCb(null, [{ address: '93.184.216.34', family: 4 }]);
    expect(released).toBe(true);
  });

  it('fetches direct image/audio/video, provider oEmbed rich media, and strips tracking params', async () => {
    const baseDeps = {
      resolver: loopbackResolver,
      allowTestPort: true,
      allowLoopbackForTestServer: true,
      testCa: certPem,
    };

    const audioRes = await fetchLinkPreview(
      { url: `https://cdn.example.com:${port}/track.mp3`, trigger: 'on-demand' },
      baseDeps
    );
    expect(audioRes.ok).toBe(true);
    if (audioRes.ok) {
      expect(audioRes.preview.kind).toBe('audio');
      expect(audioRes.preview.media?.mimeType).toBe('audio/mpeg');
    }

    const videoRes = await fetchLinkPreview(
      { url: `https://cdn.example.com:${port}/clip.mp4`, trigger: 'on-demand' },
      baseDeps
    );
    expect(videoRes.ok).toBe(true);
    if (videoRes.ok) {
      expect(videoRes.preview.kind).toBe('video');
      expect(videoRes.preview.media?.mimeType).toBe('video/mp4');
    }

    const strippedRes = await fetchLinkPreview(
      {
        url: `https://preview.example.com:${port}/tracked?v=1&si=leak&utm_source=x`,
        trigger: 'on-demand',
        stripTrackingParams: true,
      },
      baseDeps
    );
    expect(strippedRes.ok).toBe(true);
    if (strippedRes.ok) {
      expect(strippedRes.preview.title).toBe('Stripped OK');
    }

    const ytRes = await fetchLinkPreview(
      { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&si=secret', trigger: 'on-demand' },
      {
        ...baseDeps,
        testRewriteSecondaryUrl: (u) => {
          if (u.startsWith('https://www.youtube.com/oembed')) {
            return `https://preview.example.com:${port}/yt-oembed`;
          }
          if (u === 'https://cdn.example.com/thumb.png') {
            return `https://cdn.example.com:${port}/thumb.png`;
          }
          return u;
        },
      }
    );
    expect(ytRes.ok).toBe(true);
    if (ytRes.ok) {
      expect(ytRes.preview.kind).toBe('rich_media');
      expect(ytRes.preview.mediaMeta?.provider).toBe('youtube');
      expect(ytRes.preview.mediaMeta?.authorName).toBe('Creator');
      expect(ytRes.preview.thumbnail?.mimeType).toBe('image/png');
    }

    // Provider-matched URLs must still enforce https:-only, port-443, no-credentials
    expect(
      await fetchLinkPreview(
        { url: 'http://www.youtube.com/watch?v=dQw4w9WgXcQ', trigger: 'on-demand' },
        baseDeps
      )
    ).toEqual({ ok: false, reason: 'unsupported_scheme' });
    expect(
      await fetchLinkPreview(
        { url: 'https://user:pass@www.youtube.com/watch?v=dQw4w9WgXcQ', trigger: 'on-demand' },
        baseDeps
      )
    ).toEqual({ ok: false, reason: 'invalid_url' });
  });
});
