// Trip deadline reminders with mocked network [US-056] [FR-171] [FR-172] [NFR-022] [NFR-024] (T037): the reminders
// section of the detail page (default reminder, "the trip moved" hint), the dialog (nothing is created without a
// confirmation; the confirm button needs a selection; "Create all"; created proposals are disabled with a note; a 409
// `proposal_outdated` refreshes the list), each write carrying an Idempotency-Key. FR and EN. Synthetic data only.
import { tr } from './fixtures/catalogue.ts';
import { rid } from './fixtures/health-api.ts';
import { expect, test, type Lang } from './fixtures/mock-cognito.ts';
import { expectNoAxeViolations } from './fixtures/screens.ts';
import {
  PROPOSAL_OPEN,
  TRIP_ID,
  installTripWrites,
  planView,
  proposals,
  tripSession,
} from './fixtures/travel-setup.ts';

const REMINDERS = /\/v1\/travel-plans\/[^/]+\/deadline-reminders$/;

for (const lang of ['en', 'fr'] as const satisfies readonly Lang[]) {
  const v = (key: string, p?: Record<string, string | number>): string =>
    tr(lang, 'travel', key, p);

  test.describe(`[US-056] trip reminders (${lang})`, () => {
    test('the section shows the default reminder with a link to edit it, and "the trip moved" when it no longer matches', async ({
      page,
      backend,
    }) => {
      const { travel, petId, today } = await tripSession(page, backend, lang);
      const view = planView(petId, today, TRIP_ID, 'Summer');
      travel.views[TRIP_ID] = view;
      await page.goto(`/app/trips/${TRIP_ID}`);
      const section = page.locator('section[aria-labelledby="trip-reminders-title"]');
      await expect(section.getByRole('heading', { name: v('reminders.section') })).toBeVisible();
      await expect(section.getByRole('link', { name: v('reminders.edit') })).toHaveAttribute(
        'href',
        `/app/reminders/${rid(76)}/edit`,
      );
      await expect(section.getByText(v('reminders.moved'))).toHaveCount(0);

      travel.views[TRIP_ID] = {
        ...view,
        defaultReminder: { seriesId: rid(76), petId, matchesEntry: false, deleted: false },
      };
      await page.reload();
      await expect(section.getByText(v('reminders.moved'))).toBeVisible();

      travel.views[TRIP_ID] = {
        ...view,
        defaultReminder: { seriesId: rid(76), petId, matchesEntry: true, deleted: true },
      };
      await page.reload();
      await expect(section.getByText(v('reminders.none'))).toBeVisible();
    });

    test('nothing is created until the user confirms; the confirm button needs a selection', async ({
      page,
      backend,
    }) => {
      const { travel, petId, today } = await tripSession(page, backend, lang);
      const view = planView(petId, today);
      travel.views[TRIP_ID] = view;
      const writes = await installTripWrites(page, view);
      await page.goto(`/app/trips/${TRIP_ID}`);
      await page.getByRole('button', { name: v('reminders.open') }).click();
      const dialog = page.getByRole('dialog', { name: v('reminders.dialogTitle') });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByText(v('reminders.dialogBody'))).toBeVisible();
      await expect(dialog.getByRole('checkbox')).toHaveCount(2);
      await expect(dialog.getByRole('button', { name: v('reminders.confirm') })).toBeDisabled();
      await expectNoAxeViolations(page, { pageStaysInUse: true });
      // Cancel and Escape create nothing.
      await dialog.getByRole('button', { name: v('reminders.cancel') }).click();
      await expect(dialog).toBeHidden();
      await page.getByRole('button', { name: v('reminders.open') }).click();
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      expect(writes.callsTo('POST', REMINDERS)).toHaveLength(0);
    });

    test('creating the selected reminders sends only those, with an Idempotency-Key, and confirms the count', async ({
      page,
      backend,
    }) => {
      const { travel, petId, today } = await tripSession(page, backend, lang);
      const view = planView(petId, today);
      travel.views[TRIP_ID] = view;
      const writes = await installTripWrites(page, view);
      writes.remindersAnswer = (ids) => ({
        created: ids.map((id) => ({
          seriesId: rid(82),
          petId,
          kind: 'trip_deadline',
          proposalId: id,
          dueDate: today,
          dueTime: null,
        })),
        existing: [],
        proposals: proposals(petId, today).map((p) =>
          ids.includes(String(p.proposalId)) ? { ...p, created: true, seriesId: rid(82) } : p,
        ),
      });
      await page.goto(`/app/trips/${TRIP_ID}`);
      await page.getByRole('button', { name: v('reminders.open') }).click();
      const dialog = page.getByRole('dialog', { name: v('reminders.dialogTitle') });
      await dialog.getByRole('checkbox').first().check();
      await dialog.getByRole('button', { name: v('reminders.confirm') }).click();
      await expect(dialog.locator('.ui-alert--success')).toContainText('1');
      const posts = writes.callsTo('POST', REMINDERS);
      expect(posts).toHaveLength(1);
      expect(posts[0]?.body).toEqual({ proposalIds: [PROPOSAL_OPEN] });
      expect(posts[0]?.headers['idempotency-key']).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
      // The created one is now disabled with its note.
      await expect(dialog.getByText(v('reminders.alreadyCreated'))).toHaveCount(1);
      await expect(dialog.getByRole('checkbox').first()).toBeDisabled();
    });

    test('"Create all" sends every proposal not yet created', async ({ page, backend }) => {
      const { travel, petId, today } = await tripSession(page, backend, lang);
      const view = planView(petId, today, TRIP_ID, 'Summer', {
        deadlineProposals: proposals(petId, today, true),
      });
      travel.views[TRIP_ID] = view;
      const writes = await installTripWrites(page, view);
      await page.goto(`/app/trips/${TRIP_ID}`);
      await page.getByRole('button', { name: v('reminders.open') }).click();
      const dialog = page.getByRole('dialog', { name: v('reminders.dialogTitle') });
      // One proposal already exists: shown, checked and disabled.
      await expect(dialog.getByText(v('reminders.alreadyCreated'))).toBeVisible();
      await dialog.getByRole('button', { name: v('reminders.confirmAll') }).click();
      await expect(dialog.getByRole('button', { name: v('reminders.confirmAll') })).toBeDisabled();
      const posts = writes.callsTo('POST', REMINDERS);
      expect(posts).toHaveLength(1);
      expect(posts[0]?.body).toEqual({ proposalIds: [PROPOSAL_OPEN] });
    });

    test('a 409 proposal_outdated refreshes the list and warns, creating nothing more', async ({
      page,
      backend,
    }) => {
      const { travel, petId, today } = await tripSession(page, backend, lang);
      const view = planView(petId, today);
      travel.views[TRIP_ID] = view;
      const writes = await installTripWrites(page, view);
      const fresh = proposals(petId, today).slice(0, 1);
      writes.failNext = {
        status: 409,
        body: {
          code: 'RESOURCE_READ_ONLY',
          message: 'errors.readOnly',
          details: { reason: 'proposal_outdated', proposals: fresh },
        },
      };
      await page.goto(`/app/trips/${TRIP_ID}`);
      await page.getByRole('button', { name: v('reminders.open') }).click();
      const dialog = page.getByRole('dialog', { name: v('reminders.dialogTitle') });
      await dialog.getByRole('button', { name: v('reminders.confirmAll') }).click();
      await expect(dialog.getByText(v('reminders.outdated'))).toBeVisible();
      await expect(dialog.getByRole('checkbox')).toHaveCount(1);
    });
  });
}
