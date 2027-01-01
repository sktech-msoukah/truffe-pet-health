// Tests of the dashboard read [US-018] [US-019] [FR-042] [FR-043] [FR-044] [FR-045] [FR-071] [FR-076] [NFR-001]
// [NFR-023] (CL-16, CL-17; AP-18).

import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { DashboardResponseSchema } from '@truffe-pet-health/shared/api/dashboard';
import { setManifestForTests } from '@truffe-pet-health/shared/legal/manifest';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlainItem } from '../platform/ddb-errors.ts';
import {
  asStructured,
  bodyOf,
  jwtEvent,
  lambdaContext,
} from '../platform/middleware/fixtures.test-helpers.ts';
import { withPlatform } from '../platform/middleware/index.ts';
import { setDefaultRateLimitDeps } from '../platform/middleware/rate-limit.ts';
import { clearSessionCache } from '../platform/middleware/session-guard.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import type * as RabiesStatus from '../rules/rabies-status.ts';
import { computeRabiesSlots } from '../rules/rabies-status.ts';
import { getDashboard, getDashboardRoute, weekStartOf } from './dashboard.ts';
import { NOW, PET, SERIES, SUB } from './test-helpers.ts';
import { buildOccurrenceItem, buildSeriesItem } from './series.ts';

type RabiesStatusModule = typeof RabiesStatus;
vi.mock('../rules/rabies-status.ts', async (importActual) => {
  const actual = await importActual<RabiesStatusModule>();
  return { ...actual, computeRabiesSlots: vi.fn(actual.computeRabiesSlots) };
});
const slotsMock = vi.mocked(computeRabiesSlots);
const realSlots = slotsMock.getMockImplementation()!;

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => expectAllCommandsSafe(ddb));

const PET2 = '01JDX5K8Q2N3V4W5X6Y7Z8A9BD';
const SERIES2 = '01JDX5K8Q2N3V4W5X6Y7Z8A9ZZ';
const DOSES = '01JDX5K8Q2N3V4W5X6Y7Z8A9ZY';
const RECORD = '01JDX5K8Q2N3V4W5X6Y7Z8A9RC';

let timeZone: string;
let rows: PlainItem[];
let pageLimit: number | undefined;
let trips: PlainItem[];

const TRIP_A = '01JDZ2B3C4D5E6F7G8H9J0K1N2';
const TRIP_B = '01JDZ2B3C4D5E6F7G8H9J0K1N3';
const TRIP_C = '01JDZ2B3C4D5E6F7G8H9J0K1N4';
const TRIP_D = '01JDZ2B3C4D5E6F7G8H9J0K1N5';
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

const profile = () => ({
  status: 'active',
  tokensValidAfter: '2025-01-01T00:00:00.000Z',
  language: 'fr',
  timeZone,
  homeCountry: 'FR',
  version: 1,
});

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

const runQuery = (input: {
  IndexName?: string;
  KeyConditionExpression: string;
  ExpressionAttributeValues: Record<string, string>;
  ExclusiveStartKey?: { n: number };
}) => {
  if (input.IndexName === 'LSI1') return lsi1Rows(input);
  const v = input.ExpressionAttributeValues;
  const found = rows
    .filter((r) => r.GSI1PK === v[':pk'])
    .filter((r) =>
      input.KeyConditionExpression.includes('BETWEEN')
        ? String(r.GSI1SK) >= v[':lo']! && String(r.GSI1SK) <= v[':hi']!
        : String(r.GSI1SK).startsWith(v[':prefix']!),
    );
  if (pageLimit === undefined) return { Items: found };
  const start = input.ExclusiveStartKey?.n ?? 0;
  const next = start + pageLimit;
  return {
    Items: found.slice(start, next),
    ...(next < found.length ? { LastEvaluatedKey: { n: next } } : {}),
  };
};

