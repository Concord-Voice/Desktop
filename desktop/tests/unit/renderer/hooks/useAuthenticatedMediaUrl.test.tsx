import { act, renderHook, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '../../../mocks/server';
import { resetAllStores } from '../../../helpers/store-helpers';
import {
  clearAuthenticatedMediaCache,
  evictAuthenticatedMediaUrl,
  invalidateAuthenticatedMediaUrl,
  markAllAuthenticatedMediaStale,
  MAX_CACHEABLE_ENTRY_BYTES,
  MAX_CACHED_BYTES,
  MAX_CACHED_ENTRIES,
  useAuthenticatedGroupDmIconUrl,
  useAuthenticatedMediaUrl,
} from '@/renderer/hooks/ui/useAuthenticatedMediaUrl';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { useUserStore } from '@/renderer/stores/auth/userStore';
import { useDMStore } from '@/renderer/stores/chat/dmStore';
import {
  getApiBase,
  resetRuntimeServerBase,
  setRuntimeServerBase,
} from '@/renderer/services/system/runtimeServerBase';

const mediaPath = '/api/v1/media/avatars/00000000-0000-4000-8000-000000000001';
const imageBytes = new Uint8Array([137, 80, 78, 71]);
const createObjectURL = vi.fn(() => 'blob:authenticated-avatar');
const revokeObjectURL = vi.fn();

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());

beforeEach(() => {
  resetAllStores();
  resetRuntimeServerBase();
  createObjectURL.mockClear();
  createObjectURL.mockImplementation(() => 'blob:authenticated-avatar');
  revokeObjectURL.mockClear();
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL });
});

afterEach(() => {
  server.resetHandlers();
  resetRuntimeServerBase();
  delete (URL as Partial<typeof URL>).createObjectURL;
  delete (URL as Partial<typeof URL>).revokeObjectURL;
});

