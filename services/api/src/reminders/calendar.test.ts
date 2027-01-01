// Tests of the calendar read and the saved filter [US-031] [FR-083] [FR-084] [FR-085] [FR-089] [NFR-001] (CL-14, OQ-3;
// AP-17).
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call -- JSON bodies are untyped in tests */
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { CalendarResponseSchema } from '@truffe-pet-health/shared/api/reminders';
import { setManifestForTests } from '@truffe-pet-health/shared/legal/manifest';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { withPlatform } from '../platform/middleware/index.ts';
import {
  asStructured,
  bodyOf,
  jwtEvent,
  lambdaContext,
} from '../platform/middleware/fixtures.test-helpers.ts';
import { setDefaultRateLimitDeps } from '../platform/middleware/rate-limit.ts';
import { clearSessionCache } from '../platform/middleware/session-guard.ts';
import type { PlainItem } from '../platform/ddb-errors.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import {
  CALENDAR_MAX_PAGES,
  getCalendar,
  getCalendarFilterRoute,
  getCalendarRoute,
  putCalendarFilterRoute,
} from './calendar.ts';
import { NOW, PET, SERIES, SUB } from './test-helpers.ts';
import { buildOccurrenceItem, buildSeriesItem } from './series.ts';

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => expectAllCommandsSafe(ddb));

const PET2 = '01JDX5K8Q2N3V4W5X6Y7Z8A9BD';
const PET3 = '01JDX5K8Q2N3V4W5X6Y7Z8A9BE';
const SERIES2 = '01JDX5K8Q2N3V4W5X6Y7Z8A9ZZ';

const profile = {
  status: 'active',
  tokensValidAfter: '2025-01-01T00:00:00.000Z',
  language: 'fr',
  timeZone: 'Europe/Paris',
  homeCountry: 'FR',
  version: 1,
};

const petRow = (petId: string, name: string, createdAt: string, status = 'active'): PlainItem => ({
  PK: `PET#${petId}`,
  SK: 'META',
  GSI1PK: `USER#${SUB}`,
  GSI1SK: `PET#${status}#${petId}`,
  ownerId: SUB,
  name,
  status,
  createdAt,
});

let pets: PlainItem[];
let occurrences: PlainItem[];
let seriesRows: PlainItem[];
let filterItem: PlainItem | undefined;
let pageSize: number | undefined;
let trips: PlainItem[];

const TRIP_A = '01JDZ2B3C4D5E6F7G8H9J0K1N2';
const TRIP_B = '01JDZ2B3C4D5E6F7G8H9J0K1N3';
const TRIP_C = '01JDZ2B3C4D5E6F7G8H9J0K1N4';
const tripRow = (
  tripId: string,
  entryDate: string,
  over: Record<string, unknown> = {},
  lastDay = (over.returnDate as string | undefined) ?? entryDate,
): PlainItem => ({
  PK: `USER#${SUB}`,
  SK: `TRIP#${tripId}`,
  LSI1SK: `TRIP#${lastDay}#${tripId}`,
  tripId,
  name: `Trip ${tripId.slice(-1)}`,
  destination: 'ES',
  entryDate,
  entryTime: '10:00',
  entryAtUtc: `${entryDate}T09:00:00Z`,
  returnDate: null,
  petIds: [PET],
  latest: { evaluatedAt: '2026-11-28T08:00:00.000Z', overall: 'pass', stale: false },
  ...over,
});
const lsi1Rows = (input: {
  ExpressionAttributeValues: Record<string, string>;
}): { Items: PlainItem[] } => {
  const v = input.ExpressionAttributeValues;
  return {
    Items: trips.filter((t) => String(t.LSI1SK) >= v[':lo']! && String(t.LSI1SK) <= v[':hi']!),
  };
};

