// Record forms with mocked network [US-024] [US-025] [US-026] [US-027] [US-028] [US-029] [FR-062..FR-078] [FR-213]
// [NFR-022] [NFR-024]: one form per category (booster proposal, empty recurrence, echinococcus rules, dose schedule,
// planned or past visit, partial "since"), the future-date offers, edits that send `null` for a cleared optional field
// (R-16), the 409 conflict dialog (reload and overwrite), FR and EN, axe (WCAG 2.1 A/AA) at 320 px and desktop.
import type { Page } from '@playwright/test';
import { recordBase, rid, shiftDay, type HealthWrite } from './fixtures/health-api.ts';
import { addPets, signInWithHealth, type HealthSession } from './fixtures/health-setup.ts';
import { expect, test, type Lang } from './fixtures/mock-cognito.ts';
import { expectNoAxeViolations, expectNoHorizontalScroll } from './fixtures/screens.ts';

async function checkPage(page: Page): Promise<void> {
  await expectNoHorizontalScroll(page);
  await expectNoAxeViolations(page, { pageStaysInUse: true });
}

/** Answers `POST /records` with 201 and the stored view (so the detail page opened after saving finds it). */
function acceptCreates(session: HealthSession, petId: string): void {
  session.health.onWrite = (w: HealthWrite) => {
    if (w.method !== 'POST' || w.action) return undefined;
    const category = String(w.body.category);
    const record = recordBase(petId, 20, category, { ...w.body, version: 1 });
    session.health.records.set(rid(20), record);
    return { status: 201, body: record };
  };
}

async function openCreate(page: Page, petId: string): Promise<void> {
  await page.goto(`/app/pets/${petId}/records/new`);
  await expect(page.getByRole('heading', { level: 1, name: 'Add a record' })).toBeVisible();
}

/** Label with the required marker (" *") appended by the design system. */
const req = (label: string): RegExp => new RegExp('^' + label + '\\s*\\*?$');

const save = (page: Page) => page.getByRole('button', { name: 'Save the record' });

test.describe('[US-024] [US-025] vaccination', () => {
  test('[US-024] [FR-065] the booster proposal is on by default with the rabies leads and is sent with the record', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    const [rex] = addPets(session, 1);
    const petId = rex?.petId ?? '';
    acceptCreates(session, petId);
    await openCreate(page, petId);
    // No validity end yet: only the hint.
    await expect(
      page.getByText('Enter a “valid until” date to plan a booster reminder.'),
    ).toBeVisible();
    await page.getByLabel('Rabies', { exact: true }).check();
    const until = shiftDay(session.today, 300);
    await page.getByLabel('Valid until (optional)').fill(until);
    const toggle = page.getByRole('switch', { name: 'Remind me of the booster' });
    await expect(toggle).toBeChecked();
    await expect(page.getByLabel('Reminder title')).toHaveValue('Rabies booster');
    await expect(page.getByLabel('Reminder date')).toHaveValue(until);
    await save(page).click();
    await expect(page).toHaveURL(new RegExp(`/records/${rid(20)}$`));
    expect(session.health.writes).toHaveLength(1);
    const sent = session.health.writes[0];
    expect(sent?.headers['idempotency-key']).toBeTruthy();
    expect(sent?.body).toMatchObject({
      category: 'vaccination',
      valences: ['rabies'],
      validUntil: until,
      booster: { title: 'Rabies booster', dueDate: until, leadDays: [60, 30, 7] },
    });
  });

  test('[US-024] [FR-065] switching the booster off leaves it out of the body', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    const [rex] = addPets(session, 1);
    const petId = rex?.petId ?? '';
    acceptCreates(session, petId);
    await openCreate(page, petId);
    await page.getByLabel('Distemper', { exact: true }).check();
    await page.getByLabel('Valid until (optional)').fill(shiftDay(session.today, 100));
    await page.getByRole('switch', { name: 'Remind me of the booster' }).click();
    await expect(page.getByLabel('Reminder title')).toHaveCount(0);
    await save(page).click();
    await expect(page).toHaveURL(new RegExp(`/records/${rid(20)}$`));
    expect(session.health.writes[0]?.body.booster).toBeUndefined();
  });

  test('[US-024] [FR-065] a validity end in the past turns the booster off and says why', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    const [rex] = addPets(session, 1);
    await openCreate(page, rex?.petId ?? '');
    await page.getByLabel('Rabies', { exact: true }).check();
    await page.getByLabel('Valid until (optional)').fill(shiftDay(session.today, -10));
    await expect(
      page.getByText('This date has passed: the reminder would be overdue straight away.'),
    ).toBeVisible();
    await expect(page.getByRole('switch', { name: 'Remind me of the booster' })).not.toBeChecked();
  });

  test('[US-024] [FR-062] saving without a disease shows the error summary on the field', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    const [rex] = addPets(session, 1);
    await openCreate(page, rex?.petId ?? '');
    await save(page).click();
    await expect(page.getByRole('alert').first()).toBeVisible();
    expect(session.health.writes).toHaveLength(0);
    await checkPage(page);
  });
});

