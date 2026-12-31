// Visual and accessibility pass of the 010 screens [NFR-022] [NFR-024] [US-052] [US-053] [US-054] [US-056] [FR-046]
// [FR-172] (T035): trip wizard (4 steps), quick check result, trips list, trip detail with the checklist, reminders
// section and dialog, dashboard trips card, calendar trip item, `trip_result_changed` notification. At 320 px
// (mobile-320, FR and EN) and 768, 1,024 and 1,280 px (chromium): no horizontal scroll, 0 axe violations, targets of at
// least 44 px, reduced motion, CLS of the trips card (answers delayed), no nested parentheses in the zone label.
// Screenshots go to docs/quality/010-travel-readiness/visual/ when E2E_SHOTS=1. Network mocked; synthetic data only.
import fs from 'node:fs';
import path from 'node:path';
import type { Locator, Page, TestInfo } from '@playwright/test';
import { tr } from './fixtures/catalogue.ts';
import { CLS_BUDGET, observeLayoutShift, readLayoutShift } from './fixtures/cls.ts';
import { shiftDay, rid } from './fixtures/health-api.ts';
import { addPets, signInWithHealth, type HealthSession } from './fixtures/health-setup.ts';
import { expect, test, type Lang } from './fixtures/mock-cognito.ts';
import { expectNoAxeViolations, expectNoHorizontalScroll } from './fixtures/screens.ts';
import {
  installTravelApi,
  tripResultChangedNotification,
  type TravelApi,
} from './fixtures/travel-api.ts';

const SHOTS_DIR = path.resolve('docs/quality/010-travel-readiness/visual');
const SHOTS = process.env.E2E_SHOTS === '1';

const isPhone = (info: TestInfo): boolean => info.project.name === 'mobile-320';
const widthsOf = (info: TestInfo): number[] => (isPhone(info) ? [320] : [768, 1024, 1280]);
const langsOf = (info: TestInfo): Lang[] => (isPhone(info) ? ['en', 'fr'] : ['en']);

/** Interactive controls of `scope` smaller than 44 x 44 CSS px (a checkbox or radio counts with its label). */
async function smallTargets(scope: Locator): Promise<string[]> {
  return scope.evaluate(async (root) => {
    await Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined)));
    const out: string[] = [];
    const nodes = root.querySelectorAll<HTMLElement>(
      'button, a[href], select, textarea, input:not([type=hidden]), [role=button], [role=tab], summary',
    );
    for (const el of Array.from(nodes)) {
      const style = getComputedStyle(el);
      if (style.visibility === 'hidden' || style.display === 'none') continue;
      let box = el.getBoundingClientRect();
      if (box.width === 0 && box.height === 0) continue;
      if (box.width <= 1 && box.height <= 1) continue;
      if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
        const label = el.closest('.ui-check__row, label');
        if (label) box = label.getBoundingClientRect();
      }
      if (el instanceof HTMLAnchorElement && el.closest('p, li')?.textContent !== el.textContent) {
        if (style.display === 'inline') continue;
      }
      if (box.width < 43.5 || box.height < 43.5) {
        out.push(
          `${el.tagName.toLowerCase()}[${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 40)}] ${Math.round(box.width)}x${Math.round(box.height)}`,
        );
      }
    }
    return out;
  });
}

async function expectReducedMotion(page: Page): Promise<void> {
  const moving = await page.evaluate(() => {
    const ms = (value: string): number =>
      Math.max(
        ...value.split(',').map((v) => parseFloat(v) * (v.trim().endsWith('ms') ? 1 : 1000)),
      );
    const out: string[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
      const s = getComputedStyle(el);
      if (s.animationName !== 'none' && ms(s.animationDuration) > 10)
        out.push(`${el.tagName} animation`);
      if (ms(s.transitionDuration) > 10) out.push(`${el.tagName}.${el.className} transition`);
    }
    return out.slice(0, 10);
  });
  expect(moving).toEqual([]);
}

/** No sentence shows a parenthesis inside a parenthesis (the zone label sits in brackets in several sentences). */
async function expectNoNestedParentheses(page: Page): Promise<void> {
  const text = await page.locator('main').innerText();
  expect(text).not.toMatch(/\([^()]*\([^()]*\)[^()]*\)/);
}