/** GSI1 behind the mock: honours BETWEEN and begins_with on GSI1SK, optionally paged. */
const gsi1Rows = (): PlainItem[] => [...pets, ...occurrences, ...seriesRows];
const runQuery = (input: {
  IndexName?: string;
  KeyConditionExpression: string;
  ExpressionAttributeValues: Record<string, string>;
  ExclusiveStartKey?: { n: number };
}) => {
  if (input.IndexName === 'LSI1') return lsi1Rows(input);
  const v = input.ExpressionAttributeValues;
  const rows = gsi1Rows()
    .filter((r) => r.GSI1PK === v[':pk'])
    .filter((r) =>
      input.KeyConditionExpression.includes('BETWEEN')
        ? String(r.GSI1SK) >= v[':lo']! && String(r.GSI1SK) <= v[':hi']!
        : String(r.GSI1SK).startsWith(v[':prefix']!),
    );
  if (pageSize === undefined) return { Items: rows };
  const start = input.ExclusiveStartKey?.n ?? 0;
  const next = start + pageSize;
  return {
    Items: rows.slice(start, next),
    ...(next < rows.length ? { LastEvaluatedKey: { n: next } } : {}),
  };
};

const occ = (seq: number, over: Record<string, unknown> = {}, petId = PET, seriesId = SERIES) =>
  buildOccurrenceItem({
    sub: SUB,
    ref: { petId, seriesId, seq },
    title: 'Vermifuge',
    category: 'antiparasitic',
    dueDate: '2026-12-01',
    now: '2026-11-28T08:00:00.000Z',
    state: (over.state as 'pending' | undefined) ?? 'pending',
    ...(over.dueDate === undefined ? {} : { dueDate: over.dueDate as string }),
    ...(over.dueTime === undefined ? {} : { dueTime: over.dueTime as string }),
    ...(over.category === undefined ? {} : { category: over.category as string }),
    ...(over.title === undefined ? {} : { title: over.title as string }),
    extra: over,
  });

const series = (over: Record<string, unknown> = {}, petId = PET, seriesId = SERIES) =>
  buildSeriesItem({
    sub: SUB,
    petId,
    seriesId,
    kind: 'reminder',
    title: 'Vermifuge',
    category: 'antiparasitic',
    anchorDate: '2026-12-01',
    recurrence: { type: 'every', every: 1, unit: 'week', ends: { type: 'never' } },
    repeatFrom: 'anchor',
    leadDays: [1],
    channels: ['inapp'],
    now: '2026-11-28T08:00:00.000Z',
    ...over,
  });

beforeEach(() => {
  ddb.reset();
  clearSessionCache();
  setManifestForTests([]);
  process.env.MAIN_TABLE_NAME = 'main';
  setDefaultRateLimitDeps(() => ({
    client: DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'eu-west-1' })),
    tableName: 'main',
    subjectHash: (_k, raw) => `h-${raw}`,
  }));
  pets = [petRow(PET, 'Luna', '2026-01-01T00:00:00.000Z')];
  occurrences = [];
  seriesRows = [];
  filterItem = undefined;
  pageSize = undefined;
  trips = [];
  ddb.on(GetCommand).callsFake((input: { Key: { PK: string; SK: string } }) => {
    if (input.Key.SK === 'PROFILE') return { Item: profile };
    if (input.Key.SK === 'CALFILTER') return filterItem === undefined ? {} : { Item: filterItem };
    return {};
  });
  ddb.on(QueryCommand).callsFake(runQuery);
  ddb.on(PutCommand).resolves({});
  ddb.on(UpdateCommand).resolves({ Attributes: { count: 1 } });
});

const range = { sub: SUB, from: '2026-12-01', to: '2026-12-31', now: NOW };

