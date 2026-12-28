// Depth suite T031, pipeline part [US-044] [US-045] [US-046] [FR-123] [FR-126] [FR-127] [FR-129] [FR-133] [NFR-012]
// [NFR-034]: create -> upload -> scan event -> preparation -> trigger -> worker -> ready, for images, a PDF and a vault
// source; the submit/preparation race triggers once; duplicate scan events; worker double invocation, lease takeover and
// continuation. Real code over the in-memory table and bucket of `world.ts`; the extractor is the fake one (no Bedrock).
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call -- untyped response bodies and in-memory table rows of the scenario helpers */
import { S3Client } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { documentS3Keys, s3Keys } from '@truffe-pet-health/shared/model/keys';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { FakePageExtractor } from '../ai/fake.ts';
import * as W from './world.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);
let world: W.World;

beforeEach(() => {
  world = W.createWorld(ddb, s3);
  W.seedBasics(world);
});
afterEach(() => {
  W.disposeWorld();
  expectAllCommandsSafe(ddb);
});

const notificationTypes = (): string[] => W.notifications(world).map((n) => String(n.type));

describe('[US-044] happy paths reach review', { timeout: 60_000 }, () => {
  it('[US-044] [FR-126] images: create -> upload -> scan -> submit -> worker -> ready_for_review, quota committed once', async () => {
    const created = await W.createImport(
      ['passport-legacy-rabies.png', 'stamped-batch.png', 'handwritten-date.png'].map((n) =>
        W.fixtureFile(n as W.FixtureName),
      ),
    );
    expect(created.view.status).toBe('draft');
    expect(W.quotaOf(world).importsCounted).toBe(0); // create reserves nothing (D22)
    const outcomes = await W.uploadAndScan(world, created);
    expect(outcomes).toEqual([
      { outcome: 'prepared' },
      { outcome: 'prepared' },
      { outcome: 'prepared' },
    ]);
    expect(world.workerInvocations).toEqual([]); // not submitted yet
    // staging gone, originals and renditions written clean
    expect(world.s3.keys(`uploads/${W.SUB}/imports/`)).toEqual([]);
    for (const fileId of created.fileIds) {
      expect(
        world.s3.objects.get(s3Keys.importOriginal(W.SUB, created.importId, fileId))?.tagging,
      ).toBe('scan-status=clean');
      expect(
        world.s3.objects.get(s3Keys.importPage(W.SUB, created.importId, fileId, 1))?.contentType,
      ).toBe('image/webp');
    }

    const submitted = await W.submit(created.importId);
    expect(submitted.statusCode).toBe(200);
    expect(submitted.body.status).toBe('queued');
    expect(world.workerInvocations).toEqual([{ importId: created.importId, continuation: 0 }]);
    expect(W.quotaOf(world)).toMatchObject({ importsCounted: 1, importsCommitted: 0 });

    const result = await W.runWorker(world, undefined, { extractor: W.fakeExtractor() });
    expect(result).toEqual({ outcome: 'finalised', status: 'ready_for_review' });
    const m = W.meta(world, created.importId)!;
    expect(m).toMatchObject({
      status: 'ready_for_review',
      quotaCommitted: true,
      processor: 'fake',
      continuation: 0,
    });
    expect(W.pageResults(world, created.importId).every((p) => p.outcome === 'done')).toBe(true);
    expect(W.proposals(world, created.importId).length).toBeGreaterThanOrEqual(3);
    expect(W.quotaOf(world)).toMatchObject({ importsCounted: 1, importsCommitted: 1, pages: 3 });
    expect(notificationTypes()).toEqual(['import_ready']);
    expect(world.table.all('REC#')).toHaveLength(0);

    const view = await W.getView(created.importId);
    expect(view.status).toBe('ready_for_review');
    expect(view.actions).toEqual(['review', 'discard']);
    expect(view.files.map((f: any) => f.status)).toEqual(['done', 'done', 'done']);
  });

  it('[US-044] [FR-125] a two-page PDF is rendered into two pages and read page by page', async () => {
    const created = await W.createImport(
      [W.fixtureFile('prescription-2p.pdf')],
      { kind: 'pet', petId: W.PET },
      { estimatedPages: [2] },
    );
    expect(await W.uploadAndScan(world, created)).toEqual([{ outcome: 'prepared' }]);
    const file = W.importItems(world, created.importId, 'FILE#')[0]!;
    expect(file).toMatchObject({ status: 'queued', pages: 2, mime: 'application/pdf' });
    expect(
      world.s3.keys(`imports/${W.SUB}/${created.importId}/`).filter((k) => k.endsWith('.webp')),
    ).toHaveLength(2);
    await W.submit(created.importId);
    const counting = W.countingExtractor(W.fakeExtractor());
    await W.runWorker(world, undefined, { extractor: counting });
    expect(counting.calls.map((c) => c.page).sort()).toEqual([1, 2]);
    expect(W.meta(world, created.importId)!.status).toBe('ready_for_review');
    expect(
      W.proposals(world, created.importId).some((p) => String(p.recordType) === 'prescription'),
    ).toBe(true);
    expect(W.quotaOf(world).pages).toBe(2);
  }, 30_000); // real PDF render; slow under full-suite load

  it('[US-044] [FR-124] a vault source is read from its page renditions, never copied, and the import reaches review', async () => {
    const docId = '01JDX5K8Q2N3V4W5X6Y7Z8A9BE';
    W.seedVaultDoc(world, docId, 1);
    const fixture = {
      '': {
        file: 'vault',
        pages: [
          {
            page: 1,
            extraction: {
              docType: 'eu_passport_legacy',
              section: 'rabies_vaccination',
              items: [
                {
                  kind: 'rabies_vaccination',
                  fields: {
                    product: { status: 'found', value: 'Demovac', confidence: 'high' },
                    date: { status: 'found', value: '12.06.2025', confidence: 'high' },
                  },
                },
              ],
            },
          },
        ],
      },
    };
    const created = await W.createImport(
      [],
      { kind: 'pet', petId: W.PET },
      { vaultDocIds: [docId] },
    );
    expect(created.view.files[0]).toMatchObject({
      source: 'vault',
      docId,
      status: expect.any(String),
    });
    const submitted = await W.submit(created.importId);
    expect(submitted.body.status).toBe('queued');
    expect(world.workerInvocations).toHaveLength(1); // no upload pending: the submit triggers
    const counting = W.countingExtractor(new FakePageExtractor(fixture));
    await W.runWorker(world, undefined, { extractor: counting });
    expect(W.meta(world, created.importId)!.status).toBe('ready_for_review');
    expect(W.proposals(world, created.importId)).toHaveLength(1);
    // nothing was copied under imports/ and the vault page was only read
    expect(world.s3.keys('imports/')).toEqual([]);
    expect(world.s3.objects.has(documentS3Keys.page(W.SUB, docId, 1))).toBe(true);
  });
});

