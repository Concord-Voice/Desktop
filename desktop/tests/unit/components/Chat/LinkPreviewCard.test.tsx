import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '../../../test-utils';
import { resetAllStores } from '../../../helpers/store-helpers';
import { LinkPreviewList } from '@/renderer/components/Chat/LinkPreviewList';
import { useLinkPreviewStore } from '@/renderer/stores/ui/linkPreviewStore';
import { extractPreviewUrls } from '@/renderer/utils/messaging/linkUrlExtractor';

describe('components/Chat/LinkPreviewCard & LinkPreviewList', () => {
  const originalElectron = globalThis.electron;
  const originalCreateObjectUrl = URL.createObjectURL;
  const originalRevokeObjectUrl = URL.revokeObjectURL;
  const originalIntersectionObserver = globalThis.IntersectionObserver;

  beforeEach(() => {
    resetAllStores();
    URL.createObjectURL = vi.fn(() => 'blob:mock-thumb');
    URL.revokeObjectURL = vi.fn();
    globalThis.IntersectionObserver = class MockIntersectionObserver {
      private cb: IntersectionObserverCallback;
      constructor(cb: IntersectionObserverCallback) {
        this.cb = cb;
      }
      observe() {
        this.cb(
          [{ isIntersecting: true } as IntersectionObserverEntry],
          this as unknown as IntersectionObserver
        );
      }
      disconnect() {}
      unobserve() {}
      takeRecords() {
        return [];
      }
      root = null;
      rootMargin = '';
      thresholds = [];
    } as unknown as typeof IntersectionObserver;
  });

  afterEach(() => {
    globalThis.electron = originalElectron;
    URL.createObjectURL = originalCreateObjectUrl;
    URL.revokeObjectURL = originalRevokeObjectUrl;
    globalThis.IntersectionObserver = originalIntersectionObserver;
  });

  it('shows Preview link + Trust button + IP disclosure in deny_all without calling IPC until clicked', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      preview: {
        requestedUrl: 'https://www.example.com/post',
        finalUrl: 'https://dest.example.org/post',
        finalDomain: 'dest.example.org',
        title: 'Example Post',
        description: 'Summary text',
        siteName: 'Example',
        thumbnail: {
          bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
          mimeType: 'image/png',
        },
      },
    });
    const openExternalMock = vi.fn().mockResolvedValue({ ok: true });
    globalThis.electron = {
      ...originalElectron,
      linkPreview: { fetch: fetchMock, clearCache: vi.fn() },
      openExternal: openExternalMock,
    } as typeof globalThis.electron;

    const links = extractPreviewUrls('Read https://www.example.com/post');
    const { unmount } = render(
      <LinkPreviewList message={{ id: 'm1', embeds_suppressed: false }} links={links} />
    );

    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByText(/fetched directly from your device/i)).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Trust all links from example.com' })
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Preview link' }));

    await waitFor(() => expect(screen.getByText('Example Post')).toBeInTheDocument());
    expect(fetchMock).toHaveBeenCalledWith({
      url: 'https://www.example.com/post',
      trigger: 'on-demand',
      stripTrackingParams: true,
    });
    expect(screen.getByText('→ dest.example.org')).toBeInTheDocument();
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Example Post' }));
    expect(openExternalMock).toHaveBeenCalledWith('https://dest.example.org/post');

    unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:mock-thumb');
  });

  it('hides previews and buttons when embeds_suppressed is true or bridge is absent', () => {
    const fetchMock = vi.fn();
    globalThis.electron = {
      ...originalElectron,
      linkPreview: { fetch: fetchMock, clearCache: vi.fn() },
    } as typeof globalThis.electron;

    const links = extractPreviewUrls('https://example.com/post');
    const { rerender } = render(
      <LinkPreviewList message={{ id: 'm1', embeds_suppressed: true }} links={links} />
    );
    expect(screen.queryByRole('button', { name: 'Preview link' })).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();

    globalThis.electron = {
      ...originalElectron,
      linkPreview: undefined,
    } as typeof globalThis.electron;
    rerender(<LinkPreviewList message={{ id: 'm1', embeds_suppressed: false }} links={links} />);
    expect(screen.queryByRole('button', { name: 'Preview link' })).not.toBeInTheDocument();
  });

  it('auto-fetches in allow_all mode and trusts domain from prompt', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      preview: {
        requestedUrl: 'https://docs.rs/tokio',
        finalUrl: 'https://docs.rs/tokio',
        finalDomain: 'docs.rs',
        title: 'tokio - Rust',
        description: null,
        siteName: null,
        thumbnail: null,
      },
    });
    globalThis.electron = {
      ...originalElectron,
      linkPreview: { fetch: fetchMock, clearCache: vi.fn() },
    } as typeof globalThis.electron;

    const links = extractPreviewUrls('https://docs.rs/tokio');
    render(<LinkPreviewList message={{ id: 'm2' }} links={links} />);

    fireEvent.click(screen.getByRole('button', { name: 'Trust all links from docs.rs' }));
    expect(useLinkPreviewStore.getState().policy).toEqual({
      mode: 'allow_exceptions',
      allowDomains: ['docs.rs'],
      denyDomains: [],
      stripTrackingParams: true,
    });

    await waitFor(() => expect(screen.getByText('tokio - Rust')).toBeInTheDocument());
  });

  it('shows inline error + dismiss on on-demand failure and cap error when allowlist is full', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, reason: 'blocked_address' });
    globalThis.electron = {
      ...originalElectron,
      linkPreview: { fetch: fetchMock, clearCache: vi.fn() },
    } as typeof globalThis.electron;

    const fullAllow = Array.from({ length: 200 }, (_, i) => `d${i}.example.com`);
    useLinkPreviewStore.setState({
      policy: { mode: 'allow_exceptions', allowDomains: fullAllow, denyDomains: [] },
    });

    const links = extractPreviewUrls('https://new.example.com/post');
    render(<LinkPreviewList message={{ id: 'm3' }} links={links} />);

    fireEvent.click(screen.getByRole('button', { name: 'Trust all links from new.example.com' }));
    expect(screen.getByRole('alert')).toHaveTextContent(/limited to 200 domains/i);

    fireEvent.click(screen.getByRole('button', { name: 'Preview link' }));
    expect(await screen.findByText('Preview blocked for network safety.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.getByRole('button', { name: 'Preview link' })).toBeInTheDocument();
  });

  it('shares ref-counted thumbnail object URLs across duplicate cards and retries transient auto busy errors', async () => {
    const thumbBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    let busyCalls = 0;
    const fetchMock = vi.fn(async ({ url }: { url: string }) => {
      if (url === 'https://retry.example.com/post') {
        busyCalls += 1;
        if (busyCalls === 1) {
          return { ok: false, reason: 'busy' as const };
        }
        return {
          ok: true as const,
          preview: {
            requestedUrl: url,
            finalUrl: url,
            finalDomain: 'retry.example.com',
            title: 'Recovered After Busy',
            description: null,
            siteName: null,
            thumbnail: null,
          },
        };
      }
      return {
        ok: true as const,
        preview: {
          requestedUrl: url,
          finalUrl: url,
          finalDomain: 'dup.example.com',
          title: 'Duplicate Thumb',
          description: null,
          siteName: null,
          thumbnail: { bytes: thumbBytes, mimeType: 'image/png' as const },
        },
      };
    });

    globalThis.electron = {
      ...originalElectron,
      linkPreview: { fetch: fetchMock, clearCache: vi.fn() },
    } as typeof globalThis.electron;

    useLinkPreviewStore.setState({
      policy: { mode: 'allow_all', allowDomains: [], denyDomains: [] },
    });

    const dupLinks = extractPreviewUrls('https://dup.example.com/same');
    const c1 = render(<LinkPreviewList message={{ id: 'd1' }} links={dupLinks} />);
    const c2 = render(<LinkPreviewList message={{ id: 'd2' }} links={dupLinks} />);

    await waitFor(() => expect(screen.getAllByText('Duplicate Thumb')).toHaveLength(2));
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);

    c1.unmount();
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();

    c2.unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);

    const retryLinks = extractPreviewUrls('https://retry.example.com/post');
    render(<LinkPreviewList message={{ id: 'r1' }} links={retryLinks} />);
    await waitFor(() => expect(screen.getByText('Recovered After Busy')).toBeInTheDocument(), {
      timeout: 2000,
    });
    expect(busyCalls).toBe(2);
  });

  it('distinguishes equal-length thumbnails with different bytes for the same canonical URL', async () => {
    let call = 0;
    const fetchMock = vi.fn(async ({ url }: { url: string }) => {
      call += 1;
      const bytes =
        call === 1
          ? new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x01])
          : new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x02]);
      return {
        ok: true as const,
        preview: {
          requestedUrl: url,
          finalUrl: url,
          finalDomain: 'same.example.com',
          title: `Version ${call}`,
          description: null,
          siteName: null,
          thumbnail: { bytes, mimeType: 'image/png' as const },
        },
      };
    });

    globalThis.electron = {
      ...originalElectron,
      linkPreview: { fetch: fetchMock, clearCache: vi.fn() },
    } as typeof globalThis.electron;

    useLinkPreviewStore.setState({
      policy: { mode: 'allow_all', allowDomains: [], denyDomains: [] },
    });

    const links = extractPreviewUrls('https://same.example.com/img');
    render(<LinkPreviewList message={{ id: 'v1' }} links={links} />);
    await waitFor(() => expect(screen.getByText('Version 1')).toBeInTheDocument());

    render(<LinkPreviewList message={{ id: 'v2' }} links={links} />);
    await waitFor(() => expect(screen.getByText('Version 2')).toBeInTheDocument());

    expect(URL.createObjectURL).toHaveBeenCalledTimes(2);
  });

  it('renders rich media provider cards with metadata + inline audio preview and direct media players', async () => {
    const fetchMock = vi.fn(async ({ url }: { url: string }) => {
      if (new URL(url).hostname === 'music.apple.com') {
        return {
          ok: true as const,
          preview: {
            requestedUrl: url,
            finalUrl: url,
            finalDomain: 'music.apple.com',
            title: 'Midnight Track',
            description: null,
            siteName: 'Apple Music',
            thumbnail: {
              bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
              mimeType: 'image/png' as const,
            },
            kind: 'rich_media' as const,
            mediaMeta: {
              provider: 'apple_music' as const,
              mediaType: 'track' as const,
              authorName: 'Artist Name',
              collectionName: 'Album Name',
              durationSeconds: 185,
              aspectRatio: '1:1' as const,
            },
            media: {
              bytes: new Uint8Array([1, 2, 3, 4]),
              mimeType: 'audio/mp4' as const,
              kind: 'audio' as const,
            },
          },
        };
      }
      return {
        ok: true as const,
        preview: {
          requestedUrl: url,
          finalUrl: url,
          finalDomain: 'cdn.example.com',
          title: 'clip.mp4',
          description: null,
          siteName: 'cdn.example.com',
          thumbnail: null,
          kind: 'video' as const,
          media: {
            bytes: new Uint8Array([5, 6, 7, 8]),
            mimeType: 'video/mp4' as const,
            kind: 'video' as const,
          },
        },
      };
    });

    globalThis.electron = {
      ...originalElectron,
      linkPreview: { fetch: fetchMock, clearCache: vi.fn() },
    } as typeof globalThis.electron;

    useLinkPreviewStore.setState({
      policy: { mode: 'allow_all', allowDomains: [], denyDomains: [], stripTrackingParams: true },
    });

    const appleLinks = extractPreviewUrls('https://music.apple.com/us/song/midnight/123');
    const { container } = render(<LinkPreviewList message={{ id: 'am1' }} links={appleLinks} />);
    await waitFor(() => expect(screen.getByText('Midnight Track')).toBeInTheDocument());
    expect(screen.getByText('Artist Name • Album Name • 3:05')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Listen on Apple Music' })).toBeInTheDocument();
    expect(container.querySelector('audio')).not.toBeNull();

    const videoLinks = extractPreviewUrls('https://cdn.example.com/clip.mp4');
    const videoView = render(<LinkPreviewList message={{ id: 'vid1' }} links={videoLinks} />);
    await waitFor(() => expect(screen.getByText('clip.mp4')).toBeInTheDocument());
    expect(videoView.container.querySelector('video')).not.toBeNull();
  });
});
