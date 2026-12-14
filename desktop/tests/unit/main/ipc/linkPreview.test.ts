// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  LINK_PREVIEW_CLEAR_CACHE,
  LINK_PREVIEW_FETCH,
  type LinkPreviewPolicy,
} from '../../../../src/shared/linkPreview';
import type {
  ConnectionId,
  Generation,
  ServiceId,
} from '../../../../src/shared/connectionIdentity';

const registeredHandlers = new Map<
  string,
  {
    cls: string;
    handler: (
      sender: { ref: { connectionId: ConnectionId; generation: Generation } },
      event: unknown,
      ...args: unknown[]
    ) => unknown;
    refusal?: (reason: string) => unknown;
  }
>();

let fgId: ConnectionId | null = 'conn-a' as ConnectionId;
const records = new Map<
  ConnectionId,
  { connectionId: ConnectionId; generation: Generation; serviceId: ServiceId }
>();
const genListeners = new Set<
  (id: ConnectionId, from: Generation, to: Generation, reason: string) => void
>();
const fgListeners = new Set<
  (prev: { connectionId: ConnectionId } | null, next: { connectionId: ConnectionId } | null) => void
>();

vi.mock('../../../../src/main/ipc/registry', () => ({
  registerIpc: vi.fn(
    (
      channel: string,
      cls: string,
      handler: (
        sender: { ref: { connectionId: ConnectionId; generation: Generation } },
        event: unknown,
        ...args: unknown[]
      ) => unknown,
      opts?: { refusal?: (reason: string) => unknown }
    ) => {
      registeredHandlers.set(channel, { cls, handler, refusal: opts?.refusal });
    }
  ),
}));

vi.mock('../../../../src/main/connectionRegistry', () => ({
  foreground: () => (fgId ? (records.get(fgId) ?? null) : null),
  recordFor: (id: ConnectionId) => records.get(id),
  onGenerationAdvanced: (
    fn: (id: ConnectionId, from: Generation, to: Generation, reason: string) => void
  ) => {
    genListeners.add(fn);
    return () => genListeners.delete(fn);
  },
  onForegroundChanged: (
    fn: (
      prev: { connectionId: ConnectionId } | null,
      next: { connectionId: ConnectionId } | null
    ) => void
  ) => {
    fgListeners.add(fn);
    return () => fgListeners.delete(fn);
  },
}));

import { registerLinkPreviewIpc } from '../../../../src/main/ipc/linkPreview';
import type { LinkPreviewInternalResult } from '../../../../src/main/linkPreviewFetcher';

