// Tests of the originals branch of doc-processor (CL-27, plan D14) [US-046] [FR-134] [FR-117] [FR-120] [NFR-035] (T021).
// The imports repository is mocked (T013 covers it); DynamoDB and S3 are mocked with a small stateful fake.
import {
  DeleteObjectsCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  TransactWriteCommand,
} from '@aws-sdk/lib-dynamodb';
import { sdkStreamMixin } from '@smithy/util-stream';
import { mockClient } from 'aws-sdk-client-mock';
import { Readable } from 'node:stream';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDocumentsS3 } from '../documents/storage.ts';
import { makePdf } from './test-docs.ts';
import { canceled } from '../pets/test-helpers.ts';
import { idFromKey } from '../platform/deterministic-id.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';

const h = vi.hoisted(() => ({
  getImportDetail: vi.fn(),
  queryProposals: vi.fn(),
  queryPageResults: vi.fn(),
  setOriginalsJob: vi.fn(),
  writeNotification: vi.fn(),
  getAppLimits: vi.fn(),
}));
vi.mock('../imports/repository.ts', async () => {
  const actual = await vi.importActual<{ importFileS3Keys: unknown }>('../imports/repository.ts');
  return {
    importFileS3Keys: actual.importFileS3Keys,
    getImportDetail: h.getImportDetail,
    queryProposals: h.queryProposals,
    queryPageResults: h.queryPageResults,
    setOriginalsJob: h.setOriginalsJob,
  };
});
vi.mock('../notifications/write.ts', () => ({ writeNotification: h.writeNotification }));
vi.mock('../platform/app-config.ts', () => ({ getAppLimits: h.getAppLimits }));
vi.mock('../platform/owner-context.ts', () => ({
  readOwnerContext: () => Promise.resolve({ timeZone: 'Europe/Dublin', homeCountry: 'IE' }),
}));

import { processImportOriginals, setOriginalsDeps } from './import-originals.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);
const SUB = '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60';
const IMPORT = '3H4J5K6M7N8P9Q0R1S2T3V4W5X';
const FILE_A = '01JFA0P6M3Q8R2S4T6V8W0X2Y4';
const FILE_V = '01JFA0P6M3Q8R2S4T6V8W0X2Z5';
const PET = '01JF0000000000000000000PET';
const REC = '01JF0000000000000000000REC';
const VAULT_DOC = '01JF000000000000000000VDOC';
const BUCKET = 'truffe-pet-health-dev-documents-123456789012';
const NOW = new Date('2026-12-26T09:00:00.000Z');
const DOC = idFromKey(SUB, 'document', `imp-${IMPORT}-${FILE_A}`);
const ref = { sub: SUB, importId: IMPORT };

const png = (): Promise<Buffer> =>
  sharp({ create: { width: 64, height: 48, channels: 3, background: { r: 20, g: 120, b: 200 } } })
    .png()
    .toBuffer();

const meta = (over: Record<string, unknown> = {}) => ({
  PK: `IMPORT#${IMPORT}`,
  SK: 'META',
  ownerId: SUB,
  status: 'confirmed',
  keepOriginals: true,
  target: { kind: 'pet', petId: PET },
  groups: [{ groupId: 'g1', assignment: { kind: 'pet', petId: PET } }],
  ...over,
});
const uploadFile = {
  SK: `FILE#${FILE_A}`,
  index: 0,
  source: 'upload',
  status: 'done',
  sizeBytes: 1000,
  pages: 1,
  label: 'Passport scan',
};
const vaultFile = {
  SK: `FILE#${FILE_V}`,
  index: 1,
  source: 'vault',
  docId: VAULT_DOC,
  status: 'done',
};
const proposal = (fileId: string, page: number) => ({
  SK: 'PROP#g1#vaccination#p1',
  groupId: 'g1',
  recordType: 'vaccination',
  decision: 'accepted',
  createdRecordId: REC,
  fields: {
    date: { sources: [{ fileId, page }] },
    product: { sources: [{ fileId, page: page + 2 }] },
  },
});

