// Uploads racing the storage quota, and a pet deleted between upload and commit [US-042] [FR-114] [FR-120] [NFR-034]
// (T026, SC-006-006): the commit condition is the only place where the quota is decided, so concurrent commits never push
// the usage above it. Seeded interleavings of the real processor over the in-memory world.
import { S3Client } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sanitiseImage } from '../../doc-processor/vault-image.ts';
import { makeJpegWithGps } from '../../doc-processor/test-docs.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { UploadRequestSchema } from '@truffe-pet-health/shared/api/documents';
import { LimitReachedError, NotFoundError } from '../../platform/errors.ts';
import { requestUploads } from '../uploads.ts';

vi.mock('@aws-sdk/s3-presigned-post', () => ({
  createPresignedPost: (_c: unknown, o: { Key: string }) =>
    Promise.resolve({ url: 'https://s3.example', fields: { key: o.Key } }),
}));

import {
  PET,
  PET2,
  SUB,
  checksPet,
  counters,
  createWorld,
  deliver,
  disposeWorld,
  doc,
  docs,
  isCommit,
  notifications,
  pdocIds,
  scanEvent,
  seedBasics,
  seedQuota,
  setPetStatus,
  uploadDocument,
  vaultKeysOf,
  violations,
  type World,
} from './world.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);
let world: World;
let jpeg: Buffer;
let stored: number; // size of the sanitised original

beforeEach(async () => {
  world = createWorld(ddb, s3);
  seedBasics(world);
  // The upload is declared with its own size and stored as the sanitised original: use a file that is already sanitised.
  jpeg ??= (await sanitiseImage(await makeJpegWithGps())).original;
  stored = (await sanitiseImage(jpeg)).original.length;
  expect(jpeg.length).toBeLessThanOrEqual(stored);
});
afterEach(() => {
  disposeWorld();
  expectAllCommandsSafe(ddb);
});

const statuses = (): Record<string, number> =>
  docs(world).reduce<Record<string, number>>((acc, d) => {
    const key = d.status === 'rejected' ? `rejected:${String(d.reason)}` : String(d.status);
    acc[key] = (acc[key] ?? 0) + 1;
    return acc;
  }, {});

