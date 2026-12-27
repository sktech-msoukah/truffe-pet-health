// Shared setup of the 005 e2e specs [US-018..US-034]: sign-in with pets, the 004 overlay, a fresh health mock and
// dashboard mock (the later route wins), the occurrence actions, and builders of dashboard and calendar documents.
// Additive: nothing here changes what the 001-004 specs rely on. Synthetic data only.
import type { Page, Route } from '@playwright/test';
import { installDashboardApi, todayLocal, type DashboardApi } from './dashboard-api.ts';
import { installContactsApi } from './contacts-api.ts';
import { installDocumentsApi } from './documents-api.ts';
import { installImportsApi } from './imports-api.ts';
import { installHealthApi, rid, shiftDay, type HealthApi } from './health-api.ts';
import { API_ORIGIN, type Lang, type MockBackend } from './mock-cognito.ts';
import type { PetDoc } from './pets-api.ts';
import { signInWithReminders, type SignedInWithReminders } from './reminders-api.ts';

export const SERIES = rid(90);
export const occId = (n: number, series = SERIES): string =>
  `${series}.${series}.${String(n).padStart(6, '0')}`;

export interface HealthSession extends SignedInWithReminders {
  health: HealthApi;
  dashboard: DashboardApi;
  occurrences: OccurrenceMock;
  today: string;
}

export async function signInWithHealth(
  page: Page,
  backend: MockBackend,
  lang: Lang = 'en',
): Promise<HealthSession> {
  const signed = await signInWithReminders(page, backend, lang);
  const dashboard = await installDashboardApi(page);
  const health = await installHealthApi(page);
  await installDocumentsApi(page);
  await installContactsApi(page);
  await installImportsApi(page);
  const occurrences = await installOccurrenceActions(page);
  return { ...signed, health, dashboard, occurrences, today: todayLocal() };
}

export function addPets(session: HealthSession, count = 1): PetDoc[] {
  const names = ['Rex', 'Miso', 'Furet'];
  const species = ['dog', 'cat', 'ferret'] as const;
  return Array.from({ length: count }, (_, i) =>
    session.pets.addPet({ name: names[i] ?? `Pet${i}`, species: species[i % 3] ?? 'dog' }),
  );
}

// ---------------------------------------------------------------------------- occurrence actions

export interface OccurrenceCall {
  method: string;
  path: string;
  body: Record<string, unknown>;
  headers: Record<string, string>;
}

export interface OccurrenceMock {
  calls: OccurrenceCall[];
  /** `GET /v1/occurrences/:id` answers (detail documents). */
  details: Map<string, unknown>;
  /** `recordPrefill` returned by the next `done`. */
  donePrefill: unknown;
  /** Status the next write answers (once). */
  failNext: number | null;
  callsTo: (action: string) => OccurrenceCall[];
}

const ISO = '2026-12-20T10:00:00Z';

export function seriesDoc(
  petId: string,
  seriesId: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    seriesId,
    petId,
    title: 'Series',
    category: 'medication',
    anchorDate: todayLocal(),
    dueTime: null,
    recurrence: { type: 'none' },
    repeatFrom: 'completion',
    leadDays: [0],
    channels: ['inapp'],
    state: 'active',
    recurring: false,
    version: 1,
    createdAt: ISO,
    updatedAt: ISO,
    ...extra,
  };
}

export function occurrenceDoc(
  petId: string,
  occurrenceId: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    occurrenceId,
    seriesId: occurrenceId.split('.')[0],
    petId,
    seq: 1,
    title: 'Item',
    category: 'medication',
    dueDate: todayLocal(),
    dueTime: null,
    state: 'scheduled',
    snoozed: false,
    notes: null,
    projected: false,
    version: 1,
    ...extra,
  };
}