const occ = (
  seq: number,
  over: Record<string, unknown> = {},
  petId = PET,
  seriesId = SERIES,
): PlainItem =>
  buildOccurrenceItem({
    sub: SUB,
    ref: { petId, seriesId, seq },
    title: (over.title as string | undefined) ?? 'Vermifuge',
    category: (over.category as string | undefined) ?? 'antiparasitic',
    dueDate: (over.dueDate as string | undefined) ?? '2026-12-24',
    now: '2026-11-28T08:00:00.000Z',
    state: (over.state as 'pending' | undefined) ?? 'pending',
    ...(over.dueTime === undefined ? {} : { dueTime: over.dueTime as string }),
    extra: over,
  });

const series = (over: Record<string, unknown> = {}, petId = PET, seriesId = SERIES): PlainItem => ({
  ...buildSeriesItem({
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
  }),
  ...over,
});

const doseSeries = (over: Record<string, unknown> = {}): PlainItem => ({
  ...buildSeriesItem({
    sub: SUB,
    petId: PET,
    seriesId: DOSES,
    kind: 'dose',
    title: 'Antibiotic',
    category: 'medication',
    anchorDate: '2026-12-20',
    recurrence: { type: 'none' },
    repeatFrom: 'anchor',
    leadDays: [],
    channels: ['inapp'],
    sourceRecordId: RECORD,
    managedBy: 'record',
    now: '2026-12-20T08:00:00.000Z',
  }),
  doseSchedule: { kind: 'times', times: ['08:00', '20:00'] },
  courseStart: '2026-12-20',
  courseEnd: '2027-01-05',
  dosageText: '1/2 tablet, 5 mg',
  // Today (2026-12-24) is day index 4: seq 9 (08:00) and seq 10 (20:00).
  currentSeq: 9,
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
  slotsMock.mockReset();
  slotsMock.mockImplementation(realSlots);
  timeZone = 'Europe/Paris';
  pageLimit = undefined;
  trips = [];
  rows = [petRow(PET, 'Luna', '2026-01-01T00:00:00.000Z')];
  ddb
    .on(GetCommand)
    .callsFake((input: { Key: { SK: string } }) =>
      input.Key.SK === 'PROFILE' ? { Item: profile() } : {},
    );
  ddb.on(QueryCommand).callsFake(runQuery);
  ddb.on(UpdateCommand).resolves({ Attributes: { count: 1 } });
});

describe('getDashboard trips (CL-23, AP-84)', () => {
  it('[FR-046] shows the 3 soonest upcoming trips with the total; a past trip is not shown', async () => {
    trips = [
      tripRow(TRIP_D, '2027-03-01'),
      tripRow(TRIP_B, '2026-12-30', {
        latest: { evaluatedAt: '2026-11-28T08:00:00.000Z', overall: 'action_needed', stale: true },
      }),
      tripRow(TRIP_A, '2026-12-24'),
      tripRow(TRIP_C, '2027-01-10'),
      tripRow('01JDZ2B3C4D5E6F7G8H9J0K1N6', '2026-10-01', { returnDate: '2026-10-05' }),
    ];
    const result = await getDashboard({ sub: SUB, now: NOW });
    const lsi = ddb
      .commandCalls(QueryCommand)
      .map((c) => c.args[0].input)
      .find((q) => q.IndexName === 'LSI1')!;
    expect(lsi.ExpressionAttributeValues![':lo']).toBe('TRIP#2026-12-24');
    expect(lsi.Limit).toBe(50);
    expect(result.trips!.map((t) => t.tripId)).toEqual([TRIP_A, TRIP_B, TRIP_C]);
    expect(result.tripsTotal).toBe(4);
    expect(result.trips![1]).toMatchObject({ overall: 'action_needed', stale: true });
    expect(DashboardResponseSchema.safeParse(result).error).toBeUndefined();
  });

  it('[FR-046] no trip leaves trips absent; a failing read degrades and the dashboard still answers', async () => {
    expect((await getDashboard({ sub: SUB, now: NOW })).trips).toBeUndefined();
    ddb.on(QueryCommand).callsFake((input: { IndexName?: string }) => {
      if (input.IndexName === 'LSI1') throw new Error('boom');
      return runQuery(input as Parameters<typeof runQuery>[0]);
    });
    const result = await getDashboard({ sub: SUB, now: NOW });
    expect(result.trips).toBeUndefined();
    expect(result.tripsTotal).toBeUndefined();
    expect(result.pets).toHaveLength(1);
  });
});

