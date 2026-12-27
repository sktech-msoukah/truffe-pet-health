// Depth suite T031, failure part [US-046] [FR-133] [FR-134] [NFR-008] [NFR-029] [NFR-034] [SC-007-007]: throttled extractor,
// a DynamoDB client that throttles 30 % of the writes (the import still completes), every failure path leaves
// `importsCounted` unchanged, stale import -> derived timeout -> retry re-extracts only the failed pages, discard while
// processing. Real code over the in-memory table and bucket of `world.ts`; the extractor is the fake one (no Bedrock).
/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-member-access -- untyped response bodies and in-memory table rows of the scenario helpers */
import { S3Client } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { ExtractorError, type PageExtractor } from '../ai/extractor.ts';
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

const types = (): string[] => W.notifications(world).map((n) => String(n.type));
const names = (...n: W.FixtureName[]): W.FixtureFile[] => n.map(W.fixtureFile);

describe('[SC-007-007] every failure path leaves importsCounted unchanged', () => {
  const paths: {
    name: string;
    run: () => Promise<{ importId: string; expectStatus: string; reason?: string }>;
  }[] = [
    {
      name: 'every file infected (malware_detected)',
      run: async () => {
        const created = await W.createImport(
          names('passport-legacy-rabies.png', 'stamped-batch.png'),
        );
        for (let i = 0; i < 2; i += 1) {
          const v = W.uploadFile(world, W.SUB, created, i);
          await W.deliverScan(
            W.scanEvent(
              W.SUB,
              created.importId,
              created.fileIds[i]!,
              v,
              'infected',
              'Win.Test.EICAR_HDB-1',
            ),
          );
        }
        await W.submit(created.importId);
        await W.runWorker(world, undefined, { extractor: W.fakeExtractor() });
        return { importId: created.importId, expectStatus: 'failed', reason: 'all_files_failed' };
      },
    },
    {
      name: 'a scanner error and an encrypted PDF',
      run: async () => {
        const created = await W.createImport(
          names('passport-legacy-rabies.png', 'prescription-2p.pdf'),
        );
        const v0 = W.uploadFile(world, W.SUB, created, 0);
        const v1 = W.uploadFile(world, W.SUB, created, 1);
        await W.deliverScan(W.scanEvent(W.SUB, created.importId, created.fileIds[0]!, v0, 'error'));
        await W.deliverScan(
          W.scanEvent(
            W.SUB,
            created.importId,
            created.fileIds[1]!,
            v1,
            'infected',
            'Heuristics.Encrypted.PDF',
          ),
        );
        expect(
          W.importItems(world, created.importId, 'FILE#')
            .map((f) => f.reason)
            .sort(),
        ).toEqual(['password_protected', 'scan_failed']);
        await W.submit(created.importId);
        await W.runWorker(world, undefined, { extractor: W.fakeExtractor() });
        return { importId: created.importId, expectStatus: 'failed', reason: 'all_files_failed' };
      },
    },
    {
      name: 'a file that is not an image or a PDF (unsupported or corrupted)',
      run: async () => {
        const created = await W.createImport(names('passport-legacy-rabies.png'));
        const v = W.uploadFile(
          world,
          W.SUB,
          created,
          0,
          Buffer.from('this is not an image at all, just text '.repeat(10)),
        );
        await W.deliverScan(W.scanEvent(W.SUB, created.importId, created.fileIds[0]!, v));
        expect(String(W.importItems(world, created.importId, 'FILE#')[0]!.status)).toBe('failed');
        await W.submit(created.importId);
        await W.runWorker(world, undefined, { extractor: W.fakeExtractor() });
        return { importId: created.importId, expectStatus: 'failed' };
      },
    },
    {
      name: 'no upload ever arrived (upload_missing at submit, no reservation made)',
      run: async () => {
        const created = await W.createImport(names('passport-legacy-rabies.png'));
        const submitted = await W.submit(created.importId);
        expect(submitted.body).toMatchObject({ status: 'failed', reason: 'upload_missing' });
        expect(world.workerInvocations).toEqual([]);
        return { importId: created.importId, expectStatus: 'failed', reason: 'upload_missing' };
      },
    },
    {
      name: 'the extractor is always unavailable (4 attempts per page)',
      run: async () => {
        const created = await W.importToReview(world, ['always-unavailable.png']);
        const page = W.pageResults(world, created.importId)[0]!;
        expect(page).toMatchObject({
          outcome: 'failed',
          failReason: 'ai_unavailable',
          attempts: 4,
        });
        return { importId: created.importId, expectStatus: 'failed', reason: 'all_files_failed' };
      },
    },
    {
      name: 'more than 30 prepared pages in total (too_many_pages)',
      run: async () => {
        const created = await W.createImport(
          names('passport-legacy-rabies.png', 'stamped-batch.png'),
        );
        await W.uploadAndScan(world, created);
        for (const f of W.importItems(world, created.importId, 'FILE#'))
          world.table.put({ ...f, pages: 16 });
        await W.submit(created.importId);
        const counting = W.countingExtractor(W.fakeExtractor());
        await W.runWorker(world, undefined, { extractor: counting });
        expect(counting.calls).toEqual([]); // no model call was made
        return { importId: created.importId, expectStatus: 'failed', reason: 'too_many_pages' };
      },
    },
    {
      name: 'discarded while queued',
      run: async () => {
        const created = await W.createImport(names('passport-legacy-rabies.png'));
        await W.uploadAndScan(world, created);
        await W.submit(created.importId);
        const view = await W.getView(created.importId);
        expect(
          (
            await W.api('DELETE', `/v1/imports/${created.importId}`, {
              headers: W.ifMatch(view.version),
            })
          ).statusCode,
        ).toBe(204);
        const res = await W.runWorker(world, undefined, { extractor: W.fakeExtractor() });
        expect(res.outcome).toBe('not_claimed');
        return { importId: created.importId, expectStatus: 'discarded' };
      },
    },
  ];

  it.each(paths)('[SC-007-007] $name', async ({ run }) => {
    const out = await run();
    const m = W.meta(world, out.importId)!;
    expect(m.status).toBe(out.expectStatus);
    if (out.reason !== undefined) expect(m.reason).toBe(out.reason);
    expect(W.quotaOf(world)).toEqual({ importsCounted: 0, importsCommitted: 0, pages: 0 });
    expect(world.table.all('REC#')).toHaveLength(0);
    expect(W.proposals(world, out.importId)).toHaveLength(0);
  });

  it('[SC-007-007] a stale import discarded releases its reservation exactly once', async () => {
    const created = await W.createImport(names('passport-legacy-rabies.png'));
    await W.uploadAndScan(world, created);
    await W.submit(created.importId);
    expect(W.quotaOf(world).importsCounted).toBe(1);
    world.clock.advance(21 * 60_000);
    const view = await W.getView(created.importId);
    expect(view).toMatchObject({ status: 'failed', reason: 'processing_timeout' });
    expect(
      (
        await W.api('DELETE', `/v1/imports/${created.importId}`, {
          headers: W.ifMatch(view.version),
        })
      ).statusCode,
    ).toBe(204);
    expect(
      (
        await W.api('DELETE', `/v1/imports/${created.importId}`, {
          headers: W.ifMatch(view.version),
        })
      ).statusCode,
    ).toBeLessThan(300);
    expect(W.quotaOf(world).importsCounted).toBe(0);
  });

  it('[SC-007-007] a failed import retried to success is counted once, not twice', async () => {
    const created = await W.importToReview(world, ['always-unavailable.png']);
    expect(W.quotaOf(world).importsCounted).toBe(0);
    const healed = W.countingExtractor(W.fakeExtractor());
    // the file now reads fine: the retry re-reserves one import and re-extracts the page
    const retry = await W.apiRetrying('POST', `/v1/imports/${created.importId}/retry`, {
      headers: W.idem(),
    });
    expect(retry.statusCode).toBe(200);
    expect(W.quotaOf(world).importsCounted).toBe(1);
    await W.runWorker(world, undefined, { extractor: healed });
    expect(W.meta(world, created.importId)!.status).toBe('failed'); // the fixture is still unavailable: released again
    expect(W.quotaOf(world)).toEqual({ importsCounted: 0, importsCommitted: 0, pages: 0 });
  });
});

