// Reminder proposals after an import and the dashboard card of imports to review [US-049] [US-018] [FR-146] [FR-147]
// [FR-047] [FR-123] [NFR-002] [NFR-022] [NFR-023] [NFR-024] (CL-28, CL-29) with mocked network: accept, edit then
// accept (with validation), decline, update of an existing reminder, the empty state, the card with "Review now",
// "Deleted on", "See all" and "Saving…", the layout shift budget, FR and EN, axe at 320 px and desktop.
import type { Page } from '@playwright/test';
import { tr } from './fixtures/catalogue.ts';
import { CLS_BUDGET, observeLayoutShift, readLayoutShift } from './fixtures/cls.ts';
import { iid, reminderProposal, rpid } from './fixtures/imports-api.ts';
import { IMPORT_N, setupReview, type ReviewSetup } from './fixtures/imports-setup.ts';
import { expect, test, type Lang } from './fixtures/mock-cognito.ts';
import { expectNoAxeViolations, expectNoHorizontalScroll } from './fixtures/screens.ts';

async function checkPage(page: Page): Promise<void> {
  await expectNoHorizontalScroll(page);
  await expectNoAxeViolations(page, { pageStaysInUse: true });
}

const en = (key: string, params?: Record<string, string | number>): string =>
  tr('en', 'imports', key, params);
const REMINDERS = `/app/imports/${iid(IMPORT_N)}/reminders`;

function seed(s: ReviewSetup): void {
  s.imports.reminderProposals.set(iid(IMPORT_N), [
    reminderProposal(1, s.rex.petId),
    reminderProposal(2, s.rex.petId, {
      kind: 'doses',
      title: 'Dose reminders: Amoxicillin',
      dueDate: '2027-02-01',
      leadDays: [],
    }),
    reminderProposal(3, s.rex.petId, {
      kind: 'recurrence',
      title: 'Milbemax: every 3 months',
      dueDate: '2027-04-10',
      leadDays: [7],
      interval: { unit: 'months', every: 3 },
    }),
  ]);
}

const item = (page: Page, title: string) => page.getByRole('listitem').filter({ hasText: title });

