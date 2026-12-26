// Tests of the upload request (006-A; CL-01 to CL-04, CL-08, CL-12) [US-042] [FR-114] [FR-115] [FR-120] [NFR-010] [NFR-034].
import { DynamoDBDocumentClient, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { UploadRequestSchema, type UploadRequest } from '@truffe-pet-health/shared/api/documents';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAppLimitsCache } from '../platform/app-config.ts';
import { idFromKey } from '../platform/deterministic-id.ts';
import { setTransactSleep } from '../pets/common.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';

const h = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock('@aws-sdk/s3-presigned-post', () => ({ createPresignedPost: h.post }));

import { setDocumentsClock } from './clock.ts';
import {
  NOW,
  OTHER_SUB,
  PET,
  PET2,
  SUB,
  canceled,
  counters,
  docItem,
  petMeta,
  profile,
  serve,
} from './test-helpers.ts';
import { requestUploads } from './uploads.ts';

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => {
  expectAllCommandsSafe(ddb);
  setDocumentsClock(undefined);
});

const KEY = 'key-0123456789abcdef';
const docId = (i: number): string => idFromKey(SUB, 'document', `${KEY}#${i}`);
const file = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  mime: 'application/pdf',
  sizeBytes: 1000,
  title: 'Carnet',
  docType: 'vaccination_record',
  petIds: [PET],
  ...over,
});
const request = (...files: Record<string, unknown>[]): UploadRequest =>
  UploadRequestSchema.parse({ files });
const run = (req: UploadRequest, sub = SUB) =>
  requestUploads({ sub, idempotencyKey: KEY, request: req });
const tx = () => ddb.commandCalls(TransactWriteCommand)[0]?.args[0].input.TransactItems;

let store: Map<string, Record<string, unknown>>;
const seed = (extra: Record<string, unknown>[] = [], counter = counters()): void => {
  store = serve(ddb, [
    profile(),
    petMeta(),
    petMeta({ PK: `PET#${PET2}`, name: 'Mina' }),
    counter,
    ...extra,
  ]);
};

beforeEach(() => {
  ddb.reset();
  resetAppLimitsCache();
  h.post
    .mockReset()
    .mockImplementation((_c: unknown, o: { Key: string }) =>
      Promise.resolve({ url: 'https://s3.example', fields: { key: o.Key } }),
    );
  setTransactSleep(() => Promise.resolve());
  setDocumentsClock(() => NOW);
  process.env.MAIN_TABLE_NAME = 'main';
  process.env.DOCUMENTS_BUCKET = 'docs';
  ddb.on(TransactWriteCommand).resolves({});
  seed();
});

