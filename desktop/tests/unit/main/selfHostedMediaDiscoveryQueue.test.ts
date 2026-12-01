import { serializeOptionalMediaDiscovery } from '@/main/selfHostedMediaDiscoveryQueue';

describe('serializeOptionalMediaDiscovery', () => {
  it('runs a second optional discovery only after the first settles', async () => {
    const first = Promise.withResolvers<string | null>();
    const second = Promise.withResolvers<string | null>();
    const discover = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    const firstResult = serializeOptionalMediaDiscovery(discover);
    const secondResult = serializeOptionalMediaDiscovery(discover);

    await Promise.resolve();
    expect(discover).toHaveBeenCalledTimes(1);

    first.resolve('https://media-a.example.test');
    await expect(firstResult).resolves.toBe('https://media-a.example.test');
    await Promise.resolve();
    expect(discover).toHaveBeenCalledTimes(2);

    second.resolve('https://media-b.example.test');
    await expect(secondResult).resolves.toBe('https://media-b.example.test');
  });

  it('releases the next discovery after an optional failure', async () => {
    const discover = vi
      .fn()
      .mockRejectedValueOnce(new Error('inert failure'))
      .mockResolvedValueOnce('https://media-b.example.test');

    const firstResult = serializeOptionalMediaDiscovery(discover);
    const nextResult = serializeOptionalMediaDiscovery(discover);

    await expect(firstResult).rejects.toThrow('inert failure');
    await expect(nextResult).resolves.toBe('https://media-b.example.test');
  });

  it('does not invoke a queued discovery after its view is no longer current', async () => {
    const first = Promise.withResolvers<string | null>();
    const firstDiscovery = vi.fn().mockReturnValueOnce(first.promise);
    const staleDiscovery = vi.fn().mockResolvedValue('https://media-stale.example.test');
    let current = true;

    const firstResult = serializeOptionalMediaDiscovery(firstDiscovery);
    const staleResult = serializeOptionalMediaDiscovery(staleDiscovery, () => current);
    await Promise.resolve();
    current = false;
    first.resolve('https://media-live.example.test');

    await expect(firstResult).resolves.toBe('https://media-live.example.test');
    await expect(staleResult).resolves.toBeNull();
    expect(staleDiscovery).not.toHaveBeenCalled();
  });
});
