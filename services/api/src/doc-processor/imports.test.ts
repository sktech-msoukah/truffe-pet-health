// Tests of the imports branch of doc-processor (CL-05, data-model 007 sections 4.1 and 4.2) [US-044] [US-046] [FR-123]
// [FR-126] [FR-133] [NFR-012] [NFR-021] [NFR-034] (T014). The repository and the trigger are covered by T013: mocked here.
import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { sdkStreamMixin } from '@smithy/util-stream';
import { mockClient } from 'aws-sdk-client-mock';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDocumentsS3 } from '../documents/storage.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';

const h = vi.hoisted(() => ({
  getImportMetaAny: vi.fn(),
  getImportFile: vi.fn(),
  claimFileForPreparation: vi.fn(),
  completeFilePreparation: vi.fn(),
  triggerIfReady: vi.fn(),
}));
vi.mock('../imports/repository.ts', () => ({
  getImportMetaAny: h.getImportMetaAny,
  getImportFile: h.getImportFile,
  claimFileForPreparation: h.claimFileForPreparation,
  completeFilePreparation: h.completeFilePreparation,
}));
vi.mock('../imports/trigger.ts', () => ({ triggerIfReady: h.triggerIfReady }));

import { makePdf, makeZip } from './test-docs.ts';
import {
  ImportFileInProgressError,
  processImportScanned,
  registerDocProcessorBranches,
  setImportsDeps,
} from './imports.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);
const SUB = '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60';
const IMPORT = '3H4J5K6M7N8P9Q0R1S2T3V4W5X';
const FILE = '01JFA0P6M3Q8R2S4T6V8W0X2Y4';
const ref = { sub: SUB, importId: IMPORT, fileId: FILE };
const BUCKET = 'truffe-pet-health-dev-documents-123456789012';
const NOW = new Date('2026-12-26T09:00:00.000Z');
const STAGING = `uploads/${SUB}/imports/${IMPORT}/${FILE}`;
const OUT = `imports/${SUB}/${IMPORT}/${FILE}/`;

const stage = (bytes: Buffer) =>
  s3.on(GetObjectCommand).callsFake(() => ({ Body: sdkStreamMixin(Readable.from([bytes])) }));
const puts = () => s3.commandCalls(PutObjectCommand).map((c) => c.args[0].input);
const deletes = () => s3.commandCalls(DeleteObjectCommand).map((c) => c.args[0].input);
const batchDeleted = () =>
  s3
    .commandCalls(DeleteObjectsCommand)
    .flatMap((c) => c.args[0].input.Delete?.Objects?.map((o) => o.Key) ?? []);
interface Commit {
  attributes: Record<string, unknown>;
  pageCount: number;
  stagingVersionId: string;
}
const committed = () => h.completeFilePreparation.mock.calls.map((c) => c[0] as Commit);
const png = (w = 64, h2 = 48) =>
  sharp({ create: { width: w, height: h2, channels: 3, background: { r: 20, g: 120, b: 200 } } })
    .png()
    .toBuffer();

beforeEach(() => {
  vi.resetAllMocks();
  ddb.reset();
  s3.reset();
  resetDocumentsS3();
  process.env.MAIN_TABLE_NAME = 'main';
  process.env.DOCUMENTS_BUCKET = BUCKET;
  setImportsDeps({ now: () => NOW });
  h.getImportMetaAny.mockResolvedValue({ ownerId: SUB, status: 'draft' });
  h.getImportFile.mockResolvedValue({ source: 'upload', status: 'checking' });
  h.claimFileForPreparation.mockResolvedValue({ outcome: 'claimed', file: {} });
  h.completeFilePreparation.mockResolvedValue({ outcome: 'prepared' });
  h.triggerIfReady.mockResolvedValue('not_triggered');
});
afterEach(() => expectAllCommandsSafe(ddb));

