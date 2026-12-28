// Tests of the `import-worker` handler (ADR-0019, D2 to D5) [US-044] [US-045] [US-046] [FR-126] [FR-127] [FR-128] [FR-133]
// [NFR-003] [NFR-008] [NFR-029]. The repository is the in-memory `fake-store.ts`; DynamoDB reads outside the import
// partition go through aws-sdk-client-mock. The extractor is the fake one (or a stub): Bedrock is never called.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/consistent-type-imports -- untyped mock inputs and vi.mock factories */
import {
  DynamoDBDocumentClient,
  GetCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTransactSleep } from '../../pets/common.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { recordSpend, recordSpendAndMark, resetSpendCache } from '../ai/spend.ts';
import { readAiRuntimeConfig } from '../../ai-config/read.ts';
import { ExtractorError, type PageExtractor } from '../ai/extractor.ts';
import { setImportWorkerInvoker } from '../trigger.ts';
import { file, fileIdOf, IMPORT_ID, NOW, resetStore, store, SUB } from './fake-store.ts';
import { handler, IMPORT_WORKER_MARKER, setWorkerDeps } from './handler.ts';

vi.mock('../repository.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../repository.ts')>()),
  ...(await import('./fake-store.ts')).storeFunctions,
}));

vi.mock('../ai/spend.ts', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../ai/spend.ts')>();
  const { store: st } = await import('./fake-store.ts');
  return {
    ...orig,
    recordSpend: vi.fn((run: { costMicroUsd: number; pagesBilled: number; modelId: string }) => {
      st().spend.push({ ...run });
      return Promise.resolve(run.costMicroUsd);
    }),
    recordSpendAndMark: vi.fn(
      (run: { costMicroUsd: number; pagesBilled: number; modelId: string }, _cap: number) => {
        st().spend.push({ ...run });
        return Promise.resolve(run.costMicroUsd);
      },
    ),
  };
});
vi.mock('../../ai-config/read.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../ai-config/read.ts')>()),
  readAiRuntimeConfig: vi.fn(() => Promise.resolve({ spendCapMicroUsd: 200_000 })),
}));

const ddb = mockClient(DynamoDBDocumentClient);

const SHA = {
  ident: '1eda43b5df81c5e8146821d0327a3b17716d59c58a54ab3b44141a4462bcee05',
  rabies: '9b9eef14559c3db839dfba2b33a04ae254094345b79c01f8458c49692d991426',
  owner: 'e32612d2a93392bb9f2c1da198de04fa8200fd2428cd07b0c05cc6df76469808',
  stamped: 'd6fd3f76450b54a8d531176e14f3ea5fab2978f1e0b385d9363cb12ec7d2e26e',
  noValidUntil: 'c146d175c6a24391576ade1250b2bb2de87372de94b03c3fe8b63860c040c117',
  passport2: '2317b9971bc6a9694a095462f107b7dcdcd4a3ae17c58cf466c9e67b06669819',
  unavailable: 'b3589ed0470b46ca57719db96c0b2b7ee2e654e70d35f57a046895fbc277b190',
} as const;

const EVENT = { importId: IMPORT_ID, continuation: 0 };
const ctx = (awsRequestId: string): { awsRequestId: string } => ({ awsRequestId });
const noSleep = (): Promise<void> => Promise.resolve();
let reads: string[];
const readPage = (key: string): Promise<Uint8Array> => {
  reads.push(key);
  return Promise.resolve(new Uint8Array([1, 2, 3]));
};

const notificationTypes = (): string[] =>
  ddb
    .commandCalls(TransactWriteCommand)
    .flatMap((c) =>
      (c.args[0].input.TransactItems ?? []).flatMap((i: any) =>
        i.Put?.Item?.type ? [i.Put.Item.type] : [],
      ),
    );

beforeEach(() => {
  ddb.reset();
  ddb.onAnyCommand().resolves({});
  process.env.MAIN_TABLE_NAME = 'main';
  process.env.DOCUMENTS_BUCKET = 'docs';
  setTransactSleep(noSleep);
  resetSpendCache();
  reads = [];
  setWorkerDeps({
    now: () => NOW,
    sleep: noSleep,
    random: () => 0,
    readPage,
    env: { APP_ENV: 'dev' },
  });
});
afterEach(() => {
  expectAllCommandsSafe(ddb);
  setWorkerDeps();
  setImportWorkerInvoker();
});