describe('getCalendar: appointment and dose kinds (CL-18)', () => {
  const DOSES = '01JDX5K8Q2N3V4W5X6Y7Z8A9ZY';
  const RECORD = '01JDX5K8Q2N3V4W5X6Y7Z8A9RC';
  const doseSeries = () => ({
    ...series(
      {
        kind: 'dose',
        title: 'Antibiotic',
        category: 'medication',
        anchorDate: '2026-12-23',
        recurrence: { type: 'none' },
        sourceRecordId: RECORD,
      },
      PET,
      DOSES,
    ),
    doseSchedule: { kind: 'times', times: ['08:00', '20:00'] },
    courseStart: '2026-12-23',
    courseEnd: '2026-12-25',
    dosageText: '1/2 tablet',
    currentSeq: 3,
  });

  it('[FR-071] [FR-084] doses are expanded with doseSlot, stored seqs are skipped, recordId and dosageText are set', async () => {
    seriesRows = [doseSeries()];
    // seq 3 = 2026-12-24 08:00 stored (current), seq 2 = 12-23 20:00 marked done.
    occurrences = [
      occ(
        3,
        { dueDate: '2026-12-24', dueTime: '08:00', category: 'medication', title: 'Antibiotic' },
        PET,
        DOSES,
      ),
      occ(
        2,
        {
          dueDate: '2026-12-23',
          dueTime: '20:00',
          category: 'medication',
          title: 'Antibiotic',
          state: 'done',
        },
        PET,
        DOSES,
      ),
    ];
    const result = await getCalendar({ ...range, from: '2026-12-23', to: '2026-12-25' });
    expect(CalendarResponseSchema.safeParse(result).error).toBeUndefined();
    expect(result.items.map((i) => [i.dueDate, i.dueTime, i.kind, i.projected, i.state])).toEqual([
      ['2026-12-23', '08:00', 'dose', true, 'overdue'],
      ['2026-12-23', '20:00', 'dose', false, 'done'],
      ['2026-12-24', '08:00', 'dose', false, 'due_today'],
      ['2026-12-24', '20:00', 'dose', true, 'due_today'],
      ['2026-12-25', '08:00', 'dose', true, 'due_soon'],
      ['2026-12-25', '20:00', 'dose', true, 'due_soon'],
    ]);
    expect(new Set(result.items.map((i) => i.id)).size).toBe(6);
    expect(result.items[2]).toMatchObject({
      recordId: RECORD,
      sourceRecordId: RECORD,
      dosageText: '1/2 tablet',
      recurring: false,
    });
  });

  it('[FR-076] an appointment is a stored item of kind appointment with its recordId, not recurring', async () => {
    seriesRows = [
      series({
        kind: 'appointment',
        category: 'appointment',
        title: 'Check-up',
        recurrence: { type: 'none' },
        sourceRecordId: RECORD,
        currentSeq: 1,
      }),
    ];
    occurrences = [
      occ(1, {
        dueDate: '2026-12-28',
        dueTime: '10:00',
        category: 'appointment',
        title: 'Check-up',
      }),
    ];
    const [item, ...rest] = (await getCalendar(range)).items;
    expect(rest).toHaveLength(0);
    expect(item).toMatchObject({
      kind: 'appointment',
      category: 'appointment',
      recordId: RECORD,
      recurring: false,
      projected: false,
    });
    expect(item).not.toHaveProperty('dosageText');
  });

  it('[FR-084] a plain reminder keeps kind reminder and no recordId', async () => {
    seriesRows = [series({ currentSeq: 1 })];
    occurrences = [occ(1)];
    const [item] = (await getCalendar(range)).items;
    expect(item).toMatchObject({ kind: 'reminder' });
    expect(item).not.toHaveProperty('recordId');
  });
});

describe('getCalendar trips layer (CL-22, AP-85)', () => {
  it('[FR-172] reads LSI1 TRIP#<from> to TRIP#~ and keeps trips with entryDate <= to', async () => {
    trips = [
      tripRow(TRIP_A, '2026-12-20', { returnDate: '2027-01-05' }), // spans the range end
      tripRow(TRIP_B, '2027-02-01'), // entry after `to`
      tripRow(TRIP_C, '2026-11-20', { returnDate: '2026-11-30' }), // ended before `from`
    ];
    const result = await getCalendar(range);
    const lsi = ddb
      .commandCalls(QueryCommand)
      .map((c) => c.args[0].input)
      .find((q) => q.IndexName === 'LSI1')!;
    expect(lsi.ExpressionAttributeValues).toMatchObject({
      ':lo': 'TRIP#2026-12-01',
      ':hi': 'TRIP#~',
    });
    expect(lsi.Limit).toBe(50);
    expect(result.trips).toEqual([
      {
        tripId: TRIP_A,
        name: 'Trip 2',
        destination: 'ES',
        entryDate: '2026-12-20',
        entryTime: '10:00',
        returnDate: '2027-01-05',
        overall: 'pass',
        petIds: [PET],
      },
    ]);
    expect(CalendarResponseSchema.safeParse(result).error).toBeUndefined();
  });

  it('[FR-172] no trip leaves the layer absent, and a failing read never fails the calendar', async () => {
    expect((await getCalendar(range)).trips).toBeUndefined();
    ddb.on(QueryCommand).callsFake((input: { IndexName?: string }) => {
      if (input.IndexName === 'LSI1') throw new Error('boom');
      return runQuery(input as Parameters<typeof runQuery>[0]);
    });
    const result = await getCalendar(range);
    expect(result.trips).toBeUndefined();
    expect(result.items).toEqual([]);
  });
});

