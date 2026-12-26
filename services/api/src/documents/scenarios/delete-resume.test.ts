// Resumable document delete [US-043] [FR-118] [NFR-020] [NFR-034] (T026): interrupted at every write (before and after its
// effect) and resumed by a retry; the 20 s budget answering 503 and resuming; two simultaneous deletes. Real delete flow,
// link clean-up and counters over the in-memory world.
import { S3Client } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  NotFoundError,
  ResourceReadOnlyError,
  ServiceUnavailableError,
} from '../../platform/errors.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { deleteDocument } from '../delete.ts';
import { linkDocument } from '../links.ts';
import {
  PET,
  PET2,
  SUB,
  counters,
  createWorld,
  disposeWorld,
  doc,
  linkPairs,
  newRecordId,
  pdocIds,
  seedAvailable,
  seedBasics,
  seedRecord,
  violations,
  type World,
} from './world.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);
let world: World;
let docId: string;
let records: { id: string; petId: string }[];

/** A document on two pets with three record links, 4 vault objects and its usage in the counters. */
async function setup(): Promise<void> {
  world = createWorld(ddb, s3);
  seedBasics(world);
  docId = seedAvailable(world, { petIds: [PET, PET2], sizeBytes: 4321 });
  records = [
    { id: newRecordId(), petId: PET },
    { id: newRecordId(), petId: PET },
    { id: newRecordId(), petId: PET2 },
  ];
  for (const r of records) {
    seedRecord(world, r.petId, r.id);
    await linkDocument({ sub: SUB, petId: r.petId, recordId: r.id, docId });
  }
  expect(violations(world)).toEqual([]);
}

beforeEach(setup);
afterEach(() => {
  disposeWorld();
  expectAllCommandsSafe(ddb);
});

const del = () =>
  deleteDocument({ sub: SUB, docId, expectedVersion: Number(doc(world, docId)?.version ?? 0) });

const expectErased = (label: string): void => {
  expect(doc(world, docId), label).toBeUndefined();
  expect(world.s3.keys(), label).toEqual([]);
  expect(counters(world), label).toMatchObject({ used: 0, documents: 0 });
  expect(pdocIds(world, PET), label).toEqual([]);
  expect(pdocIds(world, PET2), label).toEqual([]);
  expect(linkPairs(world), label).toEqual([]);
  for (const r of records) {
    expect(world.table.get(`PET#${r.petId}`, `REC#${r.id}`), label).toMatchObject({
      docLinkCount: 0,
    });
  }
  expect(violations(world), label).toEqual([]);
};

describe('[FR-118] [NFR-034] delete interrupted at each step and resumed', () => {
  it('uninterrupted: links, objects, then the item, in that order', async () => {
    const order: string[] = [];
    world.onCommand((c) => {
      if (c.kind === 'S3DeleteMany') order.push('objects');
      else if (c.kind === 'Transact') {
        const items = c.input.TransactItems as { Delete?: { Key: { SK: string } } }[];
        const sk = items[0]?.Delete?.Key.SK;
        if (sk?.startsWith('LINK#REC#') === true) order.push('link');
        else if (sk?.startsWith('DOC#') === true) order.push('item');
      }
    });
    await del();
    expect(order).toEqual(['link', 'link', 'link', 'objects', 'item']);
    expectErased('clean run');
  });

  it('a crash before or after every write, then the retried DELETE finishes the job', async () => {
    let points = 0;
    for (let k = 1; k < 30; k += 1) {
      for (const when of ['before', 'after'] as const) {
        if (k > 1 || when === 'after') await setup();
        world.crashAt(k, when);
        let crashed = false;
        await del().catch(() => {
          crashed = true;
        });
        const writes = world.mutations();
        world.resetCounts();
        const label = `crash ${when} write ${k}`;
        if (crashed) {
          if (doc(world, docId)?.status === 'deleting') {
            // no listing shows it, and it can no longer be linked
            expect(pdocIds(world, PET), label).toEqual([]);
            await expect(
              linkDocument({ sub: SUB, petId: PET, recordId: records[0]!.id, docId }),
            ).rejects.toBeInstanceOf(ResourceReadOnlyError);
          }
          await del().catch((e: unknown) => {
            expect(e, label).toBeInstanceOf(NotFoundError); // the final delete had already committed
          });
        }
        expectErased(label);
        points += 1;
        if (!crashed && writes < k) {
          expect(points).toBeGreaterThan(10);
          return;
        }
      }
    }
    throw new Error('crash matrix did not terminate');
  });
});

describe('[NFR-020] the 20 second budget', () => {
  it('answers 503 with retry-after while work remains, then the retries finish without If-Match', async () => {
    world.onCommand((c) => {
      if (c.kind !== 'Get' && c.kind !== 'Query') world.clock.advance(7000); // every write costs 7 s
    });
    const first = await del().catch((e: unknown) => e);
    expect(first).toBeInstanceOf(ServiceUnavailableError);
    expect((first as ServiceUnavailableError).details).toMatchObject({ retryAfter: 2 });
    expect(doc(world, docId)).toMatchObject({ status: 'deleting' });

    let rounds = 1;
    for (;;) {
      const out = await deleteDocument({ sub: SUB, docId }).then(
        () => 'done',
        (e: unknown) => e,
      );
      if (out === 'done') break;
      expect(out).toBeInstanceOf(ServiceUnavailableError);
      rounds += 1;
      expect(rounds).toBeLessThan(10);
    }
    expect(rounds).toBeGreaterThan(1);
    expectErased('after the budgeted retries');
  });
});

describe('[NFR-034] simultaneous deletes', () => {
  it.each(Array.from({ length: 12 }, (_, i) => i))(
    'two DELETEs (interleaving %i) release the usage once',
    async (seed) => {
      await setup();
      seedAvailable(world, { sizeBytes: 100 }); // another document keeps its own usage
      const version = Number(doc(world, docId)!.version);
      world.jitter(seed);
      const results = await Promise.allSettled([
        deleteDocument({ sub: SUB, docId, expectedVersion: version }),
        deleteDocument({ sub: SUB, docId, expectedVersion: version }),
      ]);
      for (const r of results) {
        if (r.status === 'rejected') expect((r.reason as Error).name).not.toBe('TypeError');
      }
      expect(doc(world, docId)).toBeUndefined();
      expect(counters(world)).toMatchObject({ used: 100, documents: 1 });
      expect(world.s3.keys(`vault/${SUB}/${docId}`)).toEqual([]);
    },
  );
});