describe('[US-042] upload request (006-A)', () => {
  it('[FR-114] one pending document per file, ids from the Idempotency-Key, one presigned POST each', async () => {
    const out = await run(
      request(file(), file({ title: 'Autre', mime: 'image/png', sizeBytes: 2000 })),
    );
    expect(out.replay).toBe(false);
    expect(out.response.documents.map((d) => d.docId)).toEqual([docId(0), docId(1)]);
    expect(
      out.response.documents.every((d) => d.status === 'pending_upload' && d.upload !== undefined),
    ).toBe(true);
    expect(out.response.usage).toEqual({ usedBytes: 0, quotaBytes: 524_288_000 });
    const keysPosted = h.post.mock.calls.map((c) => (c[1] as { Key: string }).Key);
    expect(keysPosted).toEqual([
      `uploads/${SUB}/docs/${docId(0)}`,
      `uploads/${SUB}/docs/${docId(1)}`,
    ]);
  });

  it('[FR-114] a single transaction: ConditionCheck on each distinct pet, then create-if-not-exists puts', async () => {
    await run(request(file({ petIds: [PET, PET2] }), file({ petIds: [PET] })));
    const items = tx()!;
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(1);
    expect(items).toHaveLength(2 + 2);
    expect(items.slice(0, 2).map((i) => i.ConditionCheck!.Key)).toEqual([
      { PK: `PET#${PET}`, SK: 'META' },
      { PK: `PET#${PET2}`, SK: 'META' },
    ]);
    expect(items[0]!.ConditionCheck!.ConditionExpression).toBe(
      '#ownerId = :sub AND #status = :active',
    );
    expect(items[2]!.Put!.ConditionExpression).toBe('attribute_not_exists(PK)');
    expect(items[2]!.Put!.Item).toMatchObject({
      PK: `USER#${SUB}`,
      SK: `DOC#${docId(0)}`,
      status: 'pending_upload',
      declaredMime: 'application/pdf',
      declaredSize: 1000,
      sortDate: '2026-12-26',
      createdLocalDate: '2026-12-26',
      expiresAt: Math.floor(NOW.getTime() / 1000) + 86_400,
    });
  });

  it('[FR-115] an account-level document (no pet) needs no pet check', async () => {
    await run(request(file({ petIds: [] })));
    expect(tx()!).toHaveLength(1);
    expect(tx()![0]!.Put).toBeDefined();
  });

  it('[FR-115] sortDate is the document date, else the owner local date (Europe/Paris, not UTC)', async () => {
    setDocumentsClock(() => new Date('2026-12-26T23:30:00.000Z'));
    await run(request(file({ docDate: '2026-12-01' }), file()));
    const puts = tx()!
      .filter((i) => i.Put !== undefined)
      .map((i) => i.Put!.Item!);
    expect(puts[0]).toMatchObject({
      sortDate: '2026-12-01',
      docDate: '2026-12-01',
      createdLocalDate: '2026-12-27',
    });
    expect(puts[1]).toMatchObject({ sortDate: '2026-12-27', createdLocalDate: '2026-12-27' });
  });

  it('[FR-115] a document date after the owner today is date_in_future', async () => {
    await expect(run(request(file({ docDate: '2026-12-28' })))).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { issues: [{ path: ['body', 'files', 0, 'docDate'], code: 'date_in_future' }] },
    });
    expect(tx()).toBeUndefined();
  });

  it('[FR-114] a pet of another account is 404 and nothing is written', async () => {
    store.set(`PET#${PET}|META`, petMeta({ ownerId: OTHER_SUB }));
    await expect(run(request(file()))).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(tx()).toBeUndefined();
  });

  it('[FR-114] [CL-12] an archived pet refuses uploads (409 pet_not_active)', async () => {
    store.set(`PET#${PET}|META`, petMeta({ status: 'deceased' }));
    await expect(run(request(file()))).rejects.toMatchObject({
      code: 'RESOURCE_READ_ONLY',
      details: { reason: 'pet_not_active' },
    });
  });

  it('[FR-114] a pet archived between the check and the transaction is mapped from the cancellation', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejects(
        canceled([
          { code: 'ConditionalCheckFailed', item: petMeta({ status: 'rehomed' }) },
          { code: 'None' },
        ]),
      );
    await expect(run(request(file()))).rejects.toMatchObject({
      details: { reason: 'pet_not_active' },
    });
    ddb
      .on(TransactWriteCommand)
      .rejects(
        canceled([
          { code: 'ConditionalCheckFailed', item: petMeta({ status: 'deleting' }) },
          { code: 'None' },
        ]),
      );
    await expect(run(request(file()))).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('[FR-120] quota fast refusal (CL-08)', () => {
  it('[FR-120] refuses with LIMIT_REACHED storage_quota and the figures when used + requested exceeds the quota', async () => {
    seed(
      [{ PK: 'CONFIG#app', SK: 'CURRENT', storageQuotaBytes: 2500 }],
      counters({ storageBytesUsed: 2000 }),
    );
    await expect(run(request(file({ sizeBytes: 600 })))).rejects.toMatchObject({
      code: 'LIMIT_REACHED',
      details: { limit: 'storage_quota', usedBytes: 2000, quotaBytes: 2500, requestedBytes: 600 },
    });
    expect(tx()).toBeUndefined();
  });

  it('[FR-120] the quota is re-read uncached before refusing: an operator who raised it is seen', async () => {
    let quota = 1000;
    ddb.on(TransactWriteCommand).resolves({});
    serve(ddb, [profile(), petMeta(), counters({ storageBytesUsed: 900 })]);
    const { GetCommand } = await import('@aws-sdk/lib-dynamodb');
    ddb.on(GetCommand).callsFake((input: { Key: { PK: string; SK: string } }) => {
      if (input.Key.PK === 'CONFIG#app') {
        const item = { storageQuotaBytes: quota };
        quota = 5000; // the second read (fresh) sees the raised value
        return { Item: item };
      }
      if (input.Key.SK === 'COUNTERS') return { Item: { storageBytesUsed: 900 } };
      if (input.Key.SK === 'PROFILE') return { Item: profile() };
      return { Item: petMeta() };
    });
    const out = await run(request(file({ sizeBytes: 500 })));
    expect(out.response.usage.quotaBytes).toBe(5000);
  });

  it('[FR-120] exactly the quota is accepted', async () => {
    seed(
      [{ PK: 'CONFIG#app', SK: 'CURRENT', storageQuotaBytes: 1000 }],
      counters({ storageBytesUsed: 500 }),
    );
    await expect(run(request(file({ sizeBytes: 500 })))).resolves.toMatchObject({ replay: false });
  });
});

describe('[NFR-034] idempotent replay (CL-01, CL-26)', () => {
  it('[NFR-034] the same key answers the stored documents, re-issues forms only for pending ones, writes nothing', async () => {
    seed([
      docItem({
        SK: `DOC#${docId(0)}`,
        docId: docId(0),
        status: 'pending_upload',
        declaredMime: 'application/pdf',
        declaredSize: 1000,
      }),
      docItem({
        SK: `DOC#${docId(1)}`,
        docId: docId(1),
        status: 'processing',
        processingStartedAt: NOW.toISOString(),
        declaredMime: 'application/pdf',
        declaredSize: 1000,
      }),
    ]);
    const out = await run(request(file(), file()));
    expect(out.replay).toBe(true);
    expect(out.response.documents[0]).toMatchObject({
      docId: docId(0),
      status: 'pending_upload',
      upload: { url: 'https://s3.example' },
    });
    expect(out.response.documents[1]).toEqual({ docId: docId(1), status: 'processing' });
    expect(tx()).toBeUndefined();
  });

  it('[NFR-034] a replay is answered even when the quota is full now (no quota decision on a replay)', async () => {
    seed(
      [
        { PK: 'CONFIG#app', SK: 'CURRENT', storageQuotaBytes: 100 },
        docItem({
          SK: `DOC#${docId(0)}`,
          docId: docId(0),
          status: 'pending_upload',
          declaredMime: 'application/pdf',
          declaredSize: 1000,
        }),
      ],
      counters({ storageBytesUsed: 100 }),
    );
    await expect(run(request(file()))).resolves.toMatchObject({ replay: true });
  });

  it('[NFR-034] a racing duplicate (a DOC# put fails with the same owner) is a replay too', async () => {
    ddb.on(TransactWriteCommand).rejects(
      canceled([
        { code: 'None' },
        {
          code: 'ConditionalCheckFailed',
          item: docItem({
            status: 'pending_upload',
            docId: docId(0),
            SK: `DOC#${docId(0)}`,
            declaredMime: 'application/pdf',
            declaredSize: 1000,
          }),
        },
      ]),
    );
    store.set(
      `USER#${SUB}|DOC#${docId(0)}`,
      docItem({
        status: 'pending_upload',
        docId: docId(0),
        SK: `DOC#${docId(0)}`,
        declaredMime: 'application/pdf',
        declaredSize: 1000,
      }),
    );
    const out = await run(request(file()));
    expect(out.replay).toBe(true);
  });

  it('[NFR-034] a replay calls admit never; a first request calls it once before any write', async () => {
    const admit = vi.fn(() => Promise.resolve());
    seed([
      docItem({
        SK: `DOC#${docId(0)}`,
        docId: docId(0),
        status: 'pending_upload',
        declaredMime: 'application/pdf',
        declaredSize: 1000,
      }),
    ]);
    await requestUploads({ sub: SUB, idempotencyKey: KEY, request: request(file()), admit });
    expect(admit).not.toHaveBeenCalled();
    seed();
    await requestUploads({ sub: SUB, idempotencyKey: KEY, request: request(file()), admit });
    expect(admit).toHaveBeenCalledTimes(1);
  });

  it('[NFR-034] a reused key with another file type or size is 409 idempotency_key_reused', async () => {
    seed([
      docItem({
        SK: `DOC#${docId(0)}`,
        docId: docId(0),
        status: 'pending_upload',
        declaredMime: 'application/pdf',
        declaredSize: 1000,
      }),
    ]);
    await expect(run(request(file({ sizeBytes: 2000 })))).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'idempotency_key_reused' },
    });
    await expect(run(request(file({ mime: 'image/png' })))).rejects.toMatchObject({
      statusCode: 409,
    });
  });

  it('[NFR-034] a reused key with more files than the first request is 409 and writes nothing new', async () => {
    ddb.on(TransactWriteCommand).rejects(
      canceled([
        { code: 'None' },
        {
          code: 'ConditionalCheckFailed',
          item: docItem({ status: 'pending_upload', docId: docId(0), SK: `DOC#${docId(0)}` }),
        },
        { code: 'None' },
      ]),
    );
    await expect(run(request(file(), file()))).rejects.toMatchObject({ statusCode: 409 });
  });

  it('[NFR-034] a racing replay on an expired pending item is not answered with fresh forms', async () => {
    const expired = docItem({
      status: 'pending_upload',
      docId: docId(0),
      SK: `DOC#${docId(0)}`,
      declaredMime: 'application/pdf',
      declaredSize: 1000,
      expiresAt: Math.floor(NOW.getTime() / 1000) - 10,
    });
    ddb
      .on(TransactWriteCommand)
      .rejects(canceled([{ code: 'None' }, { code: 'ConditionalCheckFailed', item: expired }]));
    store.set(`USER#${SUB}|DOC#${docId(0)}`, expired);
    await expect(run(request(file()))).rejects.toBeDefined();
    expect(h.post).not.toHaveBeenCalled();
  });

  it('[NFR-010] another account with the same key gets other ids (ids are keyed by the sub)', () => {
    expect(idFromKey(OTHER_SUB, 'document', `${KEY}#0`)).not.toBe(docId(0));
  });
});