/** Tab through the page: every stop shows a visible focus indicator (outline or box-shadow). */
async function expectVisibleFocus(page: Page, stops = 6): Promise<void> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  for (let i = 0; i < stops; i += 1) {
    await page.keyboard.press('Tab');
    const visible = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return true;
      const s = getComputedStyle(el);
      return (
        (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0) ||
        (s.boxShadow !== 'none' && s.boxShadow !== '')
      );
    });
    expect(visible, `focus stop ${String(i)}`).toBe(true);
  }
}

async function audit(
  page: Page,
  name: string,
  options: { scope?: Locator; reduced?: boolean; full?: boolean; focus?: boolean } = {},
): Promise<void> {
  const width = page.viewportSize()?.width ?? 0;
  await expectNoHorizontalScroll(page);
  await expectNoAxeViolations(page, { pageStaysInUse: true });
  expect(await smallTargets(options.scope ?? page.locator('body')), `${name} @${width}`).toEqual(
    [],
  );
  if (options.focus) await expectVisibleFocus(page);
  if (options.reduced) {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expectReducedMotion(page);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
  }
  if (SHOTS && test.info().project.name !== 'firefox') {
    fs.mkdirSync(SHOTS_DIR, { recursive: true });
    await page.screenshot({
      path: path.join(SHOTS_DIR, `${name}-${String(width)}.png`),
      fullPage: options.full ?? false,
    });
  }
}

async function atEachWidth(
  page: Page,
  info: TestInfo,
  body: (width: number) => Promise<void>,
): Promise<void> {
  for (const width of widthsOf(info)) {
    await page.setViewportSize({ width, height: width < 700 ? 700 : 900 });
    await body(width);
  }
}

// ---------------------------------------------------------------------------- synthetic data

const TRIP_ID = rid(71);
const TRIP_ID_2 = rid(72);
const TRIP_ID_3 = rid(73);

function entryOf(today: string): { date: string; at: string } {
  const date = shiftDay(today, 40);
  return { date, at: `${date}T10:00:00Z` };
}

function rule(code: string, stale = false): Record<string, unknown> {
  return {
    code,
    version: '2026.1',
    lastVerifiedOn: '2026-11-10',
    stale,
    citations: ['Regulation (EU) 576/2013, Annex III'],
    links: [{ label: 'EUR-Lex 576/2013', url: 'https://eur-lex.europa.eu/eli/reg/2013/576/oj' }],
  };
}

function checkResult(petId: string, today: string): Record<string, unknown> {
  const entry = entryOf(today);
  const windowStart = `${shiftDay(today, 38)}T10:00:00Z`;
  const windowEnd = `${shiftDay(today, 39)}T10:00:00Z`;
  return {
    evaluatedAt: `${today}T09:30:00Z`,
    overall: 'action_needed',
    reason: null,
    entry: { at: entry.at, localDate: entry.date, zone: 'Europe/Dublin' },
    rules: {
      packId: 'eu-internal',
      version: '2026.1',
      selection: 'effective',
      effectiveFrom: '2026-04-22',
      lastVerifiedOn: '2026-11-10',
      stale: true,
      staleRules: ['RULE-ECH-1'],
    },
    tripItems: [
      {
        item: 'count',
        ruleCode: 'RULE-TRV-2',
        status: 'pass',
        reasonKey: 'pass',
        params: {},
        deadlines: [],
        actions: [],
      },
    ],
    pets: [
      {
        petId,
        overall: 'action_needed',
        items: [
          {
            item: 'identification',
            ruleCode: 'RULE-ID-1',
            status: 'pass',
            reasonKey: 'pass',
            params: {},
            deadlines: [],
            actions: [],
          },
          {
            item: 'rabies_return',
            ruleCode: 'RULE-RAB-5',
            status: 'action_needed',
            reasonKey: 'rabies_expires_during_stay',
            params: { validUntil: shiftDay(today, 45) },
            deadlines: [],
            actions: ['discuss_with_vet'],
            warning: 'rabies_expires_during_stay',
          },
          {
            item: 'echinococcus',
            ruleCode: 'RULE-ECH-1',
            status: 'action_needed',
            reasonKey: 'missing',
            params: { windowStart, windowEnd },
            deadlines: [
              { kind: 'window_start', at: windowStart },
              { kind: 'window_end', at: windowEnd },
            ],
            actions: ['record_treatment', 'discuss_with_vet'],
            rule: rule('RULE-ECH-1', true),
          },
        ],
      },
    ],
    nationalNotes: [],
    notCoveredLink: null,
  };
}

