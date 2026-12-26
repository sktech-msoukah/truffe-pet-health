// Dashboard with mocked network [US-018] [US-019] [FR-042] [FR-043] [FR-044] [FR-045] [NFR-002] [NFR-022] [NFR-024]:
// pet cards, needs attention with the quick actions (reminder, dose, appointment question), the next 30 days by
// week, the empty state, the error state, CLS <= 0.1 with 3 pets and 20 items, FR and EN, axe (WCAG 2.1 A/AA) at 320 px
// and desktop (project matrix). No clock is faked: dates are relative to today in the account time zone.
import type { Page } from '@playwright/test';
import { observeLayoutShift, readLayoutShift, CLS_BUDGET } from './fixtures/cls.ts';
import { rid, recordBase, shiftDay } from './fixtures/health-api.ts';
import {
  addPets,
  dashItem,
  signInWithHealth,
  type HealthSession,
} from './fixtures/health-setup.ts';
import { expect, test, type Lang } from './fixtures/mock-cognito.ts';
import { expectNoAxeViolations, expectNoHorizontalScroll } from './fixtures/screens.ts';

async function checkPage(page: Page): Promise<void> {
  await expectNoHorizontalScroll(page);
  await expectNoAxeViolations(page, { pageStaysInUse: true });
}

const LONG = 'Amoxicilline-acide-clavulanique-suspension-buvable-très-longue-dénomination';
const DOSAGE = '1 tablet twice a day with food, then half a tablet at night';

/** Seeds one pet with the four kinds of item the dashboard shows and loads `/app`. */
async function seedFull(session: HealthSession, page: Page): Promise<{ petId: string }> {
  const [rex, miso] = addPets(session, 2);
  const petId = rex?.petId ?? '';
  const other = miso?.petId ?? '';
  const dose = dashItem({
    id: 'd1',
    kind: 'dose',
    petId,
    title: LONG,
    dayOffset: 0,
    time: '20:00',
    recordId: rid(1),
    dosageText: DOSAGE,
  });
  const visit = dashItem({
    id: 'a2',
    kind: 'appointment',
    petId,
    title: 'Annual check',
    dayOffset: -1,
    time: '10:30',
    recordId: rid(2),
  });
  const reminder = dashItem({
    id: 'r3',
    kind: 'reminder',
    petId,
    title: 'Rabies booster',
    dayOffset: -3,
  });
  session.dashboard.dashboard = {
    today: session.today,
    hasArchivedPets: false,
    pets: [
      { petId, rabies: { status: 'unknown' }, overdueCount: 2, next: [dose, visit] },
      { petId: other, rabies: { status: 'unknown' }, overdueCount: 0, next: [] },
    ],
    needsAttention: [reminder, visit, dose],
    upcoming: [
      {
        weekStart: session.today,
        items: [
          dashItem({
            id: 'w4',
            kind: 'appointment',
            petId,
            title: 'Dental check',
            dayOffset: 3,
            time: '09:00',
            recordId: rid(2),
          }),
          dashItem({
            id: 'w5',
            kind: 'course',
            petId,
            title: 'Amoxicilline',
            dayOffset: 2,
            doseCount: 14,
            recordId: rid(1),
          }),
        ],
      },
    ],
  };
  await page.goto('/app');
  return { petId };
}

