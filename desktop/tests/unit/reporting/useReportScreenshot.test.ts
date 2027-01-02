import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useReportScreenshot } from '../../../src/renderer/hooks/reporting/useReportScreenshot';
import * as service from '../../../src/renderer/services/system/reporting/contentReportService';

describe('useReportScreenshot', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn((f: File) => `blob:${f.name}`),
      revokeObjectURL: vi.fn(),
    });
  });

  it('uploads valid images, exposes digests, and revokes object URLs on remove/clear/unmount', async () => {
    vi.spyOn(service, 'uploadReportScreenshot').mockResolvedValue({
      ok: true,
      id: '55555555-5555-4555-8555-555555555555',
      sha256: 'a'.repeat(64),
    });

    const { result, unmount } = renderHook(() => useReportScreenshot());
    const file = new File(['png'], 'evidence.png', { type: 'image/png' });

    act(() => {
      result.current.addFiles([file]);
    });

    await waitFor(() => {
      expect(result.current.screenshots[0]?.status).toBe('done');
    });
    expect(result.current.uploadedDigests()).toEqual([
      { id: '55555555-5555-4555-8555-555555555555', sha256: 'a'.repeat(64) },
    ]);

    const firstId = result.current.screenshots[0].id;
    act(() => {
      result.current.remove(firstId);
    });
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:evidence.png');

    act(() => {
      result.current.addFiles([new File(['png'], 'two.png', { type: 'image/png' })]);
    });
    await waitFor(() => {
      expect(result.current.screenshots).toHaveLength(1);
    });
    unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:two.png');
  });

  it('rejects unsupported MIME types, oversized files, and calls onSuspended on 403', async () => {
    const onError = vi.fn();
    const onSuspended = vi.fn();
    vi.spyOn(service, 'uploadReportScreenshot').mockResolvedValue({
      ok: false,
      code: 'reporting_suspended',
      timeoutUntil: '2027-02-01T00:00:00Z',
    });

    const { result } = renderHook(() => useReportScreenshot({ onError, onSuspended }));

    act(() => {
      result.current.addFiles([
        new File(['txt'], 'notes.txt', { type: 'text/plain' }),
        new File(['x'], 'valid.jpg', { type: 'image/jpeg' }),
      ]);
    });

    expect(onError).toHaveBeenCalledWith('Only PNG, JPEG, and WebP images can be attached.');
    await waitFor(() => {
      expect(onSuspended).toHaveBeenCalledWith('2027-02-01T00:00:00Z');
    });
  });

  it('handles oversized files, quota errors, and clear()', async () => {
    const onError = vi.fn();
    vi.spyOn(service, 'uploadReportScreenshot').mockResolvedValue({
      ok: false,
      code: 'screenshot_quota_exceeded',
    });
    const { result } = renderHook(() => useReportScreenshot({ onError }));

    const huge = new File([new Uint8Array(11 * 1024 * 1024)], 'huge.png', { type: 'image/png' });
    act(() => {
      result.current.addFiles([huge, new File(['a'], 'ok.webp', { type: 'image/webp' })]);
    });
    expect(onError).toHaveBeenCalledWith('Each screenshot must be under 10 MB.');
    await waitFor(() => {
      expect(onError).toHaveBeenCalledWith(
        'Screenshot upload limit reached. Please wait and try again.'
      );
    });
    act(() => {
      result.current.clear();
    });
    expect(result.current.screenshots).toHaveLength(0);
  });

  it('enforces MAX_SCREENSHOT_DIGESTS across rapid consecutive addFiles calls before re-render', () => {
    const onError = vi.fn();
    const uploadSpy = vi
      .spyOn(service, 'uploadReportScreenshot')
      .mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() => useReportScreenshot({ onError }));

    act(() => {
      result.current.addFiles([
        new File(['1'], '1.png', { type: 'image/png' }),
        new File(['2'], '2.png', { type: 'image/png' }),
        new File(['3'], '3.png', { type: 'image/png' }),
      ]);
      result.current.addFiles([
        new File(['4'], '4.png', { type: 'image/png' }),
        new File(['5'], '5.png', { type: 'image/png' }),
      ]);
    });

    expect(result.current.screenshots).toHaveLength(4);
    expect(uploadSpy).toHaveBeenCalledTimes(4);
    expect(onError).toHaveBeenCalledWith('You can attach up to 4 screenshots.');
  });
});
