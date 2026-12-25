// Concurrent edits of a course [US-027] [FR-071] [FR-213] [NFR-034] (CL-08, CL-09, CL-15; T002 A5): two PATCHes with the
// same version (one 409 with the current record), a PATCH racing the stop, and a course edit whose transaction commits
// right after a chain step (the series condition never uses the series version, so the edit is not lost; the stale
// parts are healed by the re-seed). Real services over one in-memory table.
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerDoseChain, resetDoseChain } from '../../notifications/sender.ts';
import { sweepSlot } from '../../notifications/scenarios/harness.ts';
import { ConflictError } from '../../platform/errors.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import {
  PET,
  SUB,
  beforeNextTransact,
  createRec,
  doseNotifications,
  doseView,
  medication,
  nextKey,
  patchRec,
  recordIdOf,
  resetRecordsWorld,
  seriesOf,
  stopRec,
  type World,
} from './world.ts';
import { getOwnedRecordItem } from '../repository.ts';

vi.mock('../../notifications/unsubscribe-token.ts', () => ({
  signUnsubscribeToken: () => Promise.resolve('tok'),
}));

const ddb = mockClient(DynamoDBDocumentClient);
let world: World;
let id: string;
beforeEach(async () => {
  world = resetRecordsWorld(ddb, { timeZone: 'Europe/Paris', sendTime: '09:00' });
  registerDoseChain();
  const key = nextKey();
  await createRec(
    medication({ end: { type: 'days', count: 10 } }),
    new Date('2027-01-09T20:00:00Z'),
    key,
  );
  id = recordIdOf(key);
});
afterEach(() => {
  resetDoseChain();
  expectAllCommandsSafe(ddb);
});

const NOW = new Date('2027-01-10T07:00:00Z');
const stored = () => getOwnedRecordItem(SUB, PET, id);

describe('two concurrent PATCHes with the same version (FR-213)', () => {
  it.each([
    ['record-only fields', { notes: 'A' }, { notes: 'B' }],
    ['fields that also change the dose series', { dosageText: 'A' }, { dosageText: 'B' }],
  ])(
    '[NFR-034] %s: one commits (version 2), the other gets 409 VERSION_CONFLICT with the current record',
    async (_n, a, b) => {
      const results = await Promise.allSettled([
        patchRec(id, 1, { category: 'medication', ...a }, NOW),
        patchRec(id, 1, { category: 'medication', ...b }, NOW),
      ]);
      const ok = results.filter((r) => r.status === 'fulfilled');
      const ko = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
      expect(ok).toHaveLength(1);
      expect(ko).toHaveLength(1);
      expect(ko[0]!.reason).toBeInstanceOf(ConflictError);
      const current = (ko[0]!.reason as ConflictError).details?.current as {
        version: number;
        recordId: string;
      };
      expect(current).toMatchObject({ version: 2, recordId: id });
      expect((await stored()).version).toBe(2);
      // the loser retries on the current version: no update is lost, none duplicated
      const retried = await patchRec(id, 2, { category: 'medication', notes: 'C' }, NOW);
      expect(retried.version).toBe(3);
    },
  );

  it('[NFR-034] the series snapshot follows the winner of the dosage edit', async () => {
    await Promise.allSettled([
      patchRec(id, 1, { category: 'medication', dosageText: 'A' }, NOW),
      patchRec(id, 1, { category: 'medication', dosageText: 'B' }, NOW),
    ]);
    expect(seriesOf(world, id).dosageText).toBe((await stored()).dosageText);
  });

  it('[FR-074] a PATCH and a stop with the same version: one conflict, the course is either stopped or edited, never half of both', async () => {
    const results = await Promise.allSettled([
      patchRec(id, 1, { category: 'medication', dosageText: 'Z' }, NOW),
      stopRec(id, 1, '2027-01-10', NOW),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rec = await stored();
    expect(rec.version).toBe(2);
    expect(seriesOf(world, id).dosageText).toBe(rec.dosageText);
    expect(Boolean(rec.stoppedOn)).toBe(doseView(world, id).state === 'ended');
  });
});

describe('a course edit racing a chain step (A5)', () => {
  it('[FR-071] [NFR-034] the edit commits right after the step: the record and the series snapshot change, the chain keeps its new current dose', async () => {
    beforeNextTransact(async () => {
      await sweepSlot(world, '2027-01-10T08:00');
    });
    await patchRec(
      id,
      1,
      { category: 'medication', dosageText: 'New dosage' },
      new Date('2027-01-10T08:03:00Z'),
    );
    expect((await stored()).dosageText).toBe('New dosage');
    expect(seriesOf(world, id).dosageText).toBe('New dosage');
    expect(doseView(world, id)).toMatchObject({ currentSeq: 2, pendingSeqs: [2] });
    expect(doseNotifications(world)).toEqual(['2027-01-10 09:00']);
  });

  it('[FR-071] [NFR-034] the end shortened to the day of the step: the chain moved past the new end, the re-seed ends the series, no dose is left pending', async () => {
    beforeNextTransact(async () => {
      await sweepSlot(world, '2027-01-10T08:00');
    });
    await patchRec(
      id,
      1,
      { category: 'medication', end: { type: 'until', date: '2027-01-10' } },
      new Date('2027-01-10T08:03:00Z'),
    );
    expect(doseView(world, id)).toMatchObject({
      state: 'ended',
      courseEnd: '2027-01-10',
      pendingSeqs: [],
      inActiveIndex: false,
    });
    // a dose 2 entry may remain until its TTL: it is skipped NOT_PENDING, never sent
    await sweepSlot(world, '2027-01-11T08:00', 'req-11');
    expect(doseNotifications(world)).toEqual(['2027-01-10 09:00']);
  });

  it('[FR-072] [NFR-034] dose emails switched on while the chain steps: the new current dose entry gets the email channel', async () => {
    beforeNextTransact(async () => {
      await sweepSlot(world, '2027-01-10T08:00');
    });
    await patchRec(
      id,
      1,
      { category: 'medication', doseEmails: true },
      new Date('2027-01-10T08:03:00Z'),
    );
    const pending = world.table.all('NE#').filter((e) => e.status === 'pending');
    expect(pending).toHaveLength(1);
    expect([...(pending[0]!.channels as Set<string>)].sort()).toEqual(['email', 'inapp']);
  });
});
