// Dashboard read (CL-16, CL-17; data-model AP-18 refined and section 5.3) [US-018] [US-019] [FR-042] [FR-043]
// [FR-044] [FR-045] [FR-071] [FR-076] [NFR-001] [NFR-023].
//   GET /v1/dashboard   four parallel GSI1 queries (active pets, pending agenda up to today + 30, closed agenda due
//                       today, active series), then a pure composition. Never a Scan; every query is bounded to 5
//                       pages (a bound reached sets `truncated`). Trips (010, CL-23): one LSI1 query (AP-84), `latest` only, never evaluated. 007 adds one GSI1 query
//                       (pending imports, CL-29) whose fields are optional and absent when there is none.
// Logs: counts only, never titles, dosage, pet names or ids (CL-21).
import {
  DASHBOARD_LIMITS,
  type DashboardItem,
  type DashboardPet,
  type DashboardResponse,
  type DashboardTrip,
  type DashboardWeek,
} from '@truffe-pet-health/shared/api/dashboard';
import { TRAVEL_LIMITS } from '@truffe-pet-health/shared/travel/limits';
import type { RabiesSlot } from '@truffe-pet-health/shared/api/records';
import { GSI1_PREFIX, encodeOccurrenceRef } from '@truffe-pet-health/shared/model/keys';
import { todayInZone } from '@truffe-pet-health/shared/pets/dates';
import {
  addDays,
  expandDoses,
  expandSeries,
  isoWeekday,
  occurrenceState,
} from '@truffe-pet-health/shared/time/index';
import type { PlainItem } from '../platform/ddb-errors.ts';
import { ok } from '../platform/http.ts';
import { logger } from '../platform/logger.ts';
import { route } from '../platform/middleware/index.ts';
import { readOwnerContext } from '../platform/owner-context.ts';
import { computeRabiesSlots, type SlotPet } from '../rules/rabies-status.ts';
import { listPendingImports, type PendingImports } from '../imports/queries.ts';
import { agendaRange, listTripsFrom, prefixed, toActivePets, type ActivePet } from './calendar.ts';
import { classifyDose, dosePlanOf } from './doses.ts';
import { asArray, seriesIdOf, seriesKindOf, seriesSchedule } from './view.ts';

/** Days ahead covered by "Next 30 days". */
export const DASHBOARD_HORIZON_DAYS = 30;
const MAX_DOSES_PER_COURSE = 400;
/** Archived pets are stored under their status (pets/pets.ts AP-07b): deceased and rehomed. */
const ARCHIVED_PET_PREFIXES = ['PET#deceased#', 'PET#rehomed#'] as const;

type Item = DashboardItem;

type PendingState = Item['state'];
/** State of a pending item (never `done` or `skipped`). */
const pendingState = (dueDate: string, today: string, snoozedUntil?: string): PendingState =>
  occurrenceState(
    { state: 'pending', dueDate, snoozedUntil: snoozedUntil ?? null },
    today,
  ) as PendingState;

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

/** Monday of the ISO week of a local date. */
export const weekStartOf = (date: string): string => addDays(date, 1 - isoWeekday(date));

export interface DashboardInput {
  sub: string;
  now?: Date;
}

interface Composition {
  today: string;
  pets: readonly ActivePet[];
  pending: readonly PlainItem[];
  closedToday: readonly PlainItem[];
  series: readonly PlainItem[];
  sub: string;
  truncated: boolean;
  hasArchivedPets: boolean;
  /** 007 (CL-29): pending imports; the fields are emitted only when there is at least one. */
  pendingImports?: PendingImports;
  /** 009 (FR-154): rabies slot by pet id; a pet without an entry is `unknown`. */
  rabies?: ReadonlyMap<string, RabiesSlot>;
  /** 010 (CL-23): the upcoming trips (sorted by entry instant, at most 50); `trips` is emitted when there is one. */
  upcomingTrips?: readonly PlainItem[];
}