test.describe('[US-049] reminder proposals', () => {
  test('[US-049] [FR-146] booster, dose and recurrence proposals: accept one, decline one; nothing is created without a decision', async ({
    page,
    backend,
  }) => {
    const s = await setupReview(page, backend);
    seed(s);
    await page.goto(REMINDERS);
    await expect(
      page.getByRole('heading', { level: 1, name: en('reminders.title') }),
    ).toBeVisible();
    await expect(page.getByRole('heading', { level: 2 })).toHaveCount(3);
    const booster = item(page, 'Rabies booster');
    await expect(booster).toContainText(en('reminders.kind.booster'));
    await expect(booster).toContainText(en('reminders.action.create'));
    await expect(booster).toContainText(/Due on .*2027/);
    await expect(booster).toContainText('60 days before, 30 days before, 7 days before');
    await expect(item(page, 'Dose reminders')).toContainText(en('reminders.kind.doses'));
    await expect(item(page, 'Milbemax')).toContainText(en('reminders.kind.recurrence'));
    expect(s.bk.reminderDecisions).toEqual([]);
    // Undecided: the way out says "Finish without reminders".
    await expect(page.getByRole('link', { name: en('reminders.skipAll') })).toBeVisible();
    await checkPage(page);
    await booster.getByRole('button', { name: /^Accept: Rabies booster/ }).click();
    await expect(booster.getByTestId('reminder-result')).toHaveText(en('reminders.accepted'));
    await expect(booster.getByTestId('reminder-result')).toBeFocused();
    await item(page, 'Milbemax')
      .getByRole('button', { name: /^Decline:/ })
      .click();
    await expect(item(page, 'Milbemax').getByTestId('reminder-result')).toHaveText(
      en('reminders.declined'),
    );
    expect(s.bk.reminderDecisions.map((d) => d.body)).toEqual([
      { decision: 'accepted' },
      { decision: 'declined' },
    ]);
    await item(page, 'Dose reminders')
      .getByRole('button', { name: /^Decline:/ })
      .click();
    await expect(page.getByRole('link', { name: en('reminders.done'), exact: true })).toBeVisible();
    await checkPage(page);
  });

  test('[US-049] [FR-146] edit then accept: title, due date and lead times are validated, then sent', async ({
    page,
    backend,
  }) => {
    const s = await setupReview(page, backend);
    seed(s);
    await page.goto(REMINDERS);
    const booster = item(page, 'Rabies booster');
    await booster.getByRole('button', { name: /^Edit then accept:/ }).click();
    const title = booster.getByRole('textbox', { name: en('reminders.fieldTitle') });
    const due = booster.getByLabel(en('reminders.fieldDueDate'));
    const lead = booster.getByRole('textbox', { name: en('reminders.fieldLeadDays') });
    await title.fill('');
    await due.fill('');
    await lead.fill('1, 2, 3, 4, 5, 6');
    await booster.getByRole('button', { name: en('reminders.accept'), exact: true }).click();
    await expect(booster).toContainText(en('reminders.errorTitle'));
    await expect(booster).toContainText(en('reminders.errorDate'));
    await expect(booster).toContainText('whole numbers of days');
    expect(s.bk.reminderDecisions).toEqual([]);
    await checkPage(page);
    await title.fill('Rabies booster (vet visit)');
    await due.fill('2027-03-15');
    await lead.fill('14, 3');
    await booster.getByRole('button', { name: en('reminders.accept'), exact: true }).click();
    await expect(booster.getByTestId('reminder-result')).toHaveText(en('reminders.accepted'));
    expect(s.bk.reminderDecisions.at(-1)?.body).toEqual({
      decision: 'accepted',
      edits: { title: 'Rabies booster (vet visit)', dueDate: '2027-03-15', leadDays: [14, 3] },
    });
  });

  test('[US-049] [FR-147] an existing reminder is updated: the proposal says which one moves and from when to when', async ({
    page,
    backend,
  }) => {
    const s = await setupReview(page, backend);
    s.imports.reminderProposals.set(iid(IMPORT_N), [
      reminderProposal(1, s.rex.petId, {
        action: 'update',
        existing: {
          seriesId: '01JSSSSSSSSSSSSSSSSSSSSS01',
          title: 'Rabies booster',
          dueDate: '2026-12-20',
        },
      }),
    ]);
    await page.goto(REMINDERS);
    const proposalItem = item(page, 'Rabies booster').first();
    await expect(proposalItem).toContainText(/Update “Rabies booster” from .*2026.* to .*2027/);
    await proposalItem.getByRole('button', { name: /^Accept:/ }).click();
    await expect(proposalItem.getByTestId('reminder-result')).toHaveText(en('reminders.updated'));
    await checkPage(page);
  });

  test('[US-049] [FR-146] no proposal without data: an empty state and the way back', async ({
    page,
    backend,
  }) => {
    await setupReview(page, backend);
    await page.goto(REMINDERS);
    await expect(
      page.getByRole('heading', { level: 2, name: en('reminders.empty.title') }),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: en('actions.backToList') })).toBeVisible();
    await checkPage(page);
  });

  test('[US-049] [FR-146] a refused decision is reported and the buttons stay', async ({
    page,
    backend,
  }) => {
    const s = await setupReview(page, backend);
    seed(s);
    const handler = s.imports.onWrite;
    s.imports.onWrite = (w) =>
      w.path.includes('/reminder-proposals/')
        ? { status: 500, body: { code: 'INTERNAL', message: 'errors.internal' } }
        : handler?.(w);
    await page.goto(REMINDERS);
    const booster = item(page, 'Rabies booster');
    await booster.getByRole('button', { name: /^Accept:/ }).click();
    await expect(booster.getByText(en('reminders.failed'))).toBeVisible();
    await expect(booster.getByRole('button', { name: /^Accept:/ })).toBeEnabled();
  });
});

for (const lang of ['en', 'fr'] as const satisfies readonly Lang[]) {
  test(`[US-049] [NFR-022] [NFR-023] the reminder proposals pass axe at this width in ${lang}`, async ({
    page,
    backend,
  }) => {
    const s = await setupReview(page, backend, lang);
    seed(s);
    await page.goto(REMINDERS);
    await expect(
      page.getByRole('heading', { level: 1, name: tr(lang, 'imports', 'reminders.title') }),
    ).toBeVisible();
    await expect(page.getByRole('heading', { level: 2 })).toHaveCount(3);
    await checkPage(page);
    await page
      .getByRole('button', { name: new RegExp(`^${tr(lang, 'imports', 'reminders.edit')}`) })
      .first()
      .click();
    await checkPage(page);
  });
}

