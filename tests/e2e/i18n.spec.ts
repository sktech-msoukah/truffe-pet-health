// Language selection [US-015] [FR-033] [FR-001]: the visitor language follows the browser
// (fr* → French, anything else → English); the account language prevails after sign-in.
import { STRONG_PASSWORD, expect, signInViaUi, test } from './fixtures/mock-cognito.ts';

const H1 = { fr: 'Bienvenue sur Truffe', en: 'Welcome to Truffe' } as const;

test.describe('browser fr-BE', () => {
  test.use({ locale: 'fr-BE' });
  test('[US-015] [FR-033] browser fr-BE shows the landing page in French', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
    await expect(page.getByRole('heading', { level: 1, name: H1.fr })).toBeVisible();
  });

  test('[US-015] [FR-033] [FR-001] sign-up from a fr-BE browser sends locale fr', async ({
    page,
    backend,
  }) => {
    await page.goto('/sign-up');
    await page.locator('#signup-email').fill('claire@example.com');
    await page.locator('#signup-password').fill(STRONG_PASSWORD);
    await page.locator('#signup-terms').check();
    await page.locator('#signup-privacy').check();
    await page.locator('#signup-age').check();
    await page.getByRole('button', { name: 'Créer mon compte' }).click();
    await expect(page).toHaveURL(/\/verify-email/);
    expect(backend.api('POST', '/v1/auth/sign-up')[0]?.body).toMatchObject({ locale: 'fr' });
  });
});

test.describe('browser de-DE', () => {
  test.use({ locale: 'de-DE' });
  test('[US-015] [FR-033] browser de-DE (unsupported) shows the landing page in English', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.getByRole('heading', { level: 1, name: H1.en })).toBeVisible();
  });
});

test.describe('browser fr-FR, account language', () => {
  test.use({ locale: 'fr-FR' });

  test('[US-015] [FR-033] account en + browser fr: the app is in English after sign-in', async ({
    page,
    backend,
  }) => {
    backend.addUser({ email: 'ada@example.com', language: 'en' });
    await page.goto('/sign-in');
    await expect(page.getByRole('heading', { level: 1, name: 'Se connecter' })).toBeVisible();
    await page.locator('#signin-email').fill('ada@example.com');
    await page.locator('#signin-password').fill(STRONG_PASSWORD);
    await page.locator('form button[type="submit"]').click();
    await expect(page).toHaveURL(/\/app$/);
    await expect(page.getByRole('heading', { level: 1, name: 'My space' })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  });

  test('[US-015] [FR-033] account fr + browser fr keeps French after sign-in', async ({
    page,
    backend,
  }) => {
    backend.addUser({ email: 'ada@example.com', language: 'fr' });
    await signInViaUi(page, 'ada@example.com');
    await expect(page.getByRole('heading', { level: 1, name: 'Mon espace' })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
  });
});

test.describe('browser en-US, account language', () => {
  test.use({ locale: 'en-US' });
  test('[US-015] [FR-033] account fr + browser en: the app is in French after sign-in', async ({
    page,
    backend,
  }) => {
    backend.addUser({ email: 'ada@example.com', language: 'fr' });
    await signInViaUi(page, 'ada@example.com');
    await expect(page.getByRole('heading', { level: 1, name: 'Mon espace' })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
  });
});
