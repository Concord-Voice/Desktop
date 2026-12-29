import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createHash } from 'node:crypto';

// Mock electron's `net` and `app` modules before importing the module under test.
const { mockGetVersion, mockGetPath, mockIsRemoteSpaLatched, mockGetLaunchUpdateChannel } =
  vi.hoisted(() => ({
    mockGetVersion: vi.fn(() => '1.0.0'),
    mockGetPath: vi.fn(() => '/tmp/spa-loader-test-userdata'),
    mockIsRemoteSpaLatched: vi.fn(() => false),
    mockGetLaunchUpdateChannel: vi.fn<'stable' | 'prerelease' | 'pilot'>(() => 'prerelease'),
  }));

vi.mock('@/main/updateChannelPrefs', () => ({
  getLaunchUpdateChannel: mockGetLaunchUpdateChannel,
}));

vi.mock('electron', () => {
  const fetch = vi.fn();
  return {
    net: { fetch },
    app: { getVersion: mockGetVersion, getPath: mockGetPath },
    __mocks__: { fetch },
  };
});

vi.mock('@/main/spaCrashGuard', async () => {
  const actual =
    await vi.importActual<typeof import('@/main/spaCrashGuard')>('@/main/spaCrashGuard');
  return {
    ...actual,
    isRemoteSpaLatched: mockIsRemoteSpaLatched,
  };
});

// The saas service's custody decides the signed-in state (#86 Task 7B); its
// credential API base is controllable per test.
const { getCredentialApiBase } = vi.hoisted(() => ({ getCredentialApiBase: vi.fn() }));
vi.mock('@/main/connectionRegistry', () => ({
  getService: (id: string) => (id === 'saas' ? { custody: { getCredentialApiBase } } : undefined),
}));

// Mock IPC contract version to a known value.
vi.mock('@/main/ipcContract', () => ({ IPC_CONTRACT_VERSION: 7 }));

// Mock buildInfo so getBuildSha7 is controllable per test.
vi.mock('@/main/buildInfo', () => {
  const getBuildSha7 = vi.fn().mockReturnValue('');
  return { getBuildSha7 };
});

import { net } from 'electron';
import { getBuildSha7 } from '@/main/buildInfo';
import { getSpaHash, getSpaVersion, setSpaHash, setSpaVersion } from '@/main/spaState';
import { SPA_CRASH_LOOP_REASON } from '@/main/spaCrashGuard';
import {
  resolveSpaSource,
  isUnexpectedBundled,
  isTransientRemoteFailure,
  classifyFallbackReason,
  captureSpaHash,
  hashEntryHtml,
  SPA_NO_CACHE_LOAD_OPTIONS,
} from '@/main/spaLoader';

import type * as IpcContractModule from '@/main/ipcContract';
const mockNet = net as unknown as { fetch: ReturnType<typeof vi.fn> };
const mockGetApiBase = getCredentialApiBase;
const mockGetBuildSha7 = getBuildSha7 as unknown as ReturnType<typeof vi.fn>;

function mockConfigResponse(spaUrl: string | undefined, spaIpcContract: number | undefined) {
  const body = { spaUrl, spaIpcContract };
  mockNet.fetch.mockResolvedValue({
    ok: true,
    status: 200,
    json: vi.fn().mockResolvedValue(body),
  } as unknown as Response);
}