describe('main/ipc/linkPreview', () => {
  let cleanup: (() => void) | null = null;
  let nowMs = 1000;

  beforeEach(() => {
    registeredHandlers.clear();
    genListeners.clear();
    fgListeners.clear();
    records.clear();
    nowMs = 1000;
    fgId = 'conn-a' as ConnectionId;
    records.set('conn-a' as ConnectionId, {
      connectionId: 'conn-a' as ConnectionId,
      generation: 1 as Generation,
      serviceId: 'saas' as ServiceId,
    });
    records.set('conn-b' as ConnectionId, {
      connectionId: 'conn-b' as ConnectionId,
      generation: 1 as Generation,
      serviceId: 'selfhost-1234' as ServiceId,
    });
  });

  afterEach(() => {
    cleanup?.();
    cleanup = null;
  });

  it('registers channels with expected admission classes and refusal payloads', async () => {
    cleanup = registerLinkPreviewIpc();
    const fetchEntry = registeredHandlers.get(LINK_PREVIEW_FETCH);
    const clearEntry = registeredHandlers.get(LINK_PREVIEW_CLEAR_CACHE);
    expect(fetchEntry?.cls).toBe('app-global-mutate');
    expect(clearEntry?.cls).toBe('connection-bound');
    expect(await fetchEntry?.refusal?.('not-foreground')).toEqual({
      ok: false,
      reason: 'not_foreground',
    });
    expect(await fetchEntry?.refusal?.('untrusted-sender')).toEqual({
      ok: false,
      reason: 'untrusted_sender',
    });
  });

  it('isolates cache per connection and re-checks updated policy on auto cache hit', async () => {
    const fetcher = vi.fn(async (): Promise<LinkPreviewInternalResult> => ({
      ok: true,
      preview: {
        requestedUrl: 'https://example.com/a',
        finalUrl: 'https://example.com/a',
        finalDomain: 'example.com',
        title: 'Example',
        description: null,
        siteName: null,
        thumbnail: {
          bytes: new Uint8Array([1, 2, 3, 4]),
          mimeType: 'image/png',
        },
      },
      hopDomains: ['example.com'],
      thumbnailDomains: ['cdn.example.com'],
    }));

    cleanup = registerLinkPreviewIpc({ fetcher, now: () => nowMs });
    const handler = registeredHandlers.get(LINK_PREVIEW_FETCH)!.handler;
    const senderA = {
      ref: { connectionId: 'conn-a' as ConnectionId, generation: 1 as Generation },
    };
    const senderB = {
      ref: { connectionId: 'conn-b' as ConnectionId, generation: 1 as Generation },
    };

    const allowAll: LinkPreviewPolicy = { mode: 'allow_all', allowDomains: [], denyDomains: [] };
    const first = await handler(
      senderA,
      {},
      { url: 'https://example.com/a', trigger: 'auto', policy: allowAll }
    );
    expect(first).toMatchObject({ ok: true, preview: { title: 'Example' } });
    expect(fetcher).toHaveBeenCalledTimes(1);

    // Cache hit on conn-a with tightened policy blocking cdn.example.com strips thumbnail
    const denyCdn: LinkPreviewPolicy = {
      mode: 'deny_exceptions',
      allowDomains: [],
      denyDomains: ['cdn.example.com'],
    };
    const hitStrippedThumb = await handler(
      senderA,
      {},
      { url: 'https://example.com/a', trigger: 'auto', policy: denyCdn }
    );
    expect(hitStrippedThumb).toMatchObject({
      ok: true,
      preview: { title: 'Example', thumbnail: null },
    });
    expect(fetcher).toHaveBeenCalledTimes(1);

    // Cache hit on conn-a with example.com denied returns policy_denied
    const denyPage: LinkPreviewPolicy = {
      mode: 'deny_exceptions',
      allowDomains: [],
      denyDomains: ['example.com'],
    };
    const hitDenied = await handler(
      senderA,
      {},
      { url: 'https://example.com/a', trigger: 'auto', policy: denyPage }
    );
    expect(hitDenied).toEqual({ ok: false, reason: 'policy_denied' });

    // Connection B has an isolated cache -> calls fetcher again
    await handler(senderB, {}, { url: 'https://example.com/a', trigger: 'auto', policy: allowAll });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('evicts cache on generation advance and linkPreview:clearCache', async () => {
    const fetcher = vi.fn(async (): Promise<LinkPreviewInternalResult> => ({
      ok: true,
      preview: {
        requestedUrl: 'https://example.com/b',
        finalUrl: 'https://example.com/b',
        finalDomain: 'example.com',
        title: 'B',
        description: null,
        siteName: null,
        thumbnail: null,
      },
      hopDomains: ['example.com'],
      thumbnailDomains: [],
    }));

    cleanup = registerLinkPreviewIpc({ fetcher, now: () => nowMs });
    const fetchHandler = registeredHandlers.get(LINK_PREVIEW_FETCH)!.handler;
    const clearHandler = registeredHandlers.get(LINK_PREVIEW_CLEAR_CACHE)!.handler;
    const senderA = {
      ref: { connectionId: 'conn-a' as ConnectionId, generation: 1 as Generation },
    };

    await fetchHandler(senderA, {}, { url: 'https://example.com/b', trigger: 'on-demand' });
    expect(fetcher).toHaveBeenCalledTimes(1);

    // Clear cache IPC
    clearHandler(senderA, {});
    await fetchHandler(senderA, {}, { url: 'https://example.com/b', trigger: 'on-demand' });
    expect(fetcher).toHaveBeenCalledTimes(2);

    // Generation advance (credential-end)
    for (const fn of genListeners)
      fn(senderA.ref.connectionId, 1 as Generation, 2 as Generation, 'credential-end');
    await fetchHandler(senderA, {}, { url: 'https://example.com/b', trigger: 'on-demand' });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('aborts in-flight auto fetches when foreground changes and enforces rate limits', async () => {
    const fetcher = vi.fn(
      async (
        _input: unknown,
        deps?: { signal?: AbortSignal }
      ): Promise<LinkPreviewInternalResult> => {
        if (deps?.signal?.aborted) return { ok: false, reason: 'timeout' };
        return new Promise((resolve) => {
          deps?.signal?.addEventListener('abort', () => resolve({ ok: false, reason: 'timeout' }));
        });
      }
    );

    cleanup = registerLinkPreviewIpc({ fetcher, now: () => nowMs });
    const fetchHandler = registeredHandlers.get(LINK_PREVIEW_FETCH)!.handler;
    const senderA = {
      ref: { connectionId: 'conn-a' as ConnectionId, generation: 1 as Generation },
    };
    const allowAll: LinkPreviewPolicy = { mode: 'allow_all', allowDomains: [], denyDomains: [] };

    const pending = fetchHandler(
      senderA,
      {},
      { url: 'https://example.com/slow', trigger: 'auto', policy: allowAll }
    );
    fgId = 'conn-b' as ConnectionId;
    for (const fn of fgListeners)
      fn({ connectionId: 'conn-a' as ConnectionId }, { connectionId: 'conn-b' as ConnectionId });
    expect(await pending).toEqual({ ok: false, reason: 'not_foreground' });

    // Rate limit on-demand bucket (capacity 4)
    fgId = 'conn-a' as ConnectionId;
    const fastFetcher = vi.fn(async (): Promise<LinkPreviewInternalResult> => ({
      ok: false,
      reason: 'not_foreground', // never cached
    }));
    cleanup();
    cleanup = registerLinkPreviewIpc({ fetcher: fastFetcher, now: () => nowMs });
    const fastHandler = registeredHandlers.get(LINK_PREVIEW_FETCH)!.handler;

    for (let i = 0; i < 4; i++) {
      await fastHandler(senderA, {}, { url: `https://example.com/${i}`, trigger: 'on-demand' });
    }
    const fifth = await fastHandler(
      senderA,
      {},
      { url: 'https://example.com/5', trigger: 'on-demand' }
    );
    expect(fifth).toEqual({ ok: false, reason: 'rate_limited' });
  });

  it('does not negatively cache aborted clearCache fetches and re-evaluates skipped thumbnails on allowlist expansion', async () => {
    let resolveAbortedFlight!: (res: LinkPreviewInternalResult) => void;
    const abortableFetcher = vi.fn(
      async (
        _input: unknown,
        deps?: { signal?: AbortSignal }
      ): Promise<LinkPreviewInternalResult> => {
        if (deps?.signal?.aborted) return { ok: false, reason: 'timeout' };
        return new Promise((resolve) => {
          resolveAbortedFlight = resolve;
        });
      }
    );

    cleanup = registerLinkPreviewIpc({ fetcher: abortableFetcher, now: () => nowMs });
    const fetchHandler = registeredHandlers.get(LINK_PREVIEW_FETCH)!.handler;
    const clearHandler = registeredHandlers.get(LINK_PREVIEW_CLEAR_CACHE)!.handler;
    const senderA = {
      ref: { connectionId: 'conn-a' as ConnectionId, generation: 1 as Generation },
    };

    const pending = fetchHandler(
      senderA,
      {},
      { url: 'https://example.com/c', trigger: 'on-demand' }
    );
    await vi.waitFor(() => expect(resolveAbortedFlight).toBeTypeOf('function'));
    clearHandler(senderA, {});
    resolveAbortedFlight({ ok: false, reason: 'timeout' });
    expect(await pending).toEqual({ ok: false, reason: 'timeout' });

    // Subsequent fetch should NOT hit a 60s negative timeout cache entry
    const secondPending = fetchHandler(
      senderA,
      {},
      { url: 'https://example.com/c', trigger: 'on-demand' }
    );
    await vi.waitFor(() => expect(abortableFetcher).toHaveBeenCalledTimes(2));
    resolveAbortedFlight({
      ok: true,
      preview: {
        requestedUrl: 'https://example.com/c',
        finalUrl: 'https://example.com/c',
        finalDomain: 'example.com',
        title: 'Fresh After Clear',
        description: null,
        siteName: null,
        thumbnail: null,
      },
      hopDomains: ['example.com'],
      thumbnailDomains: [],
    });
    expect(await secondPending).toMatchObject({
      ok: true,
      preview: { title: 'Fresh After Clear' },
    });

    // Now test thumbnailSkippedByPolicy cache bypass when allowDomains expands
    cleanup();
    let callIdx = 0;
    const thumbFetcher = vi.fn(async (): Promise<LinkPreviewInternalResult> => {
      callIdx += 1;
      if (callIdx === 1) {
        return {
          ok: true,
          preview: {
            requestedUrl: 'https://example.com/img',
            finalUrl: 'https://example.com/img',
            finalDomain: 'example.com',
            title: 'Page',
            description: null,
            siteName: null,
            thumbnail: null,
          },
          hopDomains: ['example.com'],
          thumbnailDomains: [],
          thumbnailSkippedByPolicy: true,
        };
      }
      return {
        ok: true,
        preview: {
          requestedUrl: 'https://example.com/img',
          finalUrl: 'https://example.com/img',
          finalDomain: 'example.com',
          title: 'Page',
          description: null,
          siteName: null,
          thumbnail: { bytes: new Uint8Array([1, 2, 3, 4]), mimeType: 'image/png' },
        },
        hopDomains: ['example.com'],
        thumbnailDomains: ['cdn.example.com'],
      };
    });

    cleanup = registerLinkPreviewIpc({ fetcher: thumbFetcher, now: () => nowMs });
    const thumbFetchHandler = registeredHandlers.get(LINK_PREVIEW_FETCH)!.handler;

    const initialAllow: LinkPreviewPolicy = {
      mode: 'allow_exceptions',
      allowDomains: ['example.com'],
      denyDomains: [],
    };
    const r1 = await thumbFetchHandler(
      senderA,
      {},
      { url: 'https://example.com/img', trigger: 'auto', policy: initialAllow }
    );
    expect(r1).toMatchObject({ ok: true, preview: { thumbnail: null } });

    // Same policy hits cache
    await thumbFetchHandler(
      senderA,
      {},
      { url: 'https://example.com/img', trigger: 'auto', policy: initialAllow }
    );
    expect(thumbFetcher).toHaveBeenCalledTimes(1);

    // Expanding allowlist bypasses the skipped-thumbnail cache entry
    const expandedAllow: LinkPreviewPolicy = {
      mode: 'allow_exceptions',
      allowDomains: ['cdn.example.com', 'example.com'],
      denyDomains: [],
    };
    const r3 = await thumbFetchHandler(
      senderA,
      {},
      { url: 'https://example.com/img', trigger: 'auto', policy: expandedAllow }
    );
    expect(thumbFetcher).toHaveBeenCalledTimes(2);
    expect(r3).toMatchObject({ ok: true, preview: { thumbnail: { mimeType: 'image/png' } } });
  });

  it('bypasses cached image-only no_metadata failures with thumbnailSkippedByPolicy when allowlist expands', async () => {
    let callIdx = 0;
    const fetcher = vi.fn(async (): Promise<LinkPreviewInternalResult> => {
      callIdx += 1;
      if (callIdx === 1) {
        return {
          ok: false,
          reason: 'no_metadata',
          thumbnailSkippedByPolicy: true,
        };
      }
      return {
        ok: true,
        preview: {
          requestedUrl: 'https://example.com/img-only',
          finalUrl: 'https://example.com/img-only',
          finalDomain: 'example.com',
          title: null,
          description: null,
          siteName: null,
          thumbnail: { bytes: new Uint8Array([1, 2, 3, 4]), mimeType: 'image/png' },
        },
        hopDomains: ['example.com'],
        thumbnailDomains: ['cdn.example.com'],
      };
    });

    cleanup = registerLinkPreviewIpc({ fetcher, now: () => nowMs });
    const fetchHandler = registeredHandlers.get(LINK_PREVIEW_FETCH)!.handler;
    const senderA = {
      ref: { connectionId: 'conn-a' as ConnectionId, generation: 1 as Generation },
    };

    const initialAllow: LinkPreviewPolicy = {
      mode: 'allow_exceptions',
      allowDomains: ['example.com'],
      denyDomains: [],
    };
    const r1 = await fetchHandler(
      senderA,
      {},
      { url: 'https://example.com/img-only', trigger: 'auto', policy: initialAllow }
    );
    expect(r1).toEqual({ ok: false, reason: 'no_metadata' });

    // Unchanged policy hits negative cache
    await fetchHandler(
      senderA,
      {},
      { url: 'https://example.com/img-only', trigger: 'auto', policy: initialAllow }
    );
    expect(fetcher).toHaveBeenCalledTimes(1);

    // Expanding allowlist bypasses negative cache and fetches thumbnail
    const expandedAllow: LinkPreviewPolicy = {
      mode: 'allow_exceptions',
      allowDomains: ['cdn.example.com', 'example.com'],
      denyDomains: [],
    };
    const r3 = await fetchHandler(
      senderA,
      {},
      { url: 'https://example.com/img-only', trigger: 'auto', policy: expandedAllow }
    );
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(r3).toMatchObject({ ok: true, preview: { thumbnail: { mimeType: 'image/png' } } });
  });

  it('continues global cache eviction past zero-byte entries to respect the 32 MiB global limit', async () => {
    const twoMb = new Uint8Array(2 * 1024 * 1024);
    const fetcher = vi.fn(async (input: { url: string }): Promise<LinkPreviewInternalResult> => {
      const isTextOnly = input.url.endsWith('/text-only');
      return {
        ok: true,
        preview: {
          requestedUrl: input.url,
          finalUrl: input.url,
          finalDomain: 'example.com',
          title: input.url,
          description: null,
          siteName: null,
          thumbnail: isTextOnly ? null : { bytes: twoMb, mimeType: 'image/png' },
        },
        hopDomains: ['example.com'],
        thumbnailDomains: isTextOnly ? [] : ['example.com'],
      };
    });

    cleanup = registerLinkPreviewIpc({ fetcher, now: () => nowMs });
    const fetchHandler = registeredHandlers.get(LINK_PREVIEW_FETCH)!.handler;
    const senderA = {
      ref: { connectionId: 'conn-a' as ConnectionId, generation: 1 as Generation },
    };
    const senderB = {
      ref: { connectionId: 'conn-b' as ConnectionId, generation: 1 as Generation },
    };
    const senderC = {
      ref: { connectionId: 'conn-c' as ConnectionId, generation: 1 as Generation },
    };

    records.set('conn-c' as ConnectionId, {
      connectionId: 'conn-c' as ConnectionId,
      generation: 1 as Generation,
      serviceId: 'selfhost-5678' as ServiceId,
    });

    // Insert a 0-byte text-only entry first on conn-a, then fill conn-a and conn-b to 32 MiB (8 * 2 MiB each)
    fgId = 'conn-a' as ConnectionId;
    await fetchHandler(senderA, {}, { url: 'https://example.com/text-only', trigger: 'on-demand' });
    for (let i = 0; i < 8; i++) {
      nowMs += 2_000;
      fgId = 'conn-a' as ConnectionId;
      await fetchHandler(senderA, {}, { url: `https://example.com/a-${i}`, trigger: 'on-demand' });
      fgId = 'conn-b' as ConnectionId;
      await fetchHandler(senderB, {}, { url: `https://example.com/b-${i}`, trigger: 'on-demand' });
    }
    expect(fetcher).toHaveBeenCalledTimes(17);

    // Adding a 2 MiB entry on conn-c must evict the 0-byte entry AND conn-a's first 2 MiB entry
    nowMs += 2_000;
    fgId = 'conn-c' as ConnectionId;
    await fetchHandler(senderC, {}, { url: 'https://example.com/c-0', trigger: 'on-demand' });
    expect(fetcher).toHaveBeenCalledTimes(18);

    // Re-fetching conn-a/a-0 should miss cache because it was evicted
    nowMs += 2_000;
    fgId = 'conn-a' as ConnectionId;
    await fetchHandler(senderA, {}, { url: 'https://example.com/a-0', trigger: 'on-demand' });
    expect(fetcher).toHaveBeenCalledTimes(19);
  });

  it('keeps destination connection cache registered when global eviction empties its last entry', async () => {
    const twoMb = new Uint8Array(2 * 1024 * 1024);
    const fetcher = vi.fn(async (input: { url: string }): Promise<LinkPreviewInternalResult> => ({
      ok: true,
      preview: {
        requestedUrl: input.url,
        finalUrl: input.url,
        finalDomain: 'example.com',
        title: input.url,
        description: null,
        siteName: null,
        thumbnail: { bytes: twoMb, mimeType: 'image/png' },
      },
      hopDomains: ['example.com'],
      thumbnailDomains: ['example.com'],
    }));

    cleanup = registerLinkPreviewIpc({ fetcher, now: () => nowMs });
    const fetchHandler = registeredHandlers.get(LINK_PREVIEW_FETCH)!.handler;
    const senderA = {
      ref: { connectionId: 'conn-a' as ConnectionId, generation: 1 as Generation },
    };
    const senderB = {
      ref: { connectionId: 'conn-b' as ConnectionId, generation: 1 as Generation },
    };
    const senderC = {
      ref: { connectionId: 'conn-c' as ConnectionId, generation: 1 as Generation },
    };
    records.set('conn-c' as ConnectionId, {
      connectionId: 'conn-c' as ConnectionId,
      generation: 1 as Generation,
      serviceId: 'selfhost-5678' as ServiceId,
    });

    // conn-a holds 1 entry (2 MiB), conn-b holds 16 MiB (8x2 MiB), conn-c holds 14 MiB (7x2 MiB) -> 32 MiB total
    fgId = 'conn-a' as ConnectionId;
    await fetchHandler(senderA, {}, { url: 'https://example.com/a-only', trigger: 'on-demand' });
    for (let i = 0; i < 8; i++) {
      nowMs += 2_000;
      fgId = 'conn-b' as ConnectionId;
      await fetchHandler(senderB, {}, { url: `https://example.com/b-${i}`, trigger: 'on-demand' });
      if (i < 7) {
        fgId = 'conn-c' as ConnectionId;
        await fetchHandler(
          senderC,
          {},
          { url: `https://example.com/c-${i}`, trigger: 'on-demand' }
        );
      }
    }
    expect(fetcher).toHaveBeenCalledTimes(16);

    // Inserting a new 2 MiB entry on conn-a evicts conn-a's sole entry (deleting conn-a from caches),
    // and must keep conn-a's map registered for the new entry
    nowMs += 2_000;
    fgId = 'conn-a' as ConnectionId;
    await fetchHandler(senderA, {}, { url: 'https://example.com/a-new', trigger: 'on-demand' });
    expect(fetcher).toHaveBeenCalledTimes(17);

    // Immediate re-fetch of a-new must be a cache hit
    nowMs += 2_000;
    await fetchHandler(senderA, {}, { url: 'https://example.com/a-new', trigger: 'on-demand' });
    expect(fetcher).toHaveBeenCalledTimes(17);
  });

  it('strips tracking params before caching/fetching and enforces mediaDomains policy on auto hits', async () => {
    const fetcher = vi.fn(async (input: { url: string }): Promise<LinkPreviewInternalResult> => ({
      ok: true,
      preview: {
        requestedUrl: input.url,
        finalUrl: input.url,
        finalDomain: 'music.apple.com',
        title: 'Song',
        description: null,
        siteName: 'Apple Music',
        thumbnail: null,
        kind: 'rich_media',
        mediaMeta: { provider: 'apple_music', mediaType: 'track' },
        media: { bytes: new Uint8Array([1, 2, 3]), mimeType: 'audio/mp4', kind: 'audio' },
      },
      hopDomains: ['music.apple.com'],
      thumbnailDomains: [],
      mediaDomains: ['audio-ssl.itunes.apple.com'],
    }));

    cleanup = registerLinkPreviewIpc({ fetcher, now: () => nowMs });
    const fetchHandler = registeredHandlers.get(LINK_PREVIEW_FETCH)!.handler;
    const senderA = {
      ref: { connectionId: 'conn-a' as ConnectionId, generation: 1 as Generation },
    };

    const allowAll: LinkPreviewPolicy = { mode: 'allow_all', allowDomains: [], denyDomains: [] };
    const first = await fetchHandler(
      senderA,
      {},
      {
        url: 'https://music.apple.com/us/song/test/123?i=456&si=secret&utm_source=copy',
        trigger: 'auto',
        policy: allowAll,
        stripTrackingParams: true,
      }
    );
    expect(fetcher).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://music.apple.com/us/song/test/123?i=456' }),
      expect.anything()
    );
    expect(first).toMatchObject({ ok: true, preview: { media: { kind: 'audio' } } });

    // Cache hit under allow_exceptions blocking audio-ssl.itunes.apple.com strips media
    const blockAudioCdn: LinkPreviewPolicy = {
      mode: 'allow_exceptions',
      allowDomains: ['music.apple.com'],
      denyDomains: [],
    };
    const hitStripped = await fetchHandler(
      senderA,
      {},
      {
        url: 'https://music.apple.com/us/song/test/123?i=456&igsh=other',
        trigger: 'auto',
        policy: blockAudioCdn,
        stripTrackingParams: true,
      }
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(hitStripped).toMatchObject({ ok: true, preview: { media: null } });
  });
});
