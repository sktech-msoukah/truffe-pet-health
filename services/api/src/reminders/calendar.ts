// Calendar read and saved filter (CL-14, OQ-3; data-model AP-17 and section 2.7) [US-031] [FR-083] [FR-084] [FR-085]
// [FR-089] [NFR-001].
//   GET /v1/calendar?from&to&petIds&categories   AP-17: four GSI1 queries in parallel (pending agenda, history
//                                                agenda, active series, active pets), recurrence expansion through
//                                                the shared time module, filters in memory
//   GET /v1/calendar/filter                      GetItem USER#<sub>/CALFILTER (unknown or archived pets dropped)
//   PUT /v1/calendar/filter                      PutItem, last write wins
// Never a Scan; every query is bounded to 5 pages (a bound reached sets `truncated`). Logs: counts only, never titles,
// pet names or ids.
import { GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import {
  CalendarFilterInputSchema,
  CalendarQuerySchema,
  type CalendarFilter,
  type CalendarItem,
  type CalendarResponse,
  type CalendarTrip,
  type OccurrenceView,
} from '@truffe-pet-health/shared/api/reminders';
import { GSI1_PREFIX, MAIN_INDEX, keys } from '@truffe-pet-health/shared/model/keys';
import { todayInZone } from '@truffe-pet-health/shared/pets/dates';
import { REMINDER_FIELD_LIMITS } from '@truffe-pet-health/shared/reminders/limits';
import { expandDoses, expandSeries } from '@truffe-pet-health/shared/time/index';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import type { PlainItem } from '../platform/ddb-errors.ts';
import { ok } from '../platform/http.ts';
import { logger } from '../platform/logger.ts';
import { route } from '../platform/middleware/index.ts';
import { REMINDER_WRITE_RATE_LIMIT } from './rate-limits.ts';
import { readOwnerContext } from '../platform/owner-context.ts';
import { dosePlanOf } from './doses.ts';
import {
  asArray,
  petColourIndex,
  seriesIdOf,
  seriesKindOf,
  seriesSchedule,
  toOccurrenceView,
  toProjectedDoseView,
  toProjectedView,
} from './view.ts';

/** AP-17: at most this many pages per query. */
export const CALENDAR_MAX_PAGES = 5;

export interface Paged {
  items: PlainItem[];
  /** False when the page bound stopped the query. */
  complete: boolean;
}

async function queryGsi1(
  sub: string,
  condition: string,
  values: Record<string, string>,
): Promise<Paged> {
  const items: PlainItem[] = [];
  let startKey: Record<string, unknown> | undefined;
  for (let page = 0; page < CALENDAR_MAX_PAGES; page += 1) {
    const out = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        IndexName: MAIN_INDEX.GSI1,
        KeyConditionExpression: condition,
        ExpressionAttributeValues: { ':pk': keys.userProfile(sub).PK, ...values },
        ...(startKey === undefined ? {} : { ExclusiveStartKey: startKey }),
      }),
    );
    items.push(...(out.Items ?? []));
    startKey = out.LastEvaluatedKey;
    if (startKey === undefined) return { items, complete: true };
  }
  return { items, complete: false };
}

export const agendaRange = (
  sub: string,
  prefix: string,
  from: string,
  to: string,
): Promise<Paged> =>
  queryGsi1(sub, 'GSI1PK = :pk AND GSI1SK BETWEEN :lo AND :hi', {
    ':lo': `${prefix}${from}`,
    ':hi': `${prefix}${to}#~`,
  });

export const prefixed = (sub: string, prefix: string): Promise<Paged> =>
  queryGsi1(sub, 'GSI1PK = :pk AND begins_with(GSI1SK, :prefix)', { ':prefix': prefix });

/** AP-84 and AP-85: at most this many trips are read (one page, no continuation). */
export const TRIPS_READ_LIMIT = 50;

/**
 * 010 (AP-84, AP-85): the owner's trips with `lastDay >= from`, read from LSI1 (`TRIP#<from>` to `TRIP#~`), eventually
 * consistent, one page of at most 50, summary attributes only, sorted by entry instant. Never evaluates (D12).
 * Trips without a stored result are dropped (nothing to show yet). Throws on a DynamoDB failure: callers degrade.
 */