describe('resolveSpaSource — only the hosted service selects a remote renderer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetVersion.mockReturnValue('1.0.0');
    mockIsRemoteSpaLatched.mockReturnValue(false);
    mockGetLaunchUpdateChannel.mockReturnValue('prerelease');
  });

  it.each([
    ['the hosted base', 'https://api.concordvoice.chat'],
    ['a trailing slash', 'https://api.concordvoice.chat/'],
    ['an upper-case host', 'https://API.ConcordVoice.chat'],
    ['the explicit default port', 'https://api.concordvoice.chat:443'],
    ['userinfo before the hosted host', 'https://x@api.concordvoice.chat'],
  ])('loads the remote SPA the hosted service names, given %s', async (_label, apiBase) => {
    mockGetApiBase.mockReturnValue(apiBase);
    mockConfigResponse('https://spa.concordvoice.chat/spa/abc1234/index.html', 7);
    const result = await resolveSpaSource('prerelease');
    expect(result.mode).toBe('remote');
  });

  it('fetches client config from the hosted constant, not the persisted string', async () => {
    mockGetApiBase.mockReturnValue(
      'https://api.concordvoice.chat/redirect?u=https://evil.example/'
    );
    mockConfigResponse('https://spa.concordvoice.chat/index.html', 7);
    await resolveSpaSource('prerelease');
    const fetched = String(mockNet.fetch.mock.calls[0][0]);
    expect(fetched.startsWith('https://api.concordvoice.chat/api/v1/client/config')).toBe(true);
    expect(fetched).not.toContain('evil');
  });

  it('rejects a hosted config that names another SPA origin', async () => {
    mockGetApiBase.mockReturnValue('https://api.concordvoice.chat');
    mockConfigResponse('https://evil.example/index.html', 7);
    const result = await resolveSpaSource('prerelease');
    expect(result).toEqual({
      mode: 'bundled',
      reason: 'spaUrl rejected: not the hosted SPA origin',
    });
    // A server-side misconfiguration signal: surfaced, never bridged by the cache.
    expect(isUnexpectedBundled(result.reason)).toBe(true);
    expect(isTransientRemoteFailure(result.reason)).toBe(false);
  });

  it.each([
    ['a self-hosted server', 'https://chat.example.org'],
    ['a trailing-dot hosted host', 'https://api.concordvoice.chat.'],
    ['userinfo that moves the host', 'https://api.concordvoice.chat:443@evil.example'],
    ['a look-alike host', 'https://api.concordvoice.chat.evil.example'],
    ['the hosted host on another port', 'https://api.concordvoice.chat:8443'],
    ['the hosted host over http', 'http://api.concordvoice.chat'],
    ['a malformed base', 'not a url'],
  ])('runs bundled for %s and never asks it for client config', async (_label, apiBase) => {
    mockGetApiBase.mockReturnValue(apiBase);
    mockConfigResponse('https://evil.example/index.html', 1);
    const result = await resolveSpaSource('prerelease');
    expect(result).toEqual({
      mode: 'bundled',
      reason: 'self-hosted server uses bundled renderer',
    });
    expect(mockNet.fetch).not.toHaveBeenCalled();
    // Normal operation, not an outage: no fallback banner, no cache bridge.
    expect(isUnexpectedBundled(result.reason)).toBe(false);
    expect(isTransientRemoteFailure(result.reason)).toBe(false);
  });
});

