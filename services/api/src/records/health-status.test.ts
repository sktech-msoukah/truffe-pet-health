// Tests of the health status (005-C, CL-06, CL-11, CL-19, A10) [FR-066] [FR-078] [FR-080] [US-029] [NFR-001].
import { BatchGetCommand, DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { HealthStatusSchema } from '@truffe-pet-health/shared/api/records';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PlainItem } from '../platform/ddb-errors.ts';
import { buildSeriesItem } from '../reminders/series.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { getHealthStatus } from './health-status.ts';
import { buildRecordItem } from './repository.ts';
import { PET, SUB, setupDb } from './test-helpers.ts';
import { installTable } from './table-fake.test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => expectAllCommandsSafe(ddb));

/** 11:00 in Paris: today is 2026-12-24. */
const NOW = new Date('2026-12-24T10:00:00.000Z');
const TODAY = '2026-12-24';
const table: PlainItem[] = [];
const id = (n: number): string => `REC${String(n).padStart(23, '0')}`;
const sid = (n: number): string => `SER${String(n).padStart(23, '0')}`;

const rec = (
  n: number,
  category: 'vaccination' | 'medication' | 'condition' | 'visit',
  date: string,
  attributes: Record<string, unknown>,
): PlainItem =>
  buildRecordItem({
    sub: SUB,
    petId: PET,
    recordId: id(n),
    category,
    date,
    attributes,
    now: '2026-12-01T10:00:00.000Z',
  });

const vacc = (n: number, date: string, valences: string[], validUntil?: string, extra = {}) =>
  rec(n, 'vaccination', date, {
    valences,
    product: 'P',
    ...(validUntil ? { validUntil } : {}),
    ...extra,
  });

const course = (n: number, start: string, extra: Record<string, unknown> = {}): PlainItem => {
  const { doseSeriesId, ...attributes } = extra;
  return {
    ...rec(n, 'medication', start, {
      medication: `Drug ${n}`,
      dosageText: `${n} tablet(s), as the vet said`,
      start,
      ...attributes,
    }),
    ...(doseSeriesId === undefined ? {} : { doseSeriesId }),
  };
};

const doseSeries = (n: number, recordNumber: number, currentSeq = 9): PlainItem => ({
  ...buildSeriesItem({
    sub: SUB,
    petId: PET,
    seriesId: sid(n),
    kind: 'dose',
    title: `Drug ${recordNumber}`,
    category: 'medication',
    anchorDate: '2026-12-20',
    recurrence: { type: 'none' },
    repeatFrom: 'due',
    leadDays: [0],
    channels: ['inapp'],
    sourceRecordId: id(recordNumber),
    now: '2026-12-01T10:00:00.000Z',
  }),
  doseSchedule: { kind: 'times', times: ['08:00', '20:00'] },
  courseStart: '2026-12-20',
  currentSeq,
});

const run = () => getHealthStatus({ sub: SUB, petId: PET, species: 'dog', now: NOW });
const queries = () => ddb.commandCalls(QueryCommand).map((c) => c.args[0].input);

beforeEach(() => {
  ddb.reset();
  process.env.MAIN_TABLE_NAME = 'main';
  setupDb(ddb);
  table.length = 0;
  installTable(ddb, table);
});

