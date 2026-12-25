// Life of a dose course [US-027] [FR-070] [FR-071] [FR-072] [FR-074] [FR-213] [NFR-034] (CL-08, CL-09; T002 A5, A6; R-2):
// natural end, extending the end of an ended course (A6), a stopped course that stays stopped, a sweep outage longer than
// 24 h healed by the next course action, an edit of the channels and of the end while the chain runs. Real services over
// one in-memory table, Europe/Paris.
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerDoseChain, resetDoseChain } from '../../notifications/sender.ts';
import { entries, sweepSlot } from '../../notifications/scenarios/harness.ts';
import { doneOccurrence } from '../../reminders/occurrences.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { listCourseDoses, repairCourse } from '../courses.ts';
import {
  PET,
  SUB,
  createRec,
  doseNotifications,
  doseSeriesIdOf,
  doseView,
  medication,
  nextKey,
  patchRec,
  recordIdOf,
  resetRecordsWorld,
  stopRec,
  type World,
} from './world.ts';

vi.mock('../../notifications/unsubscribe-token.ts', () => ({
  signUnsubscribeToken: () => Promise.resolve('tok'),
}));

// A sweep run walks every 5-minute slot of its window (up to 24 h = 288 slots, each over every shard): day-long runs are slow.
vi.setConfig({ testTimeout: 60_000 });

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

/** A course of `days` days from 2027-01-10, one dose a day at 09:00 Paris (08:00Z), created the evening before. */
async function course(days: number, over: Record<string, unknown> = {}): Promise<string> {
  const key = nextKey();
  await createRec(
    medication({ end: { type: 'days', count: days }, ...over }),
    new Date('2027-01-09T20:00:00Z'),
    key,
  );
  return recordIdOf(key);
}

/** Sweeps the 08:00Z slot of each January day given. */
async function sweepDays(days: number[]): Promise<void> {
  for (const d of days)
    await sweepSlot(world, `2027-01-${String(d).padStart(2, '0')}T08:00`, `req-${d}`);
}

const dosesOf = (days: number[]): string[] =>
  days.map((d) => `2027-01-${String(d).padStart(2, '0')} 09:00`);

describe('natural end', () => {
  it('[US-027] [FR-071] a 3-day course: three reminders, then the series is ended, off the active index, with no pending dose or entry', async () => {
    const id = await course(3);
    expect(doseView(world, id)).toMatchObject({ courseEnd: '2027-01-12', currentSeq: 1 });
    await sweepDays([10, 11, 12]);
    expect(doseNotifications(world)).toEqual(dosesOf([10, 11, 12]));
    expect(doseView(world, id)).toMatchObject({
      state: 'ended',
      currentSeq: undefined,
      pendingSeqs: [],
      pendingSlots: [],
      inActiveIndex: false,
    });
    // the doses keep being listed (given or not recorded), nothing is pending
    const list = await listCourseDoses({
      sub: SUB,
      petId: PET,
      recordId: id,
      from: '2027-01-10',
      to: '2027-01-12',
      now: new Date('2027-01-12T10:00:00Z'),
    });
    expect(list.items.map((d) => d.state)).toEqual(['not_recorded', 'not_recorded', 'due']);
  });
});

describe('extending the end of an ended course (A6)', () => {
  it('[US-027] [FR-070] an `until` later than the end re-activates the ended series: the next dose is current again and is sent', async () => {
    const id = await course(3);
    await sweepDays([10, 11, 12]);
    expect(doseView(world, id).state).toBe('ended');

    await patchRec(
      id,
      1,
      { category: 'medication', end: { type: 'until', date: '2027-01-15' } },
      new Date('2027-01-12T10:00:00Z'),
    );
    expect(doseView(world, id)).toMatchObject({
      state: 'active',
      courseEnd: '2027-01-15',
      currentSeq: 4,
      pendingSeqs: [4],
      pendingSlots: ['2027-01-13T08:00'],
      inActiveIndex: true,
    });
    await sweepDays([13, 14, 15]);
    expect(doseNotifications(world)).toEqual(dosesOf([10, 11, 12, 13, 14, 15]));
    expect(doseView(world, id)).toMatchObject({ state: 'ended', pendingSlots: [] });
  });

  it('[US-027] ongoing: `end: ongoing` also re-activates an ended course', async () => {
    const id = await course(2);
    await sweepDays([10, 11]);
    await patchRec(
      id,
      1,
      { category: 'medication', end: { type: 'ongoing' } },
      new Date('2027-01-11T10:00:00Z'),
    );
    expect(doseView(world, id)).toMatchObject({
      state: 'active',
      courseEnd: undefined,
      currentSeq: 3,
      pendingSlots: ['2027-01-12T08:00'],
    });
  });

  it('[US-027] an end that is still before the next dose leaves the ended series ended', async () => {
    const id = await course(3);
    await sweepDays([10, 11, 12]);
    await patchRec(
      id,
      1,
      { category: 'medication', end: { type: 'until', date: '2027-01-12' } },
      new Date('2027-01-12T10:00:00Z'),
    );
    expect(doseView(world, id)).toMatchObject({ state: 'ended', pendingSlots: [] });
  });
});

