import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CollectionPageRequestError,
  isInvalidCollectionPageError,
  readCollectionPage,
} from '@/renderer/services/system/collectionPages';

vi.mock('@/renderer/services/system/requestContext', () => ({
  apiFetchInContext: vi.fn(),
}));

import { apiFetchInContext } from '@/renderer/services/system/requestContext';

const fetchInContext = vi.mocked(apiFetchInContext);
const request = {
  path: '/api/v1/test',
  field: 'items',
  context: {} as never,
  signal: new AbortController().signal,
  query: { page: 'v1' },
};

describe('readCollectionPage', () => {
  beforeEach(() => fetchInContext.mockReset());
  afterEach(() => vi.useRealTimers());

  it.each(['', '   ', ' padded '])('rejects a blank or padded cursor %j', async (next_cursor) => {
    fetchInContext.mockResolvedValue(Response.json({ items: [], next_cursor }));

    await expect(readCollectionPage(request)).rejects.toThrow('invalid cursor');
  });

  it('accepts 100 items and rejects oversized pages before staging', async () => {
    const items = Array.from({ length: 100 }, (_, i) => i);
    fetchInContext
      .mockResolvedValueOnce(Response.json({ items, next_cursor: null }))
      .mockResolvedValueOnce(Response.json({ items: [...items, 100], next_cursor: null }))
      .mockResolvedValueOnce(Response.json({ items: ['x'.repeat(256 * 1024)], next_cursor: null }));
    await expect(readCollectionPage(request)).resolves.toMatchObject({ items });
    await expect(readCollectionPage(request)).rejects.toThrow('too many items');
    await expect(readCollectionPage(request)).rejects.toThrow('response size limit');
    expect(fetchInContext).toHaveBeenCalledTimes(3);
  });

  it('preserves a typed invalid_page refusal for the caller one-restart policy', async () => {
    fetchInContext.mockResolvedValue(Response.json({ code: 'invalid_page' }, { status: 400 }));

    await expect(readCollectionPage(request)).rejects.toSatisfy((error: unknown) => {
      return (
        isInvalidCollectionPageError(error) && error.status === 400 && error.code === 'invalid_page'
      );
    });
  });

  it('retries a transient page failure once', async () => {
    fetchInContext
      .mockRejectedValueOnce(new TypeError('network failed'))
      .mockResolvedValueOnce(Response.json({ items: ['item-1'], next_cursor: null }));

    await expect(readCollectionPage<string>(request)).resolves.toMatchObject({
      items: ['item-1'],
      nextCursor: null,
    });
    expect(fetchInContext).toHaveBeenCalledTimes(2);
  });

  it('honors Retry-After before one 429 retry and preserves a later typed refusal', async () => {
    vi.useFakeTimers();
    const refusal = () =>
      Response.json(
        { code: 'rate_limited' },
        {
          status: 429,
          headers: { 'Retry-After': '17' },
        }
      );
    fetchInContext.mockResolvedValueOnce(refusal()).mockResolvedValueOnce(refusal());

    const page = readCollectionPage(request);
    const rejection = expect(page).rejects.toEqual(
      expect.objectContaining<Partial<CollectionPageRequestError>>({
        status: 429,
        code: 'rate_limited',
        retryAfter: '17',
      })
    );
    await vi.advanceTimersByTimeAsync(17_000);

    await rejection;
    expect(fetchInContext).toHaveBeenCalledTimes(2);
  });

  it('retries a 5xx page failure once without treating it as an invalid cursor', async () => {
    fetchInContext
      .mockResolvedValueOnce(Response.json({ code: 'unavailable' }, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ items: ['recovered'], next_cursor: null }));

    await expect(readCollectionPage<string>(request)).resolves.toMatchObject({
      items: ['recovered'],
      nextCursor: null,
    });
    expect(fetchInContext).toHaveBeenCalledTimes(2);
  });

  it('honors an HTTP-date Retry-After before retrying the same page', async () => {
    vi.useFakeTimers();
    const retryAt = new Date(Date.now() + 2_000).toUTCString();
    fetchInContext
      .mockResolvedValueOnce(
        Response.json(
          { code: 'rate_limited' },
          {
            status: 429,
            headers: { 'Retry-After': retryAt },
          }
        )
      )
      .mockResolvedValueOnce(Response.json({ items: ['after-wait'], next_cursor: null }));

    const page = readCollectionPage<string>(request);
    await vi.advanceTimersByTimeAsync(2_000);

    await expect(page).resolves.toMatchObject({ items: ['after-wait'] });
    expect(fetchInContext).toHaveBeenCalledTimes(2);
  });

  it('returns long cooldowns without retrying early', async () => {
    fetchInContext.mockResolvedValue(
      Response.json(
        { code: 'rate_limited' },
        {
          status: 429,
          headers: { 'Retry-After': '90' },
        }
      )
    );
    await expect(readCollectionPage(request)).rejects.toMatchObject({
      status: 429,
      retryAfter: '90',
    });
    expect(fetchInContext).toHaveBeenCalledTimes(1);
  });

  it('cancels a Retry-After delay without dispatching a second request', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    fetchInContext.mockResolvedValue(
      Response.json(
        { code: 'rate_limited' },
        {
          status: 429,
          headers: { 'Retry-After': '30' },
        }
      )
    );

    const page = readCollectionPage({ ...request, signal: controller.signal });
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();

    await expect(page).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchInContext).toHaveBeenCalledTimes(1);
  });
});
