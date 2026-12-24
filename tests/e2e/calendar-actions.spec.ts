// Calendar actions with mocked network [US-031] [US-032] [FR-086] [FR-087] [FR-088] [NFR-022] [NFR-024]: the
// detail panel, quick add, drag and drop rescheduling AND the keyboard-only reschedule, in FR and EN, with axe
// (WCAG 2.1 A/AA) at 320 px and desktop (project matrix). WebKit does not match `:focus-visible` on date and
// time inputs after a keyboard focus (lesson of 003), so the focus ring is asserted on `outlineStyle`.
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures/mock-cognito.ts';
import { todayBrussels } from './fixtures/pets-api.ts';
import {
  SHOT_WIDTHS,
  addDays,
  seedCalendar,
  shot,
  signInWithReminders,
} from './fixtures/reminders-api.ts';
import { expectNoAxeViolations, expectNoHorizontalScroll } from './fixtures/screens.ts';

async function checkPage(page: Page): Promise<void> {
  await expectNoHorizontalScroll(page);
  await expectNoAxeViolations(page, { pageStaysInUse: true });
}

const today = todayBrussels();
const MONTH = `/app/calendar?view=month&date=${today}`;
const AGENDA = `/app/calendar?view=agenda&date=${today}`;

/** Under 768 px the month cells only show a count badge (compact): items are opened from the agenda. */
const isNarrow = (page: Page): boolean => (page.viewportSize()?.width ?? 1280) < 768;
async function gotoItems(page: Page): Promise<void> {
  await page.goto(isNarrow(page) ? AGENDA : MONTH);
}
const WEEK = `/app/calendar?view=week&date=${today}`;

/** A day of the same week as today, other than today (Sunday looks back, the other days look ahead). */
function otherDayOfWeek(): string {
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
  return addDays(today, weekday === 0 ? -1 : 1);
}

const outlineStyle = (locator: Locator): Promise<string> =>
  locator.evaluate((el) => getComputedStyle(el).outlineStyle);

/** Mouse drag with intermediate moves (pointer events, past the 5 px threshold). */
async function dragTo(page: Page, from: Locator, to: Locator): Promise<void> {
  await from.scrollIntoViewIfNeeded();
  const a = await from.boundingBox();
  const b = await to.boundingBox();
  if (!a || !b) throw new Error('no bounding box');
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + a.width / 2 + 8, a.y + a.height / 2 + 8, { steps: 3 });
  await page.mouse.move(b.x + b.width / 2, b.y + b.height - 4, { steps: 10 });
  await page.mouse.up();
}