export async function listTripsFrom(sub: string, from: string): Promise<PlainItem[]> {
  const out = await getDocClient().send(
    new QueryCommand({
      TableName: mainTableName(),
      IndexName: MAIN_INDEX.LSI1,
      KeyConditionExpression: '#pk = :pk AND #sk BETWEEN :lo AND :hi',
      ProjectionExpression:
        '#tripId, #name, #destination, #entryDate, #entryTime, #returnDate, #entryAtUtc, #petIds, #latest',
      ExpressionAttributeNames: {
        '#pk': 'PK',
        '#sk': 'LSI1SK',
        '#tripId': 'tripId',
        '#name': 'name',
        '#destination': 'destination',
        '#entryDate': 'entryDate',
        '#entryTime': 'entryTime',
        '#returnDate': 'returnDate',
        '#entryAtUtc': 'entryAtUtc',
        '#petIds': 'petIds',
        '#latest': 'latest',
      },
      ExpressionAttributeValues: {
        ':pk': keys.userProfile(sub).PK,
        ':lo': `TRIP#${from}`,
        ':hi': 'TRIP#~',
      },
      Limit: TRIPS_READ_LIMIT,
    }),
  );
  return (out.Items ?? [])
    .filter((t) => {
      const latest = t.latest as { overall?: unknown } | undefined;
      return typeof t.tripId === 'string' && typeof latest?.overall === 'string';
    })
    .sort(
      (a, b) =>
        text(a.entryAtUtc).localeCompare(text(b.entryAtUtc)) ||
        text(a.tripId).localeCompare(text(b.tripId)),
    );
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

export interface ActivePet {
  petId: string;
  name: string;
  colour: number;
}

/** Active pets in creation order (the colour token follows the position, CL-14). */
export function toActivePets(items: readonly PlainItem[]): ActivePet[] {
  return items
    .filter((i) => String(i.GSI1SK).startsWith(GSI1_PREFIX.activePet))
    .map((i) => ({
      petId: String(i.GSI1SK).slice(GSI1_PREFIX.activePet.length),
      name: text(i.name),
      createdAt: text(i.createdAt),
    }))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.petId.localeCompare(b.petId))
    .map((p, position) => ({ petId: p.petId, name: p.name, colour: petColourIndex(position) }));
}

export interface CalendarInput {
  sub: string;
  from: string;
  to: string;
  petIds?: readonly string[] | undefined;
  categories?: readonly string[] | undefined;
  now?: Date;
}

const compareItems = (a: CalendarItem, b: CalendarItem): number =>
  a.dueDate.localeCompare(b.dueDate) ||
  // Untimed first, like the `--:--` of the agenda key.
  (a.dueTime ?? '--:--').localeCompare(b.dueTime ?? '--:--') ||
  a.petColour - b.petColour ||
  a.petId.localeCompare(b.petId) ||
  a.id.localeCompare(b.id);

