import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  DARK_NEUTRAL_BACKDROP,
  LIGHT_NEUTRAL_BACKDROP,
  analyzeRgbaForNeutralBackdrop,
  contrastRatio,
} from '../../../src/renderer/utils/ui/colorUtils';
import {
  clearImageContrastBackdropCache,
  computeImageBackdrop,
} from '../../../src/renderer/hooks/ui/useImageContrastBackdrop';

describe('transparent image WCAG neutral backdrop', () => {
  beforeEach(() => {
    clearImageContrastBackdropCache();
  });

  it('returns light neutral backdrop for dark transparent foreground', () => {
    const darkLogo = new Uint8ClampedArray([0, 0, 0, 0, 12, 12, 16, 255]);
    expect(analyzeRgbaForNeutralBackdrop(darkLogo)).toBe(LIGHT_NEUTRAL_BACKDROP);
  });

  it('returns dark neutral backdrop for light transparent foreground', () => {
    const lightLogo = new Uint8ClampedArray([0, 0, 0, 0, 250, 250, 252, 255]);
    expect(analyzeRgbaForNeutralBackdrop(lightLogo)).toBe(DARK_NEUTRAL_BACKDROP);
  });

  it('returns null for opaque images and fully transparent samples', () => {
    const opaque = new Uint8ClampedArray([10, 10, 10, 255, 250, 250, 250, 255]);
    expect(analyzeRgbaForNeutralBackdrop(opaque)).toBeNull();
    const empty = new Uint8ClampedArray([0, 0, 0, 0, 0, 0, 0, 0]);
    expect(analyzeRgbaForNeutralBackdrop(empty)).toBeNull();
  });

  it('keeps the current surface when neither neutral shows most of the artwork', () => {
    const blackAndWhite = new Uint8ClampedArray([0, 0, 0, 0, 0, 0, 0, 255, 255, 255, 255, 255]);
    expect(analyzeRgbaForNeutralBackdrop(blackAndWhite)).toBeNull();
  });

  it('ignores a mostly opaque tile with transparent corners', () => {
    const tile = new Uint8ClampedArray(20 * 4);
    for (let i = 4; i < tile.length; i += 4) tile.set([12, 12, 16, 255], i);
    expect(analyzeRgbaForNeutralBackdrop(tile)).toBeNull();
  });

  it('gives every single-colour grey logo at least 3:1', () => {
    for (let grey = 0; grey <= 255; grey += 1) {
      const pick = analyzeRgbaForNeutralBackdrop(
        new Uint8ClampedArray([0, 0, 0, 0, grey, grey, grey, 255])
      );
      const hex = `#${grey.toString(16).padStart(2, '0').repeat(3)}`;
      expect(pick).not.toBeNull();
      expect(contrastRatio(hex, pick as string)).toBeGreaterThanOrEqual(3);
    }
  });

  it('does not decode very large images', () => {
    const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext');
    const img = document.createElement('img');
    Object.defineProperties(img, { naturalWidth: { value: 8192 }, naturalHeight: { value: 4096 } });
    expect(computeImageBackdrop(img)).toBeNull();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('returns null safely when 2d context is unavailable', () => {
    const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const img = document.createElement('img');
    expect(computeImageBackdrop(img)).toBeNull();
    spy.mockRestore();
  });
});
