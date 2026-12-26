// Reaction of the processor to scan verdicts and delivery anomalies [US-042] [FR-114] [FR-119] [NFR-012] [NFR-034] (T026):
// infected and scan error (staging version deleted, one notification on a retried event), duplicate event, takeover after
// 5 minutes, TTL-gone item, `processing_failed` after 15 minutes, and a crash at every write of the processor followed by
// the async retry. Real doc-processor, documents domain and notification writer over the in-memory world.
import { S3Client } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DocumentInProgressError } from '../../doc-processor/vault.ts';
import { makeJpegWithGps, makeZip } from '../../doc-processor/test-docs.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { deleteDocument } from '../delete.ts';
import { displayState } from '../repository.ts';

vi.mock('@aws-sdk/s3-presigned-post', () => ({
  createPresignedPost: (_c: unknown, o: { Key: string }) =>
    Promise.resolve({ url: 'https://s3.example', fields: { key: o.Key } }),
}));

import {
  SUB,
  counters,
  createWorld,
  deliver,
  disposeWorld,
  doc,
  notifications,
  scanEvent,
  seedBasics,
  uploadDocument,
  vaultKeysOf,
  violations,
  type World,
} from './world.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);
let world: World;
let jpeg: Buffer;
const MIN = 60_000;

beforeEach(async () => {
  world = createWorld(ddb, s3);
  seedBasics(world);
  jpeg ??= await makeJpegWithGps();
});
afterEach(() => {
  disposeWorld();
  expectAllCommandsSafe(ddb);
});

describe('[FR-119] [NFR-012] infected and scan error', () => {
  it('[NFR-012] infected: rejected, staging version deleted, nothing in the vault, usage untouched, one notification', async () => {
    const { docId, versionId } = await uploadDocument(world, { bytes: jpeg, title: 'Scan' });
    await expect(deliver(scanEvent(docId, versionId, 'infected'))).resolves.toEqual({
      outcome: 'infected',
    });
    expect(doc(world, docId)).toMatchObject({ status: 'rejected', reason: 'infected' });
    expect(world.s3.deletedVersions).toContain(versionId);
    expect(world.s3.keys()).toEqual([]);
    expect(counters(world)).toMatchObject({ used: 0, documents: 0, unread: 1 });
    const [n] = notifications(world);
    expect(n).toMatchObject({
      type: 'document_rejected',
      titleKey: 'notifications.document.rejected',
    });
    expect(n!.params).toMatchObject({ docId, reason: 'infected' });
  });

  it('[FR-119] scan error is rejected scan_error', async () => {
    const { docId, versionId } = await uploadDocument(world, { bytes: jpeg });
    await expect(deliver(scanEvent(docId, versionId, 'error'))).resolves.toEqual({
      outcome: 'scan_error',
    });
    expect(doc(world, docId)).toMatchObject({ status: 'rejected', reason: 'scan_error' });
    expect(world.s3.deletedVersions).toContain(versionId);
  });

  it('[NFR-034] a retried infected event creates the notification once and counts it once', async () => {
    const { docId, versionId } = await uploadDocument(world, { bytes: jpeg });
    const event = scanEvent(docId, versionId, 'infected');
    await deliver(event);
    await expect(deliver(event)).resolves.toEqual({ outcome: 'duplicate' });
    await deliver(event);
    expect(notifications(world)).toHaveLength(1);
    expect(counters(world).unread).toBe(1);
    expect(doc(world, docId)).toMatchObject({ status: 'rejected', version: 3 });
  });

  it('[FR-119] [NFR-034] an encrypted PDF verdict ends password_protected, notified once on a retried event', async () => {
    const { docId, versionId } = await uploadDocument(world, { bytes: jpeg });
    const event = scanEvent(docId, versionId, 'infected', undefined, 'Heuristics.Encrypted.PDF');
    await expect(deliver(event)).resolves.toEqual({ outcome: 'password_protected' });
    await deliver(event);
    expect(doc(world, docId)).toMatchObject({ status: 'rejected', reason: 'password_protected' });
    expect(world.s3.deletedVersions).toContain(versionId);
    expect(world.s3.keys()).toEqual([]);
    expect(notifications(world)).toHaveLength(1);
    expect(notifications(world)[0]!.params).toMatchObject({ docId, reason: 'password_protected' });
  });

  it('[FR-119] a docx renamed to PDF is rejected unsupported_format with a notification', async () => {
    const { docId, versionId } = await uploadDocument(world, {
      bytes: makeZip(),
      mime: 'application/pdf',
    });
    await expect(deliver(scanEvent(docId, versionId))).resolves.toEqual({
      outcome: 'unsupported_format',
    });
    expect(doc(world, docId)).toMatchObject({ reason: 'unsupported_format' });
    expect(notifications(world)).toHaveLength(1);
    expect(world.s3.keys()).toEqual([]);
  });
});

