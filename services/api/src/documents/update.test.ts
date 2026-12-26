// Tests of the document update (006-K; CL-03, CL-12, CL-26; T002 F-07) [US-042] [FR-115] [FR-213] [NFR-034].
import {
  DynamoDBDocumentClient,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { DocumentPatchSchema, type DocumentPatch } from '@truffe-pet-health/shared/api/documents';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTransactSleep } from '../pets/common.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';

const h = vi.hoisted(() => ({ sign: vi.fn() }));
vi.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: h.sign }));

import { setDocumentsClock } from './clock.ts';
import {
  DOC,
  NOW,
  OTHER_SUB,
  PET,
  PET2,
  REC,
  SUB,
  canceled,
  conditionFailedError,
  docItem,
  petMeta,
  profile,
  serve,
} from './test-helpers.ts';
import { updateDocument } from './update.ts';

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => {
  expectAllCommandsSafe(ddb);
  setDocumentsClock(undefined);
});

const patch = (p: Record<string, unknown>): DocumentPatch => DocumentPatchSchema.parse(p);
const run = (p: Record<string, unknown>, expectedVersion = 3) =>
  updateDocument({ sub: SUB, docId: DOC, expectedVersion, patch: patch(p) });
const txs = () => ddb.commandCalls(TransactWriteCommand).map((c) => c.args[0].input.TransactItems!);
const updates = () => ddb.commandCalls(UpdateCommand).map((c) => c.args[0].input);
const OK = { code: 'None' };
const FAIL = (item?: Record<string, unknown>) => ({
  code: 'ConditionalCheckFailed',
  ...(item && { item }),
});
const PET3 = '01JDX5K8Q2N3V4W5X6Y7Z8A9BE';

beforeEach(() => {
  ddb.reset();
  h.sign.mockReset().mockResolvedValue('https://signed.example/t');
  setTransactSleep(() => Promise.resolve());
  setDocumentsClock(() => NOW);
  process.env.MAIN_TABLE_NAME = 'main';
  process.env.DOCUMENTS_BUCKET = 'docs';
  serve(ddb, [
    profile(),
    petMeta(),
    petMeta({ PK: `PET#${PET2}` }),
    petMeta({ PK: `PET#${PET3}` }),
    docItem(),
  ]);
  ddb.on(TransactWriteCommand).resolves({});
  ddb.on(QueryCommand).resolves({ Items: [] });
  ddb.on(UpdateCommand).callsFake(() => ({ Attributes: docItem({ version: 4, notes: 'n' }) }));
});

