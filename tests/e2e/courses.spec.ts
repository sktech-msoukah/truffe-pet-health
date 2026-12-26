// Courses, appointments and the calendar re-runs with mocked network [US-027] [US-028] [US-031] [US-032] [US-034]
// [FR-071] [FR-073] [FR-074] [FR-077] [FR-086] [FR-093] [NFR-022] [NFR-024]: the dose list (Given and Skipped only where
// the server accepts them), stop the course, "Did this appointment take place?" (yes and no), the calendar items of the
// managed kinds, open the record from the calendar, and "Done" on a reminder offering the record form. FR and EN, axe
// (WCAG 2.1 A/AA) at 320 px and desktop. Calendar items are selected by their visible text (WCAG 2.5.3: the accessible
// name starts with it), never by the full accessible name.
import type { Page } from '@playwright/test';
import { recordBase, rid, shiftDay } from './fixtures/health-api.ts';
import {
  SERIES,
  addPets,
  occId,
  occurrenceDoc,
  seriesDoc,
  signInWithHealth,
  type HealthSession,
} from './fixtures/health-setup.ts';
import { expect, test, API_ORIGIN, type Lang } from './fixtures/mock-cognito.ts';
import { expectNoAxeViolations, expectNoHorizontalScroll } from './fixtures/screens.ts';

async function checkPage(page: Page): Promise<void> {
  await expectNoHorizontalScroll(page);
  await expectNoAxeViolations(page, { pageStaysInUse: true });
}

const DOSAGE = '1 tablet twice a day with food, then half a tablet at night';
const DISC5 = 'Dosage as prescribed by your vet. Truffe does not check or calculate doses.';

function course(
  session: HealthSession,
  petId: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return recordBase(petId, 1, 'medication', {
    date: shiftDay(session.today, -5),
    medication: 'Amoxicilline',
    dosageText: DOSAGE,
    start: shiftDay(session.today, -5),
    schedule: { kind: 'times', times: ['08:00', '14:00', '20:00'] },
    end: { ongoing: true },
    linkedReminders: [{ seriesId: SERIES, kind: 'dose', state: 'active', managed: true }],
    course: {
      state: 'active',
      hasRecordedDoses: true,
      doseSeriesId: SERIES,
      nextDose: { occurrenceId: occId(4), dueDate: session.today, dueTime: '14:00' },
    },
    version: 3,
    ...extra,
  });
}

function doseList(session: HealthSession): Record<string, unknown> {
  const dose = (
    n: number,
    dayOffset: number,
    time: string,
    state: string,
    extra: Record<string, unknown> = {},
  ) => ({
    occurrenceId: occId(n),
    seq: n,
    dueDate: shiftDay(session.today, dayOffset),
    dueTime: time,
    state,
    projected: false,
    version: 1,
    ...extra,
  });
  return {
    recordId: rid(1),
    medication: 'Amoxicilline',
    dosageText: DOSAGE,
    today: session.today,
    items: [
      dose(1, -1, '20:00', 'not_recorded'),
      dose(2, 0, '08:00', 'given', { completedAt: `${session.today}T07:14:00Z` }),
      dose(3, 0, '14:00', 'due', { current: true }),
      dose(4, 0, '20:00', 'upcoming'),
      dose(5, 1, '08:00', 'upcoming'),
      dose(6, -2, '08:00', 'skipped', { skipReason: 'vomited' }),
      dose(7, -2, '14:00', 'cancelled'),
    ],
  };
}

async function openCourse(session: HealthSession, page: Page): Promise<string> {
  const [rex] = addPets(session, 1);
  const petId = rex?.petId ?? '';
  session.health.records.set(rid(1), course(session, petId));
  session.health.doses.set(rid(1), doseList(session));
  await page.goto(`/app/pets/${petId}/records/${rid(1)}`);
  await expect(page.getByRole('heading', { level: 2, name: 'Medication course' })).toBeVisible();
  await expect(page.locator('li.records-dose')).toHaveCount(7);
  return petId;
}