describe('spaLoader — defensive /api/v1/spa/ sentinel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetVersion.mockReturnValue('1.0.0');
    mockIsRemoteSpaLatched.mockReturnValue(false);
    mockGetLaunchUpdateChannel.mockReturnValue('prerelease');
    mockGetApiBase.mockReturnValue('https://api.concordvoice.chat');
  });

  // CODEX P2 (#2363 round 3). The deadline used to end when HEADERS arrived: the
  // timer was cleared as soon as net.fetch produced a Response, and the caller
  // then awaited response.json() unbounded, with an AbortController that could no
  // longer fire. A server answering promptly and then stalling the body hung SPA
  // resolution forever — and broke DEEP_LINK_CARRY_MAX_AGE_MS, which budgets one
  // attempt at CONFIG_TIMEOUT_MS.
  it('bounds the BODY read, not just the headers, and keeps the timeout reason', async () => {
    vi.useFakeTimers();
    try {
      mockNet.fetch.mockImplementation((_url: string, init: { signal: AbortSignal }) => {
        // Headers land immediately; the body never resolves on its own and is
        // only ever settled by the deadline's abort.
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            new Promise((_resolve, reject) => {
              init.signal.addEventListener('abort', () => reject(new Error('aborted')));
            }),
        });
      });

      const pending = resolveSpaSource();
      await vi.advanceTimersByTimeAsync(5_000);
      const result = await pending;

      expect(result.mode).toBe('bundled');
      // The exact string matters: isUnexpectedBundled / isTransientRemoteFailure
      // classify on it, so a bare AbortError here would silently reclassify every
      // timeout as a non-transient failure.
      expect(result.reason).toBe('config fetch failed: timeout after 5000ms');
      expect(isTransientRemoteFailure(result.reason)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  // Same class as the config-body test above, third instance in this file.
  // hashEntryHtml ran with NO timeout and NO signal, and captureSpaHash awaits it
  // inside applySpaDecision — inside the deep-link carry wrapper — so a trickled
  // entry document held deepLinkCarryDepth raised indefinitely after the
  // successor document had already loaded.
  it('bounds the entry-HTML hash read and degrades to null', async () => {
    vi.useFakeTimers();
    try {
      // Deliberately NO `expect(init.signal).toBeDefined()` here. An assertion
      // thrown inside the mock is caught by hashEntryHtml's own best-effort
      // `catch`, which returns null — so the test would pass on the very tree
      // that has no signal at all. The hang IS the signal: with nothing to abort
      // it, arrayBuffer never settles and this test reaches its own timeout.
      mockNet.fetch.mockImplementation((_url: string, init: { signal?: AbortSignal }) => {
        return Promise.resolve({
          ok: true,
          status: 200,
          arrayBuffer: () =>
            new Promise((_resolve, reject) => {
              init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
            }),
        });
      });

      const pending = hashEntryHtml('app://concord/index.html');
      await vi.advanceTimersByTimeAsync(5_000);

      // Best-effort by contract: a timeout costs an attestation hash, not a launch.
      await expect(pending).resolves.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects spaUrl with /api/v1/spa/ pathname as poisoned sentinel', async () => {
    mockConfigResponse('https://spa.concordvoice.chat/api/v1/spa/abc1234/index.html', 7);
    const result = await resolveSpaSource();
    expect(result.mode).toBe('bundled');
    expect(result.reason).toMatch(/poisoned sentinel|legacy \/api\/v1\/spa\//);
  });

  it('does NOT reject adjacent /api/v1/client/config paths (narrow match)', async () => {
    // /api/v1/client/config would never be a legitimate spaUrl, but this confirms
    // the sentinel matches narrowly on /api/v1/spa/ and not on the broader /api/.
    mockConfigResponse('https://spa.concordvoice.chat/api/v1/client/config', 7);
    const result = await resolveSpaSource();
    // Not rejected by the sentinel. (Will still fall back to bundled for other
    // reasons, but the reason string must NOT mention the sentinel.)
    expect(result.reason).not.toMatch(/poisoned sentinel|legacy \/api\/v1\/spa\//);
  });

  it('allows legitimate /spa/ pathname past the sentinel', async () => {
    mockConfigResponse('https://spa.concordvoice.chat/spa/abc1234/index.html', 7);
    const result = await resolveSpaSource();
    expect(result.mode).toBe('remote');
    expect(result.url).toBe('https://spa.concordvoice.chat/spa/abc1234/index.html');
    expect(mockNet.fetch).toHaveBeenCalledWith(
      'https://api.concordvoice.chat/api/v1/client/config?channel=prerelease&ipc=7',
      expect.objectContaining({
        cache: 'no-store',
        headers: expect.objectContaining({ 'Cache-Control': 'no-cache', Pragma: 'no-cache' }),
      })
    );
  });

  // T4a (#976): SPA bundle moved to Cloudflare Pages at a constant host.
  // There is no allowlist of SPA hosts; the server that may name one is pinned
  // instead (only the hosted service, see the describe block above).
  it('accepts the Cloudflare Pages SPA URL (T4a, #976)', async () => {
    mockConfigResponse('https://spa.concordvoice.chat/index.html', 7);
    const result = await resolveSpaSource();
    expect(result.mode).toBe('remote');
    expect(result.url).toBe('https://spa.concordvoice.chat/index.html');
  });

  it('rejects non-HTTPS Pages-shaped URL (http:// still blocked)', async () => {
    mockConfigResponse('http://spa.concordvoice.chat/index.html', 7);
    const result = await resolveSpaSource();
    expect(result.mode).toBe('bundled');
    expect(result.reason).toMatch(/non-HTTPS protocol/);
  });

  it('reads a real Response stream within the 64 KiB config cap', async () => {
    const payload = JSON.stringify({
      spaUrl: 'https://spa.concordvoice.chat/index.html',
      spaIpcContract: 7,
    });
    mockNet.fetch.mockResolvedValueOnce(
      new Response(payload, {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );
    const result = await resolveSpaSource('prerelease');
    expect(result.mode).toBe('remote');
  });

  it('rejects a config response whose Content-Length exceeds 64 KiB', async () => {
    mockNet.fetch.mockResolvedValueOnce(
      new Response('{}', {
        status: 200,
        headers: { 'content-length': String(64 * 1024 + 1) },
      })
    );
    const result = await resolveSpaSource('prerelease');
    expect(result.mode).toBe('bundled');
    expect(result.reason).toMatch(/exceeded 65536 bytes/);
  });

  it('cancels and rejects a streamed config response exceeding 64 KiB without Content-Length', async () => {
    let cancelled = false;
    let emitted = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        emitted += 1;
        controller.enqueue(new Uint8Array(40 * 1024));
        if (emitted >= 5) controller.close();
      },
      cancel() {
        cancelled = true;
      },
    });
    mockNet.fetch.mockResolvedValueOnce(new Response(stream, { status: 200 }));
    const result = await resolveSpaSource('prerelease');
    expect(result.mode).toBe('bundled');
    expect(result.reason).toMatch(/exceeded 65536 bytes/);
    expect(cancelled).toBe(true);
  });
});

describe('SPA_NO_CACHE_LOAD_OPTIONS', () => {
  it('carries no-cache headers for BrowserWindow.loadURL', () => {
    expect(SPA_NO_CACHE_LOAD_OPTIONS.extraHeaders).toContain('Cache-Control: no-cache');
    expect(SPA_NO_CACHE_LOAD_OPTIONS.extraHeaders).toContain('Pragma: no-cache');
  });
});

describe('isUnexpectedBundled', () => {
  it('treats first-launch reason as expected', () => {
    expect(isUnexpectedBundled('no persisted API base (first launch or logged out)')).toBe(false);
  });

  it('treats no-spaUrl-configured as expected', () => {
    expect(isUnexpectedBundled('server has no spaUrl configured')).toBe(false);
  });

  it('treats spaIpcContract-zero as expected', () => {
    expect(isUnexpectedBundled('server spaIpcContract is zero or absent')).toBe(false);
  });

  it('treats config-fetch-returned as UNEXPECTED', () => {
    expect(isUnexpectedBundled('config fetch returned 500')).toBe(true);
  });

  it('treats config-fetch-failed as UNEXPECTED', () => {
    expect(isUnexpectedBundled('config fetch failed: timeout after 5000ms')).toBe(true);
  });

  it('treats spaUrl-rejected as UNEXPECTED', () => {
    expect(isUnexpectedBundled('spaUrl rejected: non-HTTPS protocol http:')).toBe(true);
    expect(isUnexpectedBundled('spaUrl rejected: invalid URL')).toBe(true);
    expect(
      isUnexpectedBundled('spaUrl rejected: legacy /api/v1/spa/ path (poisoned sentinel)')
    ).toBe(true);
  });

  it('treats IPC-contract-mismatch as UNEXPECTED (shell needs update)', () => {
    expect(isUnexpectedBundled('IPC contract 8 < required 9 — shell update needed')).toBe(true);
  });

  it('treats unknown reasons as UNEXPECTED (fail-loud)', () => {
    expect(isUnexpectedBundled('something we did not anticipate')).toBe(true);
  });
});

// ─── isTransientRemoteFailure (#1870 cache-selection gate) ───────────────────

describe('isTransientRemoteFailure', () => {
  it('treats config-fetch-failed (network/timeout) as transient → cache may serve', () => {
    expect(isTransientRemoteFailure('config fetch failed: timeout after 5000ms')).toBe(true);
    expect(isTransientRemoteFailure('config fetch failed: ECONNREFUSED')).toBe(true);
  });

  it('treats a 5xx config response as transient → cache may serve', () => {
    expect(isTransientRemoteFailure('config fetch returned 500')).toBe(true);
    expect(isTransientRemoteFailure('config fetch returned 503')).toBe(true);
  });

  it('treats a 4xx config response as NOT transient (client/auth problem)', () => {
    expect(isTransientRemoteFailure('config fetch returned 404')).toBe(false);
    expect(isTransientRemoteFailure('config fetch returned 401')).toBe(false);
  });

  it('treats EXPECTED bundled reasons as NOT transient (no cache masking)', () => {
    expect(isTransientRemoteFailure('no persisted API base (first launch or logged out)')).toBe(
      false
    );
    expect(isTransientRemoteFailure('server has no spaUrl configured')).toBe(false);
    expect(isTransientRemoteFailure('server spaIpcContract is zero or absent')).toBe(false);
  });

  it('treats IPC-contract-mismatch as NOT transient (must not bypass binary update)', () => {
    expect(isTransientRemoteFailure('IPC contract 8 < required 9 — shell update needed')).toBe(
      false
    );
  });

  it('treats spaUrl-rejected as NOT transient (server misconfiguration signal)', () => {
    expect(isTransientRemoteFailure('spaUrl rejected: non-HTTPS protocol http:')).toBe(false);
  });
});

// ─── captureSpaHash tests (#677) ────────────────────────────────────────────

/**
 * Return a mock Response whose arrayBuffer() yields the given Buffer.
 */
function mockFetchResponse(bytes: Buffer): Response {
  return {
    ok: true,
    arrayBuffer: vi
      .fn()
      .mockResolvedValue(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)),
  } as unknown as Response;
}

describe('captureSpaHash — remote mode', () => {
  const remoteUrl = 'https://api.concordvoice.chat/spa/abc123def/index.html';
  const knownBytes = Buffer.from('<html>remote</html>');
  const expectedHash = `sha256:${createHash('sha256').update(knownBytes).digest('hex')}`;

  beforeEach(() => {
    vi.clearAllMocks();
    // Reset spaState singletons to a known baseline before each test.
    setSpaHash('');
    setSpaVersion('');
  });

  it('sets spaHash to sha256:<hex> of the fetched bytes', async () => {
    mockNet.fetch.mockResolvedValue(mockFetchResponse(knownBytes));
    await captureSpaHash('remote', remoteUrl);
    expect(getSpaHash()).toBe(expectedHash);
  });

  it('extracts the SPA SHA from the URL path as spaVersion', async () => {
    mockNet.fetch.mockResolvedValue(mockFetchResponse(knownBytes));
    await captureSpaHash('remote', remoteUrl);
    expect(getSpaVersion()).toBe('abc123def'); // pragma: allowlist secret
  });

  it('sets spaVersion to "" when the remote URL has no /spa/<sha>/ segment', async () => {
    mockNet.fetch.mockResolvedValue(mockFetchResponse(knownBytes));
    // A remote URL whose pathname does not match /spa/<sha>/ — hash capture
    // still succeeds, but version extraction yields the empty string.
    await captureSpaHash('remote', 'https://api.concordvoice.chat/index.html');
    expect(getSpaHash()).toBe(expectedHash);
    expect(getSpaVersion()).toBe('');
  });

  it('uses net.fetch with the remote URL (not the bundled URL)', async () => {
    mockNet.fetch.mockResolvedValue(mockFetchResponse(knownBytes));
    await captureSpaHash('remote', remoteUrl);
    expect(mockNet.fetch).toHaveBeenCalledWith(
      remoteUrl,
      expect.objectContaining({
        cache: 'no-store',
        headers: expect.objectContaining({ 'Cache-Control': 'no-cache', Pragma: 'no-cache' }),
      })
    );
  });
});

describe('captureSpaHash — bundled mode', () => {
  // sha7 = first 7 lowercase hex chars of the commit SHA. The server's SPA
  // registry is keyed by sha7 (main-cd.yml publishes with GITHUB_SHA:0:7), so
  // bundled-mode spa_version MUST be sha7, NOT the build tag.
  const knownSha7 = 'abc1234';
  const knownBytes = Buffer.from('<html>bundled</html>');
  const expectedHash = `sha256:${createHash('sha256').update(knownBytes).digest('hex')}`;

  beforeEach(() => {
    vi.clearAllMocks();
    setSpaHash('');
    setSpaVersion('');
    mockGetBuildSha7.mockReturnValue(knownSha7);
  });

  it('sets spaHash to sha256:<hex> of the fetched bytes', async () => {
    mockNet.fetch.mockResolvedValue(mockFetchResponse(knownBytes));
    await captureSpaHash('bundled');
    expect(getSpaHash()).toBe(expectedHash);
  });

  it('uses getBuildSha7() as the spaVersion (HIGH #17 — server registry expects sha7)', async () => {
    mockNet.fetch.mockResolvedValue(mockFetchResponse(knownBytes));
    await captureSpaHash('bundled');
    expect(getSpaVersion()).toBe(knownSha7);
  });

  it('sets spaVersion to "" when getBuildSha7() returns empty (PR-smoke / dev build)', async () => {
    // PR-smoke build tags are `pr-smoke-<run-id>` — not commit-derived, so sha7
    // is unresolvable. The empty-string posture surfaces as
    // ATTESTATION_UNKNOWN_RELEASE on the server, which is correct: non-release
    // bundles are not in the server's SPA registry.
    mockGetBuildSha7.mockReturnValue('');
    mockNet.fetch.mockResolvedValue(mockFetchResponse(knownBytes));
    await captureSpaHash('bundled');
    expect(getSpaVersion()).toBe('');
    // Hash still captured normally.
    expect(getSpaHash()).toBe(expectedHash);
  });

  it('fetches app://concord/index.html (not a remote URL)', async () => {
    mockNet.fetch.mockResolvedValue(mockFetchResponse(knownBytes));
    await captureSpaHash('bundled');
    expect(mockNet.fetch).toHaveBeenCalledWith(
      'app://concord/index.html',
      expect.objectContaining({
        cache: 'no-store',
        headers: expect.objectContaining({ 'Cache-Control': 'no-cache', Pragma: 'no-cache' }),
      })
    );
  });
});

describe('captureSpaHash — best-effort (never throws)', () => {
  const priorHash = 'sha256:priorvalue';

  beforeEach(() => {
    vi.clearAllMocks();
    // Pre-populate state so we can assert it is UNCHANGED after a failure.
    setSpaHash(priorHash);
    setSpaVersion('prior-version');
  });

  it('resolves (does not throw) when net.fetch rejects', async () => {
    mockNet.fetch.mockRejectedValue(new Error('net::ERR_CONNECTION_REFUSED'));
    // Must resolve without throwing — a throw would break the SPA load path.
    await expect(captureSpaHash('remote', 'https://x/spa/zzz/index.html')).resolves.toBeUndefined();
  });

  it('leaves spaHash unchanged when capture fails', async () => {
    mockNet.fetch.mockRejectedValue(new Error('network error'));
    await captureSpaHash('remote', 'https://x/spa/zzz/index.html');
    // Singletons must retain their pre-failure values.
    expect(getSpaHash()).toBe(priorHash);
  });
});

// ─── hashEntryHtml (powers the spa:checkForUpdate available-bytes diff) ───────
describe('hashEntryHtml', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns sha256:<hex> of the fetched entry HTML bytes', async () => {
    const bytes = Buffer.from('<html>latest ui</html>');
    const expected = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
    mockNet.fetch.mockResolvedValue(mockFetchResponse(bytes));
    await expect(hashEntryHtml('https://spa.concordvoice.chat/index.html')).resolves.toBe(expected);
    expect(mockNet.fetch).toHaveBeenCalledWith(
      'https://spa.concordvoice.chat/index.html',
      expect.objectContaining({
        cache: 'no-store',
        headers: expect.objectContaining({ 'Cache-Control': 'no-cache', Pragma: 'no-cache' }),
      })
    );
  });

  it('returns null (fail-open, never throws) when net.fetch rejects', async () => {
    mockNet.fetch.mockRejectedValue(new Error('net::ERR_CONNECTION_REFUSED'));
    await expect(hashEntryHtml('https://spa.concordvoice.chat/index.html')).resolves.toBeNull();
  });

  it('returns null for non-ok entry responses', async () => {
    const arrayBuffer = vi.fn();
    mockNet.fetch.mockResolvedValue({
      ok: false,
      status: 500,
      arrayBuffer,
    } as unknown as Response);

    await expect(hashEntryHtml('https://spa.concordvoice.chat/index.html')).resolves.toBeNull();
    expect(arrayBuffer).not.toHaveBeenCalled();
  });
});

