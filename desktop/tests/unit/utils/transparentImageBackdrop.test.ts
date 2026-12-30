import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  DARK_NEUTRAL_BACKDROP,
  LIGHT_NEUTRAL_BACKDROP,
  analyzeRgbaForNeutralBackdrop,
  pickContrastingNeutralBackdrop,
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
    expect(pickContrastingNeutralBackdrop({ r: 10, g: 12, b: 16 }, true)).toBe(
      LIGHT_NEUTRAL_BACKDROP
    );
    const darkLogo = new Uint8ClampedArray([0, 0, 0, 0, 12, 12, 16, 255]);
    expect(analyzeRgbaForNeutralBackdrop(darkLogo)).toBe(LIGHT_NEUTRAL_BACKDROP);
  });

  it('returns dark neutral backdrop for light transparent foreground', () => {
    expect(pickContrastingNeutralBackdrop({ r: 245, g: 245, b: 248 }, true)).toBe(
      DARK_NEUTRAL_BACKDROP
    );
    const lightLogo = new Uint8ClampedArray([0, 0, 0, 0, 250, 250, 252, 255]);
    expect(analyzeRgbaForNeutralBackdrop(lightLogo)).toBe(DARK_NEUTRAL_BACKDROP);
  });

  it('returns null for opaque images and fully transparent samples', () => {
    const opaque = new Uint8ClampedArray([10, 10, 10, 255, 250, 250, 250, 255]);
    expect(analyzeRgbaForNeutralBackdrop(opaque)).toBeNull();
    const empty = new Uint8ClampedArray([0, 0, 0, 0, 0, 0, 0, 0]);
    expect(analyzeRgbaForNeutralBackdrop(empty)).toBeNull();
    expect(pickContrastingNeutralBackdrop({ r: 10, g: 10, b: 10 }, false)).toBeNull();
  });

  it('returns null safely when 2d context is unavailable', () => {
    const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const img = document.createElement('img');
    expect(computeImageBackdrop(img)).toBeNull();
    spy.mockRestore();
  });
});
