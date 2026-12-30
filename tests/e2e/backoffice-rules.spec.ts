// Back office rules catalogue with mocked network [US-068] [US-069] [FR-200] [FR-201] [FR-202] [FR-203] [FR-205]
// [NFR-022] [NFR-024] (T041, CL-16, CL-18, CL-20, CL-21, CL-29): access by role (support has no entry), overview,
// create a draft, version view (published = read only, "Mark verified" for the version in force only), the verify dialog
// (Idempotency-Key, refusal before any request, keyboard), the draft editor (field errors client and server side, save
// with If-Match, conflict dialog, discard), the run (counts, filters, expected versus actual), publication (refused
// without justification, refused by the server, accepted), and the `rules_stale` notification. FR and EN; axe.
import type { Page } from '@playwright/test';
import { tr } from './fixtures/catalogue.ts';
import { installPublicReminders } from './fixtures/reminders-api.ts';
import { staffWith, tabTo } from './fixtures/governance-setup.ts';
import { FIXTURE_RUN_ID } from './fixtures/rules-api.ts';
import { expect, test, type Lang } from './fixtures/mock-cognito.ts';
import {
  DRAFT_VERSION,
  callsOf,
  failingRun,
  passingRun,
  rulesStaff,
  validationIssue,
} from './fixtures/rules-setup.ts';
import { expectNoAxeViolations, expectNoHorizontalScroll } from './fixtures/screens.ts';

async function checkPage(page: Page): Promise<void> {
  await expectNoHorizontalScroll(page);
  await expectNoAxeViolations(page, { pageStaysInUse: true });
}

