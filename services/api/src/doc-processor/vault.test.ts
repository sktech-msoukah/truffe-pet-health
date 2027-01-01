// Tests of the vault branch of doc-processor (data-model 006 sections 4 and 5, T002 amendments) [US-042] [FR-114]
// [FR-119] [FR-120] [NFR-012] [NFR-021] [NFR-034] (T011).
import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import {
  DynamoDBDocumentClient,
  GetCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { sdkStreamMixin } from '@smithy/util-stream';
import { keys } from '@truffe-pet-health/shared/model/keys';
import { mockClient } from 'aws-sdk-client-mock';
import { Readable } from 'node:stream';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PROCESSING_TAKEOVER_AFTER_MS } from '@truffe-pet-health/shared/documents/limits';
import { canceled, DOC, NOW, PET, PET2, SUB, docItem, serve } from '../documents/test-helpers.ts';
import { resetAppLimitsCache } from '../platform/app-config.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { makeJpegWithGps, makePdf, makeZip } from './test-docs.ts';
import { DocumentInProgressError, processDocumentScanned, setVaultDeps } from './vault.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);
const ref = { sub: SUB, docId: DOC };
const STAGING = `uploads/${SUB}/docs/${DOC}`;
const VAULT = `vault/${SUB}/${DOC}/`;
const BUCKET = 'truffe-pet-health-dev-documents-123456789012';

type Attrs = Record<string, unknown>;
/** Entries of a recorded TransactWrite, typed by the shape the tests assert on. */
interface UpdateEntry {
  [key: string]: unknown;
  Update: {
    UpdateExpression: string;
    ConditionExpression?: string;
    ExpressionAttributeValues: Attrs;
  };
}
interface CheckEntry {
  [key: string]: unknown;
  ConditionCheck: { Key: Attrs };
}
interface PutEntry {
  [key: string]: unknown;
  Put: { Item: Attrs };
}

const pending = (over: Record<string, unknown> = {}) =>
  docItem({
    status: 'pending_upload',
    petIds: [PET],
    expiresAt: Math.floor(NOW.getTime() / 1000) + 3600,
    ...over,
  });

let store: Map<string, Record<string, unknown>>;
let sleeps: number[];
let commitCalls: Record<string, unknown>[][];
let commitBehaviour: (n: number) => unknown;

const stage = (bytes: Buffer) =>
  s3.on(GetObjectCommand).callsFake(() => ({ Body: sdkStreamMixin(Readable.from([bytes])) }));

const setDoc = (item: Record<string, unknown>) =>
  store.set(`${item.PK as string}|${item.SK as string}`, item);

const commits = () =>
  commitCalls.filter((items) => items[0]?.Update !== undefined && !('Put' in (items[0] ?? {})));
const notifications = () =>
  commitCalls.filter((items) =>
    (items[0]?.Put as { Item?: { SK?: string } })?.Item?.SK?.startsWith('NOTIF#'),
  );
const puts = () => s3.commandCalls(PutObjectCommand).map((c) => c.args[0].input);
const deletedVersions = () => s3.commandCalls(DeleteObjectCommand).map((c) => c.args[0].input);
const batchDeleted = () =>
  s3
    .commandCalls(DeleteObjectsCommand)
    .flatMap((c) => c.args[0].input.Delete?.Objects?.map((o) => o.Key) ?? []);