/** AP-17. Items of non-active pets are dropped; closed (`cancelled`) occurrences are not shown. */
export async function getCalendar(input: CalendarInput): Promise<CalendarResponse> {
  const { sub, from, to } = input;
  const [owner, pending, history, seriesPage, petsPage] = await Promise.all([
    readOwnerContext(sub, { consistent: false }),
    agendaRange(sub, GSI1_PREFIX.agendaPending, from, to),
    agendaRange(sub, GSI1_PREFIX.agendaHistory, from, to),
    prefixed(sub, GSI1_PREFIX.activeSeries),
    prefixed(sub, GSI1_PREFIX.activePet),
  ]);
  const today = todayInZone(owner.timeZone, input.now ?? new Date());
  const pets = toActivePets(petsPage.items);
  const petById = new Map(pets.map((p) => [p.petId, p]));

  // Unknown or archived ids in the query are ignored; nothing left means no pet filter.
  const wantedPets = new Set((input.petIds ?? []).filter((id) => petById.has(id)));
  const wantedCategories = new Set(input.categories ?? []);
  const keep = (petId: string, category: string): boolean =>
    petById.has(petId) &&
    (wantedPets.size === 0 || wantedPets.has(petId)) &&
    (wantedCategories.size === 0 || wantedCategories.has(category));

  const seriesById = new Map(
    seriesPage.items
      .filter((s) => s.ownerId === sub)
      .map((s) => [seriesIdOf(s), s] as [string, PlainItem]),
  );

  const toCalendarItem = (view: OccurrenceView, series: PlainItem | undefined): CalendarItem => {
    const pet = petById.get(view.petId)!;
    const recurrence = series?.recurrence as { type?: string } | undefined;
    // 005 (CL-18): the kind comes from the active series (a closed occurrence of an ended series stays a reminder).
    const kind = series === undefined ? 'reminder' : seriesKindOf(series);
    const sourceRecordId =
      typeof series?.sourceRecordId === 'string' && series.sourceRecordId !== ''
        ? series.sourceRecordId
        : null;
    const sourceTripId =
      typeof series?.sourceTripId === 'string' && series.sourceTripId !== ''
        ? series.sourceTripId
        : null;
    return {
      id: view.occurrenceId,
      kind,
      occurrenceId: view.occurrenceId,
      seriesId: view.seriesId,
      petId: view.petId,
      petName: pet.name,
      petColour: pet.colour,
      category: view.category,
      title: view.title,
      dueDate: view.dueDate,
      dueTime: view.dueTime ?? null,
      state: view.state,
      snoozedUntil: view.snoozedUntil ?? null,
      projected: view.projected,
      recurring: recurrence?.type === 'every',
      sourceRecordId,
      ...(sourceTripId !== null ? { sourceTripId } : {}),
      ...(sourceRecordId !== null && kind !== 'reminder' ? { recordId: sourceRecordId } : {}),
      // Verbatim (FR-073).
      ...(kind === 'dose' && typeof series?.dosageText === 'string'
        ? { dosageText: series.dosageText }
        : {}),
      version: view.version,
    };
  };

  const byId = new Map<string, CalendarItem>();
  const storedSeqs = new Map<string, Set<number>>();
  for (const stored of [...pending.items, ...history.items]) {
    if (stored.ownerId !== sub || stored.state === 'cancelled') continue;
    const seqs = storedSeqs.get(String(stored.seriesId)) ?? new Set<number>();
    seqs.add(Number(stored.seq));
    storedSeqs.set(String(stored.seriesId), seqs);
    if (!keep(String(stored.petId), String(stored.category))) continue;
    const view = toOccurrenceView(stored, today);
    byId.set(view.occurrenceId, toCalendarItem(view, seriesById.get(view.seriesId)));
  }

  for (const [seriesId, series] of seriesById) {
    if (!keep(String(series.petId), String(series.category))) continue;
    if (seriesKindOf(series) === 'dose') {
      // Doses never move: the stored ones (current dose, marked doses) are skipped in the projection (CL-18).
      const plan = dosePlanOf(series);
      const stored = storedSeqs.get(seriesId) ?? new Set<number>();
      const doses = expandDoses(
        plan.schedule,
        plan.start,
        plan.courseEnd,
        from,
        to,
        REMINDER_FIELD_LIMITS.calendarMaxItems,
      );
      for (const dose of doses) {
        if (stored.has(dose.seq)) continue;
        const view = toProjectedDoseView(series, dose.seq, dose, today);
        if (!byId.has(view.occurrenceId)) byId.set(view.occurrenceId, toCalendarItem(view, series));
      }
      continue;
    }
    const projected = expandSeries(seriesSchedule(series), from, to, {
      today,
      startSeq: Number(series.currentSeq) + 1,
      materialisedSeqs: new Set([
        ...(storedSeqs.get(seriesId) ?? []),
        ...asArray<number>(series.materialisedSeqs),
      ]),
      limit: REMINDER_FIELD_LIMITS.calendarMaxItems,
    });
    for (const occurrence of projected) {
      const view = toProjectedView(series, occurrence.seq, occurrence.dueDate, today);
      if (!byId.has(view.occurrenceId)) byId.set(view.occurrenceId, toCalendarItem(view, series));
    }
  }

  const trips = await calendarTrips(sub, from, to);
  const sorted = [...byId.values()].sort(compareItems);
  const max = REMINDER_FIELD_LIMITS.calendarMaxItems;
  const truncated =
    sorted.length > max ||
    !pending.complete ||
    !history.complete ||
    !seriesPage.complete ||
    !petsPage.complete;
  logger.info('calendar read', { items: Math.min(sorted.length, max), truncated });
  return {
    from,
    to,
    today,
    timeZone: owner.timeZone,
    items: sorted.slice(0, max),
    pets: pets.map((p) => ({ petId: p.petId, name: p.name, colour: p.colour })),
    truncated,
    ...(trips.length > 0 ? { trips } : {}),
  };
}