test.describe('[US-018] [FR-047] dashboard card of imports to review', () => {
  function pending(s: ReviewSetup, count = 2, total = count): void {
    s.session.dashboard.dashboard = {
      today: s.session.today,
      hasArchivedPets: false,
      pets: [
        { petId: s.rex.petId, rabies: { status: 'unknown' }, overdueCount: 0, next: [] },
        { petId: s.miso.petId, rabies: { status: 'unknown' }, overdueCount: 0, next: [] },
      ],
      needsAttention: [],
      upcoming: [],
      pendingImports: Array.from({ length: count }, (_v, i) => ({
        importId: iid(i + 1),
        status: i === 1 ? 'confirming' : 'ready_for_review',
        fileCount: i + 1,
        ...(i === 0 ? { petId: s.rex.petId, petName: 'Rex' } : {}),
        deletesOn: '2027-01-19',
      })),
      pendingImportsTotal: total,
    };
  }

  test('[US-018] [FR-047] pending imports with the deletion date; "Review now" opens the review, "See all" the list', async ({
    page,
    backend,
  }) => {
    const s = await setupReview(page, backend);
    pending(s, 2, 4);
    await page.goto('/app');
    const section = page.locator('[data-section="pending-imports"]');
    await expect(section).toBeVisible();
    await expect(
      section.getByRole('heading', { name: tr('en', 'dashboard', 'importsCard.title') }),
    ).toBeVisible();
    await expect(section).toContainText('For Rex');
    await expect(section).toContainText(tr('en', 'dashboard', 'importsCard.newPet'));
    await expect(section).toContainText(/1 file · Deleted on .*2027/);
    // The import that is being saved offers no review.
    await expect(
      section.getByRole('link', { name: tr('en', 'dashboard', 'importsCard.reviewNow') }),
    ).toHaveCount(1);
    await expect(section.getByText(tr('en', 'dashboard', 'importsCard.saving'))).toBeVisible();
    await expect(section).toContainText('2 more imports');
    await checkPage(page);
    await section
      .getByRole('link', { name: tr('en', 'dashboard', 'importsCard.reviewNow') })
      .click();
    await page.waitForURL(`**/app/imports/${iid(1)}/review`);
    await expect(page.getByRole('heading', { level: 1, name: en('review.title') })).toBeVisible();
    await page.goBack();
    await section.getByRole('link', { name: tr('en', 'dashboard', 'importsCard.seeAll') }).click();
    await page.waitForURL('**/app/imports');
  });

  test('[US-018] [FR-047] no pending import: no card', async ({ page, backend }) => {
    const s = await setupReview(page, backend);
    pending(s, 0);
    await page.goto('/app');
    await expect(
      page
        .getByRole('heading', { level: 2, name: 'Pets' })
        .or(page.getByRole('heading', { level: 2 }).first()),
    ).toBeVisible();
    await expect(page.locator('[data-section="pending-imports"]')).toHaveCount(0);
  });

  test('[US-018] [NFR-002] the lazy card reserves its space: layout shift stays under the budget', async ({
    page,
    backend,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'Layout-shift entries exist in Chromium only');
    await observeLayoutShift(page);
    const s = await setupReview(page, backend);
    pending(s, 2, 2);
    await page.goto('/app');
    await expect(page.locator('[data-section="pending-imports"]')).toBeVisible();
    expect(await readLayoutShift(page)).toBeLessThanOrEqual(CLS_BUDGET);
  });

  test('[US-018] [NFR-023] the card in French', async ({ page, backend }) => {
    const s = await setupReview(page, backend, 'fr');
    pending(s, 2, 2);
    await page.goto('/app');
    const section = page.locator('[data-section="pending-imports"]');
    await expect(section).toBeVisible();
    await expect(section).toContainText(tr('fr', 'dashboard', 'importsCard.title'));
    await checkPage(page);
  });
});

void rpid;