beforeEach(() => {
  ddb.reset();
  s3.reset();
  resetAppLimitsCache();
  process.env.MAIN_TABLE_NAME = 'main';
  process.env.DOCUMENTS_BUCKET = BUCKET;
  sleeps = [];
  commitCalls = [];
  commitBehaviour = () => ({});
  setVaultDeps({
    now: () => NOW,
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
    random: () => 0,
  });
  store = serve(ddb, [pending()]);
  ddb
    .on(UpdateCommand)
    .callsFake(
      (input: {
        ConditionExpression?: string;
        ExpressionAttributeValues?: Record<string, unknown>;
      }) => {
        const base = store.get(`USER#${SUB}|DOC#${DOC}`) ?? pending();
        if (input.ConditionExpression?.includes(':pending')) {
          return {
            Attributes: {
              ...base,
              status: 'processing',
              processingStartedAt: NOW.toISOString(),
              version: 2,
            },
          };
        }
        return {
          Attributes: {
            ...base,
            status: 'rejected',
            reason: input.ExpressionAttributeValues?.[':reason'],
            rejectedAt: NOW.toISOString(),
          },
        };
      },
    );
  let n = 0;
  ddb.on(TransactWriteCommand).callsFake((input: { TransactItems: Record<string, unknown>[] }) => {
    commitCalls.push(input.TransactItems);
    const isCommit =
      input.TransactItems[0]?.Update !== undefined &&
      input.TransactItems.length >= 2 &&
      'ConditionExpression' in (input.TransactItems[0].Update as object);
    if (isCommit) {
      n += 1;
      const r = commitBehaviour(n);
      if (r instanceof Error) throw r;
    }
    return {};
  });
  s3.on(PutObjectCommand).resolves({});
  s3.on(DeleteObjectCommand).resolves({});
  s3.on(DeleteObjectsCommand).resolves({});
});
afterEach(() => expectAllCommandsSafe(ddb));

describe('[FR-114] available', () => {
  it('[NFR-012] image: three clean-tagged single puts, commit with quota and counters, staging version deleted', async () => {
    stage(await makeJpegWithGps(320, 240));
    expect(await processDocumentScanned(ref, 'clean', 'v-1')).toBe('available');
    const p = puts();
    expect(p.map((x) => x.Key).sort()).toEqual(
      [`${VAULT}original`, `${VAULT}pages/1.webp`, `${VAULT}thumb.webp`].sort(),
    );
    expect(p.every((x) => x.Tagging === 'scan-status=clean' && x.Bucket === BUCKET)).toBe(true);
    expect(s3.commandCalls(GetObjectCommand)[0]!.args[0].input.VersionId).toBe('v-1');
    const orig = p.find((x) => x.Key === `${VAULT}original`)!;
    expect(orig.ContentType).toBe('image/jpeg');
    const meta = await sharp(orig.Body as Buffer).metadata();
    expect(meta.exif).toBeUndefined();
    const [doc, counters, check, pdoc] = commits()[0] as [
      UpdateEntry,
      UpdateEntry,
      CheckEntry,
      PutEntry,
    ];
    expect(doc.Update.ExpressionAttributeValues[':available']).toBe('available');
    expect(doc.Update.ExpressionAttributeValues[':stagingVersionId']).toBe('v-1');
    expect(doc.Update.UpdateExpression).toContain('REMOVE #expiresAt');
    expect(counters.Update.ExpressionAttributeValues[':docs']).toBe(1);
    expect(counters.Update.ExpressionAttributeValues[':maxBefore']).toBe(
      524_288_000 - (orig.Body as Buffer).length,
    );
    expect(counters.Update.ExpressionAttributeValues[':bytes']).toBe((orig.Body as Buffer).length);
    expect(check.ConditionCheck.Key).toEqual(keys.pet(PET));
    expect(pdoc.Put.Item.SK).toBe(`PDOC#${DOC}`);
    expect(pdoc.Put.Item.LSI1SK).toContain('PDOC#');
    expect(deletedVersions()).toEqual([{ Bucket: BUCKET, Key: STAGING, VersionId: 'v-1' }]);
  });

  it('[FR-116] PDF: original kept as is, one rendition per page and a thumbnail', async () => {
    const pdf = await makePdf(2);
    stage(pdf);
    expect(await processDocumentScanned(ref, 'clean', 'v-1')).toBe('available');
    const p = puts();
    expect(p).toHaveLength(4);
    const orig = p.find((x) => x.Key === `${VAULT}original`)!;
    expect(orig.ContentType).toBe('application/pdf');
    expect((orig.Body as Buffer).equals(pdf)).toBe(true);
    expect(p.every((x) => x.Tagging === 'scan-status=clean')).toBe(true);
    const doc = (commits()[0] as UpdateEntry[])[0]!;
    expect(doc.Update.ExpressionAttributeValues[':pages']).toBe(2);
    expect(doc.Update.ExpressionAttributeValues[':pageSizes']).toHaveLength(2);
  }, 30_000);
});

