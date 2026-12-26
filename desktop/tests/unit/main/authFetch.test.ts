// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

const netMock = vi.hoisted(() => ({
  fetch: vi.fn(),
}));

vi.mock('electron', () => ({
  net: netMock,
}));

import { assertResponseOrigin, authFetch } from '../../../src/main/authFetch';

function makeResponse(
  status: number,
  body = '{}',
  props: { url?: string; redirected?: boolean } = {}
): Response {
  const res = new Response(body, {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
  if (props.url !== undefined) {
    Object.defineProperty(res, 'url', { value: props.url, configurable: true });
  }
  if (props.redirected !== undefined) {
    Object.defineProperty(res, 'redirected', { value: props.redirected, configurable: true });
  }
  return res;
}

describe('authFetch', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('uses net.fetch by default, forces redirect: error, and returns matching-origin response', async () => {
    netMock.fetch.mockResolvedValueOnce(
      makeResponse(200, '{"ok":true}', { url: 'https://voice.example/api/v1/auth/refresh' })
    );

    const res = await authFetch('https://voice.example', '/api/v1/auth/refresh', {
      method: 'POST',
      credentials: 'omit',
    });

    expect(res.ok).toBe(true);
    expect(netMock.fetch).toHaveBeenCalledTimes(1);
    expect(netMock.fetch).toHaveBeenCalledWith(
      'https://voice.example/api/v1/auth/refresh',
      expect.objectContaining({
        method: 'POST',
        credentials: 'omit',
        redirect: 'error',
        signal: expect.any(AbortSignal),
      })
    );
  });

  it('accepts synthetic responses with an empty url property', async () => {
    const fetchFn = vi.fn().mockResolvedValueOnce(makeResponse(200, '{"ok":true}'));
    const res = await authFetch(
      'https://voice.example',
      '/api/v1/auth/logout',
      { method: 'POST' },
      { fetchFn }
    );
    expect(res.status).toBe(200);
  });

  it('uses an injected fetchFn and enforces redirect: error even if caller attempts override', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(
        makeResponse(200, '{}', { url: 'https://voice.example/api/v1/auth/sso/apple/session' })
      );
    const unsafeInit = { method: 'POST', redirect: 'follow' } as unknown as Omit<
      RequestInit,
      'redirect'
    >;

    await authFetch('https://voice.example', '/api/v1/auth/sso/apple/session', unsafeInit, {
      fetchFn,
      timeoutMs: 5_000,
    });

    expect(netMock.fetch).not.toHaveBeenCalled();
    expect(fetchFn).toHaveBeenCalledWith(
      'https://voice.example/api/v1/auth/sso/apple/session',
      expect.objectContaining({
        redirect: 'error',
        signal: expect.any(AbortSignal),
      })
    );
  });

  it('composes caller AbortSignal with the wall-clock timeout signal', async () => {
    const controller = new AbortController();
    let capturedSignal: AbortSignal | undefined;
    const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
      capturedSignal = init?.signal ?? undefined;
      return makeResponse(200, '{}');
    });

    await authFetch(
      'https://voice.example',
      '/api/v1/auth/refresh',
      { method: 'POST', signal: controller.signal },
      { fetchFn, timeoutMs: 10_000 }
    );

    expect(capturedSignal).toBeDefined();
    expect(capturedSignal?.aborted).toBe(false);
    controller.abort(new Error('caller cancelled'));
    expect(capturedSignal?.aborted).toBe(true);
  });

  it.each([
    'not-a-url',
    'ftp://voice.example',
    'https://user:pass@voice.example',
    'javascript:alert(1)',
  ])('rejects invalid apiBase %s before calling fetchFn', async (badBase) => {
    const fetchFn = vi.fn();
    await expect(
      authFetch(badBase, '/api/v1/auth/refresh', undefined, { fetchFn })
    ).rejects.toThrow(/authFetch:/);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it.each([
    'https://attacker.example/api/v1/auth/refresh',
    '//attacker.example/api/v1/auth/refresh',
    'http://127.0.0.1:9999/internal',
  ])('rejects cross-origin request target %s before calling fetchFn', async (target) => {
    const fetchFn = vi.fn();
    await expect(
      authFetch('https://voice.example', target, { method: 'POST' }, { fetchFn })
    ).rejects.toThrow(/request origin mismatch/);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it.each([301, 302, 303, 307, 308])(
    'rejects HTTP %i redirect responses without retrying',
    async (status) => {
      const fetchFn = vi
        .fn()
        .mockResolvedValueOnce(
          makeResponse(status, '', { url: 'https://voice.example/api/v1/auth/refresh' })
        );

      await expect(
        authFetch('https://voice.example', '/api/v1/auth/refresh', { method: 'POST' }, { fetchFn })
      ).rejects.toThrow(/response redirected/);
      expect(fetchFn).toHaveBeenCalledTimes(1);
    }
  );

  it('rejects responses with response.redirected === true', async () => {
    const fetchFn = vi.fn().mockResolvedValueOnce(
      makeResponse(200, '{"access_token":"x"}', {
        url: 'https://voice.example/api/v1/auth/refresh',
        redirected: true,
      })
    );

    await expect(
      authFetch('https://voice.example', '/api/v1/auth/refresh', { method: 'POST' }, { fetchFn })
    ).rejects.toThrow(/response redirected/);
  });

  it('rejects responses whose url origin differs from expected apiBase origin', async () => {
    const fetchFn = vi.fn().mockResolvedValueOnce(
      makeResponse(200, '{"access_token":"x"}', {
        url: 'https://evil.example/api/v1/auth/refresh',
      })
    );

    await expect(
      authFetch('https://voice.example', '/api/v1/auth/refresh', { method: 'POST' }, { fetchFn })
    ).rejects.toThrow(/response origin mismatch/);
  });

  it('assertResponseOrigin rejects malformed non-empty response.url', () => {
    const bad = makeResponse(200, '{}', { url: 'not-a-valid-url' });
    expect(() => assertResponseOrigin(bad, 'https://voice.example')).toThrow(
      /invalid response URL/
    );
  });
});
