// Document lifecycle across modules [US-042] [FR-114] [FR-116] [FR-119] [FR-120] [NFR-012] [NFR-034] (T026): upload request ->
// scan event -> processing -> available for an image and a PDF, usage, delete. Real services over the in-memory world.
import { S3Client } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeJpegWithGps, makePdf } from '../../doc-processor/test-docs.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { deleteDocument } from '../delete.ts';
import { LimitReachedError } from '../../platform/errors.ts';
import { sanitiseImage } from '../../doc-processor/vault-image.ts';
import { makeZip } from '../../doc-processor/test-docs.ts';
import { purgeDocumentsUnit } from '../pet-purge-unit.ts';
import { getStorageUsage } from '../usage.ts';

vi.mock('@aws-sdk/s3-presigned-post', () => ({
  createPresignedPost: (_c: unknown, o: { Key: string }) =>
    Promise.resolve({ url: 'https://s3.example', fields: { key: o.Key } }),
}));

import {
  PET,
  PET2,
  SUB,
  counters,
  createWorld,
  deliver,
  disposeWorld,
  doc,
  docs,
  mulberry32,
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

beforeEach(() => {
  world = createWorld(ddb, s3);
  seedBasics(world);
});
afterEach(() => {
  disposeWorld();
  expectAllCommandsSafe(ddb);
});

describe('[US-042] [FR-114] image upload', () => {
  it('[FR-114] [FR-120] pending_upload -> processing -> available: usage, pet list, vault objects, staging version gone', async () => {
    const bytes = await makeJpegWithGps();
    const { docId, versionId } = await uploadDocument(world, { bytes });
    expect(doc(world, docId)).toMatchObject({ status: 'pending_upload', version: 1 });
    expect(world.table.get(`PET#${PET}`, `PDOC#${docId}`)).toBeUndefined();
    expect(counters(world).used).toBe(0);

    await expect(deliver(scanEvent(docId, versionId))).resolves.toEqual({
      outcome: 'available',
    });

    const stored = doc(world, docId)!;
    expect(stored).toMatchObject({ status: 'available', mime: 'image/jpeg', pages: 1 });
    expect(stored.expiresAt).toBeUndefined();
    expect(world.table.get(`PET#${PET}`, `PDOC#${docId}`)).toBeDefined();
    expect(vaultKeysOf(world, docId)).toEqual([
      `vault/${SUB}/${docId}/original`,
      `vault/${SUB}/${docId}/pages/1.webp`,
      `vault/${SUB}/${docId}/thumb.webp`,
    ]);
    // staging version deleted for good, and the stored original has no GPS
    expect(world.s3.keys('uploads/')).toEqual([]);
    expect(world.s3.deletedVersions).toContain(versionId);
    const original = world.s3.objects.get(`vault/${SUB}/${docId}/original`)!;
    expect(original.tagging).toBe('scan-status=clean');
    expect((await sharp(original.body).metadata()).exif).toBeUndefined();
    expect(counters(world)).toMatchObject({ used: original.body.length, documents: 1 });
    await expect(getStorageUsage(SUB)).resolves.toMatchObject({ usedBytes: original.body.length });
    expect(violations(world)).toEqual([]);
  });

  it('[FR-118] delete of the available document releases usage and every object', async () => {
    const { docId, versionId } = await uploadDocument(world, { bytes: await makeJpegWithGps() });
    await deliver(scanEvent(docId, versionId));
    await deleteDocument({ sub: SUB, docId, expectedVersion: Number(doc(world, docId)!.version) });
    expect(doc(world, docId)).toBeUndefined();
    expect(world.s3.keys()).toEqual([]);
    expect(counters(world)).toMatchObject({ used: 0, documents: 0 });
    expect(violations(world)).toEqual([]);
  });
});

describe('[US-042] [FR-116] PDF upload', () => {
  it('[FR-116] a 2-page PDF keeps its original and gets one rendition per page and a thumbnail', async () => {
    const bytes = await makePdf(2);
    const { docId, versionId } = await uploadDocument(world, {
      bytes,
      mime: 'application/pdf',
      title: 'Carnet',
    });
    await expect(deliver(scanEvent(docId, versionId))).resolves.toEqual({ outcome: 'available' });
    expect(doc(world, docId)).toMatchObject({
      status: 'available',
      mime: 'application/pdf',
      pages: 2,
    });
    expect(world.s3.objects.get(`vault/${SUB}/${docId}/original`)!.body.equals(bytes)).toBe(true);
    expect(vaultKeysOf(world, docId)).toHaveLength(4);
    expect(counters(world).used).toBe(bytes.length);
    expect(violations(world)).toEqual([]);
  }, 30_000);
});

describe('[SC-006-006] the usage after a random sequence', () => {
  it.each([11, 22, 33, 44, 55])(
    'seed %i: uploads (alone and concurrent), rejections, deletions and a pet purge keep usage = sum of the available originals, never above the quota',
    async (seed) => {
      const rand = mulberry32(seed);
      const pick = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)]!;
      const variants: Buffer[] = [];
      for (const w of [24, 48, 72]) {
        const raw = await sharp({
          create: { width: w, height: w, channels: 3, background: { r: 10 * w, g: 90, b: 40 } },
        })
          .jpeg()
          .toBuffer();
        variants.push((await sanitiseImage(raw)).original);
      }
      const biggest = Math.max(...variants.map((v) => v.length));
      const quota = 5 * biggest;
      seedQuota(world, quota);
      let purged = false;

      const uploadOne = async (): Promise<(() => Promise<unknown>) | undefined> => {
        const bad = rand();
        const bytes = bad < 0.1 ? makeZip() : pick(variants);
        const mime = bad < 0.1 ? 'application/pdf' : 'image/jpeg';
        const petIds = purged ? [PET] : pick([[PET], [PET2], [PET, PET2]]);
        try {
          const up = await uploadDocument(world, { bytes, mime, petIds });
          const status = bad > 0.9 ? 'infected' : 'clean';
          return () => deliver(scanEvent(up.docId, up.versionId, status));
        } catch (error) {
          if (!(error instanceof LimitReachedError)) throw error;
          return undefined;
        }
      };

      for (let step = 0; step < 24; step += 1) {
        const roll = rand();
        const available = docs(world).filter((d) => d.status === 'available');
        if (roll < 0.5) {
          const pending: ((() => Promise<unknown>) | undefined)[] = [];
          for (let n = 1 + Math.floor(rand() * 3); n > 0; n -= 1) pending.push(await uploadOne());
          world.jitter(seed + step);
          await Promise.all(pending.map((run) => (run === undefined ? Promise.resolve() : run())));
          world.jitter(undefined);
        } else if (roll < 0.8 && available.length > 0) {
          const victim = pick(available);
          await deleteDocument({
            sub: SUB,
            docId: String(victim.docId),
            expectedVersion: Number(victim.version),
          });
        } else if (roll < 0.85 && !purged) {
          purged = true;
          setPetStatus(world, PET2, 'deleting');
          await purgeDocumentsUnit(
            {
              deadline: Number.MAX_SAFE_INTEGER,
              nowMs: () => world.clock.now.getTime(),
              sleep: () => Promise.resolve(),
              s3: new S3Client({}),
              deleted: 0,
            },
            { sub: SUB, petId: PET2, unit: 'documents' },
          );
          for (const row of world.table.all(undefined, `PET#${PET2}`)) {
            world.table.rows.delete(`${String(row.PK)}|${String(row.SK)}`);
          }
        }
        expect(violations(world, { quota }), `seed ${seed} step ${step}`).toEqual([]);
      }
      const usage = await getStorageUsage(SUB);
      expect(usage.usedBytes).toBe(
        docs(world)
          .filter((d) => d.status === 'available')
          .reduce((sum, d) => sum + Number(d.sizeBytes), 0),
      );
      expect(usage.usedBytes).toBeLessThanOrEqual(quota);
    },
    60_000,
  );
});
