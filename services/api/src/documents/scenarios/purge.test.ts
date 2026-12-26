// Pet purge unit `documents` across modules [FR-055] [FR-118] [NFR-020] [NFR-034] (T026): a document of one pet is deleted
// with its objects and usage, a document shared with another pet is detached and kept, a deletion in progress is resumed,
// the unit is cut by its budget and resumed from its cursor, crashes at every write, and a user delete racing the purge.
// Real unit, delete flow and link counters over the in-memory world; the `partition` unit is simulated by dropping the pet
// partition (its `PDOC#`, records and links).
import { S3Client } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PetPurgeEvent, PetPurgeResult } from '../../pets/pet-purge-worker.ts';
import type { PurgeCtx } from '../../platform/partition-purge.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { deleteDocument } from '../delete.ts';
import { linkDocument } from '../links.ts';
import { purgeDocumentsUnit } from '../pet-purge-unit.ts';
import {
  PET,
  PET2,
  SUB,
  counters,
  createWorld,
  disposeWorld,
  doc,
  newRecordId,
  pdocIds,
  seedAvailable,
  seedBasics,
  seedRecord,
  setPetStatus,
  violations,
  type World,
} from './world.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);
let world: World;

beforeEach(() => {
  world = createWorld(ddb, s3);
  seedBasics(world);
});
afterEach(() => {
  disposeWorld();
  expectAllCommandsSafe(ddb);
});

const ctx = (budgetMs = 600_000): PurgeCtx => ({
  deadline: world.clock.now.getTime() + budgetMs,
  nowMs: () => world.clock.now.getTime(),
  sleep: () => Promise.resolve(),
  s3: new S3Client({}),
  deleted: 0,
});
const event = (petId = PET, cursor?: string): PetPurgeEvent => ({
  sub: SUB,
  petId,
  unit: 'documents',
  ...(cursor === undefined ? {} : { cursor }),
});
const run = (petId = PET, cursor?: string, budgetMs?: number): Promise<PetPurgeResult> =>
  purgeDocumentsUnit(ctx(budgetMs), event(petId, cursor));

/** The `partition` unit: everything under the pet partition goes. */
const dropPartition = (petId: string): void => {
  for (const row of world.table.all(undefined, `PET#${petId}`)) {
    world.table.rows.delete(`${String(row.PK)}|${String(row.SK)}`);
  }
};

const withLinks = async (docId: string, petId: string, n: number): Promise<void> => {
  for (let i = 0; i < n; i += 1) {
    const id = newRecordId();
    seedRecord(world, petId, id);
    await linkDocument({ sub: SUB, petId, recordId: id, docId });
  }
};

describe('[FR-055] [FR-118] single-pet and shared documents', () => {
  it('a document of the purged pet only is deleted with its objects and usage', async () => {
    const mine = seedAvailable(world, { petIds: [PET], sizeBytes: 700 });
    const other = seedAvailable(world, { petIds: [PET2], sizeBytes: 300 });
    await withLinks(mine, PET, 2);
    await expect(run()).resolves.toEqual({ done: true });
    expect(doc(world, mine)).toBeUndefined();
    expect(world.s3.keys(`vault/${SUB}/${mine}/`)).toEqual([]);
    expect(counters(world)).toMatchObject({ used: 300, documents: 1 });
    dropPartition(PET);
    expect(doc(world, other)).toMatchObject({ status: 'available' });
    expect(violations(world)).toEqual([]);
  });

  it('a document shared with another pet is detached and kept, with its links on the purged pet released', async () => {
    const shared = seedAvailable(world, { petIds: [PET, PET2], sizeBytes: 900 });
    await withLinks(shared, PET, 2);
    await withLinks(shared, PET2, 1);
    expect(doc(world, shared)).toMatchObject({ linkCount: 3 });
    await expect(run()).resolves.toEqual({ done: true });
    expect(doc(world, shared)).toMatchObject({ status: 'available', petIds: [PET2], linkCount: 1 });
    expect(pdocIds(world, PET)).toEqual([]);
    expect(pdocIds(world, PET2)).toEqual([shared]);
    expect(world.s3.keys(`vault/${SUB}/${shared}/`)).toHaveLength(4);
    expect(counters(world)).toMatchObject({ used: 900, documents: 1 });
    dropPartition(PET);
    expect(violations(world)).toEqual([]);
  });

  // Fix R-13: the purge also finds `deleting` documents of the pet through the owner's `DOC#` partition.
  it('a deletion started by the user and interrupted after step 1 is resumed by the purge', async () => {
    const mine = seedAvailable(world, { petIds: [PET], sizeBytes: 500 });
    await withLinks(mine, PET, 2);
    world.crashAt(2, 'before'); // the user's delete dies after marking the document deleting
    await deleteDocument({ sub: SUB, docId: mine, expectedVersion: 3 }).catch(() => undefined);
    world.resetCounts();
    expect(doc(world, mine)).toMatchObject({ status: 'deleting' });
    await expect(run()).resolves.toEqual({ done: true });
    expect(doc(world, mine)).toBeUndefined();
    expect(counters(world)).toMatchObject({ used: 0, documents: 0 });
    expect(world.s3.keys()).toEqual([]);
  });
});