describe('classifyFallbackReason (#2401)', () => {
  // The load-bearing property: exactly ONE class is retractable by proof of
  // reachability. Every reason string resolveSpaSource can emit for an
  // UNEXPECTED bundled fallback is enumerated here, so a new reason added
  // without a classification decision shows up as a failing case rather than
  // silently defaulting into the retractable arm.

  it('classifies a failed config fetch as unreachable', () => {
    expect(classifyFallbackReason('config fetch failed: timeout after 5000ms')).toBe('unreachable');
    expect(classifyFallbackReason('config fetch failed: getaddrinfo ENOTFOUND')).toBe(
      'unreachable'
    );
  });

  it('classifies a 5xx config response as unreachable', () => {
    expect(classifyFallbackReason('config fetch returned 500')).toBe('unreachable');
    expect(classifyFallbackReason('config fetch returned 503')).toBe('unreachable');
  });

  it('classifies a 4xx config response as rejected, not unreachable', () => {
    // The server answered — it is reachable. A 4xx is a client/auth problem,
    // which reaching the server does not disprove.
    expect(classifyFallbackReason('config fetch returned 404')).toBe('rejected');
    expect(classifyFallbackReason('config fetch returned 403')).toBe('rejected');
  });

  it('classifies every spaUrl refusal as rejected', () => {
    expect(classifyFallbackReason('spaUrl rejected: non-HTTPS protocol http:')).toBe('rejected');
    expect(classifyFallbackReason('spaUrl rejected: invalid URL')).toBe('rejected');
    // #750 poisoned sentinel — the case where reaching the server is the point.
    expect(
      classifyFallbackReason('spaUrl rejected: legacy /api/v1/spa/ path (poisoned sentinel)')
    ).toBe('rejected');
  });

  it('classifies an IPC contract mismatch as contract', () => {
    expect(classifyFallbackReason('IPC contract 18 < required 19 — shell update needed')).toBe(
      'contract'
    );
  });

  it('classifies an unrecognized future reason as rejected (fail loud)', () => {
    // Mirrors isUnexpectedBundled's posture: an unknown reason must not land in
    // the one arm that can be silently retracted.
    expect(classifyFallbackReason('some reason nobody has written yet')).toBe('rejected');
    expect(classifyFallbackReason('')).toBe('rejected');
  });

  it('never returns unreachable for a reason isTransientRemoteFailure rejects', () => {
    // Locks the two classifiers together: unreachable is defined AS the
    // transient-remote-failure set, so they cannot drift apart.
    for (const reason of [
      'config fetch returned 404',
      'spaUrl rejected: invalid URL',
      'IPC contract 18 < required 19 — shell update needed',
      'unknown',
    ]) {
      expect(isTransientRemoteFailure(reason)).toBe(false);
      expect(classifyFallbackReason(reason)).not.toBe('unreachable');
    }
  });
});