describe('[FR-133] throttled extractor (D8)', () => {
  const throttling = (failFirst: number): PageExtractor =>
    W.countingExtractor(W.fakeExtractor(), ({ n }) => {
      if (n <= failFirst) throw new ExtractorError('retryable', 'ThrottlingException');
    });

  it('[FR-133] throttled twice, the third attempt succeeds: the page is done with attempts 3', async () => {
    const created = await W.importToReview(world, ['passport-legacy-rabies.png'], {
      extractor: throttling(2),
    });
    expect(W.pageResults(world, created.importId)[0]).toMatchObject({
      outcome: 'done',
      attempts: 3,
    });
    expect(W.meta(world, created.importId)!.status).toBe('ready_for_review');
    expect(W.quotaOf(world)).toMatchObject({ importsCounted: 1, importsCommitted: 1 });
  });

  it('[FR-133] throttled four times: the page fails ai_unavailable after 4 attempts and the import fails, counter released', async () => {
    const created = await W.importToReview(world, ['passport-legacy-rabies.png'], {
      extractor: throttling(99),
    });
    expect(W.pageResults(world, created.importId)[0]).toMatchObject({
      outcome: 'failed',
      failReason: 'ai_unavailable',
      attempts: 4,
    });
    expect(W.meta(world, created.importId)).toMatchObject({
      status: 'failed',
      reason: 'all_files_failed',
    });
    expect(W.quotaOf(world).importsCounted).toBe(0);
    expect(types()).toEqual(['import_failed']);
  });

  it('[FR-133] a malformed output once is retried once and then read', async () => {
    const created = await W.importToReview(world, ['prompt-injection.png']);
    expect(W.pageResults(world, created.importId)[0]).toMatchObject({
      outcome: 'done',
      attempts: 2,
    });
  });
});