describe('a stopped course stays stopped (A6)', () => {
  it('[FR-074] [US-027] after the stop, extending `end` is refused (out_of_range) and the series is not re-activated; free fields still change', async () => {
    const id = await course(10);
    await sweepDays([10, 11]);
    await stopRec(id, 1, '2027-01-11', new Date('2027-01-11T10:00:00Z'));
    expect(doseView(world, id)).toMatchObject({
      state: 'ended',
      courseEnd: '2027-01-11',
      pendingSlots: [],
    });

    const err = await patchRec(
      id,
      2,
      { category: 'medication', end: { type: 'until', date: '2027-01-20' } },
      new Date('2027-01-11T11:00:00Z'),
    ).catch((e: unknown) => e);
    expect(err).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { issues: [{ code: 'out_of_range' }] },
    });
    expect(doseView(world, id)).toMatchObject({
      state: 'ended',
      courseEnd: '2027-01-11',
      pendingSlots: [],
    });

    const view = await patchRec(
      id,
      2,
      { category: 'medication', notes: 'Stopped by the vet' },
      new Date('2027-01-11T11:05:00Z'),
    );
    expect(view.version).toBe(3);
    expect(doseView(world, id)).toMatchObject({ state: 'ended', pendingSlots: [] });
    await sweepDays([12]);
    expect(doseNotifications(world)).toEqual(dosesOf([10, 11]));
  });

  it('[FR-074] a second stop is refused', async () => {
    const id = await course(10);
    await stopRec(id, 1, '2027-01-10', new Date('2027-01-10T10:00:00Z'));
    await expect(
      stopRec(id, 2, '2027-01-10', new Date('2027-01-10T10:05:00Z')),
    ).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
  });
});

