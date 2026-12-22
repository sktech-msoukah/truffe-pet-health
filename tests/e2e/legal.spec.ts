// Public legal pages [US-012] [FR-028] [FR-030] [NFR-021] [NFR-033] [NFR-022]: signed out, in French
// and in English, every document renders in the UI language with its version, the footer links to
// them from the home page, and axe and the 320 px reflow check pass.
import { expect, test } from './fixtures/mock-cognito.ts';
import { expectNoAxeViolations, expectNoHorizontalScroll, setLang } from './fixtures/screens.ts';

const SLUGS = ['terms', 'privacy', 'ai-disclaimer', 'legal-notice', 'accessibility'] as const;
const LANGS = ['fr', 'en'] as const;

const FOOTER_NAME = {
  fr: {
    terms: /Conditions d.utilisation/,
    privacy: /Confidentialit/,
    'ai-disclaimer': /Avertissement IA|intelligence artificielle|IA/,
    'legal-notice': /Mentions l.gales/,
    accessibility: /Accessibilit/,
  },
  en: {
    terms: /Terms of Use/,
    privacy: /Privacy/,
    'ai-disclaimer': /AI disclaimer/,
    'legal-notice': /Legal notice/,
    accessibility: /Accessibility/,
  },
} as const;

for (const lang of LANGS) {
  for (const slug of SLUGS) {
    test(`[US-012] [FR-028] [NFR-022] /legal/${slug} signed out [${lang}]`, async ({ page }) => {
      await setLang(page, lang);
      const response = await page.goto(`/legal/${slug}`);
      expect(response?.status()).toBe(200);
      const article = page.locator('article.legal-page');
      await expect(article.locator('h1')).toBeVisible();
      await expect(article.locator('h1')).not.toHaveText('');
      // The document is in the UI language, with its version and effective date.
      await expect(article).toHaveAttribute('lang', lang);
      await expect(page.locator('.legal-page__version')).toContainText(
        lang === 'en' ? /Version .+ · Effective from/ : /Version .+ · En vigueur depuis le/,
      );
      await expect(page.locator('html')).toHaveAttribute('lang', lang);
      await expectNoHorizontalScroll(page);
      await expectNoAxeViolations(page);
    });
  }

  test(`[US-012] [FR-028] [FR-031] the footer reaches every legal page from the home [${lang}]`, async ({
    page,
  }) => {
    await setLang(page, lang);
    await page.goto('/');
    const footerNav = page.locator('footer nav');
    await expect(page.locator('footer aside')).toBeVisible(); // DISC-1 text, on every page
    for (const slug of SLUGS) {
      await expect(footerNav.locator(`a[href="/legal/${slug}"]`)).toBeVisible();
    }
    await footerNav.getByRole('link', { name: FOOTER_NAME[lang].terms }).click();
    await page.waitForURL('**/legal/terms');
    await expect(page.locator('article.legal-page h1')).toBeVisible();
    await expectNoAxeViolations(page);
  });
}