describe('useAuthenticatedMediaUrl', () => {
  it('aborts an identity response whose declared size exceeds the cap', async () => {
    const getReader = vi.fn();
    let signal: AbortSignal | undefined;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      signal = init?.signal as AbortSignal;
      return {
        ok: true,
        status: 200,
        headers: new Headers({
          'Content-Type': 'image/png',
          'Content-Length': String(128 * 1024 * 1024 + 1),
        }),
        body: { getReader },
      } as unknown as Response;
    });
    try {
      useAuthStore.getState().setAccessToken('image-session');
      const view = renderHook(() => useAuthenticatedMediaUrl(mediaPath));
      await waitFor(() => expect(signal?.aborted).toBe(true));
      expect(getReader).not.toHaveBeenCalled();
      expect(createObjectURL).not.toHaveBeenCalled();
      view.unmount();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('retries a mounted identity request after its deadline', async () => {
    let signal: AbortSignal | undefined;
    let requests = 0;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => {
      if (++requests > 1)
        return Promise.resolve(
          new Response(imageBytes.buffer as ArrayBuffer, {
            headers: { 'Content-Type': 'image/png' },
          })
        );
      signal = init?.signal as AbortSignal;
      return new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      });
    });
    const timerSpy = vi.spyOn(globalThis, 'setTimeout');
    try {
      useAuthStore.getState().setAccessToken('image-session');
      const view = renderHook(() => useAuthenticatedMediaUrl(mediaPath));
      await waitFor(() => expect(signal).toBeDefined());
      const timeout = timerSpy.mock.calls.find(([, delay]) => delay === 60_000)?.[0];
      expect(typeof timeout).toBe('function');
      act(() => (timeout as () => void)());
      expect(signal?.aborted).toBe(true);
      await waitFor(() => expect(view.result.current).toBe('blob:authenticated-avatar'));
      expect(requests).toBe(2);
      view.unmount();
    } finally {
      timerSpy.mockRestore();
      fetchSpy.mockRestore();
    }
  });

  it('cancels an oversized identity stream even when its length is understated', async () => {
    const chunk = new Uint8Array(1024 * 1024);
    const reader = {
      read: vi.fn(async () => ({ done: false, value: chunk })),
      cancel: vi.fn(async () => undefined),
    };
    const response = {
      ok: true,
      status: 200,
      headers: new Headers({
        'Content-Type': 'image/png',
        'Content-Length': '1',
        'Content-Encoding': 'gzip',
      }),
      body: { getReader: () => reader },
      blob: vi.fn(async () => new Blob([imageBytes], { type: 'image/png' })),
    } as unknown as Response;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(response);
    try {
      useAuthStore.getState().setAccessToken('image-session');
      const view = renderHook(() => useAuthenticatedMediaUrl(mediaPath));
      await waitFor(() => expect(reader.cancel).toHaveBeenCalledOnce());
      expect(createObjectURL).not.toHaveBeenCalled();
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(view.result.current).toBeUndefined();
      view.unmount();
    } finally {
      fetchSpy.mockRestore();
    }
  });
  it('fetches a canonical identity image with the active account and revokes it on logout', async () => {
    let authorization: string | null = null;
    server.use(
      http.get(`${getApiBase()}${mediaPath}`, ({ request }) => {
        authorization = request.headers.get('Authorization');
        return HttpResponse.arrayBuffer(imageBytes.buffer as ArrayBuffer, {
          headers: { 'Content-Type': 'image/png' },
        });
      })
    );
    useAuthStore.getState().setAccessToken('image-session');

    const { result } = renderHook(() => useAuthenticatedMediaUrl(mediaPath));
    await waitFor(() => expect(result.current).toBe('blob:authenticated-avatar'));
    expect(authorization).toBe('Bearer image-session');
    expect(createObjectURL).toHaveBeenCalledOnce();

    act(() => useAuthStore.getState().clearAccessToken());
    expect(result.current).toBeUndefined();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:authenticated-avatar');
  });

  it('shares one authenticated request and blob URL across mounted images', async () => {
    let requests = 0;
    server.use(
      http.get(`${getApiBase()}${mediaPath}`, () => {
        requests++;
        return HttpResponse.arrayBuffer(imageBytes.buffer as ArrayBuffer, {
          headers: { 'Content-Type': 'image/png' },
        });
      })
    );
    useAuthStore.getState().setAccessToken('image-session');

    const first = renderHook(() => useAuthenticatedMediaUrl(mediaPath));
    const second = renderHook(() => useAuthenticatedMediaUrl(mediaPath));
    await waitFor(() => {
      expect(first.result.current).toBe('blob:authenticated-avatar');
      expect(second.result.current).toBe('blob:authenticated-avatar');
    });
    expect(requests).toBe(1);
    expect(createObjectURL).toHaveBeenCalledOnce();

    first.unmount();
    expect(revokeObjectURL).not.toHaveBeenCalled();
    second.unmount();
    // Retained in session cache across unmounts until logout / cache clear.
    expect(revokeObjectURL).not.toHaveBeenCalled();

    act(() => clearAuthenticatedMediaCache());
    expect(revokeObjectURL).toHaveBeenCalledOnce();
  });

  it('gives a later mount the already-loaded blob URL on its first render, without a new request', async () => {
    let requests = 0;
    server.use(
      http.get(`${getApiBase()}${mediaPath}`, () => {
        requests++;
        return HttpResponse.arrayBuffer(imageBytes.buffer as ArrayBuffer, {
          headers: { 'Content-Type': 'image/png' },
        });
      })
    );
    useAuthStore.getState().setAccessToken('image-session');
    const first = renderHook(() => useAuthenticatedMediaUrl(mediaPath));
    await waitFor(() => expect(first.result.current).toBe('blob:authenticated-avatar'));

    const seen: Array<string | undefined> = [];
    const later = renderHook(() => {
      const url = useAuthenticatedMediaUrl(mediaPath);
      seen.push(url);
      return url;
    });

    expect(seen[0]).toBe('blob:authenticated-avatar');
    expect(requests).toBe(1);
    later.unmount();
    first.unmount();
  });

  it('never hands a loaded blob URL to a consumer under another account generation', async () => {
    server.use(
      http.get(`${getApiBase()}${mediaPath}`, () =>
        HttpResponse.arrayBuffer(imageBytes.buffer as ArrayBuffer, {
          headers: { 'Content-Type': 'image/png' },
        })
      )
    );
    useAuthStore.getState().setAccessToken('image-session');
    const first = renderHook(() => useAuthenticatedMediaUrl(mediaPath));
    await waitFor(() => expect(first.result.current).toBe('blob:authenticated-avatar'));

    act(() => {
      useAuthStore.setState((state) => ({ authGeneration: state.authGeneration + 1 }));
    });

    expect(first.result.current).toBeUndefined();
    first.unmount();
  });

  it('refreshes mounted consumers when a fixed-key image is overwritten', async () => {
    let requests = 0;
    createObjectURL.mockReturnValueOnce('blob:old').mockReturnValueOnce('blob:new');
    server.use(
      http.get(`${getApiBase()}${mediaPath}`, () => {
        requests++;
        return HttpResponse.arrayBuffer(imageBytes.buffer as ArrayBuffer, {
          headers: { 'Content-Type': 'image/png' },
        });
      })
    );
    useAuthStore.getState().setAccessToken('image-session');
    const first = renderHook(() => useAuthenticatedMediaUrl(mediaPath));
    const second = renderHook(() => useAuthenticatedMediaUrl(mediaPath));
    await waitFor(() => expect(first.result.current).toBe('blob:old'));

    act(() => invalidateAuthenticatedMediaUrl(mediaPath));
    await waitFor(() => {
      expect(first.result.current).toBe('blob:new');
      expect(second.result.current).toBe('blob:new');
    });
    expect(requests).toBe(2);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:old');
  });

  it('retries a transient failure for mounted consumers', async () => {
    let requests = 0;
    server.use(
      http.get(`${getApiBase()}${mediaPath}`, () => {
        requests++;
        if (requests === 1) return new HttpResponse(null, { status: 503 });
        return HttpResponse.arrayBuffer(imageBytes.buffer as ArrayBuffer, {
          headers: { 'Content-Type': 'image/png' },
        });
      })
    );
    useAuthStore.getState().setAccessToken('image-session');
    const { result } = renderHook(() => useAuthenticatedMediaUrl(mediaPath));
    await waitFor(() => expect(result.current).toBe('blob:authenticated-avatar'));
    expect(requests).toBe(2);
  });

  it('resets the retry budget when all subscribers leave during backoff', async () => {
    let requests = 0;
    server.use(
      http.get(`${getApiBase()}${mediaPath}`, () => {
        requests++;
        if (requests <= 3) return new HttpResponse(null, { status: 503 });
        return HttpResponse.arrayBuffer(imageBytes.buffer as ArrayBuffer, {
          headers: { 'Content-Type': 'image/png' },
        });
      })
    );
    useAuthStore.getState().setAccessToken('image-session');
    const timerSpy = vi.spyOn(globalThis, 'setTimeout');
    try {
      for (let attempt = 1; attempt <= 2; attempt++) {
        const view = renderHook(() => useAuthenticatedMediaUrl(mediaPath));
        await waitFor(() => expect(requests).toBe(attempt));
        await waitFor(() =>
          expect(timerSpy.mock.calls.some(([, delay]) => delay === 250 || delay === 500)).toBe(true)
        );
        view.unmount();
        timerSpy.mockClear();
      }
      const view = renderHook(() => useAuthenticatedMediaUrl(mediaPath));
      await waitFor(() => expect(view.result.current).toBe('blob:authenticated-avatar'));
      expect(requests).toBe(4);
    } finally {
      timerSpy.mockRestore();
    }
  });

  it('resets the retry budget when the last subscriber abandons an in-flight retry', async () => {
    let requests = 0;
    server.use(
      http.get(`${getApiBase()}${mediaPath}`, async ({ request }) => {
        requests++;
        if (requests === 2 || requests === 4) {
          await new Promise<void>((resolve) =>
            request.signal.addEventListener('abort', () => resolve(), { once: true })
          );
          return new HttpResponse(null, { status: 503 });
        }
        if (requests <= 5) return new HttpResponse(null, { status: 503 });
        return HttpResponse.arrayBuffer(imageBytes.buffer as ArrayBuffer, {
          headers: { 'Content-Type': 'image/png' },
        });
      })
    );
    useAuthStore.getState().setAccessToken('image-session');

    for (const expected of [2, 4]) {
      const view = renderHook(() => useAuthenticatedMediaUrl(mediaPath));
      await waitFor(() => expect(requests).toBe(expected));
      view.unmount();
    }
    const view = renderHook(() => useAuthenticatedMediaUrl(mediaPath));
    await waitFor(() => expect(view.result.current).toBe('blob:authenticated-avatar'));
    expect(requests).toBe(6);
  });

  it('reconnects mounted subscribers when a later mount replaces an exhausted request', async () => {
    let requests = 0;
    server.use(
      http.get(`${getApiBase()}${mediaPath}`, () => {
        requests++;
        if (requests <= 3) return new HttpResponse(null, { status: 503 });
        return HttpResponse.arrayBuffer(imageBytes.buffer as ArrayBuffer, {
          headers: { 'Content-Type': 'image/png' },
        });
      })
    );
    useAuthStore.getState().setAccessToken('image-session');
    const first = renderHook(() => useAuthenticatedMediaUrl(mediaPath));
    await waitFor(() => expect(requests).toBe(3));
    const second = renderHook(() => useAuthenticatedMediaUrl(mediaPath));
    await waitFor(() => {
      expect(first.result.current).toBe('blob:authenticated-avatar');
      expect(second.result.current).toBe('blob:authenticated-avatar');
    });
    expect(requests).toBe(4);
  });

  it('does not request managed media without a session or from another origin', () => {
    let requests = 0;
    server.use(
      http.get(`${getApiBase()}${mediaPath}`, () => {
        requests++;
        return HttpResponse.arrayBuffer(imageBytes.buffer as ArrayBuffer, {
          headers: { 'Content-Type': 'image/png' },
        });
      })
    );
    const anonymous = renderHook(() => useAuthenticatedMediaUrl(mediaPath));
    expect(anonymous.result.current).toBeUndefined();
    anonymous.unmount();
    useAuthStore.getState().setAccessToken('image-session');
    const wrongOrigin = renderHook(() =>
      useAuthenticatedMediaUrl(`https://other.example${mediaPath}`)
    );
    expect(wrongOrigin.result.current).toBeUndefined();
    expect(requests).toBe(0);
  });

  it('revokes a loaded image when the selected server changes', async () => {
    server.use(
      http.get(`${getApiBase()}${mediaPath}`, () =>
        HttpResponse.arrayBuffer(imageBytes.buffer as ArrayBuffer, {
          headers: { 'Content-Type': 'image/png' },
        })
      )
    );
    useAuthStore.getState().setAccessToken('image-session');
    const { result } = renderHook(() => useAuthenticatedMediaUrl(mediaPath));
    await waitFor(() => expect(result.current).toBe('blob:authenticated-avatar'));

    act(() => setRuntimeServerBase('https://another.example'));
    expect(result.current).toBeUndefined();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:authenticated-avatar');
  });

  it('keeps local crop previews without a session', () => {
    const { result } = renderHook(() => useAuthenticatedMediaUrl('data:image/png;base64,AAAA'));
    expect(result.current).toBe('data:image/png;base64,AAAA');
  });

  it('serves a cached Blob URL synchronously on remount without refetching', async () => {
    let requests = 0;
    server.use(
      http.get(`${getApiBase()}${mediaPath}`, () => {
        requests++;
        return HttpResponse.arrayBuffer(imageBytes.buffer as ArrayBuffer, {
          headers: { 'Content-Type': 'image/png' },
        });
      })
    );
    useAuthStore.getState().setAccessToken('image-session');

    const first = renderHook(() => useAuthenticatedMediaUrl(mediaPath));
    await waitFor(() => expect(first.result.current).toBe('blob:authenticated-avatar'));
    first.unmount();

    const seen: Array<string | undefined> = [];
    const second = renderHook(() => {
      const url = useAuthenticatedMediaUrl(mediaPath);
      seen.push(url);
      return url;
    });

    expect(seen[0]).toBe('blob:authenticated-avatar');
    expect(requests).toBe(1);
    expect(revokeObjectURL).not.toHaveBeenCalled();
    second.unmount();
  });

  it('preserves cached Blob URLs across rotateAuthCredentials but revokes on beginAuthLifecycle', async () => {
    server.use(
      http.get(`${getApiBase()}${mediaPath}`, () =>
        HttpResponse.arrayBuffer(imageBytes.buffer as ArrayBuffer, {
          headers: { 'Content-Type': 'image/png' },
        })
      )
    );
    useAuthStore.getState().beginAuthLifecycle('token-1', 'session-1');
    const gen = useAuthStore.getState().authGeneration;

    const view = renderHook(() => useAuthenticatedMediaUrl(mediaPath));
    await waitFor(() => expect(view.result.current).toBe('blob:authenticated-avatar'));

    act(() => {
      useAuthStore.getState().rotateAuthCredentials(gen, 'token-2', 'session-2');
    });
    expect(view.result.current).toBe('blob:authenticated-avatar');
    expect(revokeObjectURL).not.toHaveBeenCalled();

    act(() => {
      useAuthStore.getState().beginAuthLifecycle('token-3', 'session-3');
    });
    expect(view.result.current).toBeUndefined();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:authenticated-avatar');
    view.unmount();
  });

  it('keeps stale Blob URL visible during background SWR and swaps atomically on 200', async () => {
    let requests = 0;
    createObjectURL.mockReturnValueOnce('blob:v1').mockReturnValueOnce('blob:v2');
    server.use(
      http.get(`${getApiBase()}${mediaPath}`, () => {
        requests++;
        return HttpResponse.arrayBuffer(imageBytes.buffer as ArrayBuffer, {
          headers: { 'Content-Type': 'image/png', ETag: `"v${requests}"` },
        });
      })
    );
    useAuthStore.getState().setAccessToken('image-session');
    const view = renderHook(() => useAuthenticatedMediaUrl(mediaPath));
    await waitFor(() => expect(view.result.current).toBe('blob:v1'));

    act(() => invalidateAuthenticatedMediaUrl(mediaPath));
    // Stale-while-revalidate: v1 remains visible immediately while v2 is fetched.
    expect(view.result.current).toBe('blob:v1');

    await waitFor(() => expect(view.result.current).toBe('blob:v2'));
    expect(requests).toBe(2);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:v1');
    view.unmount();
  });

  it('sends If-None-Match and retains existing Blob URL on 304 Not Modified', async () => {
    let requests = 0;
    let observedIfNoneMatch: string | null = null;
    server.use(
      http.get(`${getApiBase()}${mediaPath}`, ({ request }) => {
        requests++;
        if (requests === 1) {
          return HttpResponse.arrayBuffer(imageBytes.buffer as ArrayBuffer, {
            headers: { 'Content-Type': 'image/png', ETag: '"etag-1"' },
          });
        }
        observedIfNoneMatch = request.headers.get('If-None-Match');
        return new HttpResponse(null, { status: 304 });
      })
    );
    useAuthStore.getState().setAccessToken('image-session');
    const view = renderHook(() => useAuthenticatedMediaUrl(mediaPath));
    await waitFor(() => expect(view.result.current).toBe('blob:authenticated-avatar'));

    act(() => markAllAuthenticatedMediaStale());
    await waitFor(() => expect(requests).toBe(2));
    expect(observedIfNoneMatch).toBe('"etag-1"');
    expect(view.result.current).toBe('blob:authenticated-avatar');
    expect(revokeObjectURL).not.toHaveBeenCalled();
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it('immediately revokes and evicts cached Blob URL on 404/403 during revalidation', async () => {
    let requests = 0;
    server.use(
      http.get(`${getApiBase()}${mediaPath}`, () => {
        requests++;
        if (requests === 1) {
          return HttpResponse.arrayBuffer(imageBytes.buffer as ArrayBuffer, {
            headers: { 'Content-Type': 'image/png' },
          });
        }
        return new HttpResponse(null, { status: 404 });
      })
    );
    useAuthStore.getState().setAccessToken('image-session');
    const view = renderHook(() => useAuthenticatedMediaUrl(mediaPath));
    await waitFor(() => expect(view.result.current).toBe('blob:authenticated-avatar'));

    act(() => invalidateAuthenticatedMediaUrl(mediaPath));
    await waitFor(() => expect(view.result.current).toBeUndefined());
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:authenticated-avatar');
    view.unmount();
  });

  it('evicts immediately via evictAuthenticatedMediaUrl', async () => {
    server.use(
      http.get(`${getApiBase()}${mediaPath}`, () =>
        HttpResponse.arrayBuffer(imageBytes.buffer as ArrayBuffer, {
          headers: { 'Content-Type': 'image/png' },
        })
      )
    );
    useAuthStore.getState().setAccessToken('image-session');
    const view = renderHook(() => useAuthenticatedMediaUrl(mediaPath));
    await waitFor(() => expect(view.result.current).toBe('blob:authenticated-avatar'));

    act(() => evictAuthenticatedMediaUrl(mediaPath));
    expect(view.result.current).toBeUndefined();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:authenticated-avatar');
    view.unmount();
  });

  it('revalidates after per-type TTL expires on remount', async () => {
    const nowSpy = vi.spyOn(Date, 'now');
    let now = 1_000_000;
    nowSpy.mockImplementation(() => now);

    let requests = 0;
    createObjectURL.mockReturnValueOnce('blob:ttl-1').mockReturnValueOnce('blob:ttl-2');
    const serverIconPath = '/api/v1/media/server-icons/00000000-0000-4000-8000-000000000099';
    server.use(
      http.get(`${getApiBase()}${serverIconPath}`, () => {
        requests++;
        return HttpResponse.arrayBuffer(imageBytes.buffer as ArrayBuffer, {
          headers: { 'Content-Type': 'image/png' },
        });
      })
    );
    useAuthStore.getState().setAccessToken('image-session');
    try {
      const first = renderHook(() => useAuthenticatedMediaUrl(serverIconPath));
      await waitFor(() => expect(first.result.current).toBe('blob:ttl-1'));
      first.unmount();

      // Advance 16 minutes (past 15-minute server-icon TTL)
      now += 16 * 60 * 1000;
      const second = renderHook(() => useAuthenticatedMediaUrl(serverIconPath));
      expect(second.result.current).toBe('blob:ttl-1');
      await waitFor(() => expect(second.result.current).toBe('blob:ttl-2'));
      expect(requests).toBe(2);
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:ttl-1');
      second.unmount();
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('evicts least-recently-used unmounted entries when exceeding MAX_CACHED_ENTRIES while pinning mounted ones', async () => {
    let seq = 0;
    createObjectURL.mockImplementation(() => `blob:lru-${++seq}`);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        new Response(imageBytes.buffer as ArrayBuffer, {
          headers: { 'Content-Type': 'image/png' },
        })
    );
    useAuthStore.getState().setAccessToken('image-session');

    try {
      const mountedPath = '/api/v1/media/avatars/00000000-0000-4000-8000-000000000000';
      const mounted = renderHook(() => useAuthenticatedMediaUrl(mountedPath));
      await waitFor(() => expect(mounted.result.current).toBe('blob:lru-1'));

      for (let batchStart = 1; batchStart <= MAX_CACHED_ENTRIES; batchStart += 32) {
        const batchEnd = Math.min(MAX_CACHED_ENTRIES, batchStart + 31);
        const views = [];
        for (let i = batchStart; i <= batchEnd; i++) {
          const suffix = String(i).padStart(12, '0');
          const p = `/api/v1/media/avatars/00000000-0000-4000-8000-${suffix}`;
          views.push(renderHook(() => useAuthenticatedMediaUrl(p)));
        }
        await waitFor(() => {
          for (const view of views) {
            expect(view.result.current).toBeDefined();
          }
        });
        for (const view of views) view.unmount();
      }

      // Mounted entry is pinned and never evicted; the oldest unmounted entry (blob:lru-2) was evicted.
      expect(mounted.result.current).toBe('blob:lru-1');
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:lru-2');
      expect(revokeObjectURL).not.toHaveBeenCalledWith('blob:lru-1');
      mounted.unmount();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('revokes blobs larger than MAX_CACHEABLE_ENTRY_BYTES immediately on unmount and caps total bytes', async () => {
    const oversized = new Uint8Array(MAX_CACHEABLE_ENTRY_BYTES + 1);
    const largeChunk = new Uint8Array(Math.floor(MAX_CACHED_BYTES / 10));
    createObjectURL.mockReturnValueOnce('blob:oversized').mockReturnValue('blob:chunked');

    const oversizedPath = '/api/v1/media/banners/00000000-0000-4000-8000-000000000001';
    server.use(
      http.get(`${getApiBase()}${oversizedPath}`, () =>
        HttpResponse.arrayBuffer(oversized.buffer, {
          headers: { 'Content-Type': 'image/png' },
        })
      ),
      http.get(/\/api\/v1\/media\/banners\/00000000-0000-4000-8000-1/, () =>
        HttpResponse.arrayBuffer(largeChunk.buffer, {
          headers: { 'Content-Type': 'image/png' },
        })
      )
    );
    useAuthStore.getState().setAccessToken('image-session');

    const oversizedView = renderHook(() => useAuthenticatedMediaUrl(oversizedPath));
    await waitFor(() => expect(oversizedView.result.current).toBe('blob:oversized'));
    oversizedView.unmount();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:oversized');

    for (let i = 0; i < 12; i++) {
      const p = `/api/v1/media/banners/00000000-0000-4000-8000-1000000000${String(i).padStart(2, '0')}`;
      const view = renderHook(() => useAuthenticatedMediaUrl(p));
      await waitFor(() => expect(view.result.current).toBe('blob:chunked'));
      view.unmount();
    }
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:chunked');
  });

  it('does not let an evicted predecessor unmount orphan a replacement entry for the same key', async () => {
    createObjectURL.mockReturnValueOnce('blob:first').mockReturnValueOnce('blob:second');
    server.use(
      http.get(`${getApiBase()}${mediaPath}`, () =>
        HttpResponse.arrayBuffer(imageBytes.buffer as ArrayBuffer, {
          headers: { 'Content-Type': 'image/png' },
        })
      )
    );
    useAuthStore.getState().setAccessToken('image-session');

    const first = renderHook(() => useAuthenticatedMediaUrl(mediaPath));
    await waitFor(() => expect(first.result.current).toBe('blob:first'));

    act(() => evictAuthenticatedMediaUrl(mediaPath));
    expect(first.result.current).toBeUndefined();

    const second = renderHook(() => useAuthenticatedMediaUrl(mediaPath));
    await waitFor(() => expect(second.result.current).toBe('blob:second'));

    // Unmounting `first` drops its old evicted entry to refs=0, which must NOT
    // delete `second`'s active replacement entry from cacheEntries.
    first.unmount();
    expect(second.result.current).toBe('blob:second');
    expect(revokeObjectURL).not.toHaveBeenCalledWith('blob:second');

    act(() => clearAuthenticatedMediaCache());
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:second');
    second.unmount();
  });

  it('notifies mounted group DM subscribers when non-retrying SWR fails with 500', async () => {
    const convId = '00000000-0000-4000-8000-000000000077';
    let requests = 0;
    server.use(
      http.get(`${getApiBase()}/api/v1/media/dm-icons/${convId}`, () => {
        requests++;
        if (requests === 1) {
          return HttpResponse.arrayBuffer(imageBytes.buffer as ArrayBuffer, {
            headers: { 'Content-Type': 'image/png' },
          });
        }
        return new HttpResponse(null, { status: 500 });
      })
    );
    useAuthStore.getState().setAccessToken('image-session');
    useUserStore.setState({ user: { id: 'user-1', username: 'alice' } as never });
    useDMStore.setState({
      conversations: [
        {
          id: convId,
          isGroup: true,
          isPersonal: false,
          name: 'Crew',
          participants: [],
          iconUrl: `/api/v1/media/dm-icons/${convId}`,
          lastMessage: null,
          unreadCount: 0,
          createdAt: '2026-01-01T00:00:00Z',
        },
      ],
    });

    const view = renderHook(() =>
      useAuthenticatedGroupDmIconUrl(convId, `/api/v1/media/dm-icons/${convId}`, true, 'user-1')
    );
    await waitFor(() => expect(view.result.current.url).toBe('blob:authenticated-avatar'));

    act(() => markAllAuthenticatedMediaStale());
    await waitFor(() => expect(view.result.current.url).toBeUndefined());
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:authenticated-avatar');
    view.unmount();
  });

  it('rejects dot-segment conversationIds in useAuthenticatedGroupDmIconUrl', () => {
    let requests = 0;
    server.use(
      http.get(/\/api\/v1\/media\//, () => {
        requests++;
        return new HttpResponse(null, { status: 404 });
      })
    );
    useAuthStore.getState().setAccessToken('image-session');
    useUserStore.setState({ user: { id: 'user-1', username: 'alice' } as never });

    for (const badId of ['.', '..']) {
      const view = renderHook(() =>
        useAuthenticatedGroupDmIconUrl(badId, `/api/v1/media/dm-icons/${badId}`, true, 'user-1')
      );
      expect(view.result.current.url).toBeUndefined();
      view.unmount();
    }
    expect(requests).toBe(0);
  });
});