describe('vaccination status (CL-06)', () => {
  it('[FR-066] the latest vaccination per valence decides, with an icon-free status code each', async () => {
    table.push(
      vacc(1, '2025-01-10', ['rabies', 'distemper'], '2026-01-10'),
      vacc(2, '2026-12-10', ['rabies'], '2027-12-10'),
      vacc(3, '2026-06-01', ['leptospirosis'], '2027-06-10'),
      vacc(4, '2026-06-02', ['parvovirus'], '2026-12-01'),
      vacc(5, '2026-06-03', ['hepatitis']),
    );
    const status = await run();
    expect(HealthStatusSchema.safeParse(status).success).toBe(true);
    const by = Object.fromEntries(status.vaccinations.map((v) => [v.valence, v]));
    expect(by.rabies).toMatchObject({
      status: 'up_to_date',
      recordId: id(2),
      validUntil: '2027-12-10',
    });
    expect(by.distemper).toMatchObject({
      status: 'expired',
      recordId: id(1),
      validUntil: '2026-01-10',
    });
    expect(by.leptospirosis).toMatchObject({ status: 'up_to_date' });
    expect(by.parvovirus).toMatchObject({ status: 'expired' });
    expect(by.hepatitis).toMatchObject({ status: 'no_end_date' });
    expect(status.today).toBe(TODAY);
  });

  it('[FR-066] "expiring" carries the days left (30-day window)', async () => {
    table.push(vacc(1, '2026-01-10', ['rabies'], '2027-01-10')); // 17 days
    expect((await run()).vaccinations[0]).toMatchObject({ status: 'expiring', daysLeft: 17 });
  });

  it('[FR-066] "other" is listed once per distinct label', async () => {
    table.push(
      vacc(1, '2026-01-10', ['other'], '2028-01-10', { otherLabel: 'Kennel cough' }),
      vacc(2, '2026-02-10', ['other'], '2028-01-10', { otherLabel: 'Lyme' }),
    );
    expect((await run()).vaccinations.map((v) => v.otherLabel).sort()).toEqual([
      'Kennel cough',
      'Lyme',
    ]);
  });

  it('[NFR-001] reads LSI2 of the pet partition, consistent, projected on the list fields, never a Scan', async () => {
    table.push(vacc(1, '2026-01-10', ['rabies'], '2028-01-10'));
    await run();
    const q = queries().find(
      (x) => x.ExpressionAttributeValues?.[':prefix'] === 'REC#vaccination#',
    );
    expect(q).toMatchObject({
      IndexName: 'LSI2',
      ConsistentRead: true,
      ExpressionAttributeValues: { ':pk': `PET#${PET}` },
    });
    expect(Object.values(q!.ExpressionAttributeNames!)).toEqual(
      expect.arrayContaining(['recordId', 'date', 'valences', 'validUntil']),
    );
    expect(Object.values(q!.ExpressionAttributeNames!)).not.toContain('notes');
  });
});

describe('active conditions (CL-11)', () => {
  it('[FR-078] active only, allergies first, then intolerances, chronic, other, then by name', async () => {
    table.push(
      rec(1, 'condition', '2024-01-01', { name: 'Zeta', conditionType: 'other', since: '2024' }),
      rec(2, 'condition', '2025-01-01', {
        name: 'Beef',
        conditionType: 'intolerance',
        status: 'active',
      }),
      rec(3, 'condition', '2023-05-01', {
        name: 'Chicken',
        conditionType: 'allergy',
        since: '2023-05',
      }),
      rec(4, 'condition', '2022-01-01', { name: 'Arthritis', conditionType: 'chronic' }),
      rec(5, 'condition', '2021-01-01', { name: 'Alpha', conditionType: 'other' }),
      rec(6, 'condition', '2020-01-01', { name: 'Éclair', conditionType: 'allergy' }),
      rec(7, 'condition', '2019-01-01', {
        name: 'Old',
        conditionType: 'allergy',
        status: 'resolved',
        resolvedOn: '2020-01-01',
      }),
    );
    const status = await run();
    expect(HealthStatusSchema.safeParse(status).success).toBe(true);
    expect(status.conditions.map((c) => c.name)).toEqual([
      'Chicken',
      'Éclair',
      'Beef',
      'Arthritis',
      'Alpha',
      'Zeta',
    ]);
    expect(status.conditions[0]).toEqual({
      recordId: id(3),
      name: 'Chicken',
      conditionType: 'allergy',
      since: '2023-05',
    });
    expect(status.conditions[1]).not.toHaveProperty('since');
  });

  it('[FR-078] a pet without record has an empty status with the rabies slot', async () => {
    expect(await run()).toEqual({
      today: TODAY,
      vaccinations: [],
      conditions: [],
      courses: [],
      rabies: { status: 'unknown' },
    });
  });
});