describe('[NFR-034] one trigger (D1)', () => {
  it('[NFR-034] submit after the last preparation triggers once', async () => {
    const created = await W.createImport([
      W.fixtureFile('passport-legacy-rabies.png'),
      W.fixtureFile('stamped-batch.png'),
    ]);
    await W.uploadAndScan(world, created);
    await W.submit(created.importId);
    await W.submit(created.importId); // an idempotent second submit
    expect(world.workerInvocations).toHaveLength(1);
    expect(W.meta(world, created.importId)!.triggeredAt).toBeDefined();
  });

  it('[NFR-034] submit before the last preparation: the last preparation triggers, once', async () => {
    const created = await W.createImport([
      W.fixtureFile('passport-legacy-rabies.png'),
      W.fixtureFile('stamped-batch.png'),
    ]);
    const v0 = W.uploadFile(world, W.SUB, created, 0);
    const v1 = W.uploadFile(world, W.SUB, created, 1);
    await W.deliverScan(W.scanEvent(W.SUB, created.importId, created.fileIds[0]!, v0));
    const submitted = await W.submit(created.importId);
    expect(submitted.body.status).toBe('queued');
    expect(world.workerInvocations).toHaveLength(0); // one file still being prepared
    await W.deliverScan(W.scanEvent(W.SUB, created.importId, created.fileIds[1]!, v1));
    expect(world.workerInvocations).toHaveLength(1);
    expect(W.meta(world, created.importId)!.filesPending).toBe(0);
  });

  it.each(Array.from({ length: 12 }, (_, i) => i + 1))(
    '[NFR-034] submit racing the last preparation (interleaving seed %i): the worker is invoked exactly once',
    async (seed) => {
      const created = await W.createImport([
        W.fixtureFile('passport-legacy-rabies.png'),
        W.fixtureFile('stamped-batch.png'),
      ]);
      const v0 = W.uploadFile(world, W.SUB, created, 0);
      const v1 = W.uploadFile(world, W.SUB, created, 1);
      await W.deliverScan(W.scanEvent(W.SUB, created.importId, created.fileIds[0]!, v0));
      world.jitter(seed);
      const [submitted, prepared] = await Promise.all([
        W.submit(created.importId),
        W.deliverScan(W.scanEvent(W.SUB, created.importId, created.fileIds[1]!, v1)),
      ]);
      world.jitter(undefined);
      expect(submitted.statusCode).toBe(200);
      expect(prepared).toEqual({ outcome: 'prepared' });
      expect(world.workerInvocations).toEqual([{ importId: created.importId, continuation: 0 }]);
      const m = W.meta(world, created.importId)!;
      expect(m).toMatchObject({ status: 'queued', filesPending: 0 });
    },
  );

  it('[NFR-034] a failed worker invoke after the trigger is recovered by retry, which triggers again exactly once', async () => {
    const created = await W.createImport([W.fixtureFile('passport-legacy-rabies.png')]);
    await W.uploadAndScan(world, created);
    world.failWorkerInvoke = { times: 1 };
    const submitted = await W.submit(created.importId);
    expect(submitted.statusCode).toBe(200);
    expect(world.workerInvocations).toEqual([]); // the invoke failed, triggeredAt is set
    expect(W.meta(world, created.importId)!.triggeredAt).toBeDefined();
    // the import goes stale (D20), retry resets the trigger and the worker runs
    world.clock.advance(21 * 60_000);
    expect((await W.getView(created.importId)).reason).toBe('processing_timeout');
    const retry = await W.apiRetrying('POST', `/v1/imports/${created.importId}/retry`, {
      headers: W.idem(),
    });
    expect(retry.statusCode).toBe(200);
    expect(world.workerInvocations).toHaveLength(1);
    expect(W.quotaOf(world).importsCounted).toBe(1); // the reservation was kept, not doubled
    await W.runWorker(world, undefined, { extractor: W.fakeExtractor() });
    expect(W.meta(world, created.importId)!.status).toBe('ready_for_review');
    expect(W.quotaOf(world)).toMatchObject({ importsCounted: 1, importsCommitted: 1 });
  });
});