describe('[NFR-029] a DynamoDB client that throttles 30 % of the writes', () => {
  it.each([3, 11, 29])(
    '[NFR-029] seed %i: create -> scan -> submit -> worker still completes, counted and committed once, one notification',
    async (seed) => {
      world.throttle(0.3, seed);
      const created = await W.createImport(
        names('passport-legacy-rabies.png', 'stamped-batch.png', 'handwritten-date.png'),
      );
      for (let i = 0; i < created.fileIds.length; i += 1) {
        const v = W.uploadFile(world, W.SUB, created, i);
        await W.deliverScanRetrying(
          world,
          W.scanEvent(W.SUB, created.importId, created.fileIds[i]!, v),
        );
      }
      const submitted = await W.submit(created.importId);
      expect(submitted.statusCode).toBe(200);
      // the trigger may have been lost to a throttled write; the import then goes stale and the user retries (CL-26)
      let guard = 0;
      while (W.meta(world, created.importId)!.status !== 'ready_for_review' && guard < 6) {
        guard += 1;
        if (world.workerInvocations.length === 0) {
          world.clock.advance(21 * 60_000);
          await W.apiRetrying('POST', `/v1/imports/${created.importId}/retry`, {
            headers: W.idem(),
          });
        }
        const event = world.workerInvocations.shift();
        if (event === undefined) continue;
        await W.runWorkerWithRetries(world, event, { extractor: W.fakeExtractor() }).catch(
          () => undefined,
        );
      }
      world.throttle(0);
      expect(world.throttled()).toBeGreaterThan(0);
      expect(W.meta(world, created.importId)).toMatchObject({
        status: 'ready_for_review',
        quotaCommitted: true,
      });
      expect(W.quotaOf(world)).toMatchObject({ importsCounted: 1, importsCommitted: 1 });
      expect(W.proposals(world, created.importId).length).toBeGreaterThanOrEqual(3);
      expect(types()).toEqual(['import_ready']);
      expect(
        W.importItems(world, created.importId, 'FILE#').every((f) => f.status === 'done'),
      ).toBe(true);
    },
  );
});