function planSummary(
  petId: string,
  today: string,
  tripId: string,
  name: string,
  overall: string,
): Record<string, unknown> {
  const entry = entryOf(today);
  return {
    tripId,
    name,
    petIds: [petId],
    origin: 'FR',
    destination: 'IE',
    directFromOrigin: true,
    entryDate: entry.date,
    entryTime: '10:00',
    entryZone: 'Europe/Dublin',
    entryAt: entry.at,
    returnDate: shiftDay(entry.date, 14),
    latest: {
      evaluatedAt: `${today}T09:30:00Z`,
      overall,
      reason: null,
      rulesVersion: '2026.1',
      stale: false,
    },
    version: 1,
  };
}

function planView(petId: string, today: string): Record<string, unknown> {
  const entry = entryOf(today);
  return {
    ...planSummary(
      petId,
      today,
      TRIP_ID,
      'Summer in Ireland, with a rather long trip name',
      'action_needed',
    ),
    result: checkResult(petId, today),
    deadlineProposals: [
      {
        proposalId: 'ABCDEFGHJKMNPQRS',
        kind: 'ech_window_opens',
        petId,
        title: 'Echinococcus treatment window opens',
        dueDate: shiftDay(today, 38),
        dueTime: '10:00',
        at: `${shiftDay(today, 38)}T10:00:00Z`,
        leadDays: [1],
        created: false,
      },
      {
        proposalId: 'TVWXYZ0123456789',
        kind: 'ech_window_closes_soon',
        petId,
        title: 'Echinococcus treatment window closes soon',
        dueDate: shiftDay(today, 39),
        dueTime: null,
        leadDays: [1],
        created: true,
        seriesId: rid(75),
      },
    ],
    reminders: [],
    defaultReminder: { seriesId: rid(76), petId, matchesEntry: false, deleted: false },
    pets: [{ petId, name: 'Rex', species: 'dog', status: 'active' }],
    ...{ entryDate: entry.date },
  };
}

interface TripSession {
  session: HealthSession;
  travel: TravelApi;
  petId: string;
}

async function tripSession(
  page: Page,
  backend: Parameters<typeof signInWithHealth>[1],
  lang: Lang,
): Promise<TripSession> {
  const session = await signInWithHealth(page, backend, lang);
  const [rex] = addPets(session, 1);
  const petId = rex?.petId ?? '';
  // Same overlay as `signInAs` (later registered = runs first), with a handle on its state.
  const travel = await installTravelApi(page);
  const { today } = session;
  const result = checkResult(petId, today);
  travel.checkResult = result;
  travel.plans = [
    planSummary(
      petId,
      today,
      TRIP_ID,
      'Summer in Ireland, with a rather long trip name',
      'action_needed',
    ),
    planSummary(petId, today, TRIP_ID_2, 'Weekend', 'pass'),
    planSummary(petId, today, TRIP_ID_3, 'Norway', 'cannot_determine'),
  ];
  travel.views[TRIP_ID] = planView(petId, today);
  travel.history = [
    {
      ...result,
      trigger: 'create',
      resultHash: 'a'.repeat(64),
      engineVersion: '1.0.0',
    },
  ];
  return { session, travel, petId };
}

