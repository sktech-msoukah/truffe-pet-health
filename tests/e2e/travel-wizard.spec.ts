// Trip wizard and quick check with mocked network [US-052] [FR-158] [FR-159] [FR-165] [FR-167] [NFR-022] [NFR-024]
// (T037): the four steps, the quick check (nothing saved: no write request), the entry time field shown only when it
// applies (a dog and an echinococcus destination) and required when the animal does not travel directly, a destination
// not covered, validation by step, saving with an Idempotency-Key, and editing from the detail page (prefilled
// wizard, `PUT` with `If-Match`). FR and EN. Relative dates only; synthetic data only.
import { tr } from './fixtures/catalogue.ts';
import { shiftDay } from './fixtures/health-api.ts';
import { expect, test, type Lang } from './fixtures/mock-cognito.ts';
import {
  TRIP_ID,
  checkResult,
  entryOf,
  installTripWrites,
  notCoveredResult,
  planSummary,
  planView,
  tripSession,
} from './fixtures/travel-setup.ts';
import { expectNoAxeViolations, expectNoHorizontalScroll } from './fixtures/screens.ts';

for (const lang of ['en', 'fr'] as const satisfies readonly Lang[]) {
  const v = (key: string, p?: Record<string, string | number>): string =>
    tr(lang, 'travel', key, p);

  test.describe(`[US-052] [FR-158] trip wizard and quick check (${lang})`, () => {
    test('quick check: four steps, the time field for a dog, the result, and no trip is saved', async ({
      page,
      backend,
    }) => {
      const { travel, petId, today } = await tripSession(page, backend, lang);
      travel.checkResult = checkResult(petId, today);
      const entry = entryOf(today).date;
      await page.goto('/app/trips/check');
      await expect(
        page.getByRole('heading', { level: 1, name: v('wizard.quickTitle') }),
      ).toBeVisible();
      await expect(page.getByText(v('wizard.quickIntro'))).toBeVisible();
      await expect(page.getByRole('button', { name: v('wizard.save') })).toHaveCount(0);

      await page.getByLabel('Rex').check();
      await page.getByRole('button', { name: v('wizard.next') }).click();
      await page.getByLabel(v('wizard.fields.origin')).selectOption('FR');
      await page.getByLabel(v('wizard.fields.destination')).selectOption('IE');
      await expect(page.getByLabel(v('wizard.fields.directFromOrigin'))).toBeChecked();
      await page.getByRole('button', { name: v('wizard.next') }).click();
      await page.getByLabel(v('wizard.fields.entryDate')).fill(entry);
      await expect(page.getByLabel(v('wizard.fields.entryTime'))).toBeVisible();
      // The hint names the destination zone, without a nested parenthesis.
      await expect(page.locator('main')).toContainText('Dublin');
      await page.getByLabel(v('wizard.fields.entryTime')).fill('10:00');
      await page.getByRole('button', { name: v('wizard.next') }).click();
      await expect(page.locator('main')).toContainText(entry);
      await page.getByRole('button', { name: v('wizard.check') }).click();

      await expect(page.locator('.trip-checklist__overall')).toContainText(
        v('overall.action_needed'),
      );
      await expect(page.getByText(v('result.saveHint'))).toBeVisible();
      await expect(page.locator('main')).not.toContainText('{');
      const checks = travel.calls.filter(
        (c) => c.method === 'POST' && c.path === '/v1/travel-checks',
      );
      expect(checks).toHaveLength(1);
      expect(
        travel.calls.filter((c) => c.method === 'POST' && c.path === '/v1/travel-plans'),
      ).toHaveLength(0);
      await expectNoHorizontalScroll(page);
      await expectNoAxeViolations(page, { pageStaysInUse: true });
    });

    test('the entry time field is hidden when it does not apply (a cat) and when the destination has no rule', async ({
      page,
      backend,
    }) => {
      const { travel } = await tripSession(page, backend, lang, 2);
      travel.coverage = {
        ...travel.coverage,
        destinations: [
          { code: 'IE', zone: 'Europe/Dublin', echinococcus: true, nationalNotes: 0 },
          { code: 'DE', zone: 'Europe/Berlin', echinococcus: false, nationalNotes: 0 },
        ],
      };
      await page.goto('/app/trips/check');
      // Cat only, echinococcus destination: no time field.
      await page.getByLabel('Miso').check();
      await page.getByRole('button', { name: v('wizard.next') }).click();
      await page.getByLabel(v('wizard.fields.origin')).selectOption('FR');
      await page.getByLabel(v('wizard.fields.destination')).selectOption('IE');
      await page.getByRole('button', { name: v('wizard.next') }).click();
      await expect(page.getByLabel(v('wizard.fields.entryDate'))).toBeVisible();
      await expect(page.getByLabel(v('wizard.fields.entryTime'))).toHaveCount(0);
      // Dog, destination without the rule: no time field either.
      await page.getByRole('button', { name: v('wizard.back'), exact: true }).click();
      await page.getByRole('button', { name: v('wizard.back'), exact: true }).click();
      await page.getByLabel('Miso').uncheck();
      await page.getByLabel('Rex').check();
      await page.getByRole('button', { name: v('wizard.next') }).click();
      await page.getByLabel(v('wizard.fields.destination')).selectOption('DE');
      await expect(page.getByLabel(v('wizard.fields.directFromOrigin'))).toHaveCount(0);
      await page.getByRole('button', { name: v('wizard.next') }).click();
      await expect(page.getByLabel(v('wizard.fields.entryTime'))).toHaveCount(0);
      // Dog and IE: the field appears.
      await page.getByRole('button', { name: v('wizard.back'), exact: true }).click();
      await page.getByLabel(v('wizard.fields.destination')).selectOption('IE');
      await page.getByRole('button', { name: v('wizard.next') }).click();
      await expect(page.getByLabel(v('wizard.fields.entryTime'))).toBeVisible();
    });

    test('the entry time is required when the animal does not travel directly; steps validate before moving on', async ({
      page,
      backend,
    }) => {
      const { travel, today } = await tripSession(page, backend, lang);
      await page.goto('/app/trips/check');
      // No pet: stays on step 1 with the hint as the error.
      await page.getByRole('button', { name: v('wizard.next') }).click();
      await expect(page.getByRole('alert').first()).toBeVisible();
      await expect(page.getByLabel('Rex')).toBeVisible();
      await page.getByLabel('Rex').check();
      await page.getByRole('button', { name: v('wizard.next') }).click();
      await page.getByLabel(v('wizard.fields.origin')).selectOption('FR');
      await page.getByLabel(v('wizard.fields.destination')).selectOption('IE');
      await page.getByLabel(v('wizard.fields.directFromOrigin')).uncheck();
      await page.getByRole('button', { name: v('wizard.next') }).click();
      await page.getByLabel(v('wizard.fields.entryDate')).fill(entryOf(today).date);
      await expect(
        page.getByText(v('wizard.fields.entryTimeRequired'), { exact: false }),
      ).toBeVisible();
      await page.getByRole('button', { name: v('wizard.next') }).click();
      await expect(page.getByText(v('errors.entry_time_required')).first()).toBeVisible();
      // A past date is refused before any request.
      await page.getByLabel(v('wizard.fields.entryDate')).fill(shiftDay(today, -3));
      await page.getByLabel(v('wizard.fields.entryTime')).fill('10:00');
      await page.getByRole('button', { name: v('wizard.next') }).click();
      await expect(page.getByText(v('errors.date_in_past')).first()).toBeVisible();
      expect(travel.calls.filter((c) => c.path === '/v1/travel-checks')).toHaveLength(0);
    });

    test('[FR-159] a destination outside the rules is marked not covered and the result has no checklist', async ({
      page,
      backend,
    }) => {
      const { travel, today } = await tripSession(page, backend, lang);
      travel.checkResult = notCoveredResult(today);
      await page.goto('/app/trips/check');
      await page.getByLabel('Rex').check();
      await page.getByRole('button', { name: v('wizard.next') }).click();
      await page.getByLabel(v('wizard.fields.origin')).selectOption('FR');
      await page.getByLabel(v('wizard.fields.destination')).selectOption('US');
      await expect(page.getByText(v('notCovered.title')).first()).toBeVisible();
      await expect(page.getByText(v('notCovered.body'))).toBeVisible();
      await page.getByRole('button', { name: v('wizard.next') }).click();
      await page.getByLabel(v('wizard.fields.entryDate')).fill(entryOf(today).date);
      await page.getByRole('button', { name: v('wizard.next') }).click();
      await page.getByRole('button', { name: v('wizard.check') }).click();
      const result = page.locator('#trip-result-title').first();
      await expect(result).toBeVisible();
      await expect(page.locator('section[aria-labelledby="trip-result-title"]')).toContainText(
        v('notCovered.title'),
      );
      await expect(page.getByRole('link', { name: v('notCovered.link') }).first()).toHaveAttribute(
        'href',
        'https://food.ec.europa.eu/',
      );
      await expect(page.locator('.ui-checks__item')).toHaveCount(0);
    });

    test('plan mode saves with an Idempotency-Key and links to the saved trip', async ({
      page,
      backend,
    }) => {
      const { petId, today } = await tripSession(page, backend, lang);
      const saved = planView(petId, today, TRIP_ID, 'Ireland trip');
      const writes = await installTripWrites(page, saved);
      await page.goto('/app/trips/new');
      await expect(page.getByRole('heading', { level: 1, name: v('wizard.title') })).toBeVisible();
      await page.getByLabel('Rex').check();
      await page.getByRole('button', { name: v('wizard.next') }).click();
      await page.getByLabel(v('wizard.fields.origin')).selectOption('FR');
      await page.getByLabel(v('wizard.fields.destination')).selectOption('IE');
      await page.getByRole('button', { name: v('wizard.next') }).click();
      await page.getByLabel(v('wizard.fields.entryDate')).fill(entryOf(today).date);
      await page.getByLabel(v('wizard.fields.entryTime')).fill('10:00');
      await page.getByRole('button', { name: v('wizard.next') }).click();
      await page.getByLabel(v('wizard.fields.name')).fill('Ireland trip');
      await page.getByRole('button', { name: v('wizard.save') }).click();
      await expect(page.getByText(v('wizard.saved'))).toBeVisible();
      await expect(page.getByRole('link', { name: 'Ireland trip' })).toHaveAttribute(
        'href',
        `/app/trips/${TRIP_ID}`,
      );
      const posts = writes.callsTo('POST', /^\/v1\/travel-plans$/);
      expect(posts).toHaveLength(1);
      expect(posts[0]?.headers['idempotency-key']).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
      expect(posts[0]?.body).toMatchObject({
        name: 'Ireland trip',
        origin: 'FR',
        destination: 'IE',
        entryTime: '10:00',
      });
    });

    test('[FR-158] six pets are submitted together and an 11th tick shows the "up to 10 pets" alert', async ({
      page,
      backend,
    }) => {
      const { petId, today } = await tripSession(page, backend, lang, 11);
      const saved = planView(petId, today, TRIP_ID, 'Family trip');
      const writes = await installTripWrites(page, saved);
      await page.goto('/app/trips/new');
      const boxes = page.getByRole('checkbox');
      await expect(boxes).toHaveCount(11);
      // The 11th tick after ten is refused with a visible alert and is not ticked.
      for (let i = 0; i < 10; i += 1) await boxes.nth(i).check();
      await boxes
        .nth(10)
        .check({ force: true, noWaitAfter: true })
        .catch(() => undefined);
      await expect(
        page
          .getByRole('alert')
          .filter({ hasText: /\b10\b/ })
          .first(),
      ).toBeVisible();
      await expect(boxes.nth(10)).not.toBeChecked();
      // Back to six pets, then submit.
      for (let i = 6; i < 10; i += 1) await boxes.nth(i).uncheck();
      await expect(boxes.nth(5)).toBeChecked();
      await page.getByRole('button', { name: v('wizard.next') }).click();
      await page.getByLabel(v('wizard.fields.origin')).selectOption('FR');
      await page.getByLabel(v('wizard.fields.destination')).selectOption('IE');
      await page.getByRole('button', { name: v('wizard.next') }).click();
      await page.getByLabel(v('wizard.fields.entryDate')).fill(entryOf(today).date);
      await page.getByLabel(v('wizard.fields.entryTime')).fill('10:00');
      await page.getByRole('button', { name: v('wizard.next') }).click();
      await page.getByLabel(v('wizard.fields.name')).fill('Family trip');
      await page.getByRole('button', { name: v('wizard.save') }).click();
      await expect(page.getByText(v('wizard.saved'))).toBeVisible();
      const posts = writes.callsTo('POST', /^\/v1\/travel-plans$/);
      expect(posts).toHaveLength(1);
      expect((posts[0]?.body as { petIds: string[] }).petIds).toHaveLength(6);
    });

    test('[US-054] the edit link of the detail opens the wizard prefilled and saves with If-Match', async ({
      page,
      backend,
    }) => {
      const { travel, petId, today } = await tripSession(page, backend, lang);
      const view = planView(petId, today, TRIP_ID, 'Summer in Ireland', { version: 3 });
      travel.views[TRIP_ID] = view;
      travel.plans = [
        planSummary(petId, today, TRIP_ID, 'Summer in Ireland', 'action_needed', { version: 3 }),
      ];
      const writes = await installTripWrites(page, { ...view, name: 'Renamed', version: 4 });
      await page.goto(`/app/trips/${TRIP_ID}`);
      await page.getByRole('link', { name: v('detail.edit') }).click();
      await expect(page).toHaveURL(/\/app\/trips\/new$/);
      await expect(page.getByRole('checkbox', { name: 'Rex' })).toBeChecked();
      await page.getByRole('button', { name: v('wizard.next') }).click();
      await expect(page.locator('#trip-origin')).toHaveValue('FR');
      await expect(page.locator('#trip-destination')).toHaveValue('IE');
      await page.getByRole('button', { name: v('wizard.next') }).click();
      await expect(page.getByLabel(v('wizard.fields.entryDate'))).toHaveValue(entryOf(today).date);
      await expect(page.getByLabel(v('wizard.fields.entryTime'))).toHaveValue('10:00');
      await page.getByRole('button', { name: v('wizard.next') }).click();
      await expect(page.getByLabel(v('wizard.fields.name'))).toHaveValue('Summer in Ireland');
      await page.getByLabel(v('wizard.fields.name')).fill('Renamed');
      await page.getByRole('button', { name: v('wizard.save') }).click();
      await expect(page).toHaveURL(new RegExp(`/app/trips/${TRIP_ID}$`));
      const puts = writes.callsTo('PUT', new RegExp(`/v1/travel-plans/${TRIP_ID}$`));
      expect(puts).toHaveLength(1);
      expect(puts[0]?.headers['if-match']).toContain('3');
      expect(puts[0]?.body).toMatchObject({ name: 'Renamed', destination: 'IE' });
    });

    test('a 409 conflict on save shows the message and keeps the form', async ({
      page,
      backend,
    }) => {
      const { travel, petId, today } = await tripSession(page, backend, lang);
      const view = planView(petId, today);
      travel.views[TRIP_ID] = view;
      const writes = await installTripWrites(page, view);
      writes.failNext = {
        status: 409,
        body: {
          code: 'VERSION_CONFLICT',
          message: 'errors.versionConflict',
          details: { current: view },
        },
      };
      await page.goto(`/app/trips/${TRIP_ID}`);
      await page.getByRole('link', { name: v('detail.edit') }).click();
      for (let i = 0; i < 3; i += 1)
        await page.getByRole('button', { name: v('wizard.next') }).click();
      await page.getByRole('button', { name: v('wizard.save') }).click();
      await expect(page.getByText(v('errors.conflict'))).toBeVisible();
      await expect(page.getByLabel(v('wizard.fields.name'))).toBeVisible();
    });
  });
}