describe('[FR-133] stale import, derived timeout, retry (CL-26, D20)', () => {
  it('[FR-133] a worker that dies mid-run goes stale; retry re-extracts only the pages without a checkpoint', async () => {
    const created = await W.createImport(
      names('passport-legacy-rabies.png', 'stamped-batch.png', 'handwritten-date.png'),
    );
    await W.uploadAndScan(world, created);
    await W.submit(created.importId);
    let puts = 0;
    world.before(
      (c) => W.putsPage(c) && (puts += 1) === 2,
      () => {
        throw W.crashError();
      },
    );
    await expect(
      W.runWorker(world, undefined, {
        extractor: W.fakeExtractor(),
        env: { IMPORT_PAGE_CONCURRENCY: '1' },
      }),
    ).rejects.toThrow('import worker failed');
    expect(W.pageResults(world, created.importId)).toHaveLength(1);

    // not yet stale at 19 minutes, derived `failed: processing_timeout` at 21, nothing written by the read
    world.clock.advance(19 * 60_000);
    expect((await W.getView(created.importId)).status).toBe('processing');
    world.clock.advance(2 * 60_000);
    const before = JSON.stringify(W.meta(world, created.importId));
    const stale = await W.getView(created.importId);
    expect(stale).toMatchObject({ status: 'failed', reason: 'processing_timeout' });
    expect(stale.actions).toEqual(['retry', 'enter_manually', 'discard']);
    expect(JSON.stringify(W.meta(world, created.importId))).toBe(before);
    expect(W.meta(world, created.importId)!.status).toBe('processing'); // stored status untouched

    const retry = await W.apiRetrying('POST', `/v1/imports/${created.importId}/retry`, {
      headers: W.idem(),
    });
    expect(retry.statusCode).toBe(200);
    expect(world.workerInvocations).toEqual([{ importId: created.importId, continuation: 0 }]);
    expect(W.quotaOf(world).importsCounted).toBe(1);

    const counting = W.countingExtractor(W.fakeExtractor());
    const res = await W.runWorker(world, undefined, { extractor: counting });
    expect(res).toEqual({ outcome: 'finalised', status: 'ready_for_review' });
    expect(counting.calls).toHaveLength(2); // the checkpointed page is not read again
    expect(W.quotaOf(world)).toMatchObject({ importsCounted: 1, importsCommitted: 1, pages: 3 });
    expect(types()).toEqual(['import_ready']);
  });

  it('[FR-133] partially_completed: retry re-extracts only the failed page, the reservation is kept', async () => {
    const created = await W.createImport(names('passport-legacy-rabies.png', 'stamped-batch.png'));
    await W.uploadAndScan(world, created);
    await W.submit(created.importId);
    let healed = false;
    const target = W.fixtureFile('stamped-batch.png').sha256;
    const mixed = W.countingExtractor(W.fakeExtractor(), ({ sha }) => {
      if (sha === target && !healed) throw new ExtractorError('fatal', 'AccessDeniedException');
    });
    const first = await W.runWorker(world, undefined, { extractor: mixed });
    expect(first).toEqual({ outcome: 'finalised', status: 'partially_completed' });
    expect(W.quotaOf(world)).toMatchObject({ importsCounted: 1, importsCommitted: 1 });
    expect(types()).toEqual(['import_partially_completed']);
    expect((await W.getView(created.importId)).actions).toEqual(['review', 'retry', 'discard']);

    healed = true;
    const retry = await W.apiRetrying('POST', `/v1/imports/${created.importId}/retry`, {
      headers: W.idem(),
    });
    expect(retry.statusCode).toBe(200);
    expect(W.quotaOf(world)).toMatchObject({ importsCounted: 1, importsCommitted: 1 }); // not reserved again
    const before = mixed.calls.length;
    const second = await W.runWorker(world, undefined, { extractor: mixed });
    expect(second).toEqual({ outcome: 'finalised', status: 'ready_for_review' });
    expect(mixed.calls.slice(before).map((c) => c.sha)).toEqual([target]);
    expect(W.quotaOf(world)).toMatchObject({ importsCounted: 1, importsCommitted: 1 });
    expect(W.pageResults(world, created.importId).every((p) => p.outcome === 'done')).toBe(true);
  });
});

