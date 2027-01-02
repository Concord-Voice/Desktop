import { useCallback, useEffect, useRef, useState } from 'react';
import {
  MAX_SCREENSHOT_BYTES,
  MAX_SCREENSHOT_DIGESTS,
  type DigestRef,
} from '../../services/system/reporting/canonicalReport';
import { uploadReportScreenshot } from '../../services/system/reporting/contentReportService';

/**
 * Screenshot attachment hook for Concord Voice Network content reports (#605).
 *
 * Mirrors `useFeedbackScreenshot` against `POST /api/v1/reports/screenshots`,
 * storing `{ id: object_id, sha256 }` digests for the signed `report/v1`
 * envelope and revoking every preview `blob:` URL on remove, clear, and unmount.
 */

export const REPORT_SCREENSHOT_ALLOWED_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;

export type ReportScreenshotStatus = 'uploading' | 'done' | 'error';

export interface ReportScreenshotItem {
  id: string;
  file: File;
  previewUrl: string;
  status: ReportScreenshotStatus;
  objectId?: string;
  sha256?: string;
}

export interface UseReportScreenshotOptions {
  onError?: (message: string) => void;
  onSuspended?: (timeoutUntil?: string) => void;
}

export interface UseReportScreenshotReturn {
  screenshots: ReportScreenshotItem[];
  addFiles: (files: FileList | File[]) => void;
  remove: (id: string) => void;
  clear: () => void;
  uploadedDigests: () => DigestRef[];
  isUploading: boolean;
  atCapacity: boolean;
}

export function useReportScreenshot(
  opts: UseReportScreenshotOptions = {}
): UseReportScreenshotReturn {
  const { onError, onSuspended } = opts;
  const [screenshots, setScreenshots] = useState<ReportScreenshotItem[]>([]);

  const ref = useRef<ReportScreenshotItem[]>(screenshots);
  ref.current = screenshots;
  const controllersRef = useRef<Map<string, AbortController>>(new Map());

  useEffect(() => {
    const controllers = controllersRef.current;
    return () => {
      for (const controller of controllers.values()) {
        controller.abort();
      }
      controllers.clear();
      for (const item of ref.current) {
        URL.revokeObjectURL(item.previewUrl);
      }
    };
  }, []);

  const upload = useCallback(
    async (item: ReportScreenshotItem) => {
      const controller = new AbortController();
      controllersRef.current.set(item.id, controller);
      const result = await uploadReportScreenshot(item.file, controller.signal);
      controllersRef.current.delete(item.id);
      if (controller.signal.aborted) {
        return;
      }
      if (result.ok) {
        setScreenshots((prev) =>
          prev.map((s) =>
            s.id === item.id
              ? { ...s, status: 'done', objectId: result.id, sha256: result.sha256 }
              : s
          )
        );
        return;
      }

      setScreenshots((prev) => prev.map((s) => (s.id === item.id ? { ...s, status: 'error' } : s)));

      if (result.code === 'reporting_suspended') {
        onSuspended?.(result.timeoutUntil);
        return;
      }
      if (result.code === 'screenshot_quota_exceeded') {
        onError?.('Screenshot upload limit reached. Please wait and try again.');
        return;
      }
      if (result.code === 'invalid_screenshot' || result.code === 'request_too_large') {
        onError?.('That image was rejected. Use a valid PNG, JPEG, or WebP under 10 MB.');
        return;
      }
      onError?.('A screenshot failed to upload. Remove it and try again.');
    },
    [onError, onSuspended]
  );

  const addFiles = useCallback(
    (files: FileList | File[]) => {
      const incoming = Array.from(files);
      let remaining = MAX_SCREENSHOT_DIGESTS - ref.current.length;
      const accepted: ReportScreenshotItem[] = [];

      for (const file of incoming) {
        if (remaining <= 0) {
          onError?.(`You can attach up to ${MAX_SCREENSHOT_DIGESTS} screenshots.`);
          break;
        }
        if (!(REPORT_SCREENSHOT_ALLOWED_TYPES as ReadonlyArray<string>).includes(file.type)) {
          onError?.('Only PNG, JPEG, and WebP images can be attached.');
          continue;
        }
        if (file.size <= 0 || file.size > MAX_SCREENSHOT_BYTES) {
          onError?.('Each screenshot must be under 10 MB.');
          continue;
        }
        accepted.push({
          id: crypto.randomUUID(),
          file,
          previewUrl: URL.createObjectURL(file),
          status: 'uploading',
        });
        remaining -= 1;
      }

      if (accepted.length === 0) return;
      // Update ref synchronously so rapid consecutive addFiles calls cannot bypass MAX_SCREENSHOT_DIGESTS.
      ref.current = [...ref.current, ...accepted];
      setScreenshots((prev) => [...prev, ...accepted]);
      for (const item of accepted) {
        void upload(item);
      }
    },
    [onError, upload]
  );

  const remove = useCallback((id: string) => {
    const controller = controllersRef.current.get(id);
    if (controller) {
      controller.abort();
      controllersRef.current.delete(id);
    }
    setScreenshots((prev) => {
      const found = prev.find((s) => s.id === id);
      if (found) URL.revokeObjectURL(found.previewUrl);
      const next = prev.filter((s) => s.id !== id);
      ref.current = next;
      return next;
    });
  }, []);

  const clear = useCallback(() => {
    for (const controller of controllersRef.current.values()) {
      controller.abort();
    }
    controllersRef.current.clear();
    setScreenshots((prev) => {
      for (const item of prev) {
        URL.revokeObjectURL(item.previewUrl);
      }
      ref.current = [];
      return [];
    });
  }, []);

  const uploadedDigests = useCallback((): DigestRef[] => {
    const refs: DigestRef[] = [];
    for (const item of ref.current) {
      if (item.status === 'done' && item.objectId && item.sha256) {
        refs.push({ id: item.objectId, sha256: item.sha256 });
      }
    }
    return refs;
  }, []);

  return {
    screenshots,
    addFiles,
    remove,
    clear,
    uploadedDigests,
    isUploading: screenshots.some((s) => s.status === 'uploading'),
    atCapacity: screenshots.length >= MAX_SCREENSHOT_DIGESTS,
  };
}