describe('[FR-119] [NFR-012] rejections', () => {
  it.each([
    ['infected', undefined, 'infected'],
    ['error', undefined, 'scan_error'],
    ['infected', 'Heuristics.Encrypted.PDF', 'password_protected'],
    ['infected', 'Heuristics.Encrypted.Zip', 'unsupported_format'],
    ['infected', 'Eicar-Test-Signature', 'infected'],
    ['error', 'Heuristics.Limits.ExceededObjectSize', 'scan_error'],
  ] as const)(
    '%s (%s): staging version deleted permanently, rejected %s, notified once, nothing read or written',
    async (status, signature, reason) => {
      expect(await processDocumentScanned(ref, status, 'v-9', signature)).toBe(reason);
      expect(s3.commandCalls(GetObjectCommand)).toHaveLength(0);
      expect(puts()).toHaveLength(0);
      expect(deletedVersions()[0]).toMatchObject({ Key: STAGING, VersionId: 'v-9' });
      const rej = ddb.commandCalls(UpdateCommand).at(-1)!.args[0].input;
      expect(rej.ExpressionAttributeValues?.[':reason']).toBe(reason);
      expect(rej.UpdateExpression).toContain('#rejectedAt');
      const n = (notifications()[0] as PutEntry[])[0]!.Put.Item;
      expect(n.type).toBe('document_rejected');
      expect(n.params).toMatchObject({ docId: DOC, reason });
      expect(n.link).toBe(`/app/documents/${DOC}`);
      // [NFR-020] [CL-30] 30-day TTL from the notification creation instant
      expect(n.expiresAt).toBe(Math.floor(Date.parse(String(n.createdAt)) / 1000) + 30 * 86_400);
    },
  );

  it('[FR-119] a file that is not an accepted type is rejected unsupported_format', async () => {
    stage(makeZip());
    expect(await processDocumentScanned(ref, 'clean', 'v')).toBe('unsupported_format');
    expect(puts()).toHaveLength(0);
    expect(notifications()).toHaveLength(1);
    expect(deletedVersions()).toHaveLength(1);
  });

  it('[FR-119] an empty file is rejected empty_file', async () => {
    stage(Buffer.alloc(0));
    expect(await processDocumentScanned(ref, 'clean')).toBe('empty_file');
  });

  it('[FR-120] a file larger than the quota is refused in code, before any put or transaction', async () => {
    const img = await makeJpegWithGps(64, 48);
    stage(img);
    const cfg = keys.appConfig();
    setDoc({ ...cfg, storageQuotaBytes: 10 });
    expect(await processDocumentScanned(ref, 'clean', 'v')).toBe('quota_exceeded');
    expect(puts()).toHaveLength(0);
    expect(commits()).toHaveLength(0);
    expect(notifications()).toHaveLength(1);
  });
});

