// Life of a planned appointment [US-028] [FR-075] [FR-076] [FR-077] [NFR-034] (CL-10; T002 A8): its reminders are lead
// entries only (no F1/F7 follow-ups), a past appointment is refused, "took place" and "cancelled" close the series and
// delete its pending entries, a reschedule re-plans them. Real services and sweep over one in-memory table.
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerDoseChain, resetDoseChain } from '../../notifications/sender.ts';
import { entries, sweepSlot } from '../../notifications/scenarios/harness.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import {
  cancelRec,
  completeRec,
  createRec,
  nextKey,
  patchRec,
  plannedVisit,
  recordIdOf,
  resetRecordsWorld,
  type World,
} from './world.ts';
import { getOwnedRecordItem } from '../repository.ts';
import { PET, SUB } from './world.ts';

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

const NOW = new Date('2027-02-01T10:00:00Z');
const segs = (): string[] =>
  entries(world.table, 'pending').map((e) => String(e.SK).split('#').pop()!);
const series = () => world.table.all('RSER#')[0]!;
const occ = () => world.table.all('OCC#')[0]!;
const reminders = (): number => world.table.all('NOTIF#').length;

async function plan(over: Record<string, unknown> = {}) {
  const key = nextKey();
  const res = await createRec(plannedVisit(over), NOW, key);
  return { key, id: recordIdOf(key), res };
}

describe('planning', () => {
  it('[FR-075] [FR-076] the default reminder is one day before: a single lead entry, no F1/F7 follow-up', async () => {
    await plan();
    expect(segs()).toEqual(['L001']);
    expect(series()).toMatchObject({ kind: 'appointment', state: 'active' });
  });

  it('[FR-075] leads 7 and 1 days before plus the day itself: three lead entries and still no follow-up, before or after sending', async () => {
    await plan({ reminder: { leadDays: [7, 1, 0] } });
    expect(segs().sort()).toEqual(['L000', 'L001', 'L007']);
    await sweepSlot(world, '2027-02-03T08:00'); // 7 days before, 09:00 Paris
    await sweepSlot(world, '2027-02-09T08:00', 'req-2'); // 1 day before
    await sweepSlot(world, '2027-02-10T09:00', 'req-3'); // 10:00 Paris, the appointment itself
    expect(reminders()).toBe(3);
    expect(entries(world.table).filter((e) => /#[FS]\d{3}$/.test(String(e.SK)))).toEqual([]);
    expect(segs()).toEqual([]);
  });

  it('[FR-077] [US-028] a past date-time is refused (date_in_past) and nothing is written', async () => {
    const err = await createRec(plannedVisit({ date: '2027-02-01', time: '09:00' }), NOW).catch(
      (e: unknown) => e,
    );
    expect(err).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { issues: [{ code: 'date_in_past' }] },
    });
    expect(world.table.all('REC#')).toHaveLength(0);
    const yesterday = await createRec(plannedVisit({ date: '2027-01-31' }), NOW).catch(
      (e: unknown) => e,
    );
    expect(yesterday).toMatchObject({ details: { issues: [{ code: 'date_in_past' }] } });
    expect(world.table.all('RSER#')).toHaveLength(0);
  });
});

describe('"Did this appointment take place?"', () => {
  it('[FR-077] "Yes": before the day it is refused; on the day the record becomes a visit, the series and the occurrence close, the entries go', async () => {
    const { id } = await plan({ reminder: { leadDays: [1, 0] } });
    await expect(
      completeRec(id, 1, { date: '2027-02-01', visitType: 'check_up' }, NOW),
    ).rejects.toMatchObject({ details: { reason: 'appointment_not_due' } });

    const at = new Date('2027-02-10T14:00:00Z');
    const view = await completeRec(id, 1, { date: '2027-02-10', visitType: 'check_up' }, at);
    expect(view.version).toBe(2);
    expect(await getOwnedRecordItem(SUB, PET, id)).toMatchObject({
      status: 'completed',
      completedFromAppointment: true,
    });
    expect(occ().state).toBe('done');
    expect(series().state).not.toBe('active');
    expect(segs()).toEqual([]);
    // the slots of the old reminders pass: nothing is sent
    await sweepSlot(world, '2027-02-09T08:00');
    expect(reminders()).toBe(0);
    // a second answer is refused
    await expect(
      completeRec(id, 2, { date: '2027-02-10', visitType: 'check_up' }, at),
    ).rejects.toMatchObject({ details: { reason: 'appointment_not_planned' } });
  });

  it('[FR-077] "No": the record is cancelled and stays, the series is cancelled, the entries are deleted, nothing is sent', async () => {
    const { id } = await plan({ reminder: { leadDays: [1, 0] } });
    expect(segs().sort()).toEqual(['L000', 'L001']);
    const view = await cancelRec(id, 1, new Date('2027-02-10T14:00:00Z'));
    expect(view.version).toBe(2);
    expect(await getOwnedRecordItem(SUB, PET, id)).toMatchObject({ status: 'cancelled' });
    expect(occ().state).toBe('cancelled');
    expect(series().state).toBe('cancelled');
    expect(segs()).toEqual([]);
    await sweepSlot(world, '2027-02-09T08:00');
    expect(reminders()).toBe(0);
    await expect(cancelRec(id, 2, new Date('2027-02-10T14:01:00Z'))).rejects.toMatchObject({
      details: { reason: 'appointment_not_planned' },
    });
  });

  it('[NFR-034] a stale version on complete or cancel is a 409 with the current record; nothing closes', async () => {
    const { id } = await plan();
    await patchRec(id, 1, { category: 'visit', reason: 'Vaccine booster' }, NOW);
    const err = await cancelRec(id, 1, new Date('2027-02-10T14:00:00Z')).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'VERSION_CONFLICT', details: { current: { version: 2 } } });
    expect(series().state).toBe('active');
  });
});

describe('reschedule', () => {
  it('[FR-077] a new date moves the occurrence and re-plans the lead entry; the old slot sends nothing', async () => {
    const { id } = await plan();
    expect(entries(world.table, 'pending').map((e) => e.slot)).toEqual(['2027-02-09T08:00']);
    await patchRec(id, 1, { category: 'visit', date: '2027-02-12' }, NOW);
    expect(occ()).toMatchObject({ dueDate: '2027-02-12' });
    expect(entries(world.table, 'pending').map((e) => e.slot)).toEqual(['2027-02-11T08:00']);
    await sweepSlot(world, '2027-02-09T08:00');
    expect(reminders()).toBe(0);
    await sweepSlot(world, '2027-02-11T08:00', 'req-2');
    expect(reminders()).toBe(1);
  });
});