test.describe('[US-027] [FR-071] [FR-073] course doses', () => {
  test('[US-027] [FR-071] the dose list shows every state; a later dose of today and later days offer no Given or Skipped', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    await openCourse(session, page);
    const rowOf = (n: number) => page.locator('li.records-dose').nth(n);
    await expect(page.locator('.records-course__status')).toContainText('In progress');
    await expect(page.locator('.records-course__status')).toContainText('at 14:00');
    // Buttons: the not recorded dose of yesterday and the current dose only.
    await expect(rowOf(0).getByRole('button', { name: /as given/ })).toBeVisible();
    await expect(rowOf(0).getByRole('button', { name: /as skipped/ })).toBeVisible();
    await expect(rowOf(2).getByRole('button', { name: /as given/ })).toBeVisible();
    for (const index of [1, 3, 4, 5, 6])
      await expect(rowOf(index).getByRole('button')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Mark the dose of/ })).toHaveCount(4);
    await expect(rowOf(1)).toContainText('Given at');
    await expect(rowOf(3)).toContainText('Upcoming');
    await expect(rowOf(5)).toContainText('Skipped');
    await expect(rowOf(6)).toContainText('Cancelled');
    // The dosage is shown verbatim with DISC-5.
    await expect(page.getByText(DOSAGE).first()).toBeVisible();
    await expect(page.getByText(DISC5).first()).toBeVisible();
    await checkPage(page);
  });

  test('[US-027] [FR-071] Given and Skipped call the occurrence routes and announce the result', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    await openCourse(session, page);
    await page
      .locator('li.records-dose')
      .nth(2)
      .getByRole('button', { name: /as given/ })
      .click();
    await expect(page.getByText('Dose recorded as given.')).toBeVisible();
    const done = session.occurrences.callsTo('done');
    expect(done).toHaveLength(1);
    expect(done[0]?.path).toBe(`/v1/occurrences/${occId(3)}/done`);
    expect(done[0]?.headers['idempotency-key']).toBeTruthy();
    await page
      .locator('li.records-dose')
      .nth(0)
      .getByRole('button', { name: /as skipped/ })
      .click();
    await expect(page.getByText('Dose recorded as skipped.')).toBeVisible();
    const skip = session.occurrences.callsTo('skip');
    expect(skip).toHaveLength(1);
    expect(skip[0]?.path).toBe(`/v1/occurrences/${occId(1)}/skip`);
    expect(skip[0]?.headers['if-match']).toContain('1');
  });

  test('[US-027] [FR-071] a failed dose shows an alert and keeps the buttons', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    await openCourse(session, page);
    session.occurrences.failNext = 503;
    await page
      .locator('li.records-dose')
      .nth(2)
      .getByRole('button', { name: /as given/ })
      .click();
    await expect(page.getByText('The dose could not be recorded. Try again.')).toBeVisible();
    await expect(
      page
        .locator('li.records-dose')
        .nth(2)
        .getByRole('button', { name: /as given/ }),
    ).toBeVisible();
  });
});