describe('a sweep outage longer than 24 hours (R-2)', () => {
  it('[NFR-034] [FR-071] the stale chain is healed by the next course action: the missed doses are not sent late, the next dose is current again', async () => {
    const id = await course(10);
    // the sweep ran until 23:00Z on the 9th, then nothing for three days
    await sweepSlot(world, '2027-01-09T23:00');
    await sweepSlot(world, '2027-01-13T10:00', 'req-late');
    // dose 1 (10 January) is older than the 24 h catch-up window: not sent, and the chain is still on it
    expect(doseNotifications(world)).toEqual([]);
    expect(doseView(world, id)).toMatchObject({ state: 'active', currentSeq: 1 });

    // the next course action (an edit of the notes) re-seeds the chain on the first dose after now (14 January 09:00)
    await patchRec(
      id,
      1,
      { category: 'medication', dosageText: '1 comprimé matin, avec un repas' },
      new Date('2027-01-13T10:30:00Z'),
    );
    expect(doseView(world, id)).toMatchObject({
      state: 'active',
      currentSeq: 5,
      pendingSeqs: [5],
    });
    expect(doseView(world, id).pendingSlots).toContain('2027-01-14T08:00');

    await sweepSlot(world, '2027-01-14T08:00', 'req-14');
    expect(doseNotifications(world)).toEqual(dosesOf([14]));
    expect(doseView(world, id)).toMatchObject({ currentSeq: 6, pendingSeqs: [6] });

    // the missed doses are listed as not recorded, never as given
    const list = await listCourseDoses({
      sub: SUB,
      petId: PET,
      recordId: id,
      from: '2027-01-10',
      to: '2027-01-14',
      now: new Date('2027-01-14T10:00:00Z'),
    });
    expect(list.items.map((d) => d.state)).toEqual([
      'not_recorded',
      'not_recorded',
      'not_recorded',
      'not_recorded',
      'due',
    ]);
  });

  it('[NFR-034] the repair action heals the same stale chain without any edit', async () => {
    const id = await course(10);
    await sweepSlot(world, '2027-01-09T23:00');
    await sweepSlot(world, '2027-01-13T10:00', 'req-late');
    await repairCourse({
      sub: SUB,
      petId: PET,
      recordId: id,
      now: new Date('2027-01-13T10:30:00Z'),
    });
    expect(doseView(world, id)).toMatchObject({ currentSeq: 5 });
    await sweepSlot(world, '2027-01-14T08:00', 'req-14');
    expect(doseNotifications(world)).toEqual(dosesOf([14]));
  });

  it('[NFR-034] "Given" on the stale current dose closes it and moves the chain to the first dose after now', async () => {
    const id = await course(10);
    await sweepSlot(world, '2027-01-09T23:00');
    await sweepSlot(world, '2027-01-13T10:00', 'req-late');
    await doneOccurrence({
      sub: SUB,
      ref: { petId: PET, seriesId: doseSeriesIdOf(id), seq: 1 },
      idempotencyKey: 'given-after-outage-0001',
      now: new Date('2027-01-13T10:30:00Z'),
    });
    expect(doseView(world, id)).toMatchObject({ currentSeq: 5, pendingSeqs: [5] });
  });

  // CL-09: a dose mark re-seeds a chain whose current dose lies before now, so the missed doses can be marked.
  it('[NFR-034] [CL-09] "Given" on a missed dose after a stale current dose re-seeds the chain first, then records the dose', async () => {
    const id = await course(10);
    await sweepSlot(world, '2027-01-09T23:00');
    await sweepSlot(world, '2027-01-13T10:00', 'req-late');
    const out = await doneOccurrence({
      sub: SUB,
      ref: { petId: PET, seriesId: doseSeriesIdOf(id), seq: 2 },
      idempotencyKey: 'given-after-outage-0002',
      now: new Date('2027-01-13T10:30:00Z'),
    });
    expect(out.replay).toBe(false);
    expect(doseView(world, id)).toMatchObject({ currentSeq: 5, pendingSeqs: [5] });
  });

  it('[NFR-034] [CL-09] a later day dose stays dose_in_future and the chain is left alone while the current dose is still ahead', async () => {
    const id = await course(10);
    await sweepSlot(world, '2027-01-09T23:00');
    await expect(
      doneOccurrence({
        sub: SUB,
        ref: { petId: PET, seriesId: doseSeriesIdOf(id), seq: 2 },
        idempotencyKey: 'given-too-early-0002',
        now: new Date('2027-01-10T07:00:00Z'),
      }),
    ).rejects.toMatchObject({
      details: { reason: 'dose_in_future' },
    });
    expect(doseView(world, id)).toMatchObject({ currentSeq: 1 });
  });

  it('[NFR-034] a notes-only edit of the course re-seeds the stale chain (CL-09, R-2)', async () => {
    const id = await course(10);
    await sweepSlot(world, '2027-01-09T23:00');
    await sweepSlot(world, '2027-01-13T10:00', 'req-late');
    await patchRec(
      id,
      1,
      { category: 'medication', notes: 'back on' },
      new Date('2027-01-13T10:30:00Z'),
    );
    expect(doseView(world, id)).toMatchObject({ currentSeq: 5 });
  });
});

describe('edits while the chain runs', () => {
  it('[FR-072] [FR-213] switching the dose emails on rewrites the current entry with the new channels; the chain keeps going', async () => {
    const id = await course(5);
    await sweepDays([10]);
    expect([...(entries(world.table, 'pending')[0]!.channels as Set<string>)]).toEqual(['inapp']);
    await patchRec(
      id,
      1,
      { category: 'medication', doseEmails: true },
      new Date('2027-01-10T12:00:00Z'),
    );
    expect([...(entries(world.table, 'pending')[0]!.channels as Set<string>)].sort()).toEqual([
      'email',
      'inapp',
    ]);
    await sweepDays([11]);
    expect(world.deliver).toHaveBeenCalledTimes(1);
    expect(doseView(world, id)).toMatchObject({ currentSeq: 3 });
  });

  it('[FR-213] shortening the end to before the current dose ends the series and deletes the dose and its entry', async () => {
    const id = await course(10);
    await sweepDays([10]);
    await patchRec(
      id,
      1,
      { category: 'medication', end: { type: 'until', date: '2027-01-10' } },
      new Date('2027-01-10T12:00:00Z'),
    ).catch((e: unknown) => e);
    // today is the 10th: an end on today is the last dose day; the 11th dose goes away
    expect(doseView(world, id)).toMatchObject({
      state: 'ended',
      pendingSeqs: [],
      pendingSlots: [],
    });
  });
});
