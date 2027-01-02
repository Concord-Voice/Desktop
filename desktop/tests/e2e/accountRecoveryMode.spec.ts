import { expect, test, type Page, type Route } from '@playwright/test';

// Renderer-only acceptance coverage for #606. Uses Playwright route
// interception against synthetic payloads — never a live control plane.
const SYNTHETIC_USER = {
  id: '00000000-0000-4000-8000-000000000606',
  username: 'recovery-e2e',
  email: 'primary@example.invalid',
};

const SECONDARY_CHALLENGE = {
  error: 'Additional verification required on this device.',
  code: 'secondary_mfa_required',
  secondary_challenge_id: '00000000-0000-4000-8000-000000000607',
  secondary_methods: ['backup_email'],
  webauthn_purpose: 'account.email_change_secondary',
  backup_emails: [
    { id: '00000000-0000-4000-8000-000000000608', masked_email: 'b***@example.invalid' },
    { id: '00000000-0000-4000-8000-000000000609', masked_email: 'r***@example.invalid' },
  ],
};

const COOLDOWN_UNTIL = new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString();

async function fulfillJson(route: Route, status: number, body: unknown): Promise<void> {
  await route.fulfill({
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  });
}

async function seedAuthenticatedSession(
  page: Page,
  options?: { openSettings?: boolean }
): Promise<void> {
  await page.evaluate(async (opts) => {
    const [auth, users, settings] = await Promise.all([
      import('/src/renderer/stores/auth/authStore.ts'),
      import('/src/renderer/stores/auth/userStore.ts'),
      import('/src/renderer/stores/ui/settingsOverlayStore.ts'),
    ]);
    auth.useAuthStore.getState().setAccessToken('synthetic-e2e-token-606');
    users.useUserStore.getState().setUser({
      id: '00000000-0000-4000-8000-000000000606',
      username: 'recovery-e2e',
      email: 'primary@example.invalid',
    });
    if (opts?.openSettings) {
      settings.useSettingsOverlayStore.getState().openSettings('app');
    }
  }, options);
}

async function installBaseApiRoutes(
  page: Page,
  handler?: (route: Route, path: string, method: string) => Promise<boolean>
): Promise<void> {
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const method = request.method();

    if (handler && (await handler(route, path, method))) {
      return;
    }

    if (path === '/api/v1/client/config') {
      return fulfillJson(route, 200, {
        minVersion: '',
        featureFlags: {},
        mediaPlaneUrl: '',
        turn: {},
      });
    }
    if (path === '/api/v1/server/capabilities') {
      return fulfillJson(route, 200, {
        auth: { oauthProviders: [] },
        features: {},
      });
    }
    if (path === '/api/v1/mfa/status') {
      return fulfillJson(route, 200, { methods: [] });
    }
    if (path === '/api/v1/mfa/step-up') {
      return fulfillJson(route, 200, {
        methods: [],
        default_method: null,
        backup_code_available: false,
      });
    }
    if (path === '/api/v1/users/me/backup-emails' && method === 'GET') {
      return fulfillJson(route, 200, {
        backup_emails: [
          {
            id: '00000000-0000-4000-8000-000000000608',
            email: 'b***@example.invalid',
            verified: true,
            mature: true,
            is_mfa_target: false,
          },
        ],
      });
    }
    if (path === '/api/v1/users/me/sso-identities') {
      return fulfillJson(route, 200, { identities: [] });
    }
    if (path === '/api/v1/mfa/webauthn/credentials') {
      return fulfillJson(route, 200, { credentials: [] });
    }
    if (path === '/api/v1/users/me') {
      return fulfillJson(route, 200, SYNTHETIC_USER);
    }
    return fulfillJson(route, 200, {});
  });
}