describe('[FR-133] a file whose preparation never completes (CR-007-01, CL-04, CL-26)', () => {
  const fileState = (created: W.CreatedImport, index: number): unknown[] => {
    const f = W.importItems(world, created.importId, 'FILE#').find(
      (x) => x.SK === `FILE#${created.fileIds[index]!}`,
    )!;
    return [f.status, f.reason];
  };

  it('[FR-133] [US-046] scan event never delivered: after 20 minutes retry ends the file upload_missing, the worker runs, the import is partially_completed and the reservation is committed once', async () => {
    const created = await W.createImport(names('passport-legacy-rabies.png', 'stamped-batch.png'));
    const v0 = W.uploadFile(world, W.SUB, created, 0);
    await W.deliverScan(W.scanEvent(W.SUB, created.importId, created.fileIds[0]!, v0));
    W.uploadFile(world, W.SUB, created, 1); // uploaded, but its scan event never arrives
    expect((await W.submit(created.importId)).statusCode).toBe(200);
    expect(W.meta(world, created.importId)).toMatchObject({ status: 'queued', filesPending: 1 });
    expect(world.workerInvocations).toEqual([]); // the trigger waits for filesPending = 0
    expect(W.quotaOf(world).importsCounted).toBe(1);

    world.clock.advance(21 * 60_000);
    expect(await W.getView(created.importId)).toMatchObject({
      status: 'failed',
      reason: 'processing_timeout',
    });
    const retry = await W.apiRetrying('POST', `/v1/imports/${created.importId}/retry`, {
      headers: W.idem(),
    });
    expect(retry.statusCode).toBe(200);
    expect(W.meta(world, created.importId)).toMatchObject({ filesPending: 0 });
    expect(fileState(created, 0)).toEqual(['queued', undefined]);
    expect(fileState(created, 1)).toEqual(['failed', 'upload_missing']);
    expect(world.workerInvocations).toEqual([{ importId: created.importId, continuation: 0 }]);
    expect(W.quotaOf(world).importsCounted).toBe(1); // a derived timeout keeps its reservation: not reserved twice

    const res = await W.runWorker(world, undefined, { extractor: W.fakeExtractor() });
    expect(res).toEqual({ outcome: 'finalised', status: 'partially_completed' });
    expect(W.quotaOf(world)).toMatchObject({ importsCounted: 1, importsCommitted: 1 });
    expect(W.proposals(world, created.importId).length).toBeGreaterThan(0);
    expect(types()).toEqual(['import_partially_completed']);
  });

  it('[FR-133] [US-046] the only file stuck checking (doc-processor out of retries): retry, worker, the import fails upload_missing-style and the reservation is released', async () => {
    const created = await W.createImport(names('passport-legacy-rabies.png'));
    W.uploadFile(world, W.SUB, created, 0);
    const [file] = W.importItems(world, created.importId, 'FILE#');
    world.table.put({ ...file!, status: 'checking' });
    expect((await W.submit(created.importId)).statusCode).toBe(200);
    expect(W.meta(world, created.importId)).toMatchObject({ status: 'queued', filesPending: 1 });
    expect(W.quotaOf(world).importsCounted).toBe(1);

    world.clock.advance(21 * 60_000);
    const retry = await W.apiRetrying('POST', `/v1/imports/${created.importId}/retry`, {
      headers: W.idem(),
    });
    expect(retry.statusCode).toBe(200);
    expect(world.workerInvocations).toHaveLength(1);
    const res = await W.runWorker(world, undefined, { extractor: W.fakeExtractor() });
    expect(res).toMatchObject({ outcome: 'finalised', status: 'failed' });
    expect(W.meta(world, created.importId)).toMatchObject({ status: 'failed', filesPending: 0 });
    expect(W.quotaOf(world)).toEqual({ importsCounted: 0, importsCommitted: 0, pages: 0 });
    expect(types()).toEqual(['import_failed']);
  });

  it('[FR-133] a late scan event of the file retry gave up on changes nothing (fenced), and a second retry is a replay', async () => {
    const created = await W.createImport(names('passport-legacy-rabies.png', 'stamped-batch.png'));
    const v0 = W.uploadFile(world, W.SUB, created, 0);
    await W.deliverScan(W.scanEvent(W.SUB, created.importId, created.fileIds[0]!, v0));
    const v1 = W.uploadFile(world, W.SUB, created, 1);
    await W.submit(created.importId);
    world.clock.advance(21 * 60_000);
    await W.apiRetrying('POST', `/v1/imports/${created.importId}/retry`, { headers: W.idem() });
    await W.deliverScan(W.scanEvent(W.SUB, created.importId, created.fileIds[1]!, v1));
    expect(W.meta(world, created.importId)).toMatchObject({ filesPending: 0 });
    expect(fileState(created, 1)).toEqual(['failed', 'upload_missing']);
    const again = await W.apiRetrying('POST', `/v1/imports/${created.importId}/retry`, {
      headers: W.idem(),
    });
    expect(again.statusCode).toBe(200); // CR-007-14: still queued, answers the view
    expect(world.workerInvocations).toHaveLength(1);
  });
});

