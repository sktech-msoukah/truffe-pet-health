// Tests of the series linked to a record (CL-05, CL-07, CL-14; plan D5) [FR-065] [FR-068] [FR-082] [NFR-034].
import { DynamoDBDocumentClient, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { idFromKey } from '../platform/deterministic-id.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import {
  assertBoosterInWindow,
  assertRecurrenceInWindow,
  boosterSeriesId,
  cancelUserSeries,
  createBoosterSeries,
  createRecurrenceSeries,
  describeLinkedReminders,
  linkedRowOfCreated,
  linkedSeriesIds,
  recurrenceAnchor,
  recurrenceSeriesId,
  removeManagedSeries,
} from './linked-series.ts';
import {
  KEY,
  NOW,
  PET,
  RECORD_ID,
  SERIES,
  SUB,
  makeOcc,
  makeRecord,
  makeSeries,
  seed,
  setupDb,
  type Db,
} from './test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => expectAllCommandsSafe(ddb));
let db: Db;
beforeEach(() => {
  ddb.reset();
  process.env.MAIN_TABLE_NAME = 'main';
  db = setupDb(ddb);
});

const base = { sub: SUB, petId: PET, recordId: RECORD_ID, idempotencyKey: KEY, now: NOW };

describe('deterministic ids (D5)', () => {
  it('[NFR-034] the booster and recurrence ids derive from the key with distinct suffixes', () => {
    expect(boosterSeriesId(SUB, KEY)).toBe(idFromKey(SUB, 'reminder', `${KEY}#booster`));
    expect(recurrenceSeriesId(SUB, KEY)).toBe(idFromKey(SUB, 'reminder', `${KEY}#recurrence`));
    expect(boosterSeriesId(SUB, KEY)).not.toBe(recurrenceSeriesId(SUB, KEY));
    expect(boosterSeriesId(SUB, KEY)).toBe(boosterSeriesId(SUB, KEY));
  });
});

describe('recurrenceAnchor (CL-07)', () => {
  it('[FR-068] adds the interval in the given unit with month-end clamping', () => {
    expect(recurrenceAnchor('2026-12-01', { every: 10, unit: 'days' })).toBe('2026-12-11');
    expect(recurrenceAnchor('2026-12-01', { every: 2, unit: 'weeks' })).toBe('2026-12-15');
    expect(recurrenceAnchor('2026-12-01', { every: 3, unit: 'months' })).toBe('2027-03-01');
    expect(recurrenceAnchor('2027-01-31', { every: 1, unit: 'months' })).toBe('2027-02-28');
    expect(recurrenceAnchor('2028-01-31', { every: 1, unit: 'months' })).toBe('2028-02-29');
  });

  it('[FR-068] the 004 due-date window is checked before the record is written', () => {
    expect(() =>
      assertRecurrenceInWindow('2026-12-01', { every: 1, unit: 'months' }, '2026-12-24'),
    ).not.toThrow();
    expect(() =>
      assertRecurrenceInWindow('2026-12-01', { every: 24, unit: 'months' }, '2026-12-24'),
    ).not.toThrow();
    expect(() =>
      assertRecurrenceInWindow('2026-12-01', { every: 366, unit: 'days' }, '2000-01-01'),
    ).toThrow();
    expect(() =>
      assertBoosterInWindow({ title: 'x', dueDate: '2046-01-01', leadDays: [] }, '2026-12-24'),
    ).toThrow();
  });
});

describe('creating the links', () => {
  it('[FR-065] the booster is a user-managed reminder with the record as source', async () => {
    const result = await createBoosterSeries({
      ...base,
      booster: { title: 'Rappel', dueDate: '2027-12-01', leadDays: [30, 7] },
    });
    expect(result.seriesId).toBe(boosterSeriesId(SUB, KEY));
    const item =
      ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems![1]!.Put!.Item!;
    expect(item).toMatchObject({
      kind: 'reminder',
      category: 'vaccination',
      sourceRecordId: RECORD_ID,
    });
    expect(item).not.toHaveProperty('managedBy');
    expect(linkedRowOfCreated(result)).toEqual({
      seriesId: result.seriesId,
      kind: 'reminder',
      state: 'active',
      managed: false,
      nextDueDate: '2027-12-01',
    });
  });

  it('[FR-068] the recurrence repeats from completion, never ends, and starts at date + interval', async () => {
    const result = await createRecurrenceSeries({
      ...base,
      date: '2026-12-01',
      recurrence: { every: 1, unit: 'weeks' },
      reminder: { title: 'Vermifuge', leadDays: [1] },
    });
    expect(result.seriesId).toBe(recurrenceSeriesId(SUB, KEY));
    expect(
      ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems![1]!.Put!.Item,
    ).toMatchObject({
      anchorDate: '2026-12-08',
      recurrence: { type: 'every', every: 1, unit: 'week', ends: { type: 'never' } },
      repeatFrom: 'completion',
      category: 'antiparasitic',
    });
  });
});

describe('reading the links', () => {
  it('[FR-082] lists the ids a record points to', () => {
    expect(linkedSeriesIds(makeRecord())).toEqual([]);
    expect(linkedSeriesIds({ reminderSeriesId: 'A', doseSeriesId: 'B' })).toEqual(['A', 'B']);
  });

  it('[FR-082] describes an active user series with its next due date, a managed one as managed', async () => {
    seed(db, makeSeries({ sourceRecordId: RECORD_ID }), makeOcc(1, { dueDate: '2027-01-15' }));
    const rows = await describeLinkedReminders(PET, { ...makeRecord(), reminderSeriesId: SERIES });
    expect(rows).toEqual([
      {
        seriesId: SERIES,
        kind: 'reminder',
        state: 'active',
        managed: false,
        nextDueDate: '2027-01-15',
      },
    ]);
    db.series[SERIES] = makeSeries({
      kind: 'appointment',
      managedBy: 'record',
      state: 'ended',
      currentSeq: undefined,
    });
    const ended = await describeLinkedReminders(PET, { ...makeRecord(), reminderSeriesId: SERIES });
    expect(ended).toEqual([
      { seriesId: SERIES, kind: 'appointment', state: 'ended', managed: true },
    ]);
  });

  it('[FR-065] a missing series is read as no reminder, a series of another owner is ignored', async () => {
    expect(
      await describeLinkedReminders(PET, { ...makeRecord(), reminderSeriesId: SERIES }),
    ).toEqual([]);
    seed(db, makeSeries({ ownerId: 'someone-else' }));
    expect(
      await describeLinkedReminders(PET, { ...makeRecord(), reminderSeriesId: SERIES }),
    ).toEqual([]);
  });
});

describe('removing the links (CL-14)', () => {
  it('[FR-082] cancels a series that is already cancelled without any write', async () => {
    seed(db, makeSeries({ state: 'cancelled' }));
    await cancelUserSeries({ sub: SUB, petId: PET, seriesId: SERIES, now: NOW });
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
    await cancelUserSeries({ sub: SUB, petId: PET, seriesId: 'MISSING'.padEnd(26, '0'), now: NOW });
  });

  it('[FR-071] removes a managed series through the internal delete (no version, no managed guard)', async () => {
    seed(
      db,
      makeSeries({ kind: 'dose', managedBy: 'record', sourceRecordId: RECORD_ID }),
      makeOcc(1),
    );
    expect(await removeManagedSeries({ sub: SUB, petId: PET, seriesId: SERIES })).toEqual({
      status: 'deleted',
    });
  });
});
