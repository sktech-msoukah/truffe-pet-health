// Calendar with mocked network [US-031] [FR-083] [FR-084] [FR-085] [FR-089] [NFR-002] [NFR-022] [NFR-024]:
// month, week and agenda views, the saved filter surviving a reload, navigation and jump to date, the
// empty state, FR and EN, axe (WCAG 2.1 A/AA) at 320 px and desktop (project matrix), the 200-item month
// rendered in 1 s or less, and the R-10 screenshots. The scroll check comes first because axe can crash Firefox.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures/mock-cognito.ts';
import { todayBrussels } from './fixtures/pets-api.ts';
import {
  SHOT_WIDTHS,
  addDays,
  nextMonthStart,
  seedCalendar,
  shot,
  signInWithReminders,
} from './fixtures/reminders-api.ts';
import { expectNoAxeViolations, expectNoHorizontalScroll } from './fixtures/screens.ts';

/** Under 768 px the month cells only show a count badge: items are in the DOM but hidden by CSS. */
const isNarrow = (page: Page): boolean => (page.viewportSize()?.width ?? 1280) < 768;

async function checkPage(page: Page): Promise<void> {
  await expectNoHorizontalScroll(page);
  await expectNoAxeViolations(page, { pageStaysInUse: true });
}

const today = todayBrussels();
const monthName = (date: string, locale = 'en-US'): string =>
  new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${date}T00:00:00Z`),
  );

test.describe('[US-031] [FR-083] [FR-084] views', () => {
  test('[US-031] [FR-083] [FR-084] the month view shows the items in a labelled grid', async ({
    page,
    backend,
  }) => {
    const { pets, reminders } = await signInWithReminders(page, backend);
    seedCalendar(pets, reminders);
    await page.goto(`/app/calendar?view=month&date=${today}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Calendar' })).toBeVisible();
    const grid = page.getByRole('grid', { name: monthName(today) });
    await expect(grid).toBeVisible();
    await expect(grid.getByRole('columnheader')).toHaveCount(7);
    await expect(grid.getByRole('gridcell')).toHaveCount(42); // 6 fixed weeks (NFR-002)
    await expect(grid.locator('.calendar-item', { hasText: 'Rabies booster' })).toBeAttached();
    await expect(grid.locator('.calendar-item', { hasText: 'Worming tablet' })).toBeAttached();
    // Done items stay visible with their state in text, not colour alone.
    await expect(grid.locator('.calendar-item', { hasText: 'Flea treatment' })).toBeAttached();
    await expect(grid.locator('[aria-current="date"]')).toHaveAttribute('data-date', today);
    await checkPage(page);
  });

  test('[US-031] [FR-083] the week view lists the days of the week of the date', async ({
    page,
    backend,
  }) => {
    const { pets, reminders } = await signInWithReminders(page, backend);
    seedCalendar(pets, reminders);
    await page.goto(`/app/calendar?view=week&date=${today}`);
    const grid = page.getByRole('grid');
    await expect(grid.getByRole('gridcell')).toHaveCount(7);
    await expect(grid.locator('.calendar-item', { hasText: 'Rabies booster' })).toBeAttached();
    await expect(page.getByRole('radio', { name: 'Week' })).toBeChecked();
    await checkPage(page);
  });

  test('[US-031] [FR-083] the agenda groups the items by day in chronological order', async ({
    page,
    backend,
  }) => {
    const { pets, reminders } = await signInWithReminders(page, backend);
    seedCalendar(pets, reminders);
    await page.goto(`/app/calendar?view=agenda&date=${today}`);
    const days = page.locator('.calendar-agenda__day');
    await expect(days).toHaveCount(3);
    await expect(days.nth(0)).toHaveAttribute('data-date', today);
    await expect(days.nth(0)).toContainText('(Today)');
    await expect(days.nth(2)).toHaveAttribute('data-date', addDays(today, 2));
    // Within a day, the item without a time comes before the timed one (empty string sorts first).
    const first = days.nth(0).getByRole('button');
    await expect(first).toHaveCount(2);
    await expect(first.nth(1)).toContainText('Worming tablet');
    await checkPage(page);
  });

  test('[US-031] [FR-083] the view switch changes the view and the URL', async ({
    page,
    backend,
  }) => {
    const { pets, reminders } = await signInWithReminders(page, backend);
    seedCalendar(pets, reminders);
    await page.goto(`/app/calendar?view=month&date=${today}`);
    await page.getByRole('radio', { name: 'Agenda' }).click();
    await expect(page).toHaveURL(/view=agenda/);
    await expect(page.locator('.calendar-agenda')).toBeVisible();
    await page.getByRole('radio', { name: 'Week' }).click();
    await expect(page).toHaveURL(/view=week/);
    await expect(page.getByRole('grid').getByRole('gridcell')).toHaveCount(7);
  });

  test('[US-031] [FR-083] an empty period invites to add a reminder', async ({ page, backend }) => {
    await signInWithReminders(page, backend);
    await page.goto(`/app/calendar?view=month&date=${today}`);
    await expect(page.getByRole('heading', { level: 2, name: 'Nothing planned' })).toBeVisible();
    await expect(page.getByText('No items in this period.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add a reminder' }).first()).toBeVisible();
    await checkPage(page);
  });
});

