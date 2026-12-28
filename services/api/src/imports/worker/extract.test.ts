// Tests of the page queue and the page extraction [US-044] [US-045] [FR-127] [FR-128] [FR-133] [NFR-003] [NFR-008].
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/consistent-type-imports -- untyped mock inputs and vi.mock factories */
import { OWNER_EMAIL, OWNER_PHONE } from '../../../../../tests/fixtures/imports/owner-strings.ts';
import { looksPersonal, scrubField } from '../aggregate/scrub.ts';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ExtractorError } from '../ai/extractor.ts';
import { FakePageExtractor } from '../ai/fake.ts';
import { resetSpendCache } from '../ai/spend.ts';
import type { ClaimedRun } from './claim.ts';
import {
  allowedModelsFromEnv,
  CONTINUATION_THRESHOLD_MS,
  ExtractRunFailure,
  extractPages,
  isEligibleFile,
  pageConcurrencyFromEnv,
  pageSortKey,
  planPages,
  s3PageReader,
  spendGuardFromEnv,
  storedItems,
  totalPages,
  type ExtractDeps,
} from './extract.ts';
import { file, fileIdOf, IMPORT_ID, NOW, resetStore, store, SUB } from './fake-store.ts';

vi.mock('../repository.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../repository.ts')>()),
  ...(await import('./fake-store.ts')).storeFunctions,
}));

const RABIES = '9b9eef14559c3db839dfba2b33a04ae254094345b79c01f8458c49692d991426';
const s3 = mockClient(S3Client);

function runOf(files: any[], requestId = 'rid-1'): ClaimedRun {
  resetStore(files, {
    status: 'processing',
    workerRequestId: requestId,
    leaseUntil: '2026-12-26T10:16:00.000Z',
  });
  return {
    importId: IMPORT_ID,
    sub: SUB,
    requestId,
    continuation: 0,
    meta: { ...store().meta },
    files,
  };
}
const deps = (over: Partial<ExtractDeps> = {}): ExtractDeps => ({
  extractor: new FakePageExtractor(),
  readPage: () => Promise.resolve(new Uint8Array([1])),
  sleep: () => Promise.resolve(),
  random: () => 0,
  now: () => NOW,
  remainingMs: () => 900_000,
  allowedModels: [],
  spendGuardMicroUsd: 250_000,
  concurrency: 3,
  ...over,
});

beforeEach(() => {
  s3.reset();
  resetSpendCache();
  process.env.DOCUMENTS_BUCKET = 'docs';
  process.env.MAIN_TABLE_NAME = 'main';
});

describe('[FR-133] page plan', () => {
  it('[FR-133] plans every page of every prepared file, skips done checkpoints and failed ones of this attempt cycle, keeps reset ones', () => {
    const f = file(0, RABIES, 3);
    const run = runOf([f]);
    const id = fileIdOf(f);
    const plan = planPages(run, [
      { SK: `PAGE#${id}#001`, outcome: 'done' },
      { SK: `PAGE#${id}#002`, outcome: 'failed', attempts: 4 },
      { SK: `PAGE#${id}#003`, outcome: 'failed', attempts: 0 },
    ]);
    expect(plan.map((p) => p.page)).toEqual([3]);
    expect(planPages(run, []).map((p) => p.page)).toEqual([1, 2, 3]);
  });

  it('[FR-133] image keys: the import rendition of an upload, the 006 vault page of a vault source', () => {
    const upload = file(0, RABIES, 1);
    const vault = file(1, '', 2, { source: 'vault', docId: '7K2M3N4P5Q6R7S8T9V0W1X2Y3Z' });
    const plan = planPages(runOf([upload, vault]), []);
    expect(plan[0]!.imageKey).toBe(`imports/${SUB}/${IMPORT_ID}/${fileIdOf(upload)}/pages/1.webp`);
    expect(plan[1]!.imageKey).toBe(`vault/${SUB}/7K2M3N4P5Q6R7S8T9V0W1X2Y3Z/pages/1.webp`);
    expect(plan).toHaveLength(3);
  });

  it('[FR-123] files failed at preparation or still uploading are not eligible; the page total counts eligible files only', () => {
    expect(isEligibleFile(file(0, RABIES, 2))).toBe(true);
    expect(
      isEligibleFile(file(0, RABIES, 2, { status: 'failed', reason: 'malware_detected' })),
    ).toBe(false);
    expect(
      isEligibleFile(file(0, RABIES, 2, { status: 'failed', reason: 'all_pages_failed' })),
    ).toBe(true);
    expect(isEligibleFile(file(0, '', 0, { status: 'uploading' }))).toBe(false);
    expect(
      totalPages([
        file(0, RABIES, 20),
        file(1, RABIES, 11),
        file(2, RABIES, 5, { status: 'failed', reason: 'corrupted' }),
      ]),
    ).toBe(31);
  });

  it('[FR-133] the PAGE# sort key pads the page to 3 digits', () => {
    expect(pageSortKey({ fileId: 'F', page: 7 })).toBe('PAGE#F#007');
  });
});