describe('courses in progress (A10)', () => {
  it('[FR-080] [US-029] an active course shows its dosage verbatim and its next dose from the series of GSI1', async () => {
    table.push(course(1, '2026-12-20', { doseSeriesId: sid(1) }), doseSeries(1, 1));
    const { courses } = await run();
    expect(courses).toHaveLength(1);
    expect(courses[0]).toMatchObject({
      recordId: id(1),
      medication: 'Drug 1',
      dosageText: '1 tablet(s), as the vet said',
      course: {
        state: 'active',
        doseSeriesId: sid(1),
        nextDose: { dueDate: '2026-12-24', dueTime: '08:00' },
      },
    });
    expect(courses[0]!.course.nextDose!.occurrenceId).toBe(`${PET}.${sid(1)}.000009`);
  });

  it('[FR-080] stopped, ended and not-yet-ended courses: only the active ones are listed', async () => {
    table.push(
      course(1, '2026-12-01', {
        stoppedOn: '2026-12-10',
        stopReason: 'better',
        doseSeriesId: sid(1),
      }),
      course(2, '2026-12-01', { lastDay: '2026-12-10', doseSeriesId: sid(2) }),
      course(3, '2026-12-20', { lastDay: '2026-12-30', doseSeriesId: sid(3) }),
      course(4, '2026-12-24', { lastDay: '2026-12-24' }),
    );
    expect((await run()).courses.map((c) => c.recordId)).toEqual([id(3), id(4)].sort());
  });

  it('[A10] the medication window reaches back 365 days and ends at REC#medication#~', async () => {
    table.push(
      course(1, '2025-12-24', { lastDay: '2026-12-24' }), // start exactly 365 days ago, still running today
      course(2, '2025-12-23', { lastDay: '2026-12-24' }), // outside the window by design (bounded courses last <= 365 days)
    );
    const status = await run();
    const q = queries().find((x) =>
      String(x.ExpressionAttributeValues?.[':lo']).startsWith('REC#medication#'),
    );
    expect(q?.ExpressionAttributeValues).toMatchObject({
      ':lo': 'REC#medication#2025-12-24',
      ':hi': 'REC#medication#~',
    });
    expect(status.courses.map((c) => c.recordId)).toEqual([id(1)]);
  });

  it('[A10] an old ongoing course outside the window is found through GSI1 and BatchGetItem', async () => {
    table.push(
      course(1, '2023-03-01', { doseSeriesId: sid(1) }),
      doseSeries(1, 1),
      course(2, '2026-12-20', { doseSeriesId: sid(2) }),
      doseSeries(2, 2),
    );
    const { courses } = await run();
    expect(courses.map((c) => c.recordId).sort()).toEqual([id(1), id(2)]);
    expect(courses.find((c) => c.recordId === id(1))!.course.nextDose).toBeDefined();
    const gsi = queries().find((x) => x.IndexName === 'GSI1')!;
    expect(gsi).toMatchObject({
      KeyConditionExpression: '#gpk = :pk AND begins_with(#gsk, :prefix)',
      ExpressionAttributeValues: {
        ':pk': `USER#${SUB}`,
        ':prefix': `RSER#${PET}#`,
        ':dose': 'dose',
      },
    });
    const batches = ddb.commandCalls(BatchGetCommand);
    expect(batches).toHaveLength(1);
    expect(batches[0]!.args[0].input.RequestItems!.main!.Keys).toEqual([
      { PK: `PET#${PET}`, SK: `REC#${id(1)}` },
    ]);
  });

  it('[A10] no BatchGetItem when every active series belongs to a record of the window', async () => {
    table.push(course(1, '2026-12-20', { doseSeriesId: sid(1) }), doseSeries(1, 1));
    await run();
    expect(ddb.commandCalls(BatchGetCommand)).toHaveLength(0);
  });

  it('[A10] an old bounded course without an active series is not listed and costs no read of its record', async () => {
    table.push(course(1, '2024-01-01', { lastDay: '2024-02-01', doseSeriesId: sid(1) }));
    expect((await run()).courses).toEqual([]);
    expect(ddb.commandCalls(BatchGetCommand)).toHaveLength(0);
  });

  it('[FR-080] courses are ordered by next dose, then the ones without a dose', async () => {
    table.push(
      course(1, '2026-12-20', { doseSeriesId: sid(1) }),
      doseSeries(1, 1, 11),
      course(2, '2026-12-20', { doseSeriesId: sid(2) }),
      doseSeries(2, 2, 3),
      course(3, '2026-12-22'),
    );
    expect((await run()).courses.map((c) => c.recordId)).toEqual([id(2), id(1), id(3)]);
  });

  it('[FR-079] [FR-078] a medication and a condition never mix in the status (each list holds its own fields)', async () => {
    table.push(
      rec(1, 'condition', '2024-01-01', { name: 'Chicken', conditionType: 'allergy' }),
      course(2, '2026-12-20'),
    );
    const status = await run();
    expect(Object.keys(status.conditions[0]!).sort()).toEqual([
      'conditionType',
      'name',
      'recordId',
    ]);
    expect(Object.keys(status.courses[0]!).sort()).toEqual([
      'course',
      'dosageText',
      'medication',
      'recordId',
    ]);
  });
});