for (const lang of ['en', 'fr'] as const satisfies readonly Lang[]) {
  const L = {
    en: {
      attention: 'Needs attention',
      pets: 'My pets',
      upcoming: 'Next 30 days',
      welcome: 'Welcome to Truffe',
      addPet: 'Add a pet',
      count: '3 items need attention',
      rabies: 'Rabies validity: not computed yet',
      nothing: 'Nothing planned for now.',
      week: 'Week of',
      courseDoses: 'Amoxicilline: 14 doses this week',
      disc5: 'Dosage as prescribed by your vet. Truffe does not check or calculate doses.',
      overdue: '2 overdue',
      question: 'Did this appointment take place?',
    },
    fr: {
      attention: 'À traiter',
      pets: 'Mes animaux',
      upcoming: '30 prochains jours',
      welcome: 'Bienvenue sur Truffe',
      addPet: 'Ajouter un animal',
      count: '3 éléments à traiter',
      rabies: 'Validité de la rage : pas encore calculée',
      nothing: 'Rien de prévu pour l’instant.',
      week: 'Semaine du',
      courseDoses: 'Amoxicilline : 14 prises cette semaine',
      disc5:
        'Posologie telle que prescrite par votre vétérinaire. Truffe ne vérifie ni ne calcule les doses.',
      overdue: '2 en retard',
      question: 'Ce rendez-vous a-t-il eu lieu ?',
    },
  }[lang];

  test.describe(`[US-018] [US-019] dashboard (${lang})`, () => {
    test(`[US-019] [FR-045] [NFR-022] no pet: the empty state offers two actions (${lang})`, async ({
      page,
      backend,
    }) => {
      const session = await signInWithHealth(page, backend, lang);
      session.dashboard.dashboard = { ...session.dashboard.dashboard, pets: [] };
      await page.goto('/app');
      await expect(page.getByRole('heading', { level: 2, name: L.welcome })).toBeVisible();
      await expect(page.getByRole('link', { name: L.addPet })).toHaveAttribute(
        'href',
        '/app/pets/new',
      );
      await expect(page.locator('a[href="/app/imports/new"]')).toBeVisible();
      await checkPage(page);
    });

    test(`[US-018] [FR-042] [FR-043] [FR-044] [NFR-022] cards, needs attention and the weeks (${lang})`, async ({
      page,
      backend,
    }) => {
      const session = await signInWithHealth(page, backend, lang);
      const { petId } = await seedFull(session, page);
      await expect(page.getByRole('heading', { level: 2, name: L.attention })).toBeVisible();
      await expect(page.getByText(L.count)).toBeVisible();
      await expect(page.getByRole('heading', { level: 2, name: L.pets })).toBeVisible();
      await expect(page.getByRole('heading', { level: 2, name: L.upcoming })).toBeVisible();
      // One card per pet: name, rabies slot (unknown in 005), overdue count, next items, link to the profile.
      const rex = page
        .getByRole('article')
        .filter({ has: page.getByRole('heading', { name: 'Rex' }) });
      await expect(rex.getByText(L.rabies)).toBeVisible();
      await expect(rex.getByText(L.overdue)).toBeVisible();
      await expect(rex.locator('.dashboard-card__next-item')).toHaveCount(2);
      await expect(rex.locator('a.dashboard-card__link')).toHaveAttribute(
        'href',
        `/app/pets/${petId}`,
      );
      const miso = page
        .getByRole('article')
        .filter({ has: page.getByRole('heading', { name: 'Miso' }) });
      await expect(miso.getByText(L.nothing)).toBeVisible();
      // A dose shows its dosage verbatim with DISC-5 next to it; a long name must not overflow.
      const doseRow = page.locator('li.dashboard-item[data-kind="dose"]');
      await expect(doseRow.getByText(DOSAGE)).toBeVisible();
      await expect(doseRow.getByText(L.disc5)).toBeVisible();
      await expect(doseRow.getByText(LONG)).toBeVisible();
      // The appointment shows the question; the week group lists the course once with its dose count.
      await expect(
        page.locator('li.dashboard-item[data-kind="appointment"]').getByText(L.question),
      ).toBeVisible();
      await expect(page.locator('.dashboard-week').getByText(L.courseDoses)).toBeVisible();
      await expect(
        page.locator('.dashboard-week').getByRole('heading', { name: new RegExp(L.week) }),
      ).toBeVisible();
      await checkPage(page);
    });
  });
}