describe('[NFR-020] budget and cursor', () => {
  it('twelve documents: the unit is cut by its budget, returns a cursor and finishes on the next invocations', async () => {
    for (let i = 0; i < 12; i += 1) seedAvailable(world, { petIds: [PET], sizeBytes: 100 });
    const kept = seedAvailable(world, { petIds: [PET2], sizeBytes: 50 });
    world.onCommand((c) => {
      if (c.kind !== 'Get' && c.kind !== 'Query') world.clock.advance(1000);
    });
    let result = await run(PET, undefined, 10_000);
    let rounds = 1;
    expect(result.done).toBe(false);
    while (!result.done) {
      expect(rounds).toBeLessThan(40);
      result = await run(PET, result.cursor, 10_000);
      rounds += 1;
    }
    expect(rounds).toBeGreaterThan(2);
    expect(counters(world)).toMatchObject({ used: 50, documents: 1 });
    dropPartition(PET);
    expect(doc(world, kept)).toBeDefined();
    expect(violations(world)).toEqual([]);
  });
});

describe('[NFR-034] crash at every write, then the unit runs again', () => {
  const build = async (): Promise<{ solo: string; shared: string; keep: string }> => {
    world = createWorld(ddb, s3);
    seedBasics(world);
    const solo = seedAvailable(world, { petIds: [PET], sizeBytes: 111 });
    const shared = seedAvailable(world, { petIds: [PET, PET2], sizeBytes: 222 });
    const keep = seedAvailable(world, { petIds: [PET2], sizeBytes: 333 });
    await withLinks(solo, PET, 1);
    await withLinks(shared, PET, 1);
    await withLinks(shared, PET2, 1);
    return { solo, shared, keep };
  };

  it('every point leaves the same final state', async () => {
    let points = 0;
    for (let k = 1; k < 40; k += 1) {
      for (const when of ['before', 'after'] as const) {
        const { solo, shared, keep } = await build();
        world.crashAt(k, when);
        let crashed = false;
        await run().catch(() => {
          crashed = true;
        });
        const writes = world.mutations();
        world.resetCounts();
        await expect(run()).resolves.toEqual({ done: true });
        const label = `crash ${when} write ${k}`;
        expect(doc(world, solo), label).toBeUndefined();
        expect(doc(world, shared), label).toMatchObject({ petIds: [PET2], linkCount: 1 });
        expect(doc(world, keep), label).toMatchObject({ status: 'available' });
        expect(counters(world), label).toMatchObject({ used: 222 + 333, documents: 2 });
        dropPartition(PET);
        expect(violations(world), label).toEqual([]);
        points += 1;
        if (!crashed && writes < k) {
          expect(points).toBeGreaterThan(8);
          return;
        }
      }
    }
    throw new Error('crash matrix did not terminate');
  });
});

describe('[NFR-034] a user delete racing the purge', () => {
  it.each(Array.from({ length: 12 }, (_, i) => i))(
    'interleaving %i: the usage is released once and nothing is left',
    async (seed) => {
      const mine = seedAvailable(world, { petIds: [PET], sizeBytes: 640 });
      seedAvailable(world, { petIds: [PET2], sizeBytes: 60 });
      await withLinks(mine, PET, 2);
      world.jitter(seed);
      await Promise.allSettled([
        deleteDocument({ sub: SUB, docId: mine, expectedVersion: 5 }),
        run(),
      ]);
      world.jitter(undefined);
      await run(); // the state machine retries the unit
      await deleteDocument({ sub: SUB, docId: mine }).catch(() => undefined);
      expect(doc(world, mine)).toBeUndefined();
      expect(counters(world)).toMatchObject({ used: 60, documents: 1 });
      expect(world.s3.keys(`vault/${SUB}/${mine}/`)).toEqual([]);
      setPetStatus(world, PET, 'deleting');
      dropPartition(PET);
      expect(violations(world)).toEqual([]);
    },
  );
});
