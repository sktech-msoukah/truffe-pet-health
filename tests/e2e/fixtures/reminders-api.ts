// Network mocks for the 004 e2e [US-031] [US-032] [US-036] [US-037] [FR-083..FR-089] [FR-100] [FR-103]: calendar,
// saved filter, occurrences (detail, reschedule), quick-add creation, notification centre and the public
// unsubscribe. Installed after the 001 backend, the 002 overlay and the 003 pets overlay (a route registered
// later runs first); anything it does not handle falls back. Responses mirror contracts/openapi.yaml (the web
// client validates them with the strict shared schemas, so a drift fails the tests). Synthetic data only.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page, Route } from '@playwright/test';
import { API_ORIGIN, type Lang, type MockBackend } from './mock-cognito.ts';
import { signInWithPets, todayBrussels, type PetsApi, type SignedInWithPets } from './pets-api.ts';

export type Category =
  'vaccination' | 'antiparasitic' | 'medication' | 'appointment' | 'travel' | 'weight' | 'other';
export type OccState =
  'scheduled' | 'due_soon' | 'due_today' | 'overdue' | 'done' | 'skipped' | 'cancelled';

export interface ItemDoc {
  occurrenceId: string;
  seriesId: string;
  petId: string;
  petName: string;
  petColour: number;
  title: string;
  category: Category;
  dueDate: string;
  dueTime: string | null;
  state: OccState;
  version: number;
  recurring: boolean;
  notes: string | null;
}

export interface NotificationDoc {
  notificationId: string;
  type: string;
  titleKey: string;
  params: Record<string, string | number | boolean>;
  link: string | null;
  read: boolean;
  createdAt: string;
}

export interface Call {
  method: string;
  path: string;
  body: unknown;
  headers: Record<string, string>;
}

export const VALID_UNSUBSCRIBE_TOKEN = 'dGVzdC1wYXlsb2Fk.c3ludGhldGljLXNpZw';

export interface RemindersApi {
  items: ItemDoc[];
  /** Saved calendar filter (empty list means all). */
  filter: { petIds: string[]; categories: Category[] };
  notifications: NotificationDoc[];
  /** Notifications per page (small, so "Show more" is exercised). */
  notificationsPageSize: number;
  /** 010 trip layer of `GET /v1/calendar` (default none). */
  trips: Record<string, unknown>[];
  /** Next reschedule answers 409 RESOURCE_READ_ONLY (the item closed elsewhere). */
  readOnlyNext: boolean;
  /** Unsubscribe tokens accepted (anything else gets 400 `invalid_token`). */
  unsubscribeFailuresLeft: number;
  calls: Call[];
  callsTo: (method: string, pattern: RegExp) => Call[];
  addItem: (
    partial: Partial<ItemDoc> & { petId: string; petName: string; title: string; dueDate: string },
  ) => ItemDoc;
  addNotification: (partial?: Partial<NotificationDoc>) => NotificationDoc;
}