describe('[NFR-034] state machine', () => {
  it('a duplicate event on an available document deletes only the staging version', async () => {
    setDoc(docItem());
    ddb.on(UpdateCommand).rejects(
      Object.assign(new Error('c'), {
        name: 'ConditionalCheckFailedException',
        Item: { status: { S: 'available' } },
      }),
    );
    expect(await processDocumentScanned(ref, 'clean', 'v-1')).toBe('duplicate');
    expect(deletedVersions()).toHaveLength(1);
    expect(batchDeleted()).toHaveLength(0);
    expect(puts()).toHaveLength(0);
  });

  it('an already rejected document re-issues the notification and ends as duplicate', async () => {
    setDoc(pending({ status: 'rejected', reason: 'infected', rejectedAt: NOW.toISOString() }));
    ddb.on(UpdateCommand).rejects(
      Object.assign(new Error('c'), {
        name: 'ConditionalCheckFailedException',
        Item: {
          status: { S: 'rejected' },
          reason: { S: 'infected' },
          rejectedAt: { S: NOW.toISOString() },
          title: { S: 'x' },
        },
      }),
    );
    expect(await processDocumentScanned(ref, 'infected', 'v')).toBe('duplicate');
    expect(notifications()).toHaveLength(1);
    expect(deletedVersions()).toHaveLength(1);
  });

  it('a fresh processing item held by another attempt throws for the async retry', async () => {
    ddb.on(UpdateCommand).rejects(
      Object.assign(new Error('c'), {
        name: 'ConditionalCheckFailedException',
        Item: { status: { S: 'processing' } },
      }),
    );
    await expect(processDocumentScanned(ref, 'clean', 'v')).rejects.toBeInstanceOf(
      DocumentInProgressError,
    );
  });

  it('a missing document is gone: staging version plus original and thumbnail only (no 20 page markers)', async () => {
    store.clear();
    expect(await processDocumentScanned(ref, 'clean', 'v')).toBe('gone');
    expect(deletedVersions()[0]).toMatchObject({ Key: STAGING, VersionId: 'v' });
    expect(batchDeleted().sort()).toEqual([`${VAULT}original`, `${VAULT}thumb.webp`].sort());
    expect(puts()).toHaveLength(0);
  });

  it('a deleting document is gone too', async () => {
    setDoc(docItem({ status: 'deleting' }));
    expect(await processDocumentScanned(ref, 'clean')).toBe('gone');
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
  });

  it('[NFR-034] commit failing because a duplicate committed first keeps the vault (re-read before clean-up)', async () => {
    stage(await makeJpegWithGps(64, 48));
    commitBehaviour = () => {
      setDoc(docItem());
      return canceled([
        { code: 'ConditionalCheckFailed' },
        { code: 'None' },
        { code: 'None' },
        { code: 'None' },
      ]);
    };
    expect(await processDocumentScanned(ref, 'clean', 'v')).toBe('duplicate');
    expect(batchDeleted()).toHaveLength(0);
    expect(deletedVersions()).toHaveLength(1);
  });

  it('commit failing on a deleted document removes the written vault objects', async () => {
    stage(await makeJpegWithGps(64, 48));
    commitBehaviour = () => {
      store.delete(`USER#${SUB}|DOC#${DOC}`);
      return canceled([
        { code: 'ConditionalCheckFailed' },
        { code: 'None' },
        { code: 'None' },
        { code: 'None' },
      ]);
    };
    expect(await processDocumentScanned(ref, 'clean', 'v')).toBe('gone');
    expect(batchDeleted()).toContain(`${VAULT}original`);
  });
});