describe('[NFR-008] module load', () => {
  it('[NFR-008] registers the extractors at load and returns the marker', () => {
    expect(IMPORT_WORKER_MARKER).toBe('imports.extractors-registered');
  });
});

describe('[US-044] 5 files reach review', () => {
  it('[US-044] [FR-126] five fixture files become ready_for_review with proposals, a committed quota and a notification', async () => {
    resetStore([
      file(0, SHA.ident),
      file(1, SHA.rabies),
      file(2, SHA.stamped),
      file(3, SHA.noValidUntil),
      file(4, SHA.passport2),
    ]);
    const res = await handler(EVENT, ctx('rid-1'));
    expect(res).toEqual({ outcome: 'finalised', status: 'ready_for_review' });
    const s = store();
    expect(s.meta.status).toBe('ready_for_review');
    expect(s.pages.size).toBe(5);
    expect(s.proposals.size).toBeGreaterThan(3);
    expect(s.quota).toMatchObject({ counted: 1, committed: 1, pages: 5 });
    expect(s.spend).toEqual([]); // fake: zero usage, no AISPEND write
    expect(Array.isArray(s.meta.groups)).toBe(true);
    expect(notificationTypes()).toEqual(['import_ready']);
  });

  it('[NFR-003] pages run three at a time at most', async () => {
    resetStore([0, 1, 2, 3, 4].map((i) => file(i, SHA.rabies)));
    let active = 0;
    let peak = 0;
    setWorkerDeps({
      now: () => NOW,
      sleep: noSleep,
      env: { APP_ENV: 'dev' },
      readPage: async () => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 5));
        active -= 1;
        return new Uint8Array([1]);
      },
    });
    await handler(EVENT, ctx('rid-1'));
    expect(peak).toBeLessThanOrEqual(3);
    expect(peak).toBeGreaterThan(1);
    expect(store().pages.size).toBe(5);
  });

  it('[US-045] [FR-129] an owner page stores no item (ownerSectionIgnored) and creates no proposal', async () => {
    resetStore([file(0, SHA.owner), file(1, SHA.rabies)]);
    await handler(EVENT, ctx('rid-1'));
    const ownerPage = [...store().pages.values()].find(
      (p) => p.fileId === fileIdOf(store().files[0]!),
    )!;
    expect(ownerPage.items).toEqual([]);
    expect(ownerPage.ownerSectionIgnored).toBe(true);
    expect(store().meta.status).toBe('ready_for_review');
  });
});