describe('[FR-120] [NFR-034] the quota under concurrent commits', () => {
  it('[FR-120] two uploads that do not both fit: one available, one quota_exceeded, usage never above the quota', async () => {
    const quota = 2 * stored - 1;
    seedQuota(world, quota);
    const a = await uploadDocument(world, { bytes: jpeg });
    const b = await uploadDocument(world, { bytes: jpeg });
    await Promise.all([
      deliver(scanEvent(a.docId, a.versionId)),
      deliver(scanEvent(b.docId, b.versionId)),
    ]);
    expect(statuses()).toEqual({ available: 1, 'rejected:quota_exceeded': 1 });
    expect(counters(world)).toMatchObject({ used: stored, documents: 1, unread: 1 });
    expect(notifications(world)).toHaveLength(1);
    expect(world.s3.keys('uploads/')).toEqual([]);
    expect(violations(world, { quota })).toEqual([]);
  });

  it.each([1, 2, 3, 4, 5, 6, 7, 8])(
    '[SC-006-006] six concurrent uploads with room for three (interleaving seed %i)',
    async (seed) => {
      const quota = 3 * stored + Math.floor(stored / 2);
      seedQuota(world, quota);
      const uploads = [];
      for (let i = 0; i < 6; i += 1) uploads.push(await uploadDocument(world, { bytes: jpeg }));
      world.jitter(seed);
      let peak = 0;
      world.onCommand(() => {
        peak = Math.max(peak, counters(world).used);
      });
      await Promise.all(uploads.map((u) => deliver(scanEvent(u.docId, u.versionId))));
      expect(peak).toBeLessThanOrEqual(quota);
      expect(statuses()).toEqual({ available: 3, 'rejected:quota_exceeded': 3 });
      expect(counters(world)).toMatchObject({ used: 3 * stored, documents: 3, unread: 3 });
      expect(violations(world, { quota })).toEqual([]);
    },
  );

  it('[NFR-034] a commit hit by a TransactionConflict is retried and still respects the quota', async () => {
    const quota = stored; // room for one
    seedQuota(world, quota);
    const a = await uploadDocument(world, { bytes: jpeg });
    const b = await uploadDocument(world, { bytes: jpeg });
    let conflicts = 0;
    for (let i = 0; i < 2; i += 1) {
      world.before(isCommit, () => {
        conflicts += 1;
        throw Object.assign(new Error('conflict'), {
          name: 'TransactionCanceledException',
          CancellationReasons: [{ Code: 'TransactionConflict' }, { Code: 'TransactionConflict' }],
        });
      });
    }
    await Promise.all([
      deliver(scanEvent(a.docId, a.versionId)),
      deliver(scanEvent(b.docId, b.versionId)),
    ]);
    expect(conflicts).toBe(2);
    expect(statuses()).toEqual({ available: 1, 'rejected:quota_exceeded': 1 });
    expect(violations(world, { quota })).toEqual([]);
  });

  it('[FR-120] the operator raising the quota between the render and the commit lets the file in', async () => {
    seedQuota(world, stored); // exactly one fits
    const a = await uploadDocument(world, { bytes: jpeg });
    const b = await uploadDocument(world, { bytes: jpeg });
    await deliver(scanEvent(a.docId, a.versionId));
    world.before(isCommit, () => seedQuota(world, 2 * stored));
    await deliver(scanEvent(b.docId, b.versionId));
    expect(statuses()).toEqual({ available: 2 });
    expect(violations(world, { quota: 2 * stored })).toEqual([]);
  });

  it('[FR-120] the request refuses a file over the free space, and a replay of an earlier key still answers', async () => {
    seedQuota(world, stored + 10);
    const first = await uploadDocument(world, { bytes: jpeg, key: 'replay-key-0000000001' });
    await deliver(scanEvent(first.docId, first.versionId));
    await expect(uploadDocument(world, { bytes: jpeg })).rejects.toBeInstanceOf(LimitReachedError);
    expect(docs(world)).toHaveLength(1);
    const replay = await requestUploads({
      sub: SUB,
      idempotencyKey: 'replay-key-0000000001',
      request: UploadRequestSchema.parse({
        files: [
          {
            mime: 'image/jpeg',
            sizeBytes: jpeg.length,
            title: 'Attestation',
            docType: 'insurance_certificate',
            petIds: [PET],
          },
        ],
      }),
    });
    expect(replay.replay).toBe(true);
    expect(replay.response.documents[0]).toMatchObject({ docId: first.docId, status: 'available' });
  });
});

describe('[NFR-034] a pet deleted between the upload and the commit', () => {
  it('one of two pets deleting: the document is available on the other pet only', async () => {
    const { docId, versionId } = await uploadDocument(world, { bytes: jpeg, petIds: [PET, PET2] });
    world.before(isCommit, () => setPetStatus(world, PET2, 'deleting'));
    await deliver(scanEvent(docId, versionId));
    expect(doc(world, docId)).toMatchObject({ status: 'available', petIds: [PET] });
    expect(pdocIds(world, PET)).toEqual([docId]);
    expect(pdocIds(world, PET2)).toEqual([]);
    expect(violations(world)).toEqual([]);
  });

  it('the only pet deleting: rejected pet_unavailable, vault objects removed, usage untouched', async () => {
    const { docId, versionId } = await uploadDocument(world, { bytes: jpeg });
    world.before(checksPet(PET), () => setPetStatus(world, PET, 'deleting'));
    await expect(deliver(scanEvent(docId, versionId))).resolves.toEqual({
      outcome: 'pet_unavailable',
    });
    expect(doc(world, docId)).toMatchObject({ status: 'rejected', reason: 'pet_unavailable' });
    expect(vaultKeysOf(world, docId)).toEqual([]);
    expect(world.s3.keys('uploads/')).toEqual([]);
    expect(counters(world)).toMatchObject({ used: 0, documents: 0 });
  });

  it('a pet already deleting at the request is refused before anything is stored', async () => {
    setPetStatus(world, PET, 'deleting');
    await expect(uploadDocument(world, { bytes: jpeg })).rejects.toBeInstanceOf(NotFoundError);
    expect(docs(world)).toHaveLength(0);
  });
});