describe('[FR-120] [NFR-034] commit', () => {
  it('retries a TransactionConflict up to 6 attempts then succeeds', async () => {
    stage(await makeJpegWithGps(64, 48));
    const conflict = () =>
      canceled([
        { code: 'None' },
        { code: 'TransactionConflict' },
        { code: 'None' },
        { code: 'None' },
      ]);
    commitBehaviour = (n) => (n < 6 ? conflict() : {});
    expect(await processDocumentScanned(ref, 'clean', 'v')).toBe('available');
    expect(commits()).toHaveLength(6);
    expect(sleeps).toHaveLength(5);
    expect(Math.max(...sleeps)).toBeLessThanOrEqual(1000);
  });

  it('throws after 6 conflicting attempts (the takeover retries later) and deletes nothing', async () => {
    stage(await makeJpegWithGps(64, 48));
    commitBehaviour = () =>
      canceled([
        { code: 'None' },
        { code: 'TransactionConflict' },
        { code: 'None' },
        { code: 'None' },
      ]);
    await expect(processDocumentScanned(ref, 'clean', 'v')).rejects.toMatchObject({
      name: 'TransactionCanceledException',
    });
    expect(commits()).toHaveLength(6);
    expect(batchDeleted()).toHaveLength(0);
  });

  it('quota failure: re-reads CONFIG#app uncached, then rejects quota_exceeded and removes the vault objects', async () => {
    stage(await makeJpegWithGps(64, 48));
    commitBehaviour = () =>
      canceled([
        { code: 'None' },
        { code: 'ConditionalCheckFailed' },
        { code: 'None' },
        { code: 'None' },
      ]);
    expect(await processDocumentScanned(ref, 'clean', 'v')).toBe('quota_exceeded');
    const configReads = ddb
      .commandCalls(GetCommand)
      .filter((c) => c.args[0].input.Key?.PK === 'CONFIG#app');
    expect(configReads.length).toBeGreaterThanOrEqual(2);
    expect(batchDeleted()).toContain(`${VAULT}original`);
    expect(commits()).toHaveLength(1);
    expect(deletedVersions()).toHaveLength(1);
    expect(notifications()).toHaveLength(1);
  });

  it('quota raised since the cached read: the commit is retried and succeeds', async () => {
    stage(await makeJpegWithGps(64, 48));
    commitBehaviour = (n) =>
      n === 1
        ? canceled([
            { code: 'None' },
            { code: 'ConditionalCheckFailed' },
            { code: 'None' },
            { code: 'None' },
          ])
        : {};
    // the first read (cached) sees the default, the uncached re-read sees a higher quota
    let reads = 0;
    ddb.on(GetCommand).callsFake((input: { Key: { PK: string; SK: string } }) => {
      if (input.Key.PK === 'CONFIG#app') {
        reads += 1;
        return {
          Item: { ...keys.appConfig(), storageQuotaBytes: reads === 1 ? 100_000 : 900_000 },
        };
      }
      return { Item: store.get(`${input.Key.PK}|${input.Key.SK}`) };
    });
    expect(await processDocumentScanned(ref, 'clean', 'v')).toBe('available');
    expect(commits()).toHaveLength(2);
  });

  it('a pet deleted meanwhile is dropped (petIds rewritten); the other pet is kept', async () => {
    setDoc(pending({ petIds: [PET, PET2] }));
    stage(await makeJpegWithGps(64, 48));
    commitBehaviour = (n) =>
      n === 1
        ? canceled([
            { code: 'None' },
            { code: 'None' },
            { code: 'ConditionalCheckFailed' },
            { code: 'None' },
            { code: 'None' },
            { code: 'None' },
          ])
        : {};
    expect(await processDocumentScanned(ref, 'clean', 'v')).toBe('available');
    const second = commits()[1] as [UpdateEntry, UpdateEntry, CheckEntry, PutEntry];
    expect(second).toHaveLength(4);
    expect(second[0].Update.ExpressionAttributeValues[':remaining']).toEqual([PET2]);
    expect(second[2].ConditionCheck.Key).toEqual(keys.pet(PET2));
  });

  it('every pet gone: rejected pet_unavailable and the vault objects removed', async () => {
    stage(await makeJpegWithGps(64, 48));
    commitBehaviour = () =>
      canceled([
        { code: 'None' },
        { code: 'None' },
        { code: 'ConditionalCheckFailed' },
        { code: 'None' },
      ]);
    expect(await processDocumentScanned(ref, 'clean', 'v')).toBe('pet_unavailable');
    expect(batchDeleted()).toContain(`${VAULT}original`);
    expect(notifications()).toHaveLength(1);
  });

  it('a document without pets commits without pet checks', async () => {
    setDoc(pending({ petIds: [] }));
    stage(await makeJpegWithGps(64, 48));
    expect(await processDocumentScanned(ref, 'clean', 'v')).toBe('available');
    expect(commits()[0]).toHaveLength(2);
  });
});

