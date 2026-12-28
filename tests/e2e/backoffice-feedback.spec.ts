// Back office feedback inbox with mocked network [US-072] [FR-212] [FR-211] [NFR-022] [NFR-024] (T031, CL-20 to CL-22,
// CL-27): support (list, filters, detail, permission state, "View page" with the zoom, refusal texts, "Mark as
// resolved" with confirmation), an administrator without the support role (no page view, can resolve), a rules editor
// (rule errors only, read only), feedback sent from the back office, plain-text rendering, and the keyboard-only
// resolve path. FR and EN; axe. Layout and reflow are in governance-visual.a11y.spec.ts.
import type { Page } from '@playwright/test';
import { tr } from './fixtures/catalogue.ts';
import { makePng } from './fixtures/pets-api.ts';
import {
  FID,
  FID2,
  FID3,
  STAFF_USER,
  feedbackItem,
  staffWith,
  tabTo,
} from './fixtures/governance-setup.ts';
import { installImportsApi } from './fixtures/imports-api.ts';
import { expect, test, type Lang } from './fixtures/mock-cognito.ts';
import { expectNoAxeViolations, expectNoHorizontalScroll } from './fixtures/screens.ts';

async function checkPage(page: Page): Promise<void> {
  await expectNoHorizontalScroll(page);
  await expectNoAxeViolations(page, { pageStaysInUse: true });
}

const detailUrl = (id: string): string => `/admin/feedback/${STAFF_USER.userId}/${id}`;

async function mockPage(page: Page, refusal?: string): Promise<void> {
  const png = makePng();
  await page.route(/^https:\/\/truffe-e2e-feedback[^/]*\.s3\.[^/]+\.amazonaws\.com\//, (route) =>
    route.fulfill({ status: 200, contentType: 'image/png', body: png }),
  );
  await page.route(/\/v1\/admin\/feedback\/[^/]+\/[^/]+\/page$/, (route) => {
    const headers = {
      'access-control-allow-origin': route.request().headers().origin ?? '*',
      'content-type': 'application/json',
    };
    if (refusal) {
      return route.fulfill({
        status: 404,
        headers,
        body: JSON.stringify({
          code: 'NOT_FOUND',
          message: 'errors.notFound',
          details: { reason: refusal },
        }),
      });
    }
    return route.fulfill({
      status: 200,
      headers,
      body: JSON.stringify({
        url: 'https://truffe-e2e-feedback.s3.eu-west-1.amazonaws.com/page-1.png?sig=a',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      }),
    });
  });
}

