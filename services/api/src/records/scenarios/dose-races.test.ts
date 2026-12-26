// Dose chain steps racing the user [US-027] [FR-071] [FR-072] [FR-074] [NFR-034] (CL-09; T002 A4, A7). The real sweep,
// sender, chain step, `doneOccurrence` / `skipOccurrence` (004 routes, dose branch), `stopCourse` over one in-memory
// table. Races are injected between a read and the commit that follows it (`beforeNextTransact`).
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerDoseChain, resetDoseChain } from '../../notifications/sender.ts';
import { sweepSlot } from '../../notifications/scenarios/harness.ts';
import { ConflictError, ResourceReadOnlyError } from '../../platform/errors.ts';
import { doneOccurrence, skipOccurrence } from '../../reminders/occurrences.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import {
  PET,
  SUB,
  beforeNextTransact,
  createRec,
  doseNotifications,
  doseSeriesIdOf,
  doseView,
  medication,
  nextKey,
  occurrences,
  recordIdOf,
  resetRecordsWorld,
  stopRec,
  type World,
} from './world.ts';

vi.mock('../../notifications/unsubscribe-token.ts', () => ({
  signUnsubscribeToken: () => Promise.resolve('tok'),
}));

const ddb = mockClient(DynamoDBDocumentClient);
let world: World;
let id: string;
let seriesId: string;

// 09:00 and 21:00 Paris (CET, UTC+1) on 10 and 11 January 2027: seq 1..4 at 08:00Z, 20:00Z, 08:00Z, 20:00Z.
beforeEach(async () => {
  world = resetRecordsWorld(ddb, { timeZone: 'Europe/Paris', sendTime: '09:00' });
  registerDoseChain();
  const key = nextKey();
  await createRec(
    medication({
      schedule: { kind: 'times', times: ['09:00', '21:00'] },
      start: '2027-01-10',
      end: { type: 'until', date: '2027-01-11' },
    }),
    new Date('2027-01-09T20:00:00Z'),
    key,
  );
  id = recordIdOf(key);
  seriesId = doseSeriesIdOf(id);
});
afterEach(() => {
  resetDoseChain();
  expectAllCommandsSafe(ddb);
});

const ref = (seq: number) => ({ petId: PET, seriesId, seq });
let keyN = 0;
const given = (seq: number, at: string, key = `given-key-${String(++keyN).padStart(8, '0')}`) =>
  doneOccurrence({ sub: SUB, ref: ref(seq), idempotencyKey: key, now: new Date(at) });
const stored = (seq: number) => occurrences(world, seriesId).find((o) => Number(o.seq) === seq);

describe('the chain step first, then the user', () => {
  it('[FR-071] [US-027] "Given" on a dose the chain already left is recorded as a past dose; the chain and the next entry do not move (A4)', async () => {
    await sweepSlot(world, '2027-01-10T08:00');
    expect(doseView(world, id)).toMatchObject({
      currentSeq: 2,
      pendingSlots: ['2027-01-10T20:00'],
    });

    const out = await given(1, '2027-01-10T08:10:00Z');
    expect(out.replay).toBe(false);
    expect(stored(1)).toMatchObject({ state: 'done', completedOn: '2027-01-10' });
    expect(doseView(world, id)).toMatchObject({
      currentSeq: 2,
      pendingSeqs: [2],
      pendingSlots: ['2027-01-10T20:00'],
    });
    expect(doseNotifications(world)).toEqual(['2027-01-10 09:00']);
  });
});

describe('the user first, then the chain step', () => {
  it('[FR-071] [US-027] "Given" on the current dose before its slot: the chain moves on, its entry goes, nothing is sent for it (A4)', async () => {
    await given(1, '2027-01-10T07:30:00Z');
    expect(stored(1)).toMatchObject({ state: 'done' });
    expect(doseView(world, id)).toMatchObject({
      currentSeq: 2,
      pendingSeqs: [2],
      pendingSlots: ['2027-01-10T20:00'],
    });

    await sweepSlot(world, '2027-01-10T08:00');
    expect(doseNotifications(world)).toEqual([]);
    await sweepSlot(world, '2027-01-10T20:00', 'req-2');
    expect(doseNotifications(world)).toEqual(['2027-01-10 21:00']);
  });

  it('[FR-071] "Skipped" on the current dose behaves like "Given": the chain moves, no reminder is sent for it', async () => {
    await skipOccurrence({
      sub: SUB,
      ref: ref(1),
      expectedVersion: Number(stored(1)!.version),
      now: new Date('2027-01-10T07:30:00Z'),
    });
    expect(stored(1)).toMatchObject({ state: 'skipped' });
    await sweepSlot(world, '2027-01-10T08:00');
    expect(doseNotifications(world)).toEqual([]);
    expect(doseView(world, id)).toMatchObject({ currentSeq: 2 });
  });
});