/** `YYYY-MM-DD` plus `days` days (UTC arithmetic, no zone shift). */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** First day of the month after the one containing `date`. */
export function nextMonthStart(date: string): string {
  const d = new Date(`${date.slice(0, 7)}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1);
  return d.toISOString().slice(0, 10);
}

/** A day of the current month that is neither today nor on a month edge, so the grid shows it. */
export function dayOfThisMonth(offsetFromToday: number): string {
  return addDays(todayBrussels(), offsetFromToday);
}

/** Crockford-safe 26-character id. */
function id26(prefix: string, n: number): string {
  return `${prefix}${String(n).padStart(26 - prefix.length, '0')}`;
}

const ISO = new Date().toISOString();

export async function installRemindersApi(page: Page, pets: PetsApi): Promise<RemindersApi> {
  let counter = 0;
  const state: RemindersApi = {
    items: [],
    filter: { petIds: [], categories: [] },
    notifications: [],
    notificationsPageSize: 3,
    trips: [],
    readOnlyNext: false,
    unsubscribeFailuresLeft: 0,
    calls: [],
    callsTo: (method, pattern) =>
      state.calls.filter((c) => c.method === method && pattern.test(c.path)),
    addItem: (partial) => {
      counter += 1;
      const item: ItemDoc = {
        occurrenceId: `${id26('01S', counter)}.${id26('01Q', counter)}.000001`,
        seriesId: id26('01S', counter),
        petColour: 0,
        category: 'vaccination',
        dueTime: null,
        state: 'scheduled',
        version: 1,
        recurring: false,
        notes: null,
        ...partial,
      };
      state.items.push(item);
      return item;
    },
    addNotification: (partial = {}) => {
      counter += 1;
      const n: NotificationDoc = {
        notificationId: id26('01N', counter),
        type: 'reminder',
        titleKey: 'reminder.lead',
        params: { petName: 'Rex', title: 'Rabies booster', dueDate: todayBrussels(3) },
        link: '/app/calendar',
        read: false,
        createdAt: new Date(Date.now() - counter * 60_000).toISOString(),
        ...partial,
      };
      state.notifications.push(n);
      return n;
    },
  };

  const unread = (): number => state.notifications.filter((n) => !n.read).length;
  const OPEN = new Set<OccState>(['scheduled', 'due_soon', 'due_today', 'overdue']);

  const series = (item: ItemDoc): Record<string, unknown> => ({
    seriesId: item.seriesId,
    petId: item.petId,
    title: item.title,
    category: item.category,
    anchorDate: item.dueDate,
    dueTime: item.dueTime,
    recurrence: { type: 'none' },
    repeatFrom: 'completion',
    leadDays: [7, 0],
    channels: ['inapp', 'email'],
    state: 'active',
    recurring: item.recurring,
    version: 1,
    createdAt: ISO,
    updatedAt: ISO,
  });
  const occurrence = (item: ItemDoc): Record<string, unknown> => ({
    occurrenceId: item.occurrenceId,
    seriesId: item.seriesId,
    petId: item.petId,
    seq: 1,
    title: item.title,
    category: item.category,
    dueDate: item.dueDate,
    dueTime: item.dueTime,
    state: item.state,
    snoozed: false,
    notes: item.notes,
    projected: false,
    version: item.version,
  });
  const calendarItem = (item: ItemDoc): Record<string, unknown> => ({
    id: item.occurrenceId,
    kind: 'reminder',
    occurrenceId: item.occurrenceId,
    seriesId: item.seriesId,
    petId: item.petId,
    petName: item.petName,
    petColour: item.petColour,
    category: item.category,
    title: item.title,
    dueDate: item.dueDate,
    dueTime: item.dueTime,
    state: item.state,
    projected: false,
    recurring: item.recurring,
    version: item.version,
  });

  const handle = async (route: Route): Promise<void> => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fallback();
    const url = new URL(request.url());
    const method = request.method();
    const path = url.pathname;
    let body: Record<string, unknown> = {};
    try {
      body = request.postData() ? (JSON.parse(request.postData() ?? '') as typeof body) : {};
    } catch {
      body = {};
    }
    state.calls.push({ method, path: path + url.search, body, headers: request.headers() });
    const cors = {
      'access-control-allow-origin': request.headers().origin ?? '*',
      'access-control-expose-headers': 'x-correlation-id',
      vary: 'origin',
    };
    const json = (status: number, payload: unknown): Promise<void> =>
      route.fulfill({
        status,
        headers: { ...cors, 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
    const error = (
      status: number,
      code: string,
      key: string,
      details?: Record<string, unknown>,
    ): Promise<void> =>
      json(status, { code, message: `errors.${key}`, ...(details ? { details } : {}) });

    // ------------------------------------------------------------ calendar
    if (path === '/v1/calendar' && method === 'GET') {
      const from = url.searchParams.get('from') ?? '';
      const to = url.searchParams.get('to') ?? '';
      const petIds = (url.searchParams.get('petIds') ?? '').split(',').filter(Boolean);
      const categories = (url.searchParams.get('categories') ?? '').split(',').filter(Boolean);
      const items = state.items
        .filter((i) => i.dueDate >= from && i.dueDate <= to)
        .filter((i) => petIds.length === 0 || petIds.includes(i.petId))
        .filter((i) => categories.length === 0 || categories.includes(i.category))
        .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
        .map(calendarItem);
      return json(200, {
        from,
        to,
        today: todayBrussels(),
        timeZone: 'Europe/Brussels',
        items,
        pets: pets.pets
          .filter((p) => p.status === 'active')
          .map((p, index) => ({ petId: p.petId, name: p.name, colour: index % 8 })),
        truncated: false,
        trips: state.trips,
      });
    }
    if (path === '/v1/calendar/filter') {
      if (method === 'PUT') {
        state.filter = {
          petIds: (body.petIds as string[]) ?? [],
          categories: (body.categories as Category[]) ?? [],
        };
      }
      return json(200, { ...state.filter, updatedAt: null });
    }

    // ------------------------------------------------------------ occurrences
    const occ = /^\/v1\/occurrences\/([^/]+)(?:\/(reschedule))?$/.exec(path);
    if (occ) {
      const item = state.items.find((i) => i.occurrenceId === decodeURIComponent(occ[1] ?? ''));
      if (!item) return error(404, 'NOT_FOUND', 'notFound');
      if (!occ[2] && method === 'GET') {
        const actions = OPEN.has(item.state)
          ? ['done', 'snooze', 'skip', 'reschedule', 'edit', 'cancel_series', 'delete_series']
          : [];
        return json(200, {
          occurrence: occurrence(item),
          series: series(item),
          current: true,
          actions,
        });
      }
      if (occ[2] === 'reschedule' && method === 'POST') {
        if (state.readOnlyNext) {
          state.readOnlyNext = false;
          item.state = 'done';
          return error(409, 'RESOURCE_READ_ONLY', 'resourceReadOnly', {
            reason: 'occurrence_closed',
          });
        }
        const sent = Number(String(request.headers()['if-match'] ?? '').replace(/[^0-9]/g, ''));
        if (sent !== item.version) return error(409, 'VERSION_CONFLICT', 'versionConflict');
        item.dueDate = String(body.dueDate);
        item.dueTime = typeof body.dueTime === 'string' ? body.dueTime : null;
        item.version += 1;
        return json(200, { occurrence: occurrence(item), series: series(item) });
      }
    }

    // ------------------------------------------------------------ quick add
    if (path === '/v1/reminders' && method === 'POST') {
      const pet = pets.pets.find((p) => p.petId === body.petId);
      const item = state.addItem({
        petId: String(body.petId),
        petName: pet?.name ?? 'Pet',
        title: String(body.title),
        dueDate: String(body.dueDate),
        category: body.category as Category,
      });
      return json(201, {
        series: series(item),
        current: occurrence(item),
        history: [],
      });
    }

    // ------------------------------------------------------------ notifications
    if (path === '/v1/notifications/unread-count' && method === 'GET') {
      return json(200, { unread: unread() });
    }
    if (path === '/v1/notifications/read' && method === 'POST') {
      const ids = Array.isArray(body.ids) ? (body.ids as string[]) : null;
      for (const n of state.notifications)
        if (body.all === true || ids?.includes(n.notificationId)) n.read = true;
      return json(200, { unread: unread() });
    }
    if (path === '/v1/notifications' && method === 'GET') {
      const sorted = [...state.notifications].sort((a, b) =>
        b.createdAt.localeCompare(a.createdAt),
      );
      const start = Number(url.searchParams.get('cursor') ?? 0);
      const slice = sorted.slice(start, start + state.notificationsPageSize);
      const next = start + state.notificationsPageSize < sorted.length;
      return json(200, {
        items: slice,
        ...(next ? { nextCursor: String(start + state.notificationsPageSize) } : {}),
        unread: unread(),
      });
    }

    // ------------------------------------------------------------ public unsubscribe
    if (path === '/v1/email/unsubscribe' && method === 'POST') {
      if (state.unsubscribeFailuresLeft > 0) {
        state.unsubscribeFailuresLeft -= 1;
        return error(503, 'SERVICE_UNAVAILABLE', 'serviceUnavailable');
      }
      if (url.searchParams.get('t') !== VALID_UNSUBSCRIBE_TOKEN) {
        return error(400, 'VALIDATION_FAILED', 'validation', {
          issues: [{ path: ['t'], code: 'invalid_token' }],
        });
      }
      return json(200, { status: 'unsubscribed' });
    }
    return route.fallback();
  };

  await page.route(
    new RegExp(
      `^${API_ORIGIN.replace(/[.]/g, '\\.')}/v1/(calendar|occurrences|reminders|notifications|email/unsubscribe)`,
    ),
    handle,
  );
  return state;
}

export interface SignedInWithReminders extends SignedInWithPets {
  reminders: RemindersApi;
}

/** Signs in through the real UI and installs the 003 and 004 routes before any calendar page. */
export async function signInWithReminders(
  page: Page,
  backend: MockBackend,
  lang: Lang = 'en',
): Promise<SignedInWithReminders> {
  const signedIn = await signInWithPets(page, backend, lang);
  const reminders = await installRemindersApi(page, signedIn.pets);
  return { ...signedIn, reminders };
}

/** Installs only the public 004 routes (a visitor: no sign-in), for the unsubscribe page. */
export async function installPublicReminders(page: Page): Promise<RemindersApi> {
  return installRemindersApi(page, { pets: [] } as unknown as PetsApi);
}

/** Seeds two pets and a handful of synthetic items around today; returns the pets and items. */
export function seedCalendar(
  pets: PetsApi,
  reminders: RemindersApi,
): { rex: { petId: string }; miso: { petId: string }; items: Record<string, ItemDoc> } {
  const rex = pets.addPet({ name: 'Rex', species: 'dog' });
  const miso = pets.addPet({ name: 'Miso', species: 'cat' });
  const today = todayBrussels();
  const items = {
    rabies: reminders.addItem({
      petId: rex.petId,
      petName: 'Rex',
      petColour: 0,
      title: 'Rabies booster',
      dueDate: today,
      state: 'due_today',
    }),
    worming: reminders.addItem({
      petId: miso.petId,
      petName: 'Miso',
      petColour: 1,
      title: 'Worming tablet',
      category: 'antiparasitic',
      dueDate: today,
      dueTime: '09:30',
    }),
    vet: reminders.addItem({
      petId: rex.petId,
      petName: 'Rex',
      petColour: 0,
      title: 'Vet check-up',
      category: 'appointment',
      dueDate: addDays(today, 2),
      recurring: true,
    }),
    old: reminders.addItem({
      petId: miso.petId,
      petName: 'Miso',
      petColour: 1,
      title: 'Flea treatment',
      category: 'antiparasitic',
      dueDate: addDays(today, 1),
      state: 'done',
    }),
  };
  return { rex, miso, items };
}

/** Folder of the R-10 screenshots (synthetic data only). */
export const VISUAL_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  'docs',
  'quality',
  '004-reminders-calendar-email',
  'visual',
);

export const SHOT_WIDTHS = { '320': 320, '768': 768, desktop: 1280 } as const;

/** Resizes the page to one R-10 width, waits for the layout, and saves a full-page screenshot. */
export async function shot(page: Page, name: string, width: number, label: string): Promise<void> {
  await page.setViewportSize({ width, height: width === 320 ? 640 : 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  fs.mkdirSync(VISUAL_DIR, { recursive: true });
  await page.screenshot({ path: path.join(VISUAL_DIR, `${name}-${label}.png`), fullPage: true });
}