describe('getDashboard (AP-18)', () => {
  it('[NFR-001] runs four parallel GSI1 queries with the refined key ranges (plus the pending-imports query) and never a Scan', async () => {
    await getDashboard({ sub: SUB, now: NOW });
    const queries = ddb.commandCalls(QueryCommand).map((c) => c.args[0].input);
    expect(queries).toHaveLength(6);
    expect(queries.filter((q) => q.IndexName === 'GSI1')).toHaveLength(5);
    expect(queries.filter((q) => q.IndexName === 'LSI1')).toHaveLength(1);
    const between = queries.filter(
      (q) => q.IndexName === 'GSI1' && q.KeyConditionExpression?.includes('BETWEEN'),
    );
    expect(
      between.map((q): unknown[] => [
        q.ExpressionAttributeValues![':lo'],
        q.ExpressionAttributeValues![':hi'],
      ]),
    ).toEqual([
      ['AGD#P#', 'AGD#P#2027-01-23#~'],
      ['AGD#H#2026-12-24', 'AGD#H#2026-12-24#~'],
    ]);
  });

  it('[FR-042] an owner without a pet gets empty lists, no trips and no imports (CL-17)', async () => {
    rows = [];
    const result = await getDashboard({ sub: SUB, now: NOW });
    expect(DashboardResponseSchema.safeParse(result).error).toBeUndefined();
    expect(result).toEqual({
      today: '2026-12-24',
      pets: [],
      hasArchivedPets: false,
      needsAttention: [],
      upcoming: [],
    });
    expect('trips' in result || 'imports' in result).toBe(false);
  });

  it('[FR-045] only archived pets: no card, hasArchivedPets is true', async () => {
    rows = [petRow(PET, 'Luna', '2026-01-01T00:00:00.000Z', 'deceased')];
    const result = await getDashboard({ sub: SUB, now: NOW });
    expect(result.pets).toEqual([]);
    expect(result.hasArchivedPets).toBe(true);
  });

  it('[FR-045] a pet being deleted is neither a card nor an archived pet', async () => {
    rows = [petRow(PET, 'Gone', '2026-01-01T00:00:00.000Z', 'deleting')];
    const res = await getDashboard({ sub: SUB, now: NOW });
    expect(res.pets).toEqual([]);
    expect(res.hasArchivedPets).toBe(false);
  });

  it('[FR-042] [FR-043] pet cards in creation order with rabies unknown; an archived pet and its items are dropped', async () => {
    rows = [
      petRow(PET2, 'Milo', '2026-02-01T00:00:00.000Z'),
      petRow(PET, 'Luna', '2026-01-01T00:00:00.000Z'),
      petRow('01JDX5K8Q2N3V4W5X6Y7Z8A9BE', 'Old', '2025-01-01T00:00:00.000Z', 'rehomed'),
      occ(1, { dueDate: '2026-12-20' }, '01JDX5K8Q2N3V4W5X6Y7Z8A9BE', SERIES2),
      occ(1, { dueDate: '2026-12-20' }),
    ];
    const result = await getDashboard({ sub: SUB, now: NOW });
    expect(DashboardResponseSchema.safeParse(result).error).toBeUndefined();
    expect(result.pets.map((p) => [p.petId, p.rabies, p.overdueCount])).toEqual([
      [PET, { status: 'unknown', missing: ['rules_unavailable'] }, 1],
      [PET2, { status: 'unknown', missing: ['rules_unavailable'] }, 0],
    ]);
    expect(result.hasArchivedPets).toBe(true);
    expect(result.needsAttention.map((i) => i.petId)).toEqual([PET]);
  });

  it('[FR-043] needs attention: overdue and due today, oldest first, then time; later items are not listed', async () => {
    rows.push(
      series({ currentSeq: 1 }),
      occ(1, { dueDate: '2026-12-24', dueTime: '09:00' }),
      occ(2, { dueDate: '2026-12-20' }, PET, SERIES2),
      occ(3, { dueDate: '2026-12-24' }, PET, SERIES2),
      occ(4, { dueDate: '2026-12-27' }, PET, SERIES2),
    );
    const result = await getDashboard({ sub: SUB, now: NOW });
    expect(result.needsAttention.map((i) => [i.dueDate, i.dueTime, i.state])).toEqual([
      ['2026-12-20', undefined, 'overdue'],
      ['2026-12-24', undefined, 'due_today'],
      ['2026-12-24', '09:00', 'due_today'],
    ]);
    expect(result.needsAttention[2]).toMatchObject({
      kind: 'reminder',
      actions: ['done', 'snooze', 'open'],
      version: 1,
    });
    expect(result.needsAttention[0]!.actions).toEqual(['open']); // not the current occurrence
  });

  it('[FR-043] [CL-16] a snoozed overdue item stays in needs attention with snoozedUntil and is counted overdue', async () => {
    rows.push(
      series({ currentSeq: 1 }),
      occ(1, { dueDate: '2026-12-20', snoozedUntil: '2026-12-28' }),
    );
    const result = await getDashboard({ sub: SUB, now: NOW });
    expect(result.needsAttention).toHaveLength(1);
    expect(result.needsAttention[0]).toMatchObject({
      state: 'overdue',
      snoozedUntil: '2026-12-28',
    });
    expect(result.pets[0]!.overdueCount).toBe(1);
  });

  it('[FR-076] [CL-10] a past planned appointment asks "did it take place" and counts as overdue', async () => {
    rows.push(
      series({
        kind: 'appointment',
        category: 'appointment',
        title: 'Check-up',
        recurrence: { type: 'none' },
        anchorDate: '2026-12-20',
        sourceRecordId: RECORD,
        currentSeq: 1,
      }),
      occ(1, {
        dueDate: '2026-12-20',
        dueTime: '10:00',
        category: 'appointment',
        title: 'Check-up',
      }),
    );
    const result = await getDashboard({ sub: SUB, now: NOW });
    expect(result.needsAttention[0]).toMatchObject({
      kind: 'appointment',
      recordId: RECORD,
      actions: ['complete_appointment', 'cancel_appointment', 'open'],
    });
    expect(result.pets[0]!.overdueCount).toBe(1);
  });

  it("[FR-071] [CL-16] today's unrecorded doses are listed, each with Given and Skipped; a later dose of today can only be opened", async () => {
    rows.push(
      doseSeries(),
      occ(9, { dueDate: '2026-12-24', dueTime: '08:00', category: 'medication' }, PET, DOSES),
    );
    const result = await getDashboard({ sub: SUB, now: NOW });
    const doses = result.needsAttention.filter((i) => i.kind === 'dose');
    expect(doses.map((d) => [d.dueTime, d.actions, d.projected, d.dosageText])).toEqual([
      ['08:00', ['given', 'skipped', 'open_course'], false, '1/2 tablet, 5 mg'],
      ['20:00', ['open_course'], true, '1/2 tablet, 5 mg'],
    ]);
    expect(doses[0]).toMatchObject({
      recordId: RECORD,
      category: 'medication',
      state: 'due_today',
    });
    expect(doses[0]!.occurrenceId).toBe(`${PET}.${DOSES}.000009`);
  });

  it('[FR-071] a recorded dose of today leaves the list; unrecorded doses of earlier days are neither listed nor counted', async () => {
    rows.push(
      doseSeries({ currentSeq: 10 }),
      occ(
        9,
        { dueDate: '2026-12-24', dueTime: '08:00', category: 'medication', state: 'done' },
        PET,
        DOSES,
      ),
      occ(10, { dueDate: '2026-12-24', dueTime: '20:00', category: 'medication' }, PET, DOSES),
    );
    const result = await getDashboard({ sub: SUB, now: NOW });
    expect(result.needsAttention.map((i) => i.dueTime)).toEqual(['20:00']);
    expect(result.needsAttention[0]!.actions).toEqual(['given', 'skipped', 'open_course']);
    expect(result.pets[0]!.overdueCount).toBe(0);
  });

  it('[FR-044] [CL-16] a course is counted once: one course item in next and one per ISO week in upcoming', async () => {
    rows.push(
      doseSeries(),
      occ(9, { dueDate: '2026-12-24', dueTime: '08:00', category: 'medication' }, PET, DOSES),
    );
    const result = await getDashboard({ sub: SUB, now: NOW });
    const next = result.pets[0]!.next;
    expect(next).toHaveLength(1);
    expect(next[0]).toMatchObject({
      kind: 'course',
      dueDate: '2026-12-24',
      dueTime: '08:00',
      actions: ['open_course'],
    });
    expect(
      result.upcoming.map((w) => [w.weekStart, w.items.map((i) => [i.kind, i.doseCount])]),
    ).toEqual([
      ['2026-12-21', [['course', 6]]],
      ['2026-12-28', [['course', 14]]],
      ['2027-01-04', [['course', 4]]],
    ]);
  });

  it('[FR-044] next lists the first three items by date and time, reminders and courses mixed', async () => {
    rows.push(
      doseSeries(),
      series({ currentSeq: 1, recurrence: { type: 'none' } }),
      occ(1, { dueDate: '2026-12-24', dueTime: '09:00' }),
      occ(2, { dueDate: '2026-12-26' }, PET, SERIES2),
      occ(3, { dueDate: '2026-12-27' }, PET, SERIES2),
      occ(4, { dueDate: '2026-12-28' }, PET, SERIES2),
    );
    const next = (await getDashboard({ sub: SUB, now: NOW })).pets[0]!.next;
    expect(next.map((i) => [i.kind, i.dueDate, i.dueTime])).toEqual([
      ['course', '2026-12-24', '08:00'],
      ['reminder', '2026-12-24', '09:00'],
      ['reminder', '2026-12-26', undefined],
    ]);
  });

  it('[FR-044] a recurring reminder is projected in upcoming (stored seqs skipped), never in needs attention', async () => {
    rows.push(
      series({ currentSeq: 3, anchorDate: '2026-12-10', materialisedSeqs: new Set([5]) }),
      occ(3, { dueDate: '2026-12-24' }),
    );
    const result = await getDashboard({ sub: SUB, now: NOW });
    expect(result.needsAttention).toHaveLength(1);
    const upcoming = result.upcoming.flatMap((w) => w.items);
    // Weekly from 2026-12-10: seq 4 = 12-31, seq 5 (materialised) = 01-07 skipped, seq 6 = 01-14.
    expect(upcoming.map((i) => [i.dueDate, i.projected, i.actions])).toEqual([
      ['2026-12-31', true, ['open']],
      ['2027-01-14', true, ['open']],
      ['2027-01-21', true, ['open']],
    ]);
  });

  it('[NFR-023] [US-018] weeks start on Monday in the owner zone (Pacific/Kiritimati is already on the next day)', async () => {
    timeZone = 'Pacific/Kiritimati';
    const now = new Date('2026-12-24T12:00:00.000Z'); // 2026-12-25 01:00 in Auckland (Friday)
    rows.push(
      series({ currentSeq: 1, recurrence: { type: 'none' } }),
      occ(1, { dueDate: '2026-12-25' }),
      occ(2, { dueDate: '2026-12-26' }, PET, SERIES2),
      occ(3, { dueDate: '2026-12-28' }, PET, SERIES2),
      occ(4, { dueDate: '2027-01-24' }, PET, SERIES2),
    );
    const result = await getDashboard({ sub: SUB, now });
    expect(result.today).toBe('2026-12-25');
    expect(result.needsAttention.map((i) => i.dueDate)).toEqual(['2026-12-25']);
    expect(result.upcoming.map((w) => [w.weekStart, w.items.map((i) => i.dueDate)])).toEqual([
      ['2026-12-21', ['2026-12-26']],
      ['2026-12-28', ['2026-12-28']],
      ['2027-01-18', ['2027-01-24']],
    ]);
  });

  it('[NFR-023] weekStartOf gives the Monday of the ISO week (Sunday belongs to the week before)', () => {
    expect(weekStartOf('2026-12-27')).toBe('2026-12-21');
    expect(weekStartOf('2026-12-28')).toBe('2026-12-28');
    expect(weekStartOf('2027-01-01')).toBe('2026-12-28');
  });

  it("[NFR-001] another owner's rows are ignored and a reached page bound sets truncated", async () => {
    rows.push(
      { ...occ(1, { dueDate: '2026-12-20' }), ownerId: 'someone-else' },
      ...Array.from({ length: 8 }, (_, i) => occ(i + 10, { dueDate: '2026-12-26' }, PET, SERIES2)),
    );
    expect((await getDashboard({ sub: SUB, now: NOW })).needsAttention).toHaveLength(0);
    pageLimit = 1;
    const paged = await getDashboard({ sub: SUB, now: NOW });
    expect(paged.truncated).toBe(true);
  });
});