test.describe('[US-032] [FR-086] detail panel', () => {
  test('[US-032] [FR-086] opening an item shows its details and the allowed actions; closing returns the focus', async ({
    page,
    backend,
  }) => {
    const { pets, reminders } = await signInWithReminders(page, backend);
    const { items } = seedCalendar(pets, reminders);
    await gotoItems(page);
    const opener = page.getByRole('button', { name: /Rabies booster, Rex/ });
    await opener.click();
    const dialog = page.getByRole('dialog', { name: 'Item details' });
    await expect(dialog).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`occurrence=${items.rabies?.occurrenceId}`));
    await expect(dialog.getByText('Rabies booster')).toBeVisible();
    await expect(dialog.getByText('Rex')).toBeVisible();
    await expect(dialog.getByText('Vaccination')).toBeVisible();
    await expect(dialog.getByText('Due today')).toBeVisible();
    await expect(dialog.getByText('No notes')).toBeVisible();
    const actions = dialog.getByRole('group', { name: 'Actions on this item' });
    for (const name of ['Mark as done', 'Skip this occurrence', 'Reschedule', 'Edit']) {
      await expect(actions.getByRole('button', { name })).toBeVisible();
    }
    await checkPage(page);

    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();
    await expect(page).not.toHaveURL(/occurrence=/);
    await expect(opener).toBeFocused();
  });

  test('[US-032] [FR-086] Escape closes the panel and a closed item offers no action', async ({
    page,
    backend,
  }) => {
    const { pets, reminders } = await signInWithReminders(page, backend);
    seedCalendar(pets, reminders);
    await gotoItems(page);
    await page.getByRole('button', { name: /Flea treatment/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Item details' });
    await expect(dialog.getByText('Done', { exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Reschedule' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page).not.toHaveURL(/occurrence=/);
  });

  test('[US-032] [FR-086] a link to an unknown item explains that it no longer exists', async ({
    page,
    backend,
  }) => {
    const { pets, reminders } = await signInWithReminders(page, backend);
    seedCalendar(pets, reminders);
    const unknown = '01S00000000000000000000099.01Q00000000000000000000099.000001';
    await page.goto(`${MONTH}&occurrence=${unknown}`);
    await expect(page.getByText('This item no longer exists.')).toBeVisible();
  });
});

test.describe('[US-032] [FR-087] quick add', () => {
  test('[US-032] [FR-087] a click on a day opens the form for that day and creates the reminder', async ({
    page,
    backend,
  }) => {
    const { pets, reminders } = await signInWithReminders(page, backend);
    seedCalendar(pets, reminders);
    const target = addDays(today, 3);
    await page.goto(MONTH);
    await page
      .locator(`[role="gridcell"][data-date="${target}"]`)
      .click({ position: { x: 4, y: 4 } });
    const dialog = page.getByRole('dialog', { name: `Add a reminder on ${target}` });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel(/^Title/)).toBeFocused();
    await expect(dialog.getByLabel(/^Due date/)).toHaveValue(target);
    await checkPage(page);

    // Validation first: nothing is sent, the summary names the missing fields.
    await dialog.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(dialog.getByText('This field is required.').first()).toBeVisible();
    expect(reminders.callsTo('POST', /\/v1\/reminders/)).toHaveLength(0);

    await dialog.getByLabel(/^Title/).fill('Annual vaccine');
    await dialog.getByLabel(/^Pet/).selectOption({ label: 'Miso' });
    await dialog.getByLabel('Category').selectOption('vaccination');
    await dialog.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(dialog).toBeHidden();

    const posts = reminders.callsTo('POST', /\/v1\/reminders$/);
    expect(posts).toHaveLength(1);
    expect(posts[0]?.headers['idempotency-key']).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    expect(posts[0]?.body).toMatchObject({
      title: 'Annual vaccine',
      category: 'vaccination',
      dueDate: target,
      recurrence: { type: 'none' },
      leadDays: [7, 0],
    });
    await expect(page.getByText('Reminder added.')).toBeAttached();
    await expect(page.locator('.calendar-item', { hasText: 'Annual vaccine' })).toBeAttached();
  });

  test('[US-032] [FR-087] the Add button opens the form on today with a link to the full form', async ({
    page,
    backend,
  }) => {
    const { pets, reminders } = await signInWithReminders(page, backend);
    seedCalendar(pets, reminders);
    await gotoItems(page);
    await page.getByRole('button', { name: 'Add a reminder' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Add a reminder' });
    await expect(dialog.getByLabel(/^Due date/)).toHaveValue(today);
    await expect(dialog.getByRole('link', { name: 'More options' })).toHaveAttribute(
      'href',
      new RegExp(`/app/reminders/new\\?date=${today}`),
    );
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
  });

  test('[US-032] [FR-087] without an active pet the form asks to add a pet first', async ({
    page,
    backend,
  }) => {
    await signInWithReminders(page, backend);
    await gotoItems(page);
    await page.getByRole('button', { name: 'Add a reminder' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Add a reminder' });
    await expect(dialog.getByText('Add a pet first to create a reminder.')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Add', exact: true })).toHaveCount(0);
  });
});

test.describe('[US-032] [FR-088] reschedule by drag and drop', () => {
  test('[US-032] [FR-088] dragging an item to another day reschedules it and announces the move', async ({
    page,
    backend,
  }) => {
    const { pets, reminders } = await signInWithReminders(page, backend);
    const { items } = seedCalendar(pets, reminders);
    const rabies = items.rabies;
    if (!rabies) throw new Error('seed');
    const target = otherDayOfWeek();
    await page.goto(WEEK);
    const item = page.locator(`[data-occurrence-id="${rabies.occurrenceId}"]`);
    await expect(item).toHaveAttribute('data-draggable', 'true');
    await dragTo(page, item, page.locator(`[role="gridcell"][data-date="${target}"]`));

    await expect(page.getByText(/Rabies booster moved to/)).toBeAttached();
    const posts = reminders.callsTo('POST', /\/reschedule$/);
    expect(posts).toHaveLength(1);
    expect(posts[0]?.body).toEqual({ dueDate: target, dueTime: null });
    expect(posts[0]?.headers['if-match']).toContain('1');
    await expect(
      page.locator(
        `[role="gridcell"][data-date="${target}"] [data-occurrence-id="${rabies.occurrenceId}"]`,
      ),
    ).toBeVisible();
    await expect(
      page.locator(
        `[role="gridcell"][data-date="${today}"] [data-occurrence-id="${rabies.occurrenceId}"]`,
      ),
    ).toHaveCount(0);
  });

  test('[US-032] [FR-088] a done item cannot be dragged', async ({ page, backend }) => {
    const { pets, reminders } = await signInWithReminders(page, backend);
    const { items } = seedCalendar(pets, reminders);
    const old = items.old;
    if (!old) throw new Error('seed');
    // Put the done item in the visible week.
    old.dueDate = today;
    await page.goto(WEEK);
    const item = page.locator(`[data-occurrence-id="${old.occurrenceId}"]`);
    await expect(item).toBeVisible();
    await expect(item).not.toHaveAttribute('data-draggable', 'true');
    await dragTo(page, item, page.locator(`[role="gridcell"][data-date="${otherDayOfWeek()}"]`));
    expect(reminders.callsTo('POST', /\/reschedule$/)).toHaveLength(0);
  });

  test('[US-032] [FR-088] an item closed elsewhere keeps its date and the user is told', async ({
    page,
    backend,
  }) => {
    const { pets, reminders } = await signInWithReminders(page, backend);
    const { items } = seedCalendar(pets, reminders);
    const rabies = items.rabies;
    if (!rabies) throw new Error('seed');
    await page.goto(WEEK);
    reminders.readOnlyNext = true;
    await dragTo(
      page,
      page.locator(`[data-occurrence-id="${rabies.occurrenceId}"]`),
      page.locator(`[role="gridcell"][data-date="${otherDayOfWeek()}"]`),
    );
    await expect(page.getByText('This item can no longer be changed.')).toBeAttached();
    await expect(
      page.locator(
        `[role="gridcell"][data-date="${today}"] [data-occurrence-id="${rabies.occurrenceId}"]`,
      ),
    ).toBeVisible();
  });
});

test.describe('[US-032] [FR-088] [NFR-022] keyboard-only reschedule', () => {
  test('[US-032] [FR-088] [NFR-022] the same move is possible without a pointer, with a visible focus ring', async ({
    page,
    backend,
  }) => {
    const { pets, reminders } = await signInWithReminders(page, backend);
    const { items } = seedCalendar(pets, reminders);
    const rabies = items.rabies;
    if (!rabies) throw new Error('seed');
    const target = addDays(today, 3);
    await gotoItems(page);

    // Open the item with the keyboard.
    const item = page.locator(`[data-occurrence-id="${rabies.occurrenceId}"]`);
    await item.focus();
    await expect.poll(() => outlineStyle(item)).not.toBe('none');
    await page.keyboard.press('Enter');
    const panel = page.getByRole('dialog', { name: 'Item details' });
    await expect(panel).toBeVisible();

    // Tab to "Reschedule" (bounded) and activate it.
    const reschedule = panel.getByRole('button', { name: 'Reschedule' });
    let reached = false;
    for (let i = 0; i < 12 && !reached; i += 1) {
      await page.keyboard.press('Tab');
      reached = await reschedule.evaluate((el) => el === document.activeElement);
    }
    expect(reached).toBe(true);
    await page.keyboard.press('Enter');

    const dialog = page.getByRole('dialog', { name: 'Reschedule item' });
    await expect(dialog).toBeVisible();
    const date = dialog.getByLabel('New date');
    const time = dialog.getByLabel('New time (optional)');
    await expect(date).toBeFocused();
    await expect(date).toHaveValue(today);
    // WebKit: `:focus-visible` is not matched on date/time inputs, assert the outline itself.
    expect(await outlineStyle(date)).not.toBe('none');
    await checkPage(page);
    await date.fill(target);
    // A date input has several sub-fields (day, month, year): Tab until the time input is reached.
    for (
      let i = 0;
      i < 8 && !(await time.evaluate((el) => el === document.activeElement));
      i += 1
    ) {
      await page.keyboard.press('Tab');
    }
    await expect(time).toBeFocused();
    expect(await outlineStyle(time)).not.toBe('none');
    await time.fill('11:15');
    await page.keyboard.press('Enter');

    await expect(dialog).toBeHidden();
    const posts = reminders.callsTo('POST', /\/reschedule$/);
    expect(posts).toHaveLength(1);
    expect(posts[0]?.body).toEqual({ dueDate: target, dueTime: '11:15' });
    await expect(panel.getByText('Item moved to')).toBeVisible();
    await page.keyboard.press('Escape');
    if (!isNarrow(page)) {
      await expect(
        page.locator(
          `[role="gridcell"][data-date="${target}"] [data-occurrence-id="${rabies.occurrenceId}"]`,
        ),
      ).toBeVisible();
    }
  });

  test('[US-032] [FR-088] an empty date is refused with a message and nothing is sent', async ({
    page,
    backend,
  }) => {
    const { pets, reminders } = await signInWithReminders(page, backend);
    seedCalendar(pets, reminders);
    await gotoItems(page);
    await page.getByRole('button', { name: /Rabies booster, Rex/ }).click();
    await page.getByRole('button', { name: 'Reschedule' }).click();
    const dialog = page.getByRole('dialog', { name: 'Reschedule item' });
    await dialog.getByLabel('New date').fill('');
    await page.keyboard.press('Enter');
    await expect(dialog.getByText('This field is required.')).toBeVisible();
    expect(reminders.callsTo('POST', /\/reschedule$/)).toHaveLength(0);
  });
});

test.describe('[US-032] [NFR-022] [NFR-024] French', () => {
  test('[US-032] [NFR-022] the detail panel, quick add and reschedule dialogs pass axe in French', async ({
    page,
    backend,
  }) => {
    const { pets, reminders } = await signInWithReminders(page, backend, 'fr');
    seedCalendar(pets, reminders);
    await gotoItems(page);
    await page.getByRole('button', { name: /Rabies booster/ }).click();
    await page.getByRole('button', { name: 'Déplacer' }).click();
    const dialog = page.getByRole('dialog').last();
    await expect(dialog).toBeVisible();
    await checkPage(page);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page
      .getByRole('button', { name: /Ajouter un rappel/ })
      .first()
      .click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await checkPage(page);
  });
});

test.describe('[R-10] visual evidence', () => {
  test('[R-10] screenshots of the detail panel at 320, 768 and desktop', async ({
    page,
    backend,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'one browser takes the evidence');
    const { pets, reminders } = await signInWithReminders(page, backend);
    seedCalendar(pets, reminders);
    await gotoItems(page);
    await page.getByRole('button', { name: /Rabies booster, Rex/ }).click();
    await expect(page.getByRole('dialog', { name: 'Item details' })).toBeVisible();
    for (const [label, width] of Object.entries(SHOT_WIDTHS)) {
      await shot(page, 'calendar-detail-panel', width, label);
    }
  });
});
