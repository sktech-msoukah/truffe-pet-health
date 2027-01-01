// Health summary PDF with mocked network [US-059] [FR-177] [FR-178] [FR-180] [NFR-022] [NFR-024] (011 T028): form
// defaults, the request body, download, stubbed Web Share (supported, cancelled, unsupported), error states, owner
// fields, keyboard-only use, FR and EN, 320 px reflow and axe. The PDF itself is a stub: its content is tested in unit
// tests of the renderer.
import type { Page } from '@playwright/test';
import { tr } from './fixtures/catalogue.ts';
import { expect, test, type Lang } from './fixtures/mock-cognito.ts';
import { signInWithPets } from './fixtures/pets-api.ts';
import { installReportsApi, type ReportsApi } from './fixtures/reports-api.ts';
import { expectNoAxeViolations, expectNoHorizontalScroll } from './fixtures/screens.ts';

async function checkPage(page: Page): Promise<void> {
  await expectNoHorizontalScroll(page);
  await expectNoAxeViolations(page, { pageStaysInUse: true });
}

/** Signs in with one pet and (re)installs the summary mock after the pets overlay (a later route runs first). */
async function setup(
  page: Page,
  backend: Parameters<typeof signInWithPets>[1],
  lang: Lang,
): Promise<{ reports: ReportsApi; url: string }> {
  const { pets } = await signInWithPets(page, backend, lang);
  const pet = pets.addPet({ name: 'Rex', species: 'dog' });
  const reports = await installReportsApi(page);
  return { reports, url: `/app/pets/${pet.petId}/summary` };
}

/** Stubs the Web Share API before any page script runs. */
async function stubShare(
  page: Page,
  mode: 'ok' | 'abort' | 'error' | 'unsupported',
): Promise<void> {
  await page.addInitScript((m) => {
    const w = window as unknown as { __shared: unknown[] };
    w.__shared = [];
    if (m === 'unsupported') {
      Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
      Object.defineProperty(navigator, 'canShare', { value: undefined, configurable: true });
      return;
    }
    Object.defineProperty(navigator, 'canShare', {
      value: (data: { files?: File[] }) => Array.isArray(data.files) && data.files.length > 0,
      configurable: true,
    });
    Object.defineProperty(navigator, 'share', {
      value: (data: { files?: File[]; title?: string }) => {
        w.__shared.push({
          names: (data.files ?? []).map((f) => f.name),
          types: (data.files ?? []).map((f) => f.type),
          title: data.title,
        });
        if (m === 'abort') return Promise.reject(new DOMException('cancelled', 'AbortError'));
        if (m === 'error') return Promise.reject(new DOMException('boom', 'NotAllowedError'));
        return Promise.resolve();
      },
      configurable: true,
    });
  }, mode);
}