describe('a chain step racing "Given" (the commits interleave, A7)', () => {
  it("[US-027] [NFR-034] the sweep commits between the user's read and write: one re-read, the dose is recorded as a past one, 200, no duplicate reminder", async () => {
    beforeNextTransact(async () => {
      await sweepSlot(world, '2027-01-10T08:00');
    });
    const out = await given(1, '2027-01-10T08:05:00Z');
    expect(out.replay).toBe(false);
    expect(stored(1)).toMatchObject({ state: 'done' });
    expect(doseView(world, id)).toMatchObject({
      currentSeq: 2,
      pendingSeqs: [2],
      pendingSlots: ['2027-01-10T20:00'],
    });
    expect(doseNotifications(world)).toEqual(['2027-01-10 09:00']);
  });

  it('[US-027] [NFR-034] a second loss answers 409 VERSION_CONFLICT with the dose another device recorded', async () => {
    beforeNextTransact(async () => {
      await sweepSlot(world, '2027-01-10T08:00');
      // the retry (a past dose) loses to another device that records the same dose first
      beforeNextTransact(async () => {
        await given(1, '2027-01-10T08:06:00Z', 'device-b-key-00000001');
      });
    });
    const err = await given(1, '2027-01-10T08:05:00Z', 'device-a-key-00000001').catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ConflictError);
    expect(err).toMatchObject({ code: 'VERSION_CONFLICT' });
    expect(stored(1)).toMatchObject({ state: 'done' });
    expect(doseView(world, id)).toMatchObject({ currentSeq: 2 });
  });
});

