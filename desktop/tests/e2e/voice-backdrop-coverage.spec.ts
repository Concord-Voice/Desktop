/**
 * The idle voice backdrop rotates, so its layer must cover the pane at every angle.
 * jsdom has no layout, so this needs a real browser.
 * Run from desktop with npm run test:e2e -- voice-backdrop-coverage.spec.ts
 */
import { expect, test } from '@playwright/test';
import path from 'node:path';

const css = path.resolve(__dirname, '../../src/renderer/components/Voice/VoiceView.css');

for (const [name, width, height] of [
  ['laptop', 1000, 700],
  ['portrait monitor', 940, 2000],
  ['ultrawide', 4600, 1300],
] as const) {
  test(`backdrop covers a ${name} pane`, { tag: '@renderer-only' }, async ({ page }) => {
    await page.setContent(
      `<div class="voice-view" style="width:${width}px;height:${height}px"><div class="voice-view__join"></div></div>`
    );
    await page.addStyleTag({ path: css });
    const box = await page.locator('.voice-view__join').evaluate((el) => {
      // The used values of the layer, before the drift rotates it.
      const s = getComputedStyle(el, '::before');
      const [tx, ty] = s.translate === 'none' ? [0, 0] : s.translate.split(' ').map(parseFloat);
      const w = parseFloat(s.width);
      const h = parseFloat(s.height);
      return {
        w,
        h,
        cx: parseFloat(s.left) + w / 2 + (w * tx) / 100,
        cy: parseFloat(s.top) + h / 2 + (h * ty) / 100,
      };
    });
    expect(box.cx).toBeCloseTo(width / 2, 0);
    expect(box.cy).toBeCloseTo(height / 2, 0);
    // The pane stays covered when its corners fit in the circle inside the layer.
    expect(Math.min(box.w, box.h)).toBeGreaterThanOrEqual(Math.hypot(width, height));
  });
}
