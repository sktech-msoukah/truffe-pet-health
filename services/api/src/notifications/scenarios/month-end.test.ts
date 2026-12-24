// Month-end depth suite [FR-091] [FR-101] [NFR-023]: the 31st across short months and the Feb 29 yearly series,
// through create, done and the next entry (real series, occurrences and materialise modules).
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { create, done, entries, leadEntries, resetWorld, type World } from './harness.ts';

const ddb = mockClient(DynamoDBDocumentClient);
let world: World;
beforeEach(() => {
  world = resetWorld(ddb);
});
afterEach(() => expectAllCommandsSafe(ddb));

const every = (n: number, unit: string) => ({
  type: 'every' as const,
  every: n,
  unit,
  ends: { type: 'never' as const },
});

/** The pending L000 entry: the next entry the owner will be notified with. */
const nextEntry = (w: World) => {
  const pending = leadEntries(w.table, 'L000');
  expect(pending).toHaveLength(1);
  return pending[0]!;
};

describe('the 31st across short months', () => {
  it('[FR-091] [NFR-023] repeat from due date: 31 Jan, 28 Feb, 31 Mar, 30 Apr, 31 May (clamped from the anchor, never chained)', async () => {
    const created = await create(
      { dueDate: '2027-01-31', recurrence: every(1, 'month'), repeatFrom: 'due' },
      new Date('2027-01-20T10:00:00.000Z'),
    );
    expect(nextEntry(world)).toMatchObject({ localDate: '2027-01-31' });
    const dates = ['2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31'];
    let due = '2027-01-31';
    for (const [i, next] of dates.entries()) {
      const out = await done(created.seriesId, i + 1, new Date(`${due}T12:00:00.000Z`), due);
      expect(out.replay).toBe(false);
      expect(out.result.next).toMatchObject({ dueDate: next });
      // only the next occurrence holds a pending entry, and it is on the clamped date
      expect(nextEntry(world)).toMatchObject({ localDate: next });
      expect(
        entries(world.table, 'pending').every((e) => String(e.SK).includes(`#00000${i + 2}#`)),
      ).toBe(true);
      due = next;
    }
  });

  it('[FR-091] [NFR-023] repeat from completion date: the schedule restarts from the completion (28 Feb then 28 Mar)', async () => {
    const created = await create(
      { dueDate: '2027-01-31', recurrence: every(1, 'month'), repeatFrom: 'completion' },
      new Date('2027-01-20T10:00:00.000Z'),
    );
    await done(created.seriesId, 1, new Date('2027-01-31T12:00:00.000Z'), '2027-01-31');
    expect(nextEntry(world)).toMatchObject({ localDate: '2027-02-28' });
    await done(created.seriesId, 2, new Date('2027-02-28T12:00:00.000Z'), '2027-02-28');
    expect(nextEntry(world)).toMatchObject({ localDate: '2027-03-28' });
  });

  it('[FR-091] [NFR-023] leap year: 31 Jan 2028 gives 29 Feb 2028', async () => {
    const created = await create(
      { dueDate: '2028-01-31', recurrence: every(1, 'month'), repeatFrom: 'due' },
      new Date('2028-01-20T10:00:00.000Z'),
    );
    const out = await done(created.seriesId, 1, new Date('2028-01-31T12:00:00.000Z'), '2028-01-31');
    expect(out.result.next).toMatchObject({ dueDate: '2028-02-29' });
    expect(nextEntry(world)).toMatchObject({ localDate: '2028-02-29' });
  });
});

describe('the Feb 29 yearly series', () => {
  it('[FR-091] [NFR-023] repeat from due date: 29 Feb 2028, 28 Feb 2029, 28 Feb 2030, 28 Feb 2031, 29 Feb 2032', async () => {
    const created = await create(
      { dueDate: '2028-02-29', recurrence: every(1, 'year'), repeatFrom: 'due', leadDays: [1] },
      new Date('2028-02-20T10:00:00.000Z'),
    );
    const next = ['2029-02-28', '2030-02-28', '2031-02-28', '2032-02-29'];
    let due = '2028-02-29';
    for (const [i, date] of next.entries()) {
      const out = await done(created.seriesId, i + 1, new Date(`${due}T12:00:00.000Z`), due);
      expect(out.result.next).toMatchObject({ dueDate: date });
      // lead 1: the entry is the day before the due date
      const lead1 = leadEntries(world.table, 'L001');
      expect(lead1).toHaveLength(1);
      const day = new Date(`${date}T00:00:00.000Z`);
      day.setUTCDate(day.getUTCDate() - 1);
      expect(lead1[0]).toMatchObject({ localDate: day.toISOString().slice(0, 10) });
      due = date;
    }
  });

  it('[FR-091] [NFR-023] repeat from completion date: done on 29 Feb 2028 restarts on 28 Feb 2029', async () => {
    const created = await create(
      { dueDate: '2028-02-29', recurrence: every(1, 'year'), repeatFrom: 'completion' },
      new Date('2028-02-20T10:00:00.000Z'),
    );
    const out = await done(created.seriesId, 1, new Date('2028-02-29T12:00:00.000Z'), '2028-02-29');
    expect(out.result.next).toMatchObject({ dueDate: '2029-02-28' });
    expect(nextEntry(world)).toMatchObject({ localDate: '2029-02-28' });
  });
});