describe('imports branch of doc-processor', () => {
  it('[FR-123] registers its marker explicitly', () => {
    expect(registerDocProcessorBranches()).toBe('doc-processor.branches-registered');
  });

  it('[US-044] [FR-123] a clean PNG becomes 1 tagged page, hashed, committed fenced, staging deleted, trigger run', async () => {
    const bytes = await png();
    stage(bytes);
    expect(await processImportScanned(ref, 'clean', 'v-1')).toBe('prepared');
    const written = puts();
    expect(written.map((p) => p.Key)).toEqual([`${OUT}original`, `${OUT}pages/1.webp`]);
    for (const p of written) expect(p.Tagging).toBe('scan-status=clean');
    expect(s3.commandCalls(GetObjectCommand)[0]!.args[0].input).toMatchObject({
      Key: STAGING,
      VersionId: 'v-1',
    });
    const [call] = committed();
    expect(call).toMatchObject({
      importId: IMPORT,
      fileId: FILE,
      stagingVersionId: 'v-1',
      pageCount: 1,
    });
    expect(call!.attributes).toMatchObject({
      status: 'queued',
      mime: 'image/png',
      pages: 1,
      sourceSha256: createHash('sha256').update(bytes).digest('hex'),
      preparedAt: NOW.toISOString(),
    });
    expect(deletes()).toEqual([{ Bucket: BUCKET, Key: STAGING, VersionId: 'v-1' }]);
    expect(h.triggerIfReady).toHaveBeenCalledWith(IMPORT, NOW);
  });

  it('[NFR-021] renditions are WebP at most 1,568 px with no metadata', async () => {
    stage(await png(3000, 2000));
    await processImportScanned(ref, 'clean', 'v-1');
    const page = puts()[1]!.Body as Buffer;
    const meta = await sharp(page).metadata();
    expect(meta.format).toBe('webp');
    expect(Math.max(meta.width ?? 0, meta.height ?? 0)).toBe(1568);
    expect(meta.exif).toBeUndefined();
  });

  it('[US-046] [FR-126] a 2-page PDF gives 2 pages and keeps the PDF original', async () => {
    stage(await makePdf(2));
    expect(await processImportScanned(ref, 'clean', 'v-1')).toBe('prepared');
    expect(puts().map((p) => p.Key)).toEqual([
      `${OUT}original`,
      `${OUT}pages/1.webp`,
      `${OUT}pages/2.webp`,
    ]);
    expect(puts()[0]!.ContentType).toBe('application/pdf');
    expect(committed()[0]!.pageCount).toBe(2);
    expect(committed()[0]!.attributes.pageSizes).toHaveLength(2);
  }, 30_000);

  it('[FR-133] a 21-page PDF fails the file with too_many_pages and still releases filesPending', async () => {
    stage(await makePdf(21));
    expect(await processImportScanned(ref, 'clean', 'v-1')).toBe('too_many_pages');
    expect(puts()).toEqual([]);
    expect(committed()[0]).toMatchObject({
      pageCount: 0,
      attributes: { status: 'failed', reason: 'too_many_pages' },
    });
    expect(h.triggerIfReady).toHaveBeenCalled();
  }, 30_000);

  it('[NFR-012] an infected file fails with malware_detected, staging deleted and never read', async () => {
    expect(await processImportScanned(ref, 'infected', 'v-1', 'Win.Test.EICAR_HDB-1')).toBe(
      'malware_detected',
    );
    expect(s3.commandCalls(GetObjectCommand)).toHaveLength(0);
    expect(puts()).toEqual([]);
    expect(committed()[0]!.attributes).toEqual({ status: 'failed', reason: 'malware_detected' });
    expect(deletes()).toHaveLength(1);
  });

  it('[NFR-012] a scan error fails with scan_failed', async () => {
    expect(await processImportScanned(ref, 'error', 'v-1')).toBe('scan_failed');
    expect(s3.commandCalls(GetObjectCommand)).toHaveLength(0);
  });

  it('[US-046] an encrypted PDF verdict (R-17) maps to password_protected, other encrypted to unsupported_format', async () => {
    expect(await processImportScanned(ref, 'infected', 'v-1', 'Heuristics.Encrypted.PDF')).toBe(
      'password_protected',
    );
    expect(await processImportScanned(ref, 'infected', 'v-1', 'Heuristics.Encrypted.Zip')).toBe(
      'unsupported_format',
    );
    expect(s3.commandCalls(GetObjectCommand)).toHaveLength(0);
  });

  it('[FR-123] content that is not an accepted type fails with unsupported_format', async () => {
    stage(makeZip());
    expect(await processImportScanned(ref, 'clean', 'v-1')).toBe('unsupported_format');
    expect(puts()).toEqual([]);
  });

  it('[FR-126] a discarded import (META gone) writes nothing and removes staging and outputs', async () => {
    h.getImportMetaAny.mockResolvedValue({ ownerId: SUB, status: 'discarded' });
    expect(await processImportScanned(ref, 'clean', 'v-1')).toBe('gone');
    expect(h.claimFileForPreparation).not.toHaveBeenCalled();
    expect(s3.commandCalls(GetObjectCommand)).toHaveLength(0);
    expect(deletes()).toHaveLength(1);
    expect(batchDeleted()).toContain(`${OUT}original`);
  });

  it('[FR-126] an import discarded during rendering: the commit says gone and the written outputs are deleted', async () => {
    stage(await png());
    h.completeFilePreparation.mockResolvedValue({ outcome: 'gone' });
    expect(await processImportScanned(ref, 'clean', 'v-1')).toBe('gone');
    expect(batchDeleted()).toEqual(
      expect.arrayContaining([`${OUT}original`, `${OUT}pages/1.webp`]),
    );
    expect(h.triggerIfReady).not.toHaveBeenCalled();
  });

  it('[NFR-034] an import owned by someone else is treated as gone', async () => {
    h.getImportMetaAny.mockResolvedValue({ ownerId: 'other', status: 'draft' });
    expect(await processImportScanned(ref, 'clean', 'v-1')).toBe('gone');
  });

  it('[NFR-034] the event twice gives one result: the second delivery is a duplicate that touches no output', async () => {
    stage(await png());
    expect(await processImportScanned(ref, 'clean', 'v-1')).toBe('prepared');
    h.claimFileForPreparation.mockResolvedValue({
      outcome: 'not_claimed',
      current: { status: 'queued' },
    });
    const putsBefore = puts().length;
    expect(await processImportScanned(ref, 'clean', 'v-1')).toBe('duplicate');
    expect(puts()).toHaveLength(putsBefore);
    expect(committed()).toHaveLength(1);
    expect(batchDeleted()).toEqual([]);
    expect(h.triggerIfReady).toHaveBeenCalledTimes(2);
  });

  it('[NFR-034] a fresh checking file belongs to another attempt: in-progress error for the async retry', async () => {
    h.claimFileForPreparation.mockResolvedValue({
      outcome: 'not_claimed',
      current: { status: 'checking' },
    });
    await expect(processImportScanned(ref, 'clean', 'v-1')).rejects.toBeInstanceOf(
      ImportFileInProgressError,
    );
    expect(deletes()).toEqual([]);
  });

  it('[NFR-034] a taken-over attempt (fenced commit) never overwrites and defers to the new owner', async () => {
    stage(await png());
    h.completeFilePreparation.mockResolvedValue({
      outcome: 'fenced',
      current: { status: 'checking' },
    });
    await expect(processImportScanned(ref, 'clean', 'v-1')).rejects.toBeInstanceOf(
      ImportFileInProgressError,
    );
    expect(deletes()).toEqual([]);
  });

  it('[NFR-034] a missing version id fences on a sentinel and deletes without VersionId', async () => {
    stage(await png());
    await processImportScanned(ref, 'clean');
    expect((h.claimFileForPreparation.mock.calls[0]![0] as Commit).stagingVersionId).toBe('none');
    expect(deletes()[0]).toEqual({ Bucket: BUCKET, Key: STAGING });
  });
});