test.describe('[US-031] [FR-085] saved filter', () => {
  test('[US-031] [FR-085] the filter is saved and survives a reload', async ({ page, backend }) => {
    const { pets, reminders } = await signInWithReminders(page, backend);
    seedCalendar(pets, reminders);
    await page.goto(`/app/calendar?view=month&date=${today}`);
    await expect(page.locator('.calendar-item', { hasText: 'Worming tablet' })).toBeAttached();

    await page.getByText('Filters', { exact: true }).click();
    await page.getByRole('checkbox', { name: 'Miso' }).uncheck();
    await expect(page.getByRole('button', { name: /Worming tablet/ })).toHaveCount(0);
    await expect(page.locator('.calendar-item', { hasText: 'Rabies booster' })).toBeAttached();
    await expect(page.getByText('1 active filter')).toBeVisible();
    expect(reminders.callsTo('PUT', /\/v1\/calendar\/filter/)).toHaveLength(1);
    const rexId = pets.pets.find((p) => p.name === 'Rex')?.petId;
    expect(reminders.filter).toEqual({ petIds: [rexId], categories: [] });

    await page.reload();
    await page.getByText(/^Filters/).click();
    await expect(page.getByRole('checkbox', { name: 'Miso' })).not.toBeChecked();
    await expect(page.getByRole('checkbox', { name: 'Rex' })).toBeChecked();
    await expect(page.locator('.calendar-item', { hasText: 'Rabies booster' })).toBeAttached();
    await expect(page.getByRole('button', { name: /Worming tablet/ })).toHaveCount(0);
    await checkPage(page);

    await page.getByRole('button', { name: 'Reset filters' }).click();
    await expect(page.locator('.calendar-item', { hasText: 'Worming tablet' })).toBeAttached();
    expect(reminders.filter).toEqual({ petIds: [], categories: [] });
  });

  test('[US-031] [FR-085] a category filter narrows the items', async ({ page, backend }) => {
    const { pets, reminders } = await signInWithReminders(page, backend);
    seedCalendar(pets, reminders);
    await page.goto(`/app/calendar?view=month&date=${today}`);
    await page.getByText('Filters', { exact: true }).click();
    await page.getByRole('checkbox', { name: 'Antiparasitic' }).uncheck();
    await expect(page.getByRole('button', { name: /Worming tablet/ })).toHaveCount(0);
    await expect(page.locator('.calendar-item', { hasText: 'Rabies booster' })).toBeAttached();
    await page.getByRole('checkbox', { name: 'Vaccination' }).uncheck();
    await page.getByRole('checkbox', { name: 'Appointment' }).uncheck();
    await expect(page.getByText('No item matches your filters in this period.')).toBeVisible();
  });
});

test.describe('[US-031] [FR-084] navigation', () => {
  test('[US-031] [FR-084] previous, next and today move the period', async ({ page, backend }) => {
    const { pets, reminders } = await signInWithReminders(page, backend);
    seedCalendar(pets, reminders);
    await page.goto(`/app/calendar?view=month&date=${today}`);
    const next = nextMonthStart(today);
    await page.getByRole('button', { name: 'Next period' }).click();
    await expect(page.getByRole('grid', { name: monthName(next) })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`date=${next.slice(0, 7)}`));
    await page.getByRole('button', { name: 'Previous period' }).click();
    await expect(page.getByRole('grid', { name: monthName(today) })).toBeVisible();
    await page.getByRole('button', { name: 'Next period' }).click();
    await page.getByRole('button', { name: 'Today', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`date=${today}`));
    await expect(page.getByRole('grid', { name: monthName(today) })).toBeVisible();
  });

  test('[US-031] [FR-084] jump to date shows the month of that date', async ({ page, backend }) => {
    const { pets, reminders } = await signInWithReminders(page, backend);
    seedCalendar(pets, reminders);
    await page.goto(`/app/calendar?view=month&date=${today}`);
    await page.getByLabel('Date to show').fill('2027-03-17');
    await page.getByRole('button', { name: 'Show', exact: true }).click();
    await expect(page.getByRole('grid', { name: 'March 2027' })).toBeVisible();
    await expect(page).toHaveURL(/date=2027-03-17/);
    await expect(page.getByLabel('Date to show')).toHaveValue('2027-03-17');
  });

  test('[US-031] [FR-084] the keyboard moves between days with the arrows, Home and PageDown', async ({
    page,
    backend,
  }) => {
    const { pets, reminders } = await signInWithReminders(page, backend);
    seedCalendar(pets, reminders);
    await page.goto(`/app/calendar?view=month&date=${today}`);
    const cell = (date: string) => page.locator(`[role="gridcell"][data-date="${date}"]`);
    await cell(today).focus();
    await page.keyboard.press('ArrowRight');
    await expect(cell(addDays(today, 1))).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(cell(addDays(today, 8))).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowUp');
    await expect(cell(addDays(today, 0))).toBeFocused();
    await page.keyboard.press('PageDown');
    await expect(page.getByRole('grid', { name: monthName(nextMonthStart(today)) })).toBeVisible();
    // Roving tabindex: exactly one tab stop in the grid.
    await expect(page.locator('[role="gridcell"][tabindex="0"]')).toHaveCount(1);
  });
});