const setDetail = (m = meta(), files: unknown[] = [uploadFile]) =>
  h.getImportDetail.mockResolvedValue({ meta: m, files });

let docs: Map<string, Record<string, unknown>>;
let commitBehaviour: (input: { TransactItems?: unknown[] }) => unknown;
const transacts = () =>
  ddb.commandCalls(TransactWriteCommand).map((c) => c.args[0].input.TransactItems ?? []);
const vaultPuts = () => s3.commandCalls(PutObjectCommand).map((c) => c.args[0].input);
const s3Deleted = () =>
  s3
    .commandCalls(DeleteObjectsCommand)
    .flatMap((c) => c.args[0].input.Delete?.Objects?.map((o) => o.Key) ?? []);

beforeEach(async () => {
  vi.resetAllMocks();
  ddb.reset();
  s3.reset();
  resetDocumentsS3();
  process.env.MAIN_TABLE_NAME = 'main';
  process.env.DOCUMENTS_BUCKET = BUCKET;
  setOriginalsDeps({ now: () => NOW, sleep: () => Promise.resolve(), random: () => 0.5 });
  docs = new Map();
  commitBehaviour = () => ({});
  const bytes = await png();
  s3.on(GetObjectCommand).callsFake(() => ({ Body: sdkStreamMixin(Readable.from([bytes])) }));
  s3.on(DeleteObjectsCommand).resolves({});
  ddb.on(GetCommand).callsFake((input: { Key: { PK: string; SK: string } }) => ({
    Item: docs.get(`${input.Key.PK}|${input.Key.SK}`),
  }));
  ddb.on(PutCommand).resolves({});
  ddb
    .on(TransactWriteCommand)
    .callsFake((input: { TransactItems?: unknown[] }) => commitBehaviour(input));
  h.getAppLimits.mockResolvedValue({ storageQuotaBytes: 1_000_000 });
  h.queryProposals.mockResolvedValue([proposal(FILE_A, 1)]);
  h.queryPageResults.mockResolvedValue([
    { fileId: FILE_A, outcome: 'done', docType: 'eu_passport_legacy' },
  ]);
  h.setOriginalsJob.mockResolvedValue(undefined);
  h.writeNotification.mockResolvedValue(undefined);
  setDetail();
});
afterEach(() => expectAllCommandsSafe(ddb));

/** Makes the committed Document readable as `available` for the link step. */
const commitStoresDoc = (input: { TransactItems?: unknown[] }): unknown => {
  const put = (input.TransactItems as { Put?: { Item: Record<string, unknown> } }[])[0]?.Put;
  if (put?.Item.SK === `DOC#${DOC}`)
    docs.set(`${String(put.Item.PK)}|${String(put.Item.SK)}`, put.Item);
  return {};
};