describe('[US-046] failures', () => {
  it('[US-046] [FR-133] always-unavailable: 4 attempts per page, then failed and the quota is released', async () => {
    resetStore([file(0, SHA.unavailable)]);
    const res = await handler(EVENT, ctx('rid-1'));
    expect(res).toEqual({ outcome: 'finalised', status: 'failed' });
    const page = [...store().pages.values()][0]!;
    expect(page).toMatchObject({ outcome: 'failed', failReason: 'ai_unavailable', attempts: 4 });
    expect(store().meta).toMatchObject({
      status: 'failed',
      reason: 'all_files_failed',
      quotaReleased: true,
    });
    expect(store().quota.counted).toBe(0);
    expect(store().quota.committed).toBe(0);
    expect(store().proposals.size).toBe(0);
    expect(notificationTypes()).toEqual(['import_failed']);
  });

  it('[US-046] one bad file: partially_completed, the good file counted and committed', async () => {
    resetStore([file(0, SHA.rabies), file(1, SHA.unavailable)]);
    const res = await handler(EVENT, ctx('rid-1'));
    expect(res).toEqual({ outcome: 'finalised', status: 'partially_completed' });
    expect(store().quota).toMatchObject({ counted: 1, committed: 1, pages: 1 });
    expect(store().proposals.size).toBeGreaterThan(0);
    const fileUpdates = ddb
      .commandCalls(UpdateCommand)
      .map((c) => c.args[0].input)
      .filter((i: any) => i.Key.SK.startsWith('FILE#'));
    expect(
      fileUpdates.some((i: any) => i.ExpressionAttributeValues[':r'] === 'all_pages_failed'),
    ).toBe(true);
    expect(notificationTypes()).toEqual(['import_partially_completed']);
  });

  it('[R-12] [FR-123] more than 30 real pages fail the import too_many_pages before any extraction', async () => {
    resetStore([file(0, SHA.rabies, 20), file(1, SHA.rabies, 11)]);
    const res = await handler(EVENT, ctx('rid-1'));
    expect(res).toEqual({ outcome: 'finalised', status: 'failed' });
    expect(store().meta).toMatchObject({ status: 'failed', reason: 'too_many_pages' });
    expect(reads).toHaveLength(0);
    expect(store().pages.size).toBe(0);
    expect(store().quota.counted).toBe(0);
  });

  it('[FR-198] META.limits.maxPages 5 with 6 pages fails too_many_pages', async () => {
    resetStore([file(0, SHA.rabies, 6)], { limits: { maxFiles: 10, maxPages: 5 } });
    await handler(EVENT, ctx('rid-1'));
    expect(store().meta).toMatchObject({ status: 'failed', reason: 'too_many_pages' });
  });

  it('[NFR-016] the fake extractor is refused in prod: the import fails and the quota is released', async () => {
    resetStore([file(0, SHA.rabies)]);
    setWorkerDeps({ now: () => NOW, sleep: noSleep, readPage, env: { APP_ENV: 'prod' } });
    const res = await handler(EVENT, ctx('rid-1'));
    expect(res).toEqual({ outcome: 'finalised', status: 'failed' });
    expect(reads).toHaveLength(0);
    expect(store().quota.counted).toBe(0);
  });

  it('[NFR-029] an unexpected storage error is rethrown neutrally so Lambda retries', async () => {
    resetStore([file(0, SHA.rabies)]);
    const failing: PageExtractor = {
      processor: 'fake',
      extractPage: () => {
        throw new TypeError('boom with secret value');
      },
    };
    setWorkerDeps({
      now: () => NOW,
      sleep: noSleep,
      readPage,
      extractor: failing,
      env: { APP_ENV: 'dev' },
    });
    // a non-ExtractorError from the extractor is retried as fatal and stored as a failed page, not rethrown
    await expect(handler(EVENT, ctx('rid-1'))).resolves.toMatchObject({
      outcome: 'finalised',
      status: 'failed',
    });
    resetStore([file(0, SHA.rabies)]);
    store().afterPut = () => {
      throw Object.assign(new Error('secret table detail'), {
        name: 'ProvisionedThroughputExceededException',
      });
    };
    setWorkerDeps({ now: () => NOW, sleep: noSleep, readPage, env: { APP_ENV: 'dev' } });
    await expect(handler(EVENT, ctx('rid-2'))).rejects.toThrow('import worker failed');
  });
});

describe('[NFR-008] claim and lease (D2)', () => {
  it('[NFR-008] a second invocation with another request id during the lease exits without extracting', async () => {
    resetStore([file(0, SHA.rabies)], {
      status: 'processing',
      workerRequestId: 'rid-A',
      leaseUntil: '2026-12-26T10:10:00.000Z',
    });
    const res = await handler(EVENT, ctx('rid-B'));
    expect(res).toEqual({ outcome: 'not_claimed', reason: 'lease' });
    expect(reads).toHaveLength(0);
    expect(store().meta.status).toBe('processing');
  });

  it('[NFR-008] the same request id takes over (Lambda retry of the same invocation)', async () => {
    resetStore([file(0, SHA.rabies)], {
      status: 'processing',
      workerRequestId: 'rid-A',
      leaseUntil: '2026-12-26T10:10:00.000Z',
    });
    const res = await handler(EVENT, ctx('rid-A'));
    expect(res).toEqual({ outcome: 'finalised', status: 'ready_for_review' });
  });

  it('[NFR-008] an expired lease can be taken over by another request id', async () => {
    resetStore([file(0, SHA.rabies)], {
      status: 'processing',
      workerRequestId: 'rid-A',
      leaseUntil: '2026-12-26T09:00:00.000Z',
    });
    expect((await handler(EVENT, ctx('rid-B'))).outcome).toBe('finalised');
  });

  it('[NFR-008] an invalid event is ignored', async () => {
    resetStore([file(0, SHA.rabies)]);
    expect(await handler({ importId: 'nope' }, ctx('rid-1'))).toEqual({
      outcome: 'not_claimed',
      reason: 'invalid_event',
    });
    expect(store().meta.status).toBe('queued');
  });
});