describe('getCalendar (AP-17)', () => {
  it('[FR-083] runs four parallel GSI1 queries and never a Scan', async () => {
    await getCalendar(range);
    const queries = ddb.commandCalls(QueryCommand).map((c) => c.args[0].input);
    expect(queries).toHaveLength(5);
    expect(queries.filter((q) => q.IndexName === 'GSI1')).toHaveLength(4);
    expect(queries.filter((q) => q.IndexName === 'LSI1')).toHaveLength(1);
    const between = queries.filter(
      (q) => q.IndexName === 'GSI1' && q.KeyConditionExpression?.includes('BETWEEN'),
    );
    expect(between.map((q) => q.ExpressionAttributeValues![':lo'])).toEqual([
      'AGD#P#2026-12-01',
      'AGD#H#2026-12-01',
    ]);
    expect(between.map((q) => q.ExpressionAttributeValues![':hi'])).toEqual([
      'AGD#P#2026-12-31#~',
      'AGD#H#2026-12-31#~',
    ]);
    expect(ddb.commandCalls(QueryCommand).length).toBe(5);
  });

  it('[FR-083] returns stored and projected items in the contract shape', async () => {
    seriesRows = [series({ currentSeq: 1 })];
    occurrences = [occ(1, { dueTime: '08:30' })];
    const result = await getCalendar(range);
    expect(CalendarResponseSchema.safeParse(result).error).toBeUndefined();
    expect(result).toMatchObject({
      from: '2026-12-01',
      to: '2026-12-31',
      today: '2026-12-24',
      timeZone: 'Europe/Paris',
      truncated: false,
      pets: [{ petId: PET, name: 'Luna', colour: 0 }],
    });
    const stored = result.items[0]!;
    expect(stored).toMatchObject({
      id: `${PET}.${SERIES}.000001`,
      kind: 'reminder',
      projected: false,
      recurring: true,
      dueDate: '2026-12-01',
      dueTime: '08:30',
      petName: 'Luna',
      petColour: 0,
      state: 'overdue',
      snoozedUntil: null,
      sourceRecordId: null,
    });
    const projected = result.items.filter((i) => i.projected);
    expect(projected.map((i) => i.dueDate)).toEqual([
      '2026-12-08',
      '2026-12-15',
      '2026-12-22',
      '2026-12-29',
    ]);
    expect(projected[0]).toMatchObject({ version: 0, dueTime: null, recurring: true });
  });

  it('[FR-083] a projected seq that is also stored is not duplicated', async () => {
    seriesRows = [series({ currentSeq: 1 })];
    occurrences = [occ(1), occ(3, { dueDate: '2026-12-15' })];
    const result = await getCalendar(range);
    const ids = result.items.map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(result.items.filter((i) => i.dueDate === '2026-12-15')).toHaveLength(1);
    expect(result.items.find((i) => i.dueDate === '2026-12-15')?.projected).toBe(false);
  });

  it('[FR-083] [CR-01] a projected seq 3 rescheduled from December to April shows only in April, once', async () => {
    seriesRows = [{ ...series(), currentSeq: 1, materialisedSeqs: new Set([3]) }];
    occurrences = [occ(1), occ(3, { dueDate: '2027-04-10' })];
    const dec = await getCalendar(range);
    expect(dec.items.find((i) => i.id === `${PET}.${SERIES}.000003`)).toBeUndefined();
    expect(dec.items.filter((i) => i.dueDate === '2026-12-15')).toHaveLength(0);
    const apr = await getCalendar({ sub: SUB, from: '2027-04-01', to: '2027-04-30', now: NOW });
    expect(apr.items.filter((i) => i.id === `${PET}.${SERIES}.000003`)).toHaveLength(1);
    expect(apr.items.find((i) => i.id === `${PET}.${SERIES}.000003`)).toMatchObject({
      projected: false,
      dueDate: '2027-04-10',
    });
  });

  it('[FR-083] [CR-01] a rescheduled then skipped projected occurrence is not projected again', async () => {
    seriesRows = [{ ...series(), currentSeq: 1, materialisedSeqs: new Set([3]) }];
    occurrences = [occ(1), occ(3, { dueDate: '2027-04-10', state: 'skipped' })];
    const dec = await getCalendar(range);
    expect(dec.items.find((i) => i.id === `${PET}.${SERIES}.000003`)).toBeUndefined();
    expect(dec.items.filter((i) => i.dueDate === '2026-12-15')).toHaveLength(0);
  });

  it('[FR-083] a single reminder gives one item and no projection', async () => {
    seriesRows = [series({ recurrence: { type: 'none' }, currentSeq: 1 })];
    occurrences = [occ(1)];
    const result = await getCalendar(range);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ recurring: false, projected: false });
  });

  it('[FR-084] history items (done, skipped) are listed and cancelled ones are not', async () => {
    occurrences = [
      occ(1, { state: 'done', completedOn: '2026-12-02' }),
      occ(2, { state: 'skipped', dueDate: '2026-12-09' }),
      occ(3, { state: 'cancelled', dueDate: '2026-12-10' }),
    ];
    const result = await getCalendar(range);
    expect(result.items.map((i) => i.state)).toEqual(['done', 'skipped']);
  });

  it('[FR-089] orders by date, then time (untimed first), then pet colour', async () => {
    pets = [
      petRow(PET, 'Luna', '2026-01-01T00:00:00.000Z'),
      petRow(PET2, 'Milo', '2026-02-01T00:00:00.000Z'),
    ];
    occurrences = [
      occ(1, { dueDate: '2026-12-10', dueTime: '09:00' }),
      occ(1, { dueDate: '2026-12-10', dueTime: '09:00' }, PET2, SERIES2),
      occ(2, { dueDate: '2026-12-10' }),
      occ(3, { dueDate: '2026-12-05' }),
    ];
    const result = await getCalendar(range);
    expect(result.items.map((i) => [i.dueDate, i.dueTime, i.petName])).toEqual([
      ['2026-12-05', null, 'Luna'],
      ['2026-12-10', null, 'Luna'],
      ['2026-12-10', '09:00', 'Luna'],
      ['2026-12-10', '09:00', 'Milo'],
    ]);
  });

  it('[FR-085] colours follow the creation order of the active pets and cycle after 8', async () => {
    pets = Array.from({ length: 9 }, (_, i) =>
      petRow(
        `01JDX5K8Q2N3V4W5X6Y7Z8A9B${String.fromCharCode(65 + i)}`,
        `P${i}`,
        `2026-01-0${i + 1}T00:00:00.000Z`,
      ),
    );
    // Insert out of order: the order comes from createdAt.
    pets.reverse();
    const result = await getCalendar(range);
    expect(result.pets.map((p) => p.colour)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 0]);
    expect(result.pets[0]!.name).toBe('P0');
  });

  it('[FR-085] a pet that is not active is dropped with its items and its series', async () => {
    pets = [
      petRow(PET, 'Luna', '2026-01-01T00:00:00.000Z'),
      petRow(PET2, 'Milo', '2026-02-01T00:00:00.000Z', 'archived'),
    ];
    occurrences = [occ(1), occ(1, {}, PET2, SERIES2)];
    seriesRows = [series({}, PET2, SERIES2)];
    const result = await getCalendar(range);
    expect(result.pets.map((p) => p.petId)).toEqual([PET]);
    expect(new Set(result.items.map((i) => i.petId))).toEqual(new Set([PET]));
  });

  it('[FR-085] filters by pet and by category in memory; unknown pet ids are ignored', async () => {
    pets = [
      petRow(PET, 'Luna', '2026-01-01T00:00:00.000Z'),
      petRow(PET2, 'Milo', '2026-02-01T00:00:00.000Z'),
    ];
    occurrences = [
      occ(1),
      occ(1, { category: 'vaccination', title: 'Rabies' }, PET2, SERIES2),
      occ(2, { category: 'medication', dueDate: '2026-12-02' }),
    ];
    const byPet = await getCalendar({ ...range, petIds: [PET2, PET3] });
    expect(byPet.items.map((i) => i.petId)).toEqual([PET2]);
    // Only unknown ids: nothing to filter on.
    const unknown = await getCalendar({ ...range, petIds: [PET3] });
    expect(unknown.items).toHaveLength(3);
    const byCategory = await getCalendar({ ...range, categories: ['medication', 'vaccination'] });
    expect(byCategory.items.map((i) => i.category).sort()).toEqual(['medication', 'vaccination']);
    // Filters never remove pets from the legend.
    expect(byCategory.pets).toHaveLength(2);
  });

  it('[FR-083] a snoozed item carries snoozedUntil', async () => {
    occurrences = [occ(1, { dueDate: '2026-12-20', snoozedUntil: '2026-12-27' })];
    const [item] = (await getCalendar(range)).items;
    expect(item).toMatchObject({ snoozedUntil: '2026-12-27', state: 'overdue' });
  });

  it('[FR-083] the source record id of the series is carried', async () => {
    seriesRows = [
      series({ sourceRecordId: '01JDX5K8Q2N3V4W5X6Y7Z8A9RR', recurrence: { type: 'none' } }),
    ];
    occurrences = [occ(1)];
    expect((await getCalendar(range)).items[0]!.sourceRecordId).toBe('01JDX5K8Q2N3V4W5X6Y7Z8A9RR');
  });

  it('[FR-172] the source trip id of a trip series is carried', async () => {
    const TRIP = '01JDX5K8Q2N3V4W5X6Y7Z8A9TR';
    seriesRows = [series({ kind: 'trip', sourceTripId: TRIP, recurrence: { type: 'none' } })];
    occurrences = [occ(1)];
    const [item] = (await getCalendar(range)).items;
    expect(item!.sourceTripId).toBe(TRIP);
    expect(item!.kind).toBe('trip');
  });

  it('[NFR-001] caps the response at 500 items and sets truncated', async () => {
    seriesRows = [
      series({
        anchorDate: '2026-12-01',
        recurrence: { type: 'every', every: 1, unit: 'day', ends: { type: 'never' } },
      }),
    ];
    const other = Array.from({ length: 6 }, (_, i) =>
      series(
        { recurrence: { type: 'every', every: 1, unit: 'day', ends: { type: 'never' } } },
        PET,
        `01JDX5K8Q2N3V4W5X6Y7Z8A9${String.fromCharCode(65 + i)}${String.fromCharCode(65 + i)}`,
      ),
    );
    seriesRows.push(...other);
    const result = await getCalendar({ ...range, to: '2027-03-02' });
    expect(result.items).toHaveLength(500);
    expect(result.truncated).toBe(true);
  });

  it('[NFR-001] a query that hits its page bound sets truncated and stays bounded', async () => {
    pageSize = 1;
    occurrences = Array.from({ length: 12 }, (_, i) => occ(i + 1, { dueDate: '2026-12-10' }));
    const result = await getCalendar(range);
    expect(result.truncated).toBe(true);
    // 5 pages of 1 item each for the pending agenda, never more.
    const pending = ddb
      .commandCalls(QueryCommand)
      .filter((c) => c.args[0].input.ExpressionAttributeValues![':lo'] === 'AGD#P#2026-12-01');
    expect(pending).toHaveLength(CALENDAR_MAX_PAGES);
    expect(result.items.length).toBeLessThanOrEqual(CALENDAR_MAX_PAGES);
  });

  it('[FR-083] pages are followed up to the bound without truncation when the data fits', async () => {
    pageSize = 2;
    occurrences = Array.from({ length: 7 }, (_, i) => occ(i + 1, { dueDate: '2026-12-10' }));
    const result = await getCalendar(range);
    expect(result.items).toHaveLength(7);
    expect(result.truncated).toBe(false);
  });

  it('[FR-083] today comes from the owner zone, not UTC', async () => {
    const lateUtc = new Date('2026-12-24T23:30:00.000Z');
    const result = await getCalendar({ ...range, now: lateUtc });
    expect(result.today).toBe('2026-12-25');
  });

  it('[FR-083] items of another owner are ignored', async () => {
    occurrences = [{ ...occ(1), ownerId: 'someone-else' }];
    expect((await getCalendar(range)).items).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

const handlers = {
  cal: withPlatform(getCalendarRoute),
  get: withPlatform(getCalendarFilterRoute),
  put: withPlatform(putCalendarFilterRoute),
};
const call = (
  h: keyof typeof handlers,
  opts: { query?: Record<string, string>; body?: unknown; authed?: boolean } = {},
) =>
  handlers[h](
    jwtEvent({
      method: h === 'put' ? 'PUT' : 'GET',
      path: h === 'cal' ? '/v1/calendar' : '/v1/calendar/filter',
      ...(opts.query === undefined ? {} : { queryStringParameters: opts.query }),
      ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
    }),
    lambdaContext(),
  );
const res = (r: unknown) => ({ status: asStructured(r).statusCode, body: bodyOf(r) as any });

describe('GET /v1/calendar', () => {
  it('[FR-083] returns the calendar of the caller', async () => {
    occurrences = [occ(1)];
    const r = res(await call('cal', { query: { from: '2026-12-01', to: '2026-12-31' } }));
    expect(r.status).toBe(200);
    expect(r.body.items).toHaveLength(1);
    expect(CalendarResponseSchema.safeParse(r.body).success).toBe(true);
  });

  it('[FR-085] parses the comma-separated petIds and categories', async () => {
    pets = [
      petRow(PET, 'Luna', '2026-01-01T00:00:00.000Z'),
      petRow(PET2, 'Milo', '2026-02-01T00:00:00.000Z'),
    ];
    occurrences = [occ(1), occ(1, { category: 'medication' }, PET2, SERIES2)];
    const r = res(
      await call('cal', {
        query: {
          from: '2026-12-01',
          to: '2026-12-31',
          petIds: `${PET2},${PET3}`,
          categories: 'medication',
        },
      }),
    );
    expect(r.status).toBe(200);
    expect(r.body.items.map((i: any) => i.petId)).toEqual([PET2]);
  });

  it('[NFR-001] rejects a range over 92 days with range_too_large', async () => {
    const r = res(await call('cal', { query: { from: '2026-01-01', to: '2026-12-31' } }));
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body)).toContain('range_too_large');
    expect(ddb.commandCalls(QueryCommand)).toHaveLength(0);
  });

  it('[FR-083] accepts exactly 92 days', async () => {
    const r = res(await call('cal', { query: { from: '2026-12-01', to: '2027-03-03' } }));
    expect(r.status).toBe(200);
  });

  it('[FR-083] rejects an inverted range with range_inverted', async () => {
    const r = res(await call('cal', { query: { from: '2026-12-10', to: '2026-12-01' } }));
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body)).toContain('range_inverted');
  });

  it('[FR-083] rejects a missing or malformed date, a malformed pet id and an unknown category', async () => {
    for (const query of [
      { from: '2026-12-01' },
      { from: '2026-13-01', to: '2026-12-01' },
      { from: '2026-12-01', to: '2026-12-31', petIds: 'not-an-id' },
      { from: '2026-12-01', to: '2026-12-31', categories: 'nope' },
      { from: '2026-12-01', to: '2026-12-31', extra: '1' },
    ]) {
      const r = res(await call('cal', { query }));
      expect(r.status).toBe(400);
      expect(r.body.code).toBe('VALIDATION_FAILED');
    }
  });

  it('[FR-083] answers 401 without a token and does not read the table', async () => {
    const event = jwtEvent({
      path: '/v1/calendar',
      queryStringParameters: { from: '2026-12-01', to: '2026-12-31' },
    });
    delete (event.requestContext as any).authorizer;
    const r = res(await handlers.cal(event, lambdaContext()));
    expect(r.status).toBe(401);
    expect(ddb.commandCalls(QueryCommand)).toHaveLength(0);
  });

  it('[FR-083] only reads the partition of the caller', async () => {
    await call('cal', { query: { from: '2026-12-01', to: '2026-12-31' } });
    for (const c of ddb.commandCalls(QueryCommand)) {
      expect(c.args[0].input.ExpressionAttributeValues![':pk']).toBe(`USER#${SUB}`);
    }
  });
});