describe('[FR-115] notes-only edit (plain UpdateItem)', () => {
  it('[FR-213] one conditional update on version and status, version +1, ALL_OLD on failure', async () => {
    const view = await run({ notes: 'n' });
    expect(txs()).toHaveLength(0);
    const u = updates()[0]!;
    expect(u.ConditionExpression).toBe(
      'attribute_exists(PK) AND #ownerId = :sub AND #version = :v AND #status = :available',
    );
    expect(u.UpdateExpression).toContain('ADD #version :one');
    expect(u.ExpressionAttributeValues).toMatchObject({ ':v': 3, ':sub': SUB });
    expect(u.ReturnValuesOnConditionCheckFailure).toBe('ALL_OLD');
    expect(view.version).toBe(4);
  });

  it('[FR-115] null clears the notes (REMOVE) and the date, and sortDate falls back to the creation date with its LSI1SK', async () => {
    serve(ddb, [profile(), petMeta(), docItem({ petIds: [] })]);
    await run({ notes: null, docDate: null });
    const u = updates()[0]!;
    expect(u.UpdateExpression).toMatch(/REMOVE #f\d, #f\d ADD/);
    const names = Object.values(u.ExpressionAttributeNames!);
    expect(names).toContain('notes');
    expect(names).toContain('docDate');
    expect(Object.values(u.ExpressionAttributeValues!)).toContain('2026-12-01');
    expect(Object.values(u.ExpressionAttributeValues!)).toContain(`DOC#2026-12-01#${DOC}`);
  });

  it('[FR-115] a document date moves sortDate and LSI1SK; a future date is date_in_future', async () => {
    serve(ddb, [profile(), petMeta(), docItem({ petIds: [] })]);
    await run({ docDate: '2026-06-01' });
    expect(Object.values(updates()[0]!.ExpressionAttributeValues!)).toContain(
      `DOC#2026-06-01#${DOC}`,
    );
    await expect(run({ docDate: '2026-12-28' })).rejects.toMatchObject({
      details: { issues: [{ path: ['body', 'docDate'], code: 'date_in_future' }] },
    });
  });
});

describe('[FR-115] display edits rewrite the PDOC# copies (transaction)', () => {
  it('[FR-115] a title change puts the PDOC# of every kept pet with the new title and LSI1SK', async () => {
    serve(ddb, [profile(), petMeta(), docItem({ petIds: [PET, PET2] })]);
    await run({ title: 'Nouveau' });
    const items = txs()[0]!;
    expect(items).toHaveLength(3);
    expect(items[1]!.Put!.Item).toMatchObject({
      SK: `PDOC#${DOC}`,
      title: 'Nouveau',
      LSI1SK: `PDOC#2026-03-14#${DOC}`,
    });
    expect(items[2]!.Put!.Item!.PK).toBe(`PET#${PET2}`);
  });

  it('[FR-115] a date change rewrites PDOC# LSI1SK in the same transaction', async () => {
    await run({ docDate: '2026-06-01' });
    expect(txs()[0]![1]!.Put!.Item).toMatchObject({
      sortDate: '2026-06-01',
      LSI1SK: `PDOC#2026-06-01#${DOC}`,
    });
  });

  it('[FR-114] adding a pet checks it is active in the transaction and writes its PDOC#', async () => {
    await run({ petIds: [PET, PET2] });
    const items = txs()[0]!;
    expect(items[1]!.ConditionCheck).toMatchObject({
      Key: { PK: `PET#${PET2}`, SK: 'META' },
      ConditionExpression: '#ownerId = :sub AND #status = :active',
    });
    expect(items[2]!.Put!.Item).toMatchObject({ PK: `PET#${PET2}`, SK: `PDOC#${DOC}` });
    expect(items[2]!.Put!.Item).not.toHaveProperty('petIds');
    expect(items[0]!.Update!.UpdateExpression).toContain('#f0 = :f0');
  });

  it('[FR-114] adding an archived pet is refused, a pet of another account is 404', async () => {
    serve(ddb, [profile(), petMeta({ PK: `PET#${PET2}`, status: 'rehomed' }), docItem()]);
    await expect(run({ petIds: [PET, PET2] })).rejects.toMatchObject({
      details: { reason: 'pet_not_active' },
    });
    serve(ddb, [profile(), petMeta({ PK: `PET#${PET2}`, ownerId: OTHER_SUB }), docItem()]);
    await expect(run({ petIds: [PET, PET2] })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('[FR-114] a pet archived between the check and the commit maps from the cancellation', async () => {
    ddb.on(TransactWriteCommand).rejects(canceled([OK, FAIL(petMeta({ status: 'deceased' })), OK]));
    await expect(run({ petIds: [PET, PET2] })).rejects.toMatchObject({
      details: { reason: 'pet_not_active' },
    });
  });

  it('[FR-115] an archived pet the document already had is kept without any check', async () => {
    serve(ddb, [profile(), petMeta({ status: 'deceased' }), docItem()]);
    await run({ petIds: [PET] });
    expect(txs()).toHaveLength(0);
    expect(updates()).toHaveLength(1);
  });
});

describe('[FR-115] pet removal unlinks (T002 F-07)', () => {
  const withLinks = () => {
    serve(ddb, [profile(), petMeta(), docItem({ petIds: [PET, PET2], linkCount: 2 })]);
    ddb.on(QueryCommand).resolves({
      Items: [
        { SK: `LINK#DOC#${DOC}#REC#${REC}` },
        { SK: `LINK#DOC#${DOC}#REC#7K2M3N4P5Q6R7S8T9V0W1X2Y4A` },
      ],
    });
  };

  it('[FR-117] deletes the PDOC#, every pair (conditional), lowers both counters, guards linkCount and decrements by the pairs found', async () => {
    withLinks();
    await run({ petIds: [PET] });
    const items = txs()[0]!;
    expect(ddb.commandCalls(QueryCommand)[0]!.args[0].input.ExpressionAttributeValues![':pk']).toBe(
      `PET#${PET2}`,
    );
    const doc = items[0]!.Update!;
    expect(doc.ConditionExpression).toContain(
      '(attribute_not_exists(#linkCount) OR #linkCount = :readLinkCount)',
    );
    expect(doc.ExpressionAttributeValues).toMatchObject({ ':readLinkCount': 2, ':linkDelta': -2 });
    expect(doc.UpdateExpression).toContain('#linkCount :linkDelta');
    expect(items[1]!.Delete!.Key).toEqual({ PK: `PET#${PET2}`, SK: `PDOC#${DOC}` });
    const kinds = items.slice(2).map((i) => Object.keys(i)[0]);
    expect(kinds).toEqual(['Delete', 'Delete', 'Update', 'Delete', 'Delete', 'Update']);
    expect(items[2]!.Delete!.ConditionExpression).toBe('attribute_exists(PK)');
    expect(items[4]!.Update!.UpdateExpression).toBe('ADD #dlc :minusOne');
    expect(items.length).toBeLessThanOrEqual(100);
  });

  it('[FR-117] a pet without links skips the link query (counter 0)', async () => {
    serve(ddb, [profile(), petMeta(), docItem({ petIds: [PET, PET2], linkCount: 0 })]);
    await run({ petIds: [PET] });
    expect(ddb.commandCalls(QueryCommand)).toHaveLength(0);
    expect(txs()[0]).toHaveLength(2);
  });

  it('[NFR-034] a link written after the query cancels on the guard: re-read and retry, then 409 VERSION_CONFLICT', async () => {
    withLinks();
    ddb
      .on(TransactWriteCommand)
      .rejects(
        canceled([FAIL(docItem({ petIds: [PET, PET2], linkCount: 3 })), OK, OK, OK, OK, OK, OK]),
      );
    await expect(run({ petIds: [PET] })).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    expect(txs()).toHaveLength(3);
  });

  it('[NFR-034] a pair removed by another writer (or a deleted record) retries without that update and succeeds', async () => {
    withLinks();
    ddb
      .on(TransactWriteCommand)
      .rejectsOnce(canceled([OK, OK, OK, OK, FAIL(), OK, OK, OK]))
      .resolves({});
    await expect(run({ petIds: [PET] })).resolves.toMatchObject({ docId: DOC });
    expect(txs()[1]!.length).toBe(txs()[0]!.length - 1);
  });
});

describe('[FR-213] conflicts and states (CL-26)', () => {
  it('[FR-213] a stale version is 409 VERSION_CONFLICT with the stored document as details.current', async () => {
    await expect(run({ title: 'x' }, 2)).rejects.toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { current: { docId: DOC, version: 3 } },
    });
    expect(updates()).toHaveLength(0);
  });

  it('[FR-213] a version lost between the read and the write is 409 with the item of ALL_OLD', async () => {
    ddb.on(UpdateCommand).rejects(conditionFailedError(docItem({ version: 4 })));
    await expect(run({ notes: 'n' })).rejects.toMatchObject({
      details: { current: { version: 4 } },
    });
  });

  it.each(['pending_upload', 'processing', 'rejected', 'deleting'])(
    '[FR-115] only an available document is editable (%s: 409 RESOURCE_READ_ONLY)',
    async (status) => {
      serve(ddb, [profile(), petMeta(), docItem({ status })]);
      await expect(run({ notes: 'n' })).rejects.toMatchObject({ code: 'RESOURCE_READ_ONLY' });
    },
  );

  it('[NFR-010] another account or a missing document is 404', async () => {
    serve(ddb, [profile()]);
    await expect(run({ notes: 'n' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