const IMPORT_A = '01JDX5K8Q2N3V4W5X6Y7Z8A9J1';
const importRow = (n: number, over: Record<string, unknown> = {}): PlainItem => {
  const importId = `01JDX5K8Q2N3V4W5X6Y7Z8A9J${n}`;
  const createdAt = `2026-12-${String(10 + n).padStart(2, '0')}T08:00:00.000Z`;
  return {
    PK: `IMPORT#${importId}`,
    SK: 'META',
    GSI1PK: `USER#${SUB}`,
    GSI1SK: `IMPORT#${createdAt}#${importId}`,
    entityType: 'Import',
    ownerId: SUB,
    status: 'ready_for_review',
    target: { kind: 'new_pet' },
    fileCount: 2,
    createdAt,
    expiresAt: Math.floor(NOW.getTime() / 1000) + 86_400 * 20,
    version: 1,
    ...over,
  };
};

describe('pending imports (CL-29)', () => {
  it('[FR-047] [US-044] omits the fields when there is no pending import', async () => {
    rows.push(importRow(1, { status: 'confirmed' }), importRow(2, { status: 'processing' }));
    const out = await getDashboard({ sub: SUB, now: NOW });
    expect(out).not.toHaveProperty('pendingImports');
    expect(out).not.toHaveProperty('pendingImportsTotal');
  });

  it('[FR-047] [US-044] lists one pending import with its deletion date and the target pet name', async () => {
    rows.push(importRow(1, { target: { kind: 'pet', petId: PET } }));
    const out = await getDashboard({ sub: SUB, now: NOW });
    expect(out.pendingImports).toEqual([
      {
        importId: IMPORT_A,
        status: 'ready_for_review',
        deletesOn: '2027-01-10',
        fileCount: 2,
        petId: PET,
        petName: 'Luna',
      },
    ]);
    expect(out.pendingImportsTotal).toBe(1);
    expect(DashboardResponseSchema.safeParse(out).success).toBe(true);
  });

  it('[FR-047] caps the card at 5 and counts 7 pending imports, keeping only the three statuses', async () => {
    rows.push(
      ...Array.from({ length: 7 }, (_, i) =>
        importRow(i + 1, {
          status: (['ready_for_review', 'partially_completed', 'confirming'] as const)[i % 3],
        }),
      ),
      importRow(8, { status: 'failed' }),
      importRow(9, { status: 'draft' }),
    );
    const out = await getDashboard({ sub: SUB, now: NOW });
    expect(out.pendingImports).toHaveLength(5);
    expect(out.pendingImportsTotal).toBe(7);
    expect(out.pendingImports!.every((i) => i.petName === undefined)).toBe(true);
  });

  it('[NFR-019] [FR-134] filters expired imports and other owners', async () => {
    rows.push(
      importRow(1, { expiresAt: Math.floor(NOW.getTime() / 1000) - 60 }),
      importRow(2, { ownerId: 'someone-else' }),
      importRow(3),
    );
    const out = await getDashboard({ sub: SUB, now: NOW });
    expect(out.pendingImports?.map((i) => i.importId)).toEqual(['01JDX5K8Q2N3V4W5X6Y7Z8A9J3']);
    expect(out.pendingImportsTotal).toBe(1);
  });

  it('[FR-047] a failing pending-imports read never blocks the dashboard', async () => {
    ddb
      .on(QueryCommand)
      .callsFake((input: { ExpressionAttributeValues: Record<string, string> }) => {
        if (input.ExpressionAttributeValues[':prefix'] === 'IMPORT#') throw new Error('boom');
        return runQuery(input as never);
      });
    const out = await getDashboard({ sub: SUB, now: NOW });
    expect(out.today).toBe('2026-12-24');
    expect(out).not.toHaveProperty('pendingImports');
  });
});

