// Public "Rules and sources" page with mocked network [US-055] [FR-168] [FR-170] [NFR-022] [NFR-023] [NFR-024] (T041,
// CL-15): signed out, in FR and EN (the request carries `lang`, no credentials), one section per rule with its legal
// basis, official links (external, labelled), last verification or "not verified yet", the stale warning, national notes,
// the upcoming version, "not published", error with retry, and the footer entry. Axe at 320 px and desktop.
import type { Page } from '@playwright/test';
import { tr } from './fixtures/catalogue.ts';
import { API_ORIGIN, expect, test, type Lang } from './fixtures/mock-cognito.ts';
import { OFFICIAL_URL, publicRules } from './fixtures/rules-setup.ts';
import { expectNoAxeViolations, expectNoHorizontalScroll, setLang } from './fixtures/screens.ts';

async function checkPage(page: Page): Promise<void> {
  await expectNoHorizontalScroll(page);
  await expectNoAxeViolations(page, { pageStaysInUse: true });
}

interface Seen {
  url: URL;
  authorization: string | undefined;
}

async function mockPublic(
  page: Page,
  answer: (lang: 'fr' | 'en') => { status: number; body: unknown },
): Promise<Seen[]> {
  const seen: Seen[] = [];
  const origin = API_ORIGIN.replace(/[.]/g, '[.]');
  await page.route(new RegExp(`^${origin}/v1/public/rules([?].*)?$`), (route) => {
    const request = route.request();
    if (request.method() !== 'GET') return route.fallback();
    const url = new URL(request.url());
    seen.push({ url, authorization: request.headers().authorization });
    const { status, body } = answer(url.searchParams.get('lang') === 'en' ? 'en' : 'fr');
    return route.fulfill({
      status,
      headers: {
        'access-control-allow-origin': request.headers().origin ?? '*',
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
  });
  return seen;
}

for (const lang of ['en', 'fr'] as const satisfies readonly Lang[]) {
  const r = (key: string, p?: Record<string, string | number>): string => tr(lang, 'rules', key, p);

  test.describe(`[US-055] [FR-168] public rules (${lang})`, () => {
    test(`signed out: the request carries the language and no credentials; the version, rules, sources and notes are shown`, async ({
      page,
      backend,
    }) => {
      void backend;
      await setLang(page, lang);
      const seen = await mockPublic(page, (l) => ({ status: 200, body: publicRules(l) }));
      await page.goto('/rules');
      await expect(page.getByRole('heading', { level: 1, name: r('public.title') })).toBeVisible();
      await expect(
        page.getByRole('heading', { level: 2, name: r('public.version', { version: '2026.1' }) }),
      ).toBeVisible();
      expect(seen[0]?.url.searchParams.get('lang')).toBe(lang);
      expect(seen[0]?.authorization).toBeUndefined();

      // One section per rule, in the language asked.
      const waiting = page
        .locator('section.rules-page__rule')
        .filter({ hasText: `(${lang})` })
        .first();
      await expect(waiting.getByRole('heading', { level: 3 })).toHaveText(
        `Waiting period (${lang})`,
      );
      await expect(
        waiting.getByRole('heading', { level: 4, name: r('public.parameters') }),
      ).toBeVisible();
      await expect(waiting.getByText(r('param.waitingDays'))).toBeVisible();
      await expect(waiting.getByText('21', { exact: true })).toBeVisible();
      await expect(waiting.getByText('Regulation (EU) 576/2013, Annex III')).toBeVisible();
      const link = waiting.getByRole('link', { name: /EUR-Lex 576\/2013/ });
      await expect(link).toHaveAttribute('href', OFFICIAL_URL);
      await expect(link).toHaveAttribute('target', '_blank');
      await expect(link).toHaveAttribute('rel', /noopener/);
      await expect(link).toContainText(r('public.externalSite'));
      await expect(waiting.locator('.rules-page__verified')).toContainText(/2026/);
      await expect(waiting.getByText(r('stale.warning'))).toHaveCount(0);

      // A rule never verified and stale says so in text.
      const echino = page
        .locator('section.rules-page__rule')
        .filter({ hasText: `Echinococcus (${lang})` });
      await expect(echino.getByText(r('public.neverVerified'))).toBeVisible();
      await expect(echino.getByText(r('stale.warning'))).toBeVisible();

      // National note: destination name, information-only sentence, official link.
      const notes = page.getByRole('region', { name: r('public.nationalNotes') });
      await expect(notes.getByText(r('public.nationalNotesInfo'))).toBeVisible();
      await expect(notes.getByText(`National note (${lang})`)).toBeVisible();
      await expect(notes.getByRole('link', { name: /Official guidance/ })).toHaveAttribute(
        'href',
        'https://www.gov.uk/guidance/example',
      );

      // Upcoming version.
      const upcoming = page.getByRole('region', { name: r('public.upcoming.title') });
      await expect(upcoming).toContainText('2027.1');
      await expect(upcoming).toContainText(/2027/);
      await expect(page.getByText(/Camille|Alex|publishedBy|updatedBy/)).toHaveCount(0);
      await checkPage(page);
    });

    test(`before the first publication the page says the rules are being verified`, async ({
      page,
      backend,
    }) => {
      void backend;
      await setLang(page, lang);
      await page.goto('/rules');
      await expect(page.getByRole('heading', { level: 1, name: r('public.title') })).toBeVisible();
      await expect(page.getByText(r('public.notPublished'))).toBeVisible();
      await expect(page.locator('section.rules-page__rule')).toHaveCount(0);
      await checkPage(page);
    });

    test(`an error shows a retry that loads the rules; no upcoming version means no such section`, async ({
      page,
      backend,
    }) => {
      void backend;
      await setLang(page, lang);
      let fail = true;
      await mockPublic(page, (l) =>
        fail
          ? {
              status: 503,
              body: { code: 'SERVICE_UNAVAILABLE', message: 'errors.serviceUnavailable' },
            }
          : { status: 200, body: publicRules(l, false) },
      );
      await page.goto('/rules');
      await expect(page.getByText(r('public.error'))).toBeVisible();
      await checkPage(page);
      fail = false;
      await page.getByRole('button', { name: r('public.retry') }).click();
      await expect(
        page.getByRole('heading', { level: 2, name: r('public.version', { version: '2026.1' }) }),
      ).toBeVisible();
      await expect(page.getByRole('region', { name: r('public.upcoming.title') })).toHaveCount(0);
    });

    test(`the footer entry opens the page; the keyboard reaches the official links`, async ({
      page,
      backend,
    }) => {
      void backend;
      await setLang(page, lang);
      await mockPublic(page, (l) => ({ status: 200, body: publicRules(l) }));
      await page.goto('/');
      await page
        .locator('footer')
        .getByRole('link', { name: r('public.title') })
        .click();
      await expect(page).toHaveURL(/\/rules$/);
      await expect(page.getByRole('heading', { level: 1, name: r('public.title') })).toBeVisible();
      const link = page.getByRole('link', { name: /EUR-Lex 576\/2013/ });
      await link.focus();
      await expect(link).toBeFocused();
    });
  });
}