/** CL-22 (AP-85): trips with `lastDay >= from` and `entryDate <= to`; a failure logs and gives no layer. */
async function calendarTrips(sub: string, from: string, to: string): Promise<CalendarTrip[]> {
  try {
    return (await listTripsFrom(sub, from))
      .filter((t) => text(t.entryDate) <= to)
      .map((t) => ({
        tripId: String(t.tripId),
        name: text(t.name),
        destination: text(t.destination),
        entryDate: text(t.entryDate),
        entryTime: typeof t.entryTime === 'string' ? t.entryTime : null,
        returnDate: typeof t.returnDate === 'string' ? t.returnDate : null,
        overall: (t.latest as { overall: CalendarTrip['overall'] }).overall,
        petIds: asArray(t.petIds),
      }));
  } catch {
    logger.warn('CalendarTripsFailed');
    return [];
  }
}

// ---------------------------------------------------------------------------
// Saved filter (CL-14, OQ-3)
// ---------------------------------------------------------------------------

/** The saved filter; ids of pets that are not active are ignored on read. Empty arrays when none is saved. */
export async function getCalendarFilter(sub: string): Promise<CalendarFilter> {
  const [out, petsPage] = await Promise.all([
    getDocClient().send(
      new GetCommand({
        TableName: mainTableName(),
        Key: keys.calendarFilter(sub),
        ConsistentRead: true,
      }),
    ),
    prefixed(sub, GSI1_PREFIX.activePet),
  ]);
  const item = out.Item;
  if (item === undefined) return { petIds: [], categories: [], updatedAt: null };
  const active = new Set(toActivePets(petsPage.items).map((p) => p.petId));
  return {
    petIds: asArray(item.petIds).filter((id) => active.has(id)),
    categories: asArray<CalendarFilter['categories'][number]>(item.categories),
    updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : null,
  };
}

/** Last write wins: no version, no condition. */
export async function putCalendarFilter(
  sub: string,
  input: { petIds: string[]; categories: string[] },
  now: Date = new Date(),
): Promise<CalendarFilter> {
  const updatedAt = now.toISOString();
  await getDocClient().send(
    new PutCommand({
      TableName: mainTableName(),
      Item: {
        ...keys.calendarFilter(sub),
        entityType: 'CalendarFilter',
        petIds: input.petIds,
        categories: input.categories,
        updatedAt,
      },
    }),
  );
  return {
    petIds: input.petIds,
    categories: input.categories as CalendarFilter['categories'],
    updatedAt,
  };
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

export const getCalendarRoute = route(
  { schemas: { query: CalendarQuerySchema } },
  async ({ auth, query, correlationId }) =>
    ok(
      await getCalendar({
        sub: auth.sub,
        from: query.from,
        to: query.to,
        petIds: query.petIds,
        categories: query.categories,
      }),
      { correlationId },
    ),
);

export const getCalendarFilterRoute = route({}, async ({ auth, correlationId }) =>
  ok(await getCalendarFilter(auth.sub), { correlationId }),
);

export const putCalendarFilterRoute = route(
  { schemas: { body: CalendarFilterInputSchema }, rateLimit: [REMINDER_WRITE_RATE_LIMIT] },
  async ({ auth, body, correlationId }) =>
    ok(await putCalendarFilter(auth.sub, body), { correlationId }),
);

/** Routes for the reminders router (T027). */
export const CALENDAR_ROUTES = [
  { method: 'GET', path: '/v1/calendar', handler: getCalendarRoute },
  { method: 'GET', path: '/v1/calendar/filter', handler: getCalendarFilterRoute },
  { method: 'PUT', path: '/v1/calendar/filter', handler: putCalendarFilterRoute },
] as const;
