import { expect, test, type Page, type Route } from '@playwright/test';

// Renderer-only acceptance coverage for #390. It uses Playwright interception,
// never a control-plane or delivery provider; every value below is synthetic.
const MASKED_DESTINATION = '+******1234';
const ENROLLMENT_ID = '00000000-0000-4000-8000-000000000390';

type FixtureMode =
  | 'legacy-sms'
  | 'withdraw'
  | 'accepted'
  | 'policy-allowed'
  | 'policy-denied'
  | 'policy-status-retry'
  | 'rate-limited'
  | 'partial-outage'
  | 'login-single'
  | 'login-mixed';

function operation(route: 'text' | 'whatsapp', retryInMs = 80) {
  const now = Date.now();
  return {
    enrollment_id: ENROLLMENT_ID,
    masked_destination: MASKED_DESTINATION,
    route,
    requires_email_code: true,
    retry_after: new Date(now + retryInMs).toISOString(),
    expires_at: new Date(now + 60_000).toISOString(),
  };
}

async function fulfillJson(
  route: Route,
  status: number,
  body: unknown,
  headers?: Record<string, string>
): Promise<void> {
  await route.fulfill({
    status,
    contentType: 'application/json',
    headers,
    body: JSON.stringify(body),
  });
}

async function installPhoneMfaApi(page: Page, mode: FixtureMode) {
  let enrolled = mode === 'withdraw' || mode === 'policy-denied';
  const policyAware = mode.startsWith('policy-');
  // Keep the simulated server state stable through repeated mount reads.
  const policy = { allowed: mode !== 'policy-denied', unavailable: mode === 'policy-status-retry' };
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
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
        auth: {
          oauthProviders: [],
          phoneMfa: {
            enabled: true,
            routes: ['whatsapp', 'text'],
            consentVersion: '2026-12-14',
            consentRetentionDays: 30,
            termsUrl: 'https://example.invalid/terms',
            privacyUrl: 'https://example.invalid/privacy',
            recoverySupported: true,
            ...(policyAware ? { enrollmentPolicyVersion: 1 } : {}),
          },
        },
        features: {},
      });
    }
    if (path === '/api/v1/mfa/status')
      return fulfillJson(route, 200, {
        methods:
          mode === 'legacy-sms' ? ['totp', 'sms'] : enrolled ? ['totp', 'email', 'sms'] : ['totp'],
      });
    if (path === '/api/v1/mfa/email-sms/disable' && request.method() === 'POST') {
      enrolled = false;
      return fulfillJson(route, 200, {});
    }
    if (path === '/api/v1/users/me/sso-identities')
      return fulfillJson(route, 200, { identities: [] });
    if (path === '/api/v1/mfa/webauthn/credentials')
      return fulfillJson(route, 200, { credentials: [] });
    if (path === '/api/v1/mfa/phone' && request.method() === 'GET') {
      if (policy.unavailable) {
        return fulfillJson(route, 503, { error: 'synthetic status failure' });
      }
      return fulfillJson(route, 200, {
        enabled: enrolled,
        masked_destination: enrolled ? MASKED_DESTINATION : '',
        routes: enrolled ? ['whatsapp', 'text'] : [],
        consent_version: '2026-12-14',
        withdrawal_available: true,
        ...(policyAware ? { enrollment_allowed: policy.allowed } : {}),
      });
    }
    // Password-only step-up keeps the fixture ordinary while exercising the
    // real explicit-send control and request-context fencing.
    if (path === '/api/v1/mfa/step-up') {
      return fulfillJson(route, 200, {
        methods: [],
        default_method: null,
        backup_code_available: false,
      });
    }
    if (path === '/api/v1/mfa/phone/setup' && request.method() === 'POST') {
      const data = JSON.parse(request.postData() ?? '{}') as Record<string, unknown>;
      if (mode === 'partial-outage') {
        return fulfillJson(route, 503, {
          enrollment_id: ENROLLMENT_ID,
          retry_after: new Date(Date.now() + 80).toISOString(),
          expires_at: new Date(Date.now() + 60_000).toISOString(),
        });
      }
      return fulfillJson(route, 201, operation(data.route === 'text' ? 'text' : 'whatsapp'));
    }
    if (path === '/api/v1/mfa/phone/retry' && request.method() === 'POST') {
      if (mode === 'rate-limited') {
        return fulfillJson(route, 429, { error: 'rate limited' }, { 'Retry-After': '3' });
      }
      return fulfillJson(route, 202, operation('text'));
    }
    if (path === '/api/v1/auth/login' && request.method() === 'POST') {
      const mixed = mode === 'login-mixed';
      return fulfillJson(route, 200, {
        mfa_required: true,
        mfa_challenge_token: 'phone-login-challenge-390',
        methods: mixed ? ['email', 'sms'] : ['sms'],
        phone_mfa: { masked_destination: MASKED_DESTINATION, routes: ['text'] },
      });
    }
    if (path === '/api/v1/auth/mfa/phone/send' && request.method() === 'POST') {
      return fulfillJson(route, 202, {
        sent: true,
        retry_after: new Date(Date.now() + 30_000).toISOString(),
        expires_at: new Date(Date.now() + 300_000).toISOString(),
        resend_exhausted: false,
      });
    }
    if (path === '/api/v1/auth/mfa/verify' && request.method() === 'POST') {
      return fulfillJson(route, 400, { error: 'synthetic invalid code' });
    }
    if (path === '/api/v1/mfa/phone/verify') return fulfillJson(route, 200, { enabled: true });
    return fulfillJson(route, 200, {});
  });
  return policy;
}

