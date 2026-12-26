// Health timeline and record detail with mocked network [US-030] [FR-080] [FR-081] [FR-082] [FR-213] [NFR-022]
// [NFR-024]: category filters, date range and search (in the URL), the empty and "no match" states, the origin lines
// (manual and `ai-import`), the detail per category, the delete confirmation with the reminder question, FR and EN, axe
// (WCAG 2.1 A/AA) at 320 px and desktop (project matrix). Dates are relative to today in the account time zone.
import type { Page } from '@playwright/test';
import { recordBase, rid, timelineItem, shiftDay } from './fixtures/health-api.ts';
import { addPets, signInWithHealth, type HealthSession } from './fixtures/health-setup.ts';
import { expect, test, type Lang } from './fixtures/mock-cognito.ts';
import { expectNoAxeViolations, expectNoHorizontalScroll } from './fixtures/screens.ts';

async function checkPage(page: Page): Promise<void> {
  await expectNoHorizontalScroll(page);
  await expectNoAxeViolations(page, { pageStaysInUse: true });
}

const LONG =
  'Allergie alimentaire au poulet et au boeuf avec une très longue dénomination sans espace insécable';

/** One pet with five records on the timeline (one AI import). */
function seedTimeline(session: HealthSession): { petId: string } {
  const [rex] = addPets(session, 1);
  const petId = rex?.petId ?? '';
  const items = [
    timelineItem(1, 'medication', 'Amoxicilline', {
      subtitle: '1 tablet twice a day',
      status: 'active',
      hasReminder: true,
    }),
    timelineItem(2, 'visit', 'Check-up: Annual check', {
      subtitle: 'Dr Martin',
      status: 'planned',
      time: '10:30',
      hasReminder: true,
    }),
    timelineItem(3, 'condition', LONG, { status: 'active', origin: 'ai-import' }),
    timelineItem(4, 'vaccination', 'Rabies', {
      subtitle: 'Nobivac',
      status: 'up_to_date',
      hasReminder: true,
    }),
    timelineItem(5, 'antiparasitic', 'Internal (dewormer): Drontal'),
  ];
  session.health.timeline.set(petId, items);
  session.health.timelineResponder = (_pet, url) => {
    const cats = (url.searchParams.get('categories') ?? '').split(',').filter(Boolean);
    const q = (url.searchParams.get('q') ?? '').toLowerCase();
    const from = url.searchParams.get('from') ?? '';
    const to = url.searchParams.get('to') ?? '';
    return items.filter(
      (i) =>
        (cats.length === 0 || cats.includes(String(i.category))) &&
        (q === '' ||
          `${String(i.title)} ${typeof i.subtitle === 'string' ? i.subtitle : ''}`
            .toLowerCase()
            .includes(q)) &&
        (from === '' || String(i.date) >= from) &&
        (to === '' || String(i.date) <= to),
    );
  };
  return { petId };
}

for (const lang of ['en', 'fr'] as const satisfies readonly Lang[]) {
  const L = {
    en: {
      title: 'Health timeline',
      empty: 'No health record yet',
      noMatch: 'No record matches these filters',
      ai: 'Imported with AI',
    },
    fr: {
      title: 'Carnet de santé',
      empty: 'Aucune entrée de santé pour l’instant',
      noMatch: 'Aucune entrée ne correspond à ces filtres',
      ai: 'Importé avec l’IA',
    },
  }[lang];

  test.describe(`[US-030] timeline (${lang})`, () => {
    test(`[US-030] [FR-080] the timeline lists the records, newest first, with origin and reminder markers (${lang})`, async ({
      page,
      backend,
    }) => {
      const session = await signInWithHealth(page, backend, lang);
      const { petId } = seedTimeline(session);
      await page.goto(`/app/pets/${petId}/records`);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      const rows = page.locator('li.records-row');
      await expect(rows).toHaveCount(5);
      await expect(rows.nth(2).locator('.records-row__tag')).toHaveText(L.ai);
      await expect(rows.nth(2).getByText(LONG)).toBeVisible();
      await expect(rows.first().locator('a.records-row__title')).toHaveAttribute(
        'href',
        `/app/pets/${petId}/records/${rid(1)}`,
      );
      await checkPage(page);
    });

    test(`[US-030] [FR-080] nothing recorded: the empty state offers to add a record (${lang})`, async ({
      page,
      backend,
    }) => {
      const session = await signInWithHealth(page, backend, lang);
      const [rex] = addPets(session, 1);
      await page.goto(`/app/pets/${rex?.petId}/records`);
      await expect(page.getByRole('heading', { level: 2, name: L.empty })).toBeVisible();
      await expect(page.locator('a[href$="/records/new"]').first()).toBeVisible();
      await checkPage(page);
    });
  });
}

