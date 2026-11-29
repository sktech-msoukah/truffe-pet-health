// Shell accessibility, keyboard and routing [PLT-03] [PFR-020] [NFR-024] [PFR-026] [SC-008]:
// 0 axe violations (WCAG 2.1 A/AA) on every route, in FR and EN, at 1280 px (three
// engines) and 320 px; keyboard-only navigation; language switch; deep link served.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const LANG_STORAGE_KEY = 'truffe.lang';
const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

type Lang = 'fr' | 'en';

const LANGS: readonly Lang[] = ['fr', 'en'];
const SKIP_LINK: Record<Lang, string> = {
  fr: 'Aller au contenu principal',
  en: 'Skip to main content',
};
const NOT_FOUND_TITLE: Record<Lang, string> = { fr: 'Page introuvable', en: 'Page not found' };

const ROUTES = [
  { name: 'home', path: '/' },
  { name: 'app placeholder', path: '/app' },
  { name: 'deep link /app/dashboard', path: '/app/dashboard' },
  { name: 'admin placeholder (lazy chunk)', path: '/admin' },
  { name: 'auth callback', path: '/auth/callback' },
  { name: '404', path: '/does-not-exist' },
] as const;

/** Opens a path with the stored language choice applied before the app boots. */
async function open(page: Page, path: string, lang: Lang): Promise<void> {
  await page.addInitScript(
    ([key, value]) => {
      window.localStorage.setItem(key, value);
    },
    [LANG_STORAGE_KEY, lang] as const,
  );
  const response = await page.goto(path);
  expect(response?.status()).toBe(200);
  await expect(page.locator('main h1')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', lang);
}

async function expectNoAxeViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  const summary = results.violations.map((violation) => ({
    id: violation.id,
    impact: violation.impact,
    nodes: violation.nodes.map((node) => node.target.join(' ')),
  }));
  expect(summary).toEqual([]);
}

for (const lang of LANGS) {
  for (const route of ROUTES) {
    test(`PFR-020 NFR-024 SC-008 axe: ${route.name} has 0 WCAG 2.1 A/AA violations [${lang}]`, async ({
      page,
    }) => {
      await open(page, route.path, lang);
      await expectNoAxeViolations(page);
    });
  }
}

test.describe('PLT-03 PFR-020 shell structure and routing', () => {
  test('PFR-020 deep link /app/dashboard is served with the shell landmarks', async ({ page }) => {
    await open(page, '/app/dashboard', 'en');
    await expect(page.getByRole('banner')).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible();
    await expect(page.getByRole('main')).toBeVisible();
    await expect(page.getByRole('contentinfo')).toBeVisible();
    expect(new URL(page.url()).pathname).toBe('/app/dashboard');
  });

  for (const lang of LANGS) {
    test(`PFR-020 unknown path renders the 404 page inside the shell [${lang}]`, async ({
      page,
    }) => {
      await open(page, '/does-not-exist', lang);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(NOT_FOUND_TITLE[lang]);
      await expect(page.getByRole('main')).toBeVisible();
    });
  }
});

test.describe('NFR-024 PFR-020 keyboard-only flow', () => {
  // Safari does not put links in the Tab order unless a system option is set.
  test.skip(({ browserName }) => browserName === 'webkit', 'WebKit Tab skips links by default');

  for (const lang of LANGS) {
    test(`PFR-020 skip link is the first tab stop and moves focus to main [${lang}]`, async ({
      page,
    }) => {
      await open(page, '/', lang);
      await page.keyboard.press('Tab');
      const skip = page.getByRole('link', { name: SKIP_LINK[lang] });
      await expect(skip).toBeFocused();
      await expect(skip).toBeInViewport();
      await page.keyboard.press('Enter');
      await expect(page.locator('main#main')).toBeFocused();
    });
  }

  test('PFR-020 tab order reaches the brand, the navigation links and the language buttons', async ({
    page,
  }) => {
    await open(page, '/', 'en');
    const expected = ['Skip to main content', 'Truffe', 'Home', 'My space', 'Administration'];
    for (const name of expected) {
      await page.keyboard.press('Tab');
      await expect(page.locator(':focus')).toHaveText(name);
    }
    await page.keyboard.press('Tab');
    await expect(page.locator(':focus')).toHaveAttribute('lang', /^(fr|en)$/);
  });

  test('PFR-020 keyboard navigation moves focus to the page heading', async ({ page }) => {
    await open(page, '/', 'en');
    await page.getByRole('navigation').getByRole('link', { name: 'My space' }).focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/app$/);
    await expect(page.locator('main h1')).toBeFocused();
  });

  test('PFR-020 language buttons switch the language with Enter and update html lang', async ({
    page,
  }) => {
    await open(page, '/', 'fr');
    const english = page.getByRole('group').locator('button[lang="en"]');
    await english.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(english).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible();
    await expectNoAxeViolations(page);
  });
});