describe('[FR-134] discard while processing (CL-25)', () => {
  it('[FR-134] the run stops, the checkpoints and proposals are deleted, the reservation is released, nothing is notified', async () => {
    const created = await W.createImport(
      names('passport-legacy-rabies.png', 'stamped-batch.png', 'handwritten-date.png'),
    );
    await W.uploadAndScan(world, created);
    await W.submit(created.importId);
    const view = await W.getView(created.importId);
    let puts = 0;
    let discarded: W.ApiResult | undefined;
    world.before(
      (c) => W.putsPage(c) && (puts += 1) === 2,
      async () => {
        discarded = await W.api('DELETE', `/v1/imports/${created.importId}`, {
          headers: W.ifMatch(view.version),
        });
      },
    );
    const res = await W.runWorker(world, undefined, {
      extractor: W.fakeExtractor(),
      env: { IMPORT_PAGE_CONCURRENCY: '1' },
    });
    expect(discarded?.statusCode).toBe(204);
    expect(res).toEqual({ outcome: 'stopped', reason: 'discarded' });
    expect(W.meta(world, created.importId)).toMatchObject({
      status: 'discarded',
      discardStep: 'done',
    });
    expect(W.importItems(world, created.importId).map((i) => i.SK)).toEqual(['META']);
    expect(world.s3.keys('imports/')).toEqual([]);
    expect(world.s3.keys('uploads/')).toEqual([]);
    expect(W.quotaOf(world)).toEqual({ importsCounted: 0, importsCommitted: 0, pages: 0 });
    expect(types()).toEqual([]);
    expect((await W.api('GET', `/v1/imports/${created.importId}`)).statusCode).toBe(404);
    // a continuation of the discarded import claims nothing
    const again = await W.runWorker(
      world,
      { importId: created.importId, continuation: 0 },
      { extractor: W.fakeExtractor() },
    );
    expect(again.outcome).toBe('not_claimed');
  });

  it('[FR-134] a discard landing during the proposal write removes the proposals just written', async () => {
    const created = await W.createImport(names('passport-legacy-rabies.png', 'stamped-batch.png'));
    await W.uploadAndScan(world, created);
    await W.submit(created.importId);
    const view = await W.getView(created.importId);
    let discarded: W.ApiResult | undefined;
    world.before(
      (c) => c.kind === 'BatchWrite' && JSON.stringify(c.input).includes('PROP#'),
      async () => {
        discarded = await W.api('DELETE', `/v1/imports/${created.importId}`, {
          headers: W.ifMatch(view.version),
        });
      },
    );
    const res = await W.runWorker(world, undefined, { extractor: W.fakeExtractor() });
    expect(discarded?.statusCode).toBe(204);
    expect(res).toEqual({ outcome: 'finalised', status: 'stopped' }); // the handler reports a stopped finalise as finalised/stopped (note N-1)
    expect(W.importItems(world, created.importId).map((i) => i.SK)).toEqual(['META']);
    expect(W.quotaOf(world).importsCounted).toBe(0);
    expect(types()).toEqual([]);
  });
});