test.describe('[US-030] [FR-080] filters and search', () => {
  test('[US-030] [FR-080] a category chip filters the list and the URL keeps the filter', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    const { petId } = seedTimeline(session);
    await page.goto(`/app/pets/${petId}/records`);
    await expect(page.locator('li.records-row')).toHaveCount(5);
    const chip = page
      .getByRole('group', { name: 'Categories' })
      .getByRole('button', { name: 'Vaccination' });
    await chip.click();
    await expect(chip).toHaveAttribute('aria-pressed', 'true');
    await expect(page).toHaveURL(/categories=vaccination/);
    await expect(page.locator('li.records-row')).toHaveCount(1);
    await expect(page.getByRole('status').filter({ hasText: '1 record found.' })).toBeAttached();
    await page
      .getByRole('group', { name: 'Categories' })
      .getByRole('button', { name: 'Vet visit' })
      .click();
    await expect(page.locator('li.records-row')).toHaveCount(2);
    // Reload: the filter is read back from the URL.
    await page.reload();
    await expect(page.locator('li.records-row')).toHaveCount(2);
  });

  test('[US-030] [FR-080] search, then "No record matches these filters" and Clear filters', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    const { petId } = seedTimeline(session);
    await page.goto(`/app/pets/${petId}/records`);
    await expect(page.locator('li.records-row')).toHaveCount(5);
    await page.getByLabel('Search').fill('dr martin');
    await page.getByRole('button', { name: 'Apply' }).click();
    await expect(page).toHaveURL(/q=dr\+martin|q=dr%20martin/);
    await expect(page.locator('li.records-row')).toHaveCount(1);
    await page.getByLabel('Search').fill('zzzz-nothing');
    await page.getByRole('button', { name: 'Apply' }).click();
    await expect(
      page.getByRole('heading', { level: 2, name: 'No record matches these filters' }),
    ).toBeVisible();
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    await page.locator('.records-empty').getByRole('button', { name: 'Clear filters' }).click();
    await expect(page.locator('li.records-row')).toHaveCount(5);
    await expect(page).not.toHaveURL(/q=/);
  });

  test('[US-030] [FR-080] a date range filters by day and an inverted range cannot be applied', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    const { petId } = seedTimeline(session);
    await page.goto(`/app/pets/${petId}/records`);
    await expect(page.locator('li.records-row')).toHaveCount(5);
    const from = shiftDay(session.today, -2);
    const to = shiftDay(session.today, -1);
    await page.getByLabel('From').fill(from);
    await page.getByLabel('To').fill(to);
    await page.getByRole('button', { name: 'Apply' }).click();
    await expect(page).toHaveURL(new RegExp(`from=${from}`));
    await expect(page.locator('li.records-row')).toHaveCount(2);
    await page.getByLabel('To').fill(shiftDay(session.today, -4));
    await expect(page.getByRole('button', { name: 'Apply' })).toBeDisabled();
  });
});

