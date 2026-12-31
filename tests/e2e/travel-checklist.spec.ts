// Trip checklist with mocked network [US-052] [US-053] [FR-160] [FR-161] [FR-162] [FR-163] [FR-166] [FR-170] [NFR-022]
// [NFR-024] (T037): every status in words with its sentence (FR and EN), the deadlines in the destination zone, the
// actions (a link where the data is entered, plain text for the vet), the legal basis with its version, the stale rule
// warning, "not covered", and the history. Rendered through the trip detail page. Synthetic data only.
import { tr } from './fixtures/catalogue.ts';
import { expect, test, type Lang } from './fixtures/mock-cognito.ts';
import { expectNoAxeViolations, expectNoHorizontalScroll } from './fixtures/screens.ts';
import {
  TRIP_ID,
  checkResult,
  notCoveredResult,
  planSummary,
  planView,
  tripSession,
} from './fixtures/travel-setup.ts';

for (const lang of ['en', 'fr'] as const satisfies readonly Lang[]) {
  const v = (key: string, p?: Record<string, string | number>): string =>
    tr(lang, 'travel', key, p);
  /** Fixed start of a sentence that has `{placeholders}`. */
  const head = (key: string): string => v(key).split('{')[0] ?? '';

  test.describe(`[US-052] [US-053] checklist (${lang})`, () => {
    test('each status is a word with its sentence; actions, deadlines, legal basis and the stale warning', async ({
      page,
      backend,
    }) => {
      const { travel, petId, today } = await tripSession(page, backend, lang);
      travel.views[TRIP_ID] = planView(petId, today);
      await page.goto(`/app/trips/${TRIP_ID}`);
      const checklist = page.locator('.trip-checklist').first();
      await expect(checklist.locator('.trip-checklist__overall')).toContainText(
        v('overall.action_needed'),
      );
      await expect(
        checklist.getByRole('heading', { name: v('result.pet', { name: 'Rex' }) }),
      ).toBeVisible();
      await expect(checklist.getByRole('heading', { name: v('result.tripItems') })).toBeVisible();

      const rows = checklist.locator('.ui-checks__item');
      const row = (kind: string) => rows.filter({ hasText: v(`item.kind.${kind}`) }).first();
      await expect(row('identification')).toContainText(v('status.pass'));
      await expect(row('identification')).toContainText(v('item.identification.pass'));
      await expect(row('count')).toContainText(v('status.pass'));
      await expect(row('rabies_return')).toContainText(v('status.action_needed'));
      await expect(row('rabies_return')).toContainText(
        head('item.rabies_return.rabies_expires_during_stay'),
      );
      await expect(row('echinococcus')).toContainText(head('item.echinococcus.missing'));
      await expect(row('passport')).toContainText(v('status.fail'));
      await expect(row('passport')).toContainText(v('item.passport.missing'));
      await expect(row('young')).toContainText(v('status.cannot_determine'));
      await expect(row('young')).toContainText(head('item.young.within_wait'));
      await expect(row('species')).toContainText(v('status.not_required'));

      // Echinococcus: two deadlines in the destination zone, a link to record the treatment, plain text for the vet.
      const ech = row('echinococcus');
      await expect(ech.locator('.trip-item__deadlines li')).toHaveCount(2);
      await expect(ech.locator('.trip-item__deadlines')).toContainText(
        head('deadline.window_start'),
      );
      await expect(ech.locator('.trip-item__deadlines')).toContainText(head('deadline.window_end'));
      await expect(ech.getByRole('link', { name: v('action.record_treatment') })).toHaveAttribute(
        'href',
        `/app/pets/${petId}/records/new`,
      );
      await expect(ech.getByRole('link', { name: v('action.discuss_with_vet') })).toHaveCount(0);
      await expect(ech.locator('.trip-item__actions')).toContainText(v('action.discuss_with_vet'));
      await expect(
        row('passport').getByRole('link', { name: v('action.add_passport') }),
      ).toHaveAttribute('href', `/app/pets/${petId}/edit`);

      // Legal basis with the version and the official source link; the stale rule shows the warning.
      await expect(ech.locator('.trip-item__legal')).toContainText('Regulation (EU) 576/2013');
      await expect(ech.locator('.trip-item__legal')).toContainText(
        v('rules.version', { version: '2026.1' }),
      );
      await expect(
        ech.locator('.trip-item__legal').getByRole('link', { name: 'EUR-Lex 576/2013' }),
      ).toHaveAttribute('href', 'https://eur-lex.europa.eu/eli/reg/2013/576/oj');
      await expect(ech.getByText(tr(lang, 'rules', 'stale.warning'))).toBeVisible();
      await expectNoHorizontalScroll(page);
      await expectNoAxeViolations(page, { pageStaysInUse: true });
    });

    test('[FR-170] without a stale rule there is no warning', async ({ page, backend }) => {
      const { travel, petId, today } = await tripSession(page, backend, lang);
      travel.views[TRIP_ID] = planView(petId, today, TRIP_ID, 'Summer', {
        result: checkResult(petId, today, 'action_needed', false),
      });
      await page.goto(`/app/trips/${TRIP_ID}`);
      await expect(page.locator('.trip-checklist__overall')).toBeVisible();
      await expect(page.getByText(tr(lang, 'rules', 'stale.warning'))).toHaveCount(0);
    });

    test('[FR-159] a result "not covered" shows the notice and the official link, and no checklist', async ({
      page,
      backend,
    }) => {
      const { travel, petId, today } = await tripSession(page, backend, lang);
      travel.views[TRIP_ID] = planView(petId, today, TRIP_ID, 'Elsewhere', {
        destination: 'US',
        result: notCoveredResult(today),
        deadlineProposals: [],
      });
      await page.goto(`/app/trips/${TRIP_ID}`);
      await expect(page.locator('.trip-checklist__overall')).toContainText(
        v('overall.not_covered'),
      );
      await expect(page.getByText(v('notCovered.title')).first()).toBeVisible();
      await expect(page.getByRole('link', { name: v('notCovered.link') })).toHaveAttribute(
        'href',
        'https://food.ec.europa.eu/',
      );
      await expect(page.locator('.ui-checks__item')).toHaveCount(0);
    });

    test('[FR-170] rules not published: "Rules being verified" and no result', async ({
      page,
      backend,
    }) => {
      const { travel, petId, today } = await tripSession(page, backend, lang);
      travel.views[TRIP_ID] = planView(petId, today, TRIP_ID, 'Summer', {
        result: {
          ...checkResult(petId, today),
          overall: 'cannot_determine',
          reason: 'rules_unavailable',
          rules: null,
          tripItems: [],
          pets: [],
        },
      });
      await page.goto(`/app/trips/${TRIP_ID}`);
      await expect(page.getByText(v('rulesUnavailable.title'))).toBeVisible();
      await expect(page.locator('.ui-checks__item')).toHaveCount(0);
    });

    test('[US-054] the history lists the stored results with their trigger', async ({
      page,
      backend,
    }) => {
      const { travel, petId, today } = await tripSession(page, backend, lang);
      travel.views[TRIP_ID] = planView(petId, today);
      travel.plans = [planSummary(petId, today, TRIP_ID, 'Summer in Ireland', 'action_needed')];
      travel.history = [
        {
          ...checkResult(petId, today),
          trigger: 'create',
          resultHash: 'a'.repeat(64),
          engineVersion: '1.0.0',
        },
      ];
      await page.goto(`/app/trips/${TRIP_ID}`);
      await expect(page.getByRole('heading', { name: v('history.title') })).toBeVisible();
      await expect(page.getByText(v('history.trigger.create'))).toBeVisible();
    });
  });
}