test.describe('[US-026] [US-027] antiparasitic', () => {
  test('[US-026] [FR-068] the recurrence is empty by default and is sent only when asked', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    const [rex] = addPets(session, 1);
    const petId = rex?.petId ?? '';
    acceptCreates(session, petId);
    await openCreate(page, petId);
    await page.getByLabel('Category').selectOption('antiparasitic');
    await page.getByLabel('Type of treatment').selectOption('internal');
    await page.getByLabel('Given by').selectOption('owner');
    const repeat = page.getByRole('checkbox', { name: 'Repeat the treatment' });
    await expect(repeat).not.toBeChecked();
    await expect(page.getByLabel('Every', { exact: true })).toHaveCount(0);
    await repeat.check();
    await expect(page.getByLabel('Every', { exact: true })).toBeVisible();
    await page.getByLabel('Every', { exact: true }).fill('3');
    await page.getByLabel('Unit').selectOption('months');
    await save(page).click();
    await expect(page).toHaveURL(new RegExp(`/records/${rid(20)}$`));
    expect(session.health.writes[0]?.body).toMatchObject({
      category: 'antiparasitic',
      type: 'internal',
      administeredBy: 'owner',
      recurrence: { every: 3, unit: 'months' },
    });
  });

  test('[US-026] [FR-068] without repetition the body carries no recurrence nor reminder', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    const [rex] = addPets(session, 1);
    const petId = rex?.petId ?? '';
    acceptCreates(session, petId);
    await openCreate(page, petId);
    await page.getByLabel('Category').selectOption('antiparasitic');
    await page.getByLabel('Type of treatment').selectOption('external');
    await page.getByLabel('Given by').selectOption('vet');
    await save(page).click();
    await expect(page).toHaveURL(new RegExp(`/records/${rid(20)}$`));
    expect(session.health.writes[0]?.body.recurrence).toBeUndefined();
    expect(session.health.writes[0]?.body.reminder).toBeUndefined();
  });

  test('[US-026] [FR-069] echinococcus: a dog only, owner warning, and time, vet and clinic are required', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    const [rex, miso] = addPets(session, 2);
    await openCreate(page, miso?.petId ?? '');
    await page.getByLabel('Category').selectOption('antiparasitic');
    await expect(
      page.getByLabel('Type of treatment').locator('option[value="echinococcus"]'),
    ).toHaveCount(0);
    await openCreate(page, rex?.petId ?? '');
    await page.getByLabel('Category').selectOption('antiparasitic');
    await page.getByLabel('Type of treatment').selectOption('echinococcus');
    await page.getByLabel('Given by').selectOption('owner');
    await expect(page.getByText('Treatment given by you')).toBeVisible();
    await expect(page.getByText('Only an echinococcus treatment given by a vet')).toBeVisible();
    await save(page).click();
    await expect(page.getByRole('alert').first()).toBeVisible();
    expect(session.health.writes).toHaveLength(0);
    await checkPage(page);
  });

  test('[US-026] [FR-069] a vet-given echinococcus treatment shows no owner warning', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    const [rex] = addPets(session, 1);
    await openCreate(page, rex?.petId ?? '');
    await page.getByLabel('Category').selectOption('antiparasitic');
    await page.getByLabel('Type of treatment').selectOption('echinococcus');
    await page.getByLabel('Given by').selectOption('vet');
    await expect(page.getByText('Treatment given by you')).toHaveCount(0);
  });
});