describe('authenticated PiP rollout safety', () => {
  it('keeps released pre-contract-26 shells on the authenticated remote renderer', async () => {
    const actual = await vi.importActual<typeof IpcContractModule>('@/main/ipcContract');

    expect(
      actual.SPA_MIN_CONTRACT,
      'raising the floor strands contract-25 shells on their legacy unauthenticated PiP bundle'
    ).toBe(19);
  });
});

describe('SPA discovery channel selection (Model A)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetVersion.mockReturnValue('1.0.0');
    mockIsRemoteSpaLatched.mockReturnValue(false);
    mockGetLaunchUpdateChannel.mockReturnValue('stable');
    mockGetApiBase.mockReturnValue('https://api.concordvoice.chat');
  });

  it('defaults to getLaunchUpdateChannel(): short-circuits to bundled for stable/pilot and fetches for prerelease', async () => {
    mockConfigResponse('https://spa.concordvoice.chat/preview/', 7);

    // Default launchChannel === 'stable' -> short-circuits to bundled without network
    const stableDefault = await resolveSpaSource();
    expect(stableDefault).toEqual({
      mode: 'bundled',
      reason: 'stable channel uses bundled renderer',
    });
    expect(mockGetApiBase).not.toHaveBeenCalled();
    expect(mockNet.fetch).not.toHaveBeenCalled();
    expect(isUnexpectedBundled(stableDefault.reason)).toBe(false);
    expect(isTransientRemoteFailure(stableDefault.reason)).toBe(false);

    // Default launchChannel === 'pilot' -> short-circuits to bundled without network
    mockGetLaunchUpdateChannel.mockReturnValue('pilot');
    const pilotDefault = await resolveSpaSource();
    expect(pilotDefault).toEqual({
      mode: 'bundled',
      reason: 'pilot channel uses bundled renderer',
    });
    expect(mockGetApiBase).not.toHaveBeenCalled();
    expect(mockNet.fetch).not.toHaveBeenCalled();
    expect(isUnexpectedBundled(pilotDefault.reason)).toBe(false);
    expect(isTransientRemoteFailure(pilotDefault.reason)).toBe(false);

    // Default launchChannel === 'prerelease' -> fetches remote config
    mockGetLaunchUpdateChannel.mockReturnValue('prerelease');
    expect(await resolveSpaSource()).toMatchObject({
      mode: 'remote',
      url: 'https://spa.concordvoice.chat/preview/',
    });
    expect(mockNet.fetch).toHaveBeenLastCalledWith(
      'https://api.concordvoice.chat/api/v1/client/config?channel=prerelease&ipc=7',
      expect.any(Object)
    );
  });

  it('keeps unavailable Pre-Release bundled without retrying Stable', async () => {
    mockConfigResponse(undefined, undefined);
    const result = await resolveSpaSource('prerelease');
    expect(result.mode).toBe('bundled');
    expect(isUnexpectedBundled(result.reason)).toBe(false);
    expect(isTransientRemoteFailure(result.reason)).toBe(false);
    expect(mockNet.fetch).toHaveBeenCalledTimes(1);
    expect(mockNet.fetch).toHaveBeenCalledWith(
      'https://api.concordvoice.chat/api/v1/client/config?channel=prerelease&ipc=7',
      expect.any(Object)
    );
  });

  it.each(['pilot', 'stable'] as const)(
    'keeps %s bundled without reading API base, checking crash-loop latch, or fetching config',
    async (channel) => {
      mockConfigResponse('https://spa.concordvoice.chat/', 7);
      const result = await resolveSpaSource(channel);
      expect(result).toEqual({
        mode: 'bundled',
        reason: `${channel} channel uses bundled renderer`,
      });
      expect(isUnexpectedBundled(result.reason)).toBe(false);
      expect(isTransientRemoteFailure(result.reason)).toBe(false);
      expect(mockGetApiBase).not.toHaveBeenCalled();
      expect(mockIsRemoteSpaLatched).not.toHaveBeenCalled();
      expect(mockNet.fetch).not.toHaveBeenCalled();
      // Positive control: the same fixture reaches the network for Pre-Release.
      expect((await resolveSpaSource('prerelease')).mode).toBe('remote');
      expect(mockGetApiBase).toHaveBeenCalledTimes(1);
      expect(mockNet.fetch).toHaveBeenCalledTimes(1);
    }
  );
});