function dashboardTrips(
  petId: string,
  today: string,
): { trips: Record<string, unknown>[]; tripsTotal: number } {
  const entry = entryOf(today);
  const trip = (tripId: string, name: string, overall: string, stale = false) => ({
    tripId,
    name,
    destination: 'IE',
    entryDate: entry.date,
    entryTime: '10:00',
    returnDate: shiftDay(entry.date, 14),
    overall,
    evaluatedAt: `${today}T09:30:00Z`,
    petIds: [petId],
    stale,
  });
  return {
    trips: [
      trip(TRIP_ID, 'Summer in Ireland, with a rather long trip name', 'action_needed', true),
      trip(TRIP_ID_2, 'Weekend', 'pass'),
      trip(TRIP_ID_3, 'Norway', 'cannot_determine'),
    ],
    tripsTotal: 5,
  };
}

// ---------------------------------------------------------------------------- specs

for (const lang of ['en', 'fr'] as const) {
  const v = (key: string, p?: Record<string, string | number>): string =>
    tr(lang, 'travel', key, p);

  test.describe(`[US-052] [US-053] [NFR-022] [NFR-024] wizard and quick check (${lang})`, () => {
    test('wizard steps and the saved result, then the quick check result', async ({
      page,
      backend,
    }, info) => {
      test.skip(!langsOf(info).includes(lang), 'FR is checked at 320 px only');
      test.slow();
      const { session } = await tripSession(page, backend, lang);
      const entry = entryOf(session.today).date;
      await atEachWidth(page, info, async () => {
        await page.goto('/app/trips/check');
        await expect(
          page.getByRole('heading', { level: 1, name: v('wizard.quickTitle') }),
        ).toBeVisible();
        await audit(page, `wizard-pets-${lang}`, { reduced: true, focus: true, full: true });

        await page.getByLabel('Rex').check();
        await page.getByRole('button', { name: v('wizard.next') }).click();
        await page.getByLabel(v('wizard.fields.origin')).selectOption('FR');
        await page.getByLabel(v('wizard.fields.destination')).selectOption('IE');
        await expect(page.getByLabel(v('wizard.fields.directFromOrigin'))).toBeVisible();
        await audit(page, `wizard-route-${lang}`, { full: true });

        await page.getByRole('button', { name: v('wizard.next') }).click();
        await page.getByLabel(v('wizard.fields.entryDate')).fill(entry);
        await expect(page.getByLabel(v('wizard.fields.entryTime'))).toBeVisible();
        await page.getByLabel(v('wizard.fields.entryTime')).fill('10:00');
        await audit(page, `wizard-dates-${lang}`, { full: true });
        await page.getByRole('button', { name: v('wizard.next') }).click();
        await expect(page.getByText(/Dublin/).first()).toBeVisible();
        await expect(page.locator('main')).not.toContainText('{pets');
        await audit(page, `wizard-review-${lang}`, { full: true });

        await page.getByRole('button', { name: v('wizard.check') }).click();
        await expect(page.locator('#trip-result-title').first()).toBeVisible();
        await expect(page.locator('.trip-checklist__overall')).toBeVisible();
        await expectNoNestedParentheses(page);
        await audit(page, `quick-check-result-${lang}`, { reduced: true, focus: true, full: true });
      });
    });
  });

  test.describe(`[US-054] [US-056] [NFR-022] [NFR-024] trips list and detail (${lang})`, () => {
    test('list, detail with checklist and reminders, dialogs', async ({ page, backend }, info) => {
      test.skip(!langsOf(info).includes(lang), 'FR is checked at 320 px only');
      test.slow();
      await tripSession(page, backend, lang);
      await atEachWidth(page, info, async () => {
        await page.goto('/app/trips');
        await expect(page.getByRole('heading', { level: 1, name: v('list.title') })).toBeVisible();
        await expect(page.locator('.trips-list__item')).toHaveCount(3);
        await audit(page, `trips-list-${lang}`, { reduced: true, focus: true, full: true });

        await page.goto(`/app/trips/${TRIP_ID}`);
        await expect(page.locator('.trip-checklist__overall')).toBeVisible();
        await expect(page.getByRole('heading', { name: v('reminders.section') })).toBeVisible();
        await expectNoNestedParentheses(page);
        await audit(page, `trip-detail-${lang}`, { reduced: true, focus: true, full: true });

        await page.getByRole('button', { name: v('reminders.open') }).click();
        const dialog = page.getByRole('dialog', { name: v('reminders.dialogTitle') });
        await expect(dialog).toBeVisible();
        await audit(page, `trip-reminders-dialog-${lang}`, { scope: dialog, reduced: true });
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();

        await page.getByRole('button', { name: v('detail.delete') }).click();
        const confirm = page.getByRole('dialog', { name: v('detail.delete') });
        await expect(confirm).toBeVisible();
        await audit(page, `trip-delete-dialog-${lang}`, { scope: confirm });
        await page.keyboard.press('Escape');
        await expect(confirm).toBeHidden();
      });
    });
  });

  test.describe(`[US-018] [US-031] [US-036] [NFR-022] [NFR-024] dashboard, calendar, notification (${lang})`, () => {
    test('trips card, calendar trip item and the trip_result_changed notification', async ({
      page,
      backend,
    }, info) => {
      test.skip(!langsOf(info).includes(lang), 'FR is checked at 320 px only');
      test.slow();
      const { session, petId } = await tripSession(page, backend, lang);
      const { trips, tripsTotal } = dashboardTrips(petId, session.today);
      session.dashboard.dashboard = {
        today: session.today,
        hasArchivedPets: false,
        pets: [
          {
            petId,
            rabies: { status: 'valid', validUntil: '2027-12-28', daysLeft: 300 },
            overdueCount: 0,
            next: [],
          },
        ],
        needsAttention: [],
        upcoming: [],
        pendingImports: [],
        pendingImportsTotal: 0,
        trips,
        tripsTotal,
      };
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
      session.reminders.addNotification(tripResultChangedNotification(TRIP_ID));
      await atEachWidth(page, info, async () => {
        await page.goto('/app');
        const card = page.locator('section.dashboard-trips');
        await expect(card.locator('.dashboard-trips__item')).toHaveCount(3);
        await expect(card.locator('.ui-overall').first()).toBeVisible();
        await audit(page, `trips-card-${lang}`, { reduced: true, focus: true, full: true });

        await page.goto('/app/calendar');
        const item = page.locator('.calendar-trip').first();
        await expect(item).toBeVisible();
        await audit(page, `calendar-trip-${lang}`, { reduced: true, full: true });

        await page.goto('/app/notifications');
        await expect(page.locator('[data-type="trip_result_changed"]')).toBeVisible();
        await audit(page, `notification-trip-${lang}`, { reduced: true, full: true });
      });
    });
  });
}