test.describe('[US-027] medication course', () => {
  test('[US-027] [FR-070] [FR-073] the dosage is sent verbatim with DISC-5 and the fixed-times schedule', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    const [rex] = addPets(session, 1);
    const petId = rex?.petId ?? '';
    acceptCreates(session, petId);
    await openCreate(page, petId);
    await page.getByLabel('Category').selectOption('medication');
    await page.getByLabel(req('Medication')).fill('Amoxicilline');
    const dosage = '1/2 tablet  twice a day, with food ';
    await page.getByLabel('Dosage as prescribed').fill(dosage);
    await expect(
      page.getByText('Dosage as prescribed by your vet. Truffe does not check or calculate doses.'),
    ).toBeVisible();
    await page.getByLabel('Times 1').fill('08:00');
    await page.getByRole('button', { name: 'Add a time' }).click();
    await page.getByLabel('Times 2').fill('20:00');
    await page.getByLabel('Number of days').fill('7');
    await save(page).click();
    await expect(page).toHaveURL(new RegExp(`/records/${rid(20)}$`));
    expect(session.health.writes[0]?.body).toMatchObject({
      category: 'medication',
      medication: 'Amoxicilline',
      dosageText: dosage,
      schedule: { kind: 'times', times: ['08:00', '20:00'] },
      end: { count: 7 },
    });
    expect(session.health.writes[0]?.body.start).toBeTruthy();
  });

  test('[US-027] [FR-070] every-N-hours and weekday schedules show their own fields', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    const [rex] = addPets(session, 1);
    const petId = rex?.petId ?? '';
    acceptCreates(session, petId);
    await openCreate(page, petId);
    await page.getByLabel('Category').selectOption('medication');
    await page.getByLabel(req('Medication')).fill('Meloxicam');
    await page.getByLabel('Dosage as prescribed').fill('0.5 ml');
    await page.getByRole('radio', { name: 'Every few hours' }).check({ force: true });
    await page.getByLabel('Every (hours)').fill('8');
    await page.getByLabel('First dose at').fill('06:00');
    await page.getByLabel('End of the course').selectOption('ongoing');
    await save(page).click();
    await expect(page).toHaveURL(new RegExp(`/records/${rid(20)}$`));
    expect(session.health.writes[0]?.body).toMatchObject({
      schedule: { kind: 'every_hours', every: 8, firstTime: '06:00' },
    });
    await openCreate(page, petId);
    await page.getByLabel('Category').selectOption('medication');
    await page.getByRole('radio', { name: 'On given weekdays' }).check({ force: true });
    await expect(page.getByRole('group', { name: 'Days of the week' })).toBeVisible();
    await expect(page.getByLabel('Times 1')).toBeVisible();
  });

  test('[US-027] [FR-070] a schedule without a time is refused on the field', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    const [rex] = addPets(session, 1);
    await openCreate(page, rex?.petId ?? '');
    await page.getByLabel('Category').selectOption('medication');
    await page.getByLabel(req('Medication')).fill('Amoxicilline');
    await page.getByLabel('Dosage as prescribed').fill('1 tablet');
    await save(page).click();
    await expect(page.getByRole('alert').first()).toBeVisible();
    expect(session.health.writes).toHaveLength(0);
  });
});

test.describe('[US-028] [US-029] visits and conditions', () => {
  test('[US-028] [FR-075] [FR-076] a planned appointment is sent with its reminder leads', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    const [rex] = addPets(session, 1);
    const petId = rex?.petId ?? '';
    acceptCreates(session, petId);
    await openCreate(page, petId);
    await page.getByLabel('Category').selectOption('visit');
    await page.getByRole('radio', { name: 'Planned appointment' }).check({ force: true });
    const date = shiftDay(session.today, 10);
    await page.getByLabel(req('Date')).fill(date);
    await page.getByLabel('Type of visit').selectOption('check_up');
    await page.getByLabel(req('Time')).fill('10:30');
    await page.getByLabel('Vet', { exact: true }).fill('Dr Martin');
    await save(page).click();
    await expect(page).toHaveURL(new RegExp(`/records/${rid(20)}$`));
    expect(session.health.writes[0]?.body).toMatchObject({
      category: 'visit',
      status: 'planned',
      date,
      visitType: 'check_up',
      vetName: 'Dr Martin',
    });
    expect(session.health.writes[0]?.body.reminder).toBeTruthy();
  });

  test('[US-028] [FR-076] a planned appointment dated in the past offers to record a past visit instead', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    const [rex] = addPets(session, 1);
    const petId = rex?.petId ?? '';
    session.health.onWrite = (w) =>
      w.method === 'POST'
        ? {
            status: 400,
            body: {
              code: 'VALIDATION_FAILED',
              message: 'errors.validation',
              details: { issues: [{ path: 'date', code: 'date_in_past' }] },
            },
          }
        : undefined;
    await openCreate(page, petId);
    await page.getByLabel('Category').selectOption('visit');
    await page.getByRole('radio', { name: 'Planned appointment' }).check({ force: true });
    await page.getByLabel(req('Date')).fill(shiftDay(session.today, 2));
    await page.getByLabel('Type of visit').selectOption('consultation');
    await page.getByLabel(req('Time')).fill('10:30');
    await save(page).click();
    await expect(page.getByText('An appointment must be in the future.').first()).toBeVisible();
    await page.getByRole('button', { name: 'Record a past visit' }).click();
    await expect(page.getByRole('radio', { name: 'Past visit' })).toBeChecked();
  });

  test('[US-029] [FR-078] [FR-079] a condition keeps the typed text and a partial "since"; resolved asks the date', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    const [rex] = addPets(session, 1);
    const petId = rex?.petId ?? '';
    acceptCreates(session, petId);
    await openCreate(page, petId);
    await page.getByLabel('Category').selectOption('condition');
    await page.getByLabel(req('Name')).fill('Allergie au poulet');
    await page.getByLabel(req('Type')).selectOption('allergy');
    await page.getByLabel('Since (optional)').fill('2025-03');
    await expect(page.getByLabel('Resolved on (optional)')).toHaveCount(0);
    await page.getByLabel('Status').selectOption('resolved');
    await expect(page.getByLabel('Resolved on (optional)')).toBeVisible();
    await page.getByLabel('Status').selectOption('active');
    await save(page).click();
    await expect(page).toHaveURL(new RegExp(`/records/${rid(20)}$`));
    expect(session.health.writes[0]?.body).toMatchObject({
      category: 'condition',
      name: 'Allergie au poulet',
      conditionType: 'allergy',
      since: '2025-03',
      status: 'active',
    });
  });
});