for (const lang of ['en', 'fr'] as const satisfies readonly Lang[]) {
  const s = (key: string, p?: Record<string, string | number>): string =>
    tr(lang, 'reports', key, p);

  test.describe(`[US-059] [FR-177] health summary (${lang})`, () => {
    test(`the form starts with every section ticked, a 12-month period and the account language`, async ({
      page,
      backend,
    }) => {
      const { url } = await setup(page, backend, lang);
      await page.goto(url);
      await expect(page.getByRole('heading', { level: 1, name: s('form.title') })).toBeVisible();
      for (const section of [
        'identification',
        'conditions',
        'courses',
        'vaccinations',
        'antiparasitics',
        'visits',
        'contacts',
      ]) {
        await expect(page.getByRole('checkbox', { name: s(`sections.${section}`) })).toBeChecked();
      }
      await expect(page.getByRole('combobox', { name: s('form.periodLabel') })).toHaveValue('12');
      await expect(
        page.getByRole('radio', { name: tr('en', 'reports', 'form.languageEn') }),
      ).toBeChecked({
        checked: lang === 'en',
      });
      await expect(
        page.getByRole('radio', { name: tr('fr', 'reports', 'form.languageFr') }),
      ).toBeChecked({
        checked: lang === 'fr',
      });
      await expect(
        page.getByRole('textbox', { name: s('form.ownerName'), exact: true }),
      ).toHaveCount(0);
      await checkPage(page);
    });

    test(`generate sends the chosen options and offers the download with the CL-09 file name`, async ({
      page,
      backend,
    }) => {
      const { reports, url } = await setup(page, backend, lang);
      await page.goto(url);
      await page.getByRole('checkbox', { name: s('sections.contacts') }).uncheck();
      await page.getByRole('combobox', { name: s('form.periodLabel') }).selectOption('6');
      await page.getByRole('radio', { name: tr('en', 'reports', 'form.languageEn') }).check();
      await page.getByRole('button', { name: s('form.submit') }).click();
      await expect(page.getByRole('heading', { level: 2, name: s('result.title') })).toBeFocused();
      expect(reports.requests).toHaveLength(1);
      expect(reports.requests[0]).toMatchObject({
        language: 'en',
        visitsPeriodMonths: 6,
        sections: [
          'identification',
          'conditions',
          'courses',
          'vaccinations',
          'antiparasitics',
          'visits',
        ],
      });
      expect(reports.requests[0]).not.toHaveProperty('owner');
      const link = page.getByRole('link', { name: s('result.download') });
      await expect(link).toHaveAttribute('download', /^truffe-rex-\d{4}-\d{2}-\d{2}\.pdf$/);
      const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
      expect(download.suggestedFilename()).toMatch(/^truffe-rex-\d{4}-\d{2}-\d{2}\.pdf$/);
      await expect(
        page.getByRole('status').filter({ hasText: s('result.downloaded') }),
      ).toBeVisible();
      await checkPage(page);
    });

    test(`the visits period is hidden without the visits section and omitted from the request`, async ({
      page,
      backend,
    }) => {
      const { reports, url } = await setup(page, backend, lang);
      await page.goto(url);
      await page.getByRole('checkbox', { name: s('sections.visits') }).uncheck();
      await expect(page.getByRole('combobox', { name: s('form.periodLabel') })).toHaveCount(0);
      await page.getByRole('button', { name: s('form.submit') }).click();
      await expect(page.getByRole('heading', { level: 2, name: s('result.title') })).toBeVisible();
      expect(reports.requests[0]).not.toHaveProperty('visitsPeriodMonths');
    });

    test(`no section ticked disables Generate and says why; select all restores it`, async ({
      page,
      backend,
    }) => {
      const { reports, url } = await setup(page, backend, lang);
      await page.goto(url);
      await page.getByRole('button', { name: s('form.clearAll') }).click();
      await expect(
        page.getByRole('alert').filter({ hasText: s('form.sectionsRequired') }),
      ).toBeVisible();
      await expect(page.getByRole('button', { name: s('form.submit') })).toBeDisabled();
      await checkPage(page);
      await page.getByRole('button', { name: s('form.selectAll') }).click();
      await expect(page.getByRole('button', { name: s('form.submit') })).toBeEnabled();
      expect(reports.requests).toHaveLength(0);
    });

    test(`owner name and phone are required when ticked, then sent for this PDF only`, async ({
      page,
      backend,
    }) => {
      const { reports, url } = await setup(page, backend, lang);
      await page.goto(url);
      await page.getByRole('checkbox', { name: s('form.ownerCheckbox') }).check();
      await page.getByRole('button', { name: s('form.submit') }).click();
      await expect(page.getByText(s('form.ownerNameRequired')).first()).toBeVisible();
      await expect(page.getByText(s('form.ownerPhoneRequired')).first()).toBeVisible();
      expect(reports.requests).toHaveLength(0);
      await checkPage(page);
      await page
        .getByRole('textbox', { name: s('form.ownerName'), exact: true })
        .fill('Ada Martin');
      await page
        .getByRole('textbox', { name: s('form.ownerPhone'), exact: true })
        .fill('+32 470 12 34 56');
      await page.getByRole('button', { name: s('form.submit') }).click();
      await expect(page.getByRole('heading', { level: 2, name: s('result.title') })).toBeVisible();
      expect(reports.requests[0]).toMatchObject({
        owner: { name: 'Ada Martin', phone: '+32 470 12 34 56' },
      });
    });

    test(`Share is offered when the browser can share files, and shares the PDF`, async ({
      page,
      backend,
    }) => {
      await stubShare(page, 'ok');
      const { url } = await setup(page, backend, lang);
      await page.goto(url);
      await page.getByRole('button', { name: s('form.submit') }).click();
      await page.getByRole('button', { name: s('result.share') }).click();
      await expect(page.getByRole('status').filter({ hasText: s('result.shared') })).toBeVisible();
      const shared = await page.evaluate(
        () => (window as unknown as { __shared: unknown[] }).__shared,
      );
      expect(shared).toHaveLength(1);
      expect(shared[0]).toMatchObject({ types: ['application/pdf'] });
      expect((shared[0] as { names: string[] }).names[0]).toMatch(/^truffe-rex-.*\.pdf$/);
    });

    test(`a dismissed share sheet is silent and a failed share points to the download`, async ({
      page,
      backend,
    }) => {
      await stubShare(page, 'abort');
      const { url } = await setup(page, backend, lang);
      await page.goto(url);
      await page.getByRole('button', { name: s('form.submit') }).click();
      await page.getByRole('button', { name: s('result.share') }).click();
      await expect(page.getByRole('button', { name: s('result.share') })).toBeEnabled();
      await expect(page.getByText(s('result.shared'))).toHaveCount(0);
      await expect(page.getByText(s('result.shareFailed'))).toHaveCount(0);
    });

    test(`a share that fails says so and keeps Download available`, async ({ page, backend }) => {
      await stubShare(page, 'error');
      const { url } = await setup(page, backend, lang);
      await page.goto(url);
      await page.getByRole('button', { name: s('form.submit') }).click();
      await page.getByRole('button', { name: s('result.share') }).click();
      await expect(page.getByText(s('result.shareFailed'))).toBeVisible();
      await expect(page.getByRole('link', { name: s('result.download') })).toBeVisible();
    });

    test(`without the Web Share API there is no Share button`, async ({ page, backend }) => {
      await stubShare(page, 'unsupported');
      const { url } = await setup(page, backend, lang);
      await page.goto(url);
      await page.getByRole('button', { name: s('form.submit') }).click();
      await expect(page.getByRole('link', { name: s('result.download') })).toBeVisible();
      await expect(page.getByRole('button', { name: s('result.share') })).toHaveCount(0);
    });

    test(`"create another" returns to the options and focuses the first control`, async ({
      page,
      backend,
    }) => {
      const { url } = await setup(page, backend, lang);
      await page.goto(url);
      await page.getByRole('button', { name: s('form.submit') }).click();
      await page.getByRole('button', { name: s('result.another') }).click();
      await expect(page.getByRole('heading', { level: 2, name: s('result.title') })).toHaveCount(0);
      await expect(page.getByRole('button', { name: s('form.clearAll') })).toBeFocused();
    });

    test(`the generation limit shows the wait time`, async ({ page, backend }) => {
      const { reports, url } = await setup(page, backend, lang);
      reports.failWith = {
        status: 429,
        code: 'RATE_LIMITED',
        message: 'errors.rateLimited',
        headers: { 'retry-after': '600' },
      };
      await page.goto(url);
      await page.getByRole('button', { name: s('form.submit') }).click();
      await expect(
        page.getByText(lang === 'en' ? /Try again in 10 minutes/ : /dans 10 minutes/),
      ).toBeVisible();
      await checkPage(page);
    });

    test(`a too large document and an unavailable service show their own text`, async ({
      page,
      backend,
    }) => {
      const { reports, url } = await setup(page, backend, lang);
      await page.goto(url);
      let tooLarge = true;
      await page.route(/\/v1\/pets\/[^/]+\/summary$/, (route) => {
        if (route.request().method() !== 'POST' || !tooLarge) return route.fallback();
        return route.fulfill({
          status: 503,
          headers: {
            'access-control-allow-origin': route.request().headers().origin ?? '*',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            code: 'SERVICE_UNAVAILABLE',
            message: 'errors.unavailable',
            details: { reason: 'summary_too_large' },
          }),
        });
      });
      await page.getByRole('button', { name: s('form.submit') }).click();
      await expect(page.getByText(s('result.tooLarge'))).toBeVisible();
      tooLarge = false;
      reports.failWith = { status: 503, code: 'SERVICE_UNAVAILABLE' };
      await page.getByRole('button', { name: s('form.submit') }).click();
      await expect(page.getByText(s('result.unavailable'))).toBeVisible();
      reports.failWith = null;
      await page.getByRole('button', { name: s('result.retry') }).click();
      await expect(page.getByRole('heading', { level: 2, name: s('result.title') })).toBeVisible();
    });

    test(`keyboard only: tab to Generate, press Enter, reach Download`, async ({
      page,
      backend,
      browserName,
    }) => {
      const { url } = await setup(page, backend, lang);
      await page.goto(url);
      const submit = page.getByRole('button', { name: s('form.submit') });
      for (let i = 0; i < 40; i += 1) {
        if (await submit.evaluate((el) => el === document.activeElement)) break;
        await page.keyboard.press('Tab');
      }
      await expect(submit).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('heading', { level: 2, name: s('result.title') })).toBeFocused();
      const download = page.getByRole('link', { name: s('result.download') });
      if (browserName !== 'webkit') {
        await page.keyboard.press('Tab');
        await expect(download).toBeFocused();
        return;
      }
      // WebKit (Safari) leaves links out of the Tab order unless a system option is set, and Playwright cannot
      // toggle it (same as shell.a11y.spec.ts). Check instead that Download is the next tab stop in DOM order
      // after the focused heading, that it takes focus, and that Enter activates it.
      const nextStop = await page.evaluate(() => {
        const sel =
          'a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]';
        const all = Array.from(document.querySelectorAll<HTMLElement>(sel)).filter(
          (el) => el.tabIndex >= 0 && el.getClientRects().length > 0,
        );
        const from = document.activeElement;
        const next = all.find(
          (el) => from && from.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING,
        );
        return next?.textContent?.trim() ?? null;
      });
      expect(nextStop).toBe(s('result.download'));
      await download.focus();
      await expect(download).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page.getByText(s('result.downloaded'))).toBeVisible();
    });
  });
}