describe('[NFR-003] continuation (D4)', () => {
  it('[NFR-003] fewer than 90 s left: the run releases the lease, bumps the continuation and invokes itself; the next run does not re-extract done pages', async () => {
    resetStore([0, 1, 2, 3].map((i) => file(i, SHA.rabies)));
    const invoked: unknown[] = [];
    setImportWorkerInvoker((e) => {
      invoked.push(e);
      return Promise.resolve();
    });
    let checks = 0;
    setWorkerDeps({
      now: () => NOW,
      sleep: noSleep,
      readPage,
      env: { APP_ENV: 'dev', IMPORT_PAGE_CONCURRENCY: '1' },
      remainingMs: () => (checks++ < 2 ? 900_000 : 10_000),
    });
    const first = await handler(EVENT, ctx('rid-1'));
    expect(first).toEqual({ outcome: 'continued', continuation: 1 });
    expect(invoked).toEqual([{ importId: IMPORT_ID, continuation: 1 }]);
    expect(store().meta.continuation).toBe(1);
    const doneFirst = store().pages.size;
    expect(doneFirst).toBeGreaterThan(0);
    expect(doneFirst).toBeLessThan(4);

    reads = [];
    setWorkerDeps({ now: () => NOW, sleep: noSleep, readPage, env: { APP_ENV: 'dev' } });
    const second = await handler({ importId: IMPORT_ID, continuation: 1 }, ctx('rid-2'));
    expect(second).toEqual({ outcome: 'finalised', status: 'ready_for_review' });
    expect(reads).toHaveLength(4 - doneFirst);
    expect(store().pages.size).toBe(4);
  });

  it('[NFR-008] a late retry of the older run (continuation 0) cannot claim after the continuation was released', async () => {
    resetStore([file(0, SHA.rabies)], {
      status: 'processing',
      workerRequestId: 'rid-1',
      leaseUntil: '2026-12-26T09:59:00.000Z',
      continuation: 1,
    });
    const res = await handler(EVENT, ctx('rid-1'));
    expect(res).toEqual({ outcome: 'not_claimed', reason: 'lease' });
  });

  it('[NFR-003] no continuation beyond 3: the run finalises with what it has', async () => {
    resetStore(
      [0, 1].map((i) => file(i, SHA.rabies)),
      { continuation: 3 },
    );
    setWorkerDeps({
      now: () => NOW,
      sleep: noSleep,
      readPage,
      env: { APP_ENV: 'dev' },
      remainingMs: () => 1_000,
    });
    const res = await handler({ importId: IMPORT_ID, continuation: 3 }, ctx('rid-9'));
    expect(res.outcome).toBe('finalised');
    expect(store().meta.status).toBe('failed');
  });

  it('[NFR-003] a failing continuation invoke is logged and leaves the import to the stale check', async () => {
    resetStore([0, 1].map((i) => file(i, SHA.rabies)));
    setImportWorkerInvoker(() => Promise.reject(new Error('throttled')));
    setWorkerDeps({
      now: () => NOW,
      sleep: noSleep,
      readPage,
      env: { APP_ENV: 'dev' },
      remainingMs: () => 1_000,
    });
    expect(await handler(EVENT, ctx('rid-1'))).toEqual({ outcome: 'continued', continuation: 1 });
  });
});

describe('[US-046] discard mid-run', () => {
  it('[US-046] a discard that lands during a page stops the run and deletes the page just written', async () => {
    resetStore([0, 1, 2, 3].map((i) => file(i, SHA.rabies)));
    setWorkerDeps({
      now: () => NOW,
      sleep: noSleep,
      readPage,
      env: { APP_ENV: 'dev', IMPORT_PAGE_CONCURRENCY: '1' },
    });
    store().afterPut = (n) => {
      if (n === 1) store().meta.status = 'discarded';
    };
    const res = await handler(EVENT, ctx('rid-1'));
    expect(res).toEqual({ outcome: 'stopped', reason: 'discarded' });
    expect(store().pages.size).toBe(0);
    expect(store().deletes).toHaveLength(1);
    expect(store().proposals.size).toBe(0);
    expect(store().quota.committed).toBe(0);
    expect(notificationTypes()).toEqual([]);
  });

  it('[US-046] a discard during the proposal write deletes the proposals just written', async () => {
    resetStore([file(0, SHA.rabies)]);
    store().afterReplace = () => {
      store().meta.status = 'discarded';
    };
    const res = await handler(EVENT, ctx('rid-1'));
    expect(res).toEqual({ outcome: 'finalised', status: 'stopped' });
    expect(store().proposals.size).toBe(0);
  });
});

