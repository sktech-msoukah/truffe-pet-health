// Shell accessibility, keyboard and routing [PLT-03] [PFR-020] [NFR-024] [PFR-026] [SC-008]:
// 0 axe violations (WCAG 2.1 A/AA) on every route, in FR and EN, at 1280 px (three
// engines) and 320 px; keyboard-only navigation; language switch; deep link served.
import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { expect, signInViaUi, test, type MockBackend } from './fixtures/mock-cognito.ts';
import {
  PLAIN_HTTP_EXCLUDED_DIRECTIVE,
  PREVIEW_CSP,
  PRODUCTION_PREVIEW_CSP,
} from './support/preview-csp.ts';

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

/** Collects CSP violations (DOM events and console errors) of the page, for every route. */
interface CspWatch {
  readonly violations: string[];
}

async function watchCsp(page: Page): Promise<CspWatch> {
  const violations: string[] = [];
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      console.error(
        `securitypolicyviolation: ${event.violatedDirective} blocked ${event.blockedURI} at ${event.sourceFile}:${event.lineNumber} ${event.sample}`,
      );
    });
  });
  page.on('console', (message) => {
    const text = message.text();
    if (
      message.type() === 'error' &&
      /content security policy|securitypolicyviolation/i.test(text)
    ) {
      violations.push(text);
    }
  });
  return { violations };
}

/** Opens a path with the stored language choice applied before the app boots. */
async function open(page: Page, backend: MockBackend, path: string, lang: Lang): Promise<void> {
  await page.addInitScript(
    ([key, value]) => {
      window.localStorage.setItem(key, value);
    },
    [LANG_STORAGE_KEY, lang] as const,
  );
  // /app/** is behind RequireAuth since feature 001: sign in with the Cognito mock first.
  if (path === '/app' || path.startsWith('/app/')) {
    backend.addUser({ email: 'ada@example.com', language: lang });
    await signInViaUi(page, 'ada@example.com');
  }
  const response = await page.goto(path);
  expect(response?.status()).toBe(200);
  await expect(page.locator('main h1')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', lang);
}

/** Below 48rem the navigation is collapsed behind the "Menu" button (001): open it. */
async function openNavigation(page: Page): Promise<void> {
  const toggle = page.getByRole('button', { name: 'Menu', exact: true });
  if (await toggle.isVisible()) {
    await toggle.click();
  }
}

async function expectNoAxeViolations(page: Page): Promise<void> {
  // Entrance animations (opacity) skew the colour-contrast computation: wait until they end.
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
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
      backend,
    }) => {
      const csp = await watchCsp(page);
      await open(page, backend, route.path, lang);
      await expectNoAxeViolations(page);
      // NFR-009: the shell runs under the CSP it ships (no violation, no console CSP error).
      expect(csp.violations).toEqual([]);
    });
  }
}

test('[NFR-009] the e2e server sends the strict CSP of the CloudFront headers policy', async ({
  page,
}) => {
  const response = await page.goto('/');
  const header = response?.headers()['content-security-policy'] ?? '';
  // The served header is exactly the preview CSP.
  expect(header).toBe(PREVIEW_CSP);
  // The preview CSP is the production CSP minus exactly one directive (plain-HTTP preview).
  const productionDirectives = PRODUCTION_PREVIEW_CSP.split('; ');
  expect(productionDirectives.filter((d) => d === PLAIN_HTTP_EXCLUDED_DIRECTIVE)).toHaveLength(1);
  expect(PREVIEW_CSP.split('; ')).toEqual(
    productionDirectives.filter((d) => d !== PLAIN_HTTP_EXCLUDED_DIRECTIVE),
  );
  // Production keeps upgrade-insecure-requests (HTTPS-only behind CloudFront).
  expect(PRODUCTION_PREVIEW_CSP).toContain(PLAIN_HTTP_EXCLUDED_DIRECTIVE);
  expect(header).toContain("script-src 'self'");
  expect(header).not.toMatch(/unsafe-/);
});

test.describe('PLT-03 PFR-020 shell structure and routing', () => {
  test('PFR-020 deep link /app/dashboard is served with the shell landmarks', async ({
    page,
    backend,
  }) => {
    await open(page, backend, '/app/dashboard', 'en');
    await expect(page.getByRole('banner')).toBeVisible();
    await openNavigation(page);
    await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible();
    await expect(page.getByRole('main')).toBeVisible();
    await expect(page.getByRole('contentinfo')).toBeVisible();
    expect(new URL(page.url()).pathname).toBe('/app/dashboard');
  });

  for (const lang of LANGS) {
    test(`PFR-020 unknown path renders the 404 page inside the shell [${lang}]`, async ({
      page,
      backend,
    }) => {
      await open(page, backend, '/does-not-exist', lang);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(NOT_FOUND_TITLE[lang]);
      await expect(page.getByRole('main')).toBeVisible();
    });
  }
});

test.describe('[NFR-024] PFR-020 keyboard-only flow', () => {
  // Safari does not put links in the Tab order unless a system option is set.
  test.skip(({ browserName }) => browserName === 'webkit', 'WebKit Tab skips links by default');

  for (const lang of LANGS) {
    test(`PFR-020 skip link is the first tab stop and moves focus to main [${lang}]`, async ({
      page,
      backend,
    }) => {
      await open(page, backend, '/', lang);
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
    backend,
    viewport,
  }) => {
    test.skip((viewport?.width ?? 1280) < 768, 'the navigation is collapsed behind a menu button');
    await open(page, backend, '/', 'en');
    const expected = ['Skip to main content', 'Truffe', 'Home', 'My space', 'Administration'];
    for (const name of expected) {
      await page.keyboard.press('Tab');
      await expect(page.locator(':focus')).toHaveText(name);
    }
    // Signed out (001): the nav ends with "Sign in" and "Create account", then the language buttons.
    for (const name of ['Sign in', 'Create account']) {
      await page.keyboard.press('Tab');
      await expect(page.locator(':focus')).toHaveText(name);
    }
    await page.keyboard.press('Tab');
    await expect(page.locator(':focus')).toHaveAttribute('lang', /^(fr|en)$/);
  });

  test('PFR-020 keyboard navigation moves focus to the page heading', async ({ page, backend }) => {
    // "My space" is behind RequireAuth (001): sign in with the mock, then leave /app for the home.
    backend.addUser({ email: 'ada@example.com' });
    await signInViaUi(page, 'ada@example.com');
    await open(page, backend, '/', 'en');
    await openNavigation(page);
    await page.getByRole('navigation').getByRole('link', { name: 'My space' }).focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/app$/);
    await expect(page.locator('main h1')).toBeFocused();
  });

  test('PFR-020 language buttons switch the language with Enter and update html lang', async ({
    page,
    backend,
  }) => {
    await open(page, backend, '/', 'fr');
    const english = page.getByRole('group').locator('button[lang="en"]');
    await english.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(english).toHaveAttribute('aria-pressed', 'true');
    await openNavigation(page);
    await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible();
    await expectNoAxeViolations(page);
  });
});