describe('[NFR-034] duplicate, takeover, TTL and processing_failed', () => {
  it('a duplicate event on an available document deletes only the new staging version', async () => {
    const { docId, versionId } = await uploadDocument(world, { bytes: jpeg });
    await deliver(scanEvent(docId, versionId));
    const before = structuredClone([...world.table.rows]);
    const vault = vaultKeysOf(world, docId);
    const second = world.s3.putStaging(docId, jpeg); // a second POST version of the same key
    await expect(deliver(scanEvent(docId, second))).resolves.toEqual({ outcome: 'duplicate' });
    expect([...world.table.rows]).toEqual(before);
    expect(vaultKeysOf(world, docId)).toEqual(vault);
    expect(world.s3.deletedVersions).toContain(second);
  });

  it('a fresh processing item is not taken over (async retry later); after the 150 s takeover it is', async () => {
    const { docId, versionId } = await uploadDocument(world, { bytes: jpeg });
    world.crashAt(3, 'before'); // start (1), puts (2..4): crash on the second put
    await expect(deliver(scanEvent(docId, versionId))).rejects.toThrow(
      'DocumentProcessingFailed:SimulatedCrash',
    );
    world.resetCounts();
    expect(doc(world, docId)).toMatchObject({ status: 'processing' });

    world.clock.advance(1 * MIN);
    await expect(deliver(scanEvent(docId, versionId))).rejects.toBeInstanceOf(
      DocumentInProgressError,
    );
    world.clock.advance(2 * MIN); // the second async retry, 3 minutes after the first attempt
    await expect(deliver(scanEvent(docId, versionId))).resolves.toEqual({ outcome: 'available' });
    expect(violations(world)).toEqual([]);
    expect(counters(world).documents).toBe(1);
  });

  it('a TTL-gone pending item is gone: staging version and leftovers removed, nothing written', async () => {
    const { docId, versionId } = await uploadDocument(world, { bytes: jpeg });
    world.s3.objects.set(`vault/${SUB}/${docId}/original`, {
      body: Buffer.from('x'),
      versionId: 'leftover',
      tagging: 'scan-status=clean',
      contentType: undefined,
    });
    world.clock.advance(25 * 60 * MIN);
    const rows = structuredClone([...world.table.rows]);
    await expect(deliver(scanEvent(docId, versionId))).resolves.toEqual({ outcome: 'gone' });
    expect([...world.table.rows]).toEqual(rows);
    expect(world.s3.keys()).toEqual([]);
    expect(world.s3.deletedVersions).toContain(versionId);
  });

  it('a processing item older than 15 minutes reads processing_failed and can be deleted; a late event is gone', async () => {
    const { docId, versionId } = await uploadDocument(world, { bytes: jpeg });
    world.crashAt(2, 'before');
    await expect(deliver(scanEvent(docId, versionId))).rejects.toThrow();
    world.resetCounts();
    const stuck = doc(world, docId)!;
    expect(displayState(stuck, world.clock.now.getTime()).status).toBe('processing');
    world.clock.advance(16 * MIN);
    expect(displayState(stuck, world.clock.now.getTime())).toEqual({
      status: 'rejected',
      reason: 'processing_failed',
    });
    await deleteDocument({ sub: SUB, docId, expectedVersion: Number(stuck.version) });
    expect(doc(world, docId)).toBeUndefined();
    await expect(deliver(scanEvent(docId, versionId))).resolves.toEqual({ outcome: 'gone' });
    expect(world.s3.keys()).toEqual([]);
    expect(counters(world)).toMatchObject({ used: 0, documents: 0 });
  });
});

/** Crashes the processor at its k-th write (before or after the effect), then lets the async retry finish. */
async function crashMatrix(status: 'clean' | 'infected'): Promise<number> {
  let points = 0;
  for (let k = 1; k < 20; k += 1) {
    for (const when of ['before', 'after'] as const) {
      world = createWorld(ddb, s3);
      seedBasics(world);
      const { docId, versionId } = await uploadDocument(world, { bytes: jpeg });
      world.crashAt(k, when);
      let crashed = false;
      try {
        await deliver(scanEvent(docId, versionId, status));
      } catch {
        crashed = true;
      }
      const writes = world.mutations();
      world.resetCounts();
      world.clock.advance(6 * MIN); // the retry arrives after the takeover delay
      await deliver(scanEvent(docId, versionId, status));
      const label = `${status} crash ${when} write ${k}`;
      const stored = doc(world, docId)!;
      expect(stored.status, label).toBe(status === 'clean' ? 'available' : 'rejected');
      expect(violations(world), label).toEqual([]);
      expect(world.s3.keys('uploads/'), label).toEqual([]);
      if (status === 'clean') {
        expect(counters(world), label).toMatchObject({ documents: 1 });
        expect(vaultKeysOf(world, docId), label).toHaveLength(3);
      } else {
        expect(notifications(world), label).toHaveLength(1);
        expect(counters(world), label).toMatchObject({ used: 0, documents: 0, unread: 1 });
        expect(world.s3.keys(), label).toEqual([]);
      }
      points += 1;
      if (!crashed && writes < k) return points; // k is past the last write
    }
  }
  throw new Error('crash matrix did not terminate');
}

describe('[NFR-034] a crash at every write of the processor, then the async retry', () => {
  it('clean file: one available document, usage once, no orphan, no staging', async () => {
    expect(await crashMatrix('clean')).toBeGreaterThan(8);
  }, 60_000);
  it('infected file: one rejection, one notification, nothing stored', async () => {
    expect(await crashMatrix('infected')).toBeGreaterThan(4);
  }, 60_000);
});
