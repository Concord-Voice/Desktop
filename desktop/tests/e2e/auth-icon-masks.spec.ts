/**
 * v0.6.2 regression. Vite inlines these SVGs with apostrophes in production.
 * The dev server gives us ordinary file paths, hiding invalid CSS url() values.
 * Run from desktop with npm run test:e2e -- auth-icon-masks.spec.ts
 */
import { expect, test, type Locator } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const desktop = path.resolve(__dirname, '../..');
const origin = 'http://localhost:8080';
const errors = [
  ['oauth_timeout', 'Sign-in timed out'],
  ['oauth_cancelled', 'Sign-in cancelled'],
  ['sso_unavailable', 'Service temporarily unavailable'],
  ['oauth_state_mismatch', 'Sign-in interrupted'],
] as const;

async function expectGlyph(icon: Locator, label: string) {
  await expect(icon).toBeVisible();
  const masks = await icon.evaluate((el) => {
    const style = getComputedStyle(el);
    return [style.maskImage, style.webkitMaskImage];
  });
  for (const mask of masks) {
    expect.soft(mask, `${label} must retain its SVG mask in production`).toMatch(/^url\(/);
  }

  // A parsed but unloadable mask can also paint nothing. Check actual pixels
  // against the current theme's accent without a platform-specific baseline.
  const png = await icon.screenshot({ animations: 'disabled', scale: 'css' });
  const fraction = await icon.evaluate(async (el, data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = getComputedStyle(el).color;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
    ctx.drawImage(image, 0, 0);
    const pixels = ctx.getImageData(0, 0, image.width, image.height).data;
    let painted = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (
        Math.abs(pixels[i] - r) + Math.abs(pixels[i + 1] - g) + Math.abs(pixels[i + 2] - b) <
        40
      ) {
        painted++;
      }
    }
    return painted / (image.width * image.height);
  }, png.toString('base64'));
  expect.soft(fraction, `${label} must paint a visible glyph`).toBeGreaterThan(0.01);
  expect.soft(fraction, `${label} must not be a solid block`).toBeLessThan(0.8);
}

test('production auth icons render as glyphs', { tag: '@renderer-only' }, async ({ page }) => {
  test.setTimeout(120_000);
  const out = mkdtempSync(path.join(tmpdir(), 'auth-icon-masks-'));
  try {
    execFileSync(
      process.execPath,
      [path.join(desktop, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', out],
      {
        cwd: desktop,
        timeout: 60_000,
        stdio: ['ignore', 'ignore', 'inherit'],
        env: {
          ...process.env,
          NODE_ENV: 'production',
          VITE_USER_NODE_ENV: undefined,
          VITE_SERVER_HOST: 'localhost',
          VITE_API_PORT: '8080',
          VITE_USE_TLS: 'false',
        },
      }
    );

    // The real production CSP permits same-origin API calls. Intercept every
    // request so the built renderer never needs a running backend or provider.
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/api/v1/client/config') {
        return route.fulfill({
          json: { minVersion: '', featureFlags: {}, mediaPlaneUrl: '', turn: {} },
        });
      }
      if (url.pathname === '/api/v1/server/capabilities') {
        return route.fulfill({ json: { auth: { oauthProviders: ['google'] }, features: {} } });
      }
      const file = path.resolve(out, '.' + url.pathname);
      if (!file.startsWith(out + path.sep) || !existsSync(file)) return route.abort();
      return route.fulfill({ path: file });
    });
    await page.addInitScript(
      (codes) => {
        Object.assign(window, {
          electron: {
            platform: 'win32',
            getAppVersion: async () => '0.6.2',
            clearTokens: async () => undefined,
            sso: { googleSignIn: async () => ({ kind: 'error', code: codes.shift() }) },
          },
        });
      },
      errors.map(([code]) => code)
    );

    for (const theme of ['dark', 'light']) {
      await page.goto(`${origin}/index.html`);
      const options = page.locator('.connection-option');
      await expect(options).toHaveCount(3);
      await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme);
      for (const [index, label] of ['sign in', 'create account', 'self-hosted'].entries()) {
        await expectGlyph(options.nth(index).locator('.option-icon'), `${theme} ${label}`);
      }

      await options.first().click();
      await page.getByRole('button', { name: 'Continue', exact: true }).click();
      const google = page.getByRole('button', { name: 'Sign in with Google' });
      for (const [, heading] of errors) {
        await google.click();
        const alert = page.getByRole('alert').filter({ hasText: heading });
        await expectGlyph(alert.locator('.auth-error-icon'), `${theme} ${heading}`);
        await alert.getByRole('button', { name: 'Try Again' }).click();
        await expect(google).toBeVisible();
      }
    }
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
