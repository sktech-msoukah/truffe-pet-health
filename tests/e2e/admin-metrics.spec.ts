// Back office metrics with mocked network [US-070] [FR-206] [NFR-022] [NFR-024] (011 T028): roles (support,
// rules editor, administrator see it; a non-staff account gets the 404 page), the three tables, missing values worded
// (never empty or 0), goals with a word and an icon, month change, error and retry. FR and EN; axe; 320 px reflow.
import type { Page } from '@playwright/test';
import { tr } from './fixtures/catalogue.ts';
import { staffWith } from './fixtures/governance-setup.ts';
import { expect, test, type Lang } from './fixtures/mock-cognito.ts';
import { expectNoAxeViolations, expectNoHorizontalScroll, signInAs } from './fixtures/screens.ts';

async function checkPage(page: Page): Promise<void> {
  await expectNoHorizontalScroll(page);
  await expectNoAxeViolations(page, { pageStaysInUse: true });
}

test.describe('[US-070] [FR-206] access', () => {
  for (const role of ['support', 'rules-editor', 'admin'] as const) {
    test(`[US-070] ${role} reads the metrics and the menu links to them`, async ({
      page,
      backend,
    }) => {
      await staffWith(page, backend, [role]);
      await page.goto('/admin/metrics');
      await expect(page.getByRole('heading', { level: 1, name: 'Metrics' })).toBeVisible();
      await expect(
        page.getByRole('navigation', { name: 'Administration', exact: true }).getByRole('link', {
          name: 'Metrics',
        }),
      ).toBeVisible();
    });
  }

  test('[US-070] a non-staff account sees the 404 page and no metrics call is made', async ({
    page,
    backend,
  }) => {
    const { api } = await signInAs(page, backend);
    await page.goto('/admin/metrics');
    await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
    expect(api.calls.filter((c) => c.path.startsWith('/v1/admin/'))).toHaveLength(0);
  });
});

for (const lang of ['en', 'fr'] as const satisfies readonly Lang[]) {
  const a = (key: string, p?: Record<string, string | number>): string => tr(lang, 'admin', key, p);

  test.describe(`[US-070] [FR-206] metrics page (${lang})`, () => {
    test(`shows the tables, the stock, the AI spend and the goals, and passes axe`, async ({
      page,
      backend,
    }) => {
      await staffWith(page, backend, ['support'], lang);
      await page.goto('/admin/metrics');
      await expect(page.getByRole('heading', { level: 1, name: a('metrics.title') })).toBeVisible();
      for (const key of ['activity', 'stock', 'imports', 'email', 'goals']) {
        await expect(
          page.getByRole('heading', { level: 2, name: a(`metrics.tables.${key}`), exact: true }),
        ).toBeVisible();
      }
      await expect(
        page.getByRole('heading', { level: 2, name: a('metrics.metrics.aiSpend') }),
      ).toBeVisible();
      const activity = page.getByRole('table', { name: a('metrics.tables.activityCaption') });
      await expect(
        activity.getByRole('row', { name: new RegExp(a('metrics.metrics.signups')) }),
      ).toBeVisible();
      await expect(
        page.getByRole('table', { name: a('metrics.tables.goalsCaption') }),
      ).toBeVisible();
      await checkPage(page);
    });

    test(`a value that is not available is worded, never an empty cell`, async ({
      page,
      backend,
    }) => {
      await staffWith(page, backend, ['admin'], lang);
      await page.goto('/admin/metrics');
      const email = page.getByRole('table', { name: a('metrics.tables.emailCaption') });
      await expect(email).toBeVisible();
      await expect(email.getByText(a('metrics.status.emailDisabled')).first()).toBeVisible();
      for (const cell of await page.getByRole('cell').all()) {
        await expect(cell).not.toHaveText('');
      }
    });

    test(`every goal has a status word (met, not met, not enough data) for G1 to G8`, async ({
      page,
      backend,
    }) => {
      await staffWith(page, backend, ['support'], lang);
      await page.goto('/admin/metrics');
      const goals = page.getByRole('table', { name: a('metrics.tables.goalsCaption') });
      await expect(goals.getByRole('row')).toHaveCount(9);
      for (const id of ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8']) {
        await expect(
          goals.getByRole('rowheader', { name: a(`metrics.goals.${id}`) }),
        ).toBeVisible();
      }
      await expect(goals.getByText(a('metrics.status.met'), { exact: true }).first()).toBeVisible();
      await expect(
        goals.getByText(a('metrics.status.notMet'), { exact: true }).first(),
      ).toBeVisible();
      await expect(
        goals.getByText(a('metrics.status.notEnoughData'), { exact: true }).first(),
      ).toBeVisible();
    });

    test(`choosing another month reloads the tables for that month`, async ({ page, backend }) => {
      await staffWith(page, backend, ['support'], lang);
      await page.goto('/admin/metrics');
      const select = page.getByRole('combobox', { name: a('metrics.month.label') });
      await expect(select).toBeVisible();
      const options = await select
        .locator('option')
        .evaluateAll((els) => els.map((o) => (o as HTMLOptionElement).value));
      expect(options.length).toBe(13);
      const wanted = options[3]!;
      const request = page.waitForRequest(
        (r) => r.url().includes('/v1/admin/metrics') && r.url().includes(`month=${wanted}`),
      );
      await select.selectOption(wanted);
      await request;
      await expect(page.getByRole('status').filter({ hasText: /\d/ })).toBeVisible();
      await checkPage(page);
    });

    test(`a failed load shows an error and Try again recovers`, async ({ page, backend }) => {
      await staffWith(page, backend, ['support'], lang);
      let fail = true;
      await page.route(/\/v1\/admin\/metrics(\?.*)?$/, (route) => {
        if (!fail || route.request().method() !== 'GET') return route.fallback();
        return route.fulfill({
          status: 500,
          headers: {
            'access-control-allow-origin': route.request().headers().origin ?? '*',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ code: 'INTERNAL', message: 'errors.unknown' }),
        });
      });
      await page.goto('/admin/metrics');
      await expect(page.getByText(a('metrics.month.error'))).toBeVisible();
      await checkPage(page);
      fail = false;
      await page.getByRole('button', { name: a('metrics.month.retry') }).click();
      await expect(
        page.getByRole('table', { name: a('metrics.tables.goalsCaption') }),
      ).toBeVisible();
    });
  });
}
