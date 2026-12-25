import { describe, it, expect, beforeEach, vi } from 'vitest';

describe('updateStatusStore', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
  });

  it('loads valid dismiss, clears expired/corrupt/legacy entries, and transitions lifecycle states', async () => {
    localStorage.setItem('concord:update-banner-dismissed', '{corrupt');
    const mod1 = await import('@/renderer/stores/ui/updateStatusStore');
    expect(mod1.useUpdateStatusStore.getState().dismissedVersion).toBe('');
    expect(localStorage.getItem('concord:update-banner-dismissed')).toBeNull();

    localStorage.setItem('concord:update-banner-dismissed-version', '1.0.0');
    vi.resetModules();
    const mod2 = await import('@/renderer/stores/ui/updateStatusStore');
    expect(mod2.useUpdateStatusStore.getState().dismissedVersion).toBe('');
    expect(localStorage.getItem('concord:update-banner-dismissed-version')).toBeNull();

    localStorage.setItem(
      'concord:update-banner-dismissed',
      JSON.stringify({ version: '1.0.0', at: Date.now() - 8 * 24 * 60 * 60 * 1000 })
    );
    vi.resetModules();
    const mod3 = await import('@/renderer/stores/ui/updateStatusStore');
    expect(mod3.useUpdateStatusStore.getState().dismissedVersion).toBe('');

    const store = mod3.useUpdateStatusStore.getState();
    store.setAvailable({ version: '2.0.0' });
    store.setDownloadProgress({ percent: 25, transferred: 25, total: 100, bytesPerSecond: 5 });
    store.setError('Failed');
    expect(mod3.useUpdateStatusStore.getState().phase).toBe('available');

    store.setUpToDate();
    store.setError('Network error');
    expect(mod3.useUpdateStatusStore.getState().phase).toBe('error');

    store.setRemoteNotes({ version: '2.0.0', summary: 'S', body: 'B', source: 'remote' });
    store.setRemoteNotesStatus('loaded');
    expect(mod3.useUpdateStatusStore.getState().remoteNotesStatus).toBe('loaded');

    store.setSecurityError('cert-pin-failure', 'Pin mismatch');
    store.dismissForSession();
    expect(mod3.useUpdateStatusStore.getState().dismissedForSession).toBe(true);
    store.reset();
    expect(mod3.useUpdateStatusStore.getState().phase).toBe('idle');

    store.setDownloaded('3.0.0');
    store.setUpToDate();
    expect(mod3.useUpdateStatusStore.getState().phase).toBe('downloaded');
    expect(mod3.useUpdateStatusStore.getState().availableVersion).toBe('3.0.0');

    store.setAvailable({ version: '3.1.0' });
    store.setError('Transient check error');
    expect(mod3.useUpdateStatusStore.getState().phase).toBe('available');
  });
});