describe('[NFR-034] takeover, fence and clean-up order (code review MAJOR-1, MINOR-2)', () => {
  const MIN = 60_000;

  it('[NFR-034] the takeover delay sits between the 120 s function timeout and the first async retry', () => {
    expect(PROCESSING_TAKEOVER_AFTER_MS).toBeGreaterThan(120_000);
    expect(PROCESSING_TAKEOVER_AFTER_MS).toBeLessThan(MIN + 120_000); // retry 2 runs about 3 minutes after a fast failure
  });

  it('[NFR-034] real Lambda retry spacing: a fast failure, the retry at +60 s waits, the retry at +180 s takes over and finishes', async () => {
    let t = NOW.getTime();
    setVaultDeps({ now: () => new Date(t), sleep: () => Promise.resolve(), random: () => 0 });
    // A stateful 006-F / 006-H / commit simulation on the document item.
    ddb
      .on(UpdateCommand)
      .callsFake((input: { ExpressionAttributeValues: Record<string, string> }) => {
        const cur = store.get(`USER#${SUB}|DOC#${DOC}`) ?? pending();
        const v = input.ExpressionAttributeValues;
        if (v[':pending'] !== undefined) {
          const takeable =
            cur.status === 'pending_upload' ||
            (cur.status === 'processing' && String(cur.processingStartedAt) < v[':stale']!);
          if (!takeable) {
            throw Object.assign(new Error('c'), {
              name: 'ConditionalCheckFailedException',
              Item: { status: { S: String(cur.status) } },
            });
          }
          const next = { ...cur, status: 'processing', processingStartedAt: v[':now'] };
          store.set(`USER#${SUB}|DOC#${DOC}`, next);
          return { Attributes: next };
        }
        return { Attributes: { ...cur, status: 'rejected' } };
      });
    ddb
      .on(TransactWriteCommand)
      .callsFake((input: { TransactItems: Record<string, unknown>[] }) => {
        const upd = input.TransactItems[0]!.Update as {
          ExpressionAttributeValues: Record<string, string>;
        };
        const cur = store.get(`USER#${SUB}|DOC#${DOC}`)!;
        if (
          cur.status !== 'processing' ||
          cur.processingStartedAt !== upd.ExpressionAttributeValues[':mine']
        ) {
          throw canceled([
            { code: 'ConditionalCheckFailed' },
            { code: 'None' },
            { code: 'None' },
            { code: 'None' },
          ]);
        }
        store.set(`USER#${SUB}|DOC#${DOC}`, { ...cur, status: 'available' });
        return {};
      });
    const jpeg = await makeJpegWithGps(64, 48);
    let failFirst = true;
    s3.on(GetObjectCommand).callsFake(() => {
      if (failFirst) {
        failFirst = false;
        throw new Error('S3 5xx');
      }
      return { Body: sdkStreamMixin(Readable.from([jpeg])) };
    });

    await expect(processDocumentScanned(ref, 'clean', 'v')).rejects.toThrow('S3 5xx'); // d = 0 s
    t += 65_000; // retry 1: 1 minute after the failure
    await expect(processDocumentScanned(ref, 'clean', 'v')).rejects.toBeInstanceOf(
      DocumentInProgressError,
    );
    t += 120_000; // retry 2: 2 minutes after retry 1 (about +185 s from the first attempt)
    expect(await processDocumentScanned(ref, 'clean', 'v')).toBe('available');
    expect(store.get(`USER#${SUB}|DOC#${DOC}`)?.status).toBe('available');
  });

  it('[NFR-034] a stale attempt is fenced: commit and reject both carry processingStartedAt = :mine', async () => {
    stage(await makeJpegWithGps(64, 48));
    expect(await processDocumentScanned(ref, 'clean', 'v')).toBe('available');
    const doc = (commits()[0] as UpdateEntry[])[0]!;
    expect(doc.Update.ConditionExpression).toContain('#started = :mine');
    expect(doc.Update.ExpressionAttributeValues[':mine']).toBe(NOW.toISOString());
    await processDocumentScanned(ref, 'infected', 'v');
    const reject = ddb.commandCalls(UpdateCommand).at(-1)!.args[0].input;
    expect(reject.ConditionExpression).toContain('#started = :mine');
    expect(reject.ExpressionAttributeValues?.[':mine']).toBe(NOW.toISOString());
  });

  it('[NFR-034] a reject refused because another attempt owns the document throws and deletes nothing', async () => {
    stage(Buffer.from('not a document at all'));
    ddb.on(UpdateCommand).callsFake((input: { ConditionExpression?: string }) => {
      if (input.ConditionExpression?.includes(':pending')) {
        return { Attributes: { ...pending(), status: 'processing' } };
      }
      throw Object.assign(new Error('c'), {
        name: 'ConditionalCheckFailedException',
        Item: { status: { S: 'processing' } },
      });
    });
    await expect(processDocumentScanned(ref, 'clean', 'v')).rejects.toBeInstanceOf(
      DocumentInProgressError,
    );
    expect(deletedVersions()).toHaveLength(0);
  });

  it('[NFR-034] quota failure: the fenced reject runs before the vault keys are deleted', async () => {
    stage(await makeJpegWithGps(64, 48));
    commitBehaviour = () =>
      canceled([
        { code: 'None' },
        { code: 'ConditionalCheckFailed' },
        { code: 'None' },
        { code: 'None' },
      ]);
    const order: string[] = [];
    s3.on(DeleteObjectsCommand).callsFake(() => {
      order.push('vault-delete');
      return {};
    });
    ddb.on(UpdateCommand).callsFake((input: { ConditionExpression?: string }) => {
      if (input.ConditionExpression?.includes(':pending')) {
        return { Attributes: { ...pending(), status: 'processing' } };
      }
      order.push('reject');
      return { Attributes: { ...pending(), status: 'rejected', rejectedAt: NOW.toISOString() } };
    });
    expect(await processDocumentScanned(ref, 'clean', 'v')).toBe('quota_exceeded');
    expect(order).toEqual(['reject', 'vault-delete']);
  });

  it('[NFR-034] commit failing while another attempt processes throws before any vault delete', async () => {
    stage(await makeJpegWithGps(64, 48));
    commitBehaviour = () => {
      setDoc(docItem({ status: 'processing', processingStartedAt: 'later' }));
      return canceled([
        { code: 'ConditionalCheckFailed' },
        { code: 'None' },
        { code: 'None' },
        { code: 'None' },
      ]);
    };
    await expect(processDocumentScanned(ref, 'clean', 'v')).rejects.toBeInstanceOf(
      DocumentInProgressError,
    );
    expect(batchDeleted()).toHaveLength(0);
  });
});