describe('[NFR-012] duplicate scan events', () => {
  it('[NFR-012] the same clean event twice (sequential and concurrent) prepares the file once and triggers once', async () => {
    const created = await W.createImport([W.fixtureFile('passport-legacy-rabies.png')]);
    const version = W.uploadFile(world, W.SUB, created, 0);
    const event = W.scanEvent(W.SUB, created.importId, created.fileIds[0]!, version);
    await W.submit(created.importId);
    const [a, b] = await Promise.all([
      W.deliverScan(event).catch((e: Error) => e),
      W.deliverScan(event).catch((e: Error) => e),
    ]);
    const outcomes = [a, b].map((r) => (r instanceof Error ? r.name : (r as any).outcome));
    expect(outcomes.filter((o) => o === 'prepared')).toHaveLength(1);
    expect(
      outcomes
        .filter((o) => o !== 'prepared')
        .every((o) => ['duplicate', 'ImportFileInProgressError', 'Error'].includes(o)),
    ).toBe(true);
    const again = await W.deliverScan(event);
    expect(again).toEqual({ outcome: 'duplicate' });
    expect(world.workerInvocations).toHaveLength(1);
    expect(W.meta(world, created.importId)!.filesPending).toBe(0);
    expect(W.importItems(world, created.importId, 'FILE#')[0]).toMatchObject({
      status: 'queued',
      pages: 1,
    });
  });

  it('[NFR-012] an event for a discarded import writes nothing and deletes the staging object', async () => {
    const created = await W.createImport([W.fixtureFile('passport-legacy-rabies.png')]);
    const version = W.uploadFile(world, W.SUB, created, 0);
    const view = await W.getView(created.importId);
    const del = await W.api('DELETE', `/v1/imports/${created.importId}`, {
      headers: W.ifMatch(view.version),
    });
    expect(del.statusCode).toBe(204);
    const out = await W.deliverScan(
      W.scanEvent(W.SUB, created.importId, created.fileIds[0]!, version),
    );
    expect(out).toEqual({ outcome: 'gone' });
    expect(world.s3.keys(`imports/`)).toEqual([]);
    expect(world.s3.keys(`uploads/`)).toEqual([]);
    expect(world.workerInvocations).toEqual([]);
  });
});