test.describe('[US-024] [FR-064] future-date offers', () => {
  test('[US-024] [FR-064] a future vaccination date is refused with the offers; nothing is sent', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    const [rex] = addPets(session, 1);
    const petId = rex?.petId ?? '';
    await openCreate(page, petId);
    await page.getByLabel('Rabies', { exact: true }).check();
    const date = shiftDay(session.today, 5);
    await page.getByLabel(req('Date')).fill(date);
    await save(page).click();
    const warning = page.getByText('This date is in the future');
    await expect(warning).toBeVisible();
    await expect(
      page.getByText('A vaccination or treatment cannot be recorded before it happens.'),
    ).toBeVisible();
    expect(session.health.writes).toHaveLength(0);
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    await page.getByRole('button', { name: 'Create a reminder' }).click();
    await expect(page).toHaveURL(new RegExp(`/app/reminders/new\\?petId=${petId}&date=${date}`));
  });

  test('[US-024] [FR-064] "Plan an appointment" turns the form into a planned visit', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    const [rex] = addPets(session, 1);
    await openCreate(page, rex?.petId ?? '');
    await page.getByLabel('Category').selectOption('antiparasitic');
    await page.getByLabel('Type of treatment').selectOption('internal');
    await page.getByLabel('Given by').selectOption('vet');
    await page.getByLabel(req('Date')).fill(shiftDay(session.today, 3));
    await save(page).click();
    await page.getByRole('button', { name: 'Plan an appointment' }).click();
    await expect(page.getByLabel('Category')).toHaveValue('visit');
    await expect(page.getByRole('radio', { name: 'Planned appointment' })).toBeChecked();
    await expect(page.getByText('This date is in the future')).toHaveCount(0);
  });
});