describe('[NFR-017] [NFR-031] spend and Bedrock path (stub extractor, never the real one)', () => {
  const MODELS = JSON.stringify([
    {
      modelId: 'eu.amazon.nova-lite-v1:0',
      foundationModelId: 'amazon.nova-lite-v1:0',
      prices: { input: 69_000, output: 276_000, cacheRead: 17_250, cacheWrite: 0 },
      supportsCachePoint: false,
      toolChoice: 'tool',
    },
  ]);
  const stub = (calls: { n: number }): PageExtractor => ({
    processor: 'amazon-bedrock',
    extractPage: () => {
      calls.n += 1;
      return Promise.resolve({
        extraction: { docType: 'other_or_unreadable', items: [] },
        usage: { inputTokens: 1_000_000, outputTokens: 1_000_000 },
      });
    },
  });

  it('[NFR-031] one AISPEND write per run with the run totals (cost from the pinned model prices)', async () => {
    resetStore(
      [0, 1].map((i) => file(i, SHA.rabies)),
      { processor: 'amazon-bedrock' },
    );
    const calls = { n: 0 };
    setWorkerDeps({
      now: () => NOW,
      sleep: noSleep,
      readPage,
      extractor: stub(calls),
      env: { APP_ENV: 'dev', AI_ALLOWED_MODELS: MODELS, AI_SPEND_GUARD_MICRO_USD: '10000000' },
    });
    await handler(EVENT, ctx('rid-1'));
    expect(calls.n).toBe(2);
    expect(store().spend).toHaveLength(1);
    expect(store().spend[0]).toMatchObject({
      modelId: 'eu.amazon.nova-lite-v1:0',
      pagesBilled: 2,
      costMicroUsd: 2 * (69_000 + 276_000),
    });
  });

  it('[NFR-029] spend is recorded with the configured cap; an unreadable config still writes the spend', async () => {
    const run = (): Promise<unknown> => {
      resetStore([file(0, SHA.rabies)], { processor: 'amazon-bedrock' });
      setWorkerDeps({
        now: () => NOW,
        sleep: noSleep,
        readPage,
        extractor: stub({ n: 0 }),
        env: { APP_ENV: 'dev', AI_ALLOWED_MODELS: MODELS, AI_SPEND_GUARD_MICRO_USD: '10000000' },
      });
      return handler(EVENT, ctx('rid-1'));
    };
    vi.mocked(recordSpendAndMark).mockClear();
    vi.mocked(recordSpend).mockClear();
    await run();
    expect(vi.mocked(recordSpendAndMark).mock.calls[0]?.[1]).toBe(200_000);
    vi.mocked(readAiRuntimeConfig).mockRejectedValueOnce(new Error('ddb'));
    await run();
    expect(vi.mocked(recordSpend)).toHaveBeenCalledTimes(1);
    expect(store().spend).toHaveLength(1);
  });

  it('[NFR-031] the spend guard reached fails the page ai_unavailable without a model call', async () => {
    resetStore([file(0, SHA.rabies)], { processor: 'amazon-bedrock' });
    ddb.on(GetCommand).resolves({ Item: { spentMicroUsd: 250_000 } });
    const calls = { n: 0 };
    setWorkerDeps({
      now: () => NOW,
      sleep: noSleep,
      readPage,
      extractor: stub(calls),
      env: { APP_ENV: 'dev', AI_ALLOWED_MODELS: MODELS, AI_SPEND_GUARD_MICRO_USD: '250000' },
    });
    const res = await handler(EVENT, ctx('rid-1'));
    expect(calls.n).toBe(0);
    expect(res).toEqual({ outcome: 'finalised', status: 'failed' });
    expect([...store().pages.values()][0]).toMatchObject({
      failReason: 'ai_unavailable',
      attempts: 1,
    });
    expect(store().spend).toEqual([]);
  });

  it('[CR-007-04] a run that crashes after billing a page still records that page in AISPEND', async () => {
    resetStore(
      [0, 1].map((i) => file(i, SHA.rabies)),
      { processor: 'amazon-bedrock' },
    );
    store().afterPut = (n) => {
      if (n === 2)
        throw Object.assign(new Error('ddb down'), {
          name: 'ProvisionedThroughputExceededException',
        });
    };
    const calls = { n: 0 };
    setWorkerDeps({
      now: () => NOW,
      sleep: noSleep,
      readPage,
      extractor: stub(calls),
      env: {
        APP_ENV: 'dev',
        AI_ALLOWED_MODELS: MODELS,
        AI_SPEND_GUARD_MICRO_USD: '10000000',
        IMPORT_PAGE_CONCURRENCY: '2',
      },
    });
    await expect(handler(EVENT, ctx('rid-1'))).rejects.toThrow('import worker failed');
    expect(store().spend).toHaveLength(1);
    expect(store().spend[0]).toMatchObject({ pagesBilled: 1, costMicroUsd: 69_000 + 276_000 });
  });

  it('[FR-133] a timeout is not retried and maps to ai_timeout; invalid output is retried once', async () => {
    resetStore([file(0, SHA.rabies), file(1, SHA.stamped)]);
    let n = 0;
    const extractor: PageExtractor = {
      processor: 'fake',
      extractPage: (input) => {
        n += 1;
        return Promise.reject(
          input.pageRef.sourceSha256 === SHA.rabies
            ? new ExtractorError('timeout', 'ModelTimeoutException')
            : new ExtractorError('invalid', 'NoToolUse'),
        );
      },
    };
    setWorkerDeps({ now: () => NOW, sleep: noSleep, readPage, extractor, env: { APP_ENV: 'dev' } });
    await handler(EVENT, ctx('rid-1'));
    const pages = [...store().pages.values()];
    expect(pages.find((p) => p.failReason === 'ai_timeout')?.attempts).toBe(1);
    expect(pages.find((p) => p.failReason === 'ai_invalid_output')?.attempts).toBe(2);
    expect(n).toBe(3);
  });
});