describe('remote-SPA crash-loop guard (#45)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetVersion.mockReturnValue('1.2.3');
    mockIsRemoteSpaLatched.mockReturnValue(true);
    mockGetLaunchUpdateChannel.mockReturnValue('prerelease');
  });

  it('returns bundled with SPA_CRASH_LOOP_REASON for hosted SaaS prerelease without fetching config when latched', async () => {
    mockGetApiBase.mockReturnValue('https://api.concordvoice.chat');
    mockConfigResponse('https://spa.concordvoice.chat/spa/abc1234/index.html', 7);

    const result = await resolveSpaSource('prerelease');

    expect(mockIsRemoteSpaLatched).toHaveBeenCalledWith('1.2.3');
    expect(result).toEqual({
      mode: 'bundled',
      reason: SPA_CRASH_LOOP_REASON,
    });
    expect(mockNet.fetch).not.toHaveBeenCalled();
  });

  it('preserves pilot, stable, logged-out, and self-hosted bundled reasons even when latched', async () => {
    const pilotResult = await resolveSpaSource('pilot');
    expect(pilotResult).toEqual({
      mode: 'bundled',
      reason: 'pilot channel uses bundled renderer',
    });

    const stableResult = await resolveSpaSource('stable');
    expect(stableResult).toEqual({
      mode: 'bundled',
      reason: 'stable channel uses bundled renderer',
    });

    mockGetApiBase.mockReturnValue(null);
    const loggedOutResult = await resolveSpaSource('prerelease');
    expect(loggedOutResult).toEqual({
      mode: 'bundled',
      reason: 'no persisted API base (first launch or logged out)',
    });

    mockGetApiBase.mockReturnValue('https://chat.example.org');
    const selfHostedResult = await resolveSpaSource('prerelease');
    expect(selfHostedResult).toEqual({
      mode: 'bundled',
      reason: 'self-hosted server uses bundled renderer',
    });

    expect(mockIsRemoteSpaLatched).not.toHaveBeenCalled();
    expect(mockNet.fetch).not.toHaveBeenCalled();
  });

  it('classifies SPA_CRASH_LOOP_REASON as unexpected, non-transient, and rejected', () => {
    expect(isUnexpectedBundled(SPA_CRASH_LOOP_REASON)).toBe(true);
    expect(isTransientRemoteFailure(SPA_CRASH_LOOP_REASON)).toBe(false);
    expect(classifyFallbackReason(SPA_CRASH_LOOP_REASON)).toBe('rejected');
  });
});
