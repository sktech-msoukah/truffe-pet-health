// Trips list, detail, dashboard card, calendar item and notification with mocked network [US-054] [US-018] [US-031]
// [US-036] [FR-164] [FR-046] [FR-172] [NFR-022] [NFR-024] (T037): empty list, upcoming and past tabs with their status
// in words, "Show more" (cursor), detail (dates, past trips read-only, archived pet, not found), delete with
// confirmation (If-Match, cancel sends nothing) and its 409 conflict, the Trips card of the dashboard (always
// visible), the calendar trip item (and no "Nothing planned" when trips exist) and `trip_result_changed`.
import { tr } from './fixtures/catalogue.ts';
import { expect, test, type Lang } from './fixtures/mock-cognito.ts';
import { jsonRoute } from './fixtures/travel-setup.ts';
import {
  TRIP_ID,
  TRIP_ID_2,
  TRIP_ID_3,
  dashboardTrips,
  installTripWrites,
  planSummary,
  planView,
  setDashboardTrips,
  tripSession,
} from './fixtures/travel-setup.ts';
import { tripResultChangedNotification } from './fixtures/travel-api.ts';
import { expectNoAxeViolations, expectNoHorizontalScroll } from './fixtures/screens.ts';
import { API_ORIGIN } from './fixtures/mock-cognito.ts';

const region = (lang: Lang, code: string): string =>
  new Intl.DisplayNames([lang], { type: 'region' }).of(code) ?? code;