test.describe('[US-031] [NFR-022] [NFR-024] French', () => {
  test('[US-031] [NFR-022] the calendar and its detail panel are in French and pass axe', async ({
    page,
    backend,
  }) => {
    const { pets, reminders } = await signInWithReminders(page, backend, 'fr');
    seedCalendar(pets, reminders);
    await page.goto(`/app/calendar?view=month&date=${today}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Calendrier' })).toBeVisible();
    await expect(page.getByRole('grid', { name: monthName(today, 'fr-FR') })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Aujourd’hui', exact: true })).toBeVisible();
    await checkPage(page);

    if (isNarrow(page)) await page.goto(`/app/calendar?view=agenda&date=${today}`);
    await page.getByRole('button', { name: /Rabies booster/ }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Déplacer' })).toBeVisible();
    await checkPage(page);
  });

  test('[US-031] [NFR-022] the agenda passes axe in French', async ({ page, backend }) => {
    const { pets, reminders } = await signInWithReminders(page, backend, 'fr');
    seedCalendar(pets, reminders);
    await page.goto(`/app/calendar?view=agenda&date=${today}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Calendrier' })).toBeVisible();
    await expect(page.locator('.calendar-agenda')).toBeVisible();
    await checkPage(page);
  });
});

test.describe('[US-031] [NFR-002] performance', () => {
  test('[US-031] [NFR-002] a month of 200 items is rendered in 1 s or less', async ({
    page,
    backend,
    browserName,
  }) => {
    // The NFR-002 budget is measured on Chromium, like the Lighthouse run; Firefox and WebKit timings are
    // unstable under parallel CI load, and the other assertions of this file cover those engines.
    test.skip(browserName !== 'chromium', 'NFR-002 render budget measured on Chromium only');
    const { pets, reminders } = await signInWithReminders(page, backend);
    const rex = pets.addPet({ name: 'Rex', species: 'dog' });
    const monthStart = `${today.slice(0, 8)}01`;
    for (let i = 0; i < 200; i += 1) {
      reminders.addItem({
        petId: rex.petId,
        petName: 'Rex',
        title: `Synthetic item ${String(i + 1).padStart(3, '0')}`,
        dueDate: addDays(monthStart, i % 28),
        dueTime: `${String(8 + (i % 10)).padStart(2, '0')}:00`,
      });
    }
    // Start on the previous month; the click on "Next period" loads the 200-item month.
    await page.goto(`/app/calendar?view=month&date=${addDays(monthStart, -15)}`);
    await expect(page.getByRole('grid')).toBeVisible();

    const elapsed = await page.evaluate(
      () =>
        new Promise<number>((resolve, reject) => {
          const start = performance.now();
          const next = document.querySelector<HTMLButtonElement>(
            'button[aria-label="Next period"]',
          );
          if (!next) {
            reject(new Error('no Next period button'));
            return;
          }
          const total = (): number =>
            Array.from(document.querySelectorAll('.calendar-grid__badge')).reduce(
              (sum, badge) => sum + Number(badge.textContent),
              0,
            );
          const tick = (): void => {
            if (total() === 200) resolve(performance.now() - start);
            else if (performance.now() - start > 8000) reject(new Error(`rendered ${total()}`));
            else requestAnimationFrame(tick);
          };
          next.click();
          requestAnimationFrame(tick);
        }),
    );
    expect(elapsed).toBeLessThanOrEqual(1000);
    expect(reminders.callsTo('GET', /\/v1\/calendar\?/).length).toBeGreaterThan(1);
    await expectNoHorizontalScroll(page);
  });
});

test.describe('[R-10] visual evidence', () => {
  test('[R-10] screenshots of the month, week and agenda views at 320, 768 and desktop', async ({
    page,
    backend,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'one browser takes the evidence');
    const { pets, reminders } = await signInWithReminders(page, backend);
    seedCalendar(pets, reminders);
    for (const view of ['month', 'week', 'agenda'] as const) {
      await page.goto(`/app/calendar?view=${view}&date=${today}`);
      await expect(page.locator('.calendar-item', { hasText: 'Rabies booster' })).toBeAttached();
      for (const [label, width] of Object.entries(SHOT_WIDTHS)) {
        await shot(page, `calendar-${view}`, width, label);
      }
    }
  });
});