async function openNormalSecuritySettings(page: Page, mode: FixtureMode) {
  const policy = await installPhoneMfaApi(page, mode);
  await page.goto('/');
  await page.evaluate(async (fixtureMode) => {
    const [auth, users, config, settings] = await Promise.all([
      import('/src/renderer/stores/auth/authStore.ts'),
      import('/src/renderer/stores/auth/userStore.ts'),
      import('/src/renderer/stores/ui/clientConfigStore.ts'),
      import('/src/renderer/stores/ui/settingsOverlayStore.ts'),
    ]);
    auth.useAuthStore.getState().setAccessToken('synthetic-e2e-token');
    users.useUserStore.getState().setUser({ id: 'e2e-390', username: 'phone-mfa-e2e' });
    config.useClientConfigStore.getState().setServerCapabilities({
      auth: {
        oauthProviders: [],
        phoneMfa: {
          enabled: true,
          routes: ['whatsapp', 'text'],
          consentVersion: '2026-12-14',
          consentRetentionDays: 30,
          termsUrl: 'https://example.invalid/terms',
          privacyUrl: 'https://example.invalid/privacy',
          recoverySupported: true,
          ...(fixtureMode.startsWith('policy-') ? { enrollmentPolicyVersion: 1 } : {}),
        },
      },
      features: {},
    });
    settings.useSettingsOverlayStore.getState().openSettings('app');
  }, mode);
  await page
    .getByRole('dialog', { name: 'Settings' })
    .getByRole('button', { name: 'Security', exact: true })
    .click();
  await page.getByRole('button', { name: 'Multi-Factor Authentication' }).click();
  await expect(page.getByRole('heading', { name: 'Phone verification' })).toBeVisible();
  return policy;
}

function trackPhoneWrites(page: Page) {
  const writes: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST' && path.startsWith('/api/v1/mfa/phone/')) writes.push(path);
  });
  return writes;
}