describe('[FR-129] stored page content', () => {
  const item = (value: string, name = 'product'): unknown => ({
    kind: 'vaccination',
    fields: {
      [name]: { status: 'found', value, confidence: 'high' },
      date: { status: 'found', value: '2026-03-01' },
    },
  });

  it('[FR-129] an owner page keeps no item', () => {
    expect(storedItems('owner', [item('x')])).toEqual({ items: [], ownerSectionIgnored: true });
  });

  it('[FR-129] an email or a phone looking value is cleared to not_found; a batch of digits is kept', () => {
    const out = storedItems('vaccination', [
      item('jean@example.org'),
      item('+33 6 12 34 56 78'),
      item('0612345678', 'batch'),
      item('Vaxirab'),
    ]);
    const fields = (out.items as any[]).map((i) => i.fields);
    expect(fields[0].product).toEqual({ status: 'not_found' });
    expect(fields[1].product).toEqual({ status: 'not_found' });
    expect(fields[2].batch.value).toBe('0612345678');
    expect(fields[3].product.value).toBe('Vaxirab');
    expect(out.ownerSectionIgnored).toBe(false);
  });

  it('[FR-127] raw dd.mm.yyyy dates starting with 0 are kept in date fields; a phone in a free-text field is still cleared', () => {
    const out = storedItems('rabies_vaccination', [
      {
        kind: 'rabies_vaccination',
        fields: {
          date: { status: 'found', value: '01.02.2026' },
          validFrom: { status: 'found', value: '05-03-2026' },
          validUntil: { status: 'found', value: '09.05.2027' },
          notes: { status: 'found', value: '06 12 34 56 78' },
        },
      },
    ]);
    const f = (out.items as any[])[0].fields;
    expect(f.date.value).toBe('01.02.2026');
    expect(f.validFrom.value).toBe('05-03-2026');
    expect(f.validUntil.value).toBe('09.05.2027');
    expect(f.notes).toEqual({ status: 'not_found' });
  });

  it('[FR-127] [FR-128] the fake extractor and the worker path keep validUntil of passport-legacy-rabies.png', async () => {
    const run = runOf([file(0, RABIES)]);
    await extractPages(run, planPages(run, []), deps());
    const page = [...store().pages.values()][0] as { items: any[] };
    const rabies = page.items.find((i) => i.kind === 'rabies_vaccination');
    expect(rabies.fields.validUntil.status).toBe('found');
    expect(rabies.fields.validUntil.value).toBe('09.05.2027');
  });
});

describe('[NFR-021] [SEC-007-04] one scrub for the worker and the aggregation', () => {
  it('the stored items and the aggregation clear exactly what looksPersonal flags (owner-strings fixtures)', () => {
    const item = (value: string): unknown => ({
      kind: 'vaccination',
      fields: { product: { status: 'found', value } },
    });
    const samples = [
      'zephyrine.quillfeather@example.invalid',
      '+00 555 010 0199',
      '+33 6 12 34 56 78',
      'Vaxirab',
    ];
    for (const v of samples) {
      const stored = (storedItems('vaccination', [item(v)]).items as any[])[0].fields.product;
      const scrubbed = scrubField('product', { status: 'found', value: v });
      expect(stored.status === 'not_found').toBe(looksPersonal('product', v));
      expect(scrubbed.status === 'not_found').toBe(looksPersonal('product', v));
    }
    expect(looksPersonal('product', OWNER_EMAIL)).toBe(true);
    expect(looksPersonal('product', OWNER_PHONE)).toBe(true);
  });
});