describe('[FR-119] render classification and budget (MINOR-1, L-4, M-2)', () => {
  it('[FR-119] a memory fault while decoding is rethrown for the async retry, never a rejection', async () => {
    stage(await makeJpegWithGps(64, 48));
    const spy = vi
      .spyOn(sharp.prototype, 'toBuffer')
      .mockRejectedValue(new RangeError('Array buffer allocation failed'));
    try {
      await expect(processDocumentScanned(ref, 'clean', 'v')).rejects.toThrow(RangeError);
    } finally {
      spy.mockRestore();
    }
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(1); // 006-F only: no reject
  });

  it('[FR-119] a failure of our own encoding is not corrupted: it propagates', async () => {
    stage(await makeJpegWithGps(64, 48));
    const spy = vi.spyOn(sharp.prototype, 'webp').mockImplementation(() => {
      throw new Error('VipsImage: unable to write');
    });
    try {
      await expect(processDocumentScanned(ref, 'clean', 'v')).rejects.toThrow('unable to write');
    } finally {
      spy.mockRestore();
    }
  });

  it('[FR-119] a render budget overrun is rejected corrupted without another page being rendered', async () => {
    stage(await makePdf(3));
    let calls = 0;
    setVaultDeps({
      now: () => new Date(NOW.getTime() + (calls++ >= 2 ? 80_000 : 0)),
      sleep: () => Promise.resolve(),
      random: () => 0,
    });
    expect(await processDocumentScanned(ref, 'clean', 'v')).toBe('corrupted');
    expect(puts()).toHaveLength(0);
  }, 30_000);
});

describe('[NFR-021] gone() deletes only known keys (NIT-3)', () => {
  it('[NFR-021] a missing document never creates delete markers for the 20 page keys', async () => {
    store.clear();
    expect(await processDocumentScanned(ref, 'clean', 'v')).toBe('gone');
    expect(deletedVersions()).toHaveLength(1);
    expect(batchDeleted()).toHaveLength(2);
  });

  it('[NFR-021] a deleting document gets original, thumbnail and its stored pages removed', async () => {
    setDoc(docItem({ status: 'deleting', pages: 2 }));
    expect(await processDocumentScanned(ref, 'clean', 'v')).toBe('gone');
    expect(batchDeleted().sort()).toEqual(
      [
        `${VAULT}original`,
        `${VAULT}thumb.webp`,
        `${VAULT}pages/1.webp`,
        `${VAULT}pages/2.webp`,
      ].sort(),
    );
  });
});
