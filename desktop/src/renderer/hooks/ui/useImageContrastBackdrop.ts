import { useCallback, useState } from 'react';
import { analyzeRgbaForNeutralBackdrop, type NeutralBackdrop } from '../../utils/ui/colorUtils';

const SAMPLE_SIZE = 32;
const MAX_CACHE_ENTRIES = 256;
/** Sampling needs the full decode on the main thread, so very large images are left alone. */
const MAX_SAMPLED_PIXELS = 4096 * 4096;

type CachedBackdrop = NeutralBackdrop | null;

// Cleared by gracefulReset(). Holds only blob: keys: a data: URL is the whole image.
const backdropCache = new Map<string, CachedBackdrop>();

function cacheSet(key: string, value: CachedBackdrop): void {
  if (!key.startsWith('blob:')) return;
  if (backdropCache.has(key)) {
    backdropCache.delete(key);
  } else if (backdropCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = backdropCache.keys().next().value;
    if (oldest !== undefined) {
      backdropCache.delete(oldest);
    }
  }
  backdropCache.set(key, value);
}

export function clearImageContrastBackdropCache(): void {
  backdropCache.clear();
}

export function computeImageBackdrop(img: HTMLImageElement): CachedBackdrop {
  if (img.naturalWidth * img.naturalHeight > MAX_SAMPLED_PIXELS) return null;
  let data: Uint8ClampedArray;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = SAMPLE_SIZE;
    canvas.height = SAMPLE_SIZE;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.clearRect(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
    ctx.drawImage(img, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
    data = ctx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data;
  } catch {
    // Tainted canvas (CORS) or unavailable 2D context in test environments.
    return null;
  }
  return analyzeRgbaForNeutralBackdrop(data);
}

export function useImageContrastBackdrop(
  src: string | undefined,
  enabled = true
): { backdrop: CachedBackdrop; onImageLoad: (img: HTMLImageElement) => void } {
  const [computed, setComputed] = useState<{ src: string; value: CachedBackdrop } | null>(null);
  const own = computed?.src === src ? computed?.value : null;
  const backdrop: CachedBackdrop = enabled && src ? (backdropCache.get(src) ?? own ?? null) : null;

  const onImageLoad = useCallback(
    (img: HTMLImageElement) => {
      if (!enabled || !src) return;
      const cached = backdropCache.get(src);
      if (cached !== undefined) {
        setComputed({ src, value: cached });
        return;
      }
      const next = computeImageBackdrop(img);
      cacheSet(src, next);
      setComputed({ src, value: next });
    },
    [src, enabled]
  );

  return { backdrop, onImageLoad };
}