describe('[FR-149] [FR-197] pinned model settings', () => {
  const capture = (): {
    seen: Record<string, unknown>[];
    extractor: ExtractDeps['extractor'];
  } => {
    const seen: Record<string, unknown>[] = [];
    const fake = new FakePageExtractor();
    return {
      seen,
      extractor: {
        processor: 'fake' as const,
        extractPage: (...args: Parameters<FakePageExtractor['extractPage']>) => {
          seen.push({ ...args[1] });
          return fake.extractPage(...args);
        },
      },
    };
  };
  it('passes META.modelSettings to the extractor', async () => {
    const run = runOf([file(0, RABIES)]);
    run.meta.modelSettings = { maxOutputTokens: 3000, temperature: 0.3, timeoutSeconds: 90 };
    const { seen, extractor } = capture();
    await extractPages(run, planPages(run, []), deps({ extractor }));
    expect(seen[0]).toMatchObject({ maxOutputTokens: 3000, temperature: 0.3, timeoutMs: 90_000 });
  });
  it('defaults to 2000 / 0 / 60 s when absent', async () => {
    const run = runOf([file(0, RABIES)]);
    const { seen, extractor } = capture();
    await extractPages(run, planPages(run, []), deps({ extractor }));
    expect(seen[0]).toMatchObject({ maxOutputTokens: 2000, temperature: 0, timeoutMs: 60_000 });
  });
});

describe('[NFR-003] queue', () => {
  it('[NFR-003] runs the whole plan and sends one progress update per batch of three pages', async () => {
    const files = [0, 1, 2, 3, 4, 5].map((i) => file(i, RABIES));
    const run = runOf(files);
    const out = await extractPages(run, planPages(run, []), deps());
    expect(out.stopped).toBe('done');
    expect(out.outcomes).toHaveLength(6);
    expect(store().pages.size).toBe(6);
    expect(store().progress).toBe(2);
    expect(out.billedPages).toBe(0);
    expect(out.costMicroUsd).toBe(0);
  });

  it('[NFR-008] a run that no longer owns the import stops before extracting', async () => {
    const run = runOf([file(0, RABIES)]);
    store().meta.workerRequestId = 'someone-else';
    const out = await extractPages(run, planPages(run, []), deps());
    expect(out.stopped).toBe('lost');
    expect(store().pages.size).toBe(0);
  });

  it('[NFR-003] [CR-007-05] the plan is left for a continuation when under 270 s remain (one page worst case is 255 s)', async () => {
    expect(CONTINUATION_THRESHOLD_MS).toBe(270_000);
    const run = runOf([0, 1, 2].map((i) => file(i, RABIES)));
    const out = await extractPages(run, planPages(run, []), deps({ remainingMs: () => 269_999 }));
    expect(out.stopped).toBe('time');
    expect(out.outcomes).toHaveLength(0);
    const again = await extractPages(run, planPages(run, []), deps({ remainingMs: () => 270_000 }));
    expect(again.stopped).toBe('done');
    expect(again.outcomes).toHaveLength(3);
  });

  it('[CR-007-04] a failing lane stops the other lanes and the error carries what was already done', async () => {
    const files = [0, 1, 2, 3, 4, 5].map((i) => file(i, RABIES));
    const run = runOf(files);
    store().afterPut = (n) => {
      if (n === 1)
        throw Object.assign(new Error('ddb down'), {
          name: 'ProvisionedThroughputExceededException',
        });
    };
    const calls = { n: 0 };
    const extractor = {
      processor: 'fake' as const,
      extractPage: (...args: Parameters<FakePageExtractor['extractPage']>) => {
        calls.n += 1;
        return new FakePageExtractor().extractPage(...args);
      },
    };
    const err = await extractPages(
      run,
      planPages(run, []),
      deps({ extractor, concurrency: 2 }),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ExtractRunFailure);
    expect((err as ExtractRunFailure).cause).toMatchObject({
      name: 'ProvisionedThroughputExceededException',
    });
    expect(calls.n).toBeLessThanOrEqual(2); // the second lane finishes its page in flight and starts no other
    expect((err as ExtractRunFailure).summary.outcomes.length).toBeLessThanOrEqual(1);
  });

  it('[CR-007-18] a page whose retries are cut short by the lane abort is not checkpointed, so the retry re-extracts it', async () => {
    const files = [file(0, RABIES), file(1, RABIES)];
    const run = runOf(files);
    store().afterPut = (n) => {
      if (n === 1)
        throw Object.assign(new Error('ddb down'), {
          name: 'ProvisionedThroughputExceededException',
        });
    };
    let call = 0;
    const extractor = {
      processor: 'fake' as const,
      extractPage: async (...args: Parameters<FakePageExtractor['extractPage']>) => {
        call += 1;
        if (call === 1) return new FakePageExtractor().extractPage(...args);
        await new Promise((r) => setTimeout(r, 30)); // fails after lane 1 aborted the run
        throw new ExtractorError('retryable', 'ThrottlingException');
      },
    };
    const plan = planPages(run, []);
    const err = await extractPages(run, plan, deps({ extractor, concurrency: 2 })).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ExtractRunFailure);
    expect((err as ExtractRunFailure).summary.outcomes.some((o) => o.outcome === 'failed')).toBe(
      false,
    );
    const secondKey = pageSortKey(plan[1]!);
    expect(store().pages.has(secondKey)).toBe(false);
    // the next run plans it again (no checkpoint)
    expect(planPages(run, [...store().pages.values()]).map(pageSortKey)).toContain(secondKey);
  });

  it('[FR-133] a page image that cannot be read fails the page ai_unavailable (attempts 0), the run goes on', async () => {
    const run = runOf([file(0, RABIES), file(1, RABIES)]);
    let n = 0;
    const out = await extractPages(
      run,
      planPages(run, []),
      deps({
        readPage: () =>
          n++ === 0 ? Promise.reject(new Error('NoSuchKey')) : Promise.resolve(new Uint8Array([1])),
        concurrency: 1,
      }),
    );
    expect(out.outcomes.map((o) => o.outcome)).toEqual(['failed', 'done']);
  });
});