describe('[NFR-029] [SC-007-06] operator log events (Logs Insights widget and the FU7-01 alarm key on these names)', () => {
  const capture = async (): Promise<Record<string, any>[]> => {
    const lines: string[] = [];
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: any) => {
      lines.push(String(chunk));
      return true;
    });
    try {
      resetStore([file(0, SHA.rabies)]);
      await handler(EVENT, ctx('rid-1'));
    } finally {
      spy.mockRestore();
    }
    return lines
      .flatMap((l) => l.split('\n'))
      .filter((l) => l.startsWith('{'))
      .map((l) => JSON.parse(l) as Record<string, any>);
  };

  it('[NFR-029] ImportPageExtracted and ImportFinished keep their names and fields', async () => {
    const events = await capture();
    const page = events.find((e) => e.message === 'ImportPageExtracted');
    expect(page).toMatchObject({ importId: IMPORT_ID, page: 1, outcome: 'done', attempts: 1 });
    expect(typeof page?.durationMs).toBe('number');
    expect(typeof page?.fileId).toBe('string');
    const finished = events.find((e) => e.message === 'ImportFinished');
    expect(finished).toMatchObject({
      importId: IMPORT_ID,
      status: 'ready_for_review',
      files: 1,
      filesFailed: 0,
      pagesDone: 1,
      pagesFailed: 0,
      continuation: 0,
    });
    expect(typeof finished?.proposals).toBe('number');
    expect(typeof finished?.durationMs).toBe('number');
  });

  it('[CR-007-11] the skipped and failed lines carry the importId', async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: any) => {
      lines.push(String(chunk));
      return true;
    });
    try {
      resetStore([file(0, SHA.rabies)], { status: 'discarded' });
      await handler(EVENT, ctx('rid-1'));
    } finally {
      spy.mockRestore();
    }
    const skipped = lines
      .join('\n')
      .split('\n')
      .filter((l) => l.includes('ImportWorkerSkipped'));
    expect(skipped.length).toBeGreaterThan(0);
    expect(JSON.parse(skipped[0]!)).toMatchObject({ importId: IMPORT_ID, continuation: 0 });
  });
});

describe('[CL-32] privacy of the logs', () => {
  it('[CL-32] no log line carries a fixture value, a label or an S3 key', async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: any) => {
      lines.push(String(chunk));
      return true;
    });
    resetStore([file(0, SHA.ident, 1, { label: 'Carnet de Mimosa' }), file(1, SHA.rabies)]);
    await handler(EVENT, ctx('rid-1'));
    spy.mockRestore();
    const text = lines.join('\n');
    for (const secret of [
      'Mimosa',
      'Vaxirab',
      'DEMO-RB-0001',
      '250269800000678',
      'Carnet',
      'imports/',
      SUB,
      'Demo Vet',
    ]) {
      expect(text).not.toContain(secret);
    }
  });
});