test.describe('[NFR-022] CLS of the trips card', () => {
  test('the card reserves its height while the dashboard and the words load', async ({
    page,
    backend,
  }, info) => {
    test.skip(isPhone(info) === false && info.project.name !== 'chromium', 'chromium engines only');
    const { session, petId } = await tripSession(page, backend, 'en');
    const { trips, tripsTotal } = dashboardTrips(petId, session.today);
    session.dashboard.dashboard = {
      today: session.today,
      hasArchivedPets: false,
      pets: [
        {
          petId,
          rabies: { status: 'valid', validUntil: '2027-12-28', daysLeft: 300 },
          overdueCount: 0,
          next: [],
        },
      ],
      needsAttention: [],
      upcoming: [],
      pendingImports: [],
      pendingImportsTotal: 0,
      trips,
      tripsTotal,
    };
    await page.route(/\/v1\/dashboard/, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await route.fallback();
    });
    await observeLayoutShift(page);
    await atEachWidth(page, info, async (width) => {
      await page.goto('/app');
      await expect(page.getByRole('button', { name: /^(Sign out|Menu)$/ }).first()).toBeAttached();
      await expect(page.getByRole('link', { name: 'Sign in' })).toHaveCount(0);
      await page.evaluate(() => {
        (window as unknown as { __cls: number }).__cls = 0;
      });
      await expect(
        page.locator('section.dashboard-trips .dashboard-trips__item').first(),
      ).toBeVisible({
        timeout: 15_000,
      });
      await expect(page.locator('section.dashboard-trips .ui-overall').first()).toBeVisible();
      const cls = await readLayoutShift(page);
      expect(cls, `CLS /app @${String(width)}`).toBeLessThanOrEqual(CLS_BUDGET);
    });
  });
});
