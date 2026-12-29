import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor } from '../../../test-utils';
import AttachmentDisplay from '@/renderer/components/Chat/AttachmentDisplay';
import OverflowMarkdownAttachment from '@/renderer/components/Chat/OverflowMarkdownAttachment';

const mockApiFetch = vi.fn();
const mockGetChannelKey = vi.fn();
const mockGetChannelKeyByVersion = vi.fn();
const mockGetHighestSeenKeyVersion = vi.fn();

vi.mock('@/renderer/services/system/apiClient', () => ({
  apiFetch: (...args: unknown[]) => mockApiFetch(...args),
}));

vi.mock('@/renderer/services/e2ee/e2eeService', () => ({
  e2eeService: {
    getChannelKey: (...args: unknown[]) => mockGetChannelKey(...args),
    getChannelKeyByVersion: (...args: unknown[]) => mockGetChannelKeyByVersion(...args),
    getHighestSeenKeyVersion: (...args: unknown[]) => mockGetHighestSeenKeyVersion(...args),
  },
}));

class InViewObserver {
  private readonly cb: (entries: Array<{ isIntersecting: boolean }>) => void;
  constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) {
    this.cb = cb;
  }
  observe() {
    this.cb([{ isIntersecting: true }]);
  }
  disconnect() {
    // no-op
  }
  unobserve() {
    // no-op
  }
}

describe('attachment key epoch ceiling', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (window as unknown as { IntersectionObserver: unknown }).IntersectionObserver = InViewObserver;
    mockGetHighestSeenKeyVersion.mockReturnValue(1);
  });

  it('rejects above-ceiling X-File-Key-Version on markdown preload without fetching a key', async () => {
    mockApiFetch.mockResolvedValueOnce(
      new Response(new Uint8Array(64), {
        status: 200,
        headers: {
          'X-File-Key-Version': '500',
          'X-File-Mime-Type': 'text/markdown',
        },
      })
    );

    render(
      <OverflowMarkdownAttachment
        channelId="chan-1"
        attachment={{
          id: 'md-1',
          filename: 'note.md',
          file_type: 'file',
          mime_type: 'text/markdown',
          file_size: 64,
        }}
      />
    );

    await waitFor(() => expect(mockApiFetch).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mockGetHighestSeenKeyVersion).toHaveBeenCalledWith('chan-1'));
    expect(mockGetChannelKeyByVersion).not.toHaveBeenCalled();
    expect(mockGetChannelKey).not.toHaveBeenCalled();
  });

  it('rejects above-ceiling X-File-Key-Version on image preload without fetching a key', async () => {
    mockApiFetch.mockResolvedValueOnce(
      new Response(new Uint8Array(64), {
        status: 200,
        headers: {
          'X-File-Key-Version': '700',
          'X-File-Mime-Type': 'image/png',
        },
      })
    );

    render(
      <AttachmentDisplay
        channelId="chan-1"
        attachments={[
          {
            id: 'img-1',
            filename: 'pic.png',
            file_type: 'photo',
            mime_type: 'image/png',
            file_size: 64,
          },
        ]}
      />
    );

    await waitFor(() => expect(mockApiFetch).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mockGetHighestSeenKeyVersion).toHaveBeenCalledWith('chan-1'));
    expect(mockGetChannelKeyByVersion).not.toHaveBeenCalled();
    expect(mockGetChannelKey).not.toHaveBeenCalled();
  });
});