const compareItems = (order: ReadonlyMap<string, number>) => (a: Item, b: Item) =>
  a.dueDate.localeCompare(b.dueDate) ||
  // Untimed first, like the `--:--` of the agenda key.
  (a.dueTime ?? '--:--').localeCompare(b.dueTime ?? '--:--') ||
  (order.get(a.petId) ?? 0) - (order.get(b.petId) ?? 0) ||
  a.id.localeCompare(b.id);

/** Pure composition of the four reads (data-model section 5.3). */
export function composeDashboard(c: Composition): DashboardResponse {
  const { today, sub } = c;
  const horizon = addDays(today, DASHBOARD_HORIZON_DAYS);
  const tomorrow = addDays(today, 1);
  const order = new Map(c.pets.map((p, i) => [p.petId, i]));
  const compare = compareItems(order);
  const activePet = (petId: unknown): boolean => order.has(String(petId));

  const seriesById = new Map(
    c.series
      .filter((s) => s.ownerId === sub && activePet(s.petId))
      .map((s) => [seriesIdOf(s), s] as [string, PlainItem]),
  );
  const isDose = (seriesId: string): boolean =>
    seriesKindOf(seriesById.get(seriesId) ?? {}) === 'dose';

  const needsAttention: Item[] = [];
  const dated: Item[] = []; // reminders and appointments due today or later (<= horizon)
  const overdue = new Map<string, number>();
  const storedSeqs = new Map<string, Set<number>>();

  // 1. Pending occurrences (AP-18 query 2).
  for (const occ of c.pending) {
    if (occ.ownerId !== sub || occ.state !== 'pending' || !activePet(occ.petId)) continue;
    const seriesId = String(occ.seriesId);
    const seq = Number(occ.seq);
    const seqs = storedSeqs.get(seriesId) ?? new Set<number>();
    seqs.add(seq);
    storedSeqs.set(seriesId, seqs);
    // A pending dose is only the chain's current dose: today's ones are listed below, the others are not shown.
    if (isDose(seriesId)) continue;
    const series = seriesById.get(seriesId);
    const kind = series === undefined ? 'reminder' : seriesKindOf(series);
    const dueDate = String(occ.dueDate);
    const snoozedUntil = str(occ.snoozedUntil);
    const dueTime = str(occ.dueTime);
    const state = pendingState(dueDate, today);
    const current = series !== undefined && Number(series.currentSeq) === seq;
    const recordId = str(series?.sourceRecordId);
    const item: Item = {
      id: encodeOccurrenceRef({ petId: String(occ.petId), seriesId, seq }),
      kind: kind === 'appointment' ? 'appointment' : 'reminder',
      occurrenceId: encodeOccurrenceRef({ petId: String(occ.petId), seriesId, seq }),
      seriesId,
      petId: String(occ.petId),
      category: occ.category as Item['category'],
      title: String(occ.title),
      dueDate,
      ...(dueTime === undefined ? {} : { dueTime }),
      state,
      ...(snoozedUntil === undefined ? {} : { snoozedUntil }),
      ...(recordId === undefined ? {} : { recordId }),
      projected: false,
      version: Number(occ.version),
      actions:
        kind === 'appointment'
          ? dueDate < today
            ? ['complete_appointment', 'cancel_appointment', 'open']
            : current
              ? ['snooze', 'open']
              : ['open']
          : current
            ? ['done', 'snooze', 'open']
            : ['open'],
    };
    if (dueDate < today) {
      overdue.set(item.petId, (overdue.get(item.petId) ?? 0) + 1);
      needsAttention.push(item);
    } else if (dueDate === today) {
      needsAttention.push(item);
      dated.push(item);
    } else if (dueDate <= horizon) {
      dated.push(item);
    }
  }

  // 2. Reminder series projection, tomorrow to today + 30 (004 rule: stored and materialised seqs are skipped).
  for (const [seriesId, series] of seriesById) {
    if (seriesKindOf(series) === 'dose') continue;
    const kind = seriesKindOf(series);
    const recordId = str(series.sourceRecordId);
    const projected = expandSeries(seriesSchedule(series), tomorrow, horizon, {
      today,
      startSeq: Number(series.currentSeq) + 1,
      materialisedSeqs: new Set([
        ...(storedSeqs.get(seriesId) ?? []),
        ...asArray<number>(series.materialisedSeqs),
      ]),
      limit: 100,
    });
    const dueTime = str(series.dueTime);
    for (const occurrence of projected) {
      const ref = { petId: String(series.petId), seriesId, seq: occurrence.seq };
      dated.push({
        id: encodeOccurrenceRef(ref),
        kind: kind === 'appointment' ? 'appointment' : 'reminder',
        occurrenceId: encodeOccurrenceRef(ref),
        seriesId,
        petId: String(series.petId),
        category: series.category as Item['category'],
        title: String(series.title),
        dueDate: occurrence.dueDate,
        ...(dueTime === undefined ? {} : { dueTime }),
        state: pendingState(occurrence.dueDate, today),
        ...(recordId === undefined ? {} : { recordId }),
        projected: true,
        version: 0,
        actions: ['open'],
      });
    }
  }

  // 3. Doses: today's unrecorded doses (needs attention) and the collapsed courses (next, upcoming).
  const closedDoses = new Set(
    c.closedToday
      .filter((o) => o.ownerId === sub)
      .map((o) => `${String(o.seriesId)}#${Number(o.seq)}`),
  );
  const storedToday = new Map(
    c.pending
      .filter((o) => o.ownerId === sub && o.state === 'pending' && o.dueDate === today)
      .map((o) => [`${String(o.seriesId)}#${Number(o.seq)}`, o] as [string, PlainItem]),
  );
  const nextCourse = new Map<string, Item>(); // by series id: next unrecorded dose of today or later
  const weekly: { weekStart: string; item: Item }[] = [];
  for (const [seriesId, series] of seriesById) {
    if (seriesKindOf(series) !== 'dose') continue;
    const plan = dosePlanOf(series);
    const petId = String(series.petId);
    const recordId = str(series.sourceRecordId);
    const dosageText = typeof series.dosageText === 'string' ? series.dosageText : undefined;
    const base = {
      seriesId,
      petId,
      category: 'medication' as const,
      title: String(series.title),
      ...(dosageText === undefined ? {} : { dosageText }),
      ...(recordId === undefined ? {} : { recordId }),
    };

    let firstUnrecorded: Item | undefined;
    for (const dose of expandDoses(plan.schedule, plan.start, plan.courseEnd, today, today, 50)) {
      const key = `${seriesId}#${dose.seq}`;
      if (closedDoses.has(key)) continue;
      const stored = storedToday.get(key);
      const markable = ['current', 'past'].includes(classifyDose(series, dose.seq, today));
      const ref = { petId, seriesId, seq: dose.seq };
      const item: Item = {
        ...base,
        id: encodeOccurrenceRef(ref),
        kind: 'dose',
        occurrenceId: encodeOccurrenceRef(ref),
        dueDate: dose.dueDate,
        dueTime: dose.dueTime,
        state: 'due_today',
        projected: stored === undefined,
        version: stored === undefined ? 0 : Number(stored.version),
        actions: markable ? ['given', 'skipped', 'open_course'] : ['open_course'],
      };
      needsAttention.push(item);
      firstUnrecorded ??= item;
    }

    const later = expandDoses(
      plan.schedule,
      plan.start,
      plan.courseEnd,
      tomorrow,
      horizon,
      MAX_DOSES_PER_COURSE,
    );
    const courseItem = (
      dueDate: string,
      dueTime: string | undefined,
      extra: Partial<Item>,
      id: string,
    ): Item => ({
      ...base,
      id,
      kind: 'course',
      dueDate,
      ...(dueTime === undefined ? {} : { dueTime }),
      state: pendingState(dueDate, today),
      actions: ['open_course'],
      ...extra,
    });
    const first = firstUnrecorded ?? later[0];
    if (first !== undefined) {
      nextCourse.set(seriesId, courseItem(first.dueDate, first.dueTime, {}, `course:${seriesId}`));
    }
    const byWeek = new Map<string, typeof later>();
    for (const dose of later) {
      const week = weekStartOf(dose.dueDate);
      byWeek.set(week, [...(byWeek.get(week) ?? []), dose]);
    }
    for (const [weekStart, doses] of byWeek) {
      weekly.push({
        weekStart,
        item: courseItem(
          doses[0]!.dueDate,
          doses[0]!.dueTime,
          { doseCount: doses.length },
          `course:${seriesId}:${weekStart}`,
        ),
      });
    }
  }

  // 4. Needs attention.
  needsAttention.sort(compare);
  const attentionTruncated = needsAttention.length > DASHBOARD_LIMITS.needsAttention;

  // 5. Pet cards: the first 3 items of today or later (a course is one item).
  const dueFrom = [...dated, ...nextCourse.values()].sort(compare);
  const pets: DashboardPet[] = c.pets.slice(0, DASHBOARD_LIMITS.pets).map((p) => ({
    petId: p.petId,
    rabies: c.rabies?.get(p.petId) ?? { status: 'unknown' },
    overdueCount: overdue.get(p.petId) ?? 0,
    next: dueFrom.filter((i) => i.petId === p.petId).slice(0, DASHBOARD_LIMITS.nextPerPet),
  }));

  // 6. Upcoming: tomorrow to today + 30, by ISO week (Monday) in the owner's zone.
  const weeks = new Map<string, Item[]>();
  for (const item of dated) {
    if (item.dueDate < tomorrow) continue;
    const week = weekStartOf(item.dueDate);
    weeks.set(week, [...(weeks.get(week) ?? []), item]);
  }
  for (const { weekStart, item } of weekly)
    weeks.set(weekStart, [...(weeks.get(weekStart) ?? []), item]);
  const upcoming: DashboardWeek[] = [...weeks.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(0, DASHBOARD_LIMITS.weeks)
    .map(([weekStart, items]) => ({ weekStart, items: items.sort(compare) }));

  const truncated = c.truncated || attentionTruncated;
  return {
    today,
    pets,
    hasArchivedPets: c.hasArchivedPets,
    needsAttention: needsAttention.slice(0, DASHBOARD_LIMITS.needsAttention),
    upcoming,
    ...(truncated ? { truncated: true } : {}),
    ...pendingImportsView(c),
    ...tripsView(c.upcomingTrips),
  };
}

/** `trips` (first 3) and `tripsTotal` (CL-23, AP-84); both absent when there is no upcoming trip. */
function tripsView(
  trips: readonly PlainItem[] | undefined,
): Pick<DashboardResponse, 'trips' | 'tripsTotal'> {
  if (trips === undefined || trips.length === 0) return {};
  const shown = trips.slice(0, TRAVEL_LIMITS.dashboardTrips).map((t): DashboardTrip => {
    const latest = t.latest as {
      overall: DashboardTrip['overall'];
      evaluatedAt?: string;
      stale?: boolean;
    };
    return {
      tripId: String(t.tripId),
      name: String(t.name ?? ''),
      destination: String(t.destination) as DashboardTrip['destination'],
      entryDate: String(t.entryDate),
      entryTime: typeof t.entryTime === 'string' ? t.entryTime : null,
      returnDate: typeof t.returnDate === 'string' ? t.returnDate : null,
      overall: latest.overall,
      evaluatedAt: String(latest.evaluatedAt ?? ''),
      petIds: asArray(t.petIds),
      stale: latest.stale === true,
    };
  });
  return { trips: shown, tripsTotal: trips.length };
}

/** `pendingImports` and `pendingImportsTotal` (CL-29), with the pet name of the target taken from the active pets. */
function pendingImportsView(
  c: Composition,
): Pick<DashboardResponse, 'pendingImports' | 'pendingImportsTotal'> {
  const pending = c.pendingImports;
  if (pending === undefined || pending.items.length === 0) return {};
  const names = new Map(c.pets.map((p) => [p.petId, p.name]));
  return {
    pendingImports: pending.items.map(({ petId, ...rest }) => {
      const petName = petId === undefined ? undefined : names.get(petId);
      return {
        ...rest,
        ...(petName !== undefined && petId !== undefined && { petId, petName }),
      };
    }),
    pendingImportsTotal: pending.total,
  };
}

/**
 * 009 (FR-154, AP-62): the rabies slots of the cards (at most 20 pets) for today in the owner's zone. The pet facts
 * come from the GSI1 pets-list META copy (EC). Never throws: any failure leaves every card `unknown`.
 */
async function rabiesSlotsOf(
  owner: { sub: string; timeZone: string },
  active: readonly ActivePet[],
  items: readonly PlainItem[],
  today: string,
  now: Date,
): Promise<ReadonlyMap<string, RabiesSlot>> {
  try {
    const byId = new Map(
      items
        .filter((i) => String(i.GSI1SK).startsWith(GSI1_PREFIX.activePet))
        .map((i) => [String(i.GSI1SK).slice(GSI1_PREFIX.activePet.length), i] as const),
    );
    const pets: SlotPet[] = active.slice(0, DASHBOARD_LIMITS.pets).map((p) => {
      const meta = byId.get(p.petId) ?? {};
      return {
        petId: p.petId,
        species: meta.species,
        birthDate: meta.birthDate,
        birthDateApproximate: meta.birthDateApproximate,
      };
    });
    return await computeRabiesSlots(owner, pets, today, { now: () => now });
  } catch {
    logger.warn('rabies slots unavailable');
    return new Map();
  }
}

/** AP-18: four parallel GSI1 queries, then the pure composition. */
export async function getDashboard(input: DashboardInput): Promise<DashboardResponse> {
  const { sub } = input;
  const now = input.now ?? new Date();
  const owner = await readOwnerContext(sub, { consistent: false });
  const today = todayInZone(owner.timeZone, now);
  const [petsPage, pending, closedToday, seriesPage, pendingImports, upcomingTrips] =
    await Promise.all([
      // Every pet row (active and archived): one query gives the cards and `hasArchivedPets`.
      prefixed(sub, GSI1_PREFIX.pet),
      // No lower bound: overdue items and past planned appointments come with the next 30 days.
      agendaRange(sub, GSI1_PREFIX.agendaPending, '', addDays(today, DASHBOARD_HORIZON_DAYS)),
      agendaRange(sub, GSI1_PREFIX.agendaHistory, today, today),
      prefixed(sub, GSI1_PREFIX.activeSeries),
      // 007 (CL-29): one extra GSI1 query, at most 20 items. A failure never blocks the dashboard.
      listPendingImports(sub, owner.timeZone, now).catch((): PendingImports | undefined => {
        logger.warn('pending imports unavailable');
        return undefined;
      }),
      // 010 (CL-23, AP-84): upcoming trips from `latest`. A failure never blocks the dashboard.
      listTripsFrom(sub, today).catch((): PlainItem[] => {
        logger.warn('DashboardTripsFailed');
        return [];
      }),
    ]);
  const archived = petsPage.items.some((i) =>
    ARCHIVED_PET_PREFIXES.some((prefix) => String(i.GSI1SK).startsWith(prefix)),
  );
  const activePets = toActivePets(petsPage.items);
  const rabies = await rabiesSlotsOf(
    { sub, timeZone: owner.timeZone },
    activePets,
    petsPage.items,
    today,
    now,
  );
  const response = composeDashboard({
    today,
    pets: activePets,
    pending: pending.items,
    closedToday: closedToday.items,
    series: seriesPage.items,
    sub,
    truncated:
      !pending.complete || !closedToday.complete || !seriesPage.complete || !petsPage.complete,
    hasArchivedPets: archived,
    ...(pendingImports !== undefined && { pendingImports }),
    rabies,
    upcomingTrips,
  });
  logger.info('dashboard read', {
    pets: response.pets.length,
    needsAttention: response.needsAttention.length,
    weeks: response.upcoming.length,
    pendingImports: response.pendingImportsTotal ?? 0,
    trips: response.tripsTotal ?? 0,
    truncated: response.truncated === true,
  });
  return response;
}

export const getDashboardRoute = route({}, async ({ auth, correlationId }) =>
  ok(await getDashboard({ sub: auth.sub }), { correlationId }),
);

/** Routes for the reminders router. */
export const DASHBOARD_ROUTES = [
  { method: 'GET', path: '/v1/dashboard', handler: getDashboardRoute },
] as const;