describe('[FR-133] env config and the page reader', () => {
  it('[FR-133] AI_ALLOWED_MODELS is parsed; garbage or missing gives no model', () => {
    expect(allowedModelsFromEnv({ AI_ALLOWED_MODELS: '[{"modelId":"eu.x"}]' })).toHaveLength(1);
    expect(allowedModelsFromEnv({ AI_ALLOWED_MODELS: '{bad' })).toEqual([]);
    expect(allowedModelsFromEnv({})).toEqual([]);
    expect(allowedModelsFromEnv({ AI_ALLOWED_MODELS: '{"a":1}' })).toEqual([]);
  });

  it('[NFR-003] page concurrency defaults to 3 and is capped at 5; the spend guard defaults to 250,000', () => {
    expect(pageConcurrencyFromEnv({})).toBe(3);
    expect(pageConcurrencyFromEnv({ IMPORT_PAGE_CONCURRENCY: '2' })).toBe(2);
    expect(pageConcurrencyFromEnv({ IMPORT_PAGE_CONCURRENCY: '40' })).toBe(5);
    expect(pageConcurrencyFromEnv({ IMPORT_PAGE_CONCURRENCY: 'x' })).toBe(3);
    expect(spendGuardFromEnv({})).toBe(250_000);
    expect(spendGuardFromEnv({ AI_SPEND_GUARD_MICRO_USD: '10000000' })).toBe(10_000_000);
  });

  it('[FR-133] the page reader gets the object from the documents bucket', async () => {
    s3.on(GetObjectCommand).resolves({
      Body: { transformToByteArray: () => Promise.resolve(new Uint8Array([9])) } as any,
    });
    expect(await s3PageReader(new S3Client({}))('imports/k')).toEqual(new Uint8Array([9]));
    expect((s3.commandCalls(GetObjectCommand)[0]!.args[0].input as any).Bucket).toBe('docs');
    s3.on(GetObjectCommand).resolves({});
    await expect(s3PageReader(new S3Client({}))('imports/k')).rejects.toThrow();
  });
});