test.describe('[US-018] [FR-043] quick actions', () => {
  test('[US-018] [FR-043] Given and Skipped on a dose call the occurrence routes and announce the result', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    await seedFull(session, page);
    const group = page.getByRole('group', { name: `Actions for ${LONG}` });
    await expect(group.getByRole('button', { name: 'Given' })).toBeVisible();
    await expect(group.getByRole('button', { name: 'Skipped' })).toBeVisible();
    await expect(group.getByRole('button', { name: 'Open course' })).toBeVisible();
    await group.getByRole('button', { name: 'Given' }).click();
    await expect(
      page.getByRole('status').filter({ hasText: 'Dose recorded as given.' }),
    ).toBeAttached();
    expect(session.occurrences.callsTo('done')).toHaveLength(1);
    expect(session.occurrences.callsTo('done')[0]?.headers['idempotency-key']).toBeTruthy();
    await page
      .getByRole('group', { name: `Actions for ${LONG}` })
      .getByRole('button', { name: 'Skipped' })
      .click();
    await expect(
      page.getByRole('status').filter({ hasText: 'Dose recorded as skipped.' }),
    ).toBeAttached();
    const skip = session.occurrences.callsTo('skip');
    expect(skip).toHaveLength(1);
    expect(skip[0]?.headers['if-match']).toContain('1');
  });

  test('[US-018] [FR-043] a failed action shows an alert and keeps the item', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    await seedFull(session, page);
    session.occurrences.failNext = 503;
    await page
      .getByRole('group', { name: `Actions for ${LONG}` })
      .getByRole('button', { name: 'Given' })
      .click();
    await expect(
      page.getByRole('alert').filter({ hasText: 'The action failed. Try again.' }),
    ).toBeVisible();
    await expect(page.locator('li.dashboard-item[data-kind="dose"]')).toBeVisible();
  });

  test('[US-018] [FR-043] Done on a vaccination reminder offers the health record entry, prefilled', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    const { petId } = await seedFull(session, page);
    session.occurrences.donePrefill = {
      petId,
      category: 'vaccination',
      date: session.today,
      title: 'Rabies booster',
    };
    await page
      .getByRole('group', { name: 'Actions for Rabies booster' })
      .getByRole('button', { name: 'Done' })
      .click();
    await expect(page.getByText('Save to the health record?')).toBeVisible();
    await page.getByRole('button', { name: 'Prepare the entry' }).click();
    await expect(page).toHaveURL(new RegExp(`/app/pets/${petId}/records/new$`));
    await expect(
      page.getByText('Prepared from your reminder “Rabies booster”. Check it, then save.'),
    ).toBeVisible();
    await expect(page.getByLabel('Vaccine')).toHaveValue('Rabies booster');
  });

  test('[US-018] [FR-043] Yes on a past appointment opens the prefilled completion dialog on the record', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    const { petId } = await seedFull(session, page);
    session.health.records.set(
      rid(2),
      recordBase(petId, 2, 'visit', {
        status: 'planned',
        date: shiftDay(session.today, -1),
        time: '10:30',
        visitType: 'check_up',
        reason: 'Annual check',
        vetName: 'Dr Martin',
        clinic: 'Clinique du Parc',
        linkedReminders: [
          { seriesId: rid(9), kind: 'appointment', state: 'active', managed: true },
        ],
        version: 3,
      }),
    );
    await page
      .getByRole('group', { name: 'Actions for Annual check' })
      .first()
      .getByRole('button', { name: 'Yes' })
      .click();
    await expect(page).toHaveURL(new RegExp(`/app/pets/${petId}/records/${rid(2)}$`));
    const dialog = page.getByRole('dialog', { name: 'Confirm the visit' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel('Type of visit')).toHaveValue('check_up');
    await expect(dialog.getByLabel('Vet')).toHaveValue('Dr Martin');
    await expect(dialog.getByLabel('Clinic')).toHaveValue('Clinique du Parc');
    await expect(dialog.getByLabel('Reason')).toHaveValue('Annual check');
  });

  test('[US-018] [FR-043] No on a past appointment cancels it with the record version', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    const { petId } = await seedFull(session, page);
    session.health.records.set(
      rid(2),
      recordBase(petId, 2, 'visit', {
        status: 'planned',
        visitType: 'check_up',
        version: 3,
        time: '10:30',
      }),
    );
    session.health.onWrite = (w) =>
      w.action === 'cancel'
        ? { status: 200, body: recordBase(petId, 2, 'visit', { status: 'cancelled', version: 4 }) }
        : undefined;
    await page
      .getByRole('group', { name: 'Actions for Annual check' })
      .first()
      .getByRole('button', { name: 'No' })
      .click();
    await expect(
      page.getByRole('status').filter({ hasText: 'Appointment cancelled.' }),
    ).toBeAttached();
    expect(session.health.writes).toHaveLength(1);
    expect(session.health.writes[0]?.headers['if-match']).toContain('3');
  });

  test('[US-018] [FR-043] Open course goes to the record', async ({ page, backend }) => {
    const session = await signInWithHealth(page, backend);
    const { petId } = await seedFull(session, page);
    session.health.records.set(
      rid(1),
      recordBase(petId, 1, 'medication', {
        medication: LONG,
        dosageText: DOSAGE,
        start: session.today,
      }),
    );
    await page
      .getByRole('group', { name: `Actions for ${LONG}` })
      .getByRole('button', { name: 'Open course' })
      .click();
    await expect(page).toHaveURL(new RegExp(`/app/pets/${petId}/records/${rid(1)}$`));
  });
});

