// Feedback from the app shell and "Report a problem" from the review with mocked network [US-072] [FR-211] [NFR-022]
// [NFR-024] (T031, CL-17, CL-18): the entry in the signed-in menu and footer, the dialog (category, counter,
// 2,500 characters refused with "The limit is 2,000 characters"), the thanks, rate-limit and offline, the keyboard-only
// path (focus enters the dialog, returns to the entry), and the report dialog of a review field (permission box off by
// default, body carries the import reference and `allowPage`, the review is not changed). FR and EN; axe.
import type { Page } from '@playwright/test';
import { tr } from './fixtures/catalogue.ts';
import { iid } from './fixtures/imports-api.ts';
import { IMPORT_N, setupReview } from './fixtures/imports-setup.ts';
import { signInWithHealth } from './fixtures/health-setup.ts';
import { installImportsApi } from './fixtures/imports-api.ts';
import { expect, test, type Lang } from './fixtures/mock-cognito.ts';
import { expectNoAxeViolations, expectNoHorizontalScroll } from './fixtures/screens.ts';
import { tabTo } from './fixtures/governance-setup.ts';

async function checkPage(page: Page): Promise<void> {
  await expectNoHorizontalScroll(page);
  await expectNoAxeViolations(page, { pageStaysInUse: true });
}