test.describe('Account recovery mode and cooldown (#606)', () => {
  test(
    '403 account_in_recovery replaces the authenticated app shell with AccountRecoveryModeView',
    { tag: '@renderer-only' },
    async ({ page }) => {
      await installBaseApiRoutes(page, async (route, path) => {
        if (path === '/api/v1/users/me') {
          await fulfillJson(route, 403, {
            error: 'Account is currently in recovery.',
            error_code: 'account_in_recovery',
          });
          return true;
        }
        return false;
      });

      await page.goto('/');
      await seedAuthenticatedSession(page);

      // Trigger an authenticated apiFetch that receives 403 account_in_recovery.
      await page.evaluate(async () => {
        const { apiFetch } = await import('/src/renderer/services/system/apiClient.ts');
        await apiFetch('/api/v1/users/me').catch(() => undefined);
      });

      await expect(page.getByRole('heading', { name: 'Account in Recovery Mode' })).toBeVisible({
        timeout: 10_000,
      });
      await expect(
        page.getByRole('heading', { name: 'Use a clean device and cellular network' })
      ).toBeVisible();
      await expect(page.getByRole('alert')).toContainText(/Malware and info-stealers/i);

      // No chat, guild, or DM shell chrome should remain rendered.
      await expect(page.getByRole('navigation', { name: /servers/i })).toBeHidden();
      await expect(page.getByRole('button', { name: /direct messages/i })).toBeHidden();
      await expect(page.getByRole('dialog', { name: 'Settings' })).toBeHidden();
    }
  );

  test(
    'POST /api/v1/users/me/email/begin 403 secondary_mfa_required opens SecondaryMfaStep with backup-email selection',
    { tag: '@renderer-only' },
    async ({ page }) => {
      await installBaseApiRoutes(page, async (route, path, method) => {
        if (path === '/api/v1/users/me/email/begin' && method === 'POST') {
          await fulfillJson(route, 403, SECONDARY_CHALLENGE);
          return true;
        }
        return false;
      });

      await page.goto('/');
      await seedAuthenticatedSession(page, { openSettings: true });

      const settingsDialog = page.getByRole('dialog', { name: 'Settings' });
      await settingsDialog.getByRole('button', { name: 'Security', exact: true }).click();
      await settingsDialog.getByRole('button', { name: 'Multi-Factor Authentication' }).click();
      await settingsDialog.getByText('Account & Backup Emails', { exact: true }).click();
      await settingsDialog.getByRole('button', { name: 'Change Primary Email' }).click();

      await settingsDialog.getByLabel('New primary email').fill('next@example.invalid');
      await settingsDialog
        .getByLabel(/password/i)
        .first()
        .fill('Synthetic-Password-123!');
      await settingsDialog.getByRole('button', { name: 'Send Verification Code' }).click();

      const backupEmailSelect = settingsDialog.getByLabel('Backup email');
      await expect(backupEmailSelect).toBeVisible({ timeout: 10_000 });
      await expect(backupEmailSelect.locator('option')).toHaveText([
        'b***@example.invalid',
        'r***@example.invalid',
      ]);
      await expect(settingsDialog.getByRole('button', { name: 'Send code' })).toBeVisible();
    }
  );

  test(
    'POST /api/v1/users/me/password 403 post_recovery_cooldown shows PostRecoveryCooldownBanner and disables password edits',
    { tag: '@renderer-only' },
    async ({ page }) => {
      await installBaseApiRoutes(page, async (route, path, method) => {
        if (path === '/api/v1/users/me/password' && method === 'POST') {
          await fulfillJson(route, 403, {
            error: 'Account changes are temporarily locked following recovery.',
            code: 'post_recovery_cooldown',
            cooldown_until: COOLDOWN_UNTIL,
          });
          return true;
        }
        return false;
      });

      await page.goto('/');
      await seedAuthenticatedSession(page, { openSettings: true });

      const settingsDialog = page.getByRole('dialog', { name: 'Settings' });
      await settingsDialog.getByRole('button', { name: 'Security', exact: true }).click();
      await settingsDialog.getByRole('button', { name: 'Change Password' }).click();

      const currentPasswordInput = settingsDialog.getByLabel('Current Password');
      const newPasswordInput = settingsDialog.getByLabel('New Password', { exact: true });
      const confirmPasswordInput = settingsDialog.getByLabel('Confirm New Password');
      const submitButton = settingsDialog.getByRole('button', { name: 'Change Password' }).last();

      await currentPasswordInput.fill('OldStr0ng!Pass123');
      await newPasswordInput.fill('NewStr0ng!Pass456');
      await confirmPasswordInput.fill('NewStr0ng!Pass456');
      await submitButton.click();

      const banner = settingsDialog.locator('.post-recovery-cooldown-banner');
      await expect(banner).toBeVisible({ timeout: 10_000 });
      await expect(banner).toContainText(/Following account recovery/i);

      await expect(currentPasswordInput).toBeDisabled();
      await expect(newPasswordInput).toBeDisabled();
      await expect(confirmPasswordInput).toBeDisabled();
      await expect(submitButton).toBeDisabled();
    }
  );
});