test.describe('[US-018] error state', () => {
  test('[US-018] [NFR-022] a failed load shows the error with a retry that recovers', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    const [rex] = addPets(session, 1);
    session.dashboard.dashboard = {
      today: session.today,
      hasArchivedPets: false,
      needsAttention: [],
      upcoming: [],
      pets: [{ petId: rex?.petId ?? '', rabies: { status: 'unknown' }, overdueCount: 0, next: [] }],
    };
    // Always 503 (the client retries) until the flag is cleared.
    let down = true;
    await page.route(/[/]v1[/]dashboard([?].*)?$/, async (route) => {
      if (route.request().method() === 'OPTIONS' || !down) return route.fallback();
      return route.fulfill({
        status: 503,
        headers: {
          'access-control-allow-origin': route.request().headers().origin ?? '*',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ code: 'SERVICE_UNAVAILABLE', message: 'errors.serviceUnavailable' }),
      });
    });
    await page.goto('/app');
    await expect(
      page.getByText('Your home could not be loaded. Check your connection and try again.'),
    ).toBeVisible();
    await checkPage(page);
    down = false;
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByRole('heading', { level: 2, name: 'My pets' })).toBeVisible();
  });
});

test.describe('[NFR-002] layout stability', () => {
  test('[NFR-002] [US-018] CLS stays within 0.1 with 3 pets and 20 items', async ({
    page,
    backend,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'Layout-shift entries exist in Chromium only');
    await observeLayoutShift(page);
    const session = await signInWithHealth(page, backend);
    const pets = addPets(session, 3);
    const items = Array.from({ length: 20 }, (_, i) => {
      const petId = pets[i % 3]?.petId ?? '';
      return dashItem({
        id: `x${i + 1}`,
        kind: i % 3 === 0 ? 'dose' : i % 3 === 1 ? 'reminder' : 'appointment',
        petId,
        title: i % 3 === 0 ? LONG : `Item number ${i + 1}`,
        dayOffset: i < 12 ? -((i % 4) + 1) : 0,
        time: '08:30',
        recordId: rid(10 + i),
        dosageText: i % 3 === 0 ? DOSAGE : undefined,
      });
    });
    session.dashboard.dashboard = {
      today: session.today,
      hasArchivedPets: false,
      pets: pets.map((p, i) => ({
        petId: p.petId,
        rabies: { status: 'unknown' },
        overdueCount: 3,
        next: items.filter((_, k) => k % 3 === i).slice(0, 3),
      })),
      needsAttention: items,
      upcoming: [{ weekStart: session.today, items: items.slice(0, 5) }],
    };
    await page.goto('/app');
    await expect(page.getByRole('heading', { level: 2, name: 'Needs attention' })).toBeVisible();
    await expect(page.locator('li.dashboard-item')).toHaveCount(20);
    await expect(page.locator('.ui-skeleton')).toHaveCount(0);
    expect(await readLayoutShift(page)).toBeLessThanOrEqual(CLS_BUDGET);
    await expectNoHorizontalScroll(page);
  });
});
