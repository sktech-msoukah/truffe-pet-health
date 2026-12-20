// Consent recovery [US-002] [US-015] [FR-003] [FR-006] [NFR-022] (CL-19): an account without its
// legal acceptances is routed to /consents, accepts, and lands on the page it asked for.
import AxeBuilder from '@axe-core/playwright';
import { installConsentsOverlay } from './fixtures/consents.ts';
import { expect, test } from './fixtures/mock-cognito.ts';

test('[FR-003] [US-002] [NFR-022] consents_missing routes to /consents, then continues to /app', async ({
  page,
  backend,
}) => {
  await page.addInitScript(() => window.localStorage.setItem('truffe.lang', 'en'));
  backend.addUser({ email: 'claire@example.com' });
  const consents = await installConsentsOverlay(page);

  await page.goto('/sign-in');
  await page.getByLabel(/^Email address/).fill('claire@example.com');
  await page.locator('#signin-password').fill('Truffe2026abc');
  await page.locator('form button[type="submit"]').click();

  await page.waitForURL('**/consents');
  await expect(page.getByRole('heading', { name: 'Finish setting up your account' })).toBeVisible();
  const axe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(axe.violations).toEqual([]);

  await page.getByRole('checkbox', { name: /Terms of Use/ }).check();
  await page.getByRole('checkbox', { name: /Privacy Policy/ }).check();
  await page.getByRole('checkbox', { name: /15 or older/ }).check();
  await page.getByRole('button', { name: 'Continue' }).click();

  await page.waitForURL('**/app');
  expect(consents.posts).toHaveLength(1);
  expect(consents.posts[0]).toMatchObject({
    acceptTerms: true,
    acceptPrivacy: true,
    ageConfirmed: true,
    locale: 'en',
  });
});