test.describe('[US-030] [FR-081] [FR-213] origin lines', () => {
  test('[US-030] [FR-081] a manual record shows "Entered by you" with its dates', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    const [rex] = addPets(session, 1);
    const petId = rex?.petId ?? '';
    session.health.records.set(
      rid(4),
      recordBase(petId, 4, 'vaccination', {
        date: shiftDay(session.today, -100),
        valences: ['rabies'],
        product: 'Nobivac',
        validUntil: shiftDay(session.today, 200),
        vetName: 'Dr Martin',
      }),
    );
    await page.goto(`/app/pets/${petId}/records/${rid(4)}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Vaccination' })).toBeVisible();
    await expect(page.locator('.records-origin__text')).toContainText('Entered by you · created');
    await expect(page.getByText('Nobivac')).toBeVisible();
    await expect(page.getByText('No reminder')).toBeVisible();
    await checkPage(page);
  });

  test('[US-030] [FR-081] [FR-213] an ai-import record shows who confirmed it and links to the source document', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    const [rex] = addPets(session, 1);
    const petId = rex?.petId ?? '';
    session.health.records.set(
      rid(3),
      recordBase(petId, 3, 'condition', {
        name: LONG,
        conditionType: 'allergy',
        status: 'active',
        since: '2025-03',
        origin: {
          type: 'ai-import',
          importId: rid(40),
          confirmedAt: '2026-12-10T09:00:00Z',
          sourceDocumentId: rid(50),
        },
      }),
    );
    await page.goto(`/app/pets/${petId}/records/${rid(3)}`);
    await expect(page.locator('.records-origin__text')).toContainText(
      'Imported with AI, confirmed by you on',
    );
    await expect(page.getByRole('link', { name: 'View source document' })).toHaveAttribute(
      'href',
      `/app/pets/${petId}/documents/${rid(50)}`,
    );
    await expect(page.getByText(LONG).first()).toBeVisible();
    await checkPage(page);
  });

  test('[US-030] [FR-081] the detail of a missing record says so', async ({ page, backend }) => {
    const session = await signInWithHealth(page, backend);
    const [rex] = addPets(session, 1);
    await page.goto(`/app/pets/${rex?.petId}/records/${rid(77)}`);
    await expect(page.getByText('This record cannot be found.')).toBeVisible();
    await expectNoAxeViolations(page, { pageStaysInUse: true });
  });
});

test.describe('[US-030] [FR-082] delete', () => {
  async function openVaccination(
    session: HealthSession,
    page: Page,
    withReminder: boolean,
  ): Promise<string> {
    const [rex] = addPets(session, 1);
    const petId = rex?.petId ?? '';
    session.health.records.set(
      rid(4),
      recordBase(petId, 4, 'vaccination', {
        date: shiftDay(session.today, -100),
        valences: ['rabies'],
        product: 'Nobivac',
        version: 4,
        linkedReminders: withReminder
          ? [{ seriesId: rid(60), kind: 'reminder', state: 'active', managed: false }]
          : [],
      }),
    );
    session.health.timeline.set(petId, [timelineItem(9, 'visit', 'Other record')]);
    await page.goto(`/app/pets/${petId}/records/${rid(4)}`);
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    return petId;
  }

  test('[US-030] [FR-082] with an active reminder the dialog asks what to do and sends the choice', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    session.health.onWrite = (w) => (w.method === 'DELETE' ? { status: 204 } : undefined);
    const petId = await openVaccination(session, page, true);
    const dialog = page.getByRole('dialog', { name: 'Delete this record?' });
    await expect(
      dialog.getByText('This record has an active reminder. What should happen to it?'),
    ).toBeVisible();
    const confirm = dialog.getByRole('button', { name: 'Delete the record' });
    await expect(confirm).toBeDisabled();
    await dialog.getByLabel('Cancel the reminder').check();
    await expect(confirm).toBeEnabled();
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    await confirm.click();
    await expect(page).toHaveURL(new RegExp(`/app/pets/${petId}/records$`));
    await expect(page.getByText('Record deleted.')).toBeVisible();
    expect(session.health.writes).toHaveLength(1);
    expect(session.health.writes[0]?.query).toBe('reminders=cancel');
    expect(session.health.writes[0]?.headers['if-match']).toContain('4');
  });

  test('[US-030] [FR-082] keeping the reminder is sent as reminders=keep', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    session.health.onWrite = (w) => (w.method === 'DELETE' ? { status: 204 } : undefined);
    await openVaccination(session, page, true);
    const dialog = page.getByRole('dialog', { name: 'Delete this record?' });
    await dialog.getByLabel('Keep the reminder').check();
    await dialog.getByRole('button', { name: 'Delete the record' }).click();
    await expect(page.getByText('Record deleted.')).toBeVisible();
    expect(session.health.writes[0]?.query).toBe('reminders=keep');
  });

  test('[US-030] [FR-082] without a reminder there is no question, and Keep the record closes the dialog', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    session.health.onWrite = (w) => (w.method === 'DELETE' ? { status: 204 } : undefined);
    await openVaccination(session, page, false);
    const dialog = page.getByRole('dialog', { name: 'Delete this record?' });
    await expect(dialog.getByText('This record has an active reminder')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Keep the record' }).click();
    await expect(dialog).toBeHidden();
    expect(session.health.writes).toHaveLength(0);
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete the record' }).click();
    await expect(page.getByText('Record deleted.')).toBeVisible();
    expect(session.health.writes[0]?.query).toBe('');
  });

  test('[US-030] [FR-082] a 409 asks to reload instead of deleting a changed record', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    session.health.onWrite = (w) =>
      w.method === 'DELETE'
        ? { status: 409, body: { code: 'VERSION_CONFLICT', message: 'errors.conflict' } }
        : undefined;
    await openVaccination(session, page, false);
    const dialog = page.getByRole('dialog', { name: 'Delete this record?' });
    await dialog.getByRole('button', { name: 'Delete the record' }).click();
    await expect(
      dialog.getByText('This record changed on another device. Reload it'),
    ).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Delete the record' })).toBeDisabled();
    await dialog.getByRole('button', { name: 'Reload' }).click();
    await expect(dialog).toBeHidden();
  });

  test('[US-030] [FR-082] a large course answers 202 "deleting": the dialog says it is still running', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    session.health.onWrite = (w) =>
      w.method === 'DELETE' ? { status: 202, body: { status: 'deleting' } } : undefined;
    await openVaccination(session, page, false);
    const dialog = page.getByRole('dialog', { name: 'Delete this record?' });
    await dialog.getByRole('button', { name: 'Delete the record' }).click();
    await expect(
      dialog.getByText('The deletion is still running. Try again in a moment.'),
    ).toBeVisible();
  });
});