for (const lang of ['en', 'fr'] as const satisfies readonly Lang[]) {
  const t = (key: string, p?: Record<string, string | number>): string =>
    tr(lang, 'feedback', key, p);

  test.describe(`[US-072] [FR-211] feedback dialog (${lang})`, () => {
    test(`the entry is in the signed-in footer and menu; 2,500 characters are refused; a valid message is sent once with an idempotency key`, async ({
      page,
      backend,
    }) => {
      const session = await signInWithHealth(page, backend, lang);
      const gov = (await installImportsApi(page)).governance;
      await page.goto('/app');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      // Everybody who is signed in has the entry in the footer and in the navigation.
      // On a narrow screen the navigation is collapsed behind "Menu".
      const menu = page.getByRole('button', { name: 'Menu', exact: true });
      if (await menu.isVisible()) await menu.click();
      const entries = page.getByRole('button', { name: t('entry.label'), exact: true });
      await expect(entries).toHaveCount(2);
      await expect(
        page.locator('footer').getByRole('button', { name: t('entry.label') }),
      ).toBeVisible();

      await page
        .locator('footer')
        .getByRole('button', { name: t('entry.label') })
        .click();
      const dialog = page.getByRole('dialog', { name: t('dialog.title') });
      await expect(dialog).toBeVisible();
      await checkPage(page);

      // Nothing chosen: both errors are text.
      await dialog.getByRole('button', { name: t('dialog.submit') }).click();
      await expect(dialog.getByRole('alert')).toHaveCount(2);
      expect(gov.feedback).toEqual([]);

      // 2,500 characters: the limit message is shown and Send is disabled.
      await dialog.getByRole('radio').first().check({ force: true });
      await dialog.getByRole('textbox').fill('x'.repeat(2500));
      await expect(
        dialog.getByRole('alert').filter({ hasText: /2[\s\u202f\u00a0,.]?000/ }),
      ).toBeVisible();
      await expect(dialog.getByRole('button', { name: t('dialog.submit') })).toBeDisabled();
      expect(gov.feedback).toEqual([]);
      await checkPage(page);

      // A valid message goes out once.
      await dialog.getByRole('textbox').fill('The calendar should show the week number');
      await expect(dialog.getByRole('button', { name: t('dialog.submit') })).toBeEnabled();
      await dialog.getByRole('button', { name: t('dialog.submit') }).click();
      await expect(dialog.getByRole('status')).toBeVisible();
      expect(gov.feedback).toHaveLength(1);
      const call = gov.feedback[0]!;
      expect(call.body.text).toBe('The calendar should show the week number');
      expect(typeof call.body.category).toBe('string');
      expect(call.headers['idempotency-key']).toBeTruthy();
      expect(call.body).not.toHaveProperty('importRef');
      await checkPage(page);
      await dialog.getByRole('button', { name: t('thanks.close') }).click();
      await expect(dialog).toBeHidden();
      void session;
    });

    test(`a 429 shows the rate-limit text and keeps what was typed; offline disables the entry with its reason`, async ({
      page,
      backend,
    }) => {
      await signInWithHealth(page, backend, lang);
      const gov = (await installImportsApi(page)).governance;
      gov.onFeedback = () => ({
        status: 429,
        body: { code: 'RATE_LIMITED', message: 'errors.rateLimited' },
      });
      await page.goto('/app');
      await page
        .locator('footer')
        .getByRole('button', { name: t('entry.label') })
        .click();
      const dialog = page.getByRole('dialog', { name: t('dialog.title') });
      await dialog.getByRole('radio').first().check({ force: true });
      await dialog.getByRole('textbox').fill('Too many words');
      await dialog.getByRole('button', { name: t('dialog.submit') }).click();
      await expect(dialog.getByText(t('dialog.rateLimited'))).toBeVisible();
      await expect(dialog.getByRole('textbox')).toHaveValue('Too many words');
      await dialog.getByRole('button', { name: t('dialog.cancel') }).click();
      await expect(dialog).toBeHidden();

      await page.context().setOffline(true);
      const entry = page.locator('footer').getByRole('button', { name: t('entry.label') });
      await expect(entry).toHaveAttribute('aria-disabled', 'true');
      await expect(page.locator('footer').getByText(t('entry.offline'))).toBeVisible();
      await entry.click({ force: true });
      await expect(dialog).toBeHidden();
      await page.context().setOffline(false);
    });

    test(`keyboard only: Enter opens the dialog, Tab and arrows fill it, Enter sends, the focus returns to the entry`, async ({
      page,
      backend,
    }) => {
      await signInWithHealth(page, backend, lang);
      const gov = (await installImportsApi(page)).governance;
      await page.goto('/app');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      const entry = page.locator('footer').getByRole('button', { name: t('entry.label') });
      await tabTo(page, entry, 200);
      await page.keyboard.press('Enter');
      const dialog = page.getByRole('dialog', { name: t('dialog.title') });
      await expect(dialog).toBeVisible();
      // Radio group, then the text area, then Send.
      const firstRadio = dialog.getByRole('radio').first();
      await tabTo(page, firstRadio, 40);
      await page.keyboard.press('Space');
      await expect(firstRadio).toBeChecked();
      await page.keyboard.press('ArrowDown');
      await expect(dialog.getByRole('radio').nth(1)).toBeChecked();
      const text = dialog.getByRole('textbox');
      await tabTo(page, text, 40);
      await page.keyboard.type('Typed with the keyboard only');
      await tabTo(page, dialog.getByRole('button', { name: t('dialog.submit') }), 40);
      await page.keyboard.press('Enter');
      await expect(dialog.getByRole('status')).toBeVisible();
      // The thanks message has the focus on "Close"; Enter closes and the focus returns to the entry.
      await expect(dialog.getByRole('button', { name: t('thanks.close') })).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(dialog).toBeHidden();
      await expect(entry).toBeFocused();
      expect(gov.feedback).toHaveLength(1);
      expect(gov.feedback[0]?.body.text).toBe('Typed with the keyboard only');
      // Escape closes an open dialog too.
      await page.keyboard.press('Enter');
      await expect(dialog).toBeVisible();
      // The modal dialog keeps the focus out of the page behind it: it is in the dialog, or on the browser itself
      // (the document body) after the last control, never on the page underneath.
      for (let i = 0; i < 3; i += 1) {
        await page.keyboard.press('Tab');
        const inert = await dialog.evaluate((el) => {
          const active = document.activeElement;
          return active === document.body || active === null || el.contains(active);
        });
        expect(inert).toBe(true);
      }
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await expect(entry).toBeFocused();
    });
  });

  test.describe(`[US-072] [FR-211] report a problem from the review (${lang})`, () => {
    test(`the permission box is off by default; the report carries the import reference and allowPage; the review is unchanged`, async ({
      page,
      backend,
    }) => {
      const s = await setupReview(page, backend, lang);
      await page.goto(`/app/imports/${iid(IMPORT_N)}/review`);
      const card = page.getByRole('article', {
        name: /2025-03-01|01\/03\/2025|1 mars 2025|Mar 1, 2025/,
      });
      await expect(card.first()).toBeVisible();
      if ((page.viewportSize()?.width ?? 0) < 1024) {
        await page.getByRole('tab', { name: tr(lang, 'imports', 'review.tabProposals') }).click();
      }
      const open = async (): Promise<void> => {
        await card
          .first()
          .getByRole('button', { name: new RegExp(t('report.action')) })
          .first()
          .click();
      };
      await open();
      const dialog = page.getByRole('dialog', { name: t('report.title') });
      await expect(dialog).toBeVisible();
      const box = dialog.getByRole('checkbox');
      await expect(box).not.toBeChecked();
      await expect(dialog.getByText(t('report.allowPageHint'))).toBeVisible();
      await checkPage(page);

      // Empty description: refused with text, nothing sent.
      await dialog.getByRole('button', { name: t('report.submit') }).click();
      await expect(dialog.getByRole('alert')).toBeVisible();
      expect(s.imports.governance.feedback).toEqual([]);

      // Sent with the box off.
      await dialog.getByRole('textbox').fill('The batch number is wrong');
      await dialog.getByRole('button', { name: t('report.submit') }).click();
      await expect(dialog.getByRole('status')).toContainText(t('thanks.report'));
      expect(s.imports.governance.feedback).toHaveLength(1);
      const first = s.imports.governance.feedback[0]!;
      expect(first.body.category).toBe('extraction_problem');
      expect(first.body.importRef).toMatchObject({ importId: iid(IMPORT_N), allowPage: false });
      expect(typeof (first.body.importRef as { field: string }).field).toBe('string');
      expect(typeof (first.body.importRef as { proposalId: string }).proposalId).toBe('string');
      await dialog.getByRole('button', { name: t('thanks.close') }).click();
      await expect(dialog).toBeHidden();

      // A second report with the box ticked.
      await open();
      await expect(box).not.toBeChecked();
      await box.check();
      await dialog.getByRole('textbox').fill('Wrong again');
      await dialog.getByRole('button', { name: t('report.submit') }).click();
      await expect(dialog.getByRole('status')).toBeVisible();
      expect(s.imports.governance.feedback).toHaveLength(2);
      expect(s.imports.governance.feedback[1]?.body.importRef).toMatchObject({ allowPage: true });
      await dialog.getByRole('button', { name: t('thanks.close') }).click();

      // The review itself was not touched by the reports.
      expect(s.imports.writes.filter((w) => w.method !== 'GET')).toEqual([]);
    });
  });
}
