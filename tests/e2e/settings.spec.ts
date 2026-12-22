// Account settings with mocked network [US-008] [US-009] [FR-016] [FR-017] [FR-018] [FR-019] [NFR-022]:
// profile and notification preferences (save with If-Match, conflict with reload) and the
// two-step e-mail change. Axe (WCAG 2.1 A/AA) and the 320 px reflow check run on every screen.
import { VALID_CODE, WRONG_CODE, expect, test } from './fixtures/mock-cognito.ts';
import { expectNoAxeViolations, expectNoHorizontalScroll, signInAs } from './fixtures/screens.ts';

test.describe('[US-008] [FR-016] preferences', () => {
  test('[US-008] [FR-016] the hub links to every section', async ({ page, backend }) => {
    await signInAs(page, backend);
    await page.goto('/app/settings');
    await expect(page.getByRole('heading', { level: 1, name: 'Account settings' })).toBeVisible();
    const nav = page.getByRole('navigation', { name: 'Settings sections' });
    for (const name of ['Profile', 'Notifications', 'Security', 'Privacy and data']) {
      await expect(nav.getByRole('link', { name })).toBeVisible();
    }
    await expectNoAxeViolations(page);
    await expectNoHorizontalScroll(page);
  });

  test('[US-008] [FR-016] [FR-019] the profile is saved with If-Match', async ({
    page,
    backend,
  }) => {
    const { api } = await signInAs(page, backend);
    await page.goto('/app/settings/profile');
    await expect(page.getByRole('heading', { level: 1, name: 'Profile' })).toBeVisible();
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    await expectNoHorizontalScroll(page);

    await page.getByLabel('Display name').fill('Ada <b>Lovelace</b>');
    // User text is displayed as text, never as markup (FR-036).
    await expect(page.locator('.settings-preview')).toContainText('Ada <b>Lovelace</b>');
    await page.getByRole('button', { name: 'Save profile' }).click();
    await expect(page.getByText('Profile saved.')).toBeVisible();

    const put = api.calls.filter((c) => c.method === 'PUT' && c.path === '/v1/me/preferences');
    expect(put).toHaveLength(1);
    expect(put[0]?.headers['if-match']).toBe('"v3"');
    expect(put[0]?.body).toMatchObject({ displayName: 'Ada <b>Lovelace</b>', language: 'en' });
    expect(api.preferences.version).toBe(4);
  });

  test('[US-008] [FR-016] a stale version shows the conflict message and reload recovers', async ({
    page,
    backend,
  }) => {
    const { api } = await signInAs(page, backend);
    await page.goto('/app/settings/profile');
    await page.getByLabel('Display name').fill('Ada');
    api.conflictNext = true;
    await page.getByRole('button', { name: 'Save profile' }).click();

    const conflict = page.getByText(
      'Your preferences were changed elsewhere. Reload the page before saving.',
    );
    await expect(conflict).toBeVisible();
    await expect(page.getByText('Profile saved.')).toHaveCount(0);
    await expectNoAxeViolations(page, { pageStaysInUse: true });

    // Another device changed the name meanwhile: reload shows it, and saving then works.
    api.preferences.displayName = 'Ada (other device)';
    api.preferences.version = 5;
    await page.getByRole('button', { name: 'Reload' }).click();
    await expect(page.getByLabel('Display name')).toHaveValue('Ada (other device)');
    await expect(conflict).toHaveCount(0);
    await page.getByRole('button', { name: 'Save profile' }).click();
    await expect(page.getByText('Profile saved.')).toBeVisible();
    expect(api.preferences.version).toBe(6);
  });

  test('[US-008] [FR-017] notification preferences are saved', async ({ page, backend }) => {
    const { api } = await signInAs(page, backend);
    await page.goto('/app/settings/notifications');
    await expect(page.getByRole('heading', { level: 1, name: 'Notifications' })).toBeVisible();
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    await expectNoHorizontalScroll(page);

    const weekly = page.getByRole('switch', { name: 'Weekly summary' });
    await expect(weekly).toHaveAttribute('aria-checked', 'false');
    await weekly.click();
    await expect(weekly).toHaveAttribute('aria-checked', 'true');
    await page.getByRole('button', { name: 'Save notifications' }).click();
    await expect(page.getByText('Preferences saved.')).toBeVisible();
    expect(api.preferences.notify.weeklyDigest).toBe(true);
  });
});

test.describe('[US-009] [FR-018] change e-mail in two steps', () => {
  test('[US-009] [FR-018] request a code, then confirm with the code and the password', async ({
    page,
    backend,
  }) => {
    const { api, user } = await signInAs(page, backend);
    await page.goto('/app/settings/security');
    await expect(page.getByRole('heading', { level: 2, name: 'Email address' })).toBeVisible();
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    await expectNoHorizontalScroll(page);

    // Step 1: new address and password, neutral answer (no account enumeration).
    await page.getByLabel('New email address').fill('ada.new@example.com');
    await page.locator('#ec-password').fill(user.password);
    await page.getByRole('button', { name: 'Send code' }).click();
    await expect(
      page.getByText(
        'If this address can receive email, a code has been sent to it. It is valid for 24 hours.',
      ),
    ).toBeVisible();
    await expect(
      page.getByRole('heading', { level: 3, name: 'Confirm the new address' }),
    ).toBeVisible();
    await expectNoAxeViolations(page, { pageStaysInUse: true });

    // Step 2: a wrong code is refused, the right one changes the address.
    await page.locator('#ec-code').fill(WRONG_CODE);
    await page.locator('#ec-password').fill(user.password);
    await page.getByRole('button', { name: 'Confirm', exact: true }).click();
    await expect(page.getByText('Incorrect or expired code.').first()).toBeVisible();

    await page.locator('#ec-code').fill(VALID_CODE);
    await page.locator('#ec-password').fill(user.password);
    await page.getByRole('button', { name: 'Confirm', exact: true }).click();
    await expect(page.getByText('Your email address has been changed.')).toBeVisible();

    expect(api.calls.some((c) => c.path === '/v1/me/email-change' && c.method === 'POST')).toBe(
      true,
    );
    expect(api.calls.filter((c) => c.path === '/v1/me/email-change/verify')).toHaveLength(2);
    expect(user.email).toBe('ada.new@example.com');
  });

  test('[US-009] [FR-018] a wrong password is refused at step 1', async ({ page, backend }) => {
    await signInAs(page, backend);
    await page.goto('/app/settings/security');
    await page.getByLabel('New email address').fill('ada.new@example.com');
    await page.locator('#ec-password').fill('not-the-password');
    await page.getByRole('button', { name: 'Send code' }).click();
    await expect(page.getByText('Password incorrect.').first()).toBeVisible();
    await expect(
      page.getByRole('heading', { level: 3, name: 'Confirm the new address' }),
    ).toHaveCount(0);
  });
});
