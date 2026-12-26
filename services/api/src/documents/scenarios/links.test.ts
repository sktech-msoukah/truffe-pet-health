// Record-document links across the documents and records modules [US-043] [FR-117] [FR-118] [NFR-034] (T026): double PUT,
// PUT racing DELETE (seeded interleavings), the 20-link limits and their races, a link added while the record is deleted,
// and the record delete (links removed, document kept) with a crash at every write.
import { S3Client } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LimitReachedError, NotFoundError, ResourceReadOnlyError } from '../../platform/errors.ts';
import { deleteRecord } from '../../records/delete.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { linkDocument, unlinkDocument } from '../links.ts';
import {
  PET,
  PET2,
  SUB,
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

beforeEach(() => {
  world = createWorld(ddb, s3);
  seedBasics(world);
});
afterEach(() => {
  disposeWorld();
  expectAllCommandsSafe(ddb);
});

const link = (recordId: string, docId: string, petId = PET) =>
  linkDocument({ sub: SUB, petId, recordId, docId });
const unlink = (recordId: string, docId: string, petId = PET) =>
  unlinkDocument({ sub: SUB, petId, recordId, docId });
const rec = (petId = PET): string => {
  const id = newRecordId();
  seedRecord(world, petId, id);
  return id;
};
const recordRow = (recordId: string, petId = PET) =>
  world.table.get(`PET#${petId}`, `REC#${recordId}`);

describe('[FR-117] double PUT', () => {
  it('[FR-117] a second PUT is an idempotent replay: one pair, counters at 1, same linkedAt', async () => {
    const docId = seedAvailable(world);
    const recordId = rec();
    const first = await link(recordId, docId);
    world.clock.advance(5000);
    const second = await link(recordId, docId);
    expect(second.linkedAt).toBe(first.linkedAt);
    expect(linkPairs(world)).toHaveLength(2);
    expect(recordRow(recordId)).toMatchObject({ docLinkCount: 1 });
    expect(doc(world, docId)).toMatchObject({ linkCount: 1 });
    expect(violations(world)).toEqual([]);
  });

  it.each(Array.from({ length: 12 }, (_, i) => i))(
    '[NFR-034] two simultaneous PUTs (interleaving %i) count the link once',
    async (seed) => {
      const docId = seedAvailable(world);
      const recordId = rec();
      world.jitter(seed);
      const [a, b] = await Promise.all([link(recordId, docId), link(recordId, docId)]);
      expect(a.recordId).toBe(b.recordId);
      expect(recordRow(recordId)).toMatchObject({ docLinkCount: 1 });
      expect(doc(world, docId)).toMatchObject({ linkCount: 1 });
      expect(violations(world)).toEqual([]);
    },
  );
});

describe('[FR-117] PUT racing DELETE', () => {
  it.each(Array.from({ length: 24 }, (_, i) => i))(
    '[NFR-034] unlink and link of the same pair (interleaving %i) leave counters equal to the pairs',
    async (seed) => {
      const docId = seedAvailable(world);
      const recordId = rec();
      if (seed % 2 === 0) await link(recordId, docId); // linked before, or not
      world.jitter(seed);
      await Promise.all([unlink(recordId, docId), link(recordId, docId)]);
      const pairs = linkPairs(world).length;
      expect([0, 2]).toContain(pairs);
      expect(Number(recordRow(recordId)!.docLinkCount ?? 0)).toBe(pairs / 2);
      expect(Number(doc(world, docId)!.linkCount ?? 0)).toBe(pairs / 2);
      expect(violations(world)).toEqual([]);
    },
  );

  it.each(Array.from({ length: 12 }, (_, i) => i))(
    '[NFR-034] two simultaneous DELETEs (interleaving %i) decrement once',
    async (seed) => {
      const docId = seedAvailable(world);
      const keep = rec();
      const recordId = rec();
      await link(keep, docId);
      await link(recordId, docId);
      world.jitter(seed);
      await Promise.all([unlink(recordId, docId), unlink(recordId, docId)]);
      expect(recordRow(recordId)).toMatchObject({ docLinkCount: 0 });
      expect(doc(world, docId)).toMatchObject({ linkCount: 1 });
      expect(violations(world)).toEqual([]);
    },
  );
});

describe('[FR-117] the 20-link limits', () => {
  it('[FR-117] the 21st record of a document is refused links_per_document and nothing changes', async () => {
    const docId = seedAvailable(world);
    for (let i = 0; i < 20; i += 1) await link(rec(), docId);
    const extra = rec();
    const error = await link(extra, docId).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LimitReachedError);
    expect((error as LimitReachedError).details).toMatchObject({ limit: 'links_per_document' });
    expect(doc(world, docId)).toMatchObject({ linkCount: 20 });
    expect(recordRow(extra)!.docLinkCount).toBeUndefined();
    expect(violations(world)).toEqual([]);
  });

  it('[FR-117] the 21st document of a record is refused links_per_record', async () => {
    const recordId = rec();
    for (let i = 0; i < 20; i += 1) await link(recordId, seedAvailable(world));
    const extra = seedAvailable(world);
    const error = await link(recordId, extra).catch((e: unknown) => e);
    expect((error as LimitReachedError).details).toMatchObject({ limit: 'links_per_record' });
    expect(recordRow(recordId)).toMatchObject({ docLinkCount: 20 });
    expect(doc(world, extra)).toMatchObject({ linkCount: 0 });
  });

  it.each([0, 1, 2, 3, 4, 5])(
    '[NFR-034] two links racing for the 20th slot (interleaving %i): exactly one wins',
    async (seed) => {
      const docId = seedAvailable(world);
      for (let i = 0; i < 19; i += 1) await link(rec(), docId);
      const a = rec();
      const b = rec();
      world.jitter(seed);
      const results = await Promise.allSettled([link(a, docId), link(b, docId)]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const lost = results.find((r) => r.status === 'rejected')!;
      expect(lost.reason).toBeInstanceOf(LimitReachedError);
      expect(doc(world, docId)).toMatchObject({ linkCount: 20 });
      expect(violations(world)).toEqual([]);
    },
  );

  it('[FR-117] linking on another pet adds that pet to the document and its pet list', async () => {
    const docId = seedAvailable(world, { petIds: [PET] });
    const recordId = rec(PET2);
    await link(recordId, docId, PET2);
    expect(doc(world, docId)).toMatchObject({ petIds: [PET, PET2], linkCount: 1 });
    expect(pdocIds(world, PET2)).toEqual([docId]);
    expect(violations(world)).toEqual([]);
  });

  it('[FR-118] a document being deleted cannot be linked', async () => {
    const docId = seedAvailable(world);
    world.table.put({ ...doc(world, docId)!, status: 'deleting', deleteStep: 'links' });
    await expect(link(rec(), docId)).rejects.toBeInstanceOf(ResourceReadOnlyError);
  });
});

describe('[FR-117] [FR-118] record delete removes links and keeps the documents', () => {
  const del = (recordId: string) =>
    deleteRecord({ sub: SUB, petId: PET, recordId, expectedVersion: 1, now: world.clock.now });

  it('[FR-117] the links go, both documents stay available with their counters released', async () => {
    const d1 = seedAvailable(world);
    const d2 = seedAvailable(world);
    const other = rec();
    const recordId = rec();
    await link(recordId, d1);
    await link(recordId, d2);
    await link(other, d1);
    await expect(del(recordId)).resolves.toEqual({ status: 'deleted' });
    expect(recordRow(recordId)).toBeUndefined();
    expect(doc(world, d1)).toMatchObject({ status: 'available', linkCount: 1 });
    expect(doc(world, d2)).toMatchObject({ status: 'available', linkCount: 0 });
    expect(world.s3.keys()).toHaveLength(8); // 2 documents x (original, thumb, 2 pages)
    expect(violations(world)).toEqual([]);
  });

  it('[NFR-034] a link written between the unlink step and the final delete is cleaned by the re-run', async () => {
    const d1 = seedAvailable(world);
    const recordId = rec();
    const late = seedAvailable(world);
    await link(recordId, d1);
    world.before(
      (c) => c.kind === 'Delete' && String((c.input.Key as { SK: string }).SK).startsWith('REC#'),
      () => link(recordId, late),
    );
    await expect(del(recordId)).resolves.toEqual({ status: 'deleted' });
    expect(linkPairs(world)).toHaveLength(0);
    expect(doc(world, late)).toMatchObject({ status: 'available', linkCount: 0 });
    expect(violations(world)).toEqual([]);
  });

  it('[NFR-034] a crash before or after any write, then the retried DELETE: record gone, no orphan link', async () => {
    let points = 0;
    for (let k = 1; k < 20; k += 1) {
      for (const when of ['before', 'after'] as const) {
        world = createWorld(ddb, s3);
        seedBasics(world);
        const d1 = seedAvailable(world);
        const d2 = seedAvailable(world);
        const recordId = rec();
        await link(recordId, d1);
        await link(recordId, d2);
        world.crashAt(k, when);
        let crashed = false;
        await del(recordId).catch(() => {
          crashed = true;
        });
        const writes = world.mutations();
        world.resetCounts();
        if (crashed) {
          // the record is still there unless the crash hit after the final delete
          const label = `crash ${when} write ${k}`;
          await del(recordId).catch((e: unknown) => {
            // the final delete may already have committed: then the record is simply gone (404)
            expect(e, label).toBeInstanceOf(NotFoundError);
          });
        }
        const label = `crash ${when} write ${k}`;
        expect(recordRow(recordId), label).toBeUndefined();
        expect(linkPairs(world), label).toHaveLength(0);
        expect(doc(world, d1), label).toMatchObject({ status: 'available', linkCount: 0 });
        expect(violations(world), label).toEqual([]);
        points += 1;
        if (!crashed && writes < k) {
          expect(points).toBeGreaterThan(6);
          return;
        }
      }
    }
    throw new Error('crash matrix did not terminate');
  });
});