for (const lang of ['en', 'fr'] as const satisfies readonly Lang[]) {
  const r = (key: string, p?: Record<string, string | number>): string => tr(lang, 'rules', key, p);
  const ov = (key: string, p?: Record<string, string | number>): string =>
    r(`admin.overview.${key}`, p);
  const ed = (key: string, p?: Record<string, string | number>): string =>
    r(`admin.editor.${key}`, p);

  test.describe(`[US-068] [FR-200] access and overview (${lang})`, () => {
    test(`support alone has no entry: no navigation item, the page is not found and the API is never called`, async ({
      page,
      backend,
    }) => {
      const s = await staffWith(page, backend, ['support'], lang);
      await page.goto('/admin');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(
        page.getByRole('link', { name: tr(lang, 'admin', 'nav.rules'), exact: true }),
      ).toHaveCount(0);
      await page.goto('/admin/rules');
      await expect(page.getByRole('heading', { level: 1, name: ov('title') })).toHaveCount(0);
      expect(callsOf(s.api, 'GET', /^\/v1\/admin\/rules/)).toEqual([]);
    });

    test(`a rules editor reaches the overview from the navigation: version in force, scheduled, history, staleness, engine`, async ({
      page,
      backend,
    }) => {
      await rulesStaff(page, backend, ['rules-editor'], lang);
      await page.goto('/admin');
      await page.getByRole('link', { name: tr(lang, 'admin', 'nav.rules'), exact: true }).click();
      await expect(page.getByRole('heading', { level: 1, name: ov('title') })).toBeVisible();
      await expect(page.getByText(ov('engine', { version: '1.0.0' }))).toBeVisible();
      const inForce = page.getByRole('region', { name: ov('inForce') });
      await expect(inForce.getByRole('link', { name: '2026.1' })).toHaveAttribute(
        'href',
        '/admin/rules/versions/2026.1',
      );
      await expect(inForce).toContainText('Camille');
      const scheduled = page.getByRole('region', { name: ov('scheduled') });
      await expect(scheduled.getByRole('link', { name: '2027.1' })).toBeVisible();
      // History: the version published with failing cases says so in text.
      const history = page.getByRole('table', { name: ov('history') });
      await expect(history.getByRole('row')).toHaveCount(4);
      await expect(history.getByRole('row').filter({ hasText: '2025.2' })).toContainText(
        ov('withFailures'),
      );
      // Staleness lists with the rule names.
      const six = page.getByRole('region', { name: ov('staleness.sixMonths') });
      await expect(six).toContainText('RULE-ECH-1');
      await expect(six).toContainText(r('ruleLabel.RULE-ECH-1'));
      const twelve = page.getByRole('region', { name: ov('staleness.twelveMonths') });
      await expect(twelve).toContainText('RULE-NB-1');
      await expect(page.getByRole('link', { name: ov('ruleErrors') })).toHaveAttribute(
        'href',
        /category=rule_error/,
      );
      await expect(page.getByText(ov('draft.none'))).toBeVisible();
      await checkPage(page);
    });

    test(`creating a draft sends one POST and opens the editor; a draft that already exists is reported`, async ({
      page,
      backend,
    }) => {
      const s = await rulesStaff(page, backend, ['admin'], lang);
      await page.goto('/admin/rules');
      await expect(page.getByRole('heading', { level: 1, name: ov('title') })).toBeVisible();
      s.rules.nextAnswer = {
        status: 409,
        body: {
          code: 'RESOURCE_READ_ONLY',
          message: 'errors.resourceReadOnly',
          details: { reason: 'draft_exists' },
        },
      };
      await page.getByRole('button', { name: ov('draft.create') }).click();
      await expect(
        page
          .locator('[role="alert"], .ui-alert')
          .filter({ hasText: /\(.*\)/ })
          .first(),
      ).toBeVisible();
      await page.getByRole('button', { name: ov('draft.create') }).click();
      await expect(page).toHaveURL(/\/admin\/rules\/drafts\/2099\.1$/);
      await expect(
        page.getByRole('heading', { level: 1, name: ed('title', { version: '2099.1' }) }),
      ).toBeVisible();
      const posts = callsOf(s.api, 'POST', /^\/v1\/admin\/rules\/drafts$/);
      expect(posts).toHaveLength(2);
      expect(posts[1]?.body).toEqual({});
      await page.goto('/admin/rules');
      await expect(page.getByRole('link', { name: ov('draft.open') })).toHaveAttribute(
        'href',
        '/admin/rules/drafts/2099.1',
      );
      await expect(page.getByRole('button', { name: ov('draft.create') })).toHaveCount(0);
    });
  });

  test.describe(`[US-068] [US-069] version view and verification (${lang})`, () => {
    test(`a published version is read only; only the version in force can be marked verified`, async ({
      page,
      backend,
    }) => {
      await rulesStaff(page, backend, ['rules-editor'], lang, { withDraft: true });
      await page.goto('/admin/rules/versions/2026.1');
      await expect(
        page.getByRole('heading', {
          level: 1,
          name: r('admin.version.title', { version: '2026.1' }),
        }),
      ).toBeVisible();
      await expect(page.getByText(r('admin.version.readOnly'))).toBeVisible();
      await expect(page.getByRole('link', { name: ov('draft.open') })).toHaveCount(0);
      const verification = page.getByRole('region', { name: r('admin.version.verification') });
      await expect(verification).toContainText('Camille');
      await expect(verification).toContainText('EUR-Lex 2026/133');
      await expect(verification).toContainText(r('admin.version.notVerified'));
      await expect(
        page.getByRole('button', { name: r('admin.version.markVerified') }),
      ).toBeVisible();
      await checkPage(page);

      // Scheduled version: no verification button, with the reason in text.
      await page.goto('/admin/rules/versions/2027.1');
      await expect(page.getByText(r('admin.version.notInForce'))).toBeVisible();
      await expect(page.getByRole('button', { name: r('admin.version.markVerified') })).toHaveCount(
        0,
      );

      // A draft shows the link to the editor, not the read-only notice.
      await page.goto(`/admin/rules/versions/${DRAFT_VERSION}`);
      await expect(page.getByRole('link', { name: ov('draft.open') })).toHaveAttribute(
        'href',
        `/admin/rules/drafts/${DRAFT_VERSION}`,
      );
      await expect(page.getByText(r('admin.version.readOnly'))).toHaveCount(0);

      // The editor refuses a published version.
      await page.goto('/admin/rules/drafts/2026.1');
      await expect(page.getByText(ed('published'))).toBeVisible();
      await expect(page.getByRole('button', { name: ed('save') })).toHaveCount(0);
    });

    test(`mark verified: nothing is sent until a rule and a source are given; then one request with an Idempotency-Key and the list updates`, async ({
      page,
      backend,
    }) => {
      const s = await rulesStaff(page, backend, ['rules-editor'], lang);
      await page.goto('/admin/rules/versions/2026.1');
      await page.getByRole('button', { name: r('admin.version.markVerified') }).click();
      const dialog = page.getByRole('dialog', { name: r('admin.verify.title') });
      await expect(dialog).toBeVisible();
      // Focus enters the dialog on the source field.
      await expect(dialog.getByLabel(r('admin.verify.source'))).toBeFocused();
      await dialog.getByRole('button', { name: r('admin.verify.submit') }).click();
      await expect(dialog.getByText(r('admin.verify.selectOne'))).toBeVisible();
      await expect(dialog.getByLabel(r('admin.verify.source'))).toHaveAttribute(
        'aria-invalid',
        'true',
      );
      expect(callsOf(s.api, 'POST', /verifications$/)).toEqual([]);
      await checkPage(page);

      await dialog.getByRole('checkbox', { name: /RULE-ECH-1/ }).check();
      await dialog.getByRole('checkbox', { name: /RULE-NB-1/ }).check();
      await dialog.getByLabel(r('admin.verify.source')).fill('EUR-Lex 2026/777');
      await dialog.getByRole('button', { name: r('admin.verify.submit') }).click();
      await expect(dialog).toBeHidden();
      await expect(
        page.getByRole('status').filter({ hasText: r('admin.verify.success') }),
      ).toBeVisible();
      const posts = callsOf(s.api, 'POST', /\/versions\/2026\.1\/verifications$/);
      expect(posts).toHaveLength(1);
      expect(posts[0]?.body).toEqual({
        ruleCodes: ['RULE-ECH-1', 'RULE-NB-1'],
        source: 'EUR-Lex 2026/777',
      });
      expect(posts[0]?.headers['idempotency-key']).toBeTruthy();
      await expect(
        page.getByRole('region', { name: r('admin.version.verification') }),
      ).toContainText('EUR-Lex 2026/777');
    });

    test(`keyboard only: Enter opens the dialog, Escape returns the focus to the button, Space ticks a rule, Enter sends`, async ({
      page,
      backend,
    }) => {
      const s = await rulesStaff(page, backend, ['admin'], lang);
      await page.goto('/admin/rules/versions/2026.1');
      const opener = page.getByRole('button', { name: r('admin.version.markVerified') });
      await opener.focus();
      await page.keyboard.press('Enter');
      const dialog = page.getByRole('dialog', { name: r('admin.verify.title') });
      await expect(dialog.getByLabel(r('admin.verify.source'))).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await expect(opener).toBeFocused();

      await page.keyboard.press('Enter');
      await expect(dialog.getByLabel(r('admin.verify.source'))).toBeFocused();
      await page.keyboard.type('EUR-Lex keyboard');
      // Shift+Tab leaves the source for the last rule of the list.
      await page.keyboard.press('Shift+Tab');
      const last = dialog.getByRole('checkbox', { name: /RULE-YNG-1/ });
      await expect(last).toBeFocused();
      await page.keyboard.press('Space');
      await expect(last).toBeChecked();
      await page.keyboard.press('Tab');
      await page.keyboard.press('Enter');
      await expect(dialog).toBeHidden();
      const posts = callsOf(s.api, 'POST', /verifications$/);
      expect(posts).toHaveLength(1);
      expect(posts[0]?.body).toEqual({ ruleCodes: ['RULE-YNG-1'], source: 'EUR-Lex keyboard' });
    });
  });

  test.describe(`[US-068] [FR-200] draft editor (${lang})`, () => {
    const waiting = (page: Page) => page.getByLabel(r('param.waitingDays'));
    const draftUrl = `/admin/rules/drafts/${DRAFT_VERSION}`;

    test(`an out-of-bounds value is refused with text and nothing is sent; fixed, the save carries If-Match and the next one the new version`, async ({
      page,
      backend,
    }) => {
      const s = await rulesStaff(page, backend, ['rules-editor'], lang, { withDraft: true });
      await page.goto(draftUrl);
      await expect(waiting(page)).toHaveValue('21');
      await waiting(page).fill('999');
      await page.getByRole('button', { name: ed('save') }).click();
      await expect(page.getByText(ed('error.outOfBounds', { min: 0, max: 90 }))).toBeVisible();
      await expect(waiting(page)).toHaveAttribute('aria-invalid', 'true');
      await expect(page.getByText(ed('error.save'))).toBeVisible();
      expect(callsOf(s.api, 'PUT', /drafts/)).toEqual([]);
      await checkPage(page);

      await waiting(page).fill('30');
      await page.getByLabel(ed('field.reason')).fill('Align with the new regulation');
      await page.getByRole('button', { name: ed('save') }).click();
      await expect(page.getByText(ed('saved'))).toBeVisible();
      const puts = callsOf(s.api, 'PUT', /drafts/);
      expect(puts).toHaveLength(1);
      expect(puts[0]?.headers['if-match']).toBe('"v2"');
      expect(puts[0]?.path).toBe(`/v1/admin/rules/drafts/${DRAFT_VERSION}`);
      const body = puts[0]?.body as {
        content: { rules: Record<string, { params: unknown }> };
        reason: string;
      };
      expect(body.reason).toBe('Align with the new regulation');
      expect(body.content.rules['RULE-RAB-3']?.params).toEqual({ waitingDays: 30 });
      await expect(page.getByText(ed('error.save'))).toHaveCount(0);

      await waiting(page).fill('28');
      await page.getByRole('button', { name: ed('save') }).click();
      await expect.poll(() => callsOf(s.api, 'PUT', /drafts/).length).toBe(2);
      expect(callsOf(s.api, 'PUT', /drafts/)[1]?.headers['if-match']).toBe('"v3"');
    });

    test(`a field error of the server is shown on its field`, async ({ page, backend }) => {
      const s = await rulesStaff(page, backend, ['admin'], lang, { withDraft: true });
      await page.goto(draftUrl);
      await waiting(page).fill('45');
      s.rules.nextAnswer = validationIssue(
        ['content', 'rules', 'RULE-RAB-3', 'params', 'waitingDays'],
        'out_of_bounds',
        { min: 0, max: 40 },
      );
      await page.getByRole('button', { name: ed('save') }).click();
      await expect(page.getByText(ed('error.outOfBounds', { min: 0, max: 40 }))).toBeVisible();
      await expect(waiting(page)).toHaveAttribute('aria-invalid', 'true');
      expect(callsOf(s.api, 'PUT', /drafts/)).toHaveLength(1);
    });

    test(`a conflict opens the dialog; loading the current draft shows the other values and the next save uses its version`, async ({
      page,
      backend,
    }) => {
      const s = await rulesStaff(page, backend, ['rules-editor'], lang, { withDraft: true });
      await page.goto(draftUrl);
      await expect(waiting(page)).toHaveValue('21');
      // Another editor saved in the meantime.
      const view = s.rules.versions[DRAFT_VERSION] as {
        rowVersion: number;
        content: { rules: Record<string, { params: Record<string, number> }> };
      };
      view.rowVersion = 5;
      view.content.rules['RULE-RAB-3']!.params.waitingDays = 35;
      await waiting(page).fill('22');
      await page.getByRole('button', { name: ed('save') }).click();
      const dialog = page.getByRole('dialog', { name: ed('conflictTitle') });
      await expect(dialog).toBeVisible();
      await expect(dialog).toContainText(ed('error.conflict'));
      await checkPage(page);
      await dialog.getByRole('button', { name: ed('conflictReload') }).click();
      await expect(dialog).toBeHidden();
      await expect(waiting(page)).toHaveValue('35');
      await page.getByRole('button', { name: ed('save') }).click();
      await expect(page.getByText(ed('saved'))).toBeVisible();
      const puts = callsOf(s.api, 'PUT', /drafts/);
      expect(puts.map((c) => c.headers['if-match'])).toEqual(['"v2"', '"v5"']);
    });

    test(`keyboard only: type a value, Tab from the reason to Save, Enter saves; Tab to Discard, Escape keeps, Enter confirms the discard`, async ({
      page,
      backend,
    }) => {
      const s = await rulesStaff(page, backend, ['rules-editor'], lang, { withDraft: true });
      await page.goto(draftUrl);
      await waiting(page).focus();
      await page.keyboard.press('Control+A');
      await page.keyboard.type('33');
      await page.getByLabel(ed('field.reason')).focus();
      await page.keyboard.press('Tab');
      const save = page.getByRole('button', { name: ed('save') });
      await expect(save).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page.getByText(ed('saved'))).toBeVisible();
      expect(callsOf(s.api, 'PUT', /drafts/)).toHaveLength(1);

      const discard = page.getByRole('button', { name: ed('discard'), exact: true });
      await save.focus();
      await page.keyboard.press('Tab');
      await expect(discard).toBeFocused();
      await page.keyboard.press('Enter');
      const dialog = page.getByRole('dialog', { name: ed('discardTitle') });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByText(ed('discardBody'))).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await expect(discard).toBeFocused();
      expect(callsOf(s.api, 'DELETE', /drafts/)).toEqual([]);

      await page.keyboard.press('Enter');
      const confirm = dialog.getByRole('button', { name: ed('discardConfirm'), exact: true });
      await tabTo(page, confirm, 6);
      await page.keyboard.press('Enter');
      await expect(page.getByText(ed('discarded'))).toBeVisible();
      const deletes = callsOf(s.api, 'DELETE', /drafts/);
      expect(deletes).toHaveLength(1);
      expect(deletes[0]?.headers['if-match']).toBe('"v3"');
    });
  });

  test.describe(`[US-068] [FR-201] run and publish (${lang})`, () => {
    const draftUrl = `/admin/rules/drafts/${DRAFT_VERSION}`;
    const publishOpen = (page: Page) => page.getByRole('button', { name: r('admin.publish.open') });

    test(`publication needs a run on the current content; the results show counts, filters and expected versus actual`, async ({
      page,
      backend,
    }) => {
      const s = await rulesStaff(page, backend, ['rules-editor'], lang, {
        withDraft: true,
        run: failingRun(),
      });
      await page.goto(draftUrl);
      await expect(publishOpen(page)).toBeDisabled();
      await expect(page.getByText(r('admin.publish.needRun'))).toBeVisible();
      expect(callsOf(s.api, 'POST', /runs$/)).toEqual([]);

      await page.getByRole('button', { name: r('admin.run.start') }).click();
      const results = page.getByRole('region', { name: r('admin.run.cases') });
      await expect(results).toContainText(
        r('admin.run.counts', { total: 3, passed: 2, failed: 1, differs: 1 }),
      );
      await expect(results).toContainText(r('admin.run.comparedWith', { version: '2026.1' }));
      expect(callsOf(s.api, 'POST', /\/drafts\/2026\.2\/runs$/)).toHaveLength(1);
      await expect(publishOpen(page)).toBeEnabled();

      const cases = results.getByRole('listitem');
      await expect(cases).toHaveCount(3);
      const failed = cases.filter({ hasText: 'rab-wait-21' });
      await expect(failed).toContainText(r('admin.run.badge.failed'));
      await expect(failed).toContainText(r('admin.run.badge.differs'));
      await expect(failed).toContainText('not_yet_valid');
      await expect(failed).toContainText(r('admin.run.expected'));
      const chip = results.getByRole('button', { name: r('admin.run.filter.failed'), exact: true });
      await chip.click();
      await expect(chip).toHaveAttribute('aria-pressed', 'true');
      await expect(cases).toHaveCount(1);
      await results.getByRole('button', { name: r('admin.run.filter.all'), exact: true }).click();
      await expect(cases).toHaveCount(3);
      await checkPage(page);

      // An unsaved change makes the run stale for publication.
      await page.getByLabel(r('param.waitingDays')).fill('22');
      await expect(publishOpen(page)).toBeDisabled();
      await expect(page.getByText(r('admin.publish.unsaved'))).toBeVisible();
    });

    test(`SC-M1: a run refused with engine_incompatible says a software update is needed, without "try again"`, async ({
      page,
      backend,
    }) => {
      const s = await rulesStaff(page, backend, ['rules-editor'], lang, {
        withDraft: true,
        run: failingRun(),
      });
      await page.goto(draftUrl);
      s.rules.nextAnswer = {
        status: 409,
        body: {
          code: 'RESOURCE_READ_ONLY',
          message: 'errors.resourceReadOnly',
          details: { reason: 'engine_incompatible' },
        },
      };
      await page.getByRole('button', { name: r('admin.run.start') }).click();
      await expect(page.getByText(tr(lang, 'errors', 'reason.engineIncompatible'))).toBeVisible();
      await expect(page.getByText(r('admin.run.error'))).toHaveCount(0);
      await expect(publishOpen(page)).toBeDisabled();
    });

    test(`failing cases: refused without a justification, refused by the server for an unverified rule, then accepted with the justification`, async ({
      page,
      backend,
    }) => {
      const s = await rulesStaff(page, backend, ['rules-editor'], lang, {
        withDraft: true,
        run: failingRun(),
      });
      await page.goto(draftUrl);
      await page.getByRole('button', { name: r('admin.run.start') }).click();
      await expect(publishOpen(page)).toBeEnabled();
      await publishOpen(page).click();
      const dialog = page.getByRole('dialog', {
        name: r('admin.publish.title', { version: DRAFT_VERSION }),
      });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByText(r('admin.publish.failuresNotice'))).toBeVisible();
      const submit = dialog.getByRole('button', { name: r('admin.publish.submit'), exact: true });
      const area = dialog.getByLabel(r('admin.publish.justification'));
      await expect(area).toBeFocused();
      await checkPage(page);

      // 1. No justification: refused on the page, focus on the field, nothing sent.
      await submit.click();
      await expect(dialog.getByText(r('admin.publish.justificationError'))).toBeVisible();
      await expect(area).toBeFocused();
      expect(callsOf(s.api, 'POST', /publish$/)).toEqual([]);

      // 2. A justification, but the server refuses: a rule is not verified.
      const justification = 'Waiting period differs on purpose: Ireland applies it from March';
      await area.fill(justification);
      s.rules.nextAnswer = validationIssue(
        ['content', 'rules', 'RULE-RAB-3', 'lastVerified'],
        'not_verified',
      );
      await submit.click();
      await expect(dialog.getByText(r('admin.publish.notVerified'))).toBeVisible();
      await expect(dialog).toContainText('RULE-RAB-3');
      await expect(dialog).toBeVisible();

      // 3. Accepted.
      await submit.click();
      await expect(dialog).toBeHidden();
      await expect(
        page.locator('.ui-alert--success', {
          hasText: r('admin.publish.success', { version: DRAFT_VERSION }),
        }),
      ).toBeVisible();
      const posts = callsOf(s.api, 'POST', /publish$/);
      expect(posts).toHaveLength(2);
      expect(posts[1]?.headers['if-match']).toBe('"v2"');
      expect(posts[1]?.body).toEqual({ runId: FIXTURE_RUN_ID, justification });

      // The published version is read only from now on, and the overview has no draft left.
      await page
        .getByRole('link', { name: r('admin.version.title', { version: DRAFT_VERSION }) })
        .click();
      await expect(page.getByText(r('admin.version.readOnly'))).toBeVisible();
      await page.goto('/admin/rules');
      await expect(page.getByText(ov('draft.none'))).toBeVisible();
    });

    test(`all cases pass: no justification is asked and the request carries only the run id`, async ({
      page,
      backend,
    }) => {
      const s = await rulesStaff(page, backend, ['admin'], lang, {
        withDraft: true,
        run: passingRun(),
      });
      await page.goto(draftUrl);
      await page.getByRole('button', { name: r('admin.run.start') }).click();
      await expect(page.getByText(r('admin.run.allPassed'))).toBeVisible();
      await publishOpen(page).click();
      const dialog = page.getByRole('dialog', {
        name: r('admin.publish.title', { version: DRAFT_VERSION }),
      });
      await expect(dialog.getByLabel(r('admin.publish.justification'))).toHaveCount(0);
      await checkPage(page);
      // Keyboard: the submit button is reachable and Enter publishes.
      const submit = dialog.getByRole('button', { name: r('admin.publish.submit'), exact: true });
      await tabTo(page, submit, 6);
      await page.keyboard.press('Enter');
      await expect(dialog).toBeHidden();
      const posts = callsOf(s.api, 'POST', /publish$/);
      expect(posts).toHaveLength(1);
      expect(posts[0]?.body).toEqual({ runId: FIXTURE_RUN_ID });
    });
  });

  test.describe(`[US-069] [FR-205] rules_stale notification (${lang})`, () => {
    test(`the notification shows the count, the version and the rules, and its link opens the rules overview`, async ({
      page,
      backend,
    }) => {
      await rulesStaff(page, backend, ['rules-editor'], lang);
      const reminders = await installPublicReminders(page);
      reminders.addNotification({
        type: 'rules_stale',
        titleKey: 'notifications.rulesStale.title',
        params: { count: 2, rules: 'RULE-ECH-1, RULE-NB-1', version: '2026.1' },
        link: '/admin/rules',
      });
      await page.goto('/app/notifications');
      const item = page.locator('li[data-type="rules_stale"]');
      await expect(item).toHaveCount(1);
      await expect(item).toContainText('2');
      await expect(item).toContainText('RULE-ECH-1, RULE-NB-1');
      await expect(item).toContainText('2026.1');
      await checkPage(page);
      const link = item.getByRole('link', { name: tr(lang, 'notifications', 'rulesStale.open') });
      await expect(link).toHaveAttribute('href', '/admin/rules');
      await link.click();
      await expect(page.getByRole('heading', { level: 1, name: ov('title') })).toBeVisible();
    });
  });
}