describe('GET /v1/calendar/filter', () => {
  it('[FR-085] returns empty arrays when none is saved', async () => {
    const r = res(await call('get'));
    expect(r).toEqual({ status: 200, body: { petIds: [], categories: [], updatedAt: null } });
  });

  it('[FR-085] returns the saved filter and ignores pets that are not active', async () => {
    pets = [
      petRow(PET, 'Luna', '2026-01-01T00:00:00.000Z'),
      petRow(PET2, 'Milo', '2026-02-01T00:00:00.000Z', 'archived'),
    ];
    filterItem = {
      PK: `USER#${SUB}`,
      SK: 'CALFILTER',
      entityType: 'CalendarFilter',
      petIds: [PET, PET2, PET3],
      categories: ['medication'],
      updatedAt: '2026-12-24T10:00:00Z',
    };
    const r = res(await call('get'));
    expect(r.body).toEqual({
      petIds: [PET],
      categories: ['medication'],
      updatedAt: '2026-12-24T10:00:00Z',
    });
    const get = ddb.commandCalls(GetCommand).find((c) => c.args[0].input.Key!.SK === 'CALFILTER');
    expect(get!.args[0].input.Key).toEqual({ PK: `USER#${SUB}`, SK: 'CALFILTER' });
  });
});

describe('PUT /v1/calendar/filter', () => {
  it('[FR-085] saves the filter with a plain PutItem (last write wins)', async () => {
    const body = { petIds: [PET], categories: ['medication', 'vaccination'] };
    const r = res(await call('put', { body }));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject(body);
    expect(typeof r.body.updatedAt).toBe('string');
    const put = ddb.commandCalls(PutCommand)[0]!.args[0].input;
    expect(put.Item).toMatchObject({
      PK: `USER#${SUB}`,
      SK: 'CALFILTER',
      entityType: 'CalendarFilter',
      ...body,
    });
    expect(put.ConditionExpression).toBeUndefined();
  });

  it('[FR-085] accepts the empty filter', async () => {
    const r = res(await call('put', { body: { petIds: [], categories: [] } }));
    expect(r.status).toBe(200);
  });

  it('[FR-085] rejects duplicates, more than 20 pets, unknown categories and extra fields', async () => {
    const ids = Array.from({ length: 21 }, (_, i) => `01JDX5K8Q2N3V4W5X6Y7Z8A${String(100 + i)}`);
    for (const body of [
      { petIds: [PET, PET], categories: [] },
      { petIds: ids, categories: [] },
      { petIds: [], categories: ['nope'] },
      { petIds: [], categories: ['medication', 'medication'] },
      { petIds: [], categories: [], extra: 1 },
      { petIds: [] },
    ]) {
      const r = res(await call('put', { body }));
      expect(r.status).toBe(400);
    }
    expect(ddb.commandCalls(PutCommand)).toHaveLength(0);
  });

  it('[NFR-011] is rate limited per account (reminder-write-sub, 300 per hour)', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: { count: 301 } });
    const r = res(await call('put', { body: { petIds: [], categories: [] } }));
    expect(r.status).toBe(429);
    expect(ddb.commandCalls(PutCommand)).toHaveLength(0);
    const rl = ddb.commandCalls(UpdateCommand)[0]!.args[0].input.Key!.PK as string;
    expect(rl).toContain('RATE#reminder-write-sub#');
  });

  it('[FR-085] a user can only write the filter of the caller', async () => {
    await call('put', { body: { petIds: [], categories: [] } });
    expect(ddb.commandCalls(PutCommand)[0]!.args[0].input.Item!.PK).toBe(`USER#${SUB}`);
  });
});