describe('GET /v1/dashboard route', () => {
  it('[FR-042] answers 200 with the contract shape for the signed-in owner', async () => {
    rows.push(series({ currentSeq: 1 }), occ(1, { dueDate: '2026-12-20' }));
    ddb
      .on(GetCommand)
      .callsFake((input: { Key: { SK: string } }) =>
        input.Key.SK === 'PROFILE' ? { Item: profile() } : {},
      );
    const handler = withPlatform(getDashboardRoute);
    const res = asStructured(await handler(jwtEvent({ path: '/v1/dashboard' }), lambdaContext()));
    expect(res.statusCode).toBe(200);
    expect(DashboardResponseSchema.safeParse(bodyOf(res)).success).toBe(true);
  });
});

describe('rabies slots of the pet cards (009 T019)', () => {
  const slotsFor = (map: Record<string, Record<string, unknown>>) =>
    slotsMock.mockImplementation((_o, pets) =>
      Promise.resolve(
        new Map(pets.map((p) => [p.petId, map[p.petId] ?? { status: 'unknown' }])) as never,
      ),
    );

  it('[FR-154] [US-051] valid, not yet valid and unknown slots reach pets[].rabies', async () => {
    rows = [
      {
        ...petRow(PET, 'Luna', '2026-01-01T00:00:00.000Z'),
        species: 'dog',
        birthDate: '2024-01-01',
        birthDateApproximate: false,
      },
      { ...petRow(PET2, 'Milo', '2026-01-02T00:00:00.000Z'), species: 'cat' },
    ];
    slotsFor({
      [PET]: { status: 'valid', validFrom: '2026-06-01', validUntil: '2027-06-01', daysLeft: 160 },
      [PET2]: { status: 'not_yet_valid', validFrom: '2027-01-10' },
    });
    const out = await getDashboard({ sub: SUB, now: NOW });
    expect(out.pets.map((p) => p.rabies.status)).toEqual(['valid', 'not_yet_valid']);
    expect(out.pets[0]!.rabies.daysLeft).toBe(160);
    expect(DashboardResponseSchema.safeParse(out).success).toBe(true);
    const [owner, pets, today] = slotsMock.mock.calls[0]!;
    expect(owner).toEqual({ sub: SUB, timeZone: 'Europe/Paris' });
    expect(today).toBe('2026-12-24');
    expect(pets[0]).toMatchObject({ petId: PET, species: 'dog', birthDate: '2024-01-01' });
    expect(pets[1]).toMatchObject({ petId: PET2, species: 'cat' });
  });

  it('[FR-154] a pet missing from the result, or unknown, stays unknown', async () => {
    slotsFor({});
    const out = await getDashboard({ sub: SUB, now: NOW });
    expect(out.pets[0]!.rabies).toEqual({ status: 'unknown' });
  });

  it('[FR-154] [NFR-004] a failing slot computation never fails the dashboard', async () => {
    slotsMock.mockRejectedValue(new Error('boom'));
    const out = await getDashboard({ sub: SUB, now: NOW });
    expect(out.pets[0]!.rabies).toEqual({ status: 'unknown' });
    expect(out.today).toBe('2026-12-24');
  });

  it('[FR-154] the date is today in the owner zone, and at most 20 pets are evaluated', async () => {
    timeZone = 'Pacific/Kiritimati';
    rows = Array.from({ length: 22 }, (_, i) =>
      petRow(
        `01JDX5K8Q2N3V4W5X6Y7Z8A9${String(i).padStart(2, '0')}`,
        `P${i}`,
        `2026-01-${String(i + 1).padStart(2, '0')}T00:00:00.000Z`,
      ),
    );
    slotsFor({});
    const out = await getDashboard({ sub: SUB, now: NOW });
    expect(slotsMock.mock.calls[0]![2]).toBe(out.today);
    expect(slotsMock.mock.calls[0]![2]).toBe('2026-12-25');
    expect(slotsMock.mock.calls[0]![1]).toHaveLength(20);
  });
});