test.describe('[US-027] [FR-074] stop the course', () => {
  test('[US-027] [FR-074] stopping sends the last day and the reason with the record version', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    const petId = await openCourse(session, page);
    session.health.onWrite = (w) =>
      w.action === 'stop'
        ? {
            status: 200,
            body: course(session, petId, {
              version: 4,
              course: { state: 'stopped', stoppedOn: session.today, stopReason: 'Side effects' },
            }),
          }
        : undefined;
    await page.locator('.records-course').getByRole('button', { name: 'Stop the course' }).click();
    const dialog = page.getByRole('dialog', { name: 'Stop this course?' });
    await expect(dialog.getByLabel('Last day of treatment')).toHaveValue(session.today);
    await dialog.getByLabel('Reason (optional)').fill('Side effects');
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    await dialog.getByRole('button', { name: 'Stop the course' }).click();
    await expect(page.getByText('Course stopped.')).toBeVisible();
    expect(session.health.writes[0]?.body).toEqual({
      stoppedOn: session.today,
      reason: 'Side effects',
    });
    expect(session.health.writes[0]?.headers['if-match']).toContain('3');
    await expect(page.locator('.records-course__status')).toContainText('Stopped');
    await expect(
      page.locator('.records-course').getByRole('button', { name: 'Stop the course' }),
    ).toHaveCount(0);
  });

  test('[US-027] [FR-074] a day before the first day is refused on the field', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    await openCourse(session, page);
    await page.locator('.records-course').getByRole('button', { name: 'Stop the course' }).click();
    const dialog = page.getByRole('dialog', { name: 'Stop this course?' });
    await dialog.getByLabel('Last day of treatment').fill(shiftDay(session.today, -9));
    await dialog.getByRole('button', { name: 'Stop the course' }).click();
    await expect(
      dialog.getByText('Choose a date between the first day of the course and today.'),
    ).toBeVisible();
    expect(session.health.writes).toHaveLength(0);
  });

  test('[US-027] [FR-074] a stop before a recorded dose is explained from the server answer', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    await openCourse(session, page);
    session.health.onWrite = (w) =>
      w.action === 'stop'
        ? {
            status: 400,
            body: {
              code: 'VALIDATION_FAILED',
              message: 'errors.validation',
              details: { issues: [{ path: 'stoppedOn', code: 'stop_before_recorded_dose' }] },
            },
          }
        : undefined;
    await page.locator('.records-course').getByRole('button', { name: 'Stop the course' }).click();
    const dialog = page.getByRole('dialog', { name: 'Stop this course?' });
    await dialog.getByRole('button', { name: 'Stop the course' }).click();
    await expect(
      dialog.getByText('The last day cannot be before a dose already recorded.'),
    ).toBeVisible();
  });

  test('[US-027] [FR-074] a 409 opens the conflict dialog and Overwrite resends with the current version', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    const petId = await openCourse(session, page);
    const current = course(session, petId, { version: 6 });
    let attempts = 0;
    session.health.onWrite = (w) => {
      if (w.action !== 'stop') return undefined;
      attempts += 1;
      return attempts === 1
        ? {
            status: 409,
            body: { code: 'VERSION_CONFLICT', message: 'errors.conflict', details: { current } },
          }
        : {
            status: 200,
            body: course(session, petId, {
              version: 7,
              course: { state: 'stopped', stoppedOn: session.today },
            }),
          };
    };
    await page.locator('.records-course').getByRole('button', { name: 'Stop the course' }).click();
    await page
      .getByRole('dialog', { name: 'Stop this course?' })
      .getByRole('button', { name: 'Stop the course' })
      .click();
    const conflict = page.getByRole('dialog', { name: 'This record changed on another device' });
    await expect(conflict).toBeVisible();
    await conflict.getByRole('button', { name: 'Overwrite' }).click();
    await expect(page.getByText('Course stopped.')).toBeVisible();
    expect(session.health.writes).toHaveLength(2);
    expect(session.health.writes[1]?.headers['if-match']).toContain('6');
  });
});