describe('two devices marking the same dose', () => {
  it('[NFR-034] the same Idempotency-Key twice: the second answer is a replay, one dose recorded', async () => {
    const first = await given(1, '2027-01-10T07:30:00Z', 'same-key-0000000001');
    const second = await given(1, '2027-01-10T07:31:00Z', 'same-key-0000000001');
    expect(first.replay).toBe(false);
    expect(second.replay).toBe(true);
    expect(occurrences(world, seriesId).filter((o) => o.state === 'done')).toHaveLength(1);
    expect(doseView(world, id)).toMatchObject({ currentSeq: 2 });
  });

  it('[NFR-034] the same key sent at the same time from two devices: both answer, exactly one is the original', async () => {
    const [a, b] = await Promise.all([
      given(1, '2027-01-10T07:30:00Z', 'same-key-0000000002'),
      given(1, '2027-01-10T07:30:01Z', 'same-key-0000000002'),
    ]);
    expect([a.replay, b.replay].filter((r) => !r)).toHaveLength(1);
    expect(occurrences(world, seriesId).filter((o) => o.state === 'done')).toHaveLength(1);
    expect(doseView(world, id)).toMatchObject({ currentSeq: 2, pendingSeqs: [2] });
  });

  it('[NFR-034] another key on a dose that is done: 409 VERSION_CONFLICT, nothing changes', async () => {
    await given(1, '2027-01-10T07:30:00Z', 'device-a-key-00000002');
    const before = structuredClone(stored(1));
    await expect(given(1, '2027-01-10T07:31:00Z', 'device-b-key-00000002')).rejects.toBeInstanceOf(
      ConflictError,
    );
    expect(stored(1)).toEqual(before);
  });

  it('[NFR-034] "Skipped" after "Given" on the same dose: 409 occurrence_closed', async () => {
    await given(1, '2027-01-10T07:30:00Z');
    const err = await skipOccurrence({
      sub: SUB,
      ref: ref(1),
      expectedVersion: Number(stored(1)!.version),
      now: new Date('2027-01-10T07:31:00Z'),
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ResourceReadOnlyError);
    expect(err).toMatchObject({ details: { reason: 'occurrence_closed' } });
  });
});

describe('dose guards against the chain', () => {
  it('[FR-071] a dose of a later day: dose_in_future; a later dose of today: dose_not_current; none is written', async () => {
    const future = await given(3, '2027-01-10T07:30:00Z').catch((e: unknown) => e);
    expect(future).toMatchObject({ details: { reason: 'dose_in_future' } });
    const later = await given(2, '2027-01-10T07:30:00Z').catch((e: unknown) => e);
    expect(later).toMatchObject({ details: { reason: 'dose_not_current' } });
    expect(occurrences(world, seriesId).filter((o) => o.state !== 'pending')).toHaveLength(0);
    expect(doseView(world, id)).toMatchObject({ currentSeq: 1 });
  });
});

describe('stop against a recorded dose (FR-074)', () => {
  it('[FR-074] [US-027] a stop dated before a recorded later dose is refused (stop_before_recorded_dose); the course is untouched', async () => {
    await sweepSlot(world, '2027-01-10T08:00');
    await sweepSlot(world, '2027-01-10T20:00', 'req-2');
    // 11 January: dose 3 (09:00) is current, the user records it
    await given(3, '2027-01-11T07:30:00Z');
    const version = 1;
    const err = await stopRec(id, version, '2027-01-10', new Date('2027-01-11T08:00:00Z')).catch(
      (e: unknown) => e,
    );
    expect(err).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { issues: [{ code: 'stop_before_recorded_dose' }] },
    });
    expect(doseView(world, id)).toMatchObject({ state: 'active', currentSeq: 4 });
  });

  it('[FR-074] a stop on the last day taken: the dose of the next day and its entry are deleted, the chain ends, nothing is sent after', async () => {
    await sweepSlot(world, '2027-01-10T08:00');
    await sweepSlot(world, '2027-01-10T20:00', 'req-2');
    expect(doseView(world, id)).toMatchObject({
      currentSeq: 3,
      pendingSlots: ['2027-01-11T08:00'],
    });
    const view = await stopRec(id, 1, '2027-01-10', new Date('2027-01-10T21:00:00Z'));
    expect(view.version).toBe(2);
    expect(doseView(world, id)).toMatchObject({
      state: 'ended',
      currentSeq: undefined,
      pendingSeqs: [],
      pendingSlots: [],
      inActiveIndex: false,
    });
    await sweepSlot(world, '2027-01-11T08:00', 'req-3');
    expect(doseNotifications(world)).toEqual(['2027-01-10 09:00', '2027-01-10 21:00']);
  });
});

describe('a chain step racing a stop (M-1, A7)', () => {
  it('[FR-074] [NFR-034] the 21:00 chain step commits between the stop read and write: the stop re-reads once, deletes the new current dose, nothing is sent after the stop date', async () => {
    await sweepSlot(world, '2027-01-10T08:00');
    expect(doseView(world, id)).toMatchObject({ currentSeq: 2 });
    beforeNextTransact(async () => {
      await sweepSlot(world, '2027-01-10T20:00', 'req-2');
    });
    const view = await stopRec(id, 1, '2027-01-10', new Date('2027-01-10T19:30:00Z'));
    expect(view.version).toBe(2);
    expect(doseView(world, id)).toMatchObject({
      state: 'ended',
      pendingSeqs: [],
      pendingSlots: [],
      inActiveIndex: false,
    });
    await sweepSlot(world, '2027-01-11T08:00', 'req-3');
    expect(doseNotifications(world)).toEqual(['2027-01-10 09:00', '2027-01-10 21:00']);
  });
});

describe('"Skipped" with a stale If-Match on a dose that is no longer stored (M-4, A7)', () => {
  it('[FR-071] [NFR-034] the chain left the dose (back to projected, version 0): the skip is re-dispatched and recorded, not 409', async () => {
    const staleVersion = Number(stored(1)!.version);
    await sweepSlot(world, '2027-01-10T08:00');
    expect(stored(1)).toBeUndefined();
    await skipOccurrence({
      sub: SUB,
      ref: ref(1),
      expectedVersion: staleVersion,
      now: new Date('2027-01-10T08:10:00Z'),
    });
    expect(stored(1)).toMatchObject({ state: 'skipped' });
    expect(doseView(world, id)).toMatchObject({ currentSeq: 2 });
  });
});