for (const lang of ['en', 'fr'] as const satisfies readonly Lang[]) {
  const v = (key: string, p?: Record<string, string | number>): string =>
    tr(lang, 'travel', key, p);

  test.describe(`[US-054] [FR-164] trips list and detail (${lang})`, () => {
    test('empty list, then upcoming and past tabs with the status in words', async ({
      page,
      backend,
    }) => {
      const { travel, petId, today } = await tripSession(page, backend, lang);
      await page.goto('/app/trips');
      await expect(page.getByRole('heading', { level: 1, name: v('list.title') })).toBeVisible();
      await expect(page.getByText(v('list.empty'))).toBeVisible();
      await expect(page.getByRole('link', { name: v('list.plan') })).toHaveAttribute(
        'href',
        '/app/trips/new',
      );
      await expect(page.getByRole('link', { name: v('list.quickCheck') })).toHaveAttribute(
        'href',
        '/app/trips/check',
      );

      travel.plans = [
        planSummary(petId, today, TRIP_ID, 'Summer in Ireland', 'action_needed'),
        planSummary(petId, today, TRIP_ID_2, 'Weekend', 'pass'),
        planSummary(petId, today, TRIP_ID_3, 'Norway', 'cannot_determine'),
      ];
      await page.route(
        new RegExp(`^${API_ORIGIN.replace(/[.]/g, '[.]')}/v1/travel-plans[?]scope=past`),
        (route) =>
          jsonRoute(route, 200, {
            items: [planSummary(petId, today, TRIP_ID_3, 'Old trip', 'pass', { past: true })],
            nextCursor: null,
          }),
      );
      await page.reload();
      const items = page.locator('.trips-list__item');
      await expect(items).toHaveCount(3);
      await expect(items.nth(0)).toContainText('Summer in Ireland');
      await expect(items.nth(0)).toContainText(v('overall.action_needed'));
      await expect(items.nth(1)).toContainText(v('overall.pass'));
      await expect(items.nth(2)).toContainText(v('overall.cannot_determine'));
      await expect(items.nth(0)).toContainText(region(lang, 'IE'));
      await expect(page.getByRole('button', { name: v('list.upcoming') })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await expectNoHorizontalScroll(page);
      await expectNoAxeViolations(page, { pageStaysInUse: true });

      await page.getByRole('button', { name: v('list.past') }).click();
      await expect(items).toHaveCount(1);
      await expect(items.first()).toContainText('Old trip');
      await expect(items.first()).toContainText(v('list.pastLabel'));
    });

    test('"Show more" loads the next page by cursor; an error offers a retry', async ({
      page,
      backend,
    }) => {
      const { petId, today } = await tripSession(page, backend, lang);
      const calls: string[] = [];
      let failFirst = true;
      await page.route(
        new RegExp(`^${API_ORIGIN.replace(/[.]/g, '[.]')}/v1/travel-plans[?]`),
        async (route) => {
          const url = new URL(route.request().url());
          calls.push(url.search);
          if (failFirst) {
            failFirst = false;
            return jsonRoute(route, 400, {
              code: 'VALIDATION_ERROR',
              message: 'errors.validation',
            });
          }
          const cursor = url.searchParams.get('cursor');
          return jsonRoute(route, 200, {
            items: [
              planSummary(
                petId,
                today,
                cursor ? TRIP_ID_2 : TRIP_ID,
                cursor ? 'Second page' : 'First page',
                'pass',
              ),
            ],
            nextCursor: cursor ? null : 'cursor-1',
          });
        },
      );
      await page.goto('/app/trips');
      await expect(page.getByText(v('list.error'))).toBeVisible({ timeout: 25_000 });
      await page.getByRole('button', { name: v('retry') }).click();
      await expect(page.locator('.trips-list__item')).toHaveCount(1);
      await page.getByRole('button', { name: v('list.loadMore') }).click();
      await expect(page.locator('.trips-list__item')).toHaveCount(2);
      await expect(page.getByRole('button', { name: v('list.loadMore') })).toHaveCount(0);
      expect(calls.some((c) => c.includes('cursor=cursor-1'))).toBe(true);
    });

    test('detail: title, dates, edit link; a past trip is read-only; an unknown trip says so', async ({
      page,
      backend,
    }) => {
      const { travel, petId, today } = await tripSession(page, backend, lang);
      travel.views[TRIP_ID] = planView(petId, today, TRIP_ID, 'Summer in Ireland', {
        pets: [{ petId, name: 'Rex', species: 'dog', status: 'archived' }],
      });
      travel.views[TRIP_ID_2] = planView(petId, today, TRIP_ID_2, 'Old', { past: true });
      await page.goto(`/app/trips/${TRIP_ID}`);
      await expect(
        page.getByRole('heading', {
          level: 1,
          name: v('detail.title', { destination: region(lang, 'IE') }),
        }),
      ).toBeVisible();
      await expect(page.getByText('Summer in Ireland').first()).toBeVisible();
      await expect(page.getByText(v('detail.archivedPets'))).toBeVisible();
      await expect(page.getByRole('link', { name: v('detail.edit') })).toBeVisible();
      await expect(page.getByRole('button', { name: v('detail.delete') })).toBeVisible();

      await page.goto(`/app/trips/${TRIP_ID_2}`);
      await expect(page.getByText(v('detail.pastReadOnly'))).toBeVisible();
      await expect(page.getByRole('link', { name: v('detail.edit') })).toHaveCount(0);
      await expect(page.getByRole('button', { name: v('detail.delete') })).toHaveCount(0);

      await page.goto(`/app/trips/${TRIP_ID_3}`);
      await expect(page.getByText(v('detail.notFound'))).toBeVisible();
      await expect(page.getByRole('link', { name: v('detail.back') })).toHaveAttribute(
        'href',
        '/app/trips',
      );
    });

    test('delete: cancel sends nothing; confirm sends DELETE with If-Match and returns to the list', async ({
      page,
      backend,
    }) => {
      const { travel, petId, today } = await tripSession(page, backend, lang);
      travel.views[TRIP_ID] = planView(petId, today, TRIP_ID, 'Summer', { version: 5 });
      const writes = await installTripWrites(page, travel.views[TRIP_ID] ?? {});
      await page.goto(`/app/trips/${TRIP_ID}`);
      await page.getByRole('button', { name: v('detail.delete') }).click();
      const dialog = page.getByRole('dialog', { name: v('detail.delete') });
      await expect(dialog.getByText(v('detail.deleteConfirm'))).toBeVisible();
      await dialog.getByRole('button', { name: v('detail.cancel') }).click();
      await expect(dialog).toBeHidden();
      expect(writes.callsTo('DELETE', /./)).toHaveLength(0);

      await page.getByRole('button', { name: v('detail.delete') }).click();
      await dialog.getByRole('button', { name: v('detail.deleteYes') }).click();
      await expect(page).toHaveURL(/\/app\/trips$/);
      await expect(page.getByText(v('detail.deleted'))).toBeVisible();
      const deletes = writes.callsTo('DELETE', new RegExp(`/v1/travel-plans/${TRIP_ID}$`));
      expect(deletes).toHaveLength(1);
      expect(deletes[0]?.headers['if-match']).toContain('5');
    });

    test('delete with a 409 conflict shows the conflict dialog and stays on the trip', async ({
      page,
      backend,
    }) => {
      const { travel, petId, today } = await tripSession(page, backend, lang);
      travel.views[TRIP_ID] = planView(petId, today);
      const writes = await installTripWrites(page, travel.views[TRIP_ID] ?? {});
      writes.failNext = {
        status: 409,
        body: { code: 'VERSION_CONFLICT', message: 'errors.versionConflict' },
      };
      await page.goto(`/app/trips/${TRIP_ID}`);
      await page.getByRole('button', { name: v('detail.delete') }).click();
      await page
        .getByRole('dialog', { name: v('detail.delete') })
        .getByRole('button', { name: v('detail.deleteYes') })
        .click();
      const conflict = page.getByRole('dialog', { name: v('errors.conflict') });
      await expect(conflict).toBeVisible();
      await conflict.getByRole('button', { name: v('retry') }).click();
      await expect(conflict).toBeHidden();
      await expect(page).toHaveURL(new RegExp(`/app/trips/${TRIP_ID}$`));
    });
  });

  test.describe(`[US-018] [US-031] [US-036] dashboard, calendar, notification (${lang})`, () => {
    test('the Trips card is always visible: empty message and "Plan a trip", then the trips with their status', async ({
      page,
      backend,
    }) => {
      const { session, petId } = await tripSession(page, backend, lang);
      const d = (key: string, p?: Record<string, string | number>): string =>
        tr(lang, 'dashboard', key, p);
      setDashboardTrips(session, petId, [], 0);
      await page.goto('/app');
      const card = page.locator('section.dashboard-trips');
      await expect(card.getByRole('heading', { name: d('tripsCard.title') })).toBeVisible();
      await expect(card.getByText(d('tripsCard.empty'))).toBeVisible();
      await expect(card.getByRole('link', { name: d('tripsCard.plan') })).toHaveAttribute(
        'href',
        '/app/trips/new',
      );

      const { trips, tripsTotal } = dashboardTrips(petId, session.today);
      setDashboardTrips(session, petId, trips, tripsTotal + 2);
      await page.reload();
      await expect(card.locator('.dashboard-trips__item')).toHaveCount(3);
      await expect(card.locator('.dashboard-trips__item').first()).toContainText(
        v('overall.action_needed'),
      );
      await expect(card.locator('.dashboard-trips__item').first()).toContainText(
        d('tripsCard.stale'),
      );
      await expect(card.locator('.dashboard-trips__item').nth(1)).toContainText(v('overall.pass'));
      await expect(card.getByRole('link', { name: 'Summer in Ireland' })).toHaveAttribute(
        'href',
        `/app/trips/${TRIP_ID}`,
      );
      await expect(
        card.getByRole('link', {
          name: lang === 'en' ? 'All trips (5)' : /^Tous les voyages \(5\)$/,
        }),
      ).toHaveAttribute('href', '/app/trips');
      await expectNoAxeViolations(page, { pageStaysInUse: true });
    });

    test('the calendar shows the trip, with its status and a link, and no "Nothing planned"', async ({
      page,
      backend,
    }) => {
      const { session, petId } = await tripSession(page, backend, lang);
      const c = (key: string): string => tr(lang, 'calendar', key);
      await page.goto('/app/calendar');
      await expect(page.getByText(c('empty.title'))).toBeVisible();
      const { trips } = dashboardTrips(petId, session.today);
      session.reminders.trips = trips.map((t) => ({
        tripId: t.tripId,
        name: t.name,
        destination: t.destination,
        entryDate: t.entryDate,
        entryTime: t.entryTime,
        returnDate: t.returnDate,
        overall: t.overall,
        petIds: t.petIds,
      }));
      await page.reload();
      const item = page.locator('.calendar-trip').first();
      await expect(item).toBeVisible();
      await expect(item).toContainText('Summer in Ireland');
      await expect(item).toContainText(v('overall.action_needed'));
      await expect(item.getByRole('link', { name: c('trip.openChecklist') })).toHaveAttribute(
        'href',
        `/app/trips/${TRIP_ID}`,
      );
      await expect(page.getByText(c('empty.title'))).toHaveCount(0);
      await expectNoAxeViolations(page, { pageStaysInUse: true });
    });

    test('a trip_result_changed notification names the destination and both results and links to the trip', async ({
      page,
      backend,
    }) => {
      const { session } = await tripSession(page, backend, lang);
      session.reminders.addNotification(tripResultChangedNotification(TRIP_ID));
      await page.goto('/app/notifications');
      const note = page.locator('[data-type="trip_result_changed"]');
      await expect(note).toBeVisible();
      await expect(note).toContainText(
        tr(lang, 'notifications', 'tripResultChanged.title', { destination: region(lang, 'IE') }),
      );
      await expect(note).toContainText(v('overall.pass'));
      await expect(note).toContainText(v('overall.action_needed'));
      await expect(
        note.getByRole('link', { name: tr(lang, 'notifications', 'tripResultChanged.open') }),
      ).toHaveAttribute('href', `/app/trips/${TRIP_ID}`);
      await expectNoAxeViolations(page, { pageStaysInUse: true });
    });
  });
}