test.describe('[US-028] [FR-077] appointment question', () => {
  function visit(
    session: HealthSession,
    petId: string,
    dayOffset: number,
    extra: Record<string, unknown> = {},
  ): Record<string, unknown> {
    return recordBase(petId, 2, 'visit', {
      status: 'planned',
      date: shiftDay(session.today, dayOffset),
      time: '10:30',
      visitType: 'check_up',
      reason: 'Annual check',
      vetName: 'Dr Martin',
      clinic: 'Clinique du Parc',
      linkedReminders: [{ seriesId: rid(9), kind: 'appointment', state: 'active', managed: true }],
      version: 3,
      ...extra,
    });
  }

  test('[US-028] [FR-077] Yes opens the prefilled form and confirming sends the visit with the record version', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    const [rex] = addPets(session, 1);
    const petId = rex?.petId ?? '';
    session.health.records.set(rid(2), visit(session, petId, -1));
    session.health.onWrite = (w) =>
      w.action === 'complete'
        ? { status: 200, body: visit(session, petId, -1, { status: 'completed', version: 4 }) }
        : undefined;
    await page.goto(`/app/pets/${petId}/records/${rid(2)}`);
    await expect(page.getByText('Did this appointment take place?')).toBeVisible();
    await page.getByRole('button', { name: 'Yes, it took place' }).click();
    const dialog = page.getByRole('dialog', { name: 'Confirm the visit' });
    await expect(dialog.getByLabel('Type of visit')).toHaveValue('check_up');
    await expect(dialog.getByLabel('Vet', { exact: true })).toHaveValue('Dr Martin');
    await dialog.getByLabel('Reason').fill('Annual check, vaccines done');
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    await dialog.getByRole('button', { name: 'Confirm the visit' }).click();
    await expect(page.getByText('Visit recorded.')).toBeVisible();
    expect(session.health.writes[0]?.body).toMatchObject({
      date: shiftDay(session.today, -1),
      visitType: 'check_up',
      reason: 'Annual check, vaccines done',
      vetName: 'Dr Martin',
    });
    expect(session.health.writes[0]?.headers['if-match']).toContain('3');
  });

  test('[US-028] [FR-077] No cancels the appointment after a confirmation', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    const [rex] = addPets(session, 1);
    const petId = rex?.petId ?? '';
    session.health.records.set(rid(2), visit(session, petId, -1));
    session.health.onWrite = (w) =>
      w.action === 'cancel'
        ? { status: 200, body: visit(session, petId, -1, { status: 'cancelled', version: 4 }) }
        : undefined;
    await page.goto(`/app/pets/${petId}/records/${rid(2)}`);
    await page.getByRole('button', { name: 'No, it did not' }).click();
    const dialog = page.getByRole('dialog', { name: 'Cancel this appointment?' });
    await dialog.getByRole('button', { name: 'Keep it' }).click();
    expect(session.health.writes).toHaveLength(0);
    await page.getByRole('button', { name: 'No, it did not' }).click();
    await page
      .getByRole('dialog', { name: 'Cancel this appointment?' })
      .getByRole('button', { name: 'Cancel the appointment' })
      .click();
    await expect.poll(() => session.health.writes.length).toBe(1);
    expect(session.health.writes[0]?.headers['if-match']).toContain('3');
  });

  test('[US-028] [FR-077] a future appointment asks no question and can be cancelled or rescheduled', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    const [rex] = addPets(session, 1);
    const petId = rex?.petId ?? '';
    session.health.records.set(rid(2), visit(session, petId, 5));
    await page.goto(`/app/pets/${petId}/records/${rid(2)}`);
    await expect(page.getByRole('heading', { level: 2, name: /Planned for/ })).toBeVisible();
    await expect(page.getByText('Did this appointment take place?')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Yes, it took place' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Cancel the appointment' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Change the date or time' })).toBeVisible();
    await checkPage(page);
  });
});

// ---------------------------------------------------------------------------- calendar re-runs

/** Replaces `GET /v1/calendar` with managed items (the 004 overlay only knows plain reminders). */
async function installCalendar(session: HealthSession, page: Page, petId: string): Promise<void> {
  const item = (
    id: string,
    kind: string,
    title: string,
    dayOffset: number,
    extra: Record<string, unknown> = {},
  ) => ({
    id,
    kind,
    petId,
    petName: 'Rex',
    petColour: 0,
    category:
      kind === 'appointment' ? 'appointment' : kind === 'dose' ? 'medication' : 'vaccination',
    title,
    dueDate: shiftDay(session.today, dayOffset),
    dueTime: '14:00',
    state: dayOffset < 0 ? 'overdue' : 'scheduled',
    projected: false,
    recurring: false,
    version: 1,
    ...extra,
  });
  const items = [
    item(occId(3), 'dose', 'Amoxicilline', 0, {
      occurrenceId: occId(3),
      seriesId: SERIES,
      recordId: rid(1),
      dosageText: DOSAGE,
      state: 'due_today',
    }),
    item(occId(1, rid(91)), 'appointment', 'Vet check-up', 1, {
      occurrenceId: occId(1, rid(91)),
      seriesId: rid(91),
      recordId: rid(2),
      dueTime: '10:30',
    }),
    item(occId(1, rid(92)), 'reminder', 'Rabies booster', 2, {
      occurrenceId: occId(1, rid(92)),
      seriesId: rid(92),
    }),
  ];
  await page.route(
    new RegExp(`^${API_ORIGIN.replace(/[.]/g, '\\.')}/v1/calendar([?].*)?$`),
    async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      return route.fulfill({
        status: 200,
        headers: {
          'access-control-allow-origin': route.request().headers().origin ?? '*',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          from: shiftDay(session.today, -40),
          to: shiftDay(session.today, 40),
          today: session.today,
          timeZone: 'Europe/Brussels',
          truncated: false,
          pets: [{ petId, name: 'Rex', colour: 0 }],
          items,
        }),
      });
    },
  );
  const det = (
    id: string,
    series: string,
    kind: string,
    actions: string[],
    record: Record<string, unknown> | undefined,
    title: string,
    category: string,
    dayOffset: number,
  ) =>
    session.occurrences.details.set(id, {
      occurrence: occurrenceDoc(petId, id, {
        title,
        category,
        dueDate: shiftDay(session.today, dayOffset),
        dueTime: '14:00',
        state: 'due_today',
      }),
      series: seriesDoc(petId, series, {
        title,
        category,
        kind,
        ...(kind !== 'reminder' ? { managed: true } : {}),
      }),
      current: true,
      actions,
      ...(record ? { record } : {}),
    });
  det(
    occId(3),
    SERIES,
    'dose',
    ['done', 'skip', 'open_course'],
    { recordId: rid(1), category: 'medication', title: 'Amoxicilline', dosageText: DOSAGE },
    'Amoxicilline',
    'medication',
    0,
  );
  det(
    occId(1, rid(91)),
    rid(91),
    'appointment',
    ['complete_appointment', 'cancel_appointment', 'open_record'],
    { recordId: rid(2), category: 'visit', title: 'Vet check-up', status: 'planned' },
    'Vet check-up',
    'appointment',
    1,
  );
  det(
    occId(1, rid(92)),
    rid(92),
    'reminder',
    ['done', 'snooze', 'skip', 'reschedule', 'edit'],
    undefined,
    'Rabies booster',
    'vaccination',
    2,
  );
}