describe('[FR-126] worker runs (ADR-0019 D2 to D4)', () => {
  it('[FR-126] two concurrent invocations: one claims, pages are extracted once, one notification, quota committed once', async () => {
    const created = await W.createImport([
      W.fixtureFile('passport-legacy-rabies.png'),
      W.fixtureFile('stamped-batch.png'),
    ]);
    await W.uploadAndScan(world, created);
    await W.submit(created.importId);
    const counting = W.countingExtractor(W.fakeExtractor(), async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
    const event = world.workerInvocations[0]!;
    const [a, b] = await Promise.all([
      W.runWorker(world, event, { extractor: counting, requestId: 'req-a' }),
      W.runWorker(world, event, { extractor: counting, requestId: 'req-b' }),
    ]);
    const results = [a, b];
    expect(results.filter((r) => r.outcome === 'finalised')).toHaveLength(1);
    expect(results.filter((r) => r.outcome === 'not_claimed')).toHaveLength(1);
    expect(counting.calls).toHaveLength(2);
    expect(notificationTypes()).toEqual(['import_ready']);
    expect(W.quotaOf(world)).toMatchObject({ importsCounted: 1, importsCommitted: 1, pages: 2 });
  });

  it('[FR-126] a second invocation after the import is finalised changes nothing', async () => {
    const created = await W.importToReview(world, ['passport-legacy-rabies.png']);
    const before = JSON.stringify([...world.table.rows.entries()]);
    const counting = W.countingExtractor(W.fakeExtractor());
    const again = await W.runWorker(
      world,
      { importId: created.importId, continuation: 0 },
      { extractor: counting },
    );
    expect(again.outcome).toBe('not_claimed');
    expect(counting.calls).toEqual([]);
    expect(JSON.stringify([...world.table.rows.entries()])).toBe(before);
  });

  it('[FR-126] lease takeover: a crashed run holds the lease, a run after it expired resumes and extracts only missing pages', async () => {
    const created = await W.createImport(
      ['passport-legacy-rabies.png', 'stamped-batch.png', 'rabies-no-valid-until.png'].map((n) =>
        W.fixtureFile(n as W.FixtureName),
      ),
    );
    await W.uploadAndScan(world, created);
    await W.submit(created.importId);
    const event = world.workerInvocations[0]!;
    // run 1: one page at a time; the write of the second checkpoint fails (a storage error, not a page failure)
    let puts = 0;
    world.before(
      (c) => W.putsPage(c) && (puts += 1) === 2,
      () => {
        throw W.crashError();
      },
    );
    const crashing = W.countingExtractor(W.fakeExtractor());
    await expect(
      W.runWorker(world, event, {
        extractor: crashing,
        requestId: 'req-1',
        env: { IMPORT_PAGE_CONCURRENCY: '1' },
      }),
    ).rejects.toThrow('import worker failed');
    expect(W.meta(world, created.importId)).toMatchObject({
      status: 'processing',
      workerRequestId: 'req-1',
    });
    expect(W.pageResults(world, created.importId)).toHaveLength(1);
    // a run while the lease is live does not claim
    const live = await W.runWorker(world, event, {
      extractor: W.fakeExtractor(),
      requestId: 'req-2',
    });
    expect(live).toMatchObject({ outcome: 'not_claimed' });
    // the same request id (Lambda's own retry) takes over at once; here a different one waits for the lease
    world.clock.advance(17 * 60_000);
    const counting = W.countingExtractor(W.fakeExtractor());
    const taken = await W.runWorker(world, event, { extractor: counting, requestId: 'req-3' });
    expect(taken).toEqual({ outcome: 'finalised', status: 'ready_for_review' });
    expect(counting.calls).toHaveLength(2); // the checkpointed page is not extracted again
    expect(W.meta(world, created.importId)).toMatchObject({
      workerRequestId: 'req-3',
      status: 'ready_for_review',
    });
    expect(W.quotaOf(world)).toMatchObject({ importsCounted: 1, importsCommitted: 1 });
    expect(notificationTypes()).toEqual(['import_ready']);
  });

  it('[FR-126] Lambda retry with the same request id resumes at once and skips checkpointed pages', async () => {
    const created = await W.createImport(
      ['passport-legacy-rabies.png', 'stamped-batch.png'].map((n) =>
        W.fixtureFile(n as W.FixtureName),
      ),
    );
    await W.uploadAndScan(world, created);
    await W.submit(created.importId);
    const event = world.workerInvocations[0]!;
    let puts = 0;
    world.before(
      (c) => W.putsPage(c) && (puts += 1) === 2,
      () => {
        throw W.crashError();
      },
    );
    const crashSecond = W.countingExtractor(W.fakeExtractor());
    await expect(
      W.runWorker(world, event, {
        extractor: crashSecond,
        requestId: 'same',
        env: { IMPORT_PAGE_CONCURRENCY: '1' },
      }),
    ).rejects.toThrow();
    expect(W.pageResults(world, created.importId)).toHaveLength(1);
    const counting = W.countingExtractor(W.fakeExtractor());
    const res = await W.runWorker(world, event, {
      extractor: counting,
      requestId: 'same',
      env: { IMPORT_PAGE_CONCURRENCY: '1' },
    });
    expect(res).toEqual({ outcome: 'finalised', status: 'ready_for_review' });
    expect(counting.calls).toHaveLength(1); // only the page without a checkpoint
  });

  it('[NFR-003] continuation: a run short of time releases the lease and invokes the next run, which resumes; the 4th run finalises', async () => {
    const created = await W.createImport(
      ['passport-legacy-rabies.png', 'stamped-batch.png', 'rabies-no-valid-until.png'].map((n) =>
        W.fixtureFile(n as W.FixtureName),
      ),
    );
    await W.uploadAndScan(world, created);
    await W.submit(created.importId);
    const counting = W.countingExtractor(W.fakeExtractor());
    // one page per run: the clock "remaining" drops under 90 s after each page
    const oneThenShort = (): (() => number) => {
      let c = 0;
      return () => (c++ < 1 ? 900_000 : 10_000);
    };
    const first = await W.runWorker(world, undefined, {
      extractor: counting,
      env: { IMPORT_PAGE_CONCURRENCY: '1' },
      remainingMs: oneThenShort(),
    });
    expect(first).toEqual({ outcome: 'continued', continuation: 1 });
    expect(world.workerInvocations).toEqual([{ importId: created.importId, continuation: 1 }]);
    expect(W.meta(world, created.importId)).toMatchObject({
      status: 'processing',
      continuation: 1,
    });
    expect(W.meta(world, created.importId)!.quotaCommitted).toBeUndefined();
    const callsAfterFirst = counting.calls.length;
    expect(callsAfterFirst).toBeGreaterThanOrEqual(1);
    expect(callsAfterFirst).toBeLessThan(3);

    // a late retry of run 0 can no longer claim (the continuation counter moved on)
    const late = await W.runWorker(
      world,
      { importId: created.importId, continuation: 0 },
      { extractor: counting, requestId: 'late' },
    );
    expect(late.outcome).toBe('not_claimed');

    const second = await W.runWorker(world, undefined, { extractor: counting });
    expect(second).toEqual({ outcome: 'finalised', status: 'ready_for_review' });
    expect(counting.calls).toHaveLength(3); // each page extracted once across the two runs
    expect(W.quotaOf(world)).toMatchObject({ importsCounted: 1, importsCommitted: 1, pages: 3 });
    expect(notificationTypes()).toEqual(['import_ready']);
  });

  it('[NFR-003] the continuation bound: after 3 continuations the next run finalises even when short of time', async () => {
    const created = await W.createImport([
      W.fixtureFile('passport-legacy-rabies.png'),
      W.fixtureFile('stamped-batch.png'),
    ]);
    await W.uploadAndScan(world, created);
    await W.submit(created.importId);
    const counting = W.countingExtractor(W.fakeExtractor());
    const short = (): number => 10_000;
    for (let c = 0; c < 3; c += 1) {
      const r = await W.runWorker(world, undefined, { extractor: counting, remainingMs: short });
      expect(r).toEqual({ outcome: 'continued', continuation: c + 1 });
    }
    expect(counting.calls).toHaveLength(0); // no time was ever enough for a page
    const last = await W.runWorker(world, undefined, { extractor: counting, remainingMs: short });
    // the bound is reached: the run finalises with what it has (no checkpoint = nothing readable)
    expect(last.outcome).toBe('finalised');
    expect(world.workerInvocations).toEqual([]);
    expect(W.meta(world, created.importId)!.status).not.toBe('processing');
  });
});