async function installOccurrenceActions(page: Page): Promise<OccurrenceMock> {
  const state: OccurrenceMock = {
    calls: [],
    details: new Map(),
    donePrefill: null,
    failNext: null,
    callsTo: (action) => state.calls.filter((c) => c.path.endsWith(`/${action}`)),
  };
  const handle = async (route: Route): Promise<void> => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fallback();
    const url = new URL(request.url());
    const m = /^\/v1\/occurrences\/([^/]+)(?:\/(done|skip|snooze|reschedule))?$/.exec(url.pathname);
    if (!m) return route.fallback();
    const id = decodeURIComponent(m[1] ?? '');
    const cors = {
      'access-control-allow-origin': request.headers().origin ?? '*',
      'access-control-expose-headers': 'x-correlation-id,etag',
      vary: 'origin',
      'content-type': 'application/json',
    };
    if (request.method() === 'GET') {
      const detail = state.details.get(id);
      if (!detail) return route.fallback();
      return route.fulfill({ status: 200, headers: cors, body: JSON.stringify(detail) });
    }
    if (request.method() !== 'POST' || !m[2]) return route.fallback();
    let body: Record<string, unknown> = {};
    try {
      body = request.postData() ? (JSON.parse(request.postData() ?? '') as typeof body) : {};
    } catch {
      body = {};
    }
    state.calls.push({ method: 'POST', path: url.pathname, body, headers: request.headers() });
    if (state.failNext !== null) {
      const status = state.failNext;
      state.failNext = null;
      return route.fulfill({
        status,
        headers: cors,
        body: JSON.stringify({ code: 'SERVICE_UNAVAILABLE', message: 'errors.serviceUnavailable' }),
      });
    }
    const petId = rid(1);
    const series = id.split('.')[0] ?? SERIES;
    const doneState = m[2] === 'skip' ? 'skipped' : m[2] === 'done' ? 'done' : 'scheduled';
    const occurrence = occurrenceDoc(petId, id, { state: doneState, version: 2 });
    const payload =
      m[2] === 'done' || m[2] === 'skip'
        ? {
            occurrence,
            series: seriesDoc(petId, series),
            next: null,
            recordPrefill: state.donePrefill,
          }
        : { occurrence, series: seriesDoc(petId, series) };
    return route.fulfill({ status: 200, headers: cors, body: JSON.stringify(payload) });
  };
  await page.route(new RegExp(`^${API_ORIGIN.replace(/[.]/g, '\\.')}/v1/occurrences/`), handle);
  return state;
}

// ---------------------------------------------------------------------------- builders

export interface ItemInput {
  id: string;
  kind: 'reminder' | 'appointment' | 'dose' | 'course';
  petId: string;
  title: string;
  dayOffset: number;
  state?: 'overdue' | 'due_today' | 'due_soon' | 'scheduled';
  time?: string;
  recordId?: string;
  dosageText?: string | undefined;
  doseCount?: number;
  category?: string;
  actions?: string[];
  seriesId?: string;
}

/** A `DashboardItem` (strict schema). */
export function dashItem(i: ItemInput): Record<string, unknown> {
  const state =
    i.state ?? (i.dayOffset < 0 ? 'overdue' : i.dayOffset === 0 ? 'due_today' : 'scheduled');
  const defaults: Record<ItemInput['kind'], string[]> = {
    reminder: ['done', 'snooze', 'open'],
    dose: ['given', 'skipped', 'open_course'],
    appointment: ['complete_appointment', 'cancel_appointment', 'open'],
    course: ['open_course'],
  };
  const item: Record<string, unknown> = {
    id: i.id,
    kind: i.kind,
    seriesId: i.seriesId ?? SERIES,
    petId: i.petId,
    category:
      i.category ??
      (i.kind === 'appointment'
        ? 'appointment'
        : i.kind === 'reminder'
          ? 'vaccination'
          : 'medication'),
    title: i.title,
    dueDate: shiftDay(todayLocal(), i.dayOffset),
    state,
    version: 1,
    actions: i.actions ?? defaults[i.kind],
  };
  if (i.kind !== 'course')
    item.occurrenceId = occId(Number(i.id.replace(/\D/g, '') || 1), i.seriesId);
  if (i.time) item.dueTime = i.time;
  if (i.recordId) item.recordId = i.recordId;
  if (i.dosageText) item.dosageText = i.dosageText;
  if (i.doseCount) item.doseCount = i.doseCount;
  return item;
}