const agenda = (session: HealthSession): string =>
  `/app/calendar?view=agenda&date=${session.today}`;
const itemByText = (page: Page, text: string) =>
  page.locator('button.calendar-item', { hasText: text });

test.describe('[US-031] [US-032] [US-034] calendar re-runs', () => {
  test('[US-031] [FR-084] managed items show their kind and dosage next to the title', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    const [rex] = addPets(session, 1);
    await installCalendar(session, page, rex?.petId ?? '');
    await page.goto(agenda(session));
    const dose = itemByText(page, 'Amoxicilline');
    await expect(dose).toBeVisible();
    await expect(dose.locator('.calendar-item__kind')).toHaveText('Dose');
    await expect(dose.locator('.calendar-item__dosage')).toHaveText(DOSAGE);
    await expect(itemByText(page, 'Vet check-up').locator('.calendar-item__kind')).toHaveText(
      'Appointment',
    );
    await expect(itemByText(page, 'Rabies booster').locator('.calendar-item__kind')).toHaveCount(0);
    await checkPage(page);
  });

  test('[US-032] [FR-086] a dose opens with Given, Skipped and Open course; Open course goes to the record', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    const [rex] = addPets(session, 1);
    const petId = rex?.petId ?? '';
    await installCalendar(session, page, petId);
    session.health.records.set(rid(1), course(session, petId));
    session.health.doses.set(rid(1), doseList(session));
    await page.goto(agenda(session));
    await itemByText(page, 'Amoxicilline').click();
    const panel = page.getByRole('dialog', { name: 'Item details' });
    await expect(panel.getByText('Managed by a medication course')).toBeVisible();
    await expect(panel.getByText(DISC5)).toBeVisible();
    const actions = panel.getByRole('group', { name: 'Actions on this item' });
    for (const name of ['Given', 'Skipped', 'Open course'])
      await expect(actions.getByRole('button', { name })).toBeVisible();
    for (const name of ['Edit', 'Reschedule', 'Cancel reminder', 'Delete reminder'])
      await expect(actions.getByRole('button', { name })).toHaveCount(0);
    await checkPage(page);
    await actions.getByRole('button', { name: 'Given' }).click();
    await expect.poll(() => session.occurrences.callsTo('done').length).toBe(1);
    await actions.getByRole('button', { name: 'Open course' }).click();
    await expect(page).toHaveURL(new RegExp(`/app/pets/${petId}/records/${rid(1)}$`));
  });

  test('[US-032] [FR-086] "Took place" opens the prefilled completion dialog on the record (R-18)', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    const [rex] = addPets(session, 1);
    const petId = rex?.petId ?? '';
    await installCalendar(session, page, petId);
    session.health.records.set(
      rid(2),
      recordBase(petId, 2, 'visit', {
        status: 'planned',
        date: shiftDay(session.today, -1),
        time: '10:30',
        visitType: 'consultation',
        vetName: 'Dr Martin',
        linkedReminders: [
          { seriesId: rid(91), kind: 'appointment', state: 'active', managed: true },
        ],
        version: 3,
      }),
    );
    await page.goto(agenda(session));
    await itemByText(page, 'Vet check-up').click();
    const panel = page.getByRole('dialog', { name: 'Item details' });
    await expect(panel.getByRole('button', { name: 'Open appointment' })).toBeVisible();
    await panel.getByRole('button', { name: 'Took place' }).click();
    await expect(page).toHaveURL(new RegExp(`/app/pets/${petId}/records/${rid(2)}$`));
    const dialog = page.getByRole('dialog', { name: 'Confirm the visit' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel('Type of visit')).toHaveValue('consultation');
    await expect(dialog.getByLabel('Vet', { exact: true })).toHaveValue('Dr Martin');
  });

  test('[US-032] [FR-086] "Cancelled" on an appointment asks for confirmation and cancels with the record version', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    const [rex] = addPets(session, 1);
    const petId = rex?.petId ?? '';
    await installCalendar(session, page, petId);
    session.health.records.set(
      rid(2),
      recordBase(petId, 2, 'visit', {
        status: 'planned',
        date: shiftDay(session.today, 1),
        visitType: 'check_up',
        version: 3,
      }),
    );
    session.health.onWrite = (w) =>
      w.action === 'cancel'
        ? { status: 200, body: recordBase(petId, 2, 'visit', { status: 'cancelled', version: 4 }) }
        : undefined;
    await page.goto(agenda(session));
    await itemByText(page, 'Vet check-up').click();
    await page
      .getByRole('dialog', { name: 'Item details' })
      .getByRole('button', { name: 'Cancelled' })
      .click();
    await page
      .getByRole('dialog', { name: 'Cancel this appointment?' })
      .getByRole('button', { name: 'Cancel the appointment' })
      .click();
    // Closing the nested confirmation dialog must not close the panel (Dialog.tsx ignores a bubbled native close).
    await expect.poll(() => session.health.writes.length).toBe(1);
    expect(session.health.writes[0]?.headers['if-match']).toContain('3');
    await expect(page.getByText('Appointment cancelled.')).toBeVisible();
  });

  test('[US-034] [FR-093] Done on a vaccination reminder offers the entry and opens the prefilled record form', async ({
    page,
    backend,
  }) => {
    const session = await signInWithHealth(page, backend);
    const [rex] = addPets(session, 1);
    const petId = rex?.petId ?? '';
    await installCalendar(session, page, petId);
    session.occurrences.donePrefill = {
      petId,
      category: 'vaccination',
      date: session.today,
      title: 'Rabies booster',
    };
    await page.goto(agenda(session));
    await itemByText(page, 'Rabies booster').click();
    const panel = page.getByRole('dialog', { name: 'Item details' });
    await panel.getByRole('button', { name: 'Mark as done' }).click();
    await expect(panel.getByText('Save to the health record?')).toBeVisible();
    await panel.getByRole('button', { name: 'Prepare the entry' }).click();
    await expect(page).toHaveURL(new RegExp(`/app/pets/${petId}/records/new$`));
    await expect(
      page.getByText('Prepared from your reminder “Rabies booster”. Check it, then save.'),
    ).toBeVisible();
    await expect(page.getByLabel('Vaccine')).toHaveValue('Rabies booster');
    await checkPage(page);
  });
});

for (const lang of ['en', 'fr'] as const satisfies readonly Lang[]) {
  test.describe(`[NFR-022] [NFR-024] course and appointment pages (${lang})`, () => {
    test(`[NFR-022] the course record and the calendar pass axe at this width (${lang})`, async ({
      page,
      backend,
    }) => {
      const session = await signInWithHealth(page, backend, lang);
      const [rex] = addPets(session, 1);
      const petId = rex?.petId ?? '';
      session.health.records.set(rid(1), course(session, petId));
      session.health.doses.set(rid(1), doseList(session));
      await installCalendar(session, page, petId);
      await page.goto(`/app/pets/${petId}/records/${rid(1)}`);
      await expect(page.locator('li.records-dose')).toHaveCount(7);
      await checkPage(page);
      await page.goto(agenda(session));
      await expect(page.locator('button.calendar-item').first()).toBeVisible();
      await checkPage(page);
      await page.locator('button.calendar-item', { hasText: 'Amoxicilline' }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await checkPage(page);
    });
  });
}
