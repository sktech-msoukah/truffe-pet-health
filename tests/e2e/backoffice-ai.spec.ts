// Back office "AI configuration" with mocked network [US-067] [FR-196] [FR-197] [FR-198] [NFR-022] [NFR-024] (T031,
// CL-27): admin-only navigation and page, switching the active model (If-Match, reason, audit history row), a model
// that is not approved cannot be activated, out-of-bounds values and a missing reason are refused before any request,
// a conflict from another administrator shows the dialog and loads the current values, "nothing to save", and the
// keyboard-only path. FR and EN; axe. The spend gauge and layout are in governance-visual.a11y.spec.ts.
import type { Page } from '@playwright/test';
import { tr } from './fixtures/catalogue.ts';
import {
  NOVA,
  OTHER,
  STAFF_USER,
  aiConfigView,
  staffWith,
  tabTo,
} from './fixtures/governance-setup.ts';
import { expect, test, type Lang } from './fixtures/mock-cognito.ts';
import { expectNoAxeViolations, expectNoHorizontalScroll } from './fixtures/screens.ts';

async function checkPage(page: Page): Promise<void> {
  await expectNoHorizontalScroll(page);
  await expectNoAxeViolations(page, { pageStaysInUse: true });
}

for (const lang of ['en', 'fr'] as const satisfies readonly Lang[]) {
  const a = (key: string, p?: Record<string, string | number>): string =>
    tr(lang, 'admin', `aiConfig.${key}`, p);
  const radio = (page: Page, label: string) =>
    page.getByRole('radio', { name: a('models.activeLabel', { model: label }) });
  const putsOf = (s: Awaited<ReturnType<typeof staffWith>>) =>
    s.api.calls.filter((c) => c.method === 'PUT' && c.path === '/v1/admin/ai-config');

  test.describe(`[US-067] [FR-196] AI configuration (${lang})`, () => {
    test(`only an administrator has the page: support does not see the navigation item`, async ({
      page,
      backend,
    }) => {
      await staffWith(page, backend, ['support'], lang);
      await page.goto('/admin');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(
        page.getByRole('link', { name: tr(lang, 'admin', 'nav.aiConfig'), exact: true }),
      ).toHaveCount(0);
      await expect(
        page.getByRole('link', { name: tr(lang, 'admin', 'nav.feedback'), exact: true }),
      ).toBeVisible();
    });

    test(`an administrator reaches the page from the navigation; models, approval and history are shown`, async ({
      page,
      backend,
    }) => {
      await staffWith(page, backend, ['admin'], lang);
      await page.goto('/admin');
      await page
        .getByRole('link', { name: tr(lang, 'admin', 'nav.aiConfig'), exact: true })
        .click();
      await expect(page.getByRole('heading', { level: 1, name: a('title') })).toBeVisible();
      await expect(page.getByText('Nova 2 Lite').first()).toBeVisible();
      await expect(page.getByText(/BENCH-2026-11/)).toBeVisible();
      await expect(page.getByText(a('models.notApproved')).first()).toBeVisible();
      await expect(page.getByText('Raise the cap for the pilot month')).toBeVisible();
      await expect(radio(page, 'Nova 2 Lite')).toBeChecked();
      await checkPage(page);
    });

    test(`a model that is not approved cannot be activated; an approved one can, with a reason, If-Match, and a new history row`, async ({
      page,
      backend,
    }) => {
      const s = await staffWith(page, backend, ['admin'], lang);
      await page.goto('/admin/ai');
      await expect(radio(page, 'Unapproved model')).toBeDisabled();
      await expect(radio(page, 'Other approved model')).toBeEnabled();
      await radio(page, 'Other approved model').check();

      // No reason: refused with text, nothing is sent.
      await page.getByRole('button', { name: a('save') }).click();
      await expect(page.getByText(a('reason.required'))).toBeVisible();
      expect(putsOf(s)).toEqual([]);

      await page.getByLabel(a('reason.label')).fill('Switch after the benchmark of December');
      await page.getByRole('button', { name: a('save') }).click();
      await expect(page.getByText(a('saved'))).toBeVisible();
      const puts = putsOf(s);
      expect(puts).toHaveLength(1);
      expect(puts[0]?.headers['if-match']).toBe('"v3"');
      expect(puts[0]?.body).toMatchObject({
        activeModelId: OTHER,
        reason: 'Switch after the benchmark of December',
      });
      // The history shows the new row first, and the new active model is checked.
      await expect(page.getByText('Switch after the benchmark of December')).toBeVisible();
      await expect(page.getByText('Raise the cap for the pilot month')).toBeVisible();
      await expect(radio(page, 'Other approved model')).toBeChecked();
      await checkPage(page);
    });

    test(`out-of-bounds values are refused with text and the focus moves to the field; nothing is sent`, async ({
      page,
      backend,
    }) => {
      const s = await staffWith(page, backend, ['admin'], lang);
      await page.goto('/admin/ai');
      await expect(page.getByRole('heading', { level: 1, name: a('title') })).toBeVisible();
      await page.getByLabel(a('limits.spendCapUsd')).fill('500');
      await page.getByLabel(a('limits.monthlyImportQuota')).fill('0');
      await page.getByLabel(a('reason.label')).fill('Out of bounds on purpose');
      await page.getByRole('button', { name: a('save') }).click();
      const invalid = page.locator('[aria-invalid="true"]');
      await expect(invalid).toHaveCount(2);
      // The first invalid field is focused (document order: the quota comes before the cap).
      await expect(page.getByLabel(a('limits.monthlyImportQuota'))).toBeFocused();
      expect(putsOf(s)).toEqual([]);
      await checkPage(page);
      // Fixing both lets the save through.
      await page.getByLabel(a('limits.spendCapUsd')).fill('50');
      await page.getByLabel(a('limits.monthlyImportQuota')).fill('25');
      await page.getByRole('button', { name: a('save') }).click();
      await expect(page.getByText(a('saved'))).toBeVisible();
      expect(putsOf(s)).toHaveLength(1);
      expect(putsOf(s)[0]?.body).toMatchObject({ monthlyImportQuota: 25, spendCapUsd: 50 });
    });

    test(`saving without any change says there is nothing to save`, async ({ page, backend }) => {
      const s = await staffWith(page, backend, ['admin'], lang);
      await page.goto('/admin/ai');
      await page.getByLabel(a('reason.label')).fill('No change');
      await page.getByRole('button', { name: a('save') }).click();
      await expect(page.getByText(a('noChanges'))).toBeVisible();
      expect(putsOf(s)).toEqual([]);
    });

    test(`a conflict from another administrator shows the dialog and loads the current values`, async ({
      page,
      backend,
    }) => {
      await staffWith(page, backend, ['admin'], lang);
      const newer = {
        ...aiConfigView(),
        version: 4,
        monthlyImportQuota: 40,
        history: [
          {
            changedAt: '2026-12-10T10:00:00Z',
            by: STAFF_USER.userId,
            fromVersion: 3,
            toVersion: 4,
            changed: ['monthlyImportQuota'],
            reason: 'Colleague raised the quota',
          },
        ],
      };
      await page.route(/\/v1\/admin\/ai-config$/, (route) => {
        if (route.request().method() !== 'PUT') return route.fallback();
        return route.fulfill({
          status: 409,
          headers: {
            'access-control-allow-origin': route.request().headers().origin ?? '*',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            code: 'VERSION_CONFLICT',
            message: 'errors.versionConflict',
            details: { current: newer },
          }),
        });
      });
      await page.goto('/admin/ai');
      await expect(page.getByLabel(a('limits.monthlyImportQuota'))).toHaveValue('20');
      await page.getByLabel(a('limits.monthlyImportQuota')).fill('22');
      await page.getByLabel(a('reason.label')).fill('My own change');
      await page.getByRole('button', { name: a('save') }).click();
      const dialog = page.getByRole('dialog', { name: a('conflict.title') });
      await expect(dialog).toBeVisible();
      await checkPage(page);
      await dialog.getByRole('button', { name: a('conflict.reload') }).click();
      await expect(dialog).toBeHidden();
      await expect(page.getByLabel(a('limits.monthlyImportQuota'))).toHaveValue('40');
      await expect(page.getByText('Colleague raised the quota')).toBeVisible();
    });

    test(`keyboard only: Tab to a model, Space to choose it, type the reason, Enter on Save`, async ({
      page,
      backend,
    }) => {
      const s = await staffWith(page, backend, ['admin'], lang);
      await page.goto('/admin/ai');
      await expect(page.getByRole('heading', { level: 1, name: a('title') })).toBeVisible();
      // The active radio is the tab stop of the group; the arrow key moves to the next enabled one.
      await tabTo(page, radio(page, 'Nova 2 Lite'), 80);
      await page.keyboard.press('ArrowDown');
      await expect(radio(page, 'Other approved model')).toBeChecked();
      // The unapproved radio is never reached by the arrows (what the group does at its end differs per engine).
      await page.keyboard.press('ArrowDown');
      await expect(radio(page, 'Unapproved model')).not.toBeChecked();
      await radio(page, 'Other approved model').focus();
      await page.keyboard.press('Space');
      await expect(radio(page, 'Other approved model')).toBeChecked();
      await tabTo(page, page.getByLabel(a('reason.label')), 120);
      await page.keyboard.type('Chosen with the keyboard');
      await tabTo(page, page.getByRole('button', { name: a('save') }), 5);
      await page.keyboard.press('Enter');
      await expect(page.getByText(a('saved'))).toBeVisible();
      expect(putsOf(s)[0]?.body).toMatchObject({ activeModelId: OTHER });
      void NOVA;
    });
  });
}
