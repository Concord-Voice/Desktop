import { test, expect, type Page } from '@playwright/test';

const DEFAULT_POLICY = {
  policy_version: '2026-12-28.1',
  obligation_schema_version: 'v1',
  jurisdictions: [
    { code: 'AU', label: 'Australia', level: 2, effective_date: '2025-12-10' },
    { code: 'SG', label: 'Singapore', level: 2, effective_date: '2026-03-31' },
    { code: 'US-LA', label: 'Louisiana, United States', level: 1, effective_date: '2026-07-01' },
    { code: 'US-TX', label: 'Texas, United States', level: 1, effective_date: '2026-01-01' },
    { code: 'US-UT', label: 'Utah, United States', level: 1, effective_date: '2026-05-06' },
  ],
  vpn_policy: {
    requires_negative_certification: true,
    forces_level_2: false,
    confidence_cap: 'medium',
  },
  level_2_policy: { action: 'block' },
};

async function openRegister(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByText('Create New Account', { exact: true }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('Create Your Account')).toBeVisible({ timeout: 10_000 });
}

test.describe('Jurisdiction obligation gates', () => {
  test(
    'Level 0 timezone shows standard checkbox without negative certification',
    { tag: '@renderer-only' },
    async ({ browser }) => {
      const context = await browser.newContext({ timezoneId: 'Europe/Berlin', locale: 'de-DE' });
      const page = await context.newPage();
      const policyRequests: string[] = [];

      await page.route('**/api/v1/age/policy', async (route) => {
        policyRequests.push(route.request().url());
        await route.fulfill({ json: DEFAULT_POLICY });
      });

      await openRegister(page);
      await expect(page.getByText('Jurisdiction residency confirmation')).toBeHidden();
      await expect(page.getByText('I confirm I am at least 16 years old')).toBeVisible();

      const storageDump = await page.evaluate(() =>
        JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } })
      );
      expect(storageDump).not.toContain('Europe/Berlin');
      expect(storageDump).not.toContain('de-DE');
      expect(policyRequests.every((url) => !url.includes('Berlin') && !url.includes('DE'))).toBe(
        true
      );

      await context.close();
    }
  );

  test(
    'Ambiguous US timezone requires negative certification and escalates on decline',
    { tag: '@renderer-only' },
    async ({ browser }) => {
      const context = await browser.newContext({ timezoneId: 'America/Chicago', locale: 'en-US' });
      const page = await context.newPage();

      await page.route('**/api/v1/age/policy', async (route) => {
        await route.fulfill({ json: DEFAULT_POLICY });
      });

      await openRegister(page);
      await expect(page.getByText('Jurisdiction residency confirmation')).toBeVisible();

      await page.getByLabel(/I am a resident of one of these jurisdictions/).click();
      await expect(page.getByText(/Your region requires an age check/)).toBeVisible();

      await page.getByLabel(/I certify I am NOT a resident/).click();
      await expect(page.getByText(/Your region requires an age check/)).toBeHidden();

      const storageDump = await page.evaluate(() =>
        JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } })
      );
      expect(storageDump).not.toContain('America/Chicago');
      expect(storageDump).not.toContain('en-US');

      await context.close();
    }
  );

  test(
    'Level 2 block hides registration form and SSO buttons',
    { tag: '@renderer-only' },
    async ({ browser }) => {
      const context = await browser.newContext({ timezoneId: 'Australia/Sydney', locale: 'en-AU' });
      const page = await context.newPage();

      await page.route('**/api/v1/age/policy', async (route) => {
        await route.fulfill({ json: DEFAULT_POLICY });
      });

      await openRegister(page);
      await expect(page.getByText('Account creation is unavailable')).toBeVisible();
      await expect(page.getByPlaceholder('you@example.com')).toBeHidden();
      await expect(page.getByRole('button', { name: 'Create Account' })).toBeHidden();

      await context.close();
    }
  );

  test(
    'Level 2 redirect displays validated HTTPS verifier link while blocking signup',
    { tag: '@renderer-only' },
    async ({ browser }) => {
      const context = await browser.newContext({ timezoneId: 'Asia/Singapore', locale: 'en-SG' });
      const page = await context.newPage();

      await page.route('**/api/v1/age/policy', async (route) => {
        await route.fulfill({
          json: {
            ...DEFAULT_POLICY,
            level_2_policy: {
              action: 'redirect',
              verifier_url: 'https://verify.example.com/age',
            },
          },
        });
      });

      await openRegister(page);
      await expect(page.getByText('Account creation is unavailable')).toBeVisible();
      const link = page.getByRole('link', { name: 'Verify your age with an approved provider' });
      await expect(link).toHaveAttribute('href', 'https://verify.example.com/age');
      await expect(page.getByPlaceholder('you@example.com')).toBeHidden();

      await context.close();
    }
  );
});
