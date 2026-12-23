// Acceptance gates [US-013] [US-014] [FR-029] [FR-031] [NFR-022]: a material Terms / Privacy version
// is accepted or declined (limited mode: only privacy settings, legal pages and sign-out), and the
// DISC-1 disclaimer is acknowledged at the first sign-in before any page of the app.
import { expect, test } from './fixtures/mock-cognito.ts';
import { expectNoAxeViolations, expectNoHorizontalScroll, signInAs } from './fixtures/screens.ts';

const MATERIAL_TERMS = [
  { docType: 'terms', seq: 2 },
  { docType: 'privacy', seq: 2 },
] as const;

test.describe('[US-013] [FR-029] material terms update', () => {
  test('[US-013] [FR-029] accepting records the versions and opens the app', async ({
    page,
    backend,
  }) => {
    const { api, user } = await signInAs(page, backend, {
      pendingAcceptances: MATERIAL_TERMS.map((p) => ({ ...p })),
    });
    await expect(
      page.getByRole('heading', { level: 1, name: 'Updates to our documents' }),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: /Read the Terms of Use/ })).toHaveAttribute(
      'href',
      '/legal/terms',
    );
    await expect(page.getByRole('link', { name: /Read the Privacy Policy/ })).toHaveAttribute(
      'href',
      '/legal/privacy',
    );
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    await expectNoHorizontalScroll(page);

    await page.getByRole('button', { name: 'I accept' }).click();
    await expect(page.getByRole('heading', { name: 'Updates to our documents' })).toHaveCount(0);
    await expect(page.locator('main h1')).toBeVisible();
    const post = api.calls.find((c) => c.method === 'POST' && c.path === '/v1/me/acceptances');
    expect(post?.body).toEqual({ items: MATERIAL_TERMS.map((p) => ({ ...p })) });
    expect(user.pendingAcceptances).toHaveLength(0);
  });

  test('[US-013] [FR-029] declining leaves a limited mode with privacy settings reachable', async ({
    page,
    backend,
  }) => {
    const { api } = await signInAs(page, backend, {
      pendingAcceptances: MATERIAL_TERMS.map((p) => ({ ...p })),
    });
    await page.getByRole('button', { name: 'Continue in limited mode' }).click();

    await expect(page.getByRole('heading', { level: 1, name: 'Limited mode' })).toBeVisible();
    await expect(page.getByText(/You can still export or delete your data/)).toBeVisible();
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    await expectNoHorizontalScroll(page);
    expect(api.calls.filter((c) => c.path === '/v1/me/acceptances')).toHaveLength(0);

    // Export and deletion stay available, under a warning banner.
    await page.getByRole('link', { name: 'Open privacy and data settings' }).click();
    await page.waitForURL('**/app/settings/privacy');
    await expect(page.getByRole('heading', { level: 1, name: 'Privacy and data' })).toBeVisible();
    await expect(page.getByText(/Limited mode: some actions are disabled/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Delete my account' })).toBeVisible();
    await expectNoAxeViolations(page, { pageStaysInUse: true });

    // The legal pages and the sign-out are not behind the gate.
    await page.getByRole('link', { name: /Read the Terms of Use/ }).click();
    await page.waitForURL('**/legal/terms');
    await expect(page.locator('article.legal-page h1')).toBeVisible();
  });

  test('[US-013] [FR-029] limited mode offers a way back to the documents', async ({
    page,
    backend,
  }) => {
    await signInAs(page, backend, { pendingAcceptances: MATERIAL_TERMS.map((p) => ({ ...p })) });
    await page.getByRole('button', { name: 'Continue in limited mode' }).click();
    await page.getByRole('button', { name: 'Review the documents' }).click();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Updates to our documents' }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'I accept' }).click();
    await expect(page.getByRole('heading', { name: 'Updates to our documents' })).toHaveCount(0);
  });
});

test.describe('[US-014] [FR-031] DISC-1 at the first sign-in', () => {
  test('[US-014] [FR-031] the disclaimer must be acknowledged before the app', async ({
    page,
    backend,
  }) => {
    const { api, user } = await signInAs(page, backend, {
      pendingAcceptances: [{ docType: 'disc1', seq: 1 }],
    });
    await expect(page.getByRole('heading', { level: 1, name: 'Before you start' })).toBeVisible();
    await expect(page.getByText(/Truffe does not provide veterinary advice/).first()).toBeVisible();
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    await expectNoHorizontalScroll(page);

    // No way around the gate by URL either.
    await page.goto('/app/settings/profile');
    await expect(page.getByRole('heading', { level: 1, name: 'Before you start' })).toBeVisible();
    await expect(page.getByLabel('Display name')).toHaveCount(0);

    await page.getByRole('button', { name: 'I understand' }).click();
    await expect(page.getByLabel('Display name')).toBeVisible();
    const post = api.calls.find((c) => c.method === 'POST' && c.path === '/v1/me/acceptances');
    expect(post?.body).toEqual({ items: [{ docType: 'disc1', seq: 1 }] });
    expect(user.pendingAcceptances).toHaveLength(0);
  });
});