test.describe('[US-030] [FR-213] edit', () => {
  function seedVaccination(session: HealthSession, petId: string): void {
    session.health.records.set(
      rid(4),
      recordBase(petId, 4, 'vaccination', {
        date: shiftDay(session.today, -100),
        valences: ['rabies'],
        product: 'Nobivac',
        vetName: 'Dr Martin',
        clinic: 'Clinique du Parc',
        version: 4,
      }),
    );
  }

  test('[US-030] [FR-213] clearing an optional field sends null (R-16) with If-Match', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    const [rex] = addPets(session, 1);
    const petId = rex?.petId ?? '';
    seedVaccination(session, petId);
    session.health.onWrite = (w) =>
      w.method === 'PATCH'
        ? {
            status: 200,
            body: recordBase(petId, 4, 'vaccination', {
              valences: ['rabies'],
              product: 'Nobivac',
              version: 5,
            }),
          }
        : undefined;
    await page.goto(`/app/pets/${petId}/records/${rid(4)}/edit`);
    await expect(page.getByRole('heading', { level: 1, name: 'Edit the record' })).toBeVisible();
    await expect(page.getByLabel('Vet', { exact: true })).toHaveValue('Dr Martin');
    await page.getByLabel('Vet', { exact: true }).fill('');
    await page.getByLabel('Clinic').fill('');
    await save(page).click();
    await expect(page).toHaveURL(new RegExp(`/records/${rid(4)}$`));
    const sent = session.health.writes[0];
    expect(sent?.method).toBe('PATCH');
    expect(sent?.headers['if-match']).toContain('4');
    expect(sent?.body).toEqual({ category: 'vaccination', vetName: null, clinic: null });
  });

  test('[US-030] [FR-213] a 409 opens the conflict dialog; Overwrite resends with the current version', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    const [rex] = addPets(session, 1);
    const petId = rex?.petId ?? '';
    seedVaccination(session, petId);
    const current = recordBase(petId, 4, 'vaccination', {
      date: shiftDay(session.today, -100),
      valences: ['rabies'],
      product: 'Changed elsewhere',
      vetName: 'Dr Martin',
      clinic: 'Clinique du Parc',
      version: 5,
    });
    let attempts = 0;
    session.health.onWrite = (w) => {
      if (w.method !== 'PATCH') return undefined;
      attempts += 1;
      return attempts === 1
        ? {
            status: 409,
            body: { code: 'VERSION_CONFLICT', message: 'errors.conflict', details: { current } },
          }
        : { status: 200, body: { ...current, version: 6 } };
    };
    await page.goto(`/app/pets/${petId}/records/${rid(4)}/edit`);
    await page.getByLabel('Vaccine').fill('My product');
    await save(page).click();
    const dialog = page.getByRole('dialog', { name: 'This record changed on another device' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('cell', { name: 'My product' })).toBeVisible();
    await expect(dialog.getByRole('cell', { name: 'Changed elsewhere' })).toBeVisible();
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    await dialog.getByRole('button', { name: 'Overwrite' }).click();
    await expect(page).toHaveURL(new RegExp(`/records/${rid(4)}$`));
    expect(session.health.writes).toHaveLength(2);
    expect(session.health.writes[1]?.headers['if-match']).toContain('5');
    expect(session.health.writes[1]?.body).toMatchObject({ product: 'My product' });
  });

  test('[US-030] [FR-213] Reload in the conflict dialog drops my changes and shows the current record', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    const [rex] = addPets(session, 1);
    const petId = rex?.petId ?? '';
    seedVaccination(session, petId);
    const current = recordBase(petId, 4, 'vaccination', {
      date: shiftDay(session.today, -100),
      valences: ['rabies'],
      product: 'Changed elsewhere',
      version: 5,
    });
    session.health.onWrite = (w) =>
      w.method === 'PATCH'
        ? {
            status: 409,
            body: { code: 'VERSION_CONFLICT', message: 'errors.conflict', details: { current } },
          }
        : undefined;
    await page.goto(`/app/pets/${petId}/records/${rid(4)}/edit`);
    await page.getByLabel('Vaccine').fill('My product');
    await save(page).click();
    const dialog = page.getByRole('dialog', { name: 'This record changed on another device' });
    await expect(dialog).toBeVisible();
    // The page now serves the current version when it reloads the record.
    session.health.records.set(rid(4), current);
    await dialog.getByRole('button', { name: 'Reload' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByLabel('Vaccine')).toHaveValue('Changed elsewhere');
    expect(session.health.writes).toHaveLength(1);
  });

  test('[US-027] [FR-071] a course with recorded doses locks the schedule and the first day', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    const [rex] = addPets(session, 1);
    const petId = rex?.petId ?? '';
    session.health.records.set(
      rid(1),
      recordBase(petId, 1, 'medication', {
        medication: 'Amoxicilline',
        dosageText: '1 tablet',
        start: shiftDay(session.today, -3),
        schedule: { kind: 'times', times: ['08:00'] },
        end: { ongoing: true },
        course: { state: 'active', hasRecordedDoses: true },
      }),
    );
    await page.goto(`/app/pets/${petId}/records/${rid(1)}/edit`);
    await expect(
      page.getByText('The schedule and the first day cannot change once a dose is recorded.'),
    ).toBeVisible();
    await expect(page.getByLabel('First day')).toBeDisabled();
    await expect(
      page.getByRole('link', { name: 'Stop this course and record a new one' }),
    ).toBeVisible();
    await checkPage(page);
  });
});

for (const lang of ['en', 'fr'] as const satisfies readonly Lang[]) {
  test.describe(`[NFR-022] [NFR-024] forms accessibility (${lang})`, () => {
    test(`[NFR-022] every category form passes axe without horizontal scroll (${lang})`, async ({
      page,
      backend,
    }) => {
      const session = await signInWithHealth(page, backend, lang);
      const [rex] = addPets(session, 1);
      await page.goto(`/app/pets/${rex?.petId}/records/new`);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      for (const category of ['vaccination', 'antiparasitic', 'medication', 'visit', 'condition']) {
        await page.locator('#record-category').selectOption(category);
        await expect(page.locator('#record-category')).toHaveValue(category);
        await checkPage(page);
      }
    });
  });
}