for (const lang of ['en', 'fr'] as const satisfies readonly Lang[]) {
  const f = (key: string, p?: Record<string, string | number>): string =>
    tr(lang, 'feedback', key, p);

  test.describe(`[US-072] [FR-212] feedback inbox (${lang})`, () => {
    test(`support: the list shows open reports, filters by category and status, and opens the detail`, async ({
      page,
      backend,
    }) => {
      const s = await staffWith(page, backend, ['support'], lang);
      s.api.feedback = [
        ...(s.api.feedback ?? []),
        feedbackItem('01JFFFFFFFFFFFFFFFFFFFFF04', {
          status: 'resolved',
          text: 'An old resolved report',
          pagePermission: { state: 'ended' },
        }),
      ];
      await page.goto('/admin');
      await page
        .getByRole('link', { name: tr(lang, 'admin', 'nav.feedback'), exact: true })
        .click();
      await expect(page.getByRole('heading', { level: 1, name: f('inbox.title') })).toBeVisible();
      await expect(page.getByRole('link', { name: /batch number was misread/ })).toBeVisible();
      await expect(page.getByRole('link', { name: /rabies booster interval/ })).toBeVisible();
      await expect(page.getByRole('link', { name: /old resolved report/ })).toHaveCount(0);
      await checkPage(page);

      await page
        .getByLabel(f('inbox.filters.category'), { exact: true })
        .selectOption('rule_error');
      await expect(page.getByRole('link', { name: /batch number was misread/ })).toHaveCount(0);
      await expect(page.getByRole('link', { name: /rabies booster interval/ })).toBeVisible();
      await page.getByLabel(f('inbox.filters.category'), { exact: true }).selectOption('');
      await page.getByLabel(f('inbox.filters.status'), { exact: true }).selectOption('resolved');
      await expect(page.getByRole('link', { name: /old resolved report/ })).toBeVisible();
      await page.getByLabel(f('inbox.filters.category'), { exact: true }).selectOption('idea');
      await expect(page.getByText(f('inbox.empty'))).toBeVisible();
      await page.getByLabel(f('inbox.filters.status'), { exact: true }).selectOption('open');
      await expect(page.getByRole('link', { name: /idea about the calendar/ })).toBeVisible();

      await page.getByRole('link', { name: /idea about the calendar/ }).click();
      await expect(page.getByRole('heading', { level: 1, name: f('detail.title') })).toBeVisible();
      await expect(page.getByText('An idea about the calendar')).toBeVisible();
      await expect(page.getByText(f('permission.none'))).toBeVisible();
      await expect(page.getByText(f('detail.noRef'))).toBeVisible();
      // No import reference: no page to view.
      await expect(page.getByRole('button', { name: f('page.view') })).toHaveCount(0);
    });

    test(`support: the detail shows the reference and the permission end date, and "View page" shows the page with zoom; the address is never in the URL or the DOM text`, async ({
      page,
      backend,
    }) => {
      await staffWith(page, backend, ['support'], lang);
      await mockPage(page);
      await page.goto(detailUrl(FID));
      await expect(page.getByText(/batch number was misread/)).toBeVisible();
      await expect(page.getByText('01JBBBBBBBBBBBBBBBBBBBBB01')).toBeVisible();
      await expect(page.getByText('01JCCCCCCCCCCCCCCCCCCCCC01')).toBeVisible();
      await expect(page.getByText(/2026/).filter({ hasText: /./ }).first()).toBeVisible();
      await checkPage(page);

      await page.getByRole('button', { name: f('page.view') }).click();
      const frame = page.getByRole('region', { name: f('page.alt') });
      await expect(frame.getByRole('img')).toBeVisible();
      await expect(page.getByText(f('page.notice'))).toBeVisible();
      await expect(page.getByText(/amazonaws/)).toHaveCount(0);
      expect(page.url()).not.toContain('amazonaws');
      await page.getByRole('button', { name: f('page.zoomIn') }).click();
      await expect(
        page.locator('.admin-fb__frame .ui-zoom--125, .admin-fb__frame .ui-zoom--150').first(),
      ).toBeVisible();
      await checkPage(page);
      await page.getByRole('button', { name: f('page.close') }).click();
      await expect(frame).toHaveCount(0);
    });

    for (const [reason, key] of [
      ['no_page_permission', 'noPagePermission'],
      ['page_permission_ended', 'pagePermissionEnded'],
      ['page_unavailable', 'pageUnavailable'],
    ] as const) {
      test(`support: the page refusal "${reason}" is explained in words`, async ({
        page,
        backend,
      }) => {
        await staffWith(page, backend, ['support'], lang);
        await mockPage(page, reason);
        await page.goto(detailUrl(FID));
        await page.getByRole('button', { name: f('page.view') }).click();
        await expect(page.getByText(tr(lang, 'errors', `reason.${key}`))).toBeVisible();
        await expect(page.getByRole('img')).toHaveCount(0);
        await checkPage(page);
      });
    }

    test(`support: "Mark as resolved" asks for confirmation; cancel changes nothing; confirm resolves and removes the page view`, async ({
      page,
      backend,
    }) => {
      const s = await staffWith(page, backend, ['support'], lang);
      await page.goto(detailUrl(FID));
      const resolve = page.getByRole('button', { name: f('resolve.action') });
      await resolve.click();
      const dialog = page.getByRole('dialog', { name: f('resolve.confirmTitle') });
      await expect(dialog).toBeVisible();
      await checkPage(page);
      await dialog.getByRole('button', { name: f('resolve.cancel') }).click();
      await expect(dialog).toBeHidden();
      expect(s.api.calls.filter((c) => c.path.endsWith('/resolve'))).toEqual([]);
      await resolve.click();
      await dialog.getByRole('button', { name: f('resolve.confirm') }).click();
      await expect(page.getByText(f('resolve.done'))).toBeVisible();
      const posts = s.api.calls.filter((c) => c.method === 'POST' && c.path.endsWith('/resolve'));
      expect(posts).toHaveLength(1);
      await expect(page.getByRole('button', { name: f('resolve.action') })).toHaveCount(0);
      await expect(page.getByRole('button', { name: f('page.view') })).toHaveCount(0);
      await expect(page.getByText(f('permission.ended'))).toBeVisible();
      // Back on the list the report is no longer open.
      await page.getByRole('link', { name: f('detail.back') }).click();
      await expect(page.getByRole('link', { name: /batch number was misread/ })).toHaveCount(0);
    });

    test(`text of a report is shown as plain text, never as markup`, async ({ page, backend }) => {
      const s = await staffWith(page, backend, ['support'], lang);
      s.api.feedback = [
        feedbackItem(FID, {
          text: '<img src=x onerror=alert(1)> and <b>bold</b>',
          importRef: undefined,
        }),
      ];
      let dialogs = 0;
      page.on('dialog', (d) => {
        dialogs += 1;
        void d.dismiss();
      });
      await page.goto(detailUrl(FID));
      await expect(page.getByText('<b>bold</b>')).toBeVisible();
      await expect(page.locator('.admin-fb__text img, .admin-fb__text b')).toHaveCount(0);
      expect(dialogs).toBe(0);
    });

    test(`an administrator without the support role sees the report and can resolve it, but has no "View page"`, async ({
      page,
      backend,
    }) => {
      await staffWith(page, backend, ['admin'], lang);
      await page.goto(detailUrl(FID));
      await expect(page.getByText(/batch number was misread/)).toBeVisible();
      await expect(page.getByRole('button', { name: f('resolve.action') })).toBeVisible();
      await expect(page.getByRole('button', { name: f('page.view') })).toHaveCount(0);
      await checkPage(page);
    });

    test(`a rules editor sees rule errors only, cannot resolve and cannot view a page`, async ({
      page,
      backend,
    }) => {
      await staffWith(page, backend, ['rules-editor'], lang);
      await page.goto('/admin/feedback');
      await expect(page.getByText(f('inbox.rulesEditorNotice'))).toBeVisible();
      await expect(page.getByRole('link', { name: /rabies booster interval/ })).toBeVisible();
      await expect(page.getByRole('link', { name: /batch number was misread/ })).toHaveCount(0);
      await expect(page.getByRole('link', { name: /idea about the calendar/ })).toHaveCount(0);
      await expect(page.getByLabel(f('inbox.filters.category'), { exact: true })).toHaveCount(0);
      await checkPage(page);
      await page.getByRole('link', { name: /rabies booster interval/ }).click();
      await expect(page.getByText(/rabies booster interval/).first()).toBeVisible();
      await expect(page.getByRole('button', { name: f('resolve.action') })).toHaveCount(0);
      await expect(page.getByRole('button', { name: f('page.view') })).toHaveCount(0);
      await expect(
        page.getByRole('link', { name: new RegExp(f('detail.reporterLink')) }),
      ).toHaveCount(0);
      void FID2;
      void FID3;
    });

    test(`feedback can be sent from the back office`, async ({ page, backend }) => {
      await staffWith(page, backend, ['support'], lang);
      const gov = (await installImportsApi(page)).governance;
      await page.goto('/admin');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await page
        .getByRole('button', { name: f('entry.label'), exact: true })
        .first()
        .click();
      const dialog = page.getByRole('dialog', { name: f('dialog.title') });
      await dialog.getByRole('radio').first().check({ force: true });
      await dialog.getByRole('textbox').fill('From the back office');
      await dialog.getByRole('button', { name: f('dialog.submit') }).click();
      await expect(dialog.getByRole('status')).toBeVisible();
      expect(gov.feedback).toHaveLength(1);
      expect(gov.feedback[0]?.body.text).toBe('From the back office');
    });

    test(`keyboard only: open a report, resolve it from the confirmation dialog with Enter, Escape cancels`, async ({
      page,
      backend,
    }) => {
      const s = await staffWith(page, backend, ['support'], lang);
      await page.goto(detailUrl(FID));
      const resolve = page.getByRole('button', { name: f('resolve.action') });
      await expect(resolve).toBeVisible();
      await tabTo(page, resolve, 80);
      await page.keyboard.press('Enter');
      const dialog = page.getByRole('dialog', { name: f('resolve.confirmTitle') });
      await expect(dialog).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await expect(resolve).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(dialog).toBeVisible();
      await tabTo(page, dialog.getByRole('button', { name: f('resolve.confirm') }), 6);
      await page.keyboard.press('Enter');
      await expect(page.getByText(f('resolve.done'))).toBeVisible();
      expect(
        s.api.calls.filter((c) => c.method === 'POST' && c.path.endsWith('/resolve')),
      ).toHaveLength(1);
    });
  });
}