async function prepareEnrollment(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Set up phone verification' }).click();
  await page.getByLabel('Phone number').fill('+15555550123');
  await page.getByRole('radio', { name: 'WhatsApp' }).check();
  await page.getByRole('checkbox', { name: /I agree to receive verification codes/i }).check();
  await page.getByRole('button', { name: 'Send code' }).click();
  await expect(page.getByRole('heading', { name: 'Confirm phone verification' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Password', exact: true }).fill('synthetic-password');
}

async function beginEnrollment(page: Page): Promise<void> {
  await prepareEnrollment(page);
  await page.getByRole('button', { name: 'Send code' }).click();
}

async function openLoginPhoneChallenge(
  page: Page,
  mode: 'login-single' | 'login-mixed'
): Promise<void> {
  await installPhoneMfaApi(page, mode);
  await page.goto('/');
  // The app normally receives this from /server/capabilities. Setting the same
  // parsed capability before submitting removes timing from this renderer-only
  // fixture while the route interception above still covers production fetches.
  await page.evaluate(async () => {
    const config = await import('/src/renderer/stores/ui/clientConfigStore.ts');
    config.useClientConfigStore.getState().setServerCapabilities({
      auth: {
        oauthProviders: [],
        phoneMfa: {
          enabled: true,
          routes: ['whatsapp', 'text'],
          consentVersion: '2026-12-14',
          consentRetentionDays: 30,
          termsUrl: 'https://example.invalid/terms',
          privacyUrl: 'https://example.invalid/privacy',
          recoverySupported: true,
        },
      },
      features: {},
    });
  });
  await page.getByText('Sign In to Existing Account', { exact: true }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByPlaceholder('you@example.com').fill('phone-mfa-e2e@example.test');
  await page.getByPlaceholder('Enter your password').fill('synthetic-password');
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page.getByRole('heading', { name: 'Two-Factor Authentication' })).toBeVisible();
}

test.describe('phone MFA settings (#390)', () => {
  test('renders normal Security settings with advertised routes, themes, zoom, reduced motion, and keyboard focus', async ({
    page,
  }) => {
    await openNormalSecuritySettings(page, 'accepted');
    await page.getByRole('button', { name: 'Set up phone verification' }).press('Enter');

    const send = page.getByRole('button', { name: 'Send code' });
    await expect(send).toBeDisabled();
    await expect(page.getByRole('radio', { name: 'WhatsApp' })).toBeVisible();
    await expect(
      page.getByRole('radio', { name: 'Text message (RCS when available)' })
    ).toBeVisible();
    await expect(
      page.getByText('These methods are optional and are less secure than an authenticator app')
    ).toBeVisible();

    await page.keyboard.press('Tab');
    await expect(page.getByLabel('Phone number')).toBeFocused();
    await page.getByLabel('Phone number').fill('+15555550123');
    await page.getByRole('radio', { name: 'Text message (RCS when available)' }).check();
    await page.getByRole('checkbox', { name: /verification codes by text message from/ }).check();
    await expect(send).toBeEnabled();

    for (const [theme, colorScheme] of [
      ['light', 'light'],
      ['dark', 'dark'],
      ['system-light', 'light'],
      ['system-dark', 'dark'],
    ] as const) {
      await page.emulateMedia({ colorScheme });
      await page.evaluate((value) => {
        const root = document.documentElement;
        if (value.startsWith('system')) root.removeAttribute('data-theme');
        else root.setAttribute('data-theme', value);
        document.body.style.zoom = '1.5';
        root.setAttribute('data-reduce-animations', 'true');
      }, theme);
      await expect(
        page.getByRole('heading', { name: 'Get verification codes on your phone' })
      ).toBeVisible();
    }
  });

  test('renders policy-aware enrollment only after an explicit action', async ({ page }) => {
    const writes = trackPhoneWrites(page);

    await openNormalSecuritySettings(page, 'policy-allowed');
    await expect(page.getByRole('button', { name: 'Set up phone verification' })).toBeVisible();
    expect(writes).toEqual([]);
  });

  test('keeps an enrolled phone removable when account policy denies enrollment', async ({
    page,
  }) => {
    const writes = trackPhoneWrites(page);

    await openNormalSecuritySettings(page, 'policy-denied');
    await expect(page.getByText(MASKED_DESTINATION)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Remove phone verification' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Change phone number' })).toHaveCount(0);
    await expect(page.getByText('Phone setup is unavailable right now.')).toBeVisible();
    expect(writes).toEqual([]);
  });

  test('retries a policy status read without sending a code', async ({ page }) => {
    const writes = trackPhoneWrites(page);

    const policy = await openNormalSecuritySettings(page, 'policy-status-retry');
    await expect(page.getByRole('button', { name: 'Retry phone status' })).toBeVisible();
    policy.unavailable = false;
    await page.getByRole('button', { name: 'Retry phone status' }).press('Enter');
    await expect(page.getByRole('button', { name: 'Set up phone verification' })).toBeVisible();
    expect(writes).toEqual([]);
  });

  test('stops a revoked policy before setup dispatch and restores keyboard focus', async ({
    page,
  }) => {
    const writes = trackPhoneWrites(page);
    const policy = await openNormalSecuritySettings(page, 'policy-allowed');
    await prepareEnrollment(page);
    policy.allowed = false;
    const submit = page.getByRole('button', { name: 'Send code' });
    await expect(submit).toBeEnabled();
    await submit.press('Enter');
    await expect(page.getByText('Phone setup is unavailable right now.')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Phone verification' })).toBeFocused();
    expect(writes).toEqual([]);
  });

  test('offers legacy SMS removal on a capable server with no verified phone', async ({ page }) => {
    await openNormalSecuritySettings(page, 'legacy-sms');
    await expect(page.getByRole('button', { name: 'Set up phone verification' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Disable SMS' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Remove phone verification' })).toHaveCount(0);
  });

  test('combined withdrawal refreshes the phone card while the authenticator stays active', async ({
    page,
  }) => {
    await openNormalSecuritySettings(page, 'withdraw');
    await expect(page.getByRole('button', { name: 'Change phone number' })).toBeVisible();
    await page.getByRole('button', { name: 'Disable email and phone' }).click();
    const dialog = page.getByRole('dialog').filter({ hasText: 'also withdraws consent' }).last();
    await dialog
      .getByRole('textbox', { name: 'Password', exact: true })
      .fill('synthetic-password', { timeout: 5000 });
    const refresh = page.waitForResponse(
      (r) => new URL(r.url()).pathname === '/api/v1/mfa/phone' && r.request().method() === 'GET',
      { timeout: 5000 }
    );
    await dialog.getByRole('button', { name: 'Disable email and phone' }).click();
    expect((await refresh).ok()).toBe(true);
    await expect(page.getByRole('button', { name: 'Set up phone verification' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Change phone number' })).toHaveCount(0);
    await expect(page.getByText(MASKED_DESTINATION)).toHaveCount(0);
  });

  test('requires explicit Send code, focuses paired proof, and preserves a 429 retry cooldown', async ({
    page,
  }) => {
    await openNormalSecuritySettings(page, 'rate-limited');
    await beginEnrollment(page);
    await expect(page.getByLabel('Phone verification code')).toBeFocused();
    await expect(page.getByLabel('Email verification code')).toBeVisible();
    await expect(page.getByRole('timer')).toContainText('request another code');
    await expect(page.getByRole('button', { name: 'Didn’t receive a code?' })).toHaveCount(0);

    await page.waitForTimeout(120);
    await page.getByRole('button', { name: 'Didn’t receive a code?' }).click();
    await page.getByRole('radio', { name: 'Text message (RCS when available)' }).check();
    await page.getByRole('checkbox', { name: /verification codes by text message from/ }).check();
    await page.getByRole('button', { name: 'Send code' }).click();
    await expect(page.getByText('Please wait before requesting another code.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Didn’t receive a code?' })).toHaveCount(0);
  });

  test('Login uses a single challenge-scoped Text route only after explicit Send code, then submits the phone code', async ({
    page,
  }) => {
    await openLoginPhoneChallenge(page, 'login-single');
    await expect(page.getByText(MASKED_DESTINATION)).toBeVisible();
    await expect(
      page.getByRole('radio', { name: 'Text message (RCS when available)' })
    ).toBeVisible();
    await expect(page.getByRole('radio', { name: 'WhatsApp' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Send code' })).toBeDisabled();

    await page.getByRole('radio', { name: 'Text message (RCS when available)' }).check();
    const send = page.getByRole('button', { name: 'Send code' });
    await expect(send).toBeEnabled();
    const delivery = page.waitForRequest((request) =>
      request.url().endsWith('/api/v1/auth/mfa/phone/send')
    );
    await send.click();
    await expect((await delivery).postDataJSON()).toEqual({
      mfa_challenge_token: 'phone-login-challenge-390',
      route: 'text',
    });
    await expect(page.getByLabel('Digit 1')).toBeFocused();

    const verify = page.waitForRequest((request) =>
      request.url().endsWith('/api/v1/auth/mfa/verify')
    );
    await page.keyboard.type('123456');
    await expect((await verify).postDataJSON()).toMatchObject({
      mfa_challenge_token: 'phone-login-challenge-390',
      method: 'sms',
      code: '123456',
    });
  });

  test('Login makes a mixed email and phone challenge choose a method before phone delivery', async ({
    page,
  }) => {
    await openLoginPhoneChallenge(page, 'login-mixed');
    await expect(page.getByRole('button', { name: /Phone Code/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /Email Code/ })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Send code' })).toHaveCount(0);

    await page.getByRole('button', { name: /Phone Code/ }).click();
    await expect(page.getByText(MASKED_DESTINATION)).toBeVisible();
    await expect(
      page.getByRole('radio', { name: 'Text message (RCS when available)' })
    ).toBeVisible();
    await expect(page.getByRole('radio', { name: 'WhatsApp' })).toHaveCount(0);
  });

  test('keeps a structured provider outage as an in-memory verification state without exposing raw details', async ({
    page,
  }) => {
    await openNormalSecuritySettings(page, 'partial-outage');
    await beginEnrollment(page);
    await expect(
      page.getByText('The phone code was requested, but we could not confirm email-code delivery.')
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Verify phone' })).toBeDisabled();
    await expect(page.locator('body')).not.toContainText(ENROLLMENT_ID);
  });
});
