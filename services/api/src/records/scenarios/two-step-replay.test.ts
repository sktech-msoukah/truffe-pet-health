// Two-step create healed by replay [US-027] [US-028] [FR-071] [FR-077] [NFR-034] (CL-08, CL-10; plan D5; R-14): the record
// is committed first, its linked series after. A crash between the two steps leaves a record without series; the client's
// retry (same Idempotency-Key) answers the stored record with `replay: true` and completes the missing step; the repair
// action heals it without the key. Ids derive from the key, so retries never duplicate. Real services, one table.
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerDoseChain, resetDoseChain } from '../../notifications/sender.ts';
import { sweepSlot } from '../../notifications/scenarios/harness.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { listCourseDoses, repairCourse } from '../courses.ts';
import {
  PET,
  SUB,
  beforeNextTransact,
  createRec,
  doseNotifications,
  doseView,
  medication,
  nextKey,
  plannedVisit,
  recordIdOf,
  resetRecordsWorld,
  type World,
} from './world.ts';

vi.mock('../../notifications/unsubscribe-token.ts', () => ({
  signUnsubscribeToken: () => Promise.resolve('tok'),
}));

const ddb = mockClient(DynamoDBDocumentClient);
let world: World;
beforeEach(() => {
  world = resetRecordsWorld(ddb, { timeZone: 'Europe/Paris', sendTime: '09:00' });
  registerDoseChain();
});
afterEach(() => {
  resetDoseChain();
  expectAllCommandsSafe(ddb);
});

const NOW = new Date('2027-01-09T20:00:00Z');
const records = () => world.table.all('REC#');
const seriesRows = () => world.table.all('RSER#');
const occRows = () => world.table.all('OCC#');
const entryRows = () => world.table.all('NE#');
const crash = (): Promise<never> => Promise.reject(new Error('lambda crashed'));

/** Lets the first transaction (the record) through and crashes the second (the series). */
const crashAfterRecordStep = (): void => {
  beforeNextTransact(() => Promise.resolve());
  beforeNextTransact(crash);
};

describe('course: crash between the record and the dose series', () => {
  it('[NFR-034] [US-027] the record is stored, no series, no dose, no entry; the retry with the same key heals it (replay)', async () => {
    const key = nextKey();
    crashAfterRecordStep();
    await expect(createRec(medication(), NOW, key)).rejects.toThrow('lambda crashed');
    expect(records()).toHaveLength(1);
    expect([seriesRows().length, occRows().length, entryRows().length]).toEqual([0, 0, 0]);

    // meanwhile the doses are still listed, projected from the schedule
    const list = await listCourseDoses({
      sub: SUB,
      petId: PET,
      recordId: recordIdOf(key),
      from: '2027-01-10',
      to: '2027-01-12',
      now: NOW,
    });
    expect(list.items.map((d) => d.projected)).toEqual([true, true, true]);

    const retry = await createRec(medication(), NOW, key);
    expect(retry.replay).toBe(true);
    expect(retry.record.recordId).toBe(recordIdOf(key));
    expect(records()).toHaveLength(1);
    expect(seriesRows()).toHaveLength(1);
    expect(doseView(world, recordIdOf(key))).toMatchObject({
      state: 'active',
      currentSeq: 1,
      pendingSeqs: [1],
      pendingSlots: ['2027-01-10T08:00'],
    });
    await sweepSlot(world, '2027-01-10T08:00');
    expect(doseNotifications(world)).toEqual(['2027-01-10 09:00']);
  });

  it('[NFR-034] a crash after the series commit but before its entry: the retry writes the entry, once', async () => {
    const key = nextKey();
    world.table.failNext = (kind, input) => {
      if (
        kind !== 'Put' ||
        !String((input as { Item?: { SK?: string } }).Item?.SK).startsWith('NE#')
      )
        return undefined;
      world.table.failNext = undefined;
      return new Error('lambda crashed');
    };
    await expect(createRec(medication(), NOW, key)).rejects.toThrow('lambda crashed');
    expect(seriesRows()).toHaveLength(1);
    expect(entryRows()).toHaveLength(0);
    const retry = await createRec(medication(), NOW, key);
    expect(retry.replay).toBe(true);
    expect(entryRows()).toHaveLength(1);
    expect(occRows()).toHaveLength(1);
  });

  it('[NFR-034] the repair action heals the same crash without the Idempotency-Key', async () => {
    const key = nextKey();
    crashAfterRecordStep();
    await expect(createRec(medication(), NOW, key)).rejects.toThrow('lambda crashed');
    const view = await repairCourse({ sub: SUB, petId: PET, recordId: recordIdOf(key), now: NOW });
    expect(view.recordId).toBe(recordIdOf(key));
    expect(seriesRows()).toHaveLength(1);
    expect(doseView(world, recordIdOf(key))).toMatchObject({ currentSeq: 1, pendingSeqs: [1] });
    // the client's late retry is now a plain replay: nothing is duplicated
    const retry = await createRec(medication(), NOW, key);
    expect(retry.replay).toBe(true);
    expect([records().length, seriesRows().length, occRows().length, entryRows().length]).toEqual([
      1, 1, 1, 1,
    ]);
  });

  it('[NFR-034] the same key three times, one after the other: one record, one series, one dose, one entry', async () => {
    const key = nextKey();
    const first = await createRec(medication(), NOW, key);
    const second = await createRec(medication(), NOW, key);
    const third = await createRec(medication(), NOW, key);
    expect([first.replay, second.replay, third.replay]).toEqual([false, true, true]);
    expect([records().length, seriesRows().length, occRows().length, entryRows().length]).toEqual([
      1, 1, 1, 1,
    ]);
  });

  it('[NFR-034] the same key sent at the same time twice: one record and one series', async () => {
    const key = nextKey();
    const [a, b] = await Promise.all([
      createRec(medication(), NOW, key),
      createRec(medication(), NOW, key),
    ]);
    expect(a.record.recordId).toBe(b.record.recordId);
    expect([records().length, seriesRows().length, occRows().length, entryRows().length]).toEqual([
      1, 1, 1, 1,
    ]);
  });
});

describe('planned appointment: crash between the record and the appointment series', () => {
  it('[NFR-034] [US-028] the retry creates the series and its entries, once', async () => {
    const key = nextKey();
    crashAfterRecordStep();
    await expect(createRec(plannedVisit(), NOW, key)).rejects.toThrow('lambda crashed');
    expect(records()).toHaveLength(1);
    expect(seriesRows()).toHaveLength(0);

    const retry = await createRec(plannedVisit(), NOW, key);
    expect(retry.replay).toBe(true);
    expect([records().length, seriesRows().length, occRows().length]).toEqual([1, 1, 1]);
    const again = await createRec(plannedVisit(), NOW, key);
    expect(again.replay).toBe(true);
    expect([records().length, seriesRows().length, occRows().length]).toEqual([1, 1, 1]);
    expect(entryRows().length).toBeGreaterThan(0);
  });
});