describe('originals branch of doc-processor', () => {
  it('[FR-134] [US-046] keep: vault document committed, linked to the record with its page, objects deleted, job done', async () => {
    commitBehaviour = commitStoresDoc;
    expect(await processImportOriginals(ref)).toBe('originals_done');
    const keys = vaultPuts().map((p) => p.Key);
    expect(keys).toEqual(
      expect.arrayContaining([
        `vault/${SUB}/${DOC}/original`,
        `vault/${SUB}/${DOC}/thumb.webp`,
        `vault/${SUB}/${DOC}/pages/1.webp`,
      ]),
    );
    for (const p of vaultPuts()) expect(p.Tagging).toBe('scan-status=clean');
    const [commit, link] = transacts();
    const doc = (
      commit![0] as { Put: { Item: Record<string, unknown>; ConditionExpression: string } }
    ).Put;
    expect(doc.ConditionExpression).toBe('attribute_not_exists(PK)');
    expect(doc.Item).toMatchObject({
      status: 'available',
      docType: 'eu_passport',
      title: 'Passport scan',
      origin: { importId: IMPORT },
      petIds: [PET],
    });
    expect(doc.Item).not.toHaveProperty('expiresAt');
    const pair = (link as { Put?: { Item: Record<string, unknown> } }[]).filter(
      (i) => i.Put?.Item.page !== undefined,
    );
    expect(pair).toHaveLength(2);
    expect(pair[0]!.Put!.Item.page).toBe(1);
    expect(s3Deleted()).toEqual(
      expect.arrayContaining([
        `uploads/${SUB}/imports/${IMPORT}/${FILE_A}`,
        `imports/${SUB}/${IMPORT}/${FILE_A}/original`,
        `imports/${SUB}/${IMPORT}/${FILE_A}/pages/1.webp`,
      ]),
    );
    expect(h.setOriginalsJob).toHaveBeenCalledWith(IMPORT, 'done', NOW);
  });

  it('[NFR-012] ADR-0020 G-1: the render loop stops at the 75 s budget, no document is written, the job still completes', async () => {
    const pdf = await makePdf(3);
    s3.on(GetObjectCommand).callsFake(() => ({ Body: sdkStreamMixin(Readable.from([pdf])) }));
    let calls = 0; // every clock read is 40 s later: the second page check is over the 75 s budget
    setOriginalsDeps({
      now: () => new Date(NOW.getTime() + 40_000 * calls++),
      sleep: () => Promise.resolve(),
      random: () => 0.5,
    });
    expect(await processImportOriginals(ref)).toBe('originals_done');
    expect(vaultPuts()).toHaveLength(0);
    expect(transacts()).toHaveLength(0);
  }, 30_000);

  it('[FR-134] [US-046] do not keep: imports objects deleted, no vault document written', async () => {
    setDetail(meta({ keepOriginals: false }), [uploadFile]);
    expect(await processImportOriginals(ref)).toBe('originals_done');
    expect(vaultPuts()).toHaveLength(0);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
    expect(s3Deleted()).toContain(`imports/${SUB}/${IMPORT}/${FILE_A}/original`);
    expect(h.setOriginalsJob).toHaveBeenCalledWith(IMPORT, 'done', NOW);
  });

  it('[FR-117] [CL-06] do not keep: the vault source is still linked with its page, its objects untouched', async () => {
    docs.set(`USER#${SUB}|DOC#${VAULT_DOC}`, {
      entityType: 'Document',
      status: 'available',
      petIds: [PET],
      ownerId: SUB,
      sortDate: '2026-12-01',
    });
    h.queryProposals.mockResolvedValue([proposal(FILE_V, 2)]);
    setDetail(meta({ keepOriginals: false }), [uploadFile, vaultFile]);
    await processImportOriginals(ref);
    const linkTx = transacts().find((t) =>
      t.some(
        (i) =>
          (i as { Put?: { Item: { docId?: string; page?: number } } }).Put?.Item.docId ===
            VAULT_DOC && (i as { Put?: { Item: { page?: number } } }).Put?.Item.page === 2,
      ),
    );
    expect(linkTx).toBeDefined();
    expect(transacts()).toHaveLength(1);
    expect(vaultPuts()).toHaveLength(0);
    expect(s3Deleted().some((k) => String(k).includes(VAULT_DOC))).toBe(false);
  });

  it('[FR-117] keep: a vault source is linked to the record, never copied', async () => {
    commitBehaviour = commitStoresDoc;
    docs.set(`USER#${SUB}|DOC#${VAULT_DOC}`, {
      entityType: 'Document',
      status: 'available',
      petIds: [PET],
      ownerId: SUB,
      sortDate: '2026-12-01',
    });
    h.queryProposals.mockResolvedValue([proposal(FILE_V, 2)]);
    setDetail(meta(), [uploadFile, vaultFile]);
    await processImportOriginals(ref);
    const linkTx = transacts().find((t) =>
      t.some(
        (i) =>
          (i as { Put?: { Item: { docId?: string; page?: number } } }).Put?.Item.docId ===
          VAULT_DOC,
      ),
    );
    expect(linkTx).toBeDefined();
    expect(vaultPuts().every((p) => String(p.Key).includes(DOC))).toBe(true);
  });

  it('[FR-120] [CL-27] quota race: document rejected quota_exceeded with its notification, records kept, no link', async () => {
    commitBehaviour = () => {
      throw canceled([
        { code: 'None' },
        { code: 'ConditionalCheckFailed' },
        { code: 'None' },
        { code: 'None' },
      ]);
    };
    expect(await processImportOriginals(ref)).toBe('originals_done');
    const rejected = ddb.commandCalls(PutCommand).map((c) => c.args[0].input.Item);
    expect(rejected[0]).toMatchObject({ status: 'rejected', reason: 'quota_exceeded', petIds: [] });
    expect(h.writeNotification).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'document_rejected', dedupeKey: `document#${DOC}#rejected` }),
    );
    expect(s3Deleted()).toEqual(expect.arrayContaining([`vault/${SUB}/${DOC}/original`]));
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(1); // the failed commit only: no link
    expect(h.setOriginalsJob).toHaveBeenCalledWith(IMPORT, 'done', NOW);
  });

  it('[FR-120] a file larger than the quota is rejected in code before any vault write', async () => {
    h.getAppLimits.mockResolvedValue({ storageQuotaBytes: 10 });
    await processImportOriginals(ref);
    expect(vaultPuts()).toHaveLength(0);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
    expect(ddb.commandCalls(PutCommand)[0]!.args[0].input.Item).toMatchObject({
      status: 'rejected',
    });
  });

  it('[NFR-034] replay: existing document and existing link pair -> no new document, no duplicate link', async () => {
    docs.set(`USER#${SUB}|DOC#${DOC}`, {
      entityType: 'Document',
      status: 'available',
      petIds: [PET],
      ownerId: SUB,
      sortDate: '2026-12-26',
    });
    commitBehaviour = () => {
      throw canceled([
        { code: 'None' },
        { code: 'None' },
        { code: 'None' },
        { code: 'ConditionalCheckFailed' },
        { code: 'None' },
      ]);
    };
    expect(await processImportOriginals(ref)).toBe('originals_done');
    expect(vaultPuts()).toHaveLength(0);
    expect(ddb.commandCalls(PutCommand)).toHaveLength(0);
    const txs = transacts();
    expect(txs).toHaveLength(1); // only the (replayed) link transaction, no document commit
    expect(h.setOriginalsJob).toHaveBeenCalledTimes(1);
  });

  it('[NFR-034] originalsJob already done -> duplicate, nothing touched', async () => {
    setDetail(meta({ originalsJob: { invokedAt: 'x', status: 'done' } }));
    expect(await processImportOriginals(ref)).toBe('originals_duplicate');
    expect(s3.calls()).toHaveLength(0);
    expect(h.setOriginalsJob).not.toHaveBeenCalled();
  });

  it('a missing, foreign or unconfirmed import is gone', async () => {
    h.getImportDetail.mockResolvedValue(undefined);
    expect(await processImportOriginals(ref)).toBe('originals_gone');
    setDetail(meta({ status: 'confirming' }));
    expect(await processImportOriginals(ref)).toBe('originals_gone');
    expect(s3.calls()).toHaveLength(0);
  });

  it('a failed file has no document, but its objects are still deleted', async () => {
    setDetail(meta(), [{ ...uploadFile, status: 'failed', sizeBytes: undefined }]);
    await processImportOriginals(ref);
    expect(vaultPuts()).toHaveLength(0);
    expect(s3Deleted()).toContain(`imports/${SUB}/${IMPORT}/${FILE_A}/original`);
  });
});

describe('handler dispatch', () => {
  it('[NFR-035] routes { kind: import-originals } and ignores a malformed request', async () => {
    const { handler } = await import('./handler.ts');
    expect(await handler({ kind: 'import-originals', sub: 'nope' })).toEqual({
      ignored: 'invalid_originals_request',
    });
    h.getImportDetail.mockResolvedValue(undefined);
    expect(await handler({ kind: 'import-originals', sub: SUB, importId: IMPORT })).toEqual({
      outcome: 'originals_gone',
    });
  });
});
